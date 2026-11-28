import assert from "node:assert/strict";
import { test } from "node:test";
import { scoreClip, scorePhoto, summarize } from "../eval-checks.mjs";

test("a photo: correct, a false done, and a false done sure enough to move on", () => {
  assert.deepEqual(scorePhoto("done", { status: "done", confidence: 0.9 }), { correct: true, falseDone: false, falseAdvance: false });
  assert.deepEqual(scorePhoto("not_yet", { status: "done", confidence: 0.6 }), { correct: false, falseDone: true, falseAdvance: false });
  assert.deepEqual(scorePhoto("wrong", { status: "done", confidence: 0.95 }), { correct: false, falseDone: true, falseAdvance: true });
  assert.equal(scorePhoto("cant_see", { status: "cant_see", confidence: 0.4 }).correct, true);
});

test("a clip: the phone's rules decide, and an early done is caught", () => {
  const v = (status, at, confidence = 0.9) => ({ status, at, confidence });
  // done at 3 s, recognised at 3.5 s
  const ok = scoreClip({ expect: "done", changes_at: 3 }, [v("not_yet", 0), v("not_yet", 1), v("not_yet", 2), v("done", 3, 0.6), v("done", 3.5, 0.7)]);
  assert.equal(ok.correct, true);
  assert.equal(ok.falseDone, false);
  assert.equal(ok.timeToVerdict, 0.5);
  // a sure "done" before it was done
  const early = scoreClip({ expect: "done", changes_at: 3 }, [v("not_yet", 0), v("done", 1, 0.95)]);
  assert.equal(early.falseDone, true);
  assert.equal(early.correct, false);
  // a mistake made at 2 s, caught at 2.5 s
  const wrong = scoreClip({ expect: "wrong", changes_at: 2 }, [v("not_yet", 0), v("not_yet", 1), v("wrong", 2, 0.6), v("wrong", 2.5, 0.6)]);
  assert.equal(wrong.correct, true);
  assert.equal(wrong.timeToVerdict, 0.5);
  // nothing should happen, and nothing does
  assert.equal(scoreClip({ expect: "not_yet" }, [v("not_yet", 0), v("done", 1, 0.6), v("not_yet", 2)]).correct, true);
});

test("the summary and the gate: 90% correct and no false done", () => {
  const rows = [
    ...Array.from({ length: 9 }, () => ({ expect: "done", got: ["done"], correct: true, falseDone: false, ms: [800] })),
    { expect: "wrong", got: ["not_yet"], correct: false, falseDone: false, ms: [900] },
  ];
  const s = summarize(rows);
  assert.equal(s.accuracy, 0.9);
  assert.equal(s.gate, true);
  assert.equal(s.medianCheckMs, 800);
  assert.equal(s.p90CheckMs, 900);
  assert.deepEqual(s.byState.wrong, { n: 1, correct: 0, got: { not_yet: 1 } });
  assert.equal(summarize([...rows, { expect: "not_yet", got: ["done"], correct: false, falseDone: true }]).gate, false);
  assert.equal(summarize([]).gate, false);
});
