/* Bisection page: which node feature breaks the WGSL "empty struct" error? */
import * as THREE from 'three/webgpu';
import { Fn, If, Discard, select, varyingProperty, uniform, uniformArray, storage, vec2, vec3, vec4, float, int, dot, exp, sqrt, min, max, mix, clamp, pow, instanceIndex, positionGeometry } from 'three/tsl';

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

/* ---- M4.0 TAA probe (?taa=1): synthetic 160x90 feasibility checks for
   TRAANode / TAAUNode / SSGINode on this backend. Results land on
   window.__taa; tests/visual/taa-probe.mjs is the gate. The default
   (?taa absent) path below is untouched. ---- */
async function runTaaProbe(renderer) {
  const T = await import('three/tsl');
  const [{ default: TRAANode }, { default: TAAUNode }, { default: SSGINode }] = await Promise.all([
    import('three/addons/tsl/display/TRAANode.js'),
    import('three/addons/tsl/display/TAAUNode.js'),
    import('three/addons/tsl/display/SSGINode.js')
  ]);
  const W = 160, H = 90;
  const results = { items: {}, errors: [] };
  window.__taa = results;
  let phase = 'boot';
  const pushErr = (m) => { results.errors.push({ phase, msg: String(m).slice(0, 600) }); };
  const origErr = console.error.bind(console);
  console.error = (...a) => { pushErr(a.map((x) => (x && x.message) || String(x)).join(' ')); origErr(...a); };
  window.addEventListener('error', (e) => pushErr(e.message || 'error event'));
  window.addEventListener('unhandledrejection', (e) => pushErr((e.reason && e.reason.message) || String(e.reason)));
  const say = (s) => { console.log('[taa-probe] ' + s); };

  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  renderer.autoClear = false;
  renderer.setClearColor(0x000000, 0);
  const _dbs = renderer.getDrawingBufferSize(new THREE.Vector2());
  results.drawingBuffer = [_dbs.x, _dbs.y];

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const cam = new THREE.PerspectiveCamera(55, W / H, 0.1, 100);
  cam.position.set(0, 0, 5);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();

  let uid = 0;
  function flipVert(v) {
    return Fn(() => {
      v.assign(vec2(positionGeometry.x.mul(0.5).add(0.5), float(0.5).sub(positionGeometry.y.mul(0.5))));
      return vec4(positionGeometry, 1);
    })();
  }
  function quadSceneOf(mat) {
    const sc = new THREE.Scene();
    const m = new THREE.Mesh(geo, mat);
    m.frustumCulled = false;
    sc.add(m);
    return sc;
  }
  function fillMaterial(colorFn) {
    const v = varyingProperty('vec2', 'vTaaFill' + (++uid));
    const mat = new THREE.NodeMaterial();
    mat.vertexNode = flipVert(v);
    /* fragmentNode, NOT colorNode: NodeMaterial's colorNode path ends in
       `vec4(...).max(0)` ("force unsigned floats", NodeMaterial.js:537),
       which would clamp every negative velocity component to 0 at write
       time (measured: constant -0.5 fill read back raw bits 0). The
       fragmentNode path has no such clamp (pipeline.js quads already
       use it). M4.1's velocity resolve must do the same. */
    mat.fragmentNode = Fn(() => colorFn(v))();
    mat.depthTest = false;
    mat.depthWrite = false;
    mat.transparent = true;
    mat.blending = THREE.NoBlending;
    return mat;
  }
  async function renderInto(rt, scene, camera) {
    renderer.setRenderTarget(rt);
    renderer.clear();
    renderer.render(scene, camera);
  }
  async function fillRT(rt, colorFn) {
    await renderInto(rt, quadSceneOf(fillMaterial(colorFn)), ortho);
  }
  async function readRT(rt) {
    const buf = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height);
    const half = rt.texture.type !== THREE.UnsignedByteType;
    const arr = new Float32Array(rt.width * rt.height * 4);
    /* Mask to uint16 before fromHalfFloat (harmless for the Uint16Array
       this backend returns; guards a signed view). The actual negative
       clamp was the colorNode max(0) in fillMaterial, not readback —
       raw readback bits for a -0.5 fill were 0 before the fix. */
    for (let i = 0; i < arr.length; i++) arr[i] = half ? THREE.DataUtils.fromHalfFloat(buf[i] & 0xffff) : buf[i] / 255;
    return arr;
  }
  const TFS = {
    id: (x, y) => [x, y],
    flipV: (x, y, w, h) => [x, h - 1 - y],
    flipH: (x, y, w, h) => [w - 1 - x, y],
    flipBoth: (x, y, w, h) => [w - 1 - x, h - 1 - y]
  };
  function scoreAll(o, r, w, h) {
    const scores = {};
    for (const k of Object.keys(TFS)) {
      let s = 0;
      const f = TFS[k];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const m = f(x, y, w, h);
        const oi = (y * w + x) * 4, ri = (m[1] * w + m[0]) * 4;
        s += Math.abs(o[oi] - r[ri]) + Math.abs(o[oi + 1] - r[ri + 1]) + Math.abs(o[oi + 2] - r[ri + 2]);
      }
      scores[k] = s / (w * h * 3);
    }
    let best = 'id', bv = Infinity;
    for (const k of Object.keys(scores)) if (scores[k] < bv) { bv = scores[k]; best = k; }
    return { scores, best, bestL1: bv };
  }
  function mkRT(w, h) {
    return new THREE.RenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false });
  }
  /* Depth-write quad (plan M4.1 shape): colorNode mirrors the source depth,
     depthNode writes it into a real DepthTexture attachment via texel load. */
  function makeDepthTarget(srcRT, w, h) {
    const rt = new THREE.RenderTarget(w, h, {
      type: THREE.HalfFloatType, depthBuffer: true,
      depthTexture: new THREE.DepthTexture(w, h)
    });
    const v = varyingProperty('vec2', 'vTaaDepth' + (++uid));
    const mat = new THREE.NodeMaterial();
    mat.vertexNode = flipVert(v);
    mat.colorNode = Fn(() => {
      const s = T.texture(srcRT.texture, v);
      return vec4(s.r, float(0), float(0), float(1));
    })();
    mat.depthNode = Fn(() => {
      const t = v.mul(vec2(float(srcRT.width), float(srcRT.height)));
      /* texture().load() takes integer texel coords; 0.187 has no
         .toIvec2() method (plan snippet) — free ivec2() converts. */
      return T.texture(srcRT.texture).load(T.ivec2(t)).r;
    })();
    mat.depthTest = true;
    mat.depthWrite = true;
    mat.depthFunc = THREE.LessEqualDepth;
    mat.transparent = true;
    mat.blending = THREE.NoBlending;
    return { rt, mat, scene: quadSceneOf(mat) };
  }
  function beautyNodeFor(rt, mode, w = W, h = H) {
    if (mode === 'A') return T.rtt(T.texture(rt.texture), w, h, { type: THREE.HalfFloatType });
    const b = T.texture(rt.texture);
    b.isRTTNode = true;
    b.renderTarget = rt;
    return b;
  }
  function makeCopyRig(node, outW, outH, tag) {
    const outRT = mkRT(outW, outH);
    const mat = new THREE.NodeMaterial();
    mat.vertexNode = Fn(() => vec4(positionGeometry, 1))();
    mat.colorNode = Fn(() => {
      const c = node.toVar(tag + (++uid));
      return vec4(c.rgb, float(1));
    })();
    mat.depthTest = false;
    mat.depthWrite = false;
    mat.transparent = true;
    mat.blending = THREE.NoBlending;
    const scene = quadSceneOf(mat);
    return {
      node, outRT, mat, scene,
      async frame() {
        /* TRAANode.updateBeforeType === FRAME: updateBefore runs once per
           NodeFrame.frameId, and plain renderer.render() does NOT advance
           frameId (only the animation loop / compileAsync do). Without
           this tick every synchronous rig.frame() after the first would
           silently reuse the first resolve (measured: changing 3 current
           frames to 1 changed scores by exactly 0). Advance the node
           frame explicitly (pinned three 0.187.0 private, probe-only);
           fall back to compileAsync, whose precompile path also ticks. */
        if (renderer._nodes && renderer._nodes.nodeFrame) renderer._nodes.nodeFrame.update();
        else { try { await renderer.compileAsync(scene, ortho); } catch (e) { /* optional */ } }
        await renderInto(outRT, scene, ortho);
      },
      dispose() {
        try { node.dispose(); } catch (e) { /* optional */ }
        try { mat.dispose(); } catch (e) { /* optional */ }
        outRT.dispose();
      }
    };
  }
  const THETA = 0.12, CT = Math.cos(THETA), ST = Math.sin(THETA);
  function patternVec3(nx, ny) {
    const r = T.sin(nx.mul(6).add(ny.mul(4))).mul(0.26).add(T.sin(nx.mul(13).sub(ny.mul(7))).mul(0.10)).add(0.45);
    const g = T.sin(ny.mul(5).sub(nx.mul(8))).mul(0.26).add(T.sin(nx.mul(-11).add(ny.mul(9))).mul(0.10)).add(0.45);
    const b = T.sin(nx.mul(7).add(ny.mul(6)).add(1.5)).mul(0.28).add(T.sin(ny.mul(17)).mul(0.08)).add(0.42);
    return vec3(r, g, b);
  }
  function beautyColor(rotated) {
    return (v) => {
      const nx = v.x.mul(2).sub(1);
      const ny = float(1).sub(v.y.mul(2));
      let px = nx, py = ny;
      if (rotated) { px = nx.mul(CT).add(ny.mul(ST)); py = nx.mul(-ST).add(ny.mul(CT)); }
      return vec4(patternVec3(px, py), float(1));
    };
  }
  /* High-frequency variant for the velocity test: wavelength ~10px, so the
     3x3 variance-clipping box in TRAANode stays wide and a wrong history
     offset decorrelates instead of being clipped back to the current
     colour (the smooth pattern above made all four combos score like the
     zero-velocity control). */
  function patternHiVec3(nx, ny) {
    const r = T.sin(nx.mul(46).add(ny.mul(31))).mul(0.30).add(T.sin(nx.mul(71).sub(ny.mul(53))).mul(0.12)).add(0.45);
    const g = T.sin(ny.mul(39).sub(nx.mul(58))).mul(0.30).add(T.sin(nx.mul(-83).add(ny.mul(67))).mul(0.12)).add(0.45);
    const b = T.sin(nx.mul(52).add(ny.mul(44)).add(1.5)).mul(0.30).add(T.sin(ny.mul(97)).mul(0.10)).add(0.42);
    return vec3(r, g, b);
  }
  function beautyColorHi(rotated) {
    return (v) => {
      const nx = v.x.mul(2).sub(1);
      const ny = float(1).sub(v.y.mul(2));
      let px = nx, py = ny;
      if (rotated) { px = nx.mul(CT).add(ny.mul(ST)); py = nx.mul(-ST).add(ny.mul(CT)); }
      return vec4(patternHiVec3(px, py), float(1));
    };
  }
  /* Integer-texel displacement field for the velocity gate.
     Measured dead-ends with a smooth rotation field: correct combo
     stuck at 0.078 (hi-freq pattern, bilinear history sampling of a
     ~2.9px-period term) and 0.030 vs 0.038 wrong (mid-freq pattern,
     variance clipping rescues wrong combos to the local box edge).
     An integer-texel displacement lands historyUV exactly on texel
     centres, so a correct velocity reproduces the current frame
     exactly (no interpolation error), while any wrong sign/mirror
     offsets history by whole texels and decorrelates the hi-freq
     pattern beyond the 3x3 box. dx = round((nx+ny)*3), dy = round((nx-ny)*2)
     texels; the field is piecewise constant, so flipRow (field at
     mirrored ny) and flipY (negated dy) both change it. */
  function velTexelAt(nx, ny) {
    /* Cross-coupled so the four combos stay distinct: dx depends on ny
       (flipRow changes dx) and dy depends on nx (flipY != flipRow).
       A separable field dx(nx),dy(ny) made flipRow == flipY and
       (1,1) == (0,0) exactly (measured: both pairs tied at 0.00627). */
    return [
      T.floor(nx.add(ny).mul(3).add(0.5)),
      T.floor(nx.sub(ny).mul(2).add(0.5))
    ];
  }
  function beautyColorInt(rotated) {
    return (v) => {
      const nx = v.x.mul(2).sub(1);
      const ny = float(1).sub(v.y.mul(2));
      if (!rotated) return vec4(patternHiVec3(nx, ny), float(1));
      const [dx, dy] = velTexelAt(nx, ny);
      const px = nx.sub(dx.mul(2 / W));
      const py = ny.sub(dy.mul(2 / H));
      return vec4(patternHiVec3(px, py), float(1));
    };
  }
  function velIntColor(flipY, flipRow, scale = 1) {
    return (v) => {
      /* +1 texel compensation for TRAANode's closest-texel load bias:
         on flat depth the first 3x3 neighbour (-1,-1) wins the strict-<
         search in sampleCurrentDepth, so loaded = stored(col-1,row-1);
         storing f(c+1,r+1) makes the loaded value f(centre). */
      const nx = v.x.mul(2).sub(1).add(2 / W);
      const ny = float(1).sub(v.y.mul(2)).sub(2 / H);
      const ey = flipRow ? ny.negate() : ny;
      const [dx, dy] = velTexelAt(nx, ey);
      let vy = dy.mul(2 / H);
      if (flipY) vy = vy.negate();
      return vec4(dx.mul(2 / W).mul(scale), vy.mul(scale), float(0), float(1));
    };
  }
  /* ---------- 1. depth-write-quad ---------- */
  phase = 'depth-write-quad';
  say('phase depth-write-quad');
  const srcDepthRT = mkRT(W, H);
  await fillRT(srcDepthRT, (v) => {
    const d = T.sin(v.x.mul(9).add(v.y.mul(5))).mul(0.15).add(v.x.mul(0.2)).add(v.y.mul(0.05)).add(0.4);
    return vec4(d, d, d, float(1));
  });
  const srcArr = await readRT(srcDepthRT);
  const depth1 = makeDepthTarget(srcDepthRT, W, H);
  await renderInto(depth1.rt, depth1.scene, ortho);
  const colorArr = await readRT(depth1.rt);
  const colorScore = scoreAll(colorArr, srcArr, W, H);
  const backRT = mkRT(W, H);
  {
    const v = varyingProperty('vec2', 'vTaaBack' + (++uid));
    const mat = new THREE.NodeMaterial();
    mat.vertexNode = flipVert(v);
    mat.colorNode = Fn(() => {
      const d = T.texture(depth1.rt.depthTexture, v);
      return vec4(d.r, d.r, d.r, float(1));
    })();
    mat.depthTest = false;
    mat.depthWrite = false;
    mat.transparent = true;
    mat.blending = THREE.NoBlending;
    await renderInto(backRT, quadSceneOf(mat), ortho);
  }
  const backArr = await readRT(backRT);
  const depthScore = scoreAll(backArr, srcArr, W, H);
  /* The colour mirror writes only .r (the depth goes to the attachment), so
     score it on the R channel only — comparing RGB would charge the two
     unwritten channels against the grey source pattern. */
  const colorR = {};
  for (const k of Object.keys(TFS)) {
    let s = 0;
    const f = TFS[k];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const m = f(x, y, W, H);
      s += Math.abs(colorArr[(y * W + x) * 4] - srcArr[(m[1] * W + m[0]) * 4]);
    }
    colorR[k] = s / (W * H);
  }
  let colorBestTf = 'id', colorBestV = Infinity;
  for (const k of Object.keys(colorR)) if (colorR[k] < colorBestV) { colorBestV = colorR[k]; colorBestTf = k; }
  results.items.depthWriteQuad = {
    hasDepthTexture: !!(depth1.rt.depthTexture && depth1.rt.depthTexture.isDepthTexture === true),
    depthFunc: depth1.mat.depthFunc,
    colorIdL1: colorR.id,
    colorBest: colorBestTf,
    colorBestL1: colorBestV,
    colorScores: colorR,
    depthBest: depthScore.best,
    depthBestL1: depthScore.bestL1,
    depthScores: depthScore.scores
  };
  say('depth-write-quad colorRid=' + colorR.id.toFixed(6) + ' depthBest=' + depthScore.best + '/' + depthScore.bestL1.toFixed(5));

  /* ---------- shared synthetic buffers ---------- */
  phase = 'traa-minimal';
  say('phase traa-minimal');
  const srcFlatRT = mkRT(W, H);
  await fillRT(srcFlatRT, () => vec4(float(0.5), float(0.5), float(0.5), float(1)));
  const depthFlat = makeDepthTarget(srcFlatRT, W, H);
  await renderInto(depthFlat.rt, depthFlat.scene, ortho);
  const beautyRT = mkRT(W, H);
  const velZeroRT = mkRT(W, H);
  await fillRT(velZeroRT, () => vec4(float(0), float(0), float(0), float(1)));
  await fillRT(beautyRT, beautyColor(false));
  const currArr = await readRT(beautyRT);

  async function runMinimal(mode) {
    const bn = beautyNodeFor(beautyRT, mode);
    const node = new TRAANode(bn, T.texture(depthFlat.rt.depthTexture), T.texture(velZeroRT.texture), cam);
    const rig = makeCopyRig(node, W, H, 'taaMin');
    await rig.frame();
    await rig.frame();
    await rig.frame();
    const out = await readRT(node._resolveRenderTarget);
    const sc = scoreAll(out, currArr, W, H);
    return { rig, bn, score: sc };
  }
  const minA = await runMinimal('A');
  results.items.traaMinimalA = { best: minA.score.best, bestL1: minA.score.bestL1, idL1: minA.score.scores.id };
  say('traa-minimal A best=' + minA.score.best + '/' + minA.score.bestL1.toFixed(5));
  const minB = await runMinimal('B');
  results.items.traaMinimalB = { best: minB.score.best, bestL1: minB.score.bestL1, idL1: minB.score.scores.id };
  say('traa-minimal B best=' + minB.score.best + '/' + minB.score.bestL1.toFixed(5));

  /* ---------- 3. traa-jitter-manual (on the built B rig) ---------- */
  phase = 'traa-jitter-manual';
  say('phase traa-jitter-manual');
  {
    let preBuildError = 'no-throw';
    try {
      const pre = new TRAANode(beautyNodeFor(beautyRT, 'B'), T.texture(depthFlat.rt.depthTexture), T.texture(velZeroRT.texture), cam);
      try { pre.setViewOffset(W, H); } catch (e) { preBuildError = String((e && e.message) || e); }
      try { pre.dispose(); } catch (e) { /* optional */ }
    } catch (e) { preBuildError = 'ctor: ' + String((e && e.message) || e); }
    const node = minB.rig.node;
    const idx0 = node._jitterIndex;
    const p0 = Array.from(cam.projectionMatrix.elements);
    let duringErr = '';
    let diffDuring = 0, diffAfter = 0;
    try {
      node.setViewOffset(W, H);
      const p1 = Array.from(cam.projectionMatrix.elements);
      diffDuring = Math.max(...p0.map((v, i) => Math.abs(v - p1[i])));
      node.clearViewOffset();
    } catch (e) { duringErr = String((e && e.message) || e); }
    const idx1 = node._jitterIndex;
    const p2 = Array.from(cam.projectionMatrix.elements);
    diffAfter = Math.max(...p0.map((v, i) => Math.abs(v - p2[i])));
    try { node.setViewOffset(W, H); node.clearViewOffset(); } catch (e) { duringErr += '|' + String((e && e.message) || e); }
    const idx2 = node._jitterIndex;
    results.items.jitterManual = {
      preBuildError,
      idx0, idx1, idx2,
      diffDuring, diffAfter,
      duringErr,
      pass: !duringErr && diffDuring > 1e-6 && diffAfter < 1e-4 &&
        idx1 === (idx0 + 1) % 32 && idx2 === (idx0 + 2) % 32
    };
    say('jitter diffDuring=' + diffDuring + ' diffAfter=' + diffAfter + ' idx=' + idx0 + '->' + idx1 + '->' + idx2 + ' preBuild=' + preBuildError);
  }
  minA.rig.dispose();
  try { minA.bn.dispose && minA.bn.dispose(); } catch (e) { /* optional */ }
  minB.rig.dispose();
  try { minB.bn.dispose && minB.bn.dispose(); } catch (e) { /* optional */ }

  /* ---------- velocity constant-field diagnostic ----------
     Static beauty (identity hi pattern) + constant velocity (0.4,0)/(0,0.4)
     in NDC units. One frame: history is seeded with the exact beauty, so
     the resolve output is blend(current, beauty@historyUV). Scoring the
     output against the beauty shifted by candidate texel offsets reveals
     the sign/scale TRAANode applies to the loaded velocity. */
  phase = 'velocity-orientation';
  say('phase velocity-const-diag');
  {
    await fillRT(beautyRT, beautyColorHi(false));
    const idArr = await readRT(beautyRT);
    const velConstRT = mkRT(W, H);
    function shiftScore(out, ref, dx, dy) {
      let s = 0, n = 0;
      for (let y = 40; y < H - 40; y++) for (let x = 40; x < W - 40; x++) {
        const sx = x + dx, sy = y + dy;
        if (sx < 0 || sy < 0 || sx >= W || sy >= H) continue;
        const oi = (y * W + x) * 4, ri = (sy * W + sx) * 4;
        s += Math.abs(out[oi] - ref[ri]) + Math.abs(out[oi + 1] - ref[ri + 1]) + Math.abs(out[oi + 2] - ref[ri + 2]);
        n += 3;
      }
      return s / Math.max(1, n);
    }
    async function runConst(vx, vy) {
      /* Prime with ZERO velocity: seeds history colour = beauty and copies
         the flat depth, without applying the test velocity. (Measured:
         priming with the test velocity already distorts the seed -
         frame-1 history is accidentally "valid" against the identity
         previous matrices, so velocity shifts it immediately.) */
      await fillRT(velConstRT, () => vec4(float(0), float(0), float(0), float(1)));
      await fillRT(beautyRT, beautyColorHi(false));
      const bn = beautyNodeFor(beautyRT, 'B');
      const node = new TRAANode(bn, T.texture(depthFlat.rt.depthTexture), T.texture(velConstRT.texture), cam);
      const rig = makeCopyRig(node, W, H, 'taaConst');
      await rig.frame();
      await fillRT(velConstRT, () => vec4(T.float(vx), T.float(vy), float(0), float(1)));
      await rig.frame();
      const out = await readRT(node._resolveRenderTarget);
      rig.dispose();
      try { bn.dispose && bn.dispose(); } catch (e) { /* optional */ }
      return out;
    }
    const expX = Math.round(0.4 * 0.5 * W);   /* 32px if scale is vec2(0.5,-0.5) */
    const expY = Math.round(0.4 * 0.5 * H);   /* 18px */
    const outX = await runConst(0.4, 0);
    const outY = await runConst(0, 0.4);
    const candX = [0, expX, -expX, 2 * expX, -2 * expX];
    const candY = [0, expY, -expY, 2 * expY, -2 * expY];
    const diag = { expX, expY, xScores: {}, yScores: {}, xBest: 0, yBest: 0 };
    let bx = Infinity, by = Infinity;
    for (const dx of candX) { const s = shiftScore(outX, idArr, dx, 0); diag.xScores[dx] = s; if (s < bx) { bx = s; diag.xBest = dx; } }
    for (const dy of candY) { const s = shiftScore(outY, idArr, 0, dy); diag.yScores[dy] = s; if (s < by) { by = s; diag.yBest = dy; } }
    results.items.velocityConst = diag;
    /* NOTE: this constant-velocity shift scan is dominated by TRAANode's
       3x3 variance clipping (a 32px shift is clipped back toward the
       current neighbourhood), so xBest/yBest here are not meaningful.
       The translation diagnostic below supersedes it. */
  }

  /* ---------- velocity translation diagnostic ----------
     Constant integer-texel translation: curr(c,r) = prev(c-6, r+3)
     (pattern evaluated at nx-12/W, ny-6/H), stored velocity constant
     (12/W, 6/H) NDC. With exact texel-centre historyUV the resolve
     must reproduce curr exactly. Scoring the output against every
     integer shift of prev reveals the displacement TRAANode actually
     applied (sign/scale/offset), independent of any field shape. */
  phase = 'velocity-orientation';
  say('phase velocity-trans-diag');
  {
    const DX = 6, DY = 3;
    const shiftedColor = (v) => {
      const nx = v.x.mul(2).sub(1).sub(float(2 * DX / W));
      const ny = float(1).sub(v.y.mul(2)).sub(float(2 * DY / H));
      return vec4(patternHiVec3(nx, ny), float(1));
    };
    await fillRT(beautyRT, beautyColorHi(false));
    const prevArr = await readRT(beautyRT);
    const velTrRT = mkRT(W, H);
    /* Prime (frame 1) with zero velocity so history seeds clean prev;
       the translation velocity is only swapped in for frame 2. */
    await fillRT(velTrRT, () => vec4(float(0), float(0), float(0), float(1)));
    const bn = beautyNodeFor(beautyRT, 'B');
    const node = new TRAANode(bn, T.texture(depthFlat.rt.depthTexture), T.texture(velTrRT.texture), cam);
    const rig = makeCopyRig(node, W, H, 'taaTrans');
    await rig.frame();
    const hist1 = await readRT(node._historyRenderTarget);
    const res1 = await readRT(node._resolveRenderTarget);
    say('vel-trans hist1vsPrev=' + scoreAll(hist1, prevArr, W, H).best + '/' + scoreAll(hist1, prevArr, W, H).bestL1.toFixed(5) +
      ' res1vsPrev=' + scoreAll(res1, prevArr, W, H).best + '/' + scoreAll(res1, prevArr, W, H).bestL1.toFixed(5));
    await fillRT(velTrRT, () => vec4(float(2 * DX / W), float(2 * DY / H), float(0), float(1)));
    await fillRT(beautyRT, shiftedColor);
    const currArr = await readRT(beautyRT);
    await rig.frame();
    const out = await readRT(node._resolveRenderTarget);
    const hist2 = await readRT(node._historyRenderTarget);
    say('vel-trans hist2vsCurr=' + scoreAll(hist2, currArr, W, H).best + '/' + scoreAll(hist2, currArr, W, H).bestL1.toFixed(5) +
      ' hist2vsOut=' + scoreAll(hist2, out, W, H).best + '/' + scoreAll(hist2, out, W, H).bestL1.toFixed(5));
    const vsCurr = scoreAll(out, currArr, W, H);
    const scan = {};
    let bestShift = null, bestV = Infinity;
    for (let dy = -9; dy <= 9; dy += 3) for (let dx = -12; dx <= 12; dx += 3) {
      let s = 0, n = 0;
      for (let y = 15; y < H - 15; y++) for (let x = 15; x < W - 15; x++) {
        const sx = x + dx, sy = y + dy;
        if (sx < 0 || sy < 0 || sx >= W || sy >= H) continue;
        const oi = (y * W + x) * 4, ri = (sy * W + sx) * 4;
        s += Math.abs(out[oi] - prevArr[ri]) + Math.abs(out[oi + 1] - prevArr[ri + 1]) + Math.abs(out[oi + 2] - prevArr[ri + 2]);
        n += 3;
      }
      const v = s / Math.max(1, n);
      scan[dx + ',' + dy] = +v.toFixed(4);
      if (v < bestV) { bestV = v; bestShift = [dx, dy]; }
    }
    results.items.velocityTrans = {
      DX, DY, vsCurrBest: vsCurr.best, vsCurrL1: vsCurr.bestL1,
      bestShift, bestShiftL1: bestV, expectedShift: [-DX, DY], scan
    };
    say('vel-trans vsCurr=' + vsCurr.best + '/' + vsCurr.bestL1.toFixed(5) +
      ' bestShift=' + JSON.stringify(bestShift) + '/' + bestV.toFixed(5) + ' expected=' + JSON.stringify([-DX, DY]));
    say('vel-trans expectedShiftScore=' + scan['-6,3']);
    rig.dispose();
    try { bn.dispose && bn.dispose(); } catch (e) { /* optional */ }
    velTrRT.dispose();
  }

  /* ---------- 5. velocity-orientation ---------- */
  phase = 'velocity-orientation';
  say('phase velocity-orientation');
  const chosenMode = results.items.traaMinimalB.bestL1 < 0.01 ? 'B'
    : (results.items.traaMinimalA.bestL1 < 0.01 ? 'A' : 'B');
  results.items.beautyMode = chosenMode;
  {
    /* Reference for scoring: the ROTATED (current-frame) pattern. currArr
       above is the identity (previous-frame) pattern the minimal test used. */
    await fillRT(beautyRT, beautyColorInt(true));
    const rotArr = await readRT(beautyRT);
    const combos = [];
    const velRT = mkRT(W, H);
    /* velocity fill sanity: readback must contain the analytic field */
    await fillRT(velRT, velIntColor(0, 0));
    const velDiagArr = await readRT(velRT);
    let velMax = 0;
    for (let i = 0; i < velDiagArr.length; i += 4) {
      velMax = Math.max(velMax, Math.abs(velDiagArr[i]), Math.abs(velDiagArr[i + 1]));
    }
    const velCenter = (Math.floor(H / 2) * W + Math.floor(W / 4)) * 4;
    const sampleAt = (arr, row, col) => {
      const i = (row * W + col) * 4;
      return [+arr[i].toFixed(4), +arr[i + 1].toFixed(4)];
    };
    /* Gradient calibration: fill (v.x, v.y) and read back a grid, so the
       fill->readback texel mapping is measured, not assumed. */
    const gradRT = mkRT(W, H);
    await fillRT(gradRT, (v) => vec4(v.x, v.y, float(0), float(1)));
    const gradArr = await readRT(gradRT);
    gradRT.dispose();
    results.items.velocityDiag = {
      maxAbs: velMax,
      sampleQuarter: [velDiagArr[velCenter], velDiagArr[velCenter + 1]],
      gradGrid: {
        '9,16': sampleAt(gradArr, 9, 16), '9,144': sampleAt(gradArr, 9, 144),
        '45,40': sampleAt(gradArr, 45, 40), '45,120': sampleAt(gradArr, 45, 120),
        '81,16': sampleAt(gradArr, 81, 16), '81,144': sampleAt(gradArr, 81, 144)
      },
      velGrid: {
        '9,16': sampleAt(velDiagArr, 9, 16), '9,144': sampleAt(velDiagArr, 9, 144),
        '45,40': sampleAt(velDiagArr, 45, 40), '45,120': sampleAt(velDiagArr, 45, 120),
        '81,16': sampleAt(velDiagArr, 81, 16), '81,144': sampleAt(velDiagArr, 81, 144)
      }
    };
    say('velDiag ' + JSON.stringify(results.items.velocityDiag));
    /* Raw-readback forensics for the negative-value mystery: constant
       (-0.5,-0.25,0.5,1) fill + raw bits at a negative-velocity texel. */
    {
      const negRT = mkRT(W, H);
      const negMat = fillMaterial(() => vec4(float(-0.5), float(-0.25), float(0.5), float(1)));
      const negScene = quadSceneOf(negMat);
      await renderInto(negRT, negScene, ortho);
      try {
        const info = await renderer.debug.getShaderAsync(negScene, ortho, negScene.children[0]);
        const frag = (info && info.fragmentShader) || '';
        const maxLines = frag.split('\n').filter((l) => l.includes('max(')).slice(0, 8);
        say('negShader maxLines=' + JSON.stringify(maxLines));
        say('negShader tail=' + frag.split('\n').slice(-12).join(' | ').slice(0, 900));
      } catch (e) { say('negShader err ' + String((e && e.message) || e)); }
      const rawBuf = await renderer.readRenderTargetPixelsAsync(negRT, 16, 9, 1, 1);
      const velBuf = await renderer.readRenderTargetPixelsAsync(velRT, 16, 9, 1, 1);
      const conv = (b) => [b[0], b[1], b[2], b[3]].map((x) => THREE.DataUtils.fromHalfFloat(x & 0xffff));
      results.items.negConst = {
        bufType: rawBuf.constructor.name, velBufType: velBuf.constructor.name,
        negRaw: Array.from(rawBuf.slice(0, 4)), negConv: conv(rawBuf),
        velAt16_9Raw: Array.from(velBuf.slice(0, 4)), velAt16_9Conv: conv(velBuf),
        velRTColorSpace: velRT.texture.colorSpace, negRTColorSpace: negRT.texture.colorSpace
      };
      say('negConst ' + JSON.stringify(results.items.negConst));
      negRT.dispose();
      gradRT.dispose();
    }
    async function runCombo(flipY, flipRow, useZero, velScale = 1) {
      /* Prime frame (prev pattern) runs with ZERO velocity so the seeded
         history is exactly prev (measured: with the test velocity already
         present, frame 1 history passes the accidental-validity check
         above and the seed comes out pre-warped). The test velocity is
         swapped in only for the single measurement frame. */
      await fillRT(velRT, () => vec4(float(0), float(0), float(0), float(1)));
      await fillRT(beautyRT, beautyColorInt(false));
      const prevArr = await readRT(beautyRT);
      const bn = beautyNodeFor(beautyRT, chosenMode);
      const node = new TRAANode(bn, T.texture(depthFlat.rt.depthTexture), T.texture(velRT.texture), cam);
      const rig = makeCopyRig(node, W, H, 'taaVel');
      await rig.frame();
      if (!useZero) await fillRT(velRT, velIntColor(flipY, flipRow, velScale));
      await fillRT(beautyRT, beautyColorInt(true));
      /* Exactly ONE current frame: TRAANode copies resolve->history every
         frame, so re-applying the same velocity on frames 2..3 would
         warp the (already rotated) history again and drift by 2-3x the
         displacement — every combo then scores like the zero control. */
      await rig.frame();
      const out = await readRT(node._resolveRenderTarget);
      const sc = scoreAll(out, rotArr, W, H);
      const prevL1 = scoreAll(prevArr, rotArr, W, H).bestL1;
      rig.dispose();
      try { bn.dispose && bn.dispose(); } catch (e) { /* optional */ }
      return { flipY, flipRow, zero: !!useZero, velScale, best: sc.best, bestL1: sc.bestL1, idL1: sc.scores.id, prevL1 };
    }
    combos.push(await runCombo(0, 0, false));
    combos.push(await runCombo(0, 1, false));
    combos.push(await runCombo(1, 0, false));
    combos.push(await runCombo(1, 1, false));
    const control = await runCombo(0, 0, true);
    /* Scale scan diagnostic: if TRAANode's velocity convention differed
       from cur-minus-prev NDC by a factor, the best scale would not be 1. */
    const scaleScan = [];
    for (const s of [0.5, 1.5, 2]) {
      const r = await runCombo(0, 0, false, s);
      scaleScan.push(r);
      say('velscale ' + s + ' best=' + r.best + '/' + r.bestL1.toFixed(5));
    }
    results.items.velocityOrientation = { combos, control, scaleScan, mode: chosenMode, prevVsCurrL1: combos[0].prevL1 };
    for (const c of combos) say('vel flipY=' + c.flipY + ' flipRow=' + c.flipRow + ' best=' + c.best + '/' + c.bestL1.toFixed(5));
    say('vel control(zero) best=' + control.best + '/' + control.bestL1.toFixed(5));
  }

  /* ---------- 4. taau-output-size ---------- */
  phase = 'taau-output-size';
  say('phase taau-output-size');
  {
    const iW = 80, iH = 45;
    const beautyHalfRT = mkRT(iW, iH);
    const velHalfRT = mkRT(iW, iH);
    const srcFlatHalfRT = mkRT(iW, iH);
    await fillRT(beautyHalfRT, beautyColor(false));
    await fillRT(velHalfRT, () => vec4(float(0), float(0), float(0), float(1)));
    await fillRT(srcFlatHalfRT, () => vec4(float(0.5), float(0.5), float(0.5), float(1)));
    const depthHalf = makeDepthTarget(srcFlatHalfRT, iW, iH);
    await renderInto(depthHalf.rt, depthHalf.scene, ortho);
    const bn = beautyNodeFor(beautyHalfRT, 'A', iW, iH);
    const node = new TAAUNode(bn, T.texture(depthHalf.rt.depthTexture), T.texture(velHalfRT.texture), cam);
    const rig = makeCopyRig(node, W, H, 'taaU');
    await rig.frame();
    await rig.frame();
    const db = renderer.getDrawingBufferSize(new THREE.Vector2());
    results.items.taauOutputSize = {
      outW: node._resolveRenderTarget.width,
      outH: node._resolveRenderTarget.height,
      histW: node._historyRenderTarget.width,
      histH: node._historyRenderTarget.height,
      drawW: db.x, drawH: db.y
    };
    say('taau out=' + results.items.taauOutputSize.outW + 'x' + results.items.taauOutputSize.outH +
      ' draw=' + db.x + 'x' + db.y);
    rig.dispose();
    try { bn.dispose && bn.dispose(); } catch (e) { /* optional */ }
  }

  /* ---------- 6. ssgi-gather ---------- */
  phase = 'ssgi-gather';
  say('phase ssgi-gather');
  {
    await fillRT(beautyRT, beautyColor(true));
    const normalRT = mkRT(W, H);
    await fillRT(normalRT, () => vec4(float(0), float(0), float(1), float(1)));
    const node = new SSGINode(T.texture(beautyRT.texture), T.texture(depthFlat.rt.depthTexture), T.texture(normalRT.texture), cam);
    node.resolutionScale = 0.5;
    const rig = makeCopyRig(node, W, H, 'ssgi');
    await rig.frame();
    await rig.frame();
    const out = await readRT(rig.outRT);
    let finite = true, sum = 0;
    for (let i = 0; i < out.length; i++) {
      if (!Number.isFinite(out[i])) finite = false;
      sum += out[i];
    }
    results.items.ssgiGather = {
      finite,
      mean: sum / out.length,
      ssgiSize: [node._ssgiRenderTarget.width, node._ssgiRenderTarget.height]
    };
    say('ssgi finite=' + finite + ' mean=' + (sum / out.length).toFixed(5) +
      ' ssgiRT=' + results.items.ssgiGather.ssgiSize.join('x'));
    rig.dispose();
  }
  phase = 'done';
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

/* ---- M5.6 detail probe (?detail=1): synthetic splats with KNOWN centres
   through the REAL splatNodes beauty vertex (viewMode 5 encodes vWorld as
   rgb = world*0.04 + 0.5). The oracle un-projects each sampled RT pixel
   (centre / +24px right / +24px up) onto the splat-centre view plane with
   plain three math, so a mirrored, offset or zero vWorld shows up as a
   large component error. tests/visual/detail.mjs asserts on __detail. ---- */
async function runDetailProbe(renderer) {
  const { createSplatNodes } = await import('../src/render/splat/splatNodes.js');
  const { createSplatBuffers, fillSplatBuffers } = await import('../src/render/splat/splatBuffers.js');
  const { createSplatGeometry, createSplatMaterial } = await import('../src/render/splat/splatMaterial.js');
  const { createSplatUniforms } = await import('../src/render/splat/splatUniforms.js');
  const W = 320, H = 240;
  const results = { items: {}, errors: [] };
  window.__detail = results;
  const say = (s) => console.log('[detail-probe] ' + s);
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  renderer.autoClear = false;

  const cam = new THREE.PerspectiveCamera(50, W / H, 0.1, 100);
  cam.position.set(7, 3.5, 9);
  cam.lookAt(0, 0.5, 0);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();
  const fwd = cam.getWorldDirection(new THREE.Vector3()).normalize();
  const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
  const upv = new THREE.Vector3().crossVectors(right, fwd).normalize();
  const T0 = new THREE.Vector3(0, 0.5, 0);
  const grid = [
    { a: -1.9, b: -1.1, c: 0.5, tx: -0.3, ty: 0.2 },
    { a: 1.7, b: -0.7, c: -0.4, tx: 0.4, ty: -0.1 },
    { a: -0.6, b: 1.8, c: -0.8, tx: 0.1, ty: 0.5 },
    { a: 1.4, b: 1.5, c: 0.8, tx: -0.5, ty: -0.3 }
  ];
  const N = grid.length;
  const centers = grid.map((g) => T0.clone()
    .addScaledVector(right, g.a).addScaledVector(upv, g.b).addScaledVector(fwd, g.c));
  const cloud = {
    count: N,
    pos: new Float32Array(N * 3), nor: new Float32Array(N * 3), col: new Float32Array(N * 3),
    alp: new Float32Array(N), rad: new Float32Array(N), ani: new Float32Array(N),
    pha: new Float32Array(N), ao: new Float32Array(N), ori: new Float32Array(N), mat: new Float32Array(N)
  };
  centers.forEach((c, i) => {
    cloud.pos.set([c.x, c.y, c.z], i * 3);
    const n = new THREE.Vector3().copy(fwd).negate()
      .addScaledVector(right, grid[i].tx).addScaledVector(upv, grid[i].ty).normalize();
    cloud.nor.set([n.x, n.y, n.z], i * 3);
    cloud.col.set([0.5, 0.4, 0.3], i * 3);
    cloud.alp[i] = 1; cloud.rad[i] = 1.1; cloud.ani[i] = 0; cloud.pha[i] = 0;
    cloud.ao[i] = 1; cloud.ori[i] = 0.7; cloud.mat[i] = 0;
  });

  const u = createSplatUniforms();
  u.uViewMode.value = 5;      /* encoded-vWorld debug view */
  u.uAnimate.value = 0;
  u.uDetail.value = 1;
  u.uMatDetail.array[0] = 1;
  u.uJit.value.set(0, 0);

  const buffers = createSplatBuffers(N);
  fillSplatBuffers(buffers, cloud);
  const orderAttr = new THREE.StorageBufferAttribute(new Uint32Array([0, 1, 2, 3]), 1);
  const orderRead = storage(orderAttr, 'uint', N).toReadOnly();
  const nodes = createSplatNodes({ buffers, orderRead, u });
  const mat = createSplatMaterial(nodes);
  mat.blending = THREE.NoBlending;
  mat.depthTest = false;
  mat.depthWrite = false;
  mat.transparent = false;
  const mesh = new THREE.Mesh(createSplatGeometry(N), mat);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);

  const rt = new THREE.RenderTarget(W, H, { type: THREE.HalfFloatType, depthBuffer: false });
  renderer.setRenderTarget(rt);
  renderer.setClearColor(new THREE.Color(0.5, 0.5, 0.5), 1);
  renderer.clear();
  renderer.render(scene, cam);
  renderer.clear();
  renderer.render(scene, cam);
  try {
    const info = await renderer.debug.getShaderAsync(scene, cam, mesh);
    const vs = (info && info.vertexShader) || '';
    const lines = vs.split('\n').filter((l) => /detail|vSplatWorld/.test(l));
    say('wgsl=' + JSON.stringify(lines.slice(0, 24)));
    results.wgslLines = lines.slice(0, 24);
  } catch (e) { say('wgsl err ' + String((e && e.message) || e)); }
  const buf = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H);
  const dec = new Float32Array(W * H * 3);
  for (let p = 0; p < W * H; p++) {
    for (let k = 0; k < 3; k++) dec[p * 3 + k] = THREE.DataUtils.fromHalfFloat(buf[p * 4 + k] & 0xffff);
  }
  /* readRenderTargetPixelsAsync returns rows top-first (row 0 = NDC y=+1):
     measured by the TFS scores below — sample takes "y from bottom" (the
     project()/unproject convention) and flips to the readback row. */
  const sample = (px, pyBottom) => {
    const row = H - 1 - Math.round(pyBottom);
    const i = (row * W + Math.round(px)) * 3;
    return [(dec[i] - 0.5) / 0.04, (dec[i + 1] - 0.5) / 0.04, (dec[i + 2] - 0.5) / 0.04];
  };
  /* Oracle: un-project a RT pixel (x right, y from bottom) and intersect
     the ray with the plane through `centre` facing the camera (the
     dView.z=0 plane the shader reconstructs). */
  const oracle = (px, pyBottom, centre) => {
    const v = new THREE.Vector3(px / W * 2 - 1, pyBottom / H * 2 - 1, 0.5).unproject(cam);
    const dir = v.sub(cam.position).normalize();
    const t = centre.clone().sub(cam.position).dot(fwd) / dir.dot(fwd);
    return cam.position.clone().addScaledVector(dir, t);
  };
  const errOf = (got, exp) => Math.max(Math.abs(got[0] - exp.x), Math.abs(got[1] - exp.y), Math.abs(got[2] - exp.z));
  const TFS = {
    id: (x, y) => [x, y],
    flipY: (x, y) => [x, H - 1 - y],
    flipX: (x, y) => [W - 1 - x, y],
    flipBoth: (x, y) => [W - 1 - x, H - 1 - y]
  };
  const modeScores = {};
  for (const k of Object.keys(TFS)) {
    let s = 0;
    centers.forEach((c) => {
      const ndc = c.clone().project(cam);
      const [px, py] = TFS[k]((ndc.x + 1) / 2 * W, (ndc.y + 1) / 2 * H);
      s += errOf(sample(px, py), c);
    });
    modeScores[k] = s / N;
  }
  const perSplat = centers.map((c, i) => {
    const ndc = c.clone().project(cam);
    const cx = (ndc.x + 1) / 2 * W, cy = (ndc.y + 1) / 2 * H;
    const at = (dx, dy) => {
      const got = sample(cx + dx, cy + dy);
      const exp = oracle(cx + dx, cy + dy, c);
      return { got: got.map((v) => +v.toFixed(4)), exp: [exp.x, exp.y, exp.z].map((v) => +v.toFixed(4)), err: +errOf(got, exp).toFixed(4) };
    };
    return {
      center: [c.x, c.y, c.z].map((v) => +v.toFixed(4)),
      px: [+cx.toFixed(1), +cy.toFixed(1)],
      atCentre: at(0, 0), atRight24: at(16, 0), atUp24: at(0, 16)
    };
  });
  results.items = {
    modeScores, perSplat,
    centerErrMax: Math.max(...perSplat.map((s) => s.atCentre.err)),
    rightErrMax: Math.max(...perSplat.map((s) => s.atRight24.err)),
    upErrMax: Math.max(...perSplat.map((s) => s.atUp24.err)),
    decodedCentres: perSplat.map((s) => s.atCentre.got)
  };
  say('modeScores=' + JSON.stringify(modeScores));
  perSplat.forEach((s, i) => say('splat' + i + ' cErr=' + s.atCentre.err + ' r16Err=' + s.atRight24.err + ' u16Err=' + s.atUp24.err));
  rt.dispose();
}

/* M4.0 TAA probe: runs after the bisection cases on the same renderer when
   ?taa=1 (tests/visual/taa-probe.mjs). Default path below is unchanged. */
/* M5.6 detail probe: ?detail=1 (tests/visual/detail.mjs detail-world-pos). */
if (new URLSearchParams(location.search).get('detail') === '1') {
  try {
    await runDetailProbe(renderer);
  } catch (e) {
    window.__detail = { fatal: String((e && e.message) || e), items: {}, errors: [String((e && e.message) || e)] };
    log('DETAIL-FATAL ' + String((e && e.message) || e));
  }
}

if (new URLSearchParams(location.search).get('taa') === '1') {
  try {
    await runTaaProbe(renderer);
  } catch (e) {
    window.__taa = { fatal: String((e && e.message) || e), items: {}, errors: [] };
    log('TAA-FATAL ' + String((e && e.message) || e));
  }
}

document.body.setAttribute('data-state', 'ready');
log('done');
