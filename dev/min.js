/* Bisection page: which node feature breaks the WGSL "empty struct" error? */
import * as THREE from 'three/webgpu';
import { Fn, If, Discard, select, varyingProperty, uniform, uniformArray, vec2, vec3, vec4, float, int, dot, exp, sqrt, min, max, mix, clamp, pow, instanceIndex, positionGeometry } from 'three/tsl';

const out = { cases: {}, errors: [] };
window.__min = out;
const logEl = document.getElementById('log');
const log = (s) => { logEl.textContent += s + '\n'; };

const canvas = document.getElementById('c');
const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, alpha: false });
await renderer.init();

const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

async function runCase(name, build) {
  try {
    const scene = new THREE.Scene();
    const mesh = build();
    mesh.frustumCulled = false;
    scene.add(mesh);
    const rt = new THREE.RenderTarget(16, 16, { type: THREE.HalfFloatType, count: name.startsWith('mrt') ? 2 : 1 });
    renderer.setRenderTarget(rt);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, cam);
    const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
    const b = await withTimeout(renderer.readRenderTargetPixelsAsync(rt, 8, 8, 1, 1), 8000);
    const px = [0, 1, 2, 3].map((k) => +THREE.DataUtils.fromHalfFloat(b[k]).toFixed(3));
    let aux = null;
    if (rt.textures.length > 1) {
      const b2 = await withTimeout(renderer.readRenderTargetPixelsAsync(rt, 8, 8, 1, 1, 1), 8000);
      aux = [0, 1, 2, 3].map((k) => +THREE.DataUtils.fromHalfFloat(b2[k]).toFixed(3));
    }
    out.cases[name] = aux ? { output: px, aux } : px;
    log('ok   ' + name + ' ' + JSON.stringify(out.cases[name]));
  } catch (err) {
    out.cases[name] = 'FAILED ' + (err && err.message || err);
    out.errors.push(name + ': ' + (err && err.message || err));
    log('FAIL ' + name + ' ' + String(err && err.message || err));
  }
}

function quad(material) {
  const g = new THREE.PlaneGeometry(2, 2);
  const m = new THREE.Mesh(g, material);
  return m;
}

await runCase('plain', () => {
  const mat = new THREE.NodeMaterial();
  mat.colorNode = vec4(1, 0.5, 0.25, 1);
  mat.depthTest = false;
  return quad(mat);
});

await runCase('uniform', () => {
  const mat = new THREE.NodeMaterial();
  const u = uniform(new THREE.Vector3(1, 0.5, 0.25));
  mat.colorNode = vec4(u, 1);
  mat.depthTest = false;
  return quad(mat);
});

await runCase('varying', () => {
  const v = varyingProperty('vec2', 'vTest');
  const mat = new THREE.NodeMaterial();
  mat.vertexNode = Fn(() => {
    v.assign(positionGeometry.xy);
    return vec4(positionGeometry.xy, 0, 1);
  })();
  mat.colorNode = Fn(() => vec4(v.x, v.y, 0, 1))();
  mat.depthTest = false;
  return quad(mat);
});

await runCase('uniformArrayVec4', () => {
  const mat = new THREE.NodeMaterial();
  const arr = uniformArray(new Float32Array(32 * 4), 'vec4');
  const idx = int(clamp(float(2), 0, 31));
  mat.colorNode = vec4(arr.element(idx).rgb, 1);
  mat.depthTest = false;
  return quad(mat);
});

await runCase('uniformArrayFloat', () => {
  const mat = new THREE.NodeMaterial();
  const arr = uniformArray(new Float32Array(32), 'float');
  const idx = int(clamp(float(2), 0, 31));
  mat.colorNode = vec4(arr.element(idx), 0, 0, 1);
  mat.depthTest = false;
  return quad(mat);
});

await runCase('selectBool', () => {
  const mat = new THREE.NodeMaterial();
  const u = uniform(1);
  mat.colorNode = vec4(select(u.greaterThan(0.5), vec3(1, 0, 0), vec3(0, 1, 0)), 1);
  mat.depthTest = false;
  return quad(mat);
});

await runCase('discardInIf', () => {
  const mat = new THREE.NodeMaterial();
  mat.colorNode = Fn(() => {
    If(float(0).lessThan(0.5), () => { Discard(); });
    return vec4(0, 0, 1, 1);
  })();
  mat.depthTest = false;
  return quad(mat);
});

await runCase('transparentBlend', () => {
  const mat = new THREE.NodeMaterial();
  mat.colorNode = vec4(1, 0, 0, 0.5);
  mat.transparent = true;
  mat.depthTest = false;
  mat.depthWrite = false;
  return quad(mat);
});

/* ---- MRT variants ---- */
import { mrt } from 'three/tsl';

await runCase('mrtNodeOnly', () => {
  const mat = new THREE.NodeMaterial();
  mat.mrtNode = mrt({ output: vec4(1, 0, 0, 0.5), aux: vec4(0, 1, 0, 0.5) });
  mat.transparent = true;
  mat.depthTest = false;
  mat.depthWrite = false;
  return quad(mat);
});

await runCase('mrtColorNode', () => {
  const mat = new THREE.NodeMaterial();
  mat.colorNode = mrt({ output: vec4(1, 0, 0, 0.5), aux: vec4(0, 1, 0, 0.5) });
  mat.transparent = true;
  mat.depthTest = false;
  mat.depthWrite = false;
  return quad(mat);
});

await runCase('mrtNodePlusColor', () => {
  const mat = new THREE.NodeMaterial();
  mat.colorNode = vec4(1, 0, 0, 0.5);
  mat.mrtNode = mrt({ output: vec4(1, 0, 0, 0.5), aux: vec4(0, 1, 0, 0.5) });
  mat.transparent = true;
  mat.depthTest = false;
  mat.depthWrite = false;
  return quad(mat);
});

document.body.setAttribute('data-state', 'ready');
log('done');
