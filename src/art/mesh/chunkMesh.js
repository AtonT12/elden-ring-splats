/* chunkMesh.js — the hybrid repr's mesh scene for the lands world, chunked
   over the continent: one 40 m terrain chunk per land-intersecting slot,
   each with a hi (LOD0, 80x80 cells) and a lo (LOD1, 40x40 cells) terrain
   plate. Feature chunks carry parametric meshes appended after their
   terrain, always draw at full detail (lo === null) and cast shadow:
   '0,0' the Limgrave slice (arch, props, grass, foliage) plus the keep and
   the lowland chapel/graveyard, '1,-1' the Erdtree trunk/roots plus the foot
   city and crossroads, '1,0' the Caelid boulder/tree/wall cluster plus the
   deadwood grove, stoneworks and stone ring. */
import { C } from '../../core/index.js';
import { createMeshBuilder, meshRng } from '../../gen/meshBuilder.js';
import { createTerrainLookup, buildTerrainMesh } from './terrainMesh.js';
import { buildArchMesh } from './archMesh.js';
import { buildPropMesh } from './propMesh.js';
import { buildGrassInstances } from './grassMesh.js';
import { buildFoliageMesh } from './foliageMesh.js';
import { buildErdTreeMesh, buildCaelidMesh } from './landmarks.js';
import { buildKeepMesh, buildCityMesh, buildCaelidDeadwoodMesh } from './landmarks2.js';
import {
  buildCrossroadsMesh, buildChapelMesh, buildGraveyardMesh,
  buildStoneRingMesh, buildCaelidStoneMesh
} from './landmarks3.js';
import { buildFarRingMesh } from './farMesh.js';

import { SLICE_MIN } from './slice.js';

export const CHUNK = { size: 40, originX: SLICE_MIN[0], originZ: SLICE_MIN[1] }; // slice square = chunk (0,0)

const HI_CELLS = 80; // 80x80 cells over 40 m (0.5 m cell; 81x81 = 6561 verts)
const LO_CELLS = 40; // 40x40 cells over 40 m (1 m cell; 41x41 = 1681 verts)

/* Chunk slots that intersect the landmass (no mesh data): deterministic
   from scene — a slot qualifies iff any point of a 9x9 sample grid over its
   square is on land (Math.hypot(x, z) <= scene.coastRadius(Math.atan2(z, x))).
   Candidate i/j ranges come from the largest sampled coast radius (padded
   by one chunk each way), ordered i ascending, then j. */
export function landChunkSlots(scene) {
  const { size, originX, originZ } = CHUNK;
  let maxR = 0;
  for (let s = 0; s < 720; s++) {
    const r = scene.coastRadius((s / 720) * Math.PI * 2);
    if (r > maxR) maxR = r;
  }
  const iMin = Math.floor((-maxR - originX) / size) - 1;
  const iMax = Math.floor((maxR - originX) / size) + 1;
  const jMin = Math.floor((-maxR - originZ) / size) - 1;
  const jMax = Math.floor((maxR - originZ) / size) + 1;

  const slots = [];
  for (let i = iMin; i <= iMax; i++) {
    for (let j = jMin; j <= jMax; j++) {
      const x0 = originX + i * size;
      const z0 = originZ + j * size;
      let onLand = false;
      for (let k = 0; k < 9 && !onLand; k++) {
        for (let m = 0; m < 9 && !onLand; m++) {
          const x = x0 + (k / 8) * size;
          const z = z0 + (m / 8) * size;
          if (Math.hypot(x, z) <= scene.coastRadius(Math.atan2(z, x))) onLand = true;
        }
      }
      if (!onLand) continue;
      slots.push({
        key: i + ',' + j,
        i, j,
        x0, z0,
        cx: x0 + size / 2,
        cz: z0 + size / 2,
        size
      });
    }
  }
  return slots;
}

function buildTerrainChunk(scene, slot, cells, lookup) {
  const w = cells + 1;
  /* grid + the 4-vert-per-edge boundary skirt quads */
  const B = createMeshBuilder(w * w + 16 * cells + 16, cells * cells * 6 + 24 * cells + 48);
  buildTerrainMesh(B, {
    scene, x0: slot.x0, z0: slot.z0, size: slot.size, cells, lookup
  });
  return B.finish();
}

/* -> { hash, chunks: [{ key, i, j, x0, z0, cx, cz, size, hi, lo, castShadow }] }
   hash is 8 uppercase hex, an FNV-1a aggregate over the chunk keys and the
   hi/lo content hashes, in chunk order (i ascending, then j). */
export function buildLandsChunks({ scene, seed }) {
  const lookup = createTerrainLookup(scene);
  const chunks = landChunkSlots(scene).map((slot) => {
    if (slot.key === '0,0') {
      const B = createMeshBuilder(32000, 80000);
      buildTerrainMesh(B, {
        scene, x0: slot.x0, z0: slot.z0, size: slot.size, cells: HI_CELLS, lookup
      });
      const rng = meshRng(scene.id, seed, 'landsMesh/slice');
      buildArchMesh(B, { scene, rng });
      buildPropMesh(B, { scene, rng });
      buildFoliageMesh(B, { scene, rng: meshRng(scene.id, seed, 'landsMesh/veg') });
      buildKeepMesh(B, { scene, rng: meshRng(scene.id, seed, 'chunk/keep') });
      buildChapelMesh(B, { scene, rng: meshRng(scene.id, seed, 'chunk/chapel') });
      return { ...slot, hi: B.finish(), lo: null, castShadow: true };
    }
    if (slot.key === '1,-1' || slot.key === '1,0') {
      /* hi terrain (6561 verts / <=38400 idx) + the landmark features */
      const B = createMeshBuilder(16000, 70000);
      buildTerrainMesh(B, {
        scene, x0: slot.x0, z0: slot.z0, size: slot.size, cells: HI_CELLS, lookup
      });
      if (slot.key === '1,-1') {
        const rng = meshRng(scene.id, seed, 'chunk/erdtree');
        buildErdTreeMesh(B, { scene, rng });
        buildCityMesh(B, { scene, rng: meshRng(scene.id, seed, 'chunk/city') });
        buildCrossroadsMesh(B, { scene, rng: meshRng(scene.id, seed, 'chunk/crossroads') });
        buildStoneRingMesh(B, { scene, rng: meshRng(scene.id, seed, 'chunk/stoneRing') });
      } else {
        const rng = meshRng(scene.id, seed, 'chunk/caelid');
        buildCaelidMesh(B, { scene, rng });
        buildCaelidDeadwoodMesh(B, { scene, rng: meshRng(scene.id, seed, 'chunk/caelidTrees') });
        buildGraveyardMesh(B, { scene, rng: meshRng(scene.id, seed, 'chunk/graveyard') });
        buildCaelidStoneMesh(B, { scene, rng: meshRng(scene.id, seed, 'chunk/caelidStone') });
      }
      return { ...slot, hi: B.finish(), lo: null, castShadow: true };
    }
    return {
      ...slot,
      hi: buildTerrainChunk(scene, slot, HI_CELLS, lookup),
      lo: buildTerrainChunk(scene, slot, LO_CELLS, lookup),
      castShadow: false
    };
  });

  /* Far ridge ring: the low-poly mesh horizon that replaces the splat far
     ridges (never a shadow caster, never LOD'd). */
  const farB = createMeshBuilder(2048, 8192);
  buildFarRingMesh(farB, { scene });
  chunks.push({
    key: 'far', i: 0, j: 0, x0: 0, z0: 0, size: 0, cx: 0, cz: 0,
    hi: farB.finish(), lo: null, castShadow: false
  });

  /* Grass blades are drawn as one InstancedMesh (shared template + per-instance
     base/yaw/scale/colour), not merged into the chunk geometry. */
  const grass = buildGrassInstances({ scene, seed, lookup });

  /* Grass content hash: a cheap FNV over every 16th instance value so a
     placement/colour change moves the aggregate hash, not just the count. */
  let gh = 0x811c9dc5;
  for (const k of ['base', 'yaw', 'height', 'width', 'lean', 'color']) {
    const a = grass[k];
    for (let i = 0; i < a.length; i += 16) gh = Math.imul(gh ^ Math.round(a[i] * 1024), 0x01000193);
  }
  let s = 'grass:' + grass.count + ':' + (gh >>> 0).toString(16) + '|';
  for (const c of chunks) s += c.key + ':' + c.hi.hash + ':' + (c.lo ? c.lo.hash : '-') + '|';
  const hash = C.fnv1a(s).toString(16).toUpperCase().padStart(8, '0');
  return { hash, chunks, grass };
}
