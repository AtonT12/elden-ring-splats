/* final.js — AA + grain + vignette + pixel-art quantisation.
   Port of js/render.js FS_FINAL, including the pixel-art path (pa/px/dith):
   8x8 Bayer ordered dither followed by a nearest-colour snap to the realm's
   16-colour palette. Debug views (viewMode > 0) pass the buffer through
   untouched, exactly like the legacy shader. Operates on the composite (LDR)
   buffer; output alpha is 1.

   M4.3 spatial AA fallback (motion frames with TAA off): the caller may pass
   an aaNode (already a vec4 colour) to finalColorNode, which then replaces
   the legacy 4-tap edge AA entirely. FXAA runs inline on the LDR composite
   (gamma already applied there, as FXAANode requires); SMAA runs as its own
   pass (createSmaaPass: internal 3 RTs + a copy quad, because SMAANode is
   FRAME-typed and only runs updateBefore inside a rendered material graph)
   and its result is fed back in as a texture sample. aaNode == null keeps
   the legacy tap behaviour exactly (aaMode 'tap' / opts.aa === 1). The
   pipeline selects null when TAA is on, so TAA frames never pay for (or get
   double-filtered by) FXAA/SMAA. viewMode > 0 and pixel-art bypass every AA
   mode: the whole display chain is skipped/passed through as before. */
import {
  Fn, If, vec2, vec3, vec4, float, uniform, uniformArray,
  dot, floor, fract, clamp, mix, max, texture, positionGeometry
} from 'three/tsl';
import {
  Vector2, RenderTarget, NodeMaterial, Scene, Mesh, BufferGeometry,
  BufferAttribute, OrthographicCamera, HalfFloatType, NoBlending
} from 'three/webgpu';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';

export function createFinalUniforms() {
  return {
    uAA: uniform(1),
    /* M4.3 mode record: 0 = tap (legacy 4-tap), 1 = fxaa, 2 = smaa. The
       pipeline picks the actual node graph (fxaa inline / smaa texture);
       this uniform mirrors opts.aaMode so the effective mode is readable
       from the uniforms alone. */
    uAAMode: uniform(0),
    uGrain: uniform(1),
    uVignette: uniform(0.11),
    uPixelArt: uniform(0),
    uDither: uniform(0),
    uViewModeF: uniform(0),
    uRes: uniform(new Vector2(1600, 900)),
    /* 16-colour realm palette as a flat float array (vec3 uniformArray reads
       back as zero on the SwiftShader WebGPU backend — see splatNodes uMatA). */
    uPal: uniformArray(new Float32Array(48), 'float')
  };
}

export function setFinalUniforms(u, opts) {
  /* Legacy aa (=0/1) stays the master on/off switch: 0 disables every AA
     mode, 1 enables whichever aaMode the pipeline selected. */
  u.uAA.value = opts.aa === undefined ? 1 : opts.aa;
  u.uAAMode.value = opts.aaMode === 'fxaa' ? 1 : opts.aaMode === 'smaa' ? 2 : 0;
  u.uGrain.value = opts.grain === undefined ? 1 : opts.grain;
  u.uVignette.value = opts.vignette === undefined ? 0.11 : opts.vignette;
  u.uPixelArt.value = opts.pixelArt ? 1 : 0;
  u.uDither.value = opts.dither || 0;
  u.uViewModeF.value = opts.viewMode || 0;
  u.uRes.value.set(opts.w, opts.h);
  if (opts.palette) {
    const p = opts.palette;
    for (let i = 0; i < 48; i++) u.uPal.array[i] = p[i] || 0;
  }
}

function hash21(p) {
  const q = fract(p.mul(vec2(123.34, 456.21))).toVar('finHq');
  q.addAssign(dot(q, q.add(45.32)));
  return fract(q.x.mul(q.y));
}

/* legacy bayer2/4/8 chain, verbatim */
function bayer2(a) {
  const f = floor(a).toVar('finB2');
  return fract(f.x.mul(0.5).add(f.y.mul(f.y).mul(0.75)));
}
function bayer4(a) {
  return bayer2(a.mul(0.5)).mul(0.25).add(bayer2(a));
}
function bayer8(a) {
  return bayer4(a.mul(0.5)).mul(0.25).add(bayer2(a));
}

/* aaNode (optional, M4.3): a vec4 colour node that replaces the 4-tap
   below wholesale — fxaa(texture(ldrTex, uv)) inline, or a texture sample
   of the SMAA copy RT. null keeps the legacy tap graph bit-identical.
   Callers pass null whenever AA must be skipped at the graph level (TAA
   on, pixel-art, viewMode > 0, aa off); the runtime Ifs here also gate it
   on uAA/flat so a stale graph can never AA a debug/pixel-art frame. */
export function finalColorNode(u, ldrTex, uv, aaNode = null) {
  return Fn(() => {
    let c = texture(ldrTex, uv).rgb.toVar('finC');
    const tx = vec2(1.0, 1.0).div(u.uRes).toVar('finTx');
    /* debug views bypass the whole display chain (legacy early return) */
    If(u.uViewModeF.lessThan(0.5), () => {
      const flat = u.uPixelArt.lessThan(0.5);
      /* spatial AA: aaNode (fxaa/smaa) when selected, else legacy 4-tap */
      If(flat.and(u.uAA.greaterThan(0.5)), () => {
        if (aaNode) {
          c.assign(aaNode.rgb.toVar('finAa'));
        } else {
          const n0 = texture(ldrTex, uv.add(vec2(tx.x, 0.0))).rgb.toVar('finN0');
          const n1 = texture(ldrTex, uv.sub(vec2(tx.x, 0.0))).rgb.toVar('finN1');
          const n2 = texture(ldrTex, uv.add(vec2(0.0, tx.y))).rgb.toVar('finN2');
          const n3 = texture(ldrTex, uv.sub(vec2(0.0, tx.y))).rgb.toVar('finN3');
          const lumW = vec3(0.299, 0.587, 0.114);
          const lc = dot(c, lumW).toVar('finLc');
          const e0 = max(dot(n0, lumW).sub(lc).abs(), dot(n1, lumW).sub(lc).abs()).toVar('finE0');
          const e1 = max(dot(n2, lumW).sub(lc).abs(), dot(n3, lumW).sub(lc).abs()).toVar('finE1');
          const edge = max(e0, e1).toVar('finEdge');
          c.assign(mix(c, n0.add(n1).add(n2).add(n3).add(c).mul(0.2), clamp(edge.mul(2.3), 0.0, 0.22)));
        }
      });
      /* animated grain (uv*res stands in for gl_FragCoord) */
      If(flat.and(u.uGrain.greaterThan(0.0)), () => {
        const g = hash21(uv.mul(u.uRes).add(vec2(7.31, 3.17))).sub(0.5).toVar('finG');
        c.addAssign(g.mul(u.uGrain).mul(0.035));
      });
      /* vignette */
      const v = uv.sub(0.5).mul(vec2(1.02, 1.1)).toVar('finV');
      c.assign(c.mul(float(1).sub(u.uVignette.mul(dot(v, v)))));
      /* pixel art: ordered dither, then snap to the nearest palette entry */
      If(u.uPixelArt.greaterThan(0.5), () => {
        const b = bayer8(uv.mul(u.uRes)).sub(0.5).toVar('finBayer');
        const d = c.add(b.mul(u.uDither).mul(0.075)).toVar('finDithered');
        const best = float(1e9).toVar('finPalBest');
        const q = c.toVar('finPalQ');
        for (let i = 0; i < 16; i++) {
          const p = vec3(u.uPal.element(i * 3), u.uPal.element(i * 3 + 1), u.uPal.element(i * 3 + 2));
          const dd = p.sub(d);
          const w = dd.mul(vec3(0.92, 1.0, 0.74));
          const dist = dot(w, w).toVar('finPalDist' + i);
          If(dist.lessThan(best), () => {
            best.assign(dist);
            q.assign(p);
          });
        }
        c.assign(q);
      });
    });
    return vec4(c, 1.0);
  })();
}

/* Build the aaNode for finalColorNode from a mode string. 'fxaa' samples the
   source through FXAANode inline: fxaa(texture(tex, uv)) — the texture node's
   uvNode is the caller's (flipped) uv, so FXAA's neighbourhood offsets follow
   the same screen orientation as the tap branch, and its FRAME updateBefore
   (texel-size read) runs because the node sits in the final material graph.
   FXAA needs LDR/sRGB input; the composite (and the TAA resolve feeding the
   same final quad) is already gamma-encoded, which satisfies it. 'smaa'
   samples the SMAA copy RT produced by createSmaaPass; that sample is all
   final needs, the copy pass owns SMAANode's FRAME lifecycle. Anything else
   (incl. 'tap') returns null -> legacy 4-tap. */
export function createAaNode(mode, tex, uv, smaaTex) {
  if (mode === 'fxaa') return fxaa(texture(tex, uv));
  if (mode === 'smaa' && smaaTex) return texture(smaaTex, uv);
  return null;
}

function fullscreenTriangleUv(flipY) {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  g.setAttribute('uv', new BufferAttribute(
    flipY ? new Float32Array([0, 1, 2, 1, 0, -1]) : new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  return g;
}

/* M4.3 SMAA pass: SMAANode keeps 3 internal RTs (edges/weights/blend) and
   renders them from updateBefore, which is FRAME-typed — it only runs when
   the node is referenced by a material that actually renders (the same trap
   as GTAO/Bloom/TAA). So, like those passes, SMAA gets an explicit copy quad
   whose colour node references the SMAANode (whose setup() returns its
   getTextureNode() blend result); the copy lands in our own RT and final
   samples that RT with its usual flipped uv, exactly like it samples the
   composite in tap mode. Orientation pins (same as bloom/taa copies):
     - input: texture(tex) with NO uvNode, so SMAA's internal passes fall
       back to uv() from QuadMesh (v=0 at screen top = row 0 of the RT,
       i.e. the image top) and sample the source screen-correctly;
     - copy: flipped-uv geometry, so sampling the blend RT (row 0 = top)
       writes our RT row 0 = top. The aa.mjs smaa-copy-orientation gate
       asserts the result matches the tap orientation (not mirrored).
   SMAANode.updateBefore sizes its internal RTs from the drawing buffer;
   when the pipeline RT is smaller (renderScale < 1) the copy quad simply
   resamples the full-range blend result into the pipeline-sized RT. */
export function createSmaaPass(renderer) {
  const ortho = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const copyGeo = fullscreenTriangleUv(true); // flipped uv: see header note
  const outRT = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });

  const copyScene = new Scene();
  let copyMesh = null;
  let copyMat = null;
  let node = null;
  let refTex = null;
  let copyUid = 0;

  function build(tex) {
    if (node) { try { node.dispose(); } catch (e) { /* optional */ } node = null; }
    if (copyMat) { copyMat.dispose(); copyMat = null; }
    node = smaa(texture(tex));
    copyMat = new NodeMaterial();
    copyMat.vertexNode = Fn(() => vec4(positionGeometry, 1))();
    /* Referencing the node itself is what makes its FRAME updateBefore run
       (same trap as GTAO/Bloom/TAA); setup() yields getTextureNode(). */
    copyMat.colorNode = Fn(() => {
      const c = node.toVar('smaaCopy' + (++copyUid));
      return vec4(c.rgb, float(1));
    })();
    copyMat.depthTest = false;
    copyMat.depthWrite = false;
    copyMat.transparent = true;
    copyMat.blending = NoBlending;
    if (copyMesh) { copyMesh.material = copyMat; }
    else {
      copyMesh = new Mesh(copyGeo, copyMat);
      copyMesh.frustumCulled = false;
      copyScene.add(copyMesh);
    }
  }

  return {
    renderer,
    targets: { out: outRT },
    get node() { return node; },
    /* Resolve the SMAA result for `tex` into the copy RT (sized w x h by the
       caller, normally the final source size). Returns the RT. */
    render(tex, w, h) {
      if (!tex) return null;
      if (tex !== refTex) { refTex = tex; build(tex); }
      const ow = Math.max(1, w | 0), oh = Math.max(1, h | 0);
      if (outRT.width !== ow || outRT.height !== oh) outRT.setSize(ow, oh);
      renderer.setRenderTarget(outRT);
      renderer.clear();
      renderer.render(copyScene, ortho);
      return outRT;
    },
    dispose() {
      if (node) { try { node.dispose(); } catch (e) { /* optional */ } node = null; }
      if (copyMat) copyMat.dispose();
      outRT.dispose();
      copyGeo.dispose();
    }
  };
}
