/* worker.test.mjs — M2c: pool splices per-emitter chunks in order,
   deterministic and hash-identical to the single-thread build.
   The fake spawn runs the real handleBuild inline (same code the Worker
   runs) but completes chunks in REVERSE order to prove order-independence. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from '../src/gen/sample.js';
import { sdf } from '../src/art/sdf/index.js';
import { createPool } from '../src/gen/pool.js';
import { handleBuild } from '../src/gen/worker.js';

function scene() {
  return {
    id: 'pooltest',
    label: 'pooltest',
    sub: 'pooltest',
    macro: function () { return 1; },
    mats: {
      ROCK: { color: '#808080', r: 0.1, a: 0.9 },
      MOSS: { color: '#6a7a5a', r: 0.15, a: 0.9, moss: 1 }
    },
    light: [0, 1, 0],
    lightCol: '#ffffff',
    ambient: '#333333',
    emit: [
      {
        name: 'a', weight: 1, min: 10,
        fn: function (B, q) { for (var i = 0; i < q; i++) B.push(i * 0.01, 1, 0, 0, 1, 0, 'ROCK'); }
      },
      {
        name: 'b', weight: 1, min: 10,
        fn: function (B, q) { for (var i = 0; i < q; i++) B.push(5 + i * 0.01, 2, 0, 0, 1, 0, 'MOSS'); }
      },
      {
        name: 'c', weight: 1, min: 10,
        fn: function (B, q) { for (var i = 0; i < q; i++) B.push(9 + i * 0.01, 3, 0, 0, 1, 0, 'ROCK'); }
      }
    ]
  };
}

function fakeSpawnReverse() {
  const pending = [];
  return {
    spawn: function (task) {
      return new Promise(function (resolve) {
        pending.push(function () { resolve(handleBuild(task)); });
      });
    },
    flushReverse: function () {
      while (pending.length) pending.pop()();
    }
  };
}

test('pool matches single-thread build despite reversed completion', async (t) => {
  const s = scene();
  sdf.scenes.pooltest = s;
  t.after(() => { delete sdf.scenes.pooltest; });
  const ref = await build(s, 'seed', 30);
  const fake = fakeSpawnReverse();
  const pool = createPool({ workers: 2, spawn: fake.spawn });
  const p = pool.build(s, 'seed', 30);
  fake.flushReverse();
  const got = await p;
  assert.equal(got.count, ref.count);
  function sl(arr, stride) { return Array.from(arr.subarray(0, got.count * stride)); }
  function rl(arr, stride) { return Array.from(arr.subarray(0, ref.count * stride)); }
  for (const k of ['pos', 'nor', 'col']) assert.deepEqual(sl(got[k], 3), rl(ref[k], 3), k);
  for (const k of ['rad', 'alp', 'ani', 'pha', 'ao', 'ori']) assert.deepEqual(sl(got[k], 1), rl(ref[k], 1), k);
  assert.deepEqual(sl(got.mat, 1), rl(ref.mat, 1), 'mat');
  assert.deepEqual(sl(got.alb, 4), rl(ref.alb, 4), 'alb');
  assert.deepEqual(sl(got.wx, 4), rl(ref.wx, 4), 'wx');
  assert.deepEqual(sl(got.wpar, 4), rl(ref.wpar, 4), 'wpar');
  assert.deepEqual(sl(got.bakeAux, 4), rl(ref.bakeAux, 4), 'bakeAux');
  assert.equal(got.hash, ref.hash);
  assert.equal(got.radHash, ref.radHash);
});

test('same seed twice -> identical pooled buffers', async (t) => {
  const s = scene();
  sdf.scenes.pooltest = s;
  t.after(() => { delete sdf.scenes.pooltest; });
  const fake = fakeSpawnReverse();
  const pool = createPool({ workers: 2, spawn: fake.spawn });
  const p1 = pool.build(s, 'seed', 30);
  const p2 = pool.build(s, 'seed', 30);
  fake.flushReverse();
  const a = await p1, b = await p2;
  assert.equal(a.hash, b.hash);
  assert.deepEqual(Array.from(a.col), Array.from(b.col));
});
