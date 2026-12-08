/* field.test.mjs — P2: voxel density field JS reference.
   Pure node, no browser: mass conservation, trilinear consistency, and the
   fixed-point quantization model the TSL mirror must match (<1%).
   The live TSL-vs-reference check runs in the browser (dev/probe.js
   fieldMatch step) where WebGPU exists; node --test stays deterministic. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { scatterDensity, sampleField, SUN_MARCH, FIXED_SCALE } from '../src/gen/field.js';
import { SUN_T } from '../src/gen/bakeTerms.js';

const BOUNDS = { min: [-1, -1, -1], max: [1, 1, 1] };
const RES = 0.25;

function oneSplat(rad, alp) {
  return { center: new Float32Array([0, 0, 0]), rad: new Float32Array([rad]), alp: new Float32Array([alp]) };
}

test('SUN_MARCH reuses the SUN_T march table', () => {
  assert.deepEqual(SUN_MARCH, SUN_T);
});

test('single splat conserves area-weighted mass', () => {
  const { field, nx, ny, nz } = scatterDensity(oneSplat(0.5, 1.0), BOUNDS, RES);
  assert.equal(nx, 8); assert.equal(ny, 8); assert.equal(nz, 8);
  let total = 0;
  for (let i = 0; i < field.length; i++) total += field[i];
  const w = 1.0 * Math.PI * Math.pow(0.339 * 0.5 * 2.95, 2);
  assert.ok(Math.abs(total - w) / w < 0.05, 'total=' + total + ' expect=' + w);
});

test('trilinear sample peaks at the splat center, ~0 far away', () => {
  const { field } = scatterDensity(oneSplat(0.5, 1.0), BOUNDS, RES);
  const dims = { nx: 8, ny: 8, nz: 8 };
  const atCenter = sampleField(field, dims, BOUNDS, 0, 0, 0);
  let max = 0;
  for (let i = 0; i < field.length; i++) max = Math.max(max, field[i]);
  assert.ok(atCenter >= max * (1 - 1e-9), 'center=' + atCenter + ' max=' + max);
  const far = sampleField(field, dims, BOUNDS, 0.99, 0.99, 0.99);
  assert.ok(far < 1e-12, 'far=' + far);
});

test('footprint scatter reaches two cells out (not point-collapsed)', () => {
  const { field } = scatterDensity(oneSplat(0.5, 1.0), BOUNDS, RES);
  const dims = { nx: 8, ny: 8, nz: 8 };
  const twoOut = sampleField(field, dims, BOUNDS, 0.5, 0, 0);
  assert.ok(twoOut > 0, 'two cells out must carry splat mass, got ' + twoOut);
});

test('u32 fixed-point quantization meets the error budget', () => {
  const pts = {
    center: new Float32Array([0, 0, 0, 0.2, 0.1, -0.3, -0.4, 0.5, 0.2]),
    rad: new Float32Array([0.5, 0.3, 0.2]),
    alp: new Float32Array([1.0, 0.8, 0.6])
  };
  const { field } = scatterDensity(pts, BOUNDS, RES);
  const Q = 1 / FIXED_SCALE;
  let checked = 0;
  for (let i = 0; i < field.length; i++) {
    if (field[i] === 0) continue;
    checked++;
    const q = Math.round(field[i] * FIXED_SCALE) / FIXED_SCALE;
    if (field[i] >= 50 * Q) {
      assert.ok(Math.abs(q - field[i]) / field[i] < 0.01, 'tap ' + i + ' rel');
    } else {
      assert.ok(Math.abs(q - field[i]) <= 0.5 * Q + 1e-12, 'tap ' + i + ' abs');
    }
  }
  assert.ok(checked > 0, 'taps covered');
});
