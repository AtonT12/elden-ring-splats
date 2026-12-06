/* covariance.js — 3D covariance from a surface normal.
   Σ = s²·[I − k·N Nᵀ] with s = sigma·rad and k = 1 − t².
   t = mix(1, oriFloor, ori·orient): t = 1 is a sphere (animated splats),
   t = oriFloor is a thin disc lying in the surface.

   Returns the six unique entries as nodes (call it inside the vertex Fn). */
import { float, mix, clamp } from 'three/tsl';

export function covarianceFromNormal(N, rad, ori, u) {
  const t = mix(float(1), u.uOriFloor, clamp(ori, 0, 1).mul(u.uOrient)).toVar('discT');
  const k = float(1).sub(t.mul(t)).toVar('discK');
  const s2 = rad.mul(u.uSigma).pow2().toVar('sigma2');

  const nx = N.x, ny = N.y, nz = N.z;
  return {
    c00: s2.mul(float(1).sub(k.mul(nx.mul(nx)))).toVar('c00'),
    c01: s2.mul(k.mul(nx.mul(ny))).negate().toVar('c01'),
    c02: s2.mul(k.mul(nx.mul(nz))).negate().toVar('c02'),
    c11: s2.mul(float(1).sub(k.mul(ny.mul(ny)))).toVar('c11'),
    c12: s2.mul(k.mul(ny.mul(nz))).negate().toVar('c12'),
    c22: s2.mul(float(1).sub(k.mul(nz.mul(nz)))).toVar('c22')
  };
}

/* JavaScript mirror used by the tests and by the CPU sort diagnostics. */
export function covarianceFromNormalCPU(nx, ny, nz, rad, ori, sigma, orient, oriFloor) {
  const o = Math.min(1, Math.max(0, ori)) * orient;
  const t = 1 + (oriFloor - 1) * o;
  const k = 1 - t * t;
  const s2 = (sigma * rad) * (sigma * rad);
  return [
    s2 * (1 - k * nx * nx),
    -s2 * k * nx * ny,
    -s2 * k * nx * nz,
    s2 * (1 - k * ny * ny),
    -s2 * k * ny * nz,
    s2 * (1 - k * nz * nz)
  ];
}
