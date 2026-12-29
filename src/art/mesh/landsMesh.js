/* landsMesh.js — the hybrid repr's mesh scene for the lands world: the
   Limgrave 40 m vertical slice (terrain + ruined wall + tower + boulder +
   dead tree + grass blades + tree foliage), appended into one indexed mesh.
   Coordinates come from slice.js, so the mesh, the splat mask and the dev
   cameras agree. */
import { createMeshBuilder, meshRng } from '../../gen/meshBuilder.js';
import { buildTerrainMesh } from './terrainMesh.js';
import { buildArchMesh } from './archMesh.js';
import { buildPropMesh } from './propMesh.js';
import { buildGrassMesh } from './grassMesh.js';
import { buildFoliageMesh } from './foliageMesh.js';

/* Capacity: slice without blades 11495 verts / 49764 indices + grass 12000
   blades (60000 verts / 108000 indices) + foliage 500 leaves (2000 verts /
   3000 indices) = 71495 verts / 157764 indices measured; sized just above. */
export function buildLandsMesh({ scene, seed }) {
  const B = createMeshBuilder(80000, 175000);
  buildTerrainMesh(B, { scene });
  const rng = meshRng(scene.id, seed, 'landsMesh/slice');
  buildArchMesh(B, { scene, rng });
  buildPropMesh(B, { scene, rng });
  const vegRng = meshRng(scene.id, seed, 'landsMesh/veg');
  buildGrassMesh(B, { scene, rng: vegRng });
  buildFoliageMesh(B, { scene, rng: vegRng });
  return B.finish();
}
