/* M1.5 app-level coverage gate: the REAL app (src/main.js via dev/app.html)
   with the §2 main口径 (internal 1600x900, quality 3, seed aster, overview
   shot on the lands map, freeze=1) measures ?cover=1 through the facade's
   accumRT readback, gated vs baselines/cover-legacy.json.
   Defaults: --realm lands, --shot overview, --counts 600000, --quality 0,1,2,3.
   GATE_COUNT (per realm) = realm === 'lands' ? 600000 : 150000: gating/dimensioning
   applies only at count === GATE_COUNT (legacy old-realm gate count if someone
   passes another realm name, though the app always boots lands at --shot);
   every other count is recorded-only at q3. At GATE_COUNT all listed tiers gate
   (q2+q3 strict §2 limits, q0+q1 relaxed x2; q4 accepted and strict like q3).
   --record: at GATE_COUNT with --record, updates realms[realm] in
   baselines/cover-legacy.json from the measured q3 cov (preserving other
   realm keys and the existing format/note keys) and skips the pass/fail gate
   for that run (record-once); normal runs then gate against it.
   Usage: node tests/visual/app-cover.mjs [--realm lands] [--shot overview] [--counts 600000] [--quality 0,1,2,3] [--record]
   Full matrix ≈ 40 min; iterate with --realm/--quality subsets.
   Also boots ?backend=webgl once (asserts ready + webgl2 backend, no pixels). */
import fs from 'node:fs';
import { startServer, launch, openPage, waitReady } from './lib.mjs';
import { gateCheck } from './gate.mjs';

const argv = process.argv.slice(2);
const args = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith('--')) continue;
  const eq = a.indexOf('=');
  if (eq >= 0) args[a.slice(2, eq)] = a.slice(eq + 1);
  else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) { args[a.slice(2)] = argv[++i]; }
  else args[a.slice(2)] = '1';
}
const REALMS = args.realm ? [args.realm] : ['lands'];
const SHOT = args.shot || 'overview';
const COUNTS = (args.counts || '600000').split(',').map(Number);
const QUALITIES = (args.quality || '0,1,2,3').split(',').map(Number);
const RECORD = !!args.record;
const BAKE = args.bake || null;
if (BAKE !== null && BAKE !== 'cpu' && BAKE !== 'gpu' && BAKE !== 'both') {
  console.error(`usage: node tests/visual/app-cover.mjs [--realm R] [--counts a,b] [--quality 0,1,2,3,4] [--bake cpu|gpu|both] (got --bake ${args.bake})`);
  process.exit(2);
}
for (const q of QUALITIES) {
  if (!Number.isInteger(q) || q < 0 || q > 4) {
    console.error(`usage: node tests/visual/app-cover.mjs [--realm R] [--counts a,b] [--quality 0,1,2,3,4] (got --quality ${args.quality})`);
    process.exit(2);
  }
}
for (const c of COUNTS) {
  if (!Number.isInteger(c) || c <= 0) {
    console.error(`usage: node tests/visual/app-cover.mjs [--realm R] [--counts a,b] [--quality 0,1,2,3] (got --counts ${args.counts})`);
    process.exit(2);
  }
}
const gate = JSON.parse(fs.readFileSync('baselines/cover-legacy.json', 'utf8'));

const { server, base } = await startServer();
const browser = await launch();
const out = { capturedAt: new Date().toISOString(), cover: {} };
let failed = 0;
try {
  for (const realm of REALMS) {
    out.cover[realm] = {};
    const GATE_COUNT = realm === 'lands' ? 600000 : 150000;
    for (const count of COUNTS) {
      /* Non-gate counts stay recorded-only at q3 (legacy-ref comparison);
         tiers gate only at GATE_COUNT. q4 (Ascended, 2560x1440) is therefore
         only ever run at GATE_COUNT — at any other count this branch is
         still exactly [3], so q0-q3 behaviour is unchanged even if
         --quality lists 4. */
      const qs = count === GATE_COUNT ? QUALITIES : [3];
      for (const q of qs) {
        const key = count === GATE_COUNT ? `q${q}` : `q3-${count}`;
        const url = `${base}/dev/app.html?realm=lands&seed=aster&count=${count}&shot=${SHOT}&freeze=1&quality=${q}${BAKE ? `&bake=${BAKE}` : ''}&cover=1`;
        const { page, ctx, logs } = await openPage(browser, url, { width: 1600, height: 900 });
        try {
          await waitReady(page, 300000);
          await page.waitForFunction(() => window.__cover && window.__cover.lands, null, { timeout: 600000 });
          const cov = await page.evaluate(() => window.__cover.lands);
          out.cover[realm][key] = cov;
          if (count === GATE_COUNT) {
            if (RECORD) {
              if (q === 3) {
                gate.realms[realm] = { hole: cov.hole, thin: cov.thin, mean: cov.mean, p05: cov.p05, p50: cov.p50 };
                fs.writeFileSync('baselines/cover-legacy.json', JSON.stringify(gate, null, 2) + '\n');
                console.log(`INFO ${realm} ${count} q${q} hole=${cov.hole.toFixed(4)} thin=${cov.thin.toFixed(4)} mean=${cov.mean.toFixed(4)} (recorded baseline; gate skipped)`);
              } else {
                console.log(`INFO ${realm} ${count} q${q} hole=${cov.hole.toFixed(4)} thin=${cov.thin.toFixed(4)} mean=${cov.mean.toFixed(4)} (record mode; gate skipped)`);
              }
            } else {
              const relaxed = q < 2;
              const { ok, holeLim, thinLim } = gateCheck(cov, gate.realms[realm], relaxed);
              console.log(`${ok ? 'PASS' : 'FAIL'} ${realm} ${count} q${q}${relaxed ? ' (relaxed)' : ''} hole=${cov.hole.toFixed(4)} (lim ${holeLim.toFixed(4)}) thin=${cov.thin.toFixed(4)} (lim ${thinLim.toFixed(4)}) mean=${cov.mean.toFixed(4)}`);
              if (!ok) failed++;
            }
          } else {
            console.log(`INFO ${realm} ${count} q${q} hole=${cov.hole.toFixed(4)} thin=${cov.thin.toFixed(4)} mean=${cov.mean.toFixed(4)} (recorded only)`);
          }
        } catch (err) {
          out.cover[realm][key] = { error: String(err && err.message || err) };
          console.log(`FAIL ${realm} ${count} q${q} ${String(err && err.message || err)}`);
          if (count === GATE_COUNT) failed++;
        } finally {
          await ctx.close();
        }
      }
    }
  }
  /* WebGL2 fallback smoke: boots and reports webgl2, never asserts pixels
     (SwiftShader PBO readback is black on first frames — pre-existing). */
  {
    const { page, ctx, logs } = await openPage(browser,
      `${base}/dev/app.html?realm=lands&seed=aster&count=50000&freeze=1&quality=0&backend=webgl`,
      { width: 1280, height: 720 });
    try {
      await waitReady(page, 240000);
      const d = await page.evaluate(() => ({
        backend: window.__app.renderer.diagnose().backend,
        ready: window.__app.app.ready
      }));
      const ok = d.backend === 'webgl2' && d.ready === true;
      console.log(`${ok ? 'PASS' : 'FAIL'} webgl-smoke backend=${d.backend} ready=${d.ready}`);
      if (!ok) failed++;
    } catch (err) {
      console.log(`FAIL webgl-smoke ${String(err && err.message || err)}`);
      failed++;
    } finally {
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
fs.mkdirSync('artifacts/m0', { recursive: true });
fs.writeFileSync('artifacts/m0/app-cover-check.json', JSON.stringify(out, null, 2) + '\n');
console.log(failed ? `FAILED (${failed})` : 'ALL PASS');
process.exit(failed ? 1 : 0);
