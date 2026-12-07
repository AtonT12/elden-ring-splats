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
  assert.ok(html.includes('id="panel"'), '#panel must stay');
  assert.ok(html.includes('id="dock-realms"'), '#dock-realms must stay');
  const realmBtns = (html.match(/data-realm="(erdtree|limgrave|caelid)"/g) || []).length;
  assert.ok(realmBtns >= 6, 'realm buttons (dock 3 + tabs 3) must stay, saw ' + realmBtns);
  assert.ok(html.includes('/src/ui/styles.css'), 'styles must be linked, not inline-only');
  assert.ok(html.includes('<script type="module" src="/src/main.js">'), 'module script must stay');
});

test('styles.css carries the legacy shell rules', () => {
  const css = fs.readFileSync(new URL('../src/ui/styles.css', import.meta.url), 'utf8');
  for (const sel of ['#panel', '#dock', '#loading', '#context-lost', '.toggle.on', '#view.pixel']) {
    assert.ok(css.includes(sel), 'styles.css must contain ' + sel);
  }
});
