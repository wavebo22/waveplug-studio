import { test } from "node:test";
import assert from "node:assert/strict";
import { alignShift, HOMES_DOCS, keepHomes } from "../src/core/layers/variantHomes.ts";

test("alignShift: the variation shown next takes the offset of the one shown so far", () => {
  const homes = { 1: { x: 100, y: 50 }, 2: { x: 100, y: 50 } };
  // v1 moved alone by (30, -10): v2 (still home) follows
  assert.deepEqual(alignShift(homes, { id: 1, at: { x: 130, y: 40 } }, { id: 2, at: { x: 100, y: 50 } }), { dx: 30, dy: -10, homes });
  // the whole AI layer moved: both already alike, nothing to do
  const same = alignShift(homes, { id: 1, at: { x: 160, y: 90 } }, { id: 2, at: { x: 160, y: 90 } });
  assert.deepEqual([same.dx, same.dy], [0, 0]);
  // different homes (an expanded variation) keep their own relation
  const r = alignShift({ 1: { x: 0, y: 0 }, 2: { x: -20, y: -20 } }, { id: 1, at: { x: 5, y: 5 } }, { id: 2, at: { x: -20, y: -20 } });
  assert.deepEqual([r.dx, r.dy], [5, 5]);
});

test("alignShift: variations without a home are taken to have started together", () => {
  // nothing kept (an older AI layer): the next one goes where the shown one is
  const r = alignShift({}, { id: 1, at: { x: 130, y: 40 } }, { id: 2, at: { x: 100, y: 50 } });
  assert.deepEqual([r.dx, r.dy], [30, -10]);
  assert.deepEqual(r.homes, { 1: { x: 100, y: 50 }, 2: { x: 100, y: 50 } });
  // a new variation (home kept when made) next to an old one without: same start
  const n = alignShift({ 3: { x: 100, y: 50 } }, { id: 1, at: { x: 110, y: 50 } }, { id: 3, at: { x: 100, y: 50 } });
  assert.deepEqual([n.dx, n.dy, n.homes[1]], [10, 0, { x: 100, y: 50 }]);
  // under half a pixel is no move
  const tiny = alignShift({}, { id: 1, at: { x: 100.2, y: 50 } }, { id: 2, at: { x: 100, y: 50 } });
  assert.deepEqual([tiny.dx, tiny.dy], [0, 0]);
});

test("keepHomes: per document and AI layer, the oldest documents dropped", () => {
  let book = keepHomes({}, "a.psd", 10, { 1: { x: 0, y: 0 } });
  book = keepHomes(book, "a.psd", 20, { 2: { x: 1, y: 1 } });
  assert.deepEqual(Object.keys(book["a.psd"]), ["10", "20"]);
  for (let i = 0; i < HOMES_DOCS + 5; i++) book = keepHomes(book, "d" + i, 1, {});
  assert.equal(Object.keys(book).length, HOMES_DOCS);
  assert.ok(!book["a.psd"] && book["d" + (HOMES_DOCS + 4)]);
});
