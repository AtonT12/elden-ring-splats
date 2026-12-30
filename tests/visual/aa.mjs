/* aa.mjs — M4.3 gate: spatial AA fallback (tap | fxaa | smaa) for motion
   frames with TAA off. One WebGPU page load drives every state in page
   context (synchronous draws tick NodeFrame explicitly, like taa.mjs —
   FXAA/SMAA updateBefore are FRAME-typed); a second WebGL2 load checks the
   spatial modes do not hang there (fallback-to-tap is acceptable, see
   webgl-aa check). Exit 1 if any assertion fails.
   Usage: node tests/visual/aa.mjs [--realm erdtree] [--count 50000] */
import zlib from 'node:zlib';
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const realm = arg('realm', 'erdtree');
const count = arg('count', '50000');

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

/* Minimal PNG decoder (8-bit RGB/RGBA non-interlaced) for the WebGL canvas
   screenshot: SwiftShader WebGL half-float RT readback returns all zeros
   even in tap mode (pre-existing, verified against the tap baseline), so
   the presented canvas is the only reliable pixel evidence there. */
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
  if (e === 0x1F) return f ? NaN : (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}`;

/* Page-side driver: returns only small metrics (means / L1s / modes). */
const driveMain = (HALF_SRC) => {
  const R = window.__R;
  const cam = window.__cam;
  const halfToFloat = new Function(HALF_SRC + '; return halfToFloat;')();
  const tick = () => { try { if (R.three._nodes && R.three._nodes.nodeFrame) R.three._nodes.nodeFrame.update(); } catch (e) { /* optional */ } };
  const draw = async (t) => { tick(); await R.draw(cam, t, R.w / R.h); };
  const readFinal = async () => {
    const rt = R.pipe.targets.final;
    const buf = await R.three.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height);
    const arr = new Float32Array(rt.width * rt.height * 4);
    for (let i = 0; i < arr.length; i++) arr[i] = halfToFloat(buf[i] & 0xffff);
    return { arr, w: rt.width, h: rt.height };
  };
  const lumAt = (cap, x, y) => {
    const i = (y * cap.w + x) * 4;
    return 0.299 * cap.arr[i] + 0.587 * cap.arr[i + 1] + 0.114 * cap.arr[i + 2];
  };
  const stats = (cap) => {
    let sr = 0, sg = 0, sb = 0, bad = 0, grad = 0, gn = 0;
    for (let i = 0; i < cap.arr.length; i += 4) {
      const r = cap.arr[i], g = cap.arr[i + 1], b = cap.arr[i + 2], a = cap.arr[i + 3];
      if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(a)) bad++;
      sr += r; sg += g; sb += b;
    }
    for (let y = 0; y < cap.h - 1; y++) for (let x = 0; x < cap.w - 1; x++) {
      const l = lumAt(cap, x, y);
      grad += Math.abs(l - lumAt(cap, x + 1, y)) + Math.abs(l - lumAt(cap, x, y + 1));
      gn += 2;
    }
    const n = cap.w * cap.h;
    return {
      mean: [sr / n, sg / n, sb / n],
      lum: (0.299 * sr + 0.587 * sg + 0.114 * sb) / n,
      bad, grad: gn ? grad / gn : 0
    };
  };
  const l1 = (a, b) => {
    if (!a || !b || a.w !== b.w || a.h !== b.h) return 999;
    let s = 0;
    const n = a.w * a.h;
    for (let i = 0; i < n * 4; i += 4) s += Math.abs(a.arr[i] - b.arr[i]) + Math.abs(a.arr[i + 1] - b.arr[i + 1]) + Math.abs(a.arr[i + 2] - b.arr[i + 2]);
    return s / (n * 3);
  };
  /* a compared vertically flipped against b (mirror detector) */
  const l1FlipY = (a, b) => {
    if (!a || !b || a.w !== b.w || a.h !== b.h) return 999;
    let s = 0;
    const n = a.w * a.h;
    for (let y = 0; y < a.h; y++) {
      const sy = a.h - 1 - y;
      for (let x = 0; x < a.w; x++) {
        const ia = (sy * a.w + x) * 4, ib = (y * b.w + x) * 4;
        s += Math.abs(a.arr[ia] - b.arr[ib]) + Math.abs(a.arr[ia + 1] - b.arr[ib + 1]) + Math.abs(a.arr[ia + 2] - b.arr[ib + 2]);
      }
    }
    return s / (n * 3);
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
  /* Mean neighbour luminance gradient restricted to the reference edge
     mask: the aliasing-sensitive metric (FXAA blends along edges, tap
     blends isotropically toward the smooth reference, so edge-L1 against
     the supersampled reference favours tap by construction). */
  const edgeGradOf = (cap, mask, n) => {
    if (!n) return 999;
    let s = 0;
    for (let y = 0; y < cap.h - 1; y++) for (let x = 0; x < cap.w - 1; x++) {
      if (!mask[y * cap.w + x]) continue;
      const l = lumAt(cap, x, y);
      s += Math.abs(l - lumAt(cap, x + 1, y)) + Math.abs(l - lumAt(cap, x, y + 1));
    }
    return s / (n * 2);
  };

  return (async () => {
    const out = { modes: {}, pa: {}, vm: {}, aaOff: {}, taaSkip: {} };
    R.opts.fog = 0; R.opts.bloomMip = 0; R.opts.gbuffer = 0;
    R.opts.viewMode = 0; R.opts.pixelArt = 0; R.opts.dither = 0;
    R.opts.taa = 0; R.opts.aa = 1;
    /* Smooth reference: static 16x Halton accumulation (the capture path),
       same camera pose and time used by every motion capture below. */
    R.opts.animate = 0; R.opts.aaMode = 'tap'; R.accumReset();
    for (let k = 0; k < 16 && R.accumK < 16; k++) await draw(0.5);
    const ref = await readFinal();
    out.ref = { ...stats(ref), accumK: R.accumK };
    const { mask: eMask, n: eN } = edgeMaskOf(ref);
    out.edgeN = eN;
    /* Motion-frame single samples in each spatial mode (warm-up draw first:
       FXAA/SMAA graphs compile on first use and SMAA's area/search images
       load asynchronously). */
    R.opts.animate = 1;
    const caps = {};
    for (const mode of ['tap', 'fxaa', 'smaa']) {
      R.opts.aaMode = mode; R.opts.aa = 1; R.opts.taa = 0; R.accumReset();
      tick(); await draw(0.5);
      if (mode === 'smaa') await new Promise((r) => setTimeout(r, 300));
      tick(); await draw(0.5);
      const cap = await readFinal();
      caps[mode] = cap;
      out.modes[mode] = {
        ...stats(cap), effMode: R.pipe.aaMode,
        edgeL1: edgeL1(cap, ref, eMask, eN), edgeGrad: edgeGradOf(cap, eMask, eN), l1Ref: l1(cap, ref)
      };
    }
    out.l1FxaaTap = l1(caps.fxaa, caps.tap);
    out.l1SmaaTap = l1(caps.smaa, caps.tap);
    out.l1SmaaRef = l1(caps.smaa, ref);
    out.l1SmaaFlipRef = l1FlipY(caps.smaa, ref);
    out.l1SmaaFlipTap = l1FlipY(caps.smaa, caps.tap);
    /* Pixel-art bypass: every mode must quantise identically. */
    R.opts.pixelArt = 1; R.opts.dither = 0.6;
    const paCaps = {};
    for (const mode of ['tap', 'fxaa', 'smaa']) {
      R.opts.aaMode = mode; R.accumReset();
      tick(); await draw(0.5);
      paCaps[mode] = await readFinal();
      out.pa[mode] = { lum: stats(paCaps[mode]).lum, effMode: R.pipe.aaMode };
    }
    out.paL1FxaaTap = l1(paCaps.fxaa, paCaps.tap);
    out.paL1SmaaTap = l1(paCaps.smaa, paCaps.tap);
    R.opts.pixelArt = 0; R.opts.dither = 0;
    /* Debug-view (cover) bypass: every mode passes through identically. */
    R.opts.viewMode = 4;
    const vmCaps = {};
    for (const mode of ['tap', 'fxaa', 'smaa']) {
      R.opts.aaMode = mode; R.accumReset();
      tick(); await draw(0.5);
      vmCaps[mode] = await readFinal();
      out.vm[mode] = { lum: stats(vmCaps[mode]).lum, effMode: R.pipe.aaMode };
    }
    out.vmL1FxaaTap = l1(vmCaps.fxaa, vmCaps.tap);
    out.vmL1SmaaTap = l1(vmCaps.smaa, vmCaps.tap);
    R.opts.viewMode = 0;
    /* Legacy aa=0: AA fully off in every mode (tap graph, uAA = 0). */
    R.opts.aa = 0;
    const offCaps = {};
    for (const mode of ['tap', 'fxaa']) {
      R.opts.aaMode = mode; R.accumReset();
      tick(); await draw(0.5);
      offCaps[mode] = await readFinal();
      out.aaOff[mode] = { lum: stats(offCaps[mode]).lum, effMode: R.pipe.aaMode };
    }
    out.aaOffL1 = l1(offCaps.fxaa, offCaps.tap);
    R.opts.aa = 1;
    /* TAA on: FXAA/SMAA spatial AA is skipped (tap graph, aaNode = null). */
    R.opts.taa = 1; R.opts.taaMode = 'traa';
    const taaCaps = {};
    for (const mode of ['tap', 'fxaa']) {
      R.opts.aaMode = mode; R.accumReset();
      tick(); await draw(0.5);
      tick(); await draw(0.5 + 1 / 30);
      taaCaps[mode] = await readFinal();
      out.taaSkip[mode] = { lum: stats(taaCaps[mode]).lum, effMode: R.pipe.aaMode, taaMode: R._taaMode };
    }
    out.taaSkipL1 = l1(taaCaps.fxaa, taaCaps.tap);
    R.opts.taa = 0; R.opts.taaMode = null;
    return out;
  })();
};

/* WebGL2 smoke (page side): set one spatial mode and draw motion frames.
   Pixel evidence comes from the presented-canvas screenshot taken by the
   Node side right after this returns: SwiftShader WebGL half-float RT
   readback is all zeros on this backend even in tap mode (pre-existing),
   so finalRT pixels cannot distinguish a working mode from a broken one.
   A mode that cannot run on WebGL may fall back to the tap graph
   (effMode 'tap'); what must never happen is a hang, a page error, or a
   blank presented frame. */
const driveWebglMode = (mode) => {
  const R = window.__R;
  const cam = window.__cam;
  const tick = () => { try { if (R.three._nodes && R.three._nodes.nodeFrame) R.three._nodes.nodeFrame.update(); } catch (e) { /* optional */ } };
  return (async () => {
    R.opts.animate = 1; R.opts.taa = 0; R.opts.viewMode = 0; R.opts.pixelArt = 0;
    R.opts.aaMode = mode; R.opts.aa = 1; R.accumReset();
    tick(); await R.draw(cam, 0.5, R.w / R.h);
    if (mode === 'smaa') await new Promise((r) => setTimeout(r, 300));
    tick(); await R.draw(cam, 0.5, R.w / R.h);
    return { effMode: R.pipe.aaMode, backend: R.diagnose().backend, count: R.count };
  })();
};

let mainLogs = [];
try {
  /* ---- main page (WebGPU) ---- */
  const url = `${base}/dev/pipe.html?realm=${realm}&shot=hero&seed=aster&count=${count}&freeze=1&gbuf=0`;
  const { page, logs } = await openPage(browser, url, { width: 1600, height: 900 });
  mainLogs = logs;
  try {
    await waitReady(page, 240000);
    const bootErr = await page.evaluate(() => window.__pipe && window.__pipe.error);
    if (bootErr) throw new Error('pipe boot failed: ' + bootErr);
    const r = await page.evaluate(driveMain, HALF);
    console.log('aa-drive', JSON.stringify(r));
    const m = r.modes || {};
    check('aa-mode-nonempty',
      ['tap', 'fxaa', 'smaa'].every((k) => m[k] && m[k].bad === 0 && m[k].lum > 0.02 && m[k].lum < 1.2 && m[k].effMode === k) &&
      r.ref.lum > 0.02,
      ['tap', 'fxaa', 'smaa'].map((k) => `${k}:lum=${m[k] ? m[k].lum.toFixed(4) : '?'} bad=${m[k] ? m[k].bad : '?'} eff=${m[k] ? m[k].effMode : '?'}`).join(' ') +
      ` refLum=${r.ref.lum.toFixed(4)} refK=${r.ref.accumK}`);
    check('fxaa-reduces-aliasing',
      m.fxaa && m.tap && m.fxaa.edgeGrad <= m.tap.edgeGrad && m.fxaa.grad < m.tap.grad && r.l1FxaaTap > 0.0002,
      `fxaaEdgeGrad=${m.fxaa ? m.fxaa.edgeGrad.toFixed(5) : '?'} tapEdgeGrad=${m.tap ? m.tap.edgeGrad.toFixed(5) : '?'} ` +
      `fxaaGrad=${m.fxaa ? m.fxaa.grad.toFixed(5) : '?'} tapGrad=${m.tap ? m.tap.grad.toFixed(5) : '?'} ` +
      `fxaaEdgeL1=${m.fxaa ? m.fxaa.edgeL1.toFixed(5) : '?'} tapEdgeL1=${m.tap ? m.tap.edgeL1.toFixed(5) : '?'} ` +
      `l1FxaaTap=${r.l1FxaaTap.toFixed(5)} edgeN=${r.edgeN}`);
    check('smaa-copy-orientation',
      m.smaa && m.smaa.effMode === 'smaa' && r.l1SmaaRef < r.l1SmaaFlipRef * 0.5 &&
      r.l1SmaaTap < r.l1SmaaFlipTap,
      `smaaRef=${r.l1SmaaRef.toFixed(5)} smaaFlipRef=${r.l1SmaaFlipRef.toFixed(5)} ` +
      `smaaTap=${r.l1SmaaTap.toFixed(5)} smaaFlipTap=${r.l1SmaaFlipTap.toFixed(5)} smaaEdge=${m.smaa ? m.smaa.edgeL1.toFixed(5) : '?'}`);
    check('pixelart-bypasses-aa',
      r.paL1FxaaTap < 1e-6 && r.paL1SmaaTap < 1e-6 &&
      ['tap', 'fxaa', 'smaa'].every((k) => r.pa[k] && r.pa[k].effMode === 'tap'),
      `fxaaTap=${r.paL1FxaaTap.toExponential(2)} smaaTap=${r.paL1SmaaTap.toExponential(2)} ` +
      `eff=${['tap', 'fxaa', 'smaa'].map((k) => r.pa[k] && r.pa[k].effMode).join('/')}`);
    check('viewmode-bypasses-aa',
      r.vmL1FxaaTap < 1e-6 && r.vmL1SmaaTap < 1e-6 &&
      ['tap', 'fxaa', 'smaa'].every((k) => r.vm[k] && r.vm[k].effMode === 'tap'),
      `fxaaTap=${r.vmL1FxaaTap.toExponential(2)} smaaTap=${r.vmL1SmaaTap.toExponential(2)} ` +
      `eff=${['tap', 'fxaa', 'smaa'].map((k) => r.vm[k] && r.vm[k].effMode).join('/')}`);
    check('aa-off-disables',
      r.aaOffL1 < 1e-6 && r.aaOff.tap.effMode === 'tap' && r.aaOff.fxaa.effMode === 'tap',
      `l1=${r.aaOffL1.toExponential(2)} tapEff=${r.aaOff.tap.effMode} fxaaEff=${r.aaOff.fxaa.effMode}`);
    check('taa-skips-spatial-aa',
      r.taaSkipL1 < 1e-6 && r.taaSkip.tap.effMode === 'tap' && r.taaSkip.fxaa.effMode === 'tap' &&
      r.taaSkip.fxaa.taaMode === 'traa',
      `l1=${r.taaSkipL1.toExponential(2)} tapEff=${r.taaSkip.tap.effMode} fxaaEff=${r.taaSkip.fxaa.effMode} mode=${r.taaSkip.fxaa.taaMode}`);
  } finally {
    await page.context().close();
  }
  check('no-pageerrors-main', badLogs(mainLogs).length === 0,
    badLogs(mainLogs).slice(0, 3).join(' | ') || 'clean');

  /* ---- WebGL2 fallback: spatial modes must not hang ---- */
  let webglLogs = [];
  try {
    const wUrl = `${base}/dev/pipe.html?realm=${realm}&shot=hero&seed=aster&count=20000&freeze=1&backend=webgl`;
    const w = await openPage(browser, wUrl, { width: 1600, height: 900 });
    webglLogs = w.logs;
    try {
      await waitReady(w.page, 240000);
      const wErr = await w.page.evaluate(() => window.__pipe && window.__pipe.error);
      if (wErr) throw new Error('webgl pipe boot failed: ' + wErr);
      const wm = {};
      for (const mode of ['tap', 'fxaa', 'smaa']) {
        const info = await w.page.evaluate(driveWebglMode, mode);
        await w.page.waitForTimeout(200);
        const shot = await w.page.locator('#c').screenshot();
        const img = decodePNG(shot);
        let s = 0;
        const npx = img.w * img.h;
        for (let i = 0; i < npx * img.ch; i += img.ch) {
          s += 0.299 * (img.rgba[i] / 255) + 0.587 * (img.rgba[i + 1] / 255) + 0.114 * (img.rgba[i + 2] / 255);
        }
        wm[mode] = { ...info, shotLum: s / npx, shotW: img.w, shotH: img.h };
      }
      console.log('aa-webgl', JSON.stringify(wm));
      const fallback = ['fxaa', 'smaa'].filter((k) => wm[k] && wm[k].effMode === 'tap');
      check('webgl-aa-no-hang',
        ['tap', 'fxaa', 'smaa'].every((k) => wm[k] && wm[k].shotLum > 0.01 &&
          wm[k].backend === 'webgl2' && (wm[k].effMode === k || wm[k].effMode === 'tap')),
        ['tap', 'fxaa', 'smaa'].map((k) => `${k}:shotLum=${wm[k] ? wm[k].shotLum.toFixed(4) : '?'} eff=${wm[k] ? wm[k].effMode : '?'}`).join(' ') +
        ` backend=${wm.tap ? wm.tap.backend : '?'} fallback=[${fallback.join(',')}]` +
        ` (canvas-screenshot lum; finalRT half readback is zero on SwiftShader WebGL even for tap)`);
    } finally {
      await w.page.context().close();
    }
  } catch (e) {
    check('webgl-aa-no-hang', false, String((e && e.message) || e));
  }
  check('no-pageerrors', [...badLogs(mainLogs), ...badLogs(webglLogs)].length === 0,
    [...badLogs(mainLogs), ...badLogs(webglLogs)].slice(0, 3).join(' | ') || 'clean');
} finally {
  await browser.close();
  await server.close();
}

console.log(failed ? 'AA-FAIL' : 'AA-OK');
process.exit(failed ? 1 : 0);
