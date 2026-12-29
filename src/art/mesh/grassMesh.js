/* grassMesh.js — deterministic tapered grass blades for the Limgrave slice.
   Each blade is 5 verts / 3 tris (base quad + tip triangle), appended to the
   caller's builder with LAYER.GRASS. Blades only land on grass-like terrain
   (effective base key GROUND/PLAIN/PLAIN_DK, the same rule terrainMesh uses
   for LAYER.GRASS) and outside the prop volumes (slice.js constants, 0.3 m
   margin, same volumes as the splat mask in main.js).

   Winding vs stored normals: with U = blade width direction and
   F = U x +Y (the facing side), the quad is wound (left, right, mid-right,
   mid-left) so its geometric normal is ~+F plus a positive Y component —
   the blade bends toward -F, i.e. away from its facing side, which tilts
   the geometric normal up. The stored normal is +Y tilted toward F, so
   geometric . stored > 0 for both the quad and the tip triangle. */
import { C } from '../../core/index.js';
import { ALBEDO_MEAN } from '../../gen/bakeTerms.js';
import { LAYER } from '../../gen/meshBuilder.js';
import { SLICE_MIN, SLICE_MAX, sliceVolumes } from './slice.js';
import { createTerrainLookup } from './terrainMesh.js';

const TARGET = 12000;
const MAX_ATTEMPTS = 140000;

export function buildGrassMesh(B, { scene, rng, lookup }) {
  if (!lookup) lookup = createTerrainLookup(scene);
  const vol = sliceVolumes(scene);
  const wall = vol.wall, tower = vol.tower, rock = vol.rock, trunk = vol.trunk;

  const spanX = SLICE_MAX[0] - SLICE_MIN[0] - 1; // inset 0.5 m each side
  const spanZ = SLICE_MAX[1] - SLICE_MIN[1] - 1;

  let placed = 0;
  for (let attempt = 0; attempt < MAX_ATTEMPTS && placed < TARGET; attempt++) {
    const x = SLICE_MIN[0] + 0.5 + rng() * spanX;
    const z = SLICE_MIN[1] + 0.5 + rng() * spanZ;
    const y = scene.ground(x, z);

    if (x >= wall.x0 && x <= wall.x1 && z >= wall.z0 && z <= wall.z1 && y >= wall.y0 && y <= wall.y1) continue;
    const tdx = x - tower.x, tdz = z - tower.z;
    if (tdx * tdx + tdz * tdz <= tower.r2 && y >= tower.y0 && y <= tower.y1) continue;
    const rdx = x - rock.x, rdy = y - rock.cy, rdz = z - rock.z;
    if (rdx * rdx + rdy * rdy + rdz * rdz <= rock.r2) continue;
    const kdx = x - trunk.x, kdz = z - trunk.z;
    if (kdx * kdx + kdz * kdz <= trunk.r2 && y >= trunk.y0 && y <= trunk.y1) continue;

    const [col, layer] = lookup(x, y, z, 0, 1, 0);
    if (layer !== LAYER.GRASS) continue;

    const yaw = rng() * C.TAU;
    const ux = Math.cos(yaw), uz = Math.sin(yaw); // width direction U
    const fx = -uz, fz = ux; // facing F = U x +Y
    const h = 0.25 + rng() * 0.30;
    const w0 = 0.05 + rng() * 0.03;
    const w1 = w0 * 0.65;
    const lean = h * (0.18 + rng() * 0.32); // total bend, toward -F (see header)
    const side = (rng() - 0.5) * 0.25 * h; // small sideways drift along U
    const vary = 0.9 + rng() * 0.2;

    /* Stored normal: mostly up, tilted a little toward the facing side. */
    let nx = fx * 0.38, ny = 1, nz = fz * 0.38;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;

    const bx = x, by = y - 0.03, bz = z;
    const tMid2 = 0.55 * 0.55; // bend offset grows as t^2 along the blade
    const mx = bx - fx * lean * tMid2 + ux * side * tMid2;
    const my = by + h * 0.55;
    const mz = bz - fz * lean * tMid2 + uz * side * tMid2;
    const tx = bx - fx * lean + ux * side;
    const ty = by + h;
    const tz = bz - fz * lean + uz * side;

    /* Tint the golden terrain colour toward green/darker so blades read as
       grass on the plain, still at world exposure via ALBEDO_MEAN. */
    const cr = col[0] * 0.78, cg = col[1] * 0.92, cb = col[2] * 0.66;
    const kBase = ALBEDO_MEAN * vary * 0.75;
    const kMid = ALBEDO_MEAN * vary * 0.92;
    const kTip = ALBEDO_MEAN * vary * 1.1;
    const v0 = B.vert(bx - ux * w0 / 2, by, bz - uz * w0 / 2, nx, ny, nz,
      cr * kBase, cg * kBase, cb * kBase, LAYER.GRASS);
    const v1 = B.vert(bx + ux * w0 / 2, by, bz + uz * w0 / 2, nx, ny, nz,
      cr * kBase, cg * kBase, cb * kBase, LAYER.GRASS);
    const v2 = B.vert(mx + ux * w1 / 2, my, mz + uz * w1 / 2, nx, ny, nz,
      cr * kMid, cg * kMid, cb * kMid, LAYER.GRASS);
    const v3 = B.vert(mx - ux * w1 / 2, my, mz - uz * w1 / 2, nx, ny, nz,
      cr * kMid, cg * kMid, cb * kMid, LAYER.GRASS);
    const v4 = B.vert(tx, ty, tz, nx, ny, nz,
      cr * kTip, cg * kTip, cb * kTip, LAYER.GRASS);
    B.quad(v0, v1, v2, v3);
    B.tri(v3, v2, v4);
    placed++;
  }
}
