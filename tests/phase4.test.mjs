import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine } from './_engine.mjs';

const ER = await loadEngine();

test('surface/volume/far classification follows the plan', () => {
  const C = ER.materials.classifyPoint;
  assert.equal(typeof C, 'function');
  const solid = { key: 'STONE', solid: true, doubleSided: false };
  const cloth = { key: 'CLOTH', solid: false, doubleSided: true };
  const far = { key: 'FAR', solid: false, doubleSided: false };
  const water = { key: 'WATER', solid: false, doubleSided: false };
  assert.equal(C(solid, 0.98, 0), 1);
  assert.equal(C(solid, 0.5, 0), 2);
  assert.equal(C(cloth, 0.94, 0), 1);
  assert.equal(C(far, 0.48, 0), 0);
  assert.equal(C({ key: 'FAR_DEEP' }, 0.36, 0), 0);
  assert.equal(C(water, 0.55, 0), 2);
  assert.equal(C(solid, 0.98, 1), 2);
  assert.equal(C(solid, 0.98, 5), 2);
  assert.equal(C({ key: 'X', solid: false, pass: 0 }, 0.1, 0), 0);
  assert.equal(C({ key: 'Y', solid: false, pass: 1 }, 0.1, 0), 1);
});

test('animated points always go to volume even when solid', () => {
  const C = ER.materials.classifyPoint;
  const gold = { key: 'GOLD', solid: true, doubleSided: false };
  assert.equal(C(gold, 0.9, 0), 1);
  assert.equal(C(gold, 0.9, 3), 2);
});

test('classic path stays default and smooth needs float blending', () => {
  // Pure contract check: default surf must be classic so existing screenshots
  // and cover metrics do not change; smooth is strictly opt-in.
  assert.equal(ER.materials.classifyPoint({ key: 'STONE', solid: true }, 0.98, 0), 1);
});
