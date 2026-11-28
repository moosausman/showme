import assert from "node:assert/strict";
import { test } from "node:test";
import { pick, readLabel, summarize } from "../eval-pointing.mjs";

test("pointing eval: labels in either format; hit rates (and on small targets), latency, cost; the best pick", () => {
  assert.deepEqual(readLabel({ file: "a.jpg", question: "q", target: { box: [0.4, 0.4, 0.45, 0.44] } }), { file: "a.jpg", question: "q", label: "the target", box: [0.4, 0.4, 0.45, 0.44], small: true });
  assert.equal(readLabel({ file: "b.jpg", label: "tank", box: [0.1, 0.1, 0.6, 0.7] }).small, false);
  const rows = [
    { small: true, a: { hit: true, iou: 0.5, ms: 900, cost: 0.001 }, b: { hit: true, iou: 0.6, ms: 1500, cost: 0.002 } },
    { small: true, a: { hit: false, iou: 0, ms: 1000, cost: 0.001 }, b: { hit: true, iou: 0.7, ms: 1600, cost: 0.002 } },
    { small: false, a: { hit: true, iou: 0.8, ms: 800, cost: 0.001 }, b: { error: "not found" } },
  ];
  const s = { a: summarize(rows, "a"), b: summarize(rows, "b") };
  assert.equal(s.a.hitRate, 0.667);
  assert.equal(s.a.smallHitRate, 0.5);
  assert.equal(s.a.medianMs, 900);
  assert.equal(s.b.answered, 2);
  assert.equal(s.b.hitRate, 1);
  assert.equal(pick(s), "b");
  // within 3 points, the quicker wins
  assert.equal(pick({ a: { hitRate: 0.9, medianMs: 800 }, b: { hitRate: 0.92, medianMs: 1500 } }), "a");
});
