/* pool.js — M2c worker pool with ordered splice (M2c).
   createPool({ workers, spawn }) where spawn(task) -> Promise<result>.
   The browser passes a real Worker-backed spawn; node tests pass an inline
   fake running the same handleBuild. Main thread owns: quota assignment
   (via a local createBuilder, never run), ordered splice, pad-stream reset
   (same rule as single-thread build), hash/radHash. */
import { createBuilder } from './sample.js';

/* Splice worker segments back in emitter order. Every emitter is assigned
   to exactly one worker, so each index lands once; zero-quota emitters
   arrive as empty segments and still record their fill entry in order. */
export function spliceSegments(builder, results, emitCount) {
  const B = builder.B;
  const byIndex = new Map();
  for (const r of results) {
    for (const s of r.segments) byIndex.set(s.index, s);
  }
  for (let i = 0; i < emitCount; i++) {
    const s = byIndex.get(i);
    if (!s) continue;
    const n = s.count;
    B.pos.set(s.arrays.pos.subarray(0, n * 3), B.count * 3);
    B.nor.set(s.arrays.nor.subarray(0, n * 3), B.count * 3);
    B.col.set(s.arrays.col.subarray(0, n * 3), B.count * 3);
    B.rad.set(s.arrays.rad.subarray(0, n), B.count);
    B.alp.set(s.arrays.alp.subarray(0, n), B.count);
    B.ani.set(s.arrays.ani.subarray(0, n), B.count);
    B.pha.set(s.arrays.pha.subarray(0, n), B.count);
    B.ao.set(s.arrays.ao.subarray(0, n), B.count);
    B.ori.set(s.arrays.ori.subarray(0, n), B.count);
    B.alb.set(s.arrays.alb.subarray(0, n * 4), B.count * 4);
    B.wx.set(s.arrays.wx.subarray(0, n * 4), B.count * 4);
    B.wpar.set(s.arrays.wpar.subarray(0, n * 4), B.count * 4);
    B.bakeAux.set(s.arrays.bakeAux.subarray(0, n * 4), B.count * 4);
    B.mat.set(s.arrays.mat.subarray(0, n), B.count);
    if (B.aoCPU && s.arrays.aoCPU) {
      B.aoCPU.set(s.arrays.aoCPU.subarray(0, n), B.count);
      B.shCPU.set(s.arrays.shCPU.subarray(0, n), B.count);
    }
    B.count += n;
    B.fillStats.perEmitter.push(s.fill);
  }
  return {
    retried: results.reduce((a, r) => a + (r.retried || 0), 0),
    cloned: results.reduce((a, r) => a + (r.cloned || 0), 0)
  };
}

/* Slice full-length per-point arrays into one concatenated chunk buffer per
   worker chunk, in chunk order. Offsets are quota prefix sums: every emitter
   produces exactly its quota (overruns trim, shortfalls clone-fill), so the
   global index of an emitter's first point is known before any worker runs.
   Workers index their chunk buffer from zero, which then lines up exactly. */
function sliceFor(idxs, arr, stride, starts, quotas) {
  let total = 0;
  for (const i of idxs) total += quotas[i];
  const out = new arr.constructor(total * stride);
  let o = 0;
  for (const i of idxs) {
    out.set(arr.subarray(starts[i] * stride, (starts[i] + quotas[i]) * stride), o);
    o += quotas[i] * stride;
  }
  return out;
}

export function createPool(opts) {
  const workers = (opts && opts.workers) || 4;
  const spawn = opts && opts.spawn;

  async function build(scene, seed, target, onProgress, buildOpts) {
    const master = createBuilder(scene, seed, target, buildOpts);
    const chunks = [];
    for (let w = 0; w < workers; w++) chunks.push([]);
    for (let i = 0; i < scene.emit.length; i++) chunks[i % workers].push(i);
    const active = chunks.filter((c) => c.length);
    /* Prefix offsets from quotas: every emitter produces exactly its quota
       (overruns trim, shortfalls clone-fill), so the global index of an
       emitter's first point is known before any worker runs. GPU arrays are
       pre-sliced per chunk in chunk order, so worker-local indexing in
       push() lines up with the right points. */
    const starts = [];
    let acc = 0;
    for (let i = 0; i < scene.emit.length; i++) { starts.push(acc); acc += master.qs[i]; }
    let done = 0;
    const results = await Promise.all(active.map((idxs) => {
      const msg = {
        realm: scene.id, seed: seed, target: target,
        bake: (buildOpts && buildOpts.bake) || 'cpu',
        sunDir: (buildOpts && buildOpts.sunDir) || null,
        indices: idxs
      };
      if (buildOpts && buildOpts.gpuAO) {
        msg.gpuAO = sliceFor(idxs, buildOpts.gpuAO, 1, starts, master.qs);
        msg.gpuSH = sliceFor(idxs, buildOpts.gpuSH, 1, starts, master.qs);
        if (buildOpts.gpuNz) msg.gpuNz = sliceFor(idxs, buildOpts.gpuNz, 3, starts, master.qs);
      }
      return spawn(msg).then((r) => {
        done++;
        if (onProgress) onProgress(0.04 + 0.78 * (done / active.length), done, scene.emit.length);
        return r;
      });
    }));
    const totals = spliceSegments(master, results, scene.emit.length);
    master.B.fillStats.retried = totals.retried;
    master.B.fillStats.cloned = totals.cloned;
    if (onProgress) onProgress(1, scene.emit.length, scene.emit.length);
    return master.finish();
  }

  return { build: build };
}
