/* fieldNode.js — TSL compute mirror of field.js scatter (M2.2, P2).
   Browser-only (imports three). Splats are bucketed on the CPU by stencil
   radius r in {1,2,3} (clamped); each bucket runs a kernel with a JS-unrolled
   (2r+1)^3 stencil, so loop bounds are static and every invocation writes
   in-bounds clamped indices. Gaussian, normalization (per-point, CPU) and
   fixed-point scale match the JS reference exactly; dev/probe.js fieldMatch
   is the gate. Workgroup [1]: exactly n invocations (bake is one-shot). */
import {
  Fn, instanceIndex, storage, atomicAdd, uint, int, float, min, max, floor,
  exp, If, PI
} from 'three/tsl';
import { StorageBufferAttribute } from 'three/webgpu';
import { gridDims, fieldRes, SIGMA, CUTOFF, FIXED_SCALE } from './field.js';

function bucketize(points, bounds, res) {
  const n = Math.floor(points.center.length / 3);
  const buckets = { 1: [], 2: [], 3: [] };
  for (let i = 0; i < n; i++) {
    const R = CUTOFF * SIGMA * points.rad[i];
    let r = Math.ceil(R / res);
    if (r < 1) r = 1; else if (r > 3) r = 3;
    buckets[r].push(i);
  }
  return buckets;
}

function makeScatterKernel(r, posRead, auxRead, gridAtomic, c) {
  return Fn(() => {
    const pr = posRead.element(instanceIndex);
    const ax = auxRead.element(instanceIndex);
    const sig = float(SIGMA).mul(pr.w);
    const sc = sig.mul(float(CUTOFF));
    const w = ax.x.mul(c.pi).mul(sc).mul(sc);
    const bx = int(floor(pr.x.sub(c.minX).div(c.rX)));
    const by = int(floor(pr.y.sub(c.minY).div(c.rY)));
    const bz = int(floor(pr.z.sub(c.minZ).div(c.rZ)));
    for (let dz = -r; dz <= r; dz++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          /* Skip out-of-range cells exactly like the JS reference (which
             `continue`s); clamping would pile shed mass onto border cells. */
          const ux = bx.add(int(dx)), uy = by.add(int(dy)), uz = bz.add(int(dz));
          If(ux.greaterThanEqual(int(0)).and(ux.lessThan(c.nx)).and(
             uy.greaterThanEqual(int(0)).and(uy.lessThan(c.ny))).and(
             uz.greaterThanEqual(int(0)).and(uz.lessThan(c.nz))), () => {
            const x = min(max(ux, int(0)), c.nx.sub(1));
            const y = min(max(uy, int(0)), c.ny.sub(1));
            const z = min(max(uz, int(0)), c.nz.sub(1));
          const wx = c.minX.add(float(x).add(float(0.5)).mul(float(c.sx))).sub(pr.x);
          const wy = c.minY.add(float(y).add(float(0.5)).mul(float(c.sy))).sub(pr.y);
          const wz = c.minZ.add(float(z).add(float(0.5)).mul(float(c.sz))).sub(pr.z);
          const d2 = wx.mul(wx).add(wy.mul(wy)).add(wz.mul(wz));
          const g = exp(d2.div(sig.mul(sig)).mul(float(-0.5)));
          const idx = z.mul(c.ny).add(y).mul(c.nx).add(x);
          atomicAdd(gridAtomic.element(idx), uint(w.mul(g).div(ax.y).mul(float(FIXED_SCALE)).add(float(0.5))));
          });
        }
      }
    }
  })().compute(c.n, [1]);
}

export async function scatterDensityGPU(renderer, points, bounds, res) {
  /* undefined/null res auto-selects via fieldRes (1.0 for >70 span);
     an explicit res stays honoured (callers currently pass 0.5). */
  if (res === undefined || res === null) res = fieldRes(bounds);
  const n = Math.floor(points.center.length / 3);
  const { nx, ny, nz } = gridDims(bounds, res);
  const gridAttr = new StorageBufferAttribute(new Uint32Array(nx * ny * nz), 1, Uint32Array);
  const gridAtomic = storage(gridAttr, 'uint', nx * ny * nz).toAtomic();
  const c = {
    n, nx: int(nx), ny: int(ny), nz: int(nz),
    sx: res, sy: res, sz: res,
    minX: float(bounds.min[0]), minY: float(bounds.min[1]), minZ: float(bounds.min[2]),
    rX: float(res), rY: float(res), rZ: float(res),
    pi: PI
  };
  const buckets = bucketize(points, bounds, res);
  const live = [];
  for (const r of [1, 2, 3]) {
    const idx = buckets[r];
    if (idx.length === 0) continue;
    const posA = new Float32Array(idx.length * 4);
    const auxA = new Float32Array(idx.length * 4);
    for (let k = 0; k < idx.length; k++) {
      const i = idx[k];
      posA[k * 4] = points.center[i * 3];
      posA[k * 4 + 1] = points.center[i * 3 + 1];
      posA[k * 4 + 2] = points.center[i * 3 + 2];
      posA[k * 4 + 3] = points.rad[i];
      auxA[k * 4] = points.alp[i];
      auxA[k * 4 + 1] = 1; // norm filled below
    }
    // per-point stencil normalization (mirrors the JS reference exactly)
    for (let k = 0; k < idx.length; k++) {
      const i = idx[k];
      const sig = SIGMA * points.rad[i];
      const cx = points.center[i * 3], cy = points.center[i * 3 + 1], cz = points.center[i * 3 + 2];
      const bx = Math.floor((cx - bounds.min[0]) / res);
      const by = Math.floor((cy - bounds.min[1]) / res);
      const bz = Math.floor((cz - bounds.min[2]) / res);
      let norm = 0;
      for (let dz = -r; dz <= r; dz++) {
        for (let dy = -r; dy <= r; dy++) {
          for (let dx = -r; dx <= r; dx++) {
            const d2 = Math.pow(bounds.min[0] + (bx + dx + 0.5) * res - cx, 2) +
              Math.pow(bounds.min[1] + (by + dy + 0.5) * res - cy, 2) +
              Math.pow(bounds.min[2] + (bz + dz + 0.5) * res - cz, 2);
            norm += Math.exp(-0.5 * d2 / (sig * sig));
          }
        }
      }
      auxA[k * 4 + 1] = norm > 0 ? norm : 1;
    }
    const posAttr = new StorageBufferAttribute(posA, 4);
    const auxAttr = new StorageBufferAttribute(auxA, 4);
    const posRead = storage(posAttr, 'vec4', idx.length).toReadOnly();
    const auxRead = storage(auxAttr, 'vec4', idx.length).toReadOnly();
    const cc = Object.assign({}, c, { n: idx.length });
    renderer.compute(makeScatterKernel(r, posRead, auxRead, gridAtomic, cc));
    live.push(posAttr, auxAttr);
  }
  const back = new Uint32Array(await renderer.getArrayBufferAsync(gridAttr));
  const field = new Float32Array(back.length);
  for (let i = 0; i < back.length; i++) field[i] = back[i] / FIXED_SCALE;
  gridAttr.dispose();
  for (const a of live) a.dispose();
  return { field, nx, ny, nz };
}
