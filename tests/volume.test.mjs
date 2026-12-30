/* volume.test.mjs — M3.2 runtime sun-transmittance volume (pure JS).
   Node-only, deterministic. The independent oracle is the uniform-field case:
   with a constant density d everywhere, tau collapses to d * (last SUN_MARCH
   tap) because the taps accumulate deltas, so T must be exp(-9.8 d) in every
   cell regardless of clamping. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  volumeBounds, pointsInVolume, volumeDensity, sunTransmittance,
  buildSunVolume, sampleVolume, VOLUME_RES, volumeResFor
} from '../src/gen/volume.js';
import { gridDims, SUN_MARCH, SIGMA, CUTOFF } from '../src/gen/field.js';

const BOX = { min: [-4, -4, -4], max: [4, 4, 4] };
const RES = 0.5;
const DIMS = gridDims(BOX, RES);

function pts(list) {
  const center = new Float32Array(list.length * 3);
  const rad = new Float32Array(list.length);
  const alp = new Float32Array(list.length);
  list.forEach((p, i) => {
    center[i * 3] = p[0]; center[i * 3 + 1] = p[1]; center[i * 3 + 2] = p[2];
    rad[i] = p[3]; alp[i] = p[4];
  });
  return { center, rad, alp };
}

test('volumeBounds pads scene.bounds into an AABB', () => {
  const scene = { bounds: { cx: 1, cz: -2, radius: 16, yMin: -3.7, yMax: 23.5 } };
  const b = volumeBounds(scene, 2.0);
  assert.deepEqual(b.min, [1 - 18, -5.7, -2 - 18]);
  assert.deepEqual(b.max, [1 + 18, 25.5, -2 + 18]);
  assert.throws(() => volumeBounds({}, 2.0), /bounds/);
});

test('pointsInVolume drops what cannot deposit, keeps border-reaching splats', () => {
  const reach = CUTOFF * SIGMA * 0.5 + RES;
  const p = pts([
    [0, 0, 0, 0.5, 1],              // interior
    [3.9 + reach * 0.5, 0, 0, 0.5, 1], // just inside the reach band
    [3.9 + reach * 1.5, 0, 0, 0.5, 1], // outside the reach band
    [0, 0, -60, 1.25, 0.4]          // FAR ridge
  ]);
  const f = pointsInVolume(p, BOX, RES);
  assert.equal(f.count, 2);
  assert.equal(f.dropped, 2);
  assert.deepEqual([f.center[0], f.center[1], f.center[2]], [0, 0, 0]);
  assert.equal(f.rad[1], 0.5);
});

test('volumeDensity conserves interior mass and matches the unfiltered scatter', () => {
  const p = pts([[0.3, -0.2, 0.1, 0.5, 1.0]]);
  const g = volumeDensity(p, BOX, RES);
  assert.deepEqual([g.nx, g.ny, g.nz], [DIMS.nx, DIMS.ny, DIMS.nz]);
  let total = 0;
  for (let i = 0; i < g.field.length; i++) total += g.field[i];
  const w = 1.0 * Math.PI * Math.pow(SIGMA * 0.5 * CUTOFF, 2);
  assert.ok(Math.abs(total - w) / w < 0.05, `total=${total} expect=${w}`);
  assert.equal(g.kept, 1);
  assert.equal(g.dropped, 0);
});

test('sunTransmittance of an empty field is exactly 1 everywhere', () => {
  const field = new Float32Array(DIMS.nx * DIMS.ny * DIMS.nz);
  const T = sunTransmittance(field, DIMS, BOX, [0, 1, 0]);
  assert.equal(T.length, field.length);
  for (let i = 0; i < T.length; i++) assert.equal(T[i], 1);
});

test('uniform density integrates to exp(-d * last SUN_MARCH tap)', () => {
  const d = 0.02;
  const field = new Float32Array(DIMS.nx * DIMS.ny * DIMS.nz).fill(d);
  const expect = Math.exp(-d * SUN_MARCH[SUN_MARCH.length - 1]);
  for (const sun of [[0, 1, 0], [0.6, 0.8, 0], [0, 0, -1]]) {
    const T = sunTransmittance(field, DIMS, BOX, sun);
    for (let i = 0; i < T.length; i++) {
      assert.ok(Math.abs(T[i] - expect) < 1e-5, `cell ${i} sun ${sun} T=${T[i]} expect=${expect}`);
    }
  }
});

test('a blob shadows what is downstream of the sun and nothing upstream', () => {
  const p = pts([[0, 0, 0, 0.5, 1.0]]);
  const g = volumeDensity(p, BOX, RES);
  const dims = { nx: g.nx, ny: g.ny, nz: g.nz };
  const up = sunTransmittance(g.field, dims, BOX, [0, 1, 0]);
  const vol = { T: up, nx: g.nx, ny: g.ny, nz: g.nz, bounds: BOX };
  /* downstream (below the blob, within the 9.8-unit march) is shadowed */
  assert.ok(sampleVolume(vol, 0, -2, 0) < 0.999, 'below blob must be shadowed');
  /* upstream (above the blob) is lit */
  assert.ok(sampleVolume(vol, 0, 2, 0) > 0.999, 'above blob must be lit');
  /* lateral cells are lit */
  assert.ok(sampleVolume(vol, 3, 0, 0) > 0.999, 'side must be lit');

  const down = sunTransmittance(g.field, dims, BOX, [0, -1, 0]);
  const vol2 = { T: down, nx: g.nx, ny: g.ny, nz: g.nz, bounds: BOX };
  assert.ok(sampleVolume(vol2, 0, 2, 0) < 0.999, 'sun flipped: above blob shadowed');
  assert.ok(sampleVolume(vol2, 0, -2, 0) > 0.999, 'sun flipped: below blob lit');
});

test('transmittance is finite and stays in (0,1]', () => {
  const p = pts([[0, 0, 0, 0.5, 1.0], [1, 1, 1, 0.4, 0.9], [-2, 0.5, 1, 0.3, 0.7]]);
  const g = volumeDensity(p, BOX, RES);
  const T = sunTransmittance(g.field, { nx: g.nx, ny: g.ny, nz: g.nz }, BOX, [0.3, 0.9, 0.3]);
  let lo = 1, hi = 0;
  for (let i = 0; i < T.length; i++) {
    assert.ok(Number.isFinite(T[i]), `cell ${i} not finite`);
    if (T[i] < lo) lo = T[i];
    if (T[i] > hi) hi = T[i];
  }
  assert.ok(lo > 0, `min=${lo}`);
  assert.ok(hi <= 1, `max=${hi}`);
  assert.ok(lo < hi, 'volume must not be flat');
});

test('buildSunVolume wires density + transmittance and drops the FAR tail', () => {
  const p = pts([[0, 0, 0, 0.5, 1.0], [0, 0, 80, 1.25, 0.4]]);
  const scene = { bounds: { cx: 0, cz: 0, radius: 4, yMin: -4, yMax: 4 } };
  const b = volumeBounds(scene, 0);
  const vol = buildSunVolume(p, b, [0, 1, 0], RES);
  assert.equal(vol.kept, 1);
  assert.equal(vol.dropped, 1);
  assert.deepEqual([vol.nx, vol.ny, vol.nz], [16, 16, 16]);
  assert.equal(vol.T.length, vol.field.length);
  assert.ok(sampleVolume(vol, 0, -1.5, 0) < 0.999);
  assert.equal(vol.res, RES);
  assert.equal(VOLUME_RES, 0.5);
});

test('auto res: >70 span defaults to 1.0, explicit RES on small box unchanged', () => {
  const BIG = { min: [-55, -4, -55], max: [55, 25, 55] };
  const p = pts([[0, 0, 0, 0.5, 1.0]]);
  assert.equal(volumeResFor(BIG), 1.0);
  assert.equal(volumeResFor(BOX), 0.5);
  const g = volumeDensity(p, BIG);
  const dims1 = gridDims(BIG, 1.0);
  assert.deepEqual([g.nx, g.ny, g.nz], [dims1.nx, dims1.ny, dims1.nz]);
  const gExplicit = volumeDensity(p, BOX, RES);
  assert.deepEqual([gExplicit.nx, gExplicit.ny, gExplicit.nz], [DIMS.nx, DIMS.ny, DIMS.nz]);
  const vol = buildSunVolume(p, BIG, [0, 1, 0]);
  assert.equal(vol.res, 1.0);
  assert.deepEqual([vol.nx, vol.ny, vol.nz], [dims1.nx, dims1.ny, dims1.nz]);
  assert.equal(VOLUME_RES, 0.5);
});
