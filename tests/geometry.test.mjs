import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine } from './_engine.mjs';

const ER = await loadEngine();

function collector() {
  const points = [];
  const push = function (x, y, z, nx, ny, nz, mat) {
    points.push({ x, y, z, nx, ny, nz, mat });
  };
  return { points, push };
}

function assertFinitePoints(points) {
  for (const p of points) {
    for (const k of ['x', 'y', 'z', 'nx', 'ny', 'nz']) assert.ok(Number.isFinite(p[k]), `${k} not finite`);
    assert.ok(Math.abs(Math.hypot(p.nx, p.ny, p.nz) - 1) < 1e-6, 'normal not unit length');
  }
}

test('geometry localRng is deterministic and path-sensitive', () => {
  const G = ER.geometry;
  const a = G.localRng('erdtree', 'aster', 'tree-skeleton');
  const b = G.localRng('erdtree', 'aster', 'tree-skeleton');
  const c = G.localRng('erdtree', 'aster', 'roots');
  assert.equal(typeof a, 'function');
  for (let i = 0; i < 20; i++) {
    const v = a();
    assert.equal(v, b());
    assert.notEqual(v, c());
    assert.ok(v >= 0 && v < 1);
  }
});

test('sweep emits exact finite points and survives duplicate points and zero radii', () => {
  const G = ER.geometry;
  const points = [0, 0, 0, 0, 0, 0, 0, 2, 0, 0.3, 2.2, 0];
  const radii = [0.1, 0, 0.2, 0.1];
  const run = function () {
    const c = collector();
    G.sweep(G.localRng('test', 'seed', 'sweep'), 220, points, radii, c.push, { mat: 'BARK' });
    return c.points;
  };
  const first = run();
  const second = run();
  assert.equal(first.length, 220);
  assert.deepEqual(first, second);
  assertFinitePoints(first);
  assert.ok(first.every(function (p) { return p.mat === 'BARK'; }));
});

test('erodedEllipsoid emits exact points and changes shape with warp', () => {
  const G = ER.geometry;
  const plain = collector();
  const rough = collector();
  G.erodedEllipsoid(G.localRng('test', 'seed', 'plain'), 180, [1, 2, 3], [2, 3, 4], plain.push,
    { mat: 'ROCK', warp: 0, seed: 17 });
  G.erodedEllipsoid(G.localRng('test', 'seed', 'plain'), 180, [1, 2, 3], [2, 3, 4], rough.push,
    { mat: 'ROCK', warp: 0.8, seed: 17 });
  assert.equal(plain.points.length, 180);
  assert.equal(rough.points.length, 180);
  assertFinitePoints(plain.points);
  assertFinitePoints(rough.points);
  assert.notDeepEqual(plain.points, rough.points);
});

test('ruinedWall excludes openings and returns zero for degenerate walls', () => {
  const G = ER.geometry;
  const c = collector();
  const origin = [1, 0, -2];
  const yaw = 0.37;
  G.ruinedWall(G.localRng('test', 'seed', 'wall'), 1600, origin, 10, 6, 1, yaw, c.push, {
    mat: 'STONE',
    damage: 0.35,
    openings: [{ u: 0, v: 3, w: 3, h: 2, arch: false }]
  });
  assert.equal(c.points.length, 1600);
  assertFinitePoints(c.points);
  const ca = Math.cos(yaw), sa = Math.sin(yaw);
  for (const p of c.points) {
    const dx = p.x - origin[0], dz = p.z - origin[2];
    const lx = dx * ca - dz * sa;
    const ly = p.y - origin[1];
    assert.ok(!(Math.abs(lx) < 1.5 - 1e-6 && Math.abs(ly - 3) < 1 - 1e-6),
      'point landed inside opening');
  }

  const zero = collector();
  G.ruinedWall(G.localRng('test', 'seed', 'wall'), 100, [0, 0, 0], 0, 6, 1, 0, zero.push, { mat: 'STONE' });
  assert.equal(zero.points.length, 0);

  const covered = collector();
  G.ruinedWall(G.localRng('test', 'seed', 'wall'), 100, [0, 0, 0], 10, 6, 1, 0, covered.push, {
    mat: 'STONE',
    openings: [{ u: 0, v: 3, w: 10, h: 6, arch: false }]
  });
  assert.equal(covered.points.length, 0);
});

test('branchTree obeys depth and segment caps; spendSegs emits exact n', () => {
  const G = ER.geometry;
  const tree = G.branchTree(G.localRng('test', 'seed', 'tree'), {
    root: [0, 0, 0], dir: [0, 1, 0], len: 2, rad: 0.3,
    depth: 8, kids: 4, tilt: 0.7, lenDecay: 0.7, radDecay: 0.62,
    upBias: 0.2, droop: 0.03
  });
  const count = tree.segs.length / 9;
  assert.ok(count > 10);
  assert.ok(count <= 2000);
  assert.ok(tree.tips.length >= 4);
  for (const v of tree.segs) assert.ok(Number.isFinite(v));
  for (const v of tree.tips) assert.ok(Number.isFinite(v));

  const again = G.branchTree(G.localRng('test', 'seed', 'tree'), {
    root: [0, 0, 0], dir: [0, 1, 0], len: 2, rad: 0.3,
    depth: 8, kids: 4, tilt: 0.7, lenDecay: 0.7, radDecay: 0.62,
    upBias: 0.2, droop: 0.03
  });
  assert.deepEqual(tree, again);

  const c = collector();
  G.spendSegs(G.localRng('test', 'seed', 'spend'), 321, tree.segs, c.push, { mat: 'BARK' });
  assert.equal(c.points.length, 321);
  assertFinitePoints(c.points);
});

test('scatter respects exclusions, is deterministic and terminates when no area is legal', () => {
  const G = ER.geometry;
  const run = function () {
    const pts = [];
    const made = G.scatter(
      G.localRng('test', 'seed', 'scatter'), 100,
      { cx: 0, cz: 0, radius: 10 },
      {
        hfn: function () { return 0; },
        slopeMin: 0,
        slopeMax: 1,
        density: 1,
        exclude: function (x, z) { return Math.hypot(x, z) < 3; }
      },
      function (x, z, y, slope) {
        pts.push({ x, z, y, slope });
        return true;
      }
    );
    return { made, pts };
  };
  const first = run();
  const second = run();
  assert.equal(first.made, 100);
  assert.deepEqual(first.pts, second.pts);
  for (const p of first.pts) {
    assert.ok(Math.hypot(p.x, p.z) >= 3 - 1e-9);
    assert.ok(Math.hypot(p.x, p.z) <= 10 + 1e-9);
  }

  const none = G.scatter(
    G.localRng('test', 'seed', 'none'), 100,
    { cx: 0, cz: 0, radius: 0.5 },
    {
      hfn: function () { return 0; },
      slopeMin: 0,
      slopeMax: 1,
      density: 1,
      exclude: function () { return true; }
    },
    function () { return true; }
  );
  assert.equal(none, 0);
});
