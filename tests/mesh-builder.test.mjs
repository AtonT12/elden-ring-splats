import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MESH_SCHEMA, meshRng, createMeshBuilder, gridMesh, boxMesh, meshHash
} from '../src/gen/meshBuilder.js';
import { build, sdf } from '../src/index.js';

const FLAT = { height: () => 0, color: () => [0.5, 0.6, 0.7] };

function triNormal(p, a, b, c) {
  const i3 = (n) => n * 3;
  const ax = p[i3(a)], ay = p[i3(a) + 1], az = p[i3(a) + 2];
  const bx = p[i3(b)], by = p[i3(b) + 1], bz = p[i3(b) + 2];
  const cx = p[i3(c)], cy = p[i3(c) + 1], cz = p[i3(c) + 2];
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const vx = cx - ax, vy = cy - ay, vz = cz - az;
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

test('gridMesh counts, finiteness, unit normals and bounds', () => {
  const nx = 4, nz = 3, x0 = -2, z0 = 1, dx = 0.5, dz = 0.7;
  const height = (x, z) => Math.sin(x * 1.3) + Math.cos(z * 0.9) * 0.5;
  const B = createMeshBuilder(1000, 1000);
  gridMesh(B, { nx, nz, x0, z0, dx, dz, height, color: FLAT.color });
  const md = B.finish();

  assert.equal(md.vertexCount, (nx + 1) * (nz + 1));
  assert.equal(md.indexCount, nx * nz * 6);
  assert.equal(md.position.length, md.vertexCount * 3);
  assert.equal(md.index.length, md.indexCount);

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < md.vertexCount; i++) {
    const i3 = i * 3;
    const x = md.position[i3], y = md.position[i3 + 1], z = md.position[i3 + 2];
    assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z), `pos ${i}`);
    for (let k = 0; k < 3; k++) {
      assert.ok(Number.isFinite(md.normal[i3 + k]), `nor ${i}`);
      assert.ok(Number.isFinite(md.color[i3 + k]), `col ${i}`);
    }
    const nl = Math.hypot(md.normal[i3], md.normal[i3 + 1], md.normal[i3 + 2]);
    assert.ok(Math.abs(nl - 1) < 1e-6, `normal ${i} not unit (len ${nl})`);
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }

  assert.deepEqual(md.bounds.min, [minX, minY, minZ]);
  assert.deepEqual(md.bounds.max, [maxX, maxY, maxZ]);
  assert.ok(Math.abs(md.bounds.min[0] - x0) < 1e-6);
  assert.ok(Math.abs(md.bounds.max[0] - (x0 + nx * dx)) < 1e-6);
  assert.ok(Math.abs(md.bounds.min[2] - z0) < 1e-6);
  assert.ok(Math.abs(md.bounds.max[2] - (z0 + nz * dz)) < 1e-6);
});

test('gridMesh winding is CCW from +Y', () => {
  const nx = 5, nz = 5;
  const B = createMeshBuilder(1000, 1000);
  gridMesh(B, { nx, nz, x0: 0, z0: 0, dx: 1, dz: 1, ...FLAT });
  const md = B.finish();
  for (let t = 0; t < md.indexCount; t += 3) {
    const n = triNormal(md.position, md.index[t], md.index[t + 1], md.index[t + 2]);
    assert.ok(n[1] > 0, `triangle ${t / 3} not CCW from +Y (ny=${n[1]})`);
  }
});

test('boxMesh produces 24/36 with outward unit normals and containing bounds', () => {
  const B = createMeshBuilder(1000, 1000);
  boxMesh(B, { cx: 3, cy: 2, cz: -1, sx: 4, sy: 2, sz: 6, yaw: 0, color: [0.2, 0.3, 0.4] });
  const md = B.finish();
  assert.equal(md.vertexCount, 24);
  assert.equal(md.indexCount, 36);

  const cx = 3, cy = 2, cz = -1, hx = 2, hy = 1, hz = 3;
  for (let i = 0; i < md.vertexCount; i++) {
    const i3 = i * 3;
    const x = md.position[i3], y = md.position[i3 + 1], z = md.position[i3 + 2];
    const nx = md.normal[i3], ny = md.normal[i3 + 1], nz = md.normal[i3 + 2];
    assert.ok(Math.abs(Math.hypot(nx, ny, nz) - 1) < 1e-6, `face normal ${i} not unit`);
    const dot = (x - cx) * nx + (y - cy) * ny + (z - cz) * nz;
    assert.ok(dot > 0, `face normal ${i} does not point away from centre (dot=${dot})`);
  }

  assert.deepEqual(md.bounds.min, [cx - hx, cy - hy, cz - hz]);
  assert.deepEqual(md.bounds.max, [cx + hx, cy + hy, cz + hz]);
});

test('meshHash is deterministic and changes when a vertex moves', () => {
  const x0 = 0, z0 = 0, dx = 1, dz = 1;
  const base = (x, z) => Math.sin(x) + z * 0.2;
  const build = (h) => {
    const B = createMeshBuilder(1000, 1000);
    gridMesh(B, { nx: 3, nz: 3, x0, z0, dx, dz, height: h, color: FLAT.color });
    boxMesh(B, { cx: 5, cy: 1, cz: 5, sx: 2, sy: 2, sz: 2, yaw: 0.3, color: [1, 1, 1] });
    return B.finish();
  };
  const hA = base;
  const hB = (x, z) => base(x, z) + (x === x0 && z === z0 ? 1e-3 : 0);

  const a1 = build(hA), a2 = build(hA), b = build(hB);
  assert.equal(a1.hash, a2.hash);
  assert.notEqual(a1.hash, b.hash);
  assert.match(a1.hash, /^[0-9A-F]{8}$/);
  assert.equal(meshHash(a1), a1.hash);
});

test('capacity guards throw instead of writing out of bounds', () => {
  assert.throws(() => {
    const B = createMeshBuilder(2, 100);
    B.vert(0, 0, 0, 0, 1, 0, 1, 1, 1);
    B.vert(1, 0, 0, 0, 1, 0, 1, 1, 1);
    B.vert(2, 0, 0, 0, 1, 0, 1, 1, 1);
  }, /capacity/);

  assert.throws(() => {
    const B = createMeshBuilder(10, 6);
    const a = B.vert(0, 0, 0, 0, 1, 0, 1, 1, 1);
    const b = B.vert(1, 0, 0, 0, 1, 0, 1, 1, 1);
    const c = B.vert(1, 1, 0, 0, 1, 0, 1, 1, 1);
    const d = B.vert(0, 1, 0, 0, 1, 0, 1, 1, 1);
    B.quad(a, b, c, d);
    B.tri(a, b, c);
  }, /capacity/);
});

test('cloud build is bit-identical with a mesh build in between', async () => {
  const lands = sdf.scenes.lands;
  const cloudA = await build(lands, 'aster', 6000);

  const rng = meshRng('lands', 'aster', 'mesh-test');
  const B = createMeshBuilder(10000, 10000);
  assert.equal(typeof rng, 'function');
  assert.ok(rng() >= 0 && rng() < 1);
  gridMesh(B, { nx: 4, nz: 4, x0: 0, z0: 0, dx: 1, dz: 1, height: (x, z) => Math.sin(x) + z * 0.1, color: () => [0.5, 0.5, 0.5] });
  boxMesh(B, { cx: 2, cy: 1, cz: 2, sx: 1, sy: 1, sz: 1, yaw: 0.2, color: [0.9, 0.9, 0.9] });
  const md = B.finish();
  assert.ok(md.hash.length === 8);

  const cloudB = await build(lands, 'aster', 6000);
  assert.equal(cloudA.hash, cloudB.hash);
  assert.equal(cloudA.count, 6000);
  assert.equal(MESH_SCHEMA, 1);
});
