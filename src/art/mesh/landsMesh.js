/* landsMesh.js — the hybrid repr's mesh scene for the lands world: the
   Limgrave 40 m vertical slice (terrain + ruined wall + tower + boulder +
   dead tree), appended into one indexed mesh. Coordinates come from
   slice.js, so the mesh, the splat mask and the dev cameras agree. */
import { createMeshBuilder, meshRng } from '../../gen/meshBuilder.js';
import { buildTerrainMesh } from './terrainMesh.js';
import { buildArchMesh } from './archMesh.js';
import { buildPropMesh } from './propMesh.js';

/* Capacity: terrain 6561/38400 + wall & tower ~2000/3000 + boulder & tree
   ~950/5400, measured at 9495 verts / 46764 indices. */
export function buildLandsMesh({ scene, seed }) {
  const B = createMeshBuilder(12000, 60000);
  buildTerrainMesh(B, { scene });
  const rng = meshRng(scene.id, seed, 'landsMesh/slice');
  buildArchMesh(B, { scene, rng });
  buildPropMesh(B, { scene, rng });
  return B.finish();
}
