import assert from "node:assert/strict";
import { test } from "node:test";
import { emptiestSide, endAngle, flightAt, handArrowBody, handBox, handHead, handOval, seeded } from "../../public/lib/ink.js";

test("the same seed draws the same mark; another seed a slightly different one", () => {
  const a = handOval({ x: 0, y: 0, w: 60, h: 40 }, "one");
  assert.deepEqual(a, handOval({ x: 0, y: 0, w: 60, h: 40 }, "one"));
  assert.notDeepEqual(a, handOval({ x: 0, y: 0, w: 60, h: 40 }, "two"));
  const r = seeded("x");
  const v = [r(), r(), r()];
  assert.ok(v.every((n) => n >= 0 && n < 1));
});

test("a loop goes all the way round what it circles", () => {
  const b = { x: -30, y: -20, w: 60, h: 40 };
  const pts = handOval(b, "s");
  // every corner of the box is inside the loop's extent
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  assert.ok(Math.min(...xs) < b.x && Math.max(...xs) > b.x + b.w);
  assert.ok(Math.min(...ys) < b.y && Math.max(...ys) > b.y + b.h);
  const box = handBox(b, "s");
  assert.ok(Math.min(...box.map((p) => p[0])) < b.x);
});

test("an arrow ends just short of its target, its head pointing at it", () => {
  const body = handArrowBody([100, -60], [10, -6], "s");
  assert.deepEqual(body[body.length - 1], [10, -6]);
  const ang = endAngle(body);
  // pointing roughly from the tail toward the target
  const want = Math.atan2(-6 - -60, 10 - 100);
  assert.ok(Math.abs(Math.atan2(Math.sin(ang - want), Math.cos(ang - want))) < 0.6);
  const head = handHead([10, -6], ang, "s");
  assert.ok(head.some((p) => p[0] === 10 && p[1] === -6));
});

test("the arrow comes in from the emptier side", () => {
  // a 200 × 200 image: busy (a checkerboard) everywhere but a smooth band to the left of the centre
  const w = 200, h = 200;
  const gray = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) gray[y * w + x] = x < 100 && Math.abs(y - 100) < 30 ? 128 : ((x >> 2) + (y >> 2)) % 2 ? 230 : 20;
  const a = emptiestSide(gray, w, h, 100, 100, 10, 70);
  // pointing left (angle near π)
  assert.ok(Math.abs(Math.cos(a) + 1) < 0.1, `angle ${a}`);
  // but not when that puts the tail off the screen
  const b = emptiestSide(gray, w, h, 100, 100, 10, 70, { bounds: [60, 0, 200, 200] });
  assert.ok(Math.cos(b) > -0.9, `angle ${b}`);
});

test("the buddy's flight starts and ends where it should", () => {
  assert.deepEqual(flightAt([0, 0], [100, 50], 0).at, [0, 0]);
  const end = flightAt([0, 0], [100, 50], 1).at;
  assert.ok(Math.abs(end[0] - 100) < 1e-9 && Math.abs(end[1] - 50) < 1e-9);
  // it arcs up on the way
  assert.ok(flightAt([0, 0], [100, 0], 0.5).at[1] < 0);
});
