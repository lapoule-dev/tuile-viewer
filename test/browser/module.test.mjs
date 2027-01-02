// SPDX-License-Identifier: MIT OR Apache-2.0
// Copyright (c) lapoule.dev

// The engine module is megabytes: a visit fetches it once. The page hands
// what it compiled to its geometry worker, which hands it to the decode
// workers. Counted at the server, with no cache headers to hide a second
// fetch behind.

import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { PATIENCE, testbed } from './viewer.mjs';

let bed;
before(async () => (bed = await testbed()));
after(() => bed?.close());

test('a visit fetches the engine module once', { timeout: 900_000 }, async () => {
  const visit = await bed.visit();
  // Drawn ground means the geometry worker is up and answering.
  const end = Date.now() + PATIENCE;
  while ((await visit.ground('module')) <= 0.15) {
    assert.ok(Date.now() < end, 'no ground was drawn');
    await visit.page.waitForTimeout(2_000);
  }
  assert.equal(bed.asked('/viewer/wasm/tuile_viewer_bg.wasm'), 1);
  assert.deepEqual(visit.thrown, []);
  await visit.close();
});

// What a visitor downloads. 14 MB as built; with the names of its functions
// left in, or without `wasm-opt`, it is past 17.
test('the shipped module stays under 15 MB', async () => {
  const root = resolve(process.env.TUILE_VIEWER_PACKAGE ?? join(import.meta.dirname, '../../packages/tuile-viewer'));
  const { size } = await stat(join(root, 'wasm/tuile_viewer_bg.wasm'));
  assert.ok(size < 15_000_000, `${size} bytes`);
});
