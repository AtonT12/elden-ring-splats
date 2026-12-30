/* worldMesh.js — opaque indexed triangle mesh for the hybrid mesh+splat
   renderer. One NodeMaterial: triplanar procedural detail with per-layer
   parameters (vertex `layer` attribute), LIGHT three-point diffuse + GGX
   specular, optional directional shadow from createMeshShadow. Output alpha
   is exactly 1.0, so the post composite treats every covered pixel as full
   coverage (cover=1 -> cov2=1 -> mesh colour replaces the sky outright). */
import {
  Fn, vec2, vec3, vec4, float, uniform, attribute, select, mix, clamp, pow,
  sin, abs, floor, fract, smoothstep, dot, max, cross, normalize, texture,
  positionWorld, cameraPosition, normalGeometry, transformNormal,
  instancedBufferAttribute
} from 'three/tsl';
import {
  Scene, Mesh, BufferGeometry, BufferAttribute, NodeMaterial, Vector3, DoubleSide,
  InstancedMesh, InstancedBufferAttribute, Matrix4, Quaternion
} from 'three/webgpu';
import { C } from '../../core/index.js';
import { LIGHT } from '../../gen/bakeTerms.js';
import { noise2Node } from '../../gen/bakeGPU.js';
import { LAYER } from '../../gen/meshBuilder.js';

/* Horizontal camera distance (m) below which a chunk draws its hi geometry. */
const LOD_HI_DIST = 60;
const LOD_HYST = 4;

function makeGeometry(meshData) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(meshData.position, 3));
  geometry.setAttribute('normal', new BufferAttribute(meshData.normal, 3));
  geometry.setAttribute('color', new BufferAttribute(meshData.color, 3));
  geometry.setAttribute('layer', new BufferAttribute(meshData.layer, 1));
  geometry.setIndex(new BufferAttribute(meshData.index, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

/* One grass blade template, unit height: 5 verts / 3 tris. x = width (unit
   blade, scaled by the instance width), y = height 0..1, z = bend toward -F
   (scaled by height * lean). Normals lean toward the facing side (+z); the
   vertex colour is the base->tip gradient times the grass tint; the instance
   colour carries the terrain colour, ALBEDO_MEAN and per-blade variation. */
function makeGrassTemplateGeometry() {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([
    -0.5, 0, 0, 0.5, 0, 0,
    0.325, 0.55, -0.10285, -0.325, 0.55, -0.10285,
    0, 1, -0.34
  ]), 3));
  /* Straight-up normals: the template is drawn unrotated (raw normal), and an
     up-facing normal keeps the blades at the same sun exposure as the ground
     they grow from whatever their yaw. */
  const nor = new Float32Array(15);
  for (let i = 0; i < 5; i++) { nor[i * 3] = 0; nor[i * 3 + 1] = 1; nor[i * 3 + 2] = 0; }
  geometry.setAttribute('normal', new BufferAttribute(nor, 3));
  /* Grey base->tip gradient only: the instance colour already carries the
     terrain colour x grass tint x ALBEDO_MEAN x per-blade variation. */
  const grad = [0.75, 0.75, 0.92, 0.92, 1.1];
  const col = new Float32Array(15);
  for (let i = 0; i < 5; i++) {
    col[i * 3] = grad[i];
    col[i * 3 + 1] = grad[i];
    col[i * 3 + 2] = grad[i];
  }
  geometry.setAttribute('color', new BufferAttribute(col, 3));
  geometry.setAttribute('layer', new BufferAttribute(new Float32Array([2, 2, 2, 2, 2]), 1));
  geometry.setIndex([0, 1, 2, 0, 2, 3, 3, 2, 4]);
  return geometry;
}

/* Chunked payload ({hash, chunks:[{hi, lo, cx, cz, ...}], grass?}) from
   buildLandsChunks is the only shape; every chunk carries hi (lo may be null
   for feature chunks that always draw full detail). `grass` (when present)
   is drawn as one instanced mesh instead of being merged into a chunk. */
export function createWorldMesh(payload, shadow) {
  const records = [];
  const geometries = [];
  for (const chunk of payload.chunks) {
    const hiGeo = makeGeometry(chunk.hi);
    geometries.push(hiGeo);
    let loGeo = null;
    if (chunk.lo) {
      loGeo = makeGeometry(chunk.lo);
      geometries.push(loGeo);
    }
    records.push({ mesh: null, hiGeo, loGeo, cx: chunk.cx, cz: chunk.cz });
  }

  const uSunDir = uniform(new Vector3(0, 1, 0));
  const uSunCol = uniform(new Vector3(1, 1, 1));
  const uAmbient = uniform(new Vector3(0.18, 0.18, 0.20));

  /* The splat bake's three-point light (bakeTerms.LIGHT) at ao = 1; only the
     sun terms (diffuse kd, GGX) are shadowed, ambient stays unshadowed.
     transformNormal defaults to modelWorldMatrix, and the mesh is authored
     in world space, so N and the sun direction are both world space. */
  const makeColorNode = () => Fn(() => {
    const albedo0 = attribute('color', 'vec3').toVar('meshAlbedo');
    const lay = attribute('layer', 'float').toVar('meshLayer');
    const wp = positionWorld.toVar('meshWp');
    const N = normalize(transformNormal(normalGeometry)).toVar('meshN');

    /* Per-layer parameters by the vertex layer id (nested selects, bark last). */
    const pick = (rock, soil, grass, masonry, bark) =>
      select(lay.greaterThan(float(LAYER.BARK - 0.5)), bark,
        select(lay.greaterThan(float(LAYER.MASONRY - 0.5)), masonry,
          select(lay.greaterThan(float(LAYER.GRASS - 0.5)), grass,
            select(lay.greaterThan(float(LAYER.SOIL - 0.5)), soil, rock))));
    const freq = pick(float(4.6), float(2.2), float(3.4), float(3.1), float(5.0)).toVar('meshFreq');
    const bumpK = pick(float(0.22), float(0.08), float(0.05), float(0.08), float(0.25)).toVar('meshBumpK');
    const rough = clamp(pick(float(0.9), float(0.95), float(0.9), float(0.8), float(0.95)), float(0.08), float(1)).toVar('meshRough');
    /* Detail fades with distance so the triplanar noise does not alias into
       moire bands at shot range (same idea as the splat detail fade). */
    const fade = float(1).sub(smoothstep(float(22), float(50), cameraPosition.sub(wp).length())).toVar('meshFade');
    const mRock = select(lay.lessThan(float(LAYER.SOIL - 0.5)), float(1), float(0)).toVar('meshMRock');
    const mMasonry = select(lay.greaterThan(float(LAYER.MASONRY - 0.5))
      .and(lay.lessThan(float(LAYER.BARK - 0.5))), float(1), float(0)).toVar('meshMMasonry');
    const mBark = select(lay.greaterThan(float(LAYER.BARK - 0.5)), float(1), float(0)).toVar('meshMBark');

    /* World-space triplanar value noise (same structure/seeds as the splat
     * detail), weights from the geometric normal. */
    const triW = abs(N).toVar('meshTriW');
    const tw = triW.div(max(triW.x.add(triW.y).add(triW.z), float(0.0001))).toVar('meshTw');
    const triNoise = (p) =>
      noise2Node(p.x.mul(freq), p.y.mul(freq), 911).mul(tw.z)
        .add(noise2Node(p.y.mul(freq), p.z.mul(freq), 912).mul(tw.x))
        .add(noise2Node(p.z.mul(freq), p.x.mul(freq), 913).mul(tw.y));

    /* Layer detail height field: base noise, with rock strata banding subtracted,
       masonry brick seams dropped, and bark vertical striations dominant.
       Evaluated at the fragment and at two tangent-offset taps below. */
    /* Unnamed vars inside: field() is evaluated 3x (centre + 2 taps), and
       duplicate toVar names in one graph are asking for trouble. */
    const field = (p) => {
      const n = triNoise(p);
      const row = floor(p.y.mul(2.4));
      const seamY = smoothstep(0.42, 0.5, abs(fract(p.y.mul(2.4)).sub(0.5)));
      const seamX = smoothstep(0.44, 0.5, abs(fract(p.x.add(p.z).mul(1.3).add(row.mul(0.5))).sub(0.5)));
      const seam = seamY.max(seamX);
      const strata = float(0.5).add(float(0.5).mul(sin(p.y.mul(5.2).add(n.mul(2.0)))));
      const stri = noise2Node(p.x.add(p.z).mul(7.0), p.y.mul(0.6), 917);
      let h = n;
      h = mix(h, n.sub(strata.mul(0.35)), mRock);
      h = mix(h, n.sub(seam.mul(0.8)), mMasonry);
      h = mix(h, stri.mul(0.8).add(n.mul(0.2)), mBark);
      return { h, n, seam, strata, stri };
    };
    const fc = field(wp);

    /* Tangent-space bump: finite differences of the height field along an
       orthonormal tangent frame, projected off N, scaled per layer. */
    const T = normalize(select(N.y.abs().greaterThan(float(0.9)),
      cross(vec3(1, 0, 0), N), cross(vec3(0, 1, 0), N))).toVar('meshT');
    const B = cross(N, T).toVar('meshB');
    const eps = float(0.04);
    const hT = field(wp.add(T.mul(eps))).h.toVar('meshHT');
    const hB = field(wp.add(B.mul(eps))).h.toVar('meshHB');
    const tilt = T.mul(hT.sub(fc.h)).add(B.mul(hB.sub(fc.h)))
      .mul(bumpK.div(eps)).mul(fade).toVar('meshTilt');
    const Np = normalize(N.sub(tilt)).toVar('meshNp');

    /* Albedo: vertex colour x centred detail variation (0.82..1.18, mean 1)
       x the layer's seam/strata/striation factor (each centred on 1). */
    const vary = float(1).add(fc.n.sub(float(0.5)).mul(0.36).mul(fade)).toVar('meshVary');
    const seamK = float(1).sub(fc.seam.mul(0.42).mul(mMasonry).mul(fade));
    const strataK = float(1).add(fc.strata.sub(float(0.5)).mul(0.24).mul(mRock).mul(fade));
    const barkK = float(1).add(fc.stri.sub(float(0.5)).mul(0.24).mul(mBark).mul(fade));
    const albedo = albedo0.mul(vary.mul(seamK).mul(strataK).mul(barkK)).toVar('meshAlb');

    /* Directional shadow (3x3 PCF), lit factor only; built only when a shadow
       map was handed in. Depth convention and flipped-V uv per meshShadow. */
    let shadowF = float(1).toVar('meshShadowF');
    if (shadow) {
      const wpS = wp.add(N.mul(0.05)).toVar('meshWpS');
      const clip = shadow.uniforms.uMatrix.mul(vec4(wpS, float(1))).toVar('meshShClip');
      const suv = vec2(clip.x.mul(0.5).add(0.5), float(0.5).sub(clip.y.mul(0.5))).toVar('meshShUv');
      /* Depth convention (meshShadow.js): the light camera sits on the sun
         side, so depth grows along -uDir: dot(uOrigin - wp, uDir). */
      const dN = dot(shadow.uniforms.uOrigin.sub(wpS), shadow.uniforms.uDir)
        .div(shadow.uniforms.uDepthSpan).toVar('meshShD');
      const texel = float(shadow.texel || 0);
      let acc = float(0).toVar('meshShAcc');
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const uvOff = suv.add(vec2(texel.mul(float(dx)), texel.mul(float(dy))));
          const stored = texture(shadow.texture, uvOff).r;
          acc.addAssign(select(dN.greaterThan(stored.add(float(0.0012))), float(0), float(1)));
        }
      }
      const inside = suv.x.greaterThanEqual(float(0)).and(suv.x.lessThanEqual(float(1)))
        .and(suv.y.greaterThanEqual(float(0))).and(suv.y.lessThanEqual(float(1)))
        .and(dN.lessThanEqual(float(1))).toVar('meshShInside');
      shadowF.assign(select(inside, acc.div(float(9)), float(1)));
    }

    /* LIGHT three-point diffuse (sun term shadowed) + matte GGX specular. */
    const ndl = max(dot(Np, uSunDir), float(0)).toVar('meshNdl');
    const sky = float(0.5).add(Np.y.mul(0.5)).toVar('meshSky');
    const bounce = max(Np.y.negate(), float(0)).mul(LIGHT.bounce).toVar('meshBounce');
    const kd = float(LIGHT.keyBase).add(ndl.mul(LIGHT.keyGain)).toVar('meshKd');
    const ka = float(LIGHT.ambBase).add(sky.mul(LIGHT.ambSky)).add(bounce).toVar('meshKa');
    const V = normalize(cameraPosition.sub(wp)).toVar('meshV');
    const H = normalize(uSunDir.add(V)).toVar('meshHv');
    const a2 = rough.pow(4).toVar('meshA2');
    const NoH = max(dot(Np, H), float(0)).toVar('meshNoH');
    const NoV = max(dot(Np, V), float(0.001)).toVar('meshNoV');
    const dGGX = a2.div(max(float(3.14159).mul(pow(NoH.mul(NoH).mul(a2.sub(1)).add(1), 2)), float(1e-5))).toVar('meshDGGX');
    const vis = float(0.5).div(max(mix(NoV.mul(ndl).mul(2), NoV.add(ndl), rough), float(1e-4))).toVar('meshVis');
    const fres = float(0.04).add(float(0.96).mul(pow(float(1).sub(max(dot(Np, V), float(0))), 5))).toVar('meshFres');
    /* 0.04 dielectric tint mirrors the splat GGX at metalness 0 (matte). */
    const spec = uSunCol.mul(float(0.04)).mul(dGGX.mul(vis).mul(fres).mul(ndl)).toVar('meshSpec');

    const lit = albedo.mul(uSunCol.mul(kd).mul(shadowF).add(uAmbient.mul(ka)))
      .add(spec.mul(shadowF)).toVar('meshLit');
    return vec4(lit, float(1));
  })();

  /* Grass blades get a lean material: instance colour x template gradient lit
     by the same LIGHT diffuse balance (template normal is up-dominant, no
     triplanar detail or shadow-map lookup — blades are centimetre-sized and
     the full graph's world-position terms do not survive InstancedMesh). */
  const makeGrassColorNode = (tintAttr) => Fn(() => {
    /* Per-instance tint via a plain instanced attribute read (InstancedMesh's
       built-in instanceColor clashes with the geometry colour attribute in
       the same NodeMaterial graph and comes out squared). */
    const tint = instancedBufferAttribute(tintAttr, 'vec3');
    const albedo = attribute('color', 'vec3').mul(tint).toVar('grassAlbedo');
    const N = normalize(transformNormal(normalGeometry)).toVar('grassN');
    const ndl = max(dot(N, uSunDir), float(0)).toVar('grassNdl');
    const sky = float(0.5).add(N.y.mul(0.5)).toVar('grassSky');
    const kd = float(LIGHT.keyBase).add(ndl.mul(LIGHT.keyGain)).toVar('grassKd');
    const ka = float(LIGHT.ambBase).add(sky.mul(LIGHT.ambSky)).toVar('grassKa');
    const lit = albedo.mul(uSunCol.mul(kd).add(uAmbient.mul(ka))).toVar('grassLit');
    return vec4(lit, float(1));
  })();
  const makeMaterial = (tintAttr) => {
    const m = new NodeMaterial();
    m.colorNode = tintAttr ? makeGrassColorNode(tintAttr) : makeColorNode();
    m.side = DoubleSide; // grass blades and leaf quads are seen from both sides
    m.transparent = false;
    m.depthTest = true;
    m.depthWrite = true;
    m.fog = false;
    return m;
  };
  const material = makeMaterial(null);

  const scene = new Scene();
  for (const rec of records) {
    const mesh = new Mesh(rec.hiGeo, material);
    mesh.frustumCulled = true;
    rec.mesh = mesh;
    scene.add(mesh);
  }

  /* Instanced grass: one blade template, per-instance matrix (base position,
     yaw around Y, width / height / lean scale) and per-instance colour. */
  let grass = null;
  if (payload.grass && payload.grass.count > 0) {
    const g = payload.grass;
    const template = makeGrassTemplateGeometry();
    /* The per-instance tint lives on the template geometry so its GPU buffer
       is owned and disposed with the geometry. */
    const tintAttr = new InstancedBufferAttribute(g.color, 3);
    template.setAttribute('aTint', tintAttr);
    const grassMat = makeMaterial(tintAttr);
    const im = new InstancedMesh(template, grassMat, g.count);
    im.frustumCulled = false;
    const m4 = new Matrix4(), q = new Quaternion(), pos = new Vector3(), scl = new Vector3();
    const up = new Vector3(0, 1, 0);
    for (let i = 0; i < g.count; i++) {
      q.setFromAxisAngle(up, g.yaw[i]);
      scl.set(g.width[i], g.height[i], g.height[i] * g.lean[i]);
      pos.set(g.base[i * 3], g.base[i * 3 + 1], g.base[i * 3 + 2]);
      m4.compose(pos, q, scl);
      im.setMatrixAt(i, m4);
    }
    im.instanceMatrix.needsUpdate = true;
    scene.add(im);
    grass = { mesh: im, geo: template, mat: grassMat };
  }

  const setLighting = (skyP, scene) => {
    if (!skyP) return;
    if (Array.isArray(skyP.sunDir) && skyP.sunDir.length === 3) {
      uSunDir.value.set(skyP.sunDir[0], skyP.sunDir[1], skyP.sunDir[2]);
    }
    if (Array.isArray(skyP.sunCol) && skyP.sunCol.length === 3) {
      uSunCol.value.set(skyP.sunCol[0], skyP.sunCol[1], skyP.sunCol[2]);
    }
    /* The bake's ambient term (scene.ambient), not a sky-derived guess. */
    const amb = scene && scene.ambient ? C.hexLin(scene.ambient) : [0.2, 0.2, 0.2];
    uAmbient.value.set(amb[0], amb[1], amb[2]);
  };

  /* Per-chunk LOD: hi within LOD_HI_DIST (horizontal) of the chunk centre,
     lo beyond it; chunks without lo always keep hi. Returns true when any
     mesh switched geometry, so the caller can refresh the G-buffer mirror
     (it snapshots the geometries). */
  const updateLod = (cam) => {
    if (!cam || !cam.position) return false;
    const px = cam.position.x, pz = cam.position.z;
    /* Four-metre hysteresis keeps a camera hovering at the boundary from
       switching every frame (each switch also rebuilds the G-buffer mirror). */
    const hiEnter = (LOD_HI_DIST + LOD_HYST) * (LOD_HI_DIST + LOD_HYST);
    const loEnter = (LOD_HI_DIST - LOD_HYST) * (LOD_HI_DIST - LOD_HYST);
    let changed = false;
    for (const rec of records) {
      if (!rec.loGeo || !rec.mesh) continue;
      const dx = px - rec.cx, dz = pz - rec.cz;
      const d2 = dx * dx + dz * dz;
      const wasHi = rec.hi !== false;
      const wantHi = d2 < (wasHi ? hiEnter : loEnter);
      rec.hi = wantHi;
      const chosen = wantHi ? rec.hiGeo : rec.loGeo;
      if (rec.mesh.geometry !== chosen) { rec.mesh.geometry = chosen; changed = true; }
    }
    return changed;
  };

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const g of geometries) g.dispose();
    material.dispose();
    if (grass) {
      try { grass.mesh.dispose(); } catch (e) { /* optional */ }
      grass.geo.dispose();
      grass.mat.dispose();
    }
  };

  return { scene, setLighting, updateLod, dispose };
}
