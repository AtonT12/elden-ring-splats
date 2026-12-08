/* backend-smoke: WebGL2 fallback over the real app.
   - boot ?backend=webgl&quality=3: backend reports webgl2, tier capped at 2
   - coverStats sane on the CPU-sort path (hole/thin in range, thin>=hole)
   - orderRead is a permutation of the cloud (computeCPU pinned)
   Usage: node tests/visual/backend-smoke.mjs (or npm run backend-check) */
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const { server, base } = await startServer();
const browser = await launch();
let failed = 0;
const check = (name, cond, detail) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`);
  if (!cond) failed = 1;
};
try {
  const { page, logs } = await openPage(browser,
    `${base}/dev/app.html?realm=erdtree&seed=aster&count=50000&freeze=1&backend=webgl&quality=3`,
    { width: 1280, height: 720 });
  try {
    await waitReady(page, 240000);
    const r = await page.evaluate(async () => {
      const app = window.__app, R = app.renderer;
      const out = {
        backend: R.diagnose().backend,
        quality: R.quality,
        spec: [R.maxPx, R.w, R.h]
      };
      const cov = await app.coverStats(app.COVER_ROI.erdtree);
      out.cover = [cov.hole, cov.thin, cov.mean];
      const order = await R.orderRead();
      out.orderLen = order ? order.length : -1;
      let perm = !!order && order.length === R.count;
      if (perm) {
        const seen = new Uint8Array(R.count);
        for (let k = 0; k < order.length; k++) {
          if (order[k] >= R.count) { perm = false; break; }
          seen[order[k]] = 1;
        }
        if (perm) for (let k = 0; k < R.count; k++) {
          if (!seen[k]) { perm = false; break; }
        }
      }
      out.perm = perm;
      return out;
    });
    check('webgl-backend', r.backend === 'webgl2', r.backend);
    check('webgl-tier-cap', r.quality === 2, `quality=${r.quality} spec=${JSON.stringify(r.spec)}`);
    check('webgl-cover-sane',
      r.cover[0] > 0 && r.cover[0] <= 1 && r.cover[1] >= r.cover[0] && r.cover[1] <= 1,
      `hole=${r.cover[0].toFixed(4)} thin=${r.cover[1].toFixed(4)} mean=${r.cover[2].toFixed(4)}`);
    check('webgl-cpu-sort-perm', r.perm === true, `len=${r.orderLen}`);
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
if (!failed) console.log('BACKEND-SMOKE-OK');
