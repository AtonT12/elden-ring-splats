import test from 'node:test';
import assert from 'node:assert/strict';
import { MESH_SCHEMA, LAYER, meshRng, createMeshBuilder } from '../src/gen/meshBuilder.js';
import { CHUNK, landChunkSlots, buildLandsChunks } from '../src/art/mesh/chunkMesh.js';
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
  assert.equal(MESH_SCHEMA, 2);
});

/* Every triangle's geometric normal must agree with the stored vertex
   normals: an inverted winding would be back-face culled in the renderer. */
function assertWound(mesh, label) {
  assert.ok(mesh.layer instanceof Float32Array, label);
  assert.equal(mesh.layer.length, mesh.vertexCount, label);
  for (let t = 0; t < mesh.indexCount; t += 3) {
    const ia = mesh.index[t], ib = mesh.index[t + 1], ic = mesh.index[t + 2];
    const n = triNormal(mesh.position, ia, ib, ic);
    const len = Math.hypot(n[0], n[1], n[2]);
    assert.ok(len > 1e-9, `${label} degenerate triangle ${t / 3}`);
    let dot = 0;
    for (const i of [ia, ib, ic]) {
      dot += (n[0] * mesh.normal[i * 3] + n[1] * mesh.normal[i * 3 + 1] + n[2] * mesh.normal[i * 3 + 2]) / len;
    }
    assert.ok(dot > 0, `${label} triangle ${t / 3} winds against its stored normals`);
  }
}

test('the lands chunks are deterministic, coast-clipped and consistently wound', () => {
  const scene = sdf.scenes.lands;

  const slots = landChunkSlots(scene);
  assert.equal(slots.length, 10);
  assert.ok(slots.some((s) => s.key === '0,0'));
  assert.deepEqual(slots.map((s) => s.key).sort(), [
    '-1,-1', '-1,0', '0,-1', '0,-2', '0,0', '1,-1', '1,-2', '1,0', '2,-1', '2,0'
  ]);
  for (const s of slots) {
    assert.equal(s.x0, CHUNK.originX + s.i * CHUNK.size);
    assert.equal(s.z0, CHUNK.originZ + s.j * CHUNK.size);
    assert.equal(s.cx, s.x0 + CHUNK.size / 2);
    assert.equal(s.cz, s.z0 + CHUNK.size / 2);
    assert.equal(s.size, CHUNK.size);
  }

  const a = buildLandsChunks({ scene, seed: 'aster' });
  const b = buildLandsChunks({ scene, seed: 'aster' });
  const c = buildLandsChunks({ scene, seed: 'vesper' });
  assert.match(a.hash, /^[0-9A-F]{8}$/);
  assert.equal(a.hash, b.hash);
  assert.deepEqual(a.chunks.map((x) => x.key), b.chunks.map((x) => x.key));
  assert.notEqual(a.hash, c.hash);

  const slice = a.chunks.find((x) => x.key === '0,0');
  assert.equal(slice.lo, null);
  assert.equal(slice.castShadow, true);
  assert.equal(slice.hi.vertexCount, 12277);
  assert.equal(slice.hi.indexCount, 46200);
  /* Feature chunks ('0,0' slice, '1,-1' Erdtree, '1,0' Caelid) draw at full
     detail and cast shadow; the other 7 keep a terrain lo plate. */
  const FEATURE = new Set(['0,0', '1,-1', '1,0']);
  for (const chunk of a.chunks) {
    if (chunk.key === 'far') {
      /* Low-poly horizon ring: always drawn, never a shadow caster, no lo. */
      assert.equal(chunk.lo, null);
      assert.equal(chunk.castShadow, false);
      assert.ok(chunk.hi.vertexCount > 0 && chunk.hi.indexCount > 0);
      continue;
    }
    if (FEATURE.has(chunk.key)) {
      assert.equal(chunk.lo, null, chunk.key);
      assert.equal(chunk.castShadow, true, chunk.key);
      assert.ok(chunk.hi.vertexCount > 6561, `${chunk.key} hi verts ${chunk.hi.vertexCount}`);
      assert.ok(chunk.hi.indexCount > 38400, `${chunk.key} hi indices ${chunk.hi.indexCount}`);
      continue;
    }
    assert.equal(chunk.castShadow, false, chunk.key);
    assert.ok(chunk.lo !== null, chunk.key);
    /* Coast-clipped chunks only emit vertices their kept quads reference. */
    assert.ok(chunk.hi.vertexCount > 0 && chunk.hi.vertexCount <= 6561 + 1280, `${chunk.key} hi verts ${chunk.hi.vertexCount}`);
    assert.ok(chunk.hi.indexCount <= 38400, `${chunk.key} hi indices ${chunk.hi.indexCount}`);
    assert.ok(chunk.lo.vertexCount > 0 && chunk.lo.vertexCount <= 1681 + 640, `${chunk.key} lo verts ${chunk.lo.vertexCount}`);
    assert.ok(chunk.lo.indexCount <= 9600, `${chunk.key} lo indices ${chunk.lo.indexCount}`);
  }

  const seenLayers = new Set();
  const meshes = [];
  for (const chunk of a.chunks) {
    meshes.push([chunk.key + ' hi', chunk.hi]);
    if (chunk.lo) meshes.push([chunk.key + ' lo', chunk.lo]);
  }
  for (const [label, mesh] of meshes) {
    assertWound(mesh, label);
    for (let i = 0; i < mesh.layer.length; i++) {
      assert.ok(Number.isInteger(mesh.layer[i]) && mesh.layer[i] >= 0 && mesh.layer[i] <= 4,
        `${label} layer ${i}: ${mesh.layer[i]}`);
      seenLayers.add(mesh.layer[i]);
    }
    for (let i = 0; i < mesh.position.length; i++) {
      assert.ok(Number.isFinite(mesh.position[i]), `${label} pos ${i}`);
      assert.ok(Number.isFinite(mesh.normal[i]), `${label} nor ${i}`);
      assert.ok(Number.isFinite(mesh.color[i]), `${label} col ${i}`);
    }
  }
  for (const id of [LAYER.ROCK, LAYER.SOIL, LAYER.GRASS, LAYER.MASONRY, LAYER.BARK]) {
    assert.ok(seenLayers.has(id), `chunks missing layer ${id}`);
  }

  /* Grass blades are instanced, not merged: same count for equal seeds, all
     instance arrays finite, deterministic across builds. */
  assert.equal(a.grass.count, 12000);
  assert.equal(a.grass.base.length, a.grass.count * 3);
  assert.equal(a.grass.yaw.length, a.grass.count);
  assert.equal(a.grass.color.length, a.grass.count * 3);
  for (const k of ['base', 'yaw', 'height', 'width', 'lean', 'color']) {
    for (let i = 0; i < a.grass[k].length; i++) assert.ok(Number.isFinite(a.grass[k][i]), `grass ${k} ${i}`);
    assert.deepEqual(Array.from(a.grass[k]), Array.from(b.grass[k]), `grass ${k} differs between builds`);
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
