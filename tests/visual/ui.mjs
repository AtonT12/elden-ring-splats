/* ui.mjs: M1.9 drawer UI over the real app.
   - three viewports (1440x900 / 1024x768 / 390x844) boot, canvas screenshots
   - dock region clicks move the lands camera (app.shot, aria-pressed/active)
   - drawer opens/closes via H key (inert when closed)
   - bus param{quality} changes R.quality (additive bus extension)
   - zero requests to fonts.googleapis.com / fonts.gstatic.com (self-hosted)
   Usage: node tests/visual/ui.mjs (or npm run ui-check) */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const { server, base } = await startServer();
const browser = await launch();
const allRequests = [];
let failed = 0;
const check = (name, cond, detail) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`);
  if (!cond) failed = 1;
};
try {
  const shots = path.resolve('artifacts/ui');
  fs.mkdirSync(shots, { recursive: true });
  for (const [w, h] of [[1440, 900], [1024, 768], [390, 844]]) {
    const { page, ctx, requests } = await openPage(browser,
      `${base}/dev/app.html?realm=lands&seed=aster&count=50000&freeze=1`, { width: w, height: h });
    try {
      await waitReady(page, 240000);
      allRequests.push(...requests);
      const shot = path.join(shots, `${w}x${h}.png`);
      await page.locator('#view').screenshot({ path: shot });
      check(`viewport-${w}x${h}`, fs.existsSync(shot), shot);
    } finally {
      await ctx.close();
    }
  }
  // interaction block on a fresh page
  const { page, ctx, requests } = await openPage(browser,
    `${base}/dev/app.html?realm=lands&seed=aster&count=50000&freeze=1`, { width: 1280, height: 720 });
  try {
    await waitReady(page, 240000);
    allRequests.push(...requests);
    // dock region click moves the lands camera (no rebuild): app.shot +
    // aria-pressed/active track the clicked region
    await page.locator('#dock-realms [data-shot="limgrave"]').click();
    await page.waitForFunction(() => window.__app && window.__app.app.shot === 'limgrave', null, { timeout: 30000 });
    const dock = await page.evaluate(() => ({
      shot: window.__app.app.shot,
      pressed: document.querySelector('#dock-realms [data-shot="limgrave"]').getAttribute('aria-pressed'),
      active: document.getElementById('dock-realms').getAttribute('data-active')
    }));
    check('dock-region-tracks', dock.shot === 'limgrave' && dock.pressed === 'true' && dock.active === 'limgrave', JSON.stringify(dock));
    // keyboard 2 jumps to the erdtree region shot
    await page.keyboard.press('2');
    await page.waitForFunction(() => window.__app && window.__app.app.shot === 'erdtree', null, { timeout: 30000 });
    const keyShot = await page.evaluate(() => window.__app.app.shot);
    check('keyboard-2-erdtree', keyShot === 'erdtree', keyShot);
    // drawer opens/closes via H key
    const closed0 = await page.evaluate(() => document.getElementById('drawer').hasAttribute('inert'));
    await page.keyboard.press('h');
    await page.waitForFunction(() => !document.getElementById('drawer').hasAttribute('inert'), null, { timeout: 10000 });
    const opened = await page.evaluate(() => !document.getElementById('drawer').hasAttribute('inert'));
    await page.keyboard.press('h');
    await page.waitForFunction(() => document.getElementById('drawer').hasAttribute('inert'), null, { timeout: 10000 });
    const closed1 = await page.evaluate(() => document.getElementById('drawer').hasAttribute('inert'));
    check('drawer-h-toggle', closed0 === true && opened && closed1 === true, `${closed0}/${opened}/${closed1}`);
    // bus param{quality} changes the live tier
    const q = await page.evaluate(async () => {
      window.__app.bus.emit('param', { key: 'quality', value: 1 });
      await new Promise((r) => setTimeout(r, 500));
      return window.__app.renderer.quality;
    });
    check('bus-param-quality', q === 1, `quality=${q}`);
    // bake seg switches mode; b key cycles cpu -> gpu -> both (drawer first)
    await page.keyboard.press('h');
    await page.waitForFunction(() => !document.getElementById('drawer').hasAttribute('inert'), null, { timeout: 10000 });
    await page.locator('#bake [data-bake="gpu"]').click();
    await page.waitForFunction(() => window.__app.app.bakePref === 'gpu', null, { timeout: 10000 });
    const bake1 = await page.evaluate(() => ({
      pref: window.__app.app.bakePref,
      out: document.getElementById('bake-out').textContent
    }));
    check('bake-seg-switches', bake1.pref === 'gpu' && bake1.out === 'GPU', JSON.stringify(bake1));
    await page.keyboard.press('b');
    await page.waitForFunction(() => window.__app.app.bakePref === 'both', null, { timeout: 10000 });
    const bake2 = await page.evaluate(() => ({
      pref: window.__app.app.bakePref,
      out: document.getElementById('bake-out').textContent
    }));
    check('bake-b-key-cycles', bake2.pref === 'both' && bake2.out === 'BOTH', JSON.stringify(bake2));
    // worldtab region click (drawer still open) moves the camera too
    await page.locator('.wtab[data-shot="caelid"]').click();
    await page.waitForFunction(() => window.__app && window.__app.app.shot === 'caelid', null, { timeout: 30000 });
    const wtab = await page.evaluate(() => ({
      shot: window.__app.app.shot,
      pressed: document.querySelector('.wtab[data-shot="caelid"]').getAttribute('aria-pressed')
    }));
    check('worldtab-region-tracks', wtab.shot === 'caelid' && wtab.pressed === 'true', JSON.stringify(wtab));
    const errs = [];
    page.on('pageerror', () => {});
    check('drawer-has-quality-readout',
      await page.evaluate(() => !!document.getElementById('quality-out')), 'quality-out');
  } finally {
    await ctx.close();
  }
  const ext = allRequests.filter((u) => u.includes('fonts.googleapis.com') || u.includes('fonts.gstatic.com'));
  check('no-external-fonts', ext.length === 0, ext.slice(0, 3).join(' | '));
} finally {
  await browser.close();
  await server.close();
}
process.exitCode = failed;
if (!failed) console.log('UI-CHECK-OK');
