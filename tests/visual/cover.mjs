/* M1.3 coverage gate: new WebGPU splat pipeline vs legacy baselines.
   Usage: node tests/visual/cover.mjs [--realm erdtree] [--counts 50000,150000]
   150k is the hard gate vs baselines/cover-legacy.json (§2: hole ≤ max(old*1.5,0.003),
   thin ≤ max(old*1.15,old+0.01)). 50k is recorded vs artifacts/m0/cover-legacy.json (warn-only).
   The probe URL pins cutoff=2.95&kernel2d=0.3 (production defaults) so a future
   default edit cannot silently move the gate, and includes sort to mirror the
   legacy order of operations (sort then draw). */
import fs from 'node:fs';
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)=(.*)$/);
  return m ? [m[1], m[2]] : [a.replace(/^--/, ''), '1'];
}));
const REALMS = args.realm ? [args.realm] : ['erdtree', 'limgrave', 'caelid'];
const COUNTS = (args.counts || '50000,150000').split(',').map(Number);
const gate = JSON.parse(fs.readFileSync('baselines/cover-legacy.json', 'utf8'));
let legacy50k = null;
try { legacy50k = JSON.parse(fs.readFileSync('artifacts/m0/cover-legacy.json', 'utf8')); } catch { /* warn-only */ }

const { server, base } = await startServer();
const browser = await launch();
const out = { capturedAt: new Date().toISOString(), cover: {} };
let failed = 0;
try {
  for (const realm of REALMS) {
    out.cover[realm] = {};
    for (const count of COUNTS) {
      const url = `${base}/dev/probe.html?realm=${realm}&count=${count}&cutoff=2.95&kernel2d=0.3&only=coverage,warmup,sort`;
      const { page, ctx, logs } = await openPage(browser, url, { width: 1600, height: 900 });
      try {
        await waitReady(page, 240000);
        const cov = await page.evaluate(() => window.__probe && window.__probe.steps && window.__probe.steps.coverage);
        if (!cov || typeof cov.hole !== 'number') {
          const probe = await page.evaluate(() => window.__probe && window.__probe.steps);
          console.log(`ERROR ${realm} ${count} no coverage reading (steps=${JSON.stringify(probe && Object.keys(probe || {}))})`);
          if (count === 150000) failed++;
          continue;
        }
        out.cover[realm][count] = cov;
        if (count === 150000) {
          const old = gate.realms[realm];
          const holeLim = Math.max(old.hole * 1.5, 0.003);
          const thinLim = Math.max(old.thin * 1.15, old.thin + 0.01);
          const ok = cov.hole <= holeLim && cov.thin <= thinLim;
          console.log(`${ok ? 'PASS' : 'FAIL'} ${realm} ${count} hole=${cov.hole.toFixed(4)} (lim ${holeLim.toFixed(4)}) thin=${cov.thin.toFixed(4)} (lim ${thinLim.toFixed(4)}) mean=${cov.mean.toFixed(4)}`);
          if (!ok) failed++;
        } else {
          const ref = legacy50k && legacy50k[realm] && legacy50k[realm][count] && legacy50k[realm][count].cover;
          const note = ref ? ` ref hole=${ref.hole.toFixed(4)} thin=${ref.thin.toFixed(4)}` : ' (no 50k ref, recorded only)';
          console.log(`INFO ${realm} ${count} hole=${cov.hole.toFixed(4)} thin=${cov.thin.toFixed(4)} mean=${cov.mean.toFixed(4)}${note}`);
        }
      } catch (err) {
        out.cover[realm][count] = { error: String(err && err.message || err), logs: logs.slice(-6) };
        console.log(`FAIL ${realm} ${count} ${String(err && err.message || err)}`);
        if (count === 150000) failed++;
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
fs.writeFileSync('artifacts/m0/cover-check.json', JSON.stringify(out, null, 2) + '\n');
console.log('wrote artifacts/m0/cover-check.json');
process.exit(failed ? 1 : 0);
