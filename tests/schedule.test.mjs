import test from 'node:test';
import assert from 'node:assert/strict';
import { frameDelayInputs, nextFrameDelay } from '../src/core/schedule.js';

const delay = (overApp, overCam, overR) => nextFrameDelay(frameDelayInputs(
  Object.assign({ paused: false, dirtySort: false, needsDraw: false, forceDraw: false }, overApp || {}),
  Object.assign({ auto: true, tween: null, vYaw: 0, vPitch: 0, tDist: 20, dist: 20 }, overCam || {}),
  Object.assign({ opts: { animate: 0 }, isSoftware: false }, overR || {})
));

test('frameDelayInputs is exported as a pure mapping', () => {
  assert.equal(typeof frameDelayInputs, 'function');
  const inputs = frameDelayInputs(
    { paused: true, dirtySort: true, needsDraw: false, forceDraw: false },
    { auto: true, tween: null, vYaw: 0.2, vPitch: 0, tDist: 21, dist: 20 },
    { opts: { animate: 1 }, isSoftware: false }
  );
  assert.deepEqual(inputs, {
    animating: false, auto: false, tween: false,
    vYaw: 0.2, vPitch: 0, distDelta: 1,
    dirtySort: true, needsDraw: false, forceDraw: false,
    isSoftware: false
  });
});

test('paused idle stops the on-demand loop (regression: auto-orbit busy-spin)', () => {
  assert.equal(delay(), 0, 'unpaused auto-orbit keeps the loop alive');
  assert.equal(delay({ paused: true }), -1, 'paused auto-orbit must STOP (was 0 = busy-spin)');
  assert.equal(delay({ paused: true }, { auto: false }), -1, 'paused idle with auto off stops');
  assert.equal(delay({ paused: true, needsDraw: true }), 0, 'paused still redraws pending work');
  assert.equal(delay({ paused: true, dirtySort: true }), 0, 'paused still drains sort flag');
  assert.equal(delay({ paused: true }, { tween: true }), 0, 'paused tween (reset) keeps drawing');
  assert.equal(delay({ paused: true }, {}, { isSoftware: true }), -1, 'software path also stops when paused');
  assert.equal(delay({}, {}, { isSoftware: true }), 420, 'software auto-orbit cadence unchanged');
});
