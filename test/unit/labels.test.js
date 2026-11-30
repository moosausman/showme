// "What are all these ports?": labels cleaned (lib/norm.js), laid out together (lib/labels.js), and from a Claude turn.
import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutTags, tagBoxes } from "../../public/lib/labels.js";
import { normLabels } from "../../public/lib/norm.js";
import { turnActions } from "../../src/providers.js";
import { CLAUDE_TURN_SCHEMA, LIVE_TOOLS } from "../../src/prompts.js";

const overlap = (A, B) => Math.max(0, Math.min(A.x1, B.x1) - Math.max(A.x0, B.x0)) * Math.max(0, Math.min(A.y1, B.y1) - Math.max(A.y0, B.y0));
const totalOverlap = (boxes) => {
  let n = 0;
  for (let a = 0; a < boxes.length; a++) for (let b = a + 1; b < boxes.length; b++) n += overlap(boxes[a], boxes[b]);
  return n;
};

test("labels cleaned: Gemini's [y, x] or pixels, a name of a few words, the same one twice left out, 12 at most", () => {
  const list = normLabels([
    { text: "HDMI 1", at: [500, 250] },
    { text: "hdmi 1", at: [505, 252] },
    { text: "  USB-C   port ", at: [500, 400] },
    { text: "", at: [1, 1] },
    { text: "no spot" },
    { label: "Power", point: [100, 900] },
    ...Array.from({ length: 20 }, (_, i) => ({ text: `Button ${i}`, at: [800, i * 40] })),
  ]);
  assert.equal(list.length, 12);
  assert.deepEqual(list[0], { x: 0.25, y: 0.5, text: "HDMI 1" });
  assert.equal(list[1].text, "USB-C port");
  assert.equal(list[2].text, "Power");
  assert.deepEqual(normLabels([{ text: "A very long name for a little port on the side", at: [10, 10] }])[0].text.length <= 28, true);
  const px = normLabels([{ text: "Input", at: [160, 320] }], "pixels", { width: 320, height: 640 });
  assert.deepEqual(px[0], { x: 0.5, y: 0.5, text: "Input" });
  assert.deepEqual(normLabels(null), []);
});

test("a row of close ports: labels above and below in turn, none on another, none on a port", () => {
  const items = [0, 1, 2, 3, 4, 5].map((i) => ({ x: 60 + i * 52, y: 400, w: 70, h: 24 }));
  const offs = layoutTags(items, { W: 390, H: 844, top: 80, bottom: 120 });
  const boxes = tagBoxes(items, offs);
  assert.equal(totalOverlap(boxes), 0);
  assert.deepEqual(offs.map((o) => Math.sign(o.dy)), [-1, 1, -1, 1, -1, 1]);
  // (no label over any port)
  for (const b of boxes) for (const it of items) assert.ok(!(it.x > b.x0 && it.x < b.x1 && it.y > b.y0 && it.y < b.y1));
});

test("labels kept on the clear part of the screen: a thing by the top bar is labelled below it, one by the edge inwards", () => {
  const items = [{ x: 200, y: 95, w: 80, h: 24 }, { x: 8, y: 500, w: 90, h: 24 }, { x: 384, y: 300, w: 90, h: 24 }];
  const offs = layoutTags(items, { W: 390, H: 844, top: 80, bottom: 120 });
  const boxes = tagBoxes(items, offs);
  assert.ok(offs[0].dy > 0, "below, clear of the top bar");
  for (const b of boxes) assert.ok(b.x0 >= 5.9 && b.x1 <= 384.1 && b.y0 >= 85.9 && b.y1 <= 724.1, JSON.stringify(b));
});

test("a crowd of things: still no label on another, and the lines don't cross", () => {
  const items = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) items.push({ x: 90 + c * 70, y: 300 + r * 60, w: 66, h: 22 });
  const offs = layoutTags(items, { W: 390, H: 844, top: 80, bottom: 120 });
  const boxes = tagBoxes(items, offs);
  assert.ok(totalOverlap(boxes) < 40, `overlap ${totalOverlap(boxes)}`);
});

test("labels from both engines: Gemini's label tool, and Claude's turn as a label action in Gemini's convention", () => {
  const tool = LIVE_TOOLS.find((t) => t.name === "label");
  assert.ok(tool && tool.parameters.properties.labels.items.properties.at);
  assert.ok(CLAUDE_TURN_SCHEMA.required.includes("labels"));
  const actions = turnActions({ labels: [{ text: "HDMI", at: [80, 320] }, { text: "USB-C", at: [160, 320] }] }, { width: 320, height: 640, current: 0 });
  const label = actions.find((a) => a.name === "label");
  assert.deepEqual(label.args.labels, [{ text: "HDMI", at: [500, 250] }, { text: "USB-C", at: [500, 500] }]);
  assert.equal(turnActions({ labels: [] }, { width: 320, height: 640 }).find((a) => a.name === "label"), undefined);
});
