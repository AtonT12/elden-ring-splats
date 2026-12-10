/* ssgi.js — M4.6 screen-space global illumination, surface only.
   Chain (after composite / TAA / DOF resolve, before SSR/final):
     srcRT --(SSGINode)--> GI --(mix)--> outRT --(final)--> finalRT
   srcRT is whichever texture final would have sampled (composite, TAA-out,
   or the DOF out texture); the pipeline hands us that texture.

   Surface-only, same discipline as dof.js: the copy quad mixes
     c = mix(c, c + gi.rgb * uGain, surfaceMask * uStrength)
   with surfaceMask from the G-buffer normal resolve alpha, so volume/sky
   pixels keep the original colour bit-for-bit where the mask is exactly 0.

   Orientation, same discipline as the DOF/SMAA/TAA copy passes:
     - SSGI's internal passes sample their inputs through uv() from three's
       QuadMesh, so beauty/depth/normal are plain texture() nodes with NO
       uv node: their internal QuadMesh renders evaluate them
       screen-correctly. In particular the depth/beauty inputs must not
       reference this pass's flipped varying.
     - the copy quad uses flipped-uv geometry, and samples the original /
       normal mask with the same flipped uv (positionGeometry-derived), so
       outRT stays screen-correct like every other pipeline target. The GI
       texture node (getGINode()) samples through uv(), which the flipped
       geometry makes screen-correct, exactly as with DOF's node output.
   SSGINode is FRAME-typed (internal RTs + updateBefore): referencing its GI
   pass-texture node in the copy material is what makes updateBefore run
   (the pass node's builder registration follows the passTexture child),
   exactly as with GTAO/Bloom/TAA/SMAA/DOF.

   Depth input: the G-buffer depth is a HalfFloat colour RT carrying window
   depth (no DepthTexture of its own). M4.0 proved SSGI's depth gather path
   runs error-free on this backend (taa-probe ssgi-gather PASS, fed a true
   DepthTexture); per the plan fallback rule SSGI is fed the colour-texture
   depth (gbDepthRT) here, while the TAA history depth stays a true
   DepthTexture inside taa.js. SSGI treats it via projectionDepth +
   getViewPosition, the same convention GTAO already consumes.

   Temporal filtering is disabled: SSGI's temporal mode expects TRAANode
   downstream, but SSGI must also work on plain motion frames (TAA off).
   With it off the slice rotation is constant per frame (deterministic,
   noisier but stable) and uStrength/uGain are live uniforms, so a strength
   change never recompiles the graph — only an input-texture or camera
   identity change rebuilds the node. */
import {
  Fn, vec2, vec4, float, texture, varyingProperty, positionGeometry,
  uniform, mix, clamp
} from 'three/tsl';
import {
  RenderTarget, NodeMaterial, Scene, Mesh, BufferGeometry, BufferAttribute,
  OrthographicCamera, HalfFloatType, NoBlending
} from 'three/webgpu';
import { ssgi } from 'three/addons/tsl/display/SSGINode.js';

function fullscreenTriangleUv(flipY) {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  g.setAttribute('uv', new BufferAttribute(
    flipY ? new Float32Array([0, 1, 2, 1, 0, -1]) : new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  return g;
}

export function createSsgi(renderer) {
  const ortho = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const copyGeo = fullscreenTriangleUv(true); // flipped uv: see header note
  const outRT = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });

  /* SSGINode's own giIntensity defaults to 10, but its accumulation weights
     (occluded-zone fraction x normal dots, averaged over slices) keep the
     raw GI term around 1% of beauty magnitude on this scene, so uGain
     defaults to 1 — measured surf-core mean addition ~0.01 at strength 1
     (tests/visual/ssgi.mjs ssgi-surface-only). uStrength is the
     surface-masked mix factor the facade drives from opts.ssgiStrength. */
  const uStrength = uniform(1);
  const uGain = uniform(1);
  const u = { uStrength, uGain };

  const vFlip = varyingProperty('vec2', 'vSsgiUv');
  const vert = Fn(() => {
    vFlip.assign(vec2(positionGeometry.x.mul(0.5).add(0.5), float(0.5).sub(positionGeometry.y.mul(0.5))));
    return vec4(positionGeometry, 1);
  })();

  const copyScene = new Scene();
  let copyMesh = null;
  let copyMat = null;
  let node = null;
  let refSrc = null;
  let refDepth = null;
  let refNormal = null;
  let refCamera = null;
  let copyUid = 0;

  function build(srcTex, depthTex, normalTex, camera) {
    if (node) { try { node.dispose(); } catch (e) { /* optional */ } node = null; }
    if (copyMat) { copyMat.dispose(); copyMat = null; }
    refSrc = srcTex; refDepth = depthTex; refNormal = normalTex; refCamera = camera;
    /* No uv node on any input texture (see header). Normal is the
       G-buffer view-space normal; its alpha is the surface mask. */
    node = ssgi(texture(srcTex), texture(depthTex), texture(normalTex), camera);
    node.useTemporalFiltering = false;
    const uid = ++copyUid;
    copyMat = new NodeMaterial();
    copyMat.vertexNode = vert;
    /* Referencing the GI pass-texture node is what makes SSGINode's FRAME
       updateBefore run (same trap as GTAO/Bloom/TAA/SMAA/DOF). */
    copyMat.colorNode = Fn(() => {
      const gi = node.getGINode().toVar('ssgiGi' + uid);
      const orig = texture(srcTex, vFlip).toVar('ssgiOrig' + uid);
      const mask = texture(normalTex, vFlip).a.toVar('ssgiMask' + uid);
      const f = clamp(mask.mul(uStrength), 0.0, 1.0).toVar('ssgiF' + uid);
      const c = mix(orig.rgb, orig.rgb.add(gi.rgb.mul(uGain)), f);
      return vec4(c, float(1));
    })();
    copyMat.depthTest = false;
    copyMat.depthWrite = false;
    copyMat.transparent = true;
    copyMat.blending = NoBlending;
    if (copyMesh) { copyMesh.material = copyMat; }
    else {
      copyMesh = new Mesh(copyGeo, copyMat);
      copyMesh.frustumCulled = false;
      copyScene.add(copyMesh);
    }
  }

  const finite = (v) => (v === undefined || v === null || !Number.isFinite(v)) ? null : v;

  return {
    renderer,
    targets: { out: outRT },
    u,
    get node() { return node; },
    /* Resolve SSGI for one frame into outRT (sized w x h by the caller,
       normally the final source size). Any missing input returns null and
       the caller keeps its previous source texture unchanged. */
    render(args) {
      if (!args || !args.srcTex || !args.gbDepthTex || !args.gbNormalTex || !args.camera) return null;
      const strength = finite(args.strength);
      if (strength !== null) uStrength.value = Math.min(1, Math.max(0, strength));
      const gain = finite(args.gain);
      if (gain !== null) uGain.value = Math.max(0, gain);
      if (args.srcTex !== refSrc || args.gbDepthTex !== refDepth ||
          args.gbNormalTex !== refNormal || args.camera !== refCamera) {
        build(args.srcTex, args.gbDepthTex, args.gbNormalTex, args.camera);
      }
      const ow = Math.max(1, args.w | 0), oh = Math.max(1, args.h | 0);
      if (outRT.width !== ow || outRT.height !== oh) outRT.setSize(ow, oh);
      renderer.setRenderTarget(outRT);
      renderer.clear();
      renderer.render(copyScene, ortho);
      return outRT;
    },
    dispose() {
      if (node) { try { node.dispose(); } catch (e) { /* optional */ } node = null; }
      if (copyMat) copyMat.dispose();
      outRT.dispose();
      copyGeo.dispose();
    }
  };
}
