/* bake.test.mjs — M2.1: bakeTerms constants + bakeCPU formula/RNG pins.
   Pure, no browser. The formula cases pin v4 §6 M2.1 synthesis order
   (glow modifies light, then mult, then weathering) and the RNG discipline
   (jit drawn exactly once, before rJit/aJit/pha which stay in sample.js). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { C } from '../src/core/index.js';
import { flags } from '../src/core/flags.js';
import { bakePoint } from '../src/gen/bakeCPU.js';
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

test('moss/weathering lives in sample.js, not bakePoint (split boundary)', () => {
  // bakePoint returns the pre-weather base; sample.js applies moss/dust/
  // wear/erosion/wetness byte-identically (Task 2 pins it through build()).
  const B = fakeB({ weather: {}, weatherMoss: [0.1, 0.2, 0.3] });
  const L = bakePoint(B, pt({ m: fakeM({ moss: 1 }) }));
  assert.ok(Math.abs(L.r - 1.164) < 1e-9, 'base r=' + L.r);
});
