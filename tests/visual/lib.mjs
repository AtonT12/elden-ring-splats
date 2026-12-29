/* Shared harness for the browser-driven checks: a Vite dev server on a
   private port plus a headless Chromium with WebGPU/WebGL2 enabled. */
import { createServer } from 'vite';
import { chromium } from 'playwright';

export async function startServer(port = 5199) {
  const server = await createServer({
    server: { port, strictPort: false, host: '127.0.0.1' },
    logLevel: 'error'
  });
  await server.listen();
  const base = server.resolvedUrls.local[0].replace(/\/$/, '');
  return { server, base };
}

export async function launch(extraArgs = []) {
  return chromium.launch({
    headless: true,
    args: [
      '--enable-unsafe-webgpu',
      '--enable-features=Vulkan,UseSkiaRenderer',
      '--ignore-gpu-blocklist',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      ...extraArgs
    ]
  });
}

export async function openPage(browser, url, { width = 1600, height = 900, dpr = 1 } = {}) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: dpr
  });
  const page = await ctx.newPage();
  const logs = [];
  const requests = [];
  page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
  page.on('request', (r) => requests.push(r.url()));
  await page.goto(url, { waitUntil: 'load' });
  return { page, ctx, logs, requests };
}

/* The app sets `document.body.dataset.state = 'ready'` once a cloud is
   applied; the legacy entry does the same. */
export async function waitReady(page, timeout = 120000) {
  await page.waitForFunction(
    () => document.body && document.body.getAttribute('data-state') === 'ready',
    null,
    { timeout }
  );
}

export function writeJson(path, data) {
  fs.mkdirSync(dirname(path), { recursive: true });
  fs.writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
}

import fs from 'node:fs';
import { dirname } from 'node:path';

/* Supports --key=value and --key value; a bare flag reads as '1'. */
export function parseArgs(argv) {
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
