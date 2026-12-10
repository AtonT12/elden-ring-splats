/* dof.js — M4.5 screen-space depth of field, surface only.
   Chain (after composite / TAA resolve, before final):
     srcRT --(DepthOfFieldNode)--> blurred --(mix)--> outRT --(final)--> finalRT
   srcRT is compositeRT on plain motion frames, the TAA resolve RT when TAA
   ran (the pipeline hands us whichever texture final would have sampled).

   Why surface-only: DepthOfFieldNode blurs by a view-Z CoC field, which is
   only defined where the G-buffer has geometry. Volume-class splats (foliage,
   fog sprites) and sky have no G-buffer entry, so blurring the whole frame
   would smear them by the nearest surface's CoC. Instead the copy quad mixes
     c = mix(orig, dof(orig), surfaceMask * uStrength)
   with surfaceMask taken from the G-buffer normal resolve alpha (1 where a
   surface normal resolved, 0 elsewhere), so volume/sky pixels keep the
   original colour bit-for-bit where the mask is exactly 0. The per-splat
   vertex DOF (u.uDof in splatNodes) is untouched and stacks underneath this:
   it already blurred the splats themselves before accumulation.

   Orientation, same discipline as the SMAA/TAA copy passes:
     - DOF's internal passes sample through uv() from three's QuadMesh
       (v = 0 at the top of the frame = row 0 of the RT), so the colour and
       the view-Z inputs are plain texture() nodes with NO uv node: their
       internal QuadMesh renders evaluate them screen-correctly. In
       particular the viewZ node must not reference this pass's own flipped
       varying — the CoC material never runs our vertex shader, so that
       varying would be unassigned garbage inside the CoC pass.
     - the copy quad uses flipped-uv geometry, and samples the original /
       normal mask with the same flipped uv (positionGeometry-derived), so
       outRT stays screen-correct like every other pipeline target.
   DepthOfFieldNode is FRAME-typed (internal RTs + updateBefore): referencing
   the node in the copy material's colour node is what makes updateBefore run,
   exactly as with GTAO/Bloom/TAA/SMAA. Its updateBefore sizes the internal
   RTs from textureNode.value.image, which a RenderTarget texture carries.
   viewZ comes from the G-buffer window depth by
   perspectiveDepthToViewZ (near*far / ((far-near)*d - far), negative forward);
   invalid/sky depth resolves to 1.0 in the G-buffer (-> -far, max far CoC),
   but those pixels have mask 0 so the mix never shows the blur there. */
import {
  Fn, vec2, vec4, float, texture, varyingProperty, positionGeometry,
  uniform, perspectiveDepthToViewZ, mix, clamp
} from 'three/tsl';
import {
  RenderTarget, NodeMaterial, Scene, Mesh, BufferGeometry, BufferAttribute,
  OrthographicCamera, HalfFloatType, NoBlending
} from 'three/webgpu';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';

function fullscreenTriangleUv(flipY) {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  g.setAttribute('uv', new BufferAttribute(
    flipY ? new Float32Array([0, 1, 2, 1, 0, -1]) : new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  return g;
}

export function createDof(renderer) {
  const ortho = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const copyGeo = fullscreenTriangleUv(true); // flipped uv: see header note
  const outRT = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });

  /* Live uniforms, shared across rebuilds so a parameter change (focus /
     strength / ...) never recompiles the DOF graph — only an input-texture
     identity change (composite vs TAA-out source, new G-buffer) rebuilds. */
  const uFocus = uniform(40);
  const uFocalLength = uniform(12);
  const uBokehScale = uniform(8);
  const uStrength = uniform(1);
  const uNear = uniform(0.4);
  const uFar = uniform(220);
  const u = { uFocus, uFocalLength, uBokehScale, uStrength, uNear, uFar };

  const vFlip = varyingProperty('vec2', 'vDofUv');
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
  let copyUid = 0;

  function build(srcTex, depthTex, normalTex) {
    if (node) { try { node.dispose(); } catch (e) { /* optional */ } node = null; }
    if (copyMat) { copyMat.dispose(); copyMat = null; }
    refSrc = srcTex; refDepth = depthTex; refNormal = normalTex;
    /* No uv node on either input texture: DOF's internal passes evaluate
       them through QuadMesh uv() (see header). viewZ is negative-forward,
       which is what DepthOfFieldNode's CoC (signedDist = -viewZ - focus)
       expects. */
    const viewZ = perspectiveDepthToViewZ(texture(depthTex).r, uNear, uFar);
    node = dof(texture(srcTex), viewZ, uFocus, uFocalLength, uBokehScale);
    const uid = ++copyUid;
    copyMat = new NodeMaterial();
    copyMat.vertexNode = vert;
    /* Referencing the node itself is what makes its FRAME updateBefore run
       (same trap as GTAO/Bloom/TAA/SMAA); setup() yields its composite
       texture node, sampled through this quad's flipped uv(). */
    copyMat.colorNode = Fn(() => {
      const blurred = node.toVar('dofBlur' + uid);
      const orig = texture(srcTex, vFlip).toVar('dofOrig' + uid);
      const mask = texture(normalTex, vFlip).a.toVar('dofMask' + uid);
      const f = clamp(mask.mul(uStrength), 0.0, 1.0).toVar('dofF' + uid);
      const c = mix(orig.rgb, blurred.rgb, f);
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
    /* Resolve DOF for one frame into outRT (sized w x h by the caller,
       normally the final source size). Any missing input returns null and
       the caller keeps its previous source texture unchanged. */
    render(args) {
      if (!args || !args.srcTex || !args.gbDepthTex || !args.gbNormalTex) return null;
      const focus = finite(args.focus);
      if (focus !== null) uFocus.value = focus;
      const focal = finite(args.focalLength);
      if (focal !== null) uFocalLength.value = focal;
      const bokeh = finite(args.bokehScale);
      if (bokeh !== null) uBokehScale.value = bokeh;
      const strength = finite(args.strength);
      if (strength !== null) uStrength.value = Math.min(1, Math.max(0, strength));
      const near = finite(args.near);
      if (near !== null) uNear.value = near;
      const far = finite(args.far);
      if (far !== null) uFar.value = far;
      if (args.srcTex !== refSrc || args.gbDepthTex !== refDepth || args.gbNormalTex !== refNormal) {
        build(args.srcTex, args.gbDepthTex, args.gbNormalTex);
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
