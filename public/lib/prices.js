// What things cost, in US dollars: the one place to change prices (used by the phone's cost estimate, the server's
// daily spending cap and the evals). Claude's are Anthropic's list prices per million tokens (Nov 2026). Gemini's and
// ElevenLabs' depend on your plan: check them and set them here. A null price isn't counted (the estimate says so).

export const PRICES = {
  claude: {
    // per million tokens: input, output, cache read, cache write (5-minute)
    "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
    "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
    "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  },
  gemini: {
    // per million tokens; set from https://ai.google.dev/pricing for the models you use
    "gemini-3.7-flash": { input: null, output: null },
  },
  geminiLive: {
    perMinute: null, // a Gemini Live session's audio and video, per minute, roughly: set it from Google's pricing
  },
  elevenlabs: {
    ttsPer1kChars: 0.05, // flash text-to-speech, roughly (it depends on your plan)
    sttPerHour: 0.4, // speech-to-text (batch and realtime), roughly
  },
};

/** An image's input tokens for Claude: about width × height / 750 */
export const imageTokens = (w, h) => Math.ceil((w * h) / 750);

/** A Claude call's cost from its usage ({input_tokens, output_tokens, cache_read_input_tokens,
 *  cache_creation_input_tokens, speed}); null when the model has no price here. Fast mode (speed "fast": the artist's)
 *  is twice the price. */
export function claudeCost(model, usage = {}) {
  const p = PRICES.claude[model] || PRICES.claude[Object.keys(PRICES.claude).find((k) => model?.startsWith(k))];
  if (!p) return null;
  const m = usage.speed === "fast" ? 5e5 : 1e6;
  return ((usage.input_tokens || 0) * p.input + (usage.output_tokens || 0) * p.output +
    (usage.cache_read_input_tokens || 0) * p.cacheRead + (usage.cache_creation_input_tokens || 0) * p.cacheWrite) / m;
}

/** A Gemini call's cost from its usageMetadata-style usage ({input_tokens, output_tokens}); null when unpriced */
export function geminiCost(model, usage = {}) {
  const p = PRICES.gemini[model];
  if (!p || p.input == null || p.output == null) return null;
  return ((usage.input_tokens || 0) * p.input + (usage.output_tokens || 0) * p.output) / 1e6;
}

/** Any call's cost: {provider: "claude" | "gemini", model, usage} → dollars, or null */
export function callCost({ provider, model, usage }) {
  if (!usage) return null;
  return provider === "gemini" ? geminiCost(model, usage) : claudeCost(model, usage);
}

/** ElevenLabs: characters spoken and seconds heard → dollars */
export function voiceCost({ ttsChars = 0, sttSeconds = 0 } = {}) {
  const e = PRICES.elevenlabs;
  return (ttsChars / 1000) * (e.ttsPer1kChars || 0) + (sttSeconds / 3600) * (e.sttPerHour || 0);
}
