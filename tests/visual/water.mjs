/* water.mjs — M5.5 gate: limgrave water promoted to a surface material
   (solid + a>=0.7 -> class 1) with metalness 0.5 so it enters SSR, plus a
   shader-side ripple that perturbs the shading normal only (centres never
   move). One WebGPU page load (pipe, limgrave hero, 50k) drives every state
   in page context; synchronous draws tick NodeFrame explicitly because
   SSRNode's updateBefore is FRAME-typed. In limgrave WATER is the only
   material with metalness > 0, so "metal texel" in the G-buffer's mat
   resolve IS "water texel" by construction.
   Asserts:
     - water-is-surface: G-buffer valid (surface) texels carry water
       metalness (>=0.15 blended / >=0.35 near-pure counts above floors).
     - water-metal-enters-ssr: SSR's significant deltas land on metal
       texels and the eroded non-metal core does not move (ssr-metal-only
       semantics, now with real water coverage instead of gold veins).
     - water-ripple-animates: animate=1, two times -> beauty colour moves
       on water texels, while the centres stay put: viewMode-3 depth view
       and the G-buffer depth resolve are (near-)unchanged.
     - water-static-identical: animate=0 -> the draw time argument does
       not change the frame (ripple time is gated by uAnimate).
     - cover-ignores-water: viewMode 4 (cover) does not move with the
       ripple time and does not move with ssr on/off.
     - no-pageerrors.
   Exit 1 if any assertion fails.
   Usage: node tests/visual/water.mjs [--count 50000] */
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const realm = arg('realm', 'limgrave');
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

/* Page-side driver: returns only small metrics (counts / means / L1s). */
const driveMain = (HALF_SRC) => {
  const R = window.__R;
  const cam = window.__cam;
  const halfToFloat = new Function(HALF_SRC + '; return halfToFloat;')();
  const tick = () => { try { if (R.three._nodes && R.three._nodes.nodeFrame) R.three._nodes.nodeFrame.update(); } catch (e) { /* optional */ } };
  const draw = async (t) => { tick(); await R.draw(cam, t, R.w / R.h); };
  const readArr = async (rt, ti) => {
    const buf = await R.three.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height, ti || 0);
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
  /* G-buffer classification: surface mask from normalRT alpha, metalness
     from the mat resolve (.g), cores eroded by 2 texels like ssgi.mjs. */
  const readGb = async () => {
    const gb = R._gbuffer;
    const [nCap, dCap, mCap] = await Promise.all([
      readArr(gb.targets.normal), readArr(gb.targets.depth), readArr(gb.targets.mat)
    ]);
    const gw = nCap.w, gh = nCap.h, npix = gw * gh;
    const mask = new Uint8Array(npix);
    const metal = new Float32Array(npix);
    const depthValid = new Uint8Array(npix);
    let surf = 0, metal15 = 0, metal35 = 0, metal05 = 0;
    for (let p = 0; p < npix; p++) {
      const i = p * 4;
      if (nCap.arr[i + 3] > 0.5) { mask[p] = 1; surf++; }
      if (dCap.arr[i + 1] > 0.5) depthValid[p] = 1;
      const met = mCap.arr[i + 1], valid = mCap.arr[i + 2] > 0.5;
      metal[p] = valid ? met : 0;
      if (valid && mask[p] === 1) {
        if (met > 0.05) metal05++;
        if (met > 0.15) metal15++;
        if (met > 0.35) metal35++;
      }
    }
    const erode = (pred) => {
      const core = new Uint8Array(npix);
      for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
        let all = true;
        for (let dy = -2; dy <= 2 && all; dy++) for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx, yy = y + dy;
          const ok = (xx < 0 || yy < 0 || xx >= gw || yy >= gh) ? false : pred(yy * gw + xx);
          if (!ok) { all = false; break; }
        }
        core[y * gw + x] = all ? 1 : 0;
      }
      return core;
    };
    return {
      gw, gh, npix, mask, metal, depthValid, depthArr: dCap.arr,
      surf, metal05, metal15, metal35,
      metalCore: erode((p) => mask[p] === 1 && metal[p] > 0.05),
      nonMetalCore: erode((p) => mask[p] === 1 && metal[p] <= 0.05),
      surfCore: erode((p) => mask[p] === 1)
    };
  };
  const regionDiff = (a, b, gb, pick) => {
    let s = 0, mx = 0, n = 0;
    for (let y = 0; y < a.h; y++) {
      const gy = Math.min(gb.gh - 1, Math.floor((y + 0.5) * gb.gh / a.h));
      for (let x = 0; x < a.w; x++) {
        const gx = Math.min(gb.gw - 1, Math.floor((x + 0.5) * gb.gw / a.w));
        const gp = gy * gb.gw + gx;
        if (!pick(gp)) continue;
        const i = (y * a.w + x) * 4;
        const d = (Math.abs(a.arr[i] - b.arr[i]) + Math.abs(a.arr[i + 1] - b.arr[i + 1]) +
          Math.abs(a.arr[i + 2] - b.arr[i + 2])) / 3;
        s += d; if (d > mx) mx = d; n++;
      }
    }
    return { mean: n ? s / n : 999, max: mx, n };
  };
  const sigOnMetal = (off, on, gb, thresh) => {
    let sig = 0, sigMetal = 0;
    for (let y = 0; y < on.h; y++) {
      const gy = Math.min(gb.gh - 1, Math.floor((y + 0.5) * gb.gh / on.h));
      for (let x = 0; x < on.w; x++) {
        const gx = Math.min(gb.gw - 1, Math.floor((x + 0.5) * gb.gw / on.w));
        const gp = gy * gb.gw + gx;
        const i = (y * on.w + x) * 4;
        const d = (Math.abs(off.arr[i] - on.arr[i]) + Math.abs(off.arr[i + 1] - on.arr[i + 1]) +
          Math.abs(off.arr[i + 2] - on.arr[i + 2])) / 3;
        if (d > thresh) {
          sig++;
          if (gb.mask[gp] === 1 && gb.metal[gp] > 0.02) sigMetal++;
        }
      }
    }
    return { sig, sigMetal, frac: sig ? sigMetal / sig : 0 };
  };
  /* G-buffer depth-resolve stability between two draws: validity-bit
     flips and the mean depth delta over texels valid in both. Centres do
     not move under the ripple, so both numbers must sit at ~0. */
  const depthCompare = (g0, g1) => {
    let flips = 0, s = 0, n = 0;
    for (let p = 0; p < g0.npix; p++) {
      if (g0.depthValid[p] !== g1.depthValid[p]) flips++;
      else if (g0.depthValid[p] === 1) {
        s += Math.abs(g0.depthArr[p * 4] - g1.depthArr[p * 4]); n++;
      }
    }
    return { flips, bothValidMean: n ? s / n : 999, n };
  };

  return (async () => {
    const out = {};
    R.opts.fog = 0; R.opts.bloomMip = 0; R.opts.gbuffer = 1;
    R.opts.viewMode = 0; R.opts.pixelArt = 0; R.opts.dither = 0;
    R.opts.taa = 0; R.opts.dof2 = 0; R.opts.ssgi = 0; R.opts.ssr = 0;
    R.opts.aaMode = 'tap'; R.opts.aa = 1;
    R.opts.animate = 1;
    R.opts.ssrStrength = 1;
    /* --- baseline motion frame: G-buffer readback (surface/metal) --- */
    R.accumReset(); await draw(0.5);
    const capOff = await readArr(R.pipe.targets.final);
    const gb0 = await readGb();
    out.gb = {
      npix: gb0.npix, surf: gb0.surf, surfFrac: gb0.surf / gb0.npix,
      metal05: gb0.metal05, metal15: gb0.metal15, metal35: gb0.metal35
    };
    /* --- SSR on: significant deltas must land on metal (water) texels --- */
    R.opts.ssr = 1;
    R.accumReset(); await draw(0.5); /* warm-up: SSR graph compiles here */
    R.accumReset(); await draw(0.5);
    const capSsrOn = await readArr(R.pipe.targets.final);
    out.activeSsrOn = !!R._ssrActive;
    out.ssrPass = !!R._ssr;
    out.ssrNode = !!(R._ssr && R._ssr.node);
    const gbSsr = await readGb();
    out.ssrRegions = {
      metal: regionDiff(capOff, capSsrOn, gbSsr, (p) => gbSsr.metalCore[p] === 1),
      metalAny: regionDiff(capOff, capSsrOn, gbSsr, (p) => gbSsr.mask[p] === 1 && gbSsr.metal[p] > 0.05),
      nonMetal: regionDiff(capOff, capSsrOn, gbSsr, (p) => gbSsr.nonMetalCore[p] === 1),
      sig: sigOnMetal(capOff, capSsrOn, gbSsr, 0.001)
    };
    R.opts.ssr = 0;
    /* --- ripple: animate=1 beauty at two times; centres must not move --- */
    R.accumReset(); await draw(0.5);
    const capT0 = await readArr(R.pipe.targets.final);
    const gbT0 = await readGb();
    R.accumReset(); await draw(3.0);
    const capT1 = await readArr(R.pipe.targets.final);
    const gbT1 = await readGb();
    out.ripple = {
      fullL1: l1(capT0, capT1),
      metalAny: regionDiff(capT0, capT1, gbT0, (p) => gbT0.mask[p] === 1 && gbT0.metal[p] > 0.05),
      metalCore: regionDiff(capT0, capT1, gbT0, (p) => gbT0.metalCore[p] === 1),
      surfCore: regionDiff(capT0, capT1, gbT0, (p) => gbT0.surfCore[p] === 1),
      depth: depthCompare(gbT0, gbT1)
    };
    /* --- viewMode 3 (depth view): same two times, depth must not move --- */
    R.opts.viewMode = 3;
    R.accumReset(); await draw(0.5);
    const capD0 = await readArr(R.pipe.targets.final);
    R.accumReset(); await draw(3.0);
    const capD1 = await readArr(R.pipe.targets.final);
    out.viewDepth = { l1: l1(capD0, capD1), max: maxDiff(capD0, capD1) };
    R.opts.viewMode = 0;
    /* --- static: animate=0 must ignore the draw-time argument --- */
    R.opts.animate = 0;
    R.accumReset(); await draw(0);
    const capS0 = await readArr(R.pipe.targets.final);
    R.accumReset(); await draw(3.0);
    const capS3 = await readArr(R.pipe.targets.final);
    out.static = { l1: l1(capS0, capS3), max: maxDiff(capS0, capS3) };
    R.opts.animate = 1;
    /* --- cover (viewMode 4): ripple time and ssr must not move it --- */
    R.opts.viewMode = 4;
    R.opts.ssr = 0;
    R.accumReset(); await draw(0.5);
    const capC0 = await readArr(R.pipe.targets.final);
    R.accumReset(); await draw(3.0);
    const capC1 = await readArr(R.pipe.targets.final);
    R.opts.ssr = 1;
    R.accumReset(); await draw(0.5);
    const capC2 = await readArr(R.pipe.targets.final);
    out.cover = {
      timeL1: l1(capC0, capC1), timeMax: maxDiff(capC0, capC1),
      ssrL1: l1(capC0, capC2), ssrMax: maxDiff(capC0, capC2),
      activeSsrOn: !!R._ssrActive
    };
    R.opts.viewMode = 0; R.opts.ssr = 0;
    return out;
  })();
};

let mainLogs = [];
try {
  const url = `${base}/dev/pipe.html?realm=${realm}&shot=hero&seed=aster&count=${count}&freeze=1&gbuf=1&fog=0&bloomMip=0&ssr=1`;
  const { page, logs } = await openPage(browser, url, { width: 1600, height: 900 });
  mainLogs = logs;
  try {
    await waitReady(page, 240000);
    const bootErr = await page.evaluate(() => window.__pipe && window.__pipe.error);
    if (bootErr) throw new Error('pipe boot failed: ' + bootErr);
    const r = await page.evaluate(driveMain, HALF);
    console.log('water-drive', JSON.stringify(r));
    const g = r.gb || {};
    /* First M5.5 run (limgrave hero, 50k): surf=80517 (surfFrac 0.2237,
       up from the pre-change 0.222), metal>0.05=2007, metal>0.15=1668,
       metal>0.35=343; SSR sig=6419 frac=0.939, nonMetal mean=2.8e-7;
       ripple metalAny mean=0.00632, gbDepth flips=0,
       bothValidMean=2.9e-5, view3 L1=6.8e-4, cover time L1=6.4e-4.
       Limits below are those measurements padded (~half / ~3x). */
    check('water-is-surface',
      g.metal15 >= 800 && g.metal35 >= 150 && g.surf > 0,
      `surf=${g.surf} surfFrac=${g.surfFrac ? g.surfFrac.toFixed(4) : '?'} ` +
      `metal>0.05=${g.metal05} metal>0.15=${g.metal15} metal>0.35=${g.metal35} of ${g.npix} ` +
      `(lim metal15>=800, metal35>=150; limgrave WATER is the only metalness>0 material)`);
    const sr = r.ssrRegions || {};
    const sig = sr.sig || {};
    const ma = sr.metalAny || {};
    const nmMean = sr.nonMetal ? sr.nonMetal.mean : 999;
    check('water-metal-enters-ssr',
      r.ssrPass === true && r.ssrNode === true && r.activeSsrOn === true &&
      sr.nonMetal && sr.nonMetal.n > 10000 && nmMean < 5e-4 &&
      ma.n > 50 && ma.mean > 0.0002 && ma.mean > 20 * nmMean &&
      sig.sig > 20 && sig.sigMetal >= 20 && sig.frac >= 0.8,
      `nonMetal(n=${sr.nonMetal ? sr.nonMetal.n : '?'} mean=${sr.nonMetal ? nmMean.toExponential(2) : '?'}) ` +
      `metalAny(n=${ma.n} mean=${ma.mean ? ma.mean.toFixed(5) : '?'}) ` +
      `metalCore(n=${sr.metal ? sr.metal.n : '?'}) ` +
      `sig=${sig.sig} sigMetal=${sig.sigMetal} frac=${sig.frac ? sig.frac.toFixed(3) : '?'} (lim >=0.8) ` +
      `pass=${r.ssrPass} node=${r.ssrNode} active=${r.activeSsrOn}`);
    const rp = r.ripple || {};
    const dep = rp.depth || {};
    check('water-ripple-animates',
      rp.metalAny && rp.metalAny.n > 50 && rp.metalAny.mean > 0.003 &&
      r.viewDepth && r.viewDepth.l1 < 0.002 &&
      dep.flips !== undefined && dep.flips < (g.npix || 360000) * 0.005 &&
      dep.bothValidMean < 0.001,
      `beauty fullL1=${rp.fullL1 ? rp.fullL1.toFixed(6) : '?'} ` +
      `metalAny(n=${rp.metalAny ? rp.metalAny.n : '?'} mean=${rp.metalAny ? rp.metalAny.mean.toFixed(5) : '?'}) ` +
      `metalCore(n=${rp.metalCore ? rp.metalCore.n : '?'} mean=${rp.metalCore ? rp.metalCore.mean.toFixed(5) : '?'}) ` +
      `view3(l1=${r.viewDepth ? r.viewDepth.l1.toExponential(2) : '?'} max=${r.viewDepth ? r.viewDepth.max.toExponential(2) : '?'}) ` +
      `gbDepth flips=${dep.flips} bothValidMean=${dep.bothValidMean ? dep.bothValidMean.toExponential(2) : '?'}`);
    check('water-static-identical',
      r.static && r.static.l1 < 1e-6 && r.static.max < 1e-6,
      `l1=${r.static ? r.static.l1.toExponential(2) : '?'} max=${r.static ? r.static.max.toExponential(2) : '?'} (lim 1e-6)`);
    check('cover-ignores-water',
      r.cover && r.cover.timeL1 < 0.002 && r.cover.ssrL1 < 1e-6 && r.cover.ssrMax < 1e-6 &&
      r.cover.activeSsrOn === false,
      `time(l1=${r.cover ? r.cover.timeL1.toExponential(2) : '?'} max=${r.cover ? r.cover.timeMax.toExponential(2) : '?'}) ` +
      `ssrSwap(l1=${r.cover ? r.cover.ssrL1.toExponential(2) : '?'} max=${r.cover ? r.cover.ssrMax.toExponential(2) : '?'}) ` +
      `activeSsrOn=${r.cover ? r.cover.activeSsrOn : '?'}`);
  } finally {
    await page.context().close();
  }
  check('no-pageerrors', badLogs(mainLogs).length === 0,
    badLogs(mainLogs).slice(0, 3).join(' | ') || 'clean');
} finally {
  await browser.close();
  await server.close();
}

console.log(failed ? 'WATER-FAIL' : 'WATER-OK');
process.exit(failed ? 1 : 0);
