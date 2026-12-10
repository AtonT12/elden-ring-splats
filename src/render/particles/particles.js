/* particles.js — M4.7 GPU particles (rain / ember / dust), WebGPU-only.
   Compute kernel integrates pos += vel*dt in a camera-following box and
   wraps fract() inside that box so density stays constant; the render
   pass is an instanced billboard quad reading the position storage
   read-only, additive (CustomBlending One/One), depthTest off,
   forceSinglePass (plan §M4.7 skeleton).

   Storage budget: exactly 2 storage buffers (pos xyz+seed, vel xyz+life)
   for both stages — well under the SwiftShader 8-per-stage limit.

   The caller (renderer.js facade) owns lifetime/tiering: it creates this
   only on the WebGPU backend, only for motion frames with viewMode 0,
   and renders `scene` onto the final RT before present(). WebGL has no
   compute, so the facade never constructs particles there. */
import {
  Fn, If, Discard, instanceIndex, storage, float, vec3, vec4,
  positionGeometry, uniform, varyingProperty, fract, clamp, exp, dot,
  sin, highpModelViewMatrix, cameraProjectionMatrix, cameraViewport
} from 'three/tsl';
import {
  StorageBufferAttribute, InstancedBufferGeometry, BufferAttribute,
  NodeMaterial, Mesh, Scene, Vector3,
  CustomBlending, OneFactor
} from 'three/webgpu';

/* Per-kind look + motion presets (JS-side init only; the kernel itself is
   kind-agnostic: velocity already carries kind motion). */
export const PARTICLE_PRESETS = {
  rain: {
    box: [36, 24, 36],
    vel: (r) => [-1.2 - r() * 1.6, -8 - r() * 5, (r() - 0.5) * 0.8],
    color: [0.50, 0.62, 0.80],
    alpha: 0.42,
    halfPx: 1.5,
    stretch: 2.6
  },
  ember: {
    box: [26, 13, 26],
    vel: (r) => [(r() - 0.5) * 0.7, 0.4 + r() * 1.1, (r() - 0.5) * 0.7],
    color: [1.0, 0.45, 0.12],
    alpha: 0.75,
    halfPx: 1.8,
    stretch: 1.0
  },
  dust: {
    box: [32, 16, 32],
    vel: (r) => [(r() - 0.5) * 0.7, -0.12 + r() * 0.3, (r() - 0.5) * 0.7],
    color: [0.85, 0.75, 0.55],
    alpha: 0.16,
    halfPx: 2.6,
    stretch: 1.0
  }
};

export function normalizeParticleKind(kind) {
  return (kind === 'rain' || kind === 'ember' || kind === 'dust') ? kind : 'rain';
}

/* Deterministic small RNG so a rebuilt particle field is reproducible. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createParticles(renderer, { count, kind } = {}) {
  const n = Math.max(1, Math.round(count) || 0);
  const knd = normalizeParticleKind(kind);
  const preset = PARTICLE_PRESETS[knd];
  const box = preset.box;

  /* --- storage state: pos = xyz + seed, vel = xyz + life --- */
  const rng = mulberry32(0x5EED1234);
  const posArr = new Float32Array(n * 4);
  const velArr = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    posArr[i * 4] = (rng() - 0.5) * box[0];
    posArr[i * 4 + 1] = (rng() - 0.5) * box[1];
    posArr[i * 4 + 2] = (rng() - 0.5) * box[2];
    posArr[i * 4 + 3] = rng(); // seed
    const v = preset.vel(rng);
    velArr[i * 4] = v[0];
    velArr[i * 4 + 1] = v[1];
    velArr[i * 4 + 2] = v[2];
    velArr[i * 4 + 3] = rng(); // life phase (kept, unused by integrate)
  }
  const posAttr = new StorageBufferAttribute(posArr, 4);
  const velAttr = new StorageBufferAttribute(velArr, 4);
  const posRW = storage(posAttr, 'vec4', n);
  const velRW = storage(velAttr, 'vec4', n);
  const posRead = storage(posAttr, 'vec4', n).toReadOnly();

  const uDt = uniform(0);
  const uTime = uniform(0);
  const uBoxMin = uniform(new Vector3(-box[0] / 2, -box[1] / 2, -box[2] / 2));
  const uBoxSize = uniform(new Vector3(box[0], box[1], box[2]));
  const uColor = uniform(new Vector3(preset.color[0], preset.color[1], preset.color[2]));
  const uAlpha = uniform(preset.alpha);
  const uHalfPx = uniform(preset.halfPx);
  const uStretch = uniform(preset.stretch);

  /* --- compute kernel: integrate + box wrap (density constant) --- */
  const kernel = Fn(() => {
    const i = instanceIndex;
    const p = posRW.element(i).toVar('particlePos');
    const v = velRW.element(i).toVar('particleVel');
    const moved = p.xyz.add(v.xyz.mul(uDt));
    const wrapped = uBoxMin.add(fract(moved.sub(uBoxMin).div(uBoxSize)).mul(uBoxSize));
    posRW.element(i).assign(vec4(wrapped, p.w));
    velRW.element(i).assign(v);
  })().compute(n, [1]);

  /* --- render: instanced billboard, vertex reads read-only storage --- */
  const vUv = varyingProperty('vec2', 'vParticleUv');
  const vAlpha = varyingProperty('float', 'vParticleAlpha');
  const vertexNode = Fn(() => {
    const idx = instanceIndex;
    const rec = posRead.element(idx).toVar('particleRec');
    const view4 = highpModelViewMatrix.mul(vec4(rec.xyz, 1)).toVar('particleView4');
    const centerClip = cameraProjectionMatrix.mul(view4).toVar('particleClip');
    const depth = view4.z.negate().max(0.05).toVar('particleDepth');
    /* fixed-pixel-size quad with distance attenuation */
    const sizeK = clamp(float(10).div(depth), 0.7, 1.4).toVar('particleSizeK');
    const halfPx = uHalfPx.mul(sizeK).toVar('particleHalfPx');
    const offsetPx = vec3(positionGeometry.x.mul(halfPx), positionGeometry.y.mul(halfPx).mul(uStretch), float(0)).xy.toVar('particleOffsetPx');
    const offsetNdc = offsetPx.mul(2).div(cameraViewport.zw).toVar('particleOffsetNdc');
    const clip = centerClip.add(vec4(offsetNdc.mul(centerClip.w), 0, 0)).toVar('particleClipOut');
    const clipLimit = centerClip.w.mul(1.4).toVar('particleClipLimit');
    If(view4.z.greaterThanEqual(-0.05)
      .or(centerClip.z.lessThan(centerClip.w.negate()))
      .or(centerClip.z.greaterThan(centerClip.w))
      .or(centerClip.x.lessThan(clipLimit.negate()))
      .or(centerClip.x.greaterThan(clipLimit))
      .or(centerClip.y.lessThan(clipLimit.negate()))
      .or(centerClip.y.greaterThan(clipLimit)), () => {
      clip.assign(vec4(2, 2, 2, 1));
    });
    /* near fade (no giant quad at the eye) + far fade + ember-ish flicker */
    const fade = clamp(depth.mul(0.09), 0, 1)
      .mul(clamp(float(1).sub(depth.mul(0.012)), 0.25, 1)).toVar('particleFade');
    const flicker = float(0.82).add(float(0.18).mul(sin(uTime.mul(2.3).add(rec.w.mul(39.0)))));
    vAlpha.assign(uAlpha.mul(fade).mul(flicker));
    vUv.assign(positionGeometry.xy);
    return clip;
  })();

  const colorNode = Fn(() => {
    const r2 = dot(vUv, vUv).toVar('particleR2');
    const a = exp(r2.negate().mul(2.2)).mul(vAlpha).toVar('particleA');
    If(a.lessThan(0.005), () => { Discard(); });
    return vec4(uColor.mul(a), a);
  })();

  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([
    -1, -1, 0,
     1, -1, 0,
     1,  1, 0,
    -1,  1, 0
  ]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.instanceCount = n;

  const material = new NodeMaterial();
  material.vertexNode = vertexNode;
  material.colorNode = colorNode;
  material.transparent = true;
  material.blending = CustomBlending;
  material.blendSrc = OneFactor;
  material.blendDst = OneFactor;
  material.blendSrcAlpha = OneFactor;
  material.blendDstAlpha = OneFactor;
  material.depthTest = false;
  material.depthWrite = false;
  material.forceSinglePass = true;
  material.fog = false;

  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.name = 'particles';
  const scene = new Scene();
  scene.add(mesh);

  const _center = new Vector3();
  const _dir = new Vector3();
  const finiteOr = (v, d) => (typeof v === 'number' && Number.isFinite(v)) ? v : d;

  const api = {
    mesh,
    scene,
    count: n,
    kind: knd,
    configKind: knd,
    posAttr,
    velAttr,
    storageBuffers: [posAttr, velAttr],
    kernel,
    u: { uDt, uTime, uBoxMin, uBoxSize, uColor, uAlpha, uHalfPx, uStretch },
    /* Advance the simulation and re-centre the wrap box on the camera
       target (or 18 m ahead of the eye). dt is clamped defensively;
       the facade passes a frame dt, tests may pass a larger step. */
    update(dt, time, cam) {
      const step = Math.min(1, Math.max(0, finiteOr(dt, 0)));
      uDt.value = step;
      uTime.value = finiteOr(time, 0);
      if (cam) {
        if (Array.isArray(cam.target)) {
          _center.set(finiteOr(cam.target[0], cam.position.x),
            finiteOr(cam.target[1], cam.position.y),
            finiteOr(cam.target[2], cam.position.z));
        } else if (cam.target && cam.target.isVector3) {
          _center.copy(cam.target);
        } else if (typeof cam.getWorldDirection === 'function') {
          cam.getWorldDirection(_dir);
          _center.copy(cam.position).addScaledVector(_dir, 18);
        } else if (cam.position) {
          _center.copy(cam.position);
        }
        uBoxMin.value.set(_center.x - box[0] / 2, _center.y - box[1] / 2, _center.z - box[2] / 2);
      }
      renderer.compute(kernel);
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      posAttr.dispose();
      velAttr.dispose();
    }
  };
  return api;
}
