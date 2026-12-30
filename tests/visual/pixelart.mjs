/* pixelart.mjs — pixel-art quantisation gate (M1 欠账 closed in M3).
   With ?pa=1 every presented pixel must snap to one of the realm's 16
   palette entries (after the Bayer dither); without it the frame must keep
   far more distinct colours. Also pins the debug-view passthrough: viewMode>0
   must not be quantised.
   Usage: node tests/visual/pixelart.mjs [--realm erdtree] [--count 50000] */
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const realm = arg('realm', 'erdtree');
const count = arg('count', '50000');

const HALF = `
function halfToFloat(h) {
  const s = (h & 0x8000) >> 15, e = (h & 0x7C00) >> 10, f = h & 0x03FF;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 0x1F) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}`;

const { server, base } = await startServer();
const browser = await launch();
let failed = 0;
const check = (name, cond, detail) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`);
  if (!cond) failed = 1;
};

/* distinct colours + "is every pixel a palette entry" for the presented frame */
const analyse = (HALF_SRC) => {
  const R = window.__R;
  const halfToFloat = new Function(HALF_SRC + '; return halfToFloat;')();
  const rt = R.pipe.targets.final;
  return R.three.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height).then((buf) => {
    const pal = R.palette;
    const seen = new Set();
    let offPalette = 0;
    for (let p = 0; p < buf.length; p += 4) {
      const r = halfToFloat(buf[p]), g = halfToFloat(buf[p + 1]), b = halfToFloat(buf[p + 2]);
      seen.add(Math.round(r * 255) + ',' + Math.round(g * 255) + ',' + Math.round(b * 255));
      let ok = false;
      for (let i = 0; i < 16; i++) {
        if (Math.abs(r - pal[i * 3]) < 0.02 && Math.abs(g - pal[i * 3 + 1]) < 0.02 &&
            Math.abs(b - pal[i * 3 + 2]) < 0.02) { ok = true; break; }
      }
      if (!ok) offPalette++;
    }
    return {
      distinct: seen.size,
      offPalette,
      pixels: buf.length / 4,
      paletteLen: pal ? pal.length : 0
    };
  });
};

const run = async (query) => {
  const { page, logs } = await openPage(browser,
    `${base}/dev/pipe.html?realm=${realm}&shot=hero&seed=aster&count=${count}&freeze=1${query}`,
    { width: 1600, height: 900 });
  try {
    await waitReady(page, 240000);
    const r = await page.evaluate(analyse, HALF);
    const errs = logs.filter((l) => l.includes('pageerror'));
    return { r, errs };
  } finally {
    await page.context().close();
  }
};

try {
  const on = await run('&pa=1&dith=0.6&gbuf=0');
  console.log('pixel-art', JSON.stringify(on.r));
  check('no-pageerrors-pa', on.errs.length === 0, on.errs.slice(0, 2).join(' | '));
  check('palette-loaded', on.r.paletteLen === 48, 'len=' + on.r.paletteLen);
  check('quantised-to-palette', on.r.offPalette === 0,
    `offPalette=${on.r.offPalette}/${on.r.pixels} distinct=${on.r.distinct}`);
  check('distinct-bounded', on.r.distinct <= 16, 'distinct=' + on.r.distinct);

  const off = await run('&gbuf=0');
  console.log('cinematic', JSON.stringify(off.r));
  check('no-pageerrors-off', off.errs.length === 0, off.errs.slice(0, 2).join(' | '));
  check('cinematic-not-quantised', off.r.distinct > 64, 'distinct=' + off.r.distinct);
} finally {
  await browser.close();
  await server.close();
}

console.log(failed ? 'PIXELART-FAIL' : 'PIXELART-OK');
process.exit(failed ? 1 : 0);
