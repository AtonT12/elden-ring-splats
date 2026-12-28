import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine } from './_engine.mjs';

const ER = await loadEngine();
const lands = ER.sdf.scenes.lands;
const tab = ER.materials.normalize(lands.mats);
const keyOf = function (id) { return tab.list[id] ? tab.list[id].key : ''; };
const isFar = function (id) { return keyOf(id).indexOf('FAR') === 0; };

/* Shared builds (6000 x3 + 30000 once) keep this file well under 1 s. */
const cloudA = await ER.sample.build(lands, 'aster', 6000);
const cloudB = await ER.sample.build(lands, 'aster', 6000);
const cloudC = await ER.sample.build(lands, 'vesper', 6000);
const cloud30 = await ER.sample.build(lands, 'aster', 30000);

const CENTERS = [[0, -30], [-31, 17], [31, 18]]; // erd, lim, cae region centers

test('lands scene is registered alongside the untouched legacy realms', () => {
  assert.ok(lands, 'missing lands scene');
  assert.equal(lands.id, 'lands');
  assert.equal(lands.label, 'LANDS BETWEEN');
  assert.equal(lands.sub, 'THE THREE REALMS');
  assert.equal(lands.epigraph, 'three ages share one ground.');
  for (const id of ['erdtree', 'limgrave', 'caelid']) assert.ok(ER.sdf.scenes[id], `missing ${id}`);
  assert.deepEqual(ER.sdf.order, ['erdtree', 'limgrave', 'caelid', 'lands']);
});

test('lands materials namespace realm mats and stay within the 64 cap', () => {
  const keys = Object.keys(lands.mats);
  assert.equal(new Set(keys).size, keys.length, 'duplicate material keys');
  assert.ok(keys.length <= 64, `${keys.length} materials exceeds cap`);
  assert.equal(keys.length, 58, 'expected 18+17+17 realm copies + 6 shared');
  for (const k of ['STONE@erd', 'CLIFF@lim', 'ROT_BARK@cae', 'FAR', 'FAR_DEEP', 'FAR_CLOUD', 'PLAIN', 'PLAIN_DK', 'ROAD']) {
    assert.ok(Object.prototype.hasOwnProperty.call(lands.mats, k), `missing ${k}`);
  }
  // Only the shared background keys carry the FAR prefix (render far-class).
  assert.deepEqual(keys.filter((k) => k.indexOf('FAR') === 0).sort(), ['FAR', 'FAR_CLOUD', 'FAR_DEEP']);
  // Realm copies are the identical definition objects.
  assert.equal(lands.mats['STONE@erd'], ER.sdf.scenes.erdtree.mats.STONE);
  assert.equal(lands.mats['CLIFF@lim'], ER.sdf.scenes.limgrave.mats.CLIFF);
  assert.equal(lands.mats['ROT_BARK@cae'], ER.sdf.scenes.caelid.mats.ROT_BARK);
  assert.equal(tab.list.length, 58);
});

test('lands metadata: palette, sky/fog, zones and emitter shape are valid', () => {
  assert.equal(lands.palette.length, 16);
  assert.equal(new Set(lands.palette).size, 16);
  for (const c of lands.palette) assert.match(c, /^#[0-9a-fA-F]{6}$/);
  for (const k of ['top', 'horizon', 'bottom']) assert.match(lands.sky[k], /^#[0-9a-fA-F]{6}$/);
  assert.match(lands.fog.color, /^#[0-9a-fA-F]{6}$/);
  assert.match(lands.fog.scatterColor, /^#[0-9a-fA-F]{6}$/);
  assert.ok(Number.isFinite(lands.fog.density) && lands.fog.density > 0);
  assert.ok(Number.isFinite(lands.fog.start));
  for (const k of ['base', 'density', 'falloff', 'strength']) assert.ok(Number.isFinite(lands.fog.height[k]), `fog.height.${k}`);

  const names = lands.emit.map((e) => e.name);
  assert.equal(new Set(names).size, names.length, 'duplicate emitter names');
  for (const e of lands.emit) {
    assert.equal(typeof e.fn, 'function', `${e.name} fn`);
    assert.ok(Number.isFinite(e.weight) && e.weight > 0, `${e.name} weight`);
    assert.ok(lands.zones.includes(e.zone), `${e.name} zone ${e.zone}`);
    assert.ok(Number.isFinite(e.min) && e.min >= 0, `${e.name} min`);
  }
  for (const n of ['ground', 'skirt', 'far', 'cloudsea']) assert.ok(names.includes(n), `missing world emitter ${n}`);
  for (const n of ['erd:trunk', 'lim:castle', 'cae:heroTree', 'erd:motes', 'lim:rain', 'cae:ash']) {
    assert.ok(names.includes(n), `missing wrapped emitter ${n}`);
  }
  assert.ok(lands.macroStats && lands.macroStats.primitives <= 24, 'macro primitive budget');
});

test('legacy realms expose additive ground/terrainMat functions', () => {
  for (const id of ['erdtree', 'limgrave', 'caelid']) {
    const s = ER.sdf.scenes[id];
    assert.equal(typeof s.ground, 'function', `${id}.ground`);
    assert.equal(typeof s.terrainMat, 'function', `${id}.terrainMat`);
    for (const [x, z] of [[0, 0], [3, -2], [-5, 4]]) {
      assert.ok(Number.isFinite(s.ground(x, z)), `${id} ground(${x},${z})`);
    }
    const m = s.terrainMat(0, s.ground(0, 0), 0, 0, 1, 0);
    const key = typeof m === 'string' ? m : m.k;
    assert.ok(s.mats[key], `${id} terrainMat key ${key}`);
    if (typeof m !== 'string' && m.m) assert.ok(s.mats[m.m], `${id} terrainMat mix key ${m.m}`);
  }
});

test('lands builds are deterministic with exact counts and finite points', () => {
  assert.equal(cloudA.count, 6000);
  assert.equal(cloudA.hash, cloudB.hash);
  assert.match(cloudA.hash, /^[0-9A-F]{8}$/);
  assert.notEqual(cloudA.hash, cloudC.hash);
  for (let i = 0; i < cloudA.count; i++) {
    for (let k = 0; k < 3; k++) {
      assert.ok(Number.isFinite(cloudA.pos[i * 3 + k]), `pos ${i}`);
      assert.ok(Number.isFinite(cloudA.nor[i * 3 + k]), `nor ${i}`);
      assert.ok(Number.isFinite(cloudA.col[i * 3 + k]), `col ${i}`);
    }
    assert.ok(Number.isFinite(cloudA.rad[i]) && cloudA.rad[i] > 0, `rad ${i}`);
    assert.ok(Number.isFinite(cloudA.alp[i]) && cloudA.alp[i] >= 0, `alp ${i}`);
    assert.ok(Number.isFinite(cloudA.ao[i]), `ao ${i}`);
    assert.ok(Number.isFinite(cloudA.ori[i]), `ori ${i}`);
    assert.ok(cloudA.mat[i] < tab.list.length, `mat id ${cloudA.mat[i]} out of range`);
  }
});

test('every lands emitter produces its quota at 6000 and 30000 without cloning', () => {
  for (const cloud of [cloudA, cloud30]) {
    assert.equal(cloud.fillStats.perEmitter.length, lands.emit.length);
    assert.equal(cloud.fillStats.cloned, 0);
    for (const s of cloud.fillStats.perEmitter) {
      assert.ok(s.produced > 0, `${s.name} produced nothing (quota ${s.quota})`);
      assert.equal(s.cloned, 0, `${s.name} used clone fill`);
    }
  }
});

test('lands cloud spans all three regions, the connecting plain, and fits bounds', () => {
  const b = lands.bounds;
  let minHub = Infinity;
  const minCenter = CENTERS.map(() => Infinity);
  for (let i = 0; i < cloudA.count; i++) {
    const x = cloudA.pos[i * 3], y = cloudA.pos[i * 3 + 1], z = cloudA.pos[i * 3 + 2];
    const r0 = Math.hypot(x, z);
    if (isFar(cloudA.mat[i])) {
      assert.ok(r0 <= 200, `FAR point at radius ${r0}`);
      continue;
    }
    for (let c = 0; c < 3; c++) minCenter[c] = Math.min(minCenter[c], Math.hypot(x - CENTERS[c][0], z - CENTERS[c][1]));
    minHub = Math.min(minHub, Math.hypot(x, z + 2));
    assert.ok(Math.hypot(x - b.cx, z - b.cz) <= b.radius + 1, `point outside bounds radius at ${i}`);
    assert.ok(y >= b.yMin - 1 && y <= b.yMax + 1, `point y=${y} outside bounds at ${i}`);
  }
  for (let c = 0; c < 3; c++) assert.ok(minCenter[c] < 22, `region ${c} nearest point ${minCenter[c]}`);
  assert.ok(minHub < 8, `no point within 8 of plain hub (nearest ${minHub})`);
});

test('plain points sit on the world ground and each region has low ground', () => {
  let checked = 0;
  for (let i = 0; i < cloudA.count; i += 50) {
    const key = keyOf(cloudA.mat[i]);
    if (key !== 'PLAIN' && key !== 'PLAIN_DK' && key !== 'ROAD') continue;
    const x = cloudA.pos[i * 3], y = cloudA.pos[i * 3 + 1], z = cloudA.pos[i * 3 + 2];
    assert.ok(Math.abs(y - lands.ground(x, z)) < 0.05, `plain point ${i} off ground`);
    checked++;
  }
  assert.ok(checked > 10, `only ${checked} plain points checked`);
  for (const [cx, cz] of CENTERS) {
    let low = Infinity;
    for (let i = 0; i < cloudA.count; i++) {
      if (isFar(cloudA.mat[i])) continue;
      if (Math.hypot(cloudA.pos[i * 3] - cx, cloudA.pos[i * 3 + 2] - cz) < 10) low = Math.min(low, cloudA.pos[i * 3 + 1]);
    }
    assert.ok(low < 3, `no low point near region (${cx},${cz}); min y=${low}`);
  }
});

test('lowland relief is non-flat but spares roads, foundations and region interiors', () => {
  const RADII = [[0, -30, ER.sdf.scenes.erdtree.bounds.radius],
                 [-31, 17, ER.sdf.scenes.limgrave.bounds.radius],
                 [31, 18, ER.sdf.scenes.caelid.bounds.radius]];
  const grad = function (x, z) {
    const e = 0.3;
    return Math.hypot((lands.ground(x + e, z) - lands.ground(x - e, z)) / (2 * e),
                      (lands.ground(x, z + e) - lands.ground(x, z - e)) / (2 * e));
  };
  const inPlain = function (x, z, regScale, lakeQ) {
    if (RADII.some((c) => Math.hypot(x - c[0], z - c[1]) < c[2] * regScale)) return false;
    return Math.hypot((x - 1.5) / 8.4, (z - 30.5) / 5.6) >= lakeQ;
  };
  /* Plain relief: the p90-p10 height band and the median slope on the open
     lowland (the old plainH measured ~0.19 / ~0.01 here). */
  const hs = [], gs = [];
  for (let x = -28; x <= 28; x += 1) {
    for (let z = -22; z <= 48; z += 1) {
      if (!inPlain(x, z, 1.25, 1.7)) continue;
      hs.push(lands.ground(x, z));
      gs.push(grad(x, z));
    }
  }
  hs.sort((a, b) => a - b); gs.sort((a, b) => a - b);
  const range90 = hs[Math.floor(0.9 * hs.length)] - hs[Math.floor(0.1 * hs.length)];
  assert.ok(range90 > 0.28, `plain relief too flat (p90-p10=${range90.toFixed(3)})`);
  /* Road centreline (plain portions, trimmed before the region gates):
     detail relief is masked off the track, so it stays much smoother
     than the plain around it. */
  const segs = [[[0, -13], [0, -4]], [[-2.5, -3.4], [-15, 7.5]], [[2.5, -3.4], [15.5, 8.2]]];
  const rg = [];
  for (const [[ax, az], [bx, bz]] of segs) {
    for (let i = 0; i <= 20; i++) rg.push(grad(ax + (bx - ax) * i / 20, az + (bz - az) * i / 20));
  }
  rg.sort((a, b) => a - b);
  assert.ok(rg[Math.floor(rg.length / 2)] < gs[Math.floor(gs.length / 2)] * 0.75,
    `road should be smoother than the plain (road median grad ${rg[Math.floor(rg.length / 2)].toFixed(3)})`);
  /* Crossroads foundation: relief is masked out under the platform. */
  let mn = Infinity, mx = -Infinity;
  for (let x = -2; x <= 2; x += 0.5) {
    for (let z = -4; z <= 0; z += 0.5) {
      const h = lands.ground(x, z);
      if (h < mn) mn = h;
      if (h > mx) mx = h;
    }
  }
  assert.ok(mx - mn < 0.12, `crossroads ground spread too large (${(mx - mn).toFixed(3)})`);
  /* Region interiors still sit exactly on the legacy local ground. */
  for (const [id, cx, cz] of [['erdtree', 0, -30], ['limgrave', -31, 17], ['caelid', 31, 18]]) {
    const s = ER.sdf.scenes[id];
    for (const [lx, lz] of [[0, 0], [3, -2], [-4, 3], [5, 4]]) {
      assert.ok(Math.abs(lands.ground(cx + lx, cz + lz) - s.ground(lx, lz)) < 1e-9,
        `${id} interior moved at (${lx},${lz})`);
    }
  }
  /* Material response: road core, darker shoulder verge, and a bounded
     share of exposed rock on the eroded plain (not a grey blanket). */
  const matAt = function (x, z) {
    const m = lands.terrainMat(x, lands.ground(x, z), z, 0, 1, 0);
    return typeof m === 'string' ? m : m.k;
  };
  assert.equal(matAt(0, -9), 'ROAD');
  assert.equal(matAt(1.2, -9), 'PLAIN_DK', 'road shoulder should read as a darker verge');
  let rock = 0, tot = 0;
  for (let x = -34; x <= 34; x += 2) {
    for (let z = -26; z <= 46; z += 2) {
      if (!inPlain(x, z, 1.25, 1.4)) continue;
      const e = 0.06;
      const gx = (lands.ground(x + e, z) - lands.ground(x - e, z)) / (2 * e);
      const gz = (lands.ground(x, z + e) - lands.ground(x, z - e)) / (2 * e);
      const l = 1 / Math.hypot(gx, 1, gz);
      const m = lands.terrainMat(x, lands.ground(x, z), z, -gx * l, l, -gz * l);
      const k = typeof m === 'string' ? m : m.k;
      tot++;
      if (k === 'STONE_DK@lim' || k === 'CLIFF@lim') rock++;
    }
  }
  const rockShare = rock / tot;
  assert.ok(rockShare > 0.05 && rockShare < 0.35, `plain rock share out of bounds (${rockShare.toFixed(3)})`);
});

test('lands macro is finite, solid at landmarks and empty far away', () => {
  for (let x = -60; x <= 60; x += 20) {
    for (let z = -60; z <= 60; z += 20) {
      for (const y of [-2, 0, 5, 20]) assert.ok(Number.isFinite(lands.macro(x, y, z)), `macro(${x},${y},${z})`);
    }
  }
  assert.ok(lands.macro(0, 2.5, -30) < 0, 'erdtree trunk interior must be solid');
  assert.ok(lands.macro(-25.4, lands.anchors.limgrave[1], 12.8) < 0, 'limgrave keep interior must be solid');
  assert.ok(lands.macro(27.6, lands.anchors.caelid[1] - 1.2, 20.2) < 0, 'caelid hero tree must be solid');
  assert.ok(lands.macro(0, 40, -4) > 0, 'far above must be empty');
  assert.ok(lands.macro(0, 5, 80) > 0, 'outside coast must be empty');
});

test('lands wetness is bounded and peaks in the caelid rot pool', () => {
  for (let x = -50; x <= 50; x += 10) {
    for (let z = -50; z <= 50; z += 10) {
      const w = lands.wetness(x, 0, z);
      assert.ok(Number.isFinite(w) && w >= 0 && w <= 1, `wetness(${x},${z})=${w}`);
    }
  }
  assert.ok(lands.wetness(32.2, 0, 18.4) > lands.wetness(0, 0, -4), 'rot pool must be wetter than plain hub');
});

test('lands shots and anchors are finite, framed inside bounds, and focused', () => {
  assert.deepEqual(Object.keys(lands.shots).sort(), ['caelid', 'erdtree', 'limgrave', 'overview']);
  const b = lands.bounds;
  for (const name of Object.keys(lands.anchors)) {
    assert.equal(lands.anchors[name].length, 3, `anchor ${name}`);
    lands.anchors[name].forEach((v) => assert.ok(Number.isFinite(v), `anchor ${name}`));
  }
  for (const name of Object.keys(lands.shots)) {
    const s = lands.shots[name];
    assert.ok(Number.isFinite(s.yaw) && Number.isFinite(s.pitch) && Number.isFinite(s.dist), `${name} angles/dist`);
    assert.ok(Number.isFinite(s.padding) && s.padding >= 0, `${name} padding`);
    assert.equal(s.target.length, 3, `${name} target`);
    s.target.forEach((v) => assert.ok(Number.isFinite(v), `${name} target`));
    assert.ok(Math.hypot(s.target[0] - b.cx, s.target[2] - b.cz) <= b.radius, `${name} target outside bounds`);
    assert.ok(s.target[1] >= b.yMin && s.target[1] <= b.yMax, `${name} target y outside bounds`);
    assert.ok(lands.anchors[s.focus], `${name} focus ${s.focus} is not an anchor`);
  }
  assert.equal(lands.shots.overview.fit, true);
});
