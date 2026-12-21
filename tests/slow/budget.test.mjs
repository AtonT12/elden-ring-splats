import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine } from '../_engine.mjs';

const ER = await loadEngine();

test('all production emitters satisfy the 3 percent budget contract at 75k', async () => {
  for (const id of ['erdtree', 'limgrave', 'caelid', 'lands']) {
    const s = ER.sdf.scenes[id];
    for (const count of [75000]) {
      for (const seed of ['aster', 'vesper']) {
        const quotas = ER.sample.quotas(s.emit, count);
        const produced = [];
        const originals = s.emit.map(function (e) { return e.fn; });
        s.emit.forEach(function (e, i) {
          e.fn = function (B, n, rng) {
            const before = B.count;
            const result = originals[i].call(this, B, n, rng);
            produced[i] = B.count - before;
            return result;
          };
        });
        try {
          await ER.sample.build(s, seed, count);
        } finally {
          s.emit.forEach(function (e, i) { e.fn = originals[i]; });
        }
        for (let i = 0; i < s.emit.length; i++) {
          const quota = quotas[i], got = produced[i] || 0;
          if (quota === 0) assert.equal(got, 0, `${id}/${seed}/${count}/${s.emit[i].name}`);
          else assert.ok(Math.abs(got - quota) / quota <= 0.03,
            `${id}/${seed}/${count}/${s.emit[i].name}: ${got} vs ${quota}`);
        }
      }
    }
  }
});
