/* volume.js — M3.2 runtime sun-transmittance volume (pure JS, node-safe).
   No three import: the browser side (render/volume/*) uploads the result.

   The volume is a small box around scene.bounds, NOT the cloud AABB. v4 §12.5
   already scopes the 3D transmittance volume to the scene envelope and notes
   that FAR ridges (54..110 units out) sit outside it, so fog beyond the
   envelope is simply unshadowed. Reusing the bake's cloud AABB instead would
   mean 13.3M cells at res 0.5 (measured on the three 150k realms) — ~106 MB as
   an rgba16float 3D texture — for shadowing that the fog never reads.

   tau uses the SAME taps and the SAME trilinear sample as the GPU bake
   (gen/bakeGPU.js: SUN_MARCH steps along the sun dir, cell-centred trilinear,
   clamped at the border), so fog shafts line up with the baked shadows.

   Big volumes: when res is omitted, volumeResFor drops spans >70 to
   res 1.0 (continent cell budget); small boxes keep VOLUME_RES 0.5 and
   an explicit res is always honoured. main.js calls volumeDensity
   without res, so the auto path is what it gets. */
import { scatterDensity, sampleField, gridDims, SUN_MARCH, SIGMA, CUTOFF } from './field.js';

export const VOLUME_RES = 0.5;
export const VOLUME_PAD = 2.0;

/* Auto cell resolution: horizontal span > 70 -> 1.0 (continent-scale cell
   budget), else VOLUME_RES. Mirrors field.fieldRes. */
export function volumeResFor(bounds) {
  const span = Math.max(bounds.max[0] - bounds.min[0], bounds.max[2] - bounds.min[2]);
  return span > 70 ? 1.0 : VOLUME_RES;
}

/* scene.bounds (cx/cz/radius/yMin/yMax) -> padded AABB. */
export function volumeBounds(scene, pad = VOLUME_PAD) {
  const b = scene.bounds;
  if (!b) throw new Error('volumeBounds: scene has no bounds');
  return {
    min: [b.cx - b.radius - pad, b.yMin - pad, b.cz - b.radius - pad],
    max: [b.cx + b.radius + pad, b.yMax + pad, b.cz + b.radius + pad]
  };
}

/* Keep only the splats that can deposit mass into the box. scatterDensity
   already skips out-of-range cells, but it still walks the full stencil and
   the normalisation pass for every point, so dropping the FAR tail (and
   anything else outside) is pure savings. `points` is { center, rad, alp }
   with center as a flat xyz array. */
export function pointsInVolume(points, bounds, res) {
  if (res === undefined || res === null) res = volumeResFor(bounds);
  const n = Math.floor(points.center.length / 3);
  const keep = [];
  for (let i = 0; i < n; i++) {
    const reach = CUTOFF * SIGMA * points.rad[i] + res;
    const x = points.center[i * 3], y = points.center[i * 3 + 1], z = points.center[i * 3 + 2];
    if (x < bounds.min[0] - reach || x > bounds.max[0] + reach) continue;
    if (y < bounds.min[1] - reach || y > bounds.max[1] + reach) continue;
    if (z < bounds.min[2] - reach || z > bounds.max[2] + reach) continue;
    keep.push(i);
  }
  const m = keep.length;
  const center = new Float32Array(m * 3);
  const rad = new Float32Array(m);
  const alp = new Float32Array(m);
  for (let k = 0; k < m; k++) {
    const i = keep[k];
    center[k * 3] = points.center[i * 3];
    center[k * 3 + 1] = points.center[i * 3 + 1];
    center[k * 3 + 2] = points.center[i * 3 + 2];
    rad[k] = points.rad[i];
    alp[k] = points.alp[i];
  }
  return { center, rad, alp, count: m, dropped: n - m };
}

/* Density field over the volume box. Returns the same shape as
   field.scatterDensity plus the filtered point count. */
export function volumeDensity(points, bounds, res) {
  if (res === undefined || res === null) res = volumeResFor(bounds);
  const filtered = pointsInVolume(points, bounds, res);
  const grid = scatterDensity(filtered, bounds, res);
  return { field: grid.field, nx: grid.nx, ny: grid.ny, nz: grid.nz, kept: filtered.count, dropped: filtered.dropped };
}

/* T(p) = exp(-tau(p)), tau = sum over SUN_MARCH taps of density * delta.
   Identical convention to bakeGPU's per-splat transmittance, evaluated once
   per cell instead of once per splat. */
export function sunTransmittance(field, dims, bounds, sunDir) {
  const { nx, ny, nz } = dims;
  const sx = (bounds.max[0] - bounds.min[0]) / nx;
  const sy = (bounds.max[1] - bounds.min[1]) / ny;
  const sz = (bounds.max[2] - bounds.min[2]) / nz;
  const dx = sunDir[0], dy = sunDir[1], dz = sunDir[2];
  const out = new Float32Array(nx * ny * nz);
  for (let z = 0; z < nz; z++) {
    const pz = bounds.min[2] + (z + 0.5) * sz;
    for (let y = 0; y < ny; y++) {
      const py = bounds.min[1] + (y + 0.5) * sy;
      for (let x = 0; x < nx; x++) {
        const px = bounds.min[0] + (x + 0.5) * sx;
        let tau = 0, prev = 0;
        for (let k = 0; k < SUN_MARCH.length; k++) {
          const s = SUN_MARCH[k];
          tau += sampleField(field, dims, bounds, px + dx * s, py + dy * s, pz + dz * s) * (s - prev);
          prev = s;
        }
        out[(z * ny + y) * nx + x] = Math.exp(-tau);
      }
    }
  }
  return out;
}

/* Everything the renderer needs for one (cloud, sun) pair. */
export function buildSunVolume(points, bounds, sunDir, res) {
  if (res === undefined || res === null) res = volumeResFor(bounds);
  const grid = volumeDensity(points, bounds, res);
  const dims = { nx: grid.nx, ny: grid.ny, nz: grid.nz };
  const T = sunTransmittance(grid.field, dims, bounds, sunDir);
  return { field: grid.field, T, nx: grid.nx, ny: grid.ny, nz: grid.nz, bounds, res, kept: grid.kept, dropped: grid.dropped };
}

/* Sample the transmittance volume with the same cell-centred trilinear
   mapping (used by tests and by any CPU-side debug readback). */
export function sampleVolume(vol, x, y, z) {
  return sampleField(vol.T, { nx: vol.nx, ny: vol.ny, nz: vol.nz }, vol.bounds, x, y, z);
}

export { gridDims, SUN_MARCH };
