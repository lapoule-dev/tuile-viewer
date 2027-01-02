// SPDX-License-Identifier: MIT OR Apache-2.0
// Copyright (c) lapoule.dev

// Profiles a running page of the web viewer: a CPU profile of every thread of
// it (the page, the geometry worker, the decode workers), its frames, its long
// animation frames and its console, over the DevTools protocol.
//
//   node scripts/profile-web.mjs http://127.0.0.1:4321/front --seconds 60 --out /tmp/run
//
// Node 22 or later and a Chrome, nothing else. Nothing is added to the page
// but observers of the browser's own, so what is measured is the build as it
// is served. Functions have names only in a build that keeps them
// (`CARGO_PROFILE_RELEASE_STRIP=none`).
//
// Options:
//   --seconds N     how long to record (60)
//   --out DIR       where the profiles go (required)
//   --chrome PATH   the browser (the macOS one, or $CHROME)
//   --headed        a visible window instead of a headless one
//   --at S:SCRIPT   evaluate SCRIPT in the page S seconds in (repeatable)
//   --trace         also record a trace of the browser (the GPU process's
//                   work too), as trace.json, for Perfetto
//   --profile DIR   a browser profile to keep: a second run finds its caches
//                   (shaders, compiled wasm, HTTP) as a second visit does
//   --scale N       device pixels per CSS pixel (1)
//   --telemetry     switch on the viewer's own telemetry (`telemetry:` in
//                   createViewer's options), pointed at a collector this
//                   script runs: the engine's timers, GPU passes included,
//                   from the page and from its worker. A page that passes no
//                   options of its own has them added as its `index.js` loads.
//   --spin DEG      turn the globe DEG degrees a second, a view set after
//                   each frame (a timer queued from `requestAnimationFrame`)
//   --spin-in-frame set that view inside the `requestAnimationFrame` callback
//                   instead, as a page's own animation loop would
//   --before FILE   a script of the page's, run before its first one: how an
//                   experiment changes one thing without a build (repeatable)
//   --shot S        a screenshot S seconds in, beside the one at the end
//   --lighting M    `on` lights the ground, seen through the air; `off` draws
//                   the imagery as it is (`lighting(M)`). Say it either way
//                   with a kept `--profile`: the viewer remembers the choice.
//
// For those two the script keeps hold of the viewer the page creates, as
// `window.__tuileViewer` (for `--at` too).
//
// `trace.mcap` holds the frames, the long frames, the console and the
// telemetry on one clock (seconds since the navigation).

import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const take = (flag, fallback) => {
  const at = args.indexOf(flag);
  return at < 0 ? fallback : args.splice(at, 2)[1];
};
const seconds = Number(take('--seconds', 60));
const out = take('--out');
const chrome = take('--chrome', process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
const actions = [];
for (let a; (a = take('--at')); ) {
  const cut = a.indexOf(':');
  actions.push([Number(a.slice(0, cut)), a.slice(cut + 1)]);
}
const kept = take('--profile');
const scale = take('--scale');
const headed = args.includes('--headed');
const tracing = args.includes('--trace');
const telemetry = args.includes('--telemetry');
const spin = Number(take('--spin', 0));
const inFrame = args.includes('--spin-in-frame');
const before = [];
for (let a; (a = take('--before')); ) before.push(await readFile(a, 'utf8'));
const shotAt = [];
for (let a; (a = take('--shot')); ) shotAt.push(Number(a));
const lighting = take('--lighting');
const url = args.find((a) => !a.startsWith('--'));
if (!url || !out) throw new Error('usage: profile-web.mjs <url> --out DIR [--seconds N]');

// The collector: every OTLP/JSON push, kept with the instant it arrived.
const pushes = [];
const collector = createServer((request, response) => {
  response.setHeader('access-control-allow-origin', '*');
  response.setHeader('access-control-allow-headers', '*');
  let body = '';
  request.on('data', (chunk) => (body += chunk));
  request.on('end', () => {
    if (request.method === 'POST' && request.url === '/v1/metrics') pushes.push({ at: Date.now(), body });
    response.end('{}');
  });
});
if (telemetry) await new Promise((r) => collector.listen(0, '127.0.0.1', r));

// One MCAP file, unchunked: https://mcap.dev/spec
function mcap(channels) {
  const magic = Buffer.from([0x89, 0x4d, 0x43, 0x41, 0x50, 0x30, 0x0d, 0x0a]);
  const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
  const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
  const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
  const text = (v) => Buffer.concat([u32(Buffer.byteLength(v)), Buffer.from(v)]);
  const record = (op, ...parts) => {
    const body = Buffer.concat(parts);
    return Buffer.concat([Buffer.from([op]), u64(body.length), body]);
  };
  const out = [magic, record(0x01, text(''), text('tuile profile-web'))];
  const messages = [];
  Object.entries(channels).forEach(([topic, list], i) => {
    const id = i + 1;
    const schema = Buffer.from('{"type":"object"}');
    out.push(record(0x03, u16(id), text(`tuile.profile${topic.replaceAll('/', '.')}`), text('jsonschema'),
      u32(schema.length), schema));
    out.push(record(0x04, u16(id), u16(id), text(topic), text('json'), u32(0)));
    for (const [seconds, value] of list) messages.push([seconds, id, value]);
  });
  messages.sort((a, b) => a[0] - b[0]);
  messages.forEach(([seconds, id, value], sequence) => {
    const ns = Math.max(0, Math.round(seconds * 1e9));
    out.push(record(0x05, u16(id), u32(sequence), u64(ns), u64(ns), Buffer.from(JSON.stringify(value))));
  });
  out.push(record(0x0f, u32(0)), record(0x02, u64(0), u64(0), u32(0)), magic);
  return Buffer.concat(out);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profileDir = kept ?? (await mkdtemp(join(tmpdir(), 'tuile-profile-')));
await rm(join(profileDir, 'DevToolsActivePort'), { force: true });
const browser = spawn(chrome, [
  ...(headed ? [] : ['--headless=new']),
  '--remote-debugging-port=0',
  `--user-data-dir=${profileDir}`,
  '--no-first-run',
  '--enable-gpu',
  '--enable-unsafe-webgpu',
  '--window-size=1440,900',
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
  ...(scale ? [`--force-device-scale-factor=${scale}`] : []),
  'about:blank',
], { stdio: 'ignore' });

async function endpoint() {
  for (let i = 0; i < 100; i++) {
    try {
      const [port, path] = (await readFile(join(profileDir, 'DevToolsActivePort'), 'utf8')).split('\n');
      return `ws://127.0.0.1:${port}${path}`;
    } catch {
      await sleep(100);
    }
  }
  throw new Error('the browser did not open its debugging port');
}

const socket = new WebSocket(await endpoint());
await new Promise((resolve, reject) => {
  socket.onopen = resolve;
  socket.onerror = reject;
});
let next = 0;
const waiting = new Map();
const threads = new Map(); // sessionId -> { name, console }
const log = [];
const traced = [];
let traceDone;
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++next;
    waiting.set(id, { resolve, reject, method });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });

const autoAttach = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };

async function follow(sessionId, name) {
  threads.set(sessionId, { name });
  await send('Runtime.enable', {}, sessionId);
  await send('Profiler.enable', {}, sessionId);
  await send('Profiler.setSamplingInterval', { interval: 500 }, sessionId);
  await send('Profiler.start', {}, sessionId);
  await send('Target.setAutoAttach', autoAttach, sessionId);
  await send('Runtime.runIfWaitingForDebugger', {}, sessionId);
}

socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) {
    const w = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) w.reject(new Error(`${w.method}: ${message.error.message}`));
    else w.resolve(message.result);
    return;
  }
  const { method, params, sessionId } = message;
  if (method === 'Tracing.dataCollected') traced.push(...params.value);
  if (method === 'Tracing.tracingComplete') traceDone();
  if (method === 'Fetch.requestPaused') optIn(params, sessionId).catch((e) => console.error(e.message));
  if (method === 'Target.attachedToTarget' && params.targetInfo.type === 'worker') {
    const file = params.targetInfo.url.split('/').pop();
    const count = [...threads.values()].filter((t) => t.name.startsWith(file)).length;
    follow(params.sessionId, `${file}-${count}`).catch((e) => console.error(e.message));
  }
  if (method === 'Runtime.consoleAPICalled') {
    log.push({
      at: params.timestamp,
      thread: threads.get(sessionId)?.name,
      type: params.type,
      text: params.args.map((a) => a.value ?? a.description ?? '').join(' '),
    });
  }
};

// The page's `index.js`, as served but for the telemetry it starts with.
async function optIn({ requestId, responseStatusCode, responseHeaders }, sessionId) {
  const { body, base64Encoded } = await send('Fetch.getResponseBody', { requestId }, sessionId);
  const source = Buffer.from(body, base64Encoded ? 'base64' : 'utf8').toString();
  const edits = [['  current = viewer;\n', '  current = viewer;\n  globalThis.__tuileViewer = viewer;\n']];
  if (telemetry) {
    const endpoint = `http://127.0.0.1:${collector.address().port}`;
    edits.push(['telemetry: o.telemetry ?? undefined',
      `telemetry: o.telemetry ?? { endpoint: "${endpoint}", intervalSeconds: 1 }`]);
  }
  const edited = edits.reduce((text, [from, to]) => {
    if (!text.includes(from)) console.error(`index.js has no ${from.trim()}`);
    return text.replace(from, to);
  }, source);
  await send('Fetch.fulfillRequest', {
    requestId,
    responseCode: responseStatusCode,
    responseHeaders,
    body: Buffer.from(edited).toString('base64'),
  }, sessionId);
}

// The browser's own observers, set before the page's first script.
const observers = `
  const seen = (window.__seen = { frames: [], long: [] });
  let last;
  const tick = (now) => {
    if (last !== undefined) seen.frames.push([now, now - last]);
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries())
        seen.long.push({
          start: e.startTime,
          duration: e.duration,
          blocking: e.blockingDuration,
          scripts: (e.scripts || []).map((s) => ({
            invoker: s.invoker, duration: s.duration, layout: s.forcedStyleAndLayoutDuration })),
        });
    }).observe({ type: 'long-animation-frame', buffered: true });
  } catch {}
`;

try {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId: page } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, page);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: observers }, page);
  for (const source of before) await send('Page.addScriptToEvaluateOnNewDocument', { source }, page);
  await send('Performance.enable', { timeDomain: 'timeTicks' }, page);
  if (telemetry || spin || lighting) {
    await send('Fetch.enable', { patterns: [{ urlPattern: '*/index.js', requestStage: 'Response' }] }, page);
  }
  await follow(page, 'page');
  if (tracing) {
    await send('Tracing.start', {
      transferMode: 'ReportEvents',
      traceConfig: {
        includedCategories: ['toplevel', 'gpu', 'viz', 'blink.user_timing', 'devtools.timeline',
          'disabled-by-default-gpu.dawn', 'disabled-by-default-gpu.service', 'disabled-by-default-devtools.timeline'],
      },
    });
  }
  if (spin || lighting) {
    // Started once the viewer is there.
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        const wait = setInterval(() => {
          const viewer = window.__tuileViewer;
          if (!viewer) return;
          clearInterval(wait);
          ${lighting ? `viewer.lighting(${JSON.stringify(lighting)});` : ''}
          const spin = ${spin};
          if (!spin) return;
          const from = viewer.getView();
          let began;
          const after = (f) => requestAnimationFrame(${inFrame} ? f : () => setTimeout(() => f(performance.now())));
          const turn = (now) => {
            began ??= now;
            const lon = ((from.lon + spin * (now - began) / 1000 + 180) % 360) - 180;
            viewer.setView({ ...from, lon });
            after(turn);
          };
          after(turn);
        }, 50);
      })()`,
    }, page);
  }
  await send('Page.navigate', { url }, page);
  const began = Date.now();
  const shots = [];
  const shoot = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' }, page);
    shots.push([name, Buffer.from(data, 'base64')]);
  };
  const steps = [
    ...actions.map(([at, script]) => [at, () => send('Runtime.evaluate', { expression: script, awaitPromise: true }, page)]),
    ...shotAt.map((at) => [at, () => shoot(`at-${at}s`)]),
  ];
  for (const [at, step] of steps.sort((a, b) => a[0] - b[0])) {
    await sleep(Math.max(0, at * 1000 - (Date.now() - began)));
    await step();
  }
  await sleep(Math.max(0, seconds * 1000 - (Date.now() - began)));

  const evaluate = async (expression) =>
    (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, page)).result.value;
  const seen = await evaluate('window.__seen');
  const about = await evaluate(`(async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    const canvas = document.querySelector('canvas');
    return {
      visibility: document.visibilityState,
      gpu: adapter ? { vendor: adapter.info?.vendor, architecture: adapter.info?.architecture,
        timestamps: adapter.features.has('timestamp-query') } : null,
      canvas: canvas && [canvas.width, canvas.height],
      ratio: devicePixelRatio,
    };
  })()`);
  const timeOrigin = await evaluate('performance.timeOrigin');
  const { metrics } = await send('Performance.getMetrics', {}, page);
  const navigationStart = metrics.find((m) => m.name === 'NavigationStart')?.value;

  await mkdir(out, { recursive: true });
  await shoot('end');
  for (const [name, png] of shots) await writeFile(join(out, `${name}.png`), png);
  for (const [sessionId, { name }] of threads) {
    try {
      const { profile } = await send('Profiler.stop', {}, sessionId);
      await writeFile(join(out, `${name}.cpuprofile`), JSON.stringify(profile));
    } catch (e) {
      console.error(`${name}: ${e.message}`);
    }
  }
  if (tracing) {
    const done = new Promise((resolve) => (traceDone = resolve));
    await send('Tracing.end');
    await done;
    await writeFile(join(out, 'trace.json'), JSON.stringify({ traceEvents: traced }));
  }
  await writeFile(
    join(out, 'run.json'),
    JSON.stringify({ url, seconds, headed, about, load: loadavg(), navigationStart, ...seen, log }),
  );
  const since = (ms) => (ms - timeOrigin) / 1000;
  await writeFile(join(out, 'trace.mcap'), mcap({
    '/frames': seen.frames.map(([at, interval_ms]) => [at / 1000, { interval_ms }]),
    '/long_frames': seen.long.map((l) => [l.start / 1000, l]),
    '/console': log.map((l) => [since(l.at), { thread: l.thread, type: l.type, text: l.text }]),
    ...(telemetry && { '/telemetry': pushes.map((p) => [since(p.at), JSON.parse(p.body)]) }),
  }));
  if (telemetry) {
    await writeFile(join(out, 'telemetry.json'),
      JSON.stringify(pushes.map((p) => ({ seconds: since(p.at), ...JSON.parse(p.body) }))));
    console.log(`${pushes.length} telemetry pushes`);
  }
  console.log(JSON.stringify(about), `load ${loadavg().map((l) => l.toFixed(1))}`);
  console.log(`${seen.frames.length} frames, ${seen.long.length} long animation frames, ${log.length} console lines`);
} finally {
  browser.kill();
  collector.close();
  await sleep(500);
  if (!kept) await rm(profileDir, { recursive: true, force: true }).catch(() => {});
}
process.exit(0);
