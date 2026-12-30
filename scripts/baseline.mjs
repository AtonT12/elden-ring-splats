#!/usr/bin/env node
/* baseline.mjs — regenerate baselines/hash.json for the three realms + lands. */
import fs from 'node:fs';
import { loadEngine } from '../tests/_engine.mjs';

const ER = await loadEngine();
const out = {};
for (const id of ['erdtree', 'limgrave', 'caelid', 'lands']) {
  const c = await ER.sample.build(ER.sdf.scenes[id], 'aster', 150000);
  out[id] = {
    hash: c.hash,
    rad: c.radHash,
    hash2: c.hash2,
    fill: c.fillStats.perEmitter.map(function (e) { return [e.name, e.quota, e.produced, e.cloned]; })
  };
  console.log(id, c.hash, c.radHash, c.hash2);
}
fs.mkdirSync('baselines', { recursive: true });
fs.writeFileSync('baselines/hash.json', JSON.stringify(out, null, 2) + '\n');
console.log('wrote baselines/hash.json');
