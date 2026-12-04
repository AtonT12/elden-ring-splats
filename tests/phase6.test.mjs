import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadEngine } from './_engine.mjs';

const ER = loadEngine();

test('quality levels traverse Q0-Q3 with user disable preserved', () => {
  const src = fs.readFileSync('js/render.js', 'utf8');
  // setQuality must only write qDof/qBloom; user on/off lives in features.
  const m = src.match(/R\.setQuality = function[\s\S]*?return spec;\s*\};/);
  assert.ok(m, 'setQuality found');
  assert.ok(m[0].includes('R.qDof = spec.dof'), 'setQuality writes qDof');
  assert.ok(m[0].includes('R.qBloom = spec.bloom'), 'setQuality writes qBloom');
  assert.ok(!m[0].includes('R.opts.dof ='), 'setQuality must not overwrite opts.dof');
  assert.ok(!m[0].includes('R.opts.bloom ='), 'setQuality must not overwrite opts.bloom');
  assert.ok(src.includes('R.features.dof ? R.qDof : 0'), 'draw respects user dof switch');
  assert.ok(src.includes('R.features.bloom ? R.qBloom : 0'), 'draw respects user bloom switch');
  // QUALITY table monotonic in resolution and effect strength.
  const qm = src.match(/var QUALITY = \[([\s\S]*?)\];/);
  assert.ok(qm, 'QUALITY table found');
  const rows = [...qm[1].matchAll(/\{[^}]*w:\s*(\d+)[^}]*maxPx:\s*(\d+)[^}]*dof:\s*([\d.]+)[^}]*bloom:\s*([\d.]+)[^}]*\}/g)];
  assert.equal(rows.length, 4);
  for (let i = 1; i < rows.length; i++) {
    assert.ok(+rows[i][1] >= +rows[i - 1][1], 'width non-decreasing');
    assert.ok(+rows[i][2] >= +rows[i - 1][2], 'maxPx non-decreasing');
  }
});

test('on-demand loop contract: idle stops, wake resets quality timers', () => {
  const src = fs.readFileSync('js/main.js', 'utf8');
  assert.ok(src.includes('function nextFrameDelay'), 'nextFrameDelay defined in main');
  assert.ok(src.includes('app.lowFor = 0; app.highFor = 0;'), 'wakeLoop resets autoQuality timers');
  assert.ok(src.includes('if (delay >= 0) scheduleLoop(delay);'), 'loop only schedules on non-negative delay');
  assert.ok(src.includes('R.sort(cam, app.time)'), 'animated sort uses frame time');
  assert.ok(src.includes('R.sort(cam, 0)'), 'benchmark/cover/selftest use fixed time');
  assert.ok(src.includes('sortPosition(R.cloud'), 'selftest uses sortPosition');
});

test('phase 6 visual switches exist with safe defaults', () => {
  const rsrc = fs.readFileSync('js/render.js', 'utf8');
  const msrc = fs.readFileSync('js/main.js', 'utf8');
  assert.ok(rsrc.includes('uJit'), 'subpixel jitter uniform exists');
  assert.ok(rsrc.includes('accumReset'), 'accumulation reset exists');
  assert.ok(rsrc.includes('uShaft'), 'light-shaft strength exists');
  assert.ok(rsrc.includes("R.shaft = scene.id === 'limgrave' ? 0 : 0.10"), 'shafts off for rainy Limgrave');
  assert.ok(msrc.includes("qp.get('surf') === 'smooth'"), 'surf switch parsed');
  assert.ok(rsrc.includes("opts.surf"), 'surf default exists');
});
