/* main.js — boot, realm switching, input, the frame loop. */
(function (ER) {
  'use strict';
  var C = ER.core;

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
    count: qInt('count', null, 50000, 300000),
    px: qInt('px', null, 2, 8),
    freeze: qp.get('freeze') === '1',
    autostart: qp.get('autostart') === '1',
    quality: qInt('quality', null, 0, 3),
    bench: qp.get('bench') === '1',
    benchFrames: qInt('benchFrames', 240, 1, 2000),
    view: qp.get('view') || 'normal',
    shot: qp.get('shot') || 'hero',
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
    surf: qp.get('surf') === 'smooth' ? 'smooth' : 'classic'
  };

  /* Ground-only ROI (normalized, origin bottom-left) used by the coverage
     metric. Keep this in sync with baselines/roi.json. */
  var COVER_ROI = {
    erdtree: [0.20, 0.28, 0.80, 0.48],
    limgrave: [0.20, 0.28, 0.80, 0.48],
    caelid: [0.20, 0.28, 0.80, 0.48]
  };

  var app = {
    state: 'boot', realm: 'erdtree', seed: 'aster', shot: 'hero',
    count: 150000, time: 0, paused: false, ready: false,
    buildToken: 0, pending: null,
    fps: 0, frameMs: 16.7, genMs: 0, sortMs: 0,
    dirtySort: true, lastStats: 0, lastAutoAt: 0, autoQuality: true, lowFor: 0, highFor: 0,
    needsDraw: true, countTimer: 0, lastSoftDraw: 0,
    cache: {}, cacheOrder: []
  };

  var R, cam, UI, S, canvas, lastT = 0, lastSort = 0, relayoutPending = false;
  var buildQueue = null;
  ER.flags = {
    far: Q.far,
    terrain: Q.terrain,
    fog2: Q.fog2,
    orient: Q.orient,
    softshadow: qp.get('softshadow') !== '0'
  };

  function focusFor(scene, preset) {
    var anchor = preset.focus && scene.anchors ? scene.anchors[preset.focus] : null;
    if (!anchor || !cam) return null;
    var cp = Math.cos(preset.pitch), sp = Math.sin(preset.pitch);
    var ex = preset.target[0] + preset.dist * cp * Math.sin(preset.yaw);
    var ey = preset.target[1] + preset.dist * sp;
    var ez = preset.target[2] + preset.dist * cp * Math.cos(preset.yaw);
    return Math.hypot(anchor[0] - ex, anchor[1] - ey, anchor[2] - ez);
  }

  function applyShot(scene, name, ms) {
    if (!cam) return;
    if (!scene.shots[name]) name = 'hero';
    app.shot = name;
    var preset = ER.camera.resolveShot(scene, name, R && R.h ? R.w / R.h : 1.6);
    cam.maxDist = preset.maxDist;
    if (ms > 0) cam.reset(preset, ms);
    else cam.snap(preset);
    R.opts.focusDistance = focusFor(scene, preset);
    R.opts.shotDof = preset.dof === undefined ? 1 : preset.dof;
    app.dirtySort = true;
    app.needsDraw = true;
    if (UI && UI.setShot) UI.setShot(name);
    if (typeof wakeLoop === 'function') wakeLoop();
  }

  function cycleShot() {
    var scene = ER.sdf.scenes[app.realm];
    var names = Object.keys(scene.shots);
    var idx = names.indexOf(app.shot);
    ER.bus.emit('shot', names[(idx + 1) % names.length]);
  }

  /* ---------------- boot ---------------- */
  function boot() {
    canvas = document.getElementById('view');
    UI = ER.ui;
    S = ER.ui.init();
    if (Q.realm && ER.sdf.scenes[Q.realm]) app.realm = Q.realm;
    if (Q.seed) app.seed = Q.seed;
    if (Q.count) app.count = Q.count;
    if (Q.px) S.px = Q.px;
    UI.setSeed(app.seed);
    UI.setCount(app.count);
    UI.setRealm(app.realm);

    try {
      R = ER.render.init(canvas);
    } catch (e) {
      document.getElementById('load-msg').textContent = 'webgl2 unavailable — ' + e.message;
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
    R.setQuality(initialQuality);
    R.opts.viewMode = Q.view === 'normals' ? 1 : Q.view === 'ao' ? 2 : Q.view === 'depth' ? 3 : Q.view === 'cover' ? 4 : 0;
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
    if (Q.freeze) R.opts.animate = 0;

    var scene = ER.sdf.scenes[app.realm];
    var initialAspect = window.innerWidth / Math.max(1, window.innerHeight);
    if (!scene.shots[Q.shot]) Q.shot = 'hero';
    app.shot = Q.shot;
    var initialShot = ER.camera.resolveShot(scene, app.shot, initialAspect);
    cam = ER.camera.create(initialShot);
    cam.maxDist = initialShot.maxDist;
    ER.app.camera = cam;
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
    else R.opts.focusDistance = focusFor(scene, initialShot);

    ER.ui.showLoading('KINDLING THE ERDTREE', 'reading the golden order');
    ER.ui.progress(0.02, 'reading the golden order', scene.sub);

    startBuildQueue();

    if (Q.debug) {
      ER.ui.debug('webgl2 · ' + R.renderer + '\nfloat target: ' + (R.floatTarget ? 'rgba16f' : 'rgba8'), true);
    }

    /* bus wiring */
    ER.bus.on('realm', function (id) {
      if (!ER.sdf.scenes[id]) return;
      if (buildQueue && id === buildQueue.state.intent.realm) return;
      requestBuild({ realm: id });
    });
    ER.bus.on('shot', function (name) {
      var scene = ER.sdf.scenes[app.realm];
      if (!scene.shots[name]) name = 'hero';
      applyShot(scene, name, Q.freeze ? 0 : 600);
    });
    ER.bus.on('seed', function (v) { requestBuild({ seed: v }); });
    ER.bus.on('param', function (p) {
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
      }
    });
    ER.bus.on('toggle', function (t) {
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
    });
    ER.bus.on('action', function (a) {
      if (a === 'reset') {
        applyShot(ER.sdf.scenes[app.realm], app.shot, 650);
        app.dirtySort = true; app.needsDraw = true; wakeLoop();
      } else if (a === 'relayout') queueRelayout();
    });
    ER.bus.on('contextlost', function () {
      UI.showContextLost(true);
    });
    ER.bus.on('contextrestored', function () {
      UI.showContextLost(false);
      if (R && R.cloud) {
        R.applySky(ER.sdf.scenes[app.realm]);
        R.upload(R.cloud);
        relayout();
      }
      app.dirtySort = true;
      app.needsDraw = true;
      wakeLoop();
    });
  }

  /* ---------------- build ---------------- */
  function cacheKey(id, seed, count) { return id + '|' + seed + '|' + count; }

  function cacheCloud(req, cloud) {
    var key = cacheKey(req.realm, req.seed, req.count);
    if (app.cache[key]) return;
    app.cache[key] = cloud;
    app.cacheOrder.push(key);
    while (app.cacheOrder.length > 3) delete app.cache[app.cacheOrder.shift()];
  }

  function loadCloud(req, token) {
    var key = cacheKey(req.realm, req.seed, req.count);
    if (app.cache[key]) return Promise.resolve({ cloud: app.cache[key], genMs: 0 });

    var scene = ER.sdf.scenes[req.realm];
    var t0 = C.now();
    return ER.sample.build(scene, req.seed, req.count, function (p, i) {
      // A superseded build must never move the loading bar for the newest intent.
      if (!buildQueue || token !== buildQueue.state.token) return;
      var emit = scene.emit[Math.min(i, scene.emit.length - 1)];
      var label = p >= 0.999 ? 'first light'
        : 'sampling ' + (emit ? emit.name.replace(/([A-Z])/g, ' $1').toLowerCase().trim() : 'the field');
      UI.progress(0.04 + p * 0.93, label, scene.sub);
    }).then(function (cloud) {
      return { cloud: cloud, genMs: C.now() - t0 };
    });
  }

  function fadeIn() {
    var t0 = C.now();
    (function step() {
      var k = Math.min(1, (C.now() - t0) / 200);
      R.opts.fade = 0.25 + 0.75 * k;
      if (k < 1) requestAnimationFrame(step);
    })();
  }

  function applyCloud(result, req, first) {
    var scene = ER.sdf.scenes[req.realm];
    app.realm = req.realm;
    app.seed = req.seed;
    app.count = req.count;
    app.genMs = result.genMs;
    app.ready = true;
    app.state = 'ready';
    app.buildToken = buildQueue ? buildQueue.state.token : app.buildToken;
    app.pending = buildQueue ? buildQueue.state.pending : null;

    R.applySky(scene);
    R.upload(result.cloud);
    cacheCloud(req, result.cloud);
    UI.setRealm(req.realm);
    UI.setSeed(req.seed);
    UI.setCount(req.count);
    UI.setHash(result.cloud.hash);
    UI.stats({ splats: result.cloud.count, res: R.w + '\u00d7' + R.h, gen: result.genMs });
    if (!scene.shots[app.shot]) app.shot = 'hero';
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

    if (Q.bench) {
      UI.hideLoading();
      UI.compact(false);
      runBench();
      return;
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
    buildQueue = ER.ui.latestQueue(
      function (req, token) { return loadCloud(req, token); },
      function (result, req) { applyCloud(result, req, first); first = false; },
      { realm: app.realm, seed: app.seed, count: app.count }
    );
    buildQueue.state.onError = function (err) {
      UI.progress(0.02, 'generation failed', String(err && err.message || err));
      UI.showLoading('GENERATION FAILED', String(err && err.message || err));
      app.state = 'ready';
    };
    ER.app.queue = buildQueue;
    ER.app.buildToken = buildQueue.state.token;
    buildQueue.submit({});
  }

  function requestBuild(change) {
    if (!buildQueue) return;
    var wasBuilding = buildQueue.state.building;
    var realmChanged = change.realm !== undefined && change.realm !== app.realm;

    if (realmChanged) {
      app.realm = change.realm;
      var next = ER.sdf.scenes[app.realm];
      UI.setRealm(app.realm);
      if (!next.shots[app.shot]) app.shot = 'hero';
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

    var scene = ER.sdf.scenes[app.realm];
    if (!wasBuilding) {
      UI.showLoading(realmChanged ? 'CROSSING INTO ' + scene.label : 'RESHAPING ' + scene.label,
        realmChanged ? 'unbinding the old ground' : 'reseeding the field');
      UI.compact(app.ready);
      UI.progress(0.03, realmChanged ? 'unbinding the old ground' : 'reseeding the field', scene.sub);
    } else {
      UI.setTitle((realmChanged ? 'CROSSING INTO ' : 'RESHAPING ') + scene.label);
    }
  }

  /* ---------------- deterministic benchmark ---------------- */
  function benchBatch(n) {
    var gl = R.gl, ext = gl.getExtension('EXT_disjoint_timer_query_webgl2'), q = null;
    gl.finish();
    if (ext) { q = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, q); }
    var t0 = C.now();
    for (var i = 0; i < n; i++) R.draw(cam, 0, R.w / R.h);
    var cpuMs = (C.now() - t0) / n;
    if (q) gl.endQuery(ext.TIME_ELAPSED_EXT);
    // A single readback forces the driver to finish all queued frames; on
    // ANGLE/D3D11 gl.finish() alone can return before the GPU has drained.
    var sync = new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, sync);
    gl.finish();
    var throughputMs = (C.now() - t0) / n, gpuMs = null;
    if (q && !gl.getParameter(ext.GPU_DISJOINT_EXT) && gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) {
      gpuMs = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6 / n;
    }
    return { throughputMs: throughputMs, cpuMs: cpuMs, gpuMs: gpuMs };
  }

  function runBench() {
    app.autoQuality = false;
    app.paused = true;
    app.time = 0;
    cam.auto = false;
    cam.paused = true;
    R.opts.animate = 0;
    R.sort(cam, 0);
    R.gl.finish();

    var sortN = Math.max(8, Math.round(Q.benchFrames / 8));
    var tSort = C.now();
    for (var s = 0; s < sortN; s++) R.sort(cam, 0);
    R.gl.finish();
    var sortMs = (C.now() - tSort) / sortN;

    R.sort(cam, 0);
    R.gl.finish();
    var pixel = new Uint8Array(4);
    var gl = R.gl;
    var tDraw = C.now();
    for (var i = 0; i < Q.benchFrames; i++) {
      R.draw(cam, 0, R.w / R.h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    }
    gl.finish();
    var latencyMs = (C.now() - tDraw) / Q.benchFrames;
    var batch = benchBatch(Q.benchFrames);
    var result = {
      realm: app.realm,
      count: R.count,
      frames: Q.benchFrames,
      quality: R.quality,
      internal: [R.w, R.h],
      frameMs: latencyMs,
      latency: latencyMs,
      throughputMs: batch.throughputMs,
      cpuMs: batch.cpuMs,
      gpuMs: batch.gpuMs,
      fps: 1000 / Math.max(latencyMs, 0.0001),
      fpsThroughput: 1000 / Math.max(batch.throughputMs, 0.0001),
      sortMs: sortMs,
      genMs: app.genMs,
      renderer: R.renderer,
      hdr: R.floatTarget
    };
    window.__bench = result;
    document.title = 'BENCH ' + result.fpsThroughput.toFixed(1) + ' FPS / ' +
      batch.throughputMs.toFixed(2) + ' ms (latency ' + latencyMs.toFixed(2) + ' ms)';
    ER.ui.debug(JSON.stringify(result, null, 2), Q.debug || true);
  }

  /* ---------------- coverage metric ---------------- */

  function coverStats(roi) {
    var gl = R.gl, prev = R.opts.viewMode, prevAnim = R.opts.animate, prevFade = R.opts.fade;
    try {
      R.opts.viewMode = 4; R.opts.animate = 0; R.opts.fade = 1;
      R.sort(cam, 0); R.draw(cam, 0, R.w / R.h);
      var x = Math.floor(roi[0] * R.w), y = Math.floor(roi[1] * R.h);
      var w = Math.max(1, Math.floor((roi[2] - roi[0]) * R.w));
      var h = Math.max(1, Math.floor((roi[3] - roi[1]) * R.h));
      var buf = new Uint8Array(w * h * 4), n = w * h;
      // readPixels must stay in this same synchronous task as the R.draw()
      // above: without preserveDrawingBuffer the default framebuffer is
      // cleared once presented, so moving either call to another frame/task
      // would silently read back black.
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      var hist = new Uint32Array(256), sum = 0, i;
      for (i = 0; i < buf.length; i += 4) { hist[buf[i]]++; sum += buf[i]; }
      var below = function (t) { var c = 0; for (var k = 0; k < t; k++) c += hist[k]; return c / n; };
      var pct = function (p) { var c = 0, k = 0; for (; k < 256; k++) { c += hist[k]; if (c >= p * n) break; } return k / 255; };
      return { hole: below(13), thin: below(230), mean: sum / n / 255, p05: pct(0.05), p50: pct(0.5) };
    } finally {
      R.opts.viewMode = prev; R.opts.animate = prevAnim; R.opts.fade = prevFade;
    }
  }

  /* ---------------- layout ---------------- */
  function relayout() {
    var L = ER.ui.layout({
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
      ER.bus.emit('action', 'reset');
    });

    window.addEventListener('keydown', function (e) {
      var tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      var k = e.key;
      if (k === ' ' && tag === 'BUTTON') return;
      if (k === '1') ER.bus.emit('realm', 'erdtree');
      else if (k === '2') ER.bus.emit('realm', 'limgrave');
      else if (k === '3') ER.bus.emit('realm', 'caelid');
      else if (k === 'h' || k === 'H') ER.ui.setCollapsed(!ER.ui.isCollapsed());
      else if (k === 'r' || k === 'R') ER.bus.emit('action', 'reset');
      else if (k === 'v' || k === 'V') cycleShot();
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
        if (!cam.manual) applyShot(ER.sdf.scenes[app.realm], app.shot, 0);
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

  function nextFrameDelay(s) {
    return C.nextFrameDelay(s);
  }

  /* Live state -> nextFrameDelay inputs, kept as one named mapping so the
     pause/wake wiring stays unit-testable. Paused freezes ALL ambient
     motion: `animating` and `auto` are both gated on !app.paused, so an
     idle-paused scene reaches delay -1 and the rAF loop actually stops
     instead of busy-spinning at display rate. */
  function frameDelayInputs(a, c, r) {
    return {
      animating: !a.paused && r.opts.animate > 0.5,
      auto: c.auto && !a.paused,
      tween: !!c.tween,
      vYaw: c.vYaw, vPitch: c.vPitch, distDelta: c.tDist - c.dist,
      dirtySort: a.dirtySort, needsDraw: a.needsDraw, forceDraw: a.forceDraw,
      isSoftware: r.isSoftware
    };
  }

  function loop(t) {
    rafId = 0;
    if (app.state !== 'ready' || !R.count || !R.scene) return;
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
      var interval = 1000 / Math.max(4, Q.sortHz);
      // While orbiting, sort at a bounded rate. Once motion stops, a pending
      // dirty flag forces one final exact ordering before the frame is drawn.
      if ((app.dirtySort && !moved) || now - lastSort >= interval) {
        R.sort(cam, app.time);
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
      R.draw(cam, app.time, R.w / R.h);
      app.lastSoftDraw = now;
      app.needsDraw = false;
      app.forceDraw = false;
    }
    var drawCpuMs = C.now() - tDraw0;

    ER.app.renderer = R;

    if (Q.debug && !app._diag) {
      app._diag = true;
      ER.ui.debug('webgl2 · ' + R.renderer + '\n' + R.diagnose(), true);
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

    if (app.fps < 34) { app.lowFor += elapsed; app.highFor = 0; }
    else if (app.fps > 56) { app.highFor += elapsed; app.lowFor = 0; }
    else {
      app.lowFor = Math.max(0, app.lowFor - elapsed * 0.45);
      app.highFor = Math.max(0, app.highFor - elapsed * 0.25);
    }

    if (app.lowFor > 3.0 && R.quality > 0) {
      R.setQuality(R.quality - 1);
      UI.setScaleLabel(S.pixelArt, R.quality, S.px);
      relayout();
      app.lowFor = 0;
      app.highFor = 0;
    } else if (app.highFor > 6.0 && R.quality < 3) {
      R.setQuality(R.quality + 1);
      UI.setScaleLabel(S.pixelArt, R.quality, S.px);
      relayout();
      app.highFor = 0;
      app.lowFor = 0;
    }
  }

  /* ---------------- selftest ---------------- */
  function selftest() {
    var pass = 0, fail = 0, lines = [], coverLine = '';
    function ok(name, cond) {
      if (cond) { pass++; } else { fail++; lines.push('FAIL ' + name); }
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
    ok('panel starts inert', !!(document.getElementById('panel') &&
      document.getElementById('panel').hasAttribute('inert')));
    ok('dock exposes realms and shots',
      document.querySelectorAll('#dock-realms .dock-btn').length === 3 &&
      document.querySelectorAll('#dock-shots .dock-btn').length >= 2);
    ok('title tracks realm', (function () {
      var t = document.getElementById('realm-title');
      return !!t && t.textContent.indexOf(ER.sdf.scenes[app.realm].label) === 0;
    })());
    ok('canvas covers stage', (function () {
      var v = document.getElementById('view');
      var w = parseFloat(v.style.width) || 0, h = parseFloat(v.style.height) || 0;
      return w >= window.innerWidth - 1 && h >= window.innerHeight - 1;
    })());

    if (R && R.count) {
      ok('material table count', !!R.materials && R.materials.list.length >= 1 && R.materials.list.length <= 32);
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
      ok('splat programs linked', !!R.progSplat && !!R.progComposite && !!R.progFinal);
      var targetsOk = !!R.fbo && !!R.ldrFbo && !!R.fboTex && !!R.ldrTex;
      if (targetsOk) {
        R.gl.bindFramebuffer(R.gl.FRAMEBUFFER, R.fbo);
        if (R.gl.checkFramebufferStatus(R.gl.FRAMEBUFFER) !== R.gl.FRAMEBUFFER_COMPLETE) targetsOk = false;
        R.gl.bindFramebuffer(R.gl.FRAMEBUFFER, R.ldrFbo);
        if (R.gl.checkFramebufferStatus(R.gl.FRAMEBUFFER) !== R.gl.FRAMEBUFFER_COMPLETE) targetsOk = false;
        R.gl.bindFramebuffer(R.gl.FRAMEBUFFER, null);
      }
      ok('post targets complete', targetsOk);
      ok('GL resource counts stable', !!R.glCounts && R.glCounts.textures === 5 && R.glCounts.framebuffers === 3 && R.glCounts.buffers === 2);
      var cloud = R.cloud;
      ok('cloud count exact', cloud.count === app.count && R.count === app.count);
      ok('cloud hash present', /^[0-9A-F]{8}$/.test(cloud.hash || ''));
      ok('orientation present', !!cloud.ori && cloud.ori.length >= cloud.count);
      ok('finite bounds', (function () {
        var k, tail = cloud.count - 1;
        for (k = 0; k < 64; k++) {
          var q = (cloud.count * k / 64) | 0;
          if (!isFinite(cloud.pos[q * 3]) || !isFinite(cloud.pos[q * 3 + 1]) ||
              !isFinite(cloud.col[q * 3]) || !isFinite(cloud.rad[q])) return false;
        }
        return isFinite(cloud.pos[tail * 3 + 2]) && isFinite(cloud.alp[tail]);
      })());

      R.sort(cam, 0);
      var ord = R.orderArr, n = R.count, mono = true;
      var eye = cam.eye();
      var fx = cam.target[0] - eye[0], fy = cam.target[1] - eye[1], fz = cam.target[2] - eye[2];
      var fl = 1 / Math.hypot(fx, fy, fz);
      fx *= fl; fy *= fl; fz *= fl;
      var prev = 1e9, i, d;
      for (i = 0; i < n; i += 97) {
        var sp = ER.sample.sortPosition(R.cloud, ord[i], 0, false);
        d = (sp[0] - eye[0]) * fx + (sp[1] - eye[1]) * fy + (sp[2] - eye[2]) * fz;
        // Points behind the camera share the near clamp bucket and are never
        // visible; only visible depth ordering is part of the rendering contract.
        if (d < 0) continue;
        if (d > prev + 0.35) { mono = false; break; }
        prev = d;
      }
      ok('sort order monotonic', mono);
      ok('all indices present', (function () {
        var seen = new Uint8Array(n), k;
        for (k = 0; k < n; k++) seen[ord[k]] = 1;
        for (k = 0; k < n; k++) if (!seen[k]) return false;
        return true;
      })());

      var cov = coverStats(COVER_ROI[app.realm]);
      window.__cover = {};
      window.__cover[app.realm] = cov;
      ok('coverage metric sane', cov.mean > 0 && cov.mean <= 1 &&
        cov.hole >= 0 && cov.hole <= 1 && cov.thin >= cov.hole && cov.thin <= 1);
      coverLine = '\ncover ' + app.realm +
        ' hole=' + (cov.hole * 100).toFixed(1) + '%' +
        ' thin=' + (cov.thin * 100).toFixed(1) + '%' +
        ' mean=' + (cov.mean * 100).toFixed(1) + '%';
      R.draw(cam, 0, R.w / R.h);
      ok('coverBoost uploaded', Math.abs(R.gl.getUniform(R.progPost, R.uPost.uCoverBoost) - R.coverBoost) < 1e-6);
    }

    var txt = 'SELFTEST  PASS ' + pass + '  FAIL ' + fail +
      (fail ? '\n' + lines.join('\n') : '\nall checks green') +
      '\nrenderer ' + (R ? R.renderer : 'n/a') + coverLine;
    ER.ui.debug(txt, true);
    document.title = 'SELFTEST ' + pass + '/' + (pass + fail);
  }

  ER.app = { boot: boot, app: app, selftest: selftest, coverStats: coverStats, frameDelayInputs: frameDelayInputs, COVER_ROI: COVER_ROI };
  if (Q.selftest) {
    window.addEventListener('load', function () {
      var tries = 0;
      (function waitReady() {
        if (app.state === 'ready' || tries++ > 80) { setTimeout(selftest, 100); return; }
        setTimeout(waitReady, 100);
      })();
    });
  }
  window.addEventListener('load', boot);
})(window.ER = window.ER || {});
