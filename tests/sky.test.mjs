/* sky.test.mjs — skyParams defaults + JS mirror terms. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { skyParams, sunDiscAmount, moonDiscAmount, sunDirFromAzEl, resolveSunDir } from '../src/render/sky/skyParams.js';
import { sdf } from '../src/art/sdf/index.js';

test('erdtree sun defaults to light dir, disc 0.18, shaft 0.10', () => {
  const p = skyParams(sdf.scenes.erdtree);
  const want = sdf.scenes.erdtree.light;
  assert.ok(Math.hypot(...p.sunDir) - 1 < 1e-12);
  assert.ok(Math.hypot(p.sunDir[0] - want[0], p.sunDir[1] - want[1], p.sunDir[2] - want[2]) < 1e-9);
  assert.equal(p.sunDisc, 0.18);
  assert.equal(p.shaft, 0.10);
  assert.equal(p.exposure, 1.14);
});

test('limgrave moon visible (i=0.82), shaft 0, caelid moon intensity 0', () => {
  assert.equal(skyParams(sdf.scenes.limgrave).moonI, 0.82);
  assert.equal(skyParams(sdf.scenes.limgrave).shaft, 0);
  assert.equal(skyParams(sdf.scenes.caelid).moonI, 0);
});

test('sun/moon disc mirrors match legacy smoothsteps', () => {
  assert.equal(sunDiscAmount(0), 1);
  assert.equal(sunDiscAmount(1), 0);
  assert.ok(sunDiscAmount(0.06) > 0.8 && sunDiscAmount(0.06) < 1);
  assert.equal(moonDiscAmount(0, 0.07), 1);
  assert.equal(moonDiscAmount(1, 0.07), 0);
});

test('grade + fog mirror applySky defaults', () => {
  const p = skyParams(sdf.scenes.erdtree);
  assert.deepEqual(p.gradeWB, [1.02, 1.00, 0.98]);
  assert.deepEqual(p.gradeSh, [0.88, 0.94, 1.10]);
  assert.deepEqual(p.fogHeight, { base: -0.6, density: 0.006, falloff: 0.22, strength: 0.52 });
});

test('sunDirFromAzEl: az from +z toward +x, el from horizon', () => {
  const up = sunDirFromAzEl(0, 90);
  assert.ok(Math.abs(up[0]) < 1e-12 && Math.abs(up[1] - 1) < 1e-12 && Math.abs(up[2]) < 1e-12);
  const d = sunDirFromAzEl(90, 0);
  assert.ok(Math.abs(d[0] - 1) < 1e-12 && Math.abs(d[1]) < 1e-12 && Math.abs(d[2]) < 1e-12);
  assert.ok(Math.abs(Math.hypot(...sunDirFromAzEl(37, 24)) - 1) < 1e-12);
});

test('resolveSunDir defaults to scene light, overrides win per-axis', () => {
  const scene = sdf.scenes.erdtree;
  const base = resolveSunDir(scene, null);
  assert.ok(Math.abs(Math.hypot(...base) - 1) < 1e-12);
  assert.deepEqual(resolveSunDir(scene, {}), base);
  const full = resolveSunDir(scene, { azimuth: 90, elevation: 0 });
  assert.ok(Math.abs(full[0] - 1) < 1e-9 && Math.abs(full[1]) < 1e-9 && Math.abs(full[2]) < 1e-9);
  const partial = resolveSunDir(scene, { azimuth: 90 });
  assert.ok(Math.abs(partial[1] - base[1]) < 1e-9, 'elevation kept: ' + partial);
  assert.ok(Math.abs(Math.atan2(partial[0], partial[2]) * 180 / Math.PI - 90) < 1e-6,
    'azimuth applied: ' + partial);
});

test('skyParams(scene, {sunDir}) overrides the sun, moon follows', () => {
  const p = skyParams(sdf.scenes.erdtree, { sunDir: [0, 1, 0] });
  assert.deepEqual(p.sunDir, [0, 1, 0]);
  const q = skyParams(sdf.scenes.erdtree);
  assert.notDeepEqual(q.sunDir, [0, 1, 0]);
});
