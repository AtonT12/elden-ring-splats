/* farMesh.js — coarse outer ridge ring for the hybrid world edge. Replaces
   the splat far ridges (FAR / FAR_DEEP materials) with a low-poly polar ring
   of noise ridges rising out of the cloud sea around the continent, so the
   island reads as part of a continuous horizon rather than a plate over an
   abyss. Deterministic; no RNG; vertex colours come from the scene's own FAR
   palette (no ALBEDO_MEAN — the far mats are unvarying in the splat bake). */
import { C } from '../../core/index.js';
import { LAYER } from '../../gen/meshBuilder.js';

const SEG = 128;
/* Radial bands from just outside the coast out to the horizon. */
const RADII = [74, 86, 100, 116, 134, 154, 176];
const BASE_Y = -9; // below the splat cloud sea (~-7.5) so it emerges from it

function smoothstep(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/* Ridge height: noise bumps that rise over the first bands, ease off toward
   the horizon, and drop between crests down to the cloud-sea base. */
function ridgeY(r, th) {
  const band = smoothstep(74, 112, r) * (1 - 0.35 * smoothstep(150, 176, r));
  const c = Math.cos(th), s = Math.sin(th);
  const n1 = C.snoise2(c * 2.4, s * 2.4, 219);
  const n2 = C.snoise2(c * 5.1 + 1.3, s * 5.1 - 0.7, 331);
  const n3 = C.snoise2(c * 9.7, s * 9.7 + r * 0.02, 409);
  const h = Math.max(0, n1) * 4.5 + Math.max(0, n2) * 2.6 + Math.max(0, n3) * 1.0;
  return BASE_Y + band * h;
}
function heightAt(x, z) {
  return ridgeY(Math.hypot(x, z), Math.atan2(z, x));
}

export function buildFarRingMesh(B, { scene }) {
  const mats = scene.mats || {};
  const fogCol = C.hexLin((scene.fog && scene.fog.color) || '#3b435e');
  const cloudCol = C.hexLin((mats.FAR_CLOUD || {}).color || '#9aa2c0');
  const deepCol = C.hexLin((mats.FAR_DEEP || {}).color || '#3a4260');
  const farCol = C.hexLin((mats.FAR || {}).color || '#4c5674');
  /* Blend toward the atmospheric fog / cloud-sea palette: an opaque mesh
     ridge must sit near the haze colour or it reads as a solid blue wall. */
  const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const loCol = mix3(deepCol, cloudCol, 0.55);
  const hiCol = mix3(farCol, cloudCol, 0.85);
  const nR = RADII.length;
  const ids = [];
  for (let ri = 0; ri < nR; ri++) {
    const r = RADII[ri];
    ids.push([]);
    for (let a = 0; a < SEG; a++) {
      const th = (a / SEG) * Math.PI * 2;
      const x = Math.cos(th) * r, z = Math.sin(th) * r;
      const y = ridgeY(r, th);
      /* Normal from finite differences of the same height field. */
      const e = 1.0;
      const gx = (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e);
      const gz = (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e);
      let nx = -gx, ny = 1, nz = -gz;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      /* Colour: deep valley tone at the base, lighter crests, a touch of
         per-angle variation so the ring reads as ridges rather than a wall. */
      const t = Math.max(0, Math.min(1, (y - BASE_Y) / 6));
      const w = 0.92 + 0.16 * (0.5 + 0.5 * C.snoise2(Math.cos(th) * 3.3, Math.sin(th) * 3.3, 613));
      const r0 = (loCol[0] + (hiCol[0] - loCol[0]) * t) * w;
      const g0 = (loCol[1] + (hiCol[1] - loCol[1]) * t) * w;
      const b0 = (loCol[2] + (hiCol[2] - loCol[2]) * t) * w;
      ids[ri].push(B.vert(x, y, z, nx, ny, nz, r0, g0, b0, LAYER.SOIL));
    }
  }
  for (let ri = 0; ri < nR - 1; ri++) {
    for (let a = 0; a < SEG; a++) {
      const a1 = (a + 1) % SEG;
      /* CCW seen from +Y: inner a -> inner a1 -> outer a1 -> outer a */
      B.quad(ids[ri][a], ids[ri][a1], ids[ri + 1][a1], ids[ri + 1][a]);
    }
  }
}
