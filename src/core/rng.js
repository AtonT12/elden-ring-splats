/* rng.js — hashing, PRNG and strict query parsers. No dependencies. */

export function fnv1a(str) {
  var h = 0x811c9dc5;
  for (var i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function mulberry32(a) {
  a |= 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    var t = a;
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* integer lattice hash -> [0,1) */
export function ihash(x, y, seed) {
  var h = (seed | 0) ^ Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function parseIntStrict(v, fb, lo, hi) {
  if (v === null || v === undefined || !/^-?[0-9]+$/.test(String(v))) return fb;
  var n = parseInt(v, 10);
  if (!isFinite(n)) return fb;
  return n < lo ? lo : n > hi ? hi : n;
}

export function parseNumStrict(v) {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  var n = Number(v);
  return isFinite(n) ? n : null;
}
