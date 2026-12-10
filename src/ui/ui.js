/* ui.js — drawer wiring, loading sequence, stats readout, canvas layout.
   Talks to the rest of the app only through the bus.
   M1.9 redesign (v4 §8): drawer replaces the panel, per-realm theme tokens,
   self-hosted fonts, quality/bake/sun/debug controls. Bus contract is
   additive-only: existing events unchanged; param gains
   quality/sunAzimuth/sunElevation/bake, toggle gains debugView.
   Pure layout helpers live in ./layout.js (single source); re-exported
   on UI for main.js parity. */
import { C } from '../core/index.js';
import { bus } from '../core/bus.js';
import { sdf } from '../art/sdf/index.js';
import { computeLayout, mergeIntent, latestQueue } from './layout.js';
import { applyTheme } from './theme.js';
import { ICONS } from './icons.js';

var $ = function (id) { return document.getElementById(id); };

var WORDS = ['aster', 'gilded', 'hollow', 'ashen', 'verdant', 'pale', 'thorn',
             'ember', 'quiet', 'sable', 'morning', 'riven', 'wander', 'vesper',
             'graven', 'still'];

var el = {};
var state = {
  realm: 'erdtree',
  seed: 'aster',
  count: 150000,
  size: 1,
  px: 3,
  ditherAmount: 0.6,
  ditherOn: false,
  pixelArt: false,
  splatView: false,
  animate: true,
  autoOrbit: true,
  shot: 'hero',
  collapsed: false,
  quality: 2,
  bake: 'cpu',
  debugView: false
};
var spark = [];
var SPARK_N = 84;
var DEBUG_VIEWS = ['OFF', 'NORMALS', 'AO', 'DEPTH', 'COVER'];
var debugMode = 0;

function setToggle(btn, on) {
  if (!btn) return;
  btn.classList.toggle('on', !!on);
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
}

function setSeg(seg, attr, value) {
  if (!seg) return;
  Array.prototype.forEach.call(seg.querySelectorAll('button'), function (b) {
    var on = b.getAttribute(attr) === String(value);
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function init() {
  el.drawer = $('drawer');
  el.body = document.querySelector('.drawer-body');
  el.tabs = Array.prototype.slice.call(document.querySelectorAll('.wtab'));
  el.dockRealm = Array.prototype.slice.call(document.querySelectorAll('#dock-realms .dock-btn'));
  el.dockShots = Array.prototype.slice.call(document.querySelectorAll('#dock-shots .dock-btn'));
  el.titleRealm = $('realm-title');
  el.titleEpigraph = $('realm-epigraph');
  el.seed = $('seed');
  el.seedRandom = $('seed-random');
  el.count = $('count');
  el.size = $('size');
  el.px = $('px');
  el.dither = $('dither');
  el.outCount = $('count-out');
  el.outSize = $('size-out');
  el.outPx = $('px-out');
  el.outDither = $('dither-out');
  el.quality = $('quality');
  el.outQuality = $('quality-out');
  el.bake = $('bake');
  el.outBake = $('bake-out');
  el.sunAz = $('sun-az');
  el.sunEl = $('sun-el');
  el.outSunAz = $('sun-az-out');
  el.outSunEl = $('sun-el-out');
  el.tPixel = $('t-pixel');
  el.tSplat = $('t-splat');
  el.tDither = $('t-dither');
  el.tAnim = $('t-anim');
  el.tRotate = $('t-rotate');
  el.tDebug = $('t-debug');
  el.btnReset = $('btn-reset');
  el.btnCollapse = $('btn-collapse');
  el.btnReopen = $('drawer-open');
  el.pxRow = el.px.closest('section');
  el.loading = $('loading');
  el.loadBar = $('load-bar');
  el.loadMsg = $('load-msg');
  el.loadSub = $('load-sub');
  el.loadTitle = $('load-title');
  el.frame = $('frame');
  el.view = $('view');
  el.debug = $('debug');
  el.hash = $('foot-hash');
  el.contextLost = $('context-lost');
  el.s = {
    fps: $('s-fps'), frame: $('s-frame'), splats: $('s-splats'),
    res: $('s-res'), sort: $('s-sort'), gen: $('s-gen')
  };
  el.graph = $('graph');
  el.gctx = el.graph.getContext('2d');

  /* line icons for dock shots + drawer sigil */
  Array.prototype.forEach.call(document.querySelectorAll('[data-icon]'), function (n) {
    var k = n.getAttribute('data-icon');
    if (ICONS[k]) n.innerHTML = ICONS[k];
  });

  /* ---- realm tabs ---- */
  el.tabs.forEach(function (t) {
    t.addEventListener('click', function () {
      var id = t.getAttribute('data-realm');
      if (id !== state.realm) bus.emit('realm', id);
    });
  });

  el.dockRealm.forEach(function (t) {
    t.addEventListener('click', function () {
      var id = t.getAttribute('data-realm');
      if (id !== state.realm) bus.emit('realm', id);
    });
  });
  el.dockShots.forEach(function (b) {
    b.addEventListener('click', function () {
      if (b.disabled) return;
      bus.emit('shot', b.getAttribute('data-shot'));
    });
  });

  /* ---- collapse ---- */
  el.btnCollapse.addEventListener('click', function () { setCollapsed(true); });
  el.btnReopen.addEventListener('click', function () { setCollapsed(false); });

  /* ---- quality + bake segmented controls ---- */
  if (el.quality) {
    /* M4.9: Q0–Q4 are static markup (index.html + dev/app.html) and
       styles.css lays .seg out as repeat(5,1fr) (.seg.bake keeps its own
       3-column override). Generic wiring only — no runtime button creation. */
    Array.prototype.forEach.call(el.quality.querySelectorAll('button'), function (b) {
      b.addEventListener('click', function () {
        bus.emit('param', { key: 'quality', value: parseInt(b.getAttribute('data-quality'), 10) });
      });
    });
  }
  if (el.bake) {
    Array.prototype.forEach.call(el.bake.querySelectorAll('button'), function (b) {
      b.addEventListener('click', function () {
        bus.emit('param', { key: 'bake', value: b.getAttribute('data-bake') });
      });
    });
  }
  /* ---- sun sliders (parsed in main.js; no visual effect until M2a) ---- */
  if (el.sunAz) {
    el.sunAz.addEventListener('input', function () {
      var v = parseFloat(el.sunAz.value);
      el.outSunAz.textContent = v.toFixed(0) + '°';
      bus.emit('param', { key: 'sunAzimuth', value: v });
    });
  }
  if (el.sunEl) {
    el.sunEl.addEventListener('input', function () {
      var v = parseFloat(el.sunEl.value);
      el.outSunEl.textContent = v.toFixed(0) + '°';
      bus.emit('param', { key: 'sunElevation', value: v });
    });
  }

  setModeControls();

  /* ---- seed ---- */
  function commitSeed() {
    var v = (el.seed.value || '').trim();
    if (!v) { el.seed.value = state.seed; return; }
    if (v === state.seed) return;
    state.seed = v;
    bus.emit('seed', v);
  }
  el.seed.addEventListener('change', commitSeed);
  el.seed.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { el.seed.blur(); commitSeed(); }
  });
  el.seedRandom.addEventListener('click', function () {
    var w;
    do { w = WORDS[(Math.random() * WORDS.length) | 0]; } while (w === state.seed);
    state.seed = w;
    el.seed.value = w;
    bus.emit('seed', w);
  });

  /* ---- sliders ---- */
  function slider(input, out, key, fmt, emit) {
    input.addEventListener('input', function () {
      var v = parseFloat(input.value);
      state[key] = v;
      out.innerHTML = fmt(v);
      if (emit) emit(v);
      bus.emit('param', { key: key, value: v });
    });
  }
  slider(el.count, el.outCount, 'count', function (v) { return v.toLocaleString('en-US'); });
  slider(el.size, el.outSize, 'size', function (v) { return v.toFixed(2) + '&times;'; });
  slider(el.px, el.outPx, 'px', function (v) { return v + ' px'; });
  slider(el.dither, el.outDither, 'ditherAmount', function (v) { return v.toFixed(2); },
    function (v) {
      if (v <= 0 && state.ditherOn) {
        state.ditherOn = false;
        setToggle(el.tDither, false);
        bus.emit('toggle', { key: 'ditherOn', value: false });
      }
    });

  /* ---- toggles ---- */
  function bindToggle(btn, key, onChange) {
    btn.addEventListener('click', function () {
      var on = !btn.classList.contains('on');
      setToggle(btn, on);
      state[key] = on;
      if (onChange) onChange(on);
      bus.emit('toggle', { key: key, value: on });
    });
  }
  bindToggle(el.tPixel, 'pixelArt', function () {
    setModeControls();
    bus.emit('action', 'relayout');
  });
  bindToggle(el.tSplat, 'splatView');
  bindToggle(el.tAnim, 'animate');
  bindToggle(el.tRotate, 'autoOrbit');
  /* Debug views cycle (M3 欠账): off -> normals -> ao -> depth -> cover -> off.
     Emitted as a param (0..4) so the renderer can switch viewMode directly.
     The label/pressed state itself lives in setDebugView so ?view= at boot can
     drive the same button. */
  el.tDebug.addEventListener('click', function () {
    setDebugView((debugMode + 1) % DEBUG_VIEWS.length);
    bus.emit('param', { key: 'debugView', value: debugMode });
  });
  el.tDither.addEventListener('click', function () {
    var on = !state.ditherOn;
    // Dither is a display-space operation. Turning it on from Cinematic is an
    // explicit request for the pixel pipeline, not a no-op.
    if (on && !state.pixelArt) {
      state.pixelArt = true;
      setToggle(el.tPixel, true);
      setModeControls();
      bus.emit('toggle', { key: 'pixelArt', value: true });
    }
    state.ditherOn = on;
    if (on && state.ditherAmount <= 0) {
      state.ditherAmount = 0.6;
      el.dither.value = 0.6;
      el.outDither.textContent = '0.60';
    }
    setToggle(el.tDither, on && state.pixelArt);
    bus.emit('toggle', { key: 'ditherOn', value: on });
  });
  el.btnReset.addEventListener('click', function () {
    el.btnReset.classList.add('on');
    setTimeout(function () { el.btnReset.classList.remove('on'); }, 150);
    bus.emit('action', 'reset');
  });

  window.addEventListener('resize', function () { bus.emit('action', 'relayout'); });

  setCollapsed(true, true);

  return state;
}

/* ---------- layout ---------- */
function setModeControls() {
  if (!el.view) return;
  el.view.classList.toggle('pixel', state.pixelArt);
  el.px.disabled = !state.pixelArt;
  el.dither.disabled = !state.pixelArt;
  if (el.pxRow) el.pxRow.classList.toggle('dim', !state.pixelArt);
  setToggle(el.tPixel, state.pixelArt);
  setToggle(el.tDither, state.ditherOn && state.pixelArt);
}

function layout(o) {
  var stage = document.getElementById('stage');
  var sw = stage ? stage.clientWidth : window.innerWidth;
  var sh = stage ? stage.clientHeight : window.innerHeight;
  var L = computeLayout({
    sw: sw, sh: sh, pixelArt: o.pixelArt, px: o.px, res: o.res
  });
  el.view.style.width = L.cssW + 'px';
  el.view.style.height = L.cssH + 'px';
  el.frame.style.width = L.cssW + 'px';
  el.frame.style.height = L.cssH + 'px';
  return L;
}

function setScaleLabel(pixelArt, quality, px) {
  state.quality = quality;
  if (pixelArt) {
    el.outPx.textContent = (px || 3) + ' px';
    el.px.disabled = false;
  } else {
    el.outPx.textContent = 'Q' + quality;
    el.px.disabled = true;
  }
  setQuality(quality);
}

function setPixelMode(on) {
  state.pixelArt = !!on;
  setModeControls();
}

function setDither(on, amount) {
  if (amount !== undefined) {
    state.ditherAmount = amount;
    el.dither.value = amount;
    el.outDither.textContent = Number(amount).toFixed(2);
  }
  state.ditherOn = !!on;
  setModeControls();
}

function setSeed(v) {
  state.seed = v;
  el.seed.value = v;
}

function setCount(v) {
  state.count = v;
  el.count.value = v;
  el.outCount.textContent = v.toLocaleString('en-US');
}

function setQuality(q) {
  state.quality = q;
  if (el.outQuality) el.outQuality.textContent = 'Q' + q;
  setSeg(el.quality, 'data-quality', q);
}

function setBake(src) {
  state.bake = src;
  if (el.outBake) el.outBake.textContent = String(src).toUpperCase();
  setSeg(el.bake, 'data-bake', src);
}

/* Sync the debug-view button with the renderer (boot ?view=, or any other
   driver). Without this the button always started at OFF and the first click
   jumped to NORMALS while the canvas was already showing another view. */
function setDebugView(mode) {
  var m = Math.max(0, Math.min(DEBUG_VIEWS.length - 1, mode | 0));
  debugMode = m;
  state.debugView = m > 0;
  if (!el.tDebug) return;
  setToggle(el.tDebug, m > 0);
  el.tDebug.textContent = m > 0 ? 'DEBUG VIEW · ' + DEBUG_VIEWS[m] : 'DEBUG VIEW';
}

/* ---------- loading ---------- */
function setTitle(t) { el.loadTitle.textContent = t; }

function progress(p, msg, sub) {
  var pct = Math.round(Math.max(2, Math.min(100, p * 100)));
  el.loadBar.style.width = pct + '%';
  var track = el.loadBar.parentNode;
  if (track) track.setAttribute('aria-valuenow', String(pct));
  if (msg !== undefined) el.loadMsg.textContent = msg;
  if (sub !== undefined) el.loadSub.textContent = sub;
}

function compact(on) {
  el.loading.classList.toggle('compact', !!on);
}

function hideLoading() {
  el.loading.classList.add('hidden');
  el.loading.setAttribute('aria-hidden', 'true');
}

function showLoading(title, msg) {
  el.loading.classList.remove('hidden', 'compact');
  el.loading.style.display = '';
  el.loading.setAttribute('aria-hidden', 'false');
  if (title) setTitle(title);
  if (msg) el.loadMsg.textContent = msg;
  el.loadBar.style.width = '2%';
}

/* ---------- drawer state ---------- */
function setShot(name) {
  var scene = sdf && sdf.scenes ? sdf.scenes[state.realm] : null;
  var avail = scene ? scene.shots : {};
  state.shot = avail && avail[name] ? name : 'hero';
  el.dockShots.forEach(function (b) {
    var on = b.getAttribute('data-shot') === state.shot;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  var group = document.getElementById('dock-shots');
  if (group) group.setAttribute('data-active', state.shot);
}

function setRealm(id) {
  state.realm = id;
  applyTheme(id);
  el.tabs.forEach(function (t) {
    var active = t.getAttribute('data-realm') === id;
    t.classList.toggle('on', active);
    t.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
  el.dockRealm.forEach(function (t) {
    var active = t.getAttribute('data-realm') === id;
    t.classList.toggle('on', active);
    t.setAttribute('aria-pressed', active ? 'true' : 'false');
  });

  var scene = sdf && sdf.scenes ? sdf.scenes[id] : null;
  if (!scene) return;
  if (el.titleRealm) el.titleRealm.textContent = scene.label + ' \u00b7 ' + scene.sub;
  if (el.titleEpigraph) el.titleEpigraph.textContent = scene.epigraph;
  var avail = scene.shots || {};
  el.dockShots.forEach(function (b) {
    var name = b.getAttribute('data-shot');
    var on = !!avail[name];
    b.hidden = !on;
    b.disabled = !on;
    b.setAttribute('aria-hidden', on ? 'false' : 'true');
  });
  if (!avail[state.shot]) state.shot = 'hero';
  setShot(state.shot);
}

function setDrawer(open) {
  state.collapsed = !open;
  el.drawer.classList.toggle('collapsed', state.collapsed);
  el.drawer.setAttribute('aria-hidden', state.collapsed ? 'true' : 'false');
  if (state.collapsed) el.drawer.setAttribute('inert', '');
  else el.drawer.removeAttribute('inert');
  el.btnReopen.setAttribute('aria-expanded', state.collapsed ? 'false' : 'true');
  document.body.classList.toggle('drawer-collapsed', state.collapsed);
}

function setCollapsed(on, silent) {
  setDrawer(!on);
  if (silent) return;
  bus.emit('action', 'relayout');
  if (state.collapsed) el.btnReopen.focus({ preventScroll: true });
  else el.btnCollapse.focus({ preventScroll: true });
}

function showContextLost(on) {
  if (el.contextLost) el.contextLost.classList.toggle('show', !!on);
}

function isCollapsed() { return state.collapsed; }

function setHash(h) { el.hash.textContent = 'HASH ' + h; }

/* ---------- stats ---------- */
function stats(o) {
  if (o.fps !== undefined) {
    el.s.fps.textContent = o.fps.toFixed(0);
    spark.push(o.fps);
    if (spark.length > SPARK_N) spark.shift();
    drawSpark();
  }
  if (o.frame !== undefined) el.s.frame.textContent = o.frame.toFixed(1) + ' ms';
  if (o.splats !== undefined) el.s.splats.textContent = o.splats.toLocaleString('en-US');
  if (o.res !== undefined) el.s.res.textContent = o.res;
  if (o.sort !== undefined) el.s.sort.textContent = o.sort.toFixed(1) + ' ms';
  if (o.gen !== undefined) el.s.gen.textContent = o.gen.toFixed(0) + ' ms';
}

function drawSpark() {
  var g = el.gctx, w = el.graph.width, h = el.graph.height;
  g.clearRect(0, 0, w, h);
  g.fillStyle = '#0f0c15';
  g.fillRect(0, 0, w, h);
  g.strokeStyle = '#2a2436';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(0, h - 12.5);
  g.lineTo(w, h - 12.5);
  g.stroke();

  var n = spark.length;
  if (n < 2) return;
  var step = w / (SPARK_N - 1);
  // bars, pixel-art style
  for (var i = 0; i < n; i++) {
    var v = C.clamp(spark[i] / 75, 0, 1);
    var bh = Math.max(1, Math.round(v * (h - 3)));
    var x = Math.round(i * step);
    g.fillStyle = spark[i] > 52 ? '#9fbb78' : (spark[i] > 34 ? '#c8b06a' : '#b5654a');
    g.fillRect(x, h - bh, Math.max(1, Math.round(step) - 1), bh);
  }
}

function debug(text, on) {
  el.debug.textContent = text;
  el.debug.style.display = on ? 'block' : 'none';
}

export var UI = {
  init: init, layout: layout, progress: progress, compact: compact,
  hideLoading: hideLoading, showLoading: showLoading, setTitle: setTitle,
  setRealm: setRealm, setShot: setShot, setCollapsed: setCollapsed, isCollapsed: isCollapsed,
  setDrawer: setDrawer,
  setScaleLabel: setScaleLabel, setPixelMode: setPixelMode, setDither: setDither,
  setSeed: setSeed, setCount: setCount, setQuality: setQuality, setBake: setBake,
  setDebugView: setDebugView,
  showContextLost: showContextLost,
  stats: stats, setHash: setHash, debug: debug, state: state,
  computeLayout: computeLayout, mergeIntent: mergeIntent, latestQueue: latestQueue
};
