/* gtao.mjs — M3.1 G-buffer + GTAO gate.
   Drives dev/pipe.html (real facade + pipeline) and asserts on the buffers
   themselves plus one end-to-end AO-on/off delta:
     - depth target: values in [0,1], sky resolves to exactly 1.0, and real
       surface pixels exist
     - normal target: valid pixels are unit length
     - AO target: sky is unoccluded (1.0), contact occlusion exists, and the
       AO/sky masks agree with the depth mask (orientation guard — a V flip
       would move the sky to the wrong rows)
     - AO on vs off: the presented frame gets darker, and the darkening lands
       on surface pixels rather than the sky
   Usage: node tests/visual/gtao.mjs [--realm erdtree] [--count 50000] */
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const realm = arg('realm', 'erdtree');
const count = arg('count', '50000');

const { server, base } = await startServer();
const browser = await launch();
let failed = 0;
const check = (name, cond, detail) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`);
  if (!cond) failed = 1;
};

/* half-float decode (page context has no bare-specifier three import) */
const HALF = `
function halfToFloat(h) {
  const s = (h & 0x8000) >> 15, e = (h & 0x7C00) >> 10, f = h & 0x03FF;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 0x1F) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}`;

/* Reads the G-buffer targets and summarises them in page context. */
const readBuffers = (HALF_SRC) => {
  const R = window.__R;
  const gb = R._gbuffer;
  if (!gb) return { error: 'no gbuffer' };
  return (async () => {
    const halfToFloat = new Function(HALF_SRC + '; return halfToFloat;')();
    const half = (buf, i) => halfToFloat(buf[i]);
    const read = async (rt) => {
      const buf = await R.three.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height);
      return { buf, w: rt.width, h: rt.height };
    };
    const out = { w: 0, h: 0 };
    const [n, d, a] = await Promise.all([
      read(gb.targets.normal), read(gb.targets.depth), read(gb.targets.ao)
    ]);
    const w = d.w, h = d.h, n4 = w * h * 4;
    out.w = w; out.h = h;
    let sky = 0, surf = 0, dMin = 1, dMax = 0, badDepth = 0;
    let nBad = 0, nLenSum = 0, nValid = 0;
    let aoSkyMin = 1, aoSkyClear = 0, aoSkySum = 0, aoSurfMin = 1, aoSurfSum = 0, aoSurfN = 0, aoBad = 0;
    let aoSurfDeep = 0;
    for (let p = 0; p < n4; p += 4) {
      const dv = half(d.buf, p);
      const valid = half(d.buf, p + 1) > 0.5;
      if (!(dv >= 0 && dv <= 1.0001)) badDepth++;
      if (dv < dMin) dMin = dv;
      if (dv > dMax) dMax = dv;
      const isSky = !valid || dv >= 0.9999;
      const av = half(a.buf, p);
      if (!(av >= -0.001 && av <= 1.001)) aoBad++;
      if (isSky) {
        sky++;
        if (av < aoSkyMin) aoSkyMin = av;
        aoSkySum += av;
        /* orientation: AO must be unoccluded where depth says sky (GTAO's
           gather-min bleeds one texel over silhouettes, hence the tolerance) */
        if (av >= 0.999) aoSkyClear++;
      } else {
        surf++;
        /* normal validity comes from the normal target's own alpha */
        if (half(n.buf, p + 3) > 0.5) {
          const nx = half(n.buf, p), ny = half(n.buf, p + 1), nz = half(n.buf, p + 2);
          const len = Math.hypot(nx, ny, nz);
          nLenSum += len; nValid++;
          if (!(Math.abs(len - 1) < 0.02)) nBad++;
        }
        if (av < aoSurfMin) aoSurfMin = av;
        if (av < 0.2) aoSurfDeep++;
        aoSurfSum += av; aoSurfN++;
      }
    }
    out.sky = sky; out.surf = surf;
    out.dMin = dMin; out.dMax = dMax; out.badDepth = badDepth;
    out.nBad = nBad; out.nValid = nValid;
    out.nLenMean = nValid ? nLenSum / nValid : 0;
    out.aoSkyMin = aoSkyMin;
    out.aoSkyClear = sky ? aoSkyClear / sky : 1;
    out.aoSkyMean = sky ? aoSkySum / sky : 1;
    out.aoSurfMin = aoSurfMin;
    out.aoSurfMean = aoSurfN ? aoSurfSum / aoSurfN : 1;
    out.aoSurfDeep = aoSurfN ? aoSurfDeep / aoSurfN : 0;
    out.aoBad = aoBad;
    out.surfFrac = surf / (w * h);
    return out;
  })();
};

try {
  const url = `${base}/dev/pipe.html?realm=${realm}&shot=hero&seed=aster&count=${count}&freeze=1&gbuf=1`;
  const { page, logs } = await openPage(browser, url, { width: 1600, height: 900 });
  try {
    await waitReady(page, 240000);
    const r = await page.evaluate(readBuffers, HALF);
    if (r.error) throw new Error(r.error);
    console.log('buffers', JSON.stringify(r));
    check('gbuffer-size', r.w === 800 && r.h === 450, `${r.w}x${r.h}`);
    check('depth-range', r.badDepth === 0 && r.dMax <= 1.0001, `min=${r.dMin.toFixed(4)} max=${r.dMax.toFixed(4)} bad=${r.badDepth}`);
    check('surface-pixels', r.surfFrac > 0.05 && r.surfFrac < 0.98, `surfFrac=${r.surfFrac.toFixed(3)} sky=${r.sky}`);
    check('normals-unit', r.nValid > 0 && r.nBad === 0, `bad=${r.nBad} valid=${r.nValid} meanLen=${r.nLenMean.toFixed(4)}`);
    check('ao-range', r.aoBad === 0, `bad=${r.aoBad}`);
    /* GTAO's gather-min bleeds occlusion one texel over silhouettes, so the
       sky is "mostly clear" rather than strictly clear. */
    check('ao-sky-clear', r.aoSkyClear >= 0.85, `skyClear=${r.aoSkyClear.toFixed(4)} skyMin=${r.aoSkyMin.toFixed(4)}`);
    check('ao-occlusion-exists', r.aoSurfMin < 0.9 && r.aoSurfMean < 0.995,
      `surfMin=${r.aoSurfMin.toFixed(4)} surfMean=${r.aoSurfMean.toFixed(4)}`);
    check('ao-not-overdark', r.aoSurfDeep < 0.05, `deepFrac=${r.aoSurfDeep.toFixed(4)}`);
    /* orientation: a V flip would put surface AO on the sky rows */
    check('ao-orientation', r.aoSkyClear >= 0.85 && r.aoSurfMean < r.aoSkyMean - 0.005,
      `skyMean=${r.aoSkyMean.toFixed(4)} surfMean=${r.aoSurfMean.toFixed(4)}`);
    const errs = logs.filter((l) => l.includes('pageerror') || l.includes('[error]'));
    check('no-pageerrors', errs.length === 0, errs.slice(0, 2).join(' | '));
  } finally {
    await page.context().close();
  }

  /* end-to-end: AO on vs off on the same cloud/camera */
  const means = {};
  for (const mode of ['1', '0']) {
    const { page, logs } = await openPage(browser,
      `${base}/dev/pipe.html?realm=${realm}&shot=hero&seed=aster&count=${count}&freeze=1&gbuf=${mode}`,
      { width: 1600, height: 900 });
    try {
      await waitReady(page, 240000);
      means[mode] = await page.evaluate(async (HALF_SRC) => {
        const R = window.__R;
        const halfToFloat = new Function(HALF_SRC + '; return halfToFloat;')();
        const rt = R.pipe.targets.final;
        const buf = await R.three.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height);
        const rd = (k) => halfToFloat(buf[k]);
        const W = rt.width, H = rt.height;
        let all = 0, top = 0, bottom = 0;
        for (let y = 0; y < H; y++) {
          for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4;
            const l = 0.299 * rd(i) + 0.587 * rd(i + 1) + 0.114 * rd(i + 2);
            all += l;
            /* finalRT rows are top-first: y small = top of the frame */
            if (y < H * 0.15) top += l; else if (y > H * 0.6) bottom += l;
          }
        }
        return {
          all: all / (W * H),
          top: top / (W * Math.floor(H * 0.15)),
          bottom: bottom / (W * Math.ceil(H * 0.4))
        };
      }, HALF);
      const errs = logs.filter((l) => l.includes('pageerror'));      check(`no-pageerrors-${mode}`, errs.length === 0, errs.slice(0, 2).join(' | '));
    } finally {
      await page.context().close();
    }
  }
  console.log('means', JSON.stringify(means));
  check('ao-darkens-frame', means['1'].all < means['0'].all,
    `on=${means['1'].all.toFixed(5)} off=${means['0'].all.toFixed(5)}`);
  check('ao-keeps-sky', means['1'].top >= means['0'].top * 0.985,
    `topOn=${means['1'].top.toFixed(5)} topOff=${means['0'].top.toFixed(5)}`);
} finally {
  await browser.close();
  await server.close();
}

console.log(failed ? 'GTAO-FAIL' : 'GTAO-OK');
process.exit(failed ? 1 : 0);
