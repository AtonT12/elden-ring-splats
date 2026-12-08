/* pipeline.js — assembles the beauty chain:
   splatRT --(16x Halton, static)--> accumRT --(composite)--> compositeRT
   --(final)--> finalRT --(present)--> canvas.
   The splat side (buffers/sorter/uniforms/mesh/scene) is caller-owned
   (per-cloud LRU lives in the facade); the pipeline owns the post RTs,
   quads and uniforms. Accumulation is sum-then-divide (additive ONE,ONE
   into accumRT, uAccumScale=1/16) because three exposes no blend-constant
   path for the legacy CONSTANT_ALPHA running average. */
import {
  Fn, vec2, vec4, float, varyingProperty, positionGeometry, texture
} from 'three/tsl';
import {
  WebGPURenderer, Scene, Mesh, BufferGeometry, BufferAttribute,
  OrthographicCamera, RenderTarget, NodeMaterial, HalfFloatType,
  CustomBlending, OneFactor
} from 'three/webgpu';
import { createSkyUniforms, setSkyUniforms, skyRayFromNdc } from '../sky/skyNode.js';
import { createCompositeUniforms, setCompositeUniforms, compositeColorNode } from './composite.js';
import { createFinalUniforms, setFinalUniforms, finalColorNode } from './final.js';
import { halton, createAccumState } from './accum.js';

function fullscreenTriangle() {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  return g;
}

function quadMaterial(vertexNode, fragmentNode) {
  const m = new NodeMaterial();
  m.vertexNode = vertexNode;
  m.fragmentNode = fragmentNode;
  m.depthTest = false;
  m.depthWrite = false;
  return m;
}

export function createPipeline(renderer, W, H) {
  const geo = fullscreenTriangle();
  const ortho = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const rtOpts = { type: HalfFloatType, depthBuffer: false };
  const targets = {
    splat: new RenderTarget(W, H, { type: HalfFloatType, depthBuffer: true }),
    accum: new RenderTarget(W, H, rtOpts),
    composite: new RenderTarget(W, H, rtOpts),
    final: new RenderTarget(W, H, rtOpts)
  };

  const skyU = createSkyUniforms();
  const compU = createCompositeUniforms();
  const finalU = createFinalUniforms();

  /* additive accumulation quad: dst += src (color and alpha).
     V is flipped when sampling: three writes RTs top-first (row 0 = NDC top)
     on both backends, while texture() samples v=1 from the last row, so a
     naive uv = NDC*0.5+0.5 copy comes out vertically mirrored (bit-exact
     flip, measured 0.9965). Flipping V here makes the copy an identity. */
  const vAdd = varyingProperty('vec2', 'vPipeAdd');
  const addMat = quadMaterial(
    Fn(() => {
      vAdd.assign(vec2(positionGeometry.x.mul(0.5).add(0.5), float(0.5).sub(positionGeometry.y.mul(0.5))));
      return vec4(positionGeometry, 1);
    })(),
    Fn(() => texture(targets.splat.texture, vAdd))()
  );
  addMat.transparent = true;
  addMat.blending = CustomBlending;
  addMat.blendSrc = OneFactor;
  addMat.blendDst = OneFactor;
  addMat.blendSrcAlpha = OneFactor;
  addMat.blendDstAlpha = OneFactor;
  const addScene = new Scene();
  const addMesh = new Mesh(geo, addMat);
  addMesh.frustumCulled = false;
  addScene.add(addMesh);

  /* composite quad over the accumulated splats. The AO texture is optional and
     may appear/disappear with the cloud (M3 G-buffer), so the material is
     rebuilt when it changes. */
  const vNdc = varyingProperty('vec2', 'vPipeNdc');
  let aoTex = null;
  const makeCompMat = () => quadMaterial(
    Fn(() => {
      vNdc.assign(positionGeometry.xy);
      return vec4(positionGeometry, 1);
    })(),
    Fn(() => {
      const ndc = vNdc.toVar('pipeNdc');
      /* sampling V is flipped (see add pass note); the sky ray stays NDC. */
      const uv = vec2(ndc.x.mul(0.5).add(0.5), float(0.5).sub(ndc.y.mul(0.5))).toVar('pipeUv');
      const ray = skyRayFromNdc(skyU, ndc);
      return compositeColorNode(compU, skyU, targets.accum.texture, uv, ray, aoTex);
    })()
  );
  let compMat = makeCompMat();
  const compScene = new Scene();
  const compMesh = new Mesh(geo, compMat);
  compMesh.frustumCulled = false;
  compScene.add(compMesh);

  /* final quad: AA + grain + vignette */
  const vFin = varyingProperty('vec2', 'vPipeFin');
  const finalMat = quadMaterial(
    Fn(() => {
      vFin.assign(vec2(positionGeometry.x.mul(0.5).add(0.5), float(0.5).sub(positionGeometry.y.mul(0.5))));
      return vec4(positionGeometry, 1);
    })(),
    Fn(() => finalColorNode(finalU, targets.composite.texture, vFin))()
  );
  const finalScene = new Scene();
  const finalMesh = new Mesh(geo, finalMat);
  finalMesh.frustumCulled = false;
  finalScene.add(finalMesh);

  const state = {
    renderer, W, H,
    targets, skyU, compU, finalU,
    accum: createAccumState(),
    /* Dev/testing handles: the fullscreen pass scenes (blending forensics). */
    scenes: { add: addScene, comp: compScene, final: finalScene },
    get materials() { return { add: addMat, comp: compMat, final: finalMat }; },
    /* Swap the optional screen-space AO texture (M3). Rebuilds the composite
       material only when the texture object actually changes. */
    setAO(tex) {
      if (aoTex === tex) return;
      aoTex = tex || null;
      const prev = compMat;
      compMat = makeCompMat();
      compMesh.material = compMat;
      if (prev && prev.dispose) prev.dispose();
    },
    /* Hard reset: drop accumulated light (resize / scene / camera jumps). */
    reset() {
      state.accum.reset();
      renderer.setRenderTarget(targets.accum);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
    },
    setScaledSize(w, h) {
      const dw = Math.max(1, Math.floor(w)), dh = Math.max(1, Math.floor(h));
      for (const t of Object.values(targets)) t.setSize(dw, dh);
      state.W = dw; state.H = dh;
      state.reset();
    },
    /* One frame with legacy running-average semantics: static scenes add one
       Halton-jittered sample per call until 16 are in (then the splat pass is
       skipped — the average is frozen); animated scenes render one crisp
       sample. sort() returning true (view moved) restarts accumulation. */
    async render(args) {
      const { splatScene, cam, sorter, splatU, skyP, frame, compOpts, finalOpts, animate, time, forceSort, forceAccumReset, gbuffer } = args;
      setSkyUniforms(skyU, skyP, frame);
      setCompositeUniforms(compU, skyP, compOpts);
      setFinalUniforms(finalU, finalOpts);
      const tw = targets.splat.width, th = targets.splat.height;
      compU.uRes.value.set(tw, th);
      finalU.uRes.value.set(tw, th);
      state.setAO(gbuffer ? gbuffer.targets.ao.texture : null);
      const moved = sorter.update(renderer, cam, { force: !!forceSort, now: 0, animating: !!animate, time: time || 0 });
      if (moved || forceAccumReset) state.reset();
      const setJit = (jx, jy) => {
        if (splatU && splatU.uJit) splatU.uJit.value.set(jx, jy);
      };
      const drawSplat = () => {
        renderer.setRenderTarget(targets.splat);
        renderer.clear();
        renderer.render(splatScene, cam);
      };
      const addIntoAccum = () => {
        renderer.setRenderTarget(targets.accum);
        renderer.render(addScene, ortho);
      };
      /* G-buffer + AO refresh: unjittered, and only when the beauty pass is
         actually redrawn (frozen accumulation keeps the previous AO). */
      const drawGBuffer = () => {
        if (!gbuffer) return;
        setJit(0, 0);
        gbuffer.render(cam);
      };
      if (animate) {
        state.reset();
        drawGBuffer();
        setJit(0, 0);
        drawSplat();
        addIntoAccum();
        compU.uAccumScale.value = 1;
      } else if (state.accum.k < 16) {
        const k = state.accum.k;
        drawGBuffer();
        setJit(halton(k + 1, 2) - 0.5, halton(k + 1, 3) - 0.5);
        drawSplat();
        addIntoAccum();
        state.accum.push();
        setJit(0, 0);
        compU.uAccumScale.value = 1 / Math.max(1, state.accum.k);
      }
      renderer.setRenderTarget(targets.composite);
      renderer.clear();
      renderer.render(compScene, ortho);
      renderer.setRenderTarget(targets.final);
      renderer.clear();
      renderer.render(finalScene, ortho);
      return moved;
    },
    present() {
      renderer.setRenderTarget(null);
      renderer.clear();
      renderer.render(finalScene, ortho);
    }
  };
  return state;
}
