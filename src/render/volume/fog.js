/* fog.js — M3.3 volumetric sun in-scatter (half resolution).
   One fullscreen quad raymarches the camera ray through the M3.2 transmittance
   volume and outputs the sun-scattered light that reaches the eye:

     L = (scatterCol - fogCol) * phase(view·sun) * ∫ Tview(t) · sigma(p(t)) · Tsun(p(t)) dt

   sigma is the local density of the SAME analytic exponential height fog the
   splat shader already integrates in closed form, so the integral reduces to
   the legacy per-splat fog amount wherever Tsun = 1. The delta colour
   (scatter - fog) is exactly what the legacy `mix(fogCol, scatterCol, phase)`
   tint added, so enabling this pass and zeroing that tint is a like-for-like
   swap — except that shafts are now shadowed by the scene.

   Extinction deliberately stays per-splat: the G-buffer only carries the
   surface class, and on the Erdtree hero shot that is ~22% of the frame, so a
   screen-space extinction would fog the volume-class canopy against whatever
   surface happens to sit behind it. In-scatter is additive and order
   independent, so it can be added after compositing instead. */
import {
  Fn, vec2, vec3, vec4, float, uniform, texture, texture3D,
  varyingProperty, positionGeometry, max, min, exp, pow, dot, clamp, fract, sin, mix
} from 'three/tsl';
import {
  RenderTarget, NodeMaterial, Scene, Mesh, BufferGeometry, BufferAttribute,
  OrthographicCamera, HalfFloatType, NoBlending, Vector2, Vector3
} from 'three/webgpu';
import { skyRayFromNdc } from '../sky/skyNode.js';

const MAX_STEPS = 32;

function fullscreenTriangle() {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  return g;
}

export function createFogUniforms() {
  return {
    uFogCamPos: uniform(new Vector3(0, 0, 0)),
    uFogSunDir: uniform(new Vector3(0, 1, 0)),
    uFogCol: uniform(new Vector3(0.2, 0.2, 0.25)),
    uFogScatterCol: uniform(new Vector3(0.5, 0.4, 0.3)),
    uFogNear: uniform(0.4),
    uFogFar: uniform(220),
    uFogVolMin: uniform(new Vector3(0, 0, 0)),
    uFogVolSize: uniform(new Vector3(1, 1, 1)),
    uFogHeightBase: uniform(0),
    uFogHeightDensity: uniform(0.008),
    uFogHeightFalloff: uniform(0.24),
    uFogHeightStrength: uniform(0.8),
    uFogMaxDist: uniform(60),
    uFogStrength: uniform(1),
    /* Isotropic floor under the forward lobe. A pure pow(dot,4) phase is
       exactly 0 whenever the sun is behind the camera (the Erdtree hero shot),
       which made the whole pass a no-op there; real fog scatters in every
       direction and the shadowed shafts are the point of M3.3. */
    uFogPhaseFloor: uniform(0.15),
    uFogJitter: uniform(0),
    uFogRes: uniform(new Vector2(800, 450))
  };
}

/* Local extinction of the legacy exponential height fog. Integrating this
   along a ray reproduces splatNodes' closed-form heightFog term. */
function heightDensity(u, y) {
  return max(u.uFogHeightDensity
    .mul(exp(u.uFogHeightFalloff.negate().mul(max(y.sub(u.uFogHeightBase), 0))))
    .mul(u.uFogHeightStrength), 0);
}

export function createFog(renderer, { skyU, scale = 0.5 }) {
  const ortho = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const geo = fullscreenTriangle();
  const rt = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  const u = createFogUniforms();
  const scene = new Scene();
  let mesh = null;
  let steps = 0;
  let volTex = null;
  let depthTex = null;
  const _size = new Vector2();

  /* Flipped uv: three writes RTs top-first while texture() maps v to the row
     index, so the naive NDC mapping mirrors. Every pass in this pipeline uses
     the flipped form (see post/pipeline.js). */
  const vUv = varyingProperty('vec2', 'vFogUv');
  const vert = Fn(() => {
    vUv.assign(vec2(positionGeometry.x.mul(0.5).add(0.5), float(0.5).sub(positionGeometry.y.mul(0.5))));
    return vec4(positionGeometry, 1);
  })();

  const makeMaterial = (nSteps) => {
    const m = new NodeMaterial();
    m.vertexNode = vert;
    m.depthTest = false;
    m.depthWrite = false;
    m.transparent = true;
    m.blending = NoBlending;
    m.colorNode = Fn(() => {
      const ndc = positionGeometry.xy.toVar('fogNdc');
      const dir = skyRayFromNdc(skyU, ndc).toVar('fogDir');
      /* window depth -> ray length. Sky resolves to exactly 1.0, which maps to
         the far plane and is then capped by uFogMaxDist. */
      let tMax = u.uFogMaxDist;
      if (depthTex) {
        const d = clamp(texture(depthTex, vUv).r, 0.0, 1.0).toVar('fogDepth');
        const viewZ = u.uFogNear.mul(u.uFogFar)
          .div(d.mul(u.uFogFar.sub(u.uFogNear)).sub(u.uFogFar)).toVar('fogViewZ');
        tMax = min(max(viewZ.negate(), 0.0), u.uFogMaxDist);
      }
      const stepLen = tMax.div(float(nSteps)).toVar('fogStep');
      /* interleaved gradient noise, offset per accumulation frame so the 16
         static samples average the banding away */
      const ign = fract(sin(dot(vUv.mul(u.uFogRes), vec2(12.9898, 78.233))).mul(43758.5453)).toVar('fogIgn');
      const t = stepLen.mul(fract(ign.add(u.uFogJitter))).toVar('fogT');
      const acc = float(0).toVar('fogAcc');
      const trans = float(1).toVar('fogTrans');
      for (let k = 0; k < nSteps; k++) {
        const p = u.uFogCamPos.add(dir.mul(t)).toVar('fogP' + k);
        const dens = heightDensity(u, p.y).toVar('fogD' + k);
        const uvw = clamp(p.sub(u.uFogVolMin).div(u.uFogVolSize), 0.0, 1.0).toVar('fogUvw' + k);
        const sunT = texture3D(volTex, uvw).r.toVar('fogSunT' + k);
        acc.addAssign(trans.mul(dens).mul(sunT).mul(stepLen));
        trans.mulAssign(exp(dens.mul(stepLen).negate()));
        t.addAssign(stepLen);
      }
      const lobe = pow(max(dot(dir, u.uFogSunDir), 0.0), 4).toVar('fogLobe');
      const phase = mix(u.uFogPhaseFloor, float(1), lobe).toVar('fogPhase');
      const delta = u.uFogScatterCol.sub(u.uFogCol).toVar('fogDelta');
      return vec4(delta.mul(phase).mul(acc).mul(u.uFogStrength), float(1));
    })();
    return m;
  };

  const state = {
    renderer, scale, u, rt, scene,
    get steps() { return steps; },
    get volumeTexture() { return volTex; },
    get depthTexture() { return depthTex; },
    size() {
      renderer.getDrawingBufferSize(_size);
      return {
        w: Math.max(1, Math.round(_size.x * state.scale)),
        h: Math.max(1, Math.round(_size.y * state.scale))
      };
    },
    setSize() {
      const { w, h } = state.size();
      if (rt.width !== w || rt.height !== h) rt.setSize(w, h);
      u.uFogRes.value.set(w, h);
      return { w, h };
    },
    /* Rebuilds the material only when the step count, volume or depth texture
       actually changes (steps are unrolled into the shader). */
    configure({ volume, depth, steps: n }) {
      const want = Math.max(1, Math.min(MAX_STEPS, n | 0));
      const nextVol = volume || null;
      const nextDepth = depth || null;
      if (want === steps && nextVol === volTex && nextDepth === depthTex && mesh) return;
      steps = want; volTex = nextVol; depthTex = nextDepth;
      if (mesh) { scene.remove(mesh); mesh.material.dispose(); mesh = null; }
      if (!volTex) return;
      mesh = new Mesh(geo, makeMaterial(steps));
      mesh.frustumCulled = false;
      scene.add(mesh);
    },
    render() {
      if (!mesh) return null;
      state.setSize();
      renderer.setRenderTarget(rt);
      renderer.clear();
      renderer.render(scene, ortho);
      return rt;
    },
    dispose() {
      if (mesh) { scene.remove(mesh); mesh.material.dispose(); mesh = null; }
      rt.dispose();
      geo.dispose();
    }
  };
  return state;
}

export { MAX_STEPS };
