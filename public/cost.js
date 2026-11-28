// What a session costs, roughly: every model call's tokens (by model), what ElevenLabs said (characters) and heard
// (seconds), and Gemini Live's tokens, priced by public/lib/prices.js. Shown in the ?debug=1 overlay and kept with
// each task in history. (The server counts the same things for its daily cap: src/spend.js.)
import { callCost, voiceCost } from "./lib/prices.js";

export class Meter {
  constructor() {
    this.reset();
  }

  reset() {
    this.calls = {}; // model → { calls, input, output, cacheRead, cacheWrite, dollars, priced }
    this.ttsChars = 0;
    this.sttSeconds = 0;
    this.liveTokens = 0;
  }

  /** A model call: { provider, model, usage: {input_tokens, output_tokens, cache_read_input_tokens, …} } */
  call({ provider = "claude", model, usage }) {
    if (!usage || !model) return;
    const c = (this.calls[model] ||= { provider, calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, dollars: 0, priced: true });
    c.calls++;
    c.input += usage.input_tokens || 0;
    c.output += usage.output_tokens || 0;
    c.cacheRead += usage.cache_read_input_tokens || 0;
    c.cacheWrite += usage.cache_creation_input_tokens || 0;
    const d = callCost({ provider, model, usage });
    if (d == null) c.priced = false;
    else c.dollars += d;
  }

  tts(chars) {
    this.ttsChars += Math.max(0, chars || 0);
  }

  stt(seconds) {
    this.sttSeconds += Math.max(0, seconds || 0);
  }

  live(tokens) {
    this.liveTokens += Math.max(0, tokens || 0);
  }

  /** The total, in dollars (what has a price) */
  get dollars() {
    return Object.values(this.calls).reduce((s, c) => s + c.dollars, 0) + voiceCost({ ttsChars: this.ttsChars, sttSeconds: this.sttSeconds });
  }

  /** Whether some of it has no price set (Gemini's, until it's set in prices.js) */
  get partial() {
    return Object.values(this.calls).some((c) => !c.priced) || this.liveTokens > 0;
  }

  /** A copy to keep (with a task) */
  snapshot() {
    return { dollars: +this.dollars.toFixed(4), partial: this.partial, calls: Object.fromEntries(Object.entries(this.calls).map(([m, c]) => [m, { calls: c.calls, input: c.input, output: c.output }])), ttsChars: this.ttsChars, sttSeconds: Math.round(this.sttSeconds), liveTokens: this.liveTokens };
  }

  /** One line for the debug overlay */
  text() {
    const k = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
    const models = Object.entries(this.calls).map(([m, c]) => `${m.replace(/^claude-|-\d.*$/g, "")} ${c.calls}× ${k(c.input + c.cacheRead + c.cacheWrite)}/${k(c.output)}`);
    const voice = [this.ttsChars ? `said ${this.ttsChars} ch` : "", this.sttSeconds ? `heard ${Math.round(this.sttSeconds)} s` : "", this.liveTokens ? `live ${k(this.liveTokens)} tok` : ""].filter(Boolean);
    return `cost ~${formatDollars(this.dollars)}${this.partial ? "+" : ""}${models.length || voice.length ? ` · ${[...models, ...voice].join(" · ")}` : ""}`;
  }
}

export const formatDollars = (d) => (d < 0.01 ? `$${d.toFixed(4)}` : `$${d.toFixed(2)}`);
