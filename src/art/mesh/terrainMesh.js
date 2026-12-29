/* terrainMesh.js — indexed heightfield for one chunk square (see
   chunkMesh.js). Heights come straight from scene.ground (no lift, no
   added relief) so the mesh coincides with the surrounding splat ground;
   colours come from the scene's own terrain material function
   (worldTerrainMat for `lands`), mapped through scene.mats to linear RGB.
   Deterministic: no RNG. Quads whose 4 corners are all off-land (past the
   scene coast) are skipped, so a chunk at the coast does not hang a plate
   over the abyss; their vertices stay in the buffer unused. */
import { C } from '../../core/index.js';
import { ALBEDO_MEAN } from '../../gen/bakeTerms.js';
import { LAYER } from '../../gen/meshBuilder.js';

/* Shared terrain-material lookup, used by the terrain mesh itself and by
   the vegetation builders (grass placement/colour). One closure per scene
   resolution, colour cache shared. lookup(x,y,z,nx,ny,nz) resolves
   scene.terrainMat at the point and returns [unscaledLinearColour, layer,
   effectiveBaseKey] (effective = the mix-dominant key for object results);
   colours are NOT premultiplied by ALBEDO_MEAN — callers scale as needed.
   matColor/layerForKey are attached for raw key lookups. */
export function createTerrainLookup(scene) {
  const mats = scene.mats || {};
  const matCache = new Map();
  function matColor(key) {
    if (typeof key !== 'string') key = 'PLAIN';
    let c = matCache.get(key);
    if (c) return c;
    let rec = mats[key];
    if (!rec && key.indexOf('@') >= 0) rec = mats[key.slice(0, key.indexOf('@'))];
    if (!rec) rec = mats.PLAIN || mats.GROUND || mats[key.split('@')[0] + '@lim'];
    c = rec && typeof rec.color === 'string' ? C.hexLin(rec.color)
      : rec && Array.isArray(rec.color) ? rec.color.slice(0, 3)
      : [0.5, 0.5, 0.5];
    matCache.set(key, c);
    return c;
  }
  function baseOf(key) {
    return typeof key === 'string' ? key.split('@')[0] : '';
  }
  function layerForKey(key) {
    return layerOfBase(baseOf(key));
  }
  /* Colour, layer and effective base key from the same terrainMat()
     resolution, so they agree. */
  function lookup(x, y, z, nx, ny, nz) {
    const m = scene.terrainMat(x, y, z, nx, ny, nz);
    if (typeof m === 'string') return [matColor(m), layerForKey(m), baseOf(m)];
    if (m && typeof m === 'object') {
      const a = matColor(m.k);
      if (m.m && m.t > 0) {
        const b = matColor(m.m), t = Math.min(1, Math.max(0, m.t));
        const col = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
        const eff = t > 0.5 ? m.m : m.k;
        return [col, layerForKey(eff), baseOf(eff)];
      }
      return [a, layerForKey(m.k), baseOf(m.k)];
    }
    return [matColor('PLAIN'), layerForKey('PLAIN'), 'PLAIN'];
  }
  return lookup;
}

function layerOfBase(base) {
  if (base === 'CLIFF' || base === 'STONE_DK' || base === 'STONE') return LAYER.ROCK;
  if (base === 'GROUND' || base === 'PLAIN' || base === 'PLAIN_DK') return LAYER.GRASS;
  return LAYER.SOIL; // MUD, ROAD and anything else
}

/* Terrain material base -> mask class shared with the hybrid splat mask:
     1 = ground-only key, 2 = also used by architecture/props (STONE_DK castle
         masonry, STONE walls, the Caelid bone/ruin set) so it only counts when
         the splat faces up, 0 = not a terrain key. */
const TERRAIN_CLASS = {
  GROUND: 1, CLIFF: 1, PLAIN: 1, PLAIN_DK: 1, ROAD: 1, MUD: 1, CRUST: 1, CHAR: 1, SOIL: 1,
  STONE_DK: 2, STONE: 2, BONE: 2, PALE: 2, RUST: 2
};
export function terrainMaskClass(base) {
  return TERRAIN_CLASS[base] || 0;
}

/* Terrain grid covering [x0, x0+size] x [z0, z0+size] exactly with `cells`
   cells per side. Adjacent chunks therefore share boundary coordinates and
   heights (scene.ground at the same world point), so the plates meet with
   no cracks. `lookup` is an optional shared createTerrainLookup(scene). */
export function buildTerrainMesh(B, { scene, x0, z0, size, cells, lookup }) {
  const terrainColor = lookup || createTerrainLookup(scene);

  const N = cells;
  const X0 = x0, Z0 = z0;
  const W = N + 1;
  const dx = size / N;
  const dz = size / N;
  const heights = new Float32Array(W * W);
  for (let j = 0; j < W; j++) {
    for (let i = 0; i < W; i++) {
      heights[j * W + i] = scene.ground(X0 + i * dx, Z0 + j * dz);
    }
  }

  const offLand = new Uint8Array(W * W);
  for (let j = 0; j < W; j++) {
    for (let i = 0; i < W; i++) {
      const x = X0 + i * dx, z = Z0 + j * dz;
      if (Math.hypot(x, z) > scene.coastRadius(Math.atan2(z, x)) + 0.05) offLand[j * W + i] = 1;
    }
  }
  /* Kept quads + the vertices they actually reference: coast-clipped chunks
     would otherwise upload (and hash) thousands of unused vertices. */
  const keep = new Uint8Array(N * N);
  const used = new Uint8Array(W * W);
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const k00 = j * W + i, k01 = (j + 1) * W + i;
      const k11 = (j + 1) * W + i + 1, k10 = j * W + i + 1;
      if (offLand[k00] && offLand[k01] && offLand[k11] && offLand[k10]) continue;
      keep[j * N + i] = 1;
      used[k00] = used[k01] = used[k11] = used[k10] = 1;
    }
  }

  const ids = new Array(W * W).fill(-1);
  for (let j = 0; j < W; j++) {
    for (let i = 0; i < W; i++) {
      const k = j * W + i;
      if (!used[k]) continue;
      const x = X0 + i * dx, z = Z0 + j * dz;
      const y = heights[k];
      /* Central differences everywhere — at the chunk border sample the
         neighbour chunk's world height too, so shared-edge normals agree
         across chunk seams (one-sided differences made a shading seam). */
      const xm = i === 0 ? scene.ground(x - dx, z) : heights[j * W + i - 1];
      const xp = i === N ? scene.ground(x + dx, z) : heights[j * W + i + 1];
      const zm = j === 0 ? scene.ground(x, z - dz) : heights[(j - 1) * W + i];
      const zp = j === N ? scene.ground(x, z + dz) : heights[(j + 1) * W + i];
      const gx = (xp - xm) / (2 * dx);
      const gz = (zp - zm) / (2 * dz);
      let nx = -gx, ny = 1, nz = -gz;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      const [col, layer] = terrainColor(x, y, z, nx, ny, nz);
      ids[k] = B.vert(x, y, z, nx, ny, nz,
        col[0] * ALBEDO_MEAN, col[1] * ALBEDO_MEAN, col[2] * ALBEDO_MEAN, layer);
    }
  }
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      if (!keep[j * N + i]) continue;
      const k00 = j * W + i, k01 = (j + 1) * W + i;
      const k11 = (j + 1) * W + i + 1, k10 = j * W + i + 1;
      B.quad(ids[k00], ids[k01], ids[k11], ids[k10]); // CCW seen from +Y
    }
  }
}
