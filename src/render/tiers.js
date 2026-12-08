/* tiers.js — quality tier table + pure reducers (no three import, node-safe).
   Render-knobs-only tiers (M1.6): count stays user-controlled; tier switches
   never rebuild. v4 §7 q0–q3 rows + sortHz; Ascended (M3+) not included. */

export var TIERS = [
  { w: 640, h: 360, maxPx: 20, dof: 0.00, bloom: 0.00, sortHz: 8 },
  { w: 960, h: 540, maxPx: 26, dof: 0.70, bloom: 0.05, sortHz: 10 },
  { w: 1280, h: 720, maxPx: 34, dof: 1.15, bloom: 0.10, sortHz: 15 },
  { w: 1600, h: 900, maxPx: 42, dof: 1.50, bloom: 0.14, sortHz: 20 }
];
for (const row of TIERS) Object.freeze(row);
Object.freeze(TIERS);

export function clampQuality(q) {
  return Math.max(0, Math.min(3, q | 0));
}

/* Explicit ?sortHz wins over the tier default. Global isFinite coerces
   ("" / null pass); Number.isFinite keeps the contract falsifiable. */
export function sortHzFor(q, explicit) {
  if (explicit !== null && explicit !== undefined && Number.isFinite(explicit)) return explicit;
  return TIERS[clampQuality(q)].sortHz;
}

/* Stateless fps-driven auto reducer. Caller owns gating (fixed ?quality,
   paused), elapsed computation, and side effects (setQuality + relayout).
   Thresholds mirror the legacy autoQuality loop. */
export function autoStep(s) {
  var low = s.lowFor, high = s.highFor;
  if (s.fps < 34) { low += s.elapsed; high = 0; }
  else if (s.fps > 56) { high += s.elapsed; low = 0; }
  else {
    low = Math.max(0, low - s.elapsed * 0.45);
    high = Math.max(0, high - s.elapsed * 0.25);
  }
  if (low > 3.0 && s.quality > 0) return { action: 'down', lowFor: 0, highFor: 0 };
  if (high > 6.0 && s.quality < 3) return { action: 'up', lowFor: 0, highFor: 0 };
  return { action: null, lowFor: low, highFor: high };
}

/* Startup benchmark gate: fixed ?quality, bench/cover flows (own harnesses),
   and software rendering (timing meaningless, tier already pinned) skip it. */
export function shouldBenchmark(s) {
  return !!s.first && s.quality === null && !s.bench && !s.cover && !s.isSoftware;
}

/* Startup benchmark decision: >22ms drop a tier, <8ms raise one. */
export function benchTier(initial, avgMs) {
  if (avgMs > 22) return Math.max(0, initial - 1);
  if (avgMs < 8) return Math.min(3, initial + 1);
  return initial;
}
