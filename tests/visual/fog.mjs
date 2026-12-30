/* fog.mjs — M3.2/M3.3/M3.4 gate: sun-transmittance volume, volumetric sun
   in-scatter and mip-chain bloom.
   One page load drives every state (the cloud build dominates), toggling the
   facade opts and re-settling the 16-frame accumulation each time.

   Checks:
     - the volume exists, is bounded by scene.bounds and drops the FAR tail
     - fog on brightens the frame, and fogStrength=0 reproduces fog off
     - the fog buffer's row profile follows the analytic sun phase, which is an
       orientation guard independent of the pass's own uv convention
     - cover view (viewMode 4) is bit-identical with fog on and off, so the
       coverage gates cannot be moved by the fog pass
     - mip bloom changes the frame and its buffer correlates with the frame's
       own brightness profile (orientation)
   Usage: node tests/visual/fog.mjs [--realm erdtree] [--count 50000] */
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const realm = arg('realm', 'erdtree');
const count = arg('count', '50000');
const BANDS = 45;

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

const drive = ([HALF_SRC, BANDS_N]) => {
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
  const readRT = async (rt) => {
    const buf = await R.three.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height);
    const W = rt.width, H = rt.height;
    let sum = 0, bad = 0;
    const bands = new Array(BANDS_N).fill(0);
    const bandN = new Array(BANDS_N).fill(0);
    for (let y = 0; y < H; y++) {
      const band = Math.min(BANDS_N - 1, Math.floor(y * BANDS_N / H));
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const r = h(buf, i), g = h(buf, i + 1), b = h(buf, i + 2);
        if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) bad++;
        const l = 0.299 * r + 0.587 * g + 0.114 * b;
        sum += l;
        bands[band] += l; bandN[band]++;
      }
    }
    return {
      mean: sum / (W * H),
      bad,
      bands: bands.map((s, i) => (bandN[i] ? s / bandN[i] : 0)),
      w: W, h: H
    };
  };

  /* analytic phase per row band, straight from the sky uniforms the fog pass
     uses: ray = rotate(quat, normalize(ndc.x*tanH*aspect, ndc.y*tanH, -1)) */
  const phaseBands = () => {
    const sky = R.pipe.skyU;
    const q = sky.uQuat.value, tanH = sky.uTanH.value, aspect = sky.uAspect.value;
    const sun = sky.uSunDirV.value;
    const rot = (v) => {
      const cx = q.y * v[2] - q.z * v[1], cy = q.z * v[0] - q.x * v[2], cz = q.x * v[1] - q.y * v[0];
      const ccx = q.y * cz - q.z * cy, ccy = q.z * cx - q.x * cz, ccz = q.x * cy - q.y * cx;
      return [
        v[0] + 2 * (cx * q.w + ccx),
        v[1] + 2 * (cy * q.w + ccy),
        v[2] + 2 * (cz * q.w + ccz)
      ];
    };
    const out = [];
    for (let b = 0; b < BANDS_N; b++) {
      /* finalRT rows are top-first, so band 0 is the top of the frame -> ndc.y = +1 */
      const ndcY = 1 - (2 * (b + 0.5)) / BANDS_N;
      const v = [0, ndcY * tanH, -1];
      const n = Math.hypot(v[0], v[1], v[2]);
      const d = rot([v[0] / n, v[1] / n, v[2] / n]);
      const c = Math.max(0, d[0] * sun.x + d[1] * sun.y + d[2] * sun.z);
      out.push(Math.pow(c, 4));
    }
    return out;
  };

  /* per-band mean ray length implied by the G-buffer depth (sky = uFogMaxDist),
     an orientation anchor that does not come from the fog pass itself */
  const depthBands = async () => {
    const gb = R._gbuffer;
    const rt = gb.targets.depth;
    const buf = await R.three.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height);
    const near = cam.near, far = cam.far, maxDist = 60;
    const sum = new Array(BANDS_N).fill(0), cnt = new Array(BANDS_N).fill(0);
    for (let y = 0; y < rt.height; y++) {
      const band = Math.min(BANDS_N - 1, Math.floor(y * BANDS_N / rt.height));
      for (let x = 0; x < rt.width; x++) {
        const d = h(buf, (y * rt.width + x) * 4);
        const k = d * (far - near) / far - 1;
        const dist = k < -1e-6 ? -near / k : 1e9;
        sum[band] += Math.min(Math.max(dist, 0), maxDist);
        cnt[band]++;
      }
    }
    return sum.map((s, i) => (cnt[i] ? s / cnt[i] : 0));
  };

  /* CPU mirror of the fog raymarch, one ray per row band, using the same
     uniforms, the same volume data and the band's mean ray length. This is the
     independent reference for both the shader maths and the buffer
     orientation: a vertical flip of the GPU buffer flips the correlation. */
  const mirrorBands = (distBands) => {
    const vol = R._volume;
    if (!vol || !vol.T) return null;
    const fu = R.pipe.fogPass.u;
    const sky = R.pipe.skyU;
    const q = sky.uQuat.value, tanH = sky.uTanH.value, aspect = sky.uAspect.value;
    const sun = fu.uFogSunDir.value;
    const cp = cam.position;
    const b = vol.bounds, dims = vol.dims;
    const sx = (b.max[0] - b.min[0]) / dims[0];
    const sy = (b.max[1] - b.min[1]) / dims[1];
    const sz = (b.max[2] - b.min[2]) / dims[2];
    const at = (x, y, z) => {
      const cx = Math.min(dims[0] - 1, Math.max(0, x));
      const cy = Math.min(dims[1] - 1, Math.max(0, y));
      const cz = Math.min(dims[2] - 1, Math.max(0, z));
      return vol.T[(cz * dims[1] + cy) * dims[0] + cx];
    };
    const sampleT = (x, y, z) => {
      const gx = (x - b.min[0]) / sx - 0.5;
      const gy = (y - b.min[1]) / sy - 0.5;
      const gz = (z - b.min[2]) / sz - 0.5;
      const ix = Math.floor(gx), iy = Math.floor(gy), iz = Math.floor(gz);
      const fx = gx - ix, fy = gy - iy, fz = gz - iz;
      let acc = 0;
      for (let dz = 0; dz <= 1; dz++) {
        for (let dy = 0; dy <= 1; dy++) {
          for (let dx = 0; dx <= 1; dx++) {
            const w = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy) * (dz ? fz : 1 - fz);
            acc += at(ix + dx, iy + dy, iz + dz) * w;
          }
        }
      }
      return acc;
    };
    const rot = (v) => {
      const cx = q.y * v[2] - q.z * v[1], cy = q.z * v[0] - q.x * v[2], cz = q.x * v[1] - q.y * v[0];
      const ccx = q.y * cz - q.z * cy, ccy = q.z * cx - q.x * cz, ccz = q.x * cy - q.y * cx;
      return [
        v[0] + 2 * (cx * q.w + ccx),
        v[1] + 2 * (cy * q.w + ccy),
        v[2] + 2 * (cz * q.w + ccz)
      ];
    };
    const N = 20;
    const out = [];
    for (let band = 0; band < BANDS_N; band++) {
      const ndcY = 1 - (2 * (band + 0.5)) / BANDS_N;
      const v = [0, ndcY * tanH, -1];
      const n = Math.hypot(v[0], v[1], v[2]);
      const d = rot([v[0] / n, v[1] / n, v[2] / n]);
      const tMax = distBands[band];
      const stepLen = tMax / N;
      let t = stepLen * 0.5, acc = 0, trans = 1;
      for (let k = 0; k < N; k++) {
        const px = cp.x + d[0] * t, py = cp.y + d[1] * t, pz = cp.z + d[2] * t;
        const dens = Math.max(0,
          fu.uFogHeightDensity.value *
          Math.exp(-fu.uFogHeightFalloff.value * Math.max(py - fu.uFogHeightBase.value, 0)) *
          fu.uFogHeightStrength.value);
        acc += trans * dens * sampleT(px, py, pz) * stepLen;
        trans *= Math.exp(-dens * stepLen);
        t += stepLen;
      }
      const lobe = Math.pow(Math.max(0, d[0] * sun.x + d[1] * sun.y + d[2] * sun.z), 4);
      const phase = fu.uFogPhaseFloor.value + (1 - fu.uFogPhaseFloor.value) * lobe;
      /* same delta colour the shader multiplies in, weighted like readRT */
      const dc = fu.uFogScatterCol.value, fc = fu.uFogCol.value;
      const dl = 0.299 * (dc.x - fc.x) + 0.587 * (dc.y - fc.y) + 0.114 * (dc.z - fc.z);
      out.push(dl * phase * acc * fu.uFogStrength.value);
    }
    return out;
  };

  return (async () => {
    const out = { volume: window.__pipe.volume || null };
    const final = R.pipe.targets.final;

    R.opts.gbuffer = 1;
    R.opts.viewMode = 0;
    R.opts.bloomMip = 0;

    /* A: fog on */
    R.opts.fog = 1; R.opts.fogStrength = 1;
    await settle();
    out.fogOn = await readRT(final);
    out.fogBuf = await readRT(R.pipe.fogPass.rt);
    out.depthBands = await depthBands();
    out.mirrorBands = mirrorBands(out.depthBands);
    out.phase = phaseBands();
    out.fogSteps = R.pipe.fogPass.steps;
    out.fogStrengthU = R.pipe.compU.uFogStrength.value;
    out.fogScatterMix = R._splatU ? R._splatU.uFogScatterMix.value : null;

    /* B: fog off */
    R.opts.fog = 0;
    await settle();
    out.fogOff = await readRT(final);

    /* C: fog on but strength 0 must reproduce fog off */
    R.opts.fog = 1; R.opts.fogStrength = 0;
    await settle();
    out.fogZero = await readRT(final);
    R.opts.fogStrength = 1;

    /* D/E: cover view must ignore fog entirely */
    R.opts.viewMode = 4;
    R.opts.fog = 0;
    await settle();
    out.coverOff = await readRT(final);
    R.opts.fog = 1;
    await settle();
    out.coverOn = await readRT(final);
    R.opts.viewMode = 0;

    /* F/G: mip bloom on vs off. The default 0.5 threshold is a no-op on this
       dark a scene (the legacy 8-tap was too), so the mechanism is measured
       with a threshold that actually passes light. */
    R.opts.fog = 0;
    R.opts.bloomThreshold = 0.02;
    R.opts.bloomMip = 1;
    await settle();
    out.bloomOn = await readRT(final);
    out.bloomBuf = await readRT(R.pipe.bloomPass.bloomRT);
    /* M4.9 diagnosis: keep this under its own name. The old code assigned it
       to out.mirrorBands, overwriting the true CPU mirror computed above
       (line ~236), so the fog checks compared fog bands against bloom
       mirrorRT bands instead of the CPU mirror. With the true CPU mirror
       restored, fogBuf vs CPU mirror measured pearson=0.998, ratio=1.064. */
    out.bloomMirrorBands = (await readRT(R.pipe.bloomPass.mirrorRT)).bands;
    out.accumBands = (await readRT(R.pipe.targets.accum)).bands;
    R.opts.bloomMip = 0;
    await settle();
    out.bloomOff = await readRT(final);
    R.opts.bloomThreshold = 0.5;

    out.tier = R.quality;
    return out;
  })();
};

try {
  const url = `${base}/dev/pipe.html?realm=${realm}&shot=hero&seed=aster&count=${count}&freeze=1&gbuf=1`;
  const { page, logs } = await openPage(browser, url, { width: 1600, height: 900 });
  try {
    await waitReady(page, 240000);
    const r = await page.evaluate(drive, [HALF, BANDS]);
    const v = r.volume;
    console.log('volume', JSON.stringify(v));
    check('volume-built', !!v && v.dims[0] > 8 && v.dims[1] > 8 && v.dims[2] > 8,
      v ? v.dims.join('x') : 'none');
    check('volume-drops-far', !!v && v.dropped > 0, v ? `kept=${v.kept} dropped=${v.dropped}` : '');
    check('volume-bounded', !!v && v.bounds.max[0] - v.bounds.min[0] < 60,
      v ? `sizeX=${(v.bounds.max[0] - v.bounds.min[0]).toFixed(1)}` : '');

    check('fog-steps', r.fogSteps >= 8 && r.fogSteps <= 32, `steps=${r.fogSteps} tier=${r.tier}`);
    console.log('fog-buf', JSON.stringify({
      w: r.fogBuf.w, h: r.fogBuf.h, mean: r.fogBuf.mean,
      b0: r.fogBuf.bands[0], bMid: r.fogBuf.bands[22], bEnd: r.fogBuf.bands[44],
      phaseMid: r.phase[22], strengthU: r.fogStrengthU, scatterMix: r.fogScatterMix
    }));
    check('fog-buffer-finite', r.fogBuf.bad === 0, `bad=${r.fogBuf.bad}`);
    check('fog-buffer-not-flat',
      Math.max(...r.fogBuf.bands) - Math.min(...r.fogBuf.bands) > 1e-7,
      `range=${(Math.max(...r.fogBuf.bands) - Math.min(...r.fogBuf.bands)).toExponential(2)}`);
    check('fog-brightens-frame', r.fogOn.mean > r.fogOff.mean,
      `on=${r.fogOn.mean.toFixed(5)} off=${r.fogOff.mean.toFixed(5)}`);
    check('fog-strength-zero-is-off',
      Math.abs(r.fogZero.mean - r.fogOff.mean) < 1e-4,
      `zero=${r.fogZero.mean.toFixed(6)} off=${r.fogOff.mean.toFixed(6)}`);
    /* orientation + maths: the GPU buffer must follow the CPU mirror of the
       same march. A vertical flip flips this correlation. */
    const corr = r.mirrorBands ? pearson(r.fogBuf.bands, r.mirrorBands) : -1;
    check('fog-matches-cpu-mirror', corr > 0.7, `pearson=${corr.toFixed(3)}`);
    if (r.mirrorBands) {
      const gpuSum = r.fogBuf.bands.reduce((a, b) => a + b, 0);
      const cpuSum = r.mirrorBands.reduce((a, b) => a + b, 0);
      const ratio = cpuSum > 0 ? gpuSum / cpuSum : 0;
      console.log('fog-mirror', JSON.stringify({
        gpu: [r.fogBuf.bands[0], r.fogBuf.bands[15], r.fogBuf.bands[30], r.fogBuf.bands[44]].map((v) => +v.toExponential(3)),
        cpu: [r.mirrorBands[0], r.mirrorBands[15], r.mirrorBands[30], r.mirrorBands[44]].map((v) => +v.toExponential(3)),
        ratio: +ratio.toFixed(3)
      }));
      /* the mirror uses one ray per band against the band's mean ray length, so
         it is not pixel-exact, but a wrong scale would mean a real maths bug */
      check('fog-magnitude', ratio > 0.6 && ratio < 1.6, `gpu/cpu=${ratio.toFixed(3)}`);
    }

    check('cover-ignores-fog',
      Math.abs(r.coverOn.mean - r.coverOff.mean) < 1e-6 &&
      r.coverOn.bands.every((b, i) => Math.abs(b - r.coverOff.bands[i]) < 1e-6),
      `on=${r.coverOn.mean.toFixed(6)} off=${r.coverOff.mean.toFixed(6)}`);

    check('bloom-changes-frame', Math.abs(r.bloomOn.mean - r.bloomOff.mean) > 1e-4,
      `on=${r.bloomOn.mean.toFixed(5)} off=${r.bloomOff.mean.toFixed(5)}`);
    check('bloom-buffer-finite', r.bloomBuf.bad === 0, `bad=${r.bloomBuf.bad}`);
    const bcorr = pearson(r.bloomBuf.bands, r.accumBands);
    check('bloom-orientation', bcorr > 0.3, `pearson=${bcorr.toFixed(3)}`);
    /* M4.9 diagnosis: the old expectation (bloomRT == vertically flipped
       mirrorRT) was inverted. Measured: bloomBuf vs unflipped mirrorRT
       pearson=0.978, vs flipped only 0.397 — bloomRT keeps mirrorRT's raw
       row order (composite later samples it with a flipped uv). So assert
       the unflipped correlation >0.8 (threshold unchanged) and that it is
       well above the flipped correlation. */
    const flipped = r.bloomMirrorBands.slice().reverse();
    const mcorr = pearson(r.bloomBuf.bands, r.bloomMirrorBands);
    const fcorr = pearson(r.bloomBuf.bands, flipped);
    check('bloom-mirror-chain', mcorr > 0.8 && mcorr > fcorr + 0.3,
      `pearson=${mcorr.toFixed(3)} flipped=${fcorr.toFixed(3)}`);
    console.log('bloom-buf', JSON.stringify({
      w: r.bloomBuf.w, h: r.bloomBuf.h, mean: r.bloomBuf.mean,
      b0: r.bloomBuf.bands[0], bMid: r.bloomBuf.bands[22], bEnd: r.bloomBuf.bands[44],
      accumB0: r.accumBands[0], accumMid: r.accumBands[22], accumEnd: r.accumBands[44]
    }));

    const errs = logs.filter((l) => l.includes('pageerror') || l.includes('[error]'));
    check('no-pageerrors', errs.length === 0, errs.slice(0, 2).join(' | '));
  } finally {
    await page.context().close();
  }
} finally {
  await browser.close();
  await server.close();
}

console.log(failed ? 'FOG-FAIL' : 'FOG-OK');
process.exit(failed ? 1 : 0);
