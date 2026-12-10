/* M1.5 app-level coverage gate: the REAL app (src/main.js via dev/app.html)
   with the §2 main口径 (internal 1600x900, quality 3, count 150000,
   seed aster, hero shot, freeze=1) measures ?cover=1 through the facade's
   accumRT readback, gated vs baselines/cover-legacy.json.
   M1.6: --quality N[,..] adds the tier dimension (default 0,1,2,3).
   M4.4/M4.9: --quality 4 (Ascended) is accepted; it gates like q3 (strict)
   but ONLY at 150k — the non-150k recorded-only branch below stays q3-only,
   even when 4 is listed (2560x1440 at 50k would be a slow, non-comparable run).
   150k gates every listed tier (q2+q3 strict §2 limits, q0+q1 relaxed x2);
   50k is recorded-only at q3 (legacy-ref comparison).
   Usage: node tests/visual/app-cover.mjs [--realm erdtree] [--counts 50000,150000] [--quality 0,1,2,3] [--quality 4 at 150k only]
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
const REALMS = args.realm ? [args.realm] : ['erdtree', 'limgrave', 'caelid'];
const COUNTS = (args.counts || '50000,150000').split(',').map(Number);
const QUALITIES = (args.quality || '0,1,2,3').split(',').map(Number);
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
    for (const count of COUNTS) {
      /* 50k stays recorded-only at q3 (legacy-ref comparison); tiers gate at 150k.
         M4.9: q4 (Ascended, 2560x1440) is therefore only ever run at 150k —
         at any other count this branch is still exactly [3], so q0-q3
         behaviour is unchanged even if --quality lists 4. */
      const qs = count === 150000 ? QUALITIES : [3];
      for (const q of qs) {
        const key = count === 150000 ? `q${q}` : `q3-${count}`;
        const url = `${base}/dev/app.html?realm=${realm}&seed=aster&count=${count}&shot=hero&freeze=1&quality=${q}${BAKE ? `&bake=${BAKE}` : ''}&cover=1`;
        const { page, ctx, logs } = await openPage(browser, url, { width: 1600, height: 900 });
        try {
          await waitReady(page, 240000);
          await page.waitForFunction((r) => window.__cover && window.__cover[r], realm, { timeout: 240000 });
          const cov = await page.evaluate((r) => window.__cover[r], realm);
          out.cover[realm][key] = cov;
          if (count === 150000) {
            const relaxed = q < 2;
            const { ok, holeLim, thinLim } = gateCheck(cov, gate.realms[realm], relaxed);
            console.log(`${ok ? 'PASS' : 'FAIL'} ${realm} ${count} q${q}${relaxed ? ' (relaxed)' : ''} hole=${cov.hole.toFixed(4)} (lim ${holeLim.toFixed(4)}) thin=${cov.thin.toFixed(4)} (lim ${thinLim.toFixed(4)}) mean=${cov.mean.toFixed(4)}`);
            if (!ok) failed++;
          } else {
            console.log(`INFO ${realm} ${count} q${q} hole=${cov.hole.toFixed(4)} thin=${cov.thin.toFixed(4)} mean=${cov.mean.toFixed(4)} (recorded only)`);
          }
        } catch (err) {
          out.cover[realm][key] = { error: String(err && err.message || err) };
          console.log(`FAIL ${realm} ${count} q${q} ${String(err && err.message || err)}`);
          if (count === 150000) failed++;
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
      `${base}/dev/app.html?realm=erdtree&seed=aster&count=50000&freeze=1&quality=0&backend=webgl`,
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
