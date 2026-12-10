/* velocity.js — M4.1 self-built velocity pass.
   Chain (full internal resolution, no depth):
     splats (variant 'velocity', additive ONE/ONE) -> accRT
       acc = (Sum a*vel, Sum a, 0)   [weight in .z]
     resolve quad (flipped uv) -> velRT
       vel = acc.xy / acc.z  where weighted; sky/invalid pixels get the pure
       camera velocity from reprojecting the far point (depth = 1.0) through
       the previous view-projection. `.z` carries the validity flag.

   Conventions pinned by the M4.0 probe (tests/visual/taa-probe.mjs):
     - correct TRAA alignment is uFlipY = 0, uFlipRow = 0 with velocity stored
       as cur-prev NDC (y up). The switches stay as dev/test hooks only.
     - BOTH materials use fragmentNode, never colorNode: NodeMaterial's
       colorNode path ends in a max(0) clamp (NodeMaterial.js "force unsigned
       floats") which silently zeroes every negative velocity component.
     - No +1 texel pre-bias in production (probe-only compensation for
       TRAANode's closest-texel search on constant fields).

   The splat velocity material renders UNJITTERED: the pipeline calls this
   after taa.endJitter(), so cameraProjectionMatrix is the plain projection
   and centreClip in the vertex node is the unjittered current position. */
import {
  Fn, vec2, vec4, float, texture, varyingProperty, positionGeometry,
  select, max, clamp, uniform
} from 'three/tsl';
import {
  RenderTarget, NodeMaterial, Scene, Mesh, BufferGeometry, BufferAttribute,
  OrthographicCamera, HalfFloatType, CustomBlending, OneFactor, NoBlending,
  Matrix4
} from 'three/webgpu';

const WEIGHT_MIN = 0.02;

function fullscreenTriangle() {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  return g;
}

export function createVelocity(renderer, { geometry, nodes }) {
  const ortho = new OrthographicCamera(-1, 1, 1, -1, 0, 1);

  /* ---- splat accumulation (additive, weight in .z) ---- */
  const material = new NodeMaterial();
  material.vertexNode = nodes.vertexNode;
  /* fragmentNode, NOT colorNode: see the header (negative clamp). */
  material.fragmentNode = nodes.velocity.vel;
  material.transparent = true;
  material.blending = CustomBlending;
  material.blendSrc = OneFactor; material.blendDst = OneFactor;
  material.blendSrcAlpha = OneFactor; material.blendDstAlpha = OneFactor;
  material.depthTest = false; material.depthWrite = false;
  material.forceSinglePass = true; material.fog = false;

  const accRT = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  const velRT = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });

  const splatScene = new Scene();
  const splatMesh = new Mesh(geometry, material);
  splatMesh.frustumCulled = false;
  splatScene.add(splatMesh);

  /* ---- resolve: divide by the accumulated weight, sky reprojects ---- */
  const uProjInv = uniform(new Matrix4());      // unjittered projectionMatrixInverse
  const uCamWorld = uniform(new Matrix4());     // camera.matrixWorld
  const uPrevViewProj = uniform(new Matrix4()); // prev proj * prev view (unjittered)
  const uFlipY = uniform(0);                    // dev hook (probe: correct = 0)
  const uFlipRow = uniform(0);                  // dev hook (probe: correct = 0)
  const uHistoryKill = uniform(0);              // low coverage -> amplify velocity

  const geo = fullscreenTriangle();
  const vFlip = varyingProperty('vec2', 'vVelUv');
  const vNdc = varyingProperty('vec2', 'vVelNdc');
  const resolveVert = Fn(() => {
    vFlip.assign(vec2(positionGeometry.x.mul(0.5).add(0.5), float(0.5).sub(positionGeometry.y.mul(0.5))));
    vNdc.assign(positionGeometry.xy);
    return vec4(positionGeometry, 1);
  })();
  const resolveMat = new NodeMaterial();
  resolveMat.vertexNode = resolveVert;
  resolveMat.depthTest = false; resolveMat.depthWrite = false;
  resolveMat.transparent = true; resolveMat.blending = NoBlending;
  /* fragmentNode, NOT colorNode (header): the resolved velocity has negative
     components exactly when the camera/object moves the other way. */
  resolveMat.fragmentNode = Fn(() => {
    /* uFlipRow: sample the accumulation from the mirrored row (probe hook). */
    const rowY = select(uFlipRow.greaterThan(0.5), float(1).sub(vFlip.y), vFlip.y).toVar('velRowY');
    const s = texture(accRT.texture, vec2(vFlip.x, rowY)).toVar('velAcc');
    const w = s.z.toVar('velW');                                  // weight in .z (not .a)
    const valid = w.greaterThan(WEIGHT_MIN).toVar('velValid');
    const v = s.xy.div(max(w, 1e-4)).toVar('velRaw');
    /* Sky / no-weight pixels: reproject the far point (NDC z = 1) into the
       previous frame for a pure camera velocity, so the sky does not smear
       when the camera rotates. */
    const ndc = vNdc.toVar('velNdcP');
    const vp = uProjInv.mul(vec4(ndc, 1.0, 1.0)).toVar('velView');
    const world = uCamWorld.mul(vec4(vp.xyz.div(vp.w), 1.0)).xyz.toVar('velWorld');
    const pc = uPrevViewProj.mul(vec4(world, 1.0)).toVar('velPrevClip');
    const sky = ndc.sub(pc.xy.div(max(pc.w, 1e-4))).toVar('velSky');
    const out = select(valid, v, sky).toVar('velOut');
    out.assign(select(uFlipY.greaterThan(0.5), vec2(out.x, out.y.negate()), out));
    /* Low coverage -> amplify velocity so TRAA's motion factor pushes the
       history weight toward the current frame instead of ghosting edges. */
    out.mulAssign(float(1).add(uHistoryKill.mul(float(1).sub(clamp(w, 0, 1)))));
    return vec4(out, select(valid, float(1), float(0)), float(0), float(1));
  })();
  const resolveScene = new Scene();
  const resolveMesh = new Mesh(geo, resolveMat);
  resolveMesh.frustumCulled = false;
  resolveScene.add(resolveMesh);

  const state = {
    renderer,
    targets: { acc: accRT, vel: velRT },
    material,
    scene: splatScene,
    u: { uProjInv, uCamWorld, uPrevViewProj, uFlipY, uFlipRow, uHistoryKill },
    setSize(w, h) {
      for (const t of [accRT, velRT]) {
        if (t.width !== w || t.height !== h) t.setSize(w, h);
      }
    },
    /* Render the splat velocity + resolve for the current (unjittered)
       camera. `prevViewProj` is the previous frame's unjittered
       proj*view; on warmup/reset frames the caller passes the CURRENT
       matrix here, which makes every velocity exactly zero. */
    render(cam, { prevViewProj, inW, inH } = {}) {
      if (inW && inH) state.setSize(inW, inH);
      cam.updateMatrixWorld();
      uProjInv.value.copy(cam.projectionMatrixInverse);
      uCamWorld.value.copy(cam.matrixWorld);
      if (prevViewProj) uPrevViewProj.value.copy(prevViewProj);
      renderer.setRenderTarget(accRT);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.render(splatScene, cam);
      renderer.setRenderTarget(velRT);
      renderer.clear();
      renderer.render(resolveScene, ortho);
      return velRT;
    },
    dispose() {
      material.dispose();
      resolveMat.dispose();
      accRT.dispose();
      velRT.dispose();
      geo.dispose();
      /* The splat geometry is caller-owned (shared with beauty/G-buffer)
         and is NOT disposed here. */
    }
  };
  return state;
}
