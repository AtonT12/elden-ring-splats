/* final.js — AA + grain + vignette. Port of js/render.js FS_FINAL minus
   the pixel-art 16-color Bayer quantisation (deferred to the M1欠账 pass,
   like the legacy pa/px/dith path). Operates on the composite (LDR) buffer;
   output alpha is 1. */
import {
  Fn, If, vec2, vec3, vec4, float, uniform,
  dot, floor, fract, sin,
  clamp, mix, smoothstep, pow, exp, max,
  texture
} from 'three/tsl';
import { Vector2 } from 'three/webgpu';

export function createFinalUniforms() {
  return {
    uAA: uniform(1),
    uGrain: uniform(1),
    uVignette: uniform(0.11),
    uPixelArt: uniform(0),
    uDither: uniform(0),
    uRes: uniform(new Vector2(1600, 900))
  };
}

export function setFinalUniforms(u, opts) {
  u.uAA.value = opts.aa === undefined ? 1 : opts.aa;
  u.uGrain.value = opts.grain === undefined ? 1 : opts.grain;
  u.uVignette.value = opts.vignette === undefined ? 0.11 : opts.vignette;
  u.uPixelArt.value = 0;
  u.uDither.value = 0;
  u.uRes.value.set(opts.w, opts.h);
}

function hash21(p) {
  const q = fract(p.mul(vec2(123.34, 456.21))).toVar('finHq');
  q.addAssign(dot(q, q.add(45.32)));
  return fract(q.x.mul(q.y));
}

export function finalColorNode(u, ldrTex, uv) {
  return Fn(() => {
    let c = texture(ldrTex, uv).rgb.toVar('finC');
    const tx = vec2(1.0, 1.0).div(u.uRes).toVar('finTx');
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
    return vec4(c, 1.0);
  })();
}
