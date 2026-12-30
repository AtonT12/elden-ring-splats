import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('committed baseline hashes match the deterministic cloud output', () => {
  const raw = fs.readFileSync('baselines/hash.json', 'utf8');
  const data = JSON.parse(raw);
  for (const id of ['erdtree', 'limgrave', 'caelid', 'lands']) {
    assert.ok(data[id], `${id} missing from baselines/hash.json`);
    assert.match(data[id].hash, /^[0-9A-F]{8}$/, `${id} hash`);
    assert.match(data[id].rad, /^[0-9A-F]{8}$/, `${id} rad hash`);
    /* M5.7: hash2 (v4 §2 — digest over rad/alp/ao/ori/ani/pha, added in
       M5.0) is part of the committed baseline from M5 closeout onward. */
    assert.match(data[id].hash2, /^[0-9A-F]{8}$/, `${id} hash2`);
    assert.ok(Array.isArray(data[id].fill) && data[id].fill.length > 0, `${id} fill stats`);
    for (const row of data[id].fill) {
      assert.equal(row.length, 4, `${id} fill row shape`);
      assert.equal(typeof row[0], 'string', `${id} emitter name`);
      for (let i = 1; i < 4; i++) assert.ok(Number.isFinite(row[i]), `${id} fill metric ${i}`);
    }
  }
});

test('the baseline file matches a fresh 150k build', async () => {
  const { loadEngine } = await import('../_engine.mjs');
  const ER = await loadEngine();
  const data = JSON.parse(fs.readFileSync('baselines/hash.json', 'utf8'));
  for (const id of ['erdtree', 'limgrave', 'caelid', 'lands']) {
    const c = await ER.sample.build(ER.sdf.scenes[id], 'aster', 150000);
    assert.equal(c.hash, data[id].hash, `${id} content hash`);
    assert.equal(c.radHash, data[id].rad, `${id} radius digest`);
    assert.equal(c.hash2, data[id].hash2, `${id} hash2 digest`);
  }
});
