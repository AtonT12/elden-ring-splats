import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine } from './_engine.mjs';

const ER = await loadEngine();

test('core noise, terrace, and deterministic PRNG behave accurately', () => {
  const C = ER.core;
  assert.equal(typeof C.terrace, 'function');
  assert.equal(C.fnv1a('aster'), C.fnv1a('aster'));
  assert.notEqual(C.fnv1a('aster'), C.fnv1a('gilded'));

  const r1 = C.mulberry32(C.fnv1a('erdtree|aster'));
  const r2 = C.mulberry32(C.fnv1a('erdtree|aster'));
  for (let i = 0; i < 25; i++) {
    const a = r1();
    const b = r2();
    assert.equal(a, b);
    assert.ok(a >= 0 && a < 1);
  }

  // terrace should be monotonically non-decreasing over [0, 1]
  let prev = -Infinity;
  for (let i = 0; i <= 40; i++) {
    const v = C.terrace(i / 40, 4, 0.72);
    assert.ok(Number.isFinite(v));
    assert.ok(v >= prev - 1e-9);
    prev = v;
  }

  const fb = C.fbm2(1.4, -2.3, 4, 17);
  const rd = C.ridged2(1.4, -2.3, 4, 17);
  assert.ok(Number.isFinite(fb) && fb >= -1 && fb <= 1);
  assert.ok(Number.isFinite(rd) && rd >= 0 && rd <= 1);
});

test('all three realms define finite macro SDFs, scatter fog, and 16-color palettes', () => {
  const ids = ['erdtree', 'limgrave', 'caelid'];
  for (const id of ids) {
    const scene = ER.sdf.scenes[id];
    assert.ok(scene, `missing scene ${id}`);
    assert.equal(scene.palette.length, 16, `${id} palette must have 16 colors`);
    assert.ok(scene.fog && scene.fog.color && scene.fog.scatterColor, `${id} missing fog scatterColor`);
    assert.ok(Array.isArray(scene.emit) && scene.emit.length >= 8, `${id} missing emitters`);
    assert.ok(scene.mats && Object.keys(scene.mats).length >= 10, `${id} missing material palette`);
    assert.ok(typeof scene.macro === 'function', `${id} missing macro SDF`);

    for (let x = -12; x <= 12; x += 6) {
      for (let z = -12; z <= 12; z += 6) {
        const d = scene.macro(x, 2.0, z);
        assert.ok(Number.isFinite(d), `${id} non-finite macro at (${x},${z})`);
      }
    }
  }
});

test('sampler builds deterministic, finite point clouds with exact requested count for all realms', async () => {
  const ids = ['erdtree', 'limgrave', 'caelid'];
  for (const id of ids) {
    const scene = ER.sdf.scenes[id];
    const cloudA = await ER.sample.build(scene, 'aster', 6000);
    const cloudB = await ER.sample.build(scene, 'aster', 6000);
    const cloudC = await ER.sample.build(scene, 'vesper', 6000);

    assert.equal(cloudA.count, 6000);
    assert.equal(cloudA.hash, cloudB.hash);
    assert.match(cloudA.hash, /^[0-9A-F]{8}$/);
    assert.notEqual(cloudA.hash, cloudC.hash);

    for (let i = 0; i < cloudA.count; i += 17) {
      assert.ok(Number.isFinite(cloudA.pos[i * 3]) && Number.isFinite(cloudA.pos[i * 3 + 1]) && Number.isFinite(cloudA.pos[i * 3 + 2]));
      assert.ok(Number.isFinite(cloudA.nor[i * 3]) && Number.isFinite(cloudA.nor[i * 3 + 1]) && Number.isFinite(cloudA.nor[i * 3 + 2]));
      assert.ok(Number.isFinite(cloudA.col[i * 3]) && Number.isFinite(cloudA.col[i * 3 + 1]) && Number.isFinite(cloudA.col[i * 3 + 2]));
      assert.ok(Number.isFinite(cloudA.rad[i]) && cloudA.rad[i] > 0);
      assert.ok(Number.isFinite(cloudA.alp[i]) && cloudA.alp[i] >= 0);
      assert.ok(Number.isFinite(cloudA.ao[i]) && cloudA.ao[i] >= 0 && cloudA.ao[i] <= 1);
      assert.ok(Number.isFinite(cloudA.ori[i]) && cloudA.ori[i] >= 0 && cloudA.ori[i] <= 1);
    }
  }
});

test('all realms expose finite cinematic bounds, anchors and shots', () => {
  for (const id of ['erdtree', 'limgrave', 'caelid']) {
    const scene = ER.sdf.scenes[id];
    assert.ok(scene.bounds, `${id} missing bounds`);
    assert.ok(Number.isFinite(scene.bounds.cx) && Number.isFinite(scene.bounds.cz));
    assert.ok(Number.isFinite(scene.bounds.radius) && scene.bounds.radius > 0);
    assert.ok(Number.isFinite(scene.bounds.yMin) && Number.isFinite(scene.bounds.yMax));
    assert.ok(scene.bounds.yMin < scene.bounds.yMax);

    assert.ok(scene.anchors && scene.anchors.hero && scene.anchors.ground, `${id} missing anchors`);
    for (const key of Object.keys(scene.anchors)) {
      assert.equal(scene.anchors[key].length, 3, `${id}.${key} anchor must be xyz`);
      scene.anchors[key].forEach(function (v) { assert.ok(Number.isFinite(v)); });
    }

    assert.ok(scene.shots && scene.shots.hero && scene.shots.wide, `${id} missing hero/wide shots`);
    if (id === 'erdtree') assert.ok(scene.shots.detail, 'erdtree missing detail shot');
    for (const name of Object.keys(scene.shots)) {
      const shot = scene.shots[name];
      assert.equal(shot.target.length, 3);
      shot.target.forEach(function (v) { assert.ok(Number.isFinite(v)); });
      assert.ok(Number.isFinite(shot.yaw) && Number.isFinite(shot.pitch) && Number.isFinite(shot.dist));
      assert.ok(shot.padding >= 0.05 && shot.padding <= 0.30, `${id}.${name} padding out of range`);
      assert.ok(Math.hypot(shot.target[0] - scene.bounds.cx, shot.target[2] - scene.bounds.cz) <= scene.bounds.radius + 1e-9);
      assert.ok(shot.target[1] >= scene.bounds.yMin && shot.target[1] <= scene.bounds.yMax);
      if (shot.focus !== undefined) assert.ok(scene.anchors[shot.focus], `${id}.${name} unknown focus`);
    }

    assert.ok(Array.isArray(scene.zones) && scene.zones.includes('hero'));
    assert.ok(scene.detail && scene.detail.defaultWeight > 0 && scene.detail.minDensity >= 0);
  }
});

test('Erdtree shares one count-independent skeleton and bounded macro', async () => {
  const scene = ER.sdf.scenes.erdtree;
  for (const name of ['roots', 'trunk', 'boughs', 'canopy']) {
    const e = scene.emit.find(function (x) { return x.name === name; });
    assert.ok(e, `missing ${name}`);
    assert.equal(e.zone, 'hero');
    assert.ok(e.min > 0, `${name} missing budget floor`);
  }

  const a = await ER.sample.build(scene, 'aster', 6000);
  const b = await ER.sample.build(scene, 'aster', 12000);
  const c = await ER.sample.build(scene, 'vesper', 6000);
  assert.ok(a.shared && a.shared.tree && a.shared.tree.tips, 'missing shared tree');
  assert.deepEqual(a.shared.tree.tips, b.shared.tree.tips);
  assert.notDeepEqual(a.shared.tree.tips, c.shared.tree.tips);
  assert.notEqual(a.hash, c.hash);

  const tips = a.shared.tree.tips;
  for (const v of tips) assert.ok(Number.isFinite(v));
  assert.ok(scene.macroStats && scene.macroStats.primitives <= 24, 'macro primitives exceed budget');
  assert.ok(Number.isFinite(scene.macro(0, 3, 0)));
  assert.ok(scene.macro(0, 3, 0) < 0, 'trunk interior must be negative');
  assert.ok(scene.macro(20, 10, 20) > 0, 'far field must be positive');
  assert.ok(scene.bounds.yMax >= 20, 'bounds not recalibrated for canopy');
});

test('Erdtree exposes gate/path/rubble structure before the visual gate', async () => {
  const scene = ER.sdf.scenes.erdtree;
  for (const name of ['gate', 'rootGate', 'path']) {
    assert.ok(scene.anchors[name], `missing ${name} anchor`);
    assert.equal(scene.anchors[name].length, 3);
    scene.anchors[name].forEach(function (v) { assert.ok(Number.isFinite(v)); });
  }
  const city = scene.emit.find(function (e) { return e.name === 'city'; });
  const path = scene.emit.find(function (e) { return e.name === 'path'; });
  const rubble = scene.emit.find(function (e) { return e.name === 'rubble'; });
  assert.ok(city && city.zone === 'architecture' && city.min > 0);
  assert.ok(path && path.zone === 'terrain' && path.min > 0);
  assert.ok(rubble && rubble.zone === 'dressing' && rubble.min > 0);

  const cloud = await ER.sample.build(scene, 'aster', 6000);
  assert.equal(cloud.count, 6000);
  for (const name of ['path', 'rubble', 'motes']) {
    const s = cloud.fillStats.perEmitter.find(function (r) { return r.name === name; });
    assert.ok(s && s.produced > 0, `${name} lost at 6000 points`);
    assert.ok(s.cloned === 0, `${name} used clone fill`);
  }
});

test('island bounds are large enough for the post-Gate-A detail expansion', () => {
  const expected = { erdtree: 16.0, limgrave: 15.0, caelid: 14.5 };
  for (const id of Object.keys(expected)) {
    const scene = ER.sdf.scenes[id];
    assert.ok(scene.bounds.radius >= expected[id],
      `${id} island radius ${scene.bounds.radius} < ${expected[id]}`);
  }
});

test('expanded islands expose outer grove, watchtower and ruins content', async () => {
  const expected = {
    erdtree: { emitter: 'grove', zone: 'dressing' },
    limgrave: { emitter: 'outlands', zone: 'architecture' },
    caelid: { emitter: 'outerRuins', zone: 'architecture' }
  };
  for (const id of Object.keys(expected)) {
    const scene = ER.sdf.scenes[id];
    const e = scene.emit.find(function (x) { return x.name === expected[id].emitter; });
    assert.ok(e, `${id} missing ${expected[id].emitter}`);
    assert.equal(e.zone, expected[id].zone);
    assert.ok(e.min > 0, `${id}/${e.name} missing min`);
    const cloud = await ER.sample.build(scene, 'aster', 6000);
    const stat = cloud.fillStats.perEmitter.find(function (r) { return r.name === e.name; });
    assert.ok(stat && stat.produced > 0, `${id}/${e.name} lost at 6000`);
    assert.equal(stat.cloned, 0, `${id}/${e.name} used clone fill`);
  }
});

test('every coast stays close to the authored island radius', () => {
  for (const id of ['erdtree', 'limgrave', 'caelid']) {
    const scene = ER.sdf.scenes[id];
    assert.equal(typeof scene.coastRadius, 'function', `${id} missing coastRadius`);
    let min = Infinity;
    for (let i = 0; i < 360; i++) {
      const r = scene.coastRadius(i * Math.PI / 180);
      assert.ok(Number.isFinite(r));
      min = Math.min(min, r);
    }
    assert.ok(min >= scene.bounds.radius * 0.90,
      `${id} coast cuts to ${min.toFixed(2)} of ${scene.bounds.radius}`);
  }
});

test('heightfield keeps full angular coast coverage when quota is below raw grid count', () => {
  const pts = [];
  ER.sdf.gen.heightfield(
    ER.geometry.localRng('test', 'seed', 'coverage'), 800, 10,
    function () { return 0; },
    function (x, y, z) { pts.push([x, z]); },
    { edge: function () { return 0.98; } }
  );
  assert.equal(pts.length, 800);
  const bins = 36, maxR = new Array(bins).fill(0);
  for (const p of pts) {
    const a = (Math.atan2(p[1], p[0]) + Math.PI * 2) % (Math.PI * 2);
    const k = Math.min(bins - 1, Math.floor(a / (Math.PI * 2) * bins));
    maxR[k] = Math.max(maxR[k], Math.hypot(p[0], p[1]));
  }
  assert.ok(Math.min.apply(null, maxR) >= 10 * 0.98 * 0.85,
    'heightfield quota truncated one side of the island');
});

test('Erdtree material hierarchy, grade and palette are complete', () => {
  const scene = ER.sdf.scenes.erdtree;
  const set = ER.materials.normalize(scene.mats);
  const bark = set.byKey.BARK, stone = set.byKey.STONE, gold = set.byKey.GOLD;
  const canopy = set.byKey.CANOPY, cloth = set.byKey.CLOTH;
  assert.ok(bark && stone && gold && canopy && cloth);
  assert.equal(bark.roughness, 0.90);
  assert.equal(stone.roughness, 0.82);
  assert.equal(gold.roughness, 0.38);
  assert.equal(gold.metalness, 0.35);
  assert.equal(canopy.roughness, 0.65);
  assert.equal(cloth.roughness, 0.88);
  const combos = [bark, stone, gold, canopy, cloth].map(function (m) {
    return [m.roughness, m.metalness, m.wetness, m.emissive].join('|');
  });
  assert.equal(new Set(combos).size, combos.length);
  assert.equal(scene.palette.length, 16);
  assert.equal(new Set(scene.palette).size, 16);
  for (const c of scene.palette) assert.match(c, /^#[0-9a-fA-F]{6}$/);
  for (const key of ['shadowTint', 'highlightTint', 'whiteBalance']) {
    assert.ok(Array.isArray(scene.grade[key]) && scene.grade[key].length === 3, 'missing grade.' + key);
    scene.grade[key].forEach(function (v) { assert.ok(Number.isFinite(v) && v > 0 && v < 2); });
  }
});

test('Limgrave exposes a wet storm castle contract with stable forest structure', async () => {
  const scene = ER.sdf.scenes.limgrave;
  const byName = {};
  scene.emit.forEach(function (e) { byName[e.name] = e; });

  const zones = {
    castle: 'architecture', pines: 'dressing', water: 'terrain',
    rain: 'atmosphere', wetland: 'terrain', washed: 'dressing'
  };
  for (const name of Object.keys(zones)) {
    const e = byName[name];
    assert.ok(e, `limgrave missing ${name}`);
    assert.equal(e.zone, zones[name], `limgrave/${name} zone`);
    assert.ok(e.min > 0, `limgrave/${name} missing min`);
  }

  assert.ok(scene.anchors.castle, 'limgrave missing castle anchor');
  assert.equal(scene.anchors.castle.length, 3);
  assert.ok(scene.shots.detail, 'limgrave missing detail shot');
  assert.equal(scene.shots.detail.focus, 'castle');
  assert.equal(scene.shots.detail.fit, false);
  assert.ok(scene.shots.detail.dist < scene.shots.hero.dist * 0.8,
    'limgrave detail shot must be a close preset');
  assert.ok(scene.macroStats && scene.macroStats.primitives <= 24,
    'limgrave macro primitive budget exceeded');
  assert.ok(scene.macro(5.6, scene.anchors.castle[1], -4.2) < 0,
    'castle keep interior must be solid in macro');
  assert.ok(scene.macro(24, 6, 24) > 0, 'limgrave far field must be empty');

  const cloud = await ER.sample.build(scene, 'aster', 6000);
  for (const name of Object.keys(zones)) {
    const stat = cloud.fillStats.perEmitter.find(function (r) { return r.name === name; });
    assert.ok(stat && stat.produced > 0, `limgrave/${name} lost at 6000`);
    assert.equal(stat.cloned, 0, `limgrave/${name} used clone fill`);
  }

  const dense = await ER.sample.build(scene, 'aster', 12000);
  assert.ok(Array.isArray(cloud.shared.forest) && cloud.shared.forest.length >= 20,
    'limgrave missing shared forest');
  assert.deepEqual(
    cloud.shared.forest.map(function (t) { return [t.x, t.z, t.h]; }),
    dense.shared.forest.map(function (t) { return [t.x, t.z, t.h]; }),
    'forest layout must not depend on splat count'
  );

  assert.equal(scene.palette.length, 16);
  assert.equal(new Set(scene.palette).size, 16);
  for (const c of scene.palette) assert.match(c, /^#[0-9a-fA-F]{6}$/);
  for (const key of ['shadowTint', 'highlightTint', 'whiteBalance']) {
    assert.ok(Array.isArray(scene.grade[key]) && scene.grade[key].length === 3, 'missing grade.' + key);
    scene.grade[key].forEach(function (v) { assert.ok(Number.isFinite(v) && v > 0 && v < 2); });
  }
});

test('Caelid exposes a burned ruin and clustered scarlet contract', async () => {
  const scene = ER.sdf.scenes.caelid;
  const byName = {};
  scene.emit.forEach(function (e) { byName[e.name] = e; });

  const zones = {
    heroTree: 'hero', ribs: 'hero', deadTrees: 'hero',
    monoliths: 'architecture', ruin: 'architecture',
    rot: 'dressing', ash: 'atmosphere'
  };
  for (const name of Object.keys(zones)) {
    const e = byName[name];
    assert.ok(e, `caelid missing ${name}`);
    assert.equal(e.zone, zones[name], `caelid/${name} zone`);
    assert.ok(e.min > 0, `caelid/${name} missing min`);
  }

  assert.ok(scene.anchors.tree, 'caelid missing tree anchor');
  assert.equal(scene.anchors.tree.length, 3);
  assert.ok(scene.shots.detail, 'caelid missing detail shot');
  assert.equal(scene.shots.detail.focus, 'tree');
  assert.equal(scene.shots.detail.fit, false);
  assert.ok(scene.shots.detail.dist < scene.shots.hero.dist * 0.8,
    'caelid detail shot must be a close preset');
  assert.ok(scene.macroStats && scene.macroStats.primitives <= 24,
    'caelid macro primitive budget exceeded');
  assert.ok(scene.macro(scene.anchors.tree[0], scene.anchors.tree[1] - 1.2,
    scene.anchors.tree[2]) < 0, 'hero tree trunk must be solid in macro');
  assert.ok(scene.macro(24, 6, 24) > 0, 'caelid far field must be empty');

  const cloud = await ER.sample.build(scene, 'aster', 6000);
  const quotas = ER.sample.quotas(scene.emit, 6000);
  for (const name of ['rot', 'ruin', 'deadTrees', 'ash']) {
    const idx = scene.emit.findIndex(function (e) { return e.name === name; });
    const stat = cloud.fillStats.perEmitter.find(function (r) { return r.name === name; });
    assert.ok(stat && stat.produced > 0, `caelid/${name} lost at 6000`);
    assert.equal(stat.cloned, 0, `caelid/${name} used clone fill`);
    assert.ok(Math.abs(stat.produced - quotas[idx]) / quotas[idx] <= 0.03,
      `caelid/${name} budget drift`);
  }

  const dense = await ER.sample.build(scene, 'aster', 12000);
  assert.ok(Array.isArray(cloud.shared.deadForest) && cloud.shared.deadForest.length >= 10,
    'caelid missing shared dead forest');
  assert.deepEqual(
    cloud.shared.deadForest.map(function (t) { return [t.x, t.z, t.h]; }),
    dense.shared.deadForest.map(function (t) { return [t.x, t.z, t.h]; }),
    'dead forest layout must not depend on splat count'
  );
  assert.deepEqual(cloud.shared.heroTree.segs, dense.shared.heroTree.segs,
    'hero tree skeleton must not depend on splat count');

  assert.equal(scene.palette.length, 16);
  assert.equal(new Set(scene.palette).size, 16);
  for (const c of scene.palette) assert.match(c, /^#[0-9a-fA-F]{6}$/);
  for (const key of ['shadowTint', 'highlightTint', 'whiteBalance']) {
    assert.ok(Array.isArray(scene.grade[key]) && scene.grade[key].length === 3, 'missing grade.' + key);
    scene.grade[key].forEach(function (v) { assert.ok(Number.isFinite(v) && v > 0 && v < 2); });
  }
});

test('camera clamps pitch, zoom, pan bounds, and completes reset tween', () => {
  const preset = { yaw: 0.4, pitch: 0.25, dist: 28, target: [0, 3, 0] };
  const cam = ER.camera.create(preset);

  cam.drag(0, 10000);
  assert.ok(cam.pitch <= 1.34 + 1e-6);
  cam.drag(0, -10000);
  assert.ok(cam.pitch >= -0.38 - 1e-6);

  cam.wheel(-50000);
  assert.equal(cam.tDist, 10);
  cam.wheel(50000);
  assert.equal(cam.tDist, 62);

  cam.pan(10000, 10000);
  assert.ok(Math.hypot(cam.target[0], cam.target[2]) <= 9 + 1e-6);
  assert.ok(cam.target[1] <= 14 + 1e-6 && cam.target[1] >= -1 - 1e-6);

  cam.reset(preset, 200);
  for (let i = 0; i < 15; i++) cam.update(0.02);
  assert.ok(Math.abs(cam.dist - preset.dist) < 1e-3);
  assert.ok(Math.abs(cam.pitch - preset.pitch) < 1e-3);
  assert.ok(Math.abs(cam.target[1] - preset.target[1]) < 1e-3);
});
