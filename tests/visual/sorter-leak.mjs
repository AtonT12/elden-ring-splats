/* sorter-leak: rebuilding the cloud with a different count must not
   accumulate GPU resources. Switches count 150k -> 120k -> 150k through
   the real build queue and asserts renderer.info.memory.geometries returns
   to baseline (each rebuild used to leak the sorter buffers + geometry).
   Usage: node tests/visual/sorter-leak.mjs */
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const { server, base } = await startServer();
const browser = await launch();
let failed = 0;
try {
  const { page, ctx } = await openPage(browser,
    `${base}/dev/app.html?realm=erdtree&seed=aster&count=150000&freeze=1&quality=0`, { width: 1280, height: 720 });
  try {
    await waitReady(page, 240000);
    const mem0 = await page.evaluate(() => window.__app.renderer.diagnose().memory);
    console.log('baseline:', JSON.stringify(mem0));
    for (const count of [120000, 150000]) {
      await page.evaluate((c) => window.__app.bus.emit('param', { key: 'count', value: c }), count);
      await page.waitForFunction((c) => window.__app.app.count === c && window.__app.app.state === 'ready',
        count, { timeout: 240000 });
      // count rebuilds debounce 320ms + build time; wait for the new cloud
      await page.waitForFunction((c) => window.__app.renderer.count === c, count, { timeout: 240000 });
      await new Promise((r) => setTimeout(r, 1000));
    }
    const mem1 = await page.evaluate(() => window.__app.renderer.diagnose().memory);
    console.log('after 2 rebuilds:', JSON.stringify(mem1));
    const ok = mem1 && mem0 && mem1.geometries <= mem0.geometries;
    console.log(`${ok ? 'PASS' : 'FAIL'} sorter-leak geometries ${mem0.geometries} -> ${mem1.geometries}`);
    if (!ok) failed = 1;
  } finally {
    await ctx.close();
  }
} finally {
  await browser.close();
  await server.close();
}
process.exitCode = failed;
if (!failed) console.log('SORTER-LEAK-OK');
