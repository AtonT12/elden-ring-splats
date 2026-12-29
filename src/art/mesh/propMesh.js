/* propMesh.js — the slice's two props at the shared slice.js coordinates:
   one boulder (displaced icosphere) and one dead tree (trunk + branch tubes,
   no canopy). Direct parametric meshes appended to the caller's builder;
   all randomness comes from the caller's meshRng stream.

   Boulder: icosahedron subdivided 3x (642 shared vertices, 1280 tris),
   squashed vertically, displaced radially by a smooth trig + fbm signal
   (the erodedEllipsoid idea from geometry.js, sampled on sphere directions),
   bottom clamped just below scene.ground so it sits sunk, not floating.
   Normals are area-weighted averages of the displaced faces, re-oriented
   to point away from the boulder centre; winding is CCW from outside.

   Tree: shared-ring tubes (10 segments around, ring vertices shared between
   adjacent quads). Trunk tapers from TRUNK.radius (with a root flare) to
   ~40% at TRUNK.height; 4 branches fork from inside the trunk at increasing
   heights, angle outward/upward with a slight up-bend, taper to a tip cone.
   Tube basis is right-handed (U x V = T), so quad(ring j, ring j+1,
   next ring j+1, next ring j) winds CCW seen from outside. */

import { ROCK, TRUNK } from './slice.js';
import { C } from '../../core/index.js';
import { VARY } from '../../gen/bakeTerms.js';

/* Mean of the splat bake's albedo-variation factor (gen/bakeCPU.js), applied
   to hand-authored mesh albedo so props sit at the splat world's exposure. */
const ALBEDO_MEAN = VARY.base;

const TAU = C.TAU;
const clamp = C.clamp;
const lerp = C.lerp;

function norm3(x, y, z) {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

/* ---------- boulder ---------- */

function buildBoulder(B, scene, rng) {
  // Icosahedron vertices; faces are the triples at minimum edge distance.
  const t = (1 + Math.sqrt(5)) / 2;
  const unit = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]
  ].map((v) => norm3(v[0], v[1], v[2]));

  let minD2 = Infinity;
  for (let i = 0; i < unit.length; i++) {
    for (let j = i + 1; j < unit.length; j++) {
      const dx = unit[i][0] - unit[j][0], dy = unit[i][1] - unit[j][1], dz = unit[i][2] - unit[j][2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < minD2) minD2 = d2;
    }
  }
  let faces = [];
  for (let i = 0; i < unit.length; i++) {
    for (let j = i + 1; j < unit.length; j++) {
      for (let k = j + 1; k < unit.length; k++) {
        let ok = true;
        const pairs = [[i, j], [i, k], [j, k]];
        for (let p = 0; p < 3 && ok; p++) {
          const a = unit[pairs[p][0]], b = unit[pairs[p][1]];
          const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
          if (dx * dx + dy * dy + dz * dz > minD2 * 1.05) ok = false;
        }
        if (ok) faces.push([i, j, k]);
      }
    }
  }
  // Orient each face CCW seen from outside (normal toward its centroid).
  for (const f of faces) {
    const a = unit[f[0]], b = unit[f[1]], c = unit[f[2]];
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * (a[0] + b[0] + c[0]) + ny * (a[1] + b[1] + c[1]) + nz * (a[2] + b[2] + c[2]) < 0) {
      const tmp = f[1]; f[1] = f[2]; f[2] = tmp;
    }
  }

  // Subdivide 3x with shared midpoints: 12 -> 42 -> 162 -> 642 vertices.
  for (let iter = 0; iter < 3; iter++) {
    const cache = new Map();
    const mid = (a, b) => {
      const key = a < b ? a * 4096 + b : b * 4096 + a;
      let m = cache.get(key);
      if (m === undefined) {
        const va = unit[a], vb = unit[b];
        m = unit.length;
        unit.push(norm3(va[0] + vb[0], va[1] + vb[1], va[2] + vb[2]));
        cache.set(key, m);
      }
      return m;
    };
    const next = [];
    for (const f of faces) {
      const ab = mid(f[0], f[1]), bc = mid(f[1], f[2]), ca = mid(f[2], f[0]);
      next.push([f[0], ab, ca], [f[1], bc, ab], [f[2], ca, bc], [ab, bc, ca]);
    }
    faces = next;
  }

  // Displacement / shape parameters, all from the supplied rng stream.
  const phaseA = rng() * TAU, phaseB = rng() * TAU;
  const offA = rng() * 20 - 10, offB = rng() * 20 - 10;
  const offC = rng() * 20 - 10, offD = rng() * 20 - 10;
  const seed1 = Math.floor(rng() * 1000), seed2 = Math.floor(rng() * 1000);
  const rx = ROCK.radius * (1.02 + rng() * 0.12);
  const rz = ROCK.radius * (0.90 + rng() * 0.14);
  const ry = ROCK.radius * (0.62 + rng() * 0.10); // vertical squash
  const yaw = rng() * TAU;
  const cy = Math.cos(yaw), sy = Math.sin(yaw);

  const g0 = scene.ground(ROCK.x, ROCK.z);
  const centre = [ROCK.x, g0 + ry * 0.72, ROCK.z];
  const clipY = g0 - 0.22; // sunk/clipped bottom: never floats, just buried

  const n = unit.length;
  const pos = new Float64Array(n * 3);
  const grey = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const u = unit[i];
    const w1 = Math.sin(u[0] * 3.0 + u[1] * 2.1 - u[2] * 1.7 + phaseA);
    const w2 = Math.sin(-u[0] * 4.7 + u[1] * 3.3 + u[2] * 2.9 + phaseB);
    const n1 = C.fbm2(u[0] * 1.9 + offA, u[2] * 1.9 + u[1] * 1.4 + offB, seed1, 3);
    const n2 = C.snoise2(u[1] * 3.1 + offC, u[0] * 2.7 - u[2] * 3.4 + offD, seed2);
    let disp = 1 + 0.11 * w1 + 0.07 * w2 + 0.13 * n1 + 0.05 * n2;
    disp = clamp(disp, 0.74, 1.26);
    const lx = u[0] * rx * disp, ly = u[1] * ry * disp, lz = u[2] * rz * disp;
    pos[i * 3] = ROCK.x + lx * cy + lz * sy;
    pos[i * 3 + 1] = Math.max(centre[1] + ly, clipY);
    pos[i * 3 + 2] = ROCK.z - lx * sy + lz * cy;
    // Crevices (low displacement) read darker; range kept inside ~0.3..0.5.
    grey[i] = clamp(0.40 + (disp - 1) * 0.35 + n2 * 0.035 + n1 * 0.02, 0.32, 0.48);
  }

  // Smooth normals from the displaced geometry; re-orient faces outward first.
  const nrm = new Float64Array(n * 3);
  for (const f of faces) {
    const ia = f[0] * 3, ib = f[1] * 3, ic = f[2] * 3;
    let ux = pos[ib] - pos[ia], uy = pos[ib + 1] - pos[ia + 1], uz = pos[ib + 2] - pos[ia + 2];
    let vx = pos[ic] - pos[ia], vy = pos[ic + 1] - pos[ia + 1], vz = pos[ic + 2] - pos[ia + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const gx = (pos[ia] + pos[ib] + pos[ic]) / 3 - centre[0];
    const gy = (pos[ia + 1] + pos[ib + 1] + pos[ic + 1]) / 3 - centre[1];
    const gz = (pos[ia + 2] + pos[ib + 2] + pos[ic + 2]) / 3 - centre[2];
    if (nx * gx + ny * gy + nz * gz < 0) {
      const tmp = f[1]; f[1] = f[2]; f[2] = tmp;
      nx = -nx; ny = -ny; nz = -nz;
    }
    nrm[ia] += nx; nrm[ia + 1] += ny; nrm[ia + 2] += nz;
    nrm[ib] += nx; nrm[ib + 1] += ny; nrm[ib + 2] += nz;
    nrm[ic] += nx; nrm[ic + 1] += ny; nrm[ic + 2] += nz;
  }

  for (let i = 0; i < n; i++) {
    const i3 = i * 3;
    let nx = nrm[i3], ny = nrm[i3 + 1], nz = nrm[i3 + 2];
    const l = Math.hypot(nx, ny, nz);
    if (l > 1e-12) { nx /= l; ny /= l; nz /= l; }
    else { const d = norm3(pos[i3] - centre[0], pos[i3 + 1] - centre[1], pos[i3 + 2] - centre[2]); nx = d[0]; ny = d[1]; nz = d[2]; }
    const g = grey[i];
    B.vert(pos[i3], pos[i3 + 1], pos[i3 + 2], nx, ny, nz,
      clamp(g * 1.03, 0.30, 0.50) * ALBEDO_MEAN, g * ALBEDO_MEAN, clamp(g * 0.96, 0.30, 0.50) * ALBEDO_MEAN);
  }
  for (const f of faces) B.tri(f[0], f[1], f[2]);
}

/* ---------- tree tubes ---------- */

function barkColour(seedOff) {
  return (x, y, z, nx, ny, nz) => {
    void ny;
    const n1 = C.snoise2(x * 1.8 + z * 0.9 + seedOff, y * 2.2 + nz * 1.7 + seedOff * 0.37, 611);
    const n2 = C.snoise2(z * 3.1 - x * 1.2, y * 4.0 + nx * 2.0, 977);
    const s = clamp(0.165 + 0.030 * n1 + 0.015 * n2, 0.135, 0.195);
    return [clamp(s * 1.12, 0.12, 0.22) * ALBEDO_MEAN, clamp(s * 0.97, 0.12, 0.22) * ALBEDO_MEAN,
            clamp(s * 0.80, 0.12, 0.22) * ALBEDO_MEAN];
  };
}

/* Shared-ring tube. Basis (U,V,T) right-handed: U = ref projected off T,
   V = T x U, so U x V = T and ring angle increases U -> V. With that,
   quad(ring i j, ring i j+1, ring i+1 j+1, ring i+1 j) faces outward. */
function addTube(B, centres, radii, seg, colourAt, capStart, tipLen) {
  const rings = centres.length;
  const tangents = centres.map((c, i) => {
    const a = centres[Math.max(0, i - 1)], b = centres[Math.min(rings - 1, i + 1)];
    return norm3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  });
  const ringIdx = [];
  for (let i = 0; i < rings; i++) {
    const T = tangents[i];
    const ref = Math.abs(T[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const d = ref[0] * T[0] + ref[1] * T[1] + ref[2] * T[2];
    const U = norm3(ref[0] - d * T[0], ref[1] - d * T[1], ref[2] - d * T[2]);
    const V = [T[1] * U[2] - T[2] * U[1], T[2] * U[0] - T[0] * U[2], T[0] * U[1] - T[1] * U[0]];
    const row = [];
    for (let j = 0; j < seg; j++) {
      const th = (j / seg) * TAU, ca = Math.cos(th), sa = Math.sin(th);
      const nx = U[0] * ca + V[0] * sa, ny = U[1] * ca + V[1] * sa, nz = U[2] * ca + V[2] * sa;
      const x = centres[i][0] + nx * radii[i];
      const y = centres[i][1] + ny * radii[i];
      const z = centres[i][2] + nz * radii[i];
      const col = colourAt(x, y, z, nx, ny, nz);
      row.push(B.vert(x, y, z, nx, ny, nz, col[0], col[1], col[2]));
    }
    ringIdx.push(row);
  }
  for (let i = 0; i < rings - 1; i++) {
    for (let j = 0; j < seg; j++) {
      const j1 = (j + 1) % seg;
      B.quad(ringIdx[i][j], ringIdx[i][j1], ringIdx[i + 1][j1], ringIdx[i + 1][j]);
    }
  }
  if (capStart) {
    const T = tangents[0];
    const c = [centres[0][0] - T[0] * 0.05, centres[0][1] - T[1] * 0.05, centres[0][2] - T[2] * 0.05];
    const col = colourAt(c[0], c[1], c[2], -T[0], -T[1], -T[2]);
    const apex = B.vert(c[0], c[1], c[2], -T[0], -T[1], -T[2], col[0], col[1], col[2]);
    for (let j = 0; j < seg; j++) {
      const j1 = (j + 1) % seg;
      B.tri(ringIdx[0][j1], ringIdx[0][j], apex);
    }
  }
  if (tipLen > 0) {
    const T = tangents[rings - 1];
    const c = [centres[rings - 1][0] + T[0] * tipLen, centres[rings - 1][1] + T[1] * tipLen, centres[rings - 1][2] + T[2] * tipLen];
    const col = colourAt(c[0], c[1], c[2], T[0], T[1], T[2]);
    const apex = B.vert(c[0], c[1], c[2], T[0], T[1], T[2], col[0], col[1], col[2]);
    for (let j = 0; j < seg; j++) {
      const j1 = (j + 1) % seg;
      B.tri(ringIdx[rings - 1][j], ringIdx[rings - 1][j1], apex);
    }
  }
}

function buildTree(B, scene, rng) {
  const groundY = scene.ground(TRUNK.x, TRUNK.z);
  const leanAz = rng() * TAU;
  const leanAmt = 0.18 + rng() * 0.30;
  const wigglePhase = rng() * TAU;
  const barkSeed = rng() * 37;
  const colourAt = barkColour(barkSeed);

  const trunkCentre = (h) => {
    const tt = clamp(h, 0, 1);
    const lean = leanAmt * tt * tt;
    return [
      TRUNK.x + Math.cos(leanAz) * lean + 0.05 * Math.sin(tt * 4.2 + wigglePhase) * tt,
      groundY + h * TRUNK.height,
      TRUNK.z + Math.sin(leanAz) * lean + 0.05 * Math.cos(tt * 3.7 + wigglePhase) * tt
    ];
  };
  // Base flare -> linear taper to 40% of TRUNK.radius at the top.
  const trunkRadiusAt = (h) => {
    const tt = clamp(h, 0, 1);
    return TRUNK.radius * (1 - 0.6 * tt) * (1 + 0.35 * Math.exp(-tt * 5));
  };

  const SEG = 10;
  const ringHs = [-0.18 / TRUNK.height, 0.12, 0.32, 0.52, 0.70, 0.86, 1.0];
  addTube(B, ringHs.map(trunkCentre), ringHs.map(trunkRadiusAt), SEG, colourAt, true, 0.07);

  // 4 branches at increasing heights, spaced in azimuth, tilting up/outward.
  const az0 = rng() * TAU;
  for (let i = 0; i < 4; i++) {
    const f = 0.44 + i * 0.145 + rng() * 0.05;
    const az = az0 + i * (TAU / 4) + (rng() - 0.5) * 0.6;
    const tilt = clamp(lerp(1.08, 0.52, i / 3) + (rng() - 0.5) * 0.16, 0.35, 1.2);
    const len = (2.3 - i * 0.28) * (0.9 + rng() * 0.25);
    const r0 = trunkRadiusAt(f) * (0.55 - i * 0.03);
    const upBend = 0.10 + rng() * 0.14;
    const sideBend = (rng() - 0.5) * 0.35;

    const dir = [Math.sin(tilt) * Math.cos(az), Math.cos(tilt), Math.sin(tilt) * Math.sin(az)];
    const side = [-Math.sin(az), 0, Math.cos(az)];
    const start = trunkCentre(f); // on the trunk axis: fork tube grows out of the trunk
    const ts = [0, 0.28, 0.55, 0.8, 1.0];
    const centres = ts.map((tt) => [
      start[0] + dir[0] * len * tt + side[0] * sideBend * len * tt * tt,
      start[1] + dir[1] * len * tt + upBend * len * tt * tt,
      start[2] + dir[2] * len * tt + side[2] * sideBend * len * tt * tt
    ]);
    const radii = ts.map((tt) => Math.max(0.016, r0 * (1 - 0.88 * tt)));
    addTube(B, centres, radii, SEG, colourAt, false, 0.18);
  }
}

export function buildPropMesh(B, { scene, rng }) {
  buildBoulder(B, scene, rng);
  buildTree(B, scene, rng);
}
