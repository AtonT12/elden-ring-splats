/* sample.js — turns a realm definition into a point cloud.
   Two phases per point: place it on a surface, then bake light into it.
   Deterministic: same realm+seed+count always yields the same hash. */
  import { C } from '../core/index.js';
import { flags } from '../core/flags.js';
import { normalize } from '../art/materials.js';
import { localRng } from '../art/geometry.js';
import { HA, AO_W, SUN_T } from './bakeTerms.js';
import { bakeLight, finishPoint, surfaceKey } from './bakeCPU.js';
import { animCPU } from './anim.js';

  function makeCloud(cap) {
    var B = {
      cap: cap, count: 0,
      pos: new Float32Array(cap * 3),
      nor: new Float32Array(cap * 3),
      col: new Float32Array(cap * 3),
      rad: new Float32Array(cap),
      alp: new Float32Array(cap),
      ani: new Float32Array(cap),
      pha: new Float32Array(cap),
      ao: new Float32Array(cap),
      ori: new Float32Array(cap),
      alb: new Float32Array(cap * 4),   // c0.rgb + mult (M2.1; GPU bake input, not hashed)
      wx: new Float32Array(cap * 4),    // mossAmt, dustAmt, postMul, glowG (M2.1)
      wpar: new Float32Array(cap * 4),  // moss, wear, erosion, wetness (M2 synthesis input, not hashed)
      bakeAux: new Float32Array(cap * 4), // localWet, noAO, shadow, dbl (per-point bake masks, not hashed)
      aoCPU: null, shCPU: null,         // separate ao/sh, only when bake === 'both' (M2.4)
      bakeMode: 'cpu',
      mat: new Uint16Array(cap),
      rng: Math.random,
      scene: null, macro: null, L: [0, 1, 0], lc: [1, 1, 1], ac: [0.2, 0.2, 0.2],
      shadow: false, aoAmt: 1,
      mats: null, _matCache: {}
    };

    function grow() {
      var nc = B.cap * 2;
      var d = function (a, k) { var b = new Float32Array(nc * k); b.set(a); return b; };
      B.pos = d(B.pos, 3); B.nor = d(B.nor, 3); B.col = d(B.col, 3);
      B.rad = d(B.rad, 1); B.alp = d(B.alp, 1); B.ani = d(B.ani, 1); B.pha = d(B.pha, 1);
      B.ao = d(B.ao, 1); B.ori = d(B.ori, 1);
      B.alb = d(B.alb, 4); B.wx = d(B.wx, 4);
      B.wpar = d(B.wpar, 4); B.bakeAux = d(B.bakeAux, 4);
      if (B.aoCPU) { B.aoCPU = d(B.aoCPU, 1); B.shCPU = d(B.shCPU, 1); }
      var nm = new Uint16Array(nc); nm.set(B.mat); B.mat = nm;
      B.cap = nc;
    }

    function getMat(matKey) {
      var m = B._matCache[matKey];
      if (!m) {
        var src = B.mats[matKey];
        if (!src) {
          if (B.onWarn) B.onWarn('unknown material: ' + matKey);
          throw new Error('unknown material: ' + matKey);
        }
        m = B._matCache[matKey] = {
          id: B.matTable.byKey[matKey] ? B.matTable.byKey[matKey].id : 0,
          c: C.hexLin ? C.hexLin(src.color) : C.hexToRgb(src.color), r: src.r, a: src.a,
          glow: src.glow || 0, noAO: !!src.noAO, vary: src.vary || 0,
          strata: src.strata || 0, bark: src.bark || 0, nJit: src.nJit || 0,
          dbl: !!src.doubleSided,
          solid: !!src.solid,
          wear: B.matTable.byKey[matKey] ? B.matTable.byKey[matKey].wear : 0,
          moss: B.matTable.byKey[matKey] ? B.matTable.byKey[matKey].moss : 0,
          erosion: B.matTable.byKey[matKey] ? B.matTable.byKey[matKey].erosion : 0,
          wetness: B.matTable.byKey[matKey] ? B.matTable.byKey[matKey].wetness : 0
        };
      }
      return m;
    }

    B.push = function (x, y, z, nx, ny, nz, matKey, rScale, aScale, anim, phase, mixKey, mixT) {
      if (B.count >= B.cap) grow();
      var i = B.count++, i3 = i * 3;
      var m = getMat(matKey), c0 = m.c;
      if (mixKey && mixT > 0) {
        var m2 = getMat(mixKey);
        c0 = [m.c[0] + (m2.c[0] - m.c[0]) * mixT, m.c[1] + (m2.c[1] - m.c[1]) * mixT, m.c[2] + (m2.c[2] - m.c[2]) * mixT];
      }

      // World-space surface micro-normal grain for rock & bark tactility.
      if (m.nJit) {
        var jn = m.nJit;
        nx += (C.noise2(y * 1.7, x * 1.7, 7) - 0.5) * jn;
        ny += (C.noise2(z * 1.7, y * 1.7, 13) - 0.5) * jn;
        nz += (C.noise2(x * 1.7, z * 1.7, 19) - 0.5) * jn;
        var nl = 1 / (Math.hypot(nx, ny, nz) || 1);
        nx *= nl; ny *= nl; nz *= nl;
      }

      // Light loop lives in bakeCPU: bakeLight computes key/AO/shadow,
      // finishPoint runs kd/ka balance, glow, jit, variance and weathering.
      // Single B.rng() draw (jit) stays first, preserving the legacy RNG order.
      // GPU synthesis (main.js gpuBakeFlow) is a post-pass over packed arrays,
      // never an injection into push: the generation layer only knows cpu/both.
      var P = { x: x, y: y, z: z, nx: nx, ny: ny, nz: nz };
      var key = surfaceKey(B.L, nx, ny, nz, m.dbl);
      var L0 = bakeLight(B, P, m);
      var ao = L0.ao, sh = L0.sh;
      var F = finishPoint(B, P, m, c0, key, ao, sh);
      var cr = F.r, cg = F.g, cb = F.b;
      var mossAmt = F.mossAmt, dustAmt = F.dustAmt, postMul = F.postMul;

      B.pos[i3] = x; B.pos[i3 + 1] = y; B.pos[i3 + 2] = z;
      B.nor[i3] = nx; B.nor[i3 + 1] = ny; B.nor[i3 + 2] = nz;
      B.col[i3] = cr; B.col[i3 + 1] = cg; B.col[i3 + 2] = cb;
      var i4 = i * 4;
      B.alb[i4] = c0[0]; B.alb[i4 + 1] = c0[1]; B.alb[i4 + 2] = c0[2]; B.alb[i4 + 3] = F.mult;
      B.wx[i4] = mossAmt; B.wx[i4 + 1] = dustAmt; B.wx[i4 + 2] = postMul; B.wx[i4 + 3] = F.glowG;
      B.wpar[i4] = m.moss; B.wpar[i4 + 1] = m.wear; B.wpar[i4 + 2] = m.erosion; B.wpar[i4 + 3] = m.wetness;
      B.bakeAux[i4] = F.localWet; B.bakeAux[i4 + 1] = m.noAO ? 1 : 0;
      B.bakeAux[i4 + 2] = B.shadow ? 1 : 0; B.bakeAux[i4 + 3] = m.dbl ? 1 : 0;
      var rJit = m.solid ? (0.90 + B.rng() * 0.20) : (0.78 + B.rng() * 0.44);
      var aJit = m.solid ? (0.94 + B.rng() * 0.12) : (0.86 + B.rng() * 0.26);
      B.rad[i] = m.r * (rScale === undefined ? 1 : rScale) * rJit;
      B.alp[i] = m.a * (aScale === undefined ? 1 : aScale) * aJit;
      B.ani[i] = anim || 0;
      B.pha[i] = phase === undefined ? B.rng() * C.TAU : phase;
      B.ao[i] = ao * sh;
      if (B.bakeMode === 'both') { B.aoCPU[i] = ao; B.shCPU[i] = sh; }
      B.ori[i] = anim ? 0 : (m.noAO ? 0.55 : 0.92);
      B.mat[i] = m.id;
      return i;
    };

    return B;
  }

  /* Copy already-baked points when a generator lands a little short. This is
     deliberately not routed through push(): re-sampling a material would
     change the baked light and could reference a material the realm lacks. */
  function cloneRange(B, start, target) {
    if (target <= start || B.count <= start) return 0;
    var n = B.count, made = 0, guard = 0;
    while (B.count < target && guard++ < (target - start) * 4) {
      var src = start + ((B.rng() * (n - start)) | 0);
      if (src >= n) src = start;
      var dst = B.count++, s3 = src * 3, d3 = dst * 3;
      B.pos[d3] = B.pos[s3] + (B.rng() - 0.5) * 0.018;
      B.pos[d3 + 1] = B.pos[s3 + 1] + (B.rng() - 0.5) * 0.018;
      B.pos[d3 + 2] = B.pos[s3 + 2] + (B.rng() - 0.5) * 0.018;
      B.nor[d3] = B.nor[s3]; B.nor[d3 + 1] = B.nor[s3 + 1]; B.nor[d3 + 2] = B.nor[s3 + 2];
      B.col[d3] = B.col[s3]; B.col[d3 + 1] = B.col[s3 + 1]; B.col[d3 + 2] = B.col[s3 + 2];
      B.rad[dst] = B.rad[src] * 0.96;
      B.alp[dst] = B.alp[src] * 0.86;
      B.ani[dst] = B.ani[src];
      B.pha[dst] = B.pha[src];
      B.ao[dst] = B.ao[src];
      B.ori[dst] = B.ori[src];
      var s4 = src * 4, d4 = dst * 4;
      B.alb[d4] = B.alb[s4]; B.alb[d4 + 1] = B.alb[s4 + 1];
      B.alb[d4 + 2] = B.alb[s4 + 2]; B.alb[d4 + 3] = B.alb[s4 + 3];
      B.wx[d4] = B.wx[s4]; B.wx[d4 + 1] = B.wx[s4 + 1];
      B.wx[d4 + 2] = B.wx[s4 + 2]; B.wx[d4 + 3] = B.wx[s4 + 3];
      B.wpar[d4] = B.wpar[s4]; B.wpar[d4 + 1] = B.wpar[s4 + 1];
      B.wpar[d4 + 2] = B.wpar[s4 + 2]; B.wpar[d4 + 3] = B.wpar[s4 + 3];
      B.bakeAux[d4] = B.bakeAux[s4]; B.bakeAux[d4 + 1] = B.bakeAux[s4 + 1];
      B.bakeAux[d4 + 2] = B.bakeAux[s4 + 2]; B.bakeAux[d4 + 3] = B.bakeAux[s4 + 3];
      if (B.aoCPU) { B.aoCPU[dst] = B.aoCPU[src]; B.shCPU[dst] = B.shCPU[src]; }
      B.mat[dst] = B.mat[src];
      made++;
    }
    if (B.fillStats) B.fillStats.cloned += made;
    return made;
  }

  function quotas(emitters, total, weightScale) {
    var i, n = emitters.length, out = new Array(n), mins = new Array(n), sumMins = 0;
    if (!n) return [];
    total = Math.max(0, Math.floor(total || 0));
    for (i = 0; i < n; i++) {
      mins[i] = Math.max(0, Math.floor(emitters[i].min || 0));
      sumMins += mins[i];
    }
    if (sumMins > total) {
      var scaled = [];
      for (i = 0; i < n; i++) scaled.push(mins[i]);
      var sq = allocByWeight(scaled, total);
      return sq;
    }
    for (i = 0; i < n; i++) out[i] = mins[i];
    var weights = [];
    for (i = 0; i < n; i++) {
      weights.push(Math.max(0, emitters[i].weight || 0) * Math.max(0,
        emitters[i].importance === undefined ? 1 : emitters[i].importance) *
        (weightScale == null || weightScale[i] === undefined ? 1 : Math.max(0, weightScale[i] || 0)));
    }
    var rest = allocByWeight(weights, total - sumMins);
    for (i = 0; i < n; i++) out[i] += rest[i];
    return out;
  }

  function allocByWeight(weights, total) {
    var i, n = weights.length, out = new Array(n), sum = 0, acc = 0, frac = [];
    for (i = 0; i < n; i++) sum += Math.max(0, weights[i]);
    var uniform = sum <= 0;
    if (uniform) sum = 1;
    for (i = 0; i < n; i++) {
      var v = total * (uniform ? 1 : Math.max(0, weights[i])) / sum;
      var f = Math.floor(v);
      out[i] = f;
      acc += f;
      frac.push({ i: i, f: v - f });
    }
    frac.sort(function (a, b) { return b.f - a.f; });
    for (i = 0; i < total - acc; i++) out[frac[i % frac.length].i]++;
    return out;
  }

  function hybridWeightScale(emitters) {
    var s = new Array(emitters.length);
    for (var i = 0; i < emitters.length; i++) {
      var n = emitters[i].name;
      s[i] = n === 'ground' ? 0.30
        : n === 'erd:canopy' ? 2.2
        : n === 'erd:leafClusters' ? 2.0
        : n === 'lim:pines' ? 1.6
        : n === 'copse' ? 2.0
        : 1;
    }
    return s;
  }

  function sortPosition(cloud, i, time, animate) {
    var out = [cloud.pos[i * 3], cloud.pos[i * 3 + 1], cloud.pos[i * 3 + 2]];
    if (!animate) return out;
    return animCPU(cloud, i, time, out);
  }

  function hashCloud(B) {
    var h = 0x811c9dc5, n = B.count, i;
    function quant(v, scale) {
      if (!isFinite(v)) return 0;
      return Math.round(v * scale) | 0;
    }
    for (i = 0; i < n; i++) {
      h ^= quant(B.pos[i * 3], 10000); h = Math.imul(h, 0x01000193);
      h ^= quant(B.pos[i * 3 + 1], 10000); h = Math.imul(h, 0x01000193);
      h ^= quant(B.pos[i * 3 + 2], 10000); h = Math.imul(h, 0x01000193);
      h ^= quant(B.nor[i * 3], 10000); h = Math.imul(h, 0x01000193);
      h ^= quant(B.nor[i * 3 + 1], 10000); h = Math.imul(h, 0x01000193);
      h ^= quant(B.nor[i * 3 + 2], 10000); h = Math.imul(h, 0x01000193);
      h ^= quant(B.col[i * 3], 10000); h = Math.imul(h, 0x01000193);
      h ^= quant(B.col[i * 3 + 1], 10000); h = Math.imul(h, 0x01000193);
      h ^= quant(B.col[i * 3 + 2], 10000); h = Math.imul(h, 0x01000193);
      h ^= quant(B.alp[i], 10000); h = Math.imul(h, 0x01000193);
      if (B.mat) { h ^= B.mat[i] | 0; h = Math.imul(h, 0x01000193); }
    }
    return (h >>> 0).toString(16).toUpperCase().padStart(8, '0');
  }

  function digestRad(B) {
    var h = 0x811c9dc5;
    for (var i = 0; i < B.count; i++) {
      h ^= Math.round(B.rad[i] * 10000) | 0;
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).toUpperCase().padStart(8, '0');
  }

  /* M5 hash2 (v4 §2): FNV-1a over rad/alp/ao/ori/ani/pha, same quantisation
     and mixing as digestRad. Additive only — hash/radHash are untouched. */
  function digestExtra(B) {
    var h = 0x811c9dc5;
    for (var i = 0; i < B.count; i++) {
      h ^= Math.round(B.rad[i] * 10000) | 0; h = Math.imul(h, 0x01000193);
      h ^= Math.round(B.alp[i] * 10000) | 0; h = Math.imul(h, 0x01000193);
      h ^= Math.round(B.ao[i] * 10000) | 0; h = Math.imul(h, 0x01000193);
      h ^= Math.round(B.ori[i] * 10000) | 0; h = Math.imul(h, 0x01000193);
      h ^= Math.round(B.ani[i] * 10000) | 0; h = Math.imul(h, 0x01000193);
      h ^= Math.round(B.pha[i] * 10000) | 0; h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).toUpperCase().padStart(8, '0');
  }

  var nextFrame = function () {
    return new Promise(function (r) { setTimeout(r, 0); });
  };

  /* createBuilder: the per-emitter build machinery as a reusable object.
     M2c runs subsets of emitters in workers and splices on the main thread;
     build() below is the single-threaded driver over the same object, so both
     paths share every line of generation logic. */
  function createBuilder(scene, seedText, target, opts) {
    var B = makeCloud(Math.ceil(target * 1.12));
    B.onWarn = opts && opts.onWarn;
    B.scene = scene;
    B.macro = scene.macro;
    B.L = (opts && opts.sunDir) || scene.light;
    B.mats = scene.mats;
    B.matTable = normalize(scene.mats);
    B.lc = C.hexLin(scene.lightCol || '#ffffff');
    B.ac = C.hexLin(scene.ambient || '#333333');
    B.aoAmt = scene.aoAmt === undefined ? 1 : scene.aoAmt;
    B.tintSeed = C.fnv1a(scene.id) & 0xffff;
    B.weather = scene.weather || null;
    B.weatherMoss = B.weather && B.weather.mossColor ? C.hexLin(B.weather.mossColor) : null;
    B.weatherDust = B.weather && B.weather.dustColor ? C.hexLin(B.weather.dustColor) : null;
    B.seedText = seedText;
    B.target = target;
    B.bakeMode = (opts && opts.bake) === 'both' ? 'both' : 'cpu';
    if (B.bakeMode === 'both') {
      B.aoCPU = new Float32Array(B.cap);
      B.shCPU = new Float32Array(B.cap);
    }
    B.shared = {};
    B.fillStats = { perEmitter: [], retried: 0, cloned: 0 };
    B.structRng = function (path) {
      return localRng(scene.id, seedText, path);
      return C.mulberry32(C.fnv1a(scene.id + '|' + seedText + '|' + path));
    };

    if (typeof scene.prepare === 'function') {
      var prepared = scene.prepare(B) || {};
      if (prepared.macro) B.macro = prepared.macro;
      if (prepared.shared) B.shared = prepared.shared;
    }

    var qs = quotas(scene.emit, target, (opts && opts.hybrid) ? hybridWeightScale(scene.emit) : null);
    if (opts && (Array.isArray(opts.only) || typeof opts.only === 'string') &&
        (Array.isArray(opts.only) ? opts.only.length : opts.only.length)) {
      /* Emitter-only gates: give quota only to the named emitters, force the
         rest to 0. Emitter order and per-emitter RNG seeding are unchanged
         (a zero-quota emitter is simply skipped by runEmitter). */
      var onlyList = Array.isArray(opts.only) ? opts.only : [opts.only];
      for (var qi = 0; qi < qs.length; qi++) {
        if (onlyList.indexOf(scene.emit[qi].name) < 0) qs[qi] = 0;
      }
    }

    function runEmitter(em) {
      var e = scene.emit[em];
      var q = qs[em];
      if (q > 0) {
        var et0 = C.now();
        var beforeGlobal = B.fillStats.cloned;
        B.rng = C.mulberry32(C.fnv1a(scene.id + '|' + seedText + '|' + e.name + '|' + target));
        B.shadow = !!e.shadow;
        B.aoDetail = e.zone === 'hero';
        var start = B.count;
        e.fn(B, q, B.rng);
        var raw = B.count - start;
        var refilled = 0, retried = 0;

        if (raw < q && typeof e.refill === 'function') {
          while (raw < q && retried < 4) {
            var need = q - raw;
            var rb = B.count;
            e.refill(B, need, B.rng);
            var added = B.count - rb;
            refilled += Math.max(0, added);
            retried++;
            B.fillStats.retried++;
            if (B.count > start + q) B.count = start + q;
            raw = B.count - start;
            if (added <= 0) break;
          }
        }

        var trimmed = Math.max(0, raw - q);
        var produced = raw;
        if (raw > q) B.count = start + q;
        if (B.count < start + q) {
          var clonedNow = cloneRange(B, start, start + q);
          produced += clonedNow;
          raw += clonedNow;
        }
        B.fillStats.perEmitter.push({
          name: e.name,
          quota: q,
          produced: produced,
          trimmed: trimmed,
          refilled: refilled,
          retried: retried,
          cloned: B.fillStats.cloned - beforeGlobal,
          ms: C.now() - et0
        });
      } else {
        B.fillStats.perEmitter.push({
          name: e.name, quota: 0, produced: 0, trimmed: 0,
          refilled: 0, retried: 0, cloned: 0, ms: 0
        });
      }
    }

    function finish() {
      // Deterministic pad stream: the legacy leftover-emitter stream was an
      // ordering accident; baselines never pad (all cloned: 0), so the
      // single-threaded hash is unchanged and pooled splices agree by construction.
      B.rng = C.mulberry32(C.fnv1a(scene.id + '|' + seedText + '|pad|' + target));
      // Safety pad. Normal operation should already be exact, but if every
      // emitter somehow lands short we copy baked points rather than assume a
      // material that the current realm may not define.
      if (B.count < target) cloneRange(B, 0, target);
      if (B.count > target) B.count = target;

      B.hash = hashCloud(B);
      B.radHash = digestRad(B);
      B.hash2 = digestExtra(B);
      return B;
    }

    return { B: B, qs: qs, runEmitter: runEmitter, finish: finish };
  }

  /* build(scene, seedText, target, onProgress) -> Promise<cloud> */
  function build(scene, seedText, target, onProgress, opts) {
    var builder = createBuilder(scene, seedText, target, opts);
    var B = builder.B;

    var em = 0;
    function step() {
      var t0 = C.now();
      while (em < scene.emit.length) {
        builder.runEmitter(em);
        em++;
        if (C.now() - t0 > 12) break;
      }
      if (onProgress) onProgress(0.08 + 0.78 * (em / scene.emit.length), em, scene.emit.length);
      if (em < scene.emit.length) return nextFrame().then(step);

      var cloud = builder.finish();
      if (onProgress) onProgress(1, scene.emit.length, scene.emit.length);
      return cloud;
    }
    return step();
  }

  export { build, createBuilder, quotas, sortPosition, hybridWeightScale };
