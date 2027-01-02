// SPDX-License-Identifier: MIT OR Apache-2.0
// Copyright (c) lapoule.dev
//
// The globe viewer as an ES module: `createViewer(container, options)`.
//
// The viewer itself is Rust compiled to WebAssembly — the same application,
// renderer and controls as the desktop's — drawing with WebGPU, or WebGL2
// where the browser has no WebGPU. Its geometry server runs in a worker this
// module starts. This file only normalises the options, places the canvas and
// the attribution, and turns the wasm module's events into a typed API.

import init, { prepareScene, startViewer } from "./wasm/tuile_viewer.js";

/** No graphics backend this viewer can draw with: neither WebGPU nor WebGL2. */
export class UnsupportedError extends Error {
  constructor(message) {
    super(message);
    this.name = "UnsupportedError";
  }
}

/** The viewer could not start: wrong options, or a session that failed. */
export class StartError extends Error {
  constructor(message) {
    super(message);
    this.name = "StartError";
  }
}

/** The phone's launch colour, the colour of the ground before any arrives. */
const LAUNCH_COLOUR = "rgb(23, 38, 61)";

const EVENTS = [
  "ready",
  "loading",
  "error",
  "viewChanged",
  "attributionChanged",
  "progress",
  "picture",
  "recording",
  "deviceLost",
  "deviceRestored",
];

/**
 * How long to wait before each viewer started in the place of one whose
 * device was lost, milliseconds: at once, then leaving a GPU under pressure
 * some room. A loss after as many within [`RECOVERY_WINDOW`] is not recovered.
 */
const RECOVERY_DELAYS = [0, 1000, 5000];
const RECOVERY_WINDOW = 60_000;

/** The viewer of the moment: one per page, and a new one replaces it. */
let current = null;

let loaded;
/** Loads and instantiates the wasm module once per page. */
function load() {
  loaded ??= init();
  return loaded;
}

/** `auto` becomes `handheld` on a touch-first, small screen. */
function resolveProfile(profile) {
  if (profile === "desktop" || profile === "handheld") return profile;
  const coarse = globalThis.matchMedia?.("(pointer: coarse)").matches ?? false;
  const small = Math.min(screen.width, screen.height) < 900;
  return coarse && small ? "handheld" : "desktop";
}

/**
 * Creates a viewer in `container`: an element the viewer fills with a canvas
 * of its own, or a canvas to draw into.
 *
 * Resolves once the viewer draws; rejects with `UnsupportedError` when the
 * browser cannot, and with `StartError` when the options are wrong.
 */
export async function createViewer(container, options) {
  if (!(container instanceof HTMLElement)) {
    throw new TypeError("createViewer: the container must be an element");
  }
  const o = options ?? {};
  // While the module loads, the container shows the colour the globe opens on,
  // as the phone's launch screen does: never a black frame. A host's own
  // background is left alone.
  const host = container instanceof HTMLCanvasElement ? container.parentElement : container;
  if (host && getComputedStyle(host).backgroundColor === "rgba(0, 0, 0, 0)") {
    host.style.backgroundColor = LAUNCH_COLOUR;
  }
  await load();
  // Before the new canvas exists, so the two never share the page.
  current?.destroy();

  let canvas = container;
  let ownCanvas = false;
  if (!(container instanceof HTMLCanvasElement)) {
    canvas = newCanvas();
    container.append(canvas);
    ownCanvas = true;
  }

  // The catalog proxy's and the terrain's addresses, resolved against the
  // page: the worker that asks them has a base URL of its own. (Imagery
  // templates are left as given: resolving one would escape its braces.)
  const resolve = (url) => new URL(url, location.href).href;
  let sources = o.sources;
  if (sources?.catalog?.url) {
    sources = { ...sources, catalog: { ...sources.catalog, url: resolve(sources.catalog.url) } };
  }
  if (typeof sources?.terrain?.url === "string") {
    sources = { ...sources, terrain: { ...sources.terrain, url: resolve(sources.terrain.url) } };
  }
  const normalized = {
    name: o.name ?? "Globe",
    sources,
    profile: resolveProfile(o.profile ?? "auto"),
    deviceMemory: navigator.deviceMemory,
    backend: o.backend ?? "auto",
    view: o.view,
    maxAltitude: o.maxAltitude,
    ui: o.ui ?? true,
    refiningIndicator: o.refiningIndicator ?? true,
    attribution: o.attribution ?? "bottom-right",
    showUnsupportedMessage: o.showUnsupportedMessage ?? true,
    rememberView: o.rememberView ?? true,
    decodeWorkers: o.decodeWorkers,
    // The sky's data, which the wasm module does not hold: the files beside
    // this script, unless the host serves them elsewhere.
    sky: resolve(o.sky ?? new URL("sky/", new URL(".", import.meta.url)).href),
    // Left out, the profile's own; above what a tab and the device allow,
    // held to it (`ready` says).
    gpuMemoryMib: o.gpuMemoryMib,
    pictures: o.pictures ?? false,
    airToggle: o.airToggle ?? true,
    imageryCompression: o.imageryCompression ?? "off",
    imageryEncodeLevel: o.imageryEncodeLevel,
    // Left out, the person's last choice holds, else off: the ground unlit.
    lighting: o.lighting,
    // The same of the procedural sea: off, the imagery's own water.
    sea: o.sea,
    time: o.time,
    timeOffset: o.timeOffset,
    timeRate: o.timeRate,
    tilesets: o.tilesets ?? [],
    // Left out, each number is the law's: the film's filter as it is.
    tilesetFilter: o.tilesetFilter,
    // Left out, the engine's own numbers; `false` reads a cliff as it is.
    steepFaces: o.steepFaces,
    // Off unless the host names a collector: nothing is sent by default.
    telemetry: o.telemetry ?? undefined,
    // A scene document, as its text (YAML or JSON) or as a JSON object.
    scene: o.scene == null || typeof o.scene === "string" ? o.scene : JSON.stringify(o.scene),
  };

  const listeners = new Map(EVENTS.map((kind) => [kind, new Set()]));
  const tell = (kind, detail) => {
    for (const listener of listeners.get(kind) ?? []) {
      try {
        listener(detail);
      } catch (e) {
        console.error(e);
      }
    }
  };
  let settle;
  const drawing = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });

  // Written out here, literally, so a bundler sees the worker script and
  // ships it with everything it imports.
  const makeWorker = () => new Worker(new URL("./worker.js", import.meta.url), { type: "module" });

  const start = (canvas, options, onEvent) =>
    startViewer(canvas, options, makeWorker, onEvent);
  const onEvent = (kind, detail) => {
    // A session that cannot start yet is said over the view and tried
    // again, as on a phone: it is an `error` event, not a failed creation.
    if (kind === "ready") {
      settle.resolve();
    } else if (kind === "unsupported") {
      settle.reject(new UnsupportedError(detail.message));
      return;
    } else if (kind === "deviceLost") {
      viewer?.deviceLost(detail.message);
      return;
    } else if (kind === "covered") {
      return;
    }
    tell(kind, detail);
  };

  let viewer;
  let handle;
  try {
    // A scene whose camera is an author's module: the module fetched and
    // made ready before the viewer starts, as a desktop viewer does.
    if (normalized.scene != null) await prepareScene(normalized.scene);
    handle = start(canvas, normalized, onEvent);
  } catch (e) {
    if (ownCanvas) canvas.remove();
    throw new StartError(e?.message ?? String(e));
  }
  viewer = new Viewer({
    handle,
    canvas,
    ownCanvas,
    listeners,
    tell,
    start,
    options: normalized,
    cleanup: () => {
      if (current === viewer) current = null;
    },
  });
  current = viewer;
  try {
    await drawing;
  } catch (e) {
    viewer.destroy();
    throw e;
  }
  return viewer;
}

/** A canvas of the viewer's own in `container`. */
function newCanvas() {
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "display:block;width:100%;height:100%;touch-action:none;outline:none";
  canvas.tabIndex = 0;
  return canvas;
}

/**
 * Takes `canvas` out of the layout and keeps it where it is on screen, over
 * what comes in its place. Answers what puts the container back as it was.
 */
function holdOnScreen(canvas) {
  const container = canvas.parentElement;
  const asWas = container.style.position;
  if (getComputedStyle(container).position === "static") container.style.position = "relative";
  const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = canvas;
  Object.assign(canvas.style, {
    position: "absolute",
    left: `${offsetLeft}px`,
    top: `${offsetTop}px`,
    width: `${offsetWidth}px`,
    height: `${offsetHeight}px`,
    pointerEvents: "none",
  });
  return () => {
    canvas.remove();
    container.style.position = asWas;
  };
}

/** A viewer on the page. */
class Viewer {
  #handle;
  #canvas;
  #ownCanvas;
  #listeners;
  #tell;
  #start;
  #options;
  #cleanup;
  /** What the page asked since the start, asked again of a new viewer. */
  #asked = new Map();
  /** The view last asked for or drawn: where a new viewer opens. */
  #view;
  /** When each loss of the last [`RECOVERY_WINDOW`] was met. */
  #losses = [];
  #retry;
  /** Takes away the lost viewer's canvas, held over the new one until then. */
  #dropHeld;
  /** That canvas. */
  #held;

  constructor({ handle, canvas, ownCanvas, listeners, tell, start, options, cleanup }) {
    this.#handle = handle;
    this.#canvas = canvas;
    this.#ownCanvas = ownCanvas;
    this.#listeners = listeners;
    this.#tell = tell;
    this.#start = start;
    this.#options = options;
    this.#cleanup = cleanup;
  }

  /**
   * The viewer's GPU device is lost: it draws nothing more. One is started in
   * its place, on a canvas of its own, and the lost one's canvas stays over
   * it until it covers the view. Not for a canvas the page gave: that one is
   * the page's to replace.
   * @internal
   */
  deviceLost(message) {
    if (!this.#handle) return;
    const now = performance.now();
    this.#losses = this.#losses.filter((at) => now - at < RECOVERY_WINDOW);
    const delay = RECOVERY_DELAYS[this.#losses.length];
    this.#losses.push(now);
    const recovering = this.#ownCanvas && delay !== undefined;
    this.#view = this.#handle.getView() ?? this.#view;
    console.warn(`tuile-viewer: the GPU device is lost: ${message}`);
    this.#tell("deviceLost", { message, recovering });
    // A listener may have destroyed the viewer, to start one itself.
    if (!this.#handle) return;
    if (!recovering) {
      this.#giveUp(message);
      return;
    }
    this.#retry = setTimeout(() => this.#recover(), delay);
  }

  #giveUp(message) {
    this.#tell("error", { title: "The viewer stopped drawing", message });
  }

  #recover() {
    const focused = document.activeElement === this.#canvas;
    this.#handle.destroy();
    this.#handle.free();
    // A canvas held from a loss before still has the picture to show: the one
    // lost since never covered the view.
    if (this.#dropHeld) {
      this.#canvas.remove();
    } else {
      this.#held = this.#canvas;
      this.#dropHeld = holdOnScreen(this.#canvas);
    }
    const canvas = newCanvas();
    // Before the held one, so that one paints over it.
    this.#held.before(canvas);
    this.#canvas = canvas;
    const onEvent = (kind, detail) => {
      if (kind === "deviceLost") {
        this.deviceLost(detail.message);
      } else if (kind === "unsupported") {
        // The browser may refuse a device for a while after losing one.
        this.deviceLost(detail.message);
      } else if (kind === "covered") {
        this.#dropHeld?.();
        this.#dropHeld = this.#held = undefined;
        this.#tell("deviceRestored", {});
      } else if (kind !== "ready") {
        this.#tell(kind, detail);
      }
    };
    try {
      this.#handle = this.#start(
        canvas,
        { ...this.#options, view: this.#view, recovered: this.#view !== undefined },
        onEvent,
      );
    } catch (e) {
      this.#handle = null;
      this.#giveUp(e?.message ?? String(e));
      return;
    }
    for (const ask of this.#asked.values()) ask(this.#handle);
    if (focused) canvas.focus();
  }

  /** `"webgpu"` or `"webgl2"`: what the viewer draws through. */
  get backend() {
    const b = this.#handle?.backend;
    return b === "webgpu" ? "webgpu" : b ? "webgl2" : undefined;
  }

  /** Puts the eye there at once. */
  setView(view) {
    this.#view = { ...view };
    this.#live().goTo(view.lon, view.lat, view.altitude, view.heading, view.pitch, undefined);
  }

  /** Glides there, over `duration` seconds (2.5 unless said). */
  flyTo(view, { duration = 2.5 } = {}) {
    this.#view = { ...view };
    this.#live().goTo(view.lon, view.lat, view.altitude, view.heading, view.pitch, duration);
  }

  /** The view the last frame was drawn from. */
  getView() {
    return this.#live().getView();
  }

  /** Calls `listener` on each `event`; returns the function that stops it. */
  on(event, listener) {
    const set = this.#listeners.get(event);
    if (!set) throw new TypeError(`unknown event ${JSON.stringify(event)}`);
    set.add(listener);
    return () => set.delete(listener);
  }

  /**
   * The canvas size is observed, so a layout change needs nothing; call this
   * after changing the container's size in a way no layout sees, and the next
   * frame takes the new size.
   */
  resize() {
    this.#live().redraw();
  }

  /** Stops drawing and holds the loads, as a hidden tab does. */
  pause() {
    this.#ask("paused", (viewer) => viewer.pause());
  }

  /** Draws and loads again. */
  resume() {
    this.#live().resume();
    this.#asked.delete("paused");
  }

  /**
   * Draws a diagnostic view until another is asked: `"normal"` (the
   * picture), `"unlit"`, `"coverage"`, `"geometry"`, `"levels"` (each tile
   * coloured by the imagery level it wears), `"lag"` (each tile coloured
   * by how far under the level it asked for it wears) or `"cap"` (each
   * tile coloured by the levels its terrain's level denies its imagery).
   * The `D` key cycles the same views.
   */
  diagnostic(view) {
    const name = String(view);
    this.#ask("diagnostic", (viewer) => viewer.diagnostic(name));
  }

  /**
   * Lights the ground — `"on"`, by the sun and the Moon, seen through the
   * air — or draws the imagery as sampled, `"off"` (the default), from now
   * on and for the next session, as the menu's View › Lighting does.
   */
  lighting(mode) {
    const name = String(mode);
    this.#ask("lighting", (viewer) => viewer.lighting(name));
  }

  /**
   * Draws the procedural sea where the terrain says water — `"on"`, or with
   * its state, `"on,swell=3,wind=240"` — or the imagery's own water,
   * `"off"` (the default), from now on and for the next session, as the
   * menu's View › Procedural Sea does.
   */
  sea(mode) {
    const name = String(mode);
    this.#ask("sea", (viewer) => viewer.sea(name));
  }

  /**
   * Drapes another of the page's imagery layers (`sources.imagery`), by its
   * key or its name, from now on, as the menu's View › Imagery does. Each
   * tile wears its old picture until the new one can be drawn.
   */
  imagery(layer) {
    const name = String(layer);
    this.#ask("imagery", (viewer) => viewer.imagery(name));
  }

  /**
   * How finely the ground is chosen from now on, against the profile's own
   * rule: 1 as it is, 2 each tile as from half as far, within [0.25, 4].
   */
  detail(times) {
    const number = Number(times);
    this.#ask("detail", (viewer) => viewer.detail(number));
  }

  /**
   * Records the session, or closes the recording. Closed, the recording
   * comes as a `recording` event: the bytes of an MCAP file in tuile's
   * session format, for the page to save. It is closed too when it holds
   * its bound: `boundMib` if given, held to what the page's memory allows,
   * else that.
   */
  record(on, boundMib) {
    this.#live().record(
      Boolean(on),
      boundMib === undefined || boundMib === null ? undefined : Number(boundMib),
    );
  }

  /** A few words of the page's onto the recording, on the frame being drawn. */
  note(text) {
    this.#live().note(String(text));
  }

  /**
   * Asks the budget what a `tuile://budget?…` link asks a desktop viewer:
   * `query` is the link's query, read by the same parser with the same
   * bounds — `"in_flight_drape=128"` (the network loads of drapes in
   * flight at once), `"spec=fpv&margin=300"`, `"spec=auto"` to give the
   * choice back to the context. A key or a value the link would refuse
   * throws, and nothing changes.
   */
  budget(query) {
    this.#live().budget(String(query));
  }

  /**
   * Plays, pauses or moves along the scene the viewer opened on, as a
   * `tuile://scene?…` link does a desktop viewer: `"playing=off"`,
   * `"at=12.5"`, `"playing=on&at=0"`. A key or a value the link would
   * refuse throws, and nothing changes.
   */
  scene(query) {
    this.#live().scene(String(query));
  }

  /** Releases the GPU, the worker and every listener. The viewer is unusable after. */
  destroy() {
    // No handle and nothing of its own on the page: destroyed already.
    if (!this.#handle && !this.#canvas) return;
    this.#handle?.destroy();
    this.#handle?.free();
    this.#handle = null;
    clearTimeout(this.#retry);
    this.#dropHeld?.();
    this.#dropHeld = this.#held = undefined;
    if (this.#ownCanvas) this.#canvas.remove();
    this.#canvas = null;
    for (const set of this.#listeners.values()) set.clear();
    this.#cleanup();
  }

  /** Asks the viewer, and remembers to ask the next one. */
  #ask(what, ask) {
    ask(this.#live());
    // Kept only once taken: an unknown word throws, and is not asked again.
    this.#asked.set(what, ask);
  }

  #live() {
    if (!this.#handle) throw new Error("the viewer has been destroyed");
    return this.#handle;
  }
}
