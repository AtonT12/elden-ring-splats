/* landmarks3.js — third landmark family for the hybrid repr's mesh chunks:
   the lowland crossroads waystone / ruined chapel / graveyard / stone ring
   and the Caelid stoneworks (leaning monoliths, ruined walls). Parametric
   box / cylinder / cone helpers with flat or radial normals, CCW outward
   winding; all randomness comes from the caller-supplied rng stream.
   Geometry stays inside the volumes exported below (LOWLAND / CAELID_STONE),
   which the splat mask suppresses. */
import { C } from '../../core/index.js';
import { ALBEDO_MEAN } from '../../gen/bakeTerms.js';
import { LAYER } from '../../gen/meshBuilder.js';

const TAU = C.TAU;

/* Mask volumes (contract shared with the splat mask). */
export const LOWLAND = {
  crossroads: { x: 0, z: -2, r: 2.6 },            // volume: circle r 2.6, height 4.2
  chapel: { cx: -18, cz: 24.5, hx: 2.9, hz: 3.9, height: 4.6 },  // rect ±hx / ±hz
  graveyard: { cx: 16.5, cz: 28.5, hx: 5.6, hz: 4.6, height: 2.4 }, // rect ±hx / ±hz (stone kerb r 5.3/4.0 fits)
  stoneRing: { x: 21, z: -13.5, r: 5.4, height: 3.2 }  // circle r 5.4
};
export const CAELID_STONE = { cx: 31, cz: 18, radius: 14.2 };

/* ---------- shared helpers (same conventions as landmarks2) ---------- */

function matRgb(scene, key, fallbackHex) {
  const mats = scene.mats || {};
  let rec = mats[key];
  if (!rec && key.indexOf('@') >= 0) rec = mats[key.slice(0, key.indexOf('@'))];
  if (!rec) rec = mats.PLAIN || mats.GROUND;
  if (rec && typeof rec.color === 'string') return C.hexLin(rec.color);
  if (rec && Array.isArray(rec.color)) return rec.color.slice(0, 3);
  return C.hexLin(fallbackHex);
}

function tone(base, rng, amt) {
  const f = 1 + (rng() - 0.5) * 2 * (amt === undefined ? 0.08 : amt);
  return [base[0] * ALBEDO_MEAN * f, base[1] * ALBEDO_MEAN * f, base[2] * ALBEDO_MEAN * f];
}

/* Quad given in perimeter order; the stored flat normal is the winding's own
   geometric normal, so winding and normals always agree. */
function faceQuad(B, pts, col, layer) {
  const ux = pts[1][0] - pts[0][0], uy = pts[1][1] - pts[0][1], uz = pts[1][2] - pts[0][2];
  const vx = pts[2][0] - pts[0][0], vy = pts[2][1] - pts[0][1], vz = pts[2][2] - pts[0][2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  if (!(len > 1e-12)) return;
  nx /= len; ny /= len; nz /= len;
  const i0 = B.vert(pts[0][0], pts[0][1], pts[0][2], nx, ny, nz, col[0], col[1], col[2], layer);
  const i1 = B.vert(pts[1][0], pts[1][1], pts[1][2], nx, ny, nz, col[0], col[1], col[2], layer);
  const i2 = B.vert(pts[2][0], pts[2][1], pts[2][2], nx, ny, nz, col[0], col[1], col[2], layer);
  const i3 = B.vert(pts[3][0], pts[3][1], pts[3][2], nx, ny, nz, col[0], col[1], col[2], layer);
  B.quad(i0, i1, i2, i3);
}

function faceTri(B, pts, col, layer) {
  const ux = pts[1][0] - pts[0][0], uy = pts[1][1] - pts[0][1], uz = pts[1][2] - pts[0][2];
  const vx = pts[2][0] - pts[0][0], vy = pts[2][1] - pts[0][1], vz = pts[2][2] - pts[0][2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  if (!(len > 1e-12)) return;
  nx /= len; ny /= len; nz /= len;
  const i0 = B.vert(pts[0][0], pts[0][1], pts[0][2], nx, ny, nz, col[0], col[1], col[2], layer);
  const i1 = B.vert(pts[1][0], pts[1][1], pts[1][2], nx, ny, nz, col[0], col[1], col[2], layer);
  const i2 = B.vert(pts[2][0], pts[2][1], pts[2][2], nx, ny, nz, col[0], col[1], col[2], layer);
  B.tri(i0, i1, i2);
}

/* Oriented box (centre + three world axes + half extents). Each face is
   flipped so its winding normal points away from the box centre, which
   makes the helper correct for either handedness of the axis frame. */
function addBox(B, centre, ax, ay, az, hx, hy, hz, col, layer) {
  const corner = [];
  for (let i = 0; i < 8; i++) {
    const sx = (i & 4) ? hx : -hx, sy = (i & 2) ? hy : -hy, sz = (i & 1) ? hz : -hz;
    corner.push([
      centre[0] + ax[0] * sx + ay[0] * sy + az[0] * sz,
      centre[1] + ax[1] * sx + ay[1] * sy + az[1] * sz,
      centre[2] + ax[2] * sx + ay[2] * sy + az[2] * sz
    ]);
  }
  const faces = [
    [4, 6, 7, 5], [0, 1, 3, 2],
    [2, 6, 7, 3], [0, 4, 5, 1],
    [1, 5, 7, 3], [0, 2, 6, 4]
  ];
  for (const f of faces) {
    const pts = f.map((i) => corner[i]);
    const ux = pts[1][0] - pts[0][0], uy = pts[1][1] - pts[0][1], uz = pts[1][2] - pts[0][2];
    const vx = pts[2][0] - pts[0][0], vy = pts[2][1] - pts[0][1], vz = pts[2][2] - pts[0][2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const fx = (pts[0][0] + pts[1][0] + pts[2][0] + pts[3][0]) / 4 - centre[0];
    const fy = (pts[0][1] + pts[1][1] + pts[2][1] + pts[3][1]) / 4 - centre[1];
    const fz = (pts[0][2] + pts[1][2] + pts[2][2] + pts[3][2]) / 4 - centre[2];
    if (nx * fx + ny * fy + nz * fz < 0) faceQuad(B, [pts[0], pts[3], pts[2], pts[1]], col, layer);
    else faceQuad(B, pts, col, layer);
  }
}

const YUP = [0, 1, 0];

/* Yaw frame as in landmarks2's keep: X = [cos,0,-sin], Z = [sin,0,cos]. */
function yawBox(B, cx, cy, cz, yaw, hx, hy, hz, col, layer) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  addBox(B, [cx, cy, cz], [c, 0, -s], YUP, [s, 0, c], hx, hy, hz, col, layer);
}

/* Vertical tapered cylinder, shared rings (landmarks2). opts: { capTop,
   capBottom, ragged, rng }. */
function addCylinder(B, cx, y0, cz, r0, y1, r1, seg, col, layer, opts) {
  const o = opts || {};
  const dy = y1 - y0;
  const bots = [], tops = [], topY = [];
  for (let j = 0; j < seg; j++) {
    const th = (j / seg) * TAU, co = Math.cos(th), si = Math.sin(th);
    let nx = co * dy, ny = r0 - r1, nz = si * dy;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    bots.push(B.vert(cx + co * r0, y0, cz + si * r0, nx, ny, nz, col[0], col[1], col[2], layer));
    const ty = y1 + (o.ragged ? (o.rng() - 0.5) * 2 * o.ragged : 0);
    topY.push(ty);
    tops.push(B.vert(cx + co * r1, ty, cz + si * r1, nx, ny, nz, col[0], col[1], col[2], layer));
  }
  for (let j = 0; j < seg; j++) {
    const j1 = (j + 1) % seg;
    B.quad(bots[j], tops[j], tops[j1], bots[j1]);
  }
  if (o.capTop !== false) {
    const c = B.vert(cx, y1, cz, 0, 1, 0, col[0], col[1], col[2], layer);
    const rim = [];
    for (let j = 0; j < seg; j++) {
      const th = (j / seg) * TAU;
      rim.push(B.vert(cx + Math.cos(th) * r1, topY[j], cz + Math.sin(th) * r1,
        0, 1, 0, col[0], col[1], col[2], layer));
    }
    for (let j = 0; j < seg; j++) B.tri(c, rim[(j + 1) % seg], rim[j]);
  }
  if (o.capBottom) {
    const c = B.vert(cx, y0, cz, 0, -1, 0, col[0], col[1], col[2], layer);
    const rim = [];
    for (let j = 0; j < seg; j++) {
      const th = (j / seg) * TAU;
      rim.push(B.vert(cx + Math.cos(th) * r0, y0, cz + Math.sin(th) * r0,
        0, -1, 0, col[0], col[1], col[2], layer));
    }
    for (let j = 0; j < seg; j++) B.tri(c, rim[j], rim[(j + 1) % seg]);
  }
}

/* Cone, apex up, base ring at y0. Bottom cap disc included (underside). */
function addCone(B, cx, y0, cz, r, h, seg, col, layer) {
  const base = [];
  for (let j = 0; j < seg; j++) {
    const th = (j / seg) * TAU, co = Math.cos(th), si = Math.sin(th);
    let nx = co * h, ny = r, nz = si * h;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    base.push(B.vert(cx + co * r, y0, cz + si * r, nx, ny, nz, col[0], col[1], col[2], layer));
  }
  const apex = B.vert(cx, y0 + h, cz, 0, 1, 0, col[0], col[1], col[2], layer);
  for (let j = 0; j < seg; j++) B.tri(base[j], apex, base[(j + 1) % seg]);
  const c = B.vert(cx, y0, cz, 0, -1, 0, col[0], col[1], col[2], layer);
  const rim = [];
  for (let j = 0; j < seg; j++) {
    const th = (j / seg) * TAU;
    rim.push(B.vert(cx + Math.cos(th) * r, y0, cz + Math.sin(th) * r,
      0, -1, 0, col[0], col[1], col[2], layer));
  }
  for (let j = 0; j < seg; j++) B.tri(c, rim[j], rim[(j + 1) % seg]);
}

/* Leaning tapered prism between two centres (faceted stone pillar). Side
   normals are the surface-normal formula for a frustum along its axis.
   The ring basis is left-handed w.r.t. the axis (e1 x e2 = -axis), the
   same handedness as addCylinder's (cos, sin) XZ parameterisation, so
   the quad/cap orders copied from addCylinder wind outward. */
function addLeanPrism(B, base, top, r0, r1, seg, col, layer) {
  const ax = top[0] - base[0], ay = top[1] - base[1], az = top[2] - base[2];
  const L = Math.hypot(ax, ay, az) || 1;
  const A = [ax / L, ay / L, az / L];
  const ref = Math.abs(A[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let e1 = [
    ref[1] * A[2] - ref[2] * A[1],
    ref[2] * A[0] - ref[0] * A[2],
    ref[0] * A[1] - ref[1] * A[0]
  ];
  const el = Math.hypot(e1[0], e1[1], e1[2]) || 1;
  e1 = [e1[0] / el, e1[1] / el, e1[2] / el];
  const e2 = [
    e1[1] * A[2] - e1[2] * A[1],
    e1[2] * A[0] - e1[0] * A[2],
    e1[0] * A[1] - e1[1] * A[0]
  ];
  const slope = (r1 - r0) / L;
  const bots = [], tops = [];
  for (let j = 0; j < seg; j++) {
    const th = (j / seg) * TAU, co = Math.cos(th), si = Math.sin(th);
    const d = [co * e1[0] + si * e2[0], co * e1[1] + si * e2[1], co * e1[2] + si * e2[2]];
    let nx = d[0] - A[0] * slope, ny = d[1] - A[1] * slope, nz = d[2] - A[2] * slope;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    bots.push(B.vert(base[0] + d[0] * r0, base[1] + d[1] * r0, base[2] + d[2] * r0,
      nx, ny, nz, col[0], col[1], col[2], layer));
    tops.push(B.vert(top[0] + d[0] * r1, top[1] + d[1] * r1, top[2] + d[2] * r1,
      nx, ny, nz, col[0], col[1], col[2], layer));
  }
  for (let j = 0; j < seg; j++) {
    const j1 = (j + 1) % seg;
    B.quad(bots[j], tops[j], tops[j1], bots[j1]);
  }
  const c = B.vert(top[0], top[1], top[2], A[0], A[1], A[2], col[0], col[1], col[2], layer);
  const rim = [];
  for (let j = 0; j < seg; j++) {
    const th = (j / seg) * TAU, co = Math.cos(th), si = Math.sin(th);
    const d = [co * e1[0] + si * e2[0], co * e1[1] + si * e2[1], co * e1[2] + si * e2[2]];
    rim.push(B.vert(top[0] + d[0] * r1, top[1] + d[1] * r1, top[2] + d[2] * r1,
      A[0], A[1], A[2], col[0], col[1], col[2], layer));
  }
  for (let j = 0; j < seg; j++) B.tri(c, rim[(j + 1) % seg], rim[j]);
}

/* Wall segment along U (horizontal unit) centred at centre (xz), thickness
   thick, from y0 (sunk base) to y1 (top). Openings are GAPS: { u, v, w, h }
   in wall-local coords — u centre along the wall, v sill height above
   yGround, w width along, h height of the gap. Full-height pieces fill
   between openings; sill and lintel pieces close each gap. */
function addWall(B, centre, U, length, thick, y0, y1, yGround, openings, baseCol, rng) {
  const V = [-U[2], 0, U[0]];
  const ops = (openings || []).slice().sort((a, b) => a.u - b.u);
  function piece(uA, uB, ya, yb) {
    if (uB - uA < 0.02 || yb - ya < 0.02) return;
    const mu = (uA + uB) / 2;
    addBox(B, [centre[0] + U[0] * mu, (ya + yb) / 2, centre[2] + U[2] * mu],
      U, YUP, V, (uB - uA) / 2, (yb - ya) / 2, thick / 2,
      tone(baseCol, rng), LAYER.MASONRY);
  }
  let cursor = -length / 2;
  for (const op of ops) {
    const a = op.u - op.w / 2, b = op.u + op.w / 2;
    piece(cursor, a, y0, y1);
    piece(a, b, y0, Math.min(y1, yGround + op.v));
    piece(a, b, Math.max(y0, yGround + op.v + op.h), y1);
    cursor = b;
  }
  piece(cursor, length / 2, y0, y1);
}

/* Triangular gable prism standing on a wall top: base along x at yb,
   apex at yp, thickness t along z around cz. Faces flipped against the
   prism centroid so winding points outward. */
function addGable(B, cx, cz, halfLen, thick, yb, yp, col, layer) {
  const t = thick / 2;
  const LF = [cx - halfLen, yb, cz + t], RF = [cx + halfLen, yb, cz + t], AF = [cx, yp, cz + t];
  const LB = [cx - halfLen, yb, cz - t], RB = [cx + halfLen, yb, cz - t], AB = [cx, yp, cz - t];
  const centroid = [cx, yb + (yp - yb) / 3, cz];
  const faces = [
    [LF, RF, AF], [RB, LB, AB],
    [LB, LF, AF, AB], [RF, RB, AB, AF],
    [LB, RB, RF, LF]
  ];
  for (const f of faces) {
    const ux = f[1][0] - f[0][0], uy = f[1][1] - f[0][1], uz = f[1][2] - f[0][2];
    const vx = f[2][0] - f[0][0], vy = f[2][1] - f[0][1], vz = f[2][2] - f[0][2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    let fx = -centroid[0], fy = -centroid[1], fz = -centroid[2];
    for (const p of f) { fx += p[0] / f.length; fy += p[1] / f.length; fz += p[2] / f.length; }
    const pts = (nx * fx + ny * fy + nz * fz < 0)
      ? (f.length === 3 ? [f[0], f[2], f[1]] : [f[0], f[3], f[2], f[1]])
      : f;
    if (pts.length === 3) faceTri(B, pts, col, layer);
    else faceQuad(B, pts, col, layer);
  }
}

/* ---------- crossroads waystone ---------- */

export function buildCrossroadsMesh(B, { scene, rng }) {
  const { x, z } = LOWLAND.crossroads;
  const gy = scene.ground(x, z) - 0.06;
  const stone = matRgb(scene, 'STONE@lim', '#b4b3a2');
  const stoneDk = matRgb(scene, 'STONE_DK@lim', '#565d56');

  /* Two-step plinth (splat original: 2.7 and 1.8 squares, yaw 0.32). */
  yawBox(B, x, gy + 0.17, z, 0.32, 1.35, 0.17, 1.35, tone(stone, rng), LAYER.MASONRY);
  yawBox(B, x, gy + 0.50, z, 0.32, 0.90, 0.17, 0.90, tone(stoneDk, rng), LAYER.MASONRY);

  /* Obelisk shaft ~3.3 long (base sunk into the plinth so the broken tip
     stays under the 4.2 mask height), then the snapped cone tip. */
  const shaftBase = gy + 0.45, shaftLen = 3.3, shaftTop = shaftBase + shaftLen;
  addCylinder(B, x, shaftBase, z, 0.52, shaftTop, 0.38, 14, tone(stone, rng), LAYER.MASONRY, {});
  addCone(B, x, shaftTop - 0.02, z, 0.40, 0.45, 14, tone(stoneDk, rng), LAYER.MASONRY);
}

/* ---------- ruined chapel ---------- */

export function buildChapelMesh(B, { scene, rng }) {
  const { cx, cz } = LOWLAND.chapel;
  const gy = scene.ground(cx, cz) - 0.08;
  const baseY = gy - 0.6;
  const stone = matRgb(scene, 'STONE@lim', '#b4b3a2');
  const stoneDk = matRgb(scene, 'STONE_DK@lim', '#565d56');
  const T = 0.44;

  /* Long side walls along z at x = cx ± 2.2, window gaps as splat original
     (W 4.4, D shortened to 7.0 so the ends stay inside ±(hz-0.2)). */
  const sideTop = gy + 3.3, sideLen = 7.0;
  addWall(B, [cx - 2.2, 0, cz], [0, 0, 1], sideLen, T, baseY, sideTop, gy,
    [{ u: -1.5, v: 1.45, w: 0.72, h: 1.5 }, { u: 1.5, v: 1.45, w: 0.72, h: 1.5 }],
    stone, rng);
  addWall(B, [cx + 2.2, 0, cz], [0, 0, 1], sideLen, T, baseY, sideTop, gy,
    [{ u: 0, v: 1.45, w: 0.72, h: 1.5 }], stoneDk, rng);

  /* North gable wall (full height, door gap) + triangular gable prism;
     far south wall, no openings. Length W+T spans the side-wall outer
     faces; corners stay inside ±(hx-0.2) / ±(hz-0.2). */
  const gableTop = gy + 3.9;
  addWall(B, [cx, 0, cz - 3.45], [1, 0, 0], 4.84, T, baseY, gableTop, gy,
    [{ u: 0, v: 1.4, w: 1.05, h: 1.9 }], stone, rng);
  addGable(B, cx, cz - 3.45, 2.42, T, gableTop, gy + 4.4, tone(stone, rng), LAYER.MASONRY);
  addWall(B, [cx, 0, cz + 3.45], [1, 0, 0], 4.84, T, baseY, sideTop, gy,
    [], stoneDk, rng);

  /* Chancel pillars still standing (the splat arch ring is not rebuilt). */
  addCylinder(B, cx - 1.35, baseY, cz - 1.2, 0.26, gy + 2.05, 0.22, 12,
    tone(stoneDk, rng), LAYER.MASONRY, {});
  addCylinder(B, cx + 1.35, baseY, cz - 1.2, 0.26, gy + 2.05, 0.22, 12,
    tone(stoneDk, rng), LAYER.MASONRY, {});

  /* Altar block. */
  yawBox(B, cx, gy + 0.42, cz + 1.7, 0.1, 0.75, 0.42, 0.40, tone(stone, rng), LAYER.MASONRY);
}

/* ---------- graveyard ---------- */

export function buildGraveyardMesh(B, { scene, rng }) {
  const { cx, cz } = LOWLAND.graveyard;
  const stone = matRgb(scene, 'STONE@lim', '#b4b3a2');
  const stoneDk = matRgb(scene, 'STONE_DK@lim', '#565d56');

  /* Headstones on the splat 4x7 grid (i rows along z, j cols along x),
     jittered, ~20% missing; kept inside ±(hx-0.6) / ±(hz-1.0). */
  let idx = 0;
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 7; j++) {
      if (rng() < 0.20) continue;
      const sx = cx + (j - 3) * 1.18 + (rng() - 0.5) * 0.34;
      const sz = cz + (i - 1.5) * 1.62 + (rng() - 0.5) * 0.34;
      const w = 0.34 + rng() * 0.16, h = 0.52 + rng() * 0.46;
      const yaw = (rng() - 0.5) * 0.5;
      const yb = scene.ground(sx, sz) - 0.08;
      yawBox(B, sx, yb + h / 2, sz, yaw, w / 2, h / 2, 0.07,
        tone(idx % 3 ? stoneDk : stone, rng), LAYER.MASONRY);
      idx++;
    }
  }

  /* Tall central marker. */
  const gyc = scene.ground(cx, cz);
  yawBox(B, cx, gyc + 0.85, cz, 0.3, 0.26, 0.95, 0.26, tone(stone, rng), LAYER.MASONRY);

  /* Broken kerb ring on the 5.3 x 4.0 ellipse (inside ±hx / ±hz). */
  const kerb = 12;
  for (let i = 0; i < kerb; i++) {
    if (rng() < 0.25) continue;
    const ka = (i / kerb) * TAU;
    const kx = cx + Math.cos(ka) * 5.3, kz = cz + Math.sin(ka) * 4.0;
    let tx = -5.3 * Math.sin(ka), tz = 4.0 * Math.cos(ka);
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    const P = [-tz, 0, tx];
    const yb = scene.ground(kx, kz) - 0.08;
    addBox(B, [kx, yb + 0.15, kz], [tx, 0, tz], YUP, P, 0.75, 0.15, 0.17,
      tone(stoneDk, rng), LAYER.MASONRY);
  }
}

/* ---------- stone ring ---------- */

export function buildStoneRingMesh(B, { scene, rng }) {
  const { x, z } = LOWLAND.stoneRing;
  const gy = scene.ground(x, z) - 0.06;
  const stone = matRgb(scene, 'STONE@lim', '#b4b3a2');
  const stoneDk = matRgb(scene, 'STONE_DK@lim', '#565d56');
  const R = 4.6, count = 9;

  for (let i = 0; i < count; i++) {
    const a = (i / count) * TAU + 0.2;
    const px = x + Math.cos(a) * R, pz = z + Math.sin(a) * R;
    const hgt = 2.0 + ((i * 5) % 4) * 0.34;
    const yb = scene.ground(px, pz) - 0.35;
    const radial = [Math.cos(a), 0, Math.sin(a)], tang = [-Math.sin(a), 0, Math.cos(a)];
    addBox(B, [px, yb + hgt / 2, pz], tang, YUP, radial, 0.31, hgt / 2, 0.17,
      tone(i % 2 ? stoneDk : stone, rng), LAYER.MASONRY);
  }

  /* Sunken altar + centre cylinder. */
  yawBox(B, x, gy + 0.30, z, 0.4, 0.95, 0.30, 0.60, tone(stone, rng), LAYER.MASONRY);
  addCylinder(B, x, gy + 0.55, z, 0.42, gy + 1.45, 0.30, 12,
    tone(stoneDk, rng), LAYER.MASONRY, {});
}

/* ---------- Caelid stoneworks ---------- */

export function buildCaelidStoneMesh(B, { scene, rng }) {
  const { cx, cz, radius } = CAELID_STONE;
  const stone = matRgb(scene, 'STONE@cae', '#b4b3a2');
  const rust = matRgb(scene, 'RUST@cae', '#8a5a3c');
  const maxR = radius - 0.5;

  /* 10 leaning monoliths with a small base rock each (splat original:
     tapered capsule h 2.2-4.7, lean ±0.45, base radii 0.42-0.58; placed
     here inside maxR so even the leaned top stays in the mask volume). */
  const ruinX = cx + 4.8, ruinZ = cz - 3.6;
  for (let i = 0; i < 10; i++) {
    let x = cx, z = cz;
    for (let attempt = 0; attempt < 12; attempt++) {
      const a = rng() * TAU;
      const r = 2.8 + Math.sqrt(rng()) * 9.2;
      x = cx + Math.cos(a) * r; z = cz + Math.sin(a) * r;
      if (Math.hypot(x - ruinX, z - ruinZ) > 2.2) break;
    }
    const gy = scene.ground(x, z);
    const hh = 2.2 + rng() * 2.5;
    const leanX = (rng() - 0.5) * 0.9, leanZ = (rng() - 0.5) * 0.9;
    const r0 = 0.42 + rng() * 0.16, r1 = 0.14 + rng() * 0.10;
    const colBase = i % 3 === 0 ? rust : stone;
    addLeanPrism(B, [x, gy - 0.4, z], [x + leanX, gy + hh, z + leanZ],
      r0, r1, 7, tone(colBase, rng), LAYER.MASONRY);
    yawBox(B, x - leanX * 0.5, gy + 0.12, z - leanZ * 0.5, rng() * TAU,
      0.45 + rng() * 0.2, 0.18, 0.30 + rng() * 0.15,
      tone(stone, rng), LAYER.MASONRY);
  }

  /* The 2-wall ruin at world (35.8, 14.4): STONE wall 4.8x4.6x0.5 yaw 0.42
     with two arch gaps, RUST wall 3.2x2.9x0.45 at offset (-2,+2) yaw 1.47. */
  {
    const gy1 = scene.ground(ruinX, ruinZ);
    const u1 = [Math.cos(0.42), 0, Math.sin(0.42)];
    addWall(B, [ruinX, 0, ruinZ], u1, 4.8, 0.50, gy1 - 0.55, gy1 + 4.6, gy1,
      [{ u: -1.20, v: 1.25, w: 1.10, h: 2.5 }, { u: 1.25, v: 1.05, w: 0.90, h: 2.1 }],
      stone, rng);
    const rx2 = ruinX - 2.0, rz2 = ruinZ + 2.0;
    const gy2 = scene.ground(rx2, rz2);
    const u2 = [Math.cos(1.47), 0, Math.sin(1.47)];
    addWall(B, [rx2, 0, rz2], u2, 3.2, 0.45, gy2 - 0.55, gy2 + 2.9, gy2,
      [{ u: 0, v: 1.0, w: 0.8, h: 1.6 }], rust, rng);
  }

  /* 5 outer ruined wall slabs on a ring r 8.8..~13 (capped so corners
     stay inside maxR), tangential, alternating stone/rust. */
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU + 0.47 + (rng() - 0.5) * 0.28;
    const r = Math.min(8.8 + Math.sqrt(rng()) * 4.0, maxR - 2.0);
    const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
    const gy = scene.ground(x, z);
    const w = 2.4 + rng() * 1.4, h = 2.2 + rng() * 2.2;
    const tang = [-Math.sin(a), 0, Math.cos(a)];
    addWall(B, [x, 0, z], tang, w, 0.42, gy - 0.5, gy + h, gy,
      [{ u: 0, v: 0.95, w: w * 0.22, h: 0.8 }],
      i % 2 ? stone : rust, rng);
  }
}
