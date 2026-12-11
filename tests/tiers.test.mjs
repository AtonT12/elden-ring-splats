/* tiers.test.mjs — Task 1: pure tier table + reducers (no three import). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { TIERS, clampQuality, sortHzFor, autoStep, benchTier, shouldBenchmark, scaleStep, scaleTargetMs, RENDER_SCALE } from '../src/render/tiers.js';

test('tier table rises monotonically, q0 has no dof/bloom', () => {
  assert.equal(TIERS.length, 5);
  for (let i = 1; i < 5; i++) {
    assert.ok(TIERS[i].w >= TIERS[i - 1].w && TIERS[i].maxPx >= TIERS[i - 1].maxPx);
    assert.ok(TIERS[i].sortHz >= TIERS[i - 1].sortHz);
    assert.ok(TIERS[i].particles >= TIERS[i - 1].particles);
    assert.ok(TIERS[i].aoSamples >= TIERS[i - 1].aoSamples);
    assert.ok(TIERS[i].fogSteps >= TIERS[i - 1].fogSteps);
  }
  assert.equal(TIERS[0].dof, 0);
  assert.equal(TIERS[0].bloom, 0);
});

test('M4.4 tier 4 Ascended row + q0-q3 pass knobs', () => {
  const q4 = TIERS[4];
  assert.equal(q4.w, 2560);
  assert.equal(q4.h, 1440);
  assert.equal(q4.maxPx, 64);
  assert.equal(q4.dof, 1.50);
  assert.equal(q4.bloom, 0.14);
  assert.equal(q4.sortHz, 30);
  assert.equal(q4.gbuf, 1);
  assert.equal(q4.gbufScale, 1.0);
  assert.equal(q4.aoSamples, 16);
  assert.equal(q4.aoRadius, 1.2);
  assert.equal(q4.aoScale, 1.25);
  assert.equal(q4.fog, 1);
  assert.equal(q4.fogSteps, 32);
  assert.equal(q4.bloomMip, 1);
  assert.equal(q4.taa, 'traa');
  assert.equal(q4.dof2, 1);
  assert.equal(q4.ssgi, 1);
  assert.equal(q4.ssr, 1);
  assert.equal(q4.particles, 20000);
  /* perf-ablation2 cut: q3 AO/fog trimmed to free ~10% for M5; q2/q4 untouched. */
  assert.equal(TIERS[2].aoSamples, 4);
  assert.equal(TIERS[2].fogSteps, 0);
  assert.equal(TIERS[3].aoSamples, 6);
  assert.equal(TIERS[3].fogSteps, 12);
  assert.equal(TIERS[3].particles, 12000);
  assert.equal(TIERS[3].gbufScale, 0.5);
  const wantParticles = [0, 2000, 6000, 12000];
  for (let i = 0; i < 4; i++) {
    assert.equal(TIERS[i].gbufScale, 0.5, `q${i} gbufScale`);
    assert.equal(TIERS[i].dof2, 0, `q${i} dof2`);
    assert.equal(TIERS[i].ssgi, 0, `q${i} ssgi`);
    assert.equal(TIERS[i].ssr, 0, `q${i} ssr`);
    assert.equal(TIERS[i].particles, wantParticles[i], `q${i} particles`);
  }
});

test('clampQuality + sortHzFor explicit wins', () => {
  assert.equal(clampQuality(9), 4);
  assert.equal(clampQuality(4), 4);
  assert.equal(clampQuality(-2), 0);
  assert.equal(sortHzFor(0, null), 8);
  assert.equal(sortHzFor(2, null), 15);
  assert.equal(sortHzFor(2, 4), 4);
  assert.equal(sortHzFor(2, ''), 15);
  assert.equal(Object.isFrozen(TIERS), true);
});

test('autoStep drops after >2s low fps (fps<45)', () => {
  var s = { fps: 20, elapsed: 1.0, quality: 2, lowFor: 0, highFor: 0 };
  s = autoStep(s);
  assert.equal(s.action, null);
  s = Object.assign({ fps: 20, elapsed: 1.0, quality: 2 }, s);
  s = autoStep(s);
  /* exactly 2.0s is not >2.0 yet */
  assert.equal(s.action, null);
  assert.equal(s.lowFor, 2.0);
  s = Object.assign({ fps: 20, elapsed: 1.0, quality: 2 }, s);
  s = autoStep(s);
  assert.equal(s.action, 'down');
  /* fps 44 counts as low, fps 45 is the neutral boundary (decays) */
  var lo = autoStep({ fps: 44, elapsed: 1.5, quality: 2, lowFor: 0, highFor: 0 });
  assert.equal(lo.action, null);
  assert.equal(lo.lowFor, 1.5);
  var mid = autoStep({ fps: 45, elapsed: 1.5, quality: 2, lowFor: 1.0, highFor: 1.0 });
  assert.ok(mid.lowFor < 1.0 && mid.highFor < 1.0 && mid.action === null);
});

test('autoStep respects bounds and decays', () => {
  var r = autoStep({ fps: 20, elapsed: 1.5, quality: 0, lowFor: 9, highFor: 0 });
  assert.equal(r.action, null);
  r = autoStep({ fps: 90, elapsed: 1.5, quality: 3, lowFor: 0, highFor: 9 });
  assert.equal(r.action, null);
  /* M4.4: auto selection never raises to tier 4, from 3 or from 4 itself. */
  r = autoStep({ fps: 120, elapsed: 1.5, quality: 4, lowFor: 0, highFor: 99 });
  assert.equal(r.action, null);
  r = autoStep({ fps: 45, elapsed: 1.5, quality: 2, lowFor: 1.0, highFor: 1.0 });
  assert.ok(r.lowFor < 1.0 && r.highFor < 1.0 && r.action === null);
});

test('benchTier thresholds', () => {
  assert.equal(benchTier(2, 30), 1);
  assert.equal(benchTier(2, 5), 3);
  assert.equal(benchTier(2, 12), 2);
  assert.equal(benchTier(0, 30), 0);
  /* M4.4: the startup benchmark never raises to tier 4 either. */
  assert.equal(benchTier(3, 5), 3);
  assert.equal(benchTier(3, 1), 3);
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

test('scaleTargetMs: q0/q1 target 33.3ms, q2/q3/q4 target 16.7ms', () => {
  assert.equal(scaleTargetMs(0), 33.3);
  assert.equal(scaleTargetMs(1), 33.3);
  assert.equal(scaleTargetMs(2), 16.7);
  assert.equal(scaleTargetMs(3), 16.7);
  assert.equal(scaleTargetMs(4), 16.7);
  assert.deepEqual(RENDER_SCALE, { MIN: 0.5, MAX: 1.0, STEP: 0.1 });
});

test('scaleStep drops a notch on sustained slow frames', () => {
  const r = scaleStep({ scale: 1, frameMs: 40, targetMs: 16.7, cooldown: 0, elapsed: 0.6 });
  assert.equal(r.scale, 0.9);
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
