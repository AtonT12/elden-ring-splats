/* noise.js — value noise, fbm, ridged and terracing. Deterministic. */
import { clamp, smooth } from './math.js';
import { ihash } from './rng.js';

/* value noise, [0,1] */
export function noise2(x, y, seed) {
  var xi = Math.floor(x), yi = Math.floor(y);
  var xf = x - xi, yf = y - yi;
  var u = smooth(xf), v = smooth(yf);
  var a = ihash(xi, yi, seed), b = ihash(xi + 1, yi, seed);
  var c = ihash(xi, yi + 1, seed), d = ihash(xi + 1, yi + 1, seed);
  return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
}

/* signed noise, [-1,1] */
export function snoise2(x, y, seed) { return noise2(x, y, seed) * 2 - 1; }

export function fbm2(x, y, seed, oct, lac, gain) {
  oct = oct || 3; lac = lac || 2.03; gain = gain || 0.5;
  var sum = 0, amp = 0.5, norm = 0;
  for (var i = 0; i < oct; i++) {
    sum += amp * snoise2(x, y, seed + i * 131);
    norm += amp;
    x *= lac; y *= lac; amp *= gain;
  }
  return sum / norm;
}

/* ridged: sharp crests, [0,1] */
export function ridged2(x, y, seed, oct) {
  oct = oct || 3;
  var sum = 0, amp = 0.5, norm = 0;
  for (var i = 0; i < oct; i++) {
    var n = 1 - Math.abs(snoise2(x, y, seed + i * 977));
    sum += amp * n * n;
    norm += amp;
    x *= 2.07; y *= 2.07; amp *= 0.5;
  }
  return sum / norm;
}

/* stepped sedimentary cliff terracing */
export function terrace(v, steps, sharpness) {
  var s = v * steps;
  var i = Math.floor(s);
  var f = s - i;
  var k = sharpness === undefined ? 0.35 : sharpness;
  var t = smooth(clamp((f - (1 - k)) / k, 0, 1));
  return (i + t) / steps;
}
