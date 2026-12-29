/* terrainMesh.js — indexed heightfield for the whole 40 m Limgrave slice.
   Heights come straight from scene.ground (no lift, no added relief) so the
   mesh coincides with the surrounding splat ground; colours come from the
   scene's own terrain material function (worldTerrainMat for `lands`), mapped
   through scene.mats to linear RGB. Deterministic: no RNG. */
import { C } from '../../core/index.js';
import { VARY } from '../../gen/bakeTerms.js';
import { SLICE_MIN, SLICE_MAX } from './slice.js';

const N = 80; // 80x80 cells over the 40 m square -> 0.5 m cells, 81x81 verts

/* The splat bake multiplies every varying material's albedo by
   VARY.base + VARY.amp * noise2(...) (gen/bakeCPU.js). The mesh has no
   per-vertex albedo noise, so it takes the noise's mean: VARY.base. Without
   it the mesh ground renders ~20% brighter than the splat ground it
   replaces. */
const ALBEDO_MEAN = VARY.base;

export function buildTerrainMesh(B, { scene }) {
  const mats = scene.mats || {};
  const matCache = new Map();
  function matColor(key) {
    if (!key) return null;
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
  function terrainColor(x, y, z, nx, ny, nz) {
    if (typeof scene.terrainMat !== 'function') {
      return matColor('PLAIN') || matColor('GROUND') || [0.5, 0.5, 0.5];
    }
    const m = scene.terrainMat(x, y, z, nx, ny, nz);
    if (typeof m === 'string') return matColor(m);
    if (m && typeof m === 'object') {
      const a = matColor(m.k);
      if (m.m && m.t > 0 && a) {
        const b = matColor(m.m), t = Math.min(1, Math.max(0, m.t));
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      }
      return a;
    }
    return matColor('PLAIN') || [0.5, 0.5, 0.5];
  }

  const W = N + 1;
  const dx = (SLICE_MAX[0] - SLICE_MIN[0]) / N;
  const dz = (SLICE_MAX[1] - SLICE_MIN[1]) / N;
  const heights = new Float32Array(W * W);
  for (let j = 0; j < W; j++) {
    for (let i = 0; i < W; i++) {
      heights[j * W + i] = scene.ground(SLICE_MIN[0] + i * dx, SLICE_MIN[1] + j * dz);
    }
  }

  const ids = new Array(W * W);
  for (let j = 0; j < W; j++) {
    for (let i = 0; i < W; i++) {
      const x = SLICE_MIN[0] + i * dx, z = SLICE_MIN[1] + j * dz;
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
      const col = terrainColor(x, y, z, nx, ny, nz);
      ids[j * W + i] = B.vert(x, y, z, nx, ny, nz,
        col[0] * ALBEDO_MEAN, col[1] * ALBEDO_MEAN, col[2] * ALBEDO_MEAN);
    }
  }
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const a = ids[j * W + i];
      const b = ids[(j + 1) * W + i];
      const c = ids[(j + 1) * W + i + 1];
      const d = ids[j * W + i + 1];
      B.quad(a, b, c, d); // same winding as gridMesh: CCW seen from +Y
    }
  }
  return W * W;
}
