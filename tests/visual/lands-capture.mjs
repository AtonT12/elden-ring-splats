/* lands-capture: screenshot harness for the combined lands scene.
   Boots dev/app.html?realm=lands for each requested shot (freeze=1, 1600x900,
   HUD included in the full-page screenshot) and writes <out>/<shot>.png plus
   an <out>/capture.json manifest {capturedAt, count, quality, seed, shots}.
   Defaults: --count=600000 --quality=3 --shots=overview,erdtree,limgrave,caelid
   --out=artifacts/lands --timeout=600000 --seed=aster.
   Optional: --bake=cpu|gpu|both (appended only when given; omitted by default
   so the app uses its real default bake), --cover (also collect
   window.__app.coverStats(window.__app.COVER_ROI.lands) per shot).
   The 16-frame static accumulation is driven explicitly in 4 chunks of 4
   R.draw calls (one page.evaluate per chunk) to avoid long protocol calls.
   Note: on SwiftShader 600k q3, 16 draws can take ~2-4 minutes and the
   default gpu bake adds ~1 min at boot; --bake=cpu --count=150000 is fast
   for iteration.
   Usage: node tests/visual/lands-capture.mjs [--count 600000] [--quality 3]
     [--shots overview,erdtree] [--out artifacts/lands] [--timeout 600000]
     [--seed aster] [--bake cpu|gpu|both] [--cover] */
import fs from 'node:fs';
import { startServer, launch, openPage, waitReady } from './lib.mjs';

/* Supports --key=value and --key value. */
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq >= 0) {
      out[a.slice(2, eq)] = a.slice(eq + 1);
    } else {
      const k = a.slice(2);
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[k] = argv[++i];
      else out[k] = '1';
    }
  }
  return out;
}
const args = parseArgs(process.argv.slice(2));
const COUNT = Number(args.count || 600000);
const QUALITY = Number(args.quality || 3);
const SHOTS = (args.shots || 'overview,erdtree,limgrave,caelid').split(',').map((s) => s.trim()).filter(Boolean);
const OUT = args.out || 'artifacts/lands';
const TIMEOUT = Number(args.timeout || 600000);
const SEED = args.seed || 'aster';
const BAKE = args.bake || null;
const COVER = !!args.cover && args.cover !== '0' && args.cover !== 'false';
if (BAKE !== null && BAKE !== 'cpu' && BAKE !== 'gpu' && BAKE !== 'both') {
  console.error(`usage: node tests/visual/lands-capture.mjs [--bake cpu|gpu|both] (got --bake ${args.bake})`);
  process.exit(2);
}
if (!Number.isInteger(COUNT) || COUNT <= 0 || !Number.isInteger(QUALITY) || QUALITY < 0 || QUALITY > 4 ||
    !Number.isInteger(TIMEOUT) || TIMEOUT <= 0 || SHOTS.length === 0) {
  console.error('usage: node tests/visual/lands-capture.mjs [--count N] [--quality 0..4] [--shots a,b] [--timeout ms]');
  process.exit(2);
}

fs.mkdirSync(OUT, { recursive: true });
const manifest = { capturedAt: new Date().toISOString(), count: COUNT, quality: QUALITY, seed: SEED, shots: {} };
let failed = 0;
const { server, base } = await startServer();
const browser = await launch();
try {
  for (const shot of SHOTS) {
    const reasons = [];
    let info = null;
    const url = `${base}/dev/app.html?realm=lands&shot=${shot}&seed=${SEED}&count=${COUNT}&freeze=1&quality=${QUALITY}${BAKE ? `&bake=${BAKE}` : ''}`;
    const { page, ctx, logs } = await openPage(browser, url, { width: 1600, height: 900 });
    try {
      await waitReady(page, TIMEOUT);
      /* Static accumulation in chunks: reset once (window.__capInit marks it),
         then 4 chunks of 4 draws, collecting accumK after each chunk. */
      const accumChunks = [];
      for (let chunk = 0; chunk < 4; chunk++) {
        const k = await page.evaluate(async () => {
          const app = window.__app, R = app.renderer;
          const cam = app.syncCam();
          if (!window.__capInit) { R.accumReset(); window.__capInit = true; }
          for (let i = 0; i < 4; i++) await R.draw(cam, 0, R.w / R.h);
          return R.accumK;
        });
        accumChunks.push(k);
      }
      await page.screenshot({ path: `${OUT}/${shot}.png`, timeout: 300000 });
      info = await page.evaluate(() => {
        const app = window.__app, R = app.renderer;
        return {
          hash: R.cloud && R.cloud.hash,
          count: R.cloud && R.cloud.count,
          quality: R.quality,
          res: [R.w, R.h],
          shot: app.app.shot,
          realm: app.app.realm,
          accumK: R.accumK,
          backend: R.diagnose().backend,
          genMs: app.app.genMs,
          ready: document.body && document.body.getAttribute('data-state') === 'ready'
        };
      });
      info.accumChunks = accumChunks;
      if (COVER) {
        info.cover = await page.evaluate(async () => {
          const app = window.__app;
          return app.coverStats(app.COVER_ROI.lands);
        });
      }
      info.pageErrors = logs.filter((l) => l.includes('[pageerror]'));
      info.logTail = logs.slice(-20);
      if (!info.ready) reasons.push('state not ready');
      if (info.pageErrors.length) reasons.push(`pageerrors: ${info.pageErrors.slice(0, 2).join(' | ')}`);
      if (!/^[0-9A-F]{8}$/.test(info.hash || '')) reasons.push(`bad hash ${info.hash}`);
      if (info.count !== COUNT) reasons.push(`count ${info.count} !== ${COUNT}`);
      if (info.shot !== shot) reasons.push(`shot ${info.shot} !== ${shot}`);
      if (!(info.accumK >= 16)) reasons.push(`accumK ${info.accumK} < 16`);
    } catch (err) {
      reasons.push(String(err && err.message || err));
      info = {
        error: String(err && err.message || err),
        pageErrors: logs.filter((l) => l.includes('[pageerror]')),
        logTail: logs.slice(-20)
      };
    } finally {
      await ctx.close();
    }
    manifest.shots[shot] = info;
    const ok = reasons.length === 0;
    if (!ok) failed++;
    console.log(ok
      ? `PASS ${shot} hash=${info.hash} count=${info.count} quality=${info.quality} res=${info.res} accumK=${info.accumK} backend=${info.backend} genMs=${info.genMs}`
      : `FAIL ${shot} ${reasons.join('; ')}`);
  }
} finally {
  try { await browser.close(); } finally {
    try { await server.close(); } finally {
      fs.mkdirSync(OUT, { recursive: true });
      fs.writeFileSync(`${OUT}/capture.json`, JSON.stringify(manifest, null, 2) + '\n');
    }
  }
}
console.log(failed ? `FAIL (${failed} shot(s) failed)` : 'PASS (all shots)');
process.exit(failed ? 1 : 0);
