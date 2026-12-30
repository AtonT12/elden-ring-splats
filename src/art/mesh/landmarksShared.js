/* landmarksShared.js — the box / cylinder / cone / face primitives shared by
   the landmark mesh builders (landmarks2.js, landmarks3.js). Parametric,
   flat or radial normals, CCW outward winding, deterministic from the caller
   rng. */
import { C } from '../../core/index.js';
import { ALBEDO_MEAN } from '../../gen/bakeTerms.js';

const TAU = C.TAU;

export function matRgb(scene, key, fallbackHex) {
  const mats = scene.mats || {};
  let rec = mats[key];
  if (!rec && key.indexOf('@') >= 0) rec = mats[key.slice(0, key.indexOf('@'))];
  if (!rec) rec = mats.PLAIN || mats.GROUND;
  if (rec && typeof rec.color === 'string') return C.hexLin(rec.color);
  if (rec && Array.isArray(rec.color)) return rec.color.slice(0, 3);
  return C.hexLin(fallbackHex);
}

export function tone(base, rng, amt) {
  const f = 1 + (rng() - 0.5) * 2 * (amt === undefined ? 0.08 : amt);
  return [base[0] * ALBEDO_MEAN * f, base[1] * ALBEDO_MEAN * f, base[2] * ALBEDO_MEAN * f];
}

/* Quad given in perimeter order; the stored flat normal is the winding's own
   geometric normal, so winding and normals always agree. */
export function faceQuad(B, pts, col, layer) {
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

/* Oriented box (centre + three world axes + half extents). Each face is
   flipped so its winding normal points away from the box centre, which
   makes the helper correct for either handedness of the axis frame. */
export function addBox(B, centre, ax, ay, az, hx, hy, hz, col, layer) {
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

/* Vertical tapered cylinder, shared rings. opts: { capTop, capBottom,
   ragged (top-ring y jitter amplitude), rng (required when ragged) }. */
export function addCylinder(B, cx, y0, cz, r0, y1, r1, seg, col, layer, opts) {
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
export function addCone(B, cx, y0, cz, r, h, seg, col, layer) {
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

export function faceTri(B, pts, col, layer) {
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

export const YUP = [0, 1, 0];

/* Yaw frame as in landmarks2's keep: X = [cos,0,-sin], Z = [sin,0,cos]. */
export function yawBox(B, cx, cy, cz, yaw, hx, hy, hz, col, layer) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  addBox(B, [cx, cy, cz], [c, 0, -s], YUP, [s, 0, c], hx, hy, hz, col, layer);
}
