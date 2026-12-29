/* landmarks.js — region landmarks for the hybrid repr's mesh chunks: the
   Erdtree's giant trunk + buttress roots (the canopy volume stays splats)
   and the Caelid cluster (boulders, a dead tree, a ruined wall). Parametric
   meshes appended to the caller's builder; all randomness comes from the
   caller-supplied rng stream. Trunk/roots reuse propMesh's tube helper and
   bark colour (LAYER.BARK, ALBEDO_MEAN-scaled there). */
import { C } from '../../core/index.js';
import { ALBEDO_MEAN } from '../../gen/bakeTerms.js';
import { buildArchMesh } from './archMesh.js';
import { buildPropMesh, addTube } from './propMesh.js';

const TAU = C.TAU;
const clamp = C.clamp;
const lerp = C.lerp;

export const ERD = { x: 0, z: -30, height: 18, radius: 4.2, rootSpread: 7.5, rootCount: 7 };
export const CAELID = {
  rocks:  [ { x: 33.6, z: 24.6, radius: 1.5 }, { x: 32.2, z: 26.4, radius: 1.1 } ],
  trunks: [ { x: 34.0, z: 26.8, height: 4.8, radius: 0.34 } ],
  wall:   { x0: 30.6, z0: 23.2, x1: 33.2, z1: 23.5, height: 2.9, thick: 0.55 }
};

export function buildErdTreeMesh(B, { scene, rng }) {
  const groundY = scene.ground(ERD.x, ERD.z);
  /* The Erdtree bark is the scene's own BARK@erd tan (#c8b084), not the dark
     prop bark, with GOLD@erd veins like the splat trunk's emissive streaks. */
  const matCol = (key, fallback) => C.hexLin((scene.mats[key] || scene.mats[fallback] || {}).color || '#c8b084');
  const bark = matCol('BARK@erd', 'BARK');
  const dark = matCol('BARK_DK@erd', 'BARK_DK');
  const gold = matCol('GOLD@erd', 'GOLD');
  const veinSeed = rng() * 100;
  const colourAt = (x, y, z) => {
    const ang = Math.atan2(z - ERD.z, x - ERD.x);
    const t1 = 0.5 + 0.5 * C.snoise2(ang * 3.1 + veinSeed, y * 0.5, 331);
    const t2 = C.snoise2(Math.cos(ang) * 5.0, Math.sin(ang) * 5.0 + y * 0.9, 433);
    let r = bark[0] * (0.72 + 0.34 * t1), g = bark[1] * (0.72 + 0.34 * t1), b = bark[2] * (0.72 + 0.34 * t1);
    if (t2 < 0) { const d = -t2 * 0.5; r = lerp(r, dark[0], d); g = lerp(g, dark[1], d); b = lerp(b, dark[2], d); }
    const v = C.snoise2(ang * 4.6 + Math.sin(y * 0.8) * 0.6, y * 0.33, 517);
    const vein = Math.max(0, v - 0.62) / 0.38;
    if (vein > 0) {
      r = lerp(r, gold[0] * 1.7, vein); g = lerp(g, gold[1] * 1.7, vein); b = lerp(b, gold[2] * 1.7, vein);
    }
    return [r * ALBEDO_MEAN, g * ALBEDO_MEAN, b * ALBEDO_MEAN];
  };
  const leanAz = rng() * TAU;
  const leanAmt = 0.25 + rng() * 0.45;
  const wigglePhase = rng() * TAU;

  /* Trunk: 12 rings from slightly below ground to ERD.height, 24 segments
     around. Shaft radius lerps 1.05R -> 0.55R with a base flare (x1.20 at
     ground level, so ~1.25R there) and a per-ring radius wobble of ±5%. */
  const ts = [-0.045, 0, 0.07, 0.16, 0.27, 0.39, 0.51, 0.62, 0.73, 0.83, 0.92, 1.0];
  const wobbles = ts.map(() => 1 + (rng() - 0.5) * 0.10);
  const centres = ts.map((t) => {
    const tt = clamp(t, 0, 1);
    const lean = leanAmt * tt * tt;
    return [
      ERD.x + Math.cos(leanAz) * lean + 0.18 * Math.sin(tt * 3.1 + wigglePhase) * tt,
      groundY + t * ERD.height,
      ERD.z + Math.sin(leanAz) * lean + 0.18 * Math.cos(tt * 2.7 + wigglePhase) * tt
    ];
  });
  const radii = ts.map((t, i) => {
    const tt = clamp(t, 0, 1);
    const shaft = lerp(ERD.radius * 1.05, ERD.radius * 0.55, Math.pow(tt, 0.85));
    return shaft * (1 + 0.20 * Math.exp(-tt * 6)) * wobbles[i];
  });
  addTube(B, centres, radii, 24, colourAt, true, ERD.radius * 0.55 * 0.8);

  /* Buttress roots: tapered tubes starting inside the trunk base (centre
     0.8-1.6 m up near the axis, radius ~0.55R) and sweeping outward and
     down a quadratic curve to ~rootSpread at ground level, thinning to a
     point sunk just below the surface. Each centre is clamped to at most
     ground + 0.6*radius so a root never floats over a dip. */
  const az0 = rng() * TAU;
  for (let i = 0; i < ERD.rootCount; i++) {
    const az = az0 + i * (TAU / ERD.rootCount) + (rng() - 0.5) * 0.3;
    const h0 = groundY + 0.8 + rng() * 0.8;
    const spread = ERD.rootSpread * (0.9 + rng() * 0.2);
    const r0 = ERD.radius * 0.55 * (0.85 + rng() * 0.3);
    const dx = Math.cos(az), dz = Math.sin(az);
    const p0 = [ERD.x + dx * 0.4, h0, ERD.z + dz * 0.4];
    const mx = ERD.x + dx * spread * 0.4, mz = ERD.z + dz * spread * 0.4;
    const p1 = [mx, scene.ground(mx, mz) - 0.15, mz];
    const ex = ERD.x + dx * spread, ez = ERD.z + dz * spread;
    const p2 = [ex, scene.ground(ex, ez) - 0.3, ez];
    const rts = [0, 0.25, 0.5, 0.72, 0.88, 1.0];
    const rCentres = rts.map((tt) => {
      const a = (1 - tt) * (1 - tt), b = 2 * (1 - tt) * tt, c = tt * tt;
      return [
        a * p0[0] + b * p1[0] + c * p2[0],
        a * p0[1] + b * p1[1] + c * p2[1],
        a * p0[2] + b * p1[2] + c * p2[2]
      ];
    });
    const rRadii = rts.map((tt) => Math.max(0.02, r0 * Math.pow(1 - tt, 0.75)));
    for (let k = 0; k < rCentres.length; k++) {
      const c = rCentres[k];
      c[1] = Math.min(c[1], scene.ground(c[0], c[2]) + rRadii[k] * 0.6);
    }
    addTube(B, rCentres, rRadii, 12, colourAt, false, 0.5);
  }
}

export function buildCaelidMesh(B, { scene, rng }) {
  for (const rock of CAELID.rocks) buildPropMesh(B, { scene, rng, rock, trunk: null });
  for (const trunk of CAELID.trunks) buildPropMesh(B, { scene, rng, rock: null, trunk });
  buildArchMesh(B, { scene, rng, wall: CAELID.wall, tower: null });
}
