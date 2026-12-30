/* ssr.js — M4.6 screen-space reflections, surface + metal only.
   Chain (after composite / TAA / DOF / SSGI, before final):
     srcRT --(SSRNode)--> refl --(mix)--> outRT --(final)--> finalRT
   srcRT is whichever texture final would have sampled (composite, TAA-out,
   DOF-out, or SSGI-out); the pipeline hands us that texture.

   Metalness/roughness come from the G-buffer 'mat' resolve (M4.6 third
   attachment): matRT.r = roughness, matRT.g = metalness. The node is built
   with reflectNonMetals: false, so the SSR shader discards every
   non-metal surface (metalness <= 0) and its internal target stays black
   there; the copy quad then mixes
     c = mix(c, c + refl.rgb * uGain, surfaceMask * uStrength)
   with surfaceMask from the G-buffer normal resolve alpha, so volume/sky
   pixels keep the original colour bit-for-bit where the mask is exactly 0
   and non-metal surface pixels are unchanged because refl is exactly 0.

   Orientation, same discipline as the DOF/SSGI copy passes:
     - SSR's internal passes sample their inputs through uv() from three's
       QuadMesh, so colour/depth/normal/metal/rough are plain texture()
       nodes with NO uv node: their internal QuadMesh renders evaluate them
       screen-correctly. They must not reference this pass's flipped
       varying.
     - the copy quad uses flipped-uv geometry, and samples the original /
       normal mask with the same flipped uv (positionGeometry-derived), so
       outRT stays screen-correct like every other pipeline target. The
       reflection pass-texture node (getTextureNode(), the roughness-blurred
       mip chain) samples through uv(), which the flipped geometry makes
       screen-correct, exactly as with DOF's node output.
   SSRNode is FRAME-typed (internal RTs + updateBefore): referencing its
   texture node in the copy material is what makes updateBefore run (the
   pass node's builder registration follows the passTexture child), exactly
   as with GTAO/Bloom/TAA/SMAA/DOF/SSGI.

   Depth input: the G-buffer window depth colour RT, consumed via
   projectionDepth + getViewPosition — the same convention GTAO/SSGI use.

   maxDistance is raised from the node default (1) to 30: the default is
   tuned for the metre-scale example scenes' near-plane reflections, while
   this scene's surfaces sit tens of metres apart, so the default would
   stop almost every ray before it could hit. quality stays at the node
   default (0.5: step count scales with ray length). uStrength/uGain are
   live uniforms, so a strength change never recompiles the graph — only
   an input-texture or camera identity change rebuilds the node. */
import {
  Fn, vec2, vec4, float, texture, varyingProperty, positionGeometry,
  uniform, mix, clamp
} from 'three/tsl';
import {
  RenderTarget, NodeMaterial, Scene, Mesh, BufferGeometry, BufferAttribute,
  OrthographicCamera, HalfFloatType, NoBlending
} from 'three/webgpu';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';

function fullscreenTriangleUv(flipY) {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  g.setAttribute('uv', new BufferAttribute(
    flipY ? new Float32Array([0, 1, 2, 1, 0, -1]) : new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  return g;
}

export function createSsr(renderer) {
  const ortho = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const copyGeo = fullscreenTriangleUv(true); // flipped uv: see header note
  const outRT = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });

  /* The SSR output already carries metalness weighting, distance/Fresnel
     attenuation and the node's own intensity uniform, so uGain defaults
     to 1 and uStrength (opts.ssrStrength) is the surface-masked mix. */
  const uStrength = uniform(1);
  const uGain = uniform(1);
  const u = { uStrength, uGain };

  const vFlip = varyingProperty('vec2', 'vSsrUv');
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
  let refMat = null;
  let refCamera = null;
  let copyUid = 0;

  function build(srcTex, depthTex, normalTex, matTex, camera) {
    if (node) { try { node.dispose(); } catch (e) { /* optional */ } node = null; }
    if (copyMat) { copyMat.dispose(); copyMat = null; }
    refSrc = srcTex; refDepth = depthTex; refNormal = normalTex; refMat = matTex; refCamera = camera;
    /* No uv node on any input texture (see header). Metalness = matRT.g,
       roughness = matRT.r (the M4.6 resolve layout). */
    const matNode = texture(matTex);
    node = ssr(texture(srcTex), texture(depthTex), texture(normalTex), {
      camera,
      metalnessNode: matNode.g,
      roughnessNode: matNode.r,
      reflectNonMetals: false
    });
    node.maxDistance.value = 30;
    const uid = ++copyUid;
    copyMat = new NodeMaterial();
    copyMat.vertexNode = vert;
    /* Referencing the reflection pass-texture node is what makes
       SSRNode's FRAME updateBefore run (same trap as the other passes). */
    copyMat.colorNode = Fn(() => {
      const refl = node.getTextureNode().toVar('ssrRefl' + uid);
      const orig = texture(srcTex, vFlip).toVar('ssrOrig' + uid);
      const mask = texture(normalTex, vFlip).a.toVar('ssrMask' + uid);
      const f = clamp(mask.mul(uStrength), 0.0, 1.0).toVar('ssrF' + uid);
      const c = mix(orig.rgb, orig.rgb.add(refl.rgb.mul(uGain)), f);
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
    /* Resolve SSR for one frame into outRT (sized w x h by the caller,
       normally the final source size). Any missing input returns null and
       the caller keeps its previous source texture unchanged. */
    render(args) {
      if (!args || !args.srcTex || !args.gbDepthTex || !args.gbNormalTex || !args.gbMatTex || !args.camera) return null;
      const strength = finite(args.strength);
      if (strength !== null) uStrength.value = Math.min(1, Math.max(0, strength));
      const gain = finite(args.gain);
      if (gain !== null) uGain.value = Math.max(0, gain);
      if (args.srcTex !== refSrc || args.gbDepthTex !== refDepth ||
          args.gbNormalTex !== refNormal || args.gbMatTex !== refMat ||
          args.camera !== refCamera) {
        build(args.srcTex, args.gbDepthTex, args.gbNormalTex, args.gbMatTex, args.camera);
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
