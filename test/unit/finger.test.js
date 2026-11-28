import assert from "node:assert/strict";
import { test } from "node:test";
import { describeDrawing, hitTest, strokeKind, tidyIndices, tidyStroke, whereOnFrame } from "../../public/lib/finger.js";

const circle = (cx, cy, r, turn = 1.05, n = 40) => Array.from({ length: n + 1 }, (_, i) => [cx + Math.cos((i / n) * Math.PI * 2 * turn) * r, cy + Math.sin((i / n) * Math.PI * 2 * turn) * r]);

test("a stroke is thinned: no two points closer than a couple of px, at most so many, its ends kept", () => {
  const pts = [[0, 0], [0.5, 0], [1, 0], [3, 0], [3.2, 0], [9, 0]];
  assert.deepEqual(tidyStroke(pts), [[0, 0], [3, 0], [9, 0]]);
  assert.deepEqual(tidyIndices(pts), [0, 3, 5]);
  const long = Array.from({ length: 1000 }, (_, i) => [i * 3, 0]);
  const kept = tidyStroke(long, 2.5, 160);
  assert.equal(kept.length, 160);
  assert.deepEqual([kept[0], kept[159]], [long[0], long[999]]);
  assert.deepEqual(tidyStroke([[5, 5], [5.5, 5]]), [[5, 5], [5.5, 5]]); // (a tiny stroke keeps both ends)
});

test("what a stroke is: a loop, a line, a dot or a scribble", () => {
  assert.equal(strokeKind(circle(100, 100, 40)), "loop");
  assert.equal(strokeKind([[0, 0], [50, 4], [120, 10]]), "line");
  assert.equal(strokeKind([[0, 0], [3, 2], [5, 1]]), "dot");
  assert.equal(strokeKind([[0, 0], [60, 0], [0, 30], [60, 30], [0, 60]]), "scribble");
});

test("where on the frame, in words", () => {
  assert.equal(whereOnFrame(0.5, 0.5), "the middle");
  assert.equal(whereOnFrame(0.1, 0.5), "the middle left");
  assert.equal(whereOnFrame(0.5, 0.9), "the bottom middle");
  assert.equal(whereOnFrame(0.9, 0.1), "the top right");
});

test("a drawing in words for the model: what it looks like and where", () => {
  const toFrame = (x, y) => [x / 400, y / 800];
  assert.equal(describeDrawing([circle(80, 400, 40)], toFrame), "a loop round something near the middle left");
  assert.equal(describeDrawing([[[200, 700], [260, 500], [330, 120]]], toFrame), "a line pointing to something near the top right");
  assert.equal(describeDrawing([circle(200, 400, 30), [[100, 100], [180, 300]]], toFrame), "2 strokes, a loop among them, near the top middle");
  assert.equal(describeDrawing([], toFrame), "");
});

test("a tap is on the smallest mark it's in, or near (within reach), else none", () => {
  const boxes = [{ id: "big", x0: 0, y0: 0, x1: 300, y1: 300 }, { id: "small", x0: 100, y0: 100, x1: 140, y1: 140 }];
  assert.equal(hitTest(boxes, 120, 120).id, "small");
  assert.equal(hitTest(boxes, 20, 20).id, "big");
  assert.equal(hitTest(boxes, 150, 150).id, "small"); // (just outside the small one, within reach of it)
  assert.equal(hitTest(boxes, 400, 400), null);
});
