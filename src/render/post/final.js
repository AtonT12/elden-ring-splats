/* final.js — AA + grain + vignette + pixel-art quantisation.
   Port of js/render.js FS_FINAL, including the pixel-art path (pa/px/dith):
   8x8 Bayer ordered dither followed by a nearest-colour snap to the realm's
   16-colour palette. Debug views (viewMode > 0) pass the buffer through
   untouched, exactly like the legacy shader. Operates on the composite (LDR)
   buffer; output alpha is 1. */
import {
  Fn, If, vec2, vec3, vec4, float, uniform, uniformArray,
  dot, floor, fract, clamp, mix, max, texture
} from 'three/tsl';
import { Vector2 } from 'three/webgpu';

export function createFinalUniforms() {
  return {
    uAA: uniform(1),
    uGrain: uniform(1),
    uVignette: uniform(0.11),
    uPixelArt: uniform(0),
    uDither: uniform(0),
    uViewModeF: uniform(0),
    uRes: uniform(new Vector2(1600, 900)),
    /* 16-colour realm palette as a flat float array (vec3 uniformArray reads
       back as zero on the SwiftShader WebGPU backend — see splatNodes uMatA). */
    uPal: uniformArray(new Float32Array(48), 'float')
  };
}

export function setFinalUniforms(u, opts) {
  u.uAA.value = opts.aa === undefined ? 1 : opts.aa;
  u.uGrain.value = opts.grain === undefined ? 1 : opts.grain;
  u.uVignette.value = opts.vignette === undefined ? 0.11 : opts.vignette;
  u.uPixelArt.value = opts.pixelArt ? 1 : 0;
  u.uDither.value = opts.dither || 0;
  u.uViewModeF.value = opts.viewMode || 0;
  u.uRes.value.set(opts.w, opts.h);
  if (opts.palette) {
    const p = opts.palette;
    for (let i = 0; i < 48; i++) u.uPal.array[i] = p[i] || 0;
  }
}

function hash21(p) {
  const q = fract(p.mul(vec2(123.34, 456.21))).toVar('finHq');
  q.addAssign(dot(q, q.add(45.32)));
  return fract(q.x.mul(q.y));
}

/* legacy bayer2/4/8 chain, verbatim */
function bayer2(a) {
  const f = floor(a).toVar('finB2');
  return fract(f.x.mul(0.5).add(f.y.mul(f.y).mul(0.75)));
}
function bayer4(a) {
  return bayer2(a.mul(0.5)).mul(0.25).add(bayer2(a));
}
function bayer8(a) {
  return bayer4(a.mul(0.5)).mul(0.25).add(bayer2(a));
}

export function finalColorNode(u, ldrTex, uv) {
  return Fn(() => {
    let c = texture(ldrTex, uv).rgb.toVar('finC');
    const tx = vec2(1.0, 1.0).div(u.uRes).toVar('finTx');
    /* debug views bypass the whole display chain (legacy early return) */
    If(u.uViewModeF.lessThan(0.5), () => {
      const flat = u.uPixelArt.lessThan(0.5);
      /* 4-tap edge AA */
      If(flat.and(u.uAA.greaterThan(0.5)), () => {
        const n0 = texture(ldrTex, uv.add(vec2(tx.x, 0.0))).rgb.toVar('finN0');
        const n1 = texture(ldrTex, uv.sub(vec2(tx.x, 0.0))).rgb.toVar('finN1');
        const n2 = texture(ldrTex, uv.add(vec2(0.0, tx.y))).rgb.toVar('finN2');
        const n3 = texture(ldrTex, uv.sub(vec2(0.0, tx.y))).rgb.toVar('finN3');
        const lumW = vec3(0.299, 0.587, 0.114);
        const lc = dot(c, lumW).toVar('finLc');
        const e0 = max(dot(n0, lumW).sub(lc).abs(), dot(n1, lumW).sub(lc).abs()).toVar('finE0');
        const e1 = max(dot(n2, lumW).sub(lc).abs(), dot(n3, lumW).sub(lc).abs()).toVar('finE1');
        const edge = max(e0, e1).toVar('finEdge');
        c.assign(mix(c, n0.add(n1).add(n2).add(n3).add(c).mul(0.2), clamp(edge.mul(2.3), 0.0, 0.22)));
      });
      /* animated grain (uv*res stands in for gl_FragCoord) */
      If(flat.and(u.uGrain.greaterThan(0.0)), () => {
        const g = hash21(uv.mul(u.uRes).add(vec2(7.31, 3.17))).sub(0.5).toVar('finG');
        c.addAssign(g.mul(u.uGrain).mul(0.035));
      });
      /* vignette */
      const v = uv.sub(0.5).mul(vec2(1.02, 1.1)).toVar('finV');
      c.assign(c.mul(float(1).sub(u.uVignette.mul(dot(v, v)))));
      /* pixel art: ordered dither, then snap to the nearest palette entry */
      If(u.uPixelArt.greaterThan(0.5), () => {
        const b = bayer8(uv.mul(u.uRes)).sub(0.5).toVar('finBayer');
        const d = c.add(b.mul(u.uDither).mul(0.075)).toVar('finDithered');
        const best = float(1e9).toVar('finPalBest');
        const q = c.toVar('finPalQ');
        for (let i = 0; i < 16; i++) {
          const p = vec3(u.uPal.element(i * 3), u.uPal.element(i * 3 + 1), u.uPal.element(i * 3 + 2));
          const dd = p.sub(d);
          const w = dd.mul(vec3(0.92, 1.0, 0.74));
          const dist = dot(w, w).toVar('finPalDist' + i);
          If(dist.lessThan(best), () => {
            best.assign(dist);
            q.assign(p);
          });
        }
        c.assign(q);
      });
    });
    return vec4(c, 1.0);
  })();
}
