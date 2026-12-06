/* anim.js — the five per-splat animation modes as ONE table plus the
   allocation-free CPU mirror used for sorting. `animNode.js` holds the TSL
   mirror and imports the same table, so the sort key and the drawn position
   can never drift apart. Pure JS: safe to import from `node --test`.

   mode 1  drifting motes      y += fract(t*0.045 + ph*0.159)*5 - 1; x/z wobble
   mode 2  falling rain        y = mod(y - t*11 + ph*4, 16)
   mode 3  sinking embers      y -= mod(t*0.55 + ph*1.3, 2.2); x wobble
   mode 4  swaying fronds      x += sin(t*1.7 + y*2 + ph)*0.07
   mode 5  bobbing lights      y += sin(t*0.8 + ph)*0.14
*/

export var ANIM = {
  mote: { tRate: 0.045, phScale: 0.159, rise: 5.0, riseBias: -1.0, xAmp: 0.16, xRate: 0.5, zAmp: 0.16, zRate: 0.43, zPh: 1.7 },
  rain: { fall: 11.0, phScale: 4.0, wrap: 16.0 },
  ember: { sink: 0.55, phScale: 1.3, wrap: 2.2, xAmp: 0.22, xRate: 0.7 },
  frond: { xAmp: 0.07, xRate: 1.7, yScale: 2.0 },
  bob: { yAmp: 0.14, yRate: 0.8 }
};

function fract(v) { return v - Math.floor(v); }
function mod(a, b) { return a - b * Math.floor(a / b); }

/* Allocation-free CPU mirror. Writes into `out` (array-like of 3). */
export function animCPU(cloud, i, time, out) {
  var i3 = i * 3;
  var x = cloud.pos[i3], y = cloud.pos[i3 + 1], z = cloud.pos[i3 + 2];
  out[0] = x; out[1] = y; out[2] = z;
  var mode = Math.round(cloud.ani[i] || 0), ph = cloud.pha[i] || 0;
  if (mode === 1) {
    var m = ANIM.mote;
    y += fract(time * m.tRate + ph * m.phScale) * m.rise + m.riseBias;
    x += Math.sin(time * m.xRate + ph) * m.xAmp;
    z += Math.cos(time * m.zRate + ph * m.zPh) * m.zAmp;
  } else if (mode === 2) {
    var r = ANIM.rain;
    y = mod(y - time * r.fall + ph * r.phScale, r.wrap);
  } else if (mode === 3) {
    var e = ANIM.ember;
    y -= mod(time * e.sink + ph * e.phScale, e.wrap);
    x += Math.sin(time * e.xRate + ph) * e.xAmp;
  } else if (mode === 4) {
    var f = ANIM.frond;
    x += Math.sin(time * f.xRate + y * f.yScale + ph) * f.xAmp;
  } else if (mode === 5) {
    var b = ANIM.bob;
    y += Math.sin(time * b.yRate + ph) * b.yAmp;
  }
  out[0] = x; out[1] = y; out[2] = z;
  return out;
}
