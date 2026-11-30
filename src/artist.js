// The artist: a drawing asked for on the camera view ("draw a dragon on the wall") is drawn as a finished
// illustration by a strong model in a call of its own (the live model only says what and where), told how by
// ART_SYSTEM (src/prompts.js). It writes an SVG, streamed; the SVG is read as it comes (public/lib/svgart.js) and each
// element goes to the phone the moment it's whole, so the pen draws it while it's still being written.
//
// Events written (newline-delimited JSON, by the Worker's /api/draw):
//   {t:"view", x, y, w, h}   the SVG's viewBox
//   {t:"el", tag, d, m?, fill, fo, stroke, sw, so, rule?, cap?}   one shape (see SvgStream)
//   {t:"end", provider, model, usage, n, stop}   {t:"error", status, message} (the Worker's)
//
// Claude (Opus 5.5 by default: CLAUDE_DRAW_MODEL / CLAUDE_DRAW_EFFORT) in fast mode where the model has it (2.5 times
// the tokens a second, so the drawing comes as quick as the pen can draw it; CLAUDE_DRAW_SPEED=standard turns it off),
// falling back to the usual speed when fast mode isn't open to the account; Gemini when there's no Claude key
// (GEMINI_DRAW_MODEL), or when DRAW_PROVIDER says so.
import { ART_LIMITS, SvgStream } from "../public/lib/svgart.js";
import { modelFor, thinkingOff } from "./models.js";
import { ART_SYSTEM, artUserText } from "./prompts.js";
import { claudeClient, claudeContent, claudeError, claudeSend, ProviderError } from "./providers.js";

const MAX_TOKENS = 16000;
const QUIET_MS = 60000; // a stream that's said nothing for this long is given up on
const FAST_MODELS = /^claude-(opus-5-5|fable-5-2|mythos-5-2)/;

/** Who draws: the one asked for (by the request or DRAW_PROVIDER) if there's a key for it, else Claude, else Gemini */
export function drawProvider(env, asked = "") {
  const want = asked || env.DRAW_PROVIDER || "auto";
  if (want === "claude") return env.ANTHROPIC_API_KEY ? "claude" : null;
  if (want === "gemini") return env.GEMINI_API_KEY ? "gemini" : null;
  return env.ANTHROPIC_API_KEY ? "claude" : env.GEMINI_API_KEY ? "gemini" : null;
}

/** The SVG reader for one drawing, writing each element as it's whole; `stop()` is called if it runs over its limits */
function reader(write, stop) {
  return new SvgStream({
    limits: ART_LIMITS,
    onView: (v) => write({ t: "view", ...v }),
    onElement: (el) => write({ t: "el", ...el }),
    onFull: stop,
  });
}

/** Draw with Claude: req {subject, w, h, px, color, image?, model?, effort?} → events to `write` (see the top) */
export async function claudeDraw(env, req, { write }, clientImpl = null) {
  const { model, effort } = modelFor("draw", env, req);
  const client = claudeClient(env, clientImpl);
  // (it draws straight away: no extended thinking where the model lets it be turned off, and low effort where it
  // doesn't (Opus 5.5 always thinks, a little, at low effort), unless "deep" asked for more)
  const thinking = effort === "low" ? thinkingOff(model) : null;
  const params = {
    model,
    max_tokens: MAX_TOKENS,
    system: [{ type: "text", text: ART_SYSTEM, cache_control: { type: "ephemeral" } }],
    ...(thinking ? { thinking } : {}),
    output_config: { effort },
    messages: [{ role: "user", content: claudeContent(req.image ? [req.image] : [], artUserText({ ...req, photo: !!req.image })) }],
    stream: true,
  };
  // the tries, in turn: fast mode where the model has it (it isn't open to every account, and has limits of its own),
  // then the usual speed; and for the biggest models (which an account can't always use: Fable needs its data kept
  // 30 days), Opus 5.5 after them
  const fastOn = (env.CLAUDE_DRAW_SPEED || "fast") === "fast";
  const tries = [];
  for (const m of /^claude-(fable|mythos)-/.test(model) ? [model, "claude-opus-5-5"] : [model]) {
    if (fastOn && FAST_MODELS.test(m)) tries.push({ model: m, speed: "fast" });
    tries.push({ model: m, speed: "standard" });
  }
  let stream, speed = tries[0].speed, drew = model, last = null;
  for (const t of tries) {
    try {
      stream = await claudeSend(env, client, { ...params, model: t.model, ...(t.speed === "fast" ? { speed: "fast" } : {}) });
      [speed, drew] = [t.speed, t.model];
      break;
    } catch (err) {
      last = err;
      if (err?.status === 401) break;
    }
  }
  if (!stream) throw claudeError(last);
  let full = false, quiet = null;
  const hush = () => {
    clearTimeout(quiet);
    quiet = setTimeout(() => stream.controller?.abort(), QUIET_MS);
  };
  const svg = reader(write, () => (full = true));
  const usage = {};
  let stop = "";
  hush();
  try {
    for await (const ev of stream) {
      hush();
      if (ev.type === "message_start") Object.assign(usage, ev.message?.usage || {});
      else if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") svg.feed(ev.delta.text);
      else if (ev.type === "message_delta") {
        Object.assign(usage, ev.usage || {});
        stop = ev.delta?.stop_reason || stop;
        if (stop === "refusal") throw new ProviderError("claude", "Claude declined to draw that");
      }
      // (as many elements as a drawing may have: the rest isn't paid for)
      if (full) {
        stop = "limit";
        break;
      }
    }
  } catch (err) {
    // (what was drawn before a stream broke off stays; a stream that never drew anything is an error)
    if (err instanceof ProviderError || !svg.count) throw claudeError(err);
    stop = "broken";
  } finally {
    clearTimeout(quiet);
  }
  svg.end();
  if (!svg.count) throw new ProviderError("claude", stop === "max_tokens" ? "The drawing ran out of room before anything was drawn" : "Claude's answer had nothing to draw in it");
  write({ t: "end", provider: "claude", model: drew, usage: { ...usage, speed: usage.speed || speed }, n: svg.count, stop });
}

/** Draw with Gemini (streamed, server-sent events): the same request and events */
export async function geminiDraw(env, req, { write, fetchImpl = fetch }) {
  if (!env.GEMINI_API_KEY) throw new ProviderError("gemini", "GEMINI_API_KEY is not set", 503);
  const model = env.GEMINI_DRAW_MODEL || env.GEMINI_MODEL || "gemini-3.7-flash";
  const parts = [...(req.image ? [{ inlineData: { mimeType: "image/jpeg", data: req.image } }] : []), { text: artUserText({ ...req, photo: !!req.image }) }];
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 180000);
  let res;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: ART_SYSTEM }] }, contents: [{ role: "user", parts }], generationConfig: { maxOutputTokens: MAX_TOKENS, temperature: 0.8 } }),
      signal: ctl.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    throw new ProviderError("gemini", `Gemini unreachable: ${err?.message || err}`);
  }
  if (!res.ok) {
    clearTimeout(timer);
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new ProviderError("gemini", `Gemini answered ${res.status}: ${detail}`, res.status === 429 ? 429 : 502);
  }
  let full = false;
  const svg = reader(write, () => (full = true));
  const usage = {};
  let stop = "";
  const dec = new TextDecoder();
  const body = res.body.getReader();
  let buf = "";
  const take = (line) => {
    if (!line.startsWith("data:")) return;
    let data;
    try {
      data = JSON.parse(line.slice(5).trim());
    } catch {
      return;
    }
    const cand = data?.candidates?.[0];
    for (const p of cand?.content?.parts || []) if (typeof p.text === "string" && !p.thought) svg.feed(p.text);
    if (cand?.finishReason) stop = String(cand.finishReason).toLowerCase();
    const u = data?.usageMetadata;
    if (u) Object.assign(usage, { input_tokens: u.promptTokenCount || 0, output_tokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) });
  };
  try {
    while (!full) {
      const { value, done } = await body.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        take(buf.slice(0, nl).trim());
        buf = buf.slice(nl + 1);
      }
    }
    if (buf.trim()) take(buf.trim());
  } catch (err) {
    if (!svg.count) throw new ProviderError("gemini", `Gemini's stream broke off: ${err?.message || err}`);
    stop = "broken";
  } finally {
    clearTimeout(timer);
    if (full) {
      stop = "limit";
      body.cancel().catch(() => {});
    }
  }
  svg.end();
  if (!svg.count) throw new ProviderError("gemini", "Gemini's answer had nothing to draw in it");
  write({ t: "end", provider: "gemini", model, usage, n: svg.count, stop });
}

/** Draw with whoever's drawing (drawProvider) */
export async function draw(env, req, opts, deps = {}) {
  const who = drawProvider(env, req.provider) || (deps.claudeDraw ? "claude" : deps.geminiDraw ? "gemini" : null);
  if (who === "claude") return (deps.claudeDraw || claudeDraw)(env, req, opts, deps.claude);
  if (who === "gemini") return (deps.geminiDraw || geminiDraw)(env, req, { ...opts, fetchImpl: opts.fetchImpl || deps.fetch });
  throw new ProviderError("artist", "No model API key is set on the server", 503);
}
