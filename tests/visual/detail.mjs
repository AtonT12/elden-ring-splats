/* detail.mjs — M5.6 gate: shader-side brick seams / weathering.
   Fragment triplanar detail (beauty variant, viewMode 0 only) keyed by
   per-material detail (uMatDetail) times the tier/?detail gate (uDetail).
   Two pages:
     - pipe.html (erdtree hero, 50k): frame-level gates — off is identical,
       on changes the frame and adds seam edge energy, cover (viewMode 4)
       ignores detail, tier gating (q2 default off / forced on works,
       q3 default on), open/closed frame times, no page errors.
     - min.html?detail=1: detail-world-pos oracle — synthetic splats with
       KNOWN centres through the real splatNodes vertex; viewMode 5 encodes
       vWorld, sampled at centre/+16px right/+16px up and compared against
       CPU ray-plane un-projection. (min.html's bisection cases log known
       WGSL validation noise on every load, with or without the probe;
       this gate asserts on the __detail payload, not those logs.)
   Exit 1 if any assertion fails.
   Usage: node tests/visual/detail.mjs [--count 50000] [--realm erdtree] */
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

const HALF = `
function halfToFloat(h) {
  const s = (h & 0x8000) >> 15, e = (h & 0x7C00) >> 10, f = h & 0x03FF;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 0x1F) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}`;

/* Page-side driver (pipe): returns only small metrics (L1s / means / ms). */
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
  const l1 = (a, b) => {
    if (!a || !b || a.w !== b.w || a.h !== b.h) return 999;
    let s = 0;
    const n = a.w * a.h;
    for (let i = 0; i < n * 4; i += 4) s += Math.abs(a.arr[i] - b.arr[i]) + Math.abs(a.arr[i + 1] - b.arr[i + 1]) + Math.abs(a.arr[i + 2] - b.arr[i + 2]);
    return s / (n * 3);
  };
  const maxDiff = (a, b) => {
    let mx = 0;
    for (let i = 0; i < a.arr.length; i += 4) {
      const d = Math.max(Math.abs(a.arr[i] - b.arr[i]),
        Math.abs(a.arr[i + 1] - b.arr[i + 1]),
        Math.abs(a.arr[i + 2] - b.arr[i + 2]));
      if (d > mx) mx = d;
    }
    return mx;
  };
  const finalMean = (c) => {
    let sr = 0, sg = 0, sb = 0;
    const n = c.w * c.h;
    for (let i = 0; i < n * 4; i += 4) {
      sr += Math.min(1, Math.max(0, c.arr[i]));
      sg += Math.min(1, Math.max(0, c.arr[i + 1]));
      sb += Math.min(1, Math.max(0, c.arr[i + 2]));
    }
    return [sr / n, sg / n, sb / n];
  };
  /* Seam visibility proxy: mean abs neighbour gradient (brick bands +
     triplanar noise add high-frequency energy the off frame lacks). */
  const edgeEnergy = (c) => {
    let s = 0, n = 0;
    for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) {
      const i = (y * c.w + x) * 4;
      if (x + 1 < c.w) {
        const j = i + 4;
        s += (Math.abs(c.arr[i] - c.arr[j]) + Math.abs(c.arr[i + 1] - c.arr[j + 1]) + Math.abs(c.arr[i + 2] - c.arr[j + 2])) / 3;
        n++;
      }
      if (y + 1 < c.h) {
        const j = i + c.w * 4;
        s += (Math.abs(c.arr[i] - c.arr[j]) + Math.abs(c.arr[i + 1] - c.arr[j + 1]) + Math.abs(c.arr[i + 2] - c.arr[j + 2])) / 3;
        n++;
      }
    }
    return s / Math.max(1, n);
  };
  const edgeEnergyFrom = (c, y0) => {
    let s = 0, n = 0;
    for (let y = y0; y < c.h; y++) for (let x = 0; x < c.w; x++) {
      const i = (y * c.w + x) * 4;
      if (x + 1 < c.w) {
        const j = i + 4;
        s += (Math.abs(c.arr[i] - c.arr[j]) + Math.abs(c.arr[i + 1] - c.arr[j + 1]) + Math.abs(c.arr[i + 2] - c.arr[j + 2])) / 3;
        n++;
      }
      if (y + 1 < c.h) {
        const j = i + c.w * 4;
        s += (Math.abs(c.arr[i] - c.arr[j]) + Math.abs(c.arr[i + 1] - c.arr[j + 1]) + Math.abs(c.arr[i + 2] - c.arr[j + 2])) / 3;
        n++;
      }
    }
    return s / Math.max(1, n);
  };
  const frame = async () => { R.accumReset(); await draw(0); return readFinal(); };
  const timedFrame = async () => {
    const t0 = performance.now();
    const c = await frame();
    return { c, ms: performance.now() - t0 };
  };
  return (async () => {
    const out = {};
    R.opts.fog = 0; R.opts.bloomMip = 0; R.opts.gbuffer = 0;
    R.opts.viewMode = 0; R.opts.pixelArt = 0; R.opts.dither = 0;
    R.opts.taa = 0; R.opts.dof2 = 0; R.opts.ssgi = 0; R.opts.ssr = 0;
    R.opts.aaMode = 'tap'; R.opts.aa = 1;
    R.opts.animate = 0;
    R.opts.detail = 0;
    await frame(); /* warm: compile beauty graph */
    R.opts.detail = 1;
    await frame(); /* warm: same graph, uniform-only switch */
    /* --- off / on / off-again at q3 (pipe default tier) --- */
    R.opts.detail = 0;
    const tOff1 = await timedFrame();
    const capOff = tOff1.c;
    R.opts.detail = 1;
    const tOn1 = await timedFrame();
    const capOn = tOn1.c;
    R.opts.detail = 0;
    const tOff2 = await timedFrame();
    const capOff2 = tOff2.c;
    out.off = { mean: finalMean(capOff), edge: edgeEnergy(capOff), edgeLower: edgeEnergyFrom(capOff, Math.floor(capOff.h / 3)), ms: (tOff1.ms + tOff2.ms) / 2 };
    out.on = { mean: finalMean(capOn), edge: edgeEnergy(capOn), edgeLower: edgeEnergyFrom(capOn, Math.floor(capOn.h / 3)), ms: tOn1.ms };
    /* diff-frame structure: seams are sharp world bands, so the |on-off|
       frame should have high gradient energy relative to its mean. */
    {
      const darr = new Float32Array(capOff.arr.length);
      for (let i = 0; i < darr.length; i++) darr[i] = Math.abs(capOn.arr[i] - capOff.arr[i]);
      const dc = { arr: darr, w: capOff.w, h: capOff.h };
      out.diff = { mean: l1(capOff, capOn), edge: edgeEnergy(dc), edgeLower: edgeEnergyFrom(dc, Math.floor(dc.h / 3)) };
    }
    out.onVsOff = { l1: l1(capOff, capOn), max: maxDiff(capOff, capOn) };
    out.offAgain = { l1: l1(capOff, capOff2), max: maxDiff(capOff, capOff2) };
    /* --- cover (viewMode 4): detail must not move it --- */
    R.opts.viewMode = 4;
    R.opts.detail = 0;
    const capCoverOff = await frame();
    R.opts.detail = 1;
    const capCoverOn = await frame();
    out.cover = { l1: l1(capCoverOff, capCoverOn), max: maxDiff(capCoverOff, capCoverOn) };
    R.opts.viewMode = 0;
    /* --- tier gating by frames (uDetail is closure-private): at q2 the
       tier default must equal forced-off and differ from forced-on; at q3
       the tier default must equal forced-on. --- */
    R.setQuality(3);
    R.opts.detail = undefined;
    const capQ3Undef = await frame();
    out.q3UndefVsOn = { l1: l1(capQ3Undef, capOn), max: maxDiff(capQ3Undef, capOn), w: capQ3Undef.w, h: capQ3Undef.h };
    R.setQuality(2);
    R.opts.detail = 0;
    const capQ2Off = await frame();
    R.opts.detail = undefined;
    const capQ2Undef = await frame();
    R.opts.detail = 1;
    const capQ2On = await frame();
    out.q2 = {
      undefVsOff: { l1: l1(capQ2Undef, capQ2Off), max: maxDiff(capQ2Undef, capQ2Off) },
      onVsOff: { l1: l1(capQ2Off, capQ2On), max: maxDiff(capQ2Off, capQ2On) },
      w: capQ2Off.w, h: capQ2Off.h
    };
    R.setQuality(3);
    R.opts.detail = 1;
    return out;
  })();
};

let mainLogs = [];
let r = null;
try {
  const url = `${base}/dev/pipe.html?realm=${realm}&shot=hero&seed=aster&count=${count}&freeze=1&detail=1`;
  const { page, logs } = await openPage(browser, url, { width: 1600, height: 900 });
  mainLogs = logs;
  try {
    await waitReady(page, 240000);
    const bootErr = await page.evaluate(() => window.__pipe && window.__pipe.error);
    if (bootErr) throw new Error('pipe boot failed: ' + bootErr);
    r = await page.evaluate(driveMain, HALF);
    console.log('detail-drive', JSON.stringify(r));
  } finally {
    await page.context().close();
  }
  check('no-pageerrors', badLogs(mainLogs).length === 0,
    badLogs(mainLogs).slice(0, 3).join(' | ') || 'clean');
} catch (e) {
  check('pipe-load', false, String((e && e.message) || e));
}

/* Thresholds are first-run measurements padded (~1/3x – 3x); see the
   printed detail-drive line. detail-off-identical / cover / tier-equal
   comparisons are exact (single Halton sample after accumReset). */
if (r) {
  const meanDelta = Math.max(...r.off.mean.map((v, i) => Math.abs(v - r.on.mean[i])));
  check('detail-off-identical',
    r.offAgain.l1 < 1e-6 && r.offAgain.max < 1e-6,
    `off->on->off l1=${r.offAgain.l1.toExponential(2)} max=${r.offAgain.max.toExponential(2)} (lim 1e-6; ?detail=0 frame is the M4-path frame)`);
  check('detail-changes-frame',
    r.onVsOff.l1 > 0.0005 && meanDelta > 0.0002,
    `l1=${r.onVsOff.l1.toFixed(6)} max=${r.onVsOff.max.toFixed(4)} finalMeanDelta=${meanDelta.toFixed(5)} (lim l1>0.0005)`);
  check('detail-seams-present',
    r.on.edgeLower > r.off.edgeLower * 1.02 &&
    r.diff.edgeLower > r.diff.mean * 0.5,
    `edgeLower off=${r.off.edgeLower.toFixed(6)} on=${r.on.edgeLower.toFixed(6)} ratio=${(r.on.edgeLower / Math.max(r.off.edgeLower, 1e-9)).toFixed(3)} (lim >1.02x); ` +
    `diffFrame mean=${r.diff.mean.toFixed(6)} edgeLower=${r.diff.edgeLower.toFixed(6)} edge/mean=${(r.diff.edgeLower / Math.max(r.diff.mean, 1e-9)).toFixed(2)} (lim >0.5, banded seams)`);
  check('cover-ignores-detail',
    r.cover.l1 < 1e-6 && r.cover.max < 1e-6,
    `viewMode4 l1=${r.cover.l1.toExponential(2)} max=${r.cover.max.toExponential(2)} (lim 1e-6)`);
  check('detail-tier-gating',
    r.q2.undefVsOff.l1 < 1e-6 && r.q2.undefVsOff.max < 1e-6 &&
    r.q2.onVsOff.l1 > 0.0005 &&
    r.q3UndefVsOn.l1 < 1e-6 && r.q3UndefVsOn.max < 1e-6,
    `q2(${r.q2.w}x${r.q2.h}) undefVsOff l1=${r.q2.undefVsOff.l1.toExponential(2)} forcedOnVsOff l1=${r.q2.onVsOff.l1.toFixed(6)}; ` +
    `q3 undefVsOn l1=${r.q3UndefVsOn.l1.toExponential(2)} max=${r.q3UndefVsOn.max.toExponential(2)}`);
  const ratio = r.on.ms / Math.max(r.off.ms, 0.001);
  console.log(`INFO frame-ms off=${r.off.ms.toFixed(1)} on=${r.on.ms.toFixed(1)} ratio=${ratio.toFixed(3)} ` +
    `(SwiftShader relative only; §4/§5 thr <10% is the M5.7 closeout yardstick)`);
  check('detail-frame-time-sanity', ratio < 1.5,
    `on/off ms ratio=${ratio.toFixed(3)} (lim <1.5, SwiftShader sanity bound)`);
}

/* detail-world-pos: exact oracle on the synthetic min page. */
try {
  const { page } = await openPage(browser, `${base}/dev/min.html?detail=1`, { width: 800, height: 600 });
  try {
    await waitReady(page, 120000);
    const d = await page.evaluate(() => window.__detail || null);
    const it = d && d.items;
    const ms = it && it.modeScores;
    const others = ms ? Math.min(ms.flipY, ms.flipX, ms.flipBoth) : 999;
    check('detail-world-pos',
      !!it && !d.fatal && (d.errors || []).length === 0 &&
      ms.id < 0.08 && ms.id * 10 < others &&
      it.centerErrMax < 0.08 && it.rightErrMax < 0.08 && it.upErrMax < 0.08,
      it ? `modeScores.id=${ms.id.toFixed(4)} others>=${others.toFixed(3)} ` +
        `centerErrMax=${it.centerErrMax} rightErrMax=${it.rightErrMax} upErrMax=${it.upErrMax} (lim 0.08; measured max 0.037)` : 'no __detail payload');
  } finally {
    await page.context().close();
  }
} catch (e) {
  check('detail-world-pos', false, String((e && e.message) || e));
}

await browser.close();
await server.close();

console.log(failed ? 'DETAIL-FAIL' : 'DETAIL-OK');
process.exit(failed ? 1 : 0);
