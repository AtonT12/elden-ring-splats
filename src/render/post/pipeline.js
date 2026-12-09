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
import { createFog } from '../volume/fog.js';
import { createBloom } from './bloom.js';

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
  /* M3.3 / M3.4 screen-space passes. Both are always constructed (the RTs are
     tiny); the facade decides per frame whether they run. */
  const fogPass = createFog(renderer, { skyU, scale: 0.5 });
  const bloomPass = createBloom(renderer, targets.accum);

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

  /* composite quad over the accumulated splats. The AO / fog / bloom textures
     are optional and may appear and disappear with the cloud or the tier, so
     the material is rebuilt when any of them changes. */
  const vNdc = varyingProperty('vec2', 'vPipeNdc');
  const screen = { ao: null, fog: null, bloom: null };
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
      return compositeColorNode(compU, skyU, targets.accum.texture, uv, ray,
        screen.ao, screen.fog, screen.bloom);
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
    fogPass, bloomPass,
    accum: createAccumState(),
    /* Dev/testing handles: the fullscreen pass scenes (blending forensics). */
    scenes: { add: addScene, comp: compScene, final: finalScene },
    get materials() { return { add: addMat, comp: compMat, final: finalMat }; },
    /* Swap the optional screen-space textures (M3 AO / fog / bloom). Rebuilds
       the composite material only when one of the texture objects actually
       changes; RT resizes keep the texture identity, so resize never
       recompiles. */
    setScreenTextures(next) {
      const ao = (next && next.ao) || null;
      const fog = (next && next.fog) || null;
      const bloom = (next && next.bloom) || null;
      if (ao === screen.ao && fog === screen.fog && bloom === screen.bloom) return;
      screen.ao = ao; screen.fog = fog; screen.bloom = bloom;
      const prev = compMat;
      compMat = makeCompMat();
      compMesh.material = compMat;
      if (prev && prev.dispose) prev.dispose();
    },
    /* kept for callers that only care about AO */
    setAO(tex) { state.setScreenTextures({ ao: tex, fog: screen.fog, bloom: screen.bloom }); },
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
      const { splatScene, cam, sorter, splatU, skyP, frame, compOpts, finalOpts, animate, time, forceSort, forceAccumReset, gbuffer, fog, bloomMip } = args;
      setSkyUniforms(skyU, skyP, frame);
      setCompositeUniforms(compU, skyP, compOpts);
      setFinalUniforms(finalU, finalOpts);
      const tw = targets.splat.width, th = targets.splat.height;
      compU.uRes.value.set(tw, th);
      finalU.uRes.value.set(tw, th);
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
      /* M3.3 volumetric sun in-scatter. Needs the G-buffer depth to stop the
         march at the surface; without it the march runs to uFogMaxDist. */
      const drawFog = (k) => {
        if (!fog || !fog.volume) { fogPass.configure({ volume: null, depth: null, steps: 0 }); return; }
        fogPass.configure({ volume: fog.volume, depth: fog.depth || null, steps: fog.steps || 20 });
        const fu = fogPass.u;
        fu.uFogCamPos.value.copy(cam.position);
        fu.uFogSunDir.value.set(skyP.sunDir[0], skyP.sunDir[1], skyP.sunDir[2]);
        fu.uFogCol.value.set(skyP.fog[0], skyP.fog[1], skyP.fog[2]);
        fu.uFogScatterCol.value.set(skyP.fogScatter[0], skyP.fogScatter[1], skyP.fogScatter[2]);
        fu.uFogNear.value = cam.near;
        fu.uFogFar.value = cam.far;
        const b = fog.bounds;
        fu.uFogVolMin.value.set(b.min[0], b.min[1], b.min[2]);
        fu.uFogVolSize.value.set(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
        fu.uFogHeightBase.value = skyP.fogHeight.base;
        fu.uFogHeightDensity.value = skyP.fogHeight.density;
        fu.uFogHeightFalloff.value = skyP.fogHeight.falloff;
        fu.uFogHeightStrength.value = skyP.fogHeight.strength;
        fu.uFogMaxDist.value = fog.maxDist || 60;
        /* golden-ratio offset per accumulation frame: the 16 static samples
           average the interleaved-gradient jitter away */
        fu.uFogJitter.value = (k * 0.61803398875) % 1;
        fogPass.render();
      };
      /* M3.4 mip-chain bloom. The mirror copy applies the same 1/k scale the
         composite uses, so the bloom input is the mean, not the 16x sum. */
      const drawBloom = (scale) => {
        if (!bloomMip) return;
        bloomPass.setParams(bloomMip);
        bloomPass.render(scale);
      };
      const useFog = !!(fog && fog.volume);
      const useBloom = !!bloomMip;
      if (animate) {
        state.reset();
        drawGBuffer();
        setJit(0, 0);
        drawSplat();
        addIntoAccum();
        compU.uAccumScale.value = 1;
        drawFog(1);
        drawBloom(1);
      } else if (state.accum.k < 16) {
        const k = state.accum.k;
        drawGBuffer();
        setJit(halton(k + 1, 2) - 0.5, halton(k + 1, 3) - 0.5);
        drawSplat();
        addIntoAccum();
        state.accum.push();
        setJit(0, 0);
        compU.uAccumScale.value = 1 / Math.max(1, state.accum.k);
        drawFog(state.accum.k);
        drawBloom(compU.uAccumScale.value);
      }
      state.setScreenTextures({
        ao: gbuffer ? gbuffer.targets.ao.texture : null,
        fog: useFog ? fogPass.rt.texture : null,
        bloom: useBloom ? bloomPass.bloomRT.texture : null
      });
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
