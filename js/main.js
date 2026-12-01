/* main.js — boot, realm switching, input, the frame loop. */
(function (ER) {
  'use strict';
  var C = ER.core;

  var qp = new URLSearchParams(location.search);
  function qInt(name, fallback, lo, hi) {
    if (qp.get(name) === null) return fallback;
    var n = parseInt(qp.get(name), 10);
    if (!isFinite(n)) n = fallback;
    return C.clamp(n, lo, hi);
  }
  function qNum(name, fallback, lo, hi) {
    if (qp.get(name) === null) return fallback;
    var n = parseFloat(qp.get(name));
    if (!isFinite(n)) n = fallback;
    return C.clamp(n, lo, hi);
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
    yaw: qp.get('yaw') ? parseFloat(qp.get('yaw')) : null,
    pitch: qp.get('pitch') ? parseFloat(qp.get('pitch')) : null,
    dist: qp.get('dist') ? parseFloat(qp.get('dist')) : null
  };

  var app = {
    state: 'boot', realm: 'erdtree', seed: 'aster', shot: 'hero',
    count: 150000, time: 0, paused: false,
    fps: 0, frameMs: 16.7, genMs: 0, sortMs: 0,
    dirtySort: true, lastStats: 0, lastAutoAt: 0, autoQuality: true, lowFor: 0, highFor: 0,
    needsDraw: true, countTimer: 0, lastSoftDraw: 0,
    cache: {}, cacheOrder: []
  };

  var R, cam, UI, S, canvas, lastT = 0, lastSort = 0, relayoutPending = false;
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
    app.dirtySort = true;
    app.needsDraw = true;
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
    R.opts.viewMode = Q.view === 'normals' ? 1 : Q.view === 'ao' ? 2 : Q.view === 'depth' ? 3 : 0;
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
    if (!Q.dof) R.opts.dof = 0;
    if (!Q.bloom) R.opts.bloom = 0;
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

    var fastBoot = Q.freeze || Q.autostart;
    staged(build(app.realm, app.seed, app.count, true), scene, fastBoot ? 180 : 1500, function () {
      app.state = 'ready';
      setTimeout(function () {
        ER.ui.hideLoading();
        document.body.classList.add('ready');
        document.body.setAttribute('data-state', 'ready');
        document.body.setAttribute('data-realm', app.realm);
        if (Q.bench) { runBench(); return; }
        lastT = C.now();
        wakeLoop();
      }, fastBoot ? 40 : 420);
    });

    if (Q.debug) {
      ER.ui.debug('webgl2 · ' + R.renderer + '\nfloat target: ' + (R.floatTarget ? 'rgba16f' : 'rgba8'), true);
    }

    /* bus wiring */
    ER.bus.on('realm', function (id) { switchRealm(id); });
    ER.bus.on('shot', function (name) { applyShot(ER.sdf.scenes[app.realm], name, 600); });
    ER.bus.on('seed', function (v) { app.seed = v; rebuild(); });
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
        app.countTimer = setTimeout(rebuild, 520);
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

  function build(id, seed, count, quiet) {
    var key = cacheKey(id, seed, count);
    var scene = ER.sdf.scenes[id];
    var t0 = C.now();

    if (app.cache[key]) {
      var hit = app.cache[key];
      R.applySky(scene);
      R.upload(hit);
      app.genMs = 0;
      UI.setHash(hit.hash);
      UI.stats({ splats: hit.count, res: R.w + '\u00d7' + R.h, gen: 0 });
      return Promise.resolve(hit);
    }

    return ER.sample.build(scene, seed, count, quiet ? null : function (p, i, total) {
      var name = scene.emit[Math.min(i, scene.emit.length - 1)];
      var label = p >= 0.999 ? 'first light'
        : 'sampling ' + (name ? name.name.replace(/([A-Z])/g, ' $1').toLowerCase().trim() : 'the field');
      UI.progress(0.06 + p * 0.9, label, scene.sub);
    }).then(function (cloud) {
      app.genMs = C.now() - t0;
      R.applySky(scene);
      R.upload(cloud);
      UI.setHash(cloud.hash);
      UI.stats({ splats: cloud.count, res: R.w + '\u00d7' + R.h, gen: app.genMs });
      app.cache[key] = cloud;
      app.cacheOrder.push(key);
      while (app.cacheOrder.length > 3) delete app.cache[app.cacheOrder.shift()];
      return cloud;
    });
  }

  /* ---------------- loading timeline ----------------
     The build itself takes ~150ms. Run a paced four-stage sequence on top of
     it so the page has the same rhythm as the reference, without lying about
     what is happening: the bar only reaches 100% once the cloud is in. */
  var STAGES = ['reading the golden order', 'sampling the bough',
                'baking occlusion', 'first light'];

  function staged(promise, scene, minMs, onDone) {
    var t0 = C.now(), built = false, result = null;
    promise.then(function (c) { result = c; built = true; });
    var tick = setInterval(function () {
      var t = Math.min(1, (C.now() - t0) / minMs);
      if (built && t >= 1) {
        clearInterval(tick);
        ER.ui.progress(1, STAGES[3], scene.epigraph);
        onDone(result);
        return;
      }
      var stage = t < 0.40 ? 0 : t < 0.78 ? 1 : 2;
      ER.ui.progress(Math.min(0.94, t * 0.94), STAGES[built ? 2 : stage], scene.sub);
    }, 80);
  }

  /* ---------------- deterministic benchmark ---------------- */
  function runBench() {
    app.autoQuality = false;
    app.paused = true;
    app.time = 0;
    cam.auto = false;
    cam.paused = true;
    R.opts.animate = 0;
    R.sort(cam);
    R.gl.finish();

    var sortN = Math.max(8, Math.round(Q.benchFrames / 8));
    var tSort = C.now();
    for (var s = 0; s < sortN; s++) R.sort(cam);
    R.gl.finish();
    var sortMs = (C.now() - tSort) / sortN;

    R.sort(cam);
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
    var frameMs = (C.now() - tDraw) / Q.benchFrames;
    var result = {
      realm: app.realm,
      count: R.count,
      frames: Q.benchFrames,
      quality: R.quality,
      internal: [R.w, R.h],
      frameMs: frameMs,
      fps: 1000 / Math.max(frameMs, 0.0001),
      sortMs: sortMs,
      genMs: app.genMs,
      renderer: R.renderer,
      hdr: R.floatTarget
    };
    window.__bench = result;
    document.title = 'BENCH ' + result.fps.toFixed(1) + ' FPS / ' + frameMs.toFixed(2) + ' ms';
    ER.ui.debug(JSON.stringify(result, null, 2), Q.debug || true);
  }

  /* ---------------- switching ---------------- */
  function switchRealm(id) {
    if (app.state === 'building' || id === app.realm) return;
    app.state = 'building';
    app.realm = id;
    UI.setRealm(id);
    var scene = ER.sdf.scenes[id];
    UI.showLoading('CROSSING INTO ' + scene.label, 'unbinding the old ground');
    UI.compact(true);
    UI.progress(0.03, 'unbinding the old ground', scene.sub);

    var fastSwitch = Q.freeze || Q.autostart;
    applyShot(scene, app.shot, (R.isSoftware || fastSwitch) ? 0 : 700);
    R.opts.fade = 0.25;

    staged(build(id, app.seed, app.count, true), scene, fastSwitch ? 260 : 1100, function () {
      if (R.isSoftware || fastSwitch) {
        R.opts.fade = 1;
      } else {
        var t0 = C.now();
        (function fadeIn() {
          var k = Math.min(1, (C.now() - t0) / 160);
          R.opts.fade = 0.25 + 0.75 * k;
          if (k < 1) requestAnimationFrame(fadeIn);
        })();
      }
      app.state = 'ready';
      app.dirtySort = true;
      app.needsDraw = true;
      wakeLoop();
      setTimeout(function () {
        ER.ui.hideLoading();
        ER.ui.compact(false);
      }, fastSwitch ? 500 : 2600);
    });
  }

  function rebuild() {
    if (app.state === 'building') return;
    var id = app.realm, scene = ER.sdf.scenes[id];
    app.state = 'building';
    ER.ui.showLoading('RESHAPING ' + scene.label, 'reseeding the field');
    ER.ui.compact(true);
    staged(build(id, app.seed, app.count, true), scene, 900, function () {
      app.state = 'ready';
      app.dirtySort = true;
      setTimeout(function () { ER.ui.hideLoading(); ER.ui.compact(false); }, 1500);
    });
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
    if (softTimer) {
      clearTimeout(softTimer);
      softTimer = 0;
    }
    if (!rafId) rafId = requestAnimationFrame(loop);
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
    var dt = Math.min(R.isSoftware ? 0.35 : 0.05, (now - lastT) / 1000);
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
        R.sort(cam);
        lastSort = now;
        app.dirtySort = false;
      }
    }

    var wantDraw = animating || moved || app.dirtySort || justResized || !app.paused || app.forceDraw;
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
    if (dt < 0.5) {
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

    if (R.isSoftware) {
      var active = !!cam.tween || Math.abs(cam.vYaw) > 1e-4 || Math.abs(cam.vPitch) > 1e-4 ||
                   Math.abs(cam.tDist - cam.dist) > 1e-2 || app.dirtySort || app.needsDraw;
      if (active) scheduleLoop(110);
      else if (!app.paused && (animating || cam.auto)) scheduleLoop(420);
    } else {
      scheduleLoop(0);
    }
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
    var pass = 0, fail = 0, lines = [];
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
      ok('splat programs linked', !!R.progSplat && !!R.progPost);
      var targetsOk = !!R.postTargets && R.postTargets.length === 4;
      if (targetsOk) {
        for (var ti = 0; ti < R.postTargets.length; ti++) {
          R.gl.bindFramebuffer(R.gl.FRAMEBUFFER, R.postTargets[ti].fbo);
          if (R.gl.checkFramebufferStatus(R.gl.FRAMEBUFFER) !== R.gl.FRAMEBUFFER_COMPLETE) targetsOk = false;
        }
        R.gl.bindFramebuffer(R.gl.FRAMEBUFFER, null);
      }
      ok('post targets complete', targetsOk);
      ok('GL resource counts stable', !!R.glCounts && R.glCounts.textures === 8 && R.glCounts.framebuffers === 5 && R.glCounts.buffers === 2);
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

      var ord = R.orderArr, n = R.count, mono = true;
      var p = R.cloud.pos, eye = cam.eye();
      var fx = cam.target[0] - eye[0], fy = cam.target[1] - eye[1], fz = cam.target[2] - eye[2];
      var fl = 1 / Math.hypot(fx, fy, fz);
      fx *= fl; fy *= fl; fz *= fl;
      var prev = 1e9, i, d;
      for (i = 0; i < n; i += 97) {
        var o = ord[i] * 3;
        d = (p[o] - eye[0]) * fx + (p[o + 1] - eye[1]) * fy + (p[o + 2] - eye[2]) * fz;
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
    }

    var txt = 'SELFTEST  PASS ' + pass + '  FAIL ' + fail +
      (fail ? '\n' + lines.join('\n') : '\nall checks green') +
      '\nrenderer ' + (R ? R.renderer : 'n/a');
    ER.ui.debug(txt, true);
    document.title = 'SELFTEST ' + pass + '/' + (pass + fail);
  }

  ER.app = { boot: boot, app: app, selftest: selftest };
  if (Q.selftest) { window.addEventListener('load', function () { setTimeout(selftest, 1500); }); }
  window.addEventListener('load', boot);
})(window.ER = window.ER || {});
