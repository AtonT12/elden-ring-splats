/* gbuffer.js — M3.1 screen-space geometry buffer + GTAO.
   Pass chain (all explicit RTs, no RenderPipeline class):
     gRT (half res, 3 attachments, additive ONE/ONE)
        attachment 'output' = (Σ a·n_view, Σ a)
        attachment 'aux'    = (Σ a·depth_persp, Σ a)
        attachment 'mat'    = (Σ a·rough, Σ a·metal, Σ a)   (M4.6, weight in .z)
     -> resolve normalRT / depthRT / matRT (divide by Σ a; sky resolves to depth 1.0)
     -> GTAONode(depth, normal, camera) at resolutionScale = state.scale (0.5, or 1.0 on tier 4)
     -> aoRT (copy, see the orientation note)
   Only surface-class splats are drawn (the vertex node collapses every other
   quad), so the buffer is order independent and needs no sorting.

   Orientation: three writes RTs top-first (row 0 = NDC top) while texture()
   samples v=0 from row 0, so a naive uv = NDC*0.5+0.5 copy comes out
   vertically mirrored. The resolve quads use the pipeline's flipped uv, which
   leaves normalRT/depthRT screen-correct. GTAONode reads its inputs with the
   naive uv and reconstructs view positions with a matching v flip
   (getViewPosition), so it stays self-consistent — but its internal RT is
   mirrored, and the copy into aoRT therefore samples with the flipped uv
   geometry (measured on the Erdtree hero shot: the naive copy came out
   upside down). aoRT is screen-correct, so the composite samples it with the
   same flipped uv as every other target. */
import {
  Fn, vec2, vec3, vec4, float, texture, varyingProperty, positionGeometry,
  mrt, output, select, max, min, clamp,
  normalViewGeometry, positionView, cameraNear, cameraFar
} from 'three/tsl';
import {
  RenderTarget, NodeMaterial, Scene, Mesh, BufferGeometry, BufferAttribute,
  OrthographicCamera, HalfFloatType, CustomBlending, OneFactor,
  MaterialBlending, NoBlending, Vector2
} from 'three/webgpu';
import { ao } from 'three/addons/tsl/display/GTAONode.js';

/* Fullscreen triangle with a uv attribute. uv() is the naive NDC mapping by
   default; flipY gives the pipeline's "row 0 = NDC top" corrected mapping.
   GTAONode samples through uv(), so the AO copy pass picks the geometry that
   lands the buffer screen-correct (see the file header). */
function fullscreenTriangleUv(flipY = false) {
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
  /* transparent + NoBlending: three forces alpha to 1 on opaque materials
     (NodeBuilder.isOpaque), which would erase the validity flag the resolve
     writes into alpha. NoBlending keeps the raw write. */
  m.transparent = true;
  m.blending = NoBlending;
  return m;
}

/* Pin an MRT node: aux/mat take the given blend mode (three defaults them to
   NoBlending) and all three attachments clear to transparent black, because
   WebGPUBackend otherwise clears every attachment past the first to (0,0,0,1). */
function pinMRT(node, auxBlend) {
  node.setBlendMode('aux', { blending: auxBlend });
  node.setBlendMode('mat', { blending: auxBlend });
  node.setClearColor('output', 0x000000, 0);
  node.setClearColor('aux', 0x000000, 0);
  node.setClearColor('mat', 0x000000, 0);
  return node;
}

const WEIGHT_MIN = 0.02;
const _size = new Vector2();

export function createGBuffer(renderer, { geometry, nodes, scale = 0.5, meshScene = null }) {
  const ortho = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const geo = fullscreenTriangleUv();

  /* ---- splat pass (surface only, additive, MRT) ---- */
  const material = new NodeMaterial();
  material.vertexNode = nodes.vertexNode;
  material.colorNode = nodes.gbuffer.normal;
  material.transparent = true;
  material.blending = CustomBlending;
  material.blendSrc = OneFactor;
  material.blendDst = OneFactor;
  material.blendSrcAlpha = OneFactor;
  material.blendDstAlpha = OneFactor;
  material.depthTest = false;
  material.depthWrite = false;
  material.forceSinglePass = true;
  material.fog = false;

  /* MRTNode only routes outputs whose name matches a render-target texture:
     'output' is the material's own colour (NodeMaterial assigns it), 'aux' is
     the depth attachment. Non-'output' attachments default to NoBlending, so
     aux is pinned to the material's additive blend explicitly.
     The clear colour is pinned too: WebGPUBackend clears every attachment past
     the first to (0,0,0,1) unless the MRT node carries its own clear colour,
     and the renderer's setClearColor only reaches attachment 0. The resolves
     read their weight from an explicit channel (see depthMat), so they do not
     depend on this, but the attachment should still start from a clean zero. */
  const mrtNode = pinMRT(
    mrt({ output: output, aux: nodes.gbuffer.depth, mat: nodes.gbuffer.material }),
    MaterialBlending);

  /* ---- hybrid mesh G-buffer (opaque world mesh) ----
     Mirrors the splat conventions exactly: view-space normal in 'output'
     (weight 1 in .a), window depth in 'aux' (weight in .y), rough/metal in
     'mat' (weight in .z). transparent + NoBlending keeps the raw write —
     three forces alpha to 1 on opaque materials, which would clobber the
     weight channels the resolves divide by. The depth formula is the splat
     one (splatNodes.js depthP): f/(f-n) * (1 + n/zv).
     Built lazily on the first setMeshScene(), so a splat-only run constructs
     nothing the pre-hybrid path did not. */
  let meshMaterial = null;
  let meshMrtNode = null;
  const ensureMeshGBuffer = () => {
    if (meshMaterial) return;
    meshMaterial = new NodeMaterial();
    meshMaterial.colorNode = Fn(() => vec4(normalViewGeometry, float(1)))();
    meshMaterial.transparent = true;
    meshMaterial.blending = NoBlending;
    meshMaterial.depthTest = true;
    meshMaterial.depthWrite = true;
    meshMaterial.fog = false;
    const meshDepthP = Fn(() => {
      const zv = min(positionView.z, float(-1e-4)).toVar('gbMeshZv');
      return clamp(cameraFar.div(cameraFar.sub(cameraNear))
        .mul(float(1).add(cameraNear.div(zv))), 0.0, 1.0);
    })();
    meshMrtNode = pinMRT(mrt({
      output: output,
      aux: vec4(meshDepthP, float(1), float(0), float(0)),
      mat: vec4(float(0.8), float(0), float(1), float(0))
    }), NoBlending);
  };
  /* Mirror of the world mesh scene: same geometries, G-buffer material. The
     geometries stay owned by worldMesh.js (never disposed here). */
  let meshMirror = null;

  const scene = new Scene();
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  scene.add(mesh);

  /* The MRT target has two flavours: the original depth-less one, so the
     splat-only path stays exactly the pre-hybrid one, and a depth-enabled
     twin used only while a world mesh is present (measured: a permanently
     depth-enabled gRT shifts the splat-only frame beyond the harness's own
     run-to-run noise). Swapping it rebuilds the three resolve quads against
     the new textures. */
  const makeGRT = (depth) => {
    const rt = new RenderTarget(1, 1, { count: 3, type: HalfFloatType, depthBuffer: depth });
    rt.textures[0].name = 'output';
    rt.textures[1].name = 'aux';
    rt.textures[2].name = 'mat';
    return rt;
  };
  let gRT = makeGRT(false);
  const normalRT = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  const depthRT = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  const matRT = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  const aoRT = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });

  /* ---- resolve (flipped uv -> screen-correct targets) ---- */
  const vFlip = varyingProperty('vec2', 'vGbUv');
  const resolveVert = Fn(() => {
    vFlip.assign(vec2(positionGeometry.x.mul(0.5).add(0.5), float(0.5).sub(positionGeometry.y.mul(0.5))));
    return vec4(positionGeometry, 1);
  })();
  const makeResolves = (rt) => ({
    normalMat: quadMaterial(resolveVert, Fn(() => {
      const s = texture(rt.textures[0], vFlip).toVar('gbN');
      const valid = s.a.greaterThan(WEIGHT_MIN).toVar('gbNValid');
      const n = s.xyz.div(max(s.a, 1e-4)).toVar('gbNRaw');
      const len = n.length().toVar('gbNLen');
      /* Opposing normals cancel to a near-zero vector: normalising that would
         amplify float noise into a random direction, so it resolves as "no
         normal" and writes a camera-facing (0,0,1) instead. GTAONode does NOT
         fall back to a depth-derived normal once a normalNode is supplied, so
         this is a deliberate trade: cancelled pixels get a facing-camera normal
         (slightly under-occluded) rather than a random one. */
      const ok = valid.and(len.greaterThan(1e-3)).toVar('gbNOk');
      return vec4(select(ok, n.div(max(len, 1e-5)), vec3(0, 0, 1)), select(ok, float(1), float(0)));
    })()),
    depthMat: quadMaterial(resolveVert, Fn(() => {
      const s = texture(rt.textures[1], vFlip).toVar('gbD');
      /* The aux attachment carries (a*depth, a, 0, 0): the accumulated weight is
         in .y, NOT .a. Reading .a made `valid` depend on the attachment's clear
         alpha, which WebGPUBackend sets to 1 for every MRT attachment past the
         first — so every pixel looked weighted, sky resolved to depth 0 and GTAO
         treated most of the frame as geometry on the near plane. */
      const valid = s.y.greaterThan(WEIGHT_MIN).toVar('gbDValid');
      const d = clamp(s.x.div(max(s.y, 1e-4)), 0.0, 1.0).toVar('gbDRaw');
      /* sky must resolve to exactly 1.0: GTAONode discards background depth */
      return vec4(select(valid, d, float(1)), select(valid, float(1), float(0)), float(0), float(1));
    })()),
    matMat: quadMaterial(resolveVert, Fn(() => {
      const s = texture(rt.textures[2], vFlip).toVar('gbM');
      /* The mat attachment carries (a·rough, a·metal, a, 0): the accumulated
         weight is in .z (M4.6). The resolve's validity bit MUST be exactly
         that weight's bit (s.z > WEIGHT_MIN) — tests/visual/ssgi.mjs pins
         matValid == raw .z-weighted count, the same invariant the aux/depth
         pair carries on its .y. */
      const valid = s.z.greaterThan(WEIGHT_MIN).toVar('gbMValid');
      const rough = clamp(s.x.div(max(s.z, 1e-4)), 0.0, 1.0).toVar('gbMRough');
      const metal = clamp(s.y.div(max(s.z, 1e-4)), 0.0, 1.0).toVar('gbMMetal');
      return vec4(rough, metal, select(valid, float(1), float(0)), float(1));
    })())
  });
  let resolves = makeResolves(gRT);
  const normalScene = new Scene();
  const normalMesh = new Mesh(geo, resolves.normalMat);
  normalMesh.frustumCulled = false;
  normalScene.add(normalMesh);
  const depthScene = new Scene();
  const depthMesh = new Mesh(geo, resolves.depthMat);
  depthMesh.frustumCulled = false;
  depthScene.add(depthMesh);
  const matScene = new Scene();
  const matMesh = new Mesh(geo, resolves.matMat);
  matMesh.frustumCulled = false;
  matScene.add(matMesh);

  /* Swap gRT between the depth-less and depth-enabled flavour, rebuilding the
     resolve quads against the new textures. No-op when the flavour matches. */
  const useDepthGRT = (want) => {
    if (!!gRT.depthBuffer === want) return;
    const w = gRT.width, h = gRT.height;
    const old = resolves;
    gRT.dispose();
    gRT = makeGRT(want);
    gRT.setSize(w, h);
    resolves = makeResolves(gRT);
    normalMesh.material = resolves.normalMat;
    depthMesh.material = resolves.depthMat;
    matMesh.material = resolves.matMat;
    for (const m of [old.normalMat, old.depthMat, old.matMat]) m.dispose();
    state.targets.g = gRT;
  };

  /* ---- GTAO + copy ---- */
  const passVert = Fn(() => vec4(positionGeometry, 1))();
  /* The copy samples GTAONode's internal RT through uv(); measured on the
     Erdtree hero shot, the naive geometry leaves the buffer vertically
     mirrored, so the copy uses the flipped-uv geometry. */
  const aoGeo = fullscreenTriangleUv(true);
  let aoNode = null;
  let aoCam = null;
  /* resolutionScale the live aoNode was created with (M4.4): GTAONode bakes
     it at creation, so a scale change must rebuild the node rather than
     retuning a property nobody re-reads. */
  let aoResScale = null;
  let aoMat = null;
  let aoMesh = null;
  const aoScene = new Scene();

  const state = {
    renderer,
    scale,
    samples: 4,
    radius: 1.2,
    aoScale: 1.25,
    targets: { g: gRT, normal: normalRT, depth: depthRT, mat: matRT, ao: aoRT },
    material,
    scene,
    get aoNode() { return aoNode; },
    /* G-buffer size follows the drawing buffer, exactly like GTAONode does. */
    size() {
      renderer.getDrawingBufferSize(_size);
      return {
        w: Math.max(1, Math.round(_size.x * state.scale)),
        h: Math.max(1, Math.round(_size.y * state.scale))
      };
    },
    setSize() {
      const { w, h } = state.size();
      for (const t of [gRT, normalRT, depthRT, matRT, aoRT]) {
        if (t.width !== w || t.height !== h) t.setSize(w, h);
      }
      return { w, h };
    },
    ensureAO(cam) {
      if (aoNode && aoCam === cam && aoResScale === state.scale) return aoNode;
      if (aoNode) { try { aoNode.dispose(); } catch (e) { /* optional */ } }
      aoNode = ao(texture(depthRT.texture), texture(normalRT.texture), cam);
      aoNode.resolutionScale = state.scale;
      aoResScale = state.scale;
      aoNode.samples.value = state.samples;
      aoNode.radius.value = state.radius;
      aoNode.scale.value = state.aoScale;
      aoCam = cam;
      if (aoMat) aoMat.dispose();
      /* The AO node samples through uv(); this geometry's uv is flipped, which
         cancels GTAONode's internal mirror (see the file header). */
      aoMat = quadMaterial(passVert, Fn(() => {
        const a = aoNode.toVar('gbAo');
        return vec4(a, a, a, float(1));
      })());
      if (aoMesh) { aoScene.remove(aoMesh); }
      aoMesh = new Mesh(aoGeo, aoMat);
      aoMesh.frustumCulled = false;
      aoScene.add(aoMesh);
      return aoNode;
    },
    setSamples(n) {
      state.samples = n;
      if (aoNode) aoNode.samples.value = n;
    },
    setRadius(r) {
      state.radius = r;
      if (aoNode) aoNode.radius.value = r;
    },
    setAoScale(s) {
      state.aoScale = s;
      if (aoNode) aoNode.scale.value = s;
    },
    /* M4.4: the G-buffer resolution relative to the drawing buffer is a
       tier knob (0.5 below q4, 1.0 on Ascended). resolutionScale is baked
       into GTAONode at creation, so changing scale invalidates the cached
       node — the next ensureAO() (via render()) disposes and rebuilds it
       with the new scale. RTs resize immediately via setSize(). */
    setScale(s) {
      const next = (s === undefined || s === null) ? state.scale : s;
      if (next === state.scale) return state.scale;
      state.scale = next;
      aoResScale = null;
      state.setSize();
      return state.scale;
    },
    /* Renderer-facing alias (the tier field is named gbufScale). */
    setGbufScale(s) { return state.setScale(s); },
    /* Hybrid mesh+splat: swap the opaque world mesh scene in or out. The
       mirror shares the world mesh's geometries (owned by worldMesh.js) and
       only switches the material. The splat surface pass depth-tests against
       the mesh depth while a mesh is present, and stays depthTest=false (the
       pre-hybrid behaviour) when there is none. */
    setMeshScene(sceneOrNull) {
      meshMirror = null;
      material.depthTest = !!sceneOrNull;
      useDepthGRT(!!sceneOrNull);
      if (!sceneOrNull) return;
      ensureMeshGBuffer();
      const mirror = new Scene();
      sceneOrNull.traverse((o) => {
        /* Instanced grass is skipped: the mirror spawns one Mesh per source
           geometry, which cannot express instancing (and the template alone
           would sit at the origin). */
        if (!o.isMesh || o.isInstancedMesh) return;
        const m = new Mesh(o.geometry, meshMaterial);
        m.matrixAutoUpdate = false;
        m.matrix.copy(o.matrix);
        m.frustumCulled = o.frustumCulled;
        mirror.add(m);
      });
      meshMirror = mirror;
    },
    /* Full G-buffer + AO refresh for the current camera. */
    render(cam) {
      state.setSize();
      const node = state.ensureAO(cam);
      const prevMRT = renderer.getMRT();
      renderer.setRenderTarget(gRT);
      renderer.setMRT(mrtNode);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      /* setRenderTarget does not reset MRT, so a throw between setMRT and the
         restore would leave every later pass rendering with two attachments
         into single-attachment targets (permanent black frame). */
      try {
        /* Hybrid: opaque mesh first (writes depth, weight 1 per attachment),
           then the additive splat surface pass depth-tested against it. */
        if (meshMirror) {
          renderer.setMRT(meshMrtNode);
          renderer.render(meshMirror, cam);
          renderer.setMRT(mrtNode);
        }
        renderer.render(scene, cam);
      } finally {
        renderer.setMRT(prevMRT);
      }

      renderer.setRenderTarget(normalRT);
      renderer.clear();
      renderer.render(normalScene, ortho);
      renderer.setRenderTarget(depthRT);
      renderer.clear();
      renderer.render(depthScene, ortho);
      renderer.setRenderTarget(matRT);
      renderer.clear();
      renderer.render(matScene, ortho);

      renderer.setRenderTarget(aoRT);
      renderer.clear();
      renderer.render(aoScene, ortho);
      return node;
    },
    dispose() {
      if (aoNode) { try { aoNode.dispose(); } catch (e) { /* optional */ } aoNode = null; }
      aoResScale = null;
      for (const m of [material, meshMaterial, resolves.normalMat, resolves.depthMat, resolves.matMat, aoMat]) {
        if (m && typeof m.dispose === 'function') m.dispose();
      }
      for (const t of [gRT, normalRT, depthRT, matRT, aoRT]) t.dispose();
      geo.dispose();
      aoGeo.dispose();
    }
  };
  if (meshScene) state.setMeshScene(meshScene);
  return state;
}
