/* tiers.test.mjs — Task 1: pure tier table + reducers (no three import). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { TIERS, clampQuality, sortHzFor, autoStep, benchTier, shouldBenchmark, scaleStep, scaleTargetMs, RENDER_SCALE } from '../src/render/tiers.js';

test('tier table rises monotonically, q0 has no dof/bloom', () => {
  assert.equal(TIERS.length, 4);
  for (let i = 1; i < 4; i++) {
    assert.ok(TIERS[i].w >= TIERS[i - 1].w && TIERS[i].maxPx >= TIERS[i - 1].maxPx);
    assert.ok(TIERS[i].sortHz >= TIERS[i - 1].sortHz);
  }
  assert.equal(TIERS[0].dof, 0);
  assert.equal(TIERS[0].bloom, 0);
});

test('clampQuality + sortHzFor explicit wins', () => {
  assert.equal(clampQuality(9), 3);
  assert.equal(clampQuality(-2), 0);
  assert.equal(sortHzFor(0, null), 8);
  assert.equal(sortHzFor(2, null), 15);
  assert.equal(sortHzFor(2, 4), 4);
  assert.equal(sortHzFor(2, ''), 15);
  assert.equal(Object.isFrozen(TIERS), true);
});

test('autoStep drops after 3s low fps', () => {
  var s = { fps: 20, elapsed: 1.5, quality: 2, lowFor: 0, highFor: 0 };
  s = autoStep(s);
  assert.equal(s.action, null);
  s = Object.assign({ fps: 20, elapsed: 1.5, quality: 2 }, s);
  s = autoStep(s);
  assert.equal(s.action, null);
  s = Object.assign({ fps: 20, elapsed: 1.5, quality: 2 }, s);
  s = autoStep(s);
  assert.equal(s.action, 'down');
});

test('autoStep respects bounds and decays', () => {
  var r = autoStep({ fps: 20, elapsed: 1.5, quality: 0, lowFor: 9, highFor: 0 });
  assert.equal(r.action, null);
  r = autoStep({ fps: 90, elapsed: 1.5, quality: 3, lowFor: 0, highFor: 9 });
  assert.equal(r.action, null);
  r = autoStep({ fps: 45, elapsed: 1.5, quality: 2, lowFor: 1.0, highFor: 1.0 });
  assert.ok(r.lowFor < 1.0 && r.highFor < 1.0 && r.action === null);
});

test('benchTier thresholds', () => {
  assert.equal(benchTier(2, 30), 1);
  assert.equal(benchTier(2, 5), 3);
  assert.equal(benchTier(2, 12), 2);
  assert.equal(benchTier(0, 30), 0);
});

test('shouldBenchmark gate', () => {
  const open = { first: true, quality: null, bench: false, cover: false, isSoftware: false };
  assert.equal(shouldBenchmark(open), true);
  assert.equal(shouldBenchmark(Object.assign({}, open, { quality: 2 })), false);
  assert.equal(shouldBenchmark(Object.assign({}, open, { bench: true })), false);
  assert.equal(shouldBenchmark(Object.assign({}, open, { cover: true })), false);
  assert.equal(shouldBenchmark(Object.assign({}, open, { isSoftware: true })), false);
  assert.equal(shouldBenchmark(Object.assign({}, open, { first: false })), false);
});

test('scaleTargetMs: q0/q1 target 33.3ms, q2/q3 target 16.7ms', () => {
  assert.equal(scaleTargetMs(0), 33.3);
  assert.equal(scaleTargetMs(1), 33.3);
  assert.equal(scaleTargetMs(2), 16.7);
  assert.equal(scaleTargetMs(3), 16.7);
  assert.deepEqual(RENDER_SCALE, { MIN: 0.5, MAX: 1.0, STEP: 0.05 });
});

test('scaleStep drops a notch on sustained slow frames', () => {
  const r = scaleStep({ scale: 1, frameMs: 40, targetMs: 16.7, cooldown: 0, elapsed: 0.6 });
  assert.equal(r.scale, 0.95);
  assert.equal(r.cooldown, 0.5);
});

test('scaleStep clamps at MIN and MAX', () => {
  const lo = scaleStep({ scale: 0.5, frameMs: 40, targetMs: 16.7, cooldown: 0, elapsed: 0.6 });
  assert.equal(lo.scale, 0.5);
  const hi = scaleStep({ scale: 1, frameMs: 8, targetMs: 16.7, cooldown: 0, elapsed: 0.6 });
  assert.equal(hi.scale, 1.0);
});

test('scaleStep holds during cooldown and decrements it', () => {
  const r = scaleStep({ scale: 0.8, frameMs: 40, targetMs: 16.7, cooldown: 0.4, elapsed: 0.3 });
  assert.equal(r.scale, 0.8);
  assert.ok(Math.abs(r.cooldown - 0.1) < 1e-9);
});
