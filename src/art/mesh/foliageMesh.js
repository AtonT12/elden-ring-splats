/* foliageMesh.js — leaf-card crown for the slice tree (propMesh's trunk and
   branches, no canopy of its own). ~500 diamond quads (4 verts / 2 tris each)
   around (TRUNK.x, ground + 3.6, TRUNK.z), biased to the upper tree, all
   LAYER.GRASS, appended to the caller's builder.

   Each leaf lies in the plane perpendicular to its stored normal N (outward
   from the crown centre blended with +Y, plus rng jitter), with in-plane
   axes (A, Bp) right-handed (A x Bp = N). The diamond verts go around the
   plane in A/Bp order, so the quad's geometric normal is +N and winding
   agrees with the stored normals by construction. */
import { C } from '../../core/index.js';
import { ALBEDO_MEAN } from '../../gen/bakeTerms.js';
import { LAYER } from '../../gen/meshBuilder.js';
import { TRUNK } from './slice.js';

const COUNT = 500;
const LEAF_DARK = C.hexLin('#465c26'); // olive
const LEAF_LIGHT = C.hexLin('#97a944'); // yellow-green

function norm3(x, y, z) {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

export function buildFoliageMesh(B, { scene, rng }) {
  const groundY = scene.ground(TRUNK.x, TRUNK.z);
  const cx = TRUNK.x, cy = groundY + 3.6, cz = TRUNK.z;

  for (let i = 0; i < COUNT; i++) {
    const az = rng() * C.TAU;
    const rad = 2.2 * Math.sqrt(rng());
    const tri = (rng() + rng()) * 0.5; // 0..1, centred 0.5 (triangular)
    let px = cx + Math.cos(az) * rad + (rng() - 0.5) * 0.24;
    let py = cy + ((tri * 2 - 1) * 0.9 + 0.35) + (rng() - 0.5) * 0.24;
    let pz = cz + Math.sin(az) * rad + (rng() - 0.5) * 0.24;

    /* Stored normal: outward from the crown centre, blended up, jittered. */
    const out = norm3(px - cx, py - cy, pz - cz);
    let nx = out[0] * 0.65 + (rng() - 0.5) * 0.35;
    let ny = out[1] * 0.65 + 0.75 + (rng() - 0.5) * 0.35;
    let nz = out[2] * 0.65 + (rng() - 0.5) * 0.35;
    [nx, ny, nz] = norm3(nx, ny, nz);

    /* In-plane basis (T1, T2) with T1 x T2 = N, rotated by a random phi. */
    const ref = Math.abs(ny) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const d = ref[0] * nx + ref[1] * ny + ref[2] * nz;
    const t1 = norm3(ref[0] - d * nx, ref[1] - d * ny, ref[2] - d * nz);
    const t2 = [ny * t1[2] - nz * t1[1], nz * t1[0] - nx * t1[2], nx * t1[1] - ny * t1[0]]; // N x T1
    const phi = rng() * C.TAU;
    const cp = Math.cos(phi), sp = Math.sin(phi);
    const ax = t1[0] * cp + t2[0] * sp, ay = t1[1] * cp + t2[1] * sp, az2 = t1[2] * cp + t2[2] * sp;
    const bx2 = -t1[0] * sp + t2[0] * cp, by2 = -t1[1] * sp + t2[1] * cp, bz2 = -t1[2] * sp + t2[2] * cp;

    const len = 0.18 + rng() * 0.17;
    const wid = len * (0.45 + rng() * 0.25);
    const t = rng();
    const shade = (0.85 + rng() * 0.35) * ALBEDO_MEAN;
    const r = (LEAF_DARK[0] + (LEAF_LIGHT[0] - LEAF_DARK[0]) * t) * shade;
    const g = (LEAF_DARK[1] + (LEAF_LIGHT[1] - LEAF_DARK[1]) * t) * shade;
    const b = (LEAF_DARK[2] + (LEAF_LIGHT[2] - LEAF_DARK[2]) * t) * shade;

    const hl = len / 2, hw = wid / 2;
    const v0 = B.vert(px + ax * hl, py + ay * hl, pz + az2 * hl, nx, ny, nz, r, g, b, LAYER.GRASS);
    const v1 = B.vert(px + bx2 * hw, py + by2 * hw, pz + bz2 * hw, nx, ny, nz, r, g, b, LAYER.GRASS);
    const v2 = B.vert(px - ax * hl, py - ay * hl, pz - az2 * hl, nx, ny, nz, r, g, b, LAYER.GRASS);
    const v3 = B.vert(px - bx2 * hw, py - by2 * hw, pz - bz2 * hw, nx, ny, nz, r, g, b, LAYER.GRASS);
    B.quad(v0, v1, v2, v3);
  }
}
