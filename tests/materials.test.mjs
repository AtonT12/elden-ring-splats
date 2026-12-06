import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine } from './_engine.mjs';

const ER = await loadEngine();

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

function weatherScene(mats, weather) {
  const s = {
    id: 'weather',
    macro: function () { return 1; },
    mats: mats,
    light: [0, 1, 0], lightCol: '#ffffff', ambient: '#222222',
    emit: [{
      name: 'points', weight: 1,
      fn: function (b) {
        b.push(0, 1, 0, 0, 1, 0, 'UP');
        b.push(0, 1, 0, 1, 0, 0, 'SIDE');
        b.push(0, 1, 0, 0, -1, 0, 'DOWN');
      }
    }]
  };
  if (weather) s.weather = weather;
  return s;
}

test('Limgrave wet stone, roof and water use distinct legal render params', () => {
  const scene = ER.sdf.scenes.limgrave;
  const set = ER.materials.normalize(scene.mats);
  const dry = set.byKey.STONE, wet = set.byKey.WET_STONE;
  const roof = set.byKey.ROOF, water = set.byKey.WATER;
  assert.ok(dry && wet && roof && water, 'missing wet-weather materials');
  assert.ok(wet.roughness < dry.roughness, 'wet stone must be glossier than dry stone');
  assert.ok(water.roughness < wet.roughness, 'water must be glossier than wet stone');
  assert.equal(water.wetness, 1);
  assert.ok(wet.wetness >= 0.7 && wet.wetness <= 1, 'wet stone wetness out of range');
  assert.ok(roof.wetness >= 0.6, 'roof must read as rain-soaked');
  assert.equal(dry.metalness, 0);
  assert.equal(water.emissive, 0);

  for (let x = -15; x <= 15; x += 5) {
    for (let z = -15; z <= 15; z += 5) {
      const w = scene.wetness(x, 0, z);
      assert.ok(Number.isFinite(w) && w >= 0 && w <= 1, 'wetness must be normalized');
    }
  }
});

test('Caelid separates dry crust from wet rot, bone and charred ground', () => {
  const scene = ER.sdf.scenes.caelid;
  const set = ER.materials.normalize(scene.mats);
  const dry = set.byKey.CRUST, soil = set.byKey.SOIL, pool = set.byKey.ROT;
  const bone = set.byKey.BONE, scarlet = set.byKey.SCARLET, char = set.byKey.CHAR;
  assert.ok(dry && soil && pool && bone && scarlet && char, 'missing caelid materials');
  assert.ok(pool.roughness < dry.roughness, 'rot pool must be glossier than dry crust');
  assert.ok(pool.wetness >= 0.8, 'rot pool must read as wet');
  assert.ok(dry.wetness <= 0.2 && soil.wetness <= 0.2, 'dry ground must stay dry');
  assert.ok(bone.wetness <= 0.3, 'bone must stay matte');
  assert.ok(scarlet.emissive > 0, 'scarlet growth must carry a faint glow');
  assert.ok(char.roughness >= 0.9 && char.wetness <= 0.1, 'char must be dry and matte');

  for (let x = -14; x <= 14; x += 7) {
    for (let z = -14; z <= 14; z += 7) {
      const w = scene.wetness(x, 0, z);
      assert.ok(Number.isFinite(w) && w >= 0 && w <= 1, 'caelid wetness must be normalized');
    }
  }
  assert.ok(scene.wetness(1.2, 0, 0.4) > scene.wetness(10, 0, 10),
    'rot basin must be wetter than the outer waste');
});

test('moss favors upward surfaces but never downward faces', async () => {
  const mats = {
    UP: { color: '#808080', r: 0.1, a: 1, moss: 1, noAO: true },
    SIDE: { color: '#808080', r: 0.1, a: 1, moss: 1, noAO: true },
    DOWN: { color: '#808080', r: 0.1, a: 1, moss: 1, noAO: true }
  };
  const withMoss = await ER.sample.build(weatherScene(mats, {
    mossColor: '#00ff00', dustColor: '#000000', dust: 0
  }), 'seed', 3);
  const plain = await ER.sample.build(weatherScene(mats), 'seed', 3);
  assert.ok(withMoss.col[1] > plain.col[1], 'up-facing point should receive moss tint');
  assert.ok(withMoss.col[1] > withMoss.col[4], 'up-facing point should receive more moss than side');
  assert.ok(Math.abs(withMoss.col[7] - plain.col[7]) < 1e-9, 'downward point must not receive moss');
});

test('wetness darkens without changing material ID and zero-parameter materials are unchanged', async () => {
  function wetMats(wetness) {
    const m = {};
    for (const k of ['UP', 'SIDE', 'DOWN']) {
      m[k] = { color: '#ffffff', r: 0.1, a: 1, wetness: wetness, noAO: true };
    }
    return m;
  }
  const dry = await ER.sample.build(weatherScene(wetMats(0)), 'seed', 3);
  const wet = await ER.sample.build(weatherScene(wetMats(1)), 'seed', 3);
  assert.equal(dry.mat[0], wet.mat[0]);
  assert.ok(wet.col[0] < dry.col[0]);

  const mats = {};
  for (const k of ['UP', 'SIDE', 'DOWN']) {
    mats[k] = { color: '#909090', r: 0.1, a: 1, noAO: true };
  }
  const withWeather = await ER.sample.build(weatherScene(mats, {
    mossColor: '#00ff00', dustColor: '#ff0000', dust: 0.8
  }), 'seed', 3);
  const withoutWeather = await ER.sample.build(weatherScene(mats), 'seed', 3);
  for (let i = 0; i < withWeather.count * 3; i++) {
    assert.ok(Math.abs(withWeather.col[i] - withoutWeather.col[i]) < 1e-9);
  }
});
