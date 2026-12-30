/* Smoke check: does the legacy entry still boot in headless Chromium, and
   what does the GPU stack look like there? */
import { startServer, launch, openPage, waitReady } from './lib.mjs';

const { server, base } = await startServer();
const browser = await launch();
try {
  const { page, logs } = await openPage(browser, `${base}/dev/legacy.html?selftest=1&freeze=1&autostart=1&count=50000`, {
    width: 1600, height: 900
  });
  await waitReady(page, 180000);
  await page.waitForTimeout(2500);
  const info = await page.evaluate(() => {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    const dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
    return {
      title: document.title,
      state: document.body.getAttribute('data-state'),
      webgl2: !!gl,
      renderer: gl && dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
      floatTarget: gl ? !!gl.getExtension('EXT_color_buffer_float') : false,
      webgpu: !!navigator.gpu,
      errs: window.__errs || []
    };
  });
  console.log(JSON.stringify(info, null, 2));
  const tail = logs.slice(-12);
  if (tail.length) console.log('--- console tail ---\n' + tail.join('\n'));
} finally {
  await browser.close();
  await server.close();
}
