/* core/index.js — the `C` namespace. Every call site keeps using `C.clamp`,
   `C.noise2`, `C.mat4`, `C.nextFrameDelay` exactly as before. */
import { clamp, lerp, smooth, TAU, mat4, vec3 } from './math.js';
import { fnv1a, mulberry32, ihash, parseIntStrict, parseNumStrict } from './rng.js';
import { noise2, snoise2, fbm2, ridged2, terrace } from './noise.js';
import { hexToRgb, hexLin, srgb } from './color.js';
import { bus } from './bus.js';
import { now, nextFrameDelay, frameDelayInputs } from './schedule.js';

export var C = {
  clamp: clamp, lerp: lerp, smooth: smooth, TAU: TAU,
  fnv1a: fnv1a, mulberry32: mulberry32, ihash: ihash,
  noise2: noise2, snoise2: snoise2, fbm2: fbm2, ridged2: ridged2, terrace: terrace,
  mat4: mat4, vec3: vec3, bus: bus, now: now,
  hexToRgb: hexToRgb, hexLin: hexLin, srgb: srgb,
  parseIntStrict: parseIntStrict, parseNumStrict: parseNumStrict,
  nextFrameDelay: nextFrameDelay
};

export { bus, frameDelayInputs, nextFrameDelay };
export { flags } from './flags.js';
