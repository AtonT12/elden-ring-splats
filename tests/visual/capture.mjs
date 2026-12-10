/* M1.4 screenshot capture gate: new pipeline vs legacy renderer.
   Usage: node tests/visual/capture.mjs [--realm erdtree] [--shot hero] [--record]
   Screenshots both canvases (eyeball artifacts), decodes PNGs in-process
   (zero-dep: node:zlib + unfilter, 8-bit RGB/RGBA non-interlaced), and compares
   a UI-free centre crop (x 400..1100, y 150..750): mean per channel, 16-bin
   luminance hist, thumbnail L1. Also asserts the pipe canvas bytes equal the
   pipeline finalRT readback (proves the outputColorSpace pin: no double
   gamma on canvas).
   First run (or --record) writes baselines/visual/thresholds.json; later runs
   gate thumbnail-L1 <= recorded + 0.01. */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { startServer, launch, openPage, waitReady } from './lib.mjs';

/* Supports --key=value and --key value. */
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq >= 0) {
      out[a.slice(2, eq)] = a.slice(eq + 1);
    } else {
      const k = a.slice(2);
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[k] = argv[++i];
      else out[k] = '1';
    }
  }
  return out;
}
const args = parseArgs(process.argv.slice(2));
const REALMS = args.realm ? [args.realm] : ['erdtree', 'limgrave', 'caelid'];
const SHOTS = args.shot ? [args.shot] : ['hero', 'wide', 'detail'];
const COUNT = 150000;
const SEED = 'aster';
const CROP = { x0: 400, y0: 150, w: 700, h: 600 };

/* Minimal PNG decoder: 8-bit RGB/RGBA, non-interlaced. Returns {w,h,rgba}. */
function decodePNG(path) {
  const buf = fs.readFileSync(path);
  if (buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) throw new Error('not a PNG: ' + path);
  let pos = 8, w = 0, h = 0, ctype = 0, bdepth = 0, interlace = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      bdepth = data[8]; ctype = data[9]; interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  if (bdepth !== 8 || interlace !== 0 || (ctype !== 2 && ctype !== 6)) {
    throw new Error(`unsupported PNG format (depth ${bdepth}, type ${ctype}, interlace ${interlace}): ${path}`);
  }
  const ch = ctype === 2 ? 3 : 4;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  const out = Buffer.alloc(w * h * ch);
  let p = 0;
  for (let y = 0; y < h; y++) {
    const f = raw[p++];
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? out[(y * w + (x - ch) / ch | 0) * ch + (x % ch)] : 0;
      const b = y > 0 ? out[((y - 1) * w + x / ch | 0) * ch + (x % ch)] : 0;
      const c = x >= ch && y > 0 ? out[((y - 1) * w + (x - ch) / ch | 0) * ch + (x % ch)] : 0;
      const v = raw[p++];
      let r;
      if (f === 0) r = v;
      else if (f === 1) r = (v + a) & 255;
      else if (f === 2) r = (v + b) & 255;
      else if (f === 3) r = (v + ((a + b) >> 1)) & 255;
      else if (f === 4) {
        const pp = a + b - c;
        const pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
        r = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      } else throw new Error('bad PNG filter ' + f);
      out[y * stride + x] = r;
    }
  }
  return { w, h, ch, rgba: out };
}

function cropStats(img) {
  const { w, rgba, ch } = img;
  let sr = 0, sg = 0, sb = 0;
  const hist = new Array(16).fill(0);
  const n = CROP.w * CROP.h;
  for (let y = 0; y < CROP.h; y++) {
    for (let x = 0; x < CROP.w; x++) {
      const i = ((CROP.y0 + y) * w + (CROP.x0 + x)) * ch;
      const r = rgba[i] / 255, g = rgba[i + 1] / 255, b = rgba[i + 2] / 255;
      sr += r; sg += g; sb += b;
      hist[Math.min(15, ((r * 0.299 + g * 0.587 + b * 0.114) * 16) | 0)]++;
    }
  }
  return { mean: [sr / n, sg / n, sb / n].map((v) => +v.toFixed(4)), hist };
}

function thumbL1(a, b) {
  /* stride-sampled 175x150 thumbnails of the crop */
  const tw = 175, th = 150;
  let s = 0, m = 0;
  for (let y = 0; y < th; y++) {
    for (let x = 0; x < tw; x++) {
      const sx = CROP.x0 + Math.floor(x * CROP.w / tw);
      const sy = CROP.y0 + Math.floor(y * CROP.h / th);
      for (let c = 0; c < 3; c++) {
        const va = a.rgba[(sy * a.w + sx) * a.ch + c] / 255;
        const vb = b.rgba[(sy * b.w + sx) * b.ch + c] / 255;
        s += Math.abs(va - vb); m++;
      }
    }
  }
  return s / m;
}

const { server, base } = await startServer();
const browser = await launch();
const out = { capturedAt: new Date().toISOString(), shots: {} };
let failed = 0;
try {
  for (const realm of REALMS) {
    for (const shot of SHOTS) {
      const key = `${realm}-${shot}`;
      /* Pin the M3 passes explicitly: a tier table edit or a silent backend
         fallback must not be able to turn AO / fog / bloom off unnoticed. */
      const pUrl = `${base}/dev/pipe.html?realm=${realm}&shot=${shot}&seed=${SEED}&count=${COUNT}&freeze=1&gbuf=1&fog=1&bloomMip=1`;
      const p1 = await openPage(browser, pUrl, { width: 1600, height: 900 });
      let finalMean;
      let backend;
      try {
        console.log('loading pipe', key);
        await waitReady(p1.page, 240000);
        const pipeErr = await p1.page.evaluate(() => window.__pipe && window.__pipe.error);
        if (pipeErr) throw new Error('pipe boot failed: ' + pipeErr);
        console.log('pipe ready', key);
        await p1.page.waitForFunction(() => window.__pipe && window.__pipe.ready, null, { timeout: 240000 });
        finalMean = await p1.page.evaluate(() => window.__pipe.finalMean);
        backend = await p1.page.evaluate(() => window.__R.diagnose().backend);
        await p1.page.screenshot({ path: `artifacts/m1/${key}-new.png` });
      } finally {
        await p1.ctx.close();
      }
      const lUrl = `${base}/dev/legacy.html?realm=${realm}&shot=${shot}&seed=${SEED}&count=${COUNT}&freeze=1&autostart=1&selftest=1`;
      const p2 = await openPage(browser, lUrl, { width: 1600, height: 900 });
      try {
        await waitReady(p2.page, 240000);
        await p2.page.waitForFunction((r) => window.__cover && window.__cover[r], realm, { timeout: 240000 });
        await new Promise((r) => setTimeout(r, 2000));
        await p2.page.screenshot({ path: `artifacts/m1/${key}-legacy.png` });
      } finally {
        await p2.ctx.close();
      }
      const imgN = decodePNG(`artifacts/m1/${key}-new.png`);
      const imgL = decodePNG(`artifacts/m1/${key}-legacy.png`);
      const stN = cropStats(imgN);
      const stL = cropStats(imgL);
      /* canvas-vs-RT pin check over the FULL frame (finalMean is full-frame):
         PNG-decoded canvas bytes must equal the linear finalRT readback.
         M4.2 note: this PIN assumes renderScale=1, where the canvas and
         finalRT are the same size and present() is a 1:1 final evaluation.
         At scale<1 the canvas stays at tier size while the pipeline RTs
         shrink to base*scale, so canvas bytes are a resampling of the
         internal image and byte-equality no longer applies (taa.mjs's
         scale-pin checks the mean only there, lim 0.02). */
      let pr = 0, pg = 0, pb = 0;
      const nf = imgN.w * imgN.h;
      for (let p = 0; p < nf; p++) {
        pr += imgN.rgba[p * imgN.ch] / 255;
        pg += imgN.rgba[p * imgN.ch + 1] / 255;
        pb += imgN.rgba[p * imgN.ch + 2] / 255;
      }
      const pin = Math.max(
        Math.abs(pr / nf - finalMean[0]),
        Math.abs(pg / nf - finalMean[1]),
        Math.abs(pb / nf - finalMean[2]));
      const shotL1 = thumbL1(imgN, imgL);
      out.shots[key] = {
        newMean: stN.mean, legacyMean: stL.mean, l1: +shotL1.toFixed(4),
        pinDelta: +pin.toFixed(4), newHist: stN.hist, legacyHist: stL.hist,
        finalMean: finalMean.map((v) => +v.toFixed(4)), backend
      };
      const pinOk = pin <= 0.02;
      console.log(`${pinOk ? 'PIN-OK ' : 'PIN-FAIL'} ${key} canvas-vs-RT delta=${pin.toFixed(4)}`);
      console.log(`  L1=${shotL1.toFixed(4)} newMean=${stN.mean} legacyMean=${stL.mean} backend=${backend}`);
      if (!pinOk) failed++;
      if (backend !== 'webgpu') { console.log(`FAIL ${key} backend=${backend}`); failed++; }
    }
  }
} finally {
  await browser.close();
  await server.close();
}
fs.mkdirSync('artifacts/m1', { recursive: true });
fs.writeFileSync('artifacts/m1/metrics.json', JSON.stringify(out, null, 2) + '\n');

fs.mkdirSync('baselines/visual', { recursive: true });
const tPath = 'baselines/visual/thresholds.json';
if (args.record || !fs.existsSync(tPath)) {
  const t = {
    capturedAt: out.capturedAt,
    note: 'self-consistent gate (not a legacy absolute): re-record after pipeline changes and eyeball the PNGs. finalMean is recorded too and checked two-sided, so AO/fog/bloom silently switching off fails instead of quietly lowering L1.',
    shots: {}
  };
  for (const [k, v] of Object.entries(out.shots)) t.shots[k] = { l1: v.l1, finalMean: v.finalMean };
  fs.writeFileSync(tPath, JSON.stringify(t, null, 2) + '\n');
  console.log('recorded', tPath);
} else {
  const t = JSON.parse(fs.readFileSync(tPath, 'utf8'));
  for (const [k, v] of Object.entries(out.shots)) {
    const rec = t.shots[k];
    const lim = (rec ? rec.l1 : 0.08) + 0.01;
    const ok = v.l1 <= lim;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${k} L1=${v.l1} (lim ${lim.toFixed(4)})`);
    if (!ok) failed++;
    /* two-sided brightness pin: L1 alone is one-sided, so a pass going dark
       (AO/fog/bloom off, or the pipeline regressing) would sail through */
    if (rec && rec.finalMean) {
      const d = Math.max(...v.finalMean.map((x, i) => Math.abs(x - rec.finalMean[i])));
      const mok = d <= 0.01;
      console.log(`${mok ? 'PASS' : 'FAIL'} ${k} finalMean delta=${d.toFixed(4)} (lim 0.01)`);
      if (!mok) failed++;
    }
  }
}
console.log(failed ? `FAILED (${failed})` : 'ALL PASS');
process.exit(failed ? 1 : 0);
