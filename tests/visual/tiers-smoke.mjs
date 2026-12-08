/* tiers-smoke: renderer tier wiring over the real app.
   - boot ?quality=0: tier-0 knobs live (maxPx 20, dof/bloom 0)
   - setQuality alone changes knobs but NOT canvas/RT sizes (caller relayouts)
   - user feature switches survive setQuality (no-override contract)
   - R.sort(cam, time, hz): explicit hz recorded; default = tier Hz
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
} finally {
  await browser.close();
  await server.close();
}
process.exitCode = failed;
if (!failed) console.log('TIERS-SMOKE-OK');
