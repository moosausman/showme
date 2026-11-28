import assert from "node:assert/strict";
import { test } from "node:test";
import { cropAround, fromCrop, hits, iou, isSmall, markFrom } from "../../public/lib/pointing.js";
import { claudeCost, imageTokens, voiceCost } from "../../public/lib/prices.js";

test("small targets (ports, buttons) get a second look; big things don't", () => {
  assert.equal(isSmall({ kind: "arrow", box: [0.4, 0.4, 0.45, 0.43] }, 16 / 9), true);
  assert.equal(isSmall({ kind: "circle", box: [0.1, 0.1, 0.6, 0.5] }, 16 / 9), false);
  assert.equal(isSmall({ kind: "arrow", w: 0, h: 0 }), true); // (a bare point on an arrow)
  assert.equal(isSmall({ kind: "circle", w: 0, h: 0 }), false);
});

test("the close-up: a quarter of the frame round the point (or 3× the box), inside the frame", () => {
  const c = cropAround(0.5, 0.5, null, 1280, 720);
  assert.deepEqual(c, { x0: 480, y0: 200, side: 320 });
  const edge = cropAround(0.99, 0.01, null, 1280, 720);
  assert.deepEqual(edge, { x0: 960, y0: 0, side: 320 });
  const big = cropAround(0.5, 0.5, [0.4, 0.4, 0.6, 0.6], 1280, 720);
  assert.equal(big.side, 720); // (3 × 256 px, kept inside the frame)
});

test("a close-up's answer maps back to the frame", () => {
  const crop = { x0: 480, y0: 200, side: 320 };
  const r = fromCrop({ point: [0.5, 0.25], box: [0.25, 0, 0.75, 0.5], found: true }, crop, 1280, 720);
  assert.deepEqual(r.point, [(480 + 160) / 1280, (200 + 80) / 720]);
  assert.deepEqual(r.box, [(480 + 80) / 1280, 200 / 720, (480 + 240) / 1280, (200 + 160) / 720]);
});

test("a pointing result becomes a mark: an arrow on the point, a circle round the box", () => {
  const res = { point: [0.42, 0.3], box: [0.4, 0.28, 0.46, 0.32] };
  const a = markFrom(res, { kind: "arrow", label: "HDMI" });
  assert.deepEqual([a.x, a.y, a.label], [0.42, 0.3, "HDMI"]);
  const c = markFrom(res, { kind: "circle" });
  assert.deepEqual([c.x, c.y], [0.43, 0.3]);
  assert.equal(markFrom({ point: null, box: null }), null);
});

test("hits and overlap", () => {
  assert.equal(hits([0.5, 0.5], [0.4, 0.4, 0.6, 0.6]), true);
  assert.equal(hits([0.615, 0.5], [0.4, 0.4, 0.6, 0.6]), true); // (within the margin)
  assert.equal(hits([0.7, 0.5], [0.4, 0.4, 0.6, 0.6]), false);
  assert.equal(iou([0, 0, 1, 1], [0, 0, 1, 1]), 1);
  assert.equal(iou([0, 0, 0.5, 1], [0.5, 0, 1, 1]), 0);
});

test("prices: Claude calls from their usage, images by size, the voice by characters and seconds", () => {
  assert.equal(claudeCost("claude-haiku-5-5", { input_tokens: 1e6, output_tokens: 1e6 }), 0.6);
  assert.equal(claudeCost("claude-sonnet-5-5", { input_tokens: 1000, cache_read_input_tokens: 10000 }), 0.002 + 0.001);
  assert.equal(claudeCost("claude-unknown", { input_tokens: 5 }), null);
  assert.equal(imageTokens(768, 432), 443);
  assert.equal(voiceCost({ ttsChars: 2000, sttSeconds: 3600 }), 0.1 + 0.4);
});
