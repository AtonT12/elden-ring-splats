/* Runs dev/probe.html headlessly and prints window.__probe.
   Usage: node tests/visual/probe.mjs [query] */
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const query = process.argv[2] || '';
const { server, base } = await startServer();
const browser = await launch();
try {
  const { page, logs } = await openPage(browser, `${base}/dev/probe.html${query ? '?' + query : ''}`, {
    width: 1600, height: 900
  });
  try {
    await waitReady(page, 300000);
  } catch (err) {
    console.log('probe did not reach ready:', String(err && err.message || err));
  }
  const probe = await page.evaluate(() => window.__probe || null);
  console.log(JSON.stringify(probe, null, 2));
  const shotPath = process.argv[3] || 'artifacts/m0/probe.png';
  await page.screenshot({ path: shotPath });
  console.log('screenshot ->', shotPath);
  const tail = logs.filter((l) => !l.includes('[vite]')).slice(-25);
  if (tail.length) console.log('--- console tail ---\n' + tail.join('\n'));
} finally {
  await browser.close();
  await server.close();
}
