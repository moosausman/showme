// Which Claude model does which job, and how hard it thinks. Each job has its own default (set on the server, or
// these); the phone can pick another in Settings, and "deep" (Settings) or snapshot mode use the most capable one.
//
//   plan       a question → steps and the first marks, and everything you say      claude-sonnet-5-5, low effort
//   check      is the open step done / wrong / not yet / can't see? (every few s)   claude-haiku-5-5, no thinking
//   point      pointing again (after a mistake, or when the tracker lost a mark)   claude-haiku-5-5, low effort
//   snapshot   one photo, one careful answer                                       claude-opus-5-5, high effort
//   deep       planning, when "deep" is on in Settings                             claude-opus-5-5, high effort
//   draw       the artist: a drawing asked for, as a finished illustration          claude-opus-5-5, low effort, fast
//   build      the builder: a 3D model of a real thing, a part at a time            claude-opus-5-5, low effort, fast

export const JOB_DEFAULTS = {
  plan: { model: "claude-sonnet-5-5", effort: "low" },
  check: { model: "claude-haiku-5-5", effort: "low" },
  point: { model: "claude-haiku-5-5", effort: "low" },
  snapshot: { model: "claude-opus-5-5", effort: "high" },
  deep: { model: "claude-opus-5-5", effort: "high" },
  draw: { model: "claude-opus-5-5", effort: "low" },
  build: { model: "claude-opus-5-5", effort: "low" },
};

const ENV = {
  plan: ["CLAUDE_PLAN_MODEL", "CLAUDE_PLAN_EFFORT"],
  check: ["CLAUDE_CHECK_MODEL", null],
  point: ["CLAUDE_POINT_MODEL", null],
  snapshot: ["CLAUDE_SNAPSHOT_MODEL", "CLAUDE_SNAPSHOT_EFFORT"],
  deep: ["CLAUDE_DEEP_MODEL", null],
  draw: ["CLAUDE_DRAW_MODEL", "CLAUDE_DRAW_EFFORT"],
  build: ["CLAUDE_BUILD_MODEL", "CLAUDE_BUILD_EFFORT"],
};

/** The model and effort for a job: what the request asked for, else the server's setting for the job, else the
 *  default. (CLAUDE_MODEL / CLAUDE_EFFORT, the older single settings, still set the plan's.) */
export function modelFor(job, env = {}, asked = {}) {
  const d = JOB_DEFAULTS[job] || JOB_DEFAULTS.plan;
  const [mKey, eKey] = ENV[job] || ENV.plan;
  const envModel = env[mKey] || (job === "plan" ? env.CLAUDE_MODEL : "");
  const envEffort = (eKey && env[eKey]) || (job === "plan" ? env.CLAUDE_EFFORT : "");
  return { model: asked.model || envModel || d.model, effort: asked.effort || envEffort || d.effort };
}

/** How to ask a model for no extended thinking (for the quick check): each family takes a different setting, and
 *  some can't turn it off at all (then: nothing, and low effort keeps it short) */
export function thinkingOff(model) {
  if (/^claude-haiku/.test(model)) return { type: "disabled" };
  if (/^claude-sonnet-5-5/.test(model)) return { type: "between_tools" };
  if (/^claude-sonnet-5(\b|$|-\d{8})/.test(model) || /^claude-opus-4-[78]/.test(model)) return { type: "disabled" };
  return null; // Opus 5 / 5.5, Fable: always thinks; low effort instead
}
