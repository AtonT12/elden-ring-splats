/* sample.js — turns a realm definition into a point cloud.
   Two phases per point: place it on a surface, then bake light into it.
   Deterministic: same realm+seed+count always yields the same hash. */
(function (ER) {
  'use strict';
  var C = ER.core;

  var HA = [0.02, 0.09, 0.24, 0.55, 1.10];   // AO tap heights
  var AO_W = [1.0, 0.72, 0.52, 0.37, 0.27];
  var SUN_T = [0.5, 1.04, 1.80, 2.90, 4.40, 6.60, 9.80];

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
      var nm = new Uint16Array(nc); nm.set(B.mat); B.mat = nm;
      B.cap = nc;
    }

    function getMat(matKey) {
      var m = B._matCache[matKey];
      if (!m) {
        var src = B.mats[matKey];
        if (!src) {
          if (typeof window !== 'undefined' && window.ER && ER.ui && ER.ui.debug) ER.ui.debug('unknown material: ' + matKey, true);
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

      var L = B.L;
      var key = nx * L[0] + ny * L[1] + nz * L[2];
      if (key < 0) key = m.dbl ? -key : 0;

      var ao = 1;
      if (!m.noAO && B.aoAmt > 0) {
        var occ = 0, h, macro = B.macro;
        for (var k = 0; k < 5; k++) {
          h = HA[k];
          occ += (h - macro(x + nx * h, y + ny * h, z + nz * h)) * AO_W[k];
        }
        // Two low tangent taps catch root/stone/ruin contact that the normal
        // ray misses. Cost is restricted to hero points per the gen budget.
        if (B.aoDetail) {
          var tx = -nz, ty = 0, tz = nx;
          var tl = Math.hypot(tx, ty, tz) || 1;
          tx /= tl; tz /= tl;
          var h1 = 0.11, h2 = 0.19;
          occ += 0.28 * (h1 - macro(x + tx * h1, y + h1 * 0.35, z + tz * h1));
          occ += 0.22 * (h2 - macro(x - tx * h2, y + h2 * 0.35, z - tz * h2));
        }
        ao = 1 - 1.95 * occ;
        if (ao < 0.10) ao = 0.10; else if (ao > 1) ao = 1;
        ao = Math.pow(ao, 1.32);
        if (B.aoAmt < 1) ao = 1 + (ao - 1) * B.aoAmt;
      }

      var sh = 1;
      if (B.shadow) {
        var macro2 = B.macro, pen = 1;
        for (var s = 0; s < 7; s++) {
          var d = macro2(x + L[0] * SUN_T[s], y + L[1] * SUN_T[s], z + L[2] * SUN_T[s]);
          if (d < 0.015) { pen = 0; break; }
          pen = Math.min(pen, 7.5 * d / SUN_T[s]);
        }
        sh = (ER.flags && ER.flags.softshadow === false)
          ? (pen < 0.001 ? 0.20 : 1)
          : 0.22 + 0.78 * C.clamp(pen, 0, 1);
      }

      var sky = 0.5 + 0.5 * ny;
      var bounce = Math.max(0, -ny) * 0.14;
      // Three-point light balance: warm directional key, sky hemisphere, and
      // warm/cool ground bounce so undersides keep sculptural clarity.
      var kd = (0.08 + 0.92 * key) * (0.50 + 0.50 * sh) * ao;
      var ka = (0.34 + 0.48 * sky + bounce) * (0.44 + 0.56 * sh) * ao;
      var lr = B.lc[0] * kd + B.ac[0] * ka;
      var lg = B.lc[1] * kd + B.ac[1] * ka;
      var lb = B.lc[2] * kd + B.ac[2] * ka;

      // Glow keeps its own hue instead of collapsing every emissive surface
      // toward the same chalk-white core.
      var g = m.glow * 0.44; if (g > 1) g = 1;
      if (g > 0) {
        var tgtR = c0[0] * 2.45 + 0.12;
        var tgtG = c0[1] * 1.68 + 0.08;
        var tgtB = c0[2] * 1.06 + 0.04;
        lr += (tgtR - lr) * g; lg += (tgtG - lg) * g; lb += (tgtB - lb) * g;
      }

      var jit = 0.970 + B.rng() * 0.060;
      var cr = c0[0] * lr * jit, cg = c0[1] * lg * jit, cb = c0[2] * lb * jit;
      if (m.vary) {
        var tv = 0.82 + 0.34 * C.noise2(x * 0.23, z * 0.23, B.tintSeed);
        cr *= tv; cg *= tv; cb *= tv;
      }
      if (m.strata) {
        var warp = C.snoise2(x * 0.28, z * 0.28, 97) * 0.65;
        var band = 0.5 + 0.5 * Math.sin((y + warp) * 5.2);
        var st = 1 - m.strata * 0.24 + m.strata * 0.34 * band;
        cr *= st; cg *= st; cb *= st;
      }
      if (m.bark) {
        var ang = Math.atan2(z, x);
        var flute = 0.5 + 0.5 * Math.sin(ang * 22.0 + y * 0.9 + C.snoise2(ang * 3.0, y * 0.4, 51) * 1.6);
        var bk = 1 - m.bark * 0.22 + m.bark * 0.28 * flute;
        cr *= bk; cg *= bk; cb *= bk;
      }

      var up = Math.max(0, ny);
      var weather = B.weather;
      if (weather) {
        var lowNoise = C.noise2(x * 0.31 + 1.7, z * 0.27 - 2.3, 311);
        if (m.moss > 0 && B.weatherMoss) {
          var mossAmt = m.moss * up * up * (0.5 + 0.5 * (1 - ao)) * (0.35 + 0.65 * lowNoise);
          mossAmt = C.clamp(mossAmt * 0.78, 0, 0.78);
          cr += (B.weatherMoss[0] - cr) * mossAmt;
          cg += (B.weatherMoss[1] - cg) * mossAmt;
          cb += (B.weatherMoss[2] - cb) * mossAmt;
        }
        var activity = m.moss + m.wear + m.erosion;
        if (activity > 0 && B.weatherDust && weather.dust > 0) {
          var dustAmt = weather.dust * up * up * (0.35 + 0.65 * lowNoise) * 0.34;
          cr += (B.weatherDust[0] - cr) * dustAmt;
          cg += (B.weatherDust[1] - cg) * dustAmt;
          cb += (B.weatherDust[2] - cb) * dustAmt;
        }
        if (m.wear > 0) {
          var highNoise = C.noise2(x * 1.17 - 4.1, z * 1.13 + 7.7, 503);
          var wearAmt = m.wear * Math.max(0, (highNoise - 0.58) / 0.42) * (0.25 + 0.75 * (1 - ao));
          var wearLift = 1 + wearAmt * 0.22;
          cr *= wearLift; cg *= wearLift; cb *= wearLift;
        }
        if (m.erosion > 0) {
          var eroNoise = C.noise2(x * 0.74 + 8.3, z * 0.69 - 5.6, 701);
          var eroAmt = m.erosion * (0.30 + 0.70 * (1 - ao)) * (0.35 + 0.65 * eroNoise);
          var eroDark = 1 - eroAmt * 0.20;
          cr *= eroDark; cg *= eroDark; cb *= eroDark;
        }
      }
      if (m.wetness > 0) {
        var localWet = 1;
        if (B.scene && typeof B.scene.wetness === 'function') {
          localWet = C.clamp(B.scene.wetness(x, y, z), 0, 1);
        }
        var wetAmt = m.wetness * (0.45 + 0.55 * localWet);
        var wetDark = 1 - wetAmt * 0.24;
        cr *= wetDark; cg *= wetDark; cb *= wetDark;
      }

      B.pos[i3] = x; B.pos[i3 + 1] = y; B.pos[i3 + 2] = z;
      B.nor[i3] = nx; B.nor[i3 + 1] = ny; B.nor[i3 + 2] = nz;
      B.col[i3] = cr; B.col[i3 + 1] = cg; B.col[i3 + 2] = cb;
      var rJit = m.solid ? (0.90 + B.rng() * 0.20) : (0.78 + B.rng() * 0.44);
      var aJit = m.solid ? (0.94 + B.rng() * 0.12) : (0.86 + B.rng() * 0.26);
      B.rad[i] = m.r * (rScale === undefined ? 1 : rScale) * rJit;
      B.alp[i] = m.a * (aScale === undefined ? 1 : aScale) * aJit;
      B.ani[i] = anim || 0;
      B.pha[i] = phase === undefined ? B.rng() * C.TAU : phase;
      B.ao[i] = ao * sh;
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
      B.mat[dst] = B.mat[src];
      made++;
    }
    if (B.fillStats) B.fillStats.cloned += made;
    return made;
  }

  function quotas(emitters, total) {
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
        emitters[i].importance === undefined ? 1 : emitters[i].importance));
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

  function sortPosition(cloud, i, time, animate) {
    var x = cloud.pos[i * 3], y = cloud.pos[i * 3 + 1], z = cloud.pos[i * 3 + 2];
    if (!animate) return [x, y, z];
    var mode = Math.round(cloud.ani[i] || 0), ph = cloud.pha[i] || 0;
    function fract(v) { return v - Math.floor(v); }
    function mod(a, b) { return a - b * Math.floor(a / b); }
    if (mode === 1) {
      y += fract(time * 0.045 + ph * 0.159) * 5.0 - 1.0;
      x += Math.sin(time * 0.5 + ph) * 0.16;
      z += Math.cos(time * 0.43 + ph * 1.7) * 0.16;
    } else if (mode === 2) {
      y = mod(x * 0 + y - time * 11.0 + ph * 4.0, 16.0);
    } else if (mode === 3) {
      y -= mod(time * 0.55 + ph * 1.3, 2.2);
      x += Math.sin(time * 0.7 + ph) * 0.22;
    } else if (mode === 4) {
      x += Math.sin(time * 1.7 + y * 2.0 + ph) * 0.07;
    } else if (mode === 5) {
      y += Math.sin(time * 0.8 + ph) * 0.14;
    }
    return [x, y, z];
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

  var nextFrame = function () {
    return new Promise(function (r) { setTimeout(r, 0); });
  };

  /* build(scene, seedText, target, onProgress) -> Promise<cloud> */
  function build(scene, seedText, target, onProgress) {
    var B = makeCloud(Math.ceil(target * 1.12));
    B.scene = scene;
    B.macro = scene.macro;
    B.L = scene.light;
    B.mats = scene.mats;
    B.matTable = ER.materials.normalize(scene.mats);
    B.lc = C.hexLin(scene.lightCol || '#ffffff');
    B.ac = C.hexLin(scene.ambient || '#333333');
    B.aoAmt = scene.aoAmt === undefined ? 1 : scene.aoAmt;
    B.tintSeed = C.fnv1a(scene.id) & 0xffff;
    B.weather = scene.weather || null;
    B.weatherMoss = B.weather && B.weather.mossColor ? C.hexLin(B.weather.mossColor) : null;
    B.weatherDust = B.weather && B.weather.dustColor ? C.hexLin(B.weather.dustColor) : null;
    B.seedText = seedText;
    B.target = target;
    B.shared = {};
    B.fillStats = { perEmitter: [], retried: 0, cloned: 0 };
    B.structRng = function (path) {
      if (ER.geometry && ER.geometry.localRng) return ER.geometry.localRng(scene.id, seedText, path);
      return C.mulberry32(C.fnv1a(scene.id + '|' + seedText + '|' + path));
    };

    if (typeof scene.prepare === 'function') {
      var prepared = scene.prepare(B) || {};
      if (prepared.macro) B.macro = prepared.macro;
      if (prepared.shared) B.shared = prepared.shared;
    }

    var qs = quotas(scene.emit, target);
    var total = 0, i;
    for (i = 0; i < qs.length; i++) total += qs[i];

    var em = 0;
    function step() {
      var t0 = C.now();
      while (em < scene.emit.length) {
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
        em++;
        if (C.now() - t0 > 12) break;
      }
      if (onProgress) onProgress(0.08 + 0.78 * (em / scene.emit.length), em, scene.emit.length);
      if (em < scene.emit.length) return nextFrame().then(step);

      // Safety pad. Normal operation should already be exact, but if every
      // emitter somehow lands short we copy baked points rather than assume a
      // material that the current realm may not define.
      if (B.count < target) cloneRange(B, 0, target);
      if (B.count > target) B.count = target;

      B.hash = hashCloud(B);
      B.radHash = digestRad(B);
      if (onProgress) onProgress(1, scene.emit.length, scene.emit.length);
      return B;
    }
    return step();
  }

  ER.sample = { build: build, quotas: quotas, sortPosition: sortPosition };
})(window.ER = window.ER || {});
