// Snapshot answers: one photo and a question in, one cleaned answer out (public/lib/norm.js). Gemini answers in its
// own 0–1000 [y, x] convention; Claude in pixels of the photo. Both are normalised to the same shape.
import Anthropic from "@anthropic-ai/sdk";
import { normAnswer, parseLooseJson } from "../public/lib/norm.js";
import { CLAUDE_SCHEMA, GEMINI_SCHEMA, snapshotPrompt } from "./prompts.js";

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
  const model = env.CLAUDE_MODEL || "claude-sonnet-5-5";
  const prompt = snapshotPrompt({ conv: "pixels", ...req });
  const params = {
    model,
    max_tokens: 4000,
    output_config: { effort: env.CLAUDE_EFFORT || "low", format: { type: "json_schema", schema: CLAUDE_SCHEMA } },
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
