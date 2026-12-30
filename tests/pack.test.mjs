/* pack.test.mjs — P1: packCloud mirrors fillSplatBuffers layout for the GPU
   upload path (M2.2). Pure, no browser. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from '../src/gen/sample.js';
import { packCloud, compactCloud } from '../src/gen/pack.js';

function tinyScene(extra) {
  return Object.assign({
    id: 'packtest',
    label: 'packtest',
    sub: 'packtest',
    macro: function () { return 1; },
    mats: { ROCK: { color: '#808080', r: 0.1, a: 0.9 } },
    light: [0, 1, 0],
    lightCol: '#ffffff',
    ambient: '#333333',
    emit: [{
      name: 'fixed', weight: 1, min: 6,
      fn: function (B, q) {
        for (var i = 0; i < q; i++) B.push(i * 0.01, 1, 0, 0, 1, 0, 'ROCK');
      }
    }]
  }, extra || {});
}

test('packCloud mirrors the splat buffer layout with exact lengths', async () => {
  const cloud = await build(tinyScene(), 'seed', 6);
  const p = packCloud(cloud);
  for (const [k, stride] of [['center', 3], ['normal', 3], ['color', 3], ['extra', 4], ['alb', 4], ['wx', 4], ['wpar', 4], ['bakeAux', 4]]) {
    assert.ok(p[k] instanceof Float32Array, k + ' is Float32Array');
    assert.equal(p[k].length, cloud.count * stride, k + ' length');
  }
  assert.deepEqual(Array.from(p.center), Array.from(cloud.pos.subarray(0, cloud.count * 3)));
  assert.deepEqual(Array.from(p.normal), Array.from(cloud.nor.subarray(0, cloud.count * 3)));
  assert.deepEqual(Array.from(p.color), Array.from(cloud.col.subarray(0, cloud.count * 3)));
  assert.deepEqual(Array.from(p.alb), Array.from(cloud.alb.subarray(0, cloud.count * 4)));
  assert.deepEqual(Array.from(p.wx), Array.from(cloud.wx.subarray(0, cloud.count * 4)));
  assert.deepEqual(Array.from(p.wpar), Array.from(cloud.wpar.subarray(0, cloud.count * 4)));
  assert.deepEqual(Array.from(p.bakeAux), Array.from(cloud.bakeAux.subarray(0, cloud.count * 4)));
  assert.equal(p.count, cloud.count, 'count carried');
  for (let i = 0; i < cloud.count; i++) {
    assert.equal(p.extra[i * 4], cloud.pha[i], 'pha at ' + i);
    assert.equal(p.extra[i * 4 + 1], cloud.ao[i], 'ao at ' + i);
    assert.equal(p.extra[i * 4 + 2], cloud.ori[i], 'ori at ' + i);
    assert.equal(p.extra[i * 4 + 3], cloud.mat[i], 'mat at ' + i);
  }
});

test('compactCloud drops zero-alpha points in place, preserving order', () => {
  const fields = [['pos', 3], ['nor', 3], ['col', 3], ['rad', 1], ['alp', 1], ['ani', 1],
    ['pha', 1], ['ao', 1], ['ori', 1], ['alb', 4], ['wx', 4], ['wpar', 4], ['bakeAux', 4],
    ['mat', 1], ['aoCPU', 1], ['shCPU', 1]];
  const n = 5;
  const cloud = { count: n, hash: 'DEADBEEF', meshMask: { terrain: 1, props: 1 } };
  fields.forEach(([name, stride], fi) => {
    cloud[name] = name === 'mat' ? new Uint16Array(n * stride) : new Float32Array(n * stride);
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < stride; k++) cloud[name][i * stride + k] = fi * 1000 + i * 10 + k;
    }
  });
  cloud.alp.set([0.5, 0, 0.7, 0.9, 0]); // zero-alpha in the middle and at the end
  const before = {};
  for (const [name] of fields) before[name] = cloud[name].slice();
  const survivors = [0, 2, 3];

  assert.equal(compactCloud(cloud), cloud, 'returns the same cloud object');
  assert.equal(cloud.count, survivors.length, 'count is the survivor count');
  for (const [name, stride] of fields) {
    const expected = survivors.flatMap((i) => Array.from(before[name].subarray(i * stride, (i + 1) * stride)));
    assert.deepEqual(Array.from(cloud[name].subarray(0, cloud.count * stride)), expected, name + ' survivors in order');
  }
  assert.equal(cloud.hash, 'DEADBEEF', 'hash untouched');
  assert.deepEqual(cloud.meshMask, { terrain: 1, props: 1 }, 'meshMask untouched');

  const afterFirst = {};
  for (const [name, stride] of fields) afterFirst[name] = Array.from(cloud[name].subarray(0, cloud.count * stride));
  assert.equal(compactCloud(cloud), cloud, 'second call returns the same cloud object');
  assert.equal(cloud.count, survivors.length, 'second call is a no-op for count');
  for (const [name, stride] of fields) {
    assert.deepEqual(Array.from(cloud[name].subarray(0, cloud.count * stride)), afterFirst[name], name + ' unchanged on second call');
  }
});
