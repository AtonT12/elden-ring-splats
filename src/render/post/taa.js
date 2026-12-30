/* taa.js — M4.1 temporal AA resolve (TRAANode / TAAUNode).
   Chain (after composite, before final):
     compositeRT --(TRAANode/TAAUNode resolve)--> outRT --(final)--> finalRT

   Pieces pinned by the M4.0 probe:
     1. Depth must be a REAL DepthTexture -> a write-depth quad copies the
        G-buffer window depth into a DepthTexture attachment. The quad clears
        to 1.0 first and uses LessEqualDepth (WebGPU forbids `always` with
        depthWrite). The half-res G-buffer depth is upsampled with integer
        texel .load() (nearest), never bilinear, so silhouettes do not invent
        intermediate depths. The colour output mirrors the same depth so the
        gate can prove depthNode actually wrote (depth-texture-valid).
     2. Beauty must be an RTT node: TRAANode.updateBefore reads
        beautyNode.isRTTNode ? beautyNode.renderTarget : passNode... We use
        the probe-verified B scheme: a plain texture(compositeRT.texture)
        node stamped isRTTNode + renderTarget = compositeRT (bit-identical
        to the rtt() mirror copy in the probe, one copy cheaper).
     3. Manual jitter only: there is no RenderPipeline here, so TRAANode's
        automatic OnBefore/AfterRenderPipeline hooks never fire; the
        pipeline drives setViewOffset/clearViewOffset itself. The node must
        be built (setup assigns _velocityNode) before setViewOffset may be
        called on TRAA, so the first frame after ensure/reset runs
        unjittered and beginJitter() no-ops until the copy quad has built it.
     4. TRAANode is FRAME-typed: updateBefore runs once per NodeFrame
        frameId. The app loop advances frameId via three's internal RAF;
        synchronous multi-frame drivers must tick NodeFrame between draws
        (see tests/visual/taa.mjs). Production code must NOT tick it here.
     5. The copy into outRT uses flipped-uv geometry (the same orientation
        as the bloom/GTAO copies): TRAANode's internal resolve RT is
        screen-correct top-first, and the flipped sampling keeps it so. */
import {
  Fn, vec2, vec4, float, texture, varyingProperty, positionGeometry, ivec2, uniform
} from 'three/tsl';
import {
  RenderTarget, NodeMaterial, Scene, Mesh, BufferGeometry, BufferAttribute,
  OrthographicCamera, HalfFloatType, NoBlending, DepthTexture, LessEqualDepth,
  Matrix4, Vector2
} from 'three/webgpu';
import TRAANode from 'three/addons/tsl/display/TRAANode.js';
import TAAUNode from 'three/addons/tsl/display/TAAUNode.js';

function fullscreenTriangle() {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  return g;
}

function fullscreenTriangleUv(flipY) {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  g.setAttribute('uv', new BufferAttribute(
    flipY ? new Float32Array([0, 1, 2, 1, 0, -1]) : new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  return g;
}

export function createTAA(renderer, { camera, compositeRT, gbDepthRT, velRT, W = 1, H = 1 }) {
  const ortho = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const w0 = Math.max(1, W | 0), h0 = Math.max(1, H | 0);

  /* Mutable references: the facade re-ensures this object every frame with
     the current camera / RTs (the G-buffer RT is rebuilt on cloud upload,
     the camera instance may change between drivers). */
  let refCamera = camera || null;
  let refComposite = compositeRT || null;
  let refGbDepth = gbDepthRT || null;
  let refVel = velRT || null;

  const depthRT = new RenderTarget(w0, h0, {
    type: HalfFloatType, depthBuffer: true, depthTexture: new DepthTexture(w0, h0)
  });
  const outRT = new RenderTarget(w0, h0, { type: HalfFloatType, depthBuffer: false });

  /* Half-res G-buffer size as a uniform: the depth-quad node graph is built
     once, but the RT it samples starts 1x1 and is resized by gbuffer.render,
     so the texel size must be read per frame, not baked at build time. */
  const uHalfSize = uniform(new Vector2(1, 1));

  const geo = fullscreenTriangle();
  const copyGeo = fullscreenTriangleUv(true); // flipped uv: see header (5)

  /* ---- 1) write-depth quad ---- */
  const vDepthUv = varyingProperty('vec2', 'vTaaDepthUv');
  const depthVert = Fn(() => {
    vDepthUv.assign(vec2(positionGeometry.x.mul(0.5).add(0.5), float(0.5).sub(positionGeometry.y.mul(0.5))));
    return vec4(positionGeometry, 1);
  })();
  let depthMat = null;
  const depthScene = new Scene();
  let depthMesh = null;
  function buildDepthMat() {
    if (depthMat) depthMat.dispose();
    depthMat = new NodeMaterial();
    depthMat.vertexNode = depthVert;
    depthMat.depthTest = true;
    depthMat.depthWrite = true;
    depthMat.depthFunc = LessEqualDepth; // WebGPU: depthWrite forbids `always`
    depthMat.transparent = true;
    depthMat.blending = NoBlending;
    depthMat.colorNode = Fn(() => vec4(texture(refGbDepth.texture, vDepthUv).r, 0, 0, 1))();
    depthMat.depthNode = Fn(() => {
      const t = vDepthUv.mul(uHalfSize);
      return texture(refGbDepth.texture).load(ivec2(t)).r; // nearest texel
    })();
    if (depthMesh) { depthScene.remove(depthMesh); depthMesh.material = depthMat; }
    else {
      depthMesh = new Mesh(geo, depthMat);
      depthMesh.frustumCulled = false;
      depthScene.add(depthMesh);
    }
  }
  if (refGbDepth) buildDepthMat();

  /* ---- 2) TRAA/TAAU node + copy quad ---- */
  const copyScene = new Scene();
  let copyMesh = null;
  let copyMat = null;
  let node = null;
  let beautyNode = null;
  let mode = null;
  let built = false;
  let jitterActive = false;
  let copyUid = 0;
  const _size = new Vector2();

  function buildNode(nextMode) {
    if (node) { try { node.dispose(); } catch (e) { /* optional */ } node = null; }
    if (copyMat) { copyMat.dispose(); copyMat = null; }
    mode = nextMode;
    if (!nextMode || !refComposite || !refVel || !refGbDepth || !refCamera) return null;
    /* B scheme (probe-verified, saves the rtt() mirror pass). */
    beautyNode = texture(refComposite.texture);
    beautyNode.isRTTNode = true;
    beautyNode.renderTarget = refComposite;
    const depthNode = texture(depthRT.depthTexture);
    const velocityNode = texture(refVel.texture);
    node = mode === 'taau'
      ? new TAAUNode(beautyNode, depthNode, velocityNode, refCamera)
      : new TRAANode(beautyNode, depthNode, velocityNode, refCamera);
    copyMat = new NodeMaterial();
    copyMat.vertexNode = Fn(() => vec4(positionGeometry, 1))();
    /* Referencing the node itself is what makes its FRAME updateBefore run
       (same trap as GTAO/Bloom); the copy lands screen-correct in outRT. */
    copyMat.colorNode = Fn(() => {
      const c = node.toVar('taaCopy' + (++copyUid));
      return vec4(c.rgb, float(1));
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
    built = false;
    jitterActive = false;
    return node;
  }

  const state = {
    renderer,
    targets: { depth: depthRT, out: outRT },
    /* Previous frame's unjittered proj*view, maintained by the facade each
       draw; the pipeline forwards it to the velocity pass. */
    prevViewProj: new Matrix4(),
    get node() { return node; },
    get depthMat() { return depthMat; },
    get mode() { return mode; },
    get built() { return built; },
    get camera() { return refCamera; },
    /* (Re)build the resolve node when the mode or any input identity
       changed. Safe to call every frame. */
    ensure(nextMode, refs) {
      let refsChanged = false;
      if (refs) {
        if (refs.camera && refs.camera !== refCamera) { refCamera = refs.camera; refsChanged = true; }
        if (refs.compositeRT && refs.compositeRT !== refComposite) { refComposite = refs.compositeRT; refsChanged = true; }
        if (refs.gbDepthRT && refs.gbDepthRT !== refGbDepth) { refGbDepth = refs.gbDepthRT; refsChanged = true; buildDepthMat(); }
        if (refs.velRT && refs.velRT !== refVel) { refVel = refs.velRT; refsChanged = true; }
      }
      const want = nextMode === 'taau' ? 'taau' : 'traa';
      if (node && mode === want && !refsChanged) return node;
      if (!refComposite || !refVel || !refGbDepth || !refCamera) return null;
      return buildNode(want);
    },
    updateRefs(refs) { return state.ensure(mode || 'traa', refs); },
    /* Manual jitter bracket (TRAA/TAAU setViewOffset on the shared camera).
       No-ops until the node has been built by a render (header note 3):
       the first frame after ensure/reset is simply unjittered. */
    beginJitter(inW, inH) {
      if (!node || jitterActive) return;
      try {
        if (mode !== 'taau' && !node._velocityNode) return;
        node.setViewOffset(Math.max(1, inW | 0), Math.max(1, inH | 0));
        jitterActive = true;
      } catch (e) { jitterActive = false; }
    },
    endJitter() {
      if (!node || !jitterActive) return;
      jitterActive = false;
      try { node.clearViewOffset(); } catch (e) { /* unbuilt guard above */ }
    },
    /* Write current depth, then resolve beauty -> outRT. Referencing `node`
       in the copy material triggers its once-per-frame updateBefore. */
    render() {
      if (!node || !refComposite || !refGbDepth || !refVel) return null;
      const iw = Math.max(1, refComposite.width), ih = Math.max(1, refComposite.height);
      if (depthRT.width !== iw || depthRT.height !== ih) depthRT.setSize(iw, ih);
      uHalfSize.value.set(Math.max(1, refGbDepth.width), Math.max(1, refGbDepth.height));
      let ow = iw, oh = ih;
      if (mode === 'taau') {
        renderer.getDrawingBufferSize(_size);
        ow = Math.max(1, Math.round(_size.x)); oh = Math.max(1, Math.round(_size.y));
      }
      if (outRT.width !== ow || outRT.height !== oh) outRT.setSize(ow, oh);
      renderer.setRenderTarget(depthRT);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.render(depthScene, ortho);
      renderer.setRenderTarget(outRT);
      renderer.clear();
      renderer.render(copyScene, ortho);
      built = true;
      return outRT;
    },
    /* History invalidated (jump / resize / quality / upload): rebuild the
       node so its history RTs reseed from the next beauty frame. */
    reset() {
      if (!mode) return;
      const m = mode;
      jitterActive = false;
      buildNode(m);
    },
    setSize(w, h, ow, oh) {
      const dw = Math.max(1, w | 0), dh = Math.max(1, h | 0);
      if (depthRT.width !== dw || depthRT.height !== dh) depthRT.setSize(dw, dh);
      const outW = Math.max(1, (ow === undefined ? dw : ow) | 0);
      const outH = Math.max(1, (oh === undefined ? dh : oh) | 0);
      if (outRT.width !== outW || outRT.height !== outH) outRT.setSize(outW, outH);
    },
    dispose() {
      if (node) { try { node.dispose(); } catch (e) { /* optional */ } node = null; }
      if (copyMat) copyMat.dispose();
      if (depthMat) depthMat.dispose();
      depthRT.dispose();
      outRT.dispose();
      geo.dispose();
      copyGeo.dispose();
    }
  };
  return state;
}
