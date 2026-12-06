/* geometry.js — deterministic, reusable procedural geometry primitives.
   No scene-specific art parameters live here. All generators emit finite,
   unit-normal points and terminate with fixed upper bounds. */
  import { C } from '../core/index.js';
  var TAU = C.TAU;

  function alloc(sizes, n) {
    var i, sum = 0;
    for (i = 0; i < sizes.length; i++) sum += Math.max(0, sizes[i]);
    if (sum <= 0) sum = sizes.length || 1;
    var out = [], acc = 0, frac = [];
    for (i = 0; i < sizes.length; i++) {
      var v = n * (sum === sizes.length ? 1 : Math.max(0, sizes[i])) / sum;
      var f = Math.floor(v);
      out.push(f);
      acc += f;
      frac.push({ i: i, f: v - f });
    }
    frac.sort(function (a, b) { return b.f - a.f; });
    for (i = 0; i < n - acc; i++) out[frac[i % frac.length].i]++;
    return out;
  }

  function localRng(realm, seed, path) {
    return C.mulberry32(C.fnv1a(String(realm) + '|' + String(seed) + '|' + String(path)));
  }

  function lds(rng) {
    var ox = rng(), oy = rng(), i = 0;
    return function (out) {
      i++;
      var u = ox + i * 0.7548776662466927, v = oy + i * 0.5698402909980532;
      out[0] = u - Math.floor(u); out[1] = v - Math.floor(v);
      return out;
    };
  }

  function basis(dx, dy, dz) {
    var l = Math.hypot(dx, dy, dz) || 1;
    dx /= l; dy /= l; dz /= l;
    var px = 0, py = 1, pz = 0;
    if (Math.abs(dy) > 0.92) { px = 1; py = 0; pz = 0; }
    var vx = dy * pz - dz * py, vy = dz * px - dx * pz, vz = dx * py - dy * px;
    var vl = Math.hypot(vx, vy, vz) || 1;
    vx /= vl; vy /= vl; vz /= vl;
    return {
      ux: vx, uy: vy, uz: vz,
      wx: vy * dz - vz * dy,
      wy: vz * dx - vx * dz,
      wz: vx * dy - vy * dx
    };
  }

  function sphereDir(rng) {
    var u = rng() * 2 - 1, a = rng() * TAU, s = Math.sqrt(Math.max(0, 1 - u * u));
    return [s * Math.cos(a), u, s * Math.sin(a)];
  }

  /* points: flat [x,y,z]*, radii: per-control-point radius (used for budget). */
  function sweep(rng, n, points, radii, push, o) {
    o = o || {};
    if (!(n > 0) || !points || points.length < 6) return 0;
    var count = Math.floor(points.length / 3), sizes = [], i;
    var rs = radii || [];
    for (i = 0; i < count - 1; i++) {
      var ax = points[i * 3], ay = points[i * 3 + 1], az = points[i * 3 + 2];
      var bx = points[(i + 1) * 3], by = points[(i + 1) * 3 + 1], bz = points[(i + 1) * 3 + 2];
      var len = Math.hypot(bx - ax, by - ay, bz - az);
      var rr = ((radii ? (rs[i] || 0) : 0.1) + (radii ? (rs[i + 1] || 0) : 0.1)) * 0.5;
      sizes.push(Math.max(1e-6, len * Math.max(1e-4, rr)));
    }
    var quota = alloc(sizes, n), mat = o.mat || 'ROCK', made = 0;
    for (i = 0; i < count - 1 && made < n; i++) {
      var q = quota[i];
      if (!q) continue;
      var x0 = points[i * 3], y0 = points[i * 3 + 1], z0 = points[i * 3 + 2];
      var x1 = points[(i + 1) * 3], y1 = points[(i + 1) * 3 + 1], z1 = points[(i + 1) * 3 + 2];
      var tx = x1 - x0, ty = y1 - y0, tz = z1 - z0;
      var b = basis(tx, ty, tz);
      var r0 = radii ? (rs[i] || 0) : 0.1, r1 = radii ? (rs[i + 1] || 0) : 0.1;
      var s = lds(rng), uv = [0, 0];
      for (var j = 0; j < q; j++) {
        s(uv);
        var t = uv[0];
        var a = uv[1] * TAU, ca = Math.cos(a), sa = Math.sin(a);
        var rad = r0 + (r1 - r0) * t;
        var nx = b.ux * ca + b.wx * sa;
        var ny = b.uy * ca + b.wy * sa;
        var nz = b.uz * ca + b.wz * sa;
        var nl = 1 / (Math.hypot(nx, ny, nz) || 1);
        push(x0 + tx * t + nx * rad, y0 + ty * t + ny * rad, z0 + tz * t + nz * rad,
          nx * nl, ny * nl, nz * nl, mat, 1, 1);
        made++;
        if (made >= n) break;
      }
    }
    return made;
  }

  function erodedEllipsoid(rng, n, center, radii, push, o) {
    o = o || {};
    if (!(n > 0)) return 0;
    var cx = center[0], cy = center[1], cz = center[2];
    var rx = Math.max(1e-5, radii[0]), ry = Math.max(1e-5, radii[1]), rz = Math.max(1e-5, radii[2]);
    var warp = o.warp || 0, seed = o.seed || 0, mat = o.mat || 'ROCK';
    for (var i = 0; i < n; i++) {
      var d = sphereDir(rng);
      var baseX = cx + d[0] * rx, baseY = cy + d[1] * ry, baseZ = cz + d[2] * rz;
      var grain = C.fbm2(baseX * 0.47 + seed * 0.31, baseZ * 0.43 - seed * 0.17, 43, 3);
      var notch = C.snoise2(baseY * 0.73 - seed * 0.11, baseX * 0.61 + baseZ * 0.29, 97);
      var k = 1 + warp * (grain * 0.34 + notch * 0.16);
      if (k < 0.35) k = 0.35;
      var x = cx + d[0] * rx * k, y = cy + d[1] * ry * k, z = cz + d[2] * rz * k;
      var nx = d[0] / rx, ny = d[1] / ry, nz = d[2] / rz;
      var nl = 1 / (Math.hypot(nx, ny, nz) || 1);
      push(x, y, z, nx * nl, ny * nl, nz * nl, mat, 1, 1);
    }
    return n;
  }

  function insideOpening(openings, x, y) {
    if (!openings) return false;
    for (var i = 0; i < openings.length; i++) {
      var op = openings[i];
      var hw = op.w * 0.5, hh = op.h * 0.5;
      if (Math.abs(x - op.u) > hw || Math.abs(y - op.v) > hh) continue;
      if (op.arch && y > op.v) {
        var k = Math.max(0, 1 - Math.pow((y - op.v) / Math.max(hh, 1e-6), 2));
        if (Math.abs(x - op.u) <= hw * Math.sqrt(k)) return true;
        continue;
      }
      return true;
    }
    return false;
  }

  function ruinedWall(rng, n, origin, width, height, thickness, yaw, push, o) {
    o = o || {};
    if (!(n > 0) || !(width > 1e-5) || !(height > 1e-5) || !(thickness > 1e-5)) return 0;
    var hw = width * 0.5, ht = thickness * 0.5;
    var areas = [width * height, width * height, height * thickness, height * thickness,
      width * thickness * 0.12, width * thickness];
    var total = areas[0] + areas[1] + areas[2] + areas[3] + areas[4] + areas[5];
    var ca = Math.cos(yaw || 0), sa = Math.sin(yaw || 0);
    var mat = o.mat || 'STONE', damage = o.damage === undefined ? 0 : o.damage;
    var openings = o.openings || [];
    var pickOff = rng(), S = [], uv = [0, 0], f;
    for (f = 0; f < 6; f++) S[f] = lds(rng);
    function capAt(lx) {
      if (damage <= 0) return height;
      var ed = 0.5 + 0.5 * C.snoise2(lx * 0.33, 7.1, 53);
      return height - damage * height * (0.06 + 0.38 * ed);
    }
    var made = 0, maxAttempts = n * 80 + 256;
    for (var i = 1; made < n && i <= maxAttempts; i++) {
      var pick = ((pickOff + i * 0.6180339887) % 1) * total, face;
      for (face = 0; face < 5; face++) { pick -= areas[face]; if (pick <= 0) break; }
      S[face](uv);
      var lx, ly, lz, nx = 0, ny = 0, nz = 0;
      if (face < 2)        { lx = (uv[0] * 2 - 1) * hw; ly = uv[1] * height; lz = face === 0 ? ht : -ht; nz = face === 0 ? 1 : -1; }
      else if (face < 4)   { lx = face === 2 ? hw : -hw; ly = uv[0] * height; lz = (uv[1] * 2 - 1) * ht; nx = face === 2 ? 1 : -1; }
      else if (face === 4) { lx = (uv[0] * 2 - 1) * hw; ly = 0; lz = (uv[1] * 2 - 1) * ht; ny = -1; }
      else                 { lx = (uv[0] * 2 - 1) * hw; ly = capAt(lx); lz = (uv[1] * 2 - 1) * ht; ny = 1; }
      if (face < 4 && ly > capAt(lx)) continue;
      if (insideOpening(openings, lx, ly)) continue;
      var ps = o.phase === undefined ? 0 : o.phase;
      push(origin[0] + lx * ca + lz * sa,
        origin[1] + ly,
        origin[2] - lx * sa + lz * ca,
        nx * ca + nz * sa, ny, -nx * sa + nz * ca,
        mat, 1, 1, 0, ps);
      made++;
    }
    return made;
  }

  function branchTree(rng, o) {
    o = o || {};
    var root = o.root || [0, 0, 0];
    var d0 = o.dir || [0, 1, 0];
    var dl = Math.hypot(d0[0], d0[1], d0[2]) || 1;
    var dir = [d0[0] / dl, d0[1] / dl, d0[2] / dl];
    var depth = Math.max(0, Math.min(5, o.depth === undefined ? 3 : o.depth | 0));
    var kids = Math.max(1, Math.min(6, o.kids === undefined ? 3 : o.kids | 0));
    var tilt = o.tilt === undefined ? 0.7 : o.tilt;
    var len = Math.max(1e-5, o.len || 1);
    var rad = Math.max(1e-5, o.rad || 0.2);
    var lenDecay = o.lenDecay === undefined ? 0.72 : o.lenDecay;
    var radDecay = o.radDecay === undefined ? 0.62 : o.radDecay;
    var upBias = o.upBias === undefined ? 0.18 : o.upBias;
    var droop = o.droop === undefined ? 0.03 : o.droop;
    var maxSegments = Math.max(1, Math.min(2000, o.maxSegments || 2000));
    var segs = [], tips = [];

    function grow(x, y, z, dx, dy, dz, length, radius, level) {
      if (segs.length / 9 >= maxSegments) return;
      var ex = x + dx * length, ey = y + dy * length, ez = z + dz * length;
      var r1 = Math.max(1e-5, radius * radDecay);
      var weight = Math.max(1e-6, length * (radius + r1) * Math.PI);
      segs.push(x, y, z, ex, ey, ez, radius, r1, weight);
      if (level <= 0) {
        tips.push(ex, ey, ez, r1);
        return;
      }
      var b = basis(dx, dy, dz);
      for (var i = 0; i < kids; i++) {
        if (segs.length / 9 >= maxSegments) return;
        var a = rng() * TAU, ca = Math.cos(a), sa = Math.sin(a);
        var t = tilt * (0.45 + rng() * 0.55);
        var nx = dx + (b.ux * ca + b.wx * sa) * t;
        var ny = dy + (b.uy * ca + b.wy * sa) * t + upBias;
        var nz = dz + (b.uz * ca + b.wz * sa) * t - droop;
        var nl = Math.hypot(nx, ny, nz) || 1;
        grow(ex, ey, ez, nx / nl, ny / nl, nz / nl,
          Math.max(1e-5, length * lenDecay * (0.84 + rng() * 0.26)),
          r1, level - 1);
      }
    }

    grow(root[0], root[1], root[2], dir[0], dir[1], dir[2], len, rad, depth);
    return { segs: segs, tips: tips };
  }

  function spendSegs(rng, n, segs, push, o) {
    o = o || {};
    if (!(n > 0) || !segs || segs.length < 9) return 0;
    var count = Math.floor(segs.length / 9), sizes = [], i;
    for (i = 0; i < count; i++) sizes.push(Math.max(1e-6, segs[i * 9 + 8]));
    var quotas = alloc(sizes, n), mat = o.mat || 'ROCK', made = 0;
    for (i = 0; i < count && made < n; i++) {
      var q = quotas[i];
      if (!q) continue;
      var base = i * 9;
      var ax = segs[base], ay = segs[base + 1], az = segs[base + 2];
      var bx = segs[base + 3], by = segs[base + 4], bz = segs[base + 5];
      var tx = bx - ax, ty = by - ay, tz = bz - az;
      var b = basis(tx, ty, tz);
      var s = lds(rng), uv = [0, 0];
      for (var j = 0; j < q; j++) {
        s(uv);
        var t = uv[0], ang = uv[1] * TAU, ca = Math.cos(ang), sa = Math.sin(ang);
        var radius = segs[base + 6] + (segs[base + 7] - segs[base + 6]) * t;
        var nx = b.ux * ca + b.wx * sa;
        var ny = b.uy * ca + b.wy * sa;
        var nz = b.uz * ca + b.wz * sa;
        push(ax + tx * t + nx * radius, ay + ty * t + ny * radius, az + tz * t + nz * radius,
          nx, ny, nz, mat, 1, 1);
        made++;
        if (made >= n) break;
      }
    }
    return made;
  }

  function scatter(rng, n, region, rules, place) {
    if (!(n > 0)) return 0;
    var cx = region.cx || 0, cz = region.cz || 0, radius = Math.max(1e-9, region.radius || 1);
    var hfn = rules.hfn || function () { return 0; };
    var slopeMin = rules.slopeMin === undefined ? 0 : rules.slopeMin;
    var slopeMax = rules.slopeMax === undefined ? 1 : rules.slopeMax;
    var density = rules.density === undefined ? 1 : rules.density;
    var exclude = rules.exclude || function () { return false; };
    var made = 0, phase = 0, tries = 0;
    var maxTries = Math.max(256, n * 80);

    while (made < n && tries++ < maxTries) {
      if (tries > maxTries * 0.55) phase = 2;
      else if (tries > maxTries * 0.25) phase = 1;

      var a = rng() * TAU, rr = Math.sqrt(rng()) * radius;
      var x = cx + Math.cos(a) * rr, z = cz + Math.sin(a) * rr;
      if (exclude(x, z)) continue;
      var y = hfn(x, z);
      var e = 0.08;
      var gx = (hfn(x + e, z) - hfn(x - e, z)) / (2 * e);
      var gz = (hfn(x, z + e) - hfn(x, z - e)) / (2 * e);
      var slope = Math.atan(Math.hypot(gx, gz)) / (Math.PI * 0.5);

      if (phase === 0) {
        if (slope < slopeMin || slope > slopeMax) continue;
        if (rng() > density) continue;
      } else if (phase === 1) {
        if (rng() > Math.max(density, 0.25)) continue;
      }

      if (place(x, z, y, slope)) made++;
    }
    return made;
  }

  export var geometry = {
    localRng: localRng,
    lds: lds,
    sweep: sweep,
    erodedEllipsoid: erodedEllipsoid,
    ruinedWall: ruinedWall,
    branchTree: branchTree,
    spendSegs: spendSegs,
    scatter: scatter,
    alloc: alloc
  };

export { localRng, lds, sweep, erodedEllipsoid, ruinedWall, branchTree, spendSegs, scatter, alloc };
