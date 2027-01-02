// SPDX-License-Identifier: MIT OR Apache-2.0
// Copyright (c) lapoule.dev

// A page's viewer whose GPU device is lost: it says so, draws no picture it
// does not have, and the package starts another in its place. The loss is
// forced, by the device's own `destroy` and WebGL's `WEBGL_lose_context`: one
// the system causes may also blank the canvas, or refuse a device for a while,
// and neither is tried here.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { PATIENCE, VIEW, testbed } from './viewer.mjs';

let bed;
before(async () => (bed = await testbed()));
after(() => bed?.close());

// The ground a whole globe covers of this page, at the least.
const GLOBE = 0.15;

// A viewer that hears a loss says it within a few frames.
const HEARD = 90_000;

// A test that hangs fails under its own name, before the job is cancelled.
const LIMIT = { timeout: 900_000 };

const loseDevice = () => window.devices.at(-1).destroy();
const loseContext = () =>
  document.querySelector('canvas').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext();

/** Opens a viewer and waits for its globe to be whole. */
async function open(name, options) {
  const visit = await bed.visit(options);
  visit.whole = async (label) => {
    const end = Date.now() + PATIENCE;
    let share = 0;
    while (Date.now() < end) {
      share = await visit.ground(`${name}-${label}`);
      if (share > GLOBE) return share;
      await visit.page.waitForTimeout(2_000);
    }
    assert.fail(`${label}: the ground covers ${share.toFixed(3)} of the page, under ${GLOBE}`);
  };
  return visit;
}

/** Waits for the viewer to tell `kind` for the `n`th time, and gives it. */
async function told(visit, kind, n, otherwise, timeout = HEARD) {
  await visit.page
    .waitForFunction(([kind, n]) => window.said.filter((e) => e.kind === kind).length >= n, [kind, n], {
      timeout,
      polling: 250,
    })
    .catch(() => {});
  const events = await visit.page.evaluate((kind) => window.said.filter((e) => e.kind === kind), kind);
  assert.ok(events.length >= n, otherwise);
  return events[n - 1];
}

/** Moves the eye, so that a new picture is due, and waits `ms` for one. */
async function picturesAfterAMove(visit, lon, ms = PATIENCE) {
  const before = await visit.page.evaluate(
    ({ view, lon }) => {
      window.viewer.setView({ ...view, lon });
      return window.drawn;
    },
    { view: VIEW, lon },
  );
  await visit.page
    .waitForFunction((before) => window.drawn > before, before, { timeout: ms, polling: 250 })
    .catch(() => {});
  return (await visit.page.evaluate(() => window.drawn)) - before;
}

/** A loss nothing is started for: said, and no picture from then on. */
async function lostForGood(visit, n) {
  const lost = await told(visit, 'deviceLost', n, `loss ${n}: the viewer did not say its device was lost`);
  assert.equal(lost.recovering, false, `loss ${n}: nothing is to be started`);
  const error = await told(visit, 'error', 1, `loss ${n}: no error followed`);
  assert.equal(error.title, 'The viewer stopped drawing');
  assert.equal(await picturesAfterAMove(visit, -40, 20_000), 0, `loss ${n}: a picture is reported with no device`);
}

const sound = (visit) => {
  assert.deepEqual(visit.thrown, [], `the page threw:\n${visit.thrown.join('\n')}\n${visit.console.join('\n')}`);
};

for (const [backend, name, lose] of [
  ['webgpu', 'WebGPU device', loseDevice],
  ['webgl2', 'WebGL2 context', loseContext],
]) {
  test(`a viewer that loses its ${name} is replaced by one that draws`, LIMIT, async () => {
    // `auto` is what a page gets unasked: it must take WebGPU here.
    const visit = await open(backend, { backend: backend === 'webgl2' ? 'webgl2' : 'auto' });
    try {
      await visit.whole('first');
      assert.equal(await visit.page.evaluate(() => window.viewer.backend), backend);
      assert.ok((await picturesAfterAMove(visit, 12)) > 0, 'no picture is drawn before the loss');
      await visit.page.evaluate(lose);
      const lost = await told(visit, 'deviceLost', 1, 'the viewer did not say its device was lost');
      assert.equal(lost.recovering, true, "a canvas of the viewer's own is recovered");
      await told(visit, 'deviceRestored', 1, 'no new viewer covered the view', PATIENCE);
      assert.equal(await visit.page.evaluate(() => window.viewer.backend), backend);
      assert.equal(
        await visit.page.evaluate(() => document.querySelectorAll('canvas').length),
        1,
        "the lost viewer's canvas is still on the page",
      );
      await visit.whole('restored');
      assert.ok((await picturesAfterAMove(visit, 19)) > 0, 'the new viewer draws no picture');
      sound(visit);
    } finally {
      await visit.close();
    }
  });
}

// Each device is taken as soon as the viewer before it has said it lost its
// own, without waiting for a globe: four losses have to fall within a minute
// of the page's clock, which here runs at a quarter of its rate.
test('a fourth loss within a minute is said to be given up', LIMIT, async () => {
  const visit = await open('given-up', { slower: 4 });
  try {
    await visit.whole('first');
    for (const n of [1, 2, 3, 4]) {
      await visit.page.waitForFunction((n) => window.devices.length >= n, n, { timeout: PATIENCE, polling: 250 });
      await visit.page.evaluate(loseDevice);
      if (n === 4) break;
      const lost = await told(visit, 'deviceLost', n, `loss ${n}: the viewer did not say its device was lost`);
      assert.equal(lost.recovering, true, `loss ${n}: one of the three that are recovered`);
    }
    await lostForGood(visit, 4);
    sound(visit);
  } finally {
    await visit.close();
  }
});

test('a page that gave its canvas is told, and no viewer is started for it', LIMIT, async () => {
  const visit = await open('own-canvas', { ownCanvas: false });
  try {
    await visit.whole('first');
    await visit.page.evaluate(loseDevice);
    await lostForGood(visit, 1);
    sound(visit);
  } finally {
    await visit.close();
  }
});
