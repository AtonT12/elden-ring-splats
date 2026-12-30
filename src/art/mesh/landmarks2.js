/* landmarks2.js — second landmark family for the hybrid repr's mesh chunks:
   the Limgrave keep (chunk '0,0'), the Erdtree foot city (chunk '1,-1') and
   the Caelid hero dead tree + grove (chunk '1,0'). Parametric box / cylinder
   / cone helpers with flat or radial normals, CCW outward winding; all
   randomness comes from the caller-supplied rng stream. Deadwood reuses
   propMesh's tube helper (LAYER.BARK). */
import { C } from '../../core/index.js';
import { ALBEDO_MEAN } from '../../gen/bakeTerms.js';
import { LAYER } from '../../gen/meshBuilder.js';
import { addTube } from './propMesh.js';

const TAU = C.TAU;
const clamp = C.clamp;
const lerp = C.lerp;

export const KEEP = { x: -25.4, z: 12.8, yaw: -0.55, radius: 5.0, height: 11.5 };
export const CITY = { x: 0, z: -30, ring: 8.1, radius: 12.5, height: 12.5 };
export const CAELID_TREES = { cx: 31, cz: 18, heroX: 27.6, heroZ: 20.2, radius: 13.2, count: 12 };

/* ---------- shared helpers ---------- */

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

/* Vertical tapered cylinder, shared rings. opts: { capTop, capBottom,
   ragged (top-ring y jitter amplitude), rng (required when ragged) }. */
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

/* ---------- Limgrave keep ---------- */

export function buildKeepMesh(B, { scene, rng }) {
  const gy = scene.ground(KEEP.x, KEEP.z);
  const baseY = gy - 0.6;
  const ca = Math.cos(KEEP.yaw), sa = Math.sin(KEEP.yaw);
  const U = [ca, 0, -sa], V = [sa, 0, ca], Y = [0, 1, 0];
  const P = (u, v, y) => [KEEP.x + u * ca + v * sa, y, KEEP.z - u * sa + v * ca];

  const stone = matRgb(scene, 'STONE@lim', '#b4b3a2');
  const stoneDk = matRgb(scene, 'STONE_DK@lim', '#565d56');
  const roof = matRgb(scene, 'ROOF@lim', '#2f3b3e');

  function boxUV(u, v, y0, y1, hu, hv, col) {
    addBox(B, P(u, v, (y0 + y1) / 2), U, Y, V, hu, (y1 - y0) / 2, hv, col, LAYER.MASONRY);
  }

  /* Main keep block 4.6 (u) x 3.4 (v) x 6.2 high + merlons along the rim. */
  boxUV(0, 0, baseY, gy + 6.2, 2.3, 1.7, tone(stone, rng));
  const merlonCol = tone(stone, rng);
  for (const vv of [-1.52, 1.52]) {
    for (const uu of [-1.8, -0.6, 0.6, 1.8]) boxUV(uu, vv, gy + 6.2, gy + 6.65, 0.28, 0.18, merlonCol);
  }
  for (const uu of [-2.12, 2.12]) {
    for (const vv of [-1.05, 0, 1.05]) boxUV(uu, vv, gy + 6.2, gy + 6.65, 0.18, 0.28, merlonCol);
  }

  /* Main round tower + cone roof. */
  const mt = P(1.95, 1.55, 0);
  addCylinder(B, mt[0], baseY, mt[2], 0.95, gy + 9.2, 0.82, 24, tone(stone, rng), LAYER.MASONRY, {});
  addCone(B, mt[0], gy + 9.2, mt[2], 1.15, 2.3, 24, tone(roof, rng), LAYER.MASONRY);

  /* Broken second tower: ragged flat top. */
  const st = P(-2.15, -1.75, 0);
  addCylinder(B, st[0], baseY, st[2], 0.9, gy + 6.2, 0.78, 20, tone(stoneDk, rng), LAYER.MASONRY,
    { ragged: 0.18, rng });

  /* Gatehouse at (2.55, 0): two piers + lintel over a 1.0-wide doorway,
     outer block 1.15 (u) x 2.8 (v) x 3.8 high. */
  const gateCol = tone(stone, rng);
  boxUV(2.55, -0.95, baseY, gy + 3.8, 0.575, 0.45, gateCol);
  boxUV(2.55, 0.95, baseY, gy + 3.8, 0.575, 0.45, tone(stone, rng));
  boxUV(2.55, 0, gy + 2.3, gy + 3.8, 0.575, 0.5, tone(stone, rng));

  /* Curtain walls along v at (1.85, +-3.0). */
  boxUV(1.85, -3.0, baseY, gy + 3.4, 0.25, 1.65, tone(stoneDk, rng));
  boxUV(1.85, 3.0, baseY, gy + 4.0, 0.25, 1.5, tone(stoneDk, rng));
}

/* ---------- Erdtree foot city ---------- */

export function buildCityMesh(B, { scene, rng }) {
  const gy = scene.ground(CITY.x, CITY.z);
  const baseY = gy - 0.75;
  const R = CITY.ring;
  const Y = [0, 1, 0];

  const stone = matRgb(scene, 'STONE@erd', '#cfc2a6');
  const stoneDk = matRgb(scene, 'STONE_DK@erd', '#948369');
  const gold = matRgb(scene, 'GOLD@erd', '#ffd67d');

  const towers = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + 0.14;
    const h = 3.9 + ((i * 3) % 5) * 0.62 + rng() * 0.55;
    const w = 1.15 + rng() * 0.3;
    const broken = (i === 2 || i === 6);
    const x = CITY.x + Math.cos(a) * R, z = CITY.z + Math.sin(a) * R;
    towers.push({ a, x, z, w, h, broken });
    const radial = [Math.cos(a), 0, Math.sin(a)], tang = [-Math.sin(a), 0, Math.cos(a)];
    const col = tone(i % 3 ? stone : stoneDk, rng);
    addBox(B, [x, (baseY + gy + h) / 2, z], radial, Y, tang, w / 2, (gy + h - baseY) / 2, w / 2,
      col, LAYER.MASONRY);
    if (broken) {
      const rw = w * 0.72;
      addBox(B, [x + (rng() - 0.5) * w * 0.2, gy + h + 0.28, z + (rng() - 0.5) * w * 0.2],
        [Math.cos(a + 0.24), 0, Math.sin(a + 0.24)], Y,
        [-Math.sin(a + 0.24), 0, Math.cos(a + 0.24)], rw / 2, 0.28, w * 0.64 / 2,
        tone(stoneDk, rng), LAYER.MASONRY);
    } else {
      const rCol = tone(i % 2 ? stoneDk : stone, rng);
      addCone(B, x, gy + h, z, w * 0.96, 2.35 + (i % 3) * 0.38, 16, rCol, LAYER.MASONRY);
    }
  }

  /* Curtain walls between consecutive towers (incl. the wrap segment). */
  for (let i = 0; i < 8; i++) {
    const p0 = towers[i], p1 = towers[(i + 1) % 8];
    const dx = p1.x - p0.x, dz = p1.z - p0.z;
    const chord = Math.hypot(dx, dz);
    const dir = [dx / chord, 0, dz / chord], perp = [-dir[2], 0, dir[0]];
    const mx = (p0.x + p1.x) / 2, mz = (p0.z + p1.z) / 2;
    addBox(B, [mx, (baseY + gy + 3.25) / 2, mz], dir, Y, perp,
      (chord + 0.2) / 2, (gy + 3.25 - baseY) / 2, 0.32, tone(stoneDk, rng), LAYER.MASONRY);
  }

  /* Cathedral + gold spire. */
  const cathA = 2.1;
  const cx = CITY.x + Math.cos(cathA) * 6.9, cz = CITY.z + Math.sin(cathA) * 6.9;
  const cathRadial = [Math.cos(cathA), 0, Math.sin(cathA)];
  const cathTang = [-Math.sin(cathA), 0, Math.cos(cathA)];
  addBox(B, [cx, (baseY + gy + 6.8) / 2, cz], cathRadial, Y, cathTang,
    1.8, (gy + 6.8 - baseY) / 2, 1.35, tone(stone, rng), LAYER.MASONRY);
  addCone(B, cx, gy + 6.7, cz, 2.15, 3.2, 20, tone(stoneDk, rng), LAYER.MASONRY);
  const goldCol = tone(gold, rng, 0.05).map((v) => v * 1.6);
  addCylinder(B, cx, gy + 9.7, cz, 0.16, gy + 12.4, 0.04, 8, goldCol, LAYER.MASONRY, {});

  /* Bridge steps outward at angle -0.63. */
  const ba = -0.63;
  const bRadial = [Math.cos(ba), 0, Math.sin(ba)], bTang = [-Math.sin(ba), 0, Math.cos(ba)];
  for (let i = 0; i < 3; i++) {
    const br = 8.6 + i * 1.25;
    const by = gy + 2.2 + i * 0.22;
    addBox(B, [CITY.x + Math.cos(ba) * br, by, CITY.z + Math.sin(ba) * br],
      bRadial, Y, bTang, 1.15, 0.17, 0.525, tone(stoneDk, rng), LAYER.MASONRY);
  }
}

/* ---------- Caelid deadwood ---------- */

export function buildCaelidDeadwoodMesh(B, { scene, rng }) {
  const base = matRgb(scene, 'ROT_BARK@cae', '#2d231f');
  const seedOff = rng() * 37;
  const colourAt = (x, y, z, nx, ny, nz) => {
    const n1 = C.snoise2(x * 1.8 + z * 0.9 + seedOff, y * 2.2 + nz * 1.7 + seedOff * 0.37, 611);
    const n2 = C.snoise2(z * 3.1 - x * 1.2, y * 4.0 + nx * 2.0, 977);
    const f = clamp(0.92 + 0.14 * n1 + 0.08 * n2, 0.72, 1.16);
    return [base[0] * ALBEDO_MEAN * f, base[1] * ALBEDO_MEAN * f, base[2] * ALBEDO_MEAN * f];
  };

  /* A forking tube from the trunk axis at height fraction f. */
  function fork(start, az, tilt, len, r0, seg) {
    const dir = [Math.sin(tilt) * Math.cos(az), Math.cos(tilt), Math.sin(tilt) * Math.sin(az)];
    const side = [-Math.sin(az), 0, Math.cos(az)];
    const upBend = 0.10 + rng() * 0.14;
    const sideBend = (rng() - 0.5) * 0.3;
    const ts = [0, 0.3, 0.58, 0.82, 1.0];
    const centres = ts.map((tt) => [
      start[0] + dir[0] * len * tt + side[0] * sideBend * len * tt * tt,
      start[1] + dir[1] * len * tt + upBend * len * tt * tt,
      start[2] + dir[2] * len * tt + side[2] * sideBend * len * tt * tt
    ]);
    const radii = ts.map((tt) => Math.max(0.016, r0 * (1 - 0.9 * tt)));
    addTube(B, centres, radii, seg, colourAt, false, 0.2);
  }

  /* Hero dead tree. */
  {
    const hx = CAELID_TREES.heroX, hz = CAELID_TREES.heroZ;
    const gy = scene.ground(hx, hz);
    const H = 7.5;
    const leanAz = rng() * TAU, leanAmt = 0.3 + rng() * 0.55, wiggle = rng() * TAU;
    const centreAt = (t) => {
      const tt = clamp(t, 0, 1);
      const lean = leanAmt * tt * tt;
      return [
        hx + Math.cos(leanAz) * lean + 0.1 * Math.sin(tt * 3.4 + wiggle) * tt,
        gy + t * H,
        hz + Math.sin(leanAz) * lean + 0.1 * Math.cos(tt * 3.1 + wiggle) * tt
      ];
    };
    const radiusAt = (t) => {
      const tt = clamp(t, 0, 1);
      return 0.62 * (1 - 0.66 * tt) * (1 + 0.18 * Math.exp(-tt * 5));
    };
    const ts = [-0.04, 0, 0.16, 0.34, 0.52, 0.7, 0.86, 1.0];
    addTube(B, ts.map(centreAt), ts.map(radiusAt), 14, colourAt, true, 0.18);

    const az0 = rng() * TAU;
    for (let i = 0; i < 4; i++) {
      const f = 0.55 + i * 0.115 + (rng() - 0.5) * 0.04;
      const az = az0 + i * (TAU / 4) + (rng() - 0.5) * 0.5;
      const tilt = clamp(lerp(0.95, 0.45, i / 3) + (rng() - 0.5) * 0.15, 0.3, 1.15);
      const len = (3.0 - i * 0.35) * (0.9 + rng() * 0.25);
      fork(centreAt(f), az, tilt, len, radiusAt(f) * 0.55, 10);
    }

    const raz0 = rng() * TAU;
    for (let i = 0; i < 6; i++) {
      const az = raz0 + i * (TAU / 6) + (rng() - 0.5) * 0.3;
      const spread = 1.5 + rng() * 0.9;
      const r0 = 0.26 + rng() * 0.08;
      const dx = Math.cos(az), dz = Math.sin(az);
      const p0 = [hx + dx * 0.15, gy + 0.55 + rng() * 0.3, hz + dz * 0.15];
      const mx = hx + dx * spread * 0.45, mz = hz + dz * spread * 0.45;
      const p1 = [mx, scene.ground(mx, mz) + 0.12, mz];
      const ex = hx + dx * spread, ez = hz + dz * spread;
      const p2 = [ex, scene.ground(ex, ez) - 0.25, ez];
      const rts = [0, 0.25, 0.5, 0.72, 0.88, 1.0];
      const centres = rts.map((tt) => {
        const a = (1 - tt) * (1 - tt), bb = 2 * (1 - tt) * tt, c = tt * tt;
        return [a * p0[0] + bb * p1[0] + c * p2[0],
                a * p0[1] + bb * p1[1] + c * p2[1],
                a * p0[2] + bb * p1[2] + c * p2[2]];
      });
      const radii = rts.map((tt) => Math.max(0.02, r0 * Math.pow(1 - tt, 0.7)));
      for (let k = 0; k < centres.length; k++) {
        const c = centres[k];
        c[1] = Math.min(c[1], scene.ground(c[0], c[2]) + radii[k] * 0.55);
      }
      addTube(B, centres, radii, 10, colourAt, false, 0.06);
    }
  }

  /* Grove: deterministic scatter with the splat deadForest exclusion idea. */
  const monoX = CAELID_TREES.cx + Math.cos(1.2) * 6.8;
  const monoZ = CAELID_TREES.cz + Math.sin(1.2) * 6.8;
  const exclusions = [
    [CAELID_TREES.heroX, CAELID_TREES.heroZ, 3.2],
    [32.2, 18.4, 4.6],
    [35.8, 14.4, 3.6],
    [32.2, 23.2, 2.4],
    [monoX, monoZ, 1.6]
  ];
  let placed = 0;
  for (let attempt = 0; attempt < 600 && placed < CAELID_TREES.count; attempt++) {
    const a = rng() * TAU, rr = CAELID_TREES.radius * Math.sqrt(rng());
    const x = CAELID_TREES.cx + Math.cos(a) * rr, z = CAELID_TREES.cz + Math.sin(a) * rr;
    let excluded = false;
    for (const e of exclusions) {
      if (Math.hypot(x - e[0], z - e[1]) < e[2]) { excluded = true; break; }
    }
    if (excluded) continue;

    const gy = scene.ground(x, z);
    const h = 2.6 + rng() * 2.6;
    const rBase = 0.26 + rng() * 0.12;
    const leanAz = rng() * TAU, leanAmt = 0.1 + rng() * 0.25, wiggle = rng() * TAU;
    const centreAt = (t) => {
      const tt = clamp(t, 0, 1);
      const lean = leanAmt * tt * tt;
      return [
        x + Math.cos(leanAz) * lean + 0.05 * Math.sin(tt * 3.8 + wiggle) * tt,
        gy + t * h,
        z + Math.sin(leanAz) * lean + 0.05 * Math.cos(tt * 3.3 + wiggle) * tt
      ];
    };
    const radiusAt = (t) => {
      const tt = clamp(t, 0, 1);
      return rBase * (1 - 0.6 * tt) * (1 + 0.15 * Math.exp(-tt * 5));
    };
    const ts = [-0.05, 0, 0.3, 0.55, 0.78, 1.0];
    addTube(B, ts.map(centreAt), ts.map(radiusAt), 10, colourAt, true, 0.1);
    for (let j = 0; j < 2; j++) {
      const f = 0.55 + j * 0.25 + (rng() - 0.5) * 0.08;
      const az = rng() * TAU;
      const tilt = 0.55 + rng() * 0.4;
      const len = h * (0.3 + rng() * 0.14);
      fork(centreAt(f), az, tilt, len, radiusAt(f) * 0.5, 8);
    }
    placed++;
  }
}
