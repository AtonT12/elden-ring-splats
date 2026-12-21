/* bake-smoke: M2a gpu bake over the real app.
   - boots ?bake=gpu: scene ready, window.__bakediff present with finite meanAbs/p95
   - two rapid sun changes: only the latest sun is applied (R.skyP.sunDir matches)
   - coverStats sane on the gpu-baked cloud (0<hole<=1, thin>=hole)
   - ?backend=webgl&bake=gpu falls back to cpu (no compute on WebGL)
   - no ?bake at all boots on the gpu path (v4 M2.4 default flip) with a
     hash equal to both explicit ?bake=gpu and the historical cpu hash
   Usage: node tests/visual/bake-smoke.mjs */
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const { server, base } = await startServer();
const browser = await launch();
let failed = 0;
const check = (name, cond, detail) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`);
  if (!cond) failed = 1;
};
try {
  let gpuHash = null, cpuHash = null;
  const { page, logs, ctx } = await openPage(browser,
    `${base}/dev/app.html?realm=lands&shot=erdtree&seed=aster&count=50000&freeze=1&quality=0&bake=gpu&sunAzimuth=150&sunElevation=40`,
    { width: 1280, height: 720 });
  try {
    await waitReady(page, 240000);
    const b = await page.evaluate(() => window.__bakediff || null);
    check('gpu-bakediff', !!b && b.mode === 'gpu' && isFinite(b.meanAbs) && isFinite(b.p95) && b.count === 50000,
      JSON.stringify(b));
    // cpu/gpu hash equality on identical inputs (sun pinned 150/40 on both
    // pages): GPU products must not enter the hash.
    // Pre-one-pass: gpu E706B030 vs cpu 7561CFB8 (RED).
    gpuHash = await page.evaluate(() => window.__app.renderer.cloud.hash);
    {
      const { page: cpuPage, ctx: cpuCtx } = await openPage(browser,
        `${base}/dev/app.html?realm=lands&shot=erdtree&seed=aster&count=50000&freeze=1&quality=0&bake=cpu&sunAzimuth=150&sunElevation=40`,
        { width: 1280, height: 720 });
      try {
        await waitReady(cpuPage, 240000);
        cpuHash = await cpuPage.evaluate(() => window.__app.renderer.cloud.hash);
        check('cpu-gpu-hash-equal', cpuHash === gpuHash, `cpu=${cpuHash} gpu=${gpuHash}`);
      } finally {
        await cpuCtx.close();
      }
    }
    // mask structure on the gpu page diff (gpu mode fills color + mask stats;
    // ao/sh means stay 0 without a CPU reference).
    check('gpu-masks', !!b && b.noAOAoMax < 1e-6 && b.nonShadowShMax < 1e-6,
      `noAOAoMax=${b && b.noAOAoMax} nonShadowShMax=${b && b.nonShadowShMax} noAOCount=${b && b.noAOCount}`);
    // two rapid sun changes: the latest wins (debounced single rebuild) AND
    // the baked cloud actually changes (guards a sun-blind build cache:
    // sky uniforms moving while baked light stays frozen is the bug).
    const sun = await page.evaluate(async () => {
      const hashBefore = window.__app.renderer.cloud.hash;
      const bus = window.__app.bus;
      bus.emit('param', { key: 'sunAzimuth', value: 10 });
      bus.emit('param', { key: 'sunAzimuth', value: 20 });
      await new Promise((r) => setTimeout(r, 8000));
      const R = window.__app.renderer;
      return { sunDir: R.skyP.sunDir, override: window.__app.app.sunOverride, hashBefore, hashAfter: R.cloud.hash };
    });
    const az = Math.atan2(sun.sunDir[0], sun.sunDir[2]) * 180 / Math.PI;
    check('sun-latest-wins', sun.override.azimuth === 20 && Math.abs(az - 20) < 1.0,
      `az=${az.toFixed(2)} override=${JSON.stringify(sun.override)}`);
    check('sun-rebakes-cloud', sun.hashBefore !== sun.hashAfter,
      `hash ${sun.hashBefore} -> ${sun.hashAfter}`);
    const c = await page.evaluate(async () => {
      const app = window.__app;
      return app.coverStats(app.COVER_ROI.lands);
    });
    check('gpu-cover-sane', c.hole > 0 && c.hole <= 1 && c.thin >= c.hole && c.thin <= 1,
      `hole=${c.hole.toFixed(4)} thin=${c.thin.toFixed(4)} mean=${c.mean.toFixed(4)}`);
    const errs = logs.filter((l) => l.includes('pageerror'));
    check('no-pageerrors', errs.length === 0, errs.slice(0, 2).join(' | '));
  } finally {
    await ctx.close();
  }
  // WebGL fallback: bake=gpu must silently stay on cpu
  {
    const { page, ctx } = await openPage(browser,
      `${base}/dev/app.html?realm=lands&shot=erdtree&seed=aster&count=50000&freeze=1&quality=0&backend=webgl&bake=gpu`,
      { width: 1280, height: 720 });
    try {
      await waitReady(page, 240000);
      const b = await page.evaluate(() => ({
        backend: window.__app.renderer.diagnose().backend,
        diff: window.__bakediff || null,
        ready: window.__app.app.ready
      }));
      check('webgl-bake-fallback', b.backend === 'webgl2' && b.diff === null && b.ready === true,
        JSON.stringify({ backend: b.backend, diff: b.diff, ready: b.ready }));
    } finally {
      await ctx.close();
    }
  }
  // Default flip (v4 M2.4): no ?bake param at all must boot on the gpu path
  // (pref gpu AND a gpu-mode bakediff — the pref label alone proves nothing)
  // and land on the same hash as explicit gpu and the historical cpu build
  // (same sun pin 150/40 as both pages above; hash equality across modes is
  // the M2 guarantee this flip rests on).
  {
    const { page, ctx } = await openPage(browser,
      `${base}/dev/app.html?realm=lands&shot=erdtree&seed=aster&count=50000&freeze=1&quality=0&sunAzimuth=150&sunElevation=40`,
      { width: 1280, height: 720 });
    try {
      await waitReady(page, 240000);
      const d = await page.evaluate(() => ({
        pref: window.__app.app.bakePref,
        backend: window.__app.renderer.diagnose().backend,
        diff: window.__bakediff || null,
        hash: window.__app.renderer.cloud.hash
      }));
      check('default-bake-gpu',
        d.pref === 'gpu' && d.backend === 'webgpu' && !!d.diff && d.diff.mode === 'gpu' &&
        d.hash === gpuHash && d.hash === cpuHash,
        `pref=${d.pref} backend=${d.backend} diffMode=${d.diff && d.diff.mode} hash=${d.hash} gpu=${gpuHash} cpu=${cpuHash}`);
    } finally {
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
process.exitCode = failed;
if (!failed) console.log('BAKE-SMOKE-OK');
