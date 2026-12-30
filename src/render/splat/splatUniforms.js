/* splatUniforms.js — every per-frame / per-scene uniform the splat material
   reads. Kept in one place so the renderer facade can drive it without
   touching the node graph. */
import { Vector2, Vector3, Matrix4 } from 'three/webgpu';
import { uniform, uniformArray } from 'three/tsl';
import { SIGMA, CUTOFF_DEFAULT, KERNEL_2D_DEFAULT } from './kernel.js';

export const MAX_MATERIALS = 64;

export function createSplatUniforms() {
  return {
    /* time / animation */
    uTime: uniform(0),
    uAnimate: uniform(1),
    uFade: uniform(1),
    /* M4 temporal AA: previous frame's view-projection (unjittered) and the
       previous animation time, so the velocity pass can reproject. */
    uPrevViewProj: uniform(new Matrix4()),
    uTimePrev: uniform(0),

    /* footprint */
    uScale: uniform(1),
    uDensity: uniform(1),
    uSolidGain: uniform(1.6),
    uBack: uniform(1),
    uComp: uniform(1),
    uOrient: uniform(1),
    uOriFloor: uniform(0.5),
    uSigma: uniform(SIGMA),
    uMaxPx: uniform(42),
    uKernelCutoff: uniform(CUTOFF_DEFAULT),
    uKernel2D: uniform(KERNEL_2D_DEFAULT),
    uCovMode: uniform(0),          // 0 = areaPreserve, 1 = physical

    /* depth of field (focal band, per-splat) */
    uFocus: uniform(40),
    uDof: uniform(0),

    /* debug */
    uSplatView: uniform(0),
    uViewMode: uniform(0),
    uJit: uniform(new Vector2(0, 0)),

    /* light */
    uSunDir: uniform(new Vector3(0, 1, 0)),
    uSunCol: uniform(new Vector3(1, 1, 1)),
    uRimCol: uniform(new Vector3(1, 1, 1)),
    /* 0.14 -> 0.09: at grazing view angles the rim term fires on every
       ground splat, and with a warm sun colour it read as pink speckle. */
    uRim: uniform(0.09),

    /* fog */
    uFogColor: uniform(new Vector3(0.2, 0.2, 0.25)),
    uFogScatterCol: uniform(new Vector3(0.5, 0.4, 0.3)),
    uFogDensity: uniform(0.008),
    uFogStart: uniform(15),
    uFogHeightBase: uniform(0),
    uFogHeightDensity: uniform(0.008),
    uFogHeightFalloff: uniform(0.24),
    uFogHeightStrength: uniform(0.8),
    /* Legacy tints the fog colour toward uFogScatterCol near the sun
       (sunInscatter * 0.58). M3.3 replaces that unshadowed tint with the
       volumetric in-scatter pass, so this drops to 0 while the fog pass is on
       and neither term is counted twice. */
    uFogScatterMix: uniform(0.58),

    /* material table (float array, 4 per material; see uMatA note above) */
    uMatA: uniformArray(new Float32Array(MAX_MATERIALS * 4), 'float'),
    uSolid: uniformArray(new Float32Array(MAX_MATERIALS), 'float'),
    uDbl: uniformArray(new Float32Array(MAX_MATERIALS), 'float'),
    /* draw class (M3 G-buffer): mirrors art/materials.js classifyPoint —
       uMatPass = explicit rec.pass (-1 when undefined), uMatFar = key starts
       with 'FAR'. The remaining rule (solid/doubleSided && alpha >= 0.7) is
       evaluated per splat in the vertex node. */
    uMatPass: uniformArray(new Float32Array(MAX_MATERIALS).fill(-1), 'float'),
    uMatFar: uniformArray(new Float32Array(MAX_MATERIALS), 'float'),
    /* M5 per-material effect id (0 none, 1 water ripple) + shader detail
       amount, both float arrays (vec4 uniformArray reads back zeros on
       SwiftShader — see the uMatA note). uDetail is the global tier/?
       detail gate multiplied against uMatDetail in later stages. */
    uMatFx: uniformArray(new Float32Array(MAX_MATERIALS), 'float'),
    uMatDetail: uniformArray(new Float32Array(MAX_MATERIALS), 'float'),
    uDetail: uniform(0),
    /* Dev-only draw-class filter (-1 = off). Used by tests/visual/overdraw.mjs
       to measure per-class overdraw before deciding on the three-class draw
       (v4 M3). The classification only runs while a filter is active. */
    uDrawClass: uniform(-1)
  };
}

/* Scene-driven lighting/fog for the splat material. Mirrors the R.* assignments
   in js/render.js applySky that the splat pass reads (sun/rim color, fog). */
export function setSceneUniforms(u, p) {
  u.uSunCol.value.set(p.sunCol[0], p.sunCol[1], p.sunCol[2]);
  u.uRimCol.value.set(p.sunCol[0], p.sunCol[1], p.sunCol[2]);
  u.uFogColor.value.set(p.fog[0], p.fog[1], p.fog[2]);
  u.uFogScatterCol.value.set(p.fogScatter[0], p.fogScatter[1], p.fogScatter[2]);
  u.uFogDensity.value = p.fogDensity;
  u.uFogStart.value = p.fogStart;
  u.uFogHeightBase.value = p.fogHeight.base;
  u.uFogHeightDensity.value = p.fogHeight.density;
  u.uFogHeightFalloff.value = p.fogHeight.falloff;
  u.uFogHeightStrength.value = p.fogHeight.strength;
}
/* Copy a normalized material table (materials.normalize output) into the
   uniform arrays. */
export function setMaterialUniforms(u, table) {
  const a = u.uMatA.array, s = u.uSolid.array, d = u.uDbl.array;
  const p = u.uMatPass.array, f = u.uMatFar.array;
  const fx = u.uMatFx ? u.uMatFx.array : null, dt = u.uMatDetail ? u.uMatDetail.array : null;
  a.fill(0); s.fill(0); d.fill(0); p.fill(-1); f.fill(0);
  if (fx) fx.fill(0);
  if (dt) dt.fill(0);
  if (!table) return;
  const n = Math.min(MAX_MATERIALS, table.list.length);
  for (let i = 0; i < n; i++) {
    a[i * 4] = table.params[i * 4];
    a[i * 4 + 1] = table.params[i * 4 + 1];
    a[i * 4 + 2] = table.params[i * 4 + 2];
    a[i * 4 + 3] = table.params[i * 4 + 3];
    s[i] = table.flags[i] & 1 ? 1 : 0;
    d[i] = table.flags[i] & 2 ? 1 : 0;
    const rec = table.list[i];
    if (rec.pass !== undefined && rec.pass !== null) p[i] = rec.pass;
    f[i] = (rec.key || '').indexOf('FAR') === 0 ? 1 : 0;
    if (fx) fx[i] = rec.fx || 0;
    if (dt) dt[i] = rec.detail || 0;
  }
}
