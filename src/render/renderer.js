/* renderer.js — facade over the new WebGPU/TSL pipeline with the legacy
   R.* surface (js/render.js), so src/main.js stays a mechanical port.
   Owns: three renderer, splat buffers/sorter/material, post pipeline,
   per-cloud LRU-agnostic state (the LRU lives in main.js).
   Conventions inherited from legacy: opts defaults, quality table,
   applySky scene mapping, running-average accumulation, viewMode semantics
   (4 = cover = raw accumulated alpha, ignores coverBoost). */
import * as THREE from 'three/webgpu';
import { uniform, uint } from 'three/tsl';
import { bus } from '../core/bus.js';
import { hexToRgb } from '../core/color.js';
import { materials } from '../art/materials.js';
import { createSplatBuffers, fillSplatBuffers, enableWebGLBuffers, disposeSplatBuffers } from './splat/splatBuffers.js';
import { createSplatUniforms, setMaterialUniforms, setSceneUniforms } from './splat/splatUniforms.js';
import { createSplatNodes } from './splat/splatNodes.js';
import { createSplatGeometry, createSplatMaterial } from './splat/splatMaterial.js';
import { createSorter } from './splat/sort.js';
import { createGBuffer } from './gbuffer/gbuffer.js';
import { createWorldMesh } from './mesh/worldMesh.js';
import { createMeshShadow } from './mesh/meshShadow.js';
import { createPipeline } from './post/pipeline.js';
import { createVelocity } from './post/velocity.js';
import { createTAA } from './post/taa.js';
import { createParticles, normalizeParticleKind } from './particles/particles.js';
import { createVolumeTexture, updateVolumeTexture, disposeVolumeTexture } from './volume/volumeTexture.js';
import { skyParams } from './sky/skyParams.js';
import { TIERS, clampQuality, sortHzFor } from './tiers.js';

/* Tier table is single-sourced from tiers.js (render-knobs-only, M1.6). */
const QUALITY = TIERS;

function detectGLRenderer(threeRenderer) {
  try {
    const gl = threeRenderer.backend && threeRenderer.backend.gl;
    if (!gl) return null;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'webgl2';
  } catch (e) {
    return 'webgl2';
  }
}

export async function init(canvas, opts = {}) {
  const renderer = new THREE.WebGPURenderer({
    canvas, antialias: false, alpha: false,
    forceWebGL: opts.backend === 'webgl'
  });
  /* Pin: canvas shows the manual-gamma LDR values raw. three converts the
     canvas to sRGB by default, which would double-apply our pow(1/2.2). */
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  /* The post pipeline manages clears explicitly (per-pass clear() calls;
     accumulation into accumRT must survive across renders). three's default
     autoClear would wipe accumRT at the start of every add pass. */
  renderer.autoClear = false;
  /* Splat/accum clears must be transparent black: opaque clears would paint
     (0,0,0,1) into sky pixels, sum to alpha 16 in accumRT, and read as full
     cover (black sky) in composite. three defaults clear alpha to 1 for
     alpha:false contexts, so pin it here (reset() re-pins it too). */
  renderer.setClearColor(0x000000, 0);
  await renderer.init();

  const isGL = !!(renderer.backend && renderer.backend.isWebGLBackend);
  let adapterName = isGL ? (detectGLRenderer(renderer) || 'webgl2') : 'webgpu';
  if (!isGL) {
    try {
      if (navigator.gpu) {
        const adapter = await navigator.gpu.requestAdapter();
        const info = (adapter && adapter.info) || {};
        adapterName = 'webgpu ' + [info.vendor, info.architecture, info.description].filter(Boolean).join(' ');
        if (adapter && adapter.isFallbackAdapter) adapterName += ' (fallback)';
      }
    } catch (e) { /* keep default */ }
  }

  const R = {
    three: renderer,
    canvas,
    w: canvas.width, h: canvas.height, outW: canvas.width, outH: canvas.height,
    count: 0, cloud: null, scene: null,
    sortMs: 0, drawMs: 0, genMs: 0,
    mesh: null, meshScene: null,
    quality: 2, maxPx: 30, splatScale: 1,
    qDof: 1.15, qBloom: 0.08,
    density: 1, coverBoost: 1.5,
    exposure: 1.25,
    opts: {
      pixelArt: 0, splatView: 0, dither: 0, animate: 1, fade: 1,
      dof: 1.15, bloom: 0.08, orient: 1, aa: 1, grain: 1, vignette: 1,
      solidGain: 1.6, back: 1, dens: 1, comp: 1, oriFloor: 0.5,
      coverBoost: 1.5, surf: 'classic',
      /* M3 screen-space AO. gbuffer: undefined = follow the tier, 0/1 forces.
         aoStrength scales how much of the AO field darkens the splat colour. */
      gbuffer: undefined, aoStrength: 1,
      /* M3.3 volumetric sun in-scatter and M3.4 mip-chain bloom: undefined =
         follow the tier, 0/1 forces. fogStrength scales the in-scatter.
         bloomThreshold/Radius/Gain override the mip-bloom look; the defaults
         mirror the legacy 8-tap (0.5 threshold), which on this dark a scene
         contributes almost nothing — the overrides exist so the mechanism can
         be measured. */
      fog: undefined, fogStrength: 1, bloomMip: undefined,
      bloomThreshold: 0.12, bloomRadius: 0.35, bloomGain: 1.0,
      /* M4.1 temporal AA: taa undefined = follow the tier (spec.taa), 0/1
         forces. taaMode 'traa'|'taau'|null overrides the mode choice;
         taaHistoryKill amplifies velocity at low-coverage pixels.
         M4.3 spatial AA fallback (TAA off): aaMode 'tap'|'fxaa'|'smaa'
         picks the final-pass AA (default 'tap', the legacy 4-tap); the
         legacy opts.aa on/off switch still wins (aa: 0 = no AA at all).
         The remaining M4 fields are declared here so the plan's later
         stages (DOF2 / SSGI / SSR / particles) have a stable home. */
      taa: undefined, taaMode: null, taaHistoryKill: 0,
      aaMode: 'tap',
      /* M4.5 screen-space DOF2 (surface only, motion frames): dof2 undefined
         = follow the tier (spec.dof2, q4 only), 0/1 forces. dofFocus null =
         the per-splat focus distance (opts.focusDistance / cam.target auto);
         dofFocalLength is the focus-to-full-blur distance in metres and
         dofBokehScale the blur radius in pixels at full CoC; dofStrength
         (0..1) scales the surface-masked mix back toward the sharp source. */
      dof2: undefined, dofFocus: null, dofFocalLength: 12, dofBokehScale: 8, dofStrength: 1,
      /* M4.6 SSGI/SSR (motion frames, surface/metal only): ssgi/ssr
         undefined = follow the tier (spec.ssgi/ssr, q4 only), 0/1 forces.
         ssgiStrength/ssrStrength scale the surface-masked mix back toward
         the sharp source. */
      ssgi: undefined, ssr: undefined,
      ssgiStrength: 1, ssrStrength: 1,
      /* M4.7 GPU particles (WebGPU-only, motion frames, viewMode 0):
         particles undefined/null = follow the tier (spec.particles, kind
         particleKind); 0 = off; 1 = on (tier count or 2000); a kind string
         ('rain'|'ember'|'dust') = that kind at the tier count (or 2000);
         any other number = that count. R.setParticles({kind,count}) is the
         imperative form. Cover/bench/selftest force 0 in main.js, and
         viewMode > 0 / static frames never run them (cover bit-identical). */
      particles: undefined, particleKind: 'rain',
      /* M5.0 shader detail: detail undefined = follow the tier (spec.detail,
         q3/q4 on), 0/1 forces. Pushed to u.uDetail every draw. */
      detail: undefined,
      /* M6.2 chunked LOD: lod undefined = follow the tier (spec.lod, q0/q1 on),
         0/1 forces. lodDist is the camera-space depth threshold (metres,
         default 45) splitting the sorted order into the far prefix (drawn at
         LOD_FAR_SCALE footprint) and the near suffix (full quality). Forced
         OFF on the WebGL backend, in viewMode > 0 frames (cover/debug), and
         inside benchFrame, so cover/bench/selftest metrics never see it. */
      lod: undefined, lodDist: undefined
    },
    features: { dof: 1, bloom: 1 },
    renderer: adapterName,
    isSoftware: /swiftshader|llvmpipe|software|microsoft basic/i.test(adapterName),
    contextLost: false,
    forceLDR: !!opts.forceLDR,
    skyP: null,
    materials: null,
    _warmed: false
  };

  const u = createSplatUniforms();
  /* M6.2 far-chunk uniforms: the far mesh's material reads clones of uMaxPx /
     uDensity scaled by LOD_FAR_SCALE; every other uniform object is shared
     with the near mesh, so the near chunk is pixel-identical to the pre-LOD
     single-mesh draw. uLodOffset is the near mesh's instanceIndex offset into
     the shared sorted order (the far prefix length). */
  const LOD_FAR_SCALE = 0.5;
  const uFarMaxPx = uniform(21);
  const uFarDensity = uniform(1);
  const uFar = Object.assign({}, u, { uMaxPx: uFarMaxPx, uDensity: uFarDensity });
  const uLodOffset = uniform(0);
  let lodSuppress = 0;
  R._lod = null;
  let buffers = null;
  let sorter = null;
  let splatScene = null;
  let farMesh = null;
  let nearMesh = null;
  let sharedGeo = null;
  let gbuffer = null;
  let pipe = null;
  /* Hybrid mesh+splat: the opaque world mesh (own scene) + its facade handle.
     setMesh is the sole owner of this lifecycle (upload() must not touch it —
     the world mesh is scene-level, independent of the per-cloud splat state). */
  let worldMesh = null;
  let meshShadow = null;
  let lastShadowSun = null;
  /* M3.2 sun-transmittance volume (3D texture + its AABB). */
  const volumeSlot = createVolumeTexture();
  let volumeBounds = null;
  /* The G-buffer + GTAO shaders are only compiled when the pass first runs.
     Track that so the first frame after a tier switch pays it inside one
     already-reset frame instead of stalling mid-accumulation. */
  let gbWarmed = false;
  /* M4.1 velocity + TAA passes. Created lazily (velocity on cloud upload,
     TAA on the first TAA draw, when the pipeline RTs exist) and rebuilt
     whenever their inputs change identity. */
  let velocity = null;
  let taa = null;
  /* Previous-frame bookkeeping for velocity: prevViewProj/prevTime describe
     the last accepted draw; prevInvalid means the next TAA frame must
     measure zero velocity (warmup / moved / reset / resize / setQuality /
     upload) and reseed the TAA history. */
  const _prevViewProj = new THREE.Matrix4();
  const _curViewProj = new THREE.Matrix4();
  let prevTime = 0;
  let prevInvalid = true;
  let taaNeedsReset = true;
  const invalidatePrev = () => { prevInvalid = true; taaNeedsReset = true; };
  R._taa = null;
  R._velocity = null;
  R._taaMode = null;
  /* M4.5 dev handles: the DOF pass (created lazily by the pipeline on the
     first DOF frame) and whether the last draw actually ran it. */
  R._dof = null;
  R._dofActive = false;
  /* M4.6 dev handles: the SSGI/SSR passes (created lazily by the pipeline
     on the first enabled frame) and whether the last draw actually ran them. */
  R._ssgi = null;
  R._ssgiActive = false;
  R._ssr = null;
  R._ssrActive = false;
  /* M4.7 dev handles: the GPU particle system (created lazily by the draw on
     the first enabled WebGPU motion frame) and whether the last draw ran it. */
  R._particles = null;
  R._particlesActive = false;
  let particles = null;
  let particleKey = '';
  let particlePrevTime = null;
  const disposeParticles = () => {
    if (particles) { try { particles.dispose(); } catch (e) { /* optional */ } particles = null; }
    particleKey = '';
    particlePrevTime = null;
    R._particles = null;
  };
  /* WebGPU-only: on the WebGL2 fallback this never constructs a system
     (no compute there) and always reports null. */
  const ensureParticles = (kindArr) => {
    const kind = normalizeParticleKind(kindArr && kindArr[0]);
    const count = Math.max(0, Math.min(50000, Math.round((kindArr && kindArr[1]) || 0)));
    if (isGL || count <= 0) { disposeParticles(); return null; }
    const key = kind + ':' + count;
    if (particles && particleKey === key) return particles;
    disposeParticles();
    particles = createParticles(renderer, { count, kind });
    particleKey = key;
    particlePrevTime = null;
    R._particles = particles;
    return particles;
  };
  /* Imperative particle control: {kind, count} (count 0 / arg 0 / null off).
     Returns the live system or null (off / WebGL). Sets the opts fields the
     draw resolves from, so a later tier change keeps the explicit count. */
  R.setParticles = (arg) => {
    if (!arg || arg === 0) {
      R.opts.particles = 0;
      R._particlesActive = false;
      disposeParticles();
      return null;
    }
    const kind = normalizeParticleKind(arg.kind || R.opts.particleKind);
    const count = Math.max(0, Math.min(50000, Math.round(arg.count || 0)));
    R.opts.particleKind = kind;
    R.opts.particles = count;
    if (count <= 0) { R._particlesActive = false; disposeParticles(); return null; }
    return ensureParticles([kind, count]);
  };

  const ensurePipe = () => {
    if (!pipe) {
      pipe = createPipeline(renderer, R.w, R.h);
      pipe.reset(); /* fresh RTs are zeroed, but pin the clear color + state */
    }
    R.pipe = pipe;
    return pipe;
  };
  /* Dev/testing handle (capture pin check, probe diagnostics). App code
     must go through the R.* surface and never touch this. */
  R.pipe = null;

  R.qualitySpec = (q) => QUALITY[clampQuality(q)];

  /* Dynamic resolution (M1.7, decoupled in M4.2): R.baseW/H remembers the
     tier size from relayout(); R.w/h is the scaled internal size the
     pipeline RTs render at, R.outW/outH is the canvas (output) size. The
     canvas keeps the tier size so TAAU can resolve above the internal RTs
     (its output is the drawing-buffer size); present() renders the final
     quad onto the larger canvas. coverRead still reads accumRT at the
     internal size. */
  R.renderScale = 1;
  R.baseW = R.w;
  R.baseH = R.h;
  R.outW = R.baseW;
  R.outH = R.baseH;
  const applyScale = () => {
    const dw = Math.max(1, Math.round(R.baseW * R.renderScale));
    const dh = Math.max(1, Math.round(R.baseH * R.renderScale));
    ensurePipe();
    pipe.setScaledSize(dw, dh);
    /* Route the canvas change through three (see R.resize note); the
       canvas itself stays at tier size — only the pipeline RTs shrink. */
    renderer.setSize(R.baseW, R.baseH, false);
    R.w = dw; R.h = dh; R.outW = R.baseW; R.outH = R.baseH;
    invalidatePrev();
  };

  R.setRenderScale = (s) => {
    const c = Math.min(1.0, Math.max(0.5, s));
    if (c === R.renderScale) return c;
    R.renderScale = c;
    applyScale();
    return c;
  };

  R.setQuality = (q) => {
    /* WebGL2 fallback caps at tier 2 (M1.8): no GPU sort/bake above it. */
    if (isGL && q > 2) q = 2;
    R.quality = clampQuality(q);
    invalidatePrev();
    /* Scale number resets with the tier; sizing follows on relayout(). */
    R.renderScale = 1;
    const spec = R.qualitySpec(R.quality);
    R.maxPx = spec.maxPx;
    R.qDof = spec.dof;
    R.qBloom = spec.bloom;
    u.uMaxPx.value = spec.maxPx;
    return spec;
  };

  R.applySky = (scene, sunDir) => {
    R.scene = scene;
    R.skyP = skyParams(scene, sunDir ? { sunDir: sunDir } : undefined);
    setSceneUniforms(u, R.skyP);
    R.exposure = R.skyP.exposure;
    R.coverBoost = R.opts.coverBoost;
    R.materials = materials.normalize(scene.mats);
    /* 16-colour realm palette for the pixel-art quantiser (legacy parity) */
    R.palette = new Float32Array(48);
    const pal = (scene && scene.palette) || [];
    for (let i = 0; i < 16; i++) {
      const c = hexToRgb(pal[i] || '#000000');
      R.palette[i * 3] = c[0];
      R.palette[i * 3 + 1] = c[1];
      R.palette[i * 3 + 2] = c[2];
    }
    if (sorter && sorter.cloud) setMaterialUniforms(u, R.materials);
    if (worldMesh && worldMesh.setLighting) worldMesh.setLighting(R.skyP, scene);
  };

  /* Hybrid mesh+splat facade: setMesh(payload) builds/replaces the opaque
     chunked world mesh, setMesh(null) drops it and returns to the pure-splat
     path. A legacy single meshData (no .chunks) is wrapped as one chunk.
     Never throws into the frame loop. R.mesh is {hash, chunks} or null;
     R.meshScene is the world mesh's scene (or null). */
  let lastMeshData = null;
  const setGbufMesh = (scene) => {
    if (gbuffer && gbuffer.setMeshScene) gbuffer.setMeshScene(scene);
  };
  const dropWorldMesh = () => {
    if (worldMesh) {
      try { worldMesh.dispose(); } catch (e) { /* optional */ }
      worldMesh = null;
    }
    if (meshShadow) {
      try { meshShadow.dispose(); } catch (e) { /* optional */ }
      meshShadow = null;
    }
    lastShadowSun = null;
    lastProxies = null;
    R.mesh = null;
    R.meshScene = null;
    lastMeshData = null;
  };
  R.setMesh = (meshDataOrNull) => {
    if (!meshDataOrNull) {
      if (!worldMesh && !lastMeshData) return null;
      dropWorldMesh();
      setGbufMesh(null);
      return null;
    }
    /* main.js caches the mesh data, so a rebuild (seed, sun, count) usually
       hands back the identical object: keep the GPU mesh instead of
       re-uploading it and flipping the G-buffer target twice. applySky still
       refreshes the lighting uniforms. */
    if (meshDataOrNull === lastMeshData) return R.mesh;
    dropWorldMesh();
    try {
      const chunks = meshDataOrNull.chunks;
      meshShadow = createMeshShadow(renderer, chunks);
      worldMesh = createWorldMesh(meshDataOrNull, meshShadow);
      lastMeshData = meshDataOrNull;
      R.mesh = { hash: meshDataOrNull.hash, chunks: chunks.length };
      R.meshScene = worldMesh.scene;
      if (R.skyP) worldMesh.setLighting(R.skyP, R.scene);
      setGbufMesh(R.meshScene);
      return R.mesh;
    } catch (e) {
      dropWorldMesh();
      setGbufMesh(null);
      console.warn('R.setMesh: failed to build world mesh', e);
      return null;
    }
  };

  /* Splat canopy shadow proxies (main.js clusters canopy splats into coarse
     spheres): handed to the shadow map as cast-only octahedra. */
  let lastProxies = null;
  R.setShadowProxies = (proxies) => {
    if (!meshShadow) return;
    if (proxies === lastProxies) return; /* cache-hit apply: same cloud */
    lastProxies = proxies;
    try {
      meshShadow.setProxies(proxies);
      lastShadowSun = null; /* force the next draw to re-render the shadow map */
    } catch (e) { /* proxies are optional */ }
  };

  R.resize = (w, h) => {
    const pr = (typeof renderer.getPixelRatio === 'function') ? renderer.getPixelRatio() : 1;
    const sdw = Math.max(1, Math.round(w * R.renderScale));
    const sdh = Math.max(1, Math.round(h * R.renderScale));
    const bw = Math.max(1, Math.floor(w * pr)), bh = Math.max(1, Math.floor(h * pr));
    if (w === R.baseW && h === R.baseH && sdw === R.w && sdh === R.h && canvas.width === bw && canvas.height === bh) return;
    R.baseW = w; R.baseH = h;
    applyScale();
  };

  R.flushResize = () => { /* kept for surface parity; resize is synchronous */ };

  R.accumReset = () => {
    invalidatePrev();
    if (pipe) pipe.reset();
  };

  /* M3.2: upload a sun-transmittance volume built by gen/volume.js. The grid
     dims are stable for a given scene, so a sun drag only rewrites the data. */
  R.setSunVolume = (vol) => {
    if (!vol) {
      disposeVolumeTexture(volumeSlot);
      volumeBounds = null;
      R._volume = null;
      return null;
    }
    const tex = updateVolumeTexture(volumeSlot, vol);
    volumeBounds = vol.bounds;
    /* T/field are kept as a dev handle (2.6 MB): the fog gate mirrors the
       raymarch on the CPU against them. */
    R._volume = { texture: tex, bounds: vol.bounds, dims: [vol.nx, vol.ny, vol.nz], T: vol.T, field: vol.field };
    return tex;
  };

  R.upload = async (cloud, cam) => {
    if (buffers && sorter && sorter.cloud && cloud.count === R.count && buffers.count === cloud.count) {
      fillSplatBuffers(buffers, cloud);
    } else {
      /* Slow path (new count): release the previous cloud's GPU resources —
         storage buffers, sorter buffers, geometry and material — before
         allocating the new ones, or every rebuild leaks them. */
      if (sorter) sorter.dispose();
      if (velocity) { velocity.dispose(); velocity = null; R._velocity = null; }
      if (taa) { taa.dispose(); taa = null; R._taa = null; R._taaMode = null; }
      if (gbuffer) { gbuffer.dispose(); gbuffer = null; }
      if (farMesh) {
        splatScene.remove(farMesh);
        farMesh.geometry.dispose();
        farMesh.material.dispose();
        farMesh = null;
      }
      if (nearMesh) {
        splatScene.remove(nearMesh);
        nearMesh.geometry.dispose();
        nearMesh.material.dispose();
        nearMesh = null;
      }
      if (sharedGeo) { sharedGeo.dispose(); sharedGeo = null; }
      if (buffers) disposeSplatBuffers(buffers);
      buffers = createSplatBuffers(cloud.count);
      fillSplatBuffers(buffers, cloud);
      if (renderer.backend && renderer.backend.isWebGLBackend === true) enableWebGLBuffers(buffers);
      sorter = createSorter({ count: cloud.count, buffers });
      const geometry = createSplatGeometry(cloud.count);
      sharedGeo = geometry;
      /* M6.2: the beauty scene holds TWO meshes over the one global sort.
         farMesh draws the sorted-order prefix (instanceCount set per frame in
         draw(); 0 = LOD off) with the scaled far uniforms; nearMesh draws the
         suffix through an orderRead wrapper that adds the far-prefix length
         (uLodOffset) to instanceIndex, at full uniforms. renderOrder pins
         far-before-near so the transparent painter order matches the single
         back-to-front pass. The G-buffer / velocity below keep the shared
         full-count geometry, so AO/depth/velocity are LOD-independent. */
      const orderRead = sorter.sort.orderRead;
      const nearOrderRead = { element: (idx) => orderRead.element(idx.add(uint(uLodOffset))) };
      const farGeo = createSplatGeometry(cloud.count);
      farGeo.instanceCount = 0;
      const nearGeo = createSplatGeometry(cloud.count);
      const farM = new THREE.Mesh(farGeo, createSplatMaterial(createSplatNodes({ buffers, orderRead, u: uFar })));
      farM.frustumCulled = false;
      farM.renderOrder = 1;
      const nearM = new THREE.Mesh(nearGeo, createSplatMaterial(createSplatNodes({ buffers, orderRead: nearOrderRead, u })));
      nearM.frustumCulled = false;
      nearM.renderOrder = 2;
      farMesh = farM;
      nearMesh = nearM;
      splatScene = new THREE.Scene();
      splatScene.add(farM);
      splatScene.add(nearM);
      /* M3 G-buffer: same geometry / order / buffers, surface-class material.
         The pipeline skips it entirely when the tier (or ?gbuf=0) disables AO. */
      gbuffer = createGBuffer(renderer, {
        geometry,
        nodes: createSplatNodes({ buffers, orderRead: sorter.sort.orderRead, u, variant: 'gbuffer' }),
        meshScene: R.meshScene
      });
      R._gbuffer = gbuffer;
      gbWarmed = false;
      /* M4.1 velocity pass: same geometry/buffers/order as beauty, reprojects
         every splat (no class filter) between prev and current time. */
      velocity = createVelocity(renderer, {
        geometry,
        nodes: createSplatNodes({ buffers, orderRead: sorter.sort.orderRead, u, variant: 'velocity' })
      });
      R._velocity = velocity;
    }
    sorter.setCloud(cloud);
    if (R.materials) setMaterialUniforms(u, R.materials);
    R.count = cloud.count;
    R.cloud = cloud;
    R.density = Math.min(1.8, Math.max(0.6, Math.sqrt(150000 / cloud.count)));
    u.uDensity.value = R.opts.dens ? R.density : 1.0;
    /* compile + warm up so the first presented frame is real (WebGL PBO
       backends silently draw nothing on uncompiled first frames) */
    if (cam) {
      try { await renderer.compileAsync(splatScene, cam); } catch (e) { /* optional */ }
      for (let i = 0; i < 2; i++) {
        sorter.update(renderer, cam, { force: true, now: 0, animating: false, time: 0 });
        renderer.setRenderTarget(pipe ? pipe.targets.splat : null);
        renderer.render(splatScene, cam);
      }
      R._warmed = true;
    }
    if (pipe) pipe.reset();
    invalidatePrev();
    return R;
  };

  const frameFor = (cam, time) => {
    cam.updateMatrixWorld();
    const fwd = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 2).negate();
    return {
      quat: cam.quaternion, tanH: Math.tan(cam.fov * Math.PI / 360),
      aspect: R.w / Math.max(1, R.h),
      yaw: Math.atan2(-fwd.x, -fwd.z), time
    };
  };

  R.sort = (cam, time, hz) => {
    if (!sorter || !sorter.cloud) return 0;
    const t0 = performance.now();
    const animating = R.opts.animate > 0.5;
    /* Throttling lives in the main-loop interval; hz is recorded and passed
       through (sorter.update's internal gate can't throttle: now is always 0
       and these calls are force:true). */
    const h = (hz === undefined || hz === null) ? sortHzFor(R.quality) : hz;
    R.lastSortHz = h;
    sorter.update(renderer, cam, { force: true, now: 0, animating, time: time || 0, sortHz: h });
    if (renderer.backend && renderer.backend.isWebGLBackend !== true) {
      /* GPU path is async; report the CPU-side dispatch cost here (bench
         measures end-to-end latency separately). */
    }
    R.sortMs = performance.now() - t0;
    return R.sortMs;
  };

  R.draw = async (cam, time, aspect) => {
    if (R.contextLost || !R.count || !R.scene || !R.skyP) return;
    ensurePipe();
    if (!R._warmed) {
      try { await renderer.compileAsync(splatScene, cam); } catch (e) { /* optional */ }
      R._warmed = true;
    }
    const t0 = performance.now();
    const animating = !!(R.opts.animate > 0.5);
    u.uAnimate.value = animating ? 1 : 0;
    u.uFade.value = R.opts.fade;
    u.uScale.value = R.splatScale;
    u.uDensity.value = R.opts.dens ? R.density : 1.0;
    u.uSolidGain.value = R.opts.solidGain;
    u.uBack.value = R.opts.back;
    u.uComp.value = R.opts.comp;
    u.uOrient.value = R.opts.orient;
    u.uOriFloor.value = R.opts.oriFloor;
    u.uSplatView.value = R.opts.splatView;
    u.uViewMode.value = R.opts.viewMode || 0;
    u.uDrawClass.value = R.opts.drawClass === undefined ? -1 : R.opts.drawClass;
    u.uTime.value = time || 0;
    const autoFocus = (R.opts.focusDistance === null || R.opts.focusDistance === undefined) && cam.target
      ? Math.hypot(cam.target[0] - cam.position.x, cam.target[1] - cam.position.y, cam.target[2] - cam.position.z)
      : (R.opts.focusDistance === null || R.opts.focusDistance === undefined ? 40 : R.opts.focusDistance);
    u.uFocus.value = autoFocus;
    u.uDof.value = (R.features.dof ? R.qDof : 0);
    /* M3 screen-space AO: tier decides unless ?gbuf forces it. Sample count is
       baked into the GTAO shader, so only push it when it actually changes. */
    const spec = R.qualitySpec(R.quality);
    /* M5.0 shader detail gate: opts.detail 0/1 forces, undefined follows
       the tier (spec.detail). Pushed every frame so a tier switch or a
       ?detail= override takes effect on the next draw. */
    u.uDetail.value = (R.opts.detail === 0 || R.opts.detail === 1)
      ? R.opts.detail : (spec.detail ? 1 : 0);
    /* WebGL2 fallback has no compute and a CPU sort: keep the G-buffer off
       there unless ?gbuf=1 explicitly forces it (M1.8 policy). */
    const forced = R.opts.gbuffer === 1;
    const wantGb = forced || ((R.opts.gbuffer === undefined || R.opts.gbuffer === null)
      ? (!!spec.gbuf && !isGL) : false);
    const aoOn = !!gbuffer && wantGb;
    /* M4.1 temporal AA (motion frames only): tier decides unless ?taa
       forces it. WebGL2 keeps TAA off by default (forced only by ?taa=1,
       mirroring the G-buffer policy); viewMode > 0 bypasses it entirely
       (cover must stay bit-identical). Mode: explicit taaMode wins, a
       scaled render (<1) always uses TAAU, otherwise the tier's mode
       (q2 'taau', q3 'traa') or 'traa' when forced on a taa:0 tier. */
    const viewModeNow = R.opts.viewMode || 0;
    let wantTaa = false;
    if (R.opts.taa === 1) wantTaa = true;
    else if (R.opts.taa === 0) wantTaa = false;
    else if (R.opts.taa === undefined || R.opts.taa === null) wantTaa = !!spec.taa;
    if (isGL && R.opts.taa !== 1) wantTaa = false;
    const useTaa = wantTaa && animating && viewModeNow === 0 && !!velocity && !!gbuffer && !!pipe;
    let taaModeNow = null;
    if (useTaa) {
      const specMode = (typeof spec.taa === 'string') ? spec.taa : null;
      taaModeNow = R.opts.taaMode || (R.renderScale < 1 ? 'taau' : (specMode || 'traa'));
      const refs = {
        camera: cam,
        compositeRT: pipe.targets.composite,
        gbDepthRT: gbuffer.targets.depth,
        velRT: velocity.targets.vel
      };
      const freshTaa = !taa;
      if (!taa) {
        taa = createTAA(renderer, {
          camera: cam, compositeRT: pipe.targets.composite,
          gbDepthRT: gbuffer.targets.depth, velRT: velocity.targets.vel,
          W: pipe.targets.composite.width, H: pipe.targets.composite.height
        });
      }
      taa.ensure(taaModeNow, refs);
      R._taa = taa;
      R._velocity = velocity;
      R._taaMode = taaModeNow;
      if (velocity.u && velocity.u.uHistoryKill) {
        velocity.u.uHistoryKill.value = R.opts.taaHistoryKill || 0;
      }
      /* Previous-frame uniforms for the velocity pass. The current matrix
         is the UNJITTERED proj*view (no view offset can be active at draw
         entry: the pipeline clears it every frame). Warmup/invalidated
         frames copy current into prev, i.e. exactly zero velocity. */
      cam.updateMatrixWorld();
      _curViewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      if (prevInvalid) {
        u.uPrevViewProj.value.copy(_curViewProj);
        u.uTimePrev.value = time || 0;
        taa.prevViewProj.copy(_curViewProj);
        if (!freshTaa && taaNeedsReset) { try { taa.reset(); } catch (e) { /* optional */ } }
        taaNeedsReset = false;
      } else {
        u.uPrevViewProj.value.copy(_prevViewProj);
        u.uTimePrev.value = prevTime;
        taa.prevViewProj.copy(_prevViewProj);
      }
      /* TAA frames jitter via the camera view offset, never via uJit. */
      u.uJit.value.set(0, 0);
    } else {
      R._taaMode = null;
    }
    /* M4.5 screen-space DOF2 (motion frames only, plan §0/§2): tier decides
       unless ?dof2 forces it (default q4 only, spec.dof2). WebGL2 keeps it
       off by default (forced only by ?dof2=1, mirroring the G-buffer/TAA
       policy); viewMode > 0 bypasses it entirely (cover bit-identical) and
       static frames keep the pre-M4 chain. The pass needs the G-buffer
       depth (viewZ) + normal alpha (surface mask), so a DOF frame renders
       the G-buffer even when AO itself is off. Per-splat vertex DOF above
       (u.uDof) is untouched and stacks underneath. */
    let wantDof = false;
    if (R.opts.dof2 === 1) wantDof = true;
    else if (R.opts.dof2 === 0) wantDof = false;
    else if (R.opts.dof2 === undefined || R.opts.dof2 === null) wantDof = !!spec.dof2;
    if (isGL && R.opts.dof2 !== 1) wantDof = false;
    const useDof = wantDof && animating && viewModeNow === 0 && !!gbuffer && !!pipe;
    const dofFocusVal = (R.opts.dofFocus === undefined || R.opts.dofFocus === null)
      ? autoFocus : R.opts.dofFocus;
    /* M4.6 SSGI/SSR (motion frames only, plan §0/§2): tier decides unless
       ?ssgi/?ssr forces it (default q4 only, spec.ssgi/spec.ssr). WebGL2
       keeps them off by default (forced only by ?ssgi=1/?ssr=1, mirroring
       the G-buffer/TAA/DOF2 policy); viewMode > 0 bypasses them entirely
       (cover bit-identical) and static frames keep the pre-M4 chain. Both
       passes need the G-buffer (depth + normal; SSR also the mat resolve),
       so an SSGI/SSR frame renders the G-buffer even when AO itself is off. */
    let wantSsgi = false;
    if (R.opts.ssgi === 1) wantSsgi = true;
    else if (R.opts.ssgi === 0) wantSsgi = false;
    else if (R.opts.ssgi === undefined || R.opts.ssgi === null) wantSsgi = !!spec.ssgi;
    if (isGL && R.opts.ssgi !== 1) wantSsgi = false;
    const useSsgi = wantSsgi && animating && viewModeNow === 0 && !!gbuffer && !!pipe;
    let wantSsr = false;
    if (R.opts.ssr === 1) wantSsr = true;
    else if (R.opts.ssr === 0) wantSsr = false;
    else if (R.opts.ssr === undefined || R.opts.ssr === null) wantSsr = !!spec.ssr;
    if (isGL && R.opts.ssr !== 1) wantSsr = false;
    const useSsr = wantSsr && animating && viewModeNow === 0 && !!gbuffer && !!pipe;
    /* M4.7 GPU particles (motion frames only, plan §0/§2): opts.particles
       undefined follows the tier (spec.particles), 0 is off, 1 is on at the
       tier count (2000 on a 0-particle tier), a kind string is that kind at
       the tier count (2000 fallback), any other number is an explicit count;
       kind comes from particleKind. WebGPU-only: the WebGL2 fallback never
       constructs a system. viewMode > 0 (incl. cover) and static frames
       bypass entirely, so cover/capture stay bit-identical. */
    let particleCount = 0;
    let particleKind = normalizeParticleKind(R.opts.particleKind);
    {
      const op = R.opts.particles;
      const tierCount = spec.particles || 0;
      if (op === 0) particleCount = 0;
      else if (typeof op === 'string') {
        particleKind = normalizeParticleKind(op);
        particleCount = tierCount > 0 ? tierCount : 2000;
      } else if (typeof op === 'number' && op > 0) {
        particleCount = op === 1 ? (tierCount > 0 ? tierCount : 2000) : Math.round(op);
      } else particleCount = tierCount;
    }
    const useParticles = particleCount > 0 && !isGL && animating && viewModeNow === 0;
    /* The G-buffer also supplies the TAA depth texture, so a TAA frame
       renders it even when AO itself is off (aoStrength stays 0 then). */
    const useGb = aoOn || useTaa || useDof || useSsgi || useSsr;
    if (useGb) {
      const n = spec.aoSamples || 4;
      if (gbuffer.samples !== n) gbuffer.setSamples(n);
      const rad = spec.aoRadius || 1.2;
      if (gbuffer.radius !== rad) gbuffer.setRadius(rad);
      const asc = spec.aoScale || 1;
      if (gbuffer.aoScale !== asc) gbuffer.setAoScale(asc);
      /* M4.4: tier 4 renders the G-buffer at full drawing-buffer resolution
         (gbufScale 1.0); every other tier keeps the half-res buffer. This
         only forwards the tier number — GTAONode rebuild on scale change
         lives in gbuffer.setScale/setGbufScale. */
      const gbs = (spec.gbufScale === undefined || spec.gbufScale === null) ? 0.5 : spec.gbufScale;
      if (gbuffer.scale !== gbs) {
        if (typeof gbuffer.setGbufScale === 'function') gbuffer.setGbufScale(gbs);
        else if (typeof gbuffer.setScale === 'function') gbuffer.setScale(gbs);
        else gbuffer.scale = gbs;
      }
      /* First frame with the pass on (boot or a tier switch): compile + draw
         it once here so the hitch lands in this frame, not in the middle of
         the next accumulation. */
      if (!gbWarmed) {
        try { gbuffer.render(cam); } catch (e) { /* optional */ }
        gbWarmed = true;
      }
    }
    const p = pipe;
    /* M3.3 volumetric sun in-scatter / M3.4 mip-chain bloom: tier decides
       unless ?fog / ?bloomMip forces. The per-splat fog's unshadowed sun tint
       is dropped while the volumetric pass supplies the shadowed version. */
    const forcedFog = R.opts.fog === 1;
    const wantFog = forcedFog || ((R.opts.fog === undefined || R.opts.fog === null) ? !!spec.fog : false);
    const useFog = wantFog && !!volumeSlot.texture && !!volumeBounds;
    /* Fog raymarch distance derived from the volume AABB (set by
       setSunVolume/upload): span*0.5*2.2, floored at the legacy 60.
       Erdtree (spanX = 2*(16+2) = 36) computes exactly 60, so existing
       realms are unchanged; a radius-55+2 continent yields ~125. Null
       volumeBounds also lands on the 60 floor. */
    const fogSpan = volumeBounds
      ? Math.max(volumeBounds.max[0] - volumeBounds.min[0], volumeBounds.max[2] - volumeBounds.min[2])
      : 0;
    const fogMaxDist = Math.max(60, (fogSpan * 0.5) * 2.2);
    const forcedBloom = R.opts.bloomMip === 1;
    const wantBloom = forcedBloom || ((R.opts.bloomMip === undefined || R.opts.bloomMip === null) ? !!spec.bloomMip : false);
    const bloomAmt = (R.features.bloom ? R.qBloom : 0) || 0;
    const useBloom = wantBloom && bloomAmt > 0;
    u.uFogScatterMix.value = useFog ? 0 : 0.58;
    /* M6.2 chunked LOD: opts.lod 0/1 forces, undefined follows the tier
       (spec.lod: q0/q1 on, q2/q3/q4 off). Forced off on WebGL, in viewMode > 0
       frames (cover = raw accum alpha, debug views) and inside benchFrame, so
       those metrics stay on the pre-LOD path bit-for-bit. The split count
       comes from the sorter's rest-depth scan (cached per significant camera
       move); far+near always partition the sorted order exactly once, and the
       far uniforms track the near ones scaled by LOD_FAR_SCALE every frame. */
    {
      let wantLod = (R.opts.lod === 1) ? true : (R.opts.lod === 0) ? false : !!spec.lod;
      if (isGL || viewModeNow > 0 || lodSuppress > 0) wantLod = false;
      const lodDist = (R.opts.lodDist !== undefined && R.opts.lodDist !== null && R.opts.lodDist > 0) ? R.opts.lodDist : 45;
      let farCount = 0;
      if (wantLod && sorter && typeof sorter.countBeyond === 'function' && farMesh && nearMesh) {
        farCount = Math.max(0, Math.min(R.count, sorter.countBeyond(cam, lodDist) | 0));
      }
      if (farMesh && nearMesh) {
        farMesh.geometry.instanceCount = farCount;
        nearMesh.geometry.instanceCount = R.count - farCount;
        uLodOffset.value = farCount;
      }
      uFarMaxPx.value = u.uMaxPx.value * LOD_FAR_SCALE;
      uFarDensity.value = (R.opts.dens ? R.density : 1.0) * LOD_FAR_SCALE;
      R._lod = { on: farCount > 0, far: farCount, near: R.count - farCount, dist: lodDist, scale: LOD_FAR_SCALE };
    }
    /* Directional shadow map (M3): re-render only when the mesh or the sun
       direction changed, then the pipeline's opaque mesh pass samples it. */
    if (meshShadow && worldMesh && R.skyP && R.skyP.sunDir) {
      const sd = R.skyP.sunDir;
      if (!lastShadowSun || lastShadowSun[0] !== sd[0] || lastShadowSun[1] !== sd[1] || lastShadowSun[2] !== sd[2]) {
        try {
          meshShadow.render(sd);
          lastShadowSun = [sd[0], sd[1], sd[2]];
        } catch (e) { /* shadow must never break a frame */ }
      }
    }
    /* Chunked world-mesh LOD (distance to each chunk centre); beauty mesh only. */
    if (worldMesh && worldMesh.updateLod) {
      /* LOD swaps the beauty geometry per chunk; the G-buffer mirror snapshots
         geometries, so it has to be rebuilt whenever a chunk switched. */
      try { if (worldMesh.updateLod(cam)) setGbufMesh(R.meshScene); } catch (e) { /* LOD must never break a frame */ }
    }
    const moved = await p.render({
      splatScene, cam, sorter, splatU: u, skyP: R.skyP, frame: frameFor(cam, time || 0),
      meshScene: R.meshScene,
      compOpts: {
        coverBoost: R.coverBoost, bloom: bloomAmt,
        w: p.targets.composite.width, h: p.targets.composite.height,
        viewMode: R.opts.viewMode || 0,
        aoStrength: aoOn ? (R.opts.aoStrength === undefined ? 1 : R.opts.aoStrength) : 0,
        fogStrength: useFog ? (R.opts.fogStrength === undefined ? 1 : R.opts.fogStrength) : 0
      },
      finalOpts: {
        aa: R.opts.aa, grain: R.opts.grain,
        /* M4.3: normalised spatial-AA mode ('tap' unless fxaa/smaa asked). */
        aaMode: (R.opts.aaMode === 'fxaa' || R.opts.aaMode === 'smaa') ? R.opts.aaMode : 'tap',
        vignette: R.opts.vignette ? (R.opts.pixelArt > 0.5 ? 0.18 : 0.11) : 0,
        w: p.targets.composite.width, h: p.targets.composite.height,
        pixelArt: R.opts.pixelArt, dither: R.opts.dither,
        viewMode: R.opts.viewMode || 0, palette: R.palette
      },
      animate: animating, time: time || 0, forceSort: false,
      gbuffer: useGb ? gbuffer : null,
      fog: useFog ? {
        volume: volumeSlot.texture,
        depth: useGb ? gbuffer.targets.depth.texture : null,
        steps: spec.fogSteps || 20,
        bounds: volumeBounds,
        maxDist: fogMaxDist
      } : null,
      /* BloomNode's blurred high-pass is roughly one thresholded mean; the
         legacy 8-tap summed 6.6 weighted taps, hence the 1.1 gain. */
      bloomMip: useBloom ? {
        strength: R.opts.bloomGain,
        radius: R.opts.bloomRadius,
        threshold: R.opts.bloomThreshold
      } : null,
      taa: useTaa ? taa : null,
      velocity: useTaa ? velocity : null,
      dof: useDof ? {
        depthTex: gbuffer.targets.depth.texture,
        normalTex: gbuffer.targets.normal.texture,
        focus: dofFocusVal,
        focalLength: (R.opts.dofFocalLength === undefined || R.opts.dofFocalLength === null) ? 12 : R.opts.dofFocalLength,
        bokehScale: (R.opts.dofBokehScale === undefined || R.opts.dofBokehScale === null) ? 8 : R.opts.dofBokehScale,
        strength: (R.opts.dofStrength === undefined || R.opts.dofStrength === null) ? 1 : R.opts.dofStrength,
        near: cam.near, far: cam.far
      } : null,
      ssgi: useSsgi ? {
        depthTex: gbuffer.targets.depth.texture,
        normalTex: gbuffer.targets.normal.texture,
        camera: cam,
        strength: (R.opts.ssgiStrength === undefined || R.opts.ssgiStrength === null) ? 1 : R.opts.ssgiStrength
      } : null,
      ssr: useSsr ? {
        depthTex: gbuffer.targets.depth.texture,
        normalTex: gbuffer.targets.normal.texture,
        matTex: gbuffer.targets.mat.texture,
        camera: cam,
        strength: (R.opts.ssrStrength === undefined || R.opts.ssrStrength === null) ? 1 : R.opts.ssrStrength
      } : null
    });
    R._dof = p.dofPass || null;
    R._dofActive = !!p.dofActive;
    R._ssgi = p.ssgiPass || null;
    R._ssgiActive = !!p.ssgiActive;
    R._ssr = p.ssrPass || null;
    R._ssrActive = !!p.ssrActive;
    /* M4.7 particles: compute-step + additive billboards composited onto
       finalRT after the pipeline's final pass, before present() copies it
       to the canvas. Off/static/viewMode frames skip this whole block, so
       finalMean (and the canvas) stay bit-identical when particles are off.
       dt comes from consecutive draw times (first active frame dt=0). */
    R._particlesActive = false;
    if (useParticles) {
      const sys = ensureParticles([particleKind, particleCount]);
      if (sys) {
        const nowT = time || 0;
        const dtP = particlePrevTime === null ? 0 : Math.min(0.1, Math.max(0, nowT - particlePrevTime));
        particlePrevTime = nowT;
        try {
          sys.update(dtP, nowT, cam);
          renderer.setRenderTarget(p.targets.final);
          renderer.render(sys.scene, cam);
          R._particlesActive = true;
        } catch (e) { /* particles must never break a frame */ }
      }
    }
    p.present();
    /* Frame-end prev bookkeeping: a sorter "moved" (significant view jump,
       accum restart) invalidates the next frame's velocity + TAA history;
       otherwise the next frame reprojects from this frame's matrix/time.
       Non-TAA frames (static / viewMode / taa off) always invalidate, so
       re-enabling TAA starts from a zero-velocity warmup frame. */
    if (useTaa) {
      _prevViewProj.copy(_curViewProj);
      prevTime = time || 0;
      if (moved) { prevInvalid = true; taaNeedsReset = true; }
      else prevInvalid = false;
    } else {
      prevInvalid = true;
      taaNeedsReset = true;
    }
    R.drawMs = performance.now() - t0;
  };

  /* Read back accumulated coverage over an ROI (bottom-left origin, legacy
     coverStats convention; three RT reads are top-first, hence the flip).
     Caller must have driven draws until R.accumK >= 16 (frozen average). */
  R.coverRead = async (roi) => {
    ensurePipe();
    const rt = pipe.targets.accum;
    const W = rt.width, H = rt.height;
    const k = Math.max(1, pipe.accum.k);
    const x = Math.floor(roi[0] * W), y0 = Math.floor(roi[1] * H);
    const w = Math.max(1, Math.floor((roi[2] - roi[0]) * W));
    const h = Math.max(1, Math.floor((roi[3] - roi[1]) * H));
    const y = H - y0 - h;
    const buf = await renderer.readRenderTargetPixelsAsync(rt, x, y, w, h);
    const half = rt.texture.type !== THREE.UnsignedByteType;
    const n = w * h;
    const hist = new Uint32Array(256);
    let sum = 0;
    for (let p = 0; p < n; p++) {
      const av = half ? THREE.DataUtils.fromHalfFloat(buf[p * 4 + 3]) : buf[p * 4 + 3] / 255;
      const a = Math.min(1, Math.max(0, av / k));
      const v = Math.round(a * 255);
      hist[v]++;
      sum += v;
    }
    const below = (t) => { let c = 0; for (let kk = 0; kk < t; kk++) c += hist[kk]; return c / n; };
    const pct = (pp) => { let c = 0, kk = 0; for (; kk < 256; kk++) { c += hist[kk]; if (c >= pp * n) break; } return kk / 255; };
    return { hole: below(13), thin: below(230), mean: sum / n / 255, p05: pct(0.05), p50: pct(0.5), samples: k };
  };

  /* One presented frame + 1px async readback (forces GPU drain, mirrors the
     legacy latency readback). Used by the Task 8 bench harness. */
  R.benchFrame = async (cam, time, aspect) => {
    /* M6.2: bench metrics stay on the pre-LOD path (chunked LOD is a
       draw-time policy decision, suppressed for the whole bench frame). */
    lodSuppress++;
    try { await R.draw(cam, time, aspect); } finally { lodSuppress--; }
    const t0 = performance.now();
    const b = await renderer.readRenderTargetPixelsAsync(pipe.targets.final, 0, 0, 1, 1);
    void b;
    return performance.now() - t0;
  };

  /* Sort-order readback for the selftest (§10.3): permutation check +
     depth monotonicity. Returns null when no cloud is sorted yet. */
  R.orderRead = async () => {
    if (!sorter || !sorter.cloud || !sorter.sort) return null;
    const arr = await renderer.getArrayBufferAsync(sorter.sort.orderAttribute);
    return new Uint32Array(arr.slice ? arr.slice(0) : arr);
  };

  R.diagnose = () => {
    let mem = null;
    try {
      mem = renderer.info && renderer.info.memory
        ? { geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures }
        : null;
    } catch (e) { /* ignore */ }
    return {
      backend: isGL ? 'webgl2' : 'webgpu',
      renderer: R.renderer,
      w: R.w, h: R.h, count: R.count,
      maxPx: R.maxPx, quality: R.quality,
      memory: mem,
      view: R.opts.viewMode || 0
    };
  };

  const onLost = () => {
    R.contextLost = true;
    try { bus.emit('contextlost', true); } catch (e) { /* ignore */ }
  };
  const onRestored = () => {
    R.contextLost = false;
    R._warmed = false;
    try { bus.emit('contextrestored', true); } catch (e) { /* ignore */ }
  };
  try {
    if (canvas.addEventListener) {
      canvas.addEventListener('webglcontextlost', (e) => { if (e && e.preventDefault) e.preventDefault(); onLost(); });
      canvas.addEventListener('webglcontextrestored', () => onRestored());
    }
  } catch (e) { /* ignore */ }
  try {
    if (typeof renderer.onDeviceLost === 'function') {
      const prev = renderer.onDeviceLost;
      renderer.onDeviceLost = (info) => { try { prev(info); } catch (e) { /* ignore */ } onLost(); };
    }
  } catch (e) { /* ignore */ }

  Object.defineProperty(R, 'accumK', { get() { return pipe ? pipe.accum.k : 0; } });
  Object.defineProperty(R, 'gl', { get() { return null; } });

  return R;
}
