/* composite-scale: the composite must sample the MEAN accumulation, not the
   raw 16-frame sum. Draws 1 crisp frame (k=1) vs 16 accumulated frames (k=16)
   of a static scene; the tree-crop means must match (jitter-only difference).
   Catches unsampled uAccumScale on sharpen/bloom neighbor taps (they fire
   ~16x too hot: +12% on the tree crop with the bug, ~2% fixed).
   Usage: node tests/visual/composite-scale.mjs */
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const { server, base } = await startServer();
const browser = await launch();
let failed = 0;
try {
  const { page, ctx } = await openPage(browser,
    `${base}/dev/app.html?realm=erdtree&seed=aster&count=150000&freeze=1&quality=3`, { width: 1600, height: 900 });
  try {
    await waitReady(page, 240000);
    const r = await page.evaluate(async () => {
      const app = window.__app, R = app.renderer;
      const cam = app.syncCam();
      const T = R.pipe.targets.final;
      const cv = (h) => {
        const s = (h & 0x8000) >> 15, e = (h & 0x7c00) >> 10, f = h & 0x03ff;
        if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
        if (e === 31) return 0;
        return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
      };
      const cropMean = async (x0, y0, w, h) => {
        const buf = await R.three.readRenderTargetPixelsAsync(T, x0, y0, w, h);
        const u16 = new Uint16Array(buf.buffer, buf.byteOffset, buf.byteLength / 2);
        let s = 0; const n = w * h;
        for (let p = 0; p < n; p += 7) s += cv(u16[p * 4]) + cv(u16[p * 4 + 1]) + cv(u16[p * 4 + 2]);
        return s / Math.ceil(n / 7) / 3;
      };
      const out = {};
      R.accumReset();
      await R.draw(cam, 0, R.w / R.h);
      out.k1 = R.accumK; out.m1 = await cropMean(600, 150, 400, 350);
      R.accumReset();
      for (let k = 0; k < 16; k++) await R.draw(cam, 0, R.w / R.h);
      out.k16 = R.accumK; out.m16 = await cropMean(600, 150, 400, 350);
      return out;
    });
    console.log(JSON.stringify(r));
    const rel = Math.abs(r.m16 - r.m1) / Math.max(1e-6, r.m1);
    const ok = r.k1 === 1 && r.k16 >= 16 && rel < 0.06;
    console.log(`${ok ? 'PASS' : 'FAIL'} composite-scale k1=${r.k1} k16=${r.k16} relDiff=${rel.toFixed(4)} (lim 0.06)`);
    if (!ok) failed = 1;
  } finally {
    await ctx.close();
  }
} finally {
  await browser.close();
  await server.close();
}
process.exitCode = failed;
if (!failed) console.log('COMPOSITE-SCALE-OK');
