/* sort.js — back-to-front ordering.
   GPU path: CountingSort (4 compute passes, 16384 bins) with an
   animation-aware bin node. WebGL2 path: the same counting sort on the CPU.
   The bin range is fitted to the cloud's own bounding sphere; the legacy
   two-segment near/far mapping is available through `nearBoost`. */
import { CountingSort } from './CountingSort.js';
import { Matrix4, Vector2, Vector3 } from 'three/webgpu';
import { instanceIndex, uint, uniform, vec4, max } from 'three/tsl';
import { animCenterNode } from '../../gen/animNode.js';
import { animCPU } from '../../gen/anim.js';

/* M6.1 (v4 §M6 / M0.8): 4096 -> 16384 bins. Bucket width (range/16384,
   ~0.0123 vs 0.0494 at 4096) quarters the intra-bucket depth error.
   Cost: histogram/offset buffers 64KB each (16384*4B), prefix loop 4x. */
export const BIN_COUNT = 16384;

export function createSorter({ count, buffers, binCount = BIN_COUNT }) {
  const sort = new CountingSort(count, { binCount, workgroupSize: 256 });
  const sortMatrix = uniform(new Matrix4());
  const depthRange = uniform(new Vector2(0, 1));
  const time = uniform(0);
  const animate = uniform(0);

  sort.setBinNode(() => {
    const A = buffers.centerRead.element(instanceIndex);
    const N4 = buffers.normalRead.element(instanceIndex);
    const D = buffers.extraRead.element(instanceIndex);
    const p = animCenterNode(A.xyz, N4.w, D.x, time, animate);
    const viewCenter = sortMatrix.mul(vec4(p, 1)).xyz;
    const depth = viewCenter.z.negate();
    const range = max(depthRange.y.sub(depthRange.x), 0.0001);
    const normalized = depth.sub(depthRange.x).div(range).clamp(0, 1);
    const depthBin = uint(normalized.mul(binCount - 1));
    return uint(binCount - 1).sub(depthBin);
  });

  const state = {
    sort, sortMatrix, depthRange, time, animate,
    cloud: null,
    initialized: false,
    lastDir: new Vector3(),
    lastPos: new Vector3(),
    lastSortAt: -1e9,
    radius: 1,
    center: new Vector3(),
    modelMatrix: new Matrix4(),
    _tmp: [0, 0, 0]
  };

  /* Mesh world matrix for the view transform. The probe keeps the splat mesh
     at the origin (identity); call this if the mesh ever moves. */
  state.setModelMatrix = (m) => {
    state.modelMatrix.copy(m);
  };

  state.setCloud = (cloud) => {
    state.cloud = cloud;
    state.initialized = false;
    if (!cloud) return;
    // bounding sphere of the cloud (cheap, once per upload)
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const p = cloud.pos, n = cloud.count;
    for (let i = 0; i < n; i++) {
      const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    state.center.set((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
    state.radius = Math.max(1e-3, 0.5 * Math.hypot(maxX - minX, maxY - minY, maxZ - minZ));
  };

  state.updateRange = (camera) => {
    const viewCenter = state.center.clone().applyMatrix4(camera.matrixWorldInverse);
    const depth = -viewCenter.z;
    const near = Math.max(camera.near, depth - state.radius);
    const far = Math.max(near + 1e-4, depth + state.radius);
    state.depthRange.value.set(near, far);
  };

  /* Re-sort when the view direction OR the camera position moved enough, or
     when animation is running and the sort budget elapsed. Returns true when a
     sort was dispatched. */
  state.update = (renderer, camera, { force = false, now = 0, sortHz = 15, animating = false, time = 0 } = {}) => {
    camera.updateMatrixWorld();
    const dir = new Vector3().setFromMatrixColumn(camera.matrixWorld, 2).normalize();
    const pos = new Vector3().setFromMatrixPosition(camera.matrixWorld);
    const movedDir = dir.dot(state.lastDir) < 0.9995;
    const movedPos = pos.distanceTo(state.lastPos) > state.radius * 0.02;
    const due = animating && (now - state.lastSortAt) >= 1000 / Math.max(4, sortHz);
    if (!force && state.initialized && !movedDir && !movedPos && !due) return false;

    state.sortMatrix.value.multiplyMatrices(camera.matrixWorldInverse, state.modelMatrix);
    state.updateRange(camera);
    state.time.value = time;
    state.animate.value = animating ? 1 : 0;

    if (renderer.backend && renderer.backend.isWebGLBackend === true) {
      sort.enableWebGLBuffers();
      state.computeCPU();
    } else {
      sort.compute(renderer);
    }

    state.initialized = true;
    state.lastDir.copy(dir);
    state.lastPos.copy(pos);
    state.lastSortAt = now;
    return true;
  };

  state.computeCPU = () => {
    const cloud = state.cloud;
    if (!cloud) return;
    const m = state.sortMatrix.value.elements;
    const near = state.depthRange.value.x;
    const range = Math.max(state.depthRange.value.y - near, 1e-4);
    const scale = (binCount - 1) / range;
    const t = state.time.value;
    const an = state.animate.value > 0.5;
    const out = state._tmp;
    sort.computeCPU((i) => {
      let x, y, z;
      if (an) {
        animCPU(cloud, i, t, out);
        x = out[0]; y = out[1]; z = out[2];
      } else {
        const i3 = i * 3;
        x = cloud.pos[i3]; y = cloud.pos[i3 + 1]; z = cloud.pos[i3 + 2];
      }
      const depth = -(m[2] * x + m[6] * y + m[10] * z + m[14]);
      const b = Math.min(binCount - 1, Math.max(0, Math.floor((depth - near) * scale)));
      return binCount - 1 - b;
    });
  };

  /* Release the sorter's GPU storage buffers. After this the state must not
     be used again (called on cloud rebuild; see renderer upload). */
  state.dispose = () => {
    sort.dispose();
  };

  return state;
}
