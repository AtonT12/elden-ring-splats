/* archMesh.js — ruined wall + round tower for the Limgrave slice, as direct
   parametric block masonry appended to a caller-owned meshBuilder.
   Flat per-face normals, one weathered stone colour per block (rng-driven),
   no textures/UVs. All randomness comes from the caller-supplied rng stream. */
import { VARY } from '../../gen/bakeTerms.js';
import { WALL, TOWER } from './slice.js';

/* The splat bake scales every varying material's albedo by VARY.base + noise
   (gen/bakeCPU.js). Hand-authored mesh albedo takes the noise's mean so the
   mesh sits at the splat world's exposure. */
const ALBEDO_MEAN = VARY.base;

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

/* Linear grey ~0.39..0.59 with a warm/cool lean. */
function stoneColor(rng) {
  const base = 0.42 + rng() * 0.14;
  const warm = (rng() - 0.5) * 0.06;
  return [clamp(base + warm, 0.35, 0.62) * ALBEDO_MEAN,
          clamp(base + warm * 0.35, 0.35, 0.62) * ALBEDO_MEAN,
          clamp(base - warm * 0.65, 0.35, 0.62) * ALBEDO_MEAN];
}

/* Quad given in CCW order seen from outside; emits 4 verts with the flat
   per-face normal implied by that winding. Skips degenerate quads. */
function face(B, a, b, c, d, col) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  if (!(len > 1e-9)) return;
  nx /= len; ny /= len; nz /= len;
  const i0 = B.vert(a[0], a[1], a[2], nx, ny, nz, col[0], col[1], col[2]);
  const i1 = B.vert(b[0], b[1], b[2], nx, ny, nz, col[0], col[1], col[2]);
  const i2 = B.vert(c[0], c[1], c[2], nx, ny, nz, col[0], col[1], col[2]);
  const i3 = B.vert(d[0], d[1], d[2], nx, ny, nz, col[0], col[1], col[2]);
  B.quad(i0, i1, i2, i3);
}

export function buildArchMesh(B, { scene, rng }) {
  /* ---------------- ruined wall ----------------
     Coarse block grid (10 cols x 5 rows) with a jagged top profile from a
     clamped random walk, plus two enclosed breaches: one 1x2 hole and one
     1x1 hole, forced to full height so the blocks above them survive as
     lintels. Node positions (along-length, course height, face offset) are
     jittered once and shared by neighbouring blocks, so courses stay aligned
     while edges read irregular. */
  {
    const NCOLS = 10, NROWS = 5;
    const dx = WALL.x1 - WALL.x0, dz = WALL.z1 - WALL.z0;
    const L = Math.hypot(dx, dz);
    const dirx = dx / L, dirz = dz / L;
    const perpx = -dirz, perpz = dirx;
    const blockLen = L / NCOLS, rowH = WALL.height / NROWS;

    const sNode = [], gyNode = [], frontOff = [], backOff = [];
    for (let c = 0; c <= NCOLS; c++) {
      const s = (c === 0 || c === NCOLS) ? c * blockLen
        : c * blockLen + (rng() - 0.5) * 0.09;
      sNode.push(s);
      gyNode.push(scene.ground(WALL.x0 + dirx * s, WALL.z0 + dirz * s));
      frontOff.push(WALL.thick / 2 + (rng() - 0.5) * 0.06);
      backOff.push(WALL.thick / 2 + (rng() - 0.5) * 0.06);
    }
    const yJit = [];
    for (let r = 0; r <= NROWS; r++)
      yJit.push(r === 0 ? -0.3 : (rng() - 0.5) * (r === NROWS ? 0.05 : 0.07));

    const F = [], Bk = [];
    for (let c = 0; c <= NCOLS; c++) {
      F.push([]); Bk.push([]);
      const cx = WALL.x0 + dirx * sNode[c], cz = WALL.z0 + dirz * sNode[c];
      for (let r = 0; r <= NROWS; r++) {
        const y = gyNode[c] + r * rowH + yJit[r];
        F[c].push([cx + perpx * frontOff[c], y, cz + perpz * frontOff[c]]);
        Bk[c].push([cx - perpx * backOff[c], y, cz - perpz * backOff[c]]);
      }
    }

    const tops = [];
    let cur = 4;
    for (let c = 0; c < NCOLS; c++) {
      if (c > 0) cur = clamp(cur + Math.floor(rng() * 3) - 1, 2, NROWS);
      tops.push(cur);
    }
    const b1 = 2 + Math.floor(rng() * 2);
    const b2 = Math.min(NCOLS - 2, b1 + 3 + Math.floor(rng() * 2));
    tops[b1] = NROWS; tops[b2] = NROWS;
    const isHole = (c, r) =>
      (c === b1 && (r === 1 || r === 2)) || (c === b2 && r === 2);
    const survives = (c, r) => r < tops[c] && !isHole(c, r);

    for (let c = 0; c < NCOLS; c++) {
      for (let r = 0; r < NROWS; r++) {
        if (!survives(c, r)) continue;
        const col = stoneColor(rng);
        const above = r + 1 < NROWS && survives(c, r + 1);
        const below = r > 0 && survives(c, r - 1);
        const left = c > 0 && survives(c - 1, r);
        const right = c + 1 < NCOLS && survives(c + 1, r);
        face(B, F[c][r], F[c + 1][r], F[c + 1][r + 1], F[c][r + 1], col);
        face(B, Bk[c][r], Bk[c][r + 1], Bk[c + 1][r + 1], Bk[c + 1][r], col);
        if (!above) face(B, F[c][r + 1], F[c + 1][r + 1], Bk[c + 1][r + 1], Bk[c][r + 1], col);
        if (r > 0 && !below) face(B, F[c][r], Bk[c][r], Bk[c + 1][r], F[c + 1][r], col);
        if (!left) face(B, Bk[c][r], F[c][r], F[c][r + 1], Bk[c][r + 1], col);
        if (!right) face(B, F[c + 1][r], Bk[c + 1][r], Bk[c + 1][r + 1], F[c + 1][r + 1], col);
      }
    }
  }

  /* ---------------- round tower ----------------
     20 segments x 10 courses. Per-segment top row follows a clamped random
     walk (7..10 rows => ragged crown, at least one segment at full height).
     Doorway: segments 1-2 (mid-angles 27deg/45deg, facing +x/+z) missing
     their bottom 3 rows (~1.95 m); the row above survives as lintel, its
     underside and the neighbours' radial side faces form the door tunnel.
     Top caps between outer/inner rings are the rim. */
  {
    const NSEG = 20, NROWS_T = 10;
    const THICK_T = 0.45;
    const rInBase = TOWER.radius - THICK_T, rMid = TOWER.radius - THICK_T / 2;
    const rowHT = TOWER.height / NROWS_T, step = (Math.PI * 2) / NSEG;

    const theta = [], rOut = [], rIn = [], gyT = [];
    for (let i = 0; i < NSEG; i++) {
      const th = i * step + (i === 0 ? 0 : (rng() - 0.5) * 0.035);
      theta.push(th);
      rOut.push(TOWER.radius + (rng() - 0.5) * 0.08);
      rIn.push(rInBase + (rng() - 0.5) * 0.05);
      gyT.push(scene.ground(TOWER.x + Math.cos(th) * rMid, TOWER.z + Math.sin(th) * rMid));
    }
    theta.push(theta[0] + Math.PI * 2);
    rOut.push(rOut[0]); rIn.push(rIn[0]); gyT.push(gyT[0]);

    const yJitT = [];
    for (let r = 0; r <= NROWS_T; r++)
      yJitT.push(r === 0 ? -0.3 : (rng() - 0.5) * 0.07);

    const O = [], I = [];
    for (let i = 0; i <= NSEG; i++) {
      O.push([]); I.push([]);
      const co = Math.cos(theta[i]), si = Math.sin(theta[i]);
      for (let r = 0; r <= NROWS_T; r++) {
        const y = gyT[i] + r * rowHT + yJitT[r];
        O[i].push([TOWER.x + co * rOut[i], y, TOWER.z + si * rOut[i]]);
        I[i].push([TOWER.x + co * rIn[i], y, TOWER.z + si * rIn[i]]);
      }
    }

    const topsT = [];
    let curT = 9;
    for (let i = 0; i < NSEG; i++) {
      if (i > 0) curT = clamp(curT + Math.floor(rng() * 3) - 1, 7, NROWS_T);
      topsT.push(curT);
    }
    if (Math.max(...topsT) < NROWS_T) {
      let mi = 0;
      for (let i = 1; i < NSEG; i++) if (topsT[i] > topsT[mi]) mi = i;
      topsT[mi] = NROWS_T;
    }
    const isDoor = (i) => i === 1 || i === 2;
    const survivesT = (i, r) => r < topsT[i] && !(isDoor(i) && r < 3);

    for (let i = 0; i < NSEG; i++) {
      const prev = (i - 1 + NSEG) % NSEG, next = (i + 1) % NSEG;
      for (let r = 0; r < NROWS_T; r++) {
        if (!survivesT(i, r)) continue;
        const col = stoneColor(rng);
        const above = r + 1 < NROWS_T && survivesT(i, r + 1);
        const below = r > 0 && survivesT(i, r - 1);
        const left = survivesT(prev, r), right = survivesT(next, r);
        face(B, O[i][r], O[i][r + 1], O[i + 1][r + 1], O[i + 1][r], col);
        face(B, I[i][r], I[i + 1][r], I[i + 1][r + 1], I[i][r + 1], col);
        if (!above) face(B, O[i][r + 1], I[i][r + 1], I[i + 1][r + 1], O[i + 1][r + 1], col);
        if (r > 0 && !below) face(B, O[i][r], O[i + 1][r], I[i + 1][r], I[i][r], col);
        if (!left) face(B, O[i][r], I[i][r], I[i][r + 1], O[i][r + 1], col);
        if (!right) face(B, I[i + 1][r], O[i + 1][r], O[i + 1][r + 1], I[i + 1][r + 1], col);
      }
    }
  }
}
