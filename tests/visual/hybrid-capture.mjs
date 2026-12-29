/* hybrid-capture: screenshot harness for the hybrid repr.
   Boots dev/app.html?realm=lands&repr=<repr> for each requested shot
   (freeze=1, 1600x900) and writes <out>/<repr>-<shot>.png plus an
   <out>/capture.json manifest. Per-shot records: repr, cloud hash, mesh
   (window.__app.mesh or null), accumK, backend, pageErrors, logTail.
   Defaults: --repr=hybrid --shots=limgrave --count=150000 --quality=2
   --out=artifacts/hybrid --seed=aster --timeout=300000.
   Optional: --bake=cpu|gpu|both (appended only when given).
   --cam=shot|eye|mid (default shot): shot keeps the URL shot camera;
   eye/mid position the orbit rig from DEV_CAMS (src/art/mesh/slice.js)
   before accumulation so the slice is inspected close up.
   The 16-frame static accumulation is driven explicitly in 4 chunks of 4
   R.draw calls (one page.evaluate per chunk), matching lands-capture.mjs.
   Usage: node tests/visual/hybrid-capture.mjs [--repr hybrid|splat]
     [--shots limgrave] [--count 150000] [--quality 2] [--out artifacts/hybrid]
     [--seed aster] [--timeout 300000] [--bake cpu|gpu|both] [--cam shot|eye|mid] */
import fs from 'node:fs';
import { startServer, launch, openPage, waitReady, parseArgs } from './lib.mjs';

/* Dev cameras for the slice: eye position + look-at target, world space; the
   y values are resolved against the scene ground in the page. Harness-only,
   so they stay out of the production bundle. */
const DEV_CAMS = {
  eye: { eye: [-12, 1.7, 40], target: [-24, 2.0, 31] },
  mid: { eye: [-10, 8, 40], target: [-26, 1, 30] }
};
const args = parseArgs(process.argv.slice(2));
const REPR = args.repr || 'hybrid';
const COUNT = Number(args.count || 150000);
const QUALITY = Number(args.quality || 2);
const SHOTS = (args.shots || 'limgrave').split(',').map((s) => s.trim()).filter(Boolean);
const OUT = args.out || 'artifacts/hybrid';
const TIMEOUT = Number(args.timeout || 300000);
const SEED = args.seed || 'aster';
const BAKE = args.bake || null;
const CAM = args.cam || 'shot';
if (REPR !== 'hybrid' && REPR !== 'splat') {
  console.error(`usage: node tests/visual/hybrid-capture.mjs [--repr hybrid|splat] (got --repr ${args.repr})`);
  process.exit(2);
}
if (BAKE !== null && BAKE !== 'cpu' && BAKE !== 'gpu' && BAKE !== 'both') {
  console.error(`usage: node tests/visual/hybrid-capture.mjs [--bake cpu|gpu|both] (got --bake ${args.bake})`);
  process.exit(2);
}
if (CAM !== 'shot' && CAM !== 'eye' && CAM !== 'mid') {
  console.error(`usage: node tests/visual/hybrid-capture.mjs [--cam shot|eye|mid] (got --cam ${args.cam})`);
  process.exit(2);
}
if (!Number.isInteger(COUNT) || COUNT <= 0 || !Number.isInteger(QUALITY) || QUALITY < 0 || QUALITY > 4 ||
    !Number.isInteger(TIMEOUT) || TIMEOUT <= 0 || SHOTS.length === 0) {
  console.error('usage: node tests/visual/hybrid-capture.mjs [--repr hybrid|splat] [--count N] [--quality 0..4] [--shots a,b] [--timeout ms]');
  process.exit(2);
}

fs.mkdirSync(OUT, { recursive: true });
const manifest = { capturedAt: new Date().toISOString(), repr: REPR, cam: CAM, count: COUNT, quality: QUALITY, seed: SEED, shots: {} };
let failed = 0;
const { server, base } = await startServer();
const browser = await launch();
try {
  for (const shot of SHOTS) {
    const reasons = [];
    let info = null;
    const url = `${base}/dev/app.html?realm=lands&shot=${shot}&repr=${REPR}&seed=${SEED}&count=${COUNT}&freeze=1&quality=${QUALITY}${BAKE ? `&bake=${BAKE}` : ''}`;
    const { page, ctx, logs } = await openPage(browser, url, { width: 1600, height: 900 });
    try {
      await waitReady(page, TIMEOUT);
      /* Dev cameras: place the app's own orbit rig (eye + look-at target from
         DEV_CAMS, y resolved against the scene ground via the cloud's scene
         handle, 0 fallback) BEFORE the accumulation loop, so the 16 static
         frames come from the dev camera. */
      if (CAM !== 'shot') {
        await page.evaluate((d) => {
          const app = window.__app, R = app.renderer, rig = app.camera;
          const g = R.cloud && R.cloud.scene && typeof R.cloud.scene.ground === 'function'
            ? R.cloud.scene.ground : null;
          const gy = (x, z) => (g ? g(x, z) : 0);
          const eye = [d.eye[0], gy(d.eye[0], d.eye[2]) + d.eye[1], d.eye[2]];
          const tgt = [d.target[0], gy(d.target[0], d.target[2]) + d.target[1], d.target[2]];
          const dx = eye[0] - tgt[0], dy = eye[1] - tgt[1], dz = eye[2] - tgt[2];
          const dist = Math.hypot(dx, dy, dz);
          rig.target = tgt.slice();
          rig.dist = dist; rig.tDist = dist;
          rig.pitch = Math.asin(dy / dist);
          rig.yaw = Math.atan2(dx, dz);
          rig.tween = null; rig.vYaw = 0; rig.vPitch = 0;
          rig.auto = false; rig.paused = true; rig.manual = true;
          app.syncCam();
          if (R.accumReset) R.accumReset();
        }, DEV_CAMS[CAM]);
      }
      /* Static accumulation in chunks: reset once, then 4 chunks of 4 draws,
         collecting accumK after each chunk (same scheme as lands-capture). */
      const accumChunks = [];
      for (let chunk = 0; chunk < 4; chunk++) {
        const k = await page.evaluate(async () => {
          const app = window.__app, R = app.renderer;
          const cam = app.syncCam();
          if (!window.__capInit) { R.accumReset(); window.__capInit = true; }
          for (let i = 0; i < 4; i++) await R.draw(cam, 0, R.w / R.h);
          return R.accumK;
        });
        accumChunks.push(k);
      }
      await page.screenshot({ path: `${OUT}/${REPR}-${shot}${CAM !== 'shot' ? `-${CAM}` : ''}.png`, timeout: 300000 });
      info = await page.evaluate(() => {
        const app = window.__app, R = app.renderer;
        return {
          hash: R.cloud && R.cloud.hash,
          count: R.cloud && R.cloud.count,
          mesh: window.__app.mesh || null,
          meshMask: window.__app.meshMask || null,
          accumK: R.accumK,
          backend: R.diagnose().backend,
          shot: app.app.shot,
          ready: document.body && document.body.getAttribute('data-state') === 'ready'
        };
      });
      info.accumChunks = accumChunks;
      info.pageErrors = logs.filter((l) => l.includes('[pageerror]'));
      info.logTail = logs.slice(-20);
      if (!info.ready) reasons.push('state not ready');
      if (info.pageErrors.length) reasons.push(`pageerrors: ${info.pageErrors.slice(0, 2).join(' | ')}`);
      if (!/^[0-9A-F]{8}$/.test(info.hash || '')) reasons.push(`bad hash ${info.hash}`);
      if (REPR === 'hybrid') {
        if (!(info.count > 0 && info.count <= COUNT)) reasons.push(`count ${info.count} out of range (1..${COUNT})`);
      } else if (info.count !== COUNT) reasons.push(`count ${info.count} !== ${COUNT}`);
      if (info.shot !== shot) reasons.push(`shot ${info.shot} !== ${shot}`);
      if (!(info.accumK >= 16)) reasons.push(`accumK ${info.accumK} < 16`);
      if (REPR === 'hybrid') {
        if (!info.mesh || !/^[0-9A-F]{8}$/.test(info.mesh.hash || '') ||
            !Number.isInteger(info.mesh.chunks) || info.mesh.chunks <= 0) reasons.push(`bad mesh ${JSON.stringify(info.mesh)}`);
      } else if (info.mesh !== null) {
        reasons.push(`mesh should be null in splat mode (got ${JSON.stringify(info.mesh)})`);
      }
    } catch (err) {
      reasons.push(String(err && err.message || err));
      info = {
        error: String(err && err.message || err),
        pageErrors: logs.filter((l) => l.includes('[pageerror]')),
        logTail: logs.slice(-20)
      };
    } finally {
      await ctx.close();
    }
    manifest.shots[shot] = { repr: REPR, cam: CAM, builtCount: COUNT, ...info };
    const ok = reasons.length === 0;
    if (!ok) failed++;
    console.log(ok
      ? `PASS ${REPR} ${shot} hash=${info.hash} mesh=${info.mesh ? info.mesh.hash + '/' + info.mesh.chunks + 'ch' : 'null'} accumK=${info.accumK} backend=${info.backend}`
      : `FAIL ${REPR} ${shot} ${reasons.join('; ')}`);
  }
} finally {
  try { await browser.close(); } finally {
    try { await server.close(); } finally {
      fs.mkdirSync(OUT, { recursive: true });
      fs.writeFileSync(`${OUT}/capture.json`, JSON.stringify(manifest, null, 2) + '\n');
    }
  }
}
console.log(failed ? `FAIL (${failed} shot(s) failed)` : 'PASS (all shots)');
process.exit(failed ? 1 : 0);
