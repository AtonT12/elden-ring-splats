/* bakeGPU.js — cone-AO + sun-transmittance on the voxel density field (M2.2).
   Browser-only (imports three). Returns per-point {ao, sh}; light synthesis
   stays on the CPU via bakePoint-with-injected-ao/sh (M2a acceptance needs
   minimal CPU/GPU divergence; full TSL synthesis lands with M2b).
   Workgroup is [1]: exactly n invocations, never OOB (bake is one-shot;
   throughput is not the budget here). */
import {
  Fn, instanceIndex, storage, uint, int, float, min, max, floor,
  exp, normalize, cross, mix, clamp, select, vec3, vec4, If, PI
} from 'three/tsl';
import { StorageBufferAttribute } from 'three/webgpu';
import { gridDims, SUN_MARCH } from './field.js';
import { flags } from '../core/flags.js';

/* 1 normal + 5 ring taps (>= 0.5 units, v4 §6 M2.2). Ring coefficients are
   baked in JS so the kernel needs no trig. */
const RING = [];
for (let k = 0; k < 5; k++) {
  const a = (k / 5) * Math.PI * 2;
  RING.push({ du: Math.cos(a) * 0.7, dv: Math.sin(a) * 0.7, dist: 0.9, wt: 1.0 });
}
const TAPS = [{ du: 0, dv: 0, dist: 2.0, wt: 0.5 }, ...RING];
const TAP_WT = TAPS.reduce((s, t) => s + t.wt, 0);

/* Manual trilinear of the u32 grid (fixed-point /4096), clamped at borders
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
    return float(gridRead.element(cz.mul(ny).add(cy).mul(nx).add(cx))).div(float(4096));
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

export async function bakeAOGPU(renderer, packed, grid, bounds, res = 0.25, opts = {}) {
  const n = packed.count;
  const sunDir = opts.sunDir || [0, 1, 0];
  const gainG = opts.gainG === undefined ? 1 : opts.gainG;
  const sunX = float(sunDir[0]), sunY = float(sunDir[1]), sunZ = float(sunDir[2]);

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
  const gridAttr = new StorageBufferAttribute(new Uint32Array(grid.nx * grid.ny * grid.nz), 1, Uint32Array);
  for (let i = 0; i < grid.field.length; i++) {
    gridAttr.array[i] = Math.round(grid.field[i] * 4096);
  }
  const outAttr = new StorageBufferAttribute(new Float32Array(n * 4), 4);
  const posRead = storage(posAttr, 'vec4', n).toReadOnly();
  const nrmRead = storage(nrmAttr, 'vec4', n).toReadOnly();
  const gridRead = storage(gridAttr, 'uint', grid.nx * grid.ny * grid.nz).toReadOnly();
  const outWrite = storage(outAttr, 'vec4', n);

  const dims = gridDims(bounds, res);
  const iNX = int(dims.nx), iNY = int(dims.ny), iNZ = int(dims.nz);
  const minX = float(bounds.min[0]), minY = float(bounds.min[1]), minZ = float(bounds.min[2]);
  const rX = float((bounds.max[0] - bounds.min[0]) / dims.nx);
  const rY = float((bounds.max[1] - bounds.min[1]) / dims.ny);
  const rZ = float((bounds.max[2] - bounds.min[2]) / dims.nz);
  const gG = float(gainG);

  const kernel = Fn(() => {
    const c = posRead.element(instanceIndex);
    const nv = normalize(nrmRead.element(instanceIndex).xyz);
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
    const ao = clamp(aoRaw, float(0.10), float(1)).pow(float(1.32));
    let tau = float(0).toVar('tau');
    let prev = float(0).toVar('prev');
    for (const s of SUN_MARCH) {
      const step = float(s);
      const px = c.x.add(sunX.mul(step));
      const py = c.y.add(sunY.mul(step));
      const pz = c.z.add(sunZ.mul(step));
      const dens = sampleDensityTSL(gridRead, iNX, iNY, iNZ, minX, minY, minZ, rX, rY, rZ, px, py, pz);
      tau.addAssign(dens.mul(step.sub(prev)));
      prev.assign(step);
    }
    const T = exp(tau.negate());
    const sh = (flags.softshadow === false)
      ? select(T.lessThan(float(0.001)), float(0.20), float(1))
      : float(0.22).add(float(0.78).mul(T));
    outWrite.element(instanceIndex).assign(vec4(ao, sh, float(0), float(0)));
  })().compute(n, [1]);
  renderer.compute(kernel);
  const back = new Float32Array(await renderer.getArrayBufferAsync(outAttr));
  const ao = new Float32Array(n), sh = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    ao[i] = back[i * 4];
    sh[i] = back[i * 4 + 1];
  }
  posAttr.dispose();
  nrmAttr.dispose();
  gridAttr.dispose();
  outAttr.dispose();
  return { ao, sh };
}
