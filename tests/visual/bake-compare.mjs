/* bake-compare: both-mode comparison gate for the active lands scene.
   Boots ?bake=both (lands, 150k, overview, freeze=1, quality 3); the app
   computes window.__bakediff during its one-pass build (CPU reference + GPU
   bake); the harness writes baselines/bake-compare.json
   {measured, threshold} with --record and gates future runs otherwise.
   Mask semantics: color over ALL points, ao over non-noAO points, sh over
   shadow points; masked points must read exactly 1 (noAOAoMax/nonShadowShMax).
   Usage: node tests/visual/bake-compare.mjs [--record]
   (first run, or intentional re-baseline, uses --record). */
import fs from 'node:fs';
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const record = process.argv.includes('--record');
const { server, base } = await startServer();
const browser = await launch();
let failed = 0;
const check = (name, cond, detail) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`);
  if (!cond) failed = 1;
};
try {
  const { page, logs, ctx } = await openPage(browser,
    `${base}/dev/app.html?realm=lands&shot=overview&seed=aster&count=150000&freeze=1&quality=3&bake=both`,
    { width: 1600, height: 900 });
  try {
    await waitReady(page, 240000);
    await page.waitForFunction(() => window.__bakediff && window.__bakediff.mode === 'both', null, { timeout: 240000 });
    const d = await page.evaluate(() => window.__bakediff);
    check('bakediff-present', !!d && d.mode === 'both' && d.count === 150000, JSON.stringify(d));
    const sane = d && isFinite(d.meanAbs) && isFinite(d.p95) && isFinite(d.aoMean) && isFinite(d.shMean) && d.excludedFAR > 0;
    check('bakediff-sane', sane, `meanAbs=${d && d.meanAbs} p95=${d && d.p95} aoMean=${d && d.aoMean} shMean=${d && d.shMean} excludedFAR=${d && d.excludedFAR}`);
    // mask structure: masked points must read exactly 1, and the noAO
    // aperture must match the counted noAO points (not just excludedFAR>0).
    check('mask-noAOAoMax', d && isFinite(d.noAOAoMax) && d.noAOAoMax < 1e-6, `noAOAoMax=${d && d.noAOAoMax}`);
    check('mask-nonShadowShMax', d && isFinite(d.nonShadowShMax) && d.nonShadowShMax < 1e-6, `nonShadowShMax=${d && d.nonShadowShMax}`);
    check('mask-counts', d && d.excludedFAR > 0 && d.excludedFAR === d.noAOCount,
      `excludedFAR=${d && d.excludedFAR} noAOCount=${d && d.noAOCount} shadowCount=${d && d.shadowCount}`);
    const path = 'baselines/bake-compare.json';
    let base2 = null;
    try { base2 = JSON.parse(fs.readFileSync(path, 'utf8')); } catch (e) { /* first run */ }
    if (record || !base2) {
      const threshold = {
        meanAbs: d.meanAbs + 0.01,
        p95: d.p95 + 0.03,
        aoMean: d.aoMean + 0.02,
        shMean: d.shMean + 0.02
      };
      fs.writeFileSync(path, JSON.stringify({
        capturedAt: new Date().toISOString(),
        realm: 'lands', count: 150000,
        measured: {
          meanAbs: d.meanAbs, p95: d.p95, aoMean: d.aoMean, shMean: d.shMean,
          excludedFAR: d.excludedFAR, noAOCount: d.noAOCount, shadowCount: d.shadowCount,
          noAOAoMax: d.noAOAoMax, nonShadowShMax: d.nonShadowShMax
        },
        threshold: threshold,
        note: 'mask-aware: color over ALL points, ao over non-noAO, sh over shadow points (SwiftShader, single machine); re-measure deliberately with --record'
      }, null, 2) + '\n');
      console.log(`INFO wrote ${path}`);
    } else {
      const t = base2.threshold;
      const ok = d.meanAbs <= t.meanAbs && d.p95 <= t.p95 && d.aoMean <= t.aoMean && d.shMean <= t.shMean;
      check('bake-compare-gate', ok,
        `meanAbs ${d.meanAbs.toFixed(4)}<=${t.meanAbs.toFixed(4)}, p95 ${d.p95.toFixed(4)}<=${t.p95.toFixed(4)}, ao ${d.aoMean.toFixed(4)}<=${t.aoMean.toFixed(4)}, sh ${d.shMean.toFixed(4)}<=${t.shMean.toFixed(4)}`);
      const mok = d.noAOAoMax < 1e-6 && d.nonShadowShMax < 1e-6 && d.excludedFAR > 0 && d.excludedFAR === d.noAOCount;
      check('bake-compare-masks', mok,
        `noAOAoMax ${d.noAOAoMax} <1e-6, nonShadowShMax ${d.nonShadowShMax} <1e-6, excludedFAR ${d.excludedFAR}===noAOCount ${d.noAOCount}`);
    }
    const errs = logs.filter((l) => l.includes('pageerror'));
    check('no-pageerrors', errs.length === 0, errs.slice(0, 2).join(' | '));
  } finally {
    await ctx.close();
  }
} finally {
  await browser.close();
  await server.close();
}
process.exitCode = failed;
if (!failed) console.log('BAKE-COMPARE-OK');
