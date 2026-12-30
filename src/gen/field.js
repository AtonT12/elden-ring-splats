/* field.js — voxel density field, pure-JS reference (M2.2, P2).
   No three import: node-safe for tests. The TSL compute mirror lives in
   fieldNode.js (browser-only) and must match this file tap-for-tap.
   Convention: field values are per-cell masses on a regular grid over an
   AABB; deposit and sampling share one cell-centered trilinear mapping, so
   deposit conserves total mass exactly for interior points (border cells
   clamp and may shed mass — callers pad bounds).

   Scatter weight per splat (v4 §6 M2.2): w = alp * PI * (SIGMA * rad *
   CUTOFF)^2 with SIGMA=0.339, CUTOFF=2.95 (imported from kernel constants
   via bakeTerms-adjacent literals to keep this file dependency-free). */
import { SUN_T } from './bakeTerms.js';

export const SIGMA = 0.339;
export const CUTOFF = 2.95;
/* u32 fixed-point scale for the TSL atomic scatter. Measured on 30k real
   builds (all realms): voxel masses span 1e-10..1.5, p50 ~0.01; a 150k
   dense voxel stays <= ~10 mass. At FIXED_SCALE=65536 that is ~6.6e5,
   six orders below u32max. Error contract (pinned in field.test.mjs):
   relative error < 1% for taps >= 50 quanta, absolute error <= half a
   quantum below that (tiny taps are negligible dust for cone integrals). */
export const FIXED_SCALE = 65536;
/* Sun transmittance march reuses the shadow-march taps. */
export const SUN_MARCH = SUN_T;

export function gridDims(bounds, res) {
  const nx = Math.max(1, Math.ceil((bounds.max[0] - bounds.min[0]) / res));
  const ny = Math.max(1, Math.ceil((bounds.max[1] - bounds.min[1]) / res));
  const nz = Math.max(1, Math.ceil((bounds.max[2] - bounds.min[2]) / res));
  return { nx, ny, nz };
}

/* Cell resolution for continent-scale fields: at res 0.5 a >70-wide box
   would explode the cell budget (110-wide continent ~220^2 x height), so
   large spans auto-drop to res 1.0. Small realms keep `base`. */
export function fieldRes(bounds, base = 0.5) {
  const span = Math.max(bounds.max[0] - bounds.min[0], bounds.max[2] - bounds.min[2]);
  return span > 70 ? 1.0 : base;
}

/* Deposit: each splat spreads its area weight over its footprint
   (R = CUTOFF*SIGMA*rad) with a discrete Gaussian, normalized over the
   visited stencil so interior splats conserve mass exactly. The stencil is
   (2r+1)^3 with r = clamp(ceil(R/res), 1, 3); bigger splats clamp (mass
   loss at the rim, documented) — FAR/background blobs are clamped, their
   AO contribution is negligible and FAR is scoped out of diffs anyway.
   Border cells clamp and may shed mass; callers pad bounds. */
export function scatterDensity(points, bounds, res = 0.5) {
  const { nx, ny, nz } = gridDims(bounds, res);
  const field = new Float32Array(nx * ny * nz);
  const n = Math.floor(points.center.length / 3);
  const sx = res, sy = res, sz = res;
  for (let p = 0; p < n; p++) {
    const rad = points.rad[p];
    const w = points.alp[p] * Math.PI * Math.pow(SIGMA * rad * CUTOFF, 2);
    if (!(w > 0)) continue;
    const sig = SIGMA * rad;
    const R = CUTOFF * sig;
    let r = Math.ceil(R / res);
    if (r < 1) r = 1; else if (r > 3) r = 3;
    const cx = points.center[p * 3], cy = points.center[p * 3 + 1], cz = points.center[p * 3 + 2];
    const bx = Math.floor((cx - bounds.min[0]) / sx);
    const by = Math.floor((cy - bounds.min[1]) / sy);
    const bz = Math.floor((cz - bounds.min[2]) / sz);
    let norm = 0;
    for (let dz = -r; dz <= r; dz++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const d2 = Math.pow(bounds.min[0] + (bx + dx + 0.5) * sx - cx, 2) +
            Math.pow(bounds.min[1] + (by + dy + 0.5) * sy - cy, 2) +
            Math.pow(bounds.min[2] + (bz + dz + 0.5) * sz - cz, 2);
          norm += Math.exp(-0.5 * d2 / (sig * sig));
        }
      }
    }
    if (!(norm > 0)) continue;
    for (let dz = -r; dz <= r; dz++) {
      const z = bz + dz;
      if (z < 0 || z >= nz) continue;
      for (let dy = -r; dy <= r; dy++) {
        const y = by + dy;
        if (y < 0 || y >= ny) continue;
        for (let dx = -r; dx <= r; dx++) {
          const x = bx + dx;
          if (x < 0 || x >= nx) continue;
          const d2 = Math.pow(bounds.min[0] + (x + 0.5) * sx - cx, 2) +
            Math.pow(bounds.min[1] + (y + 0.5) * sy - cy, 2) +
            Math.pow(bounds.min[2] + (z + 0.5) * sz - cz, 2);
          field[(z * ny + y) * nx + x] += w * Math.exp(-0.5 * d2 / (sig * sig)) / norm;
        }
      }
    }
  }
  return { field, nx, ny, nz };
}

/* Trilinear sample with the same cell-centered mapping; out-of-range clamps. */
export function sampleField(field, dims, bounds, x, y, z) {
  const { nx, ny, nz } = dims;
  const gx = (x - bounds.min[0]) / ((bounds.max[0] - bounds.min[0]) / nx) - 0.5;
  const gy = (y - bounds.min[1]) / ((bounds.max[1] - bounds.min[1]) / ny) - 0.5;
  const gz = (z - bounds.min[2]) / ((bounds.max[2] - bounds.min[2]) / nz) - 0.5;
  const at = (x, y, z) => {
    x = Math.min(nx - 1, Math.max(0, x));
    y = Math.min(ny - 1, Math.max(0, y));
    z = Math.min(nz - 1, Math.max(0, z));
    return field[(z * ny + y) * nx + x];
  };
  const ix = Math.floor(gx), iy = Math.floor(gy), iz = Math.floor(gz);
  const fx = gx - ix, fy = gy - iy, fz = gz - iz;
  let acc = 0;
  for (let dx = 0; dx <= 1; dx++) {
    const wx = dx ? fx : 1 - fx;
    for (let dy = 0; dy <= 1; dy++) {
      const wy = dy ? fy : 1 - fy;
      for (let dz = 0; dz <= 1; dz++) {
        const wz = dz ? fz : 1 - fz;
        acc += at(ix + dx, iy + dy, iz + dz) * wx * wy * wz;
      }
    }
  }
  return acc;
}

/* Cloud AABB plus pad (covers splat footprints and the first sun-march
   taps; the far march clamps by design — see bakeGPU transmittance).
   Background/FAR splats are excluded when cloud.matTable is present (real
   clouds carry normalize() output: matTable.list[cloud.mat[i]] is the
   record, and cloud.mat may also be a key string in synthetic clouds):
   with far ridges pushed to ~190 the unfiltered AABB would explode the
   voxel grid to 100M+ cells. Suffixed keys (FAR@erd, FAR_DEEP, ...) are
   caught by the /^FAR/ test. If every point would be skipped, fall back
   to the unfiltered AABB. Pad-per-side behaviour is unchanged. */
export function boundsFromCloud(cloud, pad) {
  pad = pad === undefined ? 2.0 : pad;
  const table = cloud.matTable;
  const list = table ? (table.list || (Array.isArray(table) ? table : null)) : null;
  const byKey = table ? table.byKey : null;
  const isFar = (i) => {
    if (!table || !cloud.mat) return false;
    const id = cloud.mat[i];
    let rec = null;
    if (list) rec = list[id];
    if (!rec && byKey) rec = byKey[id];
    if (!rec && id && typeof id === 'object') rec = id;
    return rec ? /^FAR/.test(rec.key || '') : false;
  };
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let kept = 0;
  for (let i = 0; i < cloud.count; i++) {
    if (isFar(i)) continue;
    kept++;
    const x = cloud.pos[i * 3], y = cloud.pos[i * 3 + 1], z = cloud.pos[i * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  if (kept === 0 && cloud.count > 0) {
    for (let i = 0; i < cloud.count; i++) {
      const x = cloud.pos[i * 3], y = cloud.pos[i * 3 + 1], z = cloud.pos[i * 3 + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
  }
  return {
    min: [minX - pad, minY - pad, minZ - pad],
    max: [maxX + pad, maxY + pad, maxZ + pad]
  };
}
