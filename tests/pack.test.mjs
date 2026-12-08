/* pack.test.mjs — P1: packCloud mirrors fillSplatBuffers layout for the GPU
   upload path (M2.2). Pure, no browser. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from '../src/gen/sample.js';
import { packCloud } from '../src/gen/pack.js';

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
