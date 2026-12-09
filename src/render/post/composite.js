/* composite.js — sky + splat compositing, bloom, tone map, grade, shafts.
   Op-for-op port of js/render.js FS_COMPOSITE (compositeAt + main) into TSL.
   The splat pass renders HDR splats into splatRT; this node composites them
   over the world-space sky and applies the legacy look. */
import {
  Fn, If, vec2, vec3, vec4, float, uniform,
  normalize, dot, floor, fract, sin,
  clamp, mix, smoothstep, pow, exp, max,
  select, texture
} from 'three/tsl';
import { Vector2, Vector3 } from 'three/webgpu';
import { skyColorNode } from '../sky/skyNode.js';

export function createCompositeUniforms() {
  return {
    uCoverBoost: uniform(1.5),
    uExposure: uniform(1.25),
    uBloom: uniform(0.08),
    uGradeWB: uniform(new Vector3(1, 1, 1)),
    uGradeSh: uniform(new Vector3(1, 1, 1)),
    uGradeHi: uniform(new Vector3(1, 1, 1)),
    uShaft: uniform(0.10),
    uRes: uniform(new Vector2(1600, 900)),
    uViewModeC: uniform(0),
    uAccumScale: uniform(1),
    /* M3 screen-space AO strength (0 = off; the buffer itself is optional) */
    uAoStrength: uniform(0),
    /* M3.3 volumetric sun in-scatter strength (0 = off) */
    uFogStrength: uniform(0)
  };
}

export function setCompositeUniforms(u, p, opts) {
  u.uCoverBoost.value = opts.coverBoost === undefined ? 1.5 : opts.coverBoost;
  u.uExposure.value = p.exposure;
  u.uBloom.value = opts.bloom === undefined ? 0.08 : opts.bloom;
  u.uGradeWB.value.set(p.gradeWB[0], p.gradeWB[1], p.gradeWB[2]);
  u.uGradeSh.value.set(p.gradeSh[0], p.gradeSh[1], p.gradeSh[2]);
  u.uGradeHi.value.set(p.gradeHi[0], p.gradeHi[1], p.gradeHi[2]);
  u.uShaft.value = p.shaft;
  u.uRes.value.set(opts.w, opts.h);
  u.uViewModeC.value = opts.viewMode || 0;
  u.uAccumScale.value = opts.accumScale === undefined ? 1 : opts.accumScale;
  u.uAoStrength.value = opts.aoStrength === undefined ? 0 : opts.aoStrength;
  u.uFogStrength.value = opts.fogStrength === undefined ? 0 : opts.fogStrength;
}

function aces(x) {
  const num = x.mul(x.mul(2.51).add(0.03)).toVar('acesN');
  const den = x.mul(x.mul(2.43).add(0.59)).add(0.14).toVar('acesD');
  return clamp(num.div(den), 0.0, 1.0);
}

/* compositeAt(sc, sky): coverBoost remap then sky blend. Mirrors the GLSL. */
function compositeAt(sc, sky, u) {
  const cover = clamp(sc.a, 0.0, 1.0).toVar('ccCover');
  const cov2 = float(1).sub(pow(float(1).sub(cover), u.uCoverBoost)).toVar('ccCov2');
  const scRgb = sc.rgb.mul(
    select(cover.greaterThan(1e-4), cov2.div(cover), float(1))
  ).toVar('ccRgb');
  return scRgb.add(sky.mul(float(1).sub(cov2))).toVar('ccC');
}

/* Full composite for one pixel. sc = splatRT sample, skyU = sky uniforms,
   ray = world-space ray, uv = screen uv, splatTex = splat RT texture.
   aoTex (optional) is the M3 screen-space AO buffer, screen-correct and
   sampled with the same flipped uv as everything else; it only scales the
   splat colour (sky and cover stay untouched).
   accumRT holds a SUM of frames: every tap samples through samp(), which
   scales back to the mean (legacy sampled a running average; raw taps would
   fire ~16x too hot and saturate cover in frozen scenes). */
export function compositeColorNode(u, skyU, splatTex, uv, ray, aoTex = null, fogTex = null, bloomTex = null) {
  return Fn(() => {
    /* AO rides inside samp(): every tap (centre, sharpen neighbours, bloom
       taps) is darkened by its own AO sample, so `?ao=` is a true multiplier
       on the splat colour. Applying it to the centre tap only left sharpen's
       un-darkened neighbours to invent a halo along every AO edge and let
       bloom feed un-darkened light back in. */
    const samp = (p) => {
      const s = texture(splatTex, p).mul(u.uAccumScale).toVar('compSamp');
      if (!aoTex) return s;
      const aoV = clamp(texture(aoTex, p).r, 0.0, 1.0).toVar('compAo');
      const aoF = mix(float(1), aoV, u.uAoStrength).toVar('compAoF');
      return vec4(s.rgb.mul(aoF), s.a).toVar('compSampAo');
    };
    const sc = samp(uv).toVar('compSC0');
    const sky = skyColorNode(skyU, ray).toVar('compSky');
    const vm = u.uViewModeC;
    /* viewMode 4 (cover): raw accumulated alpha as grey */
    const coverOut = vec4(vec3(clamp(sc.a, 0.0, 1.0)), 1.0).toVar('coverOut');
    let c = compositeAt(sc, sky, u).toVar('compC');
    const shadeOut = vec4(c, 1.0).toVar('shadeOut');
    /* edge sharpen where paint is dense */
    const cover = clamp(sc.a, 0.0, 1.0).toVar('compCover');
    const tx = vec2(1.0, 1.0).div(u.uRes).toVar('compTx');
    If(cover.greaterThan(0.25), () => {
      const n0 = compositeAt(samp(uv.add(vec2(tx.x, 0.0))), sky, u);
      const n1 = compositeAt(samp(uv.sub(vec2(tx.x, 0.0))), sky, u);
      const n2 = compositeAt(samp(uv.add(vec2(0.0, tx.y))), sky, u);
      const n3 = compositeAt(samp(uv.sub(vec2(0.0, tx.y))), sky, u);
      const blur = n0.add(n1).add(n2).add(n3).mul(0.25).toVar('compBlur');
      c.assign(max(c.add(c.sub(blur).mul(0.18).mul(cover)), vec3(0.0)));
    });
    /* M3.3 volumetric sun in-scatter: additive, order independent, and added
       after the debug-view capture so viewMode 1-4 stay untouched. */
    if (fogTex) {
      c.addAssign(texture(fogTex, uv).rgb.mul(u.uFogStrength).toVar('compFog'));
    }
    /* bloom: mip-chain buffer when the tier provides one (M3.4), else the
       legacy 8-tap threshold bloom off the splat buffer */
    let glow;
    if (bloomTex) {
      glow = texture(bloomTex, uv).rgb.mul(u.uBloom).toVar('compGlow');
    } else {
      const t = (ox, oy) => samp(uv.add(vec2(ox, oy).mul(tx))).rgb;
      const g1 = max(t(1.5, 0.4).sub(0.50), 0.0)
        .add(max(t(-1.4, 0.9).sub(0.50), 0.0))
        .add(max(t(0.4, -1.6).sub(0.50), 0.0))
        .add(max(t(-2.0, -0.5).sub(0.50), 0.0));
      const g2 = max(t(3.6, 2.2).sub(0.54), 0.0)
        .add(max(t(-3.2, 2.6).sub(0.54), 0.0))
        .add(max(t(2.4, -3.5).sub(0.54), 0.0))
        .add(max(t(-3.8, -2.0).sub(0.54), 0.0));
      glow = g1.add(g2.mul(0.65)).mul(0.17).mul(u.uBloom).toVar('compGlow');
    }
    c.assign(max(c.mul(u.uExposure).add(glow), vec3(0.0)));
    c.assign(aces(c));
    c.assign(pow(max(c, vec3(0.0)), vec3(1.0 / 2.2)));
    const lum = dot(c, vec3(0.299, 0.587, 0.114)).toVar('compLum');
    c.assign(c.mul(u.uGradeWB));
    c.assign(c.mul(mix(u.uGradeSh, u.uGradeHi, smoothstep(0.12, 0.85, lum))));
    /* light shafts: march the ray toward the sun, accumulate sky luminance */
    If(u.uShaft.greaterThan(0.001), () => {
      const acc = vec3(0.0).toVar('compAcc');
      for (let k = 0; k < 12; k++) {
        const kk = float(k / 11).toVar('compK' + k);
        const r2 = normalize(ray.mul(float(1).sub(kk.mul(0.45))).add(skyU.uSunDirV.mul(kk.mul(0.45)))).toVar('compR' + k);
        const s2 = skyColorNode(skyU, r2).toVar('compS' + k);
        acc.addAssign(clamp(dot(s2, vec3(0.299, 0.587, 0.114)).sub(0.18), 0.0, 2.0));
      }
      c.addAssign(acc.div(12.0).mul(u.uShaft));
    });
    const fullOut = vec4(c, 1.0).toVar('fullOut');
    return select(vm.equal(4), coverOut, select(vm.greaterThan(0), shadeOut, fullOut));
  })();
}
