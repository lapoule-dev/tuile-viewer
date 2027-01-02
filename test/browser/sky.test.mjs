// SPDX-License-Identifier: MIT OR Apache-2.0
// Copyright (c) lapoule.dev

// The sky's data, which the wasm module does not hold: a page's viewer asks
// for the three files its package serves under `sky/`, and takes them.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { PATIENCE, testbed } from './viewer.mjs';

let bed;
before(async () => (bed = await testbed()));
after(() => bed?.close());

test('the viewer asks for the sky data its package serves, and takes it', { timeout: 900_000 }, async () => {
  const visit = await bed.visit();
  const asked = () =>
    performance
      .getEntriesByType('resource')
      .filter((entry) => entry.name.includes('/viewer/sky/'))
      .map((entry) => [entry.name.replace(/^.*\/viewer\/sky\/([a-z-]+)\..*$/, '$1'), entry.responseStatus]);
  await visit.page
    .waitForFunction(
      () => performance.getEntriesByType('resource').filter((e) => e.name.includes('/viewer/sky/')).length >= 3,
      null,
      { timeout: PATIENCE, polling: 250 },
    )
    .catch(() => {});
  assert.deepEqual((await visit.page.evaluate(asked)).sort(), [
    ['air-tables', 200],
    ['moon', 200],
    ['stars', 200],
  ]);
  // Bytes that are not the file this build names are refused, and said.
  assert.deepEqual(
    visit.console.filter((line) => line.includes("the sky's data")),
    [],
  );
  // Nothing of the module trapped, in the page or in a worker.
  assert.deepEqual(visit.thrown, []);
  await visit.close();
});
