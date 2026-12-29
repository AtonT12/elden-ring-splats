import test from 'node:test';
import assert from 'node:assert/strict';
import { MESH_SCHEMA, LAYER, meshRng, createMeshBuilder } from '../src/gen/meshBuilder.js';
import { buildLandsMesh } from '../src/art/mesh/landsMesh.js';
import { build, sdf } from '../src/index.js';

function triNormal(p, a, b, c) {
  const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
  const bx = p[b * 3], by = p[b * 3 + 1], bz = p[b * 3 + 2];
  const cx = p[c * 3], cy = p[c * 3 + 1], cz = p[c * 3 + 2];
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const vx = cx - ax, vy = cy - ay, vz = cz - az;
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

test('the builder guards capacity and refuses writes after finish', () => {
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

  const B = createMeshBuilder(4, 6);
  B.vert(0, 0, 0, 0, 1, 0, 1, 1, 1);
  const first = B.finish();
  assert.equal(B.finish(), first);
  assert.throws(() => B.vert(1, 0, 0, 0, 1, 0, 1, 1, 1), /finished/);
});

test('the mesh hash is stable for equal input and moves when a vertex does', () => {
  const make = (dy, layer) => {
    const B = createMeshBuilder(8, 12);
    const a = B.vert(0, dy, 0, 0, 1, 0, 1, 1, 1, layer);
    const b = B.vert(1, 0, 0, 0, 1, 0, 1, 1, 1, layer);
    const c = B.vert(1, 0, 1, 0, 1, 0, 1, 1, 1, layer);
    B.tri(a, b, c);
    return B.finish();
  };
  assert.equal(make(0).hash, make(0).hash);
  assert.notEqual(make(0).hash, make(0.01).hash);
  assert.notEqual(make(0, LAYER.ROCK).hash, make(0, LAYER.BARK).hash);
  assert.ok(make(0).layer instanceof Float32Array);
  assert.equal(make(0).layer.length, make(0).vertexCount);
  assert.deepEqual([...make(0, 2.4).layer], [2, 2, 2]);
  assert.match(make(0).hash, /^[0-9A-F]{8}$/);
  assert.equal(MESH_SCHEMA, 1);
});

test('the lands slice mesh is deterministic and consistently wound', () => {
  const scene = sdf.scenes.lands;
  const a = buildLandsMesh({ scene, seed: 'aster' });
  const b = buildLandsMesh({ scene, seed: 'aster' });
  const c = buildLandsMesh({ scene, seed: 'vesper' });
  assert.equal(a.hash, b.hash);
  assert.notEqual(a.hash, c.hash);
  assert.equal(a.vertexCount, 71495);
  assert.equal(a.indexCount, 157764);
  assert.ok(a.layer instanceof Float32Array);
  assert.equal(a.layer.length, a.vertexCount);
  const seenLayers = new Set();
  let grassVerts = 0;
  for (let i = 0; i < a.layer.length; i++) {
    assert.ok(Number.isInteger(a.layer[i]) && a.layer[i] >= 0 && a.layer[i] <= 4, `layer ${i}: ${a.layer[i]}`);
    seenLayers.add(a.layer[i]);
    if (a.layer[i] === LAYER.GRASS) grassVerts++;
  }
  assert.ok(grassVerts >= 15000, `slice mesh grass verts ${grassVerts}`);
  for (const id of [LAYER.ROCK, LAYER.SOIL, LAYER.GRASS, LAYER.MASONRY, LAYER.BARK]) {
    assert.ok(seenLayers.has(id), `slice mesh missing layer ${id}`);
  }

  for (let i = 0; i < a.position.length; i++) {
    assert.ok(Number.isFinite(a.position[i]), `pos ${i}`);
    assert.ok(Number.isFinite(a.normal[i]), `nor ${i}`);
    assert.ok(Number.isFinite(a.color[i]), `col ${i}`);
  }
  /* Every triangle's geometric normal must agree with the stored vertex
     normals: an inverted winding would be back-face culled in the renderer. */
  for (let t = 0; t < a.indexCount; t += 3) {
    const ia = a.index[t], ib = a.index[t + 1], ic = a.index[t + 2];
    const n = triNormal(a.position, ia, ib, ic);
    const len = Math.hypot(n[0], n[1], n[2]);
    assert.ok(len > 1e-9, `degenerate triangle ${t / 3}`);
    let dot = 0;
    for (const i of [ia, ib, ic]) {
      dot += (n[0] * a.normal[i * 3] + n[1] * a.normal[i * 3 + 1] + n[2] * a.normal[i * 3 + 2]) / len;
    }
    assert.ok(dot > 0, `triangle ${t / 3} winds against its stored normals`);
  }
});

test('the mesh rng stream never disturbs the cloud build', async () => {
  const lands = sdf.scenes.lands;
  const cloudA = await build(lands, 'aster', 6000);

  const rng = meshRng('lands', 'aster', 'mesh-test');
  assert.equal(typeof rng, 'function');
  assert.ok(rng() >= 0 && rng() < 1);
  const B = createMeshBuilder(10000, 10000);
  const a = B.vert(0, 0, 0, 0, 1, 0, 1, 1, 1);
  const b = B.vert(1, 0, 0, 0, 1, 0, 1, 1, 1);
  const c = B.vert(1, 1, 0, 0, 1, 0, 1, 1, 1);
  B.tri(a, b, c);
  assert.equal(B.finish().hash.length, 8);

  const cloudB = await build(lands, 'aster', 6000);
  assert.equal(cloudA.hash, cloudB.hash);
  assert.equal(cloudA.count, 6000);
});
