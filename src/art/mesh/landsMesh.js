/* landsMesh.js — the hybrid repr's mesh scene for the lands world: the
   Limgrave 40 m vertical slice (terrain + ruined wall + tower + boulder +
   dead tree), appended into one indexed mesh. Coordinates come from
   slice.js, so the mesh, the splat mask and the dev cameras agree. */
import { createMeshBuilder, meshRng } from '../../gen/meshBuilder.js';
import { buildTerrainMesh } from './terrainMesh.js';
import { buildArchMesh } from './archMesh.js';
import { buildPropMesh } from './propMesh.js';

/* Capacity: terrain 6561/38400 + arch <= 8000/30000 + props <= 6000/24000. */
export function buildLandsMesh({ scene, seed, count }) {
  void count;
  const B = createMeshBuilder(24000, 100000);
  buildTerrainMesh(B, { scene });
  const rng = meshRng(scene.id, seed, 'landsMesh/slice');
  buildArchMesh(B, { scene, rng });
  buildPropMesh(B, { scene, rng });
  return B.finish();
}
