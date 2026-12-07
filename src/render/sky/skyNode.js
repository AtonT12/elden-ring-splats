/* skyNode.js — world-space sky (ray dir -> sphere). Port of the look of
   js/render.js skyAt/moonSky, but evaluated on the camera ray instead of
   screen UV, so the sun/moon stay glued to the world when the camera moves.
   Only TSL ops already proven in splatNodes.js are used (no cross/step/
   screenUV imports — all hand-rolled below). */
import {
  Fn, vec2, vec3, vec4, float, uniform,
  normalize, dot, floor, fract, sin, cos, sqrt,
  clamp, mix, smoothstep, pow, exp, max, min, select
} from 'three/tsl';
import { Vector2, Vector3, Vector4 } from 'three/webgpu';

export function createSkyUniforms() {
  return {
    uSkyTop: uniform(new Vector3(0, 0, 0)),
    uSkyHor: uniform(new Vector3(0, 0, 0)),
    uSkyBot: uniform(new Vector3(0, 0, 0)),
    uSunCol: uniform(new Vector3(1, 1, 1)),
    uSunDirV: uniform(new Vector3(0, 1, 0)),
    uSunDisc: uniform(0.18),
    uMoonCol: uniform(new Vector3(1, 1, 1)),
    uMoonDirV: uniform(new Vector3(0, 1, 0)),
    uMoonPar: uniform(new Vector2(0.06, 0)),
    uSkyYaw: uniform(0),
    uSkyTime: uniform(0),
    uFogColor: uniform(new Vector3(0.2, 0.2, 0.25)),
    uFogScatterCol: uniform(new Vector3(0.5, 0.4, 0.3)),
    uQuat: uniform(new Vector4(0, 0, 0, 1)),
    uTanH: uniform(0.5),
    uAspect: uniform(16 / 9)
  };
}

export function setSkyUniforms(u, p, frame) {
  u.uSkyTop.value.set(p.top[0], p.top[1], p.top[2]);
  u.uSkyHor.value.set(p.hor[0], p.hor[1], p.hor[2]);
  u.uSkyBot.value.set(p.bot[0], p.bot[1], p.bot[2]);
  u.uSunCol.value.set(p.sunCol[0], p.sunCol[1], p.sunCol[2]);
  u.uSunDirV.value.set(p.sunDir[0], p.sunDir[1], p.sunDir[2]);
  u.uSunDisc.value = p.sunDisc;
  u.uMoonCol.value.set(p.moonCol[0], p.moonCol[1], p.moonCol[2]);
  u.uMoonDirV.value.set(p.moonDir[0], p.moonDir[1], p.moonDir[2]);
  u.uMoonPar.value.set(p.moonSize, p.moonI);
  u.uFogColor.value.set(p.fog[0], p.fog[1], p.fog[2]);
  u.uFogScatterCol.value.set(p.fogScatter[0], p.fogScatter[1], p.fogScatter[2]);
  u.uQuat.value.set(frame.quat.x, frame.quat.y, frame.quat.z, frame.quat.w);
  u.uTanH.value = frame.tanH;
  u.uAspect.value = frame.aspect;
  u.uSkyYaw.value = frame.yaw;
  u.uSkyTime.value = frame.time;
}

/* cross(a,b) without the cross() import. */
function crossV(a, b) {
  return vec3(
    a.y.mul(b.z).sub(a.z.mul(b.y)),
    a.z.mul(b.x).sub(a.x.mul(b.z)),
    a.x.mul(b.y).sub(a.y.mul(b.x))
  );
}

/* World-space ray for an NDC point, rotated by the camera quaternion
   (uQuat) and then by sky yaw. Plain JS function returning a node. */
/* World-space ray for an NDC point, rotated by the camera quaternion.
   No yaw offset: world rays already give true parallax when orbiting, so
   sun/moon/stars/clouds all stay glued to the world (the legacy screen-space
   sky needed a yaw scroll; the world-space one must not have it). uSkyYaw is
   kept as a written uniform for future use. */
export function skyRayFromNdc(u, ndc) {
  const v = vec3(
    ndc.x.mul(u.uTanH).mul(u.uAspect),
    ndc.y.mul(u.uTanH),
    float(-1)
  ).toVar('rayCam');
  const n = normalize(v).toVar('rayCamN');
  const q = u.uQuat.toVar('rayQ');
  const uv = crossV(q.xyz, n).toVar('rayUV');
  const uuv = crossV(q.xyz, uv).toVar('rayUUV');
  return normalize(n.add(uv.mul(q.w).mul(2)).add(uuv.mul(2))).toVar('rayWorld');
}

function vnoiseS(p) {
  const i = floor(p).toVar('vnI');
  const f = fract(p).toVar('vnF');
  const fx = f.x.mul(f.x).mul(float(3).sub(f.x.mul(2))).toVar('vnX');
  const fy = f.y.mul(f.y).mul(float(3).sub(f.y.mul(2))).toVar('vnY');
  const h00 = fract(sin(dot(i, vec2(127.1, 311.7))).mul(43758.5453)).toVar('vn00');
  const h10 = fract(sin(dot(i.add(vec2(1, 0)), vec2(127.1, 311.7))).mul(43758.5453)).toVar('vn10');
  const h01 = fract(sin(dot(i.add(vec2(0, 1)), vec2(127.1, 311.7))).mul(43758.5453)).toVar('vn01');
  const h11 = fract(sin(dot(i.add(vec2(1, 1)), vec2(127.1, 311.7))).mul(43758.5453)).toVar('vn11');
  return mix(mix(h00, h10, fx), mix(h01, h11, fx), fy);
}

function fbmS(p) {
  const v = float(0).toVar('fbmV');
  const a = float(0.5).toVar('fbmA');
  const pp = p.toVar('fbmP');
  for (let k = 0; k < 4; k++) {
    v.addAssign(vnoiseS(pp).mul(a));
    pp.assign(pp.mul(2.03).add(7.1));
    a.assign(a.mul(0.5));
  }
  return v;
}

/* Full sky color for a world-space ray. `ray` may be a node or a
   zero-arg function returning one. Plain function, no branching. */
export function skyColorNode(u, ray) {
  const r = (typeof ray === 'function' ? ray() : ray).toVar('skyR');
  const h = r.y.mul(0.5).add(0.5).toVar('skyH');
  const s = mix(u.uSkyHor, u.uSkyTop, smoothstep(0.30, 1.0, h)).toVar('skyS');
  s.assign(mix(u.uSkyBot, s, smoothstep(0.0, 0.32, h)));

  /* clouds on a plane projection, clamped finite everywhere */
  const denom = max(r.y.add(0.15), 0.05).toVar('skyDen');
  const cpRaw = vec2(r.x.div(denom), r.z.div(denom)).toVar('skyCPR');
  const cp = vec2(
    clamp(cpRaw.x, -20, 20),
    clamp(cpRaw.y, -20, 20)
  ).toVar('skyCP');
  const deck = fbmS(cp.mul(3.1).add(vec2(2.3, 8.1))).toVar('skyDeck');
  const band = smoothstep(0.28, 0.54, h)
    .mul(float(1).sub(smoothstep(0.80, 0.99, h))).toVar('skyBand');
  const cloud = smoothstep(0.45, 0.72, deck).mul(band).toVar('skyCloud');
  const cloudCol = mix(u.uFogColor, u.uFogScatterCol, 0.42).toVar('skyCC');
  s.assign(mix(s, cloudCol, cloud.mul(0.22)));
  const horizon = exp(pow(h.sub(0.40).mul(4.8), 2).negate()).toVar('skyHz');
  s.addAssign(u.uFogScatterCol.mul(horizon).mul(0.045));

  /* sun: angular distance from the sun dir */
  const cosA = dot(r, u.uSunDirV).toVar('skyCosA');
  const sd2 = max(float(1).sub(cosA), 0).mul(2).toVar('skySD2');
  const sd = sqrt(max(sd2, 1e-6)).toVar('skySD');
  const g = exp(sd2.mul(-11)).mul(0.20).add(exp(sd2.mul(-3.2)).mul(0.025)).toVar('skyG');
  const disc = float(1).sub(smoothstep(0.052, 0.085, sd)).toVar('skyDisc');
  s.addAssign(u.uSunCol.mul(g.add(disc.mul(u.uSunDisc))));

  /* moon: mottled disc + ring */
  const cosM = dot(r, u.uMoonDirV).toVar('skyCosM');
  const md2 = max(float(1).sub(cosM), 0).mul(2).toVar('skyMD2');
  const md = sqrt(max(md2, 1e-6)).toVar('skyMD');
  const mOff = r.sub(u.uMoonDirV.mul(cosM)).div(max(md, 1e-3)).toVar('skyMOff');
  const mp = mOff.div(max(u.uMoonPar.x, 0.001)).toVar('skyMP');
  const mottle = float(0.80).add(float(0.20).mul(vnoiseS(mp.mul(7).add(vec2(3.4, 9.1))))).toVar('skyMot');
  const mDisc = float(1).sub(smoothstep(u.uMoonPar.x.mul(0.92), u.uMoonPar.x, md)).toVar('skyMDisc');
  s.assign(mix(s, u.uMoonCol.mul(mottle), mDisc.mul(u.uMoonPar.y)));
  const ring = exp(max(md.sub(u.uMoonPar.x), 0).mul(-7.5)).mul(0.14).toVar('skyRing');
  s.addAssign(u.uMoonCol.mul(ring).mul(u.uMoonPar.y));

  /* sparse high-altitude stars, hashed on uniform 3D direction cells
     (a plane projection would give gigantic cells near the zenith) */
  const cell = floor(r.mul(300)).toVar('skyCell');
  const h21 = fract(sin(dot(cell, vec3(127.1, 311.7, 74.7))).mul(43758.5453)).toVar('skyH21');
  const star = select(h21.greaterThan(0.9985), float(1), float(0))
    .mul(smoothstep(0.25, 0.6, r.y)).mul(float(1).sub(cloud)).toVar('skyStar');
  s.addAssign(vec3(star.mul(0.35)));

  return s;
}
