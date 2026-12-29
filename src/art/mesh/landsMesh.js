/* landsMesh.js — the hybrid repr's mesh scene for the lands world.

   THIS MILESTONE IS A TEST SCENE, not a migrated region: one green
   heightfield grid patch plus one grey box, built with the pure mesh
   builder and placed on the open plain in the foreground of the `limgrave`
   shot so it is clearly visible against the splat ground.

   Chosen coordinates (limgrave shot: camera ~(4.1, 11.6, 37.1) looking at
   (-29.5, 4.8, 16.5)):
     - grid patch  corner (-15.5, 19.5), 6x6 cells of 1.2 units, lifted
       0.6 above scene.ground (worldGround) so it pokes above the splat
       heightfield instead of being buried in it.
     - grey box    centred at (-5.8, ground+1.15, 23.1), 1.4 x 2.0 x 1.4.
   Both sit ~20-26 units from the limgrave region centre (-31, 17), i.e.
   on the empty lowland between the camera and the keep, and are inside the
   shot's frustum (in front of the target, below the frame centre).

   Deterministic: any randomness goes through meshRng (independent of the
   cloud builder's RNG); `count` is accepted for signature stability only. */
import { createMeshBuilder, gridMesh, boxMesh, meshRng } from '../../gen/meshBuilder.js';

export function buildLandsMesh({ scene, seed, count }) {
  void count;
  const rng = meshRng(scene.id, seed, 'landsMesh/test');
  const B = createMeshBuilder(512, 1024);

  const NX = 6, NZ = 6, DX = 1.2, DZ = 1.2;
  const X0 = -15.5, Z0 = 19.5;
  const LIFT = 0.6;

  gridMesh(B, {
    nx: NX, nz: NZ, x0: X0, z0: Z0, dx: DX, dz: DZ,
    /* Must be a pure function of (x,z): gridMesh samples height() 5x per
       vertex for its central-difference normals, so any per-call randomness
       would tilt the normals by the noise itself. */
    height: (x, z) => scene.ground(x, z) + LIFT + 0.12 * Math.sin(x * 1.7) * Math.cos(z * 1.3),
    color: (x, y, z, nx, ny, nz) => [0.38, 0.52, 0.30]
  });

  const BX = X0 + NX * DX + 2.5;
  const BZ = Z0 + NZ * DZ * 0.5;
  const SY = 2.0;
  boxMesh(B, {
    cx: BX, cy: scene.ground(BX, BZ) + SY * 0.5 + 0.15, cz: BZ,
    sx: 1.4, sy: SY, sz: 1.4, yaw: 0.2 + rng() * 0.4,
    color: [0.60, 0.60, 0.64]
  });

  return B.finish();
}
