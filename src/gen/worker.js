/* worker.js — M2c worker entry. Imports the same pure ESM set as the main
   thread (no three, no DOM) and runs createBuilder emitter subsets.
   handleBuild is directly importable for the node inline-fake path used by
   tests/worker.test.mjs; the real Worker path is wired at the bottom. */
import { sdf } from '../art/sdf/index.js';
import { createBuilder } from './sample.js';

function sliceArrays(B, start, count) {
  const sub = (a, k) => a.slice(start * k, (start + count) * k);
  const out = {
    pos: sub(B.pos, 3), nor: sub(B.nor, 3), col: sub(B.col, 3),
    rad: sub(B.rad, 1), alp: sub(B.alp, 1), ani: sub(B.ani, 1),
    pha: sub(B.pha, 1), ao: sub(B.ao, 1), ori: sub(B.ori, 1),
    alb: sub(B.alb, 4), wx: sub(B.wx, 4),
    wpar: sub(B.wpar, 4), bakeAux: sub(B.bakeAux, 4),
    mat: B.mat.slice(start, start + count)
  };
  if (B.aoCPU && B.shCPU) {
    out.aoCPU = B.aoCPU.slice(start, start + count);
    out.shCPU = B.shCPU.slice(start, start + count);
  }
  return out;
}

function transferList(arrays) {
  const list = [];
  for (const k of ['pos', 'nor', 'col', 'rad', 'alp', 'ani', 'pha', 'ao', 'ori', 'alb', 'wx', 'wpar', 'bakeAux', 'mat', 'aoCPU', 'shCPU']) {
    if (arrays[k] && arrays[k].buffer) list.push(arrays[k].buffer);
  }
  return list;
}

export function handleBuild(msg) {
  const scene = sdf.scenes[msg.realm];
  if (!scene) throw new Error('unknown realm: ' + msg.realm);
  const opts = { bake: msg.bake || 'cpu', sunDir: msg.sunDir };
  if (msg.gpuAO) {
    opts.gpuAO = new Float32Array(msg.gpuAO);
    opts.gpuSH = new Float32Array(msg.gpuSH);
    if (msg.gpuNz) opts.gpuNz = new Float32Array(msg.gpuNz);
  }
  const builder = createBuilder(scene, msg.seed, msg.target, opts);
  const B = builder.B;
  const segments = [];
  let retried = 0, cloned0 = B.fillStats.cloned;
  for (const index of msg.indices) {
    const start = B.count;
    builder.runEmitter(index);
    const count = B.count - start;
    const entry = B.fillStats.perEmitter[B.fillStats.perEmitter.length - 1];
    retried += entry.retried;
    segments.push({ index: index, start: start, count: count, arrays: sliceArrays(B, start, count), fill: entry });
  }
  const out = {
    indices: msg.indices.slice(),
    segments: segments,
    retried: retried,
    cloned: B.fillStats.cloned - cloned0,
    cap: B.cap
  };
  return out;
}

if (typeof onmessage !== 'undefined') {
  onmessage = function (ev) {
    const out = handleBuild(ev.data);
    const transfer = [];
    for (const s of out.segments) transfer.push(...transferList(s.arrays));
    postMessage(out, transfer);
  };
}
