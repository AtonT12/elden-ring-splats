/* sdf.js — shape generators + the three realm definitions.
   Everything is emitted as points on (or inside) analytic surfaces.
   No meshes, no textures. */
  import { C } from '../../core/index.js';
import { flags } from '../../core/flags.js';
import * as G from '../geometry.js';
var TAU = C.TAU;

  /* ---------- budget splitter ---------- */
  function ladder(s, steps, w) {
    var i = 0;
    while (i + 1 < steps.length && s > steps[i + 1].th) i++;
    var out = { k: steps[i].k, m: null, t: 0 };
    if (i > 0 && s < steps[i].th + w) { out.m = steps[i - 1].k; out.t = 0.5 * (1 - (s - steps[i].th) / w); }
    else if (i + 1 < steps.length && s > steps[i + 1].th - w) { out.m = steps[i + 1].k; out.t = 0.5 * (1 - (steps[i + 1].th - s) / w); }
    return out;
  }
  function alloc(sizes, n) {
    var sum = 0, i;
    for (i = 0; i < sizes.length; i++) sum += sizes[i];
    if (sum <= 0) sum = 1;
    var out = [], acc = 0, frac = [];
    for (i = 0; i < sizes.length; i++) {
      var v = n * sizes[i] / sum;
      var f = Math.floor(v);
      out.push(f); acc += f;
      frac.push({ i: i, f: v - f });
    }
    var rem = n - acc;
    frac.sort(function (a, b) { return b.f - a.f; });
    for (i = 0; i < rem; i++) out[frac[i % frac.length].i]++;
    return out;
  }

  /* uniform direction on unit sphere */
  function dir3(rng, o) {
    var u = rng() * 2 - 1, th = rng() * TAU, s = Math.sqrt(1 - u * u);
    o[0] = s * Math.cos(th); o[1] = u; o[2] = s * Math.sin(th);
    return o;
  }

  var _d = [0, 0, 0];

  /* ---------- surface generators ---------- */
  var gen = {
    alloc: alloc,
    dir3: dir3,

    /* ellipsoid shell; inflate<1 pulls points inward for a dusty volume */
    ellipsoid: function (rng, n, cx, cy, cz, rx, ry, rz, push, o) {
      o = o || {};
      var mat = o.mat || 'ROCK', inflate = o.inflate === undefined ? 1 : o.inflate;
      var jit = o.jit === undefined ? 0 : o.jit;
      var s = G.lds(rng), uv = [0, 0];
      for (var i = 0; i < n; i++) {
        s(uv);
        var u = 2 * uv[0] - 1, th = uv[1] * TAU;
        var sq = Math.sqrt(Math.max(0, 1 - u * u));
        _d[0] = sq * Math.cos(th); _d[1] = u; _d[2] = sq * Math.sin(th);
        var k = inflate * (1 - jit * rng());
        var x = cx + _d[0] * rx * k, y = cy + _d[1] * ry * k, z = cz + _d[2] * rz * k;
        var nx = _d[0] / rx, ny = _d[1] / ry, nz = _d[2] / rz;
        var l = 1 / (Math.hypot(nx, ny, nz) || 1);
        push(x, y, z, nx * l, ny * l, nz * l, mat);
      }
    },

    /* solid ball of points, density falls towards the centre */
    volume: function (rng, n, cx, cy, cz, rx, ry, rz, push, o) {
      o = o || {};
      var mat = o.mat || 'ROCK';
      for (var i = 0; i < n; i++) {
        dir3(rng, _d);
        var k = Math.cbrt(rng());
        push(cx + _d[0] * rx * k, cy + _d[1] * ry * k, cz + _d[2] * rz * k,
          _d[0], _d[1], _d[2], mat);
      }
    },

    /* vertical tapered cylinder: capsed by area weight */
    cylinder: function (rng, n, cx, y0, cz, r0, r1, h, push, o) {
      o = o || {};
      var mat = o.mat || 'STONE', caps = o.caps === undefined ? true : o.caps;
      var y1 = y0 + h;
      var slant = Math.hypot(h, r1 - r0);
      var aSide = Math.PI * (r0 + r1) * slant;
      var aB = Math.PI * r0 * r0, aT = Math.PI * r1 * r1;
      var sz = caps ? [aSide, aB, aT] : [1, 0, 0];
      var q = alloc(sz, n), uv = [0, 0];
      var i, t, ang, rr, py, nx, ny, nz;
      var sSide = G.lds(rng), sBot = G.lds(rng), sTop = G.lds(rng);
      for (i = 0; i < q[0]; i++) {
        sSide(uv); t = uv[0]; ang = uv[1] * TAU;
        rr = r0 + (r1 - r0) * t; py = y0 + t * h;
        nx = Math.cos(ang) * h; nz = Math.sin(ang) * h; ny = r0 - r1;
        var l = 1 / (Math.hypot(nx, ny, nz) || 1);
        push(cx + Math.cos(ang) * rr, py, cz + Math.sin(ang) * rr, nx * l, ny * l, nz * l, mat);
      }
      for (i = 0; i < q[1]; i++) {
        sBot(uv); ang = uv[1] * TAU; rr = r0 * Math.sqrt(uv[0]);
        push(cx + Math.cos(ang) * rr, y0, cz + Math.sin(ang) * rr, 0, -1, 0, mat);
      }
      for (i = 0; i < q[2]; i++) {
        sTop(uv); ang = uv[1] * TAU; rr = r1 * Math.sqrt(uv[0]);
        push(cx + Math.cos(ang) * rr, y1, cz + Math.sin(ang) * rr, 0, 1, 0, mat);
      }
    },

    /* cone with apex up; used for roofs and conifer tiers */
    cone: function (rng, n, cx, y0, cz, r, h, push, o) {
      o = o || {};
      var mat = o.mat || 'STONE', cap = o.cap !== false;
      var slant = Math.hypot(r, h), aSide = Math.PI * r * slant, aCap = Math.PI * r * r;
      var q = alloc(cap ? [aSide, aCap] : [1, 0], n);
      var i, t, ang, rr, py, nx, ny, nz, l, uv = [0, 0];
      var sSide = G.lds(rng), sCap = G.lds(rng);
      for (i = 0; i < q[0]; i++) {
        sSide(uv); t = Math.sqrt(uv[0]); ang = uv[1] * TAU;
        rr = r * (1 - t); py = y0 + t * h;
        nx = Math.cos(ang) * h; nz = Math.sin(ang) * h; ny = r;
        l = 1 / (Math.hypot(nx, ny, nz) || 1);
        push(cx + Math.cos(ang) * rr, py, cz + Math.sin(ang) * rr, nx * l, ny * l, nz * l, mat);
      }
      for (i = 0; i < q[1]; i++) {
        sCap(uv); ang = uv[1] * TAU; rr = r * Math.sqrt(uv[0]);
        push(cx + Math.cos(ang) * rr, y0, cz + Math.sin(ang) * rr, 0, -1, 0, mat);
      }
    },

    /* capsule between two arbitrary points, tapered radius */
    capsule: function (rng, n, ax, ay, az, bx, by, bz, r0, r1, push, o) {
      o = o || {};
      var mat = o.mat || 'ROCK';
      var dx = bx - ax, dy = by - ay, dz = bz - az;
      var L = Math.hypot(dx, dy, dz) || 1e-4;
      var ux = dx / L, uy = dy / L, uz = dz / L;
      // orthonormal basis around the axis
      var px = 0, py = 1, pz = 0;
      if (Math.abs(uy) > 0.92) { px = 1; py = 0; pz = 0; }
      var vx = uy * pz - uz * py, vy = uz * px - ux * pz, vz = ux * py - uy * px;
      var vl = 1 / (Math.hypot(vx, vy, vz) || 1); vx *= vl; vy *= vl; vz *= vl;
      var wx = vy * uz - vz * uy, wy = vz * ux - vx * uz, wz = vx * uy - vy * ux;
      var rm = (r0 + r1) * 0.5;
      var q = alloc([Math.PI * (r0 + r1) * L, 2.4 * rm * rm], n);
      var i, t, ang, rr, ca, sa, nx, ny, nz, l;
      for (i = 0; i < q[0]; i++) {
        t = rng(); ang = rng() * TAU;
        rr = r0 + (r1 - r0) * t;
        ca = Math.cos(ang); sa = Math.sin(ang);
        nx = (vx * ca + wx * sa);
        ny = (vy * ca + wy * sa);
        nz = (vz * ca + wz * sa);
        // tilt the normal back against the taper
        nx = nx * L + ux * (r0 - r1); ny = ny * L + uy * (r0 - r1); nz = nz * L + uz * (r0 - r1);
        l = 1 / (Math.hypot(nx, ny, nz) || 1);
        if (o.anim === undefined) push(ax + ux * L * t + (vx * ca + wx * sa) * rr,
             ay + uy * L * t + (vy * ca + wy * sa) * rr,
             az + uz * L * t + (vz * ca + wz * sa) * rr,
             nx * l, ny * l, nz * l, mat);
        else push(ax + ux * L * t + (vx * ca + wx * sa) * rr,
             ay + uy * L * t + (vy * ca + wy * sa) * rr,
             az + uz * L * t + (vz * ca + wz * sa) * rr,
             nx * l, ny * l, nz * l, mat, 1, 1, o.anim, o.phase === 'v' ? t : o.phase);
      }
      // rounded end caps
      for (i = 0; i < q[1]; i++) {
        var end = rng() < 0.5 ? 0 : 1;
        var ex = end ? bx : ax, ey = end ? by : ay, ez = end ? bz : az;
        var sgn = end ? 1 : -1, rad = end ? r1 : r0;
        dir3(rng, _d);
        var dot = (_d[0] * ux + _d[1] * uy + _d[2] * uz) * sgn;
        if (dot < 0) { _d[0] *= -1; _d[1] *= -1; _d[2] *= -1; }
        if (o.anim === undefined) push(ex + _d[0] * rad, ey + _d[1] * rad, ez + _d[2] * rad, _d[0], _d[1], _d[2], mat);
        else push(ex + _d[0] * rad, ey + _d[1] * rad, ez + _d[2] * rad, _d[0], _d[1], _d[2], mat, 1, 1, o.anim, o.phase === 'v' ? end : o.phase);
      }
    },

    /* box, yaw-rotated; faces weighted by area */
    box: function (rng, n, cx, cy, cz, sx, sy, sz, yaw, push, o) {
      o = o || {};
      var mat = o.mat || 'STONE';
      var hx = sx * 0.5, hy = sy * 0.5, hz = sz * 0.5;
      var w = [hx * hy, hx * hy, hx * hz, hx * hz, hy * hz, hy * hz];
      var q = alloc(w, n), i, k, uv = [0, 0], Sf = [];
      for (k = 0; k < 6; k++) Sf[k] = G.lds(rng);
      var ca = Math.cos(yaw), sa = Math.sin(yaw);
      for (k = 0; k < 6; k++) {
        for (i = 0; i < q[k]; i++) {
          Sf[k](uv);
          var a = uv[0] * 2 - 1, b = uv[1] * 2 - 1;
          var lx, ly, lz, nx, ny, nz;
          if (k < 2) {            // +z / -z
            lx = a * hx; ly = b * hy; lz = k ? -hz : hz;
            nx = 0; ny = 0; nz = k ? -1 : 1;
          } else if (k < 4) {     // +x / -x
            lx = k === 3 ? -hx : hx; ly = a * hy; lz = b * hz;
            nx = k === 3 ? -1 : 1; ny = 0; nz = 0;
          } else {                // +y / -y
            lx = a * hx; ly = k === 5 ? -hy : hy; lz = b * hz;
            nx = 0; ny = k === 5 ? -1 : 1; nz = 0;
          }
          push(cx + lx * ca + lz * sa, cy + ly, cz - lx * sa + lz * ca,
               nx * ca + nz * sa, ny, -nx * sa + nz * ca, mat);
        }
      }
    },

    /* heightfield over a disc; R2 low-discrepancy with rejection, exact count */
    heightfield: function (rng, n, R, hfn, push, o) {
      o = o || {};
      var mat = o.mat || 'GROUND', edge = o.edge || null, e = 0.06;
      var slopeW = o.slopeDensity === undefined ? 0.6 : o.slopeDensity;
      var next = G.lds(rng), uv = [0, 0], made = 0, k = 0, maxK = n * 12 + 256;
      var st = o.stats || (o.stats = {}); st.draws = 0; st.fallback = 0;
      function emit(x, z, py, gx, gz) {
        var l = 1 / Math.hypot(gx, 1, gz), nx = -gx * l, nz = -gz * l;
        var mm = o.matFn ? o.matFn(x, py, z, nx, l, nz) : mat;
        if (typeof mm === 'string') push(x, py, z, nx, l, nz, mm);
        else push(x, py, z, nx, l, nz, mm.k, 1, 1, 0, undefined, mm.m, mm.t);
        made++;
      }
      while (made < n && k++ < maxK) {
        next(uv); st.draws++;
        var x = (uv[0] * 2 - 1) * R, z = (uv[1] * 2 - 1) * R;
        var lim = edge ? R * edge(Math.atan2(z, x)) : R;
        if (x * x + z * z > lim * lim) continue;
        var gx = (hfn(x + e, z) - hfn(x - e, z)) / (2 * e), gz = (hfn(x, z + e) - hfn(x, z - e)) / (2 * e);
        var area = Math.min(3, Math.sqrt(1 + gx * gx + gz * gz));
        if (slopeW > 0 && rng() > Math.pow(area / 3, slopeW)) continue;
        emit(x, z, hfn(x, z), gx, gz);
      }
      while (made < n) {
        st.fallback++;
        var a = rng() * TAU, rr = Math.sqrt(rng()), lm = edge ? R * edge(a) : R;
        var fx = Math.cos(a) * rr * lm, fz = Math.sin(a) * rr * lm;
        emit(fx, fz, hfn(fx, fz), (hfn(fx + e, fz) - hfn(fx - e, fz)) / (2 * e), (hfn(fx, fz + e) - hfn(fx, fz - e)) / (2 * e));
      }
      return made;
    },

    /* vertical band — the cliff skirt of a floating island with stepped strata */
    skirt: function (rng, n, R, topFn, yBot, push, o) {
      o = o || {};
      var mat = o.mat || 'CLIFF';
      var edge = o.edge || null;
      var i, th, t, rr, y, uv = [0, 0];
      var s = G.lds(rng);
      for (i = 0; i < n; i++) {
        s(uv);
        th = uv[0] * TAU;
        t = Math.pow(uv[1], 0.52);
        var re = edge ? R * edge(th) : R;
        var top = topFn(Math.cos(th) * re, Math.sin(th) * re);
        y = C.lerp(yBot, top, t);
        // Stepped sedimentary ledges + tapered overhang profile
        var rawDrop = 1 - t;
        var ledge = C.terrace(t, 5, 0.28);
        rr = re * (1 - 0.14 * rawDrop - 0.04 * (1 - ledge) + 0.03 * Math.sin(th * 7 + y * 0.8));
        var nx = Math.cos(th), nz = Math.sin(th);
        var shelf = 0.09 * Math.sin(y * 3.8 + th * 1.5)
                  + 0.055 * C.snoise2(y * 1.9, th * 4.5, 71)
                  - 0.06 * Math.pow(Math.max(0, Math.sin(th * 11 + C.snoise2(th * 2.0, y * 0.6, 19) * 2.2)), 4);
        rr += shelf;
        var ny = 0.22 * rawDrop - 0.14 + 0.16 * Math.cos(y * 3.8 + th * 1.5);
        var nl = 1 / (Math.hypot(nx, ny, nz) || 1);
        var smat = o.matFn ? o.matFn(y, th, t) : mat;
        push(nx * rr, y, nz * rr, nx * nl, ny * nl, nz * nl, smat);
      }
    },

    /* distant mountain bands: layered jagged silhouettes that blend into height fog */
    farRidge: function (rng, n, R0, baseY, height, spread, seed, push, o) {
      o = o || {};
      var mat = o.mat || 'FAR';
      for (var i = 0; i < n; i++) {
        var a = rng() * TAU;
        var ca = Math.cos(a), sa = Math.sin(a);
        var crest = 0.14 + 0.86 * C.ridged2(ca * 1.85 + 4.1, sa * 1.85 - 2.7, seed, 4);
        var spire = Math.pow(Math.max(0, C.ridged2(ca * 4.2 - 1.3, sa * 4.2 + 2.9, seed + 93, 2)), 3) * 0.45;
        var r = R0 + (rng() - 0.5) * spread;
        crest = (crest + spire) * (0.76 + 0.34 * C.noise2(ca * 3.6 + r * 0.05, sa * 3.6, seed + 41));
        var t = Math.pow(rng(), 0.45);
        var y = baseY + height * crest * t;
        var nx = ca, nz = sa, ny = 0.22;
        var l = 1 / Math.hypot(nx, ny, nz);
        push(ca * r, y, sa * r, nx * l, ny * l, nz * l, mat);
      }
    },

    /* flat disc, used for puddles / rot pools */
    disc: function (rng, n, cx, cy, cz, R, push, o) {
      o = o || {};
      var mat = o.mat || 'WATER';
      for (var i = 0; i < n; i++) {
        var a = rng() * TAU, r = R * Math.sqrt(rng());
        push(cx + Math.cos(a) * r, cy + (rng() - 0.5) * 0.03, cz + Math.sin(a) * r, 0, 1, 0, mat);
      }
    },

    /* half torus standing on the ground — a broken arch */
    arc: function (rng, n, cx, cy, cz, R, r, a0, a1, push, o) {
      o = o || {};
      var mat = o.mat || 'STONE';
      for (var i = 0; i < n; i++) {
        var th = a0 + (a1 - a0) * rng();
        var ph = rng() * TAU;
        var cr = Math.cos(ph), sr = Math.sin(ph);
        var nx = cr * Math.cos(th), ny = cr * Math.sin(th), nz = sr;
        push(cx + (R + r * cr) * Math.cos(th), cy + (R + r * cr) * Math.sin(th),
             cz + r * sr, nx, ny, nz, mat);
      }
    },

    /* thin vertical quad — banners, hanging cloth */
    cloth: function (rng, n, cx, cy, cz, w, h, yaw, push, o) {
      o = o || {};
      var mat = o.mat || 'CLOTH';
      var ca = Math.cos(yaw), sa = Math.sin(yaw);
      var s = G.lds(rng), uv = [0, 0];
      for (var i = 0; i < n; i++) {
        s(uv);
        var u = uv[0] * 2 - 1, v = uv[1];
        var sag = 0.12 * w * (1 - v) * Math.sin(u * 3.1);
        var px = cx + u * w * 0.5 * ca + sag * sa, py = cy - v * h, pz = cz - u * w * 0.5 * sa + sag * ca;
        var slope = 0.744 * (1 - v) * Math.cos(u * 3.1);
        var dsy = 0.12 * w * Math.sin(u * 3.1) / h;
        var nx = sa - slope * ca, nz = ca + slope * sa, ny = -dsy;
        var nl = 1 / (Math.hypot(nx, ny, nz) || 1);
        if (o.anim === undefined) push(px, py, pz, nx * nl, ny * nl, nz * nl, mat);
        else push(px, py, pz, nx * nl, ny * nl, nz * nl, mat, 1, 1, o.anim, o.phase === 'v' ? v : o.phase);
      }
    }
  };

  /* ---------- shared material presets ---------- */
  function M(r, a, extra) {
    var m = { r: r, a: a === undefined ? 0.92 : a };
    if (extra) for (var k in extra) m[k] = extra[k];
    return m;
  }

  /* =====================================================================
     REALM I — ERDTREE
     ===================================================================== */
  var erdTree = (function () {
    var ground = function (x, z) {
      // Domain warp first. Without it every ridge follows the same radial
      // grammar and the island reads as a machined disc.
      var wx = x + 0.95 * C.fbm2(x * 0.062 + 3.7, z * 0.062 - 1.4, 37, 3);
      var wz = z + 0.95 * C.fbm2(x * 0.062 - 2.3, z * 0.062 + 5.1, 83, 3);
      var r2 = wx * wx + wz * wz, r = Math.sqrt(r2);
      var h = 0.72 * C.fbm2(wx * 0.105, wz * 0.105, 17, 4)
            + 0.27 * C.fbm2(wx * 0.34, wz * 0.34, 91, 2);
      h += 1.20 * Math.exp(-r2 / 30);                       // mound under the trunk

      var ang = Math.atan2(wz, wx);
      var ca = Math.cos(ang), sa = Math.sin(ang);
      var ridge = 1.35 + 0.95 * C.noise2(ca * 1.7 + 3, sa * 1.7 + 8, 29);
      var rim = C.smooth(C.clamp((r - 8.2) / 3.1, 0, 1));
      h += rim * ridge;                                     // coastal highland
      // A worn plateau carries the capital. Keeping its base level stops the
      // towers from peeking over the ridge as detached roofs.
      var city = Math.exp(-Math.pow((r - 8.1) / 1.55, 2));
      var cityH = 2.15 + 0.18 * C.noise2(ca * 2.4, sa * 2.4, 47);
      h = C.lerp(h, cityH, city * 0.58);

      // Erosion gullies: narrow negative ridges, strongest on the outer
      // slopes where water and wind would actually cut them.
      var g1 = 1 - Math.abs(C.snoise2(wx * 0.20 + 2.1, wz * 0.17 - 4.6, 104));
      var g2 = 1 - Math.abs(C.snoise2(wx * 0.31 - 3.2, wz * 0.27 + 1.8, 211));
      var cut = Math.pow(C.clamp(g1, 0, 1), 7) + 0.55 * Math.pow(C.clamp(g2, 0, 1), 9);
      h -= 0.42 * cut * C.smooth(C.clamp((r - 2.8) / 4.5, 0, 1));

      // Stepped Leyndell plateau shelves & worn limestone terraces
      var shelfNorm = C.clamp((h + 1.2) / 4.2, 0, 1);
      h = C.lerp(h, C.terrace(shelfNorm, 6, 0.32) * 4.2 - 1.2, 0.22 * (1 - rim * 0.4));
      h += 0.06 * Math.sin(r * 2.2 + ca * 1.4) * (1 - rim)
         + 0.025 * C.snoise2(wx * 0.9, wz * 0.9, 57);
      return h;
    };

    var terrainMat = function (x, y, z, nx, ny, nz) {
      var le = 0.45;
      var gxl = (ground(x + le, z) - ground(x - le, z)) / (2 * le);
      var gzl = (ground(x, z + le) - ground(x, z - le)) / (2 * le);
      var nyL = 1 / Math.hypot(gxl, 1, gzl);
      var s = 1 - nyL;
      var grain = C.noise2(x * 0.3 + 1.3, z * 0.3 - 2.1, 301);
      if (y > 2.0 && grain > 0.62) return 'STONE';
      if (grain > 0.83) return 'STONE_DK';
      if (grain < 0.18) return 'CLIFF';
      return ladder(s, [{ k: 'GROUND' }, { th: 0.28, k: 'CLIFF' }, { th: 0.44, k: 'STONE_DK' }], 0.04);
    };

    var cliffMat = function (y, th, t) {
      var band = 0.5 + 0.5 * Math.sin(y * 3.4 + th * 2.6);
      var seam = C.noise2(th * 9.0, y * 2.4, 63);
      if (band > 0.70 && seam > 0.38) return 'STONE_DK';
      if (band < 0.24) return 'STONE';
      return 'CLIFF';
    };

    var edge = function (th) {
      var c = Math.cos(th), sn = Math.sin(th);
      return 0.94 + 0.035 * C.noise2(c * 2.2 + 4, sn * 2.2 + 7, 61)
                  + 0.025 * C.noise2(c * 5.5 + 1, sn * 5.5 + 2, 17);
    };

    var pathNodes = [
      [8.10, 0.00], [6.20, 1.10], [4.30, 1.60], [3.00, 1.10]
    ];
    function pathDistance(x, z) {
      var best = 1e9;
      for (var i = 0; i < pathNodes.length - 1; i++) {
        var ax = pathNodes[i][0], az = pathNodes[i][1];
        var bx = pathNodes[i + 1][0], bz = pathNodes[i + 1][1];
        var dx = bx - ax, dz = bz - az;
        var ll = dx * dx + dz * dz;
        var t = ll > 0 ? C.clamp(((x - ax) * dx + (z - az) * dz) / ll, 0, 1) : 0;
        var d = Math.hypot(x - (ax + dx * t), z - (az + dz * t));
        if (d < best) best = d;
      }
      return best;
    }

    // trunk centreline drift
    var trunkX = function (y) { return 0.34 * Math.sin(y * 0.33 + 0.6) * (y / 16.5); };
    var trunkZ = function (y) { return 0.22 * Math.cos(y * 0.27) * (y / 16.5); };


    function buildSharedTree(B) {
      var tr = B.structRng('tree-trunk-v3');
      var twistPhase = tr() * TAU;
      var trunk = { points: [], radii: [], segs: [] };
      /* The Erdtree has to out-scale the continent it crowns: at 13 units it
         read as a bonsai on a plate. 16.5 with a heavier crown shoulder gives
         the boughs room to spread into a real canopy silhouette. */
      var steps = 10, y0 = 0.4, y1 = 16.5, i;
      for (i = 0; i <= steps; i++) {
        var t = i / steps;
        var y = C.lerp(y0, y1, t);
        var rad = C.lerp(4.55, 1.42, Math.pow(t, 0.60));
        var x = trunkX(y) + 0.34 * Math.sin(y * 0.23 + twistPhase) * t;
        var z = trunkZ(y) + 0.24 * Math.cos(y * 0.19 + twistPhase * 0.7) * t;
        trunk.points.push(x, y, z);
        trunk.radii.push(rad);
        if (i > 0) {
          var p = (i - 1) * 3;
          var dx = x - trunk.points[p], dy = y - trunk.points[p + 1], dz = z - trunk.points[p + 2];
          var r0 = trunk.radii[i - 1];
          trunk.segs.push(trunk.points[p], trunk.points[p + 1], trunk.points[p + 2], x, y, z,
            r0, rad, Math.hypot(dx, dy, dz) * (r0 + rad) * Math.PI);
        }
      }
      trunk.at = function (yy) {
        var u = C.clamp((yy - y0) / (y1 - y0), 0, 1);
        var f = u * steps, k = Math.min(steps - 1, Math.floor(f)), a = f - k;
        return {
          x: C.lerp(trunk.points[k * 3], trunk.points[(k + 1) * 3], a),
          y: yy,
          z: C.lerp(trunk.points[k * 3 + 2], trunk.points[(k + 1) * 3 + 2], a),
          r: C.lerp(trunk.radii[k], trunk.radii[k + 1], a)
        };
      };

      var rr = B.structRng('tree-roots-v3');
      var rootSegs = [], rootMacro = [];
      for (i = 0; i < 11; i++) {
        var a = (i / 11) * TAU + (rr() - 0.5) * 0.22;
        var len = 4.0 + rr() * 2.6;
        var ca = Math.cos(a), sa = Math.sin(a);
        var base = trunk.at(2.25);
        var x0 = base.x + ca * base.r * 0.72;
        var z0 = base.z + sa * base.r * 0.72;
        var mx = ca * len * 0.58, mz = sa * len * 0.58;
        var ex = ca * len, ez = sa * len;
        var ym = Math.max(ground(mx, mz) + 0.68, 1.0);
        var ey = ground(ex, ez) - 0.18;
        var radii = [base.r * 0.30, 0.62, 0.22];
        var px = [x0, mx, ex], py = [base.y - 0.25, ym, ey], pz = [z0, mz, ez];
        for (var s = 0; s < 2; s++) {
          var ddx = px[s + 1] - px[s], ddy = py[s + 1] - py[s], ddz = pz[s + 1] - pz[s];
          rootSegs.push(px[s], py[s], pz[s], px[s + 1], py[s + 1], pz[s + 1],
            radii[s], radii[s + 1],
            Math.hypot(ddx, ddy, ddz) * (radii[s] + radii[s + 1]) * Math.PI);
        }
        if (i < 4) {
          rootMacro.push(rootSegs[rootSegs.length - 18], rootSegs[rootSegs.length - 17],
            rootSegs[rootSegs.length - 16], rootSegs[rootSegs.length - 15],
            rootSegs[rootSegs.length - 14], rootSegs[rootSegs.length - 13],
            rootSegs[rootSegs.length - 12], rootSegs[rootSegs.length - 11]);
        }
      }

      var boughSegs = [], tips = [], boughMacro = [];
      /* Four tiers instead of three, each reaching further out, so the crown
         reads as a broad layered silhouette rather than a ball. The lowest
         tier is nearly horizontal and overhangs the city ring. */
      var levels = [
        { y: 15.9, n: 5, len: 5.4, rad: 0.56, up: 1.45 },
        { y: 13.6, n: 7, len: 6.4, rad: 0.64, up: 0.86 },
        { y: 11.3, n: 6, len: 5.6, rad: 0.72, up: 0.42 },
        { y: 9.0, n: 5, len: 4.6, rad: 0.74, up: 0.18 }
      ];
      for (var li = 0; li < levels.length; li++) {
        var lv = levels[li];
        for (i = 0; i < lv.n; i++) {
          var br = B.structRng('tree-bough-' + li + '-' + i);
          var aa = (i / lv.n) * TAU + li * 0.53 + (br() - 0.5) * 0.34;
          var dx = Math.cos(aa) * (0.66 + br() * 0.38);
          var dz = Math.sin(aa) * (0.66 + br() * 0.38);
          var dl = 1 / Math.hypot(dx, lv.up, dz);
          var branch = G.branchTree(br, {
            root: [trunkX(lv.y), lv.y, trunkZ(lv.y)],
            dir: [dx * dl, lv.up * dl, dz * dl],
            len: lv.len * (0.92 + br() * 0.22),
            rad: lv.rad,
            depth: 2,
            kids: 3,
            tilt: 0.68 + li * 0.04,
            lenDecay: 0.70,
            radDecay: 0.61,
            upBias: 0.12 + (levels.length - 1 - li) * 0.04,
            droop: 0.015,
            maxSegments: 280
          });
          for (var k = 0; k < branch.segs.length; k++) boughSegs.push(branch.segs[k]);
          for (var q = 0; q < branch.tips.length; q++) tips.push(branch.tips[q]);
          if (boughMacro.length < 4 * 8) {
            for (var bm = 0; bm < 8; bm++) boughMacro.push(branch.segs[bm]);
          }
        }
      }

      var cr = B.structRng('tree-canopy-v3');
      var groups = [];
      for (i = 0; i < tips.length; i += 4) {
        var tx = tips[i], ty = tips[i + 1], tz = tips[i + 2];
        var tipAngle = Math.atan2(tz, tx);
        var gap = (tipAngle > 0.34 && tipAngle < 0.88) || (tipAngle < -2.10 && tipAngle > -2.78);
        if (gap || cr() < 0.10) continue;
        var gr = 0.62 + cr() * 0.92;
        groups.push({
          x: tx + (cr() - 0.5) * 0.86,
          y: ty + 0.20 + (cr() - 0.5) * 0.72,
          z: tz + (cr() - 0.5) * 0.86,
          rx: gr,
          /* Flatter than before (0.46..0.66 -> 0.40..0.58): foliage pads stack
             into visible tiers, which is what makes a crown read as a crown
             instead of a cluster of spheres. */
          ry: gr * (0.40 + cr() * 0.18),
          rz: gr * (0.80 + cr() * 0.30),
          phase: cr() * TAU
        });
      }

      var maxY = 0;
      for (i = 0; i < groups.length; i++) maxY = Math.max(maxY, groups[i].y + groups[i].ry);

      var gr = B.structRng('outer-grove-v1');
      var groveSegs = [], groveCanopy = [];
      for (i = 0; i < 14; i++) {
        var ga = (i / 14) * TAU + (gr() - 0.5) * 0.24;
        var groveLimit = 16.0 * edge(ga) - 1.0;
        var grr = 8.8 + Math.sqrt(gr()) * Math.max(1.0, groveLimit - 8.8);
        grr = Math.min(grr, groveLimit);
        var gx = Math.cos(ga) * grr, gz = Math.sin(ga) * grr;
        var gy = ground(gx, gz);
        var gt = G.branchTree(gr, {
          root: [gx, gy, gz], dir: [(gr() - 0.5) * 0.18, 1, (gr() - 0.5) * 0.18],
          len: 1.55 + gr() * 0.8, rad: 0.20 + gr() * 0.05,
          depth: 1, kids: 3, tilt: 0.55, lenDecay: 0.68, radDecay: 0.58,
          upBias: 0.20, droop: 0.02, maxSegments: 20
        });
        for (var gs = 0; gs < gt.segs.length; gs++) groveSegs.push(gt.segs[gs]);
        for (var gtips = 0; gtips < gt.tips.length; gtips += 4) {
          var rr2 = 0.48 + gr() * 0.34;
          groveCanopy.push({
            x: gt.tips[gtips] + (gr() - 0.5) * 0.25,
            y: gt.tips[gtips + 1] + 0.16,
            z: gt.tips[gtips + 2] + (gr() - 0.5) * 0.25,
            r: rr2
          });
        }
      }
      return {
        trunk: trunk,
        roots: { segs: rootSegs, macro: rootMacro },
        boughs: { segs: boughSegs, macro: boughMacro },
        tips: tips,
        canopyGroups: groups,
        maxY: maxY,
        grove: { segs: groveSegs, canopies: groveCanopy }
      };
    }

    function makeMacro(tree, scene) {
      var prims = [], i;
      var trunkPicks = [0, 3, 6, 8];
      for (i = 0; i < trunkPicks.length; i++) {
        var ti = trunkPicks[i] * 9;
        prims.push({ type: 'capsule', a: tree.trunk.segs.slice(ti, ti + 3),
          b: tree.trunk.segs.slice(ti + 3, ti + 6),
          r0: tree.trunk.segs[ti + 6], r1: tree.trunk.segs[ti + 7] });
      }
      for (i = 0; i < 3; i++) {
        var ri = i * 8;
        prims.push({ type: 'capsule', a: tree.roots.macro.slice(ri, ri + 3),
          b: tree.roots.macro.slice(ri + 3, ri + 6),
          r0: tree.roots.macro[ri + 6], r1: tree.roots.macro[ri + 7] });
      }
      for (i = 0; i < 4; i++) {
        var bi = i * 8;
        prims.push({ type: 'capsule', a: tree.boughs.macro.slice(bi, bi + 3),
          b: tree.boughs.macro.slice(bi + 3, bi + 6),
          r0: tree.boughs.macro[bi + 6], r1: tree.boughs.macro[bi + 7] });
      }
      for (i = 0; i < 6 && tree.canopyGroups.length; i++) {
        var g = tree.canopyGroups[Math.floor(i * (tree.canopyGroups.length - 1) / 5)];
        prims.push({ type: 'ellipsoid', c: [g.x, g.y, g.z], r: [g.rx, g.ry, g.rz] });
      }
      var towerAngles = [0.82, 2.34, 4.72];
      for (i = 0; i < towerAngles.length; i++) {
        var ta = towerAngles[i], tx = Math.cos(ta) * 8.1, tz = Math.sin(ta) * 8.1;
        prims.push({ type: 'ellipsoid', c: [tx, ground(tx, tz) + 2.7, tz], r: [0.82, 3.0, 0.82] });
      }
      scene.macroStats = { primitives: prims.length + 2, prepMs: 0 };

      function capDist(x, y, z, p) {
        var ax = p.a[0], ay = p.a[1], az = p.a[2];
        var bx = p.b[0], by = p.b[1], bz = p.b[2];
        var dx = bx - ax, dy = by - ay, dz = bz - az;
        var ll = dx * dx + dy * dy + dz * dz;
        var t = ll > 0 ? C.clamp(((x - ax) * dx + (y - ay) * dy + (z - az) * dz) / ll, 0, 1) : 0;
        return Math.hypot(x - (ax + dx * t), y - (ay + dy * t), z - (az + dz * t))
          - C.lerp(p.r0, p.r1, t);
      }
      function ellDist(x, y, z, p) {
        var q = Math.sqrt(Math.pow((x - p.c[0]) / p.r[0], 2) +
          Math.pow((y - p.c[1]) / p.r[1], 2) +
          Math.pow((z - p.c[2]) / p.r[2], 2));
        return (q - 1) * Math.min(p.r[0], Math.min(p.r[1], p.r[2]));
      }
      return function (x, y, z) {
        var d = y - ground(x, z);
        for (var k = 0; k < prims.length; k++) {
          var p = prims[k];
          var pd = p.type === 'capsule' ? capDist(x, y, z, p) : ellDist(x, y, z, p);
          if (pd < d) d = pd;
        }
        var ring = Math.abs(Math.hypot(x, z) - 8.1) - 0.62;
        var ang = Math.atan2(z, x);
        var gateGap = ang > -0.34 && ang < 0.18;
        var dr = gateGap ? 1.0 : Math.max(ring, Math.max(0.2 - y, y - 4.2));
        return Math.min(d, dr);
      };
    }

    function prepare(B) {
      var t0 = C.now();
      var tree = buildSharedTree(B);
      var macro = makeMacro(tree, this);
      this.macro = macro;
      this.macroStats.prepMs = C.now() - t0;
      this.bounds.yMax = Math.max(this.bounds.yMax, tree.maxY + 0.8);
      return { macro: macro, shared: { tree: tree } };
    }


    return {
      id: 'erdtree', label: 'ERDTREE', sub: 'THE GILDED BOUGH',
      epigraph: 'the bough remembers every age it outlived.',
      sky: { top: '#05050c', horizon: '#4a3338', bottom: '#0a0810' },
      fog: { color: '#564252', scatterColor: '#d9a45c', density: 0.0085, start: 15,
             height: { base: -0.6, density: 0.006, falloff: 0.22, strength: 0.52 } },
      exposure: 1.14,
      grade: {
        whiteBalance: [1.02, 1.00, 0.98],
        shadowTint: [0.88, 0.94, 1.10],
        highlightTint: [1.07, 0.99, 0.88]
      },
      light: (function () { var v = [-0.42, 0.78, 0.46], l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; })(),
      lightCol: '#ffe4aa',
      sunUv: [0.46, 0.62],
      sunDisc: 0.18,
      ambient: '#6a5d72',
      weather: { mossColor: '#5d5c3d', dustColor: '#b69863', dust: 0.22 },
      camera: { yaw: -0.60, pitch: 0.08, dist: 48, target: [0, 6.5, 0] },
      bounds: { cx: 0, cz: 0, radius: 16.0, yMin: -3.7, yMax: 23.5 },
      coastRadius: function (th) { return 16.0 * edge(th); },
      ground: ground, terrainMat: terrainMat,
      anchors: { hero: [0, 6.4, 0], ground: [0, 0, 0], gate: [8.1, 1.2, 0], rootGate: [3.2, 0.8, 1.1], path: [5.8, 0.4, 1.7] },
      zones: ['hero', 'terrain', 'architecture', 'dressing', 'atmosphere', 'background'],
      detail: { defaultWeight: 1.2, minDensity: 0.25 },
      prepare: prepare,
      shots: {
        hero: { yaw: -0.60, pitch: 0.08, dist: 48, target: [0, 6.5, 0], padding: 0.10, focus: 'hero', fit: false },
        wide: { yaw: -0.60, pitch: 0.07, dist: 56, target: [0, 7.0, 0], padding: 0.08, focus: 'hero', fit: false },
        detail: { yaw: -0.78, pitch: 0.08, dist: 32, target: [0, 6.6, 0], padding: 0.12, focus: 'hero', fit: false, dof: 0.55 }
      },
      palette: ['#07060d', '#11101a', '#1b1824', '#2a2330', '#41303b', '#5a3a38',
                '#6b4a3c', '#82694a', '#9e875e', '#c1a66e', '#dcc283', '#f2dda3',
                '#fff1c7', '#7a8490', '#4d5868', '#a9664c'],
      mats: {
        GROUND: { color: '#9c8558', r: 0.220, a: 0.98, vary: 1, strata: 0.45, nJit: 0.18, moss: 0.18, wear: 0.25, solid: true, detail: 0.65 },
        PATH: { color: '#9a8566', r: 0.165, a: 0.97, vary: 1, strata: 0.22, nJit: 0.22, solid: true, detail: 0.5 },
        MOSS: { color: '#586044', r: 0.135, a: 0.72, vary: 1, nJit: 0.20 },
        CLIFF: { color: '#53403a', r: 0.210, a: 0.98, vary: 1, strata: 0.85, nJit: 0.24, erosion: 0.30, solid: true, detail: 0.85 },
        BARK: { color: '#c8b084', r: 0.175, a: 0.97, bark: 0.9, nJit: 0.48, erosion: 0.35, moss: 0.06, roughness: 0.90, solid: true },
        BARK_DK: { color: '#725d40', r: 0.150, a: 0.94, bark: 0.7, nJit: 0.45, roughness: 0.93, solid: true },
        STONE: { color: '#cfc2a6', r: 0.190, a: 0.98, vary: 1, strata: 0.5, nJit: 0.16, wear: 0.45, erosion: 0.25, moss: 0.08, solid: true, detail: 1.0 },
        STONE_DK: { color: '#948369', r: 0.190, a: 0.98, strata: 0.65, nJit: 0.17, wear: 0.30, erosion: 0.40, solid: true, detail: 0.9 },
        GOLD: { color: '#ffd67d', r: 0.075, a: 0.74, glow: 1.35, roughness: 0.38, metalness: 0.35, solid: true },
        CANOPY: { color: '#ffc860', r: 0.185, a: 0.30, glow: 1.30, roughness: 0.65 },
        LEAF: { color: '#ffeba8', r: 0.058, a: 0.50, glow: 1.25, roughness: 0.55 },
        LEAF_CLUSTER: { color: '#ffe08a', r: 0.066, a: 0.54, glow: 1.20, roughness: 0.55 },
        GRASS: { color: '#6f7a45', r: 0.055, a: 0.90, roughness: 0.80 },
        MOTE: { color: '#fff2c8', r: 0.040, a: 0.36, glow: 1.50 },
        MIST: { color: '#cba67c', r: 2.3, a: 0.028, noAO: true },
        CLOTH: { color: '#8f322f', r: 0.075, a: 0.94, roughness: 0.88, doubleSided: true },
        BANNER: { color: '#7e2b2a', r: 0.075, a: 0.94, doubleSided: true },
        WINDOW: { color: '#ffdc9c', r: 0.052, a: 0.62, glow: 1.65 },
        FAR: { color: '#5c4756', r: 0.92, a: 0.48, noAO: true },
        FAR_DEEP: { color: '#3f3040', r: 1.25, a: 0.36, noAO: true },
        FAR_CLOUD: { color: '#7d5f6d', r: 3.4, a: 0.05, noAO: true }
      },
      emit: [
        { name: 'ground', weight: 22, shadow: true, fn: function (b, n, rng) {
            gen.heightfield(rng, n, 16.0, ground, b.push,
              { mat: 'GROUND', edge: edge, matFn: terrainMat });
          } },
        { name: 'skirt', weight: 6, fn: function (b, n, rng) {
            gen.skirt(rng, n, 16.0, ground, -3.7, b.push,
              { mat: 'CLIFF', edge: edge, matFn: cliffMat });
          } },
        { name: 'roots', weight: 5, fn: function (b, n, rng) {
            var tree = b.shared.tree;
            G.spendSegs(rng, n, tree.roots.segs, b.push, { mat: 'BARK' });
          } },
        { name: 'trunk', weight: 12, fn: function (b, n, rng) {
            var tree = b.shared.tree;
            var q = alloc([3.2, 0.55, 0.25], n);
            G.sweep(rng, q[0], tree.trunk.points, tree.trunk.radii, b.push, { mat: 'BARK' });

            var scars = 8, sq = alloc(new Array(scars).fill(1), q[1]);
            for (var s = 0; s < scars; s++) {
              var ang = (s / scars) * TAU + rng() * 0.35;
              for (var j = 0; j < sq[s]; j++) {
                var yy = 1.1 + rng() * 13.5;
                var tp = tree.trunk.at(yy);
                b.push(tp.x + Math.cos(ang) * tp.r * 1.005, yy, tp.z + Math.sin(ang) * tp.r * 1.005,
                  Math.cos(ang), 0.1, Math.sin(ang), 'BARK_DK');
              }
            }
            var veins = 5, vq = alloc(new Array(veins).fill(1), q[2]);
            for (var v = 0; v < veins; v++) {
              var vang = (v / veins) * TAU + 0.42;
              for (var vj = 0; vj < vq[v]; vj++) {
                var vy = 1.4 + rng() * 13.0;
                var vp = tree.trunk.at(vy);
                b.push(vp.x + Math.cos(vang) * vp.r * 1.012, vy, vp.z + Math.sin(vang) * vp.r * 1.012,
                  Math.cos(vang), 0.1, Math.sin(vang), 'GOLD', 0.85, 0.85);
              }
            }
          } },
        { name: 'boughs', weight: 12, fn: function (b, n, rng) {
            var tree = b.shared.tree;
            G.spendSegs(rng, n, tree.boughs.segs, b.push, { mat: 'BARK' });
          } },
        { name: 'canopy', weight: 26, fn: function (b, n, rng) {
            var groups = b.shared.tree.canopyGroups;
            var sizes = [], cq, i;
            for (i = 0; i < groups.length; i++) sizes.push(groups[i].rx * groups[i].rz);
            cq = alloc(sizes, n);
            for (i = 0; i < groups.length; i++) {
              var g = groups[i];
              var q = cq[i];
              if (!q) continue;
              var sub = alloc([0.30, 0.50, 0.20], q);
              gen.ellipsoid(rng, sub[0], g.x, g.y, g.z, g.rx, g.ry, g.rz,
                b.push, { mat: 'CANOPY', inflate: 0.78, jit: 0.14 });
              gen.volume(rng, sub[1], g.x, g.y, g.z, g.rx * 0.80, g.ry * 0.78, g.rz * 0.80,
                b.push, { mat: 'LEAF' });
              var ox = Math.cos(g.phase) * g.rx * 0.38;
              var oz = Math.sin(g.phase) * g.rz * 0.38;
              gen.volume(rng, sub[2], g.x + ox, g.y + g.ry * 0.16, g.z + oz,
                g.rx * 0.48, g.ry * 0.52, g.rz * 0.48,
                b.push, { mat: 'LEAF' });
            }
          } },
        { name: 'leafClusters', weight: 9, fn: function (b, n, rng) {
            var groups = b.shared.tree.canopyGroups, sizes = [], i;
            for (i = 0; i < groups.length; i++) sizes.push(groups[i].rx * groups[i].rz);
            /* Exact production: alloc distributes whole clusters (per=5), the
               n%per remainder becomes a partial cluster in the first group. */
            var per = 5, cq = alloc(sizes, Math.floor(n / per)), sumC = 0;
            for (i = 0; i < cq.length; i++) sumC += cq[i];
            var extra = n - per * sumC, d = [0, 0, 0];
            for (i = 0; i < groups.length; i++) {
              var g = groups[i], q = cq[i];
              for (var j = 0; j < q; j++) {
                dir3(rng, d);
                var k = 0.70 + rng() * 0.36;
                var cx = g.x + d[0] * g.rx * k, cy = g.y + d[1] * g.ry * k, cz = g.z + d[2] * g.rz * k;
                /* 一簇 5 片叶：每片一个 splat，phase = 振幅权重 (0=枝梗 → 1=叶尖) */
                for (var lf = 0; lf < per; lf++) {
                  var w = lf / 4;
                  var ox = (rng() - 0.5) * 0.42, oy = (rng() - 0.5) * 0.30, oz = (rng() - 0.5) * 0.42;
                  b.push(cx + ox * (0.3 + w), cy + oy * (0.3 + w), cz + oz * (0.3 + w),
                    d[0], d[1] * 0.6 + 0.4, d[2], 'LEAF_CLUSTER', 0.85 + w * 0.3, 0.75 + w * 0.25, 6, w);
                }
              }
            }
            if (extra > 0 && groups.length) {
              var g0 = groups[0];
              dir3(rng, d);
              var k0 = 0.70 + rng() * 0.36;
              var ex0 = g0.x + d[0] * g0.rx * k0, ey0 = g0.y + d[1] * g0.ry * k0, ez0 = g0.z + d[2] * g0.rz * k0;
              for (var le = 0; le < extra; le++) {
                var w0 = le / 4;
                var exx = (rng() - 0.5) * 0.42, eyy = (rng() - 0.5) * 0.30, ezz = (rng() - 0.5) * 0.42;
                b.push(ex0 + exx * (0.3 + w0), ey0 + eyy * (0.3 + w0), ez0 + ezz * (0.3 + w0),
                  d[0], d[1] * 0.6 + 0.4, d[2], 'LEAF_CLUSTER', 0.85 + w0 * 0.3, 0.75 + w0 * 0.25, 6, w0);
              }
            }
          } },
        { name: 'grass', weight: 5, fn: function (b, n, rng) {
            var tufts = [], i;
            G.scatter(rng, Math.max(8, Math.round(n / 14)), { cx: 0, cz: 0, radius: 13.0 }, {
              hfn: ground, slopeMin: 0.0, slopeMax: 0.42, density: 0.85
            }, function (x, z, y) { tufts.push([x, z, y]); return true; });
            if (!tufts.length) tufts.push([0, 0, ground(0, 0)]);
            /* Exact production: alloc distributes whole blades (per=3), the
               n%3 remainder becomes a partial blade in the first tuft. */
            var per = 3, tq = alloc(new Array(tufts.length).fill(1), Math.floor(n / per)), sumB = 0;
            for (i = 0; i < tq.length; i++) sumB += tq[i];
            var extra = n - per * sumB;
            for (i = 0; i < tufts.length; i++) {
              var q = tq[i];
              for (var j = 0; j < q; j++) {
                var a = rng() * TAU, lean = 0.05 + rng() * 0.16, hgt = 0.20 + rng() * 0.34;
                var bx = tufts[i][0] + Math.cos(a) * 0.10 * rng(), bz = tufts[i][1] + Math.sin(a) * 0.10 * rng();
                var by = tufts[i][2];
                /* 一根草 = 3 个 splat（根/中/尖），phase = 振幅权重 */
                for (var s = 0; s < per; s++) {
                  var w = s / 2;
                  b.push(bx + Math.cos(a) * lean * w, by + hgt * w, bz + Math.sin(a) * lean * w,
                    Math.cos(a) * 0.3, 0.95, Math.sin(a) * 0.3, 'GRASS', 1.0 - w * 0.35, 0.95 - w * 0.25, 7, w);
                }
              }
            }
            if (extra > 0) {
              var a0 = rng() * TAU, lean0 = 0.05 + rng() * 0.16, hgt0 = 0.20 + rng() * 0.34;
              var bx0 = tufts[0][0] + Math.cos(a0) * 0.10 * rng(), bz0 = tufts[0][1] + Math.sin(a0) * 0.10 * rng();
              var by0 = tufts[0][2];
              for (var se = 0; se < extra; se++) {
                var w0 = se / 2;
                b.push(bx0 + Math.cos(a0) * lean0 * w0, by0 + hgt0 * w0, bz0 + Math.sin(a0) * lean0 * w0,
                  Math.cos(a0) * 0.3, 0.95, Math.sin(a0) * 0.3, 'GRASS', 1.0 - w0 * 0.35, 0.95 - w0 * 0.25, 7, w0);
              }
            }
          } },
        { name: 'grove', weight: 5, fn: function (b, n, rng) {
            var grove = b.shared.tree.grove;
            var q = alloc([1.2, 0.9], n);
            G.spendSegs(rng, q[0], grove.segs, b.push, { mat: 'BARK_DK' });
            var cq = alloc(new Array(grove.canopies.length).fill(1), q[1]);
            for (var i = 0; i < grove.canopies.length; i++) {
              if (!cq[i]) continue;
              var g = grove.canopies[i];
              gen.ellipsoid(rng, cq[i], g.x, g.y, g.z, g.r, g.r * 0.62, g.r,
                b.push, { mat: 'CANOPY', inflate: 1, jit: 0.22 });
            }
          } },
        { name: 'city', weight: 15, fn: function (b, n, rng) {
            var R = 8.1, towerCount = 8, parts = [], windows = [], i;
            for (i = 0; i < towerCount; i++) {
              var a = (i / towerCount) * TAU + 0.14 + (rng() - 0.5) * 0.10;
              var h = 3.9 + ((i * 3) % 5) * 0.62 + rng() * 0.55;
              var w = 1.10 + rng() * 0.34;
              var broken = (i === 2 || i === 6);
              var x = Math.cos(a) * R, z = Math.sin(a) * R;
              var gy = ground(x, z) - 0.35;
              parts.push({ kind: 'tower', a: a, x: x, z: z, gy: gy, w: w, h: h, broken: broken,
                weight: w * h * 1.9 });
              for (var tw = 0; tw < (broken ? 1 : 3); tw++) {
                windows.push({ x: x + Math.cos(a) * w * 0.52, y: gy + 1.6 + tw * 1.05,
                  z: z + Math.sin(a) * w * 0.52, nx: Math.cos(a), nz: Math.sin(a) });
              }
            }
            for (i = 0; i < towerCount - 1; i++) {
              var a0 = (i / towerCount) * TAU + 0.14;
              var a1 = ((i + 1) / towerCount) * TAU + 0.14;
              var mx = (Math.cos(a0) + Math.cos(a1)) * 0.5 * R;
              var mz = (Math.sin(a0) + Math.sin(a1)) * 0.5 * R;
              var chord = 2 * R * Math.sin((a1 - a0) * 0.5);
              var openings = [];
              if (i === 2 || i === 5) {
                openings.push({ u: 0, v: 1.35, w: 0.82, h: 1.15, arch: true });
              }
              parts.push({
                kind: 'wall', x: mx, z: mz, gy: ground(mx, mz) + 0.05,
                width: chord + 0.22, height: 3.25, thickness: 0.64,
                yaw: -(a0 + a1) * 0.5 + Math.PI * 0.5,
                openings: openings, weight: chord * 3.1
              });
            }
            var gateA = -0.08;
            var cx2 = Math.cos(2.1) * 6.9, cz2 = Math.sin(2.1) * 6.9;
            var gy2 = ground(cx2, cz2) - 0.3;
            parts.push({ kind: 'cathedral', x: cx2, z: cz2, gy: gy2, a: 2.1, weight: 17.5 });
            for (i = 0; i < 3; i++) {
              var ba = gateA - 0.55;
              var br = 8.6 + i * 1.25;
              parts.push({
                kind: 'bridge', x: Math.cos(ba) * br, z: Math.sin(ba) * br,
                y: ground(Math.cos(ba) * 8.2, Math.sin(ba) * 8.2) + 2.2 + i * 0.22,
                yaw: -ba + Math.PI * 0.5, weight: 2.4 - i * 0.25
              });
            }
            parts.push({ kind: 'windows', weight: windows.length * 0.018 });
            var weights = [];
            for (i = 0; i < parts.length; i++) weights.push(parts[i].weight);
            var q = alloc(weights, n);

            for (i = 0; i < parts.length; i++) {
              var p = parts[i], pq = q[i];
              if (!pq) continue;
              if (p.kind === 'tower') {
                var tq = alloc([1, p.broken ? 0.16 : 0.72, 0.18], pq);
                gen.box(rng, tq[0], p.x, p.gy + p.h * 0.5, p.z, p.w, p.h, p.w, p.a,
                  b.push, { mat: i % 3 ? 'STONE' : 'STONE_DK' });
                if (p.broken) {
                  gen.box(rng, tq[1], p.x + (rng() - 0.5) * p.w * 0.2, p.gy + p.h + 0.28,
                    p.z, p.w * 0.72, 0.56, p.w * 0.64, p.a + 0.24, b.push, { mat: 'STONE_DK' });
                } else {
                  gen.cone(rng, tq[1], p.x, p.gy + p.h, p.z, p.w * 0.96, 2.35 + (i % 3) * 0.38,
                    b.push, { mat: i % 2 ? 'STONE_DK' : 'STONE' });
                }
                gen.box(rng, tq[2], p.x + Math.cos(p.a) * p.w * 0.34, p.gy + 0.9,
                  p.z + Math.sin(p.a) * p.w * 0.34, p.w * 0.56, 1.8, p.w * 0.56, p.a,
                  b.push, { mat: 'STONE_DK' });
              } else if (p.kind === 'wall') {
                G.ruinedWall(rng, pq, [p.x, p.gy, p.z], p.width, p.height, p.thickness, p.yaw,
                  b.push, { mat: 'STONE_DK', damage: 0.34, openings: p.openings });
              } else if (p.kind === 'cathedral') {
                var cq = alloc([2.2, 0.55, 0.28], pq);
                gen.box(rng, cq[0], p.x, p.gy + 3.4, p.z, 3.6, 6.8, 2.7, p.a,
                  b.push, { mat: 'STONE' });
                gen.cone(rng, cq[1], p.x, p.gy + 6.7, p.z, 2.15, 3.2, b.push, { mat: 'STONE_DK' });
                gen.capsule(rng, cq[2], p.x, p.gy + 9.9, p.z, p.x, p.gy + 12.4, p.z,
                  0.18, 0.04, b.push, { mat: 'GOLD' });
              } else if (p.kind === 'bridge') {
                gen.box(rng, pq, p.x, p.y, p.z, 2.3, 0.34, 1.05, p.yaw,
                  b.push, { mat: 'STONE_DK' });
              } else if (p.kind === 'windows') {
                var wq = alloc(new Array(windows.length).fill(1), pq);
                for (var wi = 0; wi < windows.length; wi++) {
                  var win = windows[wi];
                  for (var wc = 0; wc < wq[wi]; wc++) {
                    b.push(win.x + (rng() - 0.5) * 0.30, win.y + (rng() - 0.5) * 0.48,
                      win.z + (rng() - 0.5) * 0.30, win.nx, 0.12, win.nz, 'WINDOW');
                  }
                }
              }
            }
          } },
        { name: 'path', weight: 4, fn: function (b, n, rng) {
            var lens = [], i;
            for (i = 0; i < pathNodes.length - 1; i++) {
              lens.push(Math.hypot(pathNodes[i + 1][0] - pathNodes[i][0],
                pathNodes[i + 1][1] - pathNodes[i][1]));
            }
            var q = alloc(lens, n);
            for (i = 0; i < lens.length; i++) {
              var ax = pathNodes[i][0], az = pathNodes[i][1];
              var bx = pathNodes[i + 1][0], bz = pathNodes[i + 1][1];
              var dx = bx - ax, dz = bz - az;
              var invLen = 1 / (Math.hypot(dx, dz) || 1);
              var px = -dz * invLen, pz = dx * invLen;
              for (var j = 0; j < q[i]; j++) {
                var t = rng();
                var lateral = (rng() - 0.5) * (0.95 + rng() * 0.30);
                var x = ax + dx * t + px * lateral;
                var z = az + dz * t + pz * lateral;
                b.push(x, ground(x, z) + 0.035, z,
                  px * 0.08, 1, pz * 0.08, 'PATH', 0.9, 1);
              }
            }
          } },
        { name: 'rubble', weight: 4, fn: function (b, n, rng) {
            var stones = [], moss = [];
            var rules = {
              hfn: ground,
              slopeMin: 0,
              slopeMax: 0.68,
              density: 0.85,
              exclude: function (x, z) {
                var r = Math.hypot(x, z), a = Math.atan2(z, x);
                return pathDistance(x, z) < 1.35 || r < 4.4 || r > 16 * edge(a) - 0.45;
              }
            };
            G.scatter(rng, 64, { cx: 0, cz: 0, radius: 14.3 }, rules, function (x, z, y) {
              stones.push([x, y, z]);
              return true;
            });
            var mossRules = {
              hfn: ground,
              slopeMin: 0,
              slopeMax: 0.56,
              density: 0.8,
              exclude: function (x, z) {
                var r = Math.hypot(x, z), a = Math.atan2(z, x);
                return pathDistance(x, z) < 1.5 || r < 3.7 || r > 16 * edge(a) - 0.45;
              }
            };
            G.scatter(rng, 18, { cx: 0, cz: 0, radius: 13.8 }, mossRules, function (x, z, y) {
              moss.push([x, y, z]);
              return true;
            });
            var sizes = [], i;
            for (i = 0; i < stones.length; i++) sizes.push(1);
            for (i = 0; i < moss.length; i++) sizes.push(0.45);
            var q = alloc(sizes, n);
            for (i = 0; i < stones.length; i++) {
              if (!q[i]) continue;
              var s = stones[i];
              G.erodedEllipsoid(rng, q[i], [s[0], s[1] + 0.12, s[2]],
                [0.16 + rng() * 0.24, 0.10 + rng() * 0.15, 0.16 + rng() * 0.24],
                b.push, { mat: i % 3 === 0 ? 'STONE' : 'STONE_DK', warp: 0.8, seed: 31 + i });
            }
            var off = stones.length;
            for (i = 0; i < moss.length; i++) {
              var mq = q[off + i];
              if (!mq) continue;
              var m = moss[i];
              gen.disc(rng, mq, m[0], m[1] + 0.05, m[2], 0.26 + rng() * 0.46,
                b.push, { mat: 'MOSS' });
            }
          } },
        { name: 'far', weight: 6, fn: function (b, n, rng) {
            if (flags.far === false) return;
            var q = alloc([0.34, 0.26, 0.22, 0.18], n);
            gen.farRidge(rng, q[0], 44, -12, 20, 12, 219, b.push, { mat: 'FAR' });
            gen.farRidge(rng, q[1], 56, -13, 25, 16, 331, b.push, { mat: 'FAR' });
            gen.farRidge(rng, q[2], 74, -16, 32, 20, 409, b.push, { mat: 'FAR_DEEP' });
            gen.farRidge(rng, q[3], 96, -19, 42, 26, 517, b.push, { mat: 'FAR_DEEP' });
          } },
        { name: 'cloudsea', weight: 3, fn: function (b, n, rng) {
            if (flags.far === false) return;
            for (var i = 0; i < n; i++) {
              var a = rng() * TAU, r = 26 + Math.pow(rng(), 0.7) * 70;
              var y = -7.5 + (rng() - 0.5) * 2.6 + 1.8 * C.noise2(Math.cos(a) * 2.1, Math.sin(a) * 2.1, 613);
              b.push(Math.cos(a) * r, y, Math.sin(a) * r, 0, 1, 0, 'FAR_CLOUD', 1, 1);
            }
          } },
        { name: 'motes', weight: 2, fn: function (b, n, rng) {
            var q = alloc([0.54, 0.34, 0.12], n), i, a, r, y;
            for (i = 0; i < q[0]; i++) {
              a = rng() * TAU; r = Math.sqrt(rng()) * 10.2;
              y = 6.5 + rng() * 17.0 - r * 0.15;
              b.push(Math.cos(a) * r, y, Math.sin(a) * r,
                Math.cos(a), 0.2, Math.sin(a), 'MOTE', 1, 1, 1, rng() * TAU);
            }
            for (i = 0; i < q[1]; i++) {
              a = rng() * TAU; r = Math.sqrt(rng()) * 11.4;
              y = ground(Math.cos(a) * r, Math.sin(a) * r) + rng() * 1.8;
              b.push(Math.cos(a) * r, y, Math.sin(a) * r, 0, 1, 0, 'MOTE', 0.85, 0.9, 5, rng() * TAU);
            }
            for (i = 0; i < q[2]; i++) {
              a = rng() * TAU; r = 3.5 + rng() * 7.5;
              y = ground(Math.cos(a) * r, Math.sin(a) * r) + 1.2 + rng() * 3.5;
              b.push(Math.cos(a) * r, y, Math.sin(a) * r, 0, 1, 0, 'MIST', 1, 1, 5, rng() * TAU);
            }
          } },
        { name: 'banners', weight: 2, fn: function (b, n, rng) {
            var q = alloc([1, 1, 1, 1, 1], n);
            for (var i = 0; i < 5; i++) {
              var a = 0.5 + i * 1.2, R = 8.0;
              var x = Math.cos(a) * R, z = Math.sin(a) * R;
              gen.cloth(rng, q[i], x, ground(x, z) + 3.6, z, 0.7, 1.9, Math.PI / 2 - a, b.push, { mat: 'CLOTH', anim: 8, phase: 'v' });
            }
          } }
      ],
      macro: function (x, y, z) {
        // terrain + trunk + city ring: enough for creases, cheap enough for 5 taps
        var d = y - ground(x, z);
        var yy = C.clamp(y, 0.4, 12.8);
        var tx = trunkX(yy), tz = trunkZ(yy);
        var rr = C.lerp(4.30, 1.30, Math.pow((yy - 0.4) / 12.4, 0.60));
        var dt = Math.hypot(x - tx, y - yy, z - tz) - rr;
        if (dt < d) d = dt;
        var ring = Math.abs(Math.hypot(x, z) - 8.1) - 0.62;
        var dr = Math.max(ring, Math.max(0.2 - y, y - 4.2));
        if (dr < d) d = dr;
        // Canopy and the main bough mass: without this, the trunk casts a
        // shadow but the thing actually blocking the sky does not.
        var canopy = (Math.hypot(x / 6.4, (y - 15.4) / 4.8, z / 6.4) - 1) * 4.2;
        if (canopy < d) d = canopy;
        return d;
      }
    };
  })();

  /* =====================================================================
     REALM II — LIMGRAVE
     ===================================================================== */
  var limgrave = (function () {
    var ground = function (x, z) {
      var wx = x + 1.15 * C.fbm2(x * 0.055 + 7.2, z * 0.055 - 3.4, 151, 3);
      var wz = z + 1.15 * C.fbm2(x * 0.055 - 4.8, z * 0.055 + 2.6, 197, 3);
      var h = 1.16 * C.ridged2(wx * 0.078 + 3.1, wz * 0.078 - 1.7, 41, 4) - 0.44;
      h += 0.46 * C.fbm2(wx * 0.22, wz * 0.22, 77, 2);

      // Long eroded channels running down from the high ground.
      var c1 = 1 - Math.abs(C.snoise2(wx * 0.15 + 1.7, wz * 0.23 - 4.1, 231));
      var c2 = 1 - Math.abs(C.snoise2(wx * 0.33 - 2.2, wz * 0.10 + 3.5, 269));
      h -= 0.48 * Math.pow(C.clamp(c1, 0, 1), 6)
         + 0.20 * Math.pow(C.clamp(c2, 0, 1), 8);

      // crag for the castle; keep its summit broad enough for the keep
      var dx = x - 5.6, dz = z + 4.2;
      var crag = 3.4 * Math.exp(-(dx * dx + dz * dz) / 22);
      h = Math.max(h, crag + 0.58 * C.fbm2(x * 0.3, z * 0.3, 12, 2));
      var ledgeNorm = C.clamp((h + 1.0) / 4.8, 0, 1);
      h = C.lerp(h, C.terrace(ledgeNorm, 7, 0.30) * 4.8 - 1.0, 0.20);
      h += 0.045 * C.snoise2(wx * 1.1, wz * 1.1, 83);
      return h;
    };

    var terrainMat = function (x, y, z, nx, ny, nz) {
      var le = 0.45;
      var gxl = (ground(x + le, z) - ground(x - le, z)) / (2 * le);
      var gzl = (ground(x, z + le) - ground(x, z - le)) / (2 * le);
      var nyL = 1 / Math.hypot(gxl, 1, gzl);
      var s = 1 - nyL;
      var grain = C.noise2(x * 0.3 - 2.7, z * 0.3 + 4.2, 313);
      if (grain > 0.86) return 'STONE_DK';
      if (grain > 0.74) return 'STONE_DK';
      return ladder(s, [{ k: 'GROUND' }, { th: 0.30, k: 'CLIFF' }, { th: 0.48, k: 'STONE_DK' }], 0.04);
    };

    var cliffMat = function (y, th, t) {
      var band = 0.5 + 0.5 * Math.sin(y * 3.0 + th * 2.7);
      if (band > 0.70) return 'STONE_DK';
      if (band < 0.26) return 'CLIFF';
      return 'STONE';
    };
    var edge = function (th) {
      var c = Math.cos(th), sn = Math.sin(th);
      return 0.94 + 0.035 * C.noise2(c * 2.6 + 3, sn * 2.6 + 9, 88)
                  + 0.025 * C.noise2(c * 6.2 + 5, sn * 6.2 + 1, 42);
    };
    var castleGy = ground(5.6, -4.2);
    var castleYaw = -0.55;
    var castleCa = Math.cos(castleYaw), castleSa = Math.sin(castleYaw);
    var poolCenters = [[-2.0, 5.6, 2.2], [2.6, 7.2, 1.4], [-6.4, -1.2, 1.1]];
    var pathA = [5.6, -4.2], pathB = [1.6, 3.2], pathC = [-1.4, 7.4];

    function castlePoint(lx, lz) {
      return [5.6 + lx * castleCa + lz * castleSa,
              -4.2 - lx * castleSa + lz * castleCa];
    }

    function wallPoint(ox, oz, yaw, u, v, depth) {
      var ca = Math.cos(yaw), sa = Math.sin(yaw);
      return [ox + u * ca + depth * sa, v, oz - u * sa + depth * ca];
    }

    function prepare(B) {
      var rng = B.structRng('limgrave-forest');
      var forest = [];
      G.scatter(rng, 30, { cx: 0, cz: 0, radius: 13.4 }, {
        hfn: ground,
        slopeMax: 0.62,
        density: 0.72,
        exclude: function (x, z) {
          if (Math.hypot(x - 5.6, z + 4.2) < 4.8) return true;
          if (Math.hypot(x - 3.6, z - 3.4) < 2.2) return true;
          if (Math.hypot(x, z) < 2.0) return true;
          var i;
          for (i = 0; i < poolCenters.length; i++) {
            if (Math.hypot(x - poolCenters[i][0], z - poolCenters[i][1]) <
                poolCenters[i][2] + 0.9) return true;
          }
          for (i = 0; i <= 9; i++) {
            var t = i / 9, u = 1 - t;
            var px = u * u * pathA[0] + 2 * u * t * pathB[0] + t * t * pathC[0];
            var pz = u * u * pathA[1] + 2 * u * t * pathB[1] + t * t * pathC[1];
            if (Math.hypot(x - px, z - pz) < 1.4) return true;
          }
          return false;
        }
      }, function (x, z, y) {
        var h = 2.8 + rng() * 2.2;
        var lean = (rng() - 0.5) * 0.5;
        var trunk = G.branchTree(rng, {
          root: [x, y - 0.12, z], dir: [lean * 0.2, 1, lean * 0.14],
          len: h * 0.62, rad: 0.14 + rng() * 0.05, depth: 0, maxSegments: 8
        });
        var boughs = G.branchTree(rng, {
          root: [x + lean * 0.28, y + h * 0.50, z + lean * 0.18],
          dir: [lean * 0.4, 1, lean * 0.20],
          len: h * 0.26, rad: 0.09 + rng() * 0.03,
          depth: 2, kids: 3, tilt: 0.46, lenDecay: 0.58, radDecay: 0.52,
          upBias: 0.32, droop: 0.01, maxSegments: 40
        });
        forest.push({
          x: x, z: z, y: y, h: h, lean: lean,
          trunk: trunk.segs, boughs: boughs.segs, tips: boughs.tips
        });
        return true;
      });
      return { shared: { forest: forest } };
    }

    return {
      id: 'limgrave', label: 'LIMGRAVE', sub: 'STORMVEIL MARCH',
      epigraph: 'rain keeps the castle\u2019s name alive.',
      sky: { top: '#060b10', horizon: '#2f4447', bottom: '#080f12' },
      fog: { color: '#43585c', scatterColor: '#7f9998', density: 0.0078, start: 15,
             height: { base: -1.4, density: 0.0052, falloff: 0.25, strength: 0.42 } },
      exposure: 1.10,
      grade: {
        whiteBalance: [0.97, 1.00, 1.05],
        shadowTint: [0.82, 0.94, 1.10],
        highlightTint: [1.05, 1.02, 0.96]
      },
      light: (function () { var v = [0.36, 0.62, -0.70], l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; })(),
      lightCol: '#dce6da',
      sunUv: [0.62, 0.58],
      sunDisc: 0.0,
      moon: { pos: [0.28, 0.73], size: 0.07, color: '#dbe6dd', i: 0.82 },
      ambient: '#3d4e4e',
      weather: { mossColor: '#374b3e', dustColor: '#75837d', dust: 0.08 },
      wetness: function (x, y, z) {
        var a = Math.hypot(x + 2.0, z - 5.6), b = Math.hypot(x - 2.6, z - 7.2), c = Math.hypot(x + 6.4, z + 1.2);
        if (a < 3.0 || b < 2.2 || c < 1.9) return 0.9;
        for (var i = 0; i <= 6; i++) {
          var t = i / 6, u = 1 - t;
          var px = u * u * pathA[0] + 2 * u * t * pathB[0] + t * t * pathC[0];
          var pz = u * u * pathA[1] + 2 * u * t * pathB[1] + t * t * pathC[1];
          if (Math.hypot(x - px, z - pz) < 1.5) return 0.55;
        }
        return 0.14;
      },
      camera: { yaw: 1.02, pitch: 0.17, dist: 32, target: [1.1, 4.8, 0] },
      bounds: { cx: 0, cz: 0, radius: 15.0, yMin: -4.3, yMax: 21.5 },
      coastRadius: function (th) { return 15.0 * edge(th); },
      ground: ground, terrainMat: terrainMat,
      anchors: { hero: [1.1, 4.8, 0], ground: [0, 0, 0],
                 castle: [5.6, castleGy + 4.6, -4.2],
                 gate: [8.2, castleGy + 0.9, -2.6] },
      zones: ['hero', 'terrain', 'architecture', 'dressing', 'atmosphere', 'background'],
      detail: { defaultWeight: 1.2, minDensity: 0.25 },
      prepare: prepare,
      macroStats: { primitives: 7, prepMs: 0 },
      shots: {
        hero: { yaw: 1.02, pitch: 0.17, dist: 40, target: [1.1, 4.4, 0], padding: 0.10, focus: 'hero', fit: false },
        wide: { yaw: 1.02, pitch: 0.15, dist: 48, target: [1.1, 5.0, 0], padding: 0.08, focus: 'hero', fit: false },
        detail: { yaw: 1.02, pitch: 0.10, dist: 21, target: [5.6, castleGy + 3.6, -4.2],
                  padding: 0.12, focus: 'castle', fit: false }
      },
      palette: ['#05090c', '#0a1216', '#101c20', '#17282b', '#203437', '#2b4444',
                '#385150', '#4a615a', '#5f7468', '#7b8a78', '#97a08a', '#b3b8a0',
                '#d2d4bd', '#eef0dc', '#2f3f4e', '#c98a4a'],
      mats: {
        GROUND: { color: '#829468', r: 0.220, a: 0.98, vary: 1, nJit: 0.18, moss: 0.22, wear: 0.15, roughness: 0.94, wetness: 0.42, solid: true, detail: 0.65 },
        CLIFF: { color: '#3f4d48', r: 0.210, a: 0.98, strata: 0.9, nJit: 0.21, erosion: 0.30, roughness: 0.88, wetness: 0.35, solid: true, detail: 0.85 },
        STONE: { color: '#b4b3a2', r: 0.200, a: 0.98, vary: 1, strata: 0.45, nJit: 0.13, wear: 0.35, moss: 0.18, roughness: 0.86, wetness: 0.25, solid: true, detail: 1.0 },
        STONE_DK: { color: '#565d56', r: 0.190, a: 0.98, strata: 0.65, nJit: 0.14, wear: 0.25, erosion: 0.25, roughness: 0.90, wetness: 0.30, solid: true, detail: 0.9 },
        WET_STONE: { color: '#7e8b86', r: 0.180, a: 0.98, strata: 0.35, nJit: 0.10, wear: 0.28, moss: 0.24, roughness: 0.42, wetness: 0.85, solid: true, detail: 0.9 },
        ROOF: { color: '#2f3b3e', r: 0.170, a: 0.97, roughness: 0.38, wetness: 0.80, solid: true },
        TRUNK: { color: '#4b4238', r: 0.125, a: 0.95, bark: 0.8, roughness: 0.92, wetness: 0.45, solid: true },
        PINE: { color: '#293b2d', r: 0.115, a: 0.93, nJit: 0.13, roughness: 0.90, wetness: 0.45 },
        PINE_HI: { color: '#3c5643', r: 0.108, a: 0.90, nJit: 0.10, roughness: 0.82, wetness: 0.55 },
        WATER: { color: '#93b6be', r: 0.115, a: 0.74, wetness: 1.0, roughness: 0.12, metalness: 0.5, solid: true, fx: 1 },
        RAIN: { color: '#bdd3da', r: 0.025, a: 0.32, roughness: 0.10, wetness: 1.0 },
        CLOTH: { color: '#822f37', r: 0.072, a: 0.93, roughness: 0.90, wetness: 0.55, doubleSided: true },
        WINDOW: { color: '#ffd693', r: 0.052, a: 0.62, glow: 2.1, roughness: 0.35 },
        MOON: { color: '#e8efe4', r: 1.9, a: 0.055, glow: 1.35, roughness: 0.40 },
        MIST: { color: '#8ea29f', r: 2.5, a: 0.032, noAO: true },
        MUD: { color: '#6a6152', r: 0.190, a: 0.98, vary: 1, nJit: 0.15, wetness: 0.72, roughness: 0.58, solid: true },
        WET_GRASS: { color: '#3f5a44', r: 0.055, a: 0.90, nJit: 0.08, wetness: 0.60, roughness: 0.80 },
        FAR: { color: '#3f5558', r: 0.96, a: 0.48, noAO: true },
        FAR_DEEP: { color: '#2a3c40', r: 1.28, a: 0.36, noAO: true },
        FAR_CLOUD: { color: '#6d8a8d', r: 3.4, a: 0.05, noAO: true }
      },
      emit: [
        { name: 'ground', weight: 24, shadow: true, fn: function (b, n, rng) {
            gen.heightfield(rng, n, 15.0, ground, b.push,
              { mat: 'GROUND', edge: edge, matFn: terrainMat });
          } },
        { name: 'skirt', weight: 6, fn: function (b, n, rng) {
            gen.skirt(rng, n, 15.0, ground, -3.9, b.push,
              { mat: 'CLIFF', edge: edge, matFn: cliffMat });
          } },
        { name: 'castle', weight: 28, fn: function (b, n, rng) {
            var bx = 5.6, bz = -4.2, gy = ground(bx, bz) - 0.4, yaw = -0.55;
            var keepBase = gy + 0.18;
            var ky = yaw + Math.PI * 0.5;
            var q = alloc([3.2, 0.5, 0.28, 0.42, 0.95, 1.2, 0.35, 0.7, 0.45, 0.3], n);
            var wins = [
              { u: -1.15, v: 2.35, w: 0.55, h: 0.95 },
              { u: 1.15, v: 2.35, w: 0.55, h: 0.95 },
              { u: -1.15, v: 3.85, w: 0.55, h: 1.05 },
              { u: 1.15, v: 3.85, w: 0.55, h: 1.05 },
              { u: -1.15, v: 5.35, w: 0.50, h: 0.85 },
              { u: 1.15, v: 5.35, w: 0.50, h: 0.85 }
            ];
            // One thick wall volume keeps every window a real hole, not a decal.
            G.ruinedWall(rng, q[0], [bx, keepBase, bz], 4.6, 6.2, 3.4, ky, b.push, {
              mat: 'STONE', damage: 0.34,
              openings: wins.map(function (win) {
                return { u: win.u, v: win.v, w: win.w, h: win.h, arch: true };
              }).concat([{ u: 0, v: 1.0, w: 1.0, h: 2.0, arch: true }])
            });
            var mt = castlePoint(1.95, 1.55);
            var st = castlePoint(-2.15, -1.75);
            var gh = castlePoint(2.55, 0);
            // asymmetric main tower and a broken, lower second tower
            gen.cylinder(rng, q[1], mt[0], keepBase, mt[1], 0.82, 0.70, 9.2, b.push, { mat: 'STONE' });
            gen.cone(rng, q[2], mt[0], keepBase + 9.2, mt[1], 0.95, 2.3, b.push, { mat: 'ROOF' });
            gen.cylinder(rng, q[3], st[0], keepBase, st[1], 0.72, 0.62, 6.2, b.push, { mat: 'STONE_DK' });
            // gatehouse with an arched passage and two small upper lights
            G.ruinedWall(rng, q[4], [gh[0], keepBase, gh[1]], 2.8, 3.8, 1.15, ky, b.push, {
              mat: 'STONE', damage: 0.16,
              openings: [
                { u: 0, v: 1.15, w: 1.15, h: 2.3, arch: true },
                { u: -0.86, v: 2.95, w: 0.30, h: 0.50, arch: true },
                { u: 0.86, v: 2.95, w: 0.30, h: 0.50, arch: true }
              ]
            });
            // curtain walls flank the gatehouse and break along the crag
            var wq = alloc([0.55, 0.45], q[5]);
            var wl = castlePoint(1.85, -3.0), wr = castlePoint(1.85, 3.0);
            G.ruinedWall(rng, wq[0], [wl[0], keepBase, wl[1]], 3.4, 3.4, 0.40, ky, b.push, {
              mat: 'STONE_DK', damage: 0.55,
              openings: [{ u: 0.55, v: 1.45, w: 0.40, h: 0.9, arch: true }]
            });
            G.ruinedWall(rng, wq[1], [wr[0], keepBase, wr[1]], 3.0, 4.0, 0.40, ky, b.push, {
              mat: 'STONE_DK', damage: 0.68,
              openings: [{ u: -0.35, v: 1.7, w: 0.40, h: 1.0, arch: true }]
            });
            // buttresses lean into the keep and break the box silhouette
            var bq = alloc([1, 1, 1, 1], q[6]);
            for (var bi = 0; bi < 4; bi++) {
              if (!bq[bi]) continue;
              var blz = -1.35 + bi * 0.9;
              var top = castlePoint(1.75, blz), foot = castlePoint(2.85, blz);
              gen.capsule(rng, bq[bi], foot[0], keepBase - 0.1, foot[1], top[0], keepBase + 4.5, top[1],
                0.24, 0.10, b.push, { mat: 'STONE_DK' });
            }
            // stepped crenellations around the keep roof
            var merlons = 16, mq = alloc(new Array(merlons).fill(1), q[7]);
            for (var mi = 0; mi < merlons; mi++) {
              if (!mq[mi]) continue;
              var side = mi % 4, step = Math.floor(mi / 4);
              var mlx, mlz;
              if (side === 0) { mlx = 1.52; mlz = -1.8 + step * 1.2; }
              else if (side === 1) { mlx = -1.52; mlz = -1.8 + step * 1.2; }
              else if (side === 2) { mlx = -1.2 + step * 0.8; mlz = 2.12; }
              else { mlx = -1.2 + step * 0.8; mlz = -2.12; }
              var mp = castlePoint(mlx, mlz);
              gen.box(rng, mq[mi], mp[0], keepBase + 6.2, mp[1],
                0.36, 0.52, 0.30, ky, b.push, { mat: 'STONE' });
            }
            // window glow sits inside the openings, never on the stone face
            var gwq = alloc([1, 1, 1, 1, 1, 1, 0.5, 0.5], q[8]);
            var winN = [Math.sin(ky), 0, Math.cos(ky)];
            var wi, wj;
            for (wi = 0; wi < wins.length; wi++) {
              var win = wins[wi];
              for (wj = 0; wj < gwq[wi]; wj++) {
                var lu = win.u + (rng() - 0.5) * win.w * 0.70;
                var lv = win.v + (rng() - 0.5) * win.h * 0.70;
                var wp = wallPoint(bx, bz, ky, lu, 0, 1.64 - rng() * 0.05);
                b.push(wp[0], keepBase + lv, wp[2], winN[0], 0, winN[2],
                  'WINDOW', 0.90, 0.85, 0, rng() * TAU);
              }
            }
            for (wi = 0; wi < 2; wi++) {
              for (wj = 0; wj < gwq[6 + wi]; wj++) {
                var gu = (wi ? -0.86 : 0.86) + (rng() - 0.5) * 0.18;
                var gv = 2.95 + (rng() - 0.5) * 0.30;
                var gp = wallPoint(gh[0], gh[1], ky, gu, 0, 0.53);
                b.push(gp[0], keepBase + gv, gp[2], winN[0], 0, winN[2],
                  'WINDOW', 0.80, 0.70, 0, rng() * TAU);
              }
            }
            // two rain-heavy banners on the keep front
            var clothQ = alloc([1, 1], q[9]);
            for (wi = 0; wi < 2; wi++) {
              if (!clothQ[wi]) continue;
              var bp = wallPoint(bx, bz, ky, wi ? 0.9 : -0.9, 0, 1.78);
              gen.cloth(rng, clothQ[wi], bp[0], keepBase + 5.75, bp[2], 0.75, 2.0, ky,
                b.push, { mat: 'CLOTH', anim: 8, phase: 'v' });
            }
          } },
        { name: 'outlands', weight: 5, fn: function (b, n, rng) {
            var ruins = [], i;
            for (i = 0; i < 5; i++) {
              var a = (i / 5) * TAU + 0.32 + (rng() - 0.5) * 0.20;
              var coast = 15.0 * edge(a) - 0.9;
              var r = 9.8 + Math.sqrt(rng()) * Math.max(1.0, coast - 9.8);
              r = Math.min(r, coast);
              var x = Math.cos(a) * r, z = Math.sin(a) * r;
              ruins.push({
                x: x, z: z, y: ground(x, z) - 0.1,
                w: 2.2 + rng() * 1.25, h: 3.0 + rng() * 1.7,
                yaw: -a + Math.PI * 0.5,
                weight: 2.0 + rng() * 0.5
              });
            }
            var weights = [];
            for (i = 0; i < ruins.length; i++) weights.push(ruins[i].weight);
            var q = alloc(weights, n);
            for (i = 0; i < ruins.length; i++) {
              var w = ruins[i];
              G.ruinedWall(rng, q[i], [w.x, w.y, w.z], w.w, w.h, 0.48, w.yaw, b.push, {
                mat: i % 2 ? 'STONE_DK' : 'STONE', damage: 0.68,
                openings: [{ u: 0, v: 1.25, w: w.w * 0.24, h: 1.0, arch: true }]
              });
            }
          } },
        { name: 'pines', weight: 14, fn: function (b, n, rng) {
            var forest = b.shared.forest || [];
            if (!forest.length) return;
            var weights = [], i, j;
            for (i = 0; i < forest.length; i++) {
              weights.push(forest[i].h * (1 + forest[i].tips.length / 6));
            }
            var fq = alloc(weights, n);
            for (i = 0; i < forest.length; i++) {
              var t = forest[i], treeQ = fq[i];
              if (!treeQ) continue;
              var sub = alloc([0.12, 0.22, 0.26, 0.40], treeQ);
              G.spendSegs(rng, sub[0], t.trunk, b.push, { mat: 'TRUNK' });
              G.spendSegs(rng, sub[1], t.boughs, b.push, { mat: 'TRUNK' });
              var tips = t.tips, tipWeights = [], tipCount = Math.floor(tips.length / 4);
              for (j = 0; j < tipCount; j++) {
                tipWeights.push(0.7 + tips[j * 4 + 3] * 1.6);
              }
              var tq = alloc(tipWeights, sub[2]);
              for (j = 0; j < tipCount; j++) {
                if (!tq[j]) continue;
                var ti = j * 4, r = 0.28 + rng() * 0.14;
                gen.ellipsoid(rng, tq[j], tips[ti], tips[ti + 1], tips[ti + 2],
                  r, r * 1.5, r, b.push,
                  { mat: j % 5 === 0 ? 'PINE_HI' : 'PINE', inflate: 0.92, jit: 0.35 });
              }
              // layered needle skirts along the trunk give the pine its cone
              var crownQ = alloc([1, 1, 1, 0.8], sub[3]);
              var tx = t.x + t.lean * 0.30, tz = t.z + t.lean * 0.20;
              for (j = 0; j < 4; j++) {
                if (!crownQ[j]) continue;
                var cy = t.y + t.h * (0.38 + j * 0.14);
                gen.cone(rng, crownQ[j], tx, cy, tz,
                  t.h * (0.24 - j * 0.040), t.h * (0.24 - j * 0.020),
                  b.push, { mat: j === 3 ? 'PINE_HI' : 'PINE' });
              }
            }
          } },
        { name: 'stones', weight: 9, fn: function (b, n, rng) {
            var k = 28, q = alloc(new Array(k).fill(1), n);
            for (var i = 0; i < k; i++) {
              var a = rng() * TAU, coast = 15.0 * edge(a) - 0.75;
              var r = 3 + Math.sqrt(rng()) * Math.max(1.0, coast - 3);
              var x = Math.cos(a) * r, z = Math.sin(a) * r;
              var gy = ground(x, z);
              if (i % 2 === 0) {
                var rr = 0.45 + rng() * 0.40;
                gen.ellipsoid(rng, q[i], x, gy + rr * 0.32, z, rr * 1.2, rr * 0.7, rr,
                  b.push, { mat: 'STONE_DK', inflate: 0.94, jit: 0.25 });
              } else {
                var hh = 1.0 + rng() * 2.1;
                gen.box(rng, q[i], x, gy + hh * 0.4, z, 0.46 + rng() * 0.3, hh, 0.36 + rng() * 0.24,
                  rng() * TAU, b.push, { mat: 'STONE_DK' });
              }
            }
          } },
        { name: 'arch', weight: 4, fn: function (b, n, rng) {
            var x = -3.6, z = 3.4, gy = ground(x, z);
            var q = alloc([2.4, 1, 1], n);
            gen.arc(rng, q[0], x, gy, z, 1.5, 0.22, 0.15, Math.PI - 0.15, b.push, { mat: 'STONE' });
            gen.box(rng, q[1], x - 1.5, gy + 0.55, z, 0.52, 1.3, 0.46, 0.2, b.push, { mat: 'STONE' });
            gen.box(rng, q[2], x + 1.5, gy + 0.55, z, 0.52, 1.3, 0.46, -0.1, b.push, { mat: 'STONE' });
          } },
        { name: 'water', weight: 5, fn: function (b, n, rng) {
            gen.disc(rng, Math.round(n * 0.5), -2.0, ground(-2, 5.6) + 0.06, 5.6, 2.2, b.push, { mat: 'WATER' });
            gen.disc(rng, Math.round(n * 0.3), 2.6, ground(2.6, 7.2) + 0.06, 7.2, 1.4, b.push, { mat: 'WATER' });
            gen.disc(rng, n - Math.round(n * 0.5) - Math.round(n * 0.3), -6.4, ground(-6.4, -1.2) + 0.05, -1.2, 1.1, b.push, { mat: 'WATER' });
          } },
        { name: 'wetland', weight: 3, fn: function (b, n, rng) {
            var q = alloc([0.45, 0.35, 0.20], n), i, j;
            // mud rims around each pool plus the churned path up to the gate
            var patches = [];
            for (i = 0; i < poolCenters.length; i++) {
              var pc = poolCenters[i];
              for (j = 0; j < 9; j++) {
                var a = rng() * TAU, rr = pc[2] * (1.02 + rng() * 0.35);
                patches.push([pc[0] + Math.cos(a) * rr, pc[1] + Math.sin(a) * rr,
                  0.28 + rng() * 0.45]);
              }
            }
            for (j = 0; j <= 10; j++) {
              var t = j / 10, u = 1 - t;
              var px = u * u * pathA[0] + 2 * u * t * pathB[0] + t * t * pathC[0];
              var pz = u * u * pathA[1] + 2 * u * t * pathB[1] + t * t * pathC[1];
              patches.push([px + (rng() - 0.5) * 0.5, pz + (rng() - 0.5) * 0.5,
                0.45 + rng() * 0.5]);
            }
            var pq = alloc(patches.map(function (p) { return p[2]; }), q[0]);
            for (i = 0; i < patches.length; i++) {
              if (!pq[i]) continue;
              var p = patches[i];
              gen.ellipsoid(rng, pq[i], p[0], ground(p[0], p[1]) + 0.04, p[1],
                p[2], 0.035, p[2] * 0.75, b.push, { mat: 'MUD', inflate: 0.98, jit: 0.15 });
            }
            // wet grass blades crowd the shoreline
            var blades = 56, gq = alloc(new Array(blades).fill(1), q[1]);
            for (i = 0; i < blades; i++) {
              if (!gq[i]) continue;
              var pool = poolCenters[i % poolCenters.length];
              var ang = rng() * TAU, rad = pool[2] * (0.95 + rng() * 0.5);
              var gx = pool[0] + Math.cos(ang) * rad, gz = pool[1] + Math.sin(ang) * rad;
              var gy0 = ground(gx, gz), gh = 0.22 + rng() * 0.35;
              var lean = 0.08 + rng() * 0.12;
              gen.capsule(rng, gq[i], gx, gy0, gz,
                gx + Math.cos(ang) * lean, gy0 + gh, gz + Math.sin(ang) * lean,
                0.035, 0.012, b.push, { mat: 'WET_GRASS' });
            }
            // rain-polished pebbles and washed gravel
            var pebbles = 44, sq = alloc(new Array(pebbles).fill(1), q[2]);
            for (i = 0; i < pebbles; i++) {
              if (!sq[i]) continue;
              var pc2 = poolCenters[i % poolCenters.length];
              var aa = rng() * TAU, rr2 = pc2[2] * (1.0 + rng() * 0.45);
              var sx = pc2[0] + Math.cos(aa) * rr2, sz = pc2[1] + Math.sin(aa) * rr2;
              var sr = 0.10 + rng() * 0.18;
              gen.ellipsoid(rng, sq[i], sx, ground(sx, sz) + sr * 0.3, sz,
                sr * 1.3, sr * 0.65, sr, b.push,
                { mat: 'WET_STONE', inflate: 0.94, jit: 0.30 });
            }
          } },
        { name: 'washed', weight: 2, fn: function (b, n, rng) {
            var q = alloc([0.72, 0.28], n), i;
            var rocks = [];
            G.scatter(rng, 42, { cx: 0, cz: 0, radius: 13.4 }, {
              hfn: ground, slopeMin: 0.12, slopeMax: 0.75, density: 0.50,
              exclude: function (x, z) {
                if (Math.hypot(x - 5.6, z + 4.2) < 4.4) return true;
                if (Math.hypot(x - 3.6, z - 3.4) < 2.2) return true;
                for (var pi = 0; pi < poolCenters.length; pi++) {
                  if (Math.hypot(x - poolCenters[pi][0], z - poolCenters[pi][1]) <
                      poolCenters[pi][2] + 0.5) return true;
                }
                return false;
              }
            }, function (x, z, y) {
              rocks.push({ x: x, z: z, y: y, w: 0.35 + rng() * 0.75 });
              return true;
            });
            var rq = alloc(rocks.map(function (r) { return r.w; }), q[0]);
            for (i = 0; i < rocks.length; i++) {
              if (!rq[i]) continue;
              var r = rocks[i];
              gen.ellipsoid(rng, rq[i], r.x, r.y + 0.03, r.z,
                r.w * 0.8, 0.055 + r.w * 0.03, r.w * 0.30, b.push,
                { mat: i % 3 ? 'STONE_DK' : 'WET_STONE', inflate: 0.96, jit: 0.30 });
            }
            var grains = [];
            G.scatter(rng, 50, { cx: 0, cz: 0, radius: 13.2 }, {
              hfn: ground, slopeMin: 0.20, slopeMax: 0.80, density: 0.35
            }, function (x, z, y) {
              grains.push([x, z, y]);
              return true;
            });
            var gq = alloc(new Array(grains.length).fill(1), q[1]);
            for (i = 0; i < grains.length; i++) {
              if (!gq[i]) continue;
              var gp = grains[i], gr = 0.08 + rng() * 0.12;
              gen.ellipsoid(rng, gq[i], gp[0], gp[2] + rng() * 0.05, gp[1],
                gr * 1.5, 0.035, gr, b.push,
                { mat: 'WET_STONE', inflate: 0.96, jit: 0.35 });
            }
          } },
        { name: 'grass', weight: 6, fn: function (b, n, rng) {
            var tufts = [], i;
            G.scatter(rng, Math.max(8, Math.round(n / 14)), { cx: 0, cz: 0, radius: 13.0 }, {
              hfn: ground, slopeMin: 0.0, slopeMax: 0.42, density: 0.85
            }, function (x, z, y) { tufts.push([x, z, y]); return true; });
            if (!tufts.length) tufts.push([0, 0, ground(0, 0)]);
            /* Exact production: alloc distributes whole blades (per=3), the
               n%3 remainder becomes a partial blade in the first tuft. */
            var per = 3, tq = alloc(new Array(tufts.length).fill(1), Math.floor(n / per)), sumB = 0;
            for (i = 0; i < tq.length; i++) sumB += tq[i];
            var extra = n - per * sumB;
            for (i = 0; i < tufts.length; i++) {
              var q = tq[i];
              for (var j = 0; j < q; j++) {
                var a = rng() * TAU, lean = 0.05 + rng() * 0.16, hgt = 0.20 + rng() * 0.34;
                var bx = tufts[i][0] + Math.cos(a) * 0.10 * rng(), bz = tufts[i][1] + Math.sin(a) * 0.10 * rng();
                var by = tufts[i][2];
                /* 一根草 = 3 个 splat（根/中/尖），phase = 振幅权重 */
                for (var s = 0; s < per; s++) {
                  var w = s / 2;
                  b.push(bx + Math.cos(a) * lean * w, by + hgt * w, bz + Math.sin(a) * lean * w,
                    Math.cos(a) * 0.3, 0.95, Math.sin(a) * 0.3, 'WET_GRASS', 1.0 - w * 0.35, 0.95 - w * 0.25, 7, w);
                }
              }
            }
            if (extra > 0) {
              var a0 = rng() * TAU, lean0 = 0.05 + rng() * 0.16, hgt0 = 0.20 + rng() * 0.34;
              var bx0 = tufts[0][0] + Math.cos(a0) * 0.10 * rng(), bz0 = tufts[0][1] + Math.sin(a0) * 0.10 * rng();
              var by0 = tufts[0][2];
              for (var se = 0; se < extra; se++) {
                var w0 = se / 2;
                b.push(bx0 + Math.cos(a0) * lean0 * w0, by0 + hgt0 * w0, bz0 + Math.sin(a0) * lean0 * w0,
                  Math.cos(a0) * 0.3, 0.95, Math.sin(a0) * 0.3, 'WET_GRASS', 1.0 - w0 * 0.35, 0.95 - w0 * 0.25, 7, w0);
              }
            }
          } },
        { name: 'far', weight: 6, fn: function (b, n, rng) {
            if (flags.far === false) return;
            var q = alloc([0.34, 0.26, 0.22, 0.18], n);
            gen.farRidge(rng, q[0], 44, -12, 20, 12, 219, b.push, { mat: 'FAR' });
            gen.farRidge(rng, q[1], 56, -13, 25, 16, 331, b.push, { mat: 'FAR' });
            gen.farRidge(rng, q[2], 74, -16, 32, 20, 409, b.push, { mat: 'FAR_DEEP' });
            gen.farRidge(rng, q[3], 96, -19, 42, 26, 517, b.push, { mat: 'FAR_DEEP' });
          } },
        { name: 'cloudsea', weight: 3, fn: function (b, n, rng) {
            if (flags.far === false) return;
            for (var i = 0; i < n; i++) {
              var a = rng() * TAU, r = 26 + Math.pow(rng(), 0.7) * 70;
              var y = -7.5 + (rng() - 0.5) * 2.6 + 1.8 * C.noise2(Math.cos(a) * 2.1, Math.sin(a) * 2.1, 613);
              b.push(Math.cos(a) * r, y, Math.sin(a) * r, 0, 1, 0, 'FAR_CLOUD', 1, 1);
            }
          } },
        { name: 'rain', weight: 7, fn: function (b, n, rng) {
            var q = alloc([0.66, 0.24, 0.10], n), i;
            var nx = 0.216, ny = 0.973, nz = 0.058;
            // near curtain: fully opaque, slanted along the shared wind vector
            for (i = 0; i < q[0]; i++) {
              var a = rng() * TAU, r = Math.sqrt(rng()) * 8.2, y = rng() * 15;
              b.push(Math.cos(a) * r + y * 0.16, y, Math.sin(a) * r,
                nx, ny, nz, 'RAIN', 1, 1, 2, rng() * TAU);
            }
            // far curtain: thinner and much fainter so it does not sheet the frame
            for (i = 0; i < q[1]; i++) {
              var fa = rng() * TAU, fr = 8.6 + Math.sqrt(rng()) * 4.6, fy = rng() * 17;
              b.push(Math.cos(fa) * fr + fy * 0.16, fy, Math.sin(fa) * fr,
                nx, ny, nz, 'RAIN', 0.80, 0.50, 2, rng() * TAU);
            }
            for (i = 0; i < q[2]; i++) {
              var ma = rng() * TAU, mr = 2.5 + rng() * 9.0;
              var mx = Math.cos(ma) * mr, mz = Math.sin(ma) * mr;
              b.push(mx, ground(mx, mz) + 0.7 + rng() * 2.2, mz,
                0, 1, 0, 'MIST', 1, 1, 5, rng() * TAU);
            }
          } }
      ],
      macro: function (x, y, z) {
        var d = y - ground(x, z);
        var base = castleGy - 0.22;
        var dx = x - 5.6, dz = z + 4.2;
        var lx = dx * castleCa - dz * castleSa;
        var lz = dx * castleSa + dz * castleCa;

        function boxD(cx, cy, cz, hx, hy, hz) {
          var ax = Math.abs(lx - cx) - hx;
          var ay = Math.abs(y - cy) - hy;
          var az = Math.abs(lz - cz) - hz;
          return Math.hypot(Math.max(ax, 0), Math.max(ay, 0), Math.max(az, 0)) +
            Math.min(Math.max(ax, Math.max(ay, az)), 0);
        }
        function capD(cx, cy, cz, hh, r) {
          return Math.hypot(lx - cx, Math.max(0, Math.abs(y - cy) - hh), lz - cz) - r;
        }

        var db = boxD(0, base + 3.1, 0, 1.7, 3.1, 2.3);
        if (db < d) d = db;
        db = capD(1.95, base + 5.7, 1.55, 4.6, 0.86);
        if (db < d) d = db;
        db = capD(-2.15, base + 3.1, -1.75, 3.1, 0.74);
        if (db < d) d = db;
        db = boxD(2.55, base + 1.9, 0, 0.58, 1.9, 1.4);
        if (db < d) d = db;
        db = boxD(1.85, base + 1.7, -3.0, 0.20, 1.7, 1.7);
        if (db < d) d = db;
        db = boxD(1.85, base + 2.0, 3.0, 0.20, 2.0, 1.5);
        if (db < d) d = db;
        return d;
      }
    };
  })();

  /* =====================================================================
     REALM III — CAELID
     ===================================================================== */
  var caelid = (function () {
    var ground = function (x, z) {
      var wx = x + 1.0 * C.fbm2(x * 0.07 - 2.1, z * 0.07 + 4.4, 181, 3);
      var wz = z + 1.0 * C.fbm2(x * 0.07 + 5.8, z * 0.07 - 3.1, 223, 3);
      var h = 0.78 * C.fbm2(wx * 0.13 + 5.3, wz * 0.13 - 2.2, 213, 4);
      h += 0.42 * C.ridged2(wx * 0.26, wz * 0.26, 8, 3) - 0.20;

      // cracked runnels, stepped mesa shelves, and a shallow rot basin
      var crack = 1 - Math.abs(C.snoise2(wx * 0.37 + 1.2, wz * 0.29 - 4.6, 307));
      h -= 0.24 * Math.pow(C.clamp(crack, 0, 1), 10);
      var r2 = x * x + z * z;
      h -= 0.62 * Math.exp(-r2 / 18);
      var mesaNorm = C.clamp((h + 1.1) / 3.4, 0, 1);
      h = C.lerp(h, C.terrace(mesaNorm, 5, 0.26) * 3.4 - 1.1, 0.24);
      h += 0.04 * C.snoise2(wx * 1.6, wz * 1.6, 53);
      return h;
    };

    var terrainMat = function (x, y, z, nx, ny, nz) {
      var le = 0.45;
      var gxl = (ground(x + le, z) - ground(x - le, z)) / (2 * le);
      var gzl = (ground(x, z + le) - ground(x, z - le)) / (2 * le);
      var nyL = 1 / Math.hypot(gxl, 1, gzl);
      var s = 1 - nyL;
      var grain = C.noise2(x * 0.3 + 3.8, z * 0.3 - 1.4, 331);
      var ash = C.noise2(x * 0.21 - 2.6, z * 0.21 + 7.1, 127);
      if (grain > 0.92) return 'BONE';
      if (grain > 0.72) return 'PALE';
      if (ash > 0.64) return 'SOIL';
      if (grain < 0.07) return 'CHAR';
      if (grain < 0.20) return 'RUST';
      return ladder(s, [{ k: 'CRUST' }, { th: 0.31, k: 'CLIFF' }, { th: 0.50, k: 'RUST' }], 0.04);
    };

    var cliffMat = function (y, th, t) {
      var band = 0.5 + 0.5 * Math.sin(y * 3.1 + th * 2.3);
      if (band > 0.74) return 'RUST';
      return 'CLIFF';
    };

    var edge = function (th) {
      var c = Math.cos(th), sn = Math.sin(th);
      return 0.94 + 0.035 * C.noise2(c * 3.1 + 2, sn * 3.1 + 6, 55)
                  + 0.025 * C.noise2(c * 7.4 + 8, sn * 7.4 + 3, 24);
    };
    var heroTreeGy = ground(-3.4, 2.2);
    var ruinGy = ground(4.8, -3.6);
    var monoX = Math.cos(1.2) * 6.8, monoZ = Math.sin(1.2) * 6.8;
    var monoGy = ground(monoX, monoZ);
    var poolX = 1.2, poolZ = 0.4;

    function prepare(B) {
      var rng = B.structRng('caelid-deadwood');
      var i;
      var hero = G.branchTree(rng, {
        root: [-3.4, heroTreeGy, 2.2], dir: [0.12, 0.99, -0.05],
        len: 3.4, rad: 0.62, depth: 3, kids: 2, tilt: 0.56,
        lenDecay: 0.66, radDecay: 0.60, upBias: 0.10, maxSegments: 80
      });
      var rootSegs = [];
      for (i = 0; i < 6; i++) {
        var a = (i / 6) * TAU + 0.3;
        var root = G.branchTree(rng, {
          root: [-3.4, heroTreeGy + 0.75, 2.2],
          dir: [Math.cos(a), -0.42, Math.sin(a)],
          len: 1.5 + rng() * 1.0, rad: 0.30, depth: 0,
          maxSegments: 2
        });
        rootSegs = rootSegs.concat(root.segs);
      }

      var dead = [];
      G.scatter(rng, 14, { cx: 0, cz: 0, radius: 13.2 }, {
        hfn: ground,
        slopeMin: 0.02,
        slopeMax: 0.90,
        density: 0.85,
        exclude: function (x, z) {
          if (Math.hypot(x + 3.4, z - 2.2) < 3.0) return true;
          if (Math.hypot(x - poolX, z - poolZ) < 4.4) return true;
          if (Math.hypot(x - 4.8, z + 3.6) < 3.4) return true;
          if (Math.hypot(x - 1.2, z - 5.2) < 2.2) return true;
          if (Math.hypot(x - monoX, z - monoZ) < 1.4) return true;
          return false;
        }
      }, function (x, z, y) {
        var h = 2.6 + rng() * 2.6;
        var lx = (rng() - 0.5) * 0.35, lz = (rng() - 0.5) * 0.35;
        var l = 1 / Math.hypot(lx, 1, lz);
        var tree = G.branchTree(rng, {
          root: [x, y - 0.15, z], dir: [lx * l, l, lz * l],
          len: h * 0.52, rad: 0.26 + rng() * 0.12, depth: 2, kids: 2, tilt: 0.72,
          lenDecay: 0.62, radDecay: 0.58, upBias: 0.08, maxSegments: 40
        });
        dead.push({ x: x, z: z, y: y, h: h, segs: tree.segs });
        return true;
      });

      var rotSeeds = [];
      for (i = 0; i < 12; i++) {
        var a2 = rng() * TAU, r2 = 2.2 + rng() * 1.5;
        rotSeeds.push({ x: poolX + Math.cos(a2) * r2, z: poolZ + Math.sin(a2) * r2,
          s: 0.8 + rng() * 0.6, host: 0 });
      }
      for (i = 0; i < 4; i++) {
        var a3 = rng() * TAU, r3 = 1.1 + rng() * 1.0;
        rotSeeds.push({ x: -3.4 + Math.cos(a3) * r3, z: 2.2 + Math.sin(a3) * r3,
          s: 0.9 + rng() * 0.7, host: 1 });
      }
      for (i = 0; i < 3; i++) {
        var a4 = rng() * TAU, r4 = 1.8 + rng() * 1.2;
        rotSeeds.push({ x: 4.8 + Math.cos(a4) * r4, z: -3.6 + Math.sin(a4) * r4,
          s: 0.7 + rng() * 0.5, host: 2 });
      }
      for (i = 0; i < dead.length; i += 2) {
        rotSeeds.push({ x: dead[i].x + (rng() - 0.5) * 1.6,
          z: dead[i].z + (rng() - 0.5) * 1.6,
          s: 0.55 + rng() * 0.55, host: 3 });
      }

      return { shared: { heroTree: { segs: hero.segs.concat(rootSegs) },
        deadForest: dead, rotSeeds: rotSeeds } };
    }

    return {
      id: 'caelid', label: 'CAELID', sub: 'THE SCARLET WASTE',
      epigraph: 'nothing here was burned. it was infected.',
      sky: { top: '#0d0405', horizon: '#3a1c19', bottom: '#0e0506' },
      fog: { color: '#3a211d', scatterColor: '#5c2a1f', density: 0.0038, start: 17,
             height: { base: -1.6, density: 0.0030, falloff: 0.25, strength: 0.20 } },
      exposure: 0.94,
      grade: {
        whiteBalance: [1.04, 0.98, 0.94],
        shadowTint: [0.94, 0.82, 0.90],
        highlightTint: [1.09, 0.97, 0.84]
      },
      light: (function () { var v = [0.52, 0.66, 0.54], l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; })(),
      lightCol: '#ffd9bd',
      sunUv: [0.80, 0.60],
      sunDisc: 0.05,
      ambient: '#4e4340',
      weather: { mossColor: '#3a2a28', dustColor: '#6f5a4a', dust: 0.06 },
      wetness: function (x, y, z) {
        var d = Math.hypot(x - poolX, z - poolZ);
        if (d < 3.4) return 0.95;
        if (d < 4.6) return 0.55;
        return 0.08;
      },
      camera: { yaw: 0.92, pitch: 0.20, dist: 30, target: [0.4, 4.2, 0] },
      bounds: { cx: 0, cz: 0, radius: 14.5, yMin: -3.9, yMax: 19.5 },
      coastRadius: function (th) { return 14.5 * edge(th); },
      ground: ground, terrainMat: terrainMat,
      anchors: { hero: [0.4, 4.2, 0], ground: [0, 0, 0],
                 ruin: [4.8, 2.4, -3.6],
                 tree: [-3.4, heroTreeGy + 4.2, 2.2] },
      zones: ['hero', 'terrain', 'architecture', 'dressing', 'atmosphere', 'background'],
      detail: { defaultWeight: 1.2, minDensity: 0.25 },
      prepare: prepare,
      macroStats: { primitives: 8, prepMs: 0 },
      shots: {
        hero: { yaw: 0.92, pitch: 0.20, dist: 38, target: [0.4, 3.8, 0], padding: 0.10, focus: 'hero', fit: false },
        wide: { yaw: 0.92, pitch: 0.18, dist: 46, target: [0.4, 4.4, 0], padding: 0.08, focus: 'hero', fit: false },
        detail: { yaw: -0.90, pitch: 0.10, dist: 20, target: [-3.4, heroTreeGy + 3.6, 2.2],
                  padding: 0.12, focus: 'tree', fit: false }
      },
      palette: ['#0b0506', '#150708', '#210a0b', '#2f0f0e', '#42150f', '#571d12',
                '#6d2817', '#86361d', '#a44724', '#bf5a2c', '#d97a3a', '#e8a15a',
                '#cbb493', '#efe0c4', '#5a1a14', '#8e2a1c'],
      mats: {
        CRUST: { color: '#6b3f32', r: 0.220, a: 0.98, vary: 1, strata: 0.45, nJit: 0.18, erosion: 0.35, wear: 0.20, roughness: 0.94, wetness: 0.12, solid: true, detail: 0.7 },
        CLIFF: { color: '#3a241f', r: 0.210, a: 0.98, strata: 0.9, nJit: 0.20, erosion: 0.30, roughness: 0.90, wetness: 0.14, solid: true, detail: 0.85 },
        ROT_BARK: { color: '#2d231f', r: 0.135, a: 0.96, bark: 0.85, nJit: 0.39, erosion: 0.50, moss: 0.05, roughness: 0.90, wetness: 0.25, solid: true },
        ASH: { color: '#6d6258', r: 0.078, a: 0.45, roughness: 0.90, wetness: 0.0 },
        BONE: { color: '#8f8069', r: 0.130, a: 0.95, nJit: 0.10, wear: 0.35, roughness: 0.82, wetness: 0.15, solid: true },
        SCARLET: { color: '#c84229', r: 0.125, a: 0.76, glow: 0.90, roughness: 0.68, wetness: 0.35 },
        SCARLET_HI: { color: '#e06a3d', r: 0.090, a: 0.82, glow: 1.15, roughness: 0.58, wetness: 0.30 },
        EMBER: { color: '#e67d3d', r: 0.048, a: 0.66, glow: 1.50, roughness: 0.30, wetness: 0.0 },
        RUST: { color: '#684434', r: 0.170, a: 0.96, strata: 0.6, nJit: 0.13, erosion: 0.45, wear: 0.20, roughness: 0.88, wetness: 0.18, solid: true, detail: 0.8 },
        STONE: { color: '#7b6f5e', r: 0.190, a: 0.98, vary: 1, strata: 0.45, nJit: 0.13, erosion: 0.30, wear: 0.30, roughness: 0.86, wetness: 0.12, solid: true, detail: 1.0 },
        GLOW: { color: '#ffb070', r: 0.05, a: 0.65, glow: 1.60, roughness: 0.35 },
        SOIL: { color: '#7a4c3c', r: 0.200, a: 0.97, vary: 1, nJit: 0.24, roughness: 0.96, wetness: 0.10, solid: true },
        PALE: { color: '#a38a6e', r: 0.200, a: 0.97, vary: 1, nJit: 0.14, roughness: 0.92, wetness: 0.08, solid: true },
        ROT: { color: '#7a251d', r: 0.135, a: 0.70, roughness: 0.42, wetness: 0.92 },
        CHAR: { color: '#1b1210', r: 0.146, a: 0.97, vary: 1, nJit: 0.22, roughness: 0.97, wetness: 0.04, solid: true },
        GRASS: { color: '#5b4a36', r: 0.055, a: 0.90, roughness: 0.80 },
        HAZE: { color: '#6e2a20', r: 2.0, a: 0.022, noAO: true },
        FAR: { color: '#5c2a24', r: 0.96, a: 0.48, noAO: true },
        FAR_DEEP: { color: '#3f1a18', r: 1.28, a: 0.36, noAO: true },
        FAR_CLOUD: { color: '#7a463c', r: 3.4, a: 0.05, noAO: true }
      },
      emit: [
        { name: 'ground', weight: 23, shadow: true, fn: function (b, n, rng) {
            gen.heightfield(rng, n, 14.5, ground, b.push,
              { mat: 'CRUST', edge: edge, matFn: terrainMat });
          } },
        { name: 'skirt', weight: 5, fn: function (b, n, rng) {
            gen.skirt(rng, n, 14.5, ground, -3.7, b.push,
              { mat: 'CLIFF', edge: edge, matFn: cliffMat });
          } },
        { name: 'heroTree', weight: 14, fn: function (b, n, rng) {
            var tree = b.shared.heroTree;
            if (!tree || !tree.segs.length) return;
            G.spendSegs(rng, n, tree.segs, b.push, { mat: 'ROT_BARK' });
          } },
        { name: 'ribs', weight: 4, fn: function (b, n, rng) {
            var cx = 1.2, cz = 5.2, gy = ground(cx, cz);
            var ribs = 7, sizes = new Array(ribs).fill(1);
            sizes.push(0.6);
            var q = alloc(sizes, n);
            for (var i = 0; i < ribs; i++) {
              var z = cz + (i - ribs * 0.5) * 0.84;
              var lean = 0.35 + rng() * 0.35;
              var top = gy + 1.7 + 0.42 * Math.sin(i * 1.5);
              var mat = i % 3 === 0 ? 'BONE' : 'PALE';
              gen.capsule(rng, Math.round(q[i] * 0.34), cx, gy - 0.15, z, cx + 1.4, top, z, 0.18, 0.10, b.push, { mat: mat });
              gen.capsule(rng, Math.round(q[i] * 0.34), cx + 2.8, gy - 0.15, z, cx + 1.4, top, z, 0.18, 0.10, b.push, { mat: mat });
              gen.capsule(rng, q[i] - Math.round(q[i] * 0.68), cx + 1.4, top, z, cx + 1.4 + lean * 0.3, top + 0.38, z, 0.09, 0.04, b.push, { mat: mat });
            }
            gen.capsule(rng, q[ribs], cx - 0.4, gy + 0.7, cz - 2.8, cx - 0.1, gy + 0.35, cz + 3.2, 0.20, 0.07, b.push, { mat: 'PALE' });
          } },
        { name: 'deadTrees', weight: 10, fn: function (b, n, rng) {
            var forest = b.shared.deadForest || [];
            if (!forest.length) return;
            var weights = [], i;
            for (i = 0; i < forest.length; i++) weights.push(forest[i].h);
            var fq = alloc(weights, n);
            for (i = 0; i < forest.length; i++) {
              if (!fq[i]) continue;
              G.spendSegs(rng, fq[i], forest[i].segs, b.push, { mat: 'ROT_BARK' });
            }
          } },
        { name: 'monoliths', weight: 9, fn: function (b, n, rng) {
            var k = 10, fq = alloc(new Array(k).fill(1), n), i;
            for (i = 0; i < k; i++) {
              var a = rng() * TAU, coast = 14.5 * edge(a) - 0.75;
              var r = 2.8 + Math.sqrt(rng()) * Math.max(1.0, coast - 2.8);
              var x = Math.cos(a) * r, z = Math.sin(a) * r, gy = ground(x, z);
              var hh = 2.2 + rng() * 2.5;
              var leanX = (rng() - 0.5) * 0.9, leanZ = (rng() - 0.5) * 0.9;
              var q = alloc([0.78, 0.14, 0.08], fq[i]);
              if (q[0]) {
                gen.capsule(rng, q[0], x, gy - 0.4, z,
                  x + leanX, gy + hh, z + leanZ,
                  0.42 + rng() * 0.16, 0.14 + rng() * 0.10,
                  b.push, { mat: i % 3 === 0 ? 'RUST' : 'STONE' });
              }
              if (q[1]) {
                gen.ellipsoid(rng, q[1], x - leanX * 0.5, gy + 0.35, z - leanZ * 0.5,
                  0.45 + rng() * 0.2, 0.18, 0.30 + rng() * 0.15,
                  b.push, { mat: 'STONE', inflate: 0.95 });
              }
              for (var g = 0; g < q[2]; g++) {
                b.push(x + (rng() - 0.5) * 0.5, gy + 0.5 + rng() * (hh - 0.9),
                  z + (rng() - 0.5) * 0.4, (rng() - 0.5) * 0.3, 0.2, 1, 'GLOW');
              }
            }
          } },
        { name: 'ruin', weight: 8, fn: function (b, n, rng) {
            var x = 4.8, z = -3.6, gy = ground(x, z), yaw = 0.42;
            var q = alloc([0.46, 0.30, 0.24], n);
            if (q[0]) {
              G.ruinedWall(rng, q[0], [x, gy - 0.12, z], 4.8, 4.6, 0.50, yaw, b.push, {
                mat: 'STONE', damage: 0.58,
                openings: [
                  { u: -1.20, v: 1.25, w: 1.10, h: 2.5, arch: true },
                  { u: 1.25, v: 1.05, w: 0.90, h: 2.1, arch: true }
                ]
              });
            }
            if (q[1]) {
              G.ruinedWall(rng, q[1], [x - 2.0, gy - 0.12, z + 2.0], 3.2, 2.9, 0.45,
                yaw + 1.05, b.push, {
                  mat: 'RUST', damage: 0.82,
                  openings: [{ u: 0, v: 1.0, w: 0.8, h: 1.6, arch: true }]
                });
            }
            var chunks = 30, cq = alloc(new Array(chunks).fill(1), q[2]);
            for (var i = 0; i < chunks; i++) {
              if (!cq[i]) continue;
              var a = rng() * TAU, r = rng() * 2.6;
              var px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
              gen.ellipsoid(rng, cq[i], px, ground(px, pz) + 0.1, pz,
                0.16 + rng() * 0.2, 0.1 + rng() * 0.12, 0.16 + rng() * 0.2,
                b.push, { mat: i % 6 === 0 ? 'BONE' : (i % 2 ? 'RUST' : 'STONE'), inflate: 0.95 });
            }
          } },
        { name: 'outerRuins', weight: 5, fn: function (b, n, rng) {
            var parts = [], i;
            for (i = 0; i < 5; i++) {
              var a = (i / 5) * TAU + 0.47 + (rng() - 0.5) * 0.28;
              var coast = 14.5 * edge(a) - 0.9;
              var r = 8.8 + Math.sqrt(rng()) * Math.max(1.0, coast - 8.8);
              r = Math.min(r, coast);
              var x = Math.cos(a) * r, z = Math.sin(a) * r;
              parts.push({
                x: x, z: z, y: ground(x, z) - 0.15,
                w: 2.4 + rng() * 1.4, h: 2.2 + rng() * 2.2,
                yaw: -a + Math.PI * 0.5,
                weight: 1.5 + rng() * 0.7
              });
            }
            var weights = [];
            for (i = 0; i < parts.length; i++) weights.push(parts[i].weight);
            var q = alloc(weights, n);
            for (i = 0; i < parts.length; i++) {
              var p = parts[i];
              G.ruinedWall(rng, q[i], [p.x, p.y, p.z], p.w, p.h, 0.42, p.yaw, b.push, {
                mat: i % 2 ? 'STONE' : 'RUST', damage: 0.78,
                openings: [{ u: 0, v: 0.95, w: p.w * 0.22, h: 0.8, arch: true }]
              });
            }
          } },
        { name: 'rot', weight: 6, fn: function (b, n, rng) {
            var seeds = b.shared.rotSeeds || [];
            var q = alloc([0.28, 0.54, 0.18], n), i, k;
            if (q[0]) {
              gen.disc(rng, q[0], poolX, ground(poolX, poolZ) + 0.08, poolZ, 3.4,
                b.push, { mat: 'ROT' });
            }
            var weights = [];
            for (i = 0; i < seeds.length; i++) weights.push(seeds[i].s);
            var cq = alloc(weights, q[1]);
            for (i = 0; i < seeds.length; i++) {
              var qc = cq[i];
              if (!qc) continue;
              var s = seeds[i], gy = ground(s.x, s.z);
              var sub = alloc([0.58, 0.30, 0.12], qc);
              // coral stalks, each with its own lean and height
              var sq = alloc([1, 1, 1, 1], sub[0]);
              for (k = 0; k < 4; k++) {
                if (!sq[k]) continue;
                var a = rng() * TAU, hh = (0.28 + rng() * 0.75) * s.s;
                gen.capsule(rng, sq[k], s.x, gy, s.z,
                  s.x + Math.cos(a) * hh * 0.25, gy + hh, s.z + Math.sin(a) * hh * 0.25,
                  0.06 + rng() * 0.03, 0.02, b.push,
                  { mat: k % 3 ? 'SCARLET' : 'SCARLET_HI' });
              }
              // fungal caps clustered around the stalk tips
              var capq = alloc([1, 1, 1], sub[1]);
              for (k = 0; k < 3; k++) {
                if (!capq[k]) continue;
                var ca = rng() * TAU, cr = (0.08 + rng() * 0.22) * s.s;
                gen.ellipsoid(rng, capq[k], s.x + Math.cos(ca) * cr,
                  gy + 0.30 + rng() * 0.55, s.z + Math.sin(ca) * cr,
                  (0.10 + rng() * 0.12) * s.s, (0.05 + rng() * 0.06) * s.s,
                  (0.10 + rng() * 0.12) * s.s, b.push,
                  { mat: 'SCARLET_HI', inflate: 0.90 });
              }
              for (k = 0; k < sub[2]; k++) {
                b.push(s.x + (rng() - 0.5) * 1.1 * s.s, gy + rng() * 0.35,
                  s.z + (rng() - 0.5) * 1.1 * s.s, 0, 1, 0, 'EMBER',
                  0.8, 0.8, 3, rng() * TAU);
              }
            }
            for (i = 0; i < q[2]; i++) {
              var aa = rng() * TAU, rr = Math.sqrt(rng()) * 4.6;
              b.push(poolX + Math.cos(aa) * rr, ground(poolX, poolZ) + rng() * 0.7,
                poolZ + Math.sin(aa) * rr, 0, 1, 0, 'EMBER', 1, 1, 3, rng() * TAU);
            }
          } },
        { name: 'grass', weight: 6, fn: function (b, n, rng) {
            var tufts = [], i;
            G.scatter(rng, Math.max(8, Math.round(n / 14)), { cx: 0, cz: 0, radius: 13.0 }, {
              hfn: ground, slopeMin: 0.0, slopeMax: 0.42, density: 0.85
            }, function (x, z, y) { tufts.push([x, z, y]); return true; });
            if (!tufts.length) tufts.push([0, 0, ground(0, 0)]);
            /* Exact production: alloc distributes whole blades (per=3), the
               n%3 remainder becomes a partial blade in the first tuft. */
            var per = 3, tq = alloc(new Array(tufts.length).fill(1), Math.floor(n / per)), sumB = 0;
            for (i = 0; i < tq.length; i++) sumB += tq[i];
            var extra = n - per * sumB;
            for (i = 0; i < tufts.length; i++) {
              var q = tq[i];
              for (var j = 0; j < q; j++) {
                var a = rng() * TAU, lean = 0.05 + rng() * 0.16, hgt = 0.20 + rng() * 0.34;
                var bx = tufts[i][0] + Math.cos(a) * 0.10 * rng(), bz = tufts[i][1] + Math.sin(a) * 0.10 * rng();
                var by = tufts[i][2];
                /* 一根草 = 3 个 splat（根/中/尖），phase = 振幅权重 */
                for (var s = 0; s < per; s++) {
                  var w = s / 2;
                  b.push(bx + Math.cos(a) * lean * w, by + hgt * w, bz + Math.sin(a) * lean * w,
                    Math.cos(a) * 0.3, 0.95, Math.sin(a) * 0.3, 'GRASS', 1.0 - w * 0.35, 0.95 - w * 0.25, 7, w);
                }
              }
            }
            if (extra > 0) {
              var a0 = rng() * TAU, lean0 = 0.05 + rng() * 0.16, hgt0 = 0.20 + rng() * 0.34;
              var bx0 = tufts[0][0] + Math.cos(a0) * 0.10 * rng(), bz0 = tufts[0][1] + Math.sin(a0) * 0.10 * rng();
              var by0 = tufts[0][2];
              for (var se = 0; se < extra; se++) {
                var w0 = se / 2;
                b.push(bx0 + Math.cos(a0) * lean0 * w0, by0 + hgt0 * w0, bz0 + Math.sin(a0) * lean0 * w0,
                  Math.cos(a0) * 0.3, 0.95, Math.sin(a0) * 0.3, 'GRASS', 1.0 - w0 * 0.35, 0.95 - w0 * 0.25, 7, w0);
              }
            }
          } },
        { name: 'far', weight: 6, fn: function (b, n, rng) {
            if (flags.far === false) return;
            var q = alloc([0.34, 0.26, 0.22, 0.18], n);
            gen.farRidge(rng, q[0], 44, -12, 20, 12, 219, b.push, { mat: 'FAR' });
            gen.farRidge(rng, q[1], 56, -13, 25, 16, 331, b.push, { mat: 'FAR' });
            gen.farRidge(rng, q[2], 74, -16, 32, 20, 409, b.push, { mat: 'FAR_DEEP' });
            gen.farRidge(rng, q[3], 96, -19, 42, 26, 517, b.push, { mat: 'FAR_DEEP' });
          } },
        { name: 'cloudsea', weight: 3, fn: function (b, n, rng) {
            if (flags.far === false) return;
            for (var i = 0; i < n; i++) {
              var a = rng() * TAU, r = 26 + Math.pow(rng(), 0.7) * 70;
              var y = -7.5 + (rng() - 0.5) * 2.6 + 1.8 * C.noise2(Math.cos(a) * 2.1, Math.sin(a) * 2.1, 613);
              b.push(Math.cos(a) * r, y, Math.sin(a) * r, 0, 1, 0, 'FAR_CLOUD', 1, 1);
            }
          } },
        { name: 'ash', weight: 5, fn: function (b, n, rng) {
            var q = alloc([0.72, 0.20, 0.08], n), i;
            for (i = 0; i < q[0]; i++) {
              var a = rng() * TAU, r = Math.sqrt(rng()) * 12.4;
              b.push(Math.cos(a) * r, ground(Math.cos(a) * r, Math.sin(a) * r) + rng() * 7,
                Math.sin(a) * r, 0, 1, 0, 'ASH', 0.42 + rng() * 0.38,
                0.40 + rng() * 0.30, 3, rng() * TAU);
            }
            for (i = 0; i < q[1]; i++) {
              var ha = rng() * TAU, hr = 1.5 + rng() * 8.5;
              var hx = Math.cos(ha) * hr, hz = Math.sin(ha) * hr;
              b.push(hx, ground(hx, hz) + 0.4 + rng() * 2.2, hz,
                0, 1, 0, 'HAZE', 1, 0.70 + rng() * 0.20, 5, rng() * TAU);
            }
            for (i = 0; i < q[2]; i++) {
              var ex = i % 2 ? poolX : 4.8, ez = i % 2 ? poolZ : -3.6;
              var ea = rng() * TAU, er = Math.sqrt(rng()) * 3.0;
              b.push(ex + Math.cos(ea) * er, ground(ex, ez) + 0.1 + rng() * 2.4,
                ez + Math.sin(ea) * er, 0, 1, 0, 'EMBER',
                0.8, 0.8 + rng() * 0.2, 3, rng() * TAU);
            }
          } }
      ],
      macro: function (x, y, z) {
        var d = y - ground(x, z);
        var dt = Math.hypot(x + 3.4,
          Math.max(0, Math.abs(y - (heroTreeGy + 3.4)) - 3.4), z - 2.2) - 1.05;
        if (dt < d) d = dt;
        // one dominant bough gives the hero tree a second shadow lobe
        var b1x = -3.4, b1y = heroTreeGy + 3.2, b1z = 2.2;
        var vx = 2.6, vy = 3.4, vz = -1.4;
        var t = C.clamp(((x - b1x) * vx + (y - b1y) * vy + (z - b1z) * vz) /
          (vx * vx + vy * vy + vz * vz), 0, 1);
        var db = Math.hypot(x - (b1x + vx * t), y - (b1y + vy * t),
          z - (b1z + vz * t)) - 0.62;
        if (db < d) d = db;

        function boxAt(cx, cz, yaw, hx, hz, cy, hy) {
          var ca = Math.cos(yaw), sa = Math.sin(yaw);
          var dx = x - cx, dz = z - cz;
          var lx = dx * ca - dz * sa, lz = dx * sa + dz * ca;
          var ax = Math.abs(lx) - hx, ay = Math.abs(y - cy) - hy, az = Math.abs(lz) - hz;
          return Math.hypot(Math.max(ax, 0), Math.max(ay, 0), Math.max(az, 0)) +
            Math.min(Math.max(ax, Math.max(ay, az)), 0);
        }
        var dr = boxAt(4.8, -3.6, 0.42, 2.4, 0.30, ruinGy + 2.2, 2.3);
        if (dr < d) d = dr;
        dr = boxAt(2.8, -1.6, 1.47, 1.6, 0.25, ruinGy + 1.35, 1.45);
        if (dr < d) d = dr;
        var dm = Math.hypot(x - monoX, Math.max(0, Math.abs(y - monoGy - 2.0) - 2.3),
          z - monoZ) - 0.60;
        if (dm < d) d = dm;
        var ax = Math.abs(x - 3.2) - 2.0;
        var ay = Math.abs(y - (ground(3.2, 5.2) + 1.7)) - 1.7;
        var az = Math.abs(z - 5.2) - 1.1;
        var rib = Math.hypot(Math.max(ax, 0), Math.max(ay, 0), Math.max(az, 0)) +
          Math.min(Math.max(ax, Math.max(ay, az)), 0);
        if (rib < d) d = rib;
        return d;
      }
    };
  })();

  var zoneByEmitter = {
    ground: 'terrain', skirt: 'terrain',
    roots: 'hero', trunk: 'hero', boughs: 'hero', canopy: 'hero',
    heroTree: 'hero', ribs: 'hero', deadTrees: 'hero',
    city: 'architecture', castle: 'architecture', ruin: 'architecture',
    monoliths: 'architecture', arch: 'architecture',
    outlands: 'architecture', outerRuins: 'architecture',
    path: 'terrain', water: 'terrain',
    stones: 'dressing', pines: 'dressing', banners: 'dressing', rot: 'dressing', rubble: 'dressing',
    grove: 'dressing', wetland: 'terrain', washed: 'dressing',
    far: 'background', cloudsea: 'background', rain: 'atmosphere', motes: 'atmosphere', ash: 'atmosphere'
  };
  var heroMin = {
    roots: 120, trunk: 120, boughs: 120, canopy: 120,
    heroTree: 120, ribs: 120, deadTrees: 120
  };
  var smallMin = { city: 80, path: 30, rubble: 40, grove: 60, outlands: 60, outerRuins: 60,
    castle: 160, pines: 160, water: 70, wetland: 70, washed: 50,
    ruin: 120, monoliths: 90, rot: 90 };
  [erdTree, limgrave, caelid].forEach(function (scene) {
    scene.emit.forEach(function (e) {
      e.zone = zoneByEmitter[e.name] || 'dressing';
      e.importance = 1;
      e.min = heroMin[e.name] || smallMin[e.name] || (e.name === 'rain' || e.name === 'ash' ? 40 : 0);
    });
  });

  /* =====================================================================
     REALM IV — LANDS BETWEEN (combined continent)
     The three realms placed on one continuous heightfield: each realm
     keeps its exact local surfaces (only x/z are offset) and its emitters
     are wrapped with a translating push proxy; a new plain heightfield,
     outer skirt, far ridges and cloud sea replace the per-realm ones.
     Realm mats are namespaced `KEY@tag` (58 keys total: 18+17+17 realm
     copies except FAR*, plus FAR/FAR_DEEP/FAR_CLOUD/PLAIN/PLAIN_DK/ROAD) so the
     FAR-prefix render checks still only match the shared background mats.
     Realm weights sum to 251 (101 erd + 83 lim + 67 cae) + 65 lowland
     + 183 world (162 ground, 12 skirt, 6 far, 3 cloudsea) = 499. The
     ground share was raised 140 -> 162 (and its heightfield slope bias
     strengthened) so the plain relief resolves at 600k; realm emitters
     each give up ~5% of their quota, their geometry is untouched.
     ===================================================================== */
  var lands = (function () {
    var REGIONS = [
      { tag: 'erd', scene: erdTree, cx: 0, cz: -30 },
      { tag: 'lim', scene: limgrave, cx: -31, cz: 17 },
      { tag: 'cae', scene: caelid, cx: 31, cz: 18 }
    ];
    var WR = 56;
    var preparedMacros = {};
    var landsScene = null;

    /* Lowland relief, MASKED so it enriches only the shared plain and the
       outer transition ring: the base plain terms below are unchanged, and
       every added term fades to zero inside each realm (regT <= 1.0R, where
       the blend is already picking the realm's own ground), inside the
       lowland building footprints (a chapel/crossroads platform is seated
       from a single ground sample, so relief must not slope across it),
       and inside the lake basin. The medium ridges/gullies additionally
       fade out around the three-way road so the track stays walkable;
       only the long-wave term may lift it. Each detail system is stretched
       along its own axis and gated by a low-frequency patch mask, so the
       features read as intermittent erosion channels and rocky shoulders
       instead of a uniform noise blanket. _relief is a scratch result:
       [broadH, ridgeH, gully 0..1, detailMask, crest 0..1] (masked amounts). */
    var RELIEF_SITES = [
      [0, -2.0, 2.2, 5.0],        // crossroads platform
      [-18.0, 24.5, 4.5, 8.5],    // chapel footprint
      [16.5, 28.5, 5.0, 9.0],     // graveyard plot
      [21.0, -13.5, 5.0, 8.5]     // stone ring
    ];
    var _relief = [0, 0, 0, 0, 0];
    function reliefFields(x, z) {
      var i, reg, d, regT = Infinity;
      for (i = 0; i < REGIONS.length; i++) {
        reg = REGIONS[i];
        d = Math.hypot(x - reg.cx, z - reg.cz) / reg.scene.bounds.radius;
        if (d < regT) regT = d;
      }
      _relief[0] = 0; _relief[1] = 0; _relief[2] = 0; _relief[3] = 0; _relief[4] = 0;
      var mReg = C.smooth(C.clamp((regT - 1.0) / 0.20, 0, 1));
      if (mReg <= 0) return _relief;
      var mSite = 1, s, t;
      for (i = 0; i < RELIEF_SITES.length; i++) {
        s = RELIEF_SITES[i];
        t = C.smooth(C.clamp((Math.hypot(x - s[0], z - s[1]) - s[2]) / (s[3] - s[2]), 0, 1));
        if (t < mSite) mSite = t;
      }
      // LAKE is still undefined while plainH() below computes LAKE.y; the
      // centre point must then get the untouched base plain, hence mLake 0.
      var mLake = !LAKE ? 0 : C.smooth(C.clamp((lakeQ(x, z) - 1.25) / 0.60, 0, 1));
      var mBroad = mReg * mSite * mLake;
      if (mBroad <= 0) return _relief;
      _relief[0] = mBroad * 0.38 * C.fbm2(x * 0.045 - 6.2, z * 0.045 + 3.9, 719, 3);
      var mDet = mBroad * C.smooth(C.clamp((roadDist(x, z) - 1.4) / 2.6, 0, 1));
      _relief[3] = mDet;
      if (mDet <= 0) return _relief;
      var ridgePatch = C.smooth(C.clamp(0.5 + 1.5 * C.fbm2(x * 0.032 + 4.4, z * 0.032 - 7.7, 761, 2), 0, 1));
      var gullyPatch = C.smooth(C.clamp(0.5 + 1.5 * C.fbm2(x * 0.027 - 8.3, z * 0.027 + 5.6, 769, 2), 0, 1));
      if (ridgePatch <= 0 && gullyPatch <= 0) { _relief[3] = 0; return _relief; }
      var wx = x + 1.35 * C.fbm2(x * 0.05 + 9.1, z * 0.05 - 2.2, 733, 2);
      var wz = z + 1.35 * C.fbm2(x * 0.05 - 3.8, z * 0.05 + 6.4, 739, 2);
      if (ridgePatch > 0) {
        var ca = Math.cos(0.6), sa = Math.sin(0.6);
        var u = wx * ca + wz * sa, v = -wx * sa + wz * ca;
        var rr = C.clamp(C.ridged2(u * 0.055, v * 0.16, 751, 3), 0, 1);
        // 35% terracing: sedimentary ledges on the crest shoulders, not stairs everywhere
        var shaped = 0.65 * rr * rr + 0.35 * Math.pow(C.terrace(rr, 5, 0.45), 2);
        _relief[1] = mDet * ridgePatch * (0.95 * shaped - 0.22);
        _relief[4] = mDet * ridgePatch * rr;
      }
      if (gullyPatch > 0) {
        var ca2 = Math.cos(-0.9), sa2 = Math.sin(-0.9);
        var u2 = wx * ca2 + wz * sa2, v2 = -wx * sa2 + wz * ca2;
        var ch1 = Math.pow(C.clamp(1 - Math.abs(C.snoise2(u2 * 0.07, v2 * 0.30, 811)), 0, 1), 6);
        var ch2 = Math.pow(C.clamp(1 - Math.abs(C.snoise2(u2 * 0.17 + 3.7, v2 * 0.58 - 1.9, 823)), 0, 1), 8);
        _relief[2] = mDet * gullyPatch * C.clamp(ch1 + 0.55 * ch2, 0, 1);
      }
      return _relief;
    }

    function plainH(x, z) {
      var h = 0.42 + 0.30 * C.fbm2(x * 0.035 + 1.7, z * 0.035 - 4.2, 601, 3)
            + 0.10 * C.fbm2(x * 0.11 - 3.1, z * 0.11 + 2.3, 617, 2);
      var f = reliefFields(x, z);
      return h + f[0] + f[1] - 0.45 * f[2];
    }

    /* The lowland lake: a basin pressed into the southern plain, which is the
       emptiest part of the continent and the foreground of the overview shot.
       q is the normalised ellipse radius (1 = shore). */
    var LAKE = { x: 1.5, z: 30.5, rx: 8.4, rz: 5.6, y: plainH(1.5, 30.5) };
    function lakeQ(x, z) {
      return Math.hypot((x - LAKE.x) / LAKE.rx, (z - LAKE.z) / LAKE.rz);
    }

    /* Blend weight of one region at a world point. Exact coast q is only
       needed in the ring 0.90R..1.10R: coastRadius is R*edge with edge in
       [0.94, 1.0], so inside 0.90R q<0.975 (w=1) and beyond 1.10R q>1.07
       (w=0) without evaluating the coast. */
    function regionW(reg, lx, lz, dist) {
      var R = reg.scene.bounds.radius;
      if (dist < R * 0.90) return 1;
      if (dist > R * 1.10) return 0;
      var q = dist / reg.scene.coastRadius(Math.atan2(lz, lx));
      var t = C.clamp((q - 0.975) / 0.095, 0, 1);
      return 1 - t * t * (3 - 2 * t);
    }

    function worldGround(x, z) {
      var h = null, i, reg, lx, lz, dist, w;
      for (i = 0; i < REGIONS.length; i++) {
        reg = REGIONS[i];
        lx = x - reg.cx; lz = z - reg.cz;
        dist = Math.hypot(lx, lz);
        if (dist > reg.scene.bounds.radius * 1.10) continue;
        w = regionW(reg, lx, lz, dist);
        if (w <= 0) continue;
        var g = reg.scene.ground(lx, lz);
        if (h === null) h = (w >= 1 ? g : C.lerp(plainH(x, z), g, w));
        else h = C.lerp(h, g, w);
      }
      if (h === null) h = plainH(x, z);
      /* lake basin: flatten to the water level inside the ellipse, with a
         soft bank outside it so the shore reads as ground, not a cut. */
      var lq = lakeQ(x, z);
      if (lq < 1.30) {
        var k = C.smooth(C.clamp((1.30 - lq) / 0.42, 0, 1));
        h = C.lerp(h, LAKE.y - 0.34, k);
      }
      return h;
    }

    function worldEdge(th) {
      var c = Math.cos(th), s = Math.sin(th), sup = -1e9, i, reg, v;
      for (i = 0; i < REGIONS.length; i++) {
        reg = REGIONS[i];
        v = reg.cx * c + reg.cz * s + reg.scene.bounds.radius * 1.06;
        if (v > sup) sup = v;
      }
      return (sup + 1.3 + 0.02 * C.noise2(c * 2.3, s * 2.3, 641)) / WR;
    }
    function worldCoastRadius(th) { return WR * worldEdge(th); }

    function segDist(x, z, ax, az, bx, bz) {
      var dx = bx - ax, dz = bz - az;
      var ll = dx * dx + dz * dz;
      var t = ll > 0 ? C.clamp(((x - ax) * dx + (z - az) * dz) / ll, 0, 1) : 0;
      return Math.hypot(x - (ax + dx * t), z - (az + dz * t));
    }
    function roadDist(x, z) {
      var d = segDist(x, z, 0, -15.5, 0, -2.0);
      var d2 = segDist(x, z, 0, -2.0, -18.2, 9.2);
      if (d2 < d) d = d2;
      d2 = segDist(x, z, 0, -2.0, 18.4, 9.9);
      if (d2 < d) d = d2;
      return d;
    }

    function worldTerrainMat(x, y, z, nx, ny, nz) {
      var bestW = -1, bestTag = '', bestReg = null, bestLx = 0, bestLz = 0;
      var i, reg, lx, lz, dist, w;
      for (i = 0; i < REGIONS.length; i++) {
        reg = REGIONS[i];
        lx = x - reg.cx; lz = z - reg.cz;
        dist = Math.hypot(lx, lz);
        if (dist > reg.scene.bounds.radius * 1.10) continue;
        w = regionW(reg, lx, lz, dist);
        if (w > bestW) { bestW = w; bestTag = reg.tag; bestReg = reg; bestLx = lx; bestLz = lz; }
      }
      if (bestW > 0.93) {
        var m = bestReg.scene.terrainMat(bestLx, y, bestLz, nx, ny, nz);
        if (typeof m === 'string') return m + '@' + bestTag;
        return { k: m.k + '@' + bestTag, m: m.m ? m.m + '@' + bestTag : null, t: m.t };
      }
      if (bestW > 0.12) {
        // Escarpment ring where the plain meets a realm. Caelid's ground
        // material is CRUST (it defines no GROUND). Steep faces carry
        // horizontal strata bands (dark bed / cliff) instead of one tone.
        var flat = bestTag === 'cae' ? 'CRUST@cae' : 'GROUND@' + bestTag;
        if ((1 - ny) > 0.16) {
          var band = 0.5 + 0.5 * Math.sin(y * 3.4 + 0.9 * C.snoise2(bestLx * 0.30, bestLz * 0.30, 857));
          if (band > 0.66) return bestTag === 'cae' ? 'CHAR@cae' : 'STONE_DK@' + bestTag;
          return 'CLIFF@' + bestTag;
        }
        return flat;
      }
      var rd = roadDist(x, z) + 0.22 * (0.5 + 0.5 * C.snoise2(x * 0.8, z * 0.8, 673));
      if (rd < 0.95) return 'ROAD';
      if (lakeQ(x, z) < 1.16) return 'MUD@lim';
      /* road shoulder: a continuous darker verge so the track reads as a
         worn cut through the turf rather than paint on a lawn */
      if (rd < 1.55) return 'PLAIN_DK';
      /* Eroded relief answers with material: gully floors (flat channel
         cores) stay damp mud, channel walls and steep/crest rock shed to
         strata bands, and the gentler gully slopes darken the soil. All
         keys already exist in the 58-material table. */
      var f = reliefFields(x, z);
      if (f[3] > 0.03) {
        var strata = 0.5 + 0.5 * Math.sin(y * 4.0 + 1.2 * C.snoise2(x * 0.21, z * 0.21, 853));
        if (f[2] > 0.62) {
          if ((1 - ny) < 0.07 && strata < 0.62) return 'MUD@lim';
          return strata > 0.55 ? 'STONE_DK@lim' : 'CLIFF@lim';
        }
        if ((1 - ny) > 0.12 || (f[4] > 0.60 && strata > 0.55)) {
          return strata > 0.55 ? 'STONE_DK@lim' : 'CLIFF@lim';
        }
        if (f[2] > 0.32 || f[4] > 0.72) return 'PLAIN_DK';
      }
      /* exposed bedrock breaks the turf up so the plain is not one flat
         olive sheet; the patches are small and stay off the roads. */
      var rk = C.noise2(x * 0.19 - 5.1, z * 0.19 + 3.3, 691);
      if (rk > 0.80 && rd > 1.6) return 'STONE_DK@lim';
      var pn = C.noise2(x * 0.075 + 2.7, z * 0.075 - 1.9, 679);
      return (pn > 0.62 || pn < 0.30) ? 'PLAIN_DK' : 'PLAIN';
    }

    function worldCliffMat(y, th, t) {
      var c = Math.cos(th), s = Math.sin(th), best = -1e9, tag = 'erd', i, reg, v;
      for (i = 0; i < REGIONS.length; i++) {
        reg = REGIONS[i];
        v = reg.cx * c + reg.cz * s;
        if (v > best) { best = v; tag = reg.tag; }
      }
      var band = 0.5 + 0.5 * Math.sin(y * 3.2 + th * 2.4);
      // Caelid defines neither STONE_DK nor GROUND: CHAR/CRUST stand in.
      if (tag === 'cae') return band > 0.68 ? 'CHAR@cae' : (band < 0.30 ? 'CRUST@cae' : 'CLIFF@cae');
      return band > 0.68 ? 'STONE_DK@' + tag : (band < 0.30 ? 'GROUND@' + tag : 'CLIFF@' + tag);
    }

    function macroFn(x, y, z) {
      var d = y - worldGround(x, z);
      var i, reg, lx, lz, dist, mf, dm;
      for (i = 0; i < REGIONS.length; i++) {
        reg = REGIONS[i];
        lx = x - reg.cx; lz = z - reg.cz;
        dist = Math.hypot(lx, lz);
        if (dist < reg.scene.bounds.radius * 1.12) {
          mf = preparedMacros[reg.tag] || reg.scene.macro;
          if (mf) {
            dm = mf(lx, y, lz);
            if (dm < d) d = dm;
          }
        }
      }
      return d;
    }

    function wetnessFn(x, y, z) {
      var bestQ = Infinity, bestReg = null, bestLx = 0, bestLz = 0;
      var i, reg, lx, lz, dist, q;
      for (i = 0; i < REGIONS.length; i++) {
        reg = REGIONS[i];
        lx = x - reg.cx; lz = z - reg.cz;
        dist = Math.hypot(lx, lz);
        if (dist > reg.scene.bounds.radius * 1.13) continue;
        q = dist / reg.scene.coastRadius(Math.atan2(lz, lx));
        if (q < bestQ) { bestQ = q; bestReg = reg; bestLx = lx; bestLz = lz; }
      }
      if (bestQ < 1.06 && bestReg) {
        if (typeof bestReg.scene.wetness === 'function') {
          return C.clamp(bestReg.scene.wetness(bestLx, y, bestLz), 0, 1);
        }
        return 0.15;
      }
      return 0.12;
    }

    function prepare(B) {
      var t0 = C.now();
      var shared = {};
      preparedMacros = {};
      var i, reg, r;
      for (i = 0; i < REGIONS.length; i++) {
        reg = REGIONS[i];
        r = reg.scene.prepare.call(reg.scene, B);
        if (r && r.shared) Object.assign(shared, r.shared);
        if (r && r.macro) preparedMacros[reg.tag] = r.macro;
      }
      var target = (this && this.id === 'lands') ? this : landsScene;
      if (target) target.macroStats = { primitives: 18, prepMs: C.now() - t0 };
      return { macro: macroFn, shared: shared };
    }

    var mats = {};
    var mi, mreg, mkeys, mk;
    for (mi = 0; mi < REGIONS.length; mi++) {
      mreg = REGIONS[mi];
      mkeys = Object.keys(mreg.scene.mats);
      for (mk = 0; mk < mkeys.length; mk++) {
        if (mkeys[mk] === 'FAR' || mkeys[mk] === 'FAR_DEEP' || mkeys[mk] === 'FAR_CLOUD') continue;
        mats[mkeys[mk] + '@' + mreg.tag] = mreg.scene.mats[mkeys[mk]];
      }
    }
    /* Aerial perspective: the far layers are cool and low-contrast so they
       recede behind the continent instead of walling it in. Their old warm
       greys (#574a58 / #3b3040) plus the brown fog read as a single muddy
       backdrop. */
    mats.FAR = { color: '#4c5674', r: 1.70, a: 0.20, noAO: true };
    mats.FAR_DEEP = { color: '#3a4260', r: 2.40, a: 0.15, noAO: true };
    mats.FAR_CLOUD = { color: '#9aa2c0', r: 3.2, a: 0.05, noAO: true };
    mats.PLAIN = { color: '#9a9263', r: 0.250, a: 0.96, vary: 1, strata: 0.30, nJit: 0.16, moss: 0.12, wear: 0.10, roughness: 0.95, wetness: 0.12, solid: true, detail: 0.55 };
    mats.PLAIN_DK = { color: '#7a744c', r: 0.240, a: 0.96, vary: 1, strata: 0.40, nJit: 0.14, moss: 0.16, wear: 0.08, roughness: 0.96, wetness: 0.14, solid: true, detail: 0.55 };
    mats.ROAD = { color: '#c9b083', r: 0.200, a: 0.97, strata: 0.30, nJit: 0.22, wear: 0.20, roughness: 0.90, wetness: 0.14, solid: true, detail: 0.55 };

    var EXCLUDE = { ground: 1, skirt: 1, far: 1, cloudsea: 1 };
    function wrapEmitter(reg, e) {
      var cx = reg.cx, cz = reg.cz, tag = reg.tag;
      function proxy(b) {
        var w = Object.create(b);
        w.push = function (x, y, z, nx, ny, nz, key, rScale, aScale, anim, phase, mixKey, mixT) {
          return b.push(x + cx, y, z + cz, nx, ny, nz,
            key === undefined ? key : key + '@' + tag, rScale, aScale, anim, phase,
            mixKey === undefined ? undefined : mixKey + '@' + tag, mixT);
        };
        return w;
      }
      return {
        name: tag + ':' + e.name,
        weight: e.weight, min: e.min || 0, zone: e.zone,
        importance: e.importance, shadow: e.shadow,
        fn: function (b, n, rng) { return e.fn(proxy(b), n, rng); },
        /* Shortfall top-up only: some realm emitters round sub-quotas
           (cae ribs capsules) and can land a few points short at Lands
           quotas. Re-calling with overshoot (the sampler trims the tail)
           keeps cloned=0 without touching realm logic; never fires when
           the original fn is exact. */
        refill: function (b, need, rng) { return e.fn(proxy(b), need * 2 + 16, rng); }
      };
    }

    var emit = [
      { name: 'ground', weight: 162, shadow: true, zone: 'terrain', min: 0, importance: 1, fn: function (b, n, rng) {
          gen.heightfield(rng, n, WR, worldGround, b.push,
            { mat: 'PLAIN', edge: worldEdge, matFn: worldTerrainMat, slopeDensity: 0.72 });
        } },
      { name: 'skirt', weight: 12, zone: 'terrain', min: 0, importance: 1, fn: function (b, n, rng) {
          gen.skirt(rng, n, WR, worldGround, -4.0, b.push,
            { mat: 'CLIFF@erd', edge: worldEdge, matFn: worldCliffMat });
        } }
    ];
    var wi, wreg, we;
    for (wi = 0; wi < REGIONS.length; wi++) {
      wreg = REGIONS[wi];
      for (we = 0; we < wreg.scene.emit.length; we++) {
        if (EXCLUDE[wreg.scene.emit[we].name]) continue;
        emit.push(wrapEmitter(wreg, wreg.scene.emit[we]));
      }
    }
    /* ---------------- lowland content ----------------
       The three realms only cover the outer thirds of the continent; the
       plain between them used to be bare turf with a road drawn on it. Every
       emitter below hangs off that road — the single circulation across the
       lowland — so the additions read as places the road passes through
       rather than props dropped on a lawn: a waystone where the three roads
       fork, a lake and a chapel/graveyard pair in the southern foreground
       (the emptiest part of the continent and the bottom of the overview
       frame), a stone ring in the north-east, golden saplings and cairns on
       the verges, and boulder fields out toward the coast. Nothing is placed
       on a road or inside a realm, and every material is reused from a realm
       so the table stays at 58 entries and the lowland inherits their
       weathering and colour family. */
    emit.push(
      { name: 'crossroads', weight: 7, shadow: true, zone: 'architecture', min: 0, importance: 1, fn: function (b, n, rng) {
          var hx = 0, hz = -2.0, gy = worldGround(hx, hz) - 0.06, i;
          var q = alloc([1.0, 0.62, 0.46, 0.26, 0.20], n);
          gen.box(rng, q[0], hx, gy + 0.17, hz, 2.7, 0.34, 2.7, 0.32, b.push, { mat: 'STONE@lim' });
          gen.box(rng, q[1], hx, gy + 0.50, hz, 1.8, 0.34, 1.8, 0.32, b.push, { mat: 'STONE_DK@lim' });
          /* the obelisk, snapped off */
          gen.cylinder(rng, q[2], hx, gy + 0.66, hz, 0.52, 0.38, 3.3, b.push, { mat: 'STONE@lim' });
          gen.cone(rng, q[3], hx, gy + 3.96, hz, 0.40, 0.62, b.push, { mat: 'STONE_DK@lim', cap: false });
          /* a gold vein: the Erdtree's light still runs through the old markers */
          for (i = 0; i < q[4]; i++) {
            var a = rng() * TAU, yy = gy + 0.8 + rng() * 2.9;
            var rr = 0.52 - 0.14 * ((yy - gy - 0.66) / 3.3);
            b.push(hx + Math.cos(a) * rr, yy, hz + Math.sin(a) * rr,
              Math.cos(a), 0.12, Math.sin(a), 'GOLD@erd', 0.85, 0.85);
          }
        } },
      { name: 'lake', weight: 10, zone: 'dressing', min: 0, importance: 1, fn: function (b, n, rng) {
          var q = alloc([0.56, 0.16, 0.16, 0.12], n), i, a, r, px, pz;
          for (i = 0; i < q[0]; i++) {
            a = rng() * TAU;
            /* the shoreline wanders instead of being a drawn ellipse */
            var wob = 1 + 0.09 * C.snoise2(Math.cos(a) * 2.3 + 3.1, Math.sin(a) * 2.3 - 1.7, 701);
            r = Math.sqrt(rng()) * 0.90 * wob;
            b.push(LAKE.x + Math.cos(a) * r * LAKE.rx, LAKE.y - 0.05, LAKE.z + Math.sin(a) * r * LAKE.rz,
              0, 1, 0, 'WATER@lim');
          }
          /* mud shelf */
          for (i = 0; i < q[1]; i++) {
            a = rng() * TAU; r = 0.86 + rng() * 0.22;
            px = LAKE.x + Math.cos(a) * r * LAKE.rx; pz = LAKE.z + Math.sin(a) * r * LAKE.rz;
            b.push(px, worldGround(px, pz) + 0.02, pz, 0, 1, 0, 'MUD@lim');
          }
          /* reeds on the bank */
          for (i = 0; i < q[2]; i++) {
            a = rng() * TAU; r = 0.82 + rng() * 0.18;
            px = LAKE.x + Math.cos(a) * r * LAKE.rx; pz = LAKE.z + Math.sin(a) * r * LAKE.rz;
            b.push(px, worldGround(px, pz) + 0.18 + rng() * 0.30, pz,
              Math.cos(a) * 0.3, 0.95, Math.sin(a) * 0.3, 'WET_GRASS@lim', 1.0, 0.95, 7, 0.5);
          }
          /* drowned stones */
          for (i = 0; i < q[3]; i++) {
            a = rng() * TAU; r = 0.62 + rng() * 0.34;
            px = LAKE.x + Math.cos(a) * r * LAKE.rx; pz = LAKE.z + Math.sin(a) * r * LAKE.rz;
            var rr = 0.30 + rng() * 0.34;
            gen.ellipsoid(rng, 1, px, worldGround(px, pz) + rr * 0.25, pz,
              rr * 1.2, rr * 0.7, rr, b.push, { mat: 'WET_STONE@lim', inflate: 0.95, jit: 0.25 });
          }
        } },
      { name: 'chapel', weight: 9, shadow: true, zone: 'architecture', min: 0, importance: 1, fn: function (b, n, rng) {
          /* nave runs along z so the standing gable arch can use gen.arc */
          var cx = -18.0, cz = 24.5, gy = worldGround(cx, cz) - 0.08;
          var W = 4.4, D = 7.2, H = 3.3, T = 0.44;
          var q = alloc([0.95, 0.95, 0.72, 0.70, 0.42, 0.42, 0.38, 0.30], n);
          G.ruinedWall(rng, q[0], [cx - W / 2, gy, cz], D, H, T, Math.PI / 2, b.push,
            { mat: 'STONE@lim', damage: 0.52,
              openings: [{ u: -1.5, v: 1.45, w: 0.72, h: 1.5, arch: true },
                         { u: 1.5, v: 1.45, w: 0.72, h: 1.5, arch: true }] });
          G.ruinedWall(rng, q[1], [cx + W / 2, gy, cz], D, H, T, Math.PI / 2, b.push,
            { mat: 'STONE_DK@lim', damage: 0.68,
              openings: [{ u: 0, v: 1.45, w: 0.72, h: 1.5, arch: true }] });
          /* the north gable is the one wall still at full height */
          G.ruinedWall(rng, q[2], [cx, gy, cz - D / 2], W + T, H + 0.9, T, 0, b.push,
            { mat: 'STONE@lim', damage: 0.28,
              openings: [{ u: 0, v: 1.5, w: 1.05, h: 2.2, arch: true }] });
          G.ruinedWall(rng, q[3], [cx, gy, cz + D / 2], W + T, H, T, 0, b.push,
            { mat: 'STONE_DK@lim', damage: 0.76 });
          /* chancel arch: two pillars still carrying the ring */
          gen.cylinder(rng, q[4], cx - 1.35, gy, cz - 1.2, 0.26, 0.22, 2.05, b.push, { mat: 'STONE_DK@lim' });
          gen.cylinder(rng, q[5], cx + 1.35, gy, cz - 1.2, 0.26, 0.22, 2.05, b.push, { mat: 'STONE_DK@lim' });
          gen.arc(rng, q[6], cx, gy + 2.05, cz - 1.2, 1.35, 0.20, 0.06, Math.PI - 0.06, b.push, { mat: 'STONE@lim' });
          /* altar block */
          gen.box(rng, q[7], cx, gy + 0.42, cz + 1.7, 1.5, 0.84, 0.8, 0.1, b.push, { mat: 'STONE@lim' });
        } },
      { name: 'graveyard', weight: 7, shadow: true, zone: 'dressing', min: 0, importance: 1, fn: function (b, n, rng) {
          var gx = 16.5, gz = 28.5, i, j, stones = [];
          for (i = 0; i < 4; i++) {
            for (j = 0; j < 7; j++) {
              if (rng() < 0.20) continue;
              var sx = gx + (j - 3) * 1.18 + (rng() - 0.5) * 0.34;
              var sz = gz + (i - 1.5) * 1.62 + (rng() - 0.5) * 0.34;
              stones.push({ x: sx, z: sz, y: worldGround(sx, sz) - 0.04,
                w: 0.34 + rng() * 0.16, h: 0.52 + rng() * 0.46, yaw: (rng() - 0.5) * 0.5 });
            }
          }
          if (!stones.length) {
            stones.push({ x: gx, z: gz, y: worldGround(gx, gz) - 0.04, w: 0.4, h: 0.7, yaw: 0 });
          }
          var q = alloc([0.60, 0.20, 0.20], n);
          var sq = alloc(stones.map(function (s) { return s.w * s.h; }), q[0]);
          for (i = 0; i < stones.length; i++) {
            if (!sq[i]) continue;
            var s = stones[i];
            gen.box(rng, sq[i], s.x, s.y + s.h * 0.5, s.z, s.w, s.h, 0.14, s.yaw, b.push,
              { mat: i % 3 ? 'STONE_DK@lim' : 'STONE@lim' });
          }
          /* the tall marker the plot is laid out around */
          gen.box(rng, q[1], gx, worldGround(gx, gz) + 0.85, gz, 0.52, 1.9, 0.52, 0.3, b.push, { mat: 'STONE@lim' });
          /* a broken kerb so the plot reads as enclosed ground */
          var kerb = 12, kq = alloc(new Array(kerb).fill(1), q[2]);
          for (i = 0; i < kerb; i++) {
            if (!kq[i]) continue;
            var ka = (i / kerb) * TAU;
            var kx = gx + Math.cos(ka) * 5.3, kz = gz + Math.sin(ka) * 4.0;
            gen.box(rng, kq[i], kx, worldGround(kx, kz) + 0.13, kz, 1.5, 0.30, 0.34, ka + Math.PI / 2, b.push,
              { mat: 'STONE_DK@lim' });
          }
        } },
      { name: 'saplings', weight: 9, shadow: true, zone: 'dressing', min: 0, importance: 1, fn: function (b, n, rng) {
          /* minor Erdtrees: the one warm accent the plain was missing, and
             the thing that ties the lowland back to the capital */
          var spots = [
            [-8.6, -6.4, 1.00], [8.2, -7.6, 0.92], [-11.5, 4.6, 0.86], [11.8, 5.4, 0.95],
            [-3.4, 12.8, 0.80], [5.2, 15.6, 0.88], [-22.0, -6.0, 1.05], [23.5, -4.5, 0.98],
            [0.8, -17.5, 0.90]
          ];
          var q = alloc(spots.map(function (s) { return s[2] * s[2]; }), n), i, k;
          for (i = 0; i < spots.length; i++) {
            var s = spots[i], gy = worldGround(s[0], s[1]), sc = s[2];
            var tr = b.structRng('lowland-sapling-' + i);
            var tree = G.branchTree(tr, {
              root: [s[0], gy - 0.05, s[1]], dir: [(tr() - 0.5) * 0.16, 1, (tr() - 0.5) * 0.16],
              len: 1.45 * sc, rad: 0.19 * sc, depth: 2, kids: 3, tilt: 0.62,
              lenDecay: 0.70, radDecay: 0.60, upBias: 0.22, droop: 0.02, maxSegments: 60
            });
            var tipN = Math.max(1, Math.floor(tree.tips.length / 4));
            var sub = alloc([0.30, 0.42, 0.28], q[i]);
            G.spendSegs(rng, sub[0], tree.segs, b.push, { mat: 'BARK_DK@erd' });
            for (k = 0; k < sub[1]; k++) {
              var ti = Math.floor(tr() * tipN) * 4;
              var g = 0.36 + tr() * 0.30;
              gen.ellipsoid(rng, 1, tree.tips[ti], tree.tips[ti + 1] + 0.12, tree.tips[ti + 2],
                g, g * 0.52, g, b.push, { mat: 'CANOPY@erd', inflate: 0.9, jit: 0.2 });
            }
            for (k = 0; k < sub[2]; k++) {
              var tj = Math.floor(tr() * tipN) * 4;
              gen.volume(rng, 1, tree.tips[tj], tree.tips[tj + 1] + 0.10, tree.tips[tj + 2],
                0.30, 0.16, 0.30, b.push, { mat: 'LEAF@erd' });
            }
          }
        } },
      { name: 'copse', weight: 8, shadow: true, zone: 'dressing', min: 0, importance: 1, fn: function (b, n, rng) {
          /* dark vertical accents: they give the plain a rhythm between the
             realms without competing with the gold saplings */
          var clumps = [
            { x: -21.5, z: -9.5, n: 6, r: 4.2 },
            { x: 24.0, z: -7.0, n: 5, r: 3.6 },
            { x: -6.0, z: 41.5, n: 4, r: 3.0 }
          ];
          var trees = [], i, j, k;
          for (i = 0; i < clumps.length; i++) {
            var c = clumps[i];
            for (j = 0; j < c.n; j++) {
              var a = (j / c.n) * TAU + rng() * 0.9, rr = c.r * (0.35 + 0.65 * rng());
              var tx = c.x + Math.cos(a) * rr, tz = c.z + Math.sin(a) * rr;
              trees.push({ x: tx, z: tz, y: worldGround(tx, tz), h: 2.6 + rng() * 1.9, lean: rng() - 0.5 });
            }
          }
          var q = alloc(trees.map(function (t) { return t.h * t.h; }), n);
          for (i = 0; i < trees.length; i++) {
            var t = trees[i], sub = alloc([0.14, 0.86], q[i]);
            var segs = [t.x, t.y - 0.1, t.z,
              t.x + t.lean * 0.5, t.y + t.h * 0.55, t.z + t.lean * 0.3,
              0.16, 0.07, 1];
            G.spendSegs(rng, sub[0], segs, b.push, { mat: 'TRUNK@lim' });
            var tiers = alloc([0.42, 0.33, 0.25], sub[1]);
            for (k = 0; k < 3; k++) {
              var f = 0.30 + k * 0.24;
              gen.cone(rng, tiers[k], t.x + t.lean * 0.5 * f, t.y + t.h * f, t.z + t.lean * 0.3 * f,
                t.h * (0.30 - k * 0.055), t.h * (0.34 - k * 0.03), b.push,
                { mat: k === 2 ? 'PINE_HI@lim' : 'PINE@lim', cap: false });
            }
          }
        } },
      { name: 'stoneRing', weight: 7, shadow: true, zone: 'architecture', min: 0, importance: 1, fn: function (b, n, rng) {
          var rx = 21.0, rz = -13.5, R = 4.6, count = 9, i;
          var gy = worldGround(rx, rz) - 0.06;
          var q = alloc([0.62, 0.20, 0.18], n);
          var sq = alloc(new Array(count).fill(1), q[0]);
          for (i = 0; i < count; i++) {
            if (!sq[i]) continue;
            var a = (i / count) * TAU + 0.2;
            var px = rx + Math.cos(a) * R, pz = rz + Math.sin(a) * R;
            var hgt = 2.0 + ((i * 5) % 4) * 0.34;
            gen.box(rng, sq[i], px, worldGround(px, pz) + hgt * 0.5 - 0.1, pz,
              0.62, hgt, 0.34, -a + Math.PI / 2, b.push,
              { mat: i % 2 ? 'STONE_DK@lim' : 'STONE@lim' });
          }
          /* sunken altar in the middle */
          gen.box(rng, q[1], rx, gy + 0.30, rz, 1.9, 0.6, 1.2, 0.4, b.push, { mat: 'STONE@lim' });
          gen.cylinder(rng, q[2], rx, gy + 0.6, rz, 0.42, 0.30, 0.9, b.push, { mat: 'STONE_DK@lim' });
        } },
      { name: 'boulders', weight: 8, shadow: true, zone: 'dressing', min: 0, importance: 1, fn: function (b, n, rng) {
          var rocks = [], i, k;
          G.scatter(rng, 46, { cx: 0, cz: 0, radius: 50 }, {
            hfn: worldGround, slopeMin: 0.0, slopeMax: 0.55, density: 0.8,
            exclude: function (x, z) {
              if (roadDist(x, z) < 2.4) return true;
              if (lakeQ(x, z) < 1.3) return true;
              if (Math.hypot(x, z) > worldCoastRadius(Math.atan2(z, x)) - 2.0) return true;
              for (var r = 0; r < REGIONS.length; r++) {
                if (Math.hypot(x - REGIONS[r].cx, z - REGIONS[r].cz) <
                    REGIONS[r].scene.bounds.radius * 1.04) return true;
              }
              return false;
            }
          }, function (x, z, y) {
            rocks.push({ x: x, z: z, y: y, w: 0.35 + rng() * 0.85 });
            return true;
          });
          if (!rocks.length) rocks.push({ x: 6, z: 20, y: worldGround(6, 20), w: 0.6 });
          /* road-verge cairns: three stones stacked, one per waypoint */
          var cairnSpots = [[2.4, -9.5], [-9.5, 1.2], [9.8, 1.8], [-14.5, 7.0], [14.8, 7.6]];
          var stones = [];
          for (i = 0; i < cairnSpots.length; i++) {
            var gy = worldGround(cairnSpots[i][0], cairnSpots[i][1]);
            for (k = 0; k < 3; k++) {
              stones.push({ x: cairnSpots[i][0], z: cairnSpots[i][1], y: gy + 0.16 + k * 0.26,
                w: 0.44 - k * 0.12, seed: i * 11 + k });
            }
          }
          var q = alloc([0.62, 0.38], n);
          var rq = alloc(rocks.map(function (r) { return r.w * r.w; }), q[0]);
          for (i = 0; i < rocks.length; i++) {
            if (!rq[i]) continue;
            var r = rocks[i];
            G.erodedEllipsoid(rng, rq[i], [r.x, r.y + r.w * 0.28, r.z],
              [r.w * 1.15, r.w * 0.62, r.w * 0.9], b.push,
              { mat: i % 3 === 0 ? 'CLIFF@lim' : 'STONE_DK@lim', warp: 0.5, seed: i * 7 + 3 });
          }
          var sq = alloc(stones.map(function (s) { return s.w * s.w; }), q[1]);
          for (i = 0; i < stones.length; i++) {
            if (!sq[i]) continue;
            var s = stones[i];
            G.erodedEllipsoid(rng, sq[i], [s.x, s.y, s.z],
              [s.w * 1.2, s.w * 0.55, s.w], b.push,
              { mat: 'STONE@lim', warp: 0.35, seed: s.seed });
          }
        } },
      { name: 'far', weight: 6, zone: 'background', min: 0, importance: 1, fn: function (b, n, rng) {
          if (flags.far === false) return;
          var q = alloc([0.34, 0.26, 0.22, 0.18], n);
          gen.farRidge(rng, q[0], 78, -14, 28, 16, 219, b.push, { mat: 'FAR' });
          gen.farRidge(rng, q[1], 98, -16, 36, 22, 331, b.push, { mat: 'FAR' });
          gen.farRidge(rng, q[2], 124, -20, 46, 28, 409, b.push, { mat: 'FAR_DEEP' });
          gen.farRidge(rng, q[3], 152, -24, 58, 34, 517, b.push, { mat: 'FAR_DEEP' });
        } },
      { name: 'cloudsea', weight: 3, zone: 'background', min: 0, importance: 1, fn: function (b, n, rng) {
          if (flags.far === false) return;
          for (var i = 0; i < n; i++) {
            var a = rng() * TAU, r = 42 + Math.pow(rng(), 0.7) * 100;
            var y = -9.5 + (rng() - 0.5) * 3.2 + 2.0 * C.noise2(Math.cos(a) * 2.1, Math.sin(a) * 2.1, 613);
            b.push(Math.cos(a) * r, y, Math.sin(a) * r, 0, 1, 0, 'FAR_CLOUD', 1, 1);
          }
        } }
    );

    landsScene = {
      id: 'lands', label: 'LANDS BETWEEN', sub: 'THE THREE REALMS',
      epigraph: 'three ages share one ground.',
      /* Dusk, not midday. Top is a deep indigo the eye can rest in, the
         horizon is a dusky mauve that the sky shader warms only on the sun
         side, and the abyss below the continent is blue-black instead of
         brown — so the golden Erdtree is the only warm mass in the frame. */
      sky: { top: '#0a1024', horizon: '#5b4a5c', bottom: '#0c111f' },
      /* Cool extinction, warm in-scatter: distance drains toward blue-grey
         while the sun side still blooms amber. That split is what reads as
         atmosphere instead of a brown wash over the whole continent. */
      fog: { color: '#3b435e', scatterColor: '#f0b070', density: 0.0012, start: 22,
             height: { base: -2.0, density: 0.0012, falloff: 0.24, strength: 0.18 } },
      exposure: 1.22,
      grade: {
        whiteBalance: [1.03, 1.00, 0.96],
        shadowTint: [0.84, 0.92, 1.14],
        highlightTint: [1.10, 1.00, 0.86]
      },
      /* Low sun from the left and behind the continent: the old key was
         behind the camera (z +0.46) and 51 deg up, which lit every surface
         flat-on and left the frame without a shadow direction. This rakes
         across the plain, back-lights the tree and puts the horizon glow in
         frame behind the subject. Kept close to a pure side light (z -0.10)
         so camera-facing surfaces still catch key rather than going black. */
      light: (function () { var v = [0.29, 0.56, -0.78], l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; })(),
      lightCol: '#ffd9a0',
      sunUv: [0.46, 0.60],
      sunDisc: 0.15,
      /* Cooler, brighter sky fill: with a raking key the camera-facing sides
         of every tower and wall are in shade, and they need something to sit
         on or the continent reads as a silhouette against its own cloud sea. */
      ambient: '#98a0bc',
      /* The continent's span (>70) forces the bake field to res 1.0, and at
         that coarseness the terrain's own density leaks into the voxel
         above it, so every ground point reads its own surface as an
         occluder. That is what crushed the plain to ~7% of its albedo on
         the GPU bake (CPU: 207,171,106 vs GPU: 51,43,40). Easing the AO
         restores the terrain without touching the field resolution. */
      aoAmt: 0.40,
      shaft: 0.05,
      /* A pale moon low on the right balances the sun-side glow on the left
         and gives the thin sky strip in the region shots something to hold. */
      moon: { dir: [0.62, 0.191, -0.76], size: 0.046, color: '#dfe6ff', i: 0.50 },
      weather: { mossColor: '#4f563d', dustColor: '#b59a72', dust: 0.08 },
      wetness: wetnessFn,
      camera: { yaw: 0.0, pitch: 0.24, dist: 110, target: [0, 6.0, -4] },
      bounds: { cx: 0, cz: -3, radius: 55, yMin: -4.2, yMax: 30.0 },
      coastRadius: worldCoastRadius,
      ground: worldGround, terrainMat: worldTerrainMat,
      anchors: {
        hero: [0, 4, -4], ground: [0, 0, 0], erdtree: [0, 8, -30],
        limgrave: [limgrave.anchors.castle[0] - 31, limgrave.anchors.castle[1], limgrave.anchors.castle[2] + 17],
        caelid: [caelid.anchors.tree[0] + 31, caelid.anchors.tree[1], caelid.anchors.tree[2] + 18]
      },
      zones: ['hero', 'terrain', 'architecture', 'dressing', 'atmosphere', 'background'],
      detail: { defaultWeight: 1.2, minDensity: 0.25 },
      macroStats: { primitives: 18, prepMs: 0 },
      prepare: prepare,
      macro: macroFn,
      shots: {
        /* Target raised 1.5 -> 6.0: the continent was sitting above the
           frame centre with a third of the picture spent on empty cloud sea
           underneath it, and the taller Erdtree had no headroom. */
        overview: { yaw: 0.0, pitch: 0.24, dist: 110, target: [0, 6.0, -4], padding: 0.03, focus: 'hero', fit: true },
        /* dist 50 -> 64 and target 7.2 -> 12.5: the crown now tops out near
           y 28 and was cut off at the frame edge. */
        /* yaw -0.60 -> -0.30: at dist 64 the old yaw put the eye inside
           Limgrave and the keep's roof filled the right foreground. */
        erdtree: { yaw: -0.30, pitch: 0.05, dist: 62, target: [0, 12.5, -30], padding: 0.10, focus: 'erdtree', fit: false },
        limgrave: { yaw: 1.02, pitch: 0.17, dist: 40, target: [-29.5, 4.8, 16.5], padding: 0.10, focus: 'limgrave', fit: false },
        caelid: { yaw: 0.92, pitch: 0.20, dist: 39, target: [30.8, 4.0, 18.2], padding: 0.10, focus: 'caelid', fit: false }
      },
      palette: ['#07060d', '#11101a', '#1b1824', '#2a2330', '#41303b', '#5a3a38',
                '#6b4a3c', '#82694a', '#9e875e', '#c1a66e', '#dcc283', '#f2dda3',
                '#fff1c7', '#7a8490', '#4d5868', '#a9664c'],
      mats: mats,
      emit: emit
    };
    return landsScene;
  })();

  export var sdf = {
    gen: gen,
    scenes: { erdtree: erdTree, limgrave: limgrave, caelid: caelid, lands: lands },
    order: ['erdtree', 'limgrave', 'caelid', 'lands']
  };
