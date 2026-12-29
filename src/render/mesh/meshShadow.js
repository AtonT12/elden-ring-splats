/* meshShadow.js — single directional shadow map for the opaque world mesh.
   Renders the mesh (authored in world space) from a light-space ortho camera
   into a small RT, writing normalised depth along the light view into the red
   channel. The mesh material samples it with uMatrix/uOrigin/uDir/uDepthSpan
   (the pinned contract) and compares against its own depth for the fragment.

   Orientation matches the other RTs here: three writes RTs top-first while
   texture() samples v=0 from row 0, so the sampling side flips V
   (uv = (ndc.x*0.5+0.5, 0.5-ndc.y*0.5)); uMatrix is plain
   projection * matrixWorldInverse with no flip baked in.

   Depth: the camera sits at centre + dir*(R+2) (toward the sun) looking at
   the centre, so view depth grows along -dir away from the camera, i.e.
   dN = clamp(dot(uOrigin - wp, uDir) / uDepthSpan, 0, 1). The nearest
   (sun-facing) surface has the smallest dN, which is what makes
   `fragDepth > stored + bias` the shadow test on the sampling side. */
import {
  Fn, vec4, float, uniform, positionWorld, dot, clamp
} from 'three/tsl';
import {
  Scene, Mesh, BufferGeometry, BufferAttribute, NodeMaterial, Vector3,
  Matrix4, OrthographicCamera, RenderTarget, HalfFloatType, DoubleSide
} from 'three/webgpu';

/* chunks is the payload.chunks array; a bare meshData (legacy single-mesh
   callers) counts as one shadow-casting chunk, a payload object unwraps. */
function castChunkList(input) {
  let list = null;
  if (Array.isArray(input)) list = input;
  else if (input && Array.isArray(input.chunks)) list = input.chunks;
  else if (input && input.position) list = [{ hi: input, castShadow: true }];
  else if (input && input.hi) list = [input];
  else list = [];
  const out = [];
  for (const c of list) {
    if (!c || c.castShadow !== true) continue;
    const hiData = c.hi || (c.position ? c : null);
    if (hiData) out.push(hiData);
  }
  return out;
}

export function createMeshShadow(renderer, chunks, opts = {}) {
  /* Only castShadow chunks (the feature chunk) render into the map; the
     terrain-only chunks would blow the frustum up and wreck texel density. */
  const castMeshes = castChunkList(chunks);
  /* Default resolution follows the caster count: several feature chunks
     (slice + erdtree + caelid) span ~80 m, so 1024 texels would get coarse;
     an explicit opts.size always wins. */
  const size = (opts && Number.isFinite(opts.size) && opts.size > 0)
    ? Math.max(1, Math.floor(opts.size))
    : (castMeshes.length > 1 ? 2048 : 1024);
  const hasShadow = castMeshes.length > 0;

  /* Union of the casters' world-space AABBs (authored in world space), so the
     light frustum and uDepthSpan are fixed: span never changes per render()
     call, only the light direction does. With no caster this stays at the
     sane fallback (centre origin, radius 1) so the uniforms still compile
     and out-of-range samples read as lit. */
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let anyVertex = false;
  const geometries = [];
  for (const meshData of castMeshes) {
    const pos = (meshData && meshData.position) || new Float32Array(0);
    const count = (meshData && Number.isFinite(meshData.vertexCount))
      ? Math.max(0, Math.min(meshData.vertexCount, Math.floor(pos.length / 3)))
      : Math.floor(pos.length / 3);
    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const x = pos[i3], y = pos[i3 + 1], z = pos[i3 + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
      anyVertex = true;
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(pos, 3));
    if (meshData && meshData.index && meshData.index.length) {
      geometry.setIndex(new BufferAttribute(meshData.index, 1));
    }
    geometries.push(geometry);
  }
  const centre = (anyVertex && Number.isFinite(minX))
    ? new Vector3((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5)
    : new Vector3(0, 0, 0);
  const diag = (anyVertex && Number.isFinite(minX))
    ? Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) : 0;
  let radius = 0.5 * diag;
  if (!(radius > 0) || !Number.isFinite(radius)) radius = 1;
  const depthSpan = 2 * radius + 4;
  const halfExtent = radius * 1.05;

  const uMatrix = uniform(new Matrix4());
  const uOrigin = uniform(new Vector3());
  const uDir = uniform(new Vector3(0, 1, 0));
  const uDepthSpan = uniform(depthSpan);

  const colorNode = Fn(() => {
    const wp = positionWorld.toVar('shWp');
    const along = dot(uOrigin.sub(wp), uDir).toVar('shAlong');
    const d = clamp(along.div(uDepthSpan), 0.0, 1.0).toVar('shDepth');
    return vec4(d, float(0), float(0), float(1));
  })();

  const material = new NodeMaterial();
  material.colorNode = colorNode;
  material.side = DoubleSide; // thin blades/leaves cast shadow whichever face points at the sun
  material.transparent = false;
  material.depthTest = true;
  material.depthWrite = true;
  material.fog = false;

  const scene = new Scene();
  for (const geometry of geometries) {
    const mesh = new Mesh(geometry, material);
    mesh.frustumCulled = false;
    scene.add(mesh);
  }

  const rt = new RenderTarget(size, size, { type: HalfFloatType, depthBuffer: true });

  const lightCam = new OrthographicCamera(-halfExtent, halfExtent, halfExtent, -halfExtent, 0.01, depthSpan);
  const _dir = new Vector3();

  /* Point the light camera at the mesh centre from the sun side and publish
     the matching uniforms. Called at construction (default sun) so the
     uniforms are sane before the first render(), then on every render(). */
  const updateLight = (sunDir) => {
    let x = 0, y = 1, z = 0;
    if (Array.isArray(sunDir) && sunDir.length === 3) {
      x = sunDir[0]; y = sunDir[1]; z = sunDir[2];
    } else if (sunDir && Number.isFinite(sunDir.x) && Number.isFinite(sunDir.y) && Number.isFinite(sunDir.z)) {
      x = sunDir.x; y = sunDir.y; z = sunDir.z;
    }
    _dir.set(x, y, z);
    if (!Number.isFinite(_dir.x) || !Number.isFinite(_dir.y) || !Number.isFinite(_dir.z) || _dir.lengthSq() <= 0) {
      _dir.set(0, 1, 0);
    }
    _dir.normalize();

    const dist = radius + 2;
    lightCam.position.set(
      centre.x + _dir.x * dist,
      centre.y + _dir.y * dist,
      centre.z + _dir.z * dist);
    if (Math.abs(_dir.y) > 0.98) lightCam.up.set(0, 0, 1);
    else lightCam.up.set(0, 1, 0);
    lightCam.lookAt(centre);
    lightCam.updateProjectionMatrix();
    lightCam.updateMatrixWorld();

    uDir.value.copy(_dir);
    uOrigin.value.copy(lightCam.position);
    uDepthSpan.value = depthSpan;
    uMatrix.value.multiplyMatrices(lightCam.projectionMatrix, lightCam.matrixWorldInverse);
  };
  updateLight([0, 1, 0]);

  let disposed = false;
  const render = (sunDir) => {
    if (disposed) return;
    updateLight(sunDir);
    if (!hasShadow) return; /* nothing casts: uniforms stay sane, RT untouched */
    renderer.setRenderTarget(rt);
    /* Empty texels are farthest (1.0), so an uncovered sample never reads as
       an occluder at depth 0. */
    renderer.setClearColor(0xffffff, 1);
    renderer.clear();
    try {
      renderer.render(scene, lightCam);
    } finally {
      renderer.setRenderTarget(null);
      renderer.setClearColor(0x000000, 0);
    }
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const g of geometries) g.dispose();
    material.dispose();
    rt.dispose();
  };

  return {
    texture: rt.texture,
    uniforms: { uMatrix, uOrigin, uDir, uDepthSpan },
    texel: 1 / size,
    render,
    dispose
  };
}
