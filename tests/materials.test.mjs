import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine } from './_engine.mjs';

const ER = loadEngine();

test('materials normalize defaults, clamp values and preserve stable IDs', () => {
  const M = ER.materials;
  assert.equal(M.MAX_MATERIALS, 32);
  const set = M.normalize({
    BARK: { color: '#808080', roughness: 0 },
    WET: { color: '#202020', roughness: 2, metalness: -1, wetness: 0.6, glow: 2.5, solid: true },
    EDGE: { color: '#ffffff', emissive: 9, wear: -3, moss: 0.3 }
  });
  assert.deepEqual(Array.from(set.ids && Object.values(set.ids) || []), [0, 1, 2]);
  const bark = set.byKey.BARK;
  const wet = set.byKey.WET;
  const edge = set.byKey.EDGE;
  assert.equal(bark.roughness, 0.05);
  assert.equal(bark.metalness, 0);
  assert.equal(wet.metalness, 0);
  assert.equal(wet.wetness, 0.6);
  assert.equal(wet.emissive, 2.5);
  assert.equal(edge.emissive, 4);
  assert.equal(edge.wear, 0);
  assert.equal(edge.moss, 0.3);
  assert.equal((set.flags[wet.id] & 1) !== 0, true);
  assert.equal(set.params.length, 32 * 4);
  assert.equal(set.params[wet.id * 4], 1);
  assert.ok(Math.abs(set.params[wet.id * 4 + 2] - 0.6) < 1e-6);
});

test('materials reject overflow and cover all realm tables', () => {
  const many = {};
  for (let i = 0; i < 33; i++) many['M' + i] = { color: '#808080' };
  assert.throws(function () { ER.materials.normalize(many); }, /32/);
  for (const id of ['erdtree', 'limgrave', 'caelid']) {
    const set = ER.materials.normalize(ER.sdf.scenes[id].mats);
    assert.ok(set.list.length > 8 && set.list.length <= 32);
  }
});

test('point clouds carry valid deterministic material IDs', async () => {
  for (const id of ['erdtree', 'limgrave', 'caelid']) {
    const scene = ER.sdf.scenes[id];
    const set = ER.materials.normalize(scene.mats);
    const a = await ER.sample.build(scene, 'aster', 6000);
    const b = await ER.sample.build(scene, 'aster', 6000);
    assert.ok(a.mat instanceof Uint16Array || ArrayBuffer.isView(a.mat));
    assert.ok(a.mat.length >= a.count);
    for (let i = 0; i < a.count; i += 13) {
      assert.ok(a.mat[i] >= 0 && a.mat[i] < set.list.length);
      assert.equal(a.mat[i], b.mat[i]);
    }
  }
});

test('clone-filled points copy material IDs and changing IDs changes the hash', async () => {
  function sceneWith(matName) {
    return {
      id: 'mat-clone',
      macro: function () { return 1; },
      mats: {
        A: { color: '#808080', r: 0.1, a: 0.9 },
        B: { color: '#808080', r: 0.1, a: 0.9 }
      },
      light: [0, 1, 0], lightCol: '#ffffff', ambient: '#333333',
      emit: [{
        name: 'short', weight: 1,
        fn: function (b, n) {
          const count = Math.max(1, n - 1);
          for (let i = 0; i < count; i++) b.push(i * 0.001, 1, 0, 0, 1, 0, matName);
        }
      }]
    };
  }
  const a = await ER.sample.build(sceneWith('A'), 'seed', 20);
  const b = await ER.sample.build(sceneWith('B'), 'seed', 20);
  assert.equal(a.fillStats.cloned, 1);
  for (let i = 0; i < a.count; i++) assert.equal(a.mat[i], 0);
  assert.notEqual(a.hash, b.hash);
});
