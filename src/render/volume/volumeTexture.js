/* volumeTexture.js — M3.2 runtime sun-transmittance volume as a 3D texture.
   gen/volume.js produces plain Float32Arrays (T and density); this module owns
   the GPU side. Channels: r = T (sun transmittance), g = density, b/a unused.

   HalfFloat RGBA on purpose: the fog raymarch wants linear filtering, and
   r16float/rgba16float are filterable without optional features (r32float is
   not). CPU upload (Data3DTexture) rather than a compute-written
   Storage3DTexture: it works on the WebGL2 fallback too, needs no storage
   format support, and the grid is only 24..33k cells per axis pair (measured
   240k..327k cells total), so the ~230 ms build is a one-off per cloud. */
import { Data3DTexture, DataUtils, HalfFloatType, RGBAFormat, LinearFilter, ClampToEdgeWrapping } from 'three/webgpu';

export function createVolumeTexture() {
  return { texture: null, dims: [0, 0, 0], data: null };
}

/* (Re)upload a volume. Recreates the texture only when the grid dims change;
   otherwise the existing texture object is reused and just flagged dirty, so
   the fog material never has to be rebuilt on a sun drag. */
export function updateVolumeTexture(slot, vol) {
  const dims = [vol.nx, vol.ny, vol.nz];
  const cells = vol.nx * vol.ny * vol.nz;
  const changed = !slot.texture || slot.dims[0] !== dims[0] || slot.dims[1] !== dims[1] || slot.dims[2] !== dims[2];
  if (changed) {
    if (slot.texture) slot.texture.dispose();
    slot.data = new Uint16Array(cells * 4);
    const tex = new Data3DTexture(slot.data, vol.nx, vol.ny, vol.nz);
    tex.format = RGBAFormat;
    tex.type = HalfFloatType;
    tex.minFilter = LinearFilter;
    tex.magFilter = LinearFilter;
    tex.wrapS = ClampToEdgeWrapping;
    tex.wrapT = ClampToEdgeWrapping;
    tex.wrapR = ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.unpackAlignment = 1;
    slot.texture = tex;
    slot.dims = dims;
  }
  const d = slot.data;
  const T = vol.T, F = vol.field;
  for (let i = 0, j = 0; i < cells; i++, j += 4) {
    d[j] = DataUtils.toHalfFloat(T[i]);
    d[j + 1] = DataUtils.toHalfFloat(F[i]);
    d[j + 2] = 0;
    d[j + 3] = DataUtils.toHalfFloat(1);
  }
  slot.texture.needsUpdate = true;
  return slot.texture;
}

export function disposeVolumeTexture(slot) {
  if (slot.texture) slot.texture.dispose();
  slot.texture = null;
  slot.data = null;
  slot.dims = [0, 0, 0];
}
