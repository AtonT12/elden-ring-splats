/* bakeCPU.js — the lighting segment of B.push, split out verbatim (M2.1,
   restructured M2a): bakeLight computes key/AO/shadow (skippable when the
   GPU supplies ao/sh); finishPoint runs kd/ka balance, glow, the jit draw,
   vary/strata/bark and weathering (moved here from sample.js so the GPU
   path shares one synthesis). rJit/aJit/pha draws stay in sample.js AFTER
   this call, preserving the legacy RNG order (jit first).

   bakePoint(B, P) -> { r, g, b, ao, sh, jit, mult, glowG } (legacy shape)
   bakeLight(B, P, m) -> { key, ao, sh }
   finishPoint(B, P, m, c0, key, ao, sh)
     -> { r, g, b, jit, mult, glowG, mossAmt, dustAmt, postMul }
   P = { x, y, z, nx, ny, nz }: bakeLight/finishPoint take m/c0 separately
   so the GPU path can inject ao/sh without re-running the macro taps.
   Draws EXACTLY ONE B.rng() value (in finishPoint). */
import { C } from '../core/index.js';
import { flags } from '../core/flags.js';
import { HA, AO_W, SUN_T, GLOW, VARY, STRATA, BARK, WEATHER_NOISE } from './bakeTerms.js';

export function surfaceKey(L, nx, ny, nz, dbl) {
  var key = nx * L[0] + ny * L[1] + nz * L[2];
  if (key < 0) key = dbl ? -key : 0;
  return key;
}

export function bakeLight(B, P, m) {
  var x = P.x, y = P.y, z = P.z, nx = P.nx, ny = P.ny, nz = P.nz;
  var L = B.L;
  var key = surfaceKey(L, nx, ny, nz, m.dbl);

  var ao = 1;
  if (!m.noAO && B.aoAmt > 0) {
    var occ = 0, h, macro = B.macro;
    for (var k = 0; k < 5; k++) {
      h = HA[k];
      occ += (h - macro(x + nx * h, y + ny * h, z + nz * h)) * AO_W[k];
    }
    // Two low tangent taps catch root/stone/ruin contact that the normal
    // ray misses. Cost is restricted to hero points per the gen budget.
    if (B.aoDetail) {
      var tx = -nz, ty = 0, tz = nx;
      var tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl; tz /= tl;
      var h1 = 0.11, h2 = 0.19;
      occ += 0.28 * (h1 - macro(x + tx * h1, y + h1 * 0.35, z + tz * h1));
      occ += 0.22 * (h2 - macro(x - tx * h2, y + h2 * 0.35, z - tz * h2));
    }
    ao = 1 - 1.95 * occ;
    if (ao < 0.10) ao = 0.10; else if (ao > 1) ao = 1;
    ao = Math.pow(ao, 1.32);
    if (B.aoAmt < 1) ao = 1 + (ao - 1) * B.aoAmt;
  }

  var sh = 1;
  if (B.shadow) {
    var macro2 = B.macro, pen = 1;
    for (var s = 0; s < 7; s++) {
      var d = macro2(x + L[0] * SUN_T[s], y + L[1] * SUN_T[s], z + L[2] * SUN_T[s]);
      if (d < 0.015) { pen = 0; break; }
      pen = Math.min(pen, 7.5 * d / SUN_T[s]);
    }
    sh = (flags.softshadow === false)
      ? (pen < 0.001 ? 0.20 : 1)
      : 0.22 + 0.78 * C.clamp(pen, 0, 1);
  }

  return { key: key, ao: ao, sh: sh };
}

export function finishPoint(B, P, m, c0, key, ao, sh, nz) {
  var x = P.x, y = P.y, ny = P.ny, z = P.z;
  var sky = 0.5 + 0.5 * ny;
  var bounce = Math.max(0, -ny) * 0.14;
  // Three-point light balance: warm directional key, sky hemisphere, and
  // warm/cool ground bounce so undersides keep sculptural clarity.
  var kd = (0.08 + 0.92 * key) * (0.50 + 0.50 * sh) * ao;
  var ka = (0.34 + 0.48 * sky + bounce) * (0.44 + 0.56 * sh) * ao;
  var lr = B.lc[0] * kd + B.ac[0] * ka;
  var lg = B.lc[1] * kd + B.ac[1] * ka;
  var lb = B.lc[2] * kd + B.ac[2] * ka;

  // Glow keeps its own hue instead of collapsing every emissive surface
  // toward the same chalk-white core.
  var g = m.glow * 0.44; if (g > 1) g = 1;
  if (g > 0) {
    var tgtR = c0[0] * GLOW.kr + GLOW.br;
    var tgtG = c0[1] * GLOW.kg + GLOW.bg;
    var tgtB = c0[2] * GLOW.kb + GLOW.bb;
    lr += (tgtR - lr) * g; lg += (tgtG - lg) * g; lb += (tgtB - lb) * g;
  }

  var jit = 0.970 + B.rng() * 0.060;
  var cr = c0[0] * lr * jit, cg = c0[1] * lg * jit, cb = c0[2] * lb * jit;
  var tv = 1, st = 1, bk = 1;
  if (m.vary) {
    tv = VARY.base + VARY.amp * C.noise2(x * VARY.freq, z * VARY.freq, B.tintSeed);
    cr *= tv; cg *= tv; cb *= tv;
  }
  if (m.strata) {
    var warp = C.snoise2(x * STRATA.freq, z * STRATA.freq, STRATA.warpSeed) * STRATA.warpAmp;
    var band = 0.5 + 0.5 * Math.sin((y + warp) * STRATA.bandFreq);
    st = 1 - m.strata * STRATA.depth + m.strata * STRATA.gain * band;
    cr *= st; cg *= st; cb *= st;
  }
  if (m.bark) {
    var ang = Math.atan2(z, x);
    var flute = 0.5 + 0.5 * Math.sin(ang * BARK.flutes + y * BARK.yFreq +
      C.snoise2(ang * BARK.nFreq, y * BARK.nYFreq, BARK.nSeed) * BARK.nAmp);
    bk = 1 - m.bark * BARK.depth + m.bark * BARK.gain * flute;
    cr *= bk; cg *= bk; cb *= bk;
  }

  var up = Math.max(0, ny);
  var weather = B.weather;
  var mossAmt = 0, dustAmt = 0, postMul = 1;
  if (weather) {
    var lowNoise = nz ? nz.low : C.noise2(x * WEATHER_NOISE.low.fx + WEATHER_NOISE.low.ox, z * WEATHER_NOISE.low.fz + WEATHER_NOISE.low.oz, WEATHER_NOISE.low.seed);
    if (m.moss > 0 && B.weatherMoss) {
      mossAmt = m.moss * up * up * (0.5 + 0.5 * (1 - ao)) * (0.35 + 0.65 * lowNoise);
      mossAmt = C.clamp(mossAmt * 0.78, 0, 0.78);
      cr += (B.weatherMoss[0] - cr) * mossAmt;
      cg += (B.weatherMoss[1] - cg) * mossAmt;
      cb += (B.weatherMoss[2] - cb) * mossAmt;
    }
    var activity = m.moss + m.wear + m.erosion;
    if (activity > 0 && B.weatherDust && weather.dust > 0) {
      dustAmt = weather.dust * up * up * (0.35 + 0.65 * lowNoise) * 0.34;
      cr += (B.weatherDust[0] - cr) * dustAmt;
      cg += (B.weatherDust[1] - cg) * dustAmt;
      cb += (B.weatherDust[2] - cb) * dustAmt;
    }
    if (m.wear > 0) {
      var highNoise = nz ? nz.high : C.noise2(x * WEATHER_NOISE.high.fx + WEATHER_NOISE.high.ox, z * WEATHER_NOISE.high.fz + WEATHER_NOISE.high.oz, WEATHER_NOISE.high.seed);
      var wearAmt = m.wear * Math.max(0, (highNoise - 0.58) / 0.42) * (0.25 + 0.75 * (1 - ao));
      var wearLift = 1 + wearAmt * 0.22;
      cr *= wearLift; cg *= wearLift; cb *= wearLift;
      postMul *= wearLift;
    }
    if (m.erosion > 0) {
      var eroNoise = nz ? nz.ero : C.noise2(x * WEATHER_NOISE.ero.fx + WEATHER_NOISE.ero.ox, z * WEATHER_NOISE.ero.fz + WEATHER_NOISE.ero.oz, WEATHER_NOISE.ero.seed);
      var eroAmt = m.erosion * (0.30 + 0.70 * (1 - ao)) * (0.35 + 0.65 * eroNoise);
      var eroDark = 1 - eroAmt * 0.20;
      cr *= eroDark; cg *= eroDark; cb *= eroDark;
      postMul *= eroDark;
    }
  }
  var localWet = 1;
  if (m.wetness > 0) {
    if (B.scene && typeof B.scene.wetness === 'function') {
      localWet = C.clamp(B.scene.wetness(x, y, z), 0, 1);
    }
    var wetAmt = m.wetness * (0.45 + 0.55 * localWet);
    var wetDark = 1 - wetAmt * 0.24;
    cr *= wetDark; cg *= wetDark; cb *= wetDark;
    postMul *= wetDark;
  }

  return { r: cr, g: cg, b: cb, jit: jit, mult: jit * tv * st * bk, glowG: g, mossAmt: mossAmt, dustAmt: dustAmt, postMul: postMul, localWet: localWet };
}

/* Legacy entry: identical output to the pre-split push segment. */
export function bakePoint(B, P) {
  var m = P.m, c0 = P.c0;
  var L0 = bakeLight(B, P, m);
  var F = finishPoint(B, P, m, c0, L0.key, L0.ao, L0.sh);
  return { r: F.r, g: F.g, b: F.b, ao: L0.ao, sh: L0.sh, jit: F.jit, mult: F.mult, glowG: F.glowG };
}
