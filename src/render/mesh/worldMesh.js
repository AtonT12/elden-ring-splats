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
import { C } from '../../core/index.js';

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

  /* The splat bake's three-point light (gen/bakeCPU.js finishPoint) with
     ao = sh = 1, i.e. what an unoccluded surface gets:
       kd = 0.08 + 0.92 * max(dot(N, sun), 0)
       ka = 0.34 + 0.48 * (0.5 + 0.5 * N.y) + max(-N.y, 0) * 0.14
       light = sunCol * kd + ambient * ka
     Matching it keeps the mesh ground at the same exposure as the splat
     ground it replaces. AO and sun shadow arrive with the M3 shadow map. */
  const colorNode = Fn(() => {
    const albedo = attribute('color', 'vec3').toVar('meshAlbedo');
    const N = transformNormal(normalGeometry).toVar('meshN');
    const ndl = max(dot(N, uSunDir), float(0)).toVar('meshNdl');
    const sky = float(0.5).add(N.y.mul(0.5)).toVar('meshSky');
    const bounce = max(N.y.negate(), float(0)).mul(0.14).toVar('meshBounce');
    const kd = float(0.08).add(ndl.mul(0.92)).toVar('meshKd');
    const ka = float(0.34).add(sky.mul(0.48)).add(bounce).toVar('meshKa');
    const lit = albedo.mul(uSunCol.mul(kd).add(uAmbient.mul(ka))).toVar('meshLit');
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

  const setLighting = (skyP, scene) => {
    if (!skyP) return;
    if (Array.isArray(skyP.sunDir) && skyP.sunDir.length === 3) {
      uSunDir.value.set(skyP.sunDir[0], skyP.sunDir[1], skyP.sunDir[2]);
    }
    if (Array.isArray(skyP.sunCol) && skyP.sunCol.length === 3) {
      uSunCol.value.set(skyP.sunCol[0], skyP.sunCol[1], skyP.sunCol[2]);
    }
    /* The bake's ambient term (scene.ambient), not a sky-derived guess. */
    const amb = scene && scene.ambient ? C.hexLin(scene.ambient) : [0.2, 0.2, 0.2];
    uAmbient.value.set(amb[0], amb[1], amb[2]);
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
