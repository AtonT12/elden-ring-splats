/* kernel.js — the splat footprint.
   The legacy kernel was exp(-4.35·u²) over a quad of half-extent `px`, i.e.
   σ = 0.339·px. We keep that mapping (SIGMA) so every material radius that
   was tuned against the old renderer still means the same thing, and we
   window the Gaussian so it reaches exactly 0 at the quad edge instead of
   being hard-discarded at 13.5% alpha. */
import { Fn, float, exp } from 'three/tsl';

export const SIGMA = 0.339;      // 1 / sqrt(8.7)
export const CUTOFF_DEFAULT = 2.95; // quad half-extent in σ; 2.95 matches legacy ±2.95σ tails (D2: 2.5 truncated to ~72% area, hole +13%)
export const KERNEL_2D_DEFAULT = 0.3; // px² low-pass added to the 2D covariance

/* k(r) = (exp(-r²/2) - exp(-c²/2)) / (1 - exp(-c²/2)), r in σ units. */
export function kernelAlphaNode(r2, cutoff) {
  return Fn(() => {
    const e = exp(cutoff.mul(cutoff).mul(-0.5)).toVar('kernelEdge');
    return exp(r2.mul(-0.5)).sub(e).div(float(1).sub(e));
  })();
}

export function kernelAlphaCPU(r, cutoff) {
  const e = Math.exp(-0.5 * cutoff * cutoff);
  return (Math.exp(-0.5 * r * r) - e) / (1 - e);
}
