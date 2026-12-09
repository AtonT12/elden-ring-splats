/* bloom.js — M3.4 mip-chain bloom (tier 3).
   BloomNode samples its input through uv() and only runs its updateBefore when
   the node is referenced by a material that actually renders — the same trap
   GTAO has. So the chain is three explicit passes:

     accum --(naive uv, x uAccumScale)--> mirrorRT
     mirrorRT --(BloomNode mip chain)--> (internal RTs)
     (internal) --(flipped uv copy)--> bloomRT   <- screen-correct, gate-readable

   Why the mirror: three writes RTs top-first while texture() maps v straight
   to the row index, so a naive-uv copy comes out vertically mirrored. Feeding
   BloomNode a mirrored copy makes its uv()-based output land screen-correct,
   which lets the composite sample bloomRT with the same flipped uv it uses for
   every other target. The accum scale has to happen in the copy anyway, since
   BloomNode needs a texture node and `texture(x).mul(k)` is not one. */
import { Fn, vec2, vec3, vec4, float, uniform, texture, varyingProperty, positionGeometry } from 'three/tsl';
import {
  RenderTarget, NodeMaterial, Scene, Mesh, BufferGeometry, BufferAttribute,
  OrthographicCamera, HalfFloatType, NoBlending
} from 'three/webgpu';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';

function fullscreenTriangleUv(flipY) {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  g.setAttribute('uv', new BufferAttribute(
    flipY ? new Float32Array([0, 1, 2, 1, 0, -1]) : new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  return g;
}

function quadMaterial(vertexNode, colorNode) {
  const m = new NodeMaterial();
  m.vertexNode = vertexNode;
  m.colorNode = colorNode;
  m.depthTest = false;
  m.depthWrite = false;
  m.transparent = true;
  m.blending = NoBlending;
  return m;
}

export function createBloom(renderer, accumTarget) {
  const ortho = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const mirrorGeo = fullscreenTriangleUv(false);   // naive uv -> mirrored copy
  const outGeo = fullscreenTriangleUv(true);       // flipped uv -> screen-correct
  const mirrorRT = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  const bloomRT = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  const uScale = uniform(1);

  const vNaive = varyingProperty('vec2', 'vBloomNaive');
  const mirrorMat = quadMaterial(
    Fn(() => {
      vNaive.assign(vec2(positionGeometry.x.mul(0.5).add(0.5), positionGeometry.y.mul(0.5).add(0.5)));
      return vec4(positionGeometry, 1);
    })(),
    /* accumTarget is the pipeline's accumulation RT: its object identity never
       changes (setSize mutates in place), so binding it once is safe. */
    Fn(() => texture(accumTarget.texture, vNaive).mul(uScale))()
  );
  const mirrorScene = new Scene();
  const mirrorMesh = new Mesh(mirrorGeo, mirrorMat);
  mirrorMesh.frustumCulled = false;
  mirrorScene.add(mirrorMesh);

  const node = bloom(texture(mirrorRT.texture), 1, 0.3, 0.5);
  const outMat = quadMaterial(
    Fn(() => vec4(positionGeometry, 1))(),
    Fn(() => {
      const b = node.toVar('bloomOut');
      return vec4(b.rgb, float(1));
    })()
  );
  const outScene = new Scene();
  const outMesh = new Mesh(outGeo, outMat);
  outMesh.frustumCulled = false;
  outScene.add(outMesh);

  const state = {
    renderer, node, mirrorRT, bloomRT,
    /* Bloom strength/radius/threshold are uniforms, so a tier switch or a
       per-frame scale change never recompiles. */
    setParams({ strength, radius, threshold }) {
      if (strength !== undefined) node.strength.value = strength;
      if (radius !== undefined) node.radius.value = radius;
      if (threshold !== undefined) node.threshold.value = threshold;
    },
    setSize(w, h) {
      if (mirrorRT.width !== w || mirrorRT.height !== h) {
        mirrorRT.setSize(w, h);
        bloomRT.setSize(w, h);
      }
    },
    /* One refresh. `scale` is the pipeline's 1/k accumulation factor: every
       sample of accum must go through it (C1). */
    render(scale) {
      uScale.value = scale;
      state.setSize(accumTarget.width, accumTarget.height);
      renderer.setRenderTarget(mirrorRT);
      renderer.clear();
      renderer.render(mirrorScene, ortho);
      renderer.setRenderTarget(bloomRT);
      renderer.clear();
      renderer.render(outScene, ortho);
      return bloomRT;
    },
    dispose() {
      mirrorMat.dispose();
      outMat.dispose();
      try { node.dispose(); } catch (e) { /* optional */ }
      mirrorRT.dispose();
      bloomRT.dispose();
      mirrorGeo.dispose();
      outGeo.dispose();
    }
  };
  return state;
}
