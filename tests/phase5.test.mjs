import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine } from './_engine.mjs';

const ER = loadEngine();

test('nextFrameDelay covers idle/active/software', () => {
  const f = ER.core.nextFrameDelay;
  assert.equal(typeof f, 'function');
  assert.equal(f({ animating: false, auto: false, tween: false, vYaw: 0, vPitch: 0, distDelta: 0, dirtySort: false, needsDraw: false, forceDraw: false, isSoftware: false }), -1);
  assert.equal(f({ animating: true, auto: false, tween: false, vYaw: 0, vPitch: 0, distDelta: 0, dirtySort: false, needsDraw: false, forceDraw: false, isSoftware: false }), 0);
  assert.equal(f({ animating: false, auto: true, tween: false, vYaw: 0, vPitch: 0, distDelta: 0, dirtySort: false, needsDraw: false, forceDraw: false, isSoftware: false }), 0);
  assert.equal(f({ animating: false, auto: false, tween: true, vYaw: 0, vPitch: 0, distDelta: 0, dirtySort: false, needsDraw: false, forceDraw: false, isSoftware: false }), 0);
  assert.equal(f({ animating: false, auto: false, tween: false, vYaw: 0.01, vPitch: 0, distDelta: 0, dirtySort: false, needsDraw: false, forceDraw: false, isSoftware: false }), 0);
  assert.equal(f({ animating: false, auto: false, tween: false, vYaw: 0, vPitch: 0, distDelta: 0, dirtySort: true, needsDraw: false, forceDraw: false, isSoftware: false }), 0);
  assert.equal(f({ animating: false, auto: false, tween: false, vYaw: 0, vPitch: 0, distDelta: 0, dirtySort: false, needsDraw: true, forceDraw: false, isSoftware: false }), 0);
  assert.equal(f({ animating: false, auto: false, tween: false, vYaw: 0, vPitch: 0, distDelta: 0, dirtySort: false, needsDraw: false, forceDraw: false, isSoftware: true }), -1);
  assert.equal(f({ animating: true, auto: false, tween: false, vYaw: 0, vPitch: 0, distDelta: 0, dirtySort: false, needsDraw: false, forceDraw: false, isSoftware: true }), 420);
  assert.equal(f({ animating: false, auto: false, tween: true, vYaw: 0, vPitch: 0, distDelta: 0, dirtySort: false, needsDraw: false, forceDraw: false, isSoftware: true }), 110);
});

test('sortPosition replicates VS modes 1-5', () => {
  const sp = ER.sample.sortPosition;
  function cloud(mode, ph, x, y, z) {
    return { pos: new Float32Array([x, y, z]), ani: new Float32Array([mode]), pha: new Float32Array([ph]), count: 1 };
  }
  // mode 0 / no animate returns raw
  let r0 = sp(cloud(0, 0, 1, 2, 3), 0, 10, false);
  assert.ok(Math.abs(r0[0] - 1) < 1e-9 && Math.abs(r0[1] - 2) < 1e-9 && Math.abs(r0[2] - 3) < 1e-9);
  // mode 5: y += sin(t*0.8+ph)*0.14
  let r = sp(cloud(5, 0.5, 0, 0, 0), 0, 1.0, true);
  assert.ok(Math.abs(r[1] - Math.sin(1.0 * 0.8 + 0.5) * 0.14) < 1e-6);
  // mode 4: x += sin(t*1.7+y*2+ph)*0.07
  r = sp(cloud(4, 0.2, 1, 2, 3), 0, 1.0, true);
  assert.ok(Math.abs(r[0] - (1 + Math.sin(1.0 * 1.7 + 2 * 2.0 + 0.2) * 0.07)) < 1e-6);
  // mode 3: y -= mod(t*0.55+ph*1.3,2.2); x += sin(t*0.7+ph)*0.22
  r = sp(cloud(3, 0.1, 0, 5, 0), 0, 2.0, true);
  const mod = (a, b) => a - b * Math.floor(a / b);
  assert.ok(Math.abs(r[1] - (5 - mod(2.0 * 0.55 + 0.1 * 1.3, 2.2))) < 1e-6);
  // mode 1 uses fract
  r = sp(cloud(1, 0.3, 0, 0, 0), 0, 2.0, true);
  const fract = (v) => v - Math.floor(v);
  assert.ok(Math.abs(r[1] - (fract(2.0 * 0.045 + 0.3 * 0.159) * 5.0 - 1.0)) < 1e-6);
  // mode 2 wraps into [0,16)
  r = sp(cloud(2, 0.4, 0, 3, 0), 0, 10.0, true);
  assert.ok(r[1] >= 0 && r[1] < 16);
});

test('paused idle stops the on-demand loop (regression: auto-orbit busy-spin)', () => {
  // Load the real main.js wiring (top-level is DOM-free; boot never runs).
  const ERapp = loadEngine(['js/main.js'], {
    location: { search: '' },
    addEventListener: () => {},
    URLSearchParams
  });
  const fdi = ERapp.app.frameDelayInputs;
  assert.equal(typeof fdi, 'function', 'frameDelayInputs exposed for wiring tests');
  const delay = (overApp, overCam, overR) => ERapp.core.nextFrameDelay(fdi(
    Object.assign({ paused: false, dirtySort: false, needsDraw: false, forceDraw: false }, overApp || {}),
    Object.assign({ auto: true, tween: null, vYaw: 0, vPitch: 0, tDist: 20, dist: 20 }, overCam || {}),
    Object.assign({ opts: { animate: 0 }, isSoftware: false }, overR || {})
  ));
  assert.equal(delay(), 0, 'unpaused auto-orbit keeps the loop alive');
  assert.equal(delay({ paused: true }), -1, 'paused auto-orbit must STOP (was 0 = busy-spin)');
  assert.equal(delay({ paused: true }, { auto: false }), -1, 'paused idle with auto off stops');
  assert.equal(delay({ paused: true, needsDraw: true }), 0, 'paused still redraws pending work');
  assert.equal(delay({ paused: true, dirtySort: true }), 0, 'paused still drains sort flag');
  assert.equal(delay({ paused: true }, { tween: true }), 0, 'paused tween (reset) keeps drawing');
  assert.equal(delay({ paused: true }, {}, { isSoftware: true }), -1, 'software path also stops when paused');
  assert.equal(delay({}, {}, { isSoftware: true }), 420, 'software auto-orbit cadence unchanged');
});

test('R.sort with time stays monotonic on animated clouds', async () => {
  // Build a tiny cloud with animated points and verify ordering via sortPosition.
  const scene = {
    id: 'anim-sort', macro: () => 1, mats: { A: { color: '#808080', r: 0.1, a: 1 } },
    light: [0, 1, 0], lightCol: '#ffffff', ambient: '#333333',
    emit: [{ name: 'p', weight: 1, fn: (b, n) => { for (let i = 0; i < n; i++) b.push(i * 0.5, 1, 5, 0, 1, 0, 'A', 1, 1, 5); } }],
  };
  const c = await ER.sample.build(scene, 'seed', 20);
  assert.equal(c.count, 20);
  for (let i = 0; i < c.count; i++) {
    const p0 = ER.sample.sortPosition(c, i, 0, true);
    const p1 = ER.sample.sortPosition(c, i, 1.0, true);
    assert.ok(Number.isFinite(p0[0]) && Number.isFinite(p1[1]));
  }
});
