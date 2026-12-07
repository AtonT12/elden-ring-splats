/* pipe.js — minimal page driving the new post pipeline (M1.4).
   ?realm=&shot=&seed=aster&count=150000&freeze=1[&animate=1][&backend=webgl]
   Static mode renders 16x Halton into accumRT once, then presents.
   Results land on window.__pipe. */
import * as THREE from 'three/webgpu';
import { build } from '../src/gen/sample.js';
import { sdf } from '../src/art/sdf/index.js';
import { camera as camMod } from '../src/camera/camera.js';
import { materials } from '../src/art/materials.js';
import { createSplatBuffers, fillSplatBuffers, enableWebGLBuffers } from '../src/render/splat/splatBuffers.js';
import { createSplatUniforms, setMaterialUniforms, setSceneUniforms } from '../src/render/splat/splatUniforms.js';
import { createSplatNodes } from '../src/render/splat/splatNodes.js';
import { createSplatGeometry, createSplatMaterial } from '../src/render/splat/splatMaterial.js';
import { createSorter } from '../src/render/splat/sort.js';
import { createPipeline } from '../src/render/post/pipeline.js';
import { skyParams } from '../src/render/sky/skyParams.js';
import { SIGMA, CUTOFF_DEFAULT, KERNEL_2D_DEFAULT } from '../src/render/splat/kernel.js';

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
const renderer = new THREE.WebGPURenderer({
  canvas, antialias: false, alpha: false,
  forceWebGL: q.get('backend') === 'webgl'
});
/* Pin: canvas must show the manual-gamma LDR values raw. three converts the
   canvas to sRGB by default, which would double-apply our pow(1/2.2). */
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
await renderer.init();

const scene = sdf.scenes[realm];
const cloud = await build(scene, q.get('seed') || 'aster', num('count', 150000), null, {});
const table = materials.normalize(scene.mats);
const buffers = createSplatBuffers(cloud.count);
fillSplatBuffers(buffers, cloud);
const u = createSplatUniforms();
setMaterialUniforms(u, table);
u.uMaxPx.value = 42;
u.uSolidGain.value = 1.6;
u.uSigma.value = SIGMA;
u.uKernelCutoff.value = CUTOFF_DEFAULT;
u.uKernel2D.value = KERNEL_2D_DEFAULT;
u.uCovMode.value = 0;
u.uOrient.value = 1;
u.uOriFloor.value = 0.5;
u.uComp.value = 1;
u.uBack.value = 1;
u.uAnimate.value = 0;
u.uFade.value = 1;
u.uDensity.value = Math.min(1.8, Math.max(0.6, Math.sqrt(150000 / cloud.count)));
u.uSunDir.value.set(scene.light[0], scene.light[1], scene.light[2]);

const sorter = createSorter({ count: cloud.count, buffers });
sorter.setCloud(cloud);
if (renderer.backend && renderer.backend.isWebGLBackend === true) enableWebGLBuffers(buffers);
const nodes = createSplatNodes({ buffers, orderRead: sorter.sort.orderRead, u });
const geometry = createSplatGeometry(cloud.count);
const material = createSplatMaterial(nodes);
const mesh = new THREE.Mesh(geometry, material);
mesh.frustumCulled = false;
const splatScene = new THREE.Scene();
splatScene.add(mesh);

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
const anchor = scene.anchors && scene.anchors[preset.focus];
if (anchor) {
  u.uFocus.value = Math.hypot(anchor[0] - cam.position.x, anchor[1] - cam.position.y, anchor[2] - cam.position.z);
}
u.uDof.value = 1.5 * (preset.dof === undefined ? 1 : preset.dof);

const pipeline = createPipeline(renderer, W, H);
const params = skyParams(scene);
setSceneUniforms(u, params);
const tanH = Math.tan(camMod.FOV / 2);
const fwd = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 2).negate();
const frame = {
  quat: cam.quaternion, tanH, aspect: W / H,
  yaw: Math.atan2(-fwd.x, -fwd.z), time: 0
};
const compOpts = { coverBoost: 1.5, bloom: 0.14, w: W, h: H, viewMode: 0 };
const finalOpts = { aa: 1, grain: 1, vignette: 0.11, w: W, h: H };

const t0 = performance.now();
await pipeline.render({
  splatScene, cam, sorter, splatU: u, skyP: params, frame,
  compOpts, finalOpts, isStatic: true, animate: false, time: 0, forceSort: true
});
pipeline.present();
const ms = +(performance.now() - t0).toFixed(1);

/* full-frame mean of finalRT (linear readback, ground truth for capture) */
const buf = await renderer.readRenderTargetPixelsAsync(pipeline.targets.final, 0, 0, W, H);
const half = pipeline.targets.final.texture.type !== THREE.UnsignedByteType;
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
  let t = 0;
  const tick = async () => {
    t += 1 / 30;
    u.uTime.value = t;
    frame.time = t;
    await pipeline.render({
      splatScene, cam, sorter, splatU: u, skyP: params, frame,
      compOpts, finalOpts, isStatic: false, animate: true, time: t, forceSort: false
    });
    pipeline.present();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

document.body.setAttribute('data-state', 'ready');
})().catch(failFast);
