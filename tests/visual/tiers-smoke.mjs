/* tiers-smoke: renderer tier wiring over the real app.
   - boot ?quality=0: tier-0 knobs live (maxPx 20, dof/bloom 0)
   - setQuality alone changes knobs but NOT canvas/RT sizes (caller relayouts)
   - user feature switches survive setQuality (no-override contract)
   - R.sort(cam, time, hz): explicit hz recorded; default = tier Hz
   - boot ?quality=1: auto never fights fixed tier (stays 1)
   - renderScale: setRenderScale halves RTs + resets accum, clamps, survives
     resize, never moves the fixed tier
   - boot ?cover=1: benchmark skipped (didBenchmark false, cover written;
     on SwiftShader the isSoftware leg alone already forces skip, so this
     pins the cover leg only in combination with the unit-tested gate matrix)
   - boot normal: benchmark runs (didBenchmark true)
   - boot ?sortHz=4: loop passes explicit hz (lastSortHz 4); default: tier Hz
   Usage: node tests/visual/tiers-smoke.mjs */
import assert from 'node:assert/strict';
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
    `${base}/dev/app.html?realm=erdtree&seed=aster&count=50000&freeze=1&quality=0`, { width: 1280, height: 720 });
  try {
    await waitReady(page, 240000);
    const r = await page.evaluate(async () => {
      const app = window.__app, R = app.renderer;
      const out = {};
      out.q0 = [R.maxPx, R.qDof, R.qBloom, R.w, R.h, R.quality];
      const cam = app.syncCam();
      R.setQuality(3);
      out.afterSet = [R.maxPx, R.w, R.h];
      R.features.dof = 0;
      R.setQuality(3);
      out.noOverride = [R.qDof, R.features.dof];
      R.sort(cam, 0, 4);
      out.explicitHz = R.lastSortHz;
      R.sort(cam, 0);
      out.tierHz = R.lastSortHz;
      out.spec = R.qualitySpec(2);
      return out;
    });
    check('q0-knobs', JSON.stringify(r.q0.slice(0, 3)) === '[20,0,0]', JSON.stringify(r.q0));
    check('setQuality-no-resize', r.afterSet[0] === 42 && r.afterSet[1] === 640 && r.afterSet[2] === 360, JSON.stringify(r.afterSet));
    check('no-override', r.noOverride[0] === 1.5 && r.noOverride[1] === 0, JSON.stringify(r.noOverride));
    check('sortHz-explicit', r.explicitHz === 4, 'lastSortHz=' + r.explicitHz);
    check('sortHz-tier-default', r.tierHz === 20, 'lastSortHz=' + r.tierHz);
    check('qualitySpec-sortHz', r.spec && r.spec.sortHz === 15, JSON.stringify(r.spec));
    const errs = logs.filter((l) => l.includes('pageerror'));
    check('no-pageerrors', errs.length === 0, errs.slice(0, 2).join(' | '));
  } finally {
    await page.context().close();
  }
  // fixed ?quality=1 never moves, even unpaused with fps forced low
  // (isolates the Q.quality gate from the paused gate)
  {
    const { page, ctx } = await openPage(browser,
      `${base}/dev/app.html?realm=erdtree&seed=aster&count=50000&freeze=1&quality=1`, { width: 1280, height: 720 });
    try {
      await waitReady(page, 240000);
      await page.evaluate(() => { window.__app.app.paused = false; window.__app.app.fps = 0; });
      await new Promise((r) => setTimeout(r, 5000));
      const q = await page.evaluate(() => ({ q: window.__app.renderer.quality, d: window.__app.app.didBenchmark }));
      check('fixed-quality-stays', q.q === 1, JSON.stringify(q));
      check('fixed-skips-benchmark', q.d === false, JSON.stringify(q));
    } finally {
      await ctx.close();
    }
  }
  // default boot: loop-observed sortHz follows the live tier (99% path,
  // no ?sortHz override)
  {
    const { page, ctx } = await openPage(browser,
      `${base}/dev/app.html?realm=erdtree&seed=aster&count=50000&freeze=1`, { width: 1280, height: 720 });
    try {
      await waitReady(page, 240000);
      await new Promise((r) => setTimeout(r, 3000));
      const r = await page.evaluate(() => ({ hz: window.__app.renderer.lastSortHz, q: window.__app.renderer.quality }));
      /* tier Hz table lives in src/render/tiers.js (8/10/15/20); read both sides live so auto-drops stay consistent */
      check('loop-tier-hz-default', r.hz === ({ 0: 8, 1: 10, 2: 15, 3: 20 })[r.q], JSON.stringify(r));
    } finally {
      await ctx.close();
    }
  }
  // ?quality=3 boot pins full internal res (other end of the q0 check)
  {
    const { page, ctx } = await openPage(browser,
      `${base}/dev/app.html?realm=erdtree&seed=aster&count=50000&freeze=1&quality=3`, { width: 1280, height: 720 });
    try {
      await waitReady(page, 240000);
      const r = await page.evaluate(() => ({ w: window.__app.renderer.w, h: window.__app.renderer.h }));
      check('q3-boot-size', r.w === 1600 && r.h === 900, JSON.stringify(r));
    } finally {
      await ctx.close();
    }
  }
  // renderScale (M1.7): setRenderScale resizes RTs + resets accum, clamps to
  // [0.5,1.0], survives relayout, never moves the fixed tier
  {
    const { page, ctx } = await openPage(browser,
      `${base}/dev/app.html?realm=erdtree&seed=aster&count=50000&freeze=1&quality=3`, { width: 1280, height: 720 });
    try {
      await waitReady(page, 240000);
      const r = await page.evaluate(() => {
        const R = window.__app.renderer;
        const out = {};
        R.setRenderScale(0.5);
        out.halved = [R.w, R.h, R.accumK, R.renderScale, R.quality];
        R.resize(1600, 900); // same tier size: scale must persist (no snap to 1.0)
        out.afterRelayout = [R.w, R.h, R.renderScale];
        R.setRenderScale(2);
        out.clamped = [R.w, R.h, R.renderScale];
        return out;
      });
      check('scale-halves-rt', JSON.stringify(r.halved) === '[800,450,0,0.5,3]', JSON.stringify(r.halved));
      check('scale-survives-resize', JSON.stringify(r.afterRelayout) === '[800,450,0.5]', JSON.stringify(r.afterRelayout));
      check('scale-clamps-max', JSON.stringify(r.clamped) === '[1600,900,1]', JSON.stringify(r.clamped));
    } finally {
      await ctx.close();
    }
  }
  // ?cover=1 skips the startup benchmark
  {
    const { page, ctx } = await openPage(browser,
      `${base}/dev/app.html?realm=erdtree&seed=aster&count=50000&freeze=1&cover=1`, { width: 1280, height: 720 });
    try {
      await waitReady(page, 240000);
      await page.waitForFunction(() => window.__cover, null, { timeout: 240000 });
      const b = await page.evaluate(() => window.__app.app.didBenchmark);
      check('cover-skips-benchmark', b === false, 'didBenchmark=' + b);
    } finally {
      await ctx.close();
    }
  }
  // normal boot runs the benchmark; ?sortHz=4 wins over tier default
  // (normal boots skip it on SwiftShader/software, so the body is driven
  // directly here; the skip paths are pinned by unit + cover tests)
  {
    const { page, ctx } = await openPage(browser,
      `${base}/dev/app.html?realm=erdtree&seed=aster&count=50000&freeze=1`, { width: 1280, height: 720 });
    try {
      await waitReady(page, 240000);
      const b = await page.evaluate(async () => {
        await window.__app.runStartupBenchmark();
        return { d: window.__app.app.didBenchmark, q: window.__app.renderer.quality, ms: window.__app.app.didBenchmarkMs };
      });
      check('benchmark-runs', b.d === true && b.q >= 0 && b.q <= 3 && b.ms > 0, JSON.stringify(b));
    } finally {
      await ctx.close();
    }
  }
  {
    const { page, ctx } = await openPage(browser,
      `${base}/dev/app.html?realm=erdtree&seed=aster&count=50000&freeze=1&sortHz=4`, { width: 1280, height: 720 });
    try {
      await waitReady(page, 240000);
      await new Promise((r) => setTimeout(r, 3000));
      const h = await page.evaluate(() => window.__app.renderer.lastSortHz);
      check('sortHz-explicit-wins', h === 4, 'lastSortHz=' + h);
    } finally {
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
process.exitCode = failed;
if (!failed) console.log('TIERS-SMOKE-OK');
