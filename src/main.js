/* main.js — boot, realm switching, input, the frame loop.
   ESM port of js/main.js (M1.5 Task 8): ER namespace stripped, render
   facade is async (upload/draw/coverRead/benchFrame/orderRead), bench uses
   async readbacks (no GL timer queries — R.gl is null by design), selftest
   rewritten per v4 §10.3 (renderer.info + order readback + coverage + DOM).
   Query params: all legacy ones + backend/sunAzimuth/sunElevation/cover. */
import { C } from './core/index.js';
import { bus } from './core/bus.js';
import { flags } from './core/flags.js';
import { nextFrameDelay, frameDelayInputs } from './core/schedule.js';
import { sortHzFor, autoStep, benchTier, shouldBenchmark, scaleStep, scaleTargetMs } from './render/tiers.js';
import * as THREE from 'three/webgpu';
import { sdf } from './art/sdf/index.js';
import { build, sortPosition } from './gen/sample.js';
import { packCloud, compactCloud } from './gen/pack.js';
import { boundsFromCloud, fieldRes } from './gen/field.js';
import { volumeBounds, volumeDensity, sunTransmittance } from './gen/volume.js';
import { scatterDensityGPU } from './gen/fieldNode.js';
import { bakeCloudGPU } from './gen/bakeGPU.js';
import { createPool } from './gen/pool.js';
import { resolveSunDir } from './render/sky/skyParams.js';
import { camera } from './camera/camera.js';
import { init as renderInit } from './render/renderer.js';
import { UI } from './ui/ui.js';
import { MESH_SCHEMA } from './gen/meshBuilder.js';
import { CHUNK, landChunkSlots, buildLandsChunks } from './art/mesh/chunkMesh.js';
import { normalize } from './art/materials.js';
import { terrainMaskClass } from './art/mesh/terrainMesh.js';
import { SLICE_MARGIN, sliceVolumes } from './art/mesh/slice.js';
import { ERD, CAELID } from './art/mesh/landmarks.js';
import { KEEP, CITY } from './art/mesh/landmarks2.js';
import { LOWLAND, CAELID_STONE } from './art/mesh/landmarks3.js';

var qp = new URLSearchParams(location.search);
function qInt(name, fallback, lo, hi) {
  return C.parseIntStrict(qp.get(name), fallback, lo, hi);
}
function qNum(name, fallback, lo, hi) {
  if (qp.get(name) === null) return fallback;
  var n = parseFloat(qp.get(name));
  if (!isFinite(n)) n = fallback;
  return C.clamp(n, lo, hi);
}
function qFloat(name) {
  return C.parseNumStrict(qp.get(name));
}
var Q = {
  realm: qp.get('realm'),
  seed: qp.get('seed'),
  /* Hybrid repr opt-in: ?repr=hybrid draws a mesh scene with the splats;
     any other value (or the absent param) stays pure splat. */
  repr: qp.get('repr') === 'hybrid' ? 'hybrid' : 'splat',
  count: qInt('count', null, 50000, 900000),
  px: qInt('px', null, 2, 8),
  freeze: qp.get('freeze') === '1',
  autostart: qp.get('autostart') === '1',
  quality: qInt('quality', null, 0, 4),
  bench: qp.get('bench') === '1',
  benchFrames: qInt('benchFrames', 240, 1, 2000),
  cover: qp.get('cover') === '1',
  view: qp.get('view') || 'normal',
  shot: qp.get('shot'),
  sort: qp.get('sort') !== 'off',
  sortHz: qInt('sortHz', 15, 4, 60),
  debug: qp.get('debug') === '1',
  selftest: qp.get('selftest') === '1',
  orient: qp.get('orient') !== '0',
  fog2: qp.get('fog2') !== '0',
  dof: qp.get('dof') !== '0',
  bloom: qp.get('bloom') !== '0',
  aa: qp.get('aa') !== '0',
  grain: qp.get('grain') !== '0',
  vignette: qp.get('vignette') !== '0',
  grade: qp.get('grade') !== '0',
  far: qp.get('far') !== '0',
  terrain: qp.get('terrain') !== '0',
  yaw: qFloat('yaw'),
  pitch: qFloat('pitch'),
  dist: (function () { var d = qFloat('dist'); return (d !== null && d > 0) ? d : null; })(),
  gain: (function () { var v = qFloat('gain'); return v === null ? null : C.clamp(v, 0.5, 2.5); })(),
  back: qp.get('back') === '1' ? 1 : qp.get('back') === '0' ? 0 : null,
  dens: qp.get('dens') === '1' ? 1 : qp.get('dens') === '0' ? 0 : null,
  comp: qp.get('comp') === '1' ? 1 : qp.get('comp') === '0' ? 0 : null,
  ofloor: (function () { var v = qFloat('ofloor'); return v === null ? null : C.clamp(v, 0.3, 0.7); })(),
  cb: (function () { var v = qFloat('cb'); return v === null ? null : C.clamp(v, 1.0, 2.5); })(),
  surf: qp.get('surf') === 'smooth' ? 'smooth' : 'classic',
  backend: qp.get('backend') === 'webgl' ? 'webgl' : qp.get('backend') === 'webgpu' ? 'webgpu' : null,
  bake: (function () { var b = qp.get('bake'); return b === 'cpu' || b === 'gpu' || b === 'both' ? b : null; })(),
  sunAzimuth: qFloat('sunAzimuth'),
  sunElevation: qFloat('sunElevation'),
  workers: qp.get('workers') === 'off' ? 0 : 1,
  /* M3 screen-space AO: ?gbuf=1|0 forces the G-buffer/GTAO pass on or off
     (default follows the tier); ?ao=0..1 scales how much AO darkens colour. */
  gbuf: qp.get('gbuf') === '1' ? 1 : qp.get('gbuf') === '0' ? 0 : null,
  ao: (function () { var v = qFloat('ao'); return v === null ? null : C.clamp(v, 0, 1); })(),
  /* M3.3 volumetric sun in-scatter / M3.4 mip-chain bloom: follow the tier
     unless forced. */
  fog: qp.get('fog') === '1' ? 1 : qp.get('fog') === '0' ? 0 : null,
  fogStrength: (function () { var v = qFloat('fogStrength'); return v === null ? null : C.clamp(v, 0, 4); })(),
  bloomMip: qp.get('bloomMip') === '1' ? 1 : qp.get('bloomMip') === '0' ? 0 : null,
  /* M4.7 GPU particles: ?particles=0|1|rain|ember|dust (1 = on following the
     tier; a kind string picks the kind at the tier count). A positive
     integer is also accepted as an explicit count. Default null = follow
     the tier. Bench/cover/selftest force it off at boot (below). */
  particles: (function () {
    var v = qp.get('particles');
    if (v === null) return null;
    if (v === 'rain' || v === 'ember' || v === 'dust') return v;
    var n = parseInt(v, 10);
    return isFinite(n) && String(n) === v.trim() ? n : null;
  })()
};

/* Lands single-map navigation: the app always boots the combined `lands`
   scene; the old per-realm scenes survive only as legacy URL aliases. The
   four lands shots ARE the old realm switcher (keys 1-4, dock, drawer). */
var REGION_SHOTS = ['overview', 'erdtree', 'limgrave', 'caelid'];
var LEGACY_REALMS = ['erdtree', 'limgrave', 'caelid'];

function legacyRegion(realmParam) {
  return LEGACY_REALMS.indexOf(realmParam) >= 0 ? realmParam : null;
}

/* Map any shot name (new or legacy) to a lands shot. `detail` was the old
   per-realm close shot, so it resolves to the region named by ?realm=
   (erdtree when no region was given); hero/wide were establishing shots. */
function mapShot(name, realmParam) {
  var region = legacyRegion(realmParam);
  if (!name) return region || 'overview';
  if (REGION_SHOTS.indexOf(name) >= 0) return name;
  if (name === 'hero' || name === 'wide') return 'overview';
  if (name === 'detail') return region || 'erdtree';
  return 'overview';
}

function initialShotFromQuery() {
  /* Explicit ?shot= wins (mapped); otherwise a legacy ?realm=<region> boots
     straight into that region's shot. Invalid shot names -> overview. */
  if (qp.get('shot') !== null) return mapShot(Q.shot, Q.realm);
  return legacyRegion(Q.realm) || 'overview';
}

/* Scene-aware validation: map legacy names, then fall back to the scene's
   establishing shot (overview on lands, hero on the old small scenes). */
function resolveShotName(scene, name, realmParam) {
  var mapped = mapShot(name, realmParam);
  if (!scene || !scene.shots) return mapped;
  if (scene.shots[mapped]) return mapped;
  if (scene.shots.overview) return 'overview';
  if (scene.shots.hero) return 'hero';
  return Object.keys(scene.shots)[0];
}

/* Ground-only ROI (normalized, origin bottom-left) used by the coverage
   metric. Keep this in sync with baselines/roi.json. */
var COVER_ROI = {
  erdtree: [0.20, 0.28, 0.80, 0.48],
  limgrave: [0.20, 0.28, 0.80, 0.48],
  caelid: [0.20, 0.28, 0.80, 0.48],
  lands: [0.22, 0.30, 0.78, 0.50]
};

var app = {
  state: 'boot', realm: 'lands', seed: 'aster', shot: 'overview',
  count: 600000, time: 0, paused: false, ready: false,
  buildToken: 0, pending: null,
  fps: 0, frameMs: 16.7, genMs: 0, sortMs: 0,
  dirtySort: true, lastStats: 0, lastAutoAt: 0, autoQuality: true, lowFor: 0, highFor: 0,
  needsDraw: true, countTimer: 0, lastSoftDraw: 0, didBenchmark: false,
  scaleElapsed: 0, scaleCooldown: 0, lastScaleAt: 0,
  bakePref: 'gpu', debugView: false,
  cache: {}, cacheOrder: []
};

var R, cam, S, canvas, lastT = 0, lastSort = 0, relayoutPending = false;
var buildQueue = null;
/* The orbit rig (camera.create) is a plain object; the render facade needs a
   real THREE camera. threeCam mirrors the rig and is synced before every
   facade call. */
var threeCam = null;
function syncCam() {
  var eye = cam.eye();
  threeCam.position.set(eye[0], eye[1], eye[2]);
  threeCam.up.set(0, 1, 0);
  threeCam.lookAt(cam.target[0], cam.target[1], cam.target[2]);
  var aspect = R && R.h ? R.w / R.h : (window.innerWidth / Math.max(1, window.innerHeight));
  if (threeCam.aspect !== aspect) {
    threeCam.aspect = aspect;
    threeCam.updateProjectionMatrix();
  }
  threeCam.updateMatrixWorld();
  threeCam.target = cam.target;
  return threeCam;
}
flags.far = Q.far;
flags.terrain = Q.terrain;
flags.fog2 = Q.fog2;
flags.orient = Q.orient;
flags.softshadow = qp.get('softshadow') !== '0';

function focusFor(scene, preset) {
  var anchor = preset.focus && scene.anchors ? scene.anchors[preset.focus] : null;
  if (!anchor || !cam) return null;
  var cp = Math.cos(preset.pitch), sp = Math.sin(preset.pitch);
  var ex = preset.target[0] + preset.dist * cp * Math.sin(preset.yaw);
  var ey = preset.target[1] + preset.dist * sp;
  var ez = preset.target[2] + preset.dist * cp * Math.cos(preset.yaw);
  return Math.hypot(anchor[0] - ex, anchor[1] - ey, anchor[2] - ez);
}

/* Large-world LOD: lands (radius > 30) forces the chunked far prefix on
   (q2-q4); lodDist scales with the shot distance so overview (dist ~90 ->
   ~144) stays full-footprint while region shots (~70-90) downscale the
   distant realms. Small old realms keep undefined -> tier default. */
function applyShotLod(scene, preset) {
  R.opts.lodDist = Math.max(45, Math.round((preset.dist || 0) * 1.6));
  R.opts.lod = (scene.bounds && scene.bounds.radius > 30) ? 1 : undefined;
}

function applyShot(scene, name, ms) {
  if (!cam) return;
  name = resolveShotName(scene, name, Q.realm);
  app.shot = name;
  var preset = camera.resolveShot(scene, name, R && R.h ? R.w / R.h : 1.6);
  cam.maxDist = preset.maxDist;
  if (ms > 0) cam.reset(preset, ms);
  else cam.snap(preset);
  R.opts.focusDistance = focusFor(scene, preset);
  R.opts.shotDof = preset.dof === undefined ? 1 : preset.dof;
  applyShotLod(scene, preset);
  app.dirtySort = true;
  app.needsDraw = true;
  if (UI && UI.setShot) UI.setShot(name);
  if (typeof wakeLoop === 'function') wakeLoop();
}

function cycleShot() {
  var scene = sdf.scenes[app.realm];
  var names = Object.keys(scene.shots);
  var idx = names.indexOf(app.shot);
  bus.emit('shot', names[(idx + 1) % names.length]);
}

/* ---------------- boot ---------------- */
async function boot() {
  canvas = document.getElementById('view');
  S = UI.init();
  /* Single-map app: always the combined lands scene. Legacy ?realm=<region>
     URLs land on lands at that region's shot (see initialShotFromQuery). */
  app.realm = 'lands';
  app.shot = initialShotFromQuery();
  if (Q.seed) app.seed = Q.seed;
  if (Q.count) app.count = Q.count;
  if (Q.px) S.px = Q.px;
  UI.setSeed(app.seed);
  UI.setCount(app.count);
  UI.setRealm(app.realm);
  UI.setShot(app.shot);
  /* v4 M2.4 default flip: no ?bake boots on gpu (cpu/gpu hash-equal to 4dp,
     M2). Explicit ?bake=cpu|gpu|both always wins; loadCloud forces cpu on
     the WebGL2 fallback (no compute), whatever the pref. Bench/cover/
     selftest share this pref: explicit follows the flag, absent follows the
     new gpu default (their build is the same loadCloud path). */
  app.bakePref = Q.bake || 'gpu';
  UI.setBake(app.bakePref);

  try {
    R = await renderInit(canvas, { backend: Q.backend });
  } catch (e) {
    document.getElementById('load-msg').textContent = 'webgpu unavailable — ' + e.message;
    return;
  }

  var initialQuality;
  if (Q.quality !== null) {
    initialQuality = Q.quality;
    app.autoQuality = false;
  } else if (R.isSoftware) {
    initialQuality = 0;
    app.autoQuality = false;
  } else {
    initialQuality = window.innerWidth >= 1100 ? 3 : 2;
  }
  /* WebGL2 fallback caps at tier 2 (M1.8); the facade clamps too, this keeps
     the boot label honest without a relayout round-trip. */
  if (R.diagnose().backend === 'webgl2') initialQuality = Math.min(initialQuality, 2);
  R.setQuality(initialQuality);
  R.opts.viewMode = Q.view === 'normals' ? 1 : Q.view === 'ao' ? 2 : Q.view === 'depth' ? 3 : Q.view === 'cover' ? 4 : 0;
  app.debugMode = R.opts.viewMode;
  app.debugView = R.opts.viewMode > 0;
  if (UI.setDebugView) UI.setDebugView(R.opts.viewMode);
  var startPixel = qp.get('pa') === '1';
  var startDitherAmount = qNum('dith', 0.6, 0, 1);
  var startDither = startPixel && startDitherAmount > 0;
  UI.setPixelMode(startPixel);
  UI.setDither(startDither, startDitherAmount);
  UI.setScaleLabel(startPixel, R.quality, S.px);
  S.pixelArt = startPixel;
  S.ditherOn = startDither;
  S.ditherAmount = startDitherAmount;
  R.opts.pixelArt = startPixel ? 1 : 0;
  R.opts.dither = startDither ? startDitherAmount : 0;
  if (qp.get('fade')) R.opts.fade = qNum('fade', 1, 0, 1);
  if (!Q.dof) R.features.dof = 0;
  if (!Q.bloom) R.features.bloom = 0;
  if (Q.gain !== null) R.opts.solidGain = Q.gain;
  if (Q.back !== null) R.opts.back = Q.back;
  if (Q.dens !== null) R.opts.dens = Q.dens;
  if (Q.comp !== null) R.opts.comp = Q.comp;
  if (Q.ofloor !== null) R.opts.oriFloor = Q.ofloor;
  if (Q.cb !== null) R.opts.coverBoost = Q.cb;
  R.opts.surf = Q.surf;
  R.coverBoost = R.opts.coverBoost;
  if (!Q.orient) R.opts.orient = 0;
  if (!Q.aa) R.opts.aa = 0;
  if (!Q.grain) R.opts.grain = 0;
  if (!Q.vignette) R.opts.vignette = 0;
  if (Q.gbuf !== null) R.opts.gbuffer = Q.gbuf;
  if (Q.ao !== null) R.opts.aoStrength = Q.ao;
  if (Q.fog !== null) R.opts.fog = Q.fog;
  if (Q.fogStrength !== null) R.opts.fogStrength = Q.fogStrength;
  if (Q.bloomMip !== null) R.opts.bloomMip = Q.bloomMip;
  if (Q.particles !== null) R.opts.particles = Q.particles;
  /* Cover / bench / selftest paths never run particles (M4.7 gate rule):
     their metrics must stay particle-free regardless of ?particles. */
  if (Q.bench || Q.cover || Q.selftest) R.opts.particles = 0;
  if (Q.freeze) R.opts.animate = 0;
  if (Q.sunAzimuth !== null || Q.sunElevation !== null) {
    /* Movable sun lands with M2a (bake + sky share the sun); parsed here so
       ?sunAzimuth/?sunElevation links are stable, no visual effect yet. */
    app.sunOverride = { azimuth: Q.sunAzimuth, elevation: Q.sunElevation };
  }

  var scene = sdf.scenes[app.realm];
  var initialAspect = window.innerWidth / Math.max(1, window.innerHeight);
  app.shot = resolveShotName(scene, app.shot, Q.realm);
  var initialShot = camera.resolveShot(scene, app.shot, initialAspect);
  cam = camera.create(initialShot);
  cam.maxDist = initialShot.maxDist;
  threeCam = new THREE.PerspectiveCamera(
    camera.FOV * 180 / Math.PI,
    window.innerWidth / Math.max(1, window.innerHeight),
    camera.NEAR, camera.FAR);
  window.__app.camera = cam;
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  cam.auto = !Q.freeze && !reduceMotion;
  cam.paused = Q.freeze;
  if (Q.bench) {
    app.autoQuality = false;
    app.paused = true;
    cam.auto = false;
    cam.paused = true;
  }
  if (Q.freeze) app.paused = true;
  if (!cam.auto) {
    S.autoOrbit = false;
    var tr = document.getElementById('t-rotate');
    tr.classList.remove('on');
    tr.setAttribute('aria-pressed', 'false');
  }
  if (Q.yaw !== null) cam.yaw = Q.yaw;
  if (Q.pitch !== null) cam.pitch = Q.pitch;
  if (Q.dist !== null) { cam.dist = Q.dist; cam.tDist = Q.dist; }
  var hasCameraOverride = Q.yaw !== null || Q.pitch !== null || Q.dist !== null;

  wireInput();
  relayout();
  if (!hasCameraOverride) applyShot(scene, app.shot, 0);
  else {
    R.opts.focusDistance = focusFor(scene, initialShot);
    applyShotLod(scene, initialShot);
  }

  UI.showLoading('KINDLING THE ERDTREE', 'reading the golden order');
  UI.progress(0.02, 'reading the golden order', scene.sub);

  startBuildQueue();

  if (Q.debug) {
    UI.debug(R.diagnose().backend + ' · ' + R.renderer, true);
  }

  /* bus wiring */
  bus.on('realm', function (id) {
    /* Region jump: the old realm ids are lands shots now, so this is a pure
       camera move (no rebuild). The UI no longer emits 'realm'; legacy
       keyboard/programmatic emitters keep working through here. */
    if (LEGACY_REALMS.indexOf(id) < 0) return;
    var sc = sdf.scenes[app.realm];
    if (!sc || !sc.shots || !sc.shots[id]) return;
    applyShot(sc, id, Q.freeze ? 0 : 600);
  });
  bus.on('shot', function (name) {
    var sc = sdf.scenes[app.realm];
    /* `detail` from the bus resolves against the region we're standing in. */
    var region = legacyRegion(Q.realm);
    if (!region && REGION_SHOTS.indexOf(app.shot) >= 0 && app.shot !== 'overview') region = app.shot;
    applyShot(sc, resolveShotName(sc, name, region), Q.freeze ? 0 : 600);
  });
  bus.on('seed', function (v) { requestBuild({ seed: v }); });
  bus.on('param', function (p) {
    if (p.key === 'size') { R.splatScale = p.value; app.dirtySort = true; app.needsDraw = true; wakeLoop(); }
    else if (p.key === 'px') { S.px = p.value; app.autoQuality = false; queueRelayout(); }
    else if (p.key === 'ditherAmount') {
      S.ditherAmount = p.value;
      R.opts.dither = (S.ditherOn && S.pixelArt) ? p.value : 0;
      app.needsDraw = true; wakeLoop();
    } else if (p.key === 'count') {
      S.count = p.value;
      app.count = p.value;
      clearTimeout(app.countTimer);
      if (buildQueue && buildQueue.state.building) {
        requestBuild({ count: p.value });
      } else {
        app.countTimer = setTimeout(function () {
          requestBuild({ count: app.count });
        }, 320);
      }
    } else if (p.key === 'quality') {
      var nq = Math.max(0, Math.min(4, p.value | 0));
      R.setQuality(nq);
      app.autoQuality = false;
      UI.setQuality(R.quality); /* display the applied tier (WebGL caps at 2) */
      UI.setScaleLabel(S.pixelArt, R.quality, S.px);
      queueRelayout();
    } else if (p.key === 'bake') {
      if (p.value === 'cpu' || p.value === 'gpu' || p.value === 'both') {
        app.bakePref = p.value;
        UI.setBake(p.value);
        /* Baked light is cloud content: never serve a stale-mode cloud. */
        app.cache = {};
        app.cacheOrder = [];
        requestBuild({});
      }
    } else if (p.key === 'sunAzimuth' || p.key === 'sunElevation') {
      /* Movable sun (M2a): bake + sky share the sun via currentSunDir().
         Debounced like count changes; the newest intent wins. */
      app.sunOverride = app.sunOverride || {};
      if (p.key === 'sunAzimuth') app.sunOverride.azimuth = p.value;
      else app.sunOverride.elevation = p.value;
      clearTimeout(app.sunTimer);
      app.sunTimer = setTimeout(function () { requestBuild({}); }, 320);
    } else if (p.key === 'particles') {
      /* M4.7: value is 0|1|count|'rain'|'ember'|'dust'|{kind,count}.
         The object form goes through R.setParticles (imperative create);
         scalars set the opts field the draw resolves. */
      if (p.value && typeof p.value === 'object') {
        if (R.setParticles) R.setParticles(p.value);
      } else {
        R.opts.particles = p.value;
      }
      app.needsDraw = true;
      wakeLoop();
    } else if (p.key === 'debugView') {
      /* M3 欠账: debug views 0-4 (0 = beauty, 1 normals, 2 ao, 3 depth,
         4 cover) driven by the drawer button instead of ?view= only. */
      var mode = Math.max(0, Math.min(4, p.value | 0));
      app.debugView = mode > 0;
      app.debugMode = mode;
      R.opts.viewMode = mode;
      app.needsDraw = true;
      if (R.accumReset) R.accumReset();
      wakeLoop();
    }
  });
  bus.on('toggle', function (t) {
    if (t.key === 'pixelArt') {
      S.pixelArt = t.value;
      R.opts.pixelArt = t.value ? 1 : 0;
      R.opts.dither = (t.value && S.ditherOn) ? S.ditherAmount : 0;
      UI.setPixelMode(t.value);
      UI.setDither(S.ditherOn, S.ditherAmount);
      UI.setScaleLabel(t.value, R.quality, S.px);
      app.needsDraw = true;
      queueRelayout();
    } else if (t.key === 'splatView') {
      R.opts.splatView = t.value ? 1 : 0; app.needsDraw = true; wakeLoop();
    } else if (t.key === 'animate') {
      R.opts.animate = t.value ? 1 : 0; app.needsDraw = true; wakeLoop();
    } else if (t.key === 'autoOrbit') {
      cam.auto = t.value; app.needsDraw = true; wakeLoop();
    } else if (t.key === 'ditherOn') {
      S.ditherOn = t.value;
      R.opts.dither = (t.value && S.pixelArt) ? S.ditherAmount : 0;
      app.needsDraw = true; wakeLoop();
    }
    /* No `toggle debugView` branch on purpose: the drawer button emits
       `param debugView` (0..4) and nothing emits the boolean toggle. Keeping a
       second writer of R.opts.viewMode only risks the two fighting. */
  });
  bus.on('action', function (a) {
    if (a === 'reset') {
      applyShot(sdf.scenes[app.realm], app.shot, 650);
      app.dirtySort = true; app.needsDraw = true; wakeLoop();
    } else if (a === 'relayout') queueRelayout();
  });
  bus.on('contextlost', function () {
    UI.showContextLost(true);
  });
  bus.on('contextrestored', async function () {
    UI.showContextLost(false);
    if (R && R.cloud) {
      R.applySky(sdf.scenes[app.realm], currentSunDir());
      await R.upload(R.cloud, syncCam());
      relayout();
    }
    app.dirtySort = true;
    app.needsDraw = true;
    wakeLoop();
  });
}

/* ---------------- build ---------------- */
function cacheKey(realm, seed, count) {
  // Baked light is cloud content: the key must include everything the bake
  // depends on (mode + effective sun), or a sun drag would serve the stale
  // cloud while the sky uniforms move on (silent half-working sun). The mode
  // segment is also what makes the cpu->gpu default flip safe: a gpu-keyed
  // lookup can never serve a cpu-baked cloud (and vice versa), so no cache
  // clearing is needed beyond the mode-switch clear below.
  var sun = currentSunDir();
  var sunKey = sun ? sun.map(function (v) { return Math.round(v * 1000) / 1000; }).join(',') : '';
  /* repr is cloud content: the hybrid cloud is quota-reallocated, masked and
     compacted, so the two representations must never share a cache entry. */
  return [realm, seed, count, app.bakePref || 'gpu', sunKey, Q.repr].join('|');
}

function cacheCloud(req, cloud) {
  var key = cacheKey(req.realm, req.seed, req.count);
  if (app.cache[key]) return;
  app.cache[key] = cloud;
  app.cacheOrder.push(key);
  while (app.cacheOrder.length > 3) delete app.cache[app.cacheOrder.shift()];
}

/* M-hybrid mesh cache: independent of the cloud cache (which is keyed per
   repr, see cacheKey). The mesh depends only on realm/seed/schema, so a
   single slot is enough. */
var meshCache = { key: '', data: null };
function loadMesh(req) {
  var key = [req.realm, req.seed, MESH_SCHEMA].join('|');
  if (meshCache.key === key && meshCache.data) return meshCache.data;
  var data = buildLandsChunks({ scene: sdf.scenes[req.realm], seed: req.seed });
  meshCache = { key: key, data: data };
  return data;
}
/* Never let a mesh failure break a build: hybrid simply degrades to splats. */
function safeMesh(req) {
  if (Q.repr !== 'hybrid') return null;
  try {
    return loadMesh(req);
  } catch (e) {
    try { UI.debug('mesh build failed: ' + (e && e.message || e), true); } catch (ignore) { /* ignore */ }
    return null;
  }
}

function loadCloud(req, token) {
  var key = cacheKey(req.realm, req.seed, req.count);
  var scene = sdf.scenes[req.realm];
  /* Hybrid: build the slice mesh first. Only a mesh that actually built may
     mask the cloud — masking first would leave permanent holes if the mesh
     then failed. */
  var mesh = safeMesh(req);
  if (app.cache[key]) return Promise.resolve({ cloud: app.cache[key], genMs: 0, mesh: mesh });

  var t0 = C.now();
  var sunDir = currentSunDir();
  var bakeMode = app.bakePref || 'gpu';
  /* No compute on the WebGL fallback (Review Focus): silently stay on cpu.
     This guard covers the new gpu default as well as explicit ?bake=gpu|both
     — WebGL must never take the gpu path. */
  if (R && R.diagnose && R.diagnose().backend === 'webgl2') bakeMode = 'cpu';
  var onProgress = function (p, i) {
    // A superseded build must never move the loading bar for the newest intent.
    if (!buildQueue || token !== buildQueue.state.token) return;
    var emit = scene.emit[Math.min(i, scene.emit.length - 1)];
    var label = p >= 0.999 ? 'first light'
      : 'sampling ' + (emit ? emit.name.replace(/([A-Z])/g, ' $1').toLowerCase().trim() : 'the field');
    UI.progress(0.04 + p * 0.93, label, scene.sub);
  };
  var bopts = { bake: bakeMode === 'both' ? 'both' : 'cpu', sunDir: sunDir, hybrid: Q.repr === 'hybrid' };
  return runBuild(scene, req.seed, req.count, onProgress, bopts).then(function (cloud) {
    if (bakeMode === 'cpu') return { cloud: cloud, genMs: C.now() - t0, mesh: mesh };
    return gpuBakeFlow(scene, cloud, req, sunDir, onProgress, bakeMode === 'both').then(function (res) {
      return { cloud: res.cloud, genMs: C.now() - t0, mesh: mesh };
    });
  });
}

/* M2c worker pool: shared builders, ordered splice, hash-identical.
   Falls back to inline single-threaded build on any failure (and when
   ?workers=off). Pool construction cost is paid once and amortized. */
var genPool = null;
function realSpawn(task) {
  return new Promise(function (resolve, reject) {
    var w;
    try {
      w = new Worker(new URL('./gen/worker.js', import.meta.url), { type: 'module' });
    } catch (e) {
      reject(e);
      return;
    }
    w.onmessage = function (ev) { resolve(ev.data); try { w.terminate(); } catch (ignore) { /* noop */ } };
    w.onerror = function (e) { try { w.terminate(); } catch (ignore) { /* noop */ } reject(e); };
    w.postMessage(task);
  });
}
function runBuild(scene, seed, count, onProgress, opts) {
  if (Q.workers && typeof Worker !== 'undefined') {
    try {
      if (!genPool) genPool = createPool({ workers: 4, spawn: realSpawn });
      return genPool.build(scene, seed, count, onProgress, opts).catch(function () {
        return build(scene, seed, count, onProgress, opts);
      });
    } catch (e) { /* fall through to inline */ }
  }
  return build(scene, seed, count, onProgress, opts);
}

/* M2 one-pass: CPU build() records the hash first; the GPU only overwrites the
   display col (plus ao = ao*sh for the debug views). forCompare (both-mode):
   display the CPU reference, record full diffs. */
async function gpuBakeFlow(scene, cloudA, req, sunDir, onProgress, forCompare) {
  var packed = packCloud(cloudA);
  var bounds = boundsFromCloud(cloudA, 2.0);
  var fres = fieldRes(bounds);
  var grid = await scatterDensityGPU(R.three,
    { center: packed.center, rad: cloudA.rad, alp: cloudA.alp }, bounds, fres);
  var gpu = await bakeCloudGPU(R.three, packed, grid, bounds, fres, {
    sunDir: sunDir, gainG: 1, aoAmt: scene.aoAmt === undefined ? 1 : scene.aoAmt,
    lc: C.hexLin(scene.lightCol || '#ffffff'),
    ac: C.hexLin(scene.ambient || '#333333'),
    weatherOn: scene.weather ? 1 : 0,
    weatherMoss: scene.weather && scene.weather.mossColor ? C.hexLin(scene.weather.mossColor) : null,
    weatherDust: scene.weather && scene.weather.dustColor ? C.hexLin(scene.weather.dustColor) : null,
    dust: scene.weather ? scene.weather.dust : 0
  });
  if (forCompare) {
    window.__bakediff = diffCloudsFull(cloudA, gpu);
    return { cloud: cloudA, diff: window.__bakediff };
  }
  var ao = new Float32Array(gpu.ao.length);
  for (var i = 0; i < ao.length; i++) ao[i] = gpu.ao[i] * gpu.sh[i];
  var display = Object.assign({}, cloudA, { col: gpu.col, ao: ao, hash: cloudA.hash });
  window.__bakediff = diffClouds(cloudA, gpu);
  return { cloud: display, diff: window.__bakediff };
}

/* Mask-aware bake stats shared by the both/gpu diffs. Per-point masks come
   from cloudA.bakeAux: [localWet, noAO, shadow, dbl]. Color over ALL points
   (no sampling); ao diffs only over noAO=0 points (needs a.aoCPU, i.e. both
   mode); sh diffs only over shadow=1 points. Masked points must read exactly
   1 (noAOAoMax/nonShadowShMax). gpu mode has no CPU reference: ao/sh means
   stay 0, mask maxes and counts still apply. */
function bakeStats(a, gpu) {
  var gcount = (gpu && gpu.count) || a.count;
  var n = Math.min(a.count, gcount);
  var diffs = [], sum = 0;
  var aoSum = 0, aoN = 0;
  var shSum = 0, shN = 0;
  var noAOCount = 0, shadowCount = 0;
  var noAOAoMax = 0, nonShadowShMax = 0;
  for (var i = 0; i < n; i++) {
    var noAO = a.bakeAux[i * 4 + 1] > 0.5;
    var shadow = a.bakeAux[i * 4 + 2] > 0.5;
    if (noAO) {
      noAOCount++;
      var m1 = Math.abs(gpu.ao[i] - 1);
      if (m1 > noAOAoMax) noAOAoMax = m1;
    } else if (a.aoCPU) {
      var da = Math.abs(a.aoCPU[i] - gpu.ao[i]);
      aoSum += da; aoN++;
    }
    if (shadow) {
      shadowCount++;
      if (a.shCPU) {
        var ds = Math.abs(a.shCPU[i] - gpu.sh[i]);
        shSum += ds; shN++;
      }
    } else {
      var m2 = Math.abs(gpu.sh[i] - 1);
      if (m2 > nonShadowShMax) nonShadowShMax = m2;
    }
    var dc = (Math.abs(a.col[i * 3] - gpu.col[i * 3]) +
      Math.abs(a.col[i * 3 + 1] - gpu.col[i * 3 + 1]) +
      Math.abs(a.col[i * 3 + 2] - gpu.col[i * 3 + 2])) / 3;
    sum += dc;
    diffs.push(dc);
  }
  diffs.sort(function (x, y) { return x - y; });
  return {
    count: n,
    meanAbs: diffs.length ? sum / diffs.length : 0,
    p95: diffs.length ? diffs[Math.floor(diffs.length * 0.95)] : 0,
    aoMean: aoN ? aoSum / aoN : 0,
    shMean: shN ? shSum / shN : 0,
    excludedFAR: noAOCount,
    noAOCount: noAOCount,
    shadowCount: shadowCount,
    noAOAoMax: noAOAoMax,
    nonShadowShMax: nonShadowShMax
  };
}

function diffCloudsFull(a, gpu) {
  var s = bakeStats(a, gpu);
  s.mode = 'both';
  return s;
}

function diffClouds(a, gpu) {
  var s = bakeStats(a, gpu);
  s.mode = 'gpu';
  return s;
}

/* Effective sun dir shared by bake (B.L), sky uniforms and transmittance. */
function currentSunDir() {
  var scene = sdf.scenes[app.realm];
  return resolveSunDir(scene, app.sunOverride);
}

/* M3.2 sun-transmittance volume. The density grid only depends on geometry
   (realm/seed/count), so it survives a sun drag; only tau is recomputed. */
var volumeCache = { key: '', grid: null, bounds: null };
function sunVolumeFor(scene, cloud, sunDir, req) {
  var key = [req.realm, req.seed, req.count].join('|');
  if (volumeCache.key !== key) {
    var packed = packCloud(cloud);
    var b = volumeBounds(scene);
    volumeCache = {
      key: key,
      bounds: b,
      grid: volumeDensity({ center: packed.center, rad: cloud.rad, alp: cloud.alp }, b)
    };
  }
  var g = volumeCache.grid;
  var T = sunTransmittance(g.field, { nx: g.nx, ny: g.ny, nz: g.nz }, volumeCache.bounds, sunDir);
  return { field: g.field, T: T, nx: g.nx, ny: g.ny, nz: g.nz, bounds: volumeCache.bounds };
}

function fadeIn() {
  var t0 = C.now();
  (function step() {
    var k = Math.min(1, (C.now() - t0) / 200);
    R.opts.fade = 0.25 + 0.75 * k;
    if (k < 1) requestAnimationFrame(step);
  })();
}

/* Hybrid splat mask: hide every splat the mesh replaces, so the same surface
   is never drawn twice. Runs once per cloud after R.setMesh actually built
   the mesh (a mesh that failed leaves the cloud untouched) and before upload;
   applyCloud then compacts the zeroed points away.
   Terrain: inside a land-chunk cell (plus the 0.3 m chunk margin) AND a
   terrain material AND on the ground surface AND on land (coast-clipped quads
   have no mesh standing in for them). Materials shared with architecture
   (STONE_DK/STONE/BONE/PALE/RUST) only count when the splat faces up, so walls and
   ribs stay splats.
   Props: the slice wall/tower/boulder/tree volumes (shared with grassMesh via
   sliceVolumes), the Caelid cluster, and the Erdtree trunk (height-dependent
   radius mirroring the tapered mesh) + root skirt, bark materials only so the
   canopy and boughs stay splats. The counts ride on the cloud for the cache. */
var ERD_BARK_BASES = ['BARK', 'BARK_DK', 'GOLD'];
var KEEP_BASES = ['STONE', 'STONE_DK', 'WET_STONE', 'ROOF', 'WINDOW', 'CLOTH'];
var CITY_BASES = ['STONE', 'STONE_DK', 'WET_STONE', 'ROOF', 'WINDOW', 'GOLD'];
var STONE_BASES = ['STONE', 'STONE_DK', 'WET_STONE', 'RUST'];
/* Splat materials that read as tree canopy/foliage volumes: clustered into
   coarse shadow proxy spheres so splat canopies cast a sun shadow. */
var CANOPY_BASES = ['CANOPY', 'LEAF', 'LEAF_CLUSTER', 'PINE', 'PINE_HI'];
function applyMeshMask(cloud, scene) {
  var table = normalize(scene.mats);
  var lvl = new Uint8Array(table.list.length);
  var erdLvl = new Uint8Array(table.list.length);
  var leafLvl = new Uint8Array(table.list.length);
  var farLvl = new Uint8Array(table.list.length);
  var keepLvl = new Uint8Array(table.list.length);
  var cityLvl = new Uint8Array(table.list.length);
  var stoneLvl = new Uint8Array(table.list.length);
  var deadLvl = new Uint8Array(table.list.length);
  for (var ti = 0; ti < table.list.length; ti++) {
    var base = table.list[ti].key.split('@')[0];
    lvl[table.list[ti].id] = terrainMaskClass(base);
    if (ERD_BARK_BASES.indexOf(base) >= 0) erdLvl[table.list[ti].id] = 1;
    if (CANOPY_BASES.indexOf(base) >= 0) leafLvl[table.list[ti].id] = 1;
    if (base === 'FAR' || base === 'FAR_DEEP') farLvl[table.list[ti].id] = 1;
    if (KEEP_BASES.indexOf(base) >= 0) keepLvl[table.list[ti].id] = 1;
    if (CITY_BASES.indexOf(base) >= 0) cityLvl[table.list[ti].id] = 1;
    if (STONE_BASES.indexOf(base) >= 0) stoneLvl[table.list[ti].id] = 1;
    if (base === 'ROT_BARK') deadLvl[table.list[ti].id] = 1;
  }
  var M = SLICE_MARGIN;
  var ground = scene.ground;

  /* Land chunks as a numeric grid: the per-point gate is two floors and an
     array read instead of building a key string per cell. */
  var slots = landChunkSlots(scene);
  var minI = Infinity, maxI = -Infinity, minJ = Infinity, maxJ = -Infinity;
  for (var s = 0; s < slots.length; s++) {
    if (slots[s].i < minI) minI = slots[s].i;
    if (slots[s].i > maxI) maxI = slots[s].i;
    if (slots[s].j < minJ) minJ = slots[s].j;
    if (slots[s].j > maxJ) maxJ = slots[s].j;
  }
  var gridW = maxI - minI + 1, gridH = maxJ - minJ + 1;
  var cellGrid = new Uint8Array(gridW * gridH);
  for (s = 0; s < slots.length; s++) cellGrid[(slots[s].i - minI) * gridH + (slots[s].j - minJ)] = 1;

  /* Slice prop volumes (slice.js, shared with grassMesh) + their union bbox. */
  var sv = sliceVolumes(scene);
  var wall = sv.wall, tower = sv.tower, rock = sv.rock, trunk = sv.trunk;
  var spX0 = Math.min(wall.x0, tower.x - tower.r, rock.x - rock.r, trunk.x - trunk.r);
  var spX1 = Math.max(wall.x1, tower.x + tower.r, rock.x + rock.r, trunk.x + trunk.r);
  var spZ0 = Math.min(wall.z0, tower.z - tower.r, rock.z - rock.r, trunk.z - trunk.r);
  var spZ1 = Math.max(wall.z1, tower.z + tower.r, rock.z + rock.r, trunk.z + trunk.r);
  var spY0 = Math.min(wall.y0, tower.y0, rock.cy - rock.r, trunk.y0);
  var spY1 = Math.max(wall.y1, tower.y1, rock.cy + rock.r, trunk.y1);

  /* Erdtree: height-dependent trunk radius mirroring buildErdTreeMesh's shaft
     (lerp 1.05R->0.55R, base flare, wobble + lean allowance) and the tip cone,
     plus a root-skirt disc; bark materials only. */
  var erdGy = ground(ERD.x, ERD.z);
  var erdTip = ERD.radius * 0.55 * 0.8;
  var erdRootR = ERD.rootSpread * 1.15 + M, erdRootR2 = erdRootR * erdRootR;
  var erdY0 = erdGy - 1.5, erdY1 = erdGy + ERD.height + erdTip + M;
  var erdX0 = ERD.x - erdRootR, erdX1 = ERD.x + erdRootR;
  var erdZ0 = ERD.z - erdRootR, erdZ1 = ERD.z + erdRootR;
  var erdTrunkR2 = function (y) {
    var t = (y - erdGy) / ERD.height;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    var shaft = ERD.radius * (1.05 + (0.55 - 1.05) * Math.pow(t, 0.85)) * (1 + 0.20 * Math.exp(-6 * t)) * 1.06;
    var r = shaft + 0.7 * t * t + 0.33 + M;
    return r * r;
  };

  /* Limgrave keep (box) + Erdtree city (disc): ground heights once per call. */
  var keepGy = ground(KEEP.x, KEEP.z);
  var keepX0 = KEEP.x - KEEP.radius, keepX1 = KEEP.x + KEEP.radius;
  var keepZ0 = KEEP.z - KEEP.radius, keepZ1 = KEEP.z + KEEP.radius;
  var keepY0 = keepGy - 1.5, keepY1 = keepGy + KEEP.height;
  var cityGy = ground(CITY.x, CITY.z);
  var cityR2 = CITY.radius * CITY.radius;
  var cityX0 = CITY.x - CITY.radius, cityX1 = CITY.x + CITY.radius;
  var cityZ0 = CITY.z - CITY.radius, cityZ1 = CITY.z + CITY.radius;
  var cityY0 = cityGy - 1.5, cityY1 = cityGy + CITY.height;

  /* Landmarks3 stoneworks: lowland works + Caelid stone, ground heights once
     per call; each volume gets its bounding box for a cheap range reject. */
  var caelidStoneGy = ground(CAELID_STONE.cx, CAELID_STONE.cz);
  var caelidStoneR2 = CAELID_STONE.radius * CAELID_STONE.radius;
  var caelidStoneX0 = CAELID_STONE.cx - CAELID_STONE.radius, caelidStoneX1 = CAELID_STONE.cx + CAELID_STONE.radius;
  var caelidStoneZ0 = CAELID_STONE.cz - CAELID_STONE.radius, caelidStoneZ1 = CAELID_STONE.cz + CAELID_STONE.radius;
  var caelidStoneY0 = caelidStoneGy - 1.5, caelidStoneY1 = caelidStoneGy + 9.0;
  var crossGy = ground(LOWLAND.crossroads.x, LOWLAND.crossroads.z);
  var crossR2 = LOWLAND.crossroads.r * LOWLAND.crossroads.r;
  var crossX0 = LOWLAND.crossroads.x - LOWLAND.crossroads.r, crossX1 = LOWLAND.crossroads.x + LOWLAND.crossroads.r;
  var crossZ0 = LOWLAND.crossroads.z - LOWLAND.crossroads.r, crossZ1 = LOWLAND.crossroads.z + LOWLAND.crossroads.r;
  var crossY0 = crossGy - 0.8, crossY1 = crossGy + 4.6;
  var chapGy = ground(LOWLAND.chapel.cx, LOWLAND.chapel.cz);
  var chapX0 = LOWLAND.chapel.cx - LOWLAND.chapel.hx, chapX1 = LOWLAND.chapel.cx + LOWLAND.chapel.hx;
  var chapZ0 = LOWLAND.chapel.cz - LOWLAND.chapel.hz, chapZ1 = LOWLAND.chapel.cz + LOWLAND.chapel.hz;
  var chapY0 = chapGy - 0.8, chapY1 = chapGy + LOWLAND.chapel.height + 0.4;
  var graveGy = ground(LOWLAND.graveyard.cx, LOWLAND.graveyard.cz);
  var graveX0 = LOWLAND.graveyard.cx - LOWLAND.graveyard.hx, graveX1 = LOWLAND.graveyard.cx + LOWLAND.graveyard.hx;
  var graveZ0 = LOWLAND.graveyard.cz - LOWLAND.graveyard.hz, graveZ1 = LOWLAND.graveyard.cz + LOWLAND.graveyard.hz;
  var graveY0 = graveGy - 0.8, graveY1 = graveGy + LOWLAND.graveyard.height + 0.4;
  var ringGy = ground(LOWLAND.stoneRing.x, LOWLAND.stoneRing.z);
  var ringR2 = LOWLAND.stoneRing.r * LOWLAND.stoneRing.r;
  var ringX0 = LOWLAND.stoneRing.x - LOWLAND.stoneRing.r, ringX1 = LOWLAND.stoneRing.x + LOWLAND.stoneRing.r;
  var ringZ0 = LOWLAND.stoneRing.z - LOWLAND.stoneRing.r, ringZ1 = LOWLAND.stoneRing.z + LOWLAND.stoneRing.r;
  var ringY0 = ringGy - 0.8, ringY1 = ringGy + LOWLAND.stoneRing.height + 0.4;

  /* Caelid cluster volumes (any material -> `props`, like the slice props). */
  var caelidRocks = CAELID.rocks.map(function (r) {
    var rg = ground(r.x, r.z) + r.radius * 0.5;
    var rr = r.radius + M;
    return { x: r.x, y: rg, z: r.z, r2: rr * rr };
  });
  var caelidTrunks = CAELID.trunks.map(function (t) {
    var tg = ground(t.x, t.z);
    var tr = t.radius + M;
    return { x: t.x, z: t.z, r2: tr * tr, y0: tg - M, y1: tg + t.height + M };
  });
  var cw = CAELID.wall;
  var cwG = ground((cw.x0 + cw.x1) / 2, (cw.z0 + cw.z1) / 2);
  var cwX0 = Math.min(cw.x0, cw.x1) - M, cwX1 = Math.max(cw.x0, cw.x1) + M;
  var cwZ0 = Math.min(cw.z0, cw.z1) - cw.thick / 2 - M, cwZ1 = Math.max(cw.z0, cw.z1) + cw.thick / 2 + M;
  var cwY0 = cwG - M, cwY1 = cwG + cw.height + M;
  var counts = { terrain: 0, props: 0, erd: 0, far: 0, keep: 0, city: 0, caelidTrees: 0, lowland: 0, caelidStone: 0 };
  /* Per-chunk splat budget: total splats and how many the mesh hides, kept in
     numeric per-cell arrays and turned into cloud.meshBudget once at the end.
     Diagnostic only: far/deadwood splats outside the chunk grid are counted in
     counts but not attributed here, so the per-chunk sums sit below the mask
     totals. */
  var budgetT = new Int32Array(gridW * gridH), budgetM = new Int32Array(gridW * gridH);
  var n = cloud.count, pos = cloud.pos, nor = cloud.nor, mat = cloud.mat, alp = cloud.alp;
  for (var i = 0; i < n; i++) {
    var i3 = i * 3;
    var x = pos[i3], y = pos[i3 + 1], z = pos[i3 + 2];
    /* The far ridge ring mesh replaces the whole FAR / FAR_DEEP splat layer,
       and the Caelid deadwood mesh replaces every ROT_BARK splat. */
    if (farLvl[mat[i]] || deadLvl[mat[i]]) {
      var fi = Math.floor((x - CHUNK.originX) / CHUNK.size), fj = Math.floor((z - CHUNK.originZ) / CHUNK.size);
      if (fi >= minI && fi <= maxI && fj >= minJ && fj <= maxJ) {
        var fidx = (fi - minI) * gridH + (fj - minJ);
        if (cellGrid[fidx]) { budgetT[fidx]++; budgetM[fidx]++; }
      }
      alp[i] = 0;
      if (farLvl[mat[i]]) counts.far++; else counts.caelidTrees++;
      continue;
    }
    var ci0 = Math.floor((x - M - CHUNK.originX) / CHUNK.size);
    var ci1 = Math.floor((x + M - CHUNK.originX) / CHUNK.size);
    var cj0 = Math.floor((z - M - CHUNK.originZ) / CHUNK.size);
    var cj1 = Math.floor((z + M - CHUNK.originZ) / CHUNK.size);
    var hitIdx = -1;
    for (var ci = ci0; ci <= ci1 && hitIdx < 0; ci++) {
      if (ci < minI || ci > maxI) continue;
      for (var cj = cj0; cj <= cj1; cj++) {
        if (cj >= minJ && cj <= maxJ) {
          var cellIdx = (ci - minI) * gridH + (cj - minJ);
          if (cellGrid[cellIdx]) { hitIdx = cellIdx; break; }
        }
      }
    }
    if (hitIdx < 0) continue;
    budgetT[hitIdx]++;
    if (x >= erdX0 && x <= erdX1 && z >= erdZ0 && z <= erdZ1 && y >= erdY0 && y <= erdY1 && erdLvl[mat[i]]) {
      var edx = x - ERD.x, edz = z - ERD.z;
      var ed2 = edx * edx + edz * edz;
      if ((ed2 <= erdTrunkR2(y) && y <= erdY1 - M) || (ed2 <= erdRootR2 && y <= erdGy + 2.4)) {
        alp[i] = 0; counts.erd++; budgetM[hitIdx]++; continue;
      }
    }
    if (x >= keepX0 && x <= keepX1 && z >= keepZ0 && z <= keepZ1 && y >= keepY0 && y <= keepY1 && keepLvl[mat[i]]) {
      alp[i] = 0; counts.keep++; budgetM[hitIdx]++; continue;
    }
    if (x >= cityX0 && x <= cityX1 && z >= cityZ0 && z <= cityZ1 && y >= cityY0 && y <= cityY1 && cityLvl[mat[i]]) {
      var cidx = x - CITY.x, cidz = z - CITY.z;
      if (cidx * cidx + cidz * cidz <= cityR2) { alp[i] = 0; counts.city++; budgetM[hitIdx]++; continue; }
    }
    if (x >= caelidStoneX0 && x <= caelidStoneX1 && z >= caelidStoneZ0 && z <= caelidStoneZ1 && y >= caelidStoneY0 && y <= caelidStoneY1 && stoneLvl[mat[i]]) {
      var csDx = x - CAELID_STONE.cx, csDz = z - CAELID_STONE.cz;
      if (csDx * csDx + csDz * csDz <= caelidStoneR2) { alp[i] = 0; counts.caelidStone++; budgetM[hitIdx]++; continue; }
    }
    if (x >= crossX0 && x <= crossX1 && z >= crossZ0 && z <= crossZ1 && y >= crossY0 && y <= crossY1 && stoneLvl[mat[i]]) {
      var crDx = x - LOWLAND.crossroads.x, crDz = z - LOWLAND.crossroads.z;
      if (crDx * crDx + crDz * crDz <= crossR2) { alp[i] = 0; counts.lowland++; budgetM[hitIdx]++; continue; }
    }
    if (x >= chapX0 && x <= chapX1 && z >= chapZ0 && z <= chapZ1 && y >= chapY0 && y <= chapY1 && stoneLvl[mat[i]]) {
      alp[i] = 0; counts.lowland++; budgetM[hitIdx]++; continue;
    }
    if (x >= graveX0 && x <= graveX1 && z >= graveZ0 && z <= graveZ1 && y >= graveY0 && y <= graveY1 && stoneLvl[mat[i]]) {
      alp[i] = 0; counts.lowland++; budgetM[hitIdx]++; continue;
    }
    if (x >= ringX0 && x <= ringX1 && z >= ringZ0 && z <= ringZ1 && y >= ringY0 && y <= ringY1 && stoneLvl[mat[i]]) {
      var rgDx = x - LOWLAND.stoneRing.x, rgDz = z - LOWLAND.stoneRing.z;
      if (rgDx * rgDx + rgDz * rgDz <= ringR2) { alp[i] = 0; counts.lowland++; budgetM[hitIdx]++; continue; }
    }
    var inProps = false;
    if (x >= spX0 && x <= spX1 && z >= spZ0 && z <= spZ1 && y >= spY0 && y <= spY1) {
      inProps =
        (x >= wall.x0 && x <= wall.x1 && z >= wall.z0 && z <= wall.z1 && y >= wall.y0 && y <= wall.y1) ||
        ((x - tower.x) * (x - tower.x) + (z - tower.z) * (z - tower.z) <= tower.r2 && y >= tower.y0 && y <= tower.y1) ||
        ((x - rock.x) * (x - rock.x) + (y - rock.cy) * (y - rock.cy) + (z - rock.z) * (z - rock.z) <= rock.r2) ||
        ((x - trunk.x) * (x - trunk.x) + (z - trunk.z) * (z - trunk.z) <= trunk.r2 && y >= trunk.y0 && y <= trunk.y1);
    }
    if (!inProps) {
      for (var cri = 0; cri < caelidRocks.length && !inProps; cri++) {
        var crk = caelidRocks[cri];
        var cdx = x - crk.x, cdy = y - crk.y, cdz = z - crk.z;
        if (cdx * cdx + cdy * cdy + cdz * cdz <= crk.r2) inProps = true;
      }
      for (var cti = 0; cti < caelidTrunks.length && !inProps; cti++) {
        var ctr = caelidTrunks[cti];
        var tdx = x - ctr.x, tdz = z - ctr.z;
        if (tdx * tdx + tdz * tdz <= ctr.r2 && y >= ctr.y0 && y <= ctr.y1) inProps = true;
      }
      if (!inProps && x >= cwX0 && x <= cwX1 && z >= cwZ0 && z <= cwZ1 && y >= cwY0 && y <= cwY1) inProps = true;
    }
    if (inProps) { alp[i] = 0; counts.props++; budgetM[hitIdx]++; continue; }
    var m = lvl[mat[i]];
    if (!m) continue;
    if (Math.abs(y - ground(x, z)) > 0.75) continue;
    if (m === 2 && nor[i3 + 1] <= 0.5) continue;
    /* Coast-clipped quads leave no mesh over the sea: keep those splats. */
    if (Math.hypot(x, z) > scene.coastRadius(Math.atan2(z, x)) + 0.05) continue;
    alp[i] = 0;
    counts.terrain++;
    budgetM[hitIdx]++;
  }
  cloud.meshMask = counts;
  var budget = {};
  for (var bs = 0; bs < slots.length; bs++) {
    var bi = (slots[bs].i - minI) * gridH + (slots[bs].j - minJ);
    budget[slots[bs].key] = { total: budgetT[bi], masked: budgetM[bi] };
  }
  cloud.meshBudget = budget;

  /* Splat canopy shadow proxies: bucket leaf/canopy splats in 4 m cells over
     the land-chunk footprint and drop one coarse sphere per populated cell. */
  var chX0 = CHUNK.originX + minI * CHUNK.size - 6, chX1 = CHUNK.originX + (maxI + 1) * CHUNK.size + 6;
  var chZ0 = CHUNK.originZ + minJ * CHUNK.size - 6, chZ1 = CHUNK.originZ + (maxJ + 1) * CHUNK.size + 6;
  var CELL = 4, buckets = new Map();
  for (var pi = 0; pi < n; pi++) {
    if (!leafLvl[mat[pi]] || !alp[pi]) continue;
    var px = pos[pi * 3], py = pos[pi * 3 + 1], pz = pos[pi * 3 + 2];
    if (px < chX0 || px > chX1 || pz < chZ0 || pz > chZ1) continue;
    var key = ((Math.floor(px / CELL) + 64) * 128 + (Math.floor(py / CELL) + 32)) * 128 + (Math.floor(pz / CELL) + 64);
    var b = buckets.get(key);
    if (!b) { b = { sx: 0, sy: 0, sz: 0, n: 0 }; buckets.set(key, b); }
    b.sx += px; b.sy += py; b.sz += pz; b.n++;
  }
  var proxies = [];
  buckets.forEach(function (b) {
    if (b.n < 4) return;
    proxies.push({
      x: b.sx / b.n, y: b.sy / b.n, z: b.sz / b.n,
      r: Math.min(3.2, 0.6 + Math.sqrt(b.n) * 0.28)
    });
  });
  cloud.meshProxies = proxies;
  counts.proxies = proxies.length;
}

async function applyCloud(result, req, first) {
  var scene = sdf.scenes[req.realm];
  app.realm = req.realm;
  app.seed = req.seed;
  app.count = req.count;
  app.genMs = result.genMs;
  app.ready = true;
  app.state = 'ready';
  app.buildToken = buildQueue ? buildQueue.state.token : app.buildToken;
  app.pending = buildQueue ? buildQueue.state.pending : null;

  R.applySky(scene, currentSunDir());
  /* M-hybrid: build the GPU mesh first. Only a mesh that actually built may
     mask/compact the cloud — a failed mesh leaves the pure-splat cloud whole. */
  window.__app.mesh = null;
  if (R.setMesh) {
    try { R.setMesh(result.mesh || null); } catch (e) { /* setMesh never throws */ }
    window.__app.mesh = R.mesh || null;
  }
  if (Q.repr === 'hybrid' && R.mesh && result.cloud) {
    if (!result.cloud.meshMask) {
      var alpSave = result.cloud.alp.slice();
      try {
        applyMeshMask(result.cloud, scene);
      } catch (e) {
        /* A mask failure must never fail the build — restore the cloud whole. */
        result.cloud.alp.set(alpSave);
        /* A throw after meshMask was assigned would otherwise compact a
           half-masked cloud and block a retry on cache hits. */
        result.cloud.meshMask = null;
        result.cloud.meshBudget = null;
        result.cloud.meshProxies = null;
        try { UI.debug('mesh mask failed: ' + (e && e.message || e), true); } catch (ignore) { /* ignore */ }
      }
    }
    if (result.cloud.meshMask && !result.cloud.meshCompacted) {
      compactCloud(result.cloud);
      result.cloud.meshCompacted = true;
    }
  }
  if (R.setShadowProxies) {
    try { R.setShadowProxies((result.cloud && result.cloud.meshProxies) || null); } catch (e) { /* optional */ }
  }
  window.__app.meshMask = (result.cloud && result.cloud.meshMask) || null;
  await R.upload(result.cloud, syncCam());
  if (R.setSunVolume) {
    try {
      R.setSunVolume(sunVolumeFor(scene, result.cloud, currentSunDir(), req));
    } catch (e) {
      /* The fog pass degrades to off without a volume; never fail a build. */
      try { UI.debug('sun volume failed: ' + (e && e.message || e), true); } catch (ignore) { /* ignore */ }
    }
  }
  cacheCloud(req, result.cloud);
  UI.setRealm(req.realm);
  UI.setSeed(req.seed);
  UI.setCount(req.count);
  UI.setHash(result.cloud.hash);
  UI.stats({ splats: result.cloud.count, res: R.w + '\u00d7' + R.h, gen: result.genMs });
  if (!scene.shots[app.shot]) app.shot = 'overview';
  var animateFade = !(Q.freeze || Q.autostart || R.isSoftware);
  applyShot(scene, app.shot, first || !animateFade ? 0 : 520);
  if (animateFade) {
    R.opts.fade = 0.25;
    fadeIn();
  } else {
    R.opts.fade = 1;
  }
  UI.progress(1, 'first light', scene.epigraph);
  app.dirtySort = true;
  app.needsDraw = true;
  document.body.classList.add('ready');
  document.body.setAttribute('data-state', 'ready');
  document.body.setAttribute('data-realm', req.realm);

  /* Startup benchmark (M1.6): fixed hero, timed draws, drop/raise one tier.
     Skipped for fixed ?quality, bench/cover flows (own harnesses), and
     software rendering (timing meaningless, tier already pinned). */
  if (shouldBenchmark({ quality: Q.quality, bench: Q.bench, cover: Q.cover, isSoftware: R.isSoftware, first: first })) {
    await runStartupBenchmark();
  }

  if (Q.bench) {
    UI.hideLoading();
    UI.compact(false);
    await runBench();
    return;
  }
  if (Q.cover) {
    var cov = await coverStats(COVER_ROI[app.realm]);
    window.__cover = {};
    window.__cover[app.realm] = cov;
    UI.debug(app.realm + ' cover hole=' + (cov.hole * 100).toFixed(2) + '%' +
      ' thin=' + (cov.thin * 100).toFixed(2) + '% mean=' + cov.mean.toFixed(4), true);
  }
  lastT = C.now();
  wakeLoop();
  requestAnimationFrame(function () {
    requestAnimationFrame(function () {
      UI.hideLoading();
      UI.compact(false);
    });
  });
}

function startBuildQueue() {
  var first = true;
  buildQueue = UI.latestQueue(
    function (req, token) { return loadCloud(req, token); },
    function (result, req) {
      /* applyCloud is async (upload/draw/bench are async): route rejections
         to onError instead of dropping them as unhandled rejections, so a
         failed apply shows GENERATION FAILED like a failed build does. */
      var firstHere = first;
      first = false;
      Promise.resolve().then(function () { return applyCloud(result, req, firstHere); }).catch(function (err) {
        if (buildQueue && typeof buildQueue.state.onError === 'function') buildQueue.state.onError(err);
      });
    },
    { realm: app.realm, seed: app.seed, count: app.count }
  );
  buildQueue.state.onError = function (err) {
    UI.progress(0.02, 'generation failed', String(err && err.message || err));
    UI.showLoading('GENERATION FAILED', String(err && err.message || err));
    app.state = 'ready';
  };
  window.__app.queue = buildQueue;
  window.__app.buildToken = buildQueue.state.token;
  buildQueue.submit({});
}

function requestBuild(change) {
  if (!buildQueue) return;
  var wasBuilding = buildQueue.state.building;
  var realmChanged = change.realm !== undefined && change.realm !== app.realm;

  if (realmChanged) {
    app.realm = change.realm;
    var next = sdf.scenes[app.realm];
    UI.setRealm(app.realm);
    if (!next.shots[app.shot]) app.shot = 'overview';
    UI.setShot(app.shot);
    if (!Q.freeze) R.opts.fade = 0.32;
  }
  if (change.seed !== undefined) {
    app.seed = change.seed;
    UI.setSeed(app.seed);
  }
  if (change.count !== undefined) {
    app.count = change.count;
    UI.setCount(app.count);
  }

  app.state = 'building';
  buildQueue.submit(change);
  app.buildToken = buildQueue.state.token;
  app.pending = buildQueue.state.pending;

  var scene = sdf.scenes[app.realm];
  if (!wasBuilding) {
    UI.showLoading(realmChanged ? 'CROSSING INTO ' + scene.label : 'RESHAPING ' + scene.label,
      realmChanged ? 'unbinding the old ground' : 'reseeding the field');
    UI.compact(app.ready);
    UI.progress(0.03, realmChanged ? 'unbinding the old ground' : 'reseeding the field', scene.sub);
  } else {
    UI.setTitle((realmChanged ? 'CROSSING INTO ' : 'RESHAPING ') + scene.label);
  }
}

/* ---------------- deterministic benchmark ----------------
   Throughput and latency both go through facade benchFrame(): one presented
   frame plus a 1px async readback that forces the GPU queue to drain —
   the async equivalent of the legacy gl.finish()/readPixels pair. */
async function runBench() {
  app.autoQuality = false;
  app.paused = true;
  app.time = 0;
  cam.auto = false;
  cam.paused = true;
  R.opts.animate = 0;
  /* Unmeasured warmup draw: compiles the post passes and warms caches so the
     first timed frame isn't dominated by one-off compile cost (legacy had
     the equivalent in link-time + first-frame effects). */
  R.accumReset();
  await R.draw(syncCam(), 0, R.w / R.h);
  R.sort(syncCam(), 0);

  var sortN = Math.max(8, Math.round(Q.benchFrames / 8));
  var tSort = C.now();
  for (var s = 0; s < sortN; s++) R.sort(syncCam(), 0);
  var sortMs = (C.now() - tSort) / sortN;

  R.sort(syncCam(), 0);
  var tDraw = C.now();
  var i, lastMs = 0;
  for (i = 0; i < Q.benchFrames; i++) {
    lastMs = await R.benchFrame(syncCam(), 0, R.w / R.h);
  }
  var latencyMs = (C.now() - tDraw) / Q.benchFrames;
  var tBatch = C.now();
  for (i = 0; i < Q.benchFrames; i++) {
    await R.draw(syncCam(), 0, R.w / R.h);
  }
  await R.benchFrame(syncCam(), 0, R.w / R.h);
  var throughputMs = (C.now() - tBatch) / (Q.benchFrames + 1);
  var result = {
    realm: app.realm,
    count: R.count,
    frames: Q.benchFrames,
    quality: R.quality,
    internal: [R.w, R.h],
    frameMs: latencyMs,
    latency: latencyMs,
    throughputMs: throughputMs,
    lastFrameMs: lastMs,
    fps: 1000 / Math.max(latencyMs, 0.0001),
    fpsThroughput: 1000 / Math.max(throughputMs, 0.0001),
    sortMs: sortMs,
    genMs: app.genMs,
    renderer: R.renderer,
    backend: R.diagnose().backend
  };
  window.__bench = result;
  document.title = 'BENCH ' + result.fpsThroughput.toFixed(1) + ' FPS / ' +
    throughputMs.toFixed(2) + ' ms (latency ' + latencyMs.toFixed(2) + ' ms)';
  UI.debug(JSON.stringify(result, null, 2), Q.debug || true);
}

/* ---------------- coverage metric ----------------
   viewMode 4 renders raw accumulated alpha (bypasses coverBoost, exactly
   like legacy); drive draws until the 16-frame running average freezes,
   then read the ROI back through the facade. */
async function coverStats(roi) {
  var prev = R.opts.viewMode, prevAnim = R.opts.animate, prevFade = R.opts.fade;
  try {
    R.opts.viewMode = 4; R.opts.animate = 0; R.opts.fade = 1;
    R.sort(syncCam(), 0);
    for (var k = 0; k < 16; k++) {
      await R.draw(syncCam(), 0, R.w / R.h);
      if (R.accumK >= 16) break;
    }
    return await R.coverRead(roi);
  } finally {
    R.opts.viewMode = prev; R.opts.animate = prevAnim; R.opts.fade = prevFade;
    R.accumReset();
  }
}

/* ---------------- layout ---------------- */
function relayout() {
  var L = UI.layout({
    pixelArt: S.pixelArt,
    px: S.px,
    res: R.qualitySpec(R.quality)
  });
  R.resize(L.iw, L.ih);
  UI.setScaleLabel(S.pixelArt, R.quality, S.px);
  UI.stats({ res: L.iw + '\u00d7' + L.ih });
  app.dirtySort = true;
  app.needsDraw = true;
  wakeLoop();
}

function queueRelayout() {
  if (relayoutPending) return;
  relayoutPending = true;
  requestAnimationFrame(function () {
    relayoutPending = false;
    relayout();
  });
}

/* ---------------- input ---------------- */
function wireInput() {
  var dragging = 0, lx = 0, ly = 0;
  canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  canvas.addEventListener('pointerdown', function (e) {
    dragging = e.button === 2 ? 2 : 1;
    lx = e.clientX; ly = e.clientY;
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
  });
  canvas.addEventListener('pointermove', function (e) {
    if (!dragging) return;
    var dx = e.clientX - lx, dy = e.clientY - ly;
    lx = e.clientX; ly = e.clientY;
    if (dragging === 2) cam.pan(dx, dy);
    else cam.drag(dx, dy);
    app.dirtySort = true;
    app.needsDraw = true;
    wakeLoop();
  });
  function up(e) {
    if (!dragging) return;
    dragging = 0;
    canvas.style.cursor = 'grab';
    app.dirtySort = true;
    app.needsDraw = true;
    wakeLoop();
    try { canvas.releasePointerCapture(e.pointerId); } catch (err) { }
  }
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);

  canvas.addEventListener('wheel', function (e) {
    e.preventDefault();
    cam.wheel(e.deltaY);
    app.dirtySort = true;
    app.needsDraw = true;
    wakeLoop();
  }, { passive: false });

  canvas.addEventListener('dblclick', function () {
    bus.emit('action', 'reset');
  });

  window.addEventListener('keydown', function (e) {
    var tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    var k = e.key;
    if (k === ' ' && tag === 'BUTTON') return;
    if (k === '1') bus.emit('shot', REGION_SHOTS[0]);
    else if (k === '2') bus.emit('shot', REGION_SHOTS[1]);
    else if (k === '3') bus.emit('shot', REGION_SHOTS[2]);
    else if (k === '4') bus.emit('shot', REGION_SHOTS[3]);
    else if (k === 'h' || k === 'H') UI.setCollapsed(!UI.isCollapsed());
    else if (k === 'r' || k === 'R') bus.emit('action', 'reset');
    else if (k === 'v' || k === 'V') cycleShot();
    else if (k === 'q' || k === 'Q') {
      /* Cycle within the backend maximum: on the WebGL fallback (cap 2) a
         %5 cycle would request 3/4 forever and never wrap. Manual cycling
         may reach tier 4 (Ascended); only auto selection caps at 3. */
      var maxQ = (R.diagnose().backend === 'webgl2') ? 2 : 4;
      bus.emit('param', { key: 'quality', value: (R.quality + 1) % (maxQ + 1) });
    }
    else if (k === 'b' || k === 'B') {
      var order = ['cpu', 'gpu', 'both'];
      bus.emit('param', { key: 'bake', value: order[(order.indexOf(app.bakePref || 'gpu') + 1) % 3] });
    }
    else if (k === ' ') {
      e.preventDefault();
      app.paused = !app.paused;
      cam.paused = app.paused;
      app.needsDraw = true;
      wakeLoop();
    }
  });

  window.addEventListener('resize', function () {
    if (!cam || cam.manual) return;
    requestAnimationFrame(function () {
      if (!cam.manual) applyShot(sdf.scenes[app.realm], app.shot, 0);
    });
  });
}

/* ---------------- loop ---------------- */
var rafId = 0, softTimer = 0;
function scheduleLoop(delayMs) {
  if (rafId || softTimer) return;
  if (delayMs > 0) {
    softTimer = setTimeout(function () {
      softTimer = 0;
      rafId = requestAnimationFrame(loop);
    }, delayMs);
  } else {
    rafId = requestAnimationFrame(loop);
  }
}
function wakeLoop() {
  if (app.state !== 'ready') return;
  app.lowFor = 0; app.highFor = 0;
  if (softTimer) {
    clearTimeout(softTimer);
    softTimer = 0;
  }
  if (!rafId) rafId = requestAnimationFrame(loop);
}

async function loop(t) {
  rafId = 0;
  if (app.state !== 'ready' || !R.count || !R.scene) return;
  try {
    await loopBody(t);
  } catch (e) {
    /* A failed frame must never kill the rAF chain (async rejections are
       silent otherwise): report and reschedule like a normal idle frame. */
    try { UI.debug('frame failed: ' + (e && e.message || e), true); } catch (ignore) { /* ignore */ }
    scheduleLoop(R.isSoftware ? 320 : 0);
  }
}

async function loopBody(t) {
  var now = C.now();
  if (document.hidden) {
    lastT = now;
    scheduleLoop(R.isSoftware ? 320 : 0);
    return;
  }
  var rawDt = (now - lastT) / 1000;
  var dt = Math.min(R.isSoftware ? 0.35 : 0.05, rawDt);
  lastT = now;

  var animating = !app.paused && R.opts.animate > 0.5;
  if (!app.paused) app.time += dt;
  var moved = cam.update(dt);
  var justResized = app.needsDraw;

  if (Q.sort && (moved || app.dirtySort) && app.time !== undefined) {
    /* Explicit ?sortHz wins; otherwise the tier's rate (sortHzFor). */
    var sortHzEff = qp.get('sortHz') !== null ? Q.sortHz : sortHzFor(R.quality);
    var interval = 1000 / Math.max(4, sortHzEff);
    // While orbiting, sort at a bounded rate. Once motion stops, a pending
    // dirty flag forces one final exact ordering before the frame is drawn.
    if ((app.dirtySort && !moved) || now - lastSort >= interval) {
      R.sort(syncCam(), app.time, sortHzEff);
      lastSort = now;
      app.dirtySort = false;
    }
  }

  var wantDraw = animating || moved || app.dirtySort || justResized || !app.paused || app.forceDraw;
  if ((moved || animating || app.dirtySort || justResized || app.needsDraw || app.forceDraw) && R.accumReset) {
    R.accumReset();
  }
  var tDraw0 = C.now();
  if (wantDraw) {
    await R.draw(syncCam(), app.time, R.w / R.h);
    app.lastSoftDraw = now;
    app.needsDraw = false;
    app.forceDraw = false;
  }
  var drawCpuMs = C.now() - tDraw0;

  window.__app.renderer = R;

  if (Q.debug && !app._diag) {
    app._diag = true;
    UI.debug(R.diagnose().backend + ' · ' + R.renderer + '\n' + JSON.stringify(R.diagnose()), true);
  }

  // Ignore the first long frame after a tab switch or build pause.
  if (rawDt < 0.25) {
    var measuredMs = R.isSoftware ? Math.max(16.7, drawCpuMs + R.sortMs) : dt * 1000;
    app.frameMs = app.frameMs * 0.9 + measuredMs * 0.1;
    app.fps = 1000 / Math.max(0.1, app.frameMs);
  }

  if (now - app.lastStats > 240) {
    app.lastStats = now;
    UI.stats({
      fps: app.fps, frame: app.frameMs, sort: R.sortMs,
      splats: R.count, res: R.w + '\u00d7' + R.h
    });
    autoQuality(now);
    autoScale(now);
  }

  /* Dynamic resolution (M1.7): plain resolution scaling, no TAAU nodes.
     Scale complements the tier, so a fixed ?quality does NOT disable it;
     skipped when paused or on bench/cover flows where timing is off. */
  function autoScale(now) {
    if (app.paused || Q.bench || Q.cover || !R || !R.count) { app.lastScaleAt = now; return; }
    var elapsed = app.lastScaleAt ? Math.min(1.5, (now - app.lastScaleAt) / 1000) : 0;
    app.lastScaleAt = now;
    if (!elapsed) return;
    app.scaleElapsed += elapsed;
    if (app.scaleElapsed < 0.5) return;
    var used = app.scaleElapsed;
    app.scaleElapsed = 0;
    var r = scaleStep({
      scale: R.renderScale, frameMs: app.frameMs,
      targetMs: scaleTargetMs(R.quality),
      cooldown: app.scaleCooldown, elapsed: used
    });
    app.scaleCooldown = r.cooldown;
    if (r.scale !== R.renderScale) {
      R.setRenderScale(r.scale);
      UI.stats({ res: R.w + '\u00d7' + R.h });
    }
  }

  var delay = nextFrameDelay(frameDelayInputs(app, cam, R));
  if (delay < 0 && R.accumK !== undefined && R.accumK < 16 && !R.isSoftware && !animating && !app.paused) {
    delay = 0;
    app.needsDraw = true;
    wantDraw = true;
  }
  if (delay >= 0) scheduleLoop(delay);
}

function autoQuality(now) {
  if (!app.autoQuality || Q.quality !== null || app.paused) { app.lastAutoAt = now; return; }
  var elapsed = app.lastAutoAt ? Math.min(1.5, (now - app.lastAutoAt) / 1000) : 0;
  app.lastAutoAt = now;
  if (!elapsed) return;

  /* Thresholds + accumulators live in tiers.autoStep (pure, unit-tested);
     gating, side effects and relayout stay here (legacy wiring intact). */
  var r = autoStep({ fps: app.fps, elapsed: elapsed, quality: R.quality, lowFor: app.lowFor, highFor: app.highFor });
  app.lowFor = r.lowFor;
  app.highFor = r.highFor;
  if (!r.action) return;
  var next = R.quality + (r.action === 'down' ? -1 : 1);
  /* WebGL2 fallback never steps above tier 2 (facade clamps too; this skips
     the pointless relayout). */
  if (R.diagnose().backend === 'webgl2' && next > 2) return;
  R.setQuality(next);
  UI.setScaleLabel(S.pixelArt, R.quality, S.px);
  relayout();
}

/* Startup benchmark (M1.6): fixed hero shot, 1 warmup + 12 timed draws
   through benchFrame (1px async readback forces a real GPU drain — plain
   draws only time CPU dispatch), then step one tier via benchTier.
   Accumulation leftovers are dropped by the relayout reset when the tier
   changes (no-op otherwise). */
async function runStartupBenchmark() {
  app.didBenchmark = true;
  const tcam = syncCam();
  R.accumReset();
  await R.benchFrame(tcam, 0, R.w / R.h);
  const N = 12;
  const t0 = C.now();
  for (let i = 0; i < N; i++) await R.benchFrame(tcam, 0, R.w / R.h);
  const avgMs = (C.now() - t0) / N;
  app.didBenchmarkMs = avgMs;
  const q = benchTier(R.quality, avgMs);
  if (q !== R.quality) {
    R.setQuality(q);
    UI.setScaleLabel(S.pixelArt, R.quality, S.px);
    relayout();
  }
  R.accumReset();
}

/* ---------------- selftest (v4 §10.3) ----------------
   Pure math + DOM checks (same contract as legacy) plus new-pipeline
   checks: backend + renderer.info memory, order-permutation readback,
   depth monotonicity, and the numeric coverage metric. Dropped: GL program
   handles, FBO completeness, exact GL object counts, coverBoost uniform
   readback (no raw GL in the WebGPU path). */
async function selftest() {
  var pass = 0, fail = 0, lines = [], coverLine = '';
  function ok(name, cond) {
    if (cond) { pass++; } else { fail++; lines.push('FAIL ' + name); }
  }
  function okAsync(name, p) {
    return Promise.resolve(p).then(function (v) { ok(name, !!v); },
      function (e) { fail++; lines.push('FAIL ' + name + ' threw ' + (e && e.message || e)); });
  }
  var m = C.mat4.create();
  C.mat4.perspective(m, 0.7, 1.6, 0.5, 100);
  ok('proj[5]=f', Math.abs(m[5] - 1 / Math.tan(0.35)) < 1e-5);
  ok('proj[11]=-1', Math.abs(m[11] + 1) < 1e-6);
  var view = C.mat4.create();
  C.mat4.lookAt(view, [0, 0, 10], [0, 0, 0], [0, 1, 0]);
  ok('lookAt forward', Math.abs(view[14] + 10) < 1e-5);
  ok('rng deterministic', C.mulberry32(C.fnv1a('a'))() === C.mulberry32(C.fnv1a('a'))());
  ok('rng range', (function () {
    var r = C.mulberry32(7), i, v;
    for (i = 0; i < 500; i++) { v = r(); if (v < 0 || v >= 1) return false; }
    return true;
  })());
  ok('median of rng ~0.5', (function () {
    var r = C.mulberry32(3), s = 0, i;
    for (i = 0; i < 20000; i++) s += r();
    return Math.abs(s / 20000 - 0.5) < 0.01;
  })());
  ok('drawer starts inert', !!(document.getElementById('drawer') &&
    document.getElementById('drawer').hasAttribute('inert')));
  ok('dock exposes regions',
    document.querySelectorAll('#dock-realms .dock-btn').length === 4 &&
    document.querySelectorAll('#dock-realms [data-shot]').length === 4 &&
    document.querySelectorAll('.wtab[data-shot]').length === 4);
  ok('title tracks realm', (function () {
    var t = document.getElementById('realm-title');
    return !!t && t.textContent.indexOf(sdf.scenes[app.realm].label) === 0;
  })());
  ok('canvas covers stage', (function () {
    var v = document.getElementById('view');
    var w = parseFloat(v.style.width) || 0, h = parseFloat(v.style.height) || 0;
    return w >= window.innerWidth - 1 && h >= window.innerHeight - 1;
  })());

  if (R && R.count) {
    var diag = R.diagnose();
    ok('backend reported', diag.backend === 'webgpu' || diag.backend === 'webgl2');
    ok('renderer memory snapshot', !!(diag.memory && diag.memory.geometries >= 1 && diag.memory.textures >= 1));
    ok('material table count', !!R.materials && R.materials.list.length >= 1 && R.materials.list.length <= 64);
    var paramsFinite = !!R.materials;
    if (R.materials) {
      for (var pi = 0; pi < R.materials.params.length; pi++) {
        if (!isFinite(R.materials.params[pi])) { paramsFinite = false; break; }
      }
    }
    ok('material params finite', paramsFinite);
    var matsValid = !!R.cloud && !!R.cloud.mat;
    if (matsValid) {
      for (var mi = 0; mi < R.count; mi += 37) {
        if (!(R.cloud.mat[mi] >= 0 && R.cloud.mat[mi] < R.materials.list.length)) {
          matsValid = false;
          break;
        }
      }
    }
    ok('cloud material ids valid', matsValid);
    var cloud = R.cloud;
    ok('cloud count exact', cloud.count === app.count && R.count === app.count);
    ok('cloud hash present', /^[0-9A-F]{8}$/.test(cloud.hash || ''));
    ok('finite bounds', (function () {
      var k, tail = cloud.count - 1;
      for (k = 0; k < 64; k++) {
        var q = (cloud.count * k / 64) | 0;
        if (!isFinite(cloud.pos[q * 3]) || !isFinite(cloud.pos[q * 3 + 1]) ||
            !isFinite(cloud.col[q * 3]) || !isFinite(cloud.rad[q])) return false;
      }
      return isFinite(cloud.pos[tail * 3 + 2]) && isFinite(cloud.alp[tail]);
    })());

    R.sort(syncCam(), 0);
    await okAsync('sort order is a permutation', (async function () {
      var order = await R.orderRead();
      if (!order || order.length !== R.count) return false;
      var seen = new Uint8Array(R.count), k;
      for (k = 0; k < R.count; k++) { if (order[k] >= R.count) return false; seen[order[k]] = 1; }
      for (k = 0; k < R.count; k++) if (!seen[k]) return false;
      return true;
    })());
    await okAsync('sort order monotonic', (async function () {
      var order = await R.orderRead();
      if (!order) return false;
      var eye = cam.eye();
      var fx = cam.target[0] - eye[0], fy = cam.target[1] - eye[1], fz = cam.target[2] - eye[2];
      var fl = 1 / Math.hypot(fx, fy, fz);
      fx *= fl; fy *= fl; fz *= fl;
      var prev = 1e9, i, d, mono = true;
      for (i = 0; i < order.length; i += 97) {
        var sp = sortPosition(R.cloud, order[i], 0, false);
        d = (sp[0] - eye[0]) * fx + (sp[1] - eye[1]) * fy + (sp[2] - eye[2]) * fz;
        // Points behind the camera share the near clamp bucket and are never
        // visible; only visible depth ordering is part of the rendering contract.
        if (d < 0) continue;
        if (d > prev + 0.35) { mono = false; break; }
        prev = d;
      }
      return mono;
    })());

    var cov = await coverStats(COVER_ROI[app.realm]);
    window.__cover = {};
    window.__cover[app.realm] = cov;
    ok('coverage metric sane', cov.mean > 0 && cov.mean <= 1 &&
      cov.hole >= 0 && cov.hole <= 1 && cov.thin >= cov.hole && cov.thin <= 1);
    coverLine = '\ncover ' + app.realm +
      ' hole=' + (cov.hole * 100).toFixed(1) + '%' +
      ' thin=' + (cov.thin * 100).toFixed(1) + '%' +
      ' mean=' + (cov.mean * 100).toFixed(1) + '%';
    await R.draw(syncCam(), 0, R.w / R.h);
    ok('frame presents after cover', R.accumK >= 1);
  }

  var txt = 'SELFTEST  PASS ' + pass + '  FAIL ' + fail +
    (fail ? '\n' + lines.join('\n') : '\nall checks green') +
    '\nrenderer ' + (R ? R.renderer : 'n/a') + coverLine;
  UI.debug(txt, true);
  document.title = 'SELFTEST ' + pass + '/' + (pass + fail);
}

window.__app = { boot: boot, app: app, selftest: selftest, coverStats: coverStats, frameDelayInputs: frameDelayInputs, COVER_ROI: COVER_ROI, REGION_SHOTS: REGION_SHOTS, mapShot: mapShot, resolveShotName: resolveShotName, initialShotFromQuery: initialShotFromQuery };
/* Dev/testing handles: the synced THREE camera the facade draws with. */
window.__app.syncCam = syncCam;
window.__app.bus = bus;
/* Dev/testing handle: drives the startup-benchmark body on demand (the boot
   flow skips it on SwiftShader, so headless integration covers it here). */
window.__app.runStartupBenchmark = runStartupBenchmark;
if (Q.selftest) {
  window.addEventListener('load', function () {
    var tries = 0;
    (function waitReady() {
      if (app.state === 'ready' || tries++ > 80) { setTimeout(function () { selftest(); }, 100); return; }
      setTimeout(waitReady, 100);
    })();
  });
}
window.addEventListener('load', function () {
  boot().catch(function (e) {
    try {
      document.getElementById('load-msg').textContent = 'boot failed — ' + (e && e.message || e);
      document.title = 'ERR: ' + (e && e.message || e);
    } catch (ignore) { /* ignore */ }
  });
});
