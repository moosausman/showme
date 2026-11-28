import assert from "node:assert/strict";
import { test } from "node:test";
import { COLORS, doodle, doodleName, DOODLES, route } from "../../public/lib/doodles.js";
import { FINGER, inkColor, sketchShape } from "../../public/lib/markshape.js";
import { normSketch } from "../../public/lib/norm.js";
import { inkPath } from "../../public/lib/pen.js";

const bounds = (strokes) => {
  const pts = strokes.flatMap((s) => s.pts ?? s);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};

test("every doodle is drawn: strokes of real points, round where it was put and about as big as asked", () => {
  assert.ok(DOODLES.length >= 25);
  for (const name of DOODLES) {
    const strokes = doodle(name, [200, 300], 40, "s");
    assert.ok(strokes.length >= 1, name);
    for (const s of strokes) {
      assert.ok(s.pts.length >= 2, `${name}: a stroke with points`);
      assert.ok(s.pts.flat().every(Number.isFinite), `${name}: finite points`);
      assert.ok(inkPath(s.pts).length > 10, `${name}: ink`);
    }
    const b = bounds(strokes);
    // (within its box, give or take the tilt and the hand's wobble; and not a speck)
    assert.ok(b.x0 > 200 - 40 * 1.35 && b.x1 < 200 + 40 * 1.35 && b.y0 > 300 - 40 * 1.35 && b.y1 < 300 + 40 * 1.35, `${name}: in its box ${JSON.stringify(b)}`);
    assert.ok(Math.max(b.x1 - b.x0, b.y1 - b.y0) > 40, `${name}: big enough`);
  }
});

test("a doodle is the same each time for the same seed, a little different for another", () => {
  assert.deepEqual(doodle("star", [0, 0], 30, "a"), doodle("star", [0, 0], 30, "a"));
  assert.notDeepEqual(doodle("star", [0, 0], 30, "a"), doodle("star", [0, 0], 30, "b"));
});

test("doodle names: its own, a few other words for some, else none", () => {
  assert.equal(doodleName("Crown"), "crown");
  assert.equal(doodleName("lightning"), "bolt");
  assert.equal(doodleName("top hat"), "tophat");
  assert.equal(doodleName("dragon"), "");
  assert.deepEqual(doodle("dragon", [0, 0], 30), []);
});

test("a route: a dot where it starts, dashes along it and an arrowhead at its end", () => {
  const r = route([[0, 0], [200, 0]], "r");
  assert.ok(r.length >= 8, `dashes: ${r.length}`);
  const b = bounds(r);
  assert.ok(b.x0 > -8 && b.x1 < 205, JSON.stringify(b));
  assert.deepEqual(route([[0, 0]], "r"), []);
});

test("a sketch with doodles and a route: sized by the box given, coloured, timed a stroke at a time", () => {
  const one = sketchShape([{ kind: "doodle", name: "heart", points: [[0, 0]] }], "x");
  const big = sketchShape([{ kind: "doodle", name: "heart", points: [[-80, -80], [80, 80]], color: "pink" }], "x");
  const w = (s) => s.extent.x1 - s.extent.x0;
  assert.ok(w(big) > w(one) * 2, `${w(big)} vs ${w(one)}`);
  assert.ok(big.colors.every((c) => c === COLORS.pink));
  assert.equal(one.colors, undefined);
  assert.equal(big.times.length, big.strokes.length);
  assert.ok(big.ms > 200);
  const mixed = sketchShape([{ kind: "route", points: [[0, 0], [100, 50], [200, 0]], color: "blue" }, { kind: "tick", points: [[0, 0]] }], "y");
  assert.ok(mixed.colors.some((c) => c === COLORS.blue) && mixed.colors.some((c) => c === null));
  // (your own strokes, as you drew them, in your colour)
  const finger = sketchShape([{ kind: "finger", points: [[0, 0], [5, 2], [11, 3], [20, 9]] }], "f");
  assert.deepEqual(finger.strokes[0], [[0, 0], [5, 2], [11, 3], [20, 9]]);
  assert.equal(finger.colors[0], FINGER);
  assert.equal(inkColor("purple"), COLORS.purple);
  assert.equal(inkColor("#12ab9f"), "#12ab9f");
  assert.equal(inkColor("chartreuse"), null);
});

test("a model's doodles are cleaned: known names (or other words for them), colours from the palette, routes", () => {
  const s = normSketch([
    { kind: "doodle", name: "crown", points: [[100, 500], [200, 600]], color: "Purple" },
    { kind: "doodle", name: "sparkle", points: [[300, 300]], color: "chartreuse" },
    { kind: "doodle", name: "lightning", points: [[300, 300]] },
    { kind: "doodle", name: "dragon", points: [[300, 300]] },
    { kind: "route", points: [[100, 100], [200, 200], [300, 100]] },
    { kind: "route", points: [[100, 100]] },
    { kind: "finger", points: [[1, 1], [2, 2]] },
  ], "gemini");
  assert.deepEqual(s.shapes.map((x) => [x.kind, x.name ?? "", x.color ?? ""]), [["doodle", "crown", "purple"], ["doodle", "sparkle", ""], ["doodle", "bolt", ""], ["route", "", ""]]);
  // (up to eight shapes)
  assert.equal(normSketch(Array.from({ length: 12 }, () => ({ kind: "doodle", name: "star", points: [[1, 1]] })), "gemini").shapes.length, 8);
});

test("Claude's doodles (in pixels) become a draw action in 0–1000 [y, x], with their names and colours", async () => {
  const { turnActions } = await import("../../src/providers.js");
  const raw = { say: "", steps: [], point: { step: 0, marks: [] }, step_done: 0, need_view: "", caution: "", clear_marks: false, notes: [], sketch: [{ kind: "doodle", name: "crown", color: "purple", points: [[100, 50], [200, 150]] }, { kind: "route", name: "", color: "", points: [[0, 0], [400, 300]] }] };
  const draw = turnActions(raw, { width: 400, height: 300, current: 0 }).find((a) => a.name === "draw");
  assert.deepEqual(draw.args.shapes, [{ kind: "doodle", name: "crown", color: "purple", points: [[167, 250], [500, 500]] }, { kind: "route", points: [[0, 0], [1000, 1000]] }]);
});
