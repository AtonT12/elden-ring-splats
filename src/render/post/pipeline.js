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
import { createFinalUniforms, setFinalUniforms, finalColorNode, createAaNode, createSmaaPass } from './final.js';
import { halton, createAccumState } from './accum.js';
import { createFog } from '../volume/fog.js';
import { createBloom } from './bloom.js';
import { createDof } from './dof.js';
import { createSsgi } from './ssgi.js';
import { createSsr } from './ssr.js';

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

  /* final quad: AA + grain + vignette. Its source texture switches between
     compositeRT (normal path) and the TAA resolve RT (M4.1, motion frames
     only); rebuilt only when the texture object actually changes. M4.3: the
     graph also depends on the selected spatial-AA mode (tap graph vs fxaa
     node inline vs smaa copy texture), so it is rebuilt when either the
     source texture or the effective mode changes. The SMAA pass is created
     lazily on first use (its 3 internal RTs + area/search images should not
     cost anything on tap/TAA frames) and only renders on smaa frames. */
  const vFin = varyingProperty('vec2', 'vPipeFin');
  let finalTex = targets.composite.texture;
  let finalMode = 'tap';
  let smaaPass = null;
  const ensureSmaaPass = () => {
    if (!smaaPass) smaaPass = createSmaaPass(renderer);
    return smaaPass;
  };
  /* M4.5 screen-space DOF (surface only): lazily created like the SMAA pass
     (DOF's 6 internal RTs + blur graphs should cost nothing on tap/TAA-only
     frames) and only rendered on motion frames the facade enabled. */
  let dofPass = null;
  let dofActive = false;
  const ensureDofPass = () => {
    if (!dofPass) dofPass = createDof(renderer);
    return dofPass;
  };
  /* M4.6 SSGI / SSR (surface/metal only): lazily created like the DOF pass
     (SSGI's MRT internal RT + SSR's blur mips should cost nothing on
     non-q4 frames) and only rendered on motion frames the facade enabled. */
  let ssgiPass = null;
  let ssgiActive = false;
  const ensureSsgiPass = () => {
    if (!ssgiPass) ssgiPass = createSsgi(renderer);
    return ssgiPass;
  };
  let ssrPass = null;
  let ssrActive = false;
  const ensureSsrPass = () => {
    if (!ssrPass) ssrPass = createSsr(renderer);
    return ssrPass;
  };
  const makeFinalMat = (tex, mode) => {
    const aaNode = createAaNode(mode, tex, vFin, smaaPass ? smaaPass.targets.out.texture : null);
    return quadMaterial(
      Fn(() => {
        vFin.assign(vec2(positionGeometry.x.mul(0.5).add(0.5), float(0.5).sub(positionGeometry.y.mul(0.5))));
        return vec4(positionGeometry, 1);
      })(),
      Fn(() => finalColorNode(finalU, tex, vFin, aaNode))()
    );
  };
  let finalMat = makeFinalMat(finalTex, finalMode);
  const finalScene = new Scene();
  const finalMesh = new Mesh(geo, finalMat);
  finalMesh.frustumCulled = false;
  finalScene.add(finalMesh);
  const setFinalSource = (tex, mode) => {
    const nextMode = mode || 'tap';
    if (!tex) return;
    if (tex === finalTex && nextMode === finalMode) return;
    finalTex = tex;
    finalMode = nextMode;
    const prev = finalMat;
    finalMat = makeFinalMat(tex, nextMode);
    finalMesh.material = finalMat;
    if (prev && prev.dispose) prev.dispose();
  };

  const state = {
    renderer, W, H,
    targets, skyU, compU, finalU,
    fogPass, bloomPass,
    accum: createAccumState(),
    /* Dev/testing handles: the fullscreen pass scenes (blending forensics). */
    scenes: { add: addScene, comp: compScene, final: finalScene },
    get materials() { return { add: addMat, comp: compMat, final: finalMat }; },
    /* M4.3 dev handles: the effective spatial-AA graph mode of the current
       final material ('tap' | 'fxaa' | 'smaa' — 'tap' whenever AA is off,
       TAA is resolving, or a debug/pixel-art frame bypasses AA) and the
       lazily created SMAA pass (null until first smaa frame). */
    get aaMode() { return finalMode; },
    get smaaPass() { return smaaPass; },
    /* M4.5 dev handles: the lazily created DOF pass (null until the first
       DOF frame) and whether the most recent render actually ran it
       (false on static frames, viewMode > 0, and dof2-off frames). */
    get dofPass() { return dofPass; },
    get dofActive() { return dofActive; },
    /* M4.6 dev handles: the lazily created SSGI/SSR passes (null until the
       first enabled frame) and whether the most recent render actually ran
       them (false on static frames, viewMode > 0, and ssgi/ssr-off frames). */
    get ssgiPass() { return ssgiPass; },
    get ssgiActive() { return ssgiActive; },
    get ssrPass() { return ssrPass; },
    get ssrActive() { return ssrActive; },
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
      const { splatScene, cam, sorter, splatU, skyP, frame, compOpts, finalOpts, animate, time, forceSort, forceAccumReset, gbuffer, fog, bloomMip, taa, velocity, dof: dofCfg, ssgi: ssgiCfg, ssr: ssrCfg, meshScene } = args;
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
        /* Hybrid mesh+splat: opaque world mesh first (writes depth), then the
           transparent splats depth-test against it. Absent/null meshScene
           leaves the splat-only path bit-identical. */
        if (meshScene) renderer.render(meshScene, cam);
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
        /* M4.1 motion frame: jitter comes from the camera view offset (the
           facade passes `taa` only for motion frames with viewMode 0);
           uJit stays 0 so the two jitters never stack. */
        if (taa) taa.beginJitter(tw, th); else setJit(0, 0);
        drawGBuffer();
        setJit(0, 0);
        drawSplat();
        addIntoAccum();
        compU.uAccumScale.value = 1;
        if (taa) taa.endJitter();
        /* Velocity renders with the restored (unjittered) camera; the
           previous-frame uniforms were set by the facade before this call. */
        if (velocity) velocity.render(cam, { prevViewProj: taa ? taa.prevViewProj : null, inW: tw, inH: th });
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
      /* M4.1: TAA resolve between composite and final, motion frames with
         viewMode 0 only. viewMode > 0 (incl. cover) and static frames keep
         the exact pre-M4 chain (final samples compositeRT directly). */
      const viewModeNow = (compOpts && compOpts.viewMode) || 0;
      /* uRes follows the SOURCE texel grid (M4.2 canvas/internal decoupling):
         TAAU's taa-out is canvas-sized while finalRT stays internal, TRAA's
         is internal-sized, and the static/scaled path samples compositeRT
         (internal). Grain/pixel-art texel scale therefore matches the
         texture the final pass actually samples in every branch. */
      let srcTex = targets.composite.texture;
      let srcW = tw, srcH = th;
      const useTaaRender = !!(taa && animate && viewModeNow === 0);
      if (useTaaRender) {
        taa.render();
        srcTex = taa.targets.out.texture;
        srcW = taa.targets.out.width;
        srcH = taa.targets.out.height;
      }
      /* M4.5: screen-space DOF after composite/TAA resolve, before final,
         motion frames with viewMode 0 only (the plan's bypass rule):
         static frames keep the exact pre-M4 chain, and viewMode > 0 (incl.
         cover) never reaches the pass, so cover stays bit-identical. The
         pass mixes its blur back by the G-buffer surface mask, so the
         texture handed to final here is already surface-only blurred. */
      dofActive = false;
      if (dofCfg && animate && viewModeNow === 0) {
        const dofOut = ensureDofPass().render({
          srcTex, gbDepthTex: dofCfg.depthTex, gbNormalTex: dofCfg.normalTex,
          w: srcW, h: srcH,
          focus: dofCfg.focus, focalLength: dofCfg.focalLength,
          bokehScale: dofCfg.bokehScale, strength: dofCfg.strength,
          near: dofCfg.near, far: dofCfg.far
        });
        if (dofOut) {
          srcTex = dofOut.texture;
          srcW = dofOut.width;
          srcH = dofOut.height;
          dofActive = true;
        }
      }
      /* M4.6: SSGI then SSR after composite/TAA/DOF resolve, before final,
         motion frames with viewMode 0 only (the plan's bypass rule):
         static frames keep the exact pre-M4 chain, and viewMode > 0 (incl.
         cover) never reaches either pass, so cover stays bit-identical.
         Each pass mixes its additive term back by the G-buffer surface
         mask, so the texture handed to the next stage is already
         surface-only adjusted. SSR additionally needs the mat resolve
         (roughness/metalness) from the third G-buffer attachment. */
      ssgiActive = false;
      if (ssgiCfg && animate && viewModeNow === 0) {
        const ssgiOut = ensureSsgiPass().render({
          srcTex, gbDepthTex: ssgiCfg.depthTex, gbNormalTex: ssgiCfg.normalTex,
          camera: ssgiCfg.camera || cam,
          w: srcW, h: srcH, strength: ssgiCfg.strength, gain: ssgiCfg.gain
        });
        if (ssgiOut) {
          srcTex = ssgiOut.texture;
          srcW = ssgiOut.width;
          srcH = ssgiOut.height;
          ssgiActive = true;
        }
      }
      ssrActive = false;
      if (ssrCfg && animate && viewModeNow === 0) {
        const ssrOut = ensureSsrPass().render({
          srcTex, gbDepthTex: ssrCfg.depthTex, gbNormalTex: ssrCfg.normalTex,
          gbMatTex: ssrCfg.matTex, camera: ssrCfg.camera || cam,
          w: srcW, h: srcH, strength: ssrCfg.strength, gain: ssrCfg.gain
        });
        if (ssrOut) {
          srcTex = ssrOut.texture;
          srcW = ssrOut.width;
          srcH = ssrOut.height;
          ssrActive = true;
        }
      }
      /* M4.3 spatial AA selection (the motion-frame fallback when TAA is
         off): opts.aaMode picks tap|fxaa|smaa, opts.aa === 0 forces AA off.
         TAA frames skip FXAA/SMAA entirely (aaNode = null, M4.1 tap chain
         unchanged); pixel-art and viewMode > 0 likewise keep the tap graph,
         whose shader branches already bypass AA wholesale — so all three
         modes produce identical output on those frames and the SMAA pass
         never renders (or compiles) there. */
      const aaOff = !!(finalOpts && finalOpts.aa !== undefined && !(finalOpts.aa > 0.5));
      const aaReq = (finalOpts && (finalOpts.aaMode === 'fxaa' || finalOpts.aaMode === 'smaa'))
        ? finalOpts.aaMode : 'tap';
      const pixelArtNow = !!(finalOpts && finalOpts.pixelArt > 0.5);
      let effAaMode = 'tap';
      if (!aaOff && !useTaaRender && viewModeNow === 0 && !pixelArtNow) effAaMode = aaReq;
      if (effAaMode === 'smaa') ensureSmaaPass().render(srcTex, srcW, srcH);
      setFinalSource(srcTex, effAaMode);
      finalU.uRes.value.set(srcW, srcH);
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
