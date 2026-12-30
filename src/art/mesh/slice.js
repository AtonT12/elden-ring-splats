/* slice.js — the Limgrave 40 m vertical slice shared by every mesh builder
   and by the hybrid splat mask. One place for the coordinates so the terrain,
   the architecture, the props and the mask can never drift apart.

   The square sits on the open lowland between the `limgrave` shot camera and
   the keep, so it is mid-ground in the shipped shot and close-up in the dev
   cameras. */

const SLICE = { cx: -24, cz: 26, size: 40 };
export const SLICE_MIN = [SLICE.cx - SLICE.size / 2, SLICE.cz - SLICE.size / 2];
export const SLICE_MAX = [SLICE.cx + SLICE.size / 2, SLICE.cz + SLICE.size / 2];

/* The terrain mesh and the terrain splat mask both extend this far past the
   square: a ground splat centred just outside the square still has a disc that
   reaches into it, and at equal height it would z-fight with the mesh edge. */
export const SLICE_MARGIN = 0.3;

/* A ruined wall running along x, and a small round tower beside it. */
export const WALL = { x0: -30, z0: 30, x1: -22, z1: 30, height: 3.2, thick: 0.6 };
export const TOWER = { x: -18, z: 32, radius: 1.6, height: 6.5 };

/* One boulder and one dead tree (trunk + branch tubes, no canopy: the canopy
   volume stays a splat concern). */
export const ROCK = { x: -28, z: 36, radius: 1.5 };
export const TRUNK = { x: -20, z: 24, height: 5.0, radius: 0.35 };

/* Prop volumes shared by the hybrid splat mask (main.js) and the grass
   placement (grassMesh.js), so the two cannot drift. Ground is sampled along
   the wall (not just its endpoints) so a dip under the wall is covered. */
export function sliceVolumes(scene) {
  const M = SLICE_MARGIN, g = scene.ground;
  let gyMin = Infinity, gyMax = -Infinity;
  for (let k = 0; k <= 8; k++) {
    const t = k / 8;
    const y = g(WALL.x0 + (WALL.x1 - WALL.x0) * t, WALL.z0 + (WALL.z1 - WALL.z0) * t);
    if (y < gyMin) gyMin = y;
    if (y > gyMax) gyMax = y;
  }
  const towerG = g(TOWER.x, TOWER.z), trunkG = g(TRUNK.x, TRUNK.z);
  /* 1.35x radius on the boulder: displaced icosphere vertices can exceed the
     nominal radius (measured +0.07 m on some seeds). */
  const rockR = ROCK.radius * 1.35 + M, towerR = TOWER.radius + M, trunkR = TRUNK.radius + M;
  return {
    wall: {
      x0: WALL.x0 - M, x1: WALL.x1 + M,
      z0: Math.min(WALL.z0, WALL.z1) - WALL.thick / 2 - M,
      z1: Math.max(WALL.z0, WALL.z1) + WALL.thick / 2 + M,
      y0: gyMin - M, y1: gyMax + WALL.height + M
    },
    tower: { x: TOWER.x, z: TOWER.z, r: towerR, r2: towerR * towerR, y0: towerG - M, y1: towerG + TOWER.height + M },
    rock: { x: ROCK.x, z: ROCK.z, r: rockR, cy: g(ROCK.x, ROCK.z) + ROCK.radius * 0.5, r2: rockR * rockR },
    trunk: { x: TRUNK.x, z: TRUNK.z, r: trunkR, r2: trunkR * trunkR, y0: trunkG - M, y1: trunkG + TRUNK.height + M }
  };
}
