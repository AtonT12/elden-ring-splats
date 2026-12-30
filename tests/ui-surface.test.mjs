/* ui-surface.test.mjs — Task 7: new ESM UI shell exposes the legacy
   main.js surface; index.html keeps DOM, links styles, keeps module script. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const ui = await import('../src/ui/ui.js');
const UI = ui.UI;

test('UI exposes the legacy main.js surface', () => {
  for (const k of ['init', 'layout', 'setSeed', 'setCount', 'setRealm',
    'setPixelMode', 'setDither', 'setScaleLabel', 'setCollapsed', 'isCollapsed',
    'setDrawer', 'setQuality', 'setBake',
    'stats', 'showLoading', 'progress', 'debug', 'showContextLost']) {
    assert.equal(typeof UI[k], 'function', 'UI.' + k + ' must be a function');
  }
});

test('UI re-exports the pure layout helpers with identical signatures', async () => {
  const layout = await import('../src/ui/layout.js');
  assert.equal(UI.computeLayout, layout.computeLayout);
  assert.equal(UI.mergeIntent, layout.mergeIntent);
  assert.equal(UI.latestQueue, layout.latestQueue);
  const L = UI.computeLayout({ sw: 1440, sh: 900, pixelArt: false, px: 3, res: { w: 1024, h: 576 } });
  assert.equal(L.cssW, 1440);
  assert.equal(L.cssH, 900);
});

test('index.html keeps DOM, links styles, keeps module script', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('<canvas id="view"'), 'canvas #view must stay');
  assert.ok(html.includes('id="drawer"'), '#drawer must stay');
  assert.ok(html.includes('id="quality-out"'), '#quality-out readout must stay');
  assert.ok(html.includes('id="dock-realms"'), '#dock-realms must stay');
  assert.ok(html.includes('data-realm="lands"'), 'initial data-realm must be lands');
  const dockBtns = (html.match(/class="dock-btn/g) || []).length;
  assert.equal(dockBtns, 4, 'dock must expose exactly 4 region buttons, saw ' + dockBtns);
  const shotBtns = (html.match(/data-shot="(overview|erdtree|limgrave|caelid)"/g) || []).length;
  assert.equal(shotBtns, 8, 'dock 4 + worldtabs 4 data-shot buttons, saw ' + shotBtns);
  assert.ok(!html.includes('id="dock-shots"'), 'old #dock-shots group must be gone');
  assert.ok(html.includes('/src/ui/styles.css'), 'styles must be linked, not inline-only');
  assert.ok(html.includes('<script type="module" src="/src/main.js">'), 'module script must stay');
  assert.ok(!html.includes('fonts.googleapis.com'), 'no CDN font links (self-hosted)');
});

test('styles.css carries the drawer shell rules', () => {
  const css = fs.readFileSync(new URL('../src/ui/styles.css', import.meta.url), 'utf8');
  for (const sel of ['#drawer', '#dock', '#loading', '#context-lost', '.toggle.on', '#view.pixel', '.seg']) {
    assert.ok(css.includes(sel), 'styles.css must contain ' + sel);
  }
});
