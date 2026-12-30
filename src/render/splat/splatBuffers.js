/* splatBuffers.js — the per-splat storage buffers.
   64 bytes per splat: center(pos+rad) / normal(nor+animMode) /
   color(rgb+alpha, float so HDR emissive survives) / extra(phase, ao, ori, matId). */
import { StorageBufferAttribute } from 'three/webgpu';
import { storage } from 'three/tsl';

export function createSplatBuffers(count) {
  const centerAttr = new StorageBufferAttribute(new Float32Array(count * 4), 4);
  const normalAttr = new StorageBufferAttribute(new Float32Array(count * 4), 4);
  const colorAttr = new StorageBufferAttribute(new Float32Array(count * 4), 4);
  const extraAttr = new StorageBufferAttribute(new Float32Array(count * 4), 4);

  return {
    count,
    webGLBuffersEnabled: false,
    centerAttr, normalAttr, colorAttr, extraAttr,
    centerRead: storage(centerAttr, 'vec4', count).toReadOnly(),
    normalRead: storage(normalAttr, 'vec4', count).toReadOnly(),
    colorRead: storage(colorAttr, 'vec4', count).toReadOnly(),
    extraRead: storage(extraAttr, 'vec4', count).toReadOnly()
  };
}

export function fillSplatBuffers(buffers, cloud) {
  const n = cloud.count;
  const c = buffers.centerAttr.array;
  const nm = buffers.normalAttr.array;
  const col = buffers.colorAttr.array;
  const ex = buffers.extraAttr.array;

  for (let i = 0; i < n; i++) {
    const i3 = i * 3, i4 = i * 4;
    c[i4] = cloud.pos[i3];
    c[i4 + 1] = cloud.pos[i3 + 1];
    c[i4 + 2] = cloud.pos[i3 + 2];
    c[i4 + 3] = cloud.rad[i];

    nm[i4] = cloud.nor[i3];
    nm[i4 + 1] = cloud.nor[i3 + 1];
    nm[i4 + 2] = cloud.nor[i3 + 2];
    nm[i4 + 3] = cloud.ani[i];

    col[i4] = cloud.col[i3];
    col[i4 + 1] = cloud.col[i3 + 1];
    col[i4 + 2] = cloud.col[i3 + 2];
    col[i4 + 3] = cloud.alp[i];

    ex[i4] = cloud.pha[i];
    ex[i4 + 1] = cloud.ao ? cloud.ao[i] : 1;
    ex[i4 + 2] = cloud.ori ? cloud.ori[i] : 0.7;
    ex[i4 + 3] = cloud.mat ? cloud.mat[i] : 0;
  }

  for (const attr of [buffers.centerAttr, buffers.normalAttr, buffers.colorAttr, buffers.extraAttr]) {
    attr.needsUpdate = true;
    if (attr.pbo !== undefined) attr.pbo.needsUpdate = true;
  }
}

/* The WebGL backend reads storage buffers through PBOs. */
export function enableWebGLBuffers(buffers) {
  if (buffers.webGLBuffersEnabled === true) return;
  buffers.centerRead.setPBO(true);
  buffers.normalRead.setPBO(true);
  buffers.colorRead.setPBO(true);
  buffers.extraRead.setPBO(true);
  buffers.webGLBuffersEnabled = true;
}

export function disposeSplatBuffers(buffers) {
  for (const attr of [buffers.centerAttr, buffers.normalAttr, buffers.colorAttr, buffers.extraAttr]) {
    if (attr && typeof attr.dispose === 'function') attr.dispose();
  }
}
