/* pipe.js — minimal page driving the new post pipeline (M1.4).
   ?realm=&shot=&seed=aster&count=150000&freeze=1[&animate=1][&backend=webgl]
   Static mode renders 16x Halton into accumRT once, then presents.
   Results land on window.__pipe. */
import * as THREE from 'three/webgpu';
import { build } from '../src/gen/sample.js';
import { sdf } from '../src/art/sdf/index.js';
import { camera as camMod } from '../src/camera/camera.js';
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
R.applySky(scene);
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
/* pixel-art path (M1 欠账): ?pa=1&dith=0.6 */
R.opts.pixelArt = q.get('pa') === '1' ? 1 : 0;
R.opts.dither = R.opts.pixelArt ? num('dith', 0.6) : 0;
await R.upload(cloud, cam);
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
const buf = await R.three.readRenderTargetPixelsAsync(R.pipe.targets.final, 0, 0, W, H);
const half = R.pipe.targets.final.texture.type !== THREE.UnsignedByteType;
const rd = (k) => half ? THREE.DataUtils.fromHalfFloat(buf[k]) : buf[k] / 255;
let sr = 0, sg = 0, sb = 0;
const n = W * H;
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
