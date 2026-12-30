/* hybrid-quota.test.mjs — hybrid-only weight reallocation in quotas().
   The plain (?repr=splat) path must stay bit-identical: quotas with
   weightScale == null equals quotas without it, and plain builds are
   stable across calls. Hybrid builds differ and are deterministic. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { sdf, build, quotas } from '../src/index.js';
import { createBuilder, hybridWeightScale } from '../src/gen/sample.js';
import { handleBuild } from '../src/gen/worker.js';

const lands = sdf.scenes.lands;
const idx = (name) => lands.emit.findIndex((e) => e.name === name);
const sum = (arr) => arr.reduce((a, b) => a + b, 0);

test('quotas with weightScale null equals quotas without it, sums exact', () => {
  const emitters = [
    { name: 'ground', weight: 10, min: 5, importance: 2 },
    { name: 'erd:canopy', weight: 3, min: 1 },
    { name: 'other', weight: 2 }
  ];
  for (const total of [0, 1, 7, 100, 999]) {
    assert.deepEqual(quotas(emitters, total, null), quotas(emitters, total));
    assert.deepEqual(quotas(emitters, total, undefined), quotas(emitters, total));
    assert.equal(sum(quotas(emitters, total)), total);
    assert.equal(sum(quotas(emitters, total, null)), total);
  }
  // Scale 0 clamps the rest for that emitter; only its min remains.
  assert.equal(quotas(emitters, 100, [0, 1, 1])[0], 5);
  assert.equal(sum(quotas(emitters, 100, [0, 1, 1])), 100);
});

test('hybrid scale moves quota from ground to erd:canopy on lands', () => {
  const plain = quotas(lands.emit, 6000);
  const hybrid = quotas(lands.emit, 6000, hybridWeightScale(lands.emit));
  const gi = idx('ground'), ci = idx('erd:canopy');
  console.log(`6000 quotas ground ${plain[gi]} -> ${hybrid[gi]}, erd:canopy ${plain[ci]} -> ${hybrid[ci]}`);
  assert.ok(hybrid[gi] < plain[gi], `ground ${hybrid[gi]} < ${plain[gi]}`);
  assert.ok(hybrid[ci] > plain[ci], `erd:canopy ${hybrid[ci]} > ${plain[ci]}`);
  assert.equal(sum(plain), 6000);
  assert.equal(sum(hybrid), 6000);
});

test('lands 6000: hybrid deterministic and differs from stable plain', async () => {
  const plain1 = await build(lands, 'aster', 6000);
  const plain2 = await build(lands, 'aster', 6000);
  assert.equal(plain1.hash, plain2.hash, 'plain build stable across calls');
  assert.equal(plain1.count, 6000);
  assert.equal(plain1.fillStats.cloned, 0);

  const opts = { bake: 'cpu', hybrid: true };
  const hyb1 = await build(lands, 'aster', 6000, null, opts);
  const hyb2 = await build(lands, 'aster', 6000, null, opts);
  assert.equal(hyb1.hash, hyb2.hash, 'hybrid builds deterministic');
  assert.notEqual(hyb1.hash, plain1.hash, 'hybrid hash differs from plain');
  assert.equal(hyb1.count, 6000);
  assert.equal(hyb1.fillStats.cloned, 0);
  assert.equal(sum(hyb1.fillStats.perEmitter.map((e) => e.quota)), 6000);
  for (let i = 0; i < hyb1.count * 3; i++) {
    assert.ok(Number.isFinite(hyb1.pos[i]), `pos[${i}] finite`);
  }
});

test('handleBuild hybrid segment matches direct hybrid createBuilder quota', () => {
  const gi = idx('ground');
  const direct = createBuilder(lands, 'aster', 6000, { bake: 'cpu', hybrid: true });
  const segHyb = handleBuild({
    realm: 'lands', seed: 'aster', target: 6000, bake: 'cpu', hybrid: true, indices: [gi]
  });
  assert.equal(segHyb.segments[0].count, direct.qs[gi]);

  const segPlain = handleBuild({
    realm: 'lands', seed: 'aster', target: 6000, bake: 'cpu', indices: [gi]
  });
  assert.notEqual(segHyb.segments[0].count, segPlain.segments[0].count);
  assert.equal(segPlain.segments[0].count, quotas(lands.emit, 6000)[gi]);
});
