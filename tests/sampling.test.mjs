import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine } from './_engine.mjs';

const ER = await loadEngine();

function scene(id, emit, extra) {
  return Object.assign({
    id: id,
    label: id,
    sub: id,
    macro: function () { return 1; },
    mats: { ROCK: { color: '#808080', r: 0.1, a: 0.9 } },
    light: [0, 1, 0],
    lightCol: '#ffffff',
    ambient: '#333333',
    emit: emit
  }, extra || {});
}

test('quotas honor importance, min budgets and exact totals', () => {
  const q = ER.sample.quotas;
  assert.deepEqual(Array.from(q([
    { weight: 1, importance: 3 }, { weight: 1, importance: 1 }
  ], 40)), [30, 10]);
  assert.deepEqual(Array.from(q([
    { weight: 1, min: 10 }, { weight: 1, min: 2 }
  ], 20)), [14, 6]);
  assert.deepEqual(Array.from(q([
    { weight: 1, min: 100 }, { weight: 1, min: 50 }
  ], 30)), [20, 10]);
  assert.deepEqual(Array.from(q([{ weight: 1 }, { weight: 1 }], 0)), [0, 0]);
  assert.deepEqual(Array.from(q([{ weight: 1 }, { weight: 1 }], 1)), [1, 0]);
  for (const total of [0, 1, 7, 999]) {
    const out = q([{ weight: 3, min: 4 }, { weight: 2, min: 1 }, { weight: 1 }], total);
    assert.equal(out.reduce(function (a, b) { return a + b; }, 0), total);
  }
});

test('emitter shortfall retries one refill before cloning and records produced', async () => {
  const s = scene('refill', [{
    name: 'short',
    weight: 1,
    fn: function (b, n) {
      for (let i = 0; i < Math.max(1, n - 1); i++) b.push(i * 0.001, 1, 0, 0, 1, 0, 'ROCK');
    },
    refill: function (b, k) {
      for (let i = 0; i < k; i++) b.push(5 + i * 0.001, 1, 0, 0, 1, 0, 'ROCK');
      return k;
    }
  }]);
  const cloud = await ER.sample.build(s, 'seed', 20);
  assert.equal(cloud.count, 20);
  assert.equal(cloud.fillStats.retried, 1);
  assert.equal(cloud.fillStats.cloned, 0);
  assert.equal(cloud.fillStats.perEmitter[0].produced, 20);
  assert.equal(cloud.fillStats.perEmitter[0].quota, 20);
});

test('prepare runs before first emitter, supplies macro/shared, and structRng ignores target', async () => {
  const events = [];
  const structA = [], structB = [];
  const s = scene('prepare', [{
    name: 'one',
    weight: 1,
    fn: function (b, n, rng) {
      events.push(['emit', b.shared.tree, b.macro(0, 0, 0)]);
      b.push(0, 1, 0, 0, 1, 0, 'ROCK');
    }
  }], {
    macro: function () { return 1; },
    prepare: function (B) {
      events.push(['prepare', B.target]);
      const r = B.structRng('tree');
      const target = B.target === 10 ? structA : structB;
      for (let i = 0; i < 5; i++) target.push(r());
      return { macro: function () { return -1; }, shared: { tree: 'shared-tree' } };
    }
  });
  await ER.sample.build(s, 'seed', 10);
  await ER.sample.build(s, 'seed', 20);
  assert.equal(events[0][0], 'prepare');
  assert.deepEqual(events[1], ['emit', 'shared-tree', -1]);
  assert.deepEqual(structA, structB);
});

test('zero-output emitter terminates safely', async () => {
  const s = scene('zero', [{ name: 'nothing', weight: 1, fn: function () {} }]);
  const cloud = await ER.sample.build(s, 'seed', 10);
  assert.ok(cloud.count <= 10);
  assert.ok(Number.isFinite(cloud.fillStats.perEmitter[0].produced));
});

test('radius digest tracks rad while the content hash ignores it', async () => {
  function radScene(rScale) {
    return scene('rad', [{
      name: 'p', weight: 1,
      fn: function (b, n) {
        for (let i = 0; i < n; i++) b.push(i * 0.01, 1, 0, 0, 1, 0, 'ROCK', rScale);
      }
    }]);
  }
  const a = await ER.sample.build(radScene(1), 'seed', 32);
  const b = await ER.sample.build(radScene(1), 'seed', 32);
  const c = await ER.sample.build(radScene(1.5), 'seed', 32);
  assert.match(a.radHash || '', /^[0-9A-F]{8}$/);
  assert.equal(a.radHash, b.radHash);
  assert.notEqual(a.radHash, c.radHash);
  assert.equal(a.hash, c.hash);
});

test('hash covers all points including z, normals and alpha', async () => {
  function make(offset) {
    return scene('hash', [{
      name: 'p', weight: 1,
      fn: function (b, n) {
        for (let i = 0; i < n; i++) {
          b.push(i * 0.01, 1, offset.z, offset.nx, offset.ny, offset.nz, 'ROCK', 1, offset.alpha);
        }
      }
    }]);
  }
  const base = await ER.sample.build(make({ z: 0, nx: 0, ny: 1, nz: 0, alpha: 1 }), 'seed', 64);
  const z = await ER.sample.build(make({ z: 0.01, nx: 0, ny: 1, nz: 0, alpha: 1 }), 'seed', 64);
  const n = await ER.sample.build(make({ z: 0, nx: 1, ny: 0, nz: 0, alpha: 1 }), 'seed', 64);
  const a = await ER.sample.build(make({ z: 0, nx: 0, ny: 1, nz: 0, alpha: 0.8 }), 'seed', 64);
  assert.notEqual(base.hash, z.hash);
  assert.notEqual(base.hash, n.hash);
  assert.notEqual(base.hash, a.hash);
});

test('all production emitters declare valid semantic zones and budget metadata', () => {
  const valid = new Set(['hero', 'terrain', 'architecture', 'dressing', 'atmosphere', 'background']);
  for (const id of ['erdtree', 'limgrave', 'caelid']) {
    for (const e of ER.sdf.scenes[id].emit) {
      assert.ok(valid.has(e.zone), `${id}/${e.name} invalid zone`);
      assert.equal(e.importance, 1, `${id}/${e.name} importance`);
      assert.ok(Number.isFinite(e.min) && e.min >= 0, `${id}/${e.name} min`);
    }
  }
});

test('all production emitters satisfy the 3 percent budget contract at 6k', async () => {
  for (const id of ['erdtree', 'limgrave', 'caelid']) {
    const s = ER.sdf.scenes[id];
    for (const count of [6000]) {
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
