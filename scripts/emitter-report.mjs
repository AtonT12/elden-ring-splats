#!/usr/bin/env node
/* emitter-report.mjs — read-only emitter quota/production diagnostics. */
import fs from 'node:fs';
import path from 'node:path';
import { loadEngine } from '../tests/_engine.mjs';

const ER = await loadEngine();
const counts = [6000, 75000];
const outDir = path.resolve(process.argv[2] || 'artifacts/splatlands/baseline-a');
const report = { generatedAt: new Date().toISOString(), counts, realms: {} };

for (const id of ['erdtree', 'limgrave', 'caelid']) {
  const scene = ER.sdf.scenes[id];
  report.realms[id] = {};
  for (const count of counts) {
    const quotas = ER.sample.quotas(scene.emit, count);
    const rows = [];
    const originals = scene.emit.map(function (e) { return e.fn; });

    scene.emit.forEach(function (e, i) {
      e.fn = function (B, n, rng) {
        const before = B.count;
        const t0 = performance.now();
        const result = originals[i].call(this, B, n, rng);
        rows.push({
          name: e.name,
          quota: quotas[i],
          produced: B.count - before,
          ms: performance.now() - t0
        });
        return result;
      };
    });

    try {
      await ER.sample.build(scene, 'aster', count);
    } finally {
      scene.emit.forEach(function (e, i) { e.fn = originals[i]; });
    }

    report.realms[id][count] = rows.map(function (row) {
      return {
        name: row.name,
        quota: row.quota,
        produced: row.produced,
        deviation: row.quota ? (row.produced - row.quota) / row.quota : (row.produced ? Infinity : 0),
        ms: row.ms
      };
    });
  }
}

fs.mkdirSync(outDir, { recursive: true });
const target = path.join(outDir, 'emitter-report.json');
fs.writeFileSync(target, JSON.stringify(report, null, 2) + '\n');
console.log(target);
