/* Runs dev/min.html and prints window.__min. */
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const { server, base } = await startServer();
const browser = await launch();
try {
  const { page, logs } = await openPage(browser, `${base}/dev/min.html`, { width: 200, height: 200 });
  try { await waitReady(page, 120000); } catch (e) { console.log('not ready:', String(e && e.message || e)); }
  console.log(JSON.stringify(await page.evaluate(() => window.__min || null), null, 2));
  const tail = logs.filter((l) => !l.includes('[vite]')).slice(-20);
  if (tail.length) console.log('--- console tail ---\n' + tail.join('\n'));
} finally {
  await browser.close();
  await server.close();
}
