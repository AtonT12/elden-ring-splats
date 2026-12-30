/* tiers.js — quality tier table + pure reducers (no three import, node-safe).
   Render-knobs-only tiers (M1.6): count stays user-controlled; tier switches
   never rebuild. v4 §7 q0–q3 rows + sortHz.
   M3 adds the screen-space AO knobs: gbuf (G-buffer + GTAO; gbufScale is the
   G-buffer resolution relative to the drawing buffer — 0.5 below tier 4),
   aoSamples and aoRadius (world units). Tiers 0/1 keep AO off.
   M3.3/M3.4 add the deferred-pipeline knobs: fog (half-res volumetric sun
   in-scatter; v4 §7 keeps 体积雾 off below tier 3) with fogSteps, and bloomMip
   (mip-chain bloom replaces the 8-tap at tier 3).
   M4.4 adds tier 4 Ascended (q4 only via ?quality=4 or the UI seg — the
   auto reducers below never raise to 4) plus the M4 pass knobs it will gate:
   dof2/ssgi/ssr flags and the GPU particle budget. M4.4 only exposes the
   numbers; the passes themselves land in M4.5–M4.7.
   M5.0 adds detail (shader-detail gate: q0/q1/q2 = 0, q3/q4 = 1).
   M6.2 adds lod (chunked far-block LOD gate: q0/q1 = 1 aggressive, q2/q3/q4 = 0).
   Continent prep: q3 fogSteps 12->24, q4 32->48 (finer raymarch over a large
   world; q3 stays the default cinematic tier). The lod column is deliberately
   unchanged (q0/q1 stay 1, q2/q3/q4 stay 0): main.js will force LOD on q2+
   only for large-radius scenes by setting R.opts.lod = 1, so existing
   small-realm outputs/baselines stay put. */

export var TIERS = [
  { w: 640, h: 360, maxPx: 20, dof: 0.00, bloom: 0.00, sortHz: 8, gbuf: 0, gbufScale: 0.5, aoSamples: 0, aoRadius: 1.2, aoScale: 1.25, fog: 0, fogSteps: 0, bloomMip: 0, taa: 0, dof2: 0, ssgi: 0, ssr: 0, particles: 0, detail: 0, lod: 1 },
  { w: 960, h: 540, maxPx: 26, dof: 0.70, bloom: 0.05, sortHz: 10, gbuf: 0, gbufScale: 0.5, aoSamples: 0, aoRadius: 1.2, aoScale: 1.25, fog: 0, fogSteps: 0, bloomMip: 0, taa: 0, dof2: 0, ssgi: 0, ssr: 0, particles: 2000, detail: 0, lod: 1 },
  { w: 1280, h: 720, maxPx: 34, dof: 1.15, bloom: 0.10, sortHz: 15, gbuf: 1, gbufScale: 0.5, aoSamples: 4, aoRadius: 1.2, aoScale: 1.25, fog: 0, fogSteps: 0, bloomMip: 0, taa: 'taau', dof2: 0, ssgi: 0, ssr: 0, particles: 6000, detail: 0, lod: 0 },
  { w: 1600, h: 900, maxPx: 42, dof: 1.50, bloom: 0.14, sortHz: 20, gbuf: 1, gbufScale: 0.5, aoSamples: 6, aoRadius: 1.2, aoScale: 1.25, fog: 1, fogSteps: 24, bloomMip: 1, taa: 'traa', dof2: 0, ssgi: 0, ssr: 0, particles: 12000, detail: 1, lod: 0 },
  { w: 2560, h: 1440, maxPx: 64, dof: 1.50, bloom: 0.14, sortHz: 30, gbuf: 1, gbufScale: 1.0, aoSamples: 16, aoRadius: 1.2, aoScale: 1.25, fog: 1, fogSteps: 48, bloomMip: 1, taa: 'traa', dof2: 1, ssgi: 1, ssr: 1, particles: 20000, detail: 1, lod: 0 }
];
for (const row of TIERS) Object.freeze(row);
Object.freeze(TIERS);

export function clampQuality(q) {
  return Math.max(0, Math.min(4, q | 0));
}

/* Explicit ?sortHz wins over the tier default. Global isFinite coerces
   ("" / null pass); Number.isFinite keeps the contract falsifiable. */
export function sortHzFor(q, explicit) {
  if (explicit !== null && explicit !== undefined && Number.isFinite(explicit)) return explicit;
  return TIERS[clampQuality(q)].sortHz;
}

/* Stateless fps-driven auto reducer. Caller owns gating (fixed ?quality,
   paused), elapsed computation, and side effects (setQuality + relayout).
   Thresholds mirror the legacy autoQuality loop. The up-branch cap stays
   at tier 3 (M4.4): auto selection never raises to Ascended (4). */
export function autoStep(s) {
  var low = s.lowFor, high = s.highFor;
  if (s.fps < 45) { low += s.elapsed; high = 0; }
  else if (s.fps > 56) { high += s.elapsed; low = 0; }
  else {
    low = Math.max(0, low - s.elapsed * 0.45);
    high = Math.max(0, high - s.elapsed * 0.25);
  }
  if (low > 2.0 && s.quality > 0) return { action: 'down', lowFor: 0, highFor: 0 };
  if (high > 6.0 && s.quality < 3) return { action: 'up', lowFor: 0, highFor: 0 };
  return { action: null, lowFor: low, highFor: high };
}

/* Startup benchmark gate: fixed ?quality, bench/cover flows (own harnesses),
   and software rendering (timing meaningless, tier already pinned) skip it. */
export function shouldBenchmark(s) {
  return !!s.first && s.quality === null && !s.bench && !s.cover && !s.isSoftware;
}

/* Startup benchmark decision: >22ms drop a tier, <8ms raise one (capped
   at tier 3 — the benchmark never raises to Ascended (4), M4.4). */
export function benchTier(initial, avgMs) {
  if (avgMs > 22) return Math.max(0, initial - 1);
  if (avgMs < 8) return Math.min(3, initial + 1);
  return initial;
}

/* Dynamic resolution (M1.7): plain resolution scaling, no TAAU nodes.
   Tiers 0/1 target 33.3ms, tiers 2/3/4 target 16.7ms (v4 M1.7; M4.4 q4).
   Scale only buys ~10% (perf-ablation2: 0.5 saves ~10.5%); the real
   frame-rate lever is the tier row itself, so STEP stays coarse. */
export const RENDER_SCALE = { MIN: 0.5, MAX: 1.0, STEP: 0.1 };

export function scaleTargetMs(quality) {
  return clampQuality(quality) <= 1 ? 33.3 : 16.7;
}

/* Stateless render-scale reducer. Steps down/up by exactly STEP when the
   measured frame time is >25% over / <25% under target and no cooldown is
   pending; a change arms 0.5s of cooldown, otherwise cooldown decays. */
export function scaleStep(s) {
  var scale = s.scale, cooldown = s.cooldown;
  if (cooldown > 0) {
    return { scale: scale, cooldown: Math.max(0, cooldown - s.elapsed) };
  }
  var down = s.frameMs > s.targetMs * 1.25;
  var up = s.frameMs < s.targetMs * 0.75;
  if (down && scale > RENDER_SCALE.MIN) {
    var lo = Math.max(RENDER_SCALE.MIN, Math.round((scale - RENDER_SCALE.STEP) * 100) / 100);
    return { scale: lo, cooldown: 0.5 };
  }
  if (up && scale < RENDER_SCALE.MAX) {
    var hi = Math.min(RENDER_SCALE.MAX, Math.round((scale + RENDER_SCALE.STEP) * 100) / 100);
    return { scale: hi, cooldown: 0.5 };
  }
  return { scale: scale, cooldown: Math.max(0, cooldown - s.elapsed) };
}
