/* smoke-app: the real app (src/main.js via dev/app.html) boots, measures
   coverage and runs the async bench. Usage: node tests/visual/smoke-app.mjs */
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const BASE_Q = 'realm=lands&seed=aster&count=50000&freeze=1&quality=0&shot=overview';
const EXPECT_COUNT = 50000; // qInt clamps count to [50000, 900000]
const { server, base } = await startServer();
const browser = await launch();
let failed = 0;
try {
  // 1. boot to ready, DOM intact
  {
    const { page, logs } = await openPage(browser, `${base}/dev/app.html?${BASE_Q}`, { width: 1280, height: 720 });
    try {
      await waitReady(page, 240000);
      const dom = await page.evaluate(() => ({
        state: document.body.getAttribute('data-state'),
        drawer: !!document.getElementById('drawer'),
        realmBtns: document.querySelectorAll('#dock-realms .dock-btn').length,
        hasApp: !!window.__app,
        ready: !!(window.__app && window.__app.app.ready),
        realm: window.__app && window.__app.app.realm,
        shot: window.__app && window.__app.app.shot,
        count: window.__app && window.__app.app.count
      }));
      console.log('boot:', JSON.stringify(dom));
      if (dom.state !== 'ready' || !dom.drawer || dom.realmBtns !== 4 || !dom.ready ||
          dom.realm !== 'lands' || dom.shot !== 'overview' || dom.count !== EXPECT_COUNT) {
        throw new Error('boot DOM/ready check failed');
      }
      console.log('BOOT-OK');
    } catch (err) {
      console.log('boot FAILED:', String(err && err.message || err));
      console.log('--- console tail ---\n' + logs.filter((l) => !l.includes('[vite]')).slice(-15).join('\n'));
      failed = 1;
    } finally {
      await page.context().close();
    }
  }
  // 2. cover flow
  if (!failed) {
    const { page, logs } = await openPage(browser, `${base}/dev/app.html?${BASE_Q}&cover=1`, { width: 1280, height: 720 });
    try {
      await waitReady(page, 240000);
      await page.waitForFunction(() => window.__cover && window.__cover.lands, null, { timeout: 240000 });
      const cov = await page.evaluate(() => window.__cover.lands);
      console.log('cover:', JSON.stringify(cov));
      if (!(cov.mean > 0 && cov.mean <= 1 && cov.hole >= 0 && cov.hole <= 1 && cov.thin >= cov.hole)) {
        throw new Error('cover sane check failed');
      }
      console.log('COVER-OK');
    } catch (err) {
      console.log('cover FAILED:', String(err && err.message || err));
      console.log('--- console tail ---\n' + logs.filter((l) => !l.includes('[vite]')).slice(-15).join('\n'));
      failed = 1;
    } finally {
      await page.context().close();
    }
  }
  // 3. bench flow
  if (!failed) {
    const { page, logs } = await openPage(browser, `${base}/dev/app.html?${BASE_Q}&bench=1&benchFrames=20`, { width: 1280, height: 720 });
    try {
      await page.waitForFunction(() => window.__bench, null, { timeout: 240000 });
      const b = await page.evaluate(() => window.__bench);
      console.log('bench:', JSON.stringify({ throughputMs: b.throughputMs, latency: b.latency, sortMs: b.sortMs, backend: b.backend, count: b.count }));
      if (!(b.throughputMs > 0 && b.latency > 0 && b.sortMs >= 0 && b.count === EXPECT_COUNT)) {
        throw new Error('bench fields check failed');
      }
      console.log('BENCH-OK');
    } catch (err) {
      console.log('bench FAILED:', String(err && err.message || err));
      console.log('--- console tail ---\n' + logs.filter((l) => !l.includes('[vite]')).slice(-15).join('\n'));
      failed = 1;
    } finally {
      await page.context().close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
if (!failed) console.log('SMOKE-APP-OK');
process.exitCode = failed;
