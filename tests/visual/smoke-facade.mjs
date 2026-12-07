/* smoke-facade: the renderer facade boots, draws one presented frame,
   and reports timing. Usage: node tests/visual/smoke-facade.mjs [query] */
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const query = process.argv[2] || 'realm=erdtree&shot=hero&seed=aster&count=20000&freeze=1';
const { server, base } = await startServer();
const browser = await launch();
try {
  const { page, logs } = await openPage(browser, `${base}/dev/pipe.html?${query}`, { width: 1600, height: 900 });
  try {
    await waitReady(page, 240000);
    await page.waitForFunction(() => window.__pipe && window.__pipe.ready, null, { timeout: 240000 });
    const pipe = await page.evaluate(() => window.__pipe);
    console.log(JSON.stringify({ ready: pipe.ready, ms: pipe.ms, mean: pipe.finalMean, count: pipe.count }));
    const r = await page.evaluate(() => window.__R ? window.__R.diagnose() : null);
    console.log('diagnose:', JSON.stringify(r));
    if (!pipe.ready || !(pipe.ms >= 0)) throw new Error('facade smoke failed');
    console.log('SMOKE-OK');
  } catch (err) {
    console.log('smoke FAILED:', String(err && err.message || err));
    console.log('--- console tail ---\n' + logs.filter((l) => !l.includes('[vite]')).slice(-15).join('\n'));
    process.exitCode = 1;
  } finally {
    await browser.close(); await server.close();
  }
} catch (err) {
  console.log('smoke FAILED:', String(err && err.message || err));
  try { await browser.close(); } catch (e) { /* ignore */ }
  try { await server.close(); } catch (e) { /* ignore */ }
  process.exitCode = 1;
}
