/* M0 probe + M1.3 coverage harness.
   Renders a real cloud with the new splat material and reports everything the
   plan's M0 list asks for. Results land on window.__probe. */
import * as THREE from 'three/webgpu';
import { Fn, instanceIndex, mrt, textureStore, texture3D, texture3DLoad, uniform, vec2, vec3, vec4, ivec3, float, uv, screenUV, storage, atomicAdd, uint, Loop } from 'three/tsl';
import { build } from '../src/gen/sample.js';
import { sdf } from '../src/art/sdf/index.js';
import { camera as camMod } from '../src/camera/camera.js';
import { materials } from '../src/art/materials.js';
import { createSplatBuffers, fillSplatBuffers, enableWebGLBuffers } from '../src/render/splat/splatBuffers.js';
import { createSplatUniforms, setMaterialUniforms, setSceneUniforms } from '../src/render/splat/splatUniforms.js';
import { createSplatNodes } from '../src/render/splat/splatNodes.js';
import { createSplatGeometry, createSplatMaterial } from '../src/render/splat/splatMaterial.js';
import { createSorter } from '../src/render/splat/sort.js';
import { createCompositeUniforms, setCompositeUniforms, compositeColorNode } from '../src/render/post/composite.js';
import { animCPU } from '../src/gen/anim.js';
import { skyParams } from '../src/render/sky/skyParams.js';
import { createSkyUniforms, setSkyUniforms, skyRayFromNdc, skyColorNode } from '../src/render/sky/skyNode.js';
import { varyingProperty, positionGeometry } from 'three/tsl';

const q = new URLSearchParams(location.search);
const num = (k, d) => (q.get(k) === null ? d : parseFloat(q.get(k)));
const realm = q.get('realm') || 'erdtree';
const count = num('count', 150000);
const W = 1600, H = 900;
const ROI = [0.20, 0.28, 0.80, 0.48];

const probe = { steps: {}, errors: [] };
window.__probe = probe;
const logEl = document.getElementById('log');
function log(...a) {
  const line = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
  probe.steps.log = (probe.steps.log || []).concat(line);
  logEl.textContent += line + '\n';
}
const ONLY = q.get('only') ? q.get('only').split(',') : null;
async function step(name, fn) {
  if (ONLY && !ONLY.includes(name) && name !== 'cloud' && name !== 'renderer' && name !== 'adapter') {
    probe.steps[name] = 'skipped';
    return;
  }
  try {
    const r = await fn();
    probe.steps[name] = r === undefined ? 'ok' : r;
    log('ok  ', name, r === undefined ? '' : r);
  } catch (err) {
    probe.errors.push(name + ': ' + (err && err.message || err));
    probe.steps[name] = 'FAILED: ' + (err && err.message || err);
    log('FAIL', name, String(err && err.message || err));
  }
}

/* ---------- adapter / backend ---------- */
await step('adapter', async () => {
  if (!navigator.gpu) return { webgpu: false };
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return { webgpu: true, adapter: null };
  const info = adapter.info || {};
  return {
    webgpu: true,
    vendor: info.vendor, architecture: info.architecture, description: info.description,
    isFallbackAdapter: adapter.isFallbackAdapter === true,
    maxStorageBuffersPerShaderStage: adapter.limits.maxStorageBuffersPerShaderStage,
    maxTextureDimension3D: adapter.limits.maxTextureDimension3D
  };
});

/* ---------- renderer ---------- */
const canvas = document.getElementById('c');
const forceWebGL = q.get('backend') === 'webgl';
const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, alpha: false, forceWebGL });
await renderer.init();
await step('renderer', async () => ({
  backend: renderer.backend && renderer.backend.isWebGLBackend === true ? 'webgl2' : 'webgpu',
  vertexTextureUnits: renderer.backend && renderer.backend.gl
    ? renderer.backend.gl.getParameter(renderer.backend.gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) : null
}));

/* ---------- cloud ---------- */
const scene = sdf.scenes[realm];
let cloud;
if (q.get('synthetic') === '1') {
  /* one splat facing the camera, for backend-vs-backend material comparison */
  const preset0 = camMod.resolveShot(scene, q.get('shot') || 'hero', W / H);
  const cp0 = Math.cos(preset0.pitch), sp0 = Math.sin(preset0.pitch);
  const eye0 = [
    preset0.target[0] + preset0.dist * cp0 * Math.sin(preset0.yaw),
    preset0.target[1] + preset0.dist * sp0,
    preset0.target[2] + preset0.dist * cp0 * Math.cos(preset0.yaw)
  ];
  const n = num('scount', 1);
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
  const col = new Float32Array(n * 3), rad = new Float32Array(n), alp = new Float32Array(n);
  const ani = new Float32Array(n), pha = new Float32Array(n), ao = new Float32Array(n);
  const ori = new Float32Array(n), mat = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    if (q.get('sgrid') === '1') {
      const gx = (i % 200) - 100, gy = Math.floor(i / 200) - Math.floor(n / 400);
      pos[i * 3] = preset0.target[0] + gx * 0.12;
      pos[i * 3 + 1] = preset0.target[1] + gy * 0.12;
      pos[i * 3 + 2] = preset0.target[2];
    } else {
      pos[i * 3] = preset0.target[0];
      pos[i * 3 + 1] = preset0.target[1];
      pos[i * 3 + 2] = preset0.target[2];
    }
    const dx = eye0[0] - pos[i * 3], dy = eye0[1] - pos[i * 3 + 1], dz = eye0[2] - pos[i * 3 + 2];
    const l = Math.hypot(dx, dy, dz) || 1;
    nor[i * 3] = dx / l; nor[i * 3 + 1] = dy / l; nor[i * 3 + 2] = dz / l;
    col[i * 3] = 1; col[i * 3 + 1] = 1; col[i * 3 + 2] = 1;
    rad[i] = num('srad', 2.0);
    alp[i] = num('salp', 0.5);
    ao[i] = 1;
    ori[i] = num('sori', 0.92);
  }
  cloud = { count: n, pos, nor, col, rad, alp, ani, pha, ao, ori, mat, hash: 'SYNTH', radHash: 'SYNTH' };
} else {
  cloud = await build(scene, 'aster', count, null, {});
}
await step('cloud', async () => ({ count: cloud.count, hash: cloud.hash, radHash: cloud.radHash }));

const table = materials.normalize(scene.mats);
const buffers = createSplatBuffers(cloud.count);
fillSplatBuffers(buffers, cloud);
const u = createSplatUniforms();
setMaterialUniforms(u, table);

/* legacy defaults for the main coverage gate */
u.uMaxPx.value = num('maxPx', 42);
u.uSolidGain.value = num('gain', 1.6);
u.uSigma.value = num('sigma', 0.339);
u.uKernelCutoff.value = num('cutoff', 2.95);
u.uKernel2D.value = num('kernel2d', 0.3);
u.uCovMode.value = q.get('cov') === 'physical' ? 1 : 0;
u.uOrient.value = q.get('orient') === '0' ? 0 : 1;
u.uOriFloor.value = num('ofloor', 0.5);
u.uComp.value = q.get('comp') === '0' ? 0 : 1;
u.uBack.value = q.get('back') === '0' ? 0 : 1;
u.uSplatView.value = num('splatView', 0);
u.uViewMode.value = num('viewMode', 0);
u.uScale.value = num('scale', 1);
u.uDensity.value = q.get('density') === null
  ? Math.min(1.8, Math.max(0.6, Math.sqrt(150000 / cloud.count)))
  : num('density', 1);
u.uAnimate.value = 0;
u.uFade.value = 1;
const legacyFoot = q.get('legacyFoot') === '1';
u.uSunDir.value.set(scene.light[0], scene.light[1], scene.light[2]);

/* M6.1: ?bins= sets the sorter bin count (default BIN_COUNT=16384);
   ?bins=4096 reproduces the pre-M6.1 sorter as a control. */
const binsParam = Number.parseInt(q.get('bins') || '', 10);
const sorter = createSorter({
  count: cloud.count, buffers,
  binCount: Number.isFinite(binsParam) && binsParam > 0 ? binsParam : undefined
});
sorter.setCloud(cloud);
if (renderer.backend && renderer.backend.isWebGLBackend === true) enableWebGLBuffers(buffers);
const nodes = createSplatNodes({ buffers, orderRead: sorter.sort.orderRead, u, legacy: legacyFoot });
const geometry = createSplatGeometry(cloud.count);
const material = createSplatMaterial(nodes);
if (q.get('blend') === 'legacy') {
  material.blending = THREE.CustomBlending;
  material.blendSrc = THREE.SrcAlphaFactor;
  material.blendDst = THREE.OneMinusSrcAlphaFactor;
  material.blendSrcAlpha = THREE.OneFactor;
  material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  material.needsUpdate = true;
}
const mesh = new THREE.Mesh(geometry, material);
mesh.frustumCulled = false;
const threeScene = new THREE.Scene();
threeScene.add(mesh);

/* ---------- camera from the legacy preset ---------- */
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

/* focus distance + DOF as the legacy gate uses them */
const anchor = scene.anchors && scene.anchors[preset.focus];
if (anchor) {
  u.uFocus.value = Math.hypot(anchor[0] - cam.position.x, anchor[1] - cam.position.y, anchor[2] - cam.position.z);
}
u.uDof.value = num('dof', 1.5) * (preset.dof === undefined ? 1 : preset.dof);

/* ---------- sort + first frame ---------- */
const rt = new THREE.RenderTarget(W, H, {
  type: q.get('rt') === 'byte' ? THREE.UnsignedByteType : THREE.HalfFloatType,
  depthBuffer: q.get('nodepth') !== '1',
  samples: q.get('samples') === null ? 0 : Number(q.get('samples'))
});
const readAlpha = (b, k) => (rt.texture.type === THREE.UnsignedByteType
  ? b[k] / 255
  : THREE.DataUtils.fromHalfFloat(b[k]));
renderer.setClearColor(0x000000, 0);

await step('warmup', async () => {
  /* The first render is what uploads the storage buffers to the GPU, and on
     the WebGL backend the pipeline must be compiled before the measured
     render or the draw silently produces nothing. */
  try { await renderer.compileAsync(threeScene, cam); } catch (e) { /* optional */ }
  for (let i = 0; i < 2; i++) {
    renderer.setRenderTarget(rt);
    renderer.clear();
    renderer.render(threeScene, cam);
  }
  return 'ok';
});

await step('sort', async () => {
  if (q.get('nosort') === '1') {
    const arr = sorter.sort.orderAttribute.array;
    for (let i = 0; i < arr.length; i++) arr[i] = i;
    sorter.sort.orderAttribute.needsUpdate = true;
    return 'identity (nosort)';
  }
  const t0 = performance.now();
  sorter.update(renderer, cam, { force: true, now: 0, animating: false, time: 0 });
  return { ms: +(performance.now() - t0).toFixed(2) };
});

function halton(i, b) {
  let f = 0, inv = 1 / b, cur = inv;
  while (i > 0) { f += (i % b) * cur; i = Math.floor(i / b); cur *= inv; }
  return f;
}
/* Readback origin: legacy coverStats reads the canvas with WebGL
   bottom-left origin. three's WebGPU readRenderTargetPixelsAsync returns
   rows top-first (copyTextureToBuffer), while the WebGL backend goes
   through gl.readPixels (bottom-left). Flip the ROI / pixel rows on the
   WebGPU path so both measure the same band. ?roiFlip=1/0 forces it. */
function backendIsGL() {
  return !!(renderer.backend && renderer.backend.isWebGLBackend === true);
}
function readRow(pyBottom) {
  const flipParam = q.get('roiFlip');
  const flip = flipParam === '1' ? true : flipParam === '0' ? false : !backendIsGL();
  return { flip, row: flip ? (H - 1 - pyBottom) : pyBottom };
}
function roiRect() {
  const x = Math.floor(ROI[0] * W);
  const w = Math.max(1, Math.floor((ROI[2] - ROI[0]) * W));
  const h = Math.max(1, Math.floor((ROI[3] - ROI[1]) * H));
  const yBottom = Math.floor(ROI[1] * H);
  const { flip } = readRow(0);
  const y = flip ? (H - yBottom - h) : yBottom;
  return { x, y, w, h };
}

async function renderAndMeasure() {
  const accum = q.get('accum') === '16';
  const { x, y, w, h } = roiRect();
  const n = w * h;
  if (!accum) {
    renderer.setRenderTarget(rt);
    renderer.clear();
    renderer.render(threeScene, cam);
    const buf = await renderer.readRenderTargetPixelsAsync(rt, x, y, w, h);
    const hist = new Uint32Array(256);
    let sum = 0;
    for (let i = 0; i < buf.length; i += 4) {
      const a = Math.min(1, Math.max(0, readAlpha(buf, i + 3)));
      const v = Math.round(a * 255);
      hist[v]++;
      sum += v;
    }
    const below = (t) => { let c = 0; for (let k = 0; k < t; k++) c += hist[k]; return c / n; };
    return { hole: below(13), thin: below(230), mean: sum / n / 255 };
  }
  // 16-frame Halton accumulation, mirroring legacy historyTex averaging
  const sumA = new Float32Array(n);
  for (let k = 0; k < 16; k++) {
    u.uJit.value.set(halton(k + 1, 2) - 0.5, halton(k + 1, 3) - 0.5);
    renderer.setRenderTarget(rt);
    renderer.clear();
    renderer.render(threeScene, cam);
    const buf = await renderer.readRenderTargetPixelsAsync(rt, x, y, w, h);
    for (let i = 0, p = 0; i < buf.length; i += 4, p++) {
      sumA[p] += Math.min(1, Math.max(0, readAlpha(buf, i + 3)));
    }
  }
  u.uJit.value.set(0, 0);
  const hist = new Uint32Array(256);
  let sum = 0;
  for (let p = 0; p < n; p++) {
    const v = Math.round((sumA[p] / 16) * 255);
    hist[v]++;
    sum += v;
  }
  const below = (t) => { let c = 0; for (let k = 0; k < t; k++) c += hist[k]; return c / n; };
  return { hole: below(13), thin: below(230), mean: sum / n / 255, accum: 16 };
}

await step('synth', async () => {
  if (q.get('synthetic') !== '1') return 'skipped';
  /* read the RT at the projected splat centre */
  renderer.setRenderTarget(rt);
  renderer.clear();
  renderer.render(threeScene, cam);
  const p = new THREE.Vector3(cloud.pos[0], cloud.pos[1], cloud.pos[2]).project(cam);
  const px = Math.round((p.x * 0.5 + 0.5) * W), pyBottom = Math.round((p.y * 0.5 + 0.5) * H);
  const { row: pyRead } = readRow(pyBottom);
  const b = await renderer.readRenderTargetPixelsAsync(rt, px, pyRead, 1, 1);
  return {
    pixel: [px, pyBottom],
    rgba: [0, 1, 2, 3].map((k) => +readAlpha(b, k).toFixed(4))
  };
});

await step('skyShot', async () => {
  if (q.get('chain') !== 'sky') return 'skipped';
  cam.updateMatrixWorld();
  const params = skyParams(scene);
  const tanH = Math.tan(camMod.FOV / 2), aspect = W / H;
  const fwd = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 2).negate();
  const yaw = Math.atan2(-fwd.x, -fwd.z);
  const skyGeo = new THREE.BufferGeometry();
  skyGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const skyRT = new THREE.RenderTarget(W, H, { type: THREE.HalfFloatType, depthBuffer: false });
  const frameFor = (quat) => ({ quat, tanH, aspect, yaw, time: 0 });
  const readRGB = async (rt, pxB, pyB) => {
    const { row } = readRow(pyB);
    const b = await renderer.readRenderTargetPixelsAsync(rt, pxB, row, 1, 1);
    return [0, 1, 2].map((k) => +readAlpha(b, k).toFixed(4));
  };
  /* NOTE: in-place .value mutation of TSL uniforms proved dead on re-render
     (uSunDisc=3 changed nothing), so each framing gets a FRESH material +
     uniforms built with its final values (the pattern all probe query params
     already use). */
  const buildSkyScene = (quat) => {
    const ux = createSkyUniforms();
    setSkyUniforms(ux, params, frameFor(quat));
    const vn = varyingProperty('vec2', 'vSkyNdc');
    const m = new THREE.NodeMaterial();
    m.vertexNode = Fn(() => {
      vn.assign(positionGeometry.xy);
      return vec4(positionGeometry, 1);
    })();
    m.fragmentNode = Fn(() => {
      const ray = skyRayFromNdc(ux, vn);
      return vec4(skyColorNode(ux, ray), 1);
    })();
    m.depthTest = false;
    m.depthWrite = false;
    const mesh = new THREE.Mesh(skyGeo, m);
    mesh.frustumCulled = false;
    const sc = new THREE.Scene();
    sc.add(mesh);
    return { scene: sc, u: ux };
  };
  /* hero framing (for the presented screenshot) */
  let hero = buildSkyScene(cam.quaternion);
  let heroScene = hero.scene, heroU = hero.u;
  try { await renderer.compileAsync(heroScene, ortho); } catch (e) { /* optional */ }
  renderer.setRenderTarget(skyRT);
  renderer.setClearColor(0x000000, 1);
  renderer.clear();
  renderer.render(heroScene, ortho);
  /* guaranteed sun check: face the sun, it must land centred and bright */
  const sunCam = new THREE.PerspectiveCamera(camMod.FOV * 180 / Math.PI, aspect, camMod.NEAR, camMod.FAR);
  sunCam.position.copy(cam.position);
  sunCam.lookAt(cam.position.clone().add(new THREE.Vector3(...params.sunDir)));
  sunCam.updateMatrixWorld();
  let sunBuilt = buildSkyScene(sunCam.quaternion);
  let sunScene = sunBuilt.scene;
  try { await renderer.compileAsync(sunScene, ortho); } catch (e) { /* optional */ }
  renderer.setRenderTarget(skyRT);
  renderer.clear();
  renderer.render(sunScene, ortho);
  const sun = await readRGB(skyRT, Math.round(W / 2), Math.round(H / 2));
  if (!(sun[0] > 0.4)) throw new Error('sun disc too dim at centre: ' + JSON.stringify(sun));
  /* hero framing pixel checks (fresh hero scene; presentation uses it too) */
  hero = buildSkyScene(cam.quaternion);
  heroScene = hero.scene; heroU = hero.u;
  renderer.setRenderTarget(skyRT);
  renderer.clear();
  renderer.render(heroScene, ortho);
  const top = await readRGB(skyRT, Math.round(W / 2), Math.round(0.9 * H));
  /* vertical centre-column profile (linear RT values): gradient sanity */
  const strip = [];
  for (const fy of [0.95, 0.8, 0.65, 0.5, 0.35, 0.2, 0.1, 0.03]) {
    strip.push(await readRGB(skyRT, Math.round(W / 2), Math.round(fy * H)));
  }
  const sp = new THREE.Vector3(...params.sunDir).multiplyScalar(100).add(cam.position).project(cam);
  let sunInFrame = null;
  if (Math.abs(sp.x) <= 1 && Math.abs(sp.y) <= 1 && sp.z < 1) {
    const sx = Math.round((sp.x * 0.5 + 0.5) * W), syB = Math.round((sp.y * 0.5 + 0.5) * H);
    sunInFrame = await readRGB(skyRT, sx, syB);
  }
  /* in-place uniform update check: swing the sun onto the hero forward
     axis and re-render the SAME scene — must go bright at centre.
     (per-frame time/camera/jitter depend on in-place updates downstream) */
  heroU.uSunDirV.value.set(fwd.x, fwd.y, fwd.z);
  renderer.setRenderTarget(skyRT);
  renderer.clear();
  renderer.render(heroScene, ortho);
  const sunBoosted = await readRGB(skyRT, Math.round(W / 2), Math.round(H / 2));
  if (!(sunBoosted[0] > 0.3)) {
    throw new Error('in-place uniform update dead: ' + JSON.stringify(sunBoosted));
  }
  /* present the hero framing for eyeballing */
  renderer.setRenderTarget(null);
  renderer.setClearColor(0x000000, 1);
  renderer.clear();
  renderer.render(heroScene, ortho);
  return { sun, sunInFrame, top, strip, sunBoosted, sunDir: params.sunDir.map((v) => +v.toFixed(3)) };
});

await step('shader', async () => {
  const info = await renderer.debug.getShaderAsync(threeScene, cam, mesh);
  const frag = (info && info.fragmentShader) || '';
  const vert = (info && info.vertexShader) || '';
  return {
    vertexHead: vert.split('\n').slice(0, 24).join('\n'),
    fragmentHead: frag.split('\n').slice(0, 24).join('\n'),
    vertexLen: vert.length,
    fragmentLen: frag.length
  };
});

await step('coverage', async () => {
  const t0 = performance.now();
  const cov = await renderAndMeasure();
  return { ...cov, ms: +(performance.now() - t0).toFixed(1), internal: [W, H], maxPx: u.uMaxPx.value };
});

/* ---------- order readback + sort error ---------- */
await step('chainShot', async () => {
  if (q.get('chain') !== 'full') return 'skipped';
  cam.updateMatrixWorld();
  sorter.update(renderer, cam, { force: true, now: 0, animating: false, time: 0 });
  const params = skyParams(scene);
  setSceneUniforms(u, params);
  const tanH = Math.tan(camMod.FOV / 2), aspect = W / H;
  const fwd = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 2).negate();
  const yaw = Math.atan2(-fwd.x, -fwd.z);
  const su = createSkyUniforms();
  setSkyUniforms(su, params, { quat: cam.quaternion, tanH, aspect, yaw, time: 0 });
  const cu = createCompositeUniforms();
  setCompositeUniforms(cu, params, {
    coverBoost: num('cb', 1.5), bloom: num('bloom', 0.14),
    w: W, h: H, viewMode: num('viewMode', 0)
  });
  /* splat pass into the main RT (same as coverage) */
  renderer.setRenderTarget(rt);
  renderer.clear();
  renderer.render(threeScene, cam);
  /* composite quad over the splat RT */
  const vNdc = varyingProperty('vec2', 'vChainNdc');
  const compMat = new THREE.NodeMaterial();
  compMat.vertexNode = Fn(() => {
    vNdc.assign(positionGeometry.xy);
    return vec4(positionGeometry, 1);
  })();
  compMat.fragmentNode = Fn(() => {
    const ndc = vNdc.toVar('chainNdc');
    /* sampling V flipped: three writes RTs top-first, texture() samples
       v=1 from the last row (same convention as src/render/post/pipeline.js) */
    const uv = vec2(ndc.x.mul(0.5).add(0.5), float(0.5).sub(ndc.y.mul(0.5))).toVar('chainUv');
    const ray = skyRayFromNdc(su, ndc);
    return compositeColorNode(cu, su, rt.texture, uv, ray);
  })();
  compMat.depthTest = false;
  compMat.depthWrite = false;
  const compGeo = new THREE.BufferGeometry();
  compGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const compMesh = new THREE.Mesh(compGeo, compMat);
  compMesh.frustumCulled = false;
  const compScene = new THREE.Scene();
  compScene.add(compMesh);
  const compOrtho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const compRT = new THREE.RenderTarget(W, H, { type: THREE.HalfFloatType, depthBuffer: false });
  try { await renderer.compileAsync(compScene, compOrtho); } catch (e) { /* optional */ }
  renderer.setRenderTarget(compRT);
  renderer.clear();
  renderer.render(compScene, compOrtho);
  /* stats over the composited frame */
  const buf = await renderer.readRenderTargetPixelsAsync(compRT, 0, 0, W, H);
  let sr = 0, sg = 0, sb = 0;
  const hist = new Uint32Array(16);
  const n = W * H;
  for (let i = 0, p = 0; i < buf.length; i += 4, p++) {
    const r = Math.min(1, Math.max(0, readAlpha(buf, i)));
    const g = Math.min(1, Math.max(0, readAlpha(buf, i + 1)));
    const b = Math.min(1, Math.max(0, readAlpha(buf, i + 2)));
    sr += r; sg += g; sb += b;
    hist[Math.min(15, Math.floor((0.299 * r + 0.587 * g + 0.114 * b) * 16))]++;
  }
  /* present for eyeballing */
  renderer.setRenderTarget(null);
  renderer.setClearColor(0x000000, 1);
  renderer.clear();
  renderer.render(compScene, compOrtho);
  return {
    mean: [+((sr / n).toFixed(4)), +((sg / n).toFixed(4)), +((sb / n).toFixed(4))],
    hist16: Array.from(hist)
  };
});

await step('order', async () => {
  const arr = await renderer.getArrayBufferAsync(sorter.sort.orderAttribute);
  const order = new Uint32Array(arr);
  const seen = new Uint8Array(cloud.count);
  for (let i = 0; i < cloud.count; i++) seen[order[i]] = 1;
  let missing = 0;
  for (let i = 0; i < cloud.count; i++) if (!seen[i]) missing++;
  return { length: order.length, missing };
});

await step('sortError', async () => {
  const arr = await renderer.getArrayBufferAsync(sorter.sort.orderAttribute);
  const order = new Uint32Array(arr);
  const e = cam.matrixWorldInverse.elements;
  const depthOf = (i) => {
    const i3 = i * 3;
    return -(e[2] * cloud.pos[i3] + e[6] * cloud.pos[i3 + 1] + e[10] * cloud.pos[i3 + 2] + e[14]);
  };
  let identity = 0;
  for (let i = 0; i < order.length; i++) if (order[i] === i) identity++;
  // bin monotonicity along the read-back order (same bin function as the CPU path)
  // M6.1: ?bins= overrides the analysis bin count (default = sorter binCount,
  // 16384 after M6.1); sorter above honours the same ?bins=, so ?bins=4096 is
  // a true pre-M6.1 control (sorter + analysis both at 4096).
  const binsParam = Number.parseInt(q.get('bins') || '', 10);
  const bins = Number.isFinite(binsParam) && binsParam > 0
    ? binsParam : (sorter.sort.binCount || 16384);
  const binNear = sorter.depthRange.value.x;
  const binRange = Math.max(sorter.depthRange.value.y - binNear, 1e-4);
  const binScale = (bins - 1) / binRange;
  const binOf = (i) => {
    const i3 = i * 3;
    const d = -(e[2] * cloud.pos[i3] + e[6] * cloud.pos[i3 + 1] + e[10] * cloud.pos[i3 + 2] + e[14]);
    const b = Math.min(bins - 1, Math.max(0, Math.floor((d - binNear) * binScale)));
    return (bins - 1) - b;
  };
  let binInversions = 0;
  const binsUsed = new Set();
  let prevBin = binOf(order[0]);
  binsUsed.add(prevBin);
  for (let i = 1; i < order.length; i++) {
    const b = binOf(order[i]);
    binsUsed.add(b);
    if (b < prevBin) binInversions++;
    prevBin = b;
  }
  // exact CPU order (far first) for comparison
  const idx = new Uint32Array(cloud.count);
  for (let i = 0; i < cloud.count; i++) idx[i] = i;
  const depths = new Float32Array(cloud.count);
  for (let i = 0; i < cloud.count; i++) depths[i] = depthOf(i);
  const sorted = Array.from(idx).sort((a, b) => depths[b] - depths[a]);
  let exactMatches = 0;
  for (let i = 0; i < order.length; i++) if (order[i] === sorted[i]) exactMatches++;
  let inversions = 0, maxInv = 0, prev = depthOf(order[0]);
  for (let i = 1; i < order.length; i++) {
    const d = depthOf(order[i]);
    if (d > prev + 1e-4) { inversions++; maxInv = Math.max(maxInv, d - prev); }
    prev = d;
  }
  const range = sorter.depthRange.value;
  return {
    inversions, maxInv: +maxInv.toFixed(4),
    identityMatches: identity,
    exactMatches,
    binInversions,
    bins,
    binsUsed: binsUsed.size,
    binSize: +((range.y - range.x) / bins).toFixed(4),
    range: [+range.x.toFixed(2), +range.y.toFixed(2)]
  };
});

/* ---------- OIT experiment (M4.8, ?oit=1): OITPassNode over the volume
   class only (uDrawClass=2, the overdraw.mjs filter). Reference is the
   freshly sorted plain render; the operating points under test keep a
   STALE order (sorted once from a camera yawed 0.45 rad, then rendered at
   the hero camera without re-sorting — i.e. volume sort frequency → 0
   between camera moves) or the identity never-sorted order. OIT caps are
   scored under all four flips (the copy quad's texture orientation is the
   probe's to calibrate, as in the M4.0 TAA rig) and both frame times are
   best-of-two-rounds with a drain readback, so the numbers favour OIT.
   Tests/visual/oit.mjs pins the decision on this. Run with
   ?oit=1&only=oit so the unrelated steps stay skipped. */
await step('oit', async () => {
  if (q.get('oit') !== '1') return 'skipped';
  const { default: OITPassNode } = await import('three/addons/tsl/display/OITPassNode.js');
  const tick = () => { try { if (renderer._nodes && renderer._nodes.nodeFrame) renderer._nodes.nodeFrame.update(); } catch (e) { /* optional */ } };
  const sortAt = (c) => sorter.update(renderer, c, { force: true, now: 0, animating: false, time: 0 });
  const setIdentity = () => {
    const arr = sorter.sort.orderAttribute.array;
    for (let i = 0; i < arr.length; i++) arr[i] = i;
    sorter.sort.orderAttribute.needsUpdate = true;
  };
  const readCap = async (target) => {
    const buf = await renderer.readRenderTargetPixelsAsync(target, 0, 0, target.width, target.height);
    const arr = new Float32Array(target.width * target.height * 4);
    for (let i = 0; i < arr.length; i++) arr[i] = THREE.DataUtils.fromHalfFloat(buf[i] & 0xffff);
    return arr;
  };
  const rgbL1 = (a, b) => {
    let s = 0;
    for (let i = 0; i < a.length; i += 4) {
      s += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    }
    return s / (a.length / 4 * 3);
  };
  const l1Maps = (a, b) => {
    let id = 0, fv = 0, fh = 0, fb = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const j = (y * W + (W - 1 - x)) * 4;
      const k = ((H - 1 - y) * W + x) * 4;
      const l = ((H - 1 - y) * W + (W - 1 - x)) * 4;
      id += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      fv += Math.abs(a[i] - b[k]) + Math.abs(a[i + 1] - b[k + 1]) + Math.abs(a[i + 2] - b[k + 2]);
      fh += Math.abs(a[i] - b[j]) + Math.abs(a[i + 1] - b[j + 1]) + Math.abs(a[i + 2] - b[j + 2]);
      fb += Math.abs(a[i] - b[l]) + Math.abs(a[i + 1] - b[l + 1]) + Math.abs(a[i + 2] - b[l + 2]);
    }
    const n = W * H * 3;
    const maps = { id: id / n, flipV: fv / n, flipH: fh / n, flipBoth: fb / n };
    let bestName = 'id', best = maps.id;
    for (const name of Object.keys(maps)) if (maps[name] < best) { best = maps[name]; bestName = name; }
    return { ...maps, best, bestName };
  };
  const refStats = (a) => {
    let sa = 0, sr = 0, sg = 0, sb = 0, covered = 0, bad = 0;
    for (let i = 0; i < a.length; i += 4) {
      const al = Math.max(0, a[i + 3]);
      sa += al; sr += a[i]; sg += a[i + 1]; sb += a[i + 2];
      if (al > 0.02) covered++;
      if (!Number.isFinite(a[i]) || !Number.isFinite(a[i + 1]) || !Number.isFinite(a[i + 2]) || !Number.isFinite(a[i + 3])) bad++;
    }
    const n = W * H;
    return {
      cover: +(covered / n).toFixed(4), meanAlpha: +(sa / n).toFixed(5),
      meanRgb: [+(sr / n).toFixed(5), +(sg / n).toFixed(5), +(sb / n).toFixed(5)], bad
    };
  };
  const renderPlain = async () => {
    renderer.setRenderTarget(rt);
    renderer.clear();
    renderer.render(threeScene, cam);
    await renderer.readRenderTargetPixelsAsync(rt, 0, 0, 1, 1); /* drain */
  };

  /* OIT copy rig (min.js makeCopyRig shape): the pass node in a fullscreen
     copy-quad material; FRAME-typed updateBefore needs an explicit tick
     between synchronous renders or later frames reuse the first resolve. */
  const oitNode = new OITPassNode(threeScene, cam);
  const oitMat = new THREE.NodeMaterial();
  oitMat.vertexNode = Fn(() => vec4(positionGeometry, 1))();
  oitMat.colorNode = Fn(() => {
    const c = oitNode.toVar('oitOut');
    return vec4(c.rgb, float(1));
  })();
  oitMat.depthTest = false;
  oitMat.depthWrite = false;
  oitMat.transparent = true;
  oitMat.blending = THREE.NoBlending;
  const oitGeo = new THREE.BufferGeometry();
  oitGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  oitGeo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  const oitMesh = new THREE.Mesh(oitGeo, oitMat);
  oitMesh.frustumCulled = false;
  const oitScene = new THREE.Scene();
  oitScene.add(oitMesh);
  const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const renderOit = async () => {
    tick();
    renderer.setRenderTarget(rt);
    renderer.clear();
    renderer.render(oitScene, orthoCam);
    await renderer.readRenderTargetPixelsAsync(rt, 0, 0, 1, 1); /* drain */
  };

  const targetV = new THREE.Vector3(preset.target[0], preset.target[1], preset.target[2]);
  const staleCam = cam.clone();
  staleCam.position.copy(targetV.clone().add(
    cam.position.clone().sub(targetV).applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.45)));
  staleCam.lookAt(targetV);
  staleCam.updateMatrixWorld();

  const out = {
    capable: material.transparent === true && material.blending === THREE.NormalBlending,
    transparent: material.transparent === true,
    blending: material.blending,
    count: cloud.count, w: W, h: H, staleAngleRad: 0.45,
    sortHzBaseline: 20, sortHzVolumeWithOIT: 0
  };
  u.uDrawClass.value = 2;
  u.uJit.value.set(0, 0);
  try { await renderer.compileAsync(threeScene, cam); } catch (e) { /* optional */ }
  try { await renderer.compileAsync(oitScene, orthoCam); } catch (e) { /* optional */ }

  /* reference: freshly sorted plain volume render */
  sortAt(cam);
  await renderPlain();
  const ref = await readCap(rt);
  out.ref = refStats(ref);

  sortAt(staleCam);
  await renderPlain();
  out.plainStaleL1 = +rgbL1(await readCap(rt), ref).toFixed(6);
  setIdentity();
  await renderPlain();
  out.plainIdentityL1 = +rgbL1(await readCap(rt), ref).toFixed(6);

  sortAt(cam);
  await renderOit();
  await renderOit();
  out.oitSorted = l1Maps(await readCap(rt), ref);
  sortAt(staleCam);
  await renderOit();
  out.oitStale = l1Maps(await readCap(rt), ref);
  setIdentity();
  await renderOit();
  out.oitIdentity = l1Maps(await readCap(rt), ref);

  /* sort cost: CPU dispatch submit, and GPU drain (sort + 1px readback) */
  {
    const ts = [];
    for (let i = 0; i < 2; i++) {
      const t0 = performance.now();
      sortAt(cam);
      ts.push(performance.now() - t0);
    }
    out.sortDispatchMs = +Math.min(...ts).toFixed(2);
    const tg = [];
    for (let i = 0; i < 2; i++) {
      const t0 = performance.now();
      sortAt(cam);
      await renderer.readRenderTargetPixelsAsync(rt, 0, 0, 1, 1);
      tg.push(performance.now() - t0);
    }
    out.sortGpuMs = +Math.min(...tg).toFixed(2);
  }

  /* frame times, best of two interleaved rounds (n=3 renders + drain each):
     plain = fresh sort dispatch + plain render; OIT = never-sorted OIT
     render (identity order throughout), the proposed operating point. */
  const timeFrames = async (n, fn) => {
    const t0 = performance.now();
    for (let i = 0; i < n; i++) await fn();
    return (performance.now() - t0) / n;
  };
  const plainRounds = [], oitRounds = [];
  for (let round = 0; round < 2; round++) {
    plainRounds.push(+(await timeFrames(3, async () => { sortAt(cam); await renderPlain(); })).toFixed(1));
    setIdentity();
    oitRounds.push(+(await timeFrames(3, async () => { await renderOit(); })).toFixed(1));
  }
  out.plainRounds = plainRounds;
  out.oitRounds = oitRounds;
  out.plainFrameMs = Math.min(...plainRounds);
  out.oitFrameMs = Math.min(...oitRounds);

  sortAt(cam);
  u.uDrawClass.value = -1;
  try { oitNode.dispose(); } catch (e) { /* optional */ }
  try { oitMat.dispose(); } catch (e) { /* optional */ }
  oitGeo.dispose();
  return out;
});

/* ---------- MRT: do all attachments share the blend? ---------- */
await step('mrtBlend', async () => {
  const mrtRT = new THREE.RenderTarget(64, 64, { type: THREE.HalfFloatType, count: 2 });
  const quad = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.NodeMaterial()
  );
  quad.material.colorNode = vec4(1, 0, 0, 0.5);
  quad.material.mrtNode = mrt({ output: vec4(1, 0, 0, 0.5), aux: vec4(0, 1, 0, 0.5) });
  quad.material.transparent = true;
  quad.material.depthTest = false;
  quad.material.depthWrite = false;
  const s2 = new THREE.Scene();
  s2.add(quad);
  const c2 = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  renderer.setRenderTarget(mrtRT);
  renderer.setClearColor(0x000000, 0);
  renderer.clear();
  renderer.render(s2, c2);
  const read = async (idx) => {
    const b = await renderer.readRenderTargetPixelsAsync(mrtRT, 32, 32, 1, 1, idx);
    return [0, 1, 2, 3].map((k) => +THREE.DataUtils.fromHalfFloat(b[k]).toFixed(3));
  };
  return { output: await read(0), aux: await read(1) };
});

await step('mrtAdditive', async () => {
  const mrtRT = new THREE.RenderTarget(64, 64, { type: THREE.HalfFloatType, count: 2 });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.NodeMaterial());
  quad.material.colorNode = vec4(0.4, 0, 0, 0.4);
  quad.material.mrtNode = mrt({ output: vec4(0.4, 0, 0, 0.4), aux: vec4(0, 0.4, 0, 0.4) });
  quad.material.transparent = true;
  quad.material.blending = THREE.AdditiveBlending;
  quad.material.depthTest = false;
  quad.material.depthWrite = false;
  const s2 = new THREE.Scene();
  s2.add(quad);
  const c2 = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  renderer.setRenderTarget(mrtRT);
  renderer.setClearColor(0x000000, 0);
  renderer.clear();
  renderer.render(s2, c2);
  const b = await renderer.readRenderTargetPixelsAsync(mrtRT, 32, 32, 1, 1, 0);
  return { output: [0, 1, 2, 3].map((k) => +THREE.DataUtils.fromHalfFloat(b[k]).toFixed(3)) };
});

/* ---------- Storage3DTexture ---------- */
await step('storage3D', async () => {
  if (renderer.backend && renderer.backend.isWebGLBackend === true) return 'skipped (webgl backend)';
  const tex = new THREE.Storage3DTexture(8, 8, 8);
  tex.type = THREE.FloatType;
  const write = Fn(() => {
    textureStore(tex, instanceIndex, vec4(1, 0.5, 0.25, 1));
  })().compute(8 * 8 * 8);
  renderer.compute(write);
  const sample = texture3D(tex, vec3(uv().x, uv().y, 0.5));
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.NodeMaterial());
  quad.material.colorNode = vec4(sample.rgb, 1);
  quad.material.depthTest = false;
  const s2 = new THREE.Scene();
  s2.add(quad);
  const c2 = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const rt2 = new THREE.RenderTarget(8, 8, { type: THREE.HalfFloatType });
  renderer.setRenderTarget(rt2);
  renderer.clear();
  renderer.render(s2, c2);
  const b = await renderer.readRenderTargetPixelsAsync(rt2, 4, 4, 1, 1);
  return [0, 1, 2].map((k) => +THREE.DataUtils.fromHalfFloat(b[k]).toFixed(3));
});

/* ---------- u32 atomicAdd scatter (M2.2 field-scatter primitive) ---------- */
await step('atomicSum', async () => {
  if (renderer.backend && renderer.backend.isWebGLBackend === true) return 'skipped (webgl backend)';
  const N = 1024;
  const attr = new THREE.StorageBufferAttribute(new Uint32Array(1), 1, Uint32Array);
  const atomic = storage(attr, 'uint', 1).toAtomic();
  const scatter = Fn(() => {
    atomicAdd(atomic.element(uint(0)), uint(1));
  })().compute(N, [64]);
  renderer.compute(scatter);
  const arr = new Uint32Array(await renderer.getArrayBufferAsync(attr));
  if (arr[0] !== N) throw new Error('atomic sum mismatch: ' + arr[0] + ' !== ' + N);
  return { sum: arr[0], invocations: N };
});

/* ---------- Storage3DTexture exact roundtrip (M2.2 field primitive) ----------
   The older storage3D step above writes a 1D line but samples another slice,
   so it can only ever read zeros — kept as history. This step writes every
   voxel of an 8^3 field and reads exact texels back via texture3DLoad. */
await step('field3D', async () => {
  if (renderer.backend && renderer.backend.isWebGLBackend === true) return 'skipped (webgl backend)';
  const S = 8;
  const tex = new THREE.Storage3DTexture(S, S, S);
  tex.type = THREE.FloatType;
  const write = Fn(() => {
    Loop({ start: 0, end: S, type: 'int', name: 'px', condition: '<' }, ({ px }) => {
      Loop({ start: 0, end: S, type: 'int', name: 'py', condition: '<' }, ({ py }) => {
        Loop({ start: 0, end: S, type: 'int', name: 'pz', condition: '<' }, ({ pz }) => {
          const coords = ivec3(px, py, pz);
          textureStore(tex, coords, vec4(float(px).div(S), float(py).div(S), float(pz).div(S), float(1)));
        });
      });
    });
  })().compute(1);
  renderer.compute(write);
  const outAttr = new THREE.StorageBufferAttribute(new Float32Array(3 * 4), 4, Float32Array);
  const outWrite = storage(outAttr, 'vec4', 3);
  const read = Fn(() => {
    outWrite.element(uint(0)).assign(texture3DLoad(tex, ivec3(0, 0, 0)));
    outWrite.element(uint(1)).assign(texture3DLoad(tex, ivec3(7, 7, 7)));
    outWrite.element(uint(2)).assign(texture3DLoad(tex, ivec3(4, 4, 4)));
  })().compute(1);
  renderer.compute(read);
  const arr = new Float32Array(await renderer.getArrayBufferAsync(outAttr));
  const expect = [0, 0, 0, 1, 7 / 8, 7 / 8, 7 / 8, 1, 0.5, 0.5, 0.5, 1];
  for (let i = 0; i < 12; i++) {
    if (Math.abs(arr[i] - expect[i]) > 1e-6) {
      throw new Error('3D roundtrip mismatch at ' + i + ': ' + arr[i] + ' !== ' + expect[i]);
    }
  }
  return { voxels: S * S * S, exact: true };
});

/* ---------- TSL density-field mirror check (M2.2 fieldNode) ----------
   JS reference (field.js) vs compute scatter on identical synthetic points.
   Throws on mismatch beyond the fixed-point budget — this is the gate. */
await step('fieldMatch', async () => {
  if (renderer.backend && renderer.backend.isWebGLBackend === true) return 'skipped (webgl backend)';
  const { scatterDensity, FIXED_SCALE } = await import('../src/gen/field.js');
  const { scatterDensityGPU } = await import('../src/gen/fieldNode.js');
  const pts = {
    center: new Float32Array([0, 0, 0, 0.2, 0.1, -0.3, -0.4, 0.5, 0.2, 0.6, -0.6, 0.6, 0.5, 0.5, 0.5]),
    rad: new Float32Array([0.5, 0.3, 0.2, 0.4, 1.5]),
    alp: new Float32Array([1.0, 0.8, 0.6, 1.0, 1.0])
  };
  const bounds = { min: [-1, -1, -1], max: [1, 1, 1] };
  const ref = scatterDensity(pts, bounds, 0.25);
  const gpu = await scatterDensityGPU(renderer, pts, bounds, 0.25);
  if (gpu.nx !== ref.nx || gpu.ny !== ref.ny || gpu.nz !== ref.nz) {
    throw new Error('grid mismatch ' + [gpu.nx, gpu.ny, gpu.nz] + ' vs ' + [ref.nx, ref.ny, ref.nz]);
  }
  const Q = 1 / FIXED_SCALE;
  let maxRel = 0, maxAbs = 0, checked = 0, worst = null;
  for (let i = 0; i < ref.field.length; i++) {
    if (ref.field[i] === 0) {
      if (gpu.field[i] !== 0) throw new Error('gpu nonzero where ref zero at ' + i);
      continue;
    }
    checked++;
    const rel = Math.abs(gpu.field[i] - ref.field[i]) / ref.field[i];
    const abs = Math.abs(gpu.field[i] - ref.field[i]);
    maxAbs = Math.max(maxAbs, abs);
    if (ref.field[i] >= 50 * Q) {
      if (rel > maxRel) { maxRel = rel; worst = { i, ref: ref.field[i], gpu: gpu.field[i] }; }
    }
  }
  if (checked === 0) throw new Error('no taps covered');
  if (maxRel >= 0.02) throw new Error('relative error ' + maxRel + ' worst=' + JSON.stringify(worst));
  if (maxAbs > 2 * Q) throw new Error('absolute error ' + maxAbs + ' exceeds 2 quanta ' + (2 * Q));
  return { taps: checked, maxRel: +maxRel.toFixed(5), maxAbs: +maxAbs.toExponential(2) };
});

/* ---------- GPU cone-AO + transmittance vs CPU (M2.2 bakeGPU) ----------
   Directional gate (models differ structurally: CPU shadow is min-pen over
   SUN_T taps, GPU is transmittance exp(-tau); open-sky CPU sh is 0.817
   while GPU T is 1.0 — coverage gates, not sh-equality, are the arbiter).
   Throws on violation. */
await step('bakeMatch', async () => {
  if (renderer.backend && renderer.backend.isWebGLBackend === true) return 'skipped (webgl backend)';
  const { scatterDensity } = await import('../src/gen/field.js');
  const { bakeCloudGPU, noise2Node } = await import('../src/gen/bakeGPU.js');
  const { finishPoint, surfaceKey } = await import('../src/gen/bakeCPU.js');
  const bounds = { min: [-2, -2, -2], max: [2, 2, 2] };
  const res = 0.25;
  const LC = [1, 1, 1], AC = [0.2, 0.2, 0.2];
  const mkB = (over) => Object.assign({
    rng: () => 0.5, macro: () => 1, L: [0, 1, 0], lc: LC, ac: AC,
    shadow: false, aoAmt: 1, aoDetail: false, tintSeed: 0,
    weather: null, weatherMoss: null, weatherDust: null
  }, over || {});
  const mkM = (over) => Object.assign({
    dbl: false, noAO: false, glow: 0, vary: 0, strata: 0, bark: 0,
    moss: 0, wear: 0, erosion: 0, wetness: 0
  }, over || {});
  const P0 = { x: 0, y: -0.5, z: 0, nx: 0, ny: 1, nz: 0, m: mkM(), c0: [1, 1, 1] };
  const KEY = surfaceKey([0, 1, 0], 0, 1, 0, false);
  const mkPacked = (c, n, alb, wx, wpar, aux) => ({
    center: new Float32Array(c), normal: new Float32Array(n),
    alb: new Float32Array(alb), wx: new Float32Array(wx),
    wpar: new Float32Array(wpar), bakeAux: new Float32Array(aux),
    count: c.length / 3
  });
  const gpuOpts = (over) => Object.assign({
    sunDir: [0, 1, 0], gainG: 1, aoAmt: 1, lc: LC, ac: AC,
    weatherOn: 0, weatherMoss: null, weatherDust: null, dust: 0
  }, over || {});
  const allFinite = (r, tag) => {
    for (const v of r.col) if (!Number.isFinite(v)) throw new Error(tag + ': non-finite col');
    for (const v of r.ao) if (!Number.isFinite(v)) throw new Error(tag + ': non-finite ao');
    for (const v of r.sh) if (!Number.isFinite(v)) throw new Error(tag + ': non-finite sh');
  };
  const rel3 = (got3, ref3, tol, tag) => {
    for (let k = 0; k < 3; k++) {
      const rel = Math.abs(got3[k] - ref3[k]) / Math.max(1e-9, Math.abs(ref3[k]));
      if (!(rel < tol)) throw new Error(tag + '[' + k + '] rel=' + rel + ' got=' + got3[k] + ' ref=' + ref3[k]);
    }
  };
  const emptyGrid = { field: new Float32Array(16 * 16 * 16), nx: 16, ny: 16, nz: 16 };

  // (a) open sky: ao~1, sh~1, col matches CPU finishPoint at <1e-4
  const open = await bakeCloudGPU(renderer,
    mkPacked([0, -0.5, 0], [0, 1, 0], [1, 1, 1, 1], [0, 0, 1, 0], [0, 0, 0, 0], [1, 0, 0, 0]),
    emptyGrid, bounds, res, gpuOpts());
  allFinite(open, 'open');
  if (Math.abs(open.ao[0] - 1) > 1e-6) throw new Error('open-sky ao ' + open.ao[0]);
  if (Math.abs(open.sh[0] - 1) > 1e-6) throw new Error('open-sky sh ' + open.sh[0]);
  const refA = finishPoint(mkB(), P0, P0.m, P0.c0, KEY, 1, 1);
  rel3([open.col[0], open.col[1], open.col[2]], [refA.r, refA.g, refA.b], 1e-4, 'open-sky col');

  // (b) occluder field: shadow on drops ao+sh; masks force exactly 1; gainG monotonic; sun direction matters
  const PX = 0, PY = -0.5, PZ = 0;
  const TSC = [[PX, PY + 2.0, PZ]];
  for (let k = 1; k <= 5; k++) {
    const a = (k / 5) * Math.PI * 2;
    const dx = 0.7 * Math.sin(a), dz = 0.7 * Math.cos(a);
    const il = 1 / Math.hypot(dx, 1, dz);
    TSC.push([PX + 0.9 * dx * il, PY + 0.9 * 1 * il, PZ + 0.9 * dz * il]);
  }
  TSC.push([PX, PY + 0.5, PZ], [PX, PY + 1.04, PZ]);
  const occC = new Float32Array(TSC.length * 3);
  const occR = new Float32Array(TSC.length).fill(0.4);
  const occA = new Float32Array(TSC.length).fill(1.0);
  TSC.forEach((t, i) => { occC[i * 3] = t[0]; occC[i * 3 + 1] = t[1]; occC[i * 3 + 2] = t[2]; });
  const dens = scatterDensity({ center: occC, rad: occR, alp: occA }, bounds, res);
  const grid = { field: dens.field, nx: dens.nx, ny: dens.ny, nz: dens.nz };
  const atP = (aux) => mkPacked([PX, PY, PZ], [0, 1, 0], [1, 1, 1, 1], [0, 0, 1, 0], [0, 0, 0, 0], aux);
  const shad = await bakeCloudGPU(renderer, atP([1, 0, 1, 0]), grid, bounds, res, gpuOpts());
  allFinite(shad, 'shad');
  if (!(shad.ao[0] < open.ao[0] - 0.05)) throw new Error('occluder ao did not drop: ' + shad.ao[0]);
  if (!(shad.sh[0] < open.sh[0] - 0.05)) throw new Error('blocked sh did not drop: ' + shad.sh[0]);
  const side = await bakeCloudGPU(renderer, atP([1, 0, 1, 0]), grid, bounds, res, gpuOpts({ sunDir: [1, 0, 0] }));
  if (!(side.sh[0] > shad.sh[0] + 0.05)) throw new Error('side sun should be less blocked: ' + side.sh[0]);
  const nosh = await bakeCloudGPU(renderer, atP([1, 0, 0, 0]), grid, bounds, res, gpuOpts());
  if (nosh.sh[0] !== 1) throw new Error('shadow=0 must force sh=1, got ' + nosh.sh[0]);
  if (!(nosh.ao[0] < 1 - 0.05)) throw new Error('ao still computed with shadow=0: ' + nosh.ao[0]);
  const noao = await bakeCloudGPU(renderer, atP([1, 1, 1, 0]), grid, bounds, res, gpuOpts());
  if (noao.ao[0] !== 1) throw new Error('noAO=1 must force ao=1, got ' + noao.ao[0]);
  const hi = await bakeCloudGPU(renderer, atP([1, 0, 1, 0]), grid, bounds, res, gpuOpts({ gainG: 2.0 }));
  if (!(hi.ao[0] < shad.ao[0] - 0.03)) throw new Error('gainG not monotonic: ' + hi.ao[0] + ' vs ' + shad.ao[0]);

  // (c) weathering parity: moss/wear/erosion/wetness on open sky, rel < 1e-3
  const wcase = async (tag, mOver, bOver, aux, wOver) => {
    const m = mkM(mOver);
    const B = mkB(Object.assign({ weather: {}, weatherMoss: [0.5, 0.4, 0.3] }, bOver || {}));
    const P = Object.assign({}, P0, { m });
    const ref = finishPoint(B, P, m, P.c0, KEY, 1, 1);
    const got = await bakeCloudGPU(renderer,
      mkPacked([0, -0.5, 0], [0, 1, 0], [1, 1, 1, 1], [0, 0, 1, 0],
        [m.moss, m.wear, m.erosion, m.wetness], aux),
      emptyGrid, bounds, res,
      gpuOpts(Object.assign({ weatherOn: 1, weatherMoss: [0.5, 0.4, 0.3] }, wOver || {})));
    allFinite(got, tag);
    rel3([got.col[0], got.col[1], got.col[2]], [ref.r, ref.g, ref.b], 1e-3, tag);
  };
  await wcase('moss', { moss: 1 }, null, [1, 0, 0, 0]);
  await wcase('wear', { wear: 0.5 }, null, [1, 0, 0, 0]);
  await wcase('erosion', { erosion: 0.5 }, null, [1, 0, 0, 0]);
  await wcase('wetness', { wetness: 0.5 }, { scene: { wetness: () => 0.7 } }, [0.7, 0, 0, 0]);

  // weatherOn=0 kills weathering (moss:1 behaves like plain); glow still applies
  const mOff = mkM({ moss: 1 });
  const offM = await bakeCloudGPU(renderer,
    mkPacked([0, -0.5, 0], [0, 1, 0], [1, 1, 1, 1], [0, 0, 1, 0], [1, 0, 0, 0], [1, 0, 0, 0]),
    emptyGrid, bounds, res, gpuOpts({ weatherOn: 0, weatherMoss: [0.5, 0.4, 0.3] }));
  const refOff = finishPoint(mkB(), Object.assign({}, P0, { m: mOff }), mOff, [1, 1, 1], KEY, 1, 1);
  rel3([offM.col[0], offM.col[1], offM.col[2]], [refOff.r, refOff.g, refOff.b], 1e-4, 'weatherOn=0 moss');

  // (d) glow: wx.w flows through under weatherOn=1, plain material
  const mG = mkM({ glow: 1.35 });
  const glow = await bakeCloudGPU(renderer,
    mkPacked([0, -0.5, 0], [0, 1, 0], [1, 1, 1, 1], [0, 0, 1, 1.35 * 0.44], [0, 0, 0, 0], [1, 0, 0, 0]),
    emptyGrid, bounds, res, gpuOpts({ weatherOn: 1 }));
  const refG = finishPoint(mkB({ weather: {} }), Object.assign({}, P0, { m: mG }), mG, [1, 1, 1], KEY, 1, 1);
  rel3([glow.col[0], glow.col[1], glow.col[2]], [refG.r, refG.g, refG.b], 1e-4, 'glow');

  // (e) TSL noise2 == JS noise2 exactly (port proof; includes negatives)
  {
    const { storage } = await import('three/tsl');
    const spots = [[1.7, -2.3, 311], [-4.1, 7.7, 503], [8.3, -5.6, 701], [0, 0, 0], [-0.5, -0.5, 12345], [100.25, -300.7, 99999]];
    const outN = new THREE.StorageBufferAttribute(new Float32Array(spots.length * 4), 4);
    const outW = storage(outN, 'vec4', spots.length);
    const nk = Fn(() => {
      for (let k = 0; k < spots.length; k++) {
        outW.element(uint(k)).assign(vec4(noise2Node(float(spots[k][0]), float(spots[k][1]), uint(spots[k][2])), 0, 0, 1));
      }
    })().compute(1, [1]);
    renderer.compute(nk);
    const nb = new Float32Array(await renderer.getArrayBufferAsync(outN));
    const { noise2 } = await import('../src/core/index.js').then((m) => ({ noise2: m.C.noise2 }));
    let worstN = 0;
    for (let k = 0; k < spots.length; k++) {
      const expect = noise2(spots[k][0], spots[k][1], spots[k][2]);
      worstN = Math.max(worstN, Math.abs(nb[k * 4] - expect));
    }
    outN.dispose();
    if (!(worstN < 1e-5)) throw new Error('noise2 port mismatch: ' + worstN);
  }

  return { openAo: open.ao[0], openSh: +open.sh[0].toFixed(4), occAo: +shad.ao[0].toFixed(4), blockedSh: +shad.sh[0].toFixed(4), sideSh: +side.sh[0].toFixed(4) };
});

/* ---------- frame timing ---------- */
await step('frameMs', async () => {
  const N = 20;
  const t0 = performance.now();
  for (let i = 0; i < N; i++) {
    renderer.setRenderTarget(rt);
    renderer.clear();
    renderer.render(threeScene, cam);
  }
  const b = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, 1, 1);
  return { ms: +((performance.now() - t0) / N).toFixed(2) };
});

/* ---------- present to the canvas for eyeballing ---------- */
if (q.get('chain') !== 'sky' && q.get('chain') !== 'full') {
  renderer.setRenderTarget(null);
  renderer.setClearColor(0x0c0a12, 1);
  renderer.clear();
  renderer.render(threeScene, cam);
}
/* chain=sky/full present inside their steps; nothing to do here. */

document.body.setAttribute('data-state', 'ready');
log('done');
