/* grassMesh.js — deterministic grass blade instances for the Limgrave slice.
   Blades are NOT merged into chunk geometry any more: placement produces one
   data record per blade (base position, yaw, height, width, lean, colour) and
   the renderer draws all of them as a single InstancedMesh over a shared
   5-vertex blade template (worldMesh.js). Blades only land on grass-like
   terrain (layer GRASS) outside the prop volumes (slice.js, shared with the
   splat mask). The template winding matches its stored normal by construction
   (see makeGrassTemplateGeometry in worldMesh.js). */
import { C } from '../../core/index.js';
import { ALBEDO_MEAN } from '../../gen/bakeTerms.js';
import { LAYER, meshRng } from '../../gen/meshBuilder.js';
import { SLICE_MIN, SLICE_MAX, sliceVolumes } from './slice.js';
import { createTerrainLookup } from './terrainMesh.js';

const TARGET = 12000;
const MAX_ATTEMPTS = 140000;
const GREEN_TINT = [0.78, 0.92, 0.66];

export function buildGrassInstances({ scene, seed, lookup }) {
  if (!lookup) lookup = createTerrainLookup(scene);
  const rng = meshRng(scene.id, seed, 'chunk/grass');
  const vol = sliceVolumes(scene);
  const wall = vol.wall, tower = vol.tower, rock = vol.rock, trunk = vol.trunk;

  const spanX = SLICE_MAX[0] - SLICE_MIN[0] - 1; // inset 0.5 m each side
  const spanZ = SLICE_MAX[1] - SLICE_MIN[1] - 1;

  const base = new Float32Array(TARGET * 3);
  const yaw = new Float32Array(TARGET);
  const height = new Float32Array(TARGET);
  const width = new Float32Array(TARGET);
  const lean = new Float32Array(TARGET);
  const color = new Float32Array(TARGET * 3);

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

    const yw = rng() * C.TAU;
    const h = 0.25 + rng() * 0.30;
    const w0 = 0.05 + rng() * 0.03;
    const leanAmt = 0.18 + rng() * 0.32; // total bend / height (template is 0.34)
    const vary = 0.9 + rng() * 0.2;

    const i3 = placed * 3;
    base[i3] = x; base[i3 + 1] = y - 0.03; base[i3 + 2] = z;
    yaw[placed] = yw;
    height[placed] = h;
    width[placed] = w0;
    lean[placed] = leanAmt / 0.34;
    /* Tint the golden terrain colour toward green/darker and scale by the
       splat bake's mean albedo variation; the template adds the base->tip
       gradient and the green tint. */
    color[i3] = col[0] * GREEN_TINT[0] * ALBEDO_MEAN * vary;
    color[i3 + 1] = col[1] * GREEN_TINT[1] * ALBEDO_MEAN * vary;
    color[i3 + 2] = col[2] * GREEN_TINT[2] * ALBEDO_MEAN * vary;
    placed++;
  }

  return {
    count: placed,
    base: base.slice(0, placed * 3),
    yaw: yaw.slice(0, placed),
    height: height.slice(0, placed),
    width: width.slice(0, placed),
    lean: lean.slice(0, placed),
    color: color.slice(0, placed * 3)
  };
}
