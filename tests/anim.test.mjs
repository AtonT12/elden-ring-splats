/* anim.test.mjs — M5.0 pure-logic gates for animation modes 6/7/8, the
   sortPosition -> animCPU delegation, and the supporting M5.0 wiring
   (opts.only, hash2, material fx/detail, tier detail). */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ANIM, animCPU } from '../src/gen/anim.js';
import { build, sortPosition } from '../src/gen/sample.js';
import { normalize } from '../src/art/materials.js';
import { TIERS } from '../src/render/tiers.js';

const TAU6 = 6.2831853;

function cloud(mode, ph, x, y, z) {
  return {
    pos: new Float32Array([x, y, z]),
    ani: new Float32Array([mode]),
    pha: new Float32Array([ph]),
    count: 1
  };
}

function run(mode, ph, x, y, z, t) {
  const out = [0, 0, 0];
  animCPU(cloud(mode, ph, x, y, z), 0, t, out);
  return out;
}

/* Inputs live in Float32Array (pos/pha), so oracle comparisons use the
   same 1e-6 tolerance as phase5 rather than double-precision equality. */
function close(actual, expected, eps = 1e-6) {
  assert.ok(Math.abs(actual - expected) < eps, `${actual} != ${expected}`);
}

test('M5.0 ANIM entries: leaf/grass/cloth values pinned, old table untouched', () => {
  assert.deepEqual(ANIM.leaf, {
    xAmp: 0.10, zAmp: 0.07, rate: 1.25, yScale: 0.60,
    gustFreq: 0.21, gustSpeed: 0.35, gustAmp: 0.85
  });
  assert.deepEqual(ANIM.grass, {
    xAmp: 0.16, zAmp: 0.11, rate: 2.10,
    gustFreq: 0.17, gustSpeed: 0.42, gustAmp: 1.00
  });
  assert.deepEqual(ANIM.cloth, { amp: 0.085, rate: 2.60, kx: 3.10, ky: 2.20 });
  assert.deepEqual(ANIM.mote, {
    tRate: 0.045, phScale: 0.159, rise: 5.0, riseBias: -1.0,
    xAmp: 0.16, xRate: 0.5, zAmp: 0.16, zRate: 0.43, zPh: 1.7
  });
  assert.deepEqual(ANIM.rain, { fall: 11.0, phScale: 4.0, wrap: 16.0 });
  assert.deepEqual(ANIM.ember, { sink: 0.55, phScale: 1.3, wrap: 2.2, xAmp: 0.22, xRate: 0.7 });
  assert.deepEqual(ANIM.frond, { xAmp: 0.07, xRate: 1.7, yScale: 2.0 });
  assert.deepEqual(ANIM.bob, { yAmp: 0.14, yRate: 0.8 });
});

test('animNode.js imports the same ANIM table and mirrors modes 6/7/8 (source assert)', () => {
  const src = fs.readFileSync(new URL('../src/gen/animNode.js', import.meta.url), 'utf8');
  assert.match(src, /import\s*\{[^}]*\bANIM\b[^}]*\}\s*from\s*'\.\/anim\.js'/);
  for (const mode of [6, 7, 8]) {
    assert.match(src, new RegExp(`mode\\.equal\\(${mode}\\)`), `animNode missing mode ${mode}`);
  }
  assert.match(src, /ANIM\.leaf/);
  assert.match(src, /ANIM\.grass/);
  assert.match(src, /ANIM\.cloth/);
});

test('modes 6/7/8: pha=0 (root / top edge) means exactly zero displacement', () => {
  for (const mode of [6, 7, 8]) {
    for (const t of [0, 1.3, 7.9]) {
      const r = run(mode, 0, 2, -1, 3, t);
      assert.equal(r[0], 2, `mode ${mode} t=${t} x`);
      assert.equal(r[1], -1, `mode ${mode} t=${t} y`);
      assert.equal(r[2], 3, `mode ${mode} t=${t} z`);
    }
  }
});

test('mode 6 oracle: gust travelling wave times pha-weighted sway', () => {
  const lf = ANIM.leaf;
  const cases = [
    { ph: 0.7, x: 2, y: 3, z: -1, t: 1.7 },
    { ph: 1.0, x: -4, y: 0.5, z: 2.5, t: 0.2 },
    { ph: 0.3, x: 0, y: -2, z: 0, t: 4.1 }
  ];
  for (const c of cases) {
    const g = 0.5 + 0.5 * Math.sin(c.x * lf.gustFreq + c.z * lf.gustFreq * 0.7 - c.t * lf.gustSpeed);
    const s = Math.sin(c.t * lf.rate + c.y * lf.yScale + c.ph * TAU6) * c.ph * (0.35 + g * lf.gustAmp);
    const r = run(6, c.ph, c.x, c.y, c.z, c.t);
    close(r[0], c.x + s * lf.xAmp);
    close(r[1], c.y);
    close(r[2], c.z + s * lf.zAmp);
  }
});

test('mode 7 oracle: gust travelling wave times pha-weighted lean', () => {
  const gr = ANIM.grass;
  const cases = [
    { ph: 0.8, x: 1.5, y: 0.4, z: 2.0, t: 1.3 },
    { ph: 1.0, x: -3, y: 2, z: -2, t: 0.6 },
    { ph: 0.25, x: 5, y: -1, z: 4, t: 3.3 }
  ];
  for (const c of cases) {
    const g = 0.5 + 0.5 * Math.sin(c.x * gr.gustFreq + c.z * gr.gustFreq * 0.7 - c.t * gr.gustSpeed);
    const s = Math.sin(c.t * gr.rate + c.ph * TAU6) * c.ph * (0.30 + g * gr.gustAmp);
    const r = run(7, c.ph, c.x, c.y, c.z, c.t);
    close(r[0], c.x + s * gr.xAmp);
    close(r[1], c.y);
    close(r[2], c.z + s * gr.zAmp);
  }
});

test('mode 8 oracle: travelling wave along x/y, fixed world-xz direction, no y motion', () => {
  const cl = ANIM.cloth;
  const cases = [
    { ph: 0.9, x: 1.2, y: 0.5, z: -0.7, t: 0.3 },
    { ph: 1.0, x: -2, y: 3, z: 4, t: 2.2 },
    { ph: 0.4, x: 0, y: 0, z: 0, t: 1.0 }
  ];
  for (const c of cases) {
    const w = Math.sin(c.t * cl.rate + c.x * cl.kx + c.y * cl.ky) * c.ph * cl.amp;
    const r = run(8, c.ph, c.x, c.y, c.z, c.t);
    close(r[0], c.x + w);
    close(r[1], c.y);
    close(r[2], c.z + w);
  }
});

test('pha is the amplitude weight: displacement is proportional to pha', () => {
  /* Mode 8 has no pha inside its sine, so proportionality is direct.
     Coordinates are exact in float32, so centre comparisons stay exact. */
  const x = 1.25, y = 0.5, z = -0.75, t = 0.3;
  const free = run(8, 1, x, y, z, t);
  const mid = run(8, 0.5, x, y, z, t);
  assert.ok(Math.abs(free[0] - x) > 0.01, 'mode 8 free-edge displacement must be observable');
  close(mid[0] - x, (free[0] - x) / 2, 1e-6);
  close(mid[2] - z, (free[2] - z) / 2, 1e-6);
  /* Top edge (pha=0) sits still; free edge (pha=1) moves the most. */
  assert.equal(run(8, 0, x, y, z, t)[0], x);
  assert.ok(Math.abs(free[0] - x) > Math.abs(mid[0] - x));

  /* Modes 6/7 also carry pha inside the sine phase, so isolate the outer
     pha multiplier by compensating t (keeps the sine term fixed) and x
     (keeps the gust term fixed): displacement must then scale with pha. */
  const lf = ANIM.leaf, ph1 = 0.25, ph2 = 1.0, t1 = 1.0, x1 = 2;
  const dt6 = -(ph2 - ph1) * TAU6 / lf.rate;
  const x2of6 = x1 + dt6 * lf.gustSpeed / lf.gustFreq;
  const a6 = run(6, ph1, x1, 3, -1, t1);
  const b6 = run(6, ph2, x2of6, 3, -1, t1 + dt6);
  const d6a = a6[0] - x1, d6b = b6[0] - x2of6;
  assert.ok(Math.abs(d6a) > 1e-4, 'mode 6 compensated displacement must be observable');
  assert.ok(Math.abs(d6b / d6a - 4) < 1e-4, `mode 6 disp ratio ${d6b / d6a} != 4`);

  const gr = ANIM.grass;
  const dt7 = -(ph2 - ph1) * TAU6 / gr.rate;
  const x2 = x1 + dt7 * gr.gustSpeed / gr.gustFreq;
  const a7 = run(7, ph1, x1, 0.4, -1, t1);
  const b7 = run(7, ph2, x2, 0.4, -1, t1 + dt7);
  const d7a = a7[0] - x1, d7b = b7[0] - x2;
  assert.ok(Math.abs(d7a) > 1e-4, 'mode 7 compensated displacement must be observable');
  assert.ok(Math.abs(d7b / d7a - 4) < 1e-4, `mode 7 disp ratio ${d7b / d7a} != 4`);
});

test('gust is a world-xz travelling wave: advancing t along +(1, 0.7) keeps the gust factor', () => {
  /* Extract the gust factor by dividing out the (known, non-zero) sway sine:
     mode 6 -> 0.35 + g*0.85, mode 7 -> 0.30 + g*1.00. */
  const gust6 = (x, z, t) => {
    const lf = ANIM.leaf, ph = 0.8, y = 2;
    const r = run(6, ph, x, y, z, t);
    const s = Math.sin(t * lf.rate + y * lf.yScale + ph * TAU6);
    assert.ok(Math.abs(s) > 0.1, 'mode 6 extraction sine must be non-zero');
    return (r[0] - x) / (s * ph * lf.xAmp);
  };
  const gust7 = (x, z, t) => {
    const gr = ANIM.grass, ph = 0.8, y = 0.4;
    const r = run(7, ph, x, y, z, t);
    const s = Math.sin(t * gr.rate + ph * TAU6);
    assert.ok(Math.abs(s) > 0.1, 'mode 7 extraction sine must be non-zero');
    return (r[0] - x) / (s * ph * gr.xAmp);
  };
  /* Mode 7: +x shift matching a time advance (unchanged phase ...).
     Wavevector is (gustFreq, 0.7*gustFreq), so the wave travels toward
     +x/+z as t grows: point (x + speed*dt/freq, z, t+dt) has the same gust. */
  const dt7 = 0.9;
  const base7 = gust7(1.5, 2.0, 1.3);
  close(gust7(1.5 + ANIM.grass.gustSpeed * dt7 / ANIM.grass.gustFreq, 2.0, 1.3 + dt7), base7, 1e-5);
  close(gust7(1.5, 2.0 + ANIM.grass.gustSpeed * dt7 / (ANIM.grass.gustFreq * 0.7), 1.3 + dt7), base7, 1e-5);
  assert.ok(Math.abs(gust7(1.5 + ANIM.grass.gustSpeed * dt7 / ANIM.grass.gustFreq, 2.0, 1.3) - base7) > 0.05,
    'same-t spatial shift must change the gust (it is not a constant)');
  /* Mode 6 shares the same gust shape (own freq/speed constants). */
  const dt6 = 0.9;
  const base6 = gust6(1.5, 2.0, 1.3);
  close(gust6(1.5 + ANIM.leaf.gustSpeed * dt6 / ANIM.leaf.gustFreq, 2.0, 1.3 + dt6), base6, 1e-5);
  close(gust6(1.5, 2.0 + ANIM.leaf.gustSpeed * dt6 / (ANIM.leaf.gustFreq * 0.7), 1.3 + dt6), base6, 1e-5);
  assert.ok(Math.abs(gust6(1.5 + ANIM.leaf.gustSpeed * dt6 / ANIM.leaf.gustFreq, 2.0, 1.3) - base6) > 0.05);
});

test('sortPosition delegates to animCPU pointwise (modes 0-8) and passes the centre through when not animating', () => {
  const cases = [
    [1.5, -2, 3.25], [0, 0, 0], [-7, 4.5, -1]
  ];
  for (let mode = 0; mode <= 8; mode++) {
    for (const [x, y, z] of cases) {
      const c = cloud(mode, 0.37, x, y, z);
      for (const t of [0, 1.7, 9.3]) {
        const expected = [0, 0, 0];
        animCPU(c, 0, t, expected);
        const got = sortPosition(c, 0, t, true);
        for (let k = 0; k < 3; k++) assert.equal(got[k], expected[k], `mode ${mode} t=${t} axis ${k}`);
        const still = sortPosition(c, 0, t, false);
        assert.equal(still[0], x);
        assert.equal(still[1], y);
        assert.equal(still[2], z);
      }
    }
  }
  /* Non-zero indices: the delegate must respect the point index. */
  const multi = {
    pos: new Float32Array([0, 0, 0, 2, -1, 3, -4, 5, 6]),
    ani: new Float32Array([6, 7, 8]),
    pha: new Float32Array([0, 0.5, 1]),
    count: 3
  };
  for (let i = 0; i < 3; i++) {
    const expected = [0, 0, 0];
    animCPU(multi, i, 2.4, expected);
    const got = sortPosition(multi, i, 2.4, true);
    for (let k = 0; k < 3; k++) assert.equal(got[k], expected[k], `index ${i} axis ${k}`);
    const still = sortPosition(multi, i, 2.4, 0);
    assert.equal(still[0], multi.pos[i * 3]);
    assert.equal(still[1], multi.pos[i * 3 + 1]);
    assert.equal(still[2], multi.pos[i * 3 + 2]);
  }
});

test('modes 1-5 keep their legacy semantics', () => {
  const mod = (a, b) => a - b * Math.floor(a / b);
  const fract = (v) => v - Math.floor(v);
  // mode 0: raw centre
  assert.deepEqual(run(0, 0.5, 1, 2, 3, 10), [1, 2, 3]);
  // mode 5: y += sin(t*0.8+ph)*0.14
  close(run(5, 0.5, 0, 0, 0, 1.0)[1], Math.sin(1.0 * 0.8 + 0.5) * 0.14, 1e-6);
  // mode 4: x += sin(t*1.7+y*2+ph)*0.07
  close(run(4, 0.2, 1, 2, 3, 1.0)[0], 1 + Math.sin(1.0 * 1.7 + 2 * 2.0 + 0.2) * 0.07, 1e-6);
  // mode 3: y -= mod(t*0.55+ph*1.3,2.2); x += sin(t*0.7+ph)*0.22
  const r3 = run(3, 0.1, 0, 5, 0, 2.0);
  close(r3[1], 5 - mod(2.0 * 0.55 + 0.1 * 1.3, 2.2), 1e-6);
  close(r3[0], Math.sin(2.0 * 0.7 + 0.1) * 0.22, 1e-6);
  // mode 1: fract rise + x/z wobble
  const r1 = run(1, 0.3, 0, 0, 0, 2.0);
  close(r1[1], fract(2.0 * 0.045 + 0.3 * 0.159) * 5.0 - 1.0, 1e-6);
  close(r1[0], Math.sin(2.0 * 0.5 + 0.3) * 0.16, 1e-6);
  close(r1[2], Math.cos(2.0 * 0.43 + 0.3 * 1.7) * 0.16, 1e-6);
  // mode 2 wraps into [0,16)
  const r2y = run(2, 0.4, 0, 3, 0, 10.0)[1];
  assert.ok(r2y >= 0 && r2y < 16);
  close(r2y, mod(3 - 10.0 * 11.0 + 0.4 * 4.0, 16.0), 1e-6);
});

test('materials normalize clamps fx/detail to [0,1] with 0 defaults; tiers carry the detail gate', () => {
  const set = normalize({
    W: { color: '#ffffff', fx: 1, detail: 0.6 },
    X: { color: '#ffffff', fx: 7, detail: -2 },
    Y: { color: '#ffffff' }
  });
  assert.equal(set.byKey.W.fx, 1);
  assert.equal(set.byKey.W.detail, 0.6);
  assert.equal(set.byKey.X.fx, 1);
  assert.equal(set.byKey.X.detail, 0);
  assert.equal(set.byKey.Y.fx, 0);
  assert.equal(set.byKey.Y.detail, 0);
  assert.deepEqual(TIERS.map((r) => r.detail), [0, 0, 0, 1, 1]);
});

function twoEmitterScene() {
  return {
    id: 'anim-only',
    macro: () => 1,
    mats: {
      A: { color: '#808080', r: 0.1, a: 1 },
      B: { color: '#404040', r: 0.1, a: 1 }
    },
    light: [0, 1, 0], lightCol: '#ffffff', ambient: '#333333',
    emit: [
      { name: 'aonly', weight: 1, fn: (b, n) => { for (let i = 0; i < n; i++) b.push(i * 0.5, 1, 5, 0, 1, 0, 'A', 1, 1, 6, 0.5); } },
      { name: 'bother', weight: 1, fn: (b, n) => { for (let i = 0; i < n; i++) b.push(i * 0.5, 2, 6, 0, 1, 0, 'B', 1, 1, 0, 0.25); } }
    ]
  };
}

test('finish() adds a deterministic hash2 without disturbing hash/radHash', async () => {
  const a = await build(twoEmitterScene(), 'seed', 40);
  const b = await build(twoEmitterScene(), 'seed', 40);
  assert.match(a.hash, /^[0-9A-F]{8}$/);
  assert.match(a.radHash, /^[0-9A-F]{8}$/);
  assert.match(a.hash2, /^[0-9A-F]{8}$/);
  assert.equal(b.hash, a.hash);
  assert.equal(b.radHash, a.radHash);
  assert.equal(b.hash2, a.hash2);
});

test('createBuilder opts.only zeroes other quotas without changing order or the kept emitter stream', async () => {
  const full = await build(twoEmitterScene(), 'seed', 40);
  const only = await build(twoEmitterScene(), 'seed', 40, null, { only: ['aonly'] });
  const per = Object.fromEntries(only.fillStats.perEmitter.map((r) => [r.name, r]));
  assert.ok(per.aonly.quota > 0);
  assert.equal(per.aonly.produced, per.aonly.quota);
  assert.equal(per.bother.quota, 0);
  assert.equal(per.bother.produced, 0);
  /* The kept emitter is built with the same quota and the same seeded RNG
     stream as in the full build: its leading points are identical. */
  const n = per.aonly.produced;
  for (let i = 0; i < n * 3; i++) assert.equal(only.pos[i], full.pos[i], `pos[${i}]`);
  /* Everything present (including finish() safety clones) is material A. */
  for (let i = 0; i < only.count; i++) assert.equal(only.mat[i], 0, `mat[${i}]`);
});
