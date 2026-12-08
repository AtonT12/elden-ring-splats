/* tiers.test.mjs — Task 1: pure tier table + reducers (no three import). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { TIERS, clampQuality, sortHzFor, autoStep, benchTier, shouldBenchmark } from '../src/render/tiers.js';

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
