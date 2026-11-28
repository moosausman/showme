// Snapshot answers: one photo and a question in, one cleaned answer out (public/lib/norm.js). Gemini answers in its
// own 0–1000 [y, x] convention; Claude in pixels of the photo. Both are normalised to the same shape.
import Anthropic from "@anthropic-ai/sdk";
import { normAnswer, normLiveSteps, normMarks, parseLooseJson } from "../public/lib/norm.js";
import { cleanVerdict } from "../public/lib/verdict.js";
import { CLAUDE_CHECK_SCHEMA, CLAUDE_LIVE_SYSTEM, CLAUDE_SCHEMA, CLAUDE_TURN_SCHEMA, checkPrompt, GEMINI_SCHEMA, snapshotPrompt, turnPrompt } from "./prompts.js";

export class ProviderError extends Error {
  constructor(provider, message, status = 502) {
    super(message);
    this.provider = provider;
    this.status = status;
  }
}

/** Ask Gemini about a photo */
export async function gemini(env, req, fetchImpl = fetch) {
  if (!env.GEMINI_API_KEY) throw new ProviderError("gemini", "GEMINI_API_KEY is not set", 503);
  const model = env.GEMINI_MODEL || "gemini-3.7-flash";
  const prompt = snapshotPrompt({ conv: "gemini", ...req });
  const body = {
    contents: [
      {
        role: "user",
        parts: [{ inlineData: { mimeType: "image/jpeg", data: req.image } }, { text: prompt }],
      },
    ],
    generationConfig: { responseMimeType: "application/json", responseSchema: GEMINI_SCHEMA, temperature: 0.2 },
  };
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new ProviderError("gemini", `Gemini answered ${res.status}: ${detail}`, res.status === 429 ? 429 : 502);
  }
  const data = await res.json();
  const parts = data?.candidates?.[0]?.content?.parts ?? [];
  const text = parts.filter((p) => typeof p.text === "string" && !p.thought).map((p) => p.text).join("");
  const raw = parseLooseJson(text);
  if (!raw) throw new ProviderError("gemini", "Gemini's answer wasn't JSON");
  return normAnswer(raw, "gemini");
}

/** Ask Claude about a photo (structured output; parsed tolerantly all the same, and retried once) */
export async function claude(env, req, clientImpl = null) {
  if (!env.ANTHROPIC_API_KEY && !clientImpl) throw new ProviderError("claude", "ANTHROPIC_API_KEY is not set", 503);
  const client = clientImpl ?? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 25000 });
  const model = req.model || env.CLAUDE_MODEL || "claude-sonnet-5-5";
  const prompt = snapshotPrompt({ conv: "pixels", ...req });
  const params = {
    model,
    max_tokens: 4000,
    output_config: { effort: req.effort || env.CLAUDE_EFFORT || "low", format: { type: "json_schema", schema: CLAUDE_SCHEMA } },
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: req.image } },
          { type: "text", text: prompt },
        ],
      },
    ],
  };
  // A request a safety classifier declines is re-run on a fallback model in the same call, unless turned off.
  const fallbacks = (env.CLAUDE_FALLBACKS || "default") !== "off";
  const call = () =>
    fallbacks
      ? client.beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })
      : client.messages.create(params);

  let lastError = "no answer";
  for (let attempt = 0; attempt < 2; attempt++) {
    let msg;
    try {
      msg = await call();
    } catch (err) {
      if (err instanceof Anthropic.RateLimitError) throw new ProviderError("claude", "Claude is rate limited", 429);
      if (err instanceof Anthropic.AuthenticationError) throw new ProviderError("claude", "Claude rejected the API key", 503);
      if (err instanceof Anthropic.BadRequestError) throw new ProviderError("claude", `Claude rejected the request: ${err.message}`.slice(0, 300));
      if (err instanceof Anthropic.APIError) throw new ProviderError("claude", `Claude answered ${err.status}: ${err.message}`.slice(0, 300));
      throw new ProviderError("claude", `Claude unreachable: ${err?.message || err}`);
    }
    if (msg.stop_reason === "refusal") throw new ProviderError("claude", "Claude declined to answer");
    const text = (msg.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    const raw = parseLooseJson(text);
    if (raw) return normAnswer(raw, "pixels", { width: req.width, height: req.height });
    lastError = msg.stop_reason === "max_tokens" ? "Claude's answer was cut off" : "Claude's answer wasn't JSON";
  }
  throw new ProviderError("claude", lastError);
}

export const PROVIDERS = { gemini, claude };

// ------------------------------------------------------------------ Claude live

/** One structured Claude call with an image: the parsed JSON, retried once if it isn't JSON */
async function claudeJson(env, clientImpl, { model, system, image, text, schema, effort = "low", maxTokens = 4000 }) {
  if (!env.ANTHROPIC_API_KEY && !clientImpl) throw new ProviderError("claude", "ANTHROPIC_API_KEY is not set", 503);
  const client = clientImpl ?? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 25000 });
  const params = {
    model,
    max_tokens: maxTokens,
    ...(system ? { system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }] } : {}),
    output_config: { effort, format: { type: "json_schema", schema } },
    messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: image } }, { type: "text", text }] }],
  };
  const fallbacks = (env.CLAUDE_FALLBACKS || "default") !== "off";
  for (let attempt = 0; attempt < 2; attempt++) {
    let msg;
    try {
      msg = fallbacks
        ? await client.beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })
        : await client.messages.create(params);
    } catch (err) {
      if (err instanceof Anthropic.RateLimitError) throw new ProviderError("claude", "Claude is rate limited", 429);
      if (err instanceof Anthropic.AuthenticationError) throw new ProviderError("claude", "Claude rejected the API key", 503);
      if (err instanceof Anthropic.APIError) throw new ProviderError("claude", `Claude answered ${err.status}: ${err.message}`.slice(0, 300));
      throw new ProviderError("claude", `Claude unreachable: ${err?.message || err}`);
    }
    if (msg.stop_reason === "refusal") throw new ProviderError("claude", "Claude declined to answer");
    const raw = parseLooseJson((msg.content || []).filter((b) => b.type === "text").map((b) => b.text).join(""));
    if (raw) return raw;
  }
  throw new ProviderError("claude", "Claude's answer wasn't JSON");
}

/** A live turn: what the user said and the newest frame → what to say, and what to do on screen, as the same tool
 *  calls Gemini Live makes (so the phone handles both the same way; marks in Gemini's 0–1000 [y, x]) */
export async function claudeTurn(env, req, clientImpl = null) {
  const raw = await claudeJson(env, clientImpl, {
    model: req.model || env.CLAUDE_MODEL || "claude-sonnet-5-5",
    system: CLAUDE_LIVE_SYSTEM,
    image: req.image,
    text: turnPrompt(req),
    schema: CLAUDE_TURN_SCHEMA,
    effort: req.effort || env.CLAUDE_EFFORT || "low",
  });
  const actions = [];
  const caution = typeof raw.caution === "string" ? raw.caution.trim() : "";
  if (caution) actions.push({ name: "caution", args: { text: caution } });
  const steps = normLiveSteps(raw.steps);
  if (steps.length) actions.push({ name: "set_steps", args: { steps } });
  const done = Math.round(Number(raw.step_done));
  if (done > 0) actions.push({ name: "step_done", args: { step: done } });
  const need = typeof raw.need_view === "string" ? raw.need_view.trim() : "";
  if (need) actions.push({ name: "need_view", args: { instruction: need } });
  if (raw.clear_marks === true) actions.push({ name: "clear_marks", args: {} });
  const marks = normMarks(raw.point?.marks, "pixels", { width: req.width, height: req.height });
  if (marks.length) {
    const g = (v) => Math.round(v * 1000);
    actions.push({
      name: "point_at",
      args: {
        step: Math.max(0, Math.round(Number(raw.point.step)) || 0),
        marks: marks.map((m) => (m.kind === "arrow"
          ? { kind: m.kind, label: m.label, point: [g(m.y), g(m.x)] }
          : { kind: m.kind, label: m.label, box: [g(m.y - m.h / 2), g(m.x - m.w / 2), g(m.y + m.h / 2), g(m.x + m.w / 2)] })),
      },
    });
  }
  return { say: typeof raw.say === "string" ? raw.say.trim().slice(0, 600) : "", actions };
}

/** How does the open step look in this frame? { status: done | wrong | not_yet | cant_see, what_is_off, confidence } */
export async function claudeCheck(env, req, clientImpl = null) {
  const raw = await claudeJson(env, clientImpl, {
    // (the quick "is it done?" check: a model set for it on the server, else the chosen one; always low effort)
    model: env.CLAUDE_CHECK_MODEL || req.model || env.CLAUDE_MODEL || "claude-sonnet-5-5",
    image: req.image,
    text: checkPrompt(req.step),
    schema: CLAUDE_CHECK_SCHEMA,
    effort: "low",
    maxTokens: 2000,
  });
  return cleanVerdict(raw);
}
