/* overdraw.mjs — M3 "三类绘制" decision evidence (v4: 按 overdraw 实测决定).
   Renders each draw class alone (far / surface / volume) plus the unfiltered
   cloud and reports accumulated-alpha statistics over the whole frame:

     cover      fraction of pixels with any splat contribution
     meanAlpha  mean accumulated alpha (a proxy for fragment work per pixel)

   The three-class split (far first, surface writes depth, volume depth-tested)
   can only remove volume-class fragments that sit behind surface-class
   geometry, so its upper bound is surfaceCover * volumeMeanAlpha. This script
   prints that bound next to the total so the decision is made on numbers.
   Usage: node tests/visual/overdraw.mjs [--realm erdtree] [--count 150000] */
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const realm = arg('realm', 'erdtree');
const count = arg('count', '150000');

const { server, base } = await startServer();
const browser = await launch();
let failed = 0;
const check = (name, cond, detail) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`);
  if (!cond) failed = 1;
};

const HALF = `
function halfToFloat(h) {
  const s = (h & 0x8000) >> 15, e = (h & 0x7C00) >> 10, f = h & 0x03FF;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 0x1F) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}`;

const measure = (HALF_SRC) => {
  const R = window.__R;
  const cam = window.__cam;
  const halfToFloat = new Function(HALF_SRC + '; return halfToFloat;')();
  const h = (b, i) => halfToFloat(b[i]);
  const settle = async () => {
    R.accumReset();
    for (let k = 0; k < 20; k++) {
      await R.draw(cam, 0, R.w / R.h);
      if (R.accumK >= 16) break;
    }
  };
  return (async () => {
    const rt = R.pipe.targets.accum;
    const k = Math.max(1, R.pipe.accum.k);
    const out = { count: R.count, k, w: rt.width, h: rt.height, classes: {} };
    R.opts.gbuffer = 0;
    R.opts.fog = 0;
    R.opts.bloomMip = 0;
    R.opts.viewMode = 0;
    for (const [name, cls] of [['all', -1], ['far', 0], ['surface', 1], ['volume', 2]]) {
      R.opts.drawClass = cls;
      await settle();
      const buf = await R.three.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height);
      let sum = 0, covered = 0;
      const n = rt.width * rt.height;
      for (let p = 0; p < n; p++) {
        const a = Math.max(0, h(buf, p * 4 + 3)) / k;
        sum += a;
        if (a > 0.02) covered++;
      }
      out.classes[name] = { cover: covered / n, meanAlpha: sum / n };
    }
    R.opts.drawClass = -1;
    return out;
  })();
};

try {
  const url = `${base}/dev/pipe.html?realm=${realm}&shot=hero&seed=aster&count=${count}&freeze=1&gbuf=0`;
  const { page, logs } = await openPage(browser, url, { width: 1600, height: 900 });
  try {
    await waitReady(page, 240000);
    const r = await page.evaluate(measure, HALF);
    const c = r.classes;
    console.log('overdraw', JSON.stringify(r));
    check('all-covers-frame', c.all.cover > 0.2, `cover=${c.all.cover.toFixed(3)}`);
    /* The beauty pass blends with SRC_ALPHA/ONE_MINUS_SRC_ALPHA, so the
       accumulated alpha is order dependent and the per-class renders do NOT
       sum to the unfiltered one. What must hold is that no single class
       exceeds the unfiltered render. */
    for (const name of ['far', 'surface', 'volume']) {
      check(`class-${name}-bounded`,
        c[name].cover <= c.all.cover + 1e-6 && c[name].meanAlpha <= c.all.meanAlpha + 1e-6,
        `cover=${c[name].cover.toFixed(4)} alpha=${c[name].meanAlpha.toFixed(4)} ` +
        `all cover=${c.all.cover.toFixed(4)} alpha=${c.all.meanAlpha.toFixed(4)}`);
    }
    /* upper bound on what depth-testing the volume class against the surface
       class could remove */
    const bound = c.surface.cover * c.volume.meanAlpha;
    const frac = c.all.meanAlpha > 0 ? bound / c.all.meanAlpha : 0;
    console.log('three-class-bound', JSON.stringify({
      surfaceCover: +c.surface.cover.toFixed(4),
      volumeMeanAlpha: +c.volume.meanAlpha.toFixed(4),
      removableUpperBound: +bound.toFixed(5),
      fractionOfTotalFill: +frac.toFixed(4)
    }));
    check('overdraw-measured', c.volume.meanAlpha > 0 && c.surface.cover > 0,
      `volume=${c.volume.meanAlpha.toFixed(4)} surface=${c.surface.cover.toFixed(3)}`);
    /* Decision guard: the split is only worth its risk (ordering, visual
       gates, accumulation) while it can remove a meaningful share of the
       fill. v4 leaves this to the measurement. */
    check('three-class-not-worth-it', frac < 0.10,
      `removable <= ${(frac * 100).toFixed(2)}% of total fill`);
    const errs = logs.filter((l) => l.includes('pageerror') || l.includes('[error]'));
    check('no-pageerrors', errs.length === 0, errs.slice(0, 2).join(' | '));
  } finally {
    await page.context().close();
  }
} finally {
  await browser.close();
  await server.close();
}

console.log(failed ? 'OVERDRAW-FAIL' : 'OVERDRAW-OK');
process.exit(failed ? 1 : 0);
