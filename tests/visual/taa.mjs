/* taa.mjs — M4.1 gate: velocity pass + TRAA/TAAU motion-frame temporal AA.
   One main page load (150k, capture pins gbuf/fog/bloom) drives every state
   in page context; synchronous multi-frame draws tick NodeFrame explicitly
   (TRAANode.updateBefore is FRAME-typed and plain renderer.render() does
   not advance frameId — see dev/min.js probe notes). A second load checks
   the WebGL2 default (TAA off). Exit 1 if any assertion fails.
   Usage: node tests/visual/taa.mjs [--realm erdtree] [--count 150000] */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const realm = arg('realm', 'erdtree');
const count = arg('count', '150000');

const { server, base } = await startServer();
const browser = await launch();
let failed = 0;
const check = (name, cond, detail) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`);
  if (!cond) failed = 1;
};
const VALIDATION_RE = /validation error|uncaptured|webgpu.*error|internal error/i;
const badLogs = (logs) => logs.filter((l) =>
  (l.includes('[pageerror]') || l.includes('[error]')) && VALIDATION_RE.test(l) ||
  l.includes('[pageerror]'));

/* Minimal PNG decoder (8-bit RGB/RGBA non-interlaced) over a Buffer —
   same unfilter as capture.mjs, for the scale-pin element screenshot. */
function decodePNG(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) throw new Error('not a PNG');
  let w = 0, h = 0, ctype = 0, bdepth = 0, interlace = 0;
  const idat = [];
  let cp = 8;
  while (cp < buf.length) {
    const len = buf.readUInt32BE(cp);
    const type = buf.toString('ascii', cp + 4, cp + 8);
    const data = buf.subarray(cp + 8, cp + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      bdepth = data[8]; ctype = data[9]; interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    cp += 12 + len;
  }
  if (bdepth !== 8 || interlace !== 0 || (ctype !== 2 && ctype !== 6)) {
    throw new Error(`unsupported PNG bdepth=${bdepth} interlace=${interlace} ctype=${ctype}`);
  }
  const ch = ctype === 2 ? 3 : 4;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  const out = Buffer.alloc(w * h * ch);
  let p = 0;
  for (let y = 0; y < h; y++) {
    const f = raw[p++];
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? out[(y * w + (x - ch) / ch | 0) * ch + (x % ch)] : 0;
      const b = y > 0 ? out[((y - 1) * w + x / ch | 0) * ch + (x % ch)] : 0;
      const c = x >= ch && y > 0 ? out[((y - 1) * w + (x - ch) / ch | 0) * ch + (x % ch)] : 0;
      const v = raw[p++];
      let r;
      if (f === 0) r = v;
      else if (f === 1) r = (v + a) & 255;
      else if (f === 2) r = (v + b) & 255;
      else if (f === 3) r = (v + ((a + b) >> 1)) & 255;
      else if (f === 4) {
        const pp = a + b - c;
        const pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
        r = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      } else throw new Error('bad PNG filter ' + f);
      out[y * stride + x] = r;
    }
  }
  return { w, h, ch, rgba: out };
}

const HALF = `
function halfToFloat(h) {
  const s = (h & 0x8000) >> 15, e = (h & 0x7C00) >> 10, f = h & 0x03FF;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 0x1F) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}`;

/* Page-side driver setup. Installs window.__tt with helpers + part1().
   Parts 2/3 are separate evaluates calling window.__tt.partN(). */
const setupDrive = ([HALF_SRC]) => {
  const R = window.__R;
  const cam = window.__cam;
  const halfToFloat = new Function(HALF_SRC + '; return halfToFloat;')();
  const BANDS_N = 45;
  const pos0 = cam.position.toArray();
  const tgt0 = (cam.target || []).slice();
  const tick = () => { try { if (R.three._nodes && R.three._nodes.nodeFrame) R.three._nodes.nodeFrame.update(); } catch (e) { /* optional */ } };
  const draw = async (t) => { tick(); await R.draw(cam, t, R.w / R.h); };
  const readArr = async (rt) => {
    const buf = await R.three.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height);
    /* Every RT read here (final/composite/acc/vel/depth/out) is
       HalfFloatType, like fog.mjs's reads. */
    const arr = new Float32Array(rt.width * rt.height * 4);
    for (let i = 0; i < arr.length; i++) arr[i] = halfToFloat(buf[i] & 0xffff);
    return { arr, w: rt.width, h: rt.height };
  };
  const stats = (cap) => {
    const { arr, w, h } = cap;
    let sr = 0, sg = 0, sb = 0;
    const bands = new Array(BANDS_N).fill(0), bandN = new Array(BANDS_N).fill(0);
    for (let i = 0, p = 0; p < w * h; p++, i += 4) {
      const r = arr[i], g = arr[i + 1], b = arr[i + 2];
      sr += r; sg += g; sb += b;
      const band = Math.min(BANDS_N - 1, Math.floor(p / w * BANDS_N / h));
      bands[band] += 0.299 * r + 0.587 * g + 0.114 * b; bandN[band]++;
    }
    const n = w * h;
    return {
      mean: [sr / n, sg / n, sb / n],
      bands: bands.map((s, i) => (bandN[i] ? s / bandN[i] : 0)),
      lum: (0.299 * sr + 0.587 * sg + 0.114 * sb) / n
    };
  };
  const captureFinal = async () => {
    const cap = await readArr(R.pipe.targets.final);
    return { ...cap, ...stats(cap) };
  };
  const l1 = (a, b) => {
    if (!a || !b || a.w !== b.w || a.h !== b.h) return 999;
    let s = 0;
    const n = a.w * a.h;
    for (let i = 0; i < n * 4; i += 4) s += Math.abs(a.arr[i] - b.arr[i]) + Math.abs(a.arr[i + 1] - b.arr[i + 1]) + Math.abs(a.arr[i + 2] - b.arr[i + 2]);
    return s / (n * 3);
  };
  const restoreCam = () => {
    cam.position.set(pos0[0], pos0[1], pos0[2]);
    cam.lookAt(tgt0[0], tgt0[1], tgt0[2]);
    cam.target = tgt0.slice();
    cam.updateMatrixWorld();
  };
  const moveCam = (rightAmt, upAmt, yawAmt, pitchAmt) => {
    const e = cam.matrixWorld.elements;
    const right = [e[0], e[1], e[2]], up = [e[4], e[5], e[6]];
    const d = [right[0] * rightAmt + up[0] * upAmt, right[1] * rightAmt + up[1] * upAmt, right[2] * rightAmt + up[2] * upAmt];
    cam.position.x += d[0]; cam.position.y += d[1]; cam.position.z += d[2];
    const ty = (yawAmt || 0), tp = (pitchAmt || 0);
    cam.target = [
      cam.target[0] + d[0] + right[0] * ty + up[0] * tp,
      cam.target[1] + d[1] + right[1] * ty + up[1] * tp,
      cam.target[2] + d[2] + right[2] * ty + up[2] * tp
    ];
    cam.lookAt(cam.target[0], cam.target[1], cam.target[2]);
    cam.updateMatrixWorld();
  };
  const setVelFlips = (fy, fr) => {
    const u = R._velocity && R._velocity.u;
    if (u) { u.uFlipY.value = fy; u.uFlipRow.value = fr; }
  };
  /* Shared diagnostic camera move (right, up, target-yaw, target-pitch in
     metres): diagonal translation plus a small rotation, so velocity has
     both components and varies across rows/columns (flipY and flipRow
     each change the field). */
  const MOVE = [0.55, 0.40, 0.55, 0.35];
  const lumAt = (cap, x, y) => {
    const i = (y * cap.w + x) * 4;
    return 0.299 * cap.arr[i] + 0.587 * cap.arr[i + 1] + 0.114 * cap.arr[i + 2];
  };
  const edgeMaskOf = (ref) => {
    const mask = new Uint8Array(ref.w * ref.h);
    let n = 0;
    for (let y = 0; y < ref.h - 1; y++) for (let x = 0; x < ref.w - 1; x++) {
      const l = lumAt(ref, x, y);
      const g = Math.abs(l - lumAt(ref, x + 1, y)) + Math.abs(l - lumAt(ref, x, y + 1));
      if (g > 0.12) { mask[y * ref.w + x] = 1; n++; }
    }
    return { mask, n };
  };
  const edgeL1 = (cap, ref, mask, n) => {
    if (!n) return 999;
    let s = 0;
    for (let p = 0; p < ref.w * ref.h; p++) {
      if (!mask[p]) continue;
      const i = p * 4;
      s += Math.abs(cap.arr[i] - ref.arr[i]) + Math.abs(cap.arr[i + 1] - ref.arr[i + 1]) + Math.abs(cap.arr[i + 2] - ref.arr[i + 2]);
    }
    return s / (n * 3);
  };

  window.__tt = {
    R, cam, readArr, stats, captureFinal, l1, restoreCam, moveCam, setVelFlips, draw, tick,
    async part1() {
      const out = {};
      R.opts.fog = 0; R.opts.bloomMip = 0; R.opts.bloomThreshold = 0.5;
      R.opts.gbuffer = 1; R.opts.viewMode = 0; R.opts.pixelArt = 0;
      R.opts.animate = 1;
      /* taa-off-identical: single sample vs first (warmup, zero-velocity) TAA frame */
      restoreCam();
      R.opts.taa = 0; R.opts.taaMode = null; R.accumReset();
      await draw(0.5);
      const offCap = await captureFinal();
      out.offMean = offCap.mean;
      R.opts.taa = 1; R.opts.taaMode = 'traa'; R.accumReset();
      await draw(0.5);
      const onCap = await captureFinal();
      out.taaModeFirst = R._taaMode;
      out.l1OffOn = l1(offCap, onCap);
      /* single-sample reference at the moved camera */
      restoreCam(); moveCam(...MOVE);
      R.opts.taa = 0; R.accumReset();
      await draw(0.5 + 1 / 30);
      const refSingle = await captureFinal();
      out.refSingleMean = refSingle.mean;
      /* camera-motion-no-ghost: warm at cam0, then the same move with TAA on */
      restoreCam();
      R.opts.taa = 1; setVelFlips(0, 0); R.accumReset();
      await draw(1.0);
      moveCam(...MOVE);
      await draw(1.0 + 1 / 30);
      const motionCap = await captureFinal();
      out.l1MotionSingle = l1(motionCap, refSingle);
      out.l1MotionPrev = l1(motionCap, offCap);
      out.l1SinglePrev = l1(refSingle, offCap);
      window.__tt._refSingle = refSingle;
      window.__tt._offCap = offCap;
      /* Orientation reference: single sample at the pose reached by the
         same 5 sub-steps the combos use (axes rotate between sub-steps,
         so the cumulative pose differs from one big MOVE). */
      restoreCam();
      R.opts.taa = 0;
      for (let k = 0; k < 5; k++) moveCam(MOVE[0] / 5, MOVE[1] / 5, MOVE[2] / 5, MOVE[3] / 5);
      R.accumReset();
      await draw(3.0 + 5 / 30);
      window.__tt._refCombo = await captureFinal();
      restoreCam();
      return out;
    },
    async part2() {
      const out = {};
      /* traa-static-converges: same camera, same time, jitter only */
      restoreCam();
      R.opts.taa = 1; R.opts.taaMode = 'traa'; R.opts.viewMode = 0; R.opts.animate = 1;
      setVelFlips(0, 0); R.accumReset();
      let prev = null, firstL1 = null;
      for (let i = 0; i < 8; i++) {
        await draw(2.0);
        const cap = await captureFinal();
        if (prev && firstL1 === null) firstL1 = l1(prev, cap);
        prev = cap;
      }
      out.firstL1 = firstL1;
      const cap8 = prev;
      await draw(2.0);
      const cap9 = await captureFinal();
      out.l1LastTwo = l1(cap8, cap9);
      /* velocity-orientation: 4 flip combos, moved frame vs single reference */
      const combos = [];
      const refCombo = window.__tt._refCombo;
      const { mask: eMask, n: eN } = edgeMaskOf(refCombo);
      out.edgeN = eN;
      for (const [fy, fr] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
        restoreCam();
        setVelFlips(fy, fr); R.accumReset();
        await draw(3.0);
        /* 5 sub-steps of the same total move: a wrong velocity warps the
           history a little every frame and the drift compounds, while the
           correct one reprojects cleanly each step. */
        for (let k = 1; k <= 5; k++) {
          moveCam(MOVE[0] / 5, MOVE[1] / 5, MOVE[2] / 5, MOVE[3] / 5);
          await draw(3.0 + k / 30);
        }
        const cap = await captureFinal();
        combos.push({
          flipY: fy, flipRow: fr,
          l1Single: l1(cap, refCombo),
          l1Edge: edgeL1(cap, refCombo, eMask, eN),
          l1Prev: l1(cap, window.__tt._offCap)
        });
      }
      setVelFlips(0, 0);
      out.combos = combos;
      /* velocity-weight-channel + depth-texture-valid on a fresh motion frame */
      restoreCam(); R.accumReset();
      await draw(4.0);
      moveCam(0.20, 0.15, 0.20, 0.12);
      await draw(4.0 + 1 / 30);
      const vel = R._velocity;
      const acc = await readArr(vel.targets.acc);
      const velArr = await readArr(vel.targets.vel);
      let accZ = 0, accA = 0, velValid = 0, velBad = 0;
      for (let i = 0; i < acc.arr.length; i += 4) {
        if (acc.arr[i + 2] > 0.02) accZ++;
        if (acc.arr[i + 3] > 0.02) accA++;
      }
      for (let i = 0; i < velArr.arr.length; i += 4) {
        if (velArr.arr[i + 2] > 0.5) velValid++;
        if (!Number.isFinite(velArr.arr[i]) || !Number.isFinite(velArr.arr[i + 1])) velBad++;
      }
      out.weight = { accZ, accA, velValid, velBad, w: acc.w, h: acc.h };
      const taa = R._taa;
      const gbCap = await readArr(R._gbuffer.targets.depth);
      const depCap = await readArr(taa.targets.depth);
      let dSum = 0;
      for (let y = 0; y < gbCap.h; y++) {
        const ty = Math.min(depCap.h - 1, Math.floor((y + 0.5) * depCap.h / gbCap.h));
        for (let x = 0; x < gbCap.w; x++) {
          const tx = Math.min(depCap.w - 1, Math.floor((x + 0.5) * depCap.w / gbCap.w));
          dSum += Math.abs(gbCap.arr[(y * gbCap.w + x) * 4] - depCap.arr[(ty * depCap.w + tx) * 4]);
        }
      }
      out.depth = {
        hasDepthTexture: !!(taa.targets.depth.depthTexture && taa.targets.depth.depthTexture.isDepthTexture),
        depthFunc: taa.depthMat ? taa.depthMat.depthFunc : null,
        mirrorL1: dSum / (gbCap.w * gbCap.h),
        gbW: gbCap.w, gbH: gbCap.h, depW: depCap.w, depH: depCap.h
      };
      restoreCam();
      return out;
    },
    async part3() {
      const out = {};
      R.opts.viewMode = 4; R.opts.animate = 1;
      restoreCam();
      R.opts.taa = 0; R.accumReset();
      await draw(5.0);
      const coverOff = await captureFinal();
      const modeOff = R._taaMode;
      R.opts.taa = 1; R.accumReset();
      await draw(5.0);
      const coverOn = await captureFinal();
      out.cover = {
        modeOff, modeOn: R._taaMode,
        maxBandDiff: Math.max(...coverOff.bands.map((b, i) => Math.abs(b - coverOn.bands[i]))),
        meanOff: coverOff.mean, meanOn: coverOn.mean,
        l1: l1(coverOff, coverOn)
      };
      R.opts.viewMode = 0;
      /* TAAU at scale 0.6: output size, node resolve size, differs-from-bilinear */
      R.setRenderScale(0.6);
      R.opts.taa = 1; R.opts.taaMode = 'taau';
      restoreCam(); R.accumReset();
      for (let i = 0; i < 6; i++) await draw(6.0);
      const taa = R._taa;
      const db = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; return this; } };
      try { R.three.getDrawingBufferSize(db); } catch (e) { db.x = R.canvas.width; db.y = R.canvas.height; }
      const outCap = await readArr(taa.targets.out);
      const compCap = await readArr(R.pipe.targets.composite);
      /* M4.2: taa-out is canvas-sized, composite is internal-sized — bilinear
         upsample the composite before comparing (the assertion's intent). */
      const bilinearTo = (src, W, H) => {
        const arr = new Float32Array(W * H * 4);
        for (let y = 0; y < H; y++) {
          const sy = Math.min(src.h - 1, Math.max(0, (y + 0.5) * src.h / H - 0.5));
          const y0 = Math.floor(sy), y1 = Math.min(src.h - 1, y0 + 1), fy = sy - y0;
          for (let x = 0; x < W; x++) {
            const sx = Math.min(src.w - 1, Math.max(0, (x + 0.5) * src.w / W - 0.5));
            const x0 = Math.floor(sx), x1 = Math.min(src.w - 1, x0 + 1), fx = sx - x0;
            const i00 = (y0 * src.w + x0) * 4, i10 = (y0 * src.w + x1) * 4;
            const i01 = (y1 * src.w + x0) * 4, i11 = (y1 * src.w + x1) * 4;
            const o = (y * W + x) * 4;
            for (let cc = 0; cc < 4; cc++) {
              arr[o + cc] = (src.arr[i00 + cc] * (1 - fx) + src.arr[i10 + cc] * fx) * (1 - fy) +
                (src.arr[i01 + cc] * (1 - fx) + src.arr[i11 + cc] * fx) * fy;
            }
          }
        }
        return { arr, w: W, h: H };
      };
      const compUp = bilinearTo(compCap, outCap.w, outCap.h);
      const finCap = await captureFinal();
      out.taau = {
        mode: R._taaMode,
        outW: taa.targets.out.width, outH: taa.targets.out.height,
        canvasW: R.canvas.width, canvasH: R.canvas.height,
        drawW: db.x, drawH: db.y,
        nodeW: taa.node && taa.node._resolveRenderTarget ? taa.node._resolveRenderTarget.width : null,
        nodeH: taa.node && taa.node._resolveRenderTarget ? taa.node._resolveRenderTarget.height : null,
        outMean: stats(outCap).mean,
        finalMean: finCap.mean,
        l1OutComposite: l1(outCap, compUp)
      };
      return out;
    },
    async part4() {
      R.setRenderScale(1);
      R.opts.taaMode = null;
      R.accumReset();
      return { restoredScale: R.renderScale, canvasW: R.canvas.width, canvasH: R.canvas.height };
    }
  };
  return window.__tt.part1();
};

const webglDrive = () => {
  const R = window.__R;
  const cam = window.__cam;
  return (async () => {
    R.opts.animate = 1;
    R.opts.taa = undefined;
    const tick = () => { try { if (R.three._nodes && R.three._nodes.nodeFrame) R.three._nodes.nodeFrame.update(); } catch (e) { /* optional */ } };
    tick(); await R.draw(cam, 0, R.w / R.h);
    tick(); await R.draw(cam, 1 / 30, R.w / R.h);
    return { taaNull: R._taa === null, mode: R._taaMode, backend: R.diagnose().backend, count: R.count };
  })();
};

let mainLogs = [];
try {
  /* ---- main page (150k, capture pins) ---- */
  const url = `${base}/dev/pipe.html?realm=${realm}&shot=hero&seed=aster&count=${count}&freeze=1&gbuf=1&fog=1&bloomMip=1`;
  const { page, logs } = await openPage(browser, url, { width: 1600, height: 900 });
  mainLogs = logs;
  try {
    await waitReady(page, 240000);
    const bootErr = await page.evaluate(() => window.__pipe && window.__pipe.error);
    if (bootErr) throw new Error('pipe boot failed: ' + bootErr);
    const bootMean = await page.evaluate(() => window.__pipe.finalMean);
    let recMean = null;
    try {
      const t = JSON.parse(fs.readFileSync('baselines/visual/thresholds.json', 'utf8'));
      recMean = (t.shots && t.shots[`${realm}-hero`]) ? t.shots[`${realm}-hero`].finalMean : null;
    } catch (e) { /* handled below */ }
    const staticDelta = recMean ? Math.max(...bootMean.map((v, i) => Math.abs(v - recMean[i]))) : 999;
    check('static-path-unchanged', !!recMean && staticDelta <= 0.0005,
      `boot=${JSON.stringify(bootMean)} rec=${JSON.stringify(recMean)} delta=${staticDelta.toFixed(5)} (lim 0.0005)`);

    const p1 = await page.evaluate(setupDrive, [HALF]);
    console.log('part1', JSON.stringify(p1));
    check('taa-off-identical', p1.l1OffOn < 0.001, `l1=${p1.l1OffOn.toFixed(6)} (lim 0.001) mode=${p1.taaModeFirst}`);
    check('camera-motion-no-ghost', p1.l1MotionSingle < p1.l1MotionPrev && p1.l1MotionSingle < p1.l1SinglePrev,
      `motion->single=${p1.l1MotionSingle.toFixed(5)} motion->prev=${p1.l1MotionPrev.toFixed(5)} single->prev=${p1.l1SinglePrev.toFixed(5)}`);

    const p2 = await page.evaluate(() => window.__tt.part2());
    console.log('part2', JSON.stringify(p2));
    check('traa-static-converges', p2.l1LastTwo < 0.002,
      `lastTwo=${p2.l1LastTwo.toFixed(6)} (lim 0.002) first=${p2.firstL1 !== null ? p2.firstL1.toFixed(6) : '?'}`);
    const combos = p2.combos || [];
    /* ao6/fog12 recalibration (2026-12-11): q3 GTAO 12->6 + fog 20->12 brightens
       the static frame, so every combo's absolute l1Single dropped and the old
       fixed ORI_THRESH=0.0044 (ao12 calibration) now admits the runner-up too
       (correct (0,0)=0.00338, second=0.00415). Orientation is a relative claim,
       so assert it relatively and delete the fixed admission threshold: the
       correct (flipY=0,flipRow=0) combo must be the argmin on BOTH l1Single
       and l1Edge (controls must lose on both metrics), beat the l1Single
       runner-up by a clear gap (>0.0002; observed 0.00077), and stay under a
       loose anti-vacuum ceiling (0.01, ~3x observed) so a degenerate field
       cannot pass by being smallest-by-accident. */
    const ORI_SANITY_CEILING = 0.01;
    const bySingle = combos.slice().sort((a, b) => a.l1Single - b.l1Single);
    const byEdge = combos.slice().sort((a, b) => a.l1Edge - b.l1Edge);
    const correct = combos.find((c) => c.flipY === 0 && c.flipRow === 0);
    const isCorrect = (c) => !!c && c.flipY === 0 && c.flipRow === 0;
    const gapSingle = (combos.length === 4 && correct && bySingle[1])
      ? bySingle[1].l1Single - correct.l1Single : 0;
    const gapEdge = (combos.length === 4 && correct && byEdge[1])
      ? byEdge[1].l1Edge - correct.l1Edge : 0;
    check('velocity-orientation',
      combos.length === 4 && isCorrect(bySingle[0]) && isCorrect(byEdge[0]) &&
      gapSingle > 0.0002 && gapEdge > 0 && correct.l1Single < ORI_SANITY_CEILING,
      combos.map((c) => `(flipY=${c.flipY},flipRow=${c.flipRow})=${c.l1Single.toFixed(5)}/edge${c.l1Edge.toFixed(5)}`).join(' ') +
      ` gapSingle=${gapSingle.toFixed(5)} gapEdge=${gapEdge.toFixed(5)} sanityCeiling=${ORI_SANITY_CEILING}` +
      ` edgeBest=(flipY=${byEdge[0] ? byEdge[0].flipY : '?'},flipRow=${byEdge[0] ? byEdge[0].flipRow : '?'}) edgeN=${p2.edgeN}`);
    const wt = p2.weight;
    check('velocity-weight-channel',
      wt.accZ > wt.w * wt.h * 0.05 && wt.accA < wt.accZ * 0.02 &&
      Math.abs(wt.velValid - wt.accZ) <= wt.w * wt.h * 0.01 && wt.velBad === 0,
      `accZ=${wt.accZ} accA=${wt.accA} velValid=${wt.velValid} bad=${wt.velBad} of ${wt.w * wt.h}`);
    const dp = p2.depth;
    check('depth-texture-valid', dp.hasDepthTexture === true && dp.depthFunc === 3 && dp.mirrorL1 < 0.02,
      `depthTex=${dp.hasDepthTexture} depthFunc=${dp.depthFunc} (LessEqual=3) mirrorL1=${dp.mirrorL1.toFixed(5)} gb=${dp.gbW}x${dp.gbH} dep=${dp.depW}x${dp.depH}`);

    const p3 = await page.evaluate(() => window.__tt.part3());
    console.log('part3', JSON.stringify(p3));
    check('cover-ignores-taa', p3.cover.maxBandDiff < 1e-6 && p3.cover.l1 < 1e-6 && p3.cover.modeOn === null,
      `maxBandDiff=${p3.cover.maxBandDiff.toExponential(2)} l1=${p3.cover.l1.toExponential(2)} modeOn=${p3.cover.modeOn}`);
    const tu = p3.taau;
    check('taau-output-size', tu.outW === tu.drawW && tu.outH === tu.drawH && tu.nodeW === tu.drawW && tu.nodeH === tu.drawH && tu.mode === 'taau',
      `out=${tu.outW}x${tu.outH} node=${tu.nodeW}x${tu.nodeH} draw=${tu.drawW}x${tu.drawH} canvas=${tu.canvasW}x${tu.canvasH} mode=${tu.mode}`);
    check('taau-differs-from-bilinear', tu.l1OutComposite > 0.0002 && tu.l1OutComposite < 0.05,
      `l1(taaOut,composite-bilinear)=${tu.l1OutComposite.toFixed(6)}`);

    /* scale-pin: canvas element screenshot vs finalRT mean at scale 0.6 */
    const shot = await page.locator('#c').screenshot();
    const img = decodePNG(shot);
    let sr = 0, sg = 0, sb = 0;
    const npx = img.w * img.h;
    for (let i = 0; i < npx * img.ch; i += img.ch) {
      sr += img.rgba[i] / 255; sg += img.rgba[i + 1] / 255; sb += img.rgba[i + 2] / 255;
    }
    const shotMean = [sr / npx, sg / npx, sb / npx];
    const pinDelta = Math.max(...shotMean.map((v, i) => Math.abs(v - tu.finalMean[i])));
    check('scale-pin', pinDelta <= 0.02,
      `canvas=${img.w}x${img.h} mean=${shotMean.map((v) => v.toFixed(4))} finalMean=${tu.finalMean.map((v) => v.toFixed(4))} delta=${pinDelta.toFixed(5)}`);

    await page.evaluate(() => window.__tt.part4());
  } finally {
    await page.context().close();
  }
  check('no-pageerrors-main', badLogs(mainLogs).length === 0,
    badLogs(mainLogs).slice(0, 3).join(' | ') || 'clean');

  /* ---- WebGL2 default: TAA stays off, boot/draws do not hang ---- */
  const wUrl = `${base}/dev/pipe.html?realm=${realm}&shot=hero&seed=aster&count=50000&freeze=1&backend=webgl`;
  const w = await openPage(browser, wUrl, { width: 1600, height: 900 });
  try {
    await waitReady(w.page, 240000);
    const wErr = await w.page.evaluate(() => window.__pipe && window.__pipe.error);
    if (wErr) throw new Error('webgl pipe boot failed: ' + wErr);
    const wr = await w.page.evaluate(webglDrive);
    console.log('webgl', JSON.stringify(wr));
    check('webgl-taa-off', wr.taaNull === true && wr.mode === null && wr.backend === 'webgl2',
      `taaNull=${wr.taaNull} mode=${wr.mode} backend=${wr.backend} count=${wr.count}`);
  } finally {
    await w.page.context().close();
  }

  /* ---- ?vel=1 export: velocity PNG data URL produced on the pipe page ---- */
  let velLogs = [];
  try {
    const vUrl = `${base}/dev/pipe.html?realm=${realm}&shot=hero&seed=aster&count=20000&freeze=1&vel=1`;
    const v = await openPage(browser, vUrl, { width: 1600, height: 900 });
    velLogs = v.logs;
    try {
      await waitReady(v.page, 240000);
      const vr = await v.page.evaluate(() => ({
        png: !!(window.__pipe && typeof window.__pipe.velocityPNG === 'string' && window.__pipe.velocityPNG.startsWith('data:image/png')),
        pngLen: window.__pipe && window.__pipe.velocityPNG ? window.__pipe.velocityPNG.length : 0,
        size: window.__pipe ? window.__pipe.velocitySize : null,
        err: window.__pipe ? (window.__pipe.velocityError || null) : 'no __pipe'
      }));
      console.log('vel-export', JSON.stringify(vr));
      check('vel-export', vr.png === true && vr.pngLen > 1000,
        `png=${vr.png} len=${vr.pngLen} size=${JSON.stringify(vr.size)} err=${vr.err}`);
    } finally {
      await v.page.context().close();
    }
  } catch (e) {
    check('vel-export', false, String((e && e.message) || e));
  }
  check('no-pageerrors', [...badLogs(mainLogs), ...badLogs(w.logs), ...badLogs(velLogs)].length === 0,
    [...badLogs(mainLogs), ...badLogs(w.logs), ...badLogs(velLogs)].slice(0, 3).join(' | ') || 'clean');
} finally {
  await browser.close();
  await server.close();
}

console.log(failed ? 'TAA-FAIL' : 'TAA-OK');
process.exit(failed ? 1 : 0);
