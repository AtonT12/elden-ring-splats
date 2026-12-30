/* oit.mjs — M4.8 decision evidence: weighted-blended OIT for the volume
   class (plan §M4.8 "先量后定", same pinning style as overdraw.mjs).
   dev/probe.js (?oit=1&only=oit) drives the real cloud in page context:
     - reference: volume class (uDrawClass=2) freshly sorted + plain render
     - plain stale / identity: same render keeping a stale (sorted from a
       0.45 rad yawed camera) or identity (never-sorted) order — the error
       that lowering the sort frequency would buy without OIT
     - OIT sorted / stale / identity: OITPassNode(scene, camera) takes over
       the volume class; scored vs the reference under the best flip
       transform (the copy-quad orientation is calibrated, not assumed)
     - frame times: best of two interleaved rounds, plain = fresh sort +
       render vs OIT = never-sorted OIT render (sort dispatch + GPU drain
       timed separately)
   Adoption bar (all three, documented here so the decision is pinned):
     visualOk  OIT-stale L1 < 0.01 per channel — removing the volume sort
               must be visually free (0.01 ≈ 2.5/255 mean; this repo's
               identity-scale gates sit at 0.001-0.002)
     timeOk    OIT frame (no sort) strictly faster than the plain frame
               (fresh sort + render), best-of-rounds biasing toward OIT
     sortOk    GPU sort > 5% of the plain frame — below that, deleting the
               sort cannot pay for the extra MRT accumulation + composite
               pass even if OIT were free and exact
   Exactly one of oit-adopted / oit-not-worth-it is asserted, with every
   number in the detail line for HANDOFF. Default expectation (plan §M4.8):
   not worth it, like the three-class split (overdraw.mjs bound ≤1.79% of
   total fill — and OIT on volume alone cannot lower the global sort
   frequency while surface/far share the same mesh/order).
   Usage: node tests/visual/oit.mjs [--realm erdtree] [--count 50000] */
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const realm = arg('realm', 'erdtree');
const count = arg('count', '50000');

const VIS_L1_MAX = 0.01;
const SORT_FRAC_MIN = 0.05;

const { server, base } = await startServer();
const browser = await launch();
let failed = 0;
const check = (name, cond, detail) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`);
  if (!cond) failed = 1;
};
const VALIDATION_RE = /validation error|uncaptured|webgpu.*error|internal error/i;
const badLogs = (logs) => logs.filter((l) =>
  l.includes('[pageerror]') ||
  ((l.includes('[error]') || l.includes('[warning]')) && VALIDATION_RE.test(l)));
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

let mainLogs = [];
try {
  const url = `${base}/dev/probe.html?realm=${realm}&shot=hero&count=${count}&oit=1&only=oit`;
  const { page, logs } = await openPage(browser, url, { width: 1600, height: 900 });
  mainLogs = logs;
  try {
    await waitReady(page, 240000);
    const r = await page.evaluate(() => {
      const p = window.__probe || {};
      return { oit: p.steps ? p.steps.oit : null, errors: p.errors || [] };
    });
    const m = (r.oit && typeof r.oit === 'object') ? r.oit : {};
    const ref = m.ref || {};
    const os = m.oitSorted || {};
    const ot = m.oitStale || {};
    const oi = m.oitIdentity || {};
    console.log('oit-drive', JSON.stringify({ oit: r.oit, errors: r.errors }));

    const ranOk = typeof r.oit === 'object' && r.oit !== null &&
      m.capable === true && ref.bad === 0 &&
      [m.plainStaleL1, m.plainIdentityL1, os.best, ot.best, oi.best,
       m.sortDispatchMs, m.sortGpuMs, m.plainFrameMs, m.oitFrameMs]
        .every(finite) &&
      Array.isArray(m.plainRounds) && Array.isArray(m.oitRounds);
    check('oit-probe-ran', ranOk,
      `capable=${m.capable} transparent=${m.transparent} blending=${m.blending} ` +
      `step=${typeof r.oit === 'object' ? 'object' : String(r.oit).slice(0, 120)} ` +
      `errors=${(r.errors || []).join(' | ').slice(0, 160)}`);

    check('oit-volume-nonempty',
      finite(ref.cover) && ref.cover > 0.03 &&
      finite(ref.meanAlpha) && ref.meanAlpha > 0.005 && ref.bad === 0,
      `cover=${finite(ref.cover) ? ref.cover.toFixed(4) : '?'} ` +
      `meanAlpha=${finite(ref.meanAlpha) ? ref.meanAlpha.toFixed(5) : '?'} ` +
      `meanRgb=${Array.isArray(ref.meanRgb) ? ref.meanRgb.join(',') : '?'} ` +
      `count=${m.count} size=${m.w}x${m.h}`);

    /* sensitivity guard: order must matter measurably in the extreme
       (never-sorted identity order), otherwise the probe could not
       distinguish orderings and the visual criterion would pass vacuously.
       The realistic stale point (+0.45 rad yaw) is far below this — volume
       splats are low-alpha, so their mutual order is nearly free even
       without OIT, which the decision detail below records. */
    check('oit-order-sensitivity',
      finite(m.plainIdentityL1) && m.plainIdentityL1 > 0.00005,
      `plainIdentityL1=${finite(m.plainIdentityL1) ? m.plainIdentityL1.toFixed(6) : '?'} ` +
      `plainStaleL1=${finite(m.plainStaleL1) ? m.plainStaleL1.toFixed(6) : '?'} ` +
      `(stale = sorted from +${m.staleAngleRad} rad yaw, rendered unresorted)`);

    const plainMs = finite(m.plainFrameMs) ? m.plainFrameMs : NaN;
    const oitMs = finite(m.oitFrameMs) ? m.oitFrameMs : NaN;
    const sortGpuMs = finite(m.sortGpuMs) ? m.sortGpuMs : NaN;
    const sortFrac = (Number.isFinite(plainMs) && plainMs > 0 && Number.isFinite(sortGpuMs))
      ? sortGpuMs / plainMs : NaN;
    const visualOk = finite(ot.best) && ot.best < VIS_L1_MAX;
    const timeOk = Number.isFinite(oitMs) && Number.isFinite(plainMs) && oitMs < plainMs;
    const sortOk = Number.isFinite(sortFrac) && sortFrac > SORT_FRAC_MIN;
    const adoptable = visualOk && timeOk && sortOk;

    const decision = {
      visualL1: {
        plainStale: m.plainStaleL1, plainIdentity: m.plainIdentityL1,
        oitSorted: os.best, oitSortedTransform: os.bestName,
        oitStale: ot.best, oitStaleTransform: ot.bestName,
        oitIdentity: oi.best, oitIdentityTransform: oi.bestName,
        lim: VIS_L1_MAX
      },
      sortHz: { baseline: m.sortHzBaseline, volumeWithOIT: m.sortHzVolumeWithOIT },
      sortMs: { dispatch: m.sortDispatchMs, gpuDrain: m.sortGpuMs },
      frameMs: {
        plainRounds: m.plainRounds, oitRounds: m.oitRounds,
        plain: plainMs, oit: oitMs, deltaPct: Number.isFinite(plainMs) && plainMs > 0
          ? +(((oitMs - plainMs) / plainMs) * 100).toFixed(1) : null
      },
      sortFracOfFrame: Number.isFinite(sortFrac) ? +sortFrac.toFixed(4) : null,
      criteria: { visualOk, timeOk, sortOk },
      adoptable
    };
    console.log('oit-decision', JSON.stringify(decision));

    check(adoptable ? 'oit-adopted' : 'oit-not-worth-it', ranOk,
      `visual: oitStaleL1=${finite(ot.best) ? ot.best.toFixed(6) : '?'} (lim <${VIS_L1_MAX}) ` +
      `oitSortedL1=${finite(os.best) ? os.best.toFixed(6) : '?'} ` +
      `plainStaleL1=${finite(m.plainStaleL1) ? m.plainStaleL1.toFixed(6) : '?'} | ` +
      `sortHz volume ${m.sortHzBaseline}->${m.sortHzVolumeWithOIT} ` +
      `(sort dispatch=${finite(m.sortDispatchMs) ? m.sortDispatchMs.toFixed(2) : '?'}ms ` +
      `gpuDrain=${finite(sortGpuMs) ? sortGpuMs.toFixed(2) : '?'}ms = ` +
      `${Number.isFinite(sortFrac) ? (sortFrac * 100).toFixed(2) : '?'}% of plain frame, lim >${SORT_FRAC_MIN * 100}%) | ` +
      `frameMs plain=${Number.isFinite(plainMs) ? plainMs.toFixed(1) : '?'} ` +
      `oit=${Number.isFinite(oitMs) ? oitMs.toFixed(1) : '?'} ` +
      `(best of rounds plain=[${(m.plainRounds || []).join(',')}] oit=[${(m.oitRounds || []).join(',')}]) | ` +
      `criteria visual=${visualOk} time=${timeOk} sort=${sortOk}`);
  } finally {
    await page.context().close();
  }
  check('no-pageerrors', badLogs(mainLogs).length === 0,
    badLogs(mainLogs).slice(0, 3).join(' | ') || 'clean');
} finally {
  await browser.close();
  await server.close();
}

console.log(failed ? 'OIT-FAIL' : 'OIT-OK');
process.exit(failed ? 1 : 0);
