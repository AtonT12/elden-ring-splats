/* fieldNode.js — TSL compute mirror of field.js scatter (M2.2, P2).
   Browser-only (imports three). Must match the JS reference tap-for-tap;
   the dev/probe.js fieldMatch step is the gate. Mirrors CountingSort.js
   dispatch/storage/atomic patterns. Buffers are built per call (Task 4 may
   hoist them for the full-cloud path; YAGNI until measured). */
import { Fn, instanceIndex, storage, atomicAdd, uint, int, float, min, max, floor, PI } from 'three/tsl';
import { StorageBufferAttribute } from 'three/webgpu';
import { gridDims, FIXED_SCALE, SIGMA, CUTOFF } from './field.js';

export async function scatterDensityGPU(renderer, points, bounds, res = 0.25) {
  const n = Math.floor(points.center.length / 3);
  const { nx, ny, nz } = gridDims(bounds, res);
  const posRad = new Float32Array(n * 4);
  const alpA = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    posRad[i * 4] = points.center[i * 3];
    posRad[i * 4 + 1] = points.center[i * 3 + 1];
    posRad[i * 4 + 2] = points.center[i * 3 + 2];
    posRad[i * 4 + 3] = points.rad[i];
    alpA[i * 4] = points.alp[i];
  }
  const posAttr = new StorageBufferAttribute(posRad, 4);
  const alpAttr = new StorageBufferAttribute(alpA, 4);
  const gridAttr = new StorageBufferAttribute(new Uint32Array(nx * ny * nz), 1, Uint32Array);
  const posRead = storage(posAttr, 'vec4', n).toReadOnly();
  const alpRead = storage(alpAttr, 'vec4', n).toReadOnly();
  const gridAtomic = storage(gridAttr, 'uint', nx * ny * nz).toAtomic();

  const minX = float(bounds.min[0]), minY = float(bounds.min[1]), minZ = float(bounds.min[2]);
  const rX = float((bounds.max[0] - bounds.min[0]) / nx);
  const rY = float((bounds.max[1] - bounds.min[1]) / ny);
  const rZ = float((bounds.max[2] - bounds.min[2]) / nz);
  const iNX = int(nx), iNY = int(ny), iNZ = int(nz);
  const cSig = float(SIGMA), cCut = float(CUTOFF), cFix = float(FIXED_SCALE), cPI = PI;

  const kernel = Fn(() => {
    const pr = posRead.element(instanceIndex);
    const a = alpRead.element(instanceIndex).x;
    const sig = cSig.mul(pr.w);
    const w = a.mul(cPI).mul(sig.mul(cCut).mul(sig.mul(cCut)));
    const gx = pr.x.sub(minX).div(rX).sub(float(0.5));
    const gy = pr.y.sub(minY).div(rY).sub(float(0.5));
    const gz = pr.z.sub(minZ).div(rZ).sub(float(0.5));
    const ix = int(floor(gx)), iy = int(floor(gy)), iz = int(floor(gz));
    const fx = gx.sub(float(ix)), fy = gy.sub(float(iy)), fz = gz.sub(float(iz));
    const corners = [
      [ix, iy, iz, float(1).sub(fx).mul(float(1).sub(fy)).mul(float(1).sub(fz))],
      [ix.add(1), iy, iz, fx.mul(float(1).sub(fy)).mul(float(1).sub(fz))],
      [ix, iy.add(1), iz, float(1).sub(fx).mul(fy).mul(float(1).sub(fz))],
      [ix.add(1), iy.add(1), iz, fx.mul(fy).mul(float(1).sub(fz))],
      [ix, iy, iz.add(1), float(1).sub(fx).mul(float(1).sub(fy)).mul(fz)],
      [ix.add(1), iy, iz.add(1), fx.mul(float(1).sub(fy)).mul(fz)],
      [ix, iy.add(1), iz.add(1), float(1).sub(fx).mul(fy).mul(fz)],
      [ix.add(1), iy.add(1), iz.add(1), fx.mul(fy).mul(fz)]
    ];
    for (const [cx, cy, cz, wt] of corners) {
      const x = min(max(cx, int(0)), iNX.sub(1));
      const y = min(max(cy, int(0)), iNY.sub(1));
      const z = min(max(cz, int(0)), iNZ.sub(1));
      const idx = z.mul(iNY).add(y).mul(iNX).add(x);
      atomicAdd(gridAtomic.element(idx), uint(w.mul(wt).mul(cFix).add(float(0.5))));
    }
  })().compute(n, [64]);
  renderer.compute(kernel);
  const back = new Uint32Array(await renderer.getArrayBufferAsync(gridAttr));
  const field = new Float32Array(back.length);
  for (let i = 0; i < back.length; i++) field[i] = back[i] / FIXED_SCALE;
  posAttr.dispose();
  alpAttr.dispose();
  gridAttr.dispose();
  return { field, nx, ny, nz };
}
