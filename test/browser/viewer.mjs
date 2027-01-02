// SPDX-License-Identifier: MIT OR Apache-2.0
// Copyright (c) lapoule.dev

// What a browser test of the viewer stands on: the built web package served on
// this machine, a headless browser that has WebGPU, and a page with a viewer
// on it. A test takes `testbed()` once and `visit()` for each page it needs.
//
// The package under test is `packages/tuile-viewer`, built
// (`packages/tuile-viewer/build.sh`), or the directory `TUILE_VIEWER_PACKAGE`
// names.

import { access, mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { COLOURS, imagery, layer, terrain } from './ground.mjs';

// WebGPU and WebGL2 both drawn by SwiftShader, on the processor: a CI runner
// has no GPU. Measured on the Chrome this Playwright pins (161): without the
// first there is no adapter, and without any of the other three a cleared
// canvas is captured white or black, whatever was drawn. Mesa's lavapipe,
// which the native tests draw with, gives this Chrome no WebGPU of its own:
// the adapter is still SwiftShader's, and the canvas or the device is lost.
const FLAGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
];

/** Where the globe is seen from: whole, over the Alps. */
export const VIEW = { lon: 5, lat: 45, altitude: 8_000_000, heading: 0, pitch: 90 };

/**
 * How long a viewer may take to draw its globe. Drawn on the processor, a
 * frame takes seconds while the ground loads, and a new viewer compiles its
 * pipelines first: half a minute on a fast machine, more on a runner.
 */
export const PATIENCE = 240_000;

// A small window: a capture is quicker to take and to read.
const VIEWPORT = { width: 240, height: 180 };

const TYPES = { '.js': 'text/javascript', '.wasm': 'application/wasm' };
const PAGE = `<!doctype html><link rel="icon" href="data:,">
<style>html,body{margin:0;height:100%}#globe{position:fixed;inset:0}</style><div id="globe"></div>`;

export const pictures = resolve(import.meta.dirname, 'pictures');

async function serve(root) {
  const paths = [];
  const server = createServer(async (request, response) => {
    const send = (status, type, body) => {
      response.writeHead(status, type ? { 'content-type': type } : {});
      response.end(body);
    };
    const { pathname } = new URL(request.url, 'http://local');
    paths.push(pathname);
    const tile = /^\/ground\/(\d+)\/(\d+)\/(\d+)\.terrain$/.exec(pathname);
    if (pathname === '/') return send(200, 'text/html', PAGE);
    if (pathname === '/ground/layer.json') return send(200, 'application/json', JSON.stringify(layer));
    if (tile) return send(200, 'application/octet-stream', terrain(...tile.slice(1).map(Number)));
    if (pathname.startsWith('/imagery/')) return send(200, 'image/png', imagery);
    if (pathname.startsWith('/viewer/')) {
      try {
        // A URL's own parsing has already taken out any `..`.
        const body = await readFile(join(root, pathname.slice('/viewer/'.length)));
        return send(200, TYPES[extname(pathname)], body);
      } catch {
        // Not a file of the package.
      }
    }
    send(404);
  });
  await new Promise((listening) => server.listen(0, '127.0.0.1', listening));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    asked: (path) => paths.filter((p) => p === path).length,
    close: () => server.close(),
  };
}

/** The server and the browser, for a whole test file. */
export async function testbed() {
  const root = resolve(process.env.TUILE_VIEWER_PACKAGE ?? join(import.meta.dirname, '../../packages/tuile-viewer'));
  // Said here, not as a page that never starts.
  await access(join(root, 'wasm/tuile_viewer_bg.wasm')).catch(() => {
    throw new Error(`${root} holds no built package: run packages/tuile-viewer/build.sh`);
  });
  await mkdir(pictures, { recursive: true });
  const server = await serve(root);
  const browser = await chromium.launch({ args: FLAGS });
  return {
    visit: (options) => visit(browser, server.url, options),
    /** How many times `path` was asked of the server, by anything. */
    asked: server.asked,
    async close() {
      await browser.close();
      server.close();
    },
  };
}

/**
 * A page with a viewer on it, drawing the test's ground.
 *
 * `backend` is the viewer's option (`auto` takes WebGPU); with `ownCanvas`
 * false the page brings the canvas, as a host may. `slower` divides the rate
 * of the page's `performance.now()`, for what the package counts over a span
 * of time that a runner drawing on the processor would overrun. On `page`, `window.viewer`
 * is the viewer, `window.said` what it told (all but its frames) and
 * `window.drawn` how many pictures it said it drew.
 */
async function visit(browser, url, { backend = 'auto', ownCanvas = true, slower = 1 } = {}) {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  page.setDefaultTimeout(PATIENCE);
  const thrown = [];
  const console_ = [];
  page.on('pageerror', (error) => thrown.push(error.message));
  page.on('console', (message) => console_.push(`${message.type()}: ${message.text()}`));
  // The viewer keeps its devices to itself: each one is noted as it is made,
  // for a test to take away.
  await page.addInitScript(() => {
    window.devices = [];
    const request = globalThis.GPUAdapter?.prototype.requestDevice;
    if (!request) return;
    GPUAdapter.prototype.requestDevice = async function (...args) {
      const device = await request.apply(this, args);
      window.devices.push(device);
      return device;
    };
  });
  await page.addInitScript((slower) => {
    const now = Performance.prototype.now;
    if (slower !== 1) Performance.prototype.now = function () { return now.call(this) / slower; };
  }, slower);
  await page.goto(url);
  await page.evaluate(
    async ({ backend, ownCanvas, view }) => {
      const { createViewer } = await import('/viewer/index.js');
      let target = document.querySelector('#globe');
      if (!ownCanvas) {
        const canvas = document.createElement('canvas');
        canvas.style.cssText = 'display:block;width:100%;height:100%';
        target.append(canvas);
        target = canvas;
      }
      window.said = [];
      window.drawn = 0;
      window.viewer = await createViewer(target, {
        backend,
        view,
        pictures: true,
        ui: false,
        refiningIndicator: false,
        rememberView: false,
        sources: {
          terrain: { url: '/ground/layer.json' },
          imagery: [
            {
              key: 'checks',
              name: 'Checks',
              attribution: 'made by the test',
              template: `${location.origin}/imagery/{z}/{x}/{y}.png`,
              maxLevel: 4,
            },
          ],
        },
      });
      for (const kind of ['deviceLost', 'deviceRestored', 'error']) {
        try {
          window.viewer.on(kind, (detail) => window.said.push({ kind, ...detail }));
        } catch {
          // A viewer that has no such event says nothing of it, which the
          // test reads for what it is.
        }
      }
      window.viewer.on('picture', (picture) => picture.drawn && window.drawn++);
    },
    { backend, ownCanvas, view: VIEW },
  );

  /** The share of the page the two colours of the ground cover. */
  const ground = async (name) => {
    const png = await page.screenshot({ path: join(pictures, `${name}.png`), timeout: PATIENCE });
    return page.evaluate(
      async ({ png, colours }) => {
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        const { data } = context.getImageData(0, 0, image.width, image.height);
        let count = 0;
        for (let i = 0; i < data.length; i += 4) {
          count += colours.some((c) => c.every((v, k) => Math.abs(data[i + k] - v) < 24));
        }
        return count / (data.length / 4);
      },
      { png: png.toString('base64'), colours: COLOURS },
    );
  };

  return {
    page,
    thrown,
    console: console_,
    ground,
    close: () => context.close(),
  };
}
