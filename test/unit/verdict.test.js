import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanVerdict, judge, newJudge, recap, RULES } from "../../public/lib/verdict.js";

const at = (j, v, now, frame, hidden = false) => judge(j, v, { now, frame, hidden });

test("a sure 'done' moves on at once; an unsure one needs a second 'done' on another frame", () => {
  assert.equal(at(newJudge(), { status: "done", confidence: 0.95 }, 1000, 1).action, "advance");
  const j = newJudge();
  assert.equal(at(j, { status: "done", confidence: 0.6 }, 1000, 1).action, "wait");
  // the same frame again doesn't count twice
  assert.equal(at(j, { status: "done", confidence: 0.6 }, 1100, 1).action, "wait");
  assert.equal(at(j, { status: "done", confidence: 0.6 }, 2500, 2).action, "advance");
  // something else in between breaks the streak
  const k = newJudge();
  at(k, { status: "done", confidence: 0.6 }, 1000, 1);
  at(k, { status: "not_yet", confidence: 0.8 }, 2000, 2);
  assert.equal(at(k, { status: "done", confidence: 0.6 }, 3000, 3).action, "wait");
  // a very unsure "done" never counts
  const m = newJudge();
  at(m, { status: "done", confidence: 0.3 }, 1000, 1);
  assert.equal(at(m, { status: "done", confidence: 0.3 }, 2000, 2).action, "wait");
});

test("never moves on while the target is covered or off screen", () => {
  const j = newJudge();
  assert.equal(at(j, { status: "done", confidence: 0.99 }, 1000, 1, true).action, "wait");
  assert.equal(at(j, { status: "done", confidence: 0.99 }, 2000, 2, true).action, "wait");
  assert.equal(at(j, { status: "done", confidence: 0.99 }, 3000, 3, false).action, "advance");
});

test("'wrong': said when sure (or twice), not repeated straight away, counted once as a fix", () => {
  const j = newJudge();
  assert.equal(at(j, { status: "wrong", confidence: 0.5, what_is_off: "That's USB-C." }, 1000, 1).action, "wait");
  const w = at(j, { status: "wrong", confidence: 0.5, what_is_off: "That's USB-C." }, 2000, 2);
  assert.deepEqual(w, { action: "wrong", text: "That's USB-C." });
  assert.equal(at(j, { status: "wrong", confidence: 0.9, what_is_off: "That's USB-C." }, 3000, 3).action, "wait");
  assert.equal(at(j, { status: "wrong", confidence: 0.9, what_is_off: "That's USB-C." }, 3000 + RULES.sameWrongEveryMs + 1, 4).action, "wrong");
  assert.equal(j.fixes, 1);
  assert.equal(at(newJudge(), { status: "wrong", confidence: 0.8 }, 1, 1).text, "That's not quite it.");
});

test("'not_yet' waits quietly, then one hint after ~20 s without change", () => {
  const j = newJudge(0);
  for (let t = 2500, f = 1; t < RULES.hintAfterMs; t += 2500, f++) assert.equal(at(j, { status: "not_yet", confidence: 0.9 }, t, f).action, "wait");
  assert.equal(at(j, { status: "not_yet", confidence: 0.9 }, RULES.hintAfterMs + 100, 99).action, "hint");
  assert.equal(at(j, { status: "not_yet", confidence: 0.9 }, RULES.hintAfterMs * 3, 100).action, "wait"); // only one
});

test("'cant_see' asks to be shown, not more than every 8 s", () => {
  const j = newJudge();
  assert.deepEqual(at(j, { status: "cant_see", confidence: 0.9, what_is_off: "Show me the ports." }, 1000, 1), { action: "show_me", text: "Show me the ports." });
  assert.equal(at(j, { status: "cant_see", confidence: 0.9 }, 3000, 2).action, "wait");
  assert.equal(at(j, { status: "cant_see", confidence: 0.9 }, 1000 + RULES.askToSeeEveryMs + 1, 3).action, "show_me");
});

test("answers are cleaned; the recap reads naturally", () => {
  assert.deepEqual(cleanVerdict({ status: "maybe", confidence: "x" }), { status: "not_yet", what_is_off: "", confidence: 0.5 });
  assert.equal(cleanVerdict({ status: "done", confidence: 90 }).confidence, 0.9);
  assert.equal(recap(3, 1), "3 steps, 1 fix");
  assert.equal(recap(1, 0), "1 step, no fixes");
  assert.equal(recap(4, 2), "4 steps, 2 fixes");
});
