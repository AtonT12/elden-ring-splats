/* M0.0 / M0.1 — legacy renderer baselines on THIS machine.
   Coverage: three realms x {50k,150k,300k} at the main gate口径
   (internal 1600x900, quality 3, maxPx 42, solidGain 1.6, coverBoost 1.5).
   Bench: quality 3, 150k, plus one pass-attribution sweep.
   Everything is relative to this machine, so the numbers are only comparable
   against a new-renderer run captured the same way. */
import fs from 'node:fs';
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const MODE = process.argv[2] || 'cover';
const REALMS = ['erdtree', 'limgrave', 'caelid'];
const COUNTS = [50000, 150000, 300000];
const BENCH_FRAMES = Number(process.argv[3] || 20);
const BENCH_SWITCHES = [
  { name: 'baseline', q: '' },
  { name: 'dof=0', q: '&dof=0' },
  { name: 'bloom=0', q: '&bloom=0' },
  { name: 'gain=1.0', q: '&gain=1.0' },
  { name: 'cb=1.0', q: '&cb=1.0' }
];

const { server, base } = await startServer();
const browser = await launch();
const out = { capturedAt: new Date().toISOString(), viewport: [1600, 900], cover: {}, bench: {} };

try {
  /* ---------- coverage ---------- */
  if (MODE === 'cover' || MODE === 'all') for (const realm of REALMS) {
    out.cover[realm] = {};
    for (const count of COUNTS) {
      const url = `${base}/dev/legacy.html?selftest=1&freeze=1&autostart=1&seed=aster&shot=hero` +
        `&quality=3&realm=${realm}&count=${count}`;
      const { page, ctx, logs } = await openPage(browser, url, { width: 1600, height: 900 });
      try {
        await waitReady(page, 240000);
        await page.waitForFunction((r) => window.__cover && window.__cover[r], realm, { timeout: 240000 });
        const row = await page.evaluate((r) => {
          const R = window.ER && window.ER.render && window.ER.render.instance;
          return {
            cover: window.__cover[r],
            internal: R ? [R.w, R.h] : null,
            maxPx: R ? R.maxPx : null,
            solidGain: R ? R.opts.solidGain : null,
            coverBoost: R ? R.opts.coverBoost : null,
            renderer: R ? R.renderer : null,
            splats: R ? R.count : null
          };
        }, realm);
        out.cover[realm][count] = row;
        console.log('cover', realm, count, JSON.stringify(row.cover));
      } catch (err) {
        out.cover[realm][count] = { error: String(err && err.message || err), logs: logs.slice(-6) };
        console.log('cover FAILED', realm, count, String(err && err.message || err));
      } finally {
        await ctx.close();
      }
    }
  }

  /* ---------- bench + pass attribution ---------- */
  if (MODE === 'bench' || MODE === 'all') for (const realm of REALMS) {
    out.bench[realm] = {};
    for (const sw of BENCH_SWITCHES) {
      const url = `${base}/dev/legacy.html?bench=1&benchFrames=${BENCH_FRAMES}&freeze=1&autostart=1&seed=aster&shot=hero` +
        `&quality=3&realm=${realm}&count=150000${sw.q}`;
      const { page, ctx, logs } = await openPage(browser, url, { width: 1600, height: 900 });
      try {
        await waitReady(page, 240000);
        await page.waitForFunction(() => window.__bench, null, { timeout: 600000 });
        const b = await page.evaluate(() => window.__bench);
        out.bench[realm][sw.name] = {
          throughputMs: b.throughputMs, latencyMs: b.latency, cpuMs: b.cpuMs, gpuMs: b.gpuMs,
          sortMs: b.sortMs, genMs: b.genMs, internal: b.internal, renderer: b.renderer, fps: b.fpsThroughput
        };
        console.log('bench', realm, sw.name, b.throughputMs.toFixed(2) + ' ms');
      } catch (err) {
        out.bench[realm][sw.name] = { error: String(err && err.message || err), logs: logs.slice(-6) };
        console.log('bench FAILED', realm, sw.name, String(err && err.message || err));
      } finally {
        await ctx.close();
      }
    }
  }
} finally {
  await browser.close();
  await server.close();
}

fs.mkdirSync('artifacts/m0', { recursive: true });
if (MODE === 'cover' || MODE === 'all') {
  fs.writeFileSync('artifacts/m0/cover-legacy.json', JSON.stringify(out.cover, null, 2) + '\n');
}
if (MODE === 'bench' || MODE === 'all') {
  fs.writeFileSync('artifacts/m0/bench-legacy.json', JSON.stringify(out.bench, null, 2) + '\n');
}

/* the committed gate baseline: main口径 only, 150k */
if (MODE === 'cover' || MODE === 'all') {
  const gate = { capturedAt: out.capturedAt, note: 'legacy renderer, internal 1600x900, quality 3, solidGain 1.6, coverBoost 1.5', realms: {} };
  for (const realm of REALMS) {
    const row = out.cover[realm] && out.cover[realm][150000];
    if (row && row.cover) gate.realms[realm] = row.cover;
  }
  fs.mkdirSync('baselines', { recursive: true });
  fs.writeFileSync('baselines/cover-legacy.json', JSON.stringify(gate, null, 2) + '\n');
  console.log('wrote artifacts/m0/cover-legacy.json and baselines/cover-legacy.json');
}
