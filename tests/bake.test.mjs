/* bake.test.mjs — M2.1: bakeTerms constants + bakeCPU formula/RNG pins.
   Pure, no browser. The formula cases pin v4 §6 M2.1 synthesis order
   (glow modifies light, then mult, then weathering) and the RNG discipline
   (jit drawn exactly once, before rJit/aJit/pha which stay in sample.js). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { C } from '../src/core/index.js';
import { flags } from '../src/core/flags.js';
import { bakePoint, bakeLight, finishPoint, surfaceKey } from '../src/gen/bakeCPU.js';
import { build } from '../src/gen/sample.js';
import { HA, AO_W, SUN_T } from '../src/gen/bakeTerms.js';

function fakeB(over) {
  return Object.assign({
    rng: () => 0.5,
    macro: () => 1,
    L: [0, 1, 0], lc: [1, 1, 1], ac: [0.2, 0.2, 0.2],
    shadow: false, aoAmt: 1, aoDetail: false, tintSeed: 0,
    weather: null, weatherMoss: null, weatherDust: null
  }, over || {});
}

function fakeM(over) {
  return Object.assign({
    dbl: false, noAO: true, glow: 0, vary: 0, strata: 0, bark: 0,
    moss: 0, wear: 0, erosion: 0, wetness: 0
  }, over || {});
}

function pt(over) {
  return Object.assign({ x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0, m: fakeM(), c0: [1, 1, 1] }, over || {});
}

test('bake terms match the legacy tables', () => {
  assert.deepEqual(HA, [0.02, 0.09, 0.24, 0.55, 1.10]);
  assert.deepEqual(AO_W, [1, 0.72, 0.52, 0.37, 0.27]);
  assert.deepEqual(SUN_T, [0.5, 1.04, 1.80, 2.90, 4.40, 6.60, 9.80]);
});

test('flat white point bakes to kd+ka balance (no AO/shadow/glow/variance)', () => {
  const L = bakePoint(fakeB(), pt());
  // kd = 1.0, ka = 0.82 -> lr = 1*1.0 + 0.2*0.82 = 1.164; jit(0.5) = 1.0
  for (const k of ['r', 'g', 'b']) assert.ok(Math.abs(L[k] - 1.164) < 1e-9, k + '=' + L[k]);
  assert.equal(L.ao, 1);
  assert.equal(L.sh, 1);
  assert.equal(L.jit, 1.0);
  assert.equal(L.mult, 1);
  assert.equal(L.glowG, 0);
});

test('glow lerps the light term toward the warm target before mult', () => {
  const L = bakePoint(fakeB(), pt({ m: fakeM({ glow: 1 }) }));
  // g = 0.44; tgtR = 2.57; r = 1.164 + (2.57-1.164)*0.44 = 1.78264
  assert.ok(Math.abs(L.r - 1.78264) < 1e-9, 'r=' + L.r);
  assert.equal(L.glowG, 0.44);
});

test('bakePoint draws exactly one RNG value (the jit)', () => {
  let draws = 0;
  const B = fakeB({ rng: () => { draws++; return 0.5; } });
  bakePoint(B, pt());
  assert.equal(draws, 1);
});

test('AO clamps: fully occluded hits the floor, open sky passes through', () => {
  const shut = bakePoint(fakeB({ macro: () => 0 }), pt({ m: fakeM({ noAO: false }) }));
  assert.ok(Math.abs(shut.ao - Math.pow(0.10, 1.32)) < 1e-9, 'ao=' + shut.ao);
  const open = bakePoint(fakeB({ macro: () => 1 }), pt({ m: fakeM({ noAO: false }) }));
  assert.equal(open.ao, 1);
});

test('shadow: open sky is pen-limited by the farthest tap, hard flag kills', () => {
  const open = bakePoint(fakeB({ shadow: true, macro: () => 1 }), pt());
  // pen = min over taps of 7.5*d/SUN_T = 7.5/9.8 (farthest tap binds, d=1)
  assert.ok(Math.abs(open.sh - (0.22 + 0.78 * (7.5 / 9.80))) < 1e-9, 'sh=' + open.sh);
  const prev = flags.softshadow;
  try {
    flags.softshadow = false;
    // L=[1,0,0], macro 0 everywhere -> first tap d<0.015 -> pen=0 -> hard 0.20
    const hard = bakePoint(fakeB({ shadow: true, macro: () => 0, L: [1, 0, 0] }), pt({ nx: 1, ny: 0, nz: 0 }));
    assert.equal(hard.sh, 0.20);
  } finally {
    flags.softshadow = prev;
  }
  assert.equal(flags.softshadow, true);
});

test('bakePoint applies weathering after mult (M2a synthesis order)', () => {
  // Weathering moved into finishPoint so the GPU path shares one synthesis;
  // sample.js push() only wires pre-baked ao/sh + writes buffers now.
  const lowNoise = C.noise2(0 * 0.31 + 1.7, 0 * 0.27 - 2.3, 311);
  const B = fakeB({ weather: {}, weatherMoss: [0.1, 0.2, 0.3] });
  const L = bakePoint(B, pt({ m: fakeM({ moss: 1 }) }));
  let mossAmt = 1 * 1 * (0.5 + 0.5 * (1 - 1)) * (0.35 + 0.65 * lowNoise);
  mossAmt = C.clamp(mossAmt * 0.78, 0, 0.78);
  const expect = 1.164 + (0.1 - 1.164) * mossAmt;
  assert.ok(Math.abs(L.r - expect) < 1e-9, 'r=' + L.r + ' expect=' + expect);
});

function tinyScene(extraMats, extraEmit, extra) {
  return Object.assign({
    id: 'baketest',
    label: 'baketest',
    sub: 'baketest',
    macro: function () { return 1; },
    mats: Object.assign({ ROCK: { color: '#808080', r: 0.1, a: 0.9 } }, extraMats || {}),
    light: [0, 1, 0],
    lightCol: '#ffffff',
    ambient: '#333333',
    emit: extraEmit || [{
      name: 'fixed', weight: 1, min: 8,
      fn: function (B, q) {
        for (var i = 0; i < q; i++) B.push(0, 1, 0, 0, 1, 0, 'ROCK');
      }
    }]
  }, extra || {});
}

test('build is deterministic across runs (RNG order preserved)', async () => {
  const s = tinyScene();
  const a = await build(s, 'seed', 8);
  const b = await build(s, 'seed', 8);
  assert.deepEqual(Array.from(a.col), Array.from(b.col));
  assert.equal(a.hash, b.hash);
  assert.equal(a.count, 8);
});

test('first-point col/rad/alp/pha follow the legacy draw sequence', async () => {
  const s = tinyScene();
  const cloud = await build(s, 'seed', 8);
  // emitter draws nothing; push draws per point: jit, rJit, aJit, pha
  const rng = C.mulberry32(C.fnv1a('baketest|seed|fixed|8'));
  const d0 = rng(), d1 = rng(), d2 = rng(), d3 = rng();
  const jit = 0.970 + d0 * 0.060;
  const c0 = C.hexLin('#808080');
  const ac = C.hexLin('#333333');
  const lr = 1 * 1.0 + ac[0] * 0.82; // kd=1 (key=1,sh=1,ao=1), ka=0.82
  for (let k = 0; k < 3; k++) {
    assert.ok(Math.abs(cloud.col[k] - c0[k] * lr * jit) < 1e-6, 'col[' + k + ']=' + cloud.col[k]);
  }
  assert.ok(Math.abs(cloud.rad[0] - 0.1 * (0.78 + d1 * 0.44)) < 1e-6, 'rad=' + cloud.rad[0]);
  assert.ok(Math.abs(cloud.alp[0] - 0.9 * (0.86 + d2 * 0.26)) < 1e-6, 'alp=' + cloud.alp[0]);
  assert.ok(Math.abs(cloud.pha[0] - d3 * C.TAU) < 1e-6, 'pha=' + cloud.pha[0]);
  // alb carries c0 + mult(=jit, no variance); ao combined as before
  assert.ok(Math.abs(cloud.alb[3] - jit) < 1e-6, 'alb mult=' + cloud.alb[3]);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(cloud.alb[k] - c0[k]) < 1e-6);
  assert.equal(cloud.ao[0], 1);
  assert.equal(cloud.aoCPU, null);
});

test('bake=both keeps ao/sh separate while ao stays combined', async () => {
  const s = tinyScene({ SHADE: { color: '#ffffff', r: 0.2, a: 1 } }, [{
    name: 'shade', weight: 1, min: 4, shadow: true,
    fn: function (B, q) {
      for (var i = 0; i < q; i++) B.push(0, 1, 0, 0, 1, 0, 'SHADE');
    }
  }]);
  s.macro = function () { return 0; };
  const cloud = await build(s, 'seed', 4, null, { bake: 'both' });
  assert.ok(cloud.aoCPU && cloud.shCPU, 'both-mode arrays present');
  for (let i = 0; i < 4; i++) {
    assert.ok(Math.abs(cloud.aoCPU[i] * cloud.shCPU[i] - cloud.ao[i]) < 1e-6,
      'i=' + i + ' ' + cloud.aoCPU[i] + '*' + cloud.shCPU[i] + ' vs ' + cloud.ao[i]);
    assert.ok(cloud.aoCPU[i] < 1 && cloud.shCPU[i] < 1, 'actually separated');
  }
});

test('shortfall clones carry alb/wx with identical rebuilds', async () => {
  const s = tinyScene(null, [
    {
      name: 'full', weight: 1, min: 6,
      fn: function (B, q) {
        for (var i = 0; i < q; i++) B.push(i * 0.01, 1, 0, 0, 1, 0, 'ROCK');
      }
    },
    {
      name: 'short', weight: 1, min: 6,
      fn: function (B, q) {
        for (var i = 0; i < 2; i++) B.push(9 + i * 0.01, 1, 0, 0, 1, 0, 'ROCK');
      }
    }
  ]);
  const a = await build(s, 'seed', 12);
  const b = await build(s, 'seed', 12);
  assert.equal(a.count, 12);
  assert.ok(a.fillStats.cloned > 0, 'clones happened: ' + a.fillStats.cloned);
  assert.deepEqual(Array.from(a.col), Array.from(b.col));
  assert.equal(a.hash, b.hash);
  // alb.w (mult >= 0.79 by construction) and wx postMul (exactly 1 here)
  // are structurally nonzero: a missing cloneRange copy leaves zeros and fails.
  for (let i = 0; i < 12; i++) {
    assert.ok(a.alb[i * 4 + 3] > 0.5, 'alb mult carried at ' + i);
    assert.strictEqual(a.wx[i * 4 + 2], 1, 'wx postMul carried at ' + i);
  }
  assert.deepEqual(Array.from(a.alb), Array.from(b.alb));
  assert.deepEqual(Array.from(a.wx), Array.from(b.wx));
});

test('moss weathers the base through build (moved order pin)', async () => {
  const s = tinyScene({ MOSS: { color: '#808080', r: 0.1, a: 0.9, moss: 1 } }, [{
    name: 'mossy', weight: 1, min: 2,
    fn: function (B, q) {
      for (var i = 0; i < q; i++) B.push(0, 1, 0, 0, 1, 0, 'MOSS');
    }
  }], { weather: { mossColor: '#3a5f2a' } });
  const C2 = (await import('../src/core/index.js')).C;
  const mossC = C2.hexLin('#3a5f2a');
  const cloud = await build(s, 'seed', 2);
  const lowNoise = C2.noise2(0 * 0.31 + 1.7, 0 * 0.27 - 2.3, 311);
  let mossAmt = 0.5 * (0.35 + 0.65 * lowNoise);
  mossAmt = C2.clamp(mossAmt * 0.78, 0, 0.78);
  const rng = C2.mulberry32(C2.fnv1a('baketest|seed|mossy|2'));
  const jit = 0.970 + rng() * 0.060;
  const c0 = C2.hexLin('#808080');
  const ac = C2.hexLin('#333333');
  const lr = 1 + ac[0] * 0.82;
  const base = c0[0] * lr * jit;
  const expect = base + (mossC[0] - base) * mossAmt;
  assert.ok(Math.abs(cloud.col[0] - expect) < 1e-6, 'col=' + cloud.col[0] + ' expect=' + expect);
  assert.ok(cloud.wx[0] > 0, 'wx mossAmt recorded');
});

test('surfaceKey folds backfaces unless doubleSided', () => {
  assert.equal(surfaceKey([0, 1, 0], 0, -1, 0, false), 0);
  assert.equal(surfaceKey([0, 1, 0], 0, -1, 0, true), 1);
  assert.equal(surfaceKey([0, 1, 0], 0, 1, 0, false), 1);
});

test('finishPoint with injected ao/sh equals bakePoint (M2a split)', () => {
  const mkB = () => fakeB();
  const P = pt({ m: fakeM({ glow: 0.5, vary: 0, strata: 0, bark: 0 }) });
  const r1 = bakePoint(mkB(), P);
  const key = surfaceKey([0, 1, 0], 0, 1, 0, false);
  const F = finishPoint(mkB(), P, P.m, P.c0, key, r1.ao, r1.sh);
  for (const k of ['r', 'g', 'b', 'jit', 'mult', 'glowG']) {
    assert.ok(Math.abs(F[k] - r1[k]) < 1e-12, k + ': ' + F[k] + ' vs ' + r1[k]);
  }
  // injected (GPU-style) ao/sh flow through the same synthesis
  const G = finishPoint(mkB(), P, P.m, P.c0, key, 0.5, 0.8);
  assert.ok(G.r < r1.r && G.r > 0, 'dimmer with weaker light: ' + G.r);
});

test('finishPoint honors precomputed noises (nz seam for the GPU path)', () => {
  const P = pt({ m: fakeM({ moss: 1, wear: 0.5 }) });
  const key = surfaceKey([0, 1, 0], 0, 1, 0, false);
  const mkB = () => fakeB({ weather: {}, weatherMoss: [0.1, 0.2, 0.3], weatherDust: [0.4, 0.3, 0.2] });
  const ref = finishPoint(mkB(), P, P.m, P.c0, key, 1, 1, null);
  // wrong noises must move the output (seam is live, not ignored)
  const G = finishPoint(mkB(), P, P.m, P.c0, key, 1, 1, { low: 0.999, high: 0.999, ero: 0.999 });
  assert.ok(Math.abs(G.r - ref.r) > 1e-6, 'nz=0.999 must differ: ' + G.r + ' vs ' + ref.r);
  // float32-rounded true noises must match to < 1e-6 (seam is exact)
  const C2 = C;
  const nz = {
    low: Math.fround(C2.noise2(0 * 0.31 + 1.7, 0 * 0.27 - 2.3, 311)),
    high: Math.fround(C2.noise2(0 * 1.17 - 4.1, 0 * 1.13 + 7.7, 503)),
    ero: Math.fround(C2.noise2(0 * 0.74 + 8.3, 0 * 0.69 - 5.6, 701))
  };
  const H = finishPoint(mkB(), P, P.m, P.c0, key, 1, 1, nz);
  assert.ok(Math.abs(H.r - ref.r) < 1e-6 && Math.abs(H.mult - ref.mult) < 1e-9,
    'f32 noises match: ' + H.r + ' vs ' + ref.r);
});
