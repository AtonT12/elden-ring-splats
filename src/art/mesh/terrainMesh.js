/* terrainMesh.js — indexed heightfield for the whole 40 m Limgrave slice.
   Heights come straight from scene.ground (no lift, no added relief) so the
   mesh coincides with the surrounding splat ground; colours come from the
   scene's own terrain material function (worldTerrainMat for `lands`), mapped
   through scene.mats to linear RGB. Deterministic: no RNG. */
import { C } from '../../core/index.js';
import { ALBEDO_MEAN } from '../../gen/bakeTerms.js';
import { LAYER } from '../../gen/meshBuilder.js';
import { SLICE_MIN, SLICE_MAX, SLICE_MARGIN } from './slice.js';

const N = 80; // 80x80 cells -> ~0.5 m cells, 81x81 verts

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
    const base = baseOf(key);
    if (base === 'CLIFF' || base === 'STONE_DK') return LAYER.ROCK;
    if (base === 'GROUND' || base === 'PLAIN' || base === 'PLAIN_DK') return LAYER.GRASS;
    return LAYER.SOIL; // MUD, ROAD and anything else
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
  lookup.matColor = matColor;
  lookup.layerForKey = layerForKey;
  return lookup;
}

export function buildTerrainMesh(B, { scene }) {
  const terrainColor = createTerrainLookup(scene);

  const X0 = SLICE_MIN[0] - SLICE_MARGIN, Z0 = SLICE_MIN[1] - SLICE_MARGIN;
  const W = N + 1;
  const dx = (SLICE_MAX[0] - SLICE_MIN[0] + 2 * SLICE_MARGIN) / N;
  const dz = (SLICE_MAX[1] - SLICE_MIN[1] + 2 * SLICE_MARGIN) / N;
  const heights = new Float32Array(W * W);
  for (let j = 0; j < W; j++) {
    for (let i = 0; i < W; i++) {
      heights[j * W + i] = scene.ground(X0 + i * dx, Z0 + j * dz);
    }
  }

  const ids = new Array(W * W);
  for (let j = 0; j < W; j++) {
    for (let i = 0; i < W; i++) {
      const x = X0 + i * dx, z = Z0 + j * dz;
      const y = heights[j * W + i];
      const gx = i === 0 ? (heights[j * W + 1] - y) / dx
        : i === N ? (y - heights[j * W + N - 1]) / dx
        : (heights[j * W + i + 1] - heights[j * W + i - 1]) / (2 * dx);
      const gz = j === 0 ? (heights[W + i] - y) / dz
        : j === N ? (y - heights[(N - 1) * W + i]) / dz
        : (heights[(j + 1) * W + i] - heights[(j - 1) * W + i]) / (2 * dz);
      let nx = -gx, ny = 1, nz = -gz;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      const [col, layer] = terrainColor(x, y, z, nx, ny, nz);
      ids[j * W + i] = B.vert(x, y, z, nx, ny, nz,
        col[0] * ALBEDO_MEAN, col[1] * ALBEDO_MEAN, col[2] * ALBEDO_MEAN, layer);
    }
  }
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const a = ids[j * W + i];
      const b = ids[(j + 1) * W + i];
      const c = ids[(j + 1) * W + i + 1];
      const d = ids[j * W + i + 1];
      B.quad(a, b, c, d); // CCW seen from +Y
    }
  }
}
