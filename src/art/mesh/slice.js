/* slice.js — the Limgrave 40 m vertical slice shared by every mesh builder
   and by the hybrid splat mask. One place for the coordinates so the terrain,
   the architecture, the props and the mask can never drift apart.

   The square sits on the open lowland between the `limgrave` shot camera
   (eye ~ (4.1, 11.6, 37.1), looking at (-29.5, 4.8, 16.5)) and the keep, so
   the slice is mid-ground in the shipped shot and close-up in the two dev
   cameras. */

export const SLICE = { cx: -24, cz: 26, size: 40 };
export const SLICE_MIN = [SLICE.cx - SLICE.size / 2, SLICE.cz - SLICE.size / 2];
export const SLICE_MAX = [SLICE.cx + SLICE.size / 2, SLICE.cz + SLICE.size / 2];

/* A ruined wall running along x, and a small round tower beside it. */
export const WALL = { x0: -30, z0: 30, x1: -22, z1: 30, height: 3.2, thick: 0.6 };
export const TOWER = { x: -18, z: 32, radius: 1.6, height: 6.5 };

/* One boulder and one dead tree (trunk + branch tubes, no canopy: the canopy
   volume stays a splat concern). */
export const ROCK = { x: -28, z: 36, radius: 1.5 };
export const TRUNK = { x: -20, z: 24, height: 5.0, radius: 0.35 };

/* Dev cameras for the slice (eye position + look-at target, world space).
   The y values are resolved against scene.ground() by the caller. */
export const DEV_CAMS = {
  eye: { eye: [-12, 1.7, 40], target: [-24, 2.0, 31] },
  mid: { eye: [-10, 8, 40], target: [-26, 1, 30] }
};
