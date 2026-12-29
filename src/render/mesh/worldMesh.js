/* worldMesh.js — opaque indexed triangle mesh for the hybrid mesh+splat
   renderer. Builds one NodeMaterial with a deliberately simple sun lighting
   term and an output alpha of exactly 1.0, so the post composite treats
   every covered pixel as full coverage (cover=1 -> cov2=1 -> mesh colour
   replaces the sky outright, no splat bleed-through). No PBR / triplanar /
   shadows here; those land in a later milestone. */
import {
  Fn, vec4, float, uniform, attribute,
  normalGeometry, transformNormal, dot, max
} from 'three/tsl';
import {
  Scene, Mesh, BufferGeometry, BufferAttribute, NodeMaterial, Vector3
} from 'three/webgpu';

export function createWorldMesh(meshData) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(meshData.position, 3));
  geometry.setAttribute('normal', new BufferAttribute(meshData.normal, 3));
  geometry.setAttribute('color', new BufferAttribute(meshData.color, 3));
  geometry.setIndex(new BufferAttribute(meshData.index, 1));
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();

  const uSunDir = uniform(new Vector3(0, 1, 0));
  const uSunCol = uniform(new Vector3(1, 1, 1));
  const uAmbient = uniform(new Vector3(0.18, 0.18, 0.20));

  /* albedo * (ambient + sunCol * max(dot(N, sunDir), 0)); alpha = 1. */
  const colorNode = Fn(() => {
    const albedo = attribute('color', 'vec3').toVar('meshAlbedo');
    const N = transformNormal(normalGeometry).toVar('meshN');
    const ndl = max(dot(N, uSunDir), float(0)).toVar('meshNdl');
    const lit = albedo.mul(uAmbient.add(uSunCol.mul(ndl))).toVar('meshLit');
    return vec4(lit, float(1));
  })();

  const material = new NodeMaterial();
  material.colorNode = colorNode;
  material.transparent = false;
  material.depthTest = true;
  material.depthWrite = true;
  material.fog = false;

  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = true;

  const scene = new Scene();
  scene.add(mesh);

  const setLighting = (skyP) => {
    if (!skyP) return;
    if (Array.isArray(skyP.sunDir) && skyP.sunDir.length === 3) {
      uSunDir.value.set(skyP.sunDir[0], skyP.sunDir[1], skyP.sunDir[2]);
    }
    if (Array.isArray(skyP.sunCol) && skyP.sunCol.length === 3) {
      uSunCol.value.set(skyP.sunCol[0], skyP.sunCol[1], skyP.sunCol[2]);
    }
    /* skyParams has no ambient field; derive a soft hemisphere ambient from
       the sky horizon colour (scaled down so the sun term reads as the key
       light). */
    const amb = (Array.isArray(skyP.hor) && skyP.hor.length === 3) ? skyP.hor : [0.35, 0.35, 0.4];
    uAmbient.value.set(amb[0] * 0.5, amb[1] * 0.5, amb[2] * 0.5);
  };

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    geometry.dispose();
    material.dispose();
  };

  return { mesh, scene, setLighting, dispose };
}
