/* gtao.mjs — M3.1 G-buffer + GTAO gate.
   Drives dev/pipe.html (real facade + pipeline) and asserts on the buffers
   themselves plus one end-to-end AO-on/off delta:
     - depth target: values in [0,1], sky resolves to exactly 1.0, real surface
       pixels exist, and the depth ENCODING is sane (linear distance implied by
       the stored window depth lands in the camera's range and is not collapsed
       onto the near plane — this is what catches a wrong clip convention)
     - normal target: valid pixels are unit length
     - AO target: sky is unoccluded (1.0), contact occlusion exists, and the
       AO/sky masks agree with the depth mask
     - AO orientation, INDEPENDENT of the G-buffer's own convention: the
       per-row darkening of the presented frame must correlate with the per-row
       occlusion of aoRT. A joint flip of depth+AO keeps the buffer-internal
       checks green but shows up here as a negative correlation.
     - scaled resolution (renderScale<1): G-buffer follows the scaled buffer
     - WebGL2 fallback with ?gbuf=1: same encoding/occlusion contract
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
const VIEW_W = 1600, VIEW_H = 900;
const BANDS = 45;

const { server, base } = await startServer();
const browser = await launch();
let failed = 0;
const check = (name, cond, detail) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`);
  if (!cond) failed = 1;
};
const pageErrors = (logs) => logs.filter((l) => l.includes('pageerror') || l.includes('[error]'));

/* half-float decode (page context has no bare-specifier three import) */
const HALF = `
function halfToFloat(h) {
  const s = (h & 0x8000) >> 15, e = (h & 0x7C00) >> 10, f = h & 0x03FF;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 0x1F) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}`;

/* Reads the G-buffer targets and summarises them in page context.
   `bands` (optional) also returns per-row-band means of aoRT. */
const readBuffers = ([HALF_SRC, BANDS_N]) => {
  const R = window.__R;
  const gb = R._gbuffer;
  if (!gb) return { error: 'no gbuffer' };
  return (async () => {
    const halfToFloat = new Function(HALF_SRC + '; return halfToFloat;')();
    const half = (buf, i) => halfToFloat(buf[i]);
    const read = async (rt, ti = 0) => {
      const buf = await R.three.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height, ti);
      return { buf, w: rt.width, h: rt.height };
    };
    const out = { w: 0, h: 0 };
    const [n, d, a, aux] = await Promise.all([
      read(gb.targets.normal), read(gb.targets.depth), read(gb.targets.ao),
      read(gb.targets.g, 1)
    ]);
    const w = d.w, h = d.h, n4 = w * h * 4;
    out.w = w; out.h = h;
    const near = window.__cam ? window.__cam.near : 0.4;
    const far = window.__cam ? window.__cam.far : 220;
    out.near = near; out.far = far;
    /* window depth -> linear view distance (same formula the shader inverts) */
    const dist = (dv) => {
      const k = dv * (far - near) / far - 1;
      return k < -1e-6 ? -near / k : Infinity;
    };
    let sky = 0, surf = 0, dMin = 1, dMax = 0, badDepth = 0;
    let nBad = 0, nLenSum = 0, nValid = 0;
    let aoSkyMin = 1, aoSkyClear = 0, aoSkySum = 0, aoSurfMin = 1, aoSurfSum = 0, aoSurfN = 0, aoBad = 0;
    let aoSurfDeep = 0, nearPlane = 0, auxWeighted = 0, resolveValid = 0;
    const dists = [];
    const aoBands = new Array(BANDS_N).fill(0);
    const aoBandN = new Array(BANDS_N).fill(0);
    for (let p = 0; p < n4; p += 4) {
      const dv = half(d.buf, p);
      const valid = half(d.buf, p + 1) > 0.5;
      /* raw aux attachment weight: must be ~0 where nothing was drawn. The
         WebGPU backend clears MRT attachments past the first to (0,0,0,1)
         unless the MRT node pins its own clear colour, which silently made
         every pixel look like a weighted surface. */
      if (half(aux.buf, p + 1) > 0.02) auxWeighted++;
      if (valid) resolveValid++;
      if (!(dv >= 0 && dv <= 1.0001)) badDepth++;
      if (dv < dMin) dMin = dv;
      if (dv > dMax) dMax = dv;
      const isSky = !valid || dv >= 0.9999;
      const av = half(a.buf, p);
      if (!(av >= -0.001 && av <= 1.001)) aoBad++;
      const row = Math.floor((p / 4) / w);
      const band = Math.min(BANDS_N - 1, Math.floor(row * BANDS_N / h));
      aoBands[band] += av; aoBandN[band]++;
      if (isSky) {
        sky++;
        if (av < aoSkyMin) aoSkyMin = av;
        aoSkySum += av;
        /* orientation: AO must be unoccluded where depth says sky (GTAO's
           gather-min bleeds one texel over silhouettes, hence the tolerance) */
        if (av >= 0.999) aoSkyClear++;
      } else {
        surf++;
        if (dv < 0.001) nearPlane++;
        dists.push(dist(dv));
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
    dists.sort((x, y) => x - y);
    const pct = (q) => (dists.length ? dists[Math.min(dists.length - 1, Math.floor(dists.length * q))] : 0);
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
    out.auxWeighted = auxWeighted;
    out.resolveValid = resolveValid;
    out.nearPlaneFrac = surf ? nearPlane / surf : 0;
    out.distP05 = pct(0.05);
    out.distMedian = pct(0.5);
    out.distP95 = pct(0.95);
    out.aoBands = aoBands.map((s, i) => (aoBandN[i] ? s / aoBandN[i] : 1));
    return out;
  })();
};

/* Full-frame luminance means + per-row-band means of finalRT. */
const readFrame = ([HALF_SRC, BANDS_N]) => {
  const R = window.__R;
  return (async () => {
    const halfToFloat = new Function(HALF_SRC + '; return halfToFloat;')();
    const rt = R.pipe.targets.final;
    const buf = await R.three.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height);
    const rd = (k) => halfToFloat(buf[k]);
    const W = rt.width, H = rt.height;
    let all = 0, top = 0, bottom = 0;
    const bands = new Array(BANDS_N).fill(0);
    const bandN = new Array(BANDS_N).fill(0);
    for (let y = 0; y < H; y++) {
      const band = Math.min(BANDS_N - 1, Math.floor(y * BANDS_N / H));
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const l = 0.299 * rd(i) + 0.587 * rd(i + 1) + 0.114 * rd(i + 2);
        all += l;
        bands[band] += l; bandN[band]++;
        /* finalRT rows are top-first: y small = top of the frame */
        if (y < H * 0.15) top += l; else if (y > H * 0.6) bottom += l;
      }
    }
    return {
      all: all / (W * H),
      top: top / (W * Math.floor(H * 0.15)),
      bottom: bottom / (W * Math.ceil(H * 0.4)),
      bands: bands.map((s, i) => (bandN[i] ? s / bandN[i] : 0)),
      w: W, h: H
    };
  })();
};

function pearson(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return 0;
  let sx = 0, sy = 0;
  for (let i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; }
  const mx = sx / n, my = sy / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    const a = xs[i] - mx, b = ys[i] - my;
    num += a * b; dx += a * a; dy += b * b;
  }
  return (dx > 0 && dy > 0) ? num / Math.sqrt(dx * dy) : 0;
}

/* Assertions shared by every backend/scale run. `relaxed` is for runs that do
   not sit on the old tier-3 calibration: the WebGL fallback caps at tier 2
   (4 GTAO samples), and since the ao6 recalibration (q3 aoSamples 12->6,
   2026-12-11, frame-rate first) the webgpu/scale runs sit there too.
   ao12 baseline was aoSurfMean=0.9670 / aoSurfMin=0.1372 / row pearson=0.988;
   ao6 measures 0.9953 / 0.5605 / 0.705 — occlusion is weaker by design (the
   frame brightens, which is expected, not a regression) but still real:
   surfMin=0.56 shows deep contact occlusion exists, surfMean stays below
   skyMean-0.001, the presented frame still darkens with AO on, and the
   independent row-orientation pearson (unchanged invariant, >0.5) holds.
   The invariants (pearson, ao-not-overdark, sky-clear) are NOT relaxed. */
function assertBuffers(tag, r, expectW, expectH, relaxed = false) {
  console.log(`buffers[${tag}]`, JSON.stringify({
    w: r.w, h: r.h, sky: r.sky, surf: r.surf, dMin: r.dMin, dMax: r.dMax,
    nearPlaneFrac: r.nearPlaneFrac, distP05: r.distP05, distMedian: r.distMedian, distP95: r.distP95,
    aoSkyClear: r.aoSkyClear, aoSurfMean: r.aoSurfMean, aoSurfMin: r.aoSurfMin
  }));
  check(`${tag}:gbuffer-size`, r.w === expectW && r.h === expectH, `${r.w}x${r.h} expect ${expectW}x${expectH}`);
  check(`${tag}:depth-range`, r.badDepth === 0 && r.dMax <= 1.0001,
    `min=${r.dMin.toFixed(4)} max=${r.dMax.toFixed(4)} bad=${r.badDepth}`);
  /* The resolve's validity flag must track the aux attachment's weight. If the
     attachment is cleared to alpha 1, resolveValid balloons to the full frame
     and the sky resolves to depth 0. */
  check(`${tag}:aux-clear-weight`, Math.abs(r.resolveValid - r.auxWeighted) <= r.w * r.h * 0.01 &&
    r.auxWeighted < r.w * r.h * 0.98,
    `resolveValid=${r.resolveValid} auxWeighted=${r.auxWeighted} of ${r.w * r.h}`);
  check(`${tag}:surface-pixels`, r.surfFrac > 0.05 && r.surfFrac < 0.98,
    `surfFrac=${r.surfFrac.toFixed(3)} sky=${r.sky}`);
  /* Depth ENCODING: a wrong clip convention (WebGL ndc z written raw) clamps
     half the scene onto the near plane and halves every distance. */
  check(`${tag}:depth-encoding`, r.nearPlaneFrac < 0.02 && r.distP05 > r.near * 1.5 &&
    r.distMedian > 3 && r.distMedian < r.far * 0.9,
    `nearPlaneFrac=${r.nearPlaneFrac.toFixed(4)} p05=${r.distP05.toFixed(2)} ` +
    `median=${r.distMedian.toFixed(2)} p95=${r.distP95.toFixed(2)}`);
  check(`${tag}:normals-unit`, r.nValid > 0 && r.nBad === 0,
    `bad=${r.nBad} valid=${r.nValid} meanLen=${r.nLenMean.toFixed(4)}`);
  check(`${tag}:ao-range`, r.aoBad === 0, `bad=${r.aoBad}`);
  /* GTAO's gather-min bleeds occlusion one texel over silhouettes, so the
     sky is "mostly clear" rather than strictly clear. */
  check(`${tag}:ao-sky-clear`, r.aoSkyClear >= 0.85,
    `skyClear=${r.aoSkyClear.toFixed(4)} skyMin=${r.aoSkyMin.toFixed(4)}`);
  check(`${tag}:ao-occlusion-exists`, r.aoSurfMin < (relaxed ? 0.97 : 0.9) &&
    r.aoSurfMean < (relaxed ? 0.999 : 0.995),
    `surfMin=${r.aoSurfMin.toFixed(4)} surfMean=${r.aoSurfMean.toFixed(4)}`);
  check(`${tag}:ao-not-overdark`, r.aoSurfDeep < 0.05, `deepFrac=${r.aoSurfDeep.toFixed(4)}`);
  /* buffer-internal orientation: a V flip would put surface AO on the sky rows */
  check(`${tag}:ao-orientation`, r.aoSkyClear >= 0.85 &&
    r.aoSurfMean < r.aoSkyMean - (relaxed ? 0.001 : 0.005),
    `skyMean=${r.aoSkyMean.toFixed(4)} surfMean=${r.aoSurfMean.toFixed(4)}`);
}

async function runBuffers(tag, query, expectW, expectH, relaxed = false) {
  const { page, logs } = await openPage(browser, `${base}/dev/pipe.html?${query}`,
    { width: VIEW_W, height: VIEW_H });
  try {
    await waitReady(page, 240000);
    const r = await page.evaluate(readBuffers, [HALF, BANDS]);
    if (r.error) throw new Error(r.error);
    assertBuffers(tag, r, expectW, expectH, relaxed);
    const errs = pageErrors(logs);
    check(`${tag}:no-pageerrors`, errs.length === 0, errs.slice(0, 2).join(' | '));
    return r;
  } finally {
    await page.context().close();
  }
}

try {
  const q = `realm=${realm}&shot=hero&seed=aster&count=${count}&freeze=1`;
  /* 1. default backend, full resolution */
  /* relaxed since ao6 recalibration (see assertBuffers): 0.9953/0.5605/0.705 */
  const full = await runBuffers('webgpu', `${q}&gbuf=1`, VIEW_W / 2, VIEW_H / 2, true);

  /* 2. dynamic resolution (M4.2 canvas/internal decoupling): at scale<1 the
     canvas (drawing buffer) stays at tier size (1600x900) while only the
     pipeline RTs shrink, so the G-buffer — sized 0.5 * drawingBuffer — stays
     800x450. The old pre-M4.2 expectation (0.5 * base * scale = 480x270) is
     obsolete; see renderer.js applyScale(). */
  const scale = 0.6;
  await runBuffers('scale0.6', `${q}&gbuf=1&scale=${scale}`,
    VIEW_W / 2, VIEW_H / 2, true);

  /* 3. WebGL2 fallback with the pass forced on (M1.8 allows ?gbuf=1). The
     fallback caps at tier 2, so GTAO runs 4 samples instead of q3's 6. */
  await runBuffers('webgl', `${q}&gbuf=1&backend=webgl`, VIEW_W / 2, VIEW_H / 2, true);

  /* 4. end-to-end AO on vs off on the same cloud/camera, with row profiles */
  const frames = {};
  for (const mode of ['1', '0']) {
    const { page, logs } = await openPage(browser, `${base}/dev/pipe.html?${q}&gbuf=${mode}`,
      { width: VIEW_W, height: VIEW_H });
    try {
      await waitReady(page, 240000);
      frames[mode] = await page.evaluate(readFrame, [HALF, BANDS]);
      const errs = pageErrors(logs);
      check(`no-pageerrors-${mode}`, errs.length === 0, errs.slice(0, 2).join(' | '));
    } finally {
      await page.context().close();
    }
  }
  console.log('means', JSON.stringify({ on: frames['1'].all, off: frames['0'].all }));
  check('ao-darkens-frame', frames['1'].all < frames['0'].all,
    `on=${frames['1'].all.toFixed(5)} off=${frames['0'].all.toFixed(5)}`);
  check('ao-keeps-sky', frames['1'].top >= frames['0'].top * 0.985,
    `topOn=${frames['1'].top.toFixed(5)} topOff=${frames['0'].top.toFixed(5)}`);
  /* Independent orientation guard: per-row darkening must follow per-row
     occlusion. Both buffers are top-first, so a composite that sampled aoRT
     upside down flips this correlation negative. */
  const delta = frames['0'].bands.map((v, i) => v - frames['1'].bands[i]);
  const occ = full.aoBands.map((v) => 1 - v);
  const corr = pearson(delta, occ);
  check('ao-row-orientation', corr > 0.5, `pearson=${corr.toFixed(3)}`);
} finally {
  await browser.close();
  await server.close();
}

console.log(failed ? 'GTAO-FAIL' : 'GTAO-OK');
process.exit(failed ? 1 : 0);
