import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanPath, fitStrokes, MAX_STROKES, parsePath, strokesBox } from "../../public/lib/svgpath.js";
import { sketchShape } from "../../public/lib/markshape.js";
import { normNote, normSketch } from "../../public/lib/norm.js";

const near = (a, b, tol = 0.6) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= tol;

test("a path's lines: absolute and relative, H and V, Z closing it; each M a new stroke", () => {
  const [sq] = parsePath("M10 10 L90 10 L90 90 Z");
  assert.deepEqual(sq, [[10, 10], [90, 10], [90, 90], [10, 10]]);
  const two = parsePath("m10 10 l80 0 0 80 z M 0 0 h 5 v 5");
  assert.equal(two.length, 2);
  assert.deepEqual(two[0], [[10, 10], [90, 10], [90, 90], [10, 10]]);
  assert.deepEqual(two[1], [[0, 0], [5, 0], [5, 5]]);
  assert.deepEqual(parsePath("M1,1L2,2 3,3e0 4-4")[0], [[1, 1], [2, 2], [3, 3], [4, -4]]);
});

test("a path's curves and arcs are flattened and go through their ends (and an arc round its middle)", () => {
  const [c] = parsePath("M10 50 C10 10 90 10 90 50 S 10 90 10 50");
  assert.ok(c.length > 20 && near(c[0], [10, 50]) && near(c[c.length - 1], [10, 50]));
  const [q] = parsePath("M10 50 Q50 0 90 50 T 170 50");
  assert.ok(near(q[q.length - 1], [170, 50]) && Math.min(...q.map((p) => p[1])) < 30 && Math.max(...q.map((p) => p[1])) > 70);
  // (two half arcs: a circle of radius 40 round (50, 50))
  const [o] = parsePath("M10 50 A40 40 0 1 1 90 50 A40 40 0 1 1 10 50");
  assert.ok(o.every((p) => Math.abs(Math.hypot(p[0] - 50, p[1] - 50) - 40) < 0.5), "on the circle");
  const b = strokesBox([o]);
  assert.ok(b.y0 < 11 && b.y1 > 89, JSON.stringify(b));
});

test("junk is read safely: what isn't a path is dropped; nothing before an M; a cap on strokes", () => {
  const clean = cleanPath("M0 0 <script>alert(1)</script> L10 10");
  assert.ok(!/[<>()/"']/.test(clean) && clean.startsWith("M0 0") && clean.endsWith("L10 10"), clean);
  assert.equal(cleanPath("M0 0 " + "L1 1 ".repeat(1000)).length, 2400);
  assert.deepEqual(parsePath("garbage <b> M0 0 L 10 10"), [[[0, 0], [10, 10]]]);
  assert.deepEqual(parsePath("L5 5 M1 1"), []);
  assert.deepEqual(parsePath(""), []);
  assert.deepEqual(parsePath(null), []);
  const many = Array.from({ length: 100 }, (_, i) => `M${i} 0 L${i} 10`).join(" ");
  assert.equal(parsePath(many).length, MAX_STROKES);
});

test("strokes are fitted into a box: one scale both ways, in its middle", () => {
  const fit = fitStrokes([[[0, 0], [100, 50]]], { x: 10, y: 20, w: 200, h: 200 });
  assert.deepEqual(fit[0], [[10, 70], [210, 170]]);
});

test("a freehand drawing, a polygon and an ellipse, in Max's hand, in the box given; drawn in a few seconds at most", () => {
  const s = sketchShape([{ kind: "drawing", points: [[-50, -50], [50, 50]], path: "M10 10 H90 V90 H10 Z M30 40 a5 5 0 1 0 0.1 0", color: "blue" }], "d");
  assert.equal(s.strokes.length, 2);
  assert.ok(s.extent.x0 > -56 && s.extent.x1 < 56 && s.extent.x1 - s.extent.x0 > 80, JSON.stringify(s.extent));
  const poly = sketchShape([{ kind: "polygon", points: [[0, 0], [60, 0], [30, 50]] }], "p");
  assert.equal(poly.strokes.length, 1);
  const ell = sketchShape([{ kind: "ellipse", points: [[-60, -20], [60, 20]] }], "e");
  assert.ok(ell.extent.x1 - ell.extent.x0 > 110 && ell.extent.y1 - ell.extent.y0 < 50, JSON.stringify(ell.extent));
  const big = sketchShape([{ kind: "drawing", points: [[0, 0], [300, 300]], path: Array.from({ length: 40 }, (_, i) => `M${i * 2} 0 L${i * 2} 100`).join(" ") }], "big");
  assert.ok(big.ms <= 4500 && big.strokes.length === 40, `${big.ms} ms, ${big.strokes.length} strokes`);
});

test("a model's drawings are cleaned: a path that draws something, a polygon's three corners; a note can be a plain label", () => {
  const s = normSketch([
    { kind: "drawing", points: [[100, 100], [300, 300]], path: "M0 0 L100 100" },
    { kind: "drawing", points: [[100, 100], [300, 300]], path: "hello" },
    { kind: "polygon", points: [[1, 1], [2, 2]] },
    { kind: "polygon", points: [[100, 100], [200, 100], [150, 200]] },
    { kind: "ellipse", points: [[100, 100], [200, 300]] },
  ], "gemini");
  assert.deepEqual(s.shapes.map((x) => x.kind), ["drawing", "polygon", "ellipse"]);
  assert.equal(s.shapes[0].path, "M0 0 L100 100");
  assert.equal(normNote({ at: [500, 500], text: "HDMI", arrow: false }, "gemini").plain, true);
  assert.equal(normNote({ at: [500, 500], text: "HDMI" }, "gemini").plain, undefined);
});

test("Claude's drawing and label (in pixels) become draw and write actions with their path and no arrow", async () => {
  const { turnActions } = await import("../../src/providers.js");
  const raw = { say: "", steps: [], point: { step: 0, marks: [] }, step_done: 0, need_view: "", caution: "", clear_marks: false, notes: [{ text: "HDMI", at: [200, 150], arrow: false }], sketch: [{ kind: "drawing", name: "", color: "white", path: "M0 0 L100 100", points: [[0, 0], [200, 150]] }] };
  const acts = turnActions(raw, { width: 400, height: 300, current: 0 });
  assert.deepEqual(acts.find((a) => a.name === "write").args, { step: 1, at: [500, 500], text: "HDMI", arrow: false });
  assert.deepEqual(acts.find((a) => a.name === "draw").args.shapes, [{ kind: "drawing", path: "M0 0 L100 100", color: "white", points: [[0, 0], [500, 500]] }]);
});
