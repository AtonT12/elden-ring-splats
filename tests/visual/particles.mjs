/* particles.mjs — M4.7 gate: GPU particles (rain/ember/dust), WebGPU-only.
   The WebGPU page (pipe, q3) drives motion frames in page context:
     - particles-count: live system count / storage attr counts / instanced
       geometry instanceCount all equal the requested count.
     - particles-move: storage readback two frames apart shows the kernel
       integrated positions (large moved fraction).
     - particles-off-identical: with particles off, the final RT is
       bit-identical to the off baseline (before and after an on-run).
     - cover-ignores-particles: viewMode 4 ignores particles entirely.
     - storage-buffer-count: the particle system uses <= 8 storage buffers.
   A second (WebGL2) page asserts the system is never constructed there.
   Asserts exit 1 on any failure. Usage:
     node tests/visual/particles.mjs [--realm erdtree] [--count 30000] */
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const realm = arg('realm', 'erdtree');
const count = arg('count', '30000');

const { server, base } = await startServer();
const browser = await launch();
let failed = 0;
const check = (name, cond, detail) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`);
  if (!cond) failed = 1;
};
const VALIDATION_RE = /validation error|uncaptured|webgpu.*error|internal error/i;
const badLogs = (logs) => logs.filter((l) =>
  l.includes('[pageerror]') ||
  ((l.includes('[error]') || l.includes('[warning]')) && VALIDATION_RE.test(l)));

const HALF = `
function halfToFloat(h) {
  const s = (h & 0x8000) >> 15, e = (h & 0x7C00) >> 10, f = h & 0x03FF;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 0x1F) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}`;

/* Page-side driver (WebGPU): returns small metrics only. */
const driveMain = (HALF_SRC) => {
  const R = window.__R;
  const cam = window.__cam;
  const halfToFloat = new Function(HALF_SRC + '; return halfToFloat;')();
  const tick = () => { try { if (R.three._nodes && R.three._nodes.nodeFrame) R.three._nodes.nodeFrame.update(); } catch (e) { /* optional */ } };
  const draw = async (t) => { tick(); await R.draw(cam, t, R.w / R.h); };
  const readArr = async (rt) => {
    const buf = await R.three.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height, 0);
    const arr = new Float32Array(rt.width * rt.height * 4);
    for (let i = 0; i < arr.length; i++) arr[i] = halfToFloat(buf[i] & 0xffff);
    return { arr, w: rt.width, h: rt.height };
  };
  const stats = (cap) => {
    let sr = 0, sg = 0, sb = 0, bad = 0;
    for (let i = 0; i < cap.arr.length; i += 4) {
      const r = cap.arr[i], g = cap.arr[i + 1], b = cap.arr[i + 2], a = cap.arr[i + 3];
      if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(a)) bad++;
      const cr = Math.min(1, Math.max(0, r)), cg = Math.min(1, Math.max(0, g)), cb = Math.min(1, Math.max(0, b));
      sr += cr; sg += cg; sb += cb;
    }
    const n = cap.w * cap.h;
    return { mean: [sr / n, sg / n, sb / n], bad };
  };
  const diff = (a, b) => {
    let s = 0, mx = 0;
    if (!a || !b || a.w !== b.w || a.h !== b.h) return { l1: 999, max: 999 };
    const n = a.w * a.h;
    for (let i = 0; i < a.arr.length; i += 4) {
      const d = (Math.abs(a.arr[i] - b.arr[i]) + Math.abs(a.arr[i + 1] - b.arr[i + 1]) +
        Math.abs(a.arr[i + 2] - b.arr[i + 2])) / 3;
      s += d; if (d > mx) mx = d;
    }
    return { l1: s / n, max: mx };
  };
  const readPos = async () => {
    const sys = R._particles;
    if (!sys || !sys.posAttr) return null;
    const buf = await R.three.getArrayBufferAsync(sys.posAttr);
    return new Float32Array(buf.slice ? buf.slice(0) : buf);
  };
  const sysInfo = (sys) => (!sys ? null : {
    count: sys.count, kind: sys.kind,
    posCount: sys.posAttr ? sys.posAttr.count : -1,
    velCount: sys.velAttr ? sys.velAttr.count : -1,
    instanceCount: sys.mesh && sys.mesh.geometry ? sys.mesh.geometry.instanceCount : -1,
    storageLen: sys.storageBuffers ? sys.storageBuffers.length : -1
  });
  const moveStats = (a, b) => {
    if (!a || !b || a.length !== b.length) return { frac: 0, meanAbs: 0, n: 0 };
    const n = a.length / 4;
    let moved = 0, s = 0;
    for (let p = 0; p < n; p++) {
      const i = p * 4;
      const dx = Math.abs(b[i] - a[i]), dy = Math.abs(b[i + 1] - a[i + 1]), dz = Math.abs(b[i + 2] - a[i + 2]);
      const d = (dx + dy + dz) / 3;
      s += d;
      if (Math.max(dx, dy, dz) > 0.01) moved++;
    }
    return { frac: n ? moved / n : 0, meanAbs: n ? s / n : 0, n };
  };

  return (async () => {
    const out = {};
    R.opts.fog = 0; R.opts.bloomMip = 0; R.opts.gbuffer = 0;
    R.opts.taa = 0; R.opts.dof2 = 0; R.opts.ssgi = 0; R.opts.ssr = 0;
    R.opts.viewMode = 0; R.opts.pixelArt = 0; R.opts.dither = 0;
    R.opts.aaMode = 'tap'; R.opts.aa = 1;
    R.opts.animate = 1;
    /* --- baseline: particles off --- */
    R.opts.particles = 0;
    R.accumReset(); await draw(0.5);
    const capOff = await readArr(R.pipe.targets.final);
    out.offStats = stats(capOff);
    out.activeOff = !!R._particlesActive;
    /* --- rain on: 1500 particles, two frames apart --- */
    const sys = R.setParticles({ kind: 'rain', count: 1500 });
    out.sys = sysInfo(sys || R._particles);
    R.accumReset(); await draw(0.5);
    const capOn1 = await readArr(R.pipe.targets.final);
    out.activeOn = !!R._particlesActive;
    out.onStats = stats(capOn1);
    const posA = await readPos();
    R.accumReset(); await draw(0.66);
    const capOn2 = await readArr(R.pipe.targets.final);
    out.activeOn2 = !!R._particlesActive;
    const posB = await readPos();
    out.move = moveStats(posA, posB);
    out.onOff = diff(capOn1, capOff);
    out.onMoveFrame = diff(capOn2, capOn1);
    /* --- off again: bit-identical to baseline --- */
    R.opts.particles = 0;
    R.accumReset(); await draw(0.5);
    const capOffAfter = await readArr(R.pipe.targets.final);
    out.offAfter = diff(capOffAfter, capOff);
    out.activeOffAfter = !!R._particlesActive;
    /* --- ember kind smoke --- */
    const ember = R.setParticles({ kind: 'ember', count: 400 });
    out.emberSys = sysInfo(ember || R._particles);
    R.accumReset(); await draw(0.5);
    R.accumReset(); await draw(0.66);
    out.activeEmber = !!R._particlesActive;
    const capEmber = await readArr(R.pipe.targets.final);
    out.emberStats = stats(capEmber);
    /* --- cover (viewMode 4) ignores particles --- */
    R.setParticles({ kind: 'rain', count: 1500 });
    R.opts.viewMode = 4; R.opts.animate = 1;
    R.accumReset(); await draw(0.5);
    const coverOn = await readArr(R.pipe.targets.final);
    out.activeCoverOn = !!R._particlesActive;
    R.opts.particles = 0;
    R.accumReset(); await draw(0.5);
    const coverOff = await readArr(R.pipe.targets.final);
    out.activeCoverOff = !!R._particlesActive;
    out.cover = diff(coverOn, coverOff);
    R.opts.viewMode = 0; R.opts.particles = 0;
    return out;
  })();
};

/* Page-side driver (WebGL): particles must never be constructed. */
const driveWebGL = () => {
  const R = window.__R;
  const cam = window.__cam;
  return (async () => {
    const tick = () => { try { if (R.three._nodes && R.three._nodes.nodeFrame) R.three._nodes.nodeFrame.update(); } catch (e) { /* optional */ } };
    const ret = R.setParticles ? R.setParticles({ kind: 'rain', count: 800 }) : 'no-setParticles';
    const info1 = {
      backend: R.diagnose ? R.diagnose().backend : '?',
      hasParticles: !!R._particles, retNull: ret === null || ret === undefined,
      retKind: ret && ret.kind ? ret.kind : null
    };
    R.opts.particles = 'rain';
    R.opts.animate = 1; R.opts.viewMode = 0;
    tick(); await R.draw(cam, 0.5, R.w / R.h);
    tick(); await R.draw(cam, 0.66, R.w / R.h);
    info1.afterDraw = { hasParticles: !!R._particles, active: !!R._particlesActive };
    return info1;
  })();
};

let mainLogs = [];
let glLogs = [];
try {
  /* ---- main page (WebGPU pipe, particles default-off in pipe; forced via
     ?particles=rain in the URL and R.setParticles in-page) ---- */
  const url = `${base}/dev/pipe.html?realm=${realm}&shot=hero&seed=aster&count=${count}&freeze=1&particles=rain`;
  const { page, logs } = await openPage(browser, url, { width: 1600, height: 900 });
  mainLogs = logs;
  try {
    await waitReady(page, 240000);
    const bootErr = await page.evaluate(() => window.__pipe && window.__pipe.error);
    if (bootErr) throw new Error('pipe boot failed: ' + bootErr);
    const r = await page.evaluate(driveMain, HALF);
    console.log('particles-drive', JSON.stringify(r));
    const s = r.sys || {};
    check('particles-count',
      s.count === 1500 && s.kind === 'rain' && s.posCount === 1500 && s.velCount === 1500 &&
      s.instanceCount === 1500,
      `count=${s.count} kind=${s.kind} pos=${s.posCount} vel=${s.velCount} inst=${s.instanceCount} (want 1500/rain)`);
    check('particles-move',
      r.move && r.move.n === 1500 && r.move.frac > 0.8 && r.move.meanAbs > 0.05 &&
      r.activeOn === true && r.activeOn2 === true &&
      r.onStats && r.onStats.bad === 0,
      `frac=${r.move ? r.move.frac.toFixed(3) : '?'} meanAbs=${r.move ? r.move.meanAbs.toFixed(4) : '?'} ` +
      `n=${r.move ? r.move.n : '?'} activeOn=${r.activeOn}/${r.activeOn2} ` +
      `l1OnOff=${r.onOff ? r.onOff.l1.toFixed(6) : '?'} maxOnOff=${r.onOff ? r.onOff.max.toFixed(5) : '?'} ` +
      `l1FrameMove=${r.onMoveFrame ? r.onMoveFrame.l1.toFixed(6) : '?'}`);
    check('particles-off-identical',
      r.offAfter && r.offAfter.l1 === 0 && r.offAfter.max === 0 &&
      r.activeOff === false && r.activeOffAfter === false,
      `l1=${r.offAfter ? r.offAfter.l1 : '?'} max=${r.offAfter ? r.offAfter.max : '?'} ` +
      `activeOff=${r.activeOff} activeOffAfter=${r.activeOffAfter} ` +
      `finalMeanOff=${r.offStats ? r.offStats.mean.map((v) => v.toFixed(4)).join(',') : '?'}`);
    const e = r.emberSys || {};
    check('particles-kind-ember',
      e.kind === 'ember' && e.count === 400 && r.activeEmber === true &&
      r.emberStats && r.emberStats.bad === 0,
      `kind=${e.kind} count=${e.count} active=${r.activeEmber} bad=${r.emberStats ? r.emberStats.bad : '?'}`);
    check('cover-ignores-particles',
      r.cover && r.cover.l1 === 0 && r.cover.max === 0 &&
      r.activeCoverOn === false && r.activeCoverOff === false,
      `l1=${r.cover ? r.cover.l1 : '?'} max=${r.cover ? r.cover.max : '?'} ` +
      `activeOn=${r.activeCoverOn} activeOff=${r.activeCoverOff}`);
    check('storage-buffer-count',
      s.storageLen > 0 && s.storageLen <= 8,
      `storageBuffers=${s.storageLen} (lim <=8)`);
  } finally {
    await page.context().close();
  }
  check('no-pageerrors', badLogs(mainLogs).length === 0,
    badLogs(mainLogs).slice(0, 3).join(' | ') || 'clean');

  /* ---- WebGL page: no particle system is ever constructed ---- */
  const glUrl = `${base}/dev/pipe.html?realm=${realm}&shot=hero&seed=aster&count=20000&freeze=1&backend=webgl&particles=rain`;
  const gl = await openPage(browser, glUrl, { width: 1280, height: 720 });
  glLogs = gl.logs;
  try {
    await waitReady(gl.page, 240000);
    const bootErr = await gl.page.evaluate(() => window.__pipe && window.__pipe.error);
    if (bootErr) throw new Error('pipe boot failed: ' + bootErr);
    const g = await gl.page.evaluate(driveWebGL);
    console.log('particles-webgl', JSON.stringify(g));
    check('webgl-skips-particles',
      g.backend === 'webgl2' && g.hasParticles === false && g.retNull === true &&
      g.afterDraw && g.afterDraw.hasParticles === false && g.afterDraw.active === false,
      `backend=${g.backend} has=${g.hasParticles} retNull=${g.retNull} ` +
      `afterDraw=${JSON.stringify(g.afterDraw)}`);
  } finally {
    await gl.page.context().close();
  }
  check('webgl-no-pageerrors', badLogs(glLogs).length === 0,
    badLogs(glLogs).slice(0, 3).join(' | ') || 'clean');
} finally {
  await browser.close();
  await server.close();
}

console.log(failed ? 'PARTICLES-FAIL' : 'PARTICLES-OK');
process.exit(failed ? 1 : 0);
