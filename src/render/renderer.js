/* renderer.js — facade over the new WebGPU/TSL pipeline with the legacy
   R.* surface (js/render.js), so src/main.js stays a mechanical port.
   Owns: three renderer, splat buffers/sorter/material, post pipeline,
   per-cloud LRU-agnostic state (the LRU lives in main.js).
   Conventions inherited from legacy: opts defaults, quality table,
   applySky scene mapping, running-average accumulation, viewMode semantics
   (4 = cover = raw accumulated alpha, ignores coverBoost). */
import * as THREE from 'three/webgpu';
import { bus } from '../core/bus.js';
import { hexToRgb } from '../core/color.js';
import { materials } from '../art/materials.js';
import { createSplatBuffers, fillSplatBuffers, enableWebGLBuffers, disposeSplatBuffers } from './splat/splatBuffers.js';
import { createSplatUniforms, setMaterialUniforms, setSceneUniforms } from './splat/splatUniforms.js';
import { createSplatNodes } from './splat/splatNodes.js';
import { createSplatGeometry, createSplatMaterial } from './splat/splatMaterial.js';
import { createSorter } from './splat/sort.js';
import { createGBuffer } from './gbuffer/gbuffer.js';
import { createPipeline } from './post/pipeline.js';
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
    w: canvas.width, h: canvas.height,
    count: 0, cloud: null, scene: null,
    sortMs: 0, drawMs: 0, genMs: 0,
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
      bloomThreshold: 0.12, bloomRadius: 0.35, bloomGain: 1.0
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
  let buffers = null;
  let sorter = null;
  let splatScene = null;
  let splatMesh = null;
  let gbuffer = null;
  let pipe = null;
  /* M3.2 sun-transmittance volume (3D texture + its AABB). */
  const volumeSlot = createVolumeTexture();
  let volumeBounds = null;
  /* The G-buffer + GTAO shaders are only compiled when the pass first runs.
     Track that so the first frame after a tier switch pays it inside one
     already-reset frame instead of stalling mid-accumulation. */
  let gbWarmed = false;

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

  /* Dynamic resolution (M1.7): plain scaling of the post RTs + internal
     size. R.baseW/H remembers the tier size from relayout(); R.w/h is the
     scaled internal size the passes actually render at. TAAU deferred to M3. */
  R.renderScale = 1;
  R.baseW = R.w;
  R.baseH = R.h;
  const applyScale = () => {
    const dw = Math.max(1, Math.round(R.baseW * R.renderScale));
    const dh = Math.max(1, Math.round(R.baseH * R.renderScale));
    ensurePipe();
    pipe.setScaledSize(dw, dh);
    /* Route the canvas change through three (see R.resize note). */
    renderer.setSize(dw, dh, false);
    R.w = dw; R.h = dh;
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
  };

  R.resize = (w, h) => {
    const pr = (typeof renderer.getPixelRatio === 'function') ? renderer.getPixelRatio() : 1;
    const sdw = Math.max(1, Math.round(w * R.renderScale));
    const sdh = Math.max(1, Math.round(h * R.renderScale));
    const bw = Math.max(1, Math.floor(sdw * pr)), bh = Math.max(1, Math.floor(sdh * pr));
    if (w === R.baseW && h === R.baseH && sdw === R.w && sdh === R.h && canvas.width === bw && canvas.height === bh) return;
    R.baseW = w; R.baseH = h;
    applyScale();
  };

  R.flushResize = () => { /* kept for surface parity; resize is synchronous */ };

  R.accumReset = () => {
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
      if (gbuffer) { gbuffer.dispose(); gbuffer = null; }
      if (splatMesh) {
        splatScene.remove(splatMesh);
        splatMesh.geometry.dispose();
        splatMesh.material.dispose();
        splatMesh = null;
      }
      if (buffers) disposeSplatBuffers(buffers);
      buffers = createSplatBuffers(cloud.count);
      fillSplatBuffers(buffers, cloud);
      if (renderer.backend && renderer.backend.isWebGLBackend === true) enableWebGLBuffers(buffers);
      sorter = createSorter({ count: cloud.count, buffers });
      const geometry = createSplatGeometry(cloud.count);
      const material = createSplatMaterial(createSplatNodes({ buffers, orderRead: sorter.sort.orderRead, u }));
      const m = new THREE.Mesh(geometry, material);
      m.frustumCulled = false;
      splatScene = new THREE.Scene();
      splatScene.add(m);
      splatMesh = m;
      /* M3 G-buffer: same geometry / order / buffers, surface-class material.
         The pipeline skips it entirely when the tier (or ?gbuf=0) disables AO. */
      gbuffer = createGBuffer(renderer, {
        geometry,
        nodes: createSplatNodes({ buffers, orderRead: sorter.sort.orderRead, u, variant: 'gbuffer' })
      });
      R._gbuffer = gbuffer;
      gbWarmed = false;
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
    /* WebGL2 fallback has no compute and a CPU sort: keep the G-buffer off
       there unless ?gbuf=1 explicitly forces it (M1.8 policy). */
    const forced = R.opts.gbuffer === 1;
    const wantGb = forced || ((R.opts.gbuffer === undefined || R.opts.gbuffer === null)
      ? (!!spec.gbuf && !isGL) : false);
    const useGb = !!gbuffer && wantGb;
    if (useGb) {
      const n = spec.aoSamples || 4;
      if (gbuffer.samples !== n) gbuffer.setSamples(n);
      const rad = spec.aoRadius || 1.2;
      if (gbuffer.radius !== rad) gbuffer.setRadius(rad);
      const asc = spec.aoScale || 1;
      if (gbuffer.aoScale !== asc) gbuffer.setAoScale(asc);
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
    const forcedBloom = R.opts.bloomMip === 1;
    const wantBloom = forcedBloom || ((R.opts.bloomMip === undefined || R.opts.bloomMip === null) ? !!spec.bloomMip : false);
    const bloomAmt = (R.features.bloom ? R.qBloom : 0) || 0;
    const useBloom = wantBloom && bloomAmt > 0;
    u.uFogScatterMix.value = useFog ? 0 : 0.58;
    await p.render({
      splatScene, cam, sorter, splatU: u, skyP: R.skyP, frame: frameFor(cam, time || 0),
      compOpts: {
        coverBoost: R.coverBoost, bloom: bloomAmt,
        w: p.targets.composite.width, h: p.targets.composite.height,
        viewMode: R.opts.viewMode || 0,
        aoStrength: useGb ? (R.opts.aoStrength === undefined ? 1 : R.opts.aoStrength) : 0,
        fogStrength: useFog ? (R.opts.fogStrength === undefined ? 1 : R.opts.fogStrength) : 0
      },
      finalOpts: {
        aa: R.opts.aa, grain: R.opts.grain,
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
        maxDist: 60
      } : null,
      /* BloomNode's blurred high-pass is roughly one thresholded mean; the
         legacy 8-tap summed 6.6 weighted taps, hence the 1.1 gain. */
      bloomMip: useBloom ? {
        strength: R.opts.bloomGain,
        radius: R.opts.bloomRadius,
        threshold: R.opts.bloomThreshold
      } : null
    });
    p.present();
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
    await R.draw(cam, time, aspect);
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
