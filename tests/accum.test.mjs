/* accum.test.mjs — running-average schedule + Halton mirror (pure JS). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { halton, accumWeight, createAccumState } from '../src/render/post/accum.js';

test('halton matches legacy js/render.js halton(i,b)', () => {
  assert.equal(halton(1, 2), 0.5);
  assert.equal(halton(2, 2), 0.25);
  assert.ok(Math.abs(halton(1, 3) - 1 / 3) < 1e-12);
  assert.ok(Math.abs(halton(2, 3) - 2 / 3) < 1e-12);
  assert.ok(Math.abs(halton(3, 2) - 0.75) < 1e-12);
});

test('accumWeight is 1/(k+1) for k<16, frozen at 0 afterwards', () => {
  assert.equal(accumWeight(0), 1);
  assert.equal(accumWeight(1), 0.5);
  assert.equal(accumWeight(15), 1 / 16);
  assert.equal(accumWeight(16), 0);
  assert.equal(accumWeight(99), 0);
});

test('createAccumState counts 0..16 then freezes until reset', () => {
  const s = createAccumState();
  assert.equal(s.k, 0);
  const seen = [];
  for (let i = 0; i < 18; i++) seen.push(s.push());
  assert.deepEqual(seen.slice(0, 3), [1, 0.5, 1 / 3]);
  assert.equal(seen[15], 1 / 16);
  assert.equal(seen[16], 0);
  assert.equal(seen[17], 0);
  assert.equal(s.k, 16);
  s.reset();
  assert.equal(s.k, 0);
  assert.equal(s.push(), 1);
});
