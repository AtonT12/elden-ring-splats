/* bakeTerms.js — shared bake constant tables (M2.1, v4 §6).
   JS (bakeCPU) and TSL (bakeGPU, M2.2) each implement the formula once;
   both read this table so the two paths cannot drift. Values are verbatim
   from the legacy B.push segments. */

export var HA = [0.02, 0.09, 0.24, 0.55, 1.10];   // AO tap heights
export var AO_W = [1.0, 0.72, 0.52, 0.37, 0.27];
export var SUN_T = [0.5, 1.04, 1.80, 2.90, 4.40, 6.60, 9.80];

/* Glow target = c0 * k + b per channel (keeps emissive hue). */
export var GLOW = { kr: 2.45, br: 0.12, kg: 1.68, bg: 0.08, kb: 1.06, bb: 0.04 };

/* Albedo variation: tv = base + amp * noise2(x*freq, z*freq, tintSeed). */
export var VARY = { base: 0.82, amp: 0.34, freq: 0.23 };

/* Mean of that variation, for surfaces that carry no per-point albedo noise
   (the hybrid world mesh). */
export var ALBEDO_MEAN = VARY.base;

/* Three-point light balance of finishPoint (bakeCPU) / bakeGPU:
     kd = (keyBase + keyGain * key) * (shBase + shGain * sh) * ao
     ka = (ambBase + ambSky * sky + bounce * max(-ny, 0)) * (ambShBase + ambShGain * sh) * ao
   The mesh shader reads the same numbers for its ao = sh = 1 case. */
export var LIGHT = {
  keyBase: 0.08, keyGain: 0.92,
  ambBase: 0.34, ambSky: 0.48, bounce: 0.14
};

/* Strata bands: warp = snoise2(x*freq, z*freq, warpSeed) * warpAmp;
   band = 0.5+0.5*sin((y+warp)*bandFreq); st = 1-depth*m+gain*m*band. */
export var STRATA = { freq: 0.28, warpAmp: 0.65, warpSeed: 97, bandFreq: 5.2, depth: 0.24, gain: 0.34 };

/* Bark fluting around the Y axis. */
export var BARK = { flutes: 22.0, yFreq: 0.9, nFreq: 3.0, nYFreq: 0.4, nSeed: 51, nAmp: 1.6, depth: 0.22, gain: 0.28 };

/* Weathering noise call sites (M2b): x = px*fx + ox, z = pz*fz + oz, seed.
   JS (finishPoint) and TSL (bakeGPU) read this one table so the two paths
   cannot drift. */
export var WEATHER_NOISE = {
  low: { fx: 0.31, ox: 1.7, fz: 0.27, oz: -2.3, seed: 311 },
  high: { fx: 1.17, ox: -4.1, fz: 1.13, oz: 7.7, seed: 503 },
  ero: { fx: 0.74, ox: 8.3, fz: 0.69, oz: -5.6, seed: 701 }
};
