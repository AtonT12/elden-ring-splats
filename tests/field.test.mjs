/* field.test.mjs — P2: voxel density field JS reference.
   Pure node, no browser: mass conservation, trilinear consistency, and the
   fixed-point quantization model the TSL mirror must match (<1%).
   The live TSL-vs-reference check runs in the browser (dev/probe.js
   fieldMatch step) where WebGPU exists; node --test stays deterministic. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { scatterDensity, sampleField, SUN_MARCH, FIXED_SCALE, boundsFromCloud, fieldRes } from '../src/gen/field.js';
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

test('boundsFromCloud pads the cloud AABB', async () => {
  const { build } = await import('../src/gen/sample.js');
  const { boundsFromCloud } = await import('../src/gen/field.js');
  const scene = {
    id: 'b', label: 'b', sub: 'b', macro: () => 1,
    mats: { ROCK: { color: '#808080', r: 0.1, a: 0.9 } }, light: [0, 1, 0],
    lightCol: '#ffffff', ambient: '#333333',
    emit: [{ name: 'e', weight: 1, min: 4, fn: (B, q) => { for (let i = 0; i < q; i++) B.push(i, 2 * i, -i, 0, 1, 0, 'ROCK'); } }]
  };
  const cloud = await build(scene, 'seed', 4);
  const b = boundsFromCloud(cloud, 2.0);
  assert.deepEqual([b.min[0], b.max[0]], [-2, 5]);
  assert.deepEqual([b.min[1], b.max[1]], [-2, 8]);
  assert.deepEqual([b.min[2], b.max[2]], [-5, 2]);
});

test('boundsFromCloud excludes FAR* material points (real build cloud shape)', async () => {
  const { build } = await import('../src/gen/sample.js');
  const scene = {
    id: 'bfar', label: 'b', sub: 'b', macro: () => 1,
    mats: {
      ROCK: { color: '#808080', r: 0.1, a: 0.9 },
      FAR: { color: '#5c4756', r: 0.92, a: 0.48, noAO: true }
    },
    light: [0, 1, 0], lightCol: '#ffffff', ambient: '#333333',
    emit: [{
      name: 'e', weight: 1, min: 2,
      fn: (B, q) => {
        for (let i = 0; i < q; i++) {
          if (i === 0) B.push(1, 2, 3, 0, 1, 0, 'ROCK');
          else B.push(100, 50, 100, 0, 1, 0, 'FAR');
        }
      }
    }]
  };
  const cloud = await build(scene, 'seed', 2);
  const b = boundsFromCloud(cloud, 2.0);
  /* only the ROCK point (1,2,3) + pad */
  assert.deepEqual([b.min[0], b.max[0]], [-1, 3]);
  assert.deepEqual([b.min[1], b.max[1]], [0, 4]);
  assert.deepEqual([b.min[2], b.max[2]], [1, 5]);
});

test('fieldRes is 1.0 for >70 horizontal span, base otherwise', () => {
  assert.equal(fieldRes({ min: [-55, -4, -55], max: [55, 24, 55] }), 1.0);
  assert.equal(fieldRes(BOUNDS), 0.5);
  assert.equal(fieldRes({ min: [-35, -1, -1], max: [35, 1, 1] }), 0.5); /* exactly 70: not >70 */
  assert.equal(fieldRes(BOUNDS, 0.25), 0.25);
});
