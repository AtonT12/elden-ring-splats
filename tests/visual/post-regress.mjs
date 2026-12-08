/* post-regress: the plan's Review-Focus guards as automated headless checks.
   (a) resize refreshes camera/aspect/res uniforms (stale quat/tanH/aspect
       would misplace the sky sun and warp the frame);
   (b) accumReset() clears accumRT to transparent black on the GPU (k=0);
   (c) viewMode=4 bypasses coverBoost exactly (boost 1.0 vs 2.5 => identical).
   Usage: node tests/visual/post-regress.mjs */
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const { server, base } = await startServer();
const browser = await launch();
let failed = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`);
  if (!ok) failed = 1;
};
try {
  const { page, logs } = await openPage(browser,
    `${base}/dev/app.html?realm=erdtree&seed=aster&count=150000&freeze=1&quality=3`, { width: 1600, height: 900 });
  try {
    await waitReady(page, 240000);
    // (a) resize uniforms
    const a = await page.evaluate(async () => {
      const app = window.__app, R = app.renderer;
      const cam = app.syncCam();
      R.resize(1000, 900);
      R.accumReset();
      for (let k = 0; k < 16; k++) await R.draw(cam, 0, R.w / R.h);
      const T = R.pipe.targets.final, W = T.width, H = T.height;
      const buf = await R.three.readRenderTargetPixelsAsync(T, 0, 0, W, H);
      const u16 = new Uint16Array(buf.buffer, buf.byteOffset, buf.byteLength / 2);
      const cv = (h) => {
        const s = (h & 0x8000) >> 15, e = (h & 0x7c00) >> 10, f = h & 0x03ff;
        if (e === 0 || e === 31) return 0;
        return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
      };
      let s = 0; const n = W * H;
      for (let p = 0; p < n; p += 977) s += cv(u16[p * 4]) + cv(u16[p * 4 + 1]) + cv(u16[p * 4 + 2]);
      return {
        aspect: R.pipe.skyU.uAspect.value, tanH: R.pipe.skyU.uTanH.value,
        res: [R.pipe.compU.uRes.value.x, R.pipe.compU.uRes.value.y],
        w: R.w, h: R.h, mean: s / Math.ceil(n / 977) / 3, k: R.accumK
      };
    });
    check('resize-uniforms', Math.abs(a.aspect - 1000 / 900) < 1e-6 && a.res[0] === 1000 && a.res[1] === 900 &&
      a.w === 1000 && a.h === 900 && a.mean > 0.05 && a.k >= 16,
      JSON.stringify(a));
    // (b) reset clears to transparent black
    const b = await page.evaluate(async () => {
      const R = window.__app.renderer;
      R.accumReset();
      const T = R.pipe.targets.accum;
      const buf = await R.three.readRenderTargetPixelsAsync(T, 0, 0, T.width, T.height);
      const u16 = new Uint16Array(buf.buffer, buf.byteOffset, buf.byteLength / 2);
      let sum = 0; for (let i = 0; i < u16.length; i += 131) sum += u16[i];
      return { k: R.accumK, sum };
    });
    check('accum-reset-clear', b.k === 0 && b.sum === 0, JSON.stringify(b));
    // (c) viewMode=4 ignores coverBoost
    const c = await page.evaluate(async () => {
      const app = window.__app, R = app.renderer;
      const cam = app.syncCam();
      const T = R.pipe.targets.final, W = T.width, H = T.height;
      const cv = (h) => {
        const s = (h & 0x8000) >> 15, e = (h & 0x7c00) >> 10, f = h & 0x03ff;
        if (e === 0 || e === 31) return 0;
        return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
      };
      const fullMean = async () => {
        const buf = await R.three.readRenderTargetPixelsAsync(T, 0, 0, W, H);
        const u16 = new Uint16Array(buf.buffer, buf.byteOffset, buf.byteLength / 2);
        let s = 0; const n = W * H;
        for (let p = 0; p < n; p += 977) s += cv(u16[p * 4]) + cv(u16[p * 4 + 1]) + cv(u16[p * 4 + 2]);
        return s / Math.ceil(n / 977) / 3;
      };
      const run = async (boost) => {
        R.opts.coverBoost = boost; R.coverBoost = boost;
        R.opts.viewMode = 4;
        R.accumReset();
        for (let k = 0; k < 16; k++) await R.draw(cam, 0, R.w / R.h);
        return fullMean();
      };
      const m1 = await run(1.0);
      const m2 = await run(2.5);
      R.opts.viewMode = 0;
      return { m1, m2, diff: Math.abs(m1 - m2) };
    });
    check('viewmode4-boost-bypass', c.diff < 1e-3, JSON.stringify(c));
    const errs = logs.filter((l) => l.includes('pageerror'));
    check('no-pageerrors', errs.length === 0, errs.slice(0, 2).join(' | '));
  } finally {
    await page.context().close();
  }
} finally {
  await browser.close();
  await server.close();
}
process.exitCode = failed;
if (!failed) console.log('POST-REGRESS-OK');
