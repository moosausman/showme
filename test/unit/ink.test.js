import assert from "node:assert/strict";
import { test } from "node:test";
import { emptiestSide, flightAt, seeded } from "../../public/lib/ink.js";
import { endAngle, handArrowBody, handBox, handOval, pace, strokeLength } from "../../public/lib/hand.js";
import { drawnCount, inkPath, strokeTimes, tipAt, writeMs, writer } from "../../public/lib/pen.js";
import { actionMotion, ACTIONS, markShape, sketchShape } from "../../public/lib/markshape.js";

const extent = (strokes) => {
  const pts = strokes.flat();
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};

test("Max's hand: the same seed draws the same mark; another seed a slightly different one", () => {
  const a = handOval({ x: 0, y: 0, w: 60, h: 40 }, "one");
  assert.deepEqual(a, handOval({ x: 0, y: 0, w: 60, h: 40 }, "one"));
  assert.notDeepEqual(a, handOval({ x: 0, y: 0, w: 60, h: 40 }, "two"));
  const r = seeded("x");
  assert.ok([r(), r(), r()].every((n) => n >= 0 && n < 1));
});

test("a loop goes all the way round what it circles (overshooting where it began); a box round its box", () => {
  const b = { x: -30, y: -20, w: 60, h: 40 };
  const e = extent([handOval(b, "s")]);
  assert.ok(e.x0 < b.x && e.x1 > b.x + b.w && e.y0 < b.y && e.y1 > b.y + b.h);
  const box = extent([handBox(b, "s")]);
  assert.ok(box.x0 < b.x && box.y1 > b.y + b.h);
});

test("pace: the same stroke, a point for each moment of a hand drawing it: slow at its ends and on a bend", () => {
  const line = Array.from({ length: 50 }, (_, i) => [i * 4, 0]);
  const p = pace(line);
  assert.deepEqual(p[0], line[0]);
  assert.deepEqual(p.at(-1), line.at(-1));
  assert.ok(Math.abs(strokeLength(p) - strokeLength(line)) < 1);
  const gap = (i) => Math.hypot(p[i + 1][0] - p[i][0], p[i + 1][1] - p[i][1]);
  // (points close at the start, where it's slow; far apart in the middle, where it's quick)
  assert.ok(gap(1) < gap(Math.floor(p.length / 2)) / 2, `${gap(1)} vs ${gap(Math.floor(p.length / 2))}`);
});

test("an arrow ends just short of its target, its head pointing at it", () => {
  const s = markShape("arrow", { seed: "s", angle: -Math.PI / 4, length: 90, gap: 11 });
  const body = s.strokes[0];
  const end = body[body.length - 1];
  assert.ok(Math.hypot(end[0] - 11 * Math.SQRT1_2, end[1] + 11 * Math.SQRT1_2) < 1, `ends at ${end}`);
  assert.ok(Math.abs(endAngle(body) - (-Math.PI / 4 + Math.PI)) < 0.5);
  assert.equal(handArrowBody([0, 0], [50, 0], "k").at(-1)[0], 50);
});

test("the pen: marker ink as an outline, drawn as far as it's got; strokes timed by their length, the pen hopping between", () => {
  const pts = pace(Array.from({ length: 30 }, (_, i) => [i * 3, Math.sin(i / 4) * 10]));
  const whole = inkPath(pts), half = inkPath(pts, undefined, 0.5);
  assert.match(whole, /^M[\d.,-]+ Q.*Z$/);
  assert.ok(half.length < whole.length && half.length > 20);
  assert.equal(drawnCount(pts, 0.5), Math.ceil(pts.length / 2));
  assert.deepEqual(tipAt(pts, 1), pts.at(-1));
  const { times, ms } = strokeTimes([pts, pts.map(([x, y]) => [x + 100, y])], { fast: [1] });
  assert.equal(times[0].t0, 0);
  assert.ok(times[1].t0 > times[0].t1, "the pen lifts between strokes");
  assert.ok(times[1].t1 - times[1].t0 < times[0].t1 - times[0].t0, "a quick stroke is quicker");
  assert.equal(ms, times[1].t1);
  // writing: a letter at a time
  const w = writer([{ ink: 10, lift: 2 }, { ink: 10, lift: 0 }]);
  assert.deepEqual(w(0).i, 0);
  assert.equal(w(0.99).i, 1);
  assert.ok(writeMs(12) > writeMs(3));
});

test("every action has its glyph and motion: press pulses, plug nudges in, rotate turns its way, read has no motion", () => {
  for (const a of ACTIONS) {
    const s = markShape(a === "read" ? "box" : "arrow", { seed: "s", w: 40, h: 30, action: a });
    assert.ok(s.action && s.action.name === a, a);
    if (a !== "plug") assert.ok(s.action.strokes.length > 0 && s.action.ms > 0, `${a} has strokes`);
  }
  const press = markShape("arrow", { action: "press", w: 40, h: 40 }).action;
  const p0 = actionMotion(press, 0), p1 = actionMotion(press, 700);
  assert.ok(p1.scale > p0.scale && p1.opacity < p0.opacity);
  const plug = markShape("arrow", { action: "plug", angle: 0 }).action;
  assert.deepEqual(plug.dir, [-1, -0]);
  assert.ok(actionMotion(plug, 550).dx < -6);
  assert.ok(actionMotion(markShape("arrow", { action: "rotate_cw" }).action, 550).rotate > 0);
  assert.ok(actionMotion(markShape("arrow", { action: "rotate_ccw" }).action, 550).rotate < 0);
  assert.equal(actionMotion(markShape("box", { action: "read" }).action, 100), null);
  assert.equal(markShape("arrow", { action: "dance" }).action, undefined);
});

test("a sketch: arrows, ticks, crosses, loops and highlights, drawn round its anchor", () => {
  const s = sketchShape([
    { kind: "arrow", points: [[0, 0], [80, 40]] },
    { kind: "tick", points: [[120, 0]] },
    { kind: "cross", points: [[-60, 0]] },
    { kind: "circle", points: [[0, 60], [40, 90]] },
    { kind: "highlight", points: [[0, 120], [100, 136]] },
  ], "x");
  assert.equal(s.strokes.length, 2 + 1 + 2 + 1 + 1);
  assert.ok(s.pens.at(-1).highlight);
  assert.ok(s.ms > 0 && s.times.length === s.strokes.length);
  assert.ok(s.extent.x0 < -60 && s.extent.x1 > 120);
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
