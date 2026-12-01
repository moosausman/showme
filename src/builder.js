// The builder: a 3D model of a real thing ("how does a jet engine work?", "show me inside a heart"), to show how it
// works or what's inside it, written by a model in a call of its own (the live model only says what and where): told
// how by BUILD_SYSTEM (src/prompts.js), it writes the model as JSON objects, one part a line; each is read the moment
// it's whole (public/lib/model3d.js PartStream, cleaned and bounded) and goes to the phone at once, which builds it
// while the rest is still being written.
//
// Events written (newline-delimited JSON, by the Worker's /api/build):
//   {t:"meta", title, view}   the model's name and the angle it's best seen from
//   {t:"part", id, name, shape, ...}   one part (see public/lib/model3d.js cleanPart)
//   {t:"end", provider, model, usage, n, stop}   {t:"error", status, message} (the Worker's)
//
// Claude (Opus 5.5 at low effort by default: CLAUDE_BUILD_MODEL / CLAUDE_BUILD_EFFORT) in fast mode where the model
// has it (CLAUDE_BUILD_SPEED=standard turns it off); Gemini when there's no Claude key (GEMINI_BUILD_MODEL), or when
// BUILD_PROVIDER says so.
import { PartStream } from "../public/lib/model3d.js";
import { modelFor, thinkingOff } from "./models.js";
import { BUILD_SYSTEM, buildUserText } from "./prompts.js";
import { claudeClient, claudeContent, claudeError, claudeStreamTries, ProviderError } from "./providers.js";

const MAX_TOKENS = 12000;
const QUIET_MS = 60000; // a stream that's said nothing for this long is given up on

/** Who builds: the one asked for (by the request or BUILD_PROVIDER) if there's a key for it, else Claude, else Gemini */
export function buildProvider(env, asked = "") {
  const want = asked || env.BUILD_PROVIDER || "auto";
  if (want === "claude") return env.ANTHROPIC_API_KEY ? "claude" : null;
  if (want === "gemini") return env.GEMINI_API_KEY ? "gemini" : null;
  return env.ANTHROPIC_API_KEY ? "claude" : env.GEMINI_API_KEY ? "gemini" : null;
}

/** The part reader for one model, writing the meta and each part as it's whole */
function reader(write) {
  return new PartStream({
    onMeta: (m) => write({ t: "meta", ...m }),
    onPart: (p) => write({ t: "part", ...p }),
  });
}

/** Build with Claude: req {subject, focus, image?, model?, effort?} → events to `write` (see the top) */
export async function claudeBuild(env, req, { write }, clientImpl = null) {
  const { model, effort } = modelFor("build", env, req);
  const client = claudeClient(env, clientImpl);
  // (it builds straight away: no extended thinking where the model lets it be turned off, and low effort where it
  // doesn't, unless "deep" asked for more)
  const thinking = effort === "low" ? thinkingOff(model) : null;
  const params = {
    model,
    max_tokens: MAX_TOKENS,
    system: [{ type: "text", text: BUILD_SYSTEM, cache_control: { type: "ephemeral" } }],
    ...(thinking ? { thinking } : {}),
    output_config: { effort },
    messages: [{ role: "user", content: claudeContent(req.image ? [req.image] : [], buildUserText({ ...req, photo: !!req.image })) }],
    stream: true,
  };
  const { stream, speed, model: built } = await claudeStreamTries(env, client, params, (env.CLAUDE_BUILD_SPEED || "fast") === "fast");
  let quiet = null;
  const hush = () => {
    clearTimeout(quiet);
    quiet = setTimeout(() => stream.controller?.abort(), QUIET_MS);
  };
  const parts = reader(write);
  const usage = {};
  let stop = "";
  hush();
  try {
    for await (const ev of stream) {
      hush();
      if (ev.type === "message_start") Object.assign(usage, ev.message?.usage || {});
      else if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") parts.feed(ev.delta.text);
      else if (ev.type === "message_delta") {
        Object.assign(usage, ev.usage || {});
        stop = ev.delta?.stop_reason || stop;
        if (stop === "refusal") throw new ProviderError("claude", "Claude declined to build that");
      }
      // (as many parts as a model may have: the rest isn't paid for)
      if (parts.full) {
        stop = "limit";
        stream.controller?.abort();
        break;
      }
    }
  } catch (err) {
    // (what was built before a stream broke off stays; a stream that never built anything is an error)
    if (err instanceof ProviderError || !parts.count) throw claudeError(err);
    stop = "broken";
  } finally {
    clearTimeout(quiet);
  }
  parts.end();
  if (!parts.count) throw new ProviderError("claude", stop === "max_tokens" ? "The model ran out of room before any of it was built" : "Claude's answer had nothing to build in it");
  write({ t: "end", provider: "claude", model: built, usage: { ...usage, speed: usage.speed || speed }, n: parts.count, stop });
}

/** Build with Gemini (streamed, server-sent events): the same request and events */
export async function geminiBuild(env, req, { write, fetchImpl = fetch }) {
  if (!env.GEMINI_API_KEY) throw new ProviderError("gemini", "GEMINI_API_KEY is not set", 503);
  const model = env.GEMINI_BUILD_MODEL || env.GEMINI_DRAW_MODEL || env.GEMINI_MODEL || "gemini-3.7-flash";
  const content = [...(req.image ? [{ inlineData: { mimeType: "image/jpeg", data: req.image } }] : []), { text: buildUserText({ ...req, photo: !!req.image }) }];
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 180000);
  let res;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: BUILD_SYSTEM }] }, contents: [{ role: "user", parts: content }], generationConfig: { maxOutputTokens: MAX_TOKENS, temperature: 0.6 } }),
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
  const parts = reader(write);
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
    for (const p of cand?.content?.parts || []) if (typeof p.text === "string" && !p.thought) parts.feed(p.text);
    if (cand?.finishReason) stop = String(cand.finishReason).toLowerCase();
    const u = data?.usageMetadata;
    if (u) Object.assign(usage, { input_tokens: u.promptTokenCount || 0, output_tokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) });
  };
  try {
    while (!parts.full) {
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
    if (!parts.count) throw new ProviderError("gemini", `Gemini's stream broke off: ${err?.message || err}`);
    stop = "broken";
  } finally {
    clearTimeout(timer);
    if (parts.full) ctl.abort();
  }
  parts.end();
  if (!parts.count) throw new ProviderError("gemini", "Gemini's answer had nothing to build in it");
  write({ t: "end", provider: "gemini", model, usage, n: parts.count, stop: parts.full ? "limit" : stop });
}

/** Build with whoever's building (buildProvider); `deps` can stand in for either (tests, the local server's fakes) */
export async function build(env, req, opts, deps = {}) {
  const who = buildProvider(env, req.provider) || (deps.claudeBuild ? "claude" : deps.geminiBuild ? "gemini" : null);
  if (who === "claude") return (deps.claudeBuild || claudeBuild)(env, req, opts, deps.claude);
  if (who === "gemini") return (deps.geminiBuild || geminiBuild)(env, req, { ...opts, fetchImpl: opts.fetchImpl || deps.fetch });
  throw new ProviderError("builder", "No model API key is set on the server", 503);
}
