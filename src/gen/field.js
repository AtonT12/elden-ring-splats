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

/* Deposit every splat's area weight with cell-centered trilinear weights.
   points = { center: Float32Array(n*3), rad: Float32Array(n), alp: Float32Array(n) }. */
export function scatterDensity(points, bounds, res = 0.25) {
  const { nx, ny, nz } = gridDims(bounds, res);
  const field = new Float32Array(nx * ny * nz);
  const n = Math.floor(points.center.length / 3);
  const sx = res, sy = res, sz = res;
  for (let p = 0; p < n; p++) {
    const w = points.alp[p] * Math.PI * Math.pow(SIGMA * points.rad[p] * CUTOFF, 2);
    if (!(w > 0)) continue;
    const gx = (points.center[p * 3] - bounds.min[0]) / sx - 0.5;
    const gy = (points.center[p * 3 + 1] - bounds.min[1]) / sy - 0.5;
    const gz = (points.center[p * 3 + 2] - bounds.min[2]) / sz - 0.5;
    const ix = Math.floor(gx), iy = Math.floor(gy), iz = Math.floor(gz);
    const fx = gx - ix, fy = gy - iy, fz = gz - iz;
    for (let dx = 0; dx <= 1; dx++) {
      const x = ix + dx;
      if (x < 0 || x >= nx) continue;
      const wx = dx ? fx : 1 - fx;
      for (let dy = 0; dy <= 1; dy++) {
        const y = iy + dy;
        if (y < 0 || y >= ny) continue;
        const wy = dy ? fy : 1 - fy;
        for (let dz = 0; dz <= 1; dz++) {
          const z = iz + dz;
          if (z < 0 || z >= nz) continue;
          const wz = dz ? fz : 1 - fz;
          field[(z * ny + y) * nx + x] += w * wx * wy * wz;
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
