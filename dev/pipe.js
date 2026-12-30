/* pipe.js — minimal page driving the new post pipeline (M1.4).
   ?realm=&shot=&seed=aster&count=150000&freeze=1[&animate=1][&backend=webgl]
   Static mode renders 16x Halton into accumRT once, then presents.
   Results land on window.__pipe. */
import * as THREE from 'three/webgpu';
import { build } from '../src/gen/sample.js';
import { packCloud } from '../src/gen/pack.js';
import { volumeBounds, volumeDensity, sunTransmittance } from '../src/gen/volume.js';
import { sdf } from '../src/art/sdf/index.js';
import { camera as camMod } from '../src/camera/camera.js';
import { resolveSunDir } from '../src/render/sky/skyParams.js';
import { init } from '../src/render/renderer.js';

const q = new URLSearchParams(location.search);
const num = (k, d) => (q.get(k) === null ? d : parseFloat(q.get(k)));
const realm = q.get('realm') || 'erdtree';
const W = 1600, H = 900;

const pipe = { steps: {} };
window.__pipe = pipe;
const logEl = document.getElementById('log');
function log(...a) {
  logEl.textContent += a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') + '\n';
}
/* Never hang silently: any boot failure lands here and still releases the
   harness wait (Turkish: fail fast with a message, not a 240s timeout). */
function failFast(e) {
  pipe.error = String((e && e.message) || e);
  log('FATAL', pipe.error);
  document.body.setAttribute('data-state', 'ready');
}
window.addEventListener('error', (e) => failFast(e.error || e.message));
window.addEventListener('unhandledrejection', (e) => failFast(e.reason));

await (async function boot() {

const canvas = document.getElementById('c');
/* The facade owns renderer creation (incl. the outputColorSpace pin). */
const R = await init(canvas, { backend: q.get('backend') === 'webgl' ? 'webgl' : undefined });
window.__R = R;
R.setQuality(3);

const scene = sdf.scenes[realm];
if (!scene) throw new Error('unknown realm ' + realm);
const sunDir = resolveSunDir(scene, null);
R.applySky(scene, sunDir);
const cloud = await build(scene, q.get('seed') || 'aster', num('count', 150000), null, {});

const preset = camMod.resolveShot(scene, q.get('shot') || 'hero', W / H);
const cp = Math.cos(preset.pitch), sp = Math.sin(preset.pitch);
const cam = new THREE.PerspectiveCamera(camMod.FOV * 180 / Math.PI, W / H, camMod.NEAR, camMod.FAR);
cam.position.set(
  preset.target[0] + preset.dist * cp * Math.sin(preset.yaw),
  preset.target[1] + preset.dist * sp,
  preset.target[2] + preset.dist * cp * Math.cos(preset.yaw)
);
cam.lookAt(preset.target[0], preset.target[1], preset.target[2]);
cam.updateMatrixWorld();
cam.target = preset.target.slice();
R.opts.shotDof = preset.dof;
const anchor = scene.anchors && scene.anchors[preset.focus];
if (anchor) {
  R.opts.focusDistance = Math.hypot(anchor[0] - cam.position.x, anchor[1] - cam.position.y, anchor[2] - cam.position.z);
}
R.opts.animate = q.get('animate') === '1' ? 1 : 0;
/* M3 screen-space AO A/B: ?gbuf=1|0 forces the pass, ?ao=0..1 its strength. */
if (q.get('gbuf') === '0') R.opts.gbuffer = 0;
else if (q.get('gbuf') === '1') R.opts.gbuffer = 1;
if (q.get('ao') !== null) R.opts.aoStrength = num('ao', 1);
/* Debug views (M3.5): ?view=normals|ao|depth|cover drives R.opts.viewMode so
   gates can assert the pixel-art passthrough and the view bypasses. */
const VIEW = { normals: 1, ao: 2, depth: 3, cover: 4 };
if (VIEW[q.get('view')] !== undefined) R.opts.viewMode = VIEW[q.get('view')];
/* Dynamic resolution (M1.7): ?scale=0.5..1 exercises the scaled RT path. */
if (q.get('scale') !== null) R.setRenderScale(num('scale', 1));
/* M3 volumetric fog / mip bloom overrides (default: follow the tier). */
if (q.get('fog') === '0') R.opts.fog = 0;
else if (q.get('fog') === '1') R.opts.fog = 1;
if (q.get('fogStrength') !== null) R.opts.fogStrength = num('fogStrength', 1);
if (q.get('bloomMip') === '0') R.opts.bloomMip = 0;
else if (q.get('bloomMip') === '1') R.opts.bloomMip = 1;
/* M4.1 temporal AA overrides: ?taa=0|1 forces, ?taaMode=traa|taau picks the
   resolve, ?vel=1 exports the velocity buffer as a PNG (below). Default:
   follow the tier (R.opts.taa stays undefined). */
if (q.get('taa') === '0') R.opts.taa = 0;
else if (q.get('taa') === '1') R.opts.taa = 1;
if (q.get('taaMode') === 'traa' || q.get('taaMode') === 'taau') R.opts.taaMode = q.get('taaMode');
/* M4.3 spatial AA overrides: ?aaMode=tap|fxaa|smaa picks the final-pass AA
   (motion frames with TAA off; TAA/viewMode/pixel-art frames bypass it),
   ?aa=0|1 keeps the legacy master on/off (0 = AA fully off). */
if (q.get('aaMode') === 'tap' || q.get('aaMode') === 'fxaa' || q.get('aaMode') === 'smaa') R.opts.aaMode = q.get('aaMode');
if (q.get('aa') === '0') R.opts.aa = 0;
else if (q.get('aa') === '1') R.opts.aa = 1;
/* M4.5 screen-space DOF2 overrides: ?dof2=0|1 forces the surface-only DOF
   pass (motion frames, viewMode 0; default follows the tier, q4 only). */
if (q.get('dof2') === '0') R.opts.dof2 = 0;
else if (q.get('dof2') === '1') R.opts.dof2 = 1;
/* M4.6 SSGI/SSR overrides: ?ssgi=0|1 and ?ssr=0|1 force the surface/metal
   passes (motion frames, viewMode 0; default follows the tier, q4 only),
   ?ssgiStrength/?ssrStrength scale their surface-masked mix. */
if (q.get('ssgi') === '0') R.opts.ssgi = 0;
else if (q.get('ssgi') === '1') R.opts.ssgi = 1;
if (q.get('ssr') === '0') R.opts.ssr = 0;
else if (q.get('ssr') === '1') R.opts.ssr = 1;
if (q.get('ssgiStrength') !== null) R.opts.ssgiStrength = num('ssgiStrength', 1);
if (q.get('ssrStrength') !== null) R.opts.ssrStrength = num('ssrStrength', 1);
/* M4.7 GPU particles: gate pages default OFF (existing visual gates must
   stay particle-free); ?particles=0|1|rain|ember|dust|<count> opts in, and
   ?particlesN=<count> pins the count via R.setParticles. WebGL never
   constructs a system (facade guard). */
if (q.get('particles') === null) R.opts.particles = 0;
else if (q.get('particles') === 'rain' || q.get('particles') === 'ember' || q.get('particles') === 'dust') R.opts.particles = q.get('particles');
else if (q.get('particles') === '0') R.opts.particles = 0;
else if (q.get('particles') === '1') R.opts.particles = 1;
else if (q.get('particles') !== null) R.opts.particles = num('particles', 0);
if (q.get('particlesN') !== null && R.setParticles) {
  const pk = (q.get('particles') === 'rain' || q.get('particles') === 'ember' || q.get('particles') === 'dust') ? q.get('particles') : 'rain';
  R.setParticles({ kind: pk, count: num('particlesN', 0) });
}
/* M5.0 shader detail override: ?detail=0|1 forces the gate (default:
   follow the tier, R.opts.detail stays undefined). */
if (q.get('detail') === '0') R.opts.detail = 0;
else if (q.get('detail') === '1') R.opts.detail = 1;
/* M6.2 chunked LOD override: ?lod=0|1 forces the far-block split (default:
   follow the tier; pipe pins q3 so LOD is off unless forced), ?lodDist=<m>
   sets the camera-space depth threshold. */
if (q.get('lod') === '0') R.opts.lod = 0;
else if (q.get('lod') === '1') R.opts.lod = 1;
if (q.get('lodDist') !== null) R.opts.lodDist = num('lodDist', 45);
/* pixel-art path (M1 欠账): ?pa=1&dith=0.6 */
R.opts.pixelArt = q.get('pa') === '1' ? 1 : 0;
R.opts.dither = R.opts.pixelArt ? num('dith', 0.6) : 0;
await R.upload(cloud, cam);
/* M3.2 sun-transmittance volume (the fog pass reads it). */
{
  const packed = packCloud(cloud);
  const vb = volumeBounds(scene);
  const vg = volumeDensity({ center: packed.center, rad: cloud.rad, alp: cloud.alp }, vb);
  const vT = sunTransmittance(vg.field, { nx: vg.nx, ny: vg.ny, nz: vg.nz }, vb, sunDir);
  R.setSunVolume({ field: vg.field, T: vT, nx: vg.nx, ny: vg.ny, nz: vg.nz, bounds: vb });
  pipe.volume = { dims: [vg.nx, vg.ny, vg.nz], bounds: vb, kept: vg.kept, dropped: vg.dropped };
}
/* dev handle for tuning scripts (G-buffer / AO sweeps) */
window.__cam = cam;

const t0 = performance.now();
/* Static: one R.draw() adds a single Halton sample (legacy running
   average); loop until the 16-frame average is frozen. */
for (let k = 0; k < 16; k++) {
  await R.draw(cam, 0, W / H);
  if (R.accumK >= 16) break;
}
const ms = +(performance.now() - t0).toFixed(1);

/* full-frame mean of finalRT (linear readback, ground truth for capture) */
const finalRT = R.pipe.targets.final;
const buf = await R.three.readRenderTargetPixelsAsync(finalRT, 0, 0, finalRT.width, finalRT.height);
const half = finalRT.texture.type !== THREE.UnsignedByteType;
const rd = (k) => half ? THREE.DataUtils.fromHalfFloat(buf[k]) : buf[k] / 255;
let sr = 0, sg = 0, sb = 0;
const n = finalRT.width * finalRT.height;
for (let p = 0; p < n; p++) {
  const i = p * 4;
  sr += Math.min(1, Math.max(0, rd(i)));
  sg += Math.min(1, Math.max(0, rd(i + 1)));
  sb += Math.min(1, Math.max(0, rd(i + 2)));
}
const mean = [sr / n, sg / n, sb / n].map((v) => +v.toFixed(4));
pipe.ready = true;
pipe.ms = ms;
pipe.finalMean = mean;
pipe.count = cloud.count;
log('ready', JSON.stringify({ ms, mean, count: cloud.count }));

/* M4.1 velocity export (?vel=1): drive two motion frames (warmup zero +
   one measured), then dump velRT as a PNG data URL on __pipe.velocityPNG
   and as a visible canvas for screenshot eyeballing. Velocity is mapped
   x4 around neutral grey so subpixel motion is visible. */
if (q.get('vel') === '1') {
  try {
    R.opts.animate = 1;
    R.opts.taa = 1;
    const tickFrame = () => { try { if (R.three._nodes && R.three._nodes.nodeFrame) R.three._nodes.nodeFrame.update(); } catch (e) { /* optional */ } };
    tickFrame();
    await R.draw(cam, 0, W / H);
    tickFrame();
    await R.draw(cam, 1 / 30, W / H);
    const velRT = R._velocity && R._velocity.targets.vel;
    if (velRT) {
      const vbuf = await R.three.readRenderTargetPixelsAsync(velRT, 0, 0, velRT.width, velRT.height);
      const vhalf = velRT.texture.type !== THREE.UnsignedByteType;
      const vrd = (k) => vhalf ? THREE.DataUtils.fromHalfFloat(vbuf[k]) : vbuf[k] / 255;
      const vc = document.createElement('canvas');
      vc.width = velRT.width; vc.height = velRT.height;
      const vctx = vc.getContext('2d');
      const img = vctx.createImageData(vc.width, vc.height);
      const clamp255 = (v) => Math.max(0, Math.min(255, Math.round(v * 255)));
      for (let p = 0; p < vc.width * vc.height; p++) {
        const i = p * 4;
        const vx = vrd(i), vy = vrd(i + 1), valid = vrd(i + 2);
        img.data[i] = clamp255(vx * 4 + 0.5);
        img.data[i + 1] = clamp255(vy * 4 + 0.5);
        img.data[i + 2] = clamp255(valid);
        img.data[i + 3] = 255;
      }
      vctx.putImageData(img, 0, 0);
      vc.id = 'velpreview';
      vc.style.cssText = 'position:fixed;right:0;top:0;width:480px;height:auto;z-index:9;';
      document.body.appendChild(vc);
      pipe.velocityPNG = vc.toDataURL('image/png');
      pipe.velocitySize = [velRT.width, velRT.height];
      log('vel-export', JSON.stringify(pipe.velocitySize));
    }
  } catch (e) {
    pipe.velocityError = String((e && e.message) || e);
    log('vel-export-error', pipe.velocityError);
  }
}

if (q.get('animate') === '1') {
  R.opts.animate = 1;
  let t = 0;
  const tick = async () => {
    t += 1 / 30;
    await R.draw(cam, t, W / H);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

document.body.setAttribute('data-state', 'ready');
})().catch(failFast);
