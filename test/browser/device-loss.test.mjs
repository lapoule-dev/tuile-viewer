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
      await visit.page.waitForTimeout(250);
    }
    assert.fail(`${label}: the ground covers ${share.toFixed(3)} of the page, under ${GLOBE}`);
  };
  return visit;
}

/** Waits for the viewer to tell `kind` for the `n`th time, and gives it. */
async function told(visit, kind, n, otherwise) {
  await visit.page
    .waitForFunction(([kind, n]) => window.said.filter((e) => e.kind === kind).length >= n, [kind, n])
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
  await visit.page.waitForFunction((before) => window.drawn > before, before, { timeout: ms }).catch(() => {});
  return (await visit.page.evaluate(() => window.drawn)) - before;
}

/** One loss that the package answers with a new viewer, seen to the end. */
async function lostAndRestored(visit, lose, n) {
  await visit.page.evaluate(lose);
  const lost = await told(visit, 'deviceLost', n, `loss ${n}: the viewer did not say its device was lost`);
  assert.equal(lost.recovering, true, `loss ${n}: a canvas of the viewer's own is recovered`);
  await told(visit, 'deviceRestored', n, `loss ${n}: no new viewer covered the view`);
  await visit.whole(`restored-${n}`);
  assert.ok((await picturesAfterAMove(visit, VIEW.lon + 7 * n)) > 0, `loss ${n}: the new viewer draws no picture`);
  assert.equal(
    await visit.page.evaluate(() => document.querySelectorAll('canvas').length),
    1,
    `loss ${n}: the lost viewer's canvas is still on the page`,
  );
}

/** A loss nothing is started for: said, and no picture from then on. */
async function lostForGood(visit, lose, n) {
  await visit.page.evaluate(lose);
  const lost = await told(visit, 'deviceLost', n, `loss ${n}: the viewer did not say its device was lost`);
  assert.equal(lost.recovering, false, `loss ${n}: nothing is to be started`);
  const error = await told(visit, 'error', 1, `loss ${n}: no error followed`);
  assert.equal(error.title, 'The viewer stopped drawing');
  // Long enough for any picture the viewers before drew after a move.
  assert.equal(await picturesAfterAMove(visit, -40, 5_000), 0, `loss ${n}: a picture is reported with no device`);
}

const sound = (visit) => {
  assert.deepEqual(visit.thrown, [], `the page threw:\n${visit.thrown.join('\n')}\n${visit.console.join('\n')}`);
};

test('a lost WebGPU device is recovered three times, then said to be given up', async () => {
  const visit = await open('webgpu');
  try {
    await visit.whole('first');
    assert.equal(await visit.page.evaluate(() => window.viewer.backend), 'webgpu');
    assert.ok((await picturesAfterAMove(visit, 12)) > 0, 'no picture is drawn before any loss');
    const start = Date.now();
    for (const n of [1, 2, 3]) await lostAndRestored(visit, loseDevice, n);
    // The package counts losses over a minute: a runner too slow for four in
    // one would see the fourth recovered, and this says why.
    const took = Date.now() - start;
    assert.ok(took < 55_000, `three recoveries took ${took} ms: the fourth loss may fall outside the minute`);
    await lostForGood(visit, loseDevice, 4);
    sound(visit);
  } finally {
    await visit.close();
  }
});

test('a lost WebGL2 context is recovered', async () => {
  const visit = await open('webgl2', { backend: 'webgl2' });
  try {
    await visit.whole('first');
    assert.equal(await visit.page.evaluate(() => window.viewer.backend), 'webgl2');
    await lostAndRestored(visit, loseContext, 1);
    sound(visit);
  } finally {
    await visit.close();
  }
});

test("a page that gave its canvas is told, and no viewer is started for it", async () => {
  const visit = await open('own-canvas', { ownCanvas: false });
  try {
    await visit.whole('first');
    await lostForGood(visit, loseDevice, 1);
    sound(visit);
  } finally {
    await visit.close();
  }
});
