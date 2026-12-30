/* taa-probe.mjs — M4.0 feasibility gate for TRAANode / TAAUNode / SSGINode.
   Drives dev/min.html?taa=1 (synthetic 160x90 patterns, no splat cloud) and
   asserts the six plan §4 M4.0 items. Exit 1 if any item FAILs.
   Fallback rule (plan §4): 1/2/3/5 fail -> self-built resolve; 4 fails ->
   defer TAAU (TRAA + plain scaling); 6 fails -> SSGI fed colour depth.
   Usage: node tests/visual/taa-probe.mjs */
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const { server, base } = await startServer();
const browser = await launch();
let failed = 0;
const check = (name, cond, detail) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`);
  if (!cond) failed = 1;
};
const VALIDATION_RE = /validation|webgpu|uncaptured|gather|depth32float|not supported.*render|internal error/i;
const FEATURE_RE = /rg11b10ufloat-renderable/i;

try {
  const { page, logs } = await openPage(browser, `${base}/dev/min.html?taa=1`, { width: 320, height: 200, dpr: 1 });
  let readyErr = '';
  try { await waitReady(page, 240000); } catch (e) { readyErr = String((e && e.message) || e); }
  const res = await page.evaluate(() => window.__taa || null);
  const tail = logs.filter((l) => !l.includes('[vite]')).slice(-30);
  if (!res || res.fatal) {
    console.log('FAIL probe-fatal ' + (res && res.fatal ? res.fatal : 'no __taa') + (readyErr ? ' readyErr=' + readyErr : ''));
    if (tail.length) console.log('--- console tail ---\n' + tail.join('\n'));
    failed = 1;
  } else {
    const errs = res.errors || [];
    const validationIn = (ph) => errs.filter((e) => e.phase === ph && VALIDATION_RE.test(e.msg) && !FEATURE_RE.test(e.msg));
    const featureMsgs = errs.filter((e) => FEATURE_RE.test(e.msg));
    const pageErrLogs = logs.filter((l) => l.includes('[pageerror]'));
    const items = res.items || {};
    for (const l of logs.filter((x) => x.includes('[taa-probe]'))) console.log(l);
    console.log('drawingBuffer', JSON.stringify(res.drawingBuffer));
    console.log('probe phases:', [...new Set(errs.map((e) => e.phase))].join(',') || '(no console.errors)');
    for (const e of errs) console.log('  ERR[' + e.phase + '] ' + String(e.msg).slice(0, 400));

    /* 1. depth-write-quad */
    const d = items.depthWriteQuad || {};
    const dVal = validationIn('depth-write-quad');
    check('depth-write-quad',
      d.hasDepthTexture === true && d.depthFunc === 3 &&
      d.colorIdL1 < 0.005 && d.depthBestL1 < 0.01 && dVal.length === 0,
      `depthTex=${d.hasDepthTexture} depthFunc=${d.depthFunc} (LessEqual=3) colorIdL1=${d.colorIdL1} ` +
      `depthBest=${d.depthBest}/${d.depthBestL1} depthScores=${JSON.stringify(d.depthScores)} valErr=${dVal.length}`);

    /* 2. traa-minimal (A rtt copy vs B isRTTNode mark) */
    const a = items.traaMinimalA || {}, b = items.traaMinimalB || {};
    const mVal = validationIn('traa-minimal');
    const aPass = a.bestL1 < 0.01, bPass = b.bestL1 < 0.01;
    check('traa-minimal', (aPass || bPass) && mVal.length === 0,
      `A(rtt)=${a.best}/${a.bestL1} B(mark)=${b.best}/${b.bestL1} -> mode=${aPass && bPass ? 'B preferred (saves copy)' : aPass ? 'A only' : bPass ? 'B only' : 'NEITHER'} valErr=${mVal.length}`);

    /* 3. traa-jitter-manual */
    const j = items.jitterManual || {};
    const jVal = validationIn('traa-jitter-manual');
    check('traa-jitter-manual', j.pass === true && jVal.length === 0,
      `diffDuring=${j.diffDuring} diffAfter=${j.diffAfter} idx=${j.idx0}->${j.idx1}->${j.idx2} ` +
      `preBuildErr="${j.preBuildError}" duringErr="${j.duringErr || ''}" valErr=${jVal.length}`);

    /* 4. taau-output-size */
    const u = items.taauOutputSize || {};
    const uVal = validationIn('taau-output-size');
    check('taau-output-size',
      u.outW === u.drawW && u.outH === u.drawH && uVal.length === 0,
      `out=${u.outW}x${u.outH} draw=${u.drawW}x${u.drawH} hist=${u.histW}x${u.histH} valErr=${uVal.length}`);

    /* 5. velocity-orientation: exactly one of 4 combos aligns, control fails */
    const v = items.velocityOrientation || {};
    const combos = v.combos || [];
    const good = combos.filter((c) => c.bestL1 < 0.02);
    const vPass = combos.length === 4 && good.length === 1 && v.control &&
      v.control.bestL1 > 0.035 && combos.every((c) => good.includes(c) || c.bestL1 > 0.035);
    const vVal = validationIn('velocity-orientation');
    const vd = items.velocityDiag || {};
    check('velocity-orientation', vPass && vVal.length === 0,
      combos.map((c) => `(flipY=${c.flipY},flipRow=${c.flipRow})=${c.best}/${(+c.bestL1).toFixed(5)}`).join(' ') +
      ` control(zero)=${v.control ? v.control.best + '/' + (+v.control.bestL1).toFixed(5) : '?'} mode=${v.mode} valErr=${vVal.length}` +
      ` trans=${JSON.stringify(items.velocityTrans ? [items.velocityTrans.bestShift, items.velocityTrans.bestShiftL1] : null)}` +
      ` prevVsCurr=${v.prevVsCurrL1} velMax=${vd.maxAbs} velSample=${JSON.stringify(vd.sampleQuarter)}` +
      (good.length === 1 ? ` correct=(flipY=${good[0].flipY},flipRow=${good[0].flipRow})` : ''));

    /* 6. ssgi-gather (resolutionScale 0.5 forces the gather path) */
    const s = items.ssgiGather || {};
    const sVal = validationIn('ssgi-gather');
    check('ssgi-gather', s.finite === true && sVal.length === 0,
      `finite=${s.finite} mean=${s.mean} ssgiRT=${JSON.stringify(s.ssgiSize)} valErr=${sVal.length}` +
      (featureMsgs.length ? ` FEATURE-MISSING: ${featureMsgs[0].msg.slice(0, 160)}` : ''));

    check('no-pageerrors', pageErrLogs.length === 0,
      pageErrLogs.slice(0, 3).join(' | ') || `capturedErrors=${errs.length}`);
    void tail;
  }
} finally {
  await browser.close();
  await server.close();
}

console.log(failed ? 'TAA-PROBE-FAIL' : 'TAA-PROBE-OK');
process.exit(failed ? 1 : 0);
