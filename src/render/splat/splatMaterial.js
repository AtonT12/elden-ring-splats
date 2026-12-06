/* splatMaterial.js — the instanced quad and the NodeMaterial wrapper.
   Quad corners are ±1; the vertex node scales them by cutoff·σ. */
import { BufferAttribute, InstancedBufferGeometry, NodeMaterial } from 'three/webgpu';

export function createSplatGeometry(count) {
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([
    -1, -1, 0,
     1, -1, 0,
     1,  1, 0,
    -1,  1, 0
  ]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.instanceCount = count;
  return geometry;
}

export function createSplatMaterial(nodes) {
  const material = new NodeMaterial();
  material.vertexNode = nodes.vertexNode;
  material.colorNode = nodes.fragmentNode;
  material.transparent = true;   // NormalBlending -> SRC_ALPHA, ONE_MINUS_SRC_ALPHA (color + alpha)
  material.depthWrite = false;
  material.depthTest = true;
  material.forceSinglePass = true;
  material.fog = false;
  return material;
}
