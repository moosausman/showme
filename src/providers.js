// Snapshot answers: one photo and a question in, one cleaned answer out (public/lib/norm.js). Gemini answers in its
// own 0–1000 [y, x] convention; Claude in pixels of the photo. Both are normalised to the same shape.
import Anthropic from "@anthropic-ai/sdk";
import { normAnswer, normLabels, normLiveSteps, normMarks, normNote, normSketch, parseLooseJson } from "../public/lib/norm.js";
import { cleanVerdict } from "../public/lib/verdict.js";
import { modelFor, thinkingOff } from "./models.js";
import { SayParser } from "./saystream.js";
import { elevenSay } from "./voice.js";
import { CHECK_SYSTEM, checkUserText, CLAUDE_CHECK_SCHEMA, CLAUDE_LIVE_SYSTEM, CLAUDE_SCHEMA, CLAUDE_STREAM_SYSTEM, CLAUDE_TURN_SCHEMA, GEMINI_POINT_SCHEMA, GEMINI_SCHEMA, POINT_SCHEMA, POINT_SYSTEM, pointUserText, snapshotPrompt, turnPrompt } from "./prompts.js";

// (how a model on their screen can be shown differently, asked out loud: public/model3d.js view)
const VIEWS = ["apart", "together", "turn", "spin", "zoom"];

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
  const u = data.usageMetadata || {};
  return { ...normAnswer(raw, "gemini"), model, usage: { input_tokens: u.promptTokenCount || 0, output_tokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) } };
}

/** Ask Claude about a photo (structured output; parsed tolerantly all the same, and retried once) */
export async function claude(env, req, clientImpl = null) {
  if (!env.ANTHROPIC_API_KEY && !clientImpl) throw new ProviderError("claude", "ANTHROPIC_API_KEY is not set", 503);
  const client = clientImpl ?? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 25000 });
  const { model, effort } = modelFor("snapshot", env, req);
  const prompt = snapshotPrompt({ conv: "pixels", ...req });
  const params = {
    model,
    max_tokens: 4000,
    output_config: { effort, format: { type: "json_schema", schema: CLAUDE_SCHEMA } },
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
    if (raw) return { ...normAnswer(raw, "pixels", { width: req.width, height: req.height }), model: msg.model || model, usage: msg.usage };
    lastError = msg.stop_reason === "max_tokens" ? "Claude's answer was cut off" : "Claude's answer wasn't JSON";
  }
  throw new ProviderError("claude", lastError);
}

export const PROVIDERS = { gemini, claude };

// ------------------------------------------------------------------ Claude live

const anthropic = (env, clientImpl) => {
  if (!env.ANTHROPIC_API_KEY && !clientImpl) throw new ProviderError("claude", "ANTHROPIC_API_KEY is not set", 503);
  return clientImpl ?? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 25000 });
};
const fallbacksOn = (env) => (env.CLAUDE_FALLBACKS || "default") !== "off";
/** A request with the server-side refusal fallback on (unless it's turned off) */
const send = (env, client, params) =>
  fallbacksOn(env) ? client.beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" }) : client.messages.create(params);

function claudeError(err) {
  if (err instanceof ProviderError) return err;
  if (err instanceof Anthropic.RateLimitError) return new ProviderError("claude", "Claude is rate limited", 429);
  if (err instanceof Anthropic.AuthenticationError) return new ProviderError("claude", "Claude rejected the API key", 503);
  if (err instanceof Anthropic.APIError) return new ProviderError("claude", `Claude answered ${err.status}: ${err.message}`.slice(0, 300));
  return new ProviderError("claude", `Claude unreachable: ${err?.message || err}`);
}

/** Images then text, as message content */
const content = (images, text) => [...images.filter(Boolean).map((data) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } })), { type: "text", text }];

// (for the artist, src/artist.js)
export { anthropic as claudeClient, send as claudeSend, claudeError, content as claudeContent };

/** The models with a fast mode (about 2.5 times the tokens a second) */
export const FAST_MODELS = /^claude-(opus-5-5|fable-5-2|mythos-5-2)/;

/** A streamed request (params with its model), tried in turn: in fast mode where the model has it and `fast` is on
 *  (it isn't open to every account, and has limits of its own), then at the usual speed; and for the biggest models
 *  (which an account can't always use: Fable needs its data kept 30 days), with Opus 5.5 after them →
 *  { stream, speed, model (the one that answered) } */
export async function claudeStreamTries(env, client, params, fast = true) {
  const tries = [];
  for (const m of /^claude-(fable|mythos)-/.test(params.model) ? [params.model, "claude-opus-5-5"] : [params.model]) {
    if (fast && FAST_MODELS.test(m)) tries.push({ model: m, speed: "fast" });
    tries.push({ model: m, speed: "standard" });
  }
  let last = null;
  for (const t of tries) {
    try {
      const stream = await send(env, client, { ...params, model: t.model, ...(t.speed === "fast" ? { speed: "fast" } : {}) });
      return { stream, speed: t.speed, model: t.model };
    } catch (err) {
      last = err;
      if (err?.status === 401) break;
    }
  }
  throw claudeError(last);
}

/** One structured Claude call: the parsed JSON, retried once if it isn't JSON. The fixed system prompt is cached. */
async function claudeJson(env, clientImpl, { model, system, images, text, schema, effort = "low", thinking = null, maxTokens = 4000 }) {
  const client = anthropic(env, clientImpl);
  const params = {
    model,
    max_tokens: maxTokens,
    ...(system ? { system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }] } : {}),
    ...(thinking ? { thinking } : {}),
    output_config: { effort, format: { type: "json_schema", schema } },
    messages: [{ role: "user", content: content(images, text) }],
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    let msg;
    try {
      msg = await send(env, client, params);
    } catch (err) {
      throw claudeError(err);
    }
    if (msg.stop_reason === "refusal") throw new ProviderError("claude", "Claude declined to answer");
    const raw = parseLooseJson((msg.content || []).filter((b) => b.type === "text").map((b) => b.text).join(""));
    if (raw) return { raw, usage: msg.usage, model: msg.model || model };
  }
  throw new ProviderError("claude", "Claude's answer wasn't JSON");
}

/** Which job a turn is: pointing again (after a mistake, or a lost mark), or planning and talking */
const turnJob = (req) => (req.job === "point" ? "point" : req.deep ? "deep" : "plan");

/** Claude's answer (minus what to say) as the same tool calls Gemini Live makes (so the phone handles both the same
 *  way; marks in Gemini's 0–1000 [y, x]) */
export function turnActions(raw, req) {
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
        // (each with its point and, when Claude gave one, its box)
        marks: marks.map((m) => ({
          kind: m.kind,
          label: m.label,
          point: [g(m.point[1]), g(m.point[0])],
          ...(m.box ? { box: [g(m.box[1]), g(m.box[0]), g(m.box[3]), g(m.box[2])] } : {}),
        })),
      },
    });
  }
  // what it writes and sketches (in Gemini's 0–1000 [y, x], as Gemini Live's write and draw)
  const step = Math.max(0, Math.round(Number(raw.point?.step)) || 0) || (steps.length ? 1 : Math.max(0, req.current + 1 || 0));
  const g2 = (u, v) => [Math.round(v * 1000), Math.round(u * 1000)];
  for (const n of (Array.isArray(raw.notes) ? raw.notes : []).slice(0, 2)) {
    const note = normNote(n, "pixels", { width: req.width, height: req.height });
    if (note) actions.push({ name: "write", args: { step, at: g2(note.x, note.y), text: note.text, ...(note.plain ? { arrow: false } : {}) } });
  }
  // several things named at once ("what are all these ports?")
  const labels = normLabels(raw.labels, "pixels", { width: req.width, height: req.height });
  if (labels.length) actions.push({ name: "label", args: { step: Math.max(0, Math.round(Number(raw.point?.step)) || 0), labels: labels.map((l) => ({ text: l.text, at: g2(l.x, l.y) })) } });
  const sketch = normSketch(raw.sketch, "pixels", { width: req.width, height: req.height });
  if (sketch) actions.push({ name: "draw", args: { step, shapes: sketch.shapes.map((sh) => ({ ...sh, points: sh.points.map(([u, v]) => g2(u, v)) })) } });
  // a 3D model to build (where it goes: its spot on the frame, in 0–1000 [y, x], when it gave one)
  const subject = typeof raw.model?.subject === "string" ? raw.model.subject.replace(/\s+/g, " ").trim().slice(0, 300) : "";
  if (subject) {
    const at = Array.isArray(raw.model.at) && raw.model.at.length >= 2 && raw.model.at.slice(0, 2).every((n) => Number.isFinite(Number(n))) && req.width > 0 && req.height > 0
      ? g2(Math.min(1, Math.max(0, Number(raw.model.at[0]) / req.width)), Math.min(1, Math.max(0, Number(raw.model.at[1]) / req.height)))
      : null;
    const said = (v, n) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");
    const focus = said(raw.model.focus, 200), show = said(raw.model.show, 200), target = said(raw.model.target, 100);
    actions.push({ name: "build_model", args: { step: Math.max(0, Math.round(Number(raw.point?.step)) || 0), subject, ...(focus ? { focus } : {}), ...(at ? { at } : {}), ...(show ? { show, target } : {}) } });
  }
  // an X-ray of a thing in front of them: its box, from the picture's pixels [x0, y0, x1, y1] to 0–1000 [y0, x0, y1, x1]
  const xs = typeof raw.xray?.subject === "string" ? raw.xray.subject.replace(/\s+/g, " ").trim().slice(0, 300) : "";
  const xb = Array.isArray(raw.xray?.box) && raw.xray.box.length >= 4 ? raw.xray.box.slice(0, 4).map(Number) : null;
  if (xs && xb?.every(Number.isFinite) && req.width > 0 && req.height > 0) {
    const [x0, y0, x1, y1] = xb;
    const k = (n, d) => Math.round(Math.min(1000, Math.max(0, (n / d) * 1000)));
    const box = [k(Math.min(y0, y1), req.height), k(Math.min(x0, x1), req.width), k(Math.max(y0, y1), req.height), k(Math.max(x0, x1), req.width)];
    if (box[2] - box[0] > 10 && box[3] - box[1] > 10) actions.push({ name: "xray", args: { subject: xs, box } });
  }
  // (the model on their screen shown differently: apart, together, turned, spun, closer)
  if (VIEWS.includes(raw.view?.do)) actions.push({ name: "model_view", args: { do: raw.view.do } });
  return actions;
}

/** A live turn, all at once (structured output): what the user said and the newest frame → { say, actions }. The
 *  phone uses the streamed one (claudeTurnStream); this stays for comparison (the latency bench) and as a fallback. */
export async function claudeTurn(env, req, clientImpl = null) {
  const { model, effort } = modelFor(turnJob(req), env, req);
  const { raw, usage } = await claudeJson(env, clientImpl, { model, system: CLAUDE_LIVE_SYSTEM, images: [req.image], text: turnPrompt(req), schema: CLAUDE_TURN_SCHEMA, effort });
  return { say: typeof raw.say === "string" ? raw.say.trim().slice(0, 600) : "", actions: turnActions(raw, req), model, usage };
}

/** A live turn, streamed, speaking first: Claude writes "<say>…</say>" then "<json>…</json>". As each sentence of
 *  the say ends it goes to ElevenLabs (when `tts` is given), and the audio comes back in the same stream while
 *  Claude is still writing the JSON. Everything is written to `write` as events:
 *    {t:"sayd", text}  {t:"say", text}  {t:"audio", data, rate}  {t:"actions", actions}  {t:"time", stage, ms}
 *    {t:"tts_error", message}  {t:"end", say, model, usage} */
export async function claudeTurnStream(env, req, { write, tts = null, fetchImpl = fetch }, clientImpl = null) {
  const t0 = Date.now();
  const time = (stage) => write({ t: "time", stage, ms: Date.now() - t0 });
  const { model, effort } = modelFor(turnJob(req), env, req);
  const client = anthropic(env, clientImpl);
  const speech = tts ? new TtsQueue({ env, voice: tts.voice, fetchImpl, write, time }) : null;
  const parser = new SayParser({
    onDelta: (text) => write({ t: "sayd", text }),
    onSentence: (sentence) => speech?.add(sentence),
    onDone: (say, left) => {
      time("say");
      write({ t: "say", text: say });
      speech?.add(left);
      speech?.close();
    },
  });
  let stream;
  try {
    stream = await send(env, client, {
      model,
      max_tokens: 4000,
      system: [{ type: "text", text: CLAUDE_STREAM_SYSTEM, cache_control: { type: "ephemeral" } }],
      output_config: { effort },
      messages: [{ role: "user", content: content([req.image], turnPrompt(req)) }],
      stream: true,
    });
  } catch (err) {
    throw claudeError(err);
  }
  let first = true;
  const usage = {};
  try {
    for await (const ev of stream) {
      if (ev.type === "message_start") Object.assign(usage, ev.message?.usage || {});
      else if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") {
        if (first) {
          first = false;
          time("ttft");
        }
        parser.push(ev.delta.text);
      } else if (ev.type === "message_delta") {
        Object.assign(usage, ev.usage || {});
        if (ev.delta?.stop_reason === "refusal") throw new ProviderError("claude", "Claude declined to answer");
      }
    }
  } catch (err) {
    speech?.close();
    throw claudeError(err);
  }
  const { say, rest } = parser.end();
  speech?.close();
  time("model_done");
  const json = rest.match(/<json>([\s\S]*?)(<\/json>|$)/)?.[1] ?? rest;
  const raw = parseLooseJson(json) || {};
  write({ t: "actions", actions: turnActions(raw, req) });
  await speech?.done();
  if (speech) time("tts_done");
  write({ t: "end", say, model, usage });
}

/** ElevenLabs, a sentence at a time: each request starts as soon as its sentence is ready, and the audio is written
 *  out strictly in order (raw 16-bit PCM at 24 kHz, as it arrives) */
class TtsQueue {
  constructor({ env, voice, fetchImpl, write, time }) {
    Object.assign(this, { env, voice, fetchImpl, write, time });
    this.items = [];
    this.closed = false;
    this.wake = null;
    this.pumping = this.pump();
  }
  add(text) {
    if (!text || !text.trim() || this.closed) return;
    this.items.push(elevenSay(this.env, { text, voice: this.voice, format: "pcm" }, this.fetchImpl).catch((error) => ({ error })));
    this.wake?.();
  }
  close() {
    this.closed = true;
    this.wake?.();
  }
  done() {
    return this.pumping;
  }
  async pump() {
    let i = 0, first = true;
    for (;;) {
      while (i >= this.items.length) {
        if (this.closed) return;
        await new Promise((r) => (this.wake = r));
        this.wake = null;
      }
      const res = await this.items[i++];
      if (res.error) {
        this.write({ t: "tts_error", message: String(res.error.message || res.error).slice(0, 200) });
        continue;
      }
      const reader = res.body.getReader();
      let carry = null; // (a 16-bit sample split across two network chunks)
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        let bytes = value;
        if (carry) {
          const merged = new Uint8Array(carry.length + bytes.length);
          merged.set(carry);
          merged.set(bytes, carry.length);
          bytes = merged;
          carry = null;
        }
        if (bytes.length % 2) {
          carry = bytes.slice(bytes.length - 1);
          bytes = bytes.slice(0, bytes.length - 1);
        }
        if (!bytes.length) continue;
        if (first) {
          first = false;
          this.time("tts_first");
        }
        this.write({ t: "audio", data: toBase64(bytes), rate: 24000 });
      }
    }
  }
}

function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** How does the open step look? A small picture of the whole frame and a close-up round the target (or just the
 *  frame) → { status: done | wrong | not_yet | cant_see, what_is_off, confidence }. Haiku by default, with no extended
 *  thinking and a short answer: it runs every few seconds. */
export async function claudeCheck(env, req, clientImpl = null) {
  const { model } = modelFor("check", env, { model: req.model });
  const thinking = thinkingOff(model);
  // (the whole frame now, the target when the step began, the target now: each that's there, in that order)
  const parts = [[req.thumb, "the whole frame now"], [req.before, "the target when this step began (before)"], [req.image, req.thumb || req.before ? "the target now, close up" : "the frame now"]].filter(([b]) => b);
  const images = parts.map(([b]) => b);
  const { raw, usage } = await claudeJson(env, clientImpl, {
    model,
    system: CHECK_SYSTEM,
    images,
    text: checkUserText(req.step, parts.length > 1 ? parts.map(([, what]) => what).join("; ") : ""),
    schema: CLAUDE_CHECK_SCHEMA,
    effort: "low",
    thinking,
    maxTokens: thinking ? 300 : 2000,
  });
  return { ...cleanVerdict(raw), model, usage };
}

// ------------------------------------------------------------------ pointing: one target, precisely

/** Which model finds things in pictures: Gemini (trained to give coordinates) when there's a key for it, else Claude.
 *  POINT_PROVIDER on the server, or the request (the eval), can choose. */
export function pointProvider(env, asked = "") {
  const want = asked || env.POINT_PROVIDER || "auto";
  if (want === "claude") return env.ANTHROPIC_API_KEY ? "claude" : null;
  if (want === "gemini") return env.GEMINI_API_KEY ? "gemini" : null;
  return env.GEMINI_API_KEY ? "gemini" : env.ANTHROPIC_API_KEY ? "claude" : null;
}

const clean01 = (v, n) => (Array.isArray(v) && v.length === n && v.every((x) => Number.isFinite(Number(x))) ? v.map((x) => Math.min(1, Math.max(0, Number(x)))) : null);

/** A pointing answer, whichever way it came, as {found, point: [x, y], box: [x0, y0, x1, y1], confidence}, 0–1 */
export function cleanPoint(raw, conv, size) {
  let point = null, box = null;
  if (conv === "gemini") {
    const p = Array.isArray(raw.point) ? raw.point.map(Number) : [];
    const b = Array.isArray(raw.box_2d) ? raw.box_2d.map(Number) : Array.isArray(raw.box) ? raw.box.map(Number) : [];
    if (p.length === 2) point = clean01([p[1] / 1000, p[0] / 1000], 2);
    if (b.length === 4) box = clean01([b[1] / 1000, b[0] / 1000, b[3] / 1000, b[2] / 1000], 4);
  } else {
    const p = Array.isArray(raw.point) ? raw.point.map(Number) : [];
    const b = Array.isArray(raw.box) ? raw.box.map(Number) : [];
    if (p.length === 2) point = clean01([p[0] / size.width, p[1] / size.height], 2);
    if (b.length === 4) box = clean01([b[0] / size.width, b[1] / size.height, b[2] / size.width, b[3] / size.height], 4);
  }
  if (box) box = [Math.min(box[0], box[2]), Math.min(box[1], box[3]), Math.max(box[0], box[2]), Math.max(box[1], box[3])];
  if (!point && box) point = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  const found = raw.found !== false && !!point;
  const confidence = Math.min(1, Math.max(0, Number(raw.confidence) || 0));
  return { found, point: found ? point : null, box: found ? box : null, confidence };
}

/** Find one target with Claude (Haiku by default: the pointing job; no extended thinking) */
export async function pointClaude(env, req, clientImpl = null) {
  const { model } = modelFor("point", env, { model: req.model });
  const thinking = thinkingOff(model);
  const { raw, usage } = await claudeJson(env, clientImpl, {
    model,
    system: POINT_SYSTEM,
    images: [req.image],
    text: pointUserText({ ...req, conv: "pixels" }),
    schema: POINT_SCHEMA,
    effort: "low",
    thinking,
    maxTokens: thinking ? 400 : 2000,
  });
  return { ...cleanPoint(raw, "pixels", req), provider: "claude", model, usage };
}

/** Find one target with Gemini, in its own 0–1000 [y, x] convention */
export async function pointGemini(env, req, fetchImpl = fetch) {
  if (!env.GEMINI_API_KEY) throw new ProviderError("gemini", "GEMINI_API_KEY is not set", 503);
  const model = env.GEMINI_POINT_MODEL || "gemini-3.7-flash";
  const body = {
    systemInstruction: { parts: [{ text: POINT_SYSTEM }] },
    contents: [{ role: "user", parts: [{ inlineData: { mimeType: "image/jpeg", data: req.image } }, { text: pointUserText({ ...req, conv: "gemini" }) }] }],
    generationConfig: { responseMimeType: "application/json", responseSchema: GEMINI_POINT_SCHEMA, temperature: 0 },
  };
  const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new ProviderError("gemini", `Gemini answered ${res.status}: ${detail}`, res.status === 429 ? 429 : 502);
  }
  const data = await res.json();
  const parts = data?.candidates?.[0]?.content?.parts ?? [];
  const raw = parseLooseJson(parts.filter((p) => typeof p.text === "string" && !p.thought).map((p) => p.text).join(""));
  if (!raw) throw new ProviderError("gemini", "Gemini's answer wasn't JSON");
  const u = data.usageMetadata || {};
  const usage = { input_tokens: u.promptTokenCount || 0, output_tokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) };
  return { ...cleanPoint(raw, "gemini"), provider: "gemini", model, usage };
}

/** Find one target: {image, width, height, label, step?, refine?, notHere?, hint?, provider?, model?} */
export async function pointAt(env, req, { fetchImpl = fetch, client = null } = {}) {
  const provider = pointProvider(env, req.provider);
  if (!provider) throw new ProviderError("point", "no model to point with (set ANTHROPIC_API_KEY or GEMINI_API_KEY)", 503);
  if (provider === "gemini") return pointGemini(env, req, fetchImpl);
  return pointClaude(env, req, client);
}
