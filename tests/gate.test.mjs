/* gate.test.mjs — strict vs relaxed coverage limits. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { gateCheck } from '../tests/visual/gate.mjs';

test('strict uses section-2 limits', () => {
  const r = gateCheck({ hole: 0.03, thin: 0.39 }, { hole: 0.0319, thin: 0.3881 }, false);
  assert.equal(r.ok, true);
  assert.equal(r.holeLim, Math.max(0.0319 * 1.5, 0.003));
});

test('relaxed doubles the limits', () => {
  const old = { hole: 0.0319, thin: 0.3881 };
  const strict = gateCheck({ hole: 0.09, thin: 0.80 }, old, false);
  const relaxed = gateCheck({ hole: 0.09, thin: 0.80 }, old, true);
  assert.equal(strict.ok, false);
  assert.equal(relaxed.ok, true);
});

test('relaxed still fails 10x collapses', () => {
  const old = { hole: 0.0319, thin: 0.3881 };
  const r = gateCheck({ hole: 0.319, thin: 3.88 }, old, true);
  assert.equal(r.ok, false);
});
