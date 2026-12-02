import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine } from './_engine.mjs';

const ER = loadEngine(['js/ui.js']);
const STAGES = [
  { sw: 1440, sh: 900 },
  { sw: 390, sh: 844 },
  { sw: 1920, sh: 720 }
];
const RES = { w: 1088, h: 680 };
const tick = function () { return new Promise(function (r) { setTimeout(r, 0); }); };

test('computeLayout covers the full stage with an aspect-matched integer buffer', () => {
  assert.equal(typeof ER.ui.computeLayout, 'function');
  for (const stage of STAGES) {
    const L = ER.ui.computeLayout({
      sw: stage.sw, sh: stage.sh, pixelArt: false, px: 3, res: RES
    });
    assert.ok(Number.isInteger(L.iw) && L.iw > 0, 'iw must be a positive integer');
    assert.ok(Number.isInteger(L.ih) && L.ih > 0, 'ih must be a positive integer');
    assert.equal(L.cssW, stage.sw, 'frame must cover the stage width');
    assert.equal(L.cssH, stage.sh, 'frame must cover the stage height');
    assert.ok(Math.abs(L.iw / L.ih - stage.sw / stage.sh) < 0.02,
      'internal aspect must follow the stage');
    assert.ok(L.iw <= RES.w && L.ih <= RES.h, 'buffer must respect the quality cap');
    assert.ok(Number.isFinite(L.scale) && L.scale > 0, 'scale must be finite');
  }
});

test('pixel layout keeps integer blocks and still covers the stage', () => {
  for (const stage of STAGES) {
    for (const px of [2, 3, 5]) {
      const L = ER.ui.computeLayout({
        sw: stage.sw, sh: stage.sh, pixelArt: true, px: px, res: RES
      });
      assert.equal(L.cssW, L.iw * px, 'css width must equal integer blocks');
      assert.equal(L.cssH, L.ih * px, 'css height must equal integer blocks');
      assert.ok(L.cssW >= stage.sw && L.cssH >= stage.sh,
        'pixel frame must cover the stage');
      assert.ok(L.cssW - stage.sw < px && L.cssH - stage.sh < px,
        'pixel frame must not overshoot by a full block');
      assert.ok(Math.abs(L.iw / L.ih - stage.sw / stage.sh) < 0.02,
        'pixel internal aspect must follow the stage');
      assert.equal(L.scale, px);
    }
  }
});

test('layout ignores panel state because the panel floats over the stage', () => {
  const base = { sw: 1440, sh: 900, pixelArt: false, px: 3, res: RES };
  const open = ER.ui.computeLayout(Object.assign({}, base, { panelOpen: true }));
  const closed = ER.ui.computeLayout(Object.assign({}, base, { panelOpen: false }));
  assert.deepEqual(open, closed);
});

test('latest build intent wins and stale results are never applied', async () => {
  assert.equal(typeof ER.ui.latestQueue, 'function');
  const initial = { realm: 'erdtree', seed: 'aster', count: 150000 };
  const runs = [];
  const applied = [];
  const q = ER.ui.latestQueue(
    function (intent, token) {
      return new Promise(function (resolve) {
        runs.push({ intent: Object.assign({}, intent), token: token, resolve: resolve });
      });
    },
    function (result, intent, token) {
      applied.push({ result: result, intent: Object.assign({}, intent), token: token });
    },
    initial
  );

  q.submit({ seed: 'one' });
  q.submit({ seed: 'two' });
  q.submit({ count: 120000 });

  assert.equal(runs.length, 1, 'only one build may run at a time');
  assert.deepEqual(runs[0].intent, { realm: 'erdtree', seed: 'one', count: 150000 });

  runs[0].resolve('stale');
  await tick();
  assert.equal(applied.length, 0, 'stale result must be discarded');
  assert.equal(runs.length, 2, 'the pending intent must start immediately');
  assert.deepEqual(runs[1].intent, { realm: 'erdtree', seed: 'two', count: 120000 },
    'unchanged fields must survive and later fields must override');

  runs[1].resolve('latest');
  await q.whenIdle();
  assert.equal(applied.length, 1);
  assert.equal(applied[0].result, 'latest');
  assert.deepEqual(applied[0].intent, { realm: 'erdtree', seed: 'two', count: 120000 });
  assert.equal(q.state.building, false);
  assert.equal(q.state.pending, null);
});
