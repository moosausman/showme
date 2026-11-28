import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanLabel, cleanText, LIMITS, normAnswer, normLiveSteps, normMark, normMarks, parseLooseJson } from "../../public/lib/norm.js";

test("Gemini points are [y, x] in 0–1000", () => {
  const m = normMark({ kind: "arrow", point: [250, 750], label: "HDMI port" }, "gemini");
  assert.deepEqual(m, { kind: "arrow", x: 0.75, y: 0.25, w: 0, h: 0, label: "HDMI port", point: [0.75, 0.25], box: null });
});

test("a mark has a tight box and an exact point: an arrow sits on the point, a circle round the box", () => {
  const a = normMark({ kind: "arrow", point: [300, 420], box: [280, 400, 320, 460], label: "HDMI" }, "gemini");
  assert.deepEqual([a.x, a.y], [0.42, 0.3]); // (the point, not the box's centre)
  assert.deepEqual(a.box, [0.4, 0.28, 0.46, 0.32]);
  assert.equal(a.w, 0.06);
  const c = normMark({ kind: "circle", point: [300, 420], box: [280, 400, 320, 460] }, "gemini");
  assert.deepEqual([c.x, c.y], [0.43, 0.3]); // (the box's centre)
  assert.deepEqual(c.point, [0.42, 0.3]);
  // a box alone: its centre is the point
  assert.deepEqual(normMark({ kind: "box", box: [0, 0, 500, 500] }, "gemini").point, [0.25, 0.25]);
});

test("Gemini boxes are [ymin, xmin, ymax, xmax]; a circle sits at the box's centre", () => {
  const m = normMark({ kind: "circle", box: [100, 200, 300, 600] }, "gemini");
  assert.equal(m.kind, "circle");
  assert.equal(m.x, 0.4);
  assert.equal(m.y, 0.2);
  assert.equal(m.w, 0.4);
  assert.equal(m.h, 0.2);
});

test("Claude's pixel coordinates are normalised by the image's size", () => {
  const size = { width: 1024, height: 768 };
  const a = normMark({ kind: "arrow", point: [512, 192], box: [] }, "pixels", size);
  assert.equal(a.x, 0.5);
  assert.equal(a.y, 0.25);
  const b = normMark({ kind: "box", point: [], box: [0, 0, 256, 384] }, "pixels", size);
  assert.equal(b.x, 0.125);
  assert.equal(b.y, 0.25);
  assert.equal(b.w, 0.25);
  assert.equal(b.h, 0.5);
});

test("coordinates are clamped, boxes sorted, and a mark with nowhere to go is dropped", () => {
  const m = normMark({ kind: "box", box: [900, 1200, 100, -50] }, "gemini");
  assert.ok(m.x >= 0 && m.x <= 1 && m.y >= 0 && m.y <= 1);
  assert.equal(m.w, 1);
  assert.equal(normMark({ kind: "arrow" }, "gemini"), null);
  assert.equal(normMark({ kind: "arrow", point: ["a", 3] }, "gemini"), null);
  assert.equal(normMark({ kind: "arrow", point: [], box: [] }, "pixels", { width: 10, height: 10 }), null);
  assert.equal(normMark(null), null);
});

test("kinds: synonyms, and a sensible default", () => {
  assert.equal(normMark({ kind: "rectangle", box: [0, 0, 10, 10] }, "gemini").kind, "box");
  assert.equal(normMark({ kind: "ellipse", box: [0, 0, 10, 10] }, "gemini").kind, "circle");
  assert.equal(normMark({ box: [0, 0, 10, 10] }, "gemini").kind, "circle");
  assert.equal(normMark({ point: [5, 5] }, "gemini").kind, "arrow");
  // a circle given only a point gets a small size
  const c = normMark({ kind: "circle", point: [500, 500] }, "gemini");
  assert.ok(c.w > 0 && c.h > 0);
});

test("labels: at most three words and 24 characters", () => {
  assert.equal(cleanLabel("the  big red reset button."), "the big red");
  assert.equal(cleanLabel("Supercalifragilisticexpialidocious"), "Supercalifragilisticexpi");
  assert.equal(cleanLabel(42), "");
  assert.ok(cleanLabel("x".repeat(80)).length <= LIMITS.label);
});

test("at most three marks a step, six steps an answer", () => {
  const marks = Array.from({ length: 5 }, (_, i) => ({ kind: "arrow", point: [i * 100, i * 100] }));
  assert.equal(normMarks(marks, "gemini").length, 3);
  const steps = Array.from({ length: 9 }, (_, i) => ({ text: `step ${i}`, done_when: "", marks }));
  const a = normAnswer({ say: "hi", steps }, "gemini");
  assert.equal(a.steps.length, 6);
  assert.ok(a.steps.every((s) => s.marks.length === 3));
});

test("answers: empty caution and need_view become null; text is trimmed and capped", () => {
  const a = normAnswer({ say: "  Hello   there ", caution: "", need_view: "  ", steps: [{ text: "", marks: [] }, { text: "Do it", marks: [] }] });
  assert.equal(a.say, "Hello there");
  assert.equal(a.caution, null);
  assert.equal(a.need_view, null);
  assert.equal(a.steps.length, 1);
  const long = normAnswer({ say: "word ".repeat(400) });
  assert.ok(long.say.length <= LIMITS.say);
  assert.ok(long.say.endsWith("…"));
  assert.deepEqual(normAnswer(null), { say: "", caution: null, need_view: null, steps: [] });
});

test("live steps", () => {
  const s = normLiveSteps([{ text: "Plug it in", done_when: "the plug is in", common_mistakes: ["in the USB-C port", "", 3, "half in", "a", "b"], action: "plug" }, "Press Input", { text: "" }, null]);
  assert.deepEqual(s, [
    { text: "Plug it in", done_when: "the plug is in", common_mistakes: ["in the USB-C port", "half in", "a", "b"], action: "plug" },
    { text: "Press Input", done_when: "", common_mistakes: [], action: "" },
  ]);
  // an action is one the phone can draw (or near enough), else none
  const a = normLiveSteps([{ text: "a", action: "Rotate CW" }, { text: "b", action: "insert" }, { text: "c", action: "dance" }, { text: "d", action: "none" }]);
  assert.deepEqual(a.map((x) => x.action), ["rotate_cw", "plug", "", ""]);
  assert.equal(normLiveSteps(Array.from({ length: 20 }, (_, i) => `s${i}`)).length, LIMITS.liveSteps);
  assert.deepEqual(normLiveSteps("nope"), []);
});

test("cleanText cuts at a word", () => {
  assert.equal(cleanText("one two three four", 12), "one two…");
});

test("JSON from a model, fenced or with words round it", () => {
  assert.deepEqual(parseLooseJson('{"a":1}'), { a: 1 });
  assert.deepEqual(parseLooseJson('Sure!\n```json\n{"a": 2}\n```'), { a: 2 });
  assert.deepEqual(parseLooseJson('Here you go: {"a": {"b": 3}} hope it helps'), { a: { b: 3 } });
  assert.equal(parseLooseJson("no json here"), null);
  assert.equal(parseLooseJson(undefined), null);
});

test("notes and sketches: a few words by a point; shapes with their points, anchored at the first", async () => {
  const { normNote, normSketch } = await import("../../public/lib/norm.js");
  assert.deepEqual(normNote({ at: [500, 250], text: "  HDMI   1 " }, "gemini"), { kind: "note", x: 0.25, y: 0.5, text: "HDMI 1" });
  assert.equal(normNote({ at: [500, 250], text: "" }, "gemini"), null);
  assert.equal(normNote({ text: "hi" }, "gemini"), null);
  assert.deepEqual(normNote({ at: [100, 50], text: "x" }, "pixels", { width: 200, height: 100 }), { kind: "note", x: 0.5, y: 0.5, text: "x" });
  const s = normSketch([{ kind: "arrow", points: [[100, 100], [200, 300]] }, { kind: "tick", points: [[50, 50]] }, { kind: "arrow", points: [[1, 1]] }, { kind: "spiral", points: [[1, 1], [2, 2]] }], "gemini");
  assert.equal(s.kind, "sketch");
  assert.deepEqual([s.x, s.y], [0.1, 0.1]);
  assert.deepEqual(s.shapes.map((x) => x.kind), ["arrow", "tick"]); // (an arrow needs two points; no spirals)
  assert.equal(normSketch([], "gemini"), null);
});
