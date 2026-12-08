/* bakeGPU.js — one-pass GPU synthesis (M2 completion): cone-AO + sun
   transmittance + GPU weathering + light synthesis in a single TSL compute
   dispatch -> per-point {col, ao, sh}.
   CPU build (sample.js) stays the only deterministic source: it runs first,
   records hash, and packs wpar/bakeAux inputs. The GPU never feeds hash.
   TSL ports: noise2/ihash bit-exact (M2b); snoise2 and macro SDF are NOT
   ported (v4 §6 M2.5) — vary/strata/bark ride inside alb.w (mult), and
   scene.wetness enters per-point as bakeAux.x (localWet, a CPU-side input).
   Browser-only (imports three). Workgroup is [1]: exactly n invocations,
   never OOB (bake is one-shot; throughput is not the budget here). */
import {
  Fn, instanceIndex, storage, uint, int, float, min, max, floor, dot,
  exp, normalize, cross, mix, clamp, select, vec3, vec4, If, PI,
  bitXor, shiftRight
} from 'three/tsl';
import { StorageBufferAttribute } from 'three/webgpu';
import { SUN_MARCH, FIXED_SCALE } from './field.js';
import { WEATHER_NOISE, GLOW } from './bakeTerms.js';
import { flags } from '../core/flags.js';

/* Integer lattice hash -> [0,1), bit-exact mirror of core/rng.js ihash.
   All arithmetic stays u32 (WGSL wraps like Math.imul); only the final
   u32->f32 conversion rounds (<= 0.5 ulp — negligible downstream). */
export function ihashNode(xi, yi, seed) {
  const C1 = uint(374761393), C2 = uint(668265263), C3 = uint(1274126177);
  let h = bitXor(bitXor(uint(seed), uint(xi).mul(C1)), uint(yi).mul(C2));
  h = bitXor(h, shiftRight(h, uint(13))).mul(C3);
  return bitXor(h, shiftRight(h, uint(16)));
}

/* Value noise [0,1], bit-exact mirror of core/noise.js noise2 (up to the
   final f32 conversion). x, y: float nodes; seed: JS number. */
export function noise2Node(x, y, seed) {
  const xi = int(floor(x)), yi = int(floor(y));
  const xf = x.sub(float(xi)), yf = y.sub(float(yi));
  const u = xf.mul(xf).mul(float(3).sub(xf.mul(float(2))));
  const v = yf.mul(yf).mul(float(3).sub(yf.mul(float(2))));
  const a = float(ihashNode(xi, yi, seed)).div(float(4294967296));
  const b = float(ihashNode(xi.add(int(1)), yi, seed)).div(float(4294967296));
  const c = float(ihashNode(xi, yi.add(int(1)), seed)).div(float(4294967296));
  const d = float(ihashNode(xi.add(int(1)), yi.add(int(1)), seed)).div(float(4294967296));
  return a.add(b.sub(a).mul(u)).mul(float(1).sub(v)).add(c.add(d.sub(c).mul(u)).mul(v));
}

function weatherNoiseNode(s, x, z) {
  return noise2Node(x.mul(float(s.fx)).add(float(s.ox)), z.mul(float(s.fz)).add(float(s.oz)), s.seed);
}

/* 1 normal + 5 ring taps (>= 0.5 units, v4 §6 M2.2). Ring coefficients are
   baked in JS so the kernel needs no trig. */
const RING = [];
for (let k = 0; k < 5; k++) {
  const a = (k / 5) * Math.PI * 2;
  RING.push({ du: Math.cos(a) * 0.7, dv: Math.sin(a) * 0.7, dist: 0.9, wt: 1.0 });
}
const TAPS = [{ du: 0, dv: 0, dist: 2.0, wt: 0.5 }, ...RING];
const TAP_WT = TAPS.reduce((s, t) => s + t.wt, 0);

/* Manual trilinear of the u32 grid (fixed-point /FIXED_SCALE), clamped at borders
   exactly like the JS sampleField. */
function sampleDensityTSL(gridRead, nx, ny, nz, minX, minY, minZ, rX, rY, rZ, px, py, pz) {
  const gx = px.sub(minX).div(rX).sub(float(0.5));
  const gy = py.sub(minY).div(rY).sub(float(0.5));
  const gz = pz.sub(minZ).div(rZ).sub(float(0.5));
  const ix = int(floor(gx)), iy = int(floor(gy)), iz = int(floor(gz));
  const fx = gx.sub(float(ix)), fy = gy.sub(float(iy)), fz = gz.sub(float(iz));
  const at = (x, y, z) => {
    const cx = min(max(x, int(0)), nx.sub(1));
    const cy = min(max(y, int(0)), ny.sub(1));
    const cz = min(max(z, int(0)), nz.sub(1));
    return float(gridRead.element(cz.mul(ny).add(cy).mul(nx).add(cx))).div(float(FIXED_SCALE));
  };
  let acc = float(0).toVar('fbAcc');
  const corners = [
    [ix, iy, iz], [ix.add(1), iy, iz], [ix, iy.add(1), iz], [ix.add(1), iy.add(1), iz],
    [ix, iy, iz.add(1)], [ix.add(1), iy, iz.add(1)], [ix, iy.add(1), iz.add(1)], [ix.add(1), iy.add(1), iz.add(1)]
  ];
  const weights = [
    float(1).sub(fx).mul(float(1).sub(fy)).mul(float(1).sub(fz)),
    fx.mul(float(1).sub(fy)).mul(float(1).sub(fz)),
    float(1).sub(fx).mul(fy).mul(float(1).sub(fz)),
    fx.mul(fy).mul(float(1).sub(fz)),
    float(1).sub(fx).mul(float(1).sub(fy)).mul(fz),
    fx.mul(float(1).sub(fy)).mul(fz),
    float(1).sub(fx).mul(fy).mul(fz),
    fx.mul(fy).mul(fz)
  ];
  for (let c = 0; c < 8; c++) {
    const [x, y, z] = corners[c];
    acc.addAssign(at(x, y, z).mul(weights[c]));
  }
  return acc;
}

/* TSL mirror of bakeCPU.finishPoint, same order: light balance (kd/ka),
   glow first, mult (jit·tv·strata·bark, precomputed CPU-side in alb.w),
   then moss/dust/wear/erosion/wetness. vary/strata/bark are NOT recomputed
   (their noise would need snoise2); wetness formula is ported but its
   per-point localWet arrives via bakeAux (scene.wetness stays CPU-side).
   o: { c0, ny, px, pz, key, ao, sh, mult, glowG, wpar, localWet,
        lc, ac, wOn, mossGate, mossC, dustGate, dustC, dustF } */
function finishPointTSL(o) {
  const f0 = float(0), f1 = float(1);
  const sky = float(0.5).add(float(0.5).mul(o.ny));
  const bounce = max(f0.sub(o.ny), f0).mul(float(0.14));
  const kd = float(0.08).add(float(0.92).mul(o.key))
    .mul(float(0.50).add(float(0.50).mul(o.sh))).mul(o.ao);
  const ka = float(0.34).add(float(0.48).mul(sky)).add(bounce)
    .mul(float(0.44).add(float(0.56).mul(o.sh))).mul(o.ao);
  const lr = o.lc.x.mul(kd).add(o.ac.x.mul(ka)).toVar('sLr');
  const lg = o.lc.y.mul(kd).add(o.ac.y.mul(ka)).toVar('sLg');
  const lb = o.lc.z.mul(kd).add(o.ac.z.mul(ka)).toVar('sLb');
  const tR = o.c0.x.mul(float(GLOW.kr)).add(float(GLOW.br));
  const tG = o.c0.y.mul(float(GLOW.kg)).add(float(GLOW.bg));
  const tB = o.c0.z.mul(float(GLOW.kb)).add(float(GLOW.bb));
  lr.assign(lr.add(tR.sub(lr).mul(o.glowG)));
  lg.assign(lg.add(tG.sub(lg).mul(o.glowG)));
  lb.assign(lb.add(tB.sub(lb).mul(o.glowG)));
  const cr = o.c0.x.mul(lr).mul(o.mult).toVar('sCr');
  const cg = o.c0.y.mul(lg).mul(o.mult).toVar('sCg');
  const cb = o.c0.z.mul(lb).mul(o.mult).toVar('sCb');
  const up = max(o.ny, f0);
  const up2 = up.mul(up);
  const lowN = weatherNoiseNode(WEATHER_NOISE.low, o.px, o.pz);
  const mossRaw = o.wpar.x.mul(up2)
    .mul(float(0.5).add(float(0.5).mul(f1.sub(o.ao))))
    .mul(float(0.35).add(float(0.65).mul(lowN)));
  const mossAmt = clamp(mossRaw.mul(float(0.78)), f0, float(0.78)).mul(float(o.mossGate));
  cr.assign(cr.add(o.mossC.x.sub(cr).mul(mossAmt)));
  cg.assign(cg.add(o.mossC.y.sub(cg).mul(mossAmt)));
  cb.assign(cb.add(o.mossC.z.sub(cb).mul(mossAmt)));
  const act = o.wpar.x.add(o.wpar.y).add(o.wpar.z);
  const dustRaw = float(o.dustF).mul(up2)
    .mul(float(0.35).add(float(0.65).mul(lowN))).mul(float(0.34));
  const dustAmt = dustRaw.mul(float(o.dustGate)).mul(select(act.greaterThan(f0), f1, f0));
  cr.assign(cr.add(o.dustC.x.sub(cr).mul(dustAmt)));
  cg.assign(cg.add(o.dustC.y.sub(cg).mul(dustAmt)));
  cb.assign(cb.add(o.dustC.z.sub(cb).mul(dustAmt)));
  const highN = weatherNoiseNode(WEATHER_NOISE.high, o.px, o.pz);
  const wearAmt = o.wpar.y.mul(max(f0, highN.sub(float(0.58)).div(float(0.42))))
    .mul(float(0.25).add(float(0.75).mul(f1.sub(o.ao)))).mul(float(o.wOn));
  const wearLift = f1.add(wearAmt.mul(float(0.22)));
  cr.assign(cr.mul(wearLift));
  cg.assign(cg.mul(wearLift));
  cb.assign(cb.mul(wearLift));
  const eroN = weatherNoiseNode(WEATHER_NOISE.ero, o.px, o.pz);
  const eroAmt = o.wpar.z.mul(float(0.30).add(float(0.70).mul(f1.sub(o.ao))))
    .mul(float(0.35).add(float(0.65).mul(eroN))).mul(float(o.wOn));
  const eroDark = f1.sub(eroAmt.mul(float(0.20)));
  cr.assign(cr.mul(eroDark));
  cg.assign(cg.mul(eroDark));
  cb.assign(cb.mul(eroDark));
  const wetAmt = o.wpar.w.mul(float(0.45).add(float(0.55).mul(o.localWet)));
  const wetDark = f1.sub(wetAmt.mul(float(0.24)));
  cr.assign(cr.mul(wetDark));
  cg.assign(cg.mul(wetDark));
  cb.assign(cb.mul(wetDark));
  return vec3(cr, cg, cb);
}

export async function bakeCloudGPU(renderer, packed, grid, bounds, res = 0.5, opts = {}) {
  const n = packed.count;
  const sunDir = opts.sunDir || [0, 1, 0];
  const gainG = opts.gainG === undefined ? 1 : opts.gainG;
  const aoAmt = opts.aoAmt === undefined ? 1 : opts.aoAmt;
  const lc = opts.lc || [1, 1, 1];
  const ac = opts.ac || [0.2, 0.2, 0.2];
  const wOn = opts.weatherOn ? 1 : 0;
  const mossC = opts.weatherMoss || [0, 0, 0];
  const dustC = opts.weatherDust || [0, 0, 0];
  const dustF = opts.dust || 0;
  const mossGate = (opts.weatherOn && opts.weatherMoss) ? 1 : 0;
  const dustGate = (opts.weatherOn && opts.weatherDust && dustF > 0) ? 1 : 0;

  const posA = new Float32Array(n * 4);
  const nrmA = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    posA[i * 4] = packed.center[i * 3];
    posA[i * 4 + 1] = packed.center[i * 3 + 1];
    posA[i * 4 + 2] = packed.center[i * 3 + 2];
    nrmA[i * 4] = packed.normal[i * 3];
    nrmA[i * 4 + 1] = packed.normal[i * 3 + 1];
    nrmA[i * 4 + 2] = packed.normal[i * 3 + 2];
  }
  const posAttr = new StorageBufferAttribute(posA, 4);
  const nrmAttr = new StorageBufferAttribute(nrmA, 4);
  // Input vec4s travel interleaved as (alb,wx) + (wpar,aux): SwiftShader's
  // default device allows 8 storage buffers per compute stage and the naive
  // layout needs 9 (pos/nrm/alb/wx/wpar/aux/grid/col/dbg). Interleaving carries
  // no semantic change — finishPointTSL still receives four vec4 nodes.
  const inA = new Float32Array(n * 8);
  const inB = new Float32Array(n * 8);
  for (let i = 0, j = 0; i < n * 4; i += 4, j += 8) {
    inA[j] = packed.alb[i]; inA[j + 1] = packed.alb[i + 1];
    inA[j + 2] = packed.alb[i + 2]; inA[j + 3] = packed.alb[i + 3];
    inA[j + 4] = packed.wx[i]; inA[j + 5] = packed.wx[i + 1];
    inA[j + 6] = packed.wx[i + 2]; inA[j + 7] = packed.wx[i + 3];
    inB[j] = packed.wpar[i]; inB[j + 1] = packed.wpar[i + 1];
    inB[j + 2] = packed.wpar[i + 2]; inB[j + 3] = packed.wpar[i + 3];
    inB[j + 4] = packed.bakeAux[i]; inB[j + 5] = packed.bakeAux[i + 1];
    inB[j + 6] = packed.bakeAux[i + 2]; inB[j + 7] = packed.bakeAux[i + 3];
  }
  const inAAttr = new StorageBufferAttribute(inA, 4);
  const inBAttr = new StorageBufferAttribute(inB, 4);
  const gridAttr = new StorageBufferAttribute(new Uint32Array(grid.nx * grid.ny * grid.nz), 1, Uint32Array);
  for (let i = 0; i < grid.field.length; i++) {
    gridAttr.array[i] = Math.round(grid.field[i] * FIXED_SCALE);
  }
  const colAttr = new StorageBufferAttribute(new Float32Array(n * 4), 4);
  const dbgAttr = new StorageBufferAttribute(new Float32Array(n * 4), 4);
  const posRead = storage(posAttr, 'vec4', n).toReadOnly();
  const nrmRead = storage(nrmAttr, 'vec4', n).toReadOnly();
  const inARead = storage(inAAttr, 'vec4', 2 * n).toReadOnly();
  const inBRead = storage(inBAttr, 'vec4', 2 * n).toReadOnly();
  const gridRead = storage(gridAttr, 'uint', grid.nx * grid.ny * grid.nz).toReadOnly();
  const colWrite = storage(colAttr, 'vec4', n);
  const dbgWrite = storage(dbgAttr, 'vec4', n);

  const sunV = vec3(float(sunDir[0]), float(sunDir[1]), float(sunDir[2]));
  const lcV = vec3(float(lc[0]), float(lc[1]), float(lc[2]));
  const acV = vec3(float(ac[0]), float(ac[1]), float(ac[2]));
  const mossV = vec3(float(mossC[0]), float(mossC[1]), float(mossC[2]));
  const dustV = vec3(float(dustC[0]), float(dustC[1]), float(dustC[2]));
  // Dims come from the scattered grid itself (never recomputed from res:
  // cell size must match the scatter or taps land off-grid).
  const iNX = int(grid.nx), iNY = int(grid.ny), iNZ = int(grid.nz);
  const minX = float(bounds.min[0]), minY = float(bounds.min[1]), minZ = float(bounds.min[2]);
  const rX = float((bounds.max[0] - bounds.min[0]) / grid.nx);
  const rY = float((bounds.max[1] - bounds.min[1]) / grid.ny);
  const rZ = float((bounds.max[2] - bounds.min[2]) / grid.nz);
  const gG = float(gainG);

  const kernel = Fn(() => {
    const idx = instanceIndex;
    const c = posRead.element(idx);
    const nv = normalize(nrmRead.element(idx).xyz);
    const upRef = vec3(0, 1, 0).toVar('upRef');
    If(nv.y.abs().greaterThan(float(0.9)), () => {
      upRef.assign(vec3(1, 0, 0));
    });
    const tangent = normalize(cross(upRef, nv));
    const bitangent = cross(nv, tangent);
    let occ = float(0).toVar('occ');
    for (const t of TAPS) {
      const dir = normalize(nv.add(tangent.mul(float(t.du))).add(bitangent.mul(float(t.dv))));
      const px = c.x.add(dir.x.mul(float(t.dist)));
      const py = c.y.add(dir.y.mul(float(t.dist)));
      const pz = c.z.add(dir.z.mul(float(t.dist)));
      occ.addAssign(sampleDensityTSL(gridRead, iNX, iNY, iNZ, minX, minY, minZ, rX, rY, rZ, px, py, pz).mul(float(t.wt)));
    }
    occ.assign(occ.div(float(TAP_WT)));
    const aoRaw = float(1).sub(float(1.95).mul(gG).mul(occ));
    let ao = clamp(aoRaw, float(0.10), float(1)).pow(float(1.32));
    if (aoAmt < 1) {
      ao = float(1).add(ao.sub(float(1)).mul(float(aoAmt)));
    }
    let tau = float(0).toVar('tau');
    let prev = float(0).toVar('prev');
    for (const s of SUN_MARCH) {
      const step = float(s);
      const px = c.x.add(sunV.x.mul(step));
      const py = c.y.add(sunV.y.mul(step));
      const pz = c.z.add(sunV.z.mul(step));
      const dens = sampleDensityTSL(gridRead, iNX, iNY, iNZ, minX, minY, minZ, rX, rY, rZ, px, py, pz);
      tau.addAssign(dens.mul(step.sub(prev)));
      prev.assign(step);
    }
    const T = exp(tau.negate());
    let sh = (flags.softshadow === false)
      ? select(T.lessThan(float(0.001)), float(0.20), float(1))
      : float(0.22).add(float(0.78).mul(T));
    const aux = inBRead.element(idx.mul(uint(2)).add(uint(1)));
    ao = select(aux.y.greaterThan(float(0.5)), float(1), ao);
    sh = select(aux.z.greaterThan(float(0.5)), sh, float(1));
    const dbl = aux.w.greaterThan(float(0.5));
    const rawKey = dot(sunV, nv);
    const key = select(rawKey.lessThan(float(0)), select(dbl, rawKey.negate(), float(0)), rawKey);
    const alb = inARead.element(idx.mul(uint(2)));
    const wx = inARead.element(idx.mul(uint(2)).add(uint(1)));
    const wpar = inBRead.element(idx.mul(uint(2)));
    const col = finishPointTSL({
      c0: alb.rgb, ny: nv.y, px: c.x, pz: c.z, key, ao, sh,
      mult: alb.w, glowG: wx.w, wpar, localWet: aux.x,
      lc: lcV, ac: acV, wOn, mossGate, mossC: mossV, dustGate, dustC: dustV, dustF
    });
    colWrite.element(idx).assign(vec4(col, float(1)));
    dbgWrite.element(idx).assign(vec4(ao, sh, float(0), float(0)));
  })().compute(n, [1]);
  renderer.compute(kernel);
  const backC = new Float32Array(await renderer.getArrayBufferAsync(colAttr));
  const backD = new Float32Array(await renderer.getArrayBufferAsync(dbgAttr));
  const col = new Float32Array(n * 3), ao = new Float32Array(n), sh = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    col[i * 3] = backC[i * 4];
    col[i * 3 + 1] = backC[i * 4 + 1];
    col[i * 3 + 2] = backC[i * 4 + 2];
    ao[i] = backD[i * 4];
    sh[i] = backD[i * 4 + 1];
  }
  posAttr.dispose();
  nrmAttr.dispose();
  inAAttr.dispose();
  inBAttr.dispose();
  gridAttr.dispose();
  colAttr.dispose();
  dbgAttr.dispose();
  return { col, ao, sh };
}

/* Transition wrapper for the old two-pass main.js (Task 2 only; Task 3
   deletes it): ao/sh from the one-pass kernel, noises forced null so the
   CPU second pass falls back to C.noise2. Callers pass the new packed shape
   (wpar/bakeAux present); missing fields get neutral defaults. */
export async function bakeAOGPU(renderer, packed, grid, bounds, res = 0.25, opts = {}) {
  const n = packed.count;
  const alb = packed.alb || new Float32Array(n * 4);
  if (!packed.alb) for (let i = 0; i < n; i++) alb[i * 4 + 3] = 1;
  const wx = packed.wx || new Float32Array(n * 4);
  if (!packed.wx) for (let i = 0; i < n; i++) wx[i * 4 + 2] = 1;
  const wpar = packed.wpar || new Float32Array(n * 4);
  const bakeAux = packed.bakeAux || new Float32Array(n * 4);
  if (!packed.bakeAux) for (let i = 0; i < n; i++) { bakeAux[i * 4] = 1; bakeAux[i * 4 + 2] = 1; }
  const r = await bakeCloudGPU(renderer,
    { center: packed.center, normal: packed.normal, alb, wx, wpar, bakeAux, count: n },
    grid, bounds, res, opts);
  return { ao: r.ao, sh: r.sh, noises: null };
}
