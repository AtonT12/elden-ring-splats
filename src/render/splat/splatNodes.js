/* splatNodes.js — the TSL vertex/fragment pair. This is the direct port of the
   legacy VS_SPLAT / FS_SPLAT (js/render.js L15-219) with the ellipse model
   replaced by a real 3D covariance and a windowed kernel. */
import {
  Fn, If, Discard, select, varyingProperty,
  instanceIndex, positionGeometry, cameraPosition, cameraProjectionMatrix,
  cameraViewport, cameraNear, cameraFar, highpModelViewMatrix,
  vec2, vec3, vec4, float, int,
  dot, exp, sqrt, min, max, atan, cos, sin, mix, clamp, pow, fract, normalize, smoothstep,
  abs, floor,
  EPSILON
} from 'three/tsl';
import { animCenterNode } from '../../gen/animNode.js';
import { noise2Node } from '../../gen/bakeGPU.js';
import { covarianceFromNormal } from './covariance.js';
import { kernelAlphaNode } from './kernel.js';

export function createSplatNodes({ buffers, orderRead, u, legacy = false, variant = 'beauty' }) {
  const vUv = varyingProperty('vec2', 'vSplatUv');
  const vCol = varyingProperty('vec3', 'vSplatCol');
  const vAlpha = varyingProperty('float', 'vSplatAlpha');
  /* G-buffer varyings (M3): view-space normal, perspective depth and the
     draw class. Only the 'gbuffer' variant writes them. */
  const vNrmView = varyingProperty('vec3', 'vSplatNrmView');
  const vDepthP = varyingProperty('float', 'vSplatDepthP');
  const vVel = varyingProperty('vec2', 'vSplatVel');
  /* M4.6 material varyings (gbuffer variant only): roughness/metalness for
     the third MRT attachment, kept in lockstep with the beauty GGX below. */
  const vRough = varyingProperty('float', 'vSplatRough');
  const vMetal = varyingProperty('float', 'vSplatMetal');
  /* M5.6 shader-detail varyings (beauty variant only): per-fragment world
     position reconstructed from the splat centre plus the quad's pixel
     offset un-projected at the centre depth, the per-material detail
     amount (uMatDetail * uDetail gate), and the world shading normal. */
  const vWorld = varyingProperty('vec3', 'vSplatWorld');
  const vDetail = varyingProperty('float', 'vSplatDetail');
  const vNrmW = varyingProperty('vec3', 'vSplatNrmW');
  const isGBuffer = variant === 'gbuffer';
  const isVelocity = variant === 'velocity';

  const vertexNode = Fn(() => {
    const idx = orderRead.element(instanceIndex).toVar('splatIndex');
    const A = buffers.centerRead.element(idx).toVar('splatCenter');
    const N4 = buffers.normalRead.element(idx).toVar('splatNormal');
    const Bc = buffers.colorRead.element(idx).toVar('splatColor');
    const Dp = buffers.extraRead.element(idx).toVar('splatExtra');

    /* ---- animated centre ---- */
    const p = animCenterNode(A.xyz, N4.w, Dp.x, u.uTime, u.uAnimate).toVar('p');

    const viewCenter4 = highpModelViewMatrix.mul(vec4(p, 1)).toVar('viewCenter4');
    const viewCenter = viewCenter4.xyz.toVar('viewCenter');
    const centerClip = cameraProjectionMatrix.mul(viewCenter4).toVar('centerClip');
    /* ---- M4 velocity: current centre (unjittered, before uJit is added to
       clip below) minus previous centre reprojected with the previous time
       and previous view-projection. NDC units, y up, cur-prev. No +1 texel
       compensation (M4.0 measured convention; TRAANode's load bias is a
       probe artefact of constant fields, production splats vary per texel). */
    let velNdc = null;
    if (isVelocity) {
      const pPrev = animCenterNode(A.xyz, N4.w, Dp.x, u.uTimePrev, u.uAnimate).toVar('pPrev');
      const clipPrev = u.uPrevViewProj.mul(vec4(pPrev, 1)).toVar('clipPrev');
      velNdc = centerClip.xy.div(max(centerClip.w, 1e-4))
        .sub(clipPrev.xy.div(max(clipPrev.w, 1e-4))).toVar('velNdc');
    }
    const depth = max(viewCenter.z.negate(), 0.05).toVar('depth');
    const focal = cameraViewport.zw.mul(0.5)
      .mul(vec2(cameraProjectionMatrix[0].x, cameraProjectionMatrix[1].y)).toVar('focal');

    /* ---- material flags ---- */
    // mirrors MAX_MATERIALS-1 (64 materials)
    const mid = int(clamp(Dp.w, 0, 63).add(0.5)).toVar('matId');
    const solid = u.uSolid.element(mid).greaterThan(0.5).toVar('solid');
    const dbl = u.uDbl.element(mid).greaterThan(0.5).toVar('doubleSided');
    const backOn = u.uBack.greaterThan(0.5).toVar('backOn');

    /* ---- normal, facing, backface handling ---- */
    const N = normalize(N4.xyz).toVar('N');
    const viewDir = normalize(p.sub(cameraPosition)).toVar('viewDir');
    const facing = dot(N, viewDir).negate().toVar('facing');
    const flip = dbl.and(backOn).and(facing.lessThan(0)).toVar('flip');
    const Nf = select(flip, N.negate(), N).toVar('Nf');
    const facingF = select(flip, facing.negate(), facing).toVar('facingF');
    const backFade = select(solid.and(backOn), smoothstep(-0.18, 0.08, facingF), float(1)).toVar('backFade');

    /* ---- M5.5 water ripple (beauty + gbuffer only): perturb the shading
       normal, never the centre, so a water splat keeps its surface draw
       class and its G-buffer / SSR / DOF mask. fx=1 rows (WATER) only; the
       whole block is one If so non-water materials pay nothing. Time is
       gated by uAnimate (same convention as animCenterNode): with
       animate=0 the pattern freezes, so a static frame is time-invariant.
       The velocity variant skips it entirely: centres do not move, so there
       is no velocity to measure and normals never feed velocity. ---- */
    if (!isVelocity) {
      const matFx = u.uMatFx.element(mid).toVar('matFx');
      If(matFx.greaterThan(0.5), () => {
        const rt = u.uTime.mul(u.uAnimate).toVar('waterT');
        const wx = p.x.mul(1.7).add(rt.mul(0.9)).toVar('waterWx');
        const wz = p.z.mul(1.9).sub(rt.mul(0.7)).toVar('waterWz');
        const dx = sin(wx).mul(cos(wz.mul(0.8))).mul(0.10).toVar('waterDx');
        const dz = cos(wz).mul(sin(wx.mul(0.9))).mul(0.10).toVar('waterDz');
        Nf.assign(normalize(Nf.add(vec3(dx, float(0), dz))));
      });
    }

    /* ---- draw class: mirrors art/materials.js classifyPoint. Only the
       G-buffer variant needs it, so the beauty path pays nothing. ---- */
    let isSurface = null;
    if (isGBuffer) {
      const aniOn = N4.w.greaterThan(0.5).toVar('aniOn');
      const passExplicit = u.uMatPass.element(mid).toVar('matPass');
      const isFar = u.uMatFar.element(mid).greaterThan(0.5).toVar('isFar');
      const solidish = solid.or(dbl).toVar('solidish');
      const drawClass = select(aniOn, float(2),
        select(passExplicit.greaterThan(-0.5), passExplicit,
          select(isFar, float(0),
            select(solidish.and(Bc.a.greaterThanEqual(0.7)), float(1), float(2)))))
        .toVar('drawClass');
      isSurface = drawClass.equal(1).toVar('isSurface');
    }

    /* ---- footprint: legacy px clamp + energy compensation ---- */
    const rawPx = A.w.mul(focal.y).div(depth).mul(u.uScale).mul(u.uDensity)
      .mul(select(solid, u.uSolidGain, float(1))).toVar('rawPx');
    const halfPx = clamp(rawPx, 0.65, u.uMaxPx).toVar('halfPx');
    const areaK = select(u.uComp.greaterThan(0.5),
      clamp(rawPx.mul(rawPx).div(halfPx.mul(halfPx)), 0.15, 1.0), float(1)).toVar('areaK');

    /* ---- 3D covariance -> view space -> 2D screen covariance ---- */
    const cov = covarianceFromNormal(Nf, A.w, Dp.z, u);
    const m = highpModelViewMatrix;
    const r0 = vec3(m[0].x, m[1].x, m[2].x).toVar('r0');
    const r1 = vec3(m[0].y, m[1].y, m[2].y).toVar('r1');
    const r2 = vec3(m[0].z, m[1].z, m[2].z).toVar('r2');
    /* view-space normal + perspective depth for the G-buffer variant */
    let nView = null;
    let depthP = null;
    if (isGBuffer) {
      nView = vec3(dot(r0, Nf), dot(r1, Nf), dot(r2, Nf)).toVar('nView');
      /* Window depth from view z: f/(f-n) * (1 + n/zv). This is the same value
         as clip.z/clip.w under the WebGPU clip convention (z in [0,w]) AND
         clip.z/clip.w*0.5+0.5 under the WebGL one (z in [-w,w]), so the G-buffer
         needs no backend branch. Writing raw clip.z/clip.w made the WebGL
         fallback's depth half-scale, which GTAO then re-expanded (2x-1) into a
         scene squeezed toward the camera. */
      const zv = min(viewCenter.z, -1e-4).toVar('gbViewZ');
      depthP = clamp(cameraFar.div(cameraFar.sub(cameraNear))
        .mul(float(1).add(cameraNear.div(zv))), 0.0, 1.0).toVar('depthP');
    }

    const cov0 = vec3(cov.c00, cov.c01, cov.c02).toVar('cov0');
    const cov1 = vec3(cov.c01, cov.c11, cov.c12).toVar('cov1');
    const cov2 = vec3(cov.c02, cov.c12, cov.c22).toVar('cov2');

    const vc0 = vec3(dot(r0, cov0), dot(r0, cov1), dot(r0, cov2)).toVar('vc0');
    const vc1 = vec3(dot(r1, cov0), dot(r1, cov1), dot(r1, cov2)).toVar('vc1');
    const vc2 = vec3(dot(r2, cov0), dot(r2, cov1), dot(r2, cov2)).toVar('vc2');

    const c00 = dot(vc0, r0).toVar('vC00');
    const c01 = dot(vc0, r1).toVar('vC01');
    const c02 = dot(vc0, r2).toVar('vC02');
    const c11 = dot(vc1, r1).toVar('vC11');
    const c12 = dot(vc1, r2).toVar('vC12');
    const c22 = dot(vc2, r2).toVar('vC22');

    const z = min(viewCenter.z, -0.01).toVar('z');
    const invZ = float(1).div(z).toVar('invZ');
    const invZ2 = invZ.mul(invZ).toVar('invZ2');

    const j00 = focal.x.negate().mul(invZ).toVar('j00');
    const j11 = focal.y.negate().mul(invZ).toVar('j11');
    const j02 = focal.x.mul(viewCenter.x).mul(invZ2).toVar('j02');
    const j12 = focal.y.mul(viewCenter.y).mul(invZ2).toVar('j12');

    const aBase = j00.mul(j00).mul(c00)
      .add(j00.mul(j02).mul(c02).mul(2))
      .add(j02.mul(j02).mul(c22)).toVar('cov2dABase');
    const bBase = j00.mul(j11).mul(c01)
      .add(j00.mul(j12).mul(c02))
      .add(j02.mul(j11).mul(c12))
      .add(j02.mul(j12).mul(c22)).toVar('cov2dBBase');
    const cBase = j11.mul(j11).mul(c11)
      .add(j11.mul(j12).mul(c12).mul(2))
      .add(j12.mul(j12).mul(c22)).toVar('cov2dCBase');

    /* ---- covMode: areaPreserve normalises the projected area back to the
       facing-camera value (what the legacy ratio/major pair did); physical
       leaves the projection alone. ---- */
    const detBase = max(aBase.mul(cBase).sub(bBase.mul(bBase)), EPSILON).toVar('detBase');
    const targetArea = u.uSigma.mul(halfPx).pow2().toVar('targetArea');
    const curArea = sqrt(detBase).toVar('curArea');
    const covScale = select(u.uCovMode.lessThan(0.5),
      clamp(targetArea.div(curArea), 1.0, 8.0), float(1)).toVar('covScale');

    const a = aBase.mul(covScale).add(u.uKernel2D).toVar('cov2dA');
    const b = bBase.mul(covScale).toVar('cov2dB');
    const c = cBase.mul(covScale).add(u.uKernel2D).toVar('cov2dC');
    const det = max(a.mul(c).sub(b.mul(b)), EPSILON).toVar('det');
    const alphaScale = sqrt(max(detBase.mul(covScale.mul(covScale)).div(det), 0)).toVar('alphaScale');

    /* ---- eigen decomposition -> quad axes (σ in pixels) ---- */
    const halfTrace = a.add(c).mul(0.5).toVar('halfTrace');
    const radius = sqrt(max(a.sub(c).mul(0.5).pow2().add(b.mul(b)), EPSILON)).toVar('radius');
    const lambda1 = max(halfTrace.add(radius), EPSILON).toVar('lambda1');
    const lambda2 = max(halfTrace.sub(radius), EPSILON).toVar('lambda2');
    const axis1 = vec2(1, 0).toVar('axis1');
    If(radius.greaterThan(0.00001), () => {
      const angle = atan(b.mul(2), a.sub(c)).mul(0.5).toVar('angle');
      axis1.assign(vec2(cos(angle), sin(angle)));
    });
    const axis2 = vec2(axis1.y.negate(), axis1.x).toVar('axis2');

    const sigmaMax = u.uSigma.mul(u.uMaxPx).toVar('sigmaMax');
    const s1 = min(sqrt(lambda1), sigmaMax).toVar('sigma1');
    const s2 = min(sqrt(lambda2), sigmaMax).toVar('sigma2');

    /* ---- focal-band DOF ---- */
    const focalDist = depth.sub(u.uFocus).abs().toVar('focalDist');
    const coc = clamp(smoothstep(u.uFocus.mul(0.14), u.uFocus.mul(0.85), focalDist).mul(u.uDof), 0, 1).toVar('coc');
    const s1d = s1.mul(float(1).add(coc.mul(1.15))).toVar('sigma1Dof');
    const s2d = s2.mul(float(1).add(coc.mul(0.42))).toVar('sigma2Dof');

    /* ---- quad expansion (quad corners are ±1; half-extent = cutoff·σ) ---- */
    const offsetPx = axis1.mul(positionGeometry.x).mul(s1d)
      .add(axis2.mul(positionGeometry.y).mul(s2d))
      .mul(u.uKernelCutoff).toVar('offsetPx');
    /* ---- legacy footprint A/B: tilt/ellipse in px, no covariance ---- */
    const nViewx = r0.dot(Nf).toVar('nViewX');
    const nViewy = r1.dot(Nf).toVar('nViewY');
    const tilt = vec2(nViewx, nViewy).toVar('tilt');
    const tl = tilt.length().toVar('tiltLen');
    const axDefault = vec2(0.88, 0.47).toVar('axDefault');
    const ax = select(tl.greaterThan(0.045), tilt.div(tl), axDefault).toVar('axLegacy');
    const ay = vec2(ax.y.negate(), ax.x).toVar('ayLegacy');
    const oriL = clamp(Dp.z, 0.0, 1.0).mul(u.uOrient).toVar('oriLegacy');
    const ratioL = mix(float(1), clamp(float(1).sub(tl.mul(0.52)), u.uOriFloor, float(1)), oriL).toVar('ratioLegacy');
    const minorL = halfPx.mul(ratioL).toVar('minorLegacy');
    const majorL = halfPx.div(max(ratioL, u.uOriFloor.add(0.04))).toVar('majorLegacy');
    const minorLd = minorL.mul(float(1).add(coc.mul(0.42))).toVar('minorLegacyDof');
    const majorLd = majorL.mul(float(1).add(coc.mul(1.15))).toVar('majorLegacyDof');
    const offsetPxLegacy = ax.mul(positionGeometry.x).mul(minorLd)
      .add(ay.mul(positionGeometry.y).mul(majorLd)).toVar('offsetPxLegacy');
    // Build-time A/B: `legacy` is a plain JS boolean, so only the chosen
    // branch is wired into the graph (unreferenced TSL nodes are pruned).
    const offsetPxSel = legacy ? offsetPxLegacy : offsetPx;
    /* ---- M5.6 world position: the quad offset in pixels (right/up) back
       to view space at the centre depth, then view->world with the
       transpose map p + r0*dView.x + r1*dView.y + r2*dView.z (r0/r1/r2 are
       the view-matrix rows = camera right/up/back in world).
       Probe finding (dev/min.js ?detail=1, detail-world-pos): the
       componentwise form vec3(dot(r0,d), dot(r1,d), dot(r2,d)) applies R
       instead of R^T (right-sample error ~0.9, z flipped vs the oracle);
       only the vector-sum form above is correct. Do not rewrite this as
       per-component dots without re-running the oracle. ---- */
    if (!isGBuffer && !isVelocity) {
      const dView = vec3(offsetPxSel.x.div(focal.x).mul(depth),
        offsetPxSel.y.div(focal.y).mul(depth), float(0)).toVar('detailDView');
      vWorld.assign(p.add(r0.mul(dView.x).add(r1.mul(dView.y)).add(r2.mul(dView.z))));
      vDetail.assign(u.uMatDetail.element(mid).mul(u.uDetail));
      vNrmW.assign(Nf);
    }
    const offsetNdc = offsetPxSel.mul(2).div(cameraViewport.zw).toVar('offsetNdc');
    const clip = centerClip.add(vec4(offsetNdc.mul(centerClip.w), 0, 0)).toVar('clip');

    /* sub-pixel jitter for the static accumulation. The velocity variant
       never adds it: TAA frames jitter via the camera view offset (already
       cleared by the time velocity renders), and velocity must be measured
       in the unjittered camera. */
    if (!isVelocity) {
      clip.x.addAssign(u.uJit.x.mul(2).div(cameraViewport.z).mul(clip.w));
      clip.y.addAssign(u.uJit.y.mul(2).div(cameraViewport.w).mul(clip.w));
    }

    const clipLimit = centerClip.w.mul(1.4).toVar('clipLimit');
    If(viewCenter.z.greaterThanEqual(-0.01)
      .or(centerClip.z.lessThan(centerClip.w.negate()))
      .or(centerClip.z.greaterThan(centerClip.w))
      .or(centerClip.x.lessThan(clipLimit.negate()))
      .or(centerClip.x.greaterThan(clipLimit))
      .or(centerClip.y.lessThan(clipLimit.negate()))
      .or(centerClip.y.greaterThan(clipLimit)), () => {
      clip.assign(vec4(2, 2, 2, 1));
    });
    /* Dev-only draw-class filter (tests/visual/overdraw.mjs). The whole
       classification sits inside the branch, so the beauty path pays nothing
       while the filter is off; it lives here because it collapses `clip`. */
    if (!isGBuffer && !isVelocity) {
      If(u.uDrawClass.greaterThan(-0.5), () => {
        const aniOnF = N4.w.greaterThan(0.5).toVar('aniOnF');
        const passF = u.uMatPass.element(mid).toVar('matPassF');
        const isFarF = u.uMatFar.element(mid).greaterThan(0.5).toVar('isFarF');
        const solidishF = solid.or(dbl).toVar('solidishF');
        const dc = select(aniOnF, float(2),
          select(passF.greaterThan(-0.5), passF,
            select(isFarF, float(0),
              select(solidishF.and(Bc.a.greaterThanEqual(0.7)), float(1), float(2)))))
          .toVar('drawClassF');
        If(dc.notEqual(u.uDrawClass), () => { clip.assign(vec4(2, 2, 2, 1)); });
      });
    }

    const col = vec3(0).toVar('col');
    if (!isGBuffer && !isVelocity) {
    /* ---- analytic exponential height fog ---- */
    const depthFog = max(depth.sub(u.uFogStart), 0).mul(u.uFogDensity).toVar('depthFog');
    const dy = p.y.sub(cameraPosition.y).toVar('dy');
    const h0 = u.uFogHeightDensity
      .mul(exp(u.uFogHeightFalloff.negate().mul(max(cameraPosition.y.sub(u.uFogHeightBase), 0)))).toVar('h0');
    const heightFog = select(dy.abs().greaterThan(0.20),
      h0.mul(depth).mul(float(1).sub(exp(u.uFogHeightFalloff.negate().mul(dy))))
        .div(u.uFogHeightFalloff.mul(dy)),
      h0.mul(depth)).toVar('heightFog');
    const vFog = clamp(float(1).sub(exp(depthFog.add(max(heightFog, 0).mul(u.uFogHeightStrength)).negate())), 0, 1)
      .toVar('vFog');

    /* ---- colour: rim + fog + GGX ---- */
    const sunInscatter = pow(max(dot(viewDir, u.uSunDir), 0), 4).toVar('sunInscatter');
    const fogCol = mix(u.uFogColor, u.uFogScatterCol, sunInscatter.mul(u.uFogScatterMix)).toVar('fogCol');
    const sunMask = float(0.35).add(float(0.65).mul(max(dot(Nf, u.uSunDir), 0))).toVar('sunMask');
    /* uMatA is a float array (4 per material) because vec4 uniformArray reads
       back as zero on the SwiftShader WebGPU backend (see dev/uatest). */
    const matBase = mid.mul(4).toVar('matBase');
    const matR = u.uMatA.element(matBase).toVar('matR');
    /* Rim is a grazing-angle sheen, so it belongs to smooth surfaces only.
       Unweighted it fired on every ground splat (the overview looks at the
       plain from ~14 deg above horizontal, i.e. rim ~0.46 on the whole
       landmass) and, being additive and albedo-independent, it swamped the
       terrain's own colour: raising the plain's albedo or the ambient moved
       the rendered ground by ~3%. Scaling by (1 - roughness) puts the sheen
       back on roofs, water and gold and takes it off turf and rock. */
    const rimRough = float(1).sub(clamp(matR, 0.08, 1.0).mul(0.88)).toVar('rimRough');
    const rim = pow(float(1).sub(dot(Nf, viewDir).abs()), 2.8).mul(sunMask).mul(rimRough).toVar('rim');
    col.assign(Bc.rgb.add(u.uRimCol.mul(rim).mul(u.uRim)));
    col.assign(mix(col, fogCol, vFog));

    const V = viewDir.negate().toVar('V');
    const H = normalize(u.uSunDir.add(V)).toVar('H');
    const matG = u.uMatA.element(matBase.add(1)).toVar('matG');
    const matB = u.uMatA.element(matBase.add(2)).toVar('matB');
    const rough0 = clamp(matR, 0.08, 1.0).toVar('rough0');
    const rough = mix(rough0, rough0.mul(0.34), matB).toVar('rough');
    const a2 = rough.pow(4).toVar('a2');
    const NoH = max(dot(Nf, H), 0).toVar('NoH');
    const NoV = max(dot(Nf, V), 0.001).toVar('NoV');
    const NoL = max(dot(Nf, u.uSunDir), 0).toVar('NoL');
    const dGGX = a2.div(max(float(3.14159).mul(pow(NoH.mul(NoH).mul(a2.sub(1)).add(1), 2)), 1e-5)).toVar('dGGX');
    const vis = float(0.5).div(max(mix(NoV.mul(NoL).mul(2), NoV.add(NoL), rough), 1e-4)).toVar('vis');
    const fres = float(0.04).add(float(0.96).mul(pow(float(1).sub(max(dot(Nf, V), 0)), 5))).toVar('fres');
    const specTint = mix(vec3(1), Bc.rgb, matG).mul(float(0.04).add(float(0.72).mul(matG))).toVar('specTint');
    col.addAssign(u.uSunCol.mul(specTint).mul(dGGX.mul(vis).mul(fres).mul(NoL)));
    col.mulAssign(float(1).sub(matB.mul(0.08)));

    /* ---- debug views ---- */
    If(u.uViewMode.equal(1), () => {
      col.assign(Nf.mul(0.5).add(0.5));
    }).ElseIf(u.uViewMode.equal(2), () => {
      col.assign(vec3(Dp.y));
    }).ElseIf(u.uViewMode.equal(3), () => {
      col.assign(vec3(fract(depth.mul(0.08))));
    }).ElseIf(u.uViewMode.equal(5), () => {
      /* M5.6 probe/debug view: encoded world position so tests can read
         vWorld back and compare it against CPU-projected splat centres
         (detail-world-pos). Not a beauty path. */
      col.assign(vWorld.mul(0.04).add(0.5));
    });
    }

    vUv.assign(legacy ? positionGeometry.xy : positionGeometry.xy.mul(u.uKernelCutoff));
    if (isGBuffer) {
      vCol.assign(vec3(0));
      vNrmView.assign(normalize(nView));
      vDepthP.assign(depthP);
      /* Material for the 'mat' attachment (M4.6): same source as the beauty
         GGX (uMatA float array, 4 per material) — rough0 clamped to
         [0.08,1], wet (index +2) pulls it toward rough0*0.34, metal
         (index +1) clamped to [0,1]. */
      const matBaseG = mid.mul(4).toVar('matBaseG');
      const rough0G = clamp(u.uMatA.element(matBaseG), 0.08, 1.0).toVar('rough0G');
      const wetG = u.uMatA.element(matBaseG.add(2)).toVar('wetG');
      vRough.assign(mix(rough0G, rough0G.mul(0.34), wetG));
      vMetal.assign(clamp(u.uMatA.element(matBaseG.add(1)), 0, 1));
      /* Only surface-class splats reach the G-buffer: collapse every other
         quad so it never rasterises (far / volume classes stay out). */
      If(isSurface.not(), () => { clip.assign(vec4(2, 2, 2, 1)); });
    } else {
      vCol.assign(col);
    }
    if (isVelocity) {
      /* No class filter: every splat contributes velocity (alpha carries the
         weight), so volume/FAR/animation all reproject. */
      vCol.assign(vec3(0));
      vVel.assign(velNdc);
    }
    const vAlphaLegacy = Bc.a.mul(u.uFade).mul(backFade).mul(areaK)
      .div(float(1).add(coc.mul(1.35))).toVar('vAlphaLegacy');
    const vAlphaNew = Bc.a.mul(u.uFade).mul(backFade).mul(areaK).mul(alphaScale)
      .div(float(1).add(coc.mul(1.35))).toVar('vAlphaNew');
    vAlpha.assign(legacy ? vAlphaLegacy : vAlphaNew);

    return clip;
  })();

  const fragmentNode = Fn(() => {
    const r2 = dot(vUv, vUv).toVar('r2');
    const c = u.uKernelCutoff;
    const k = kernelAlphaNode(r2, c);
    const hard = float(1).sub(smoothstep(0.72, 1.0, r2.div(c.mul(c))));
    // In legacy mode vUv already carries quad-unit coords, so r2 is the
    // legacy r2 — no second varying, no runtime select.
    const kUse = legacy ? exp(r2.mul(-4.35)).toVar('kLegacy') : k;
    const hardUse = legacy
      ? float(1).sub(smoothstep(0.72, 1.0, r2)).toVar('hardLegacy')
      : hard;
    const a = select(u.uSplatView.equal(1), hardUse, kUse).mul(vAlpha).toVar('alpha');
    If(a.lessThan(0.010), () => { Discard(); });
    /* ---- M5.6 shader detail (beauty variant only, built into this graph;
       gbuffer/velocity graphs never contain it): world-space triplanar
       value noise + brick seams, scaled per material by vDetail
       (uMatDetail * uDetail tier/?detail gate from the vertex stage).
       viewMode>0 (debug views incl. cover=4 and the probe view 5) bypasses
       it entirely, so cover/depth/normal frames stay bit-identical.
       noise2Node is the bakeGPU bit-exact value noise — no third copy. ---- */
    let outCol = vCol;
    if (!isGBuffer && !isVelocity) {
      const detCol = vCol.toVar('detailCol');
      If(u.uViewMode.equal(0).and(vDetail.greaterThan(0.001)), () => {
        const dw = vWorld;
        const tri = abs(vNrmW);
        const tw = tri.div(max(tri.x.add(tri.y).add(tri.z), float(0.0001))).toVar('detTw');
        const nXY = noise2Node(dw.x.mul(3.1), dw.y.mul(3.1), 911);
        const nYZ = noise2Node(dw.y.mul(3.1), dw.z.mul(3.1), 912);
        const nZX = noise2Node(dw.z.mul(3.1), dw.x.mul(3.1), 913);
        const dn = nXY.mul(tw.z).add(nYZ.mul(tw.x)).add(nZX.mul(tw.y)).toVar('detNoise');
        const row = floor(dw.y.mul(2.4));
        const seam = smoothstep(0.42, 0.5, abs(fract(dw.y.mul(2.4)).sub(0.5))).toVar('detSeam');
        const brick = smoothstep(0.44, 0.5,
          abs(fract(dw.x.add(dw.z).mul(1.3).add(row.mul(0.5))).sub(0.5))).toVar('detBrick');
        const detK = float(1).sub(seam.max(brick).mul(0.42))
          .mul(float(0.86).add(dn.mul(0.28))).toVar('detK');
        /* Distance fade: the seams are ~2 px wide at the region-shot
           distance and are evaluated per splat, so past ~30 units they
           alias into a halftone dot grid on every wall. Fade them out with
           depth and the stone reads as clean massing until you zoom in. */
        const detFade = float(1).sub(smoothstep(14.0, 38.0, vDepthP)).toVar('detFade');
        detCol.assign(detCol.mul(mix(float(1), detK, vDetail.mul(detFade))));
      });
      outCol = detCol;
    }
    return vec4(outCol, a);
  })();

  /* G-buffer outputs (M3): the pass renders with renderer.setMRT(), so the
     material's own color output fills the 'output' attachment and the aux
     node below fills the second one. Both carry the alpha-weighted value so
     the additive resolve can divide by the accumulated weight. */
  const gbufferAlpha = () => {
    const r2 = dot(vUv, vUv).toVar('gbR2');
    return kernelAlphaNode(r2, u.uKernelCutoff).mul(vAlpha).toVar('gbAlpha');
  };
  const gbuffer = {
    normal: Fn(() => {
      const a = gbufferAlpha();
      return vec4(vNrmView.mul(a), a);
    })(),
    depth: Fn(() => {
      const a = gbufferAlpha();
      return vec4(vDepthP.mul(a), a, float(0), float(0));
    })(),
    /* M4.6 third attachment: (a·rough, a·metal, a, 0) — weight in .z, the
       same convention as the velocity output below (and NOT .a, which the
       attachment clear would otherwise own). */
    material: Fn(() => {
      const a = gbufferAlpha();
      return vec4(vRough.mul(a), vMetal.mul(a), a, float(0));
    })()
  };

  /* M4 velocity output: (vel.x*a, vel.y*a, a, 0) — weight in .z (not .a,
     which the splat material's blending would treat as coverage alpha).
     The velocity material must feed this through fragmentNode (see
     post/velocity.js): the colorNode path clamps negatives to 0. */
  const velocity = {
    vel: Fn(() => {
      const a = gbufferAlpha();
      return vec4(vVel.mul(a), a, float(0));
    })()
  };

  return {
    vertexNode,
    fragmentNode,
    gbuffer,
    velocity,
    varyings: { vUv, vCol, vAlpha, vNrmView, vDepthP, vVel, vRough, vMetal, vWorld, vDetail, vNrmW }
  };
}

