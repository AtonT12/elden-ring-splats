/* dof.mjs — M4.5 gate: screen-space DOF (DepthOfFieldNode) acting on
   surface pixels only. One WebGPU page load (pipe, q3 1600x900) drives
   every state in page context; synchronous draws tick NodeFrame
   explicitly because DepthOfFieldNode.updateBefore is FRAME-typed.
   Surface/volume/sixed regions are classified from the G-buffer the
   pass itself consumed (normalRT alpha = surface mask, depthRT window
   depth -> view distance), eroded by 2 G-buffer texels so the half-res
   mask's bilinear footprint cannot leak into a "volume" sample.
   Exit 1 if any assertion fails.
   Usage: node tests/visual/dof.mjs [--realm erdtree] [--count 50000] */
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

/* Page-side driver: returns only small metrics (means / L1s / region diffs). */
const driveMain = (HALF_SRC) => {
  const R = window.__R;
  const cam = window.__cam;
  const halfToFloat = new Function(HALF_SRC + '; return halfToFloat;')();
  const tick = () => { try { if (R.three._nodes && R.three._nodes.nodeFrame) R.three._nodes.nodeFrame.update(); } catch (e) { /* optional */ } };
  const draw = async (t) => { tick(); await R.draw(cam, t, R.w / R.h); };
  const readArr = async (rt) => {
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
  /* G-buffer classification for the frame just drawn: surface mask from
     normalRT alpha, view distance from window depth via the same
     perspectiveDepthToViewZ the shader uses (negated). Also picks the
     focus distance for the focus-band check: the densest 1 m depth bin
     among surface texels (a real surface cluster, not the sky at far). */
  const readGb = async () => {
    const gb = R._gbuffer;
    const nCap = await readArr(gb.targets.normal);
    const dCap = await readArr(gb.targets.depth);
    const gw = nCap.w, gh = nCap.h;
    const near = cam.near, far = cam.far;
    const mask = new Uint8Array(gw * gh);
    const dist = new Float32Array(gw * gh);
    const bins = new Map();
    for (let p = 0; p < gw * gh; p++) {
      if (nCap.arr[p * 4 + 3] > 0.5) {
        mask[p] = 1;
        const d = dCap.arr[p * 4];
        const vz = near * far / ((far - near) * d - far);
        dist[p] = -vz;
        const b = Math.floor(dist[p]);
        bins.set(b, (bins.get(b) || 0) + 1);
      }
    }
    let bestBin = -1, bestN = -1;
    for (const [b, n] of bins) if (n > bestN) { bestN = n; bestBin = b; }
    /* eroded cores: radius 2 in G-buffer texels (the mask is sampled
       bilinearly at final res, footprint <= 1 texel; 2 keeps the
       classification honest at silhouettes). */
    const surfCore = new Uint8Array(gw * gh), volCore = new Uint8Array(gw * gh);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      let allS = true, allV = true;
      for (let dy = -2; dy <= 2 && (allS || allV); dy++) for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx, yy = y + dy;
        const m = (xx < 0 || yy < 0 || xx >= gw || yy >= gh) ? 0 : mask[yy * gw + xx];
        if (!m) allS = false; else allV = false;
      }
      const p = y * gw + x;
      surfCore[p] = allS ? 1 : 0;
      volCore[p] = allV ? 1 : 0;
    }
    return { gw, gh, mask, dist, surfCore, volCore, modeDist: bestBin + 0.5, modeN: bestN };
  };
  /* Mean/max per-channel L1 between two final caps over the final pixels
     whose mapped G-buffer texel satisfies pick(gbIndex). */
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

  return (async () => {
    const out = {};
    R.opts.fog = 0; R.opts.bloomMip = 0; R.opts.gbuffer = 1;
    R.opts.viewMode = 0; R.opts.pixelArt = 0; R.opts.dither = 0;
    R.opts.taa = 0; R.opts.aaMode = 'tap'; R.opts.aa = 1;
    R.opts.animate = 1;
    /* --- dof off: a motion frame, twice (repeat must be identical) --- */
    R.opts.dof2 = 0; R.opts.dofFocus = null;
    R.accumReset(); await draw(0.5);
    const capOff = await readArr(R.pipe.targets.final);
    out.offStats = stats(capOff);
    out.activeOff = !!R._dofActive;
    R.accumReset(); await draw(0.5);
    const capOffRepeat = await readArr(R.pipe.targets.final);
    out.l1OffRepeat = l1(capOffRepeat, capOff);
    /* --- dof on, focus near the camera: every surface is far out of
           focus (CoC = 1), volume/sky must not move --- */
    R.opts.dof2 = 1; R.opts.dofFocus = 5; R.opts.dofFocalLength = 3;
    R.opts.dofBokehScale = 12; R.opts.dofStrength = 1;
    R.accumReset(); await draw(0.5); /* warm-up: DOF graph compiles here */
    R.accumReset(); await draw(0.5);
    const capOn = await readArr(R.pipe.targets.final);
    out.onStats = stats(capOn);
    out.activeOn = !!R._dofActive;
    out.dofPass = !!R._dof;
    out.dofNode = !!(R._dof && R._dof.node);
    out.l1OnOff = l1(capOn, capOff);
    const gb = await readGb();
    out.gb = { gw: gb.gw, gh: gb.gh, modeDist: gb.modeDist, modeN: gb.modeN };
    out.surfaceOnly = {
      vol: regionDiff(capOff, capOn, gb, (p) => gb.volCore[p] === 1),
      surf: regionDiff(capOff, capOn, gb, (p) => gb.surfCore[p] === 1)
    };
    /* --- dof off again after being on: no residual pass state --- */
    R.opts.dof2 = 0;
    R.accumReset(); await draw(0.5);
    const capOffAfter = await readArr(R.pipe.targets.final);
    out.l1OffAfterOn = l1(capOffAfter, capOff);
    out.activeOffAfter = !!R._dofActive;
    /* --- focus band: focus on the densest surface-depth cluster.
           focalLength is 30 m here, deliberately: neighbouring G-buffer
           texels in the canopy differ by ~10 m in view distance and the
           half-float window depth quantises to ~metres at 46 m, so a
           3 m focal length's CoC field is dominated by that sampling
           noise rather than by the texel's own distance. At 30 m a texel
           within 1 m of focus has CoC <= smoothstep(0,30,1) ~ 0.003
           (plus a few metres of sampling noise, still ~0), while texels
           >= 15 m away have CoC >= 0.5 and must visibly blur. --- */
    const focus = gb.modeDist;
    R.opts.dof2 = 1; R.opts.dofFocus = focus; R.opts.dofFocalLength = 30;
    R.opts.dofBokehScale = 10; R.opts.dofStrength = 1;
    R.accumReset(); await draw(0.5); /* warm-up for the new uniforms */
    R.accumReset(); await draw(0.5);
    const capFocus = await readArr(R.pipe.targets.final);
    out.focusStats = stats(capFocus);
    const gb2 = await readGb();
    out.focusBand = {
      focus,
      band: regionDiff(capOff, capFocus, gb2,
        (p) => gb2.surfCore[p] === 1 && Math.abs(gb2.dist[p] - focus) <= 1.0),
      off: regionDiff(capOff, capFocus, gb2,
        (p) => gb2.surfCore[p] === 1 && Math.abs(gb2.dist[p] - focus) >= 15)
    };
    out.l1FocusOff = l1(capFocus, capOff);
    /* --- cover (viewMode 4) ignores dof2 entirely --- */
    R.opts.viewMode = 4; R.opts.animate = 1;
    R.opts.dof2 = 0; R.accumReset(); await draw(0.5);
    const coverOff = await readArr(R.pipe.targets.final);
    const coverActiveOff = !!R._dofActive;
    R.opts.dof2 = 1; R.accumReset(); await draw(0.5);
    const coverOn = await readArr(R.pipe.targets.final);
    let coverMax = 0;
    for (let i = 0; i < coverOff.arr.length; i += 4) {
      const d = Math.max(Math.abs(coverOff.arr[i] - coverOn.arr[i]),
        Math.abs(coverOff.arr[i + 1] - coverOn.arr[i + 1]),
        Math.abs(coverOff.arr[i + 2] - coverOn.arr[i + 2]));
      if (d > coverMax) coverMax = d;
    }
    out.cover = {
      l1: l1(coverOn, coverOff), max: coverMax,
      activeOff: coverActiveOff, activeOn: !!R._dofActive
    };
    R.opts.viewMode = 0; R.opts.dof2 = 0;
    return out;
  })();
};

let mainLogs = [];
try {
  /* ---- main page (WebGPU, q3 pipe: dof2 default off, forced on in-page) ---- */
  const url = `${base}/dev/pipe.html?realm=${realm}&shot=hero&seed=aster&count=${count}&freeze=1&gbuf=1&fog=1&bloomMip=1&dof2=1`;
  const { page, logs } = await openPage(browser, url, { width: 1600, height: 900 });
  mainLogs = logs;
  try {
    await waitReady(page, 240000);
    const bootErr = await page.evaluate(() => window.__pipe && window.__pipe.error);
    if (bootErr) throw new Error('pipe boot failed: ' + bootErr);
    const r = await page.evaluate(driveMain, HALF);
    console.log('dof-drive', JSON.stringify(r));
    const so = r.surfaceOnly || {};
    check('dof-off-identical',
      r.l1OffRepeat < 0.001 && r.l1OffAfterOn < 0.001 && r.activeOff === false && r.activeOffAfter === false,
      `repeat=${r.l1OffRepeat.toFixed(6)} offAfterOn=${r.l1OffAfterOn.toFixed(6)} (lim 0.001) ` +
      `activeOff=${r.activeOff} activeOffAfter=${r.activeOffAfter} l1OnOff=${r.l1OnOff.toFixed(5)}`);
    check('dof-surface-only',
      r.dofPass === true && r.dofNode === true && r.activeOn === true &&
      so.vol && so.vol.n > 10000 && so.vol.mean < 1e-6 && so.vol.max < 1e-4 &&
      so.surf && so.surf.n > 10000 && so.surf.mean > 0.002 &&
      r.onStats && r.onStats.bad === 0 && r.onStats.grad < r.offStats.grad,
      `vol(n=${so.vol ? so.vol.n : '?'} mean=${so.vol ? so.vol.mean.toExponential(2) : '?'} max=${so.vol ? so.vol.max.toExponential(2) : '?'}) ` +
      `surf(n=${so.surf ? so.surf.n : '?'} mean=${so.surf ? so.surf.mean.toFixed(5) : '?'}) ` +
      `gradOn=${r.onStats ? r.onStats.grad.toFixed(5) : '?'} gradOff=${r.offStats ? r.offStats.grad.toFixed(5) : '?'} ` +
      `pass=${r.dofPass} node=${r.dofNode} active=${r.activeOn} gb=${r.gb ? r.gb.gw + 'x' + r.gb.gh : '?'}`);
    const fb = r.focusBand || {};
    const bandMean = fb.band ? fb.band.mean : 999;
    const offMean = fb.off ? fb.off.mean : 0;
    check('dof-focus-band',
      fb.band && fb.band.n > 500 && fb.off && fb.off.n > 500 &&
      Number.isFinite(fb.focus) && offMean > 0.003 &&
      bandMean < 0.4 * offMean && bandMean < 0.01 &&
      r.focusStats && r.focusStats.bad === 0,
      `focus=${fb.focus ? fb.focus.toFixed(2) : '?'}m band(n=${fb.band ? fb.band.n : '?'} mean=${fb.band ? fb.band.mean.toFixed(5) : '?'}) ` +
      `off(n=${fb.off ? fb.off.n : '?'} mean=${fb.off ? fb.off.mean.toFixed(5) : '?'}) ` +
      `ratio=${offMean > 0 ? (bandMean / offMean).toFixed(3) : '?'} (lim 0.4) l1FocusOff=${r.l1FocusOff.toFixed(5)}`);
    check('cover-ignores-dof2',
      r.cover && r.cover.l1 < 1e-6 && r.cover.max < 1e-6 &&
      r.cover.activeOff === false && r.cover.activeOn === false,
      `l1=${r.cover ? r.cover.l1.toExponential(2) : '?'} max=${r.cover ? r.cover.max.toExponential(2) : '?'} ` +
      `activeOff=${r.cover ? r.cover.activeOff : '?'} activeOn=${r.cover ? r.cover.activeOn : '?'}`);
  } finally {
    await page.context().close();
  }
  check('no-pageerrors', badLogs(mainLogs).length === 0,
    badLogs(mainLogs).slice(0, 3).join(' | ') || 'clean');
} finally {
  await browser.close();
  await server.close();
}

console.log(failed ? 'DOF-FAIL' : 'DOF-OK');
process.exit(failed ? 1 : 0);
