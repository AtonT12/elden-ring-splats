/* skyParams.js — per-scene sky/post parameters + JS mirrors of the
   TSL sky terms. Pure module (no browser APIs): `node --test` safe.
   Mirrors js/render.js applySky (R.* assignments) exactly. */
import { C } from '../../core/index.js';
import { flags } from '../../core/flags.js';

function norm3(v, fallback) {
  const a = Array.isArray(v) && v.length === 3 ? v : fallback;
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

/* Sun disc: 1 - smoothstep(0.052, 0.085, sd) with sd = angular distance.
   JS mirror of the TSL term in skyNode.js. */
export function sunDiscAmount(sd) {
  const t = Math.min(1, Math.max(0, (sd - 0.052) / (0.085 - 0.052)));
  return 1 - t * t * (3 - 2 * t);
}

/* Moon disc: 1 - smoothstep(size*0.92, size, md). */
export function moonDiscAmount(md, size) {
  const e0 = size * 0.92, e1 = Math.max(size, 1e-4);
  const t = Math.min(1, Math.max(0, (md - e0) / (e1 - e0)));
  return 1 - t * t * (3 - 2 * t);
}

/* Azimuth degrees from +z toward +x, elevation degrees from the horizon.
   Shared by the sky sun disc, the bake light dir and the transmittance
   march so ?sunAzimuth/?sunElevation move one sun everywhere (M2a). */
export function sunDirFromAzEl(azDeg, elDeg) {
  const az = azDeg * Math.PI / 180, el = elDeg * Math.PI / 180;
  const ce = Math.cos(el);
  return norm3([ce * Math.sin(az), Math.sin(el), ce * Math.cos(az)], [0, 1, 0]);
}

/* Effective sun dir: scene default unless overridden per-axis (degrees).
   Missing axes keep the scene's own azimuth/elevation. */
export function resolveSunDir(scene, over) {
  const base = norm3(scene.sunDir || scene.light, [0, 1, 0]);
  if (!over || (over.azimuth == null && over.elevation == null)) return base;
  const el0 = Math.asin(Math.min(1, Math.max(-1, base[1]))) * 180 / Math.PI;
  let az0 = Math.atan2(base[0], base[2]) * 180 / Math.PI;
  if (az0 < 0) az0 += 360;
  const az = over.azimuth == null ? az0 : over.azimuth;
  const el = over.elevation == null ? el0 : over.elevation;
  return sunDirFromAzEl(az, el);
}

export function skyParams(scene, over) {
  const grade = scene.grade || {};
  const mo = scene.moon || { pos: [0.5, 0.5], size: 0.06, color: '#ffffff', i: 0 };
  const sunDir = (over && over.sunDir) ? norm3(over.sunDir, [0, 1, 0]) : resolveSunDir(scene, over);
  const moonDir = scene.moon && Array.isArray(scene.moon.dir)
    ? norm3(scene.moon.dir, [0, 1, 0])
    : norm3([-sunDir[0], 0.45, -sunDir[2]], [0, 1, 0]);
  const fh = scene.fog.height || { base: 0, density: 0.008, falloff: 0.24, strength: 0.8 };
  return {
    top: C.hexLin(scene.sky.top),
    hor: C.hexLin(scene.sky.horizon),
    bot: C.hexLin(scene.sky.bottom),
    sunDir,
    sunCol: C.hexLin(scene.lightCol || '#ffffff'),
    sunDisc: scene.sunDisc === undefined ? 0.18 : scene.sunDisc,
    moonDir,
    moonCol: C.hexLin(mo.color || '#ffffff'),
    moonSize: mo.size === undefined ? 0.06 : mo.size,
    moonI: mo.i === undefined ? 0 : mo.i,
    exposure: scene.exposure === undefined ? 1.25 : scene.exposure,
    gradeWB: (grade.whiteBalance || [1, 1, 1]).slice(),
    gradeSh: (grade.shadowTint || [1, 1, 1]).slice(),
    gradeHi: (grade.highlightTint || [1, 1, 1]).slice(),
    fog: C.hexLin(scene.fog.color),
    fogScatter: C.hexLin(scene.fog.scatterColor || scene.fog.color),
    fogDensity: scene.fog.density,
    fogStart: scene.fog.start,
    fogHeight: (flags && flags.fog2 === false)
      ? { base: fh.base, density: 0, falloff: fh.falloff, strength: 0 }
      : { base: fh.base, density: fh.density, falloff: fh.falloff, strength: fh.strength },
    shaft: scene.shaft !== undefined ? scene.shaft : (scene.id === 'limgrave' ? 0 : 0.10)
  };
}
