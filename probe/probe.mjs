import { createServer } from 'node:http';
import { chromium } from 'playwright';
import sharp from 'sharp';
const server = createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<!doctype html><body style="margin:0;background:#000">'); });
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const url = `http://127.0.0.1:${server.address().port}/`;
const base = ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'];
const sets = {
  plain: [],
  unsafe: base,
  swiftshader: [...base, '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader'],
  swiftshaderAngle: [...base, '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
  swiftshaderVulkan: [...base, '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
  lavapipe: [...base, '--enable-features=Vulkan', '--use-angle=vulkan', '--use-vulkan=native'],
  lavapipeNoSurface: [...base, '--enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan', '--use-angle=vulkan', '--disable-vulkan-surface'],
};
for (const channel of ['chromium-headless-shell', 'chromium']) {
  for (const [name, args] of Object.entries(sets)) {
    const t = Date.now();
    let browser;
    try {
      browser = await chromium.launch({ channel, args });
      const page = await browser.newPage({ viewport: { width: 320, height: 200 } });
      await page.goto(url);
      const got = await Promise.race([page.evaluate(async () => {
        const out = {};
        const gl = document.createElement('canvas').getContext('webgl2');
        out.webgl2 = gl ? gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) : null;
        const a = await navigator.gpu?.requestAdapter();
        out.adapter = a ? { vendor: a.info.vendor, arch: a.info.architecture, device: a.info.device, desc: a.info.description, fallback: a.info.isFallbackAdapter } : null;
        if (!a) return out;
        const d = await a.requestDevice();
        const c = document.createElement('canvas'); c.width = 320; c.height = 200; document.body.append(c);
        const ctx = c.getContext('webgpu');
        ctx.configure({ device: d, format: navigator.gpu.getPreferredCanvasFormat() });
        const draw = () => { const e = d.createCommandEncoder(); e.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 1, 0, 1] }] }).end(); d.queue.submit([e.finish()]); };
        for (let i = 0; i < 3; i++) await new Promise((ok) => requestAnimationFrame(() => { draw(); ok(); }));
        draw();
        window.__d = d;
        d.lost.then((i) => (window.__lost = i.reason));
        return out;
      }), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 30000))]);
      if (got.adapter) {
        const shot = await page.screenshot({ clip: { x: 0, y: 0, width: 320, height: 200 }, timeout: 30000 });
        got.pixel = [...(await sharp(shot).removeAlpha().raw().toBuffer()).subarray(0, 3)];
        got.lost = await page.evaluate(async () => { window.__d.destroy(); await new Promise((ok) => setTimeout(ok, 200)); return window.__lost; });
      }
      console.log(channel, name, browser.version(), JSON.stringify(got), `${Date.now() - t} ms`);
    } catch (e) {
      console.log(channel, name, 'FAILED', e.message.split('\n')[0], `${Date.now() - t} ms`);
    } finally {
      await browser?.close();
    }
  }
}
server.close();
