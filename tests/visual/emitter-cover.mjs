/* emitter-cover.mjs — M5 emitter-only coverage gate (plan §2 risk 2, M5.3).
   For each named emitter, builds that emitter ALONE at its production quota
   (the 150k quota from createBuilder+runEmitter — deliberately not
   build()+finish(), whose pad-to-target would clone-inflate a lone emitter
   up to the full target), uploads it through the real facade (dev/pipe),
   settles the 16-frame Halton accumulation and measures accumulated alpha:
     ROI   probe ROI ([0.20,0.28]-[0.80,0.48], bottom-origin as in
           dev/probe.js) hole (<13/255) / thin (<230/255) / mean
     full  whole-frame cover (alpha > 0.02) / meanAlpha
     speckle  ROI fraction of sparse pixels (0.02 < a <= 0.35) with high
           local contrast (max |a - neighbour| > 0.25) — isolated flecks
           rather than a continuous band (the "点状色块" failure mode)
   far/cloudsea are class 0 (FAR* materials, never G-buffer): as background
   bands they legitimately accumulate far less alpha than the whole-scene
   ROI mean, so the gate asserts COVER (hole / speckle / full-frame cover)
   for them and reports mean without gating on it.
   Usage: node tests/visual/emitter-cover.mjs [--only far,cloudsea]
          [--realm erdtree] [--count 150000] */
import { startServer, launch, openPage, waitReady } from './lib.mjs';

/* Supports --key=value and --key value (capture.mjs convention). */
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq >= 0) out[a.slice(2, eq)] = a.slice(eq + 1);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[a.slice(2)] = argv[++i];
    else out[a.slice(2)] = '1';
  }
  return out;
}
const args = parseArgs(process.argv.slice(2));
const REALMS = args.realm ? [args.realm] : ['erdtree', 'limgrave', 'caelid'];
const ONLY = (args.only || 'far,cloudsea').split(',').filter(Boolean);
const COUNT = Number(args.count || 150000);

/* First M5.3 run (SwiftShader, hero shot, 150k quotas), worst realm + pad:
   far      hole 0.0595/0.3455/0.4455, cover 0.370/0.378/0.402, speckle 0
   cloudsea hole 0.2059/0.5096/0.6542, cover 0.214/0.230/0.248, speckle 0
   (erdtree/limgrave/caelid). Bounds below are those worst values padded. */
/* M5.4 (mode-8 cloth): banners exists only in erdtree, castle (which carries
   the two keep-front cloth banners) only in limgrave — run them per-realm:
     node tests/visual/emitter-cover.mjs --only banners --realm erdtree
     node tests/visual/emitter-cover.mjs --only castle  --realm limgrave
   Both are sparse in the hero ROI by design (5 small cloth quads at R=8 /
   one keep at (5.6,-4.2)), so hole is legitimately high and full-frame
   cover tiny; what the gate pins is exact quota, low speckle, and a
   non-trivial cover floor (a vanished/invisible emitter fails cover while
   exact-quota still passes). First M5.4 measurements (150k quotas):
   banners hole 0.9740, cover 0.0032, speckle 0.0022;
   castle  hole 0.8974, cover 0.0466, speckle 0.0002. Bounds padded below. */
/* M5.1 (mode-6 leaf clusters, erdtree only):
     node tests/visual/emitter-cover.mjs --only leafClusters --realm erdtree
   Clusters sit in canopyGroups (mean y≈16.6, y 8.8..21.9), i.e. above the
   hero ROI ([0.20,0.28]-[0.80,0.48]) — the pre-existing canopy emitter alone
   measures the same way (hole 1.0, cover 0.0359), so ROI hole is legitimately
   1.0 here and the binding constraints are exact-quota (cloned=0), speckle,
   and the full-frame cover floor (a vanished emitter fails cover).
   First M5.1 measurements (150k quota): produced=6119=quota, cloned=0,
   hole 1.0, thin 1.0, mean 0, cover 0.0311, speckle 0. Bounds padded below. */
/* M5.2 (mode-7 grass, all three realms; limgrave reuses WET_GRASS):
     node tests/visual/emitter-cover.mjs --only grass
   Grass is a thin overlay on the ground emitter (r=0.055 splats in tight
   tufts, radius 13), so alone it cannot fill the ROI the ground covers:
   ROI hole is legitimately high and thin ~1.0; the binding constraints are
   exact-quota (cloned=0), speckle, and the full-frame cover floor (a
   vanished emitter fails cover while exact-quota still passes).
   First M5.2 measurements (150k quotas, erdtree/limgrave/caelid):
   produced 6999/7932/8610 = quota, cloned=0;
   hole 0.8336/0.7615/0.7105, thin 0.9944/0.9927/0.9920,
   cover 0.0225/0.0384/0.0497, speckle 0.0175/0.0217/0.0252.
   Bounds are those worst values padded (hole +0.07, speckle +0.007,
   cover floor lowered to 0.015). */
const BOUNDS = {
  far: { holeMax: 0.55, speckleMax: 0.02, coverMin: 0.25 },
  cloudsea: { holeMax: 0.75, speckleMax: 0.02, coverMin: 0.12 },
  banners: { holeMax: 0.99, speckleMax: 0.02, coverMin: 0.0015 },
  castle: { holeMax: 0.95, speckleMax: 0.02, coverMin: 0.02 },
  leafClusters: { holeMax: 1.0, speckleMax: 0.02, coverMin: 0.02 },
  grass: { holeMax: 0.90, speckleMax: 0.032, coverMin: 0.015 },
  /* M5.5 (water surface, limgrave only):
       node tests/visual/emitter-cover.mjs --only water --realm limgrave
     Three small discs (R 2.2/1.4/1.1) at ground level, so alone it cannot
     fill the hero ROI the ground covers: ROI hole is legitimately high;
     the binding constraints are exact-quota (cloned=0), speckle, and the
     full-frame cover floor (a vanished emitter fails cover while
     exact-quota still passes). First M5.5 measurement (150k quota):
     produced=6565=quota, cloned=0, hole 0.9436, speckle 0.0021,
     cover 0.0069. Bounds are that measurement padded. */
  water: { holeMax: 0.97, speckleMax: 0.01, coverMin: 0.004 },
};

const HALF = `
function halfToFloat(h) {
  const s = (h & 0x8000) >> 15, e = (h & 0x7C00) >> 10, f = h & 0x03FF;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 0x1F) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}`;

/* Page-context measurement: build one emitter at its production quota,
   upload it alone, settle accum, return ROI/full alpha stats. */
const measureEmitter = async ([HALF_SRC, spec]) => {
  const R = window.__R;
  const cam = window.__cam;
  const halfToFloat = new Function(HALF_SRC + '; return halfToFloat;')();
  const sample = await import('/src/gen/sample.js');
  const sdfMod = await import('/src/art/sdf/index.js');
  const scene = sdfMod.sdf.scenes[spec.realm];
  if (!scene) return { error: 'unknown realm ' + spec.realm };
  const idx = scene.emit.findIndex((e) => e.name === spec.emitter);
  if (idx < 0) return { error: 'no emitter ' + spec.emitter + ' in ' + spec.realm };
  const builder = sample.createBuilder(scene, 'aster', spec.count, { only: [spec.emitter] });
  builder.runEmitter(idx);
  const cloud = builder.B;
  const per = (cloud.fillStats.perEmitter || []).find((p) => p.name === spec.emitter) || {};
  await R.upload(cloud, cam);
  R.opts.gbuffer = 0;
  R.opts.fog = 0;
  R.opts.bloomMip = 0;
  R.opts.viewMode = 0;
  R.opts.drawClass = -1;
  R.accumReset();
  for (let k = 0; k < 24; k++) {
    await R.draw(cam, 0, R.w / R.h);
    if (R.accumK >= 16) break;
  }
  const rt = R.pipe.targets.accum;
  const k = Math.max(1, R.pipe.accum.k);
  const buf = await R.three.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height);
  const W = rt.width, H = rt.height;
  const alpha = new Float32Array(W * H);
  for (let p = 0; p < W * H; p++) {
    alpha[p] = Math.max(0, halfToFloat(buf[p * 4 + 3])) / k;
  }
  /* probe ROI, bottom-origin [0.20,0.28]-[0.80,0.48] -> top-first rows */
  const rx = Math.floor(0.20 * W), rw = Math.floor(0.60 * W);
  const rh = Math.floor(0.20 * H), ry = H - Math.floor(0.28 * H) - rh;
  const stats = (x0, y0, w, h) => {
    let hole = 0, thin = 0, sum = 0, speckle = 0;
    const n = w * h;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const a = alpha[(y0 + y) * W + (x0 + x)];
        sum += a;
        if (a < 13 / 255) hole++;
        if (a < 230 / 255) thin++;
        if (a > 0.02 && a <= 0.35) {
          let g = 0;
          if (x + 1 < w) g = Math.max(g, Math.abs(a - alpha[(y0 + y) * W + (x0 + x + 1)]));
          if (y + 1 < h) g = Math.max(g, Math.abs(a - alpha[(y0 + y + 1) * W + (x0 + x)]));
          if (g > 0.25) speckle++;
        }
      }
    }
    return { hole: hole / n, thin: thin / n, mean: sum / n, speckle: speckle / n };
  };
  let covered = 0, fsum = 0;
  for (let p = 0; p < alpha.length; p++) {
    fsum += alpha[p];
    if (alpha[p] > 0.02) covered++;
  }
  return {
    emitter: spec.emitter,
    produced: cloud.count,
    quota: per.quota || 0,
    cloned: per.cloned || 0,
    roi: stats(rx, ry, rw, rh),
    full: { cover: covered / alpha.length, meanAlpha: fsum / alpha.length },
    w: W, h: H, k,
  };
};

const { server, base } = await startServer();
const browser = await launch();
let failed = 0;
const check = (name, cond, detail) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`);
  if (!cond) failed = 1;
};

try {
  for (const realm of REALMS) {
    /* Small boot cloud (the emitter-only uploads replace it); gbuf/fog/bloom
       off so the measurement is the raw accumulated splat alpha. */
    const url = `${base}/dev/pipe.html?realm=${realm}&shot=hero&seed=aster&count=5000&freeze=1&gbuf=0&fog=0&bloomMip=0`;
    const { page, logs } = await openPage(browser, url, { width: 1600, height: 900 });
    try {
      await waitReady(page, 240000);
      for (const emitter of ONLY) {
        const r = await page.evaluate(measureEmitter, [HALF, { realm, emitter, count: COUNT }]);
        if (r.error) {
          check(`${realm}/${emitter}:built`, false, r.error);
          continue;
        }
        const b = BOUNDS[emitter] || BOUNDS.far;
        console.log(`${realm}/${emitter}`, JSON.stringify(r));
        check(`${realm}/${emitter}:exact-quota`, r.produced > 0 && r.produced === r.quota && r.cloned === 0,
          `produced=${r.produced} quota=${r.quota} cloned=${r.cloned}`);
        check(`${realm}/${emitter}:roi-hole`, r.roi.hole <= b.holeMax,
          `hole=${r.roi.hole.toFixed(4)} (lim ${b.holeMax}) thin=${r.roi.thin.toFixed(4)} mean=${r.roi.mean.toFixed(4)}`);
        check(`${realm}/${emitter}:speckle`, r.roi.speckle <= b.speckleMax,
          `speckle=${r.roi.speckle.toFixed(4)} (lim ${b.speckleMax})`);
        check(`${realm}/${emitter}:full-cover`, r.full.cover >= b.coverMin,
          `cover=${r.full.cover.toFixed(4)} (min ${b.coverMin}) meanAlpha=${r.full.meanAlpha.toFixed(4)}`);
      }
      const errs = logs.filter((l) => l.includes('pageerror') || l.includes('[error]'));
      check(`${realm}:no-pageerrors`, errs.length === 0, errs.slice(0, 2).join(' | '));
    } finally {
      await page.context().close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}

console.log(failed ? 'EMITTER-COVER-FAIL' : 'EMITTER-COVER-OK');
process.exit(failed ? 1 : 0);
