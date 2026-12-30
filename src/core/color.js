/* color.js — sRGB authoring helpers. */

export function hexToRgb(hex) {
  var n = parseInt(hex.slice(1), 16);
  return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
}

/* sRGB-ish authoring -> linear-ish working space. Keeps splats from
   turning into chalk when they stack. */
export function srgb(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function hexLin(hex) {
  var c = hexToRgb(hex);
  return [srgb(c[0]), srgb(c[1]), srgb(c[2])];
}
