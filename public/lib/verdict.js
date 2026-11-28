// Checking the user's work: what a step check says (done / wrong / not_yet / cant_see), and what showme does about it.
// Pure, so it's tested on its own (test/unit/verdict.test.js) and run the same way by the app and the check eval.
//
// The rules:
// - "done" moves on only with high confidence, or after two "done" checks in a row on different frames, and never
//   while the target was covered or off screen in the frame that was checked.
// - "wrong" (a confident one, or two in a row) says what's off, turns the card orange and points again.
// - "not_yet" keeps watching quietly; after ~20 s with nothing changing, one hint.
// - "cant_see" asks to be shown the target (not more often than every 8 s).

export const STATUSES = ["done", "wrong", "not_yet", "cant_see"];
export const RULES = {
  sureDone: 0.85, // one "done" this sure is enough
  doneFloor: 0.5, // a "done" less sure than this doesn't count towards two in a row
  sureWrong: 0.7, // one "wrong" this sure is enough; less sure needs two in a row
  hintAfterMs: 20000,
  askToSeeEveryMs: 8000,
  sameWrongEveryMs: 6000,
};

/** How careful the checks are (Settings → Checking): "careful" wants to be surer before it moves on or says
 *  something's wrong; "quick" moves on sooner. The rule "never while the target is covered" holds for all. */
export const SENSITIVITY = {
  careful: { sureDone: 0.93, doneFloor: 0.65, sureWrong: 0.85 },
  normal: {},
  quick: { sureDone: 0.75, doneFloor: 0.45, sureWrong: 0.6 },
};
export const rulesFor = (sensitivity = "normal") => ({ ...RULES, ...(SENSITIVITY[sensitivity] || {}) });

/** A check's answer, cleaned: { status, what_is_off, confidence } */
export function cleanVerdict(v) {
  const status = STATUSES.includes(v?.status) ? v.status : "not_yet";
  const c = Number(v?.confidence);
  const confidence = Number.isFinite(c) ? Math.min(1, Math.max(0, c > 1 ? c / 100 : c)) : 0.5;
  const what = typeof v?.what_is_off === "string" ? v.what_is_off.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  return { status, what_is_off: what, confidence };
}

/** Fresh judging state for a step */
export function newJudge(now = 0) {
  return { streak: { status: null, n: 0, frame: null }, since: now, lastChange: now, hinted: false, lastAsk: -Infinity, lastWrong: { text: "", at: -Infinity }, fixes: 0, wrongShown: false };
}

/**
 * Decide what to do about one check. `ctx`: { now, frame (the checked frame's id), hidden (the tracker says the
 * target was covered or off screen in that frame), rules (rulesFor(sensitivity); RULES if not given) }. Returns { action, ... } and updates `j`:
 *   advance            the step is done
 *   wrong {text}       say what's off, card orange, point again
 *   hint               nothing's changed for a while: one hint
 *   show_me {text}     ask to be shown the target
 *   wait               keep watching
 */
export function judge(j, verdict, ctx) {
  const v = cleanVerdict(verdict);
  const now = ctx.now;
  const R = ctx.rules || RULES;
  // a hidden target can't be judged done, whatever the model thought it saw
  const status = ctx.hidden && v.status === "done" ? "cant_see_hidden" : v.status;
  const sameFrame = ctx.frame != null && j.streak.frame === ctx.frame;
  if (!sameFrame) {
    if (j.streak.status === status) j.streak.n++;
    else j.streak = { status, n: 1, frame: null };
    j.streak.frame = ctx.frame ?? null;
  }
  if (status !== "not_yet" && status !== j.lastStatus) j.lastChange = now;
  j.lastStatus = status;

  if (status === "done") {
    if (v.confidence >= R.sureDone || (j.streak.n >= 2 && v.confidence >= R.doneFloor)) return { action: "advance", confidence: v.confidence };
    return { action: "wait", why: "done once, not sure yet" };
  }
  if (status === "cant_see_hidden") return { action: "wait", why: "the target is covered or off screen" };
  if (status === "wrong") {
    if (!(v.confidence >= R.sureWrong || j.streak.n >= 2)) return { action: "wait", why: "wrong once, not sure yet" };
    const text = v.what_is_off || "That's not quite it.";
    // (the same mistake isn't said again straight away)
    if (text === j.lastWrong.text && now - j.lastWrong.at < R.sameWrongEveryMs) return { action: "wait", why: "already said" };
    j.lastWrong = { text, at: now };
    if (!j.wrongShown) j.fixes++;
    j.wrongShown = true;
    return { action: "wrong", text };
  }
  if (status === "cant_see") {
    if (now - j.lastAsk < R.askToSeeEveryMs) return { action: "wait", why: "asked recently" };
    j.lastAsk = now;
    return { action: "show_me", text: v.what_is_off };
  }
  // not_yet
  if (!j.hinted && now - Math.max(j.since, j.lastChange) >= R.hintAfterMs) {
    j.hinted = true;
    return { action: "hint" };
  }
  return { action: "wait", why: "not yet" };
}

/** The one-line recap at the end: "3 steps, 1 fix" */
export function recap(steps, fixes) {
  const s = `${steps} step${steps === 1 ? "" : "s"}`;
  return fixes ? `${s}, ${fixes} fix${fixes === 1 ? "" : "es"}` : `${s}, no fixes`;
}
