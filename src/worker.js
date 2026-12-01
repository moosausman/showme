// showme's Worker. Files in public/ are served directly by the assets binding; everything else comes here.
//
//   GET  /api/session      is this access code good, and what's available (live? which snapshot providers?)
//   POST /api/live-token   a short-lived Gemini Live token, with the session's setup locked into it
//   POST /api/ask          snapshot mode: a photo and a question → steps and marks
//   POST /api/turn, /api/check, /api/say, /api/listen, /api/stt-token, /api/ping   Claude live (see each below)
//   POST /api/point        find one target precisely (Gemini when there's a key for it, else Claude)
//   POST /api/draw         the artist: a drawing asked for, as a finished illustration, streamed (src/artist.js)
//   POST /api/build        the builder: a 3D model of a real thing, a part at a time, streamed (src/builder.js)
//
// The API keys never leave the Worker. Every /api route needs the access code (X-Access-Code; ACCESS_CODE can list
// several, comma-separated) and is rate limited; each code's paid requests are added up per day, up to
// DAILY_SPEND_CAP_USD (src/spend.js).
import { LIVE_VOICES, liveSetup } from "./prompts.js";
import { claudeCheck, claudeTurn, claudeTurnStream, pointAt, pointProvider, PROVIDERS, ProviderError } from "./providers.js";
import { draw as artistDraw, drawProvider } from "./artist.js";
import { build as builderBuild, buildProvider } from "./builder.js";
import { ELEVEN_VOICES, elevenListen, elevenSay, elevenSttToken, VoiceError } from "./voice.js";
import { JOB_DEFAULTS, modelFor } from "./models.js";
import { addSpend, codeKey, costOf, overCap } from "./spend.js";
import { PRICES } from "../public/lib/prices.js";

const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024;
const LIMITS = {
  ask: { max: 30, windowMs: 10 * 60 * 1000 },
  token: { max: 12, windowMs: 10 * 60 * 1000 },
  session: { max: 60, windowMs: 10 * 60 * 1000 },
  // Claude live: a turn each time the user speaks, a check every few seconds while a step is open, the voice
  turn: { max: 240, windowMs: 10 * 60 * 1000 },
  check: { max: 400, windowMs: 10 * 60 * 1000 },
  say: { max: 300, windowMs: 10 * 60 * 1000 },
  listen: { max: 300, windowMs: 10 * 60 * 1000 },
  stt: { max: 120, windowMs: 10 * 60 * 1000 },
  ping: { max: 600, windowMs: 10 * 60 * 1000 },
  // finding a target again (a second, close-up pass; "Not there"; a lost mark)
  point: { max: 300, windowMs: 10 * 60 * 1000 },
  // the artist: a drawing asked for (each a few thousand tokens of a strong model)
  draw: { max: 40, windowMs: 10 * 60 * 1000 },
  // the builder: a 3D model asked for (the same)
  build: { max: 40, windowMs: 10 * 60 * 1000 },
};

const SECURITY_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...SECURITY_HEADERS, ...extra },
  });
}
const fail = (status, error, extra = {}, headers = {}) => json({ error, ...extra }, status, headers);

/** Equal strings, compared in time that doesn't depend on where they differ */
export function sameCode(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const enc = new TextEncoder();
  const x = enc.encode(a), y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

// A sliding window per route and client, kept in this isolate. Best effort: Cloudflare may run several isolates, so
// for a hard limit bind a Rate Limiting namespace as RATE_LIMITER (see wrangler.toml) and it's used as well.
const hits = new Map();
export function allow(key, { max, windowMs }, now = Date.now()) {
  const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length >= max) {
    hits.set(key, list);
    return { ok: false, retryAfter: Math.ceil((windowMs - (now - list[0])) / 1000) };
  }
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) hits.delete(hits.keys().next().value);
  return { ok: true };
}
export function resetLimits() {
  hits.clear();
}

async function limited(env, route, ip) {
  const local = allow(`${route}:${ip}`, LIMITS[route]);
  if (!local.ok) return local;
  if (env.RATE_LIMITER?.limit) {
    try {
      const { success } = await env.RATE_LIMITER.limit({ key: `${route}:${ip}` });
      if (!success) return { ok: false, retryAfter: 60 };
    } catch {
      /* the binding is optional */
    }
  }
  return { ok: true };
}

const clientIp = (request) =>
  request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";

async function readJson(request, maxBytes) {
  const len = Number(request.headers.get("content-length") || 0);
  if (len > maxBytes) return { error: "too_large" };
  const text = await request.text();
  if (text.length > maxBytes) return { error: "too_large" };
  try {
    return { body: JSON.parse(text || "{}") };
  } catch {
    return { error: "bad_json" };
  }
}

const liveModel = (env) => env.GEMINI_LIVE_MODEL || "gemini-3.1-flash-live-preview";
const sessionMinutes = (env) => Math.min(15, Math.max(1, Number(env.LIVE_SESSION_MINUTES) || 5));

function providersAvailable(env) {
  const out = [];
  if (env.GEMINI_API_KEY) out.push("gemini");
  if (env.ANTHROPIC_API_KEY) out.push("claude");
  return out;
}

/** POST /api/live-token: mint a one-use token for a Live session whose whole setup is locked into it */
async function liveToken(request, env, fetchImpl, meter = {}) {
  if (!env.GEMINI_API_KEY) return fail(503, "live_unavailable", { message: "GEMINI_API_KEY is not set" });
  const { body, error } = await readJson(request, 8 * 1024);
  if (error) return fail(400, error);
  const handle = typeof body.handle === "string" && /^[\w\-.:/+=]{1,512}$/.test(body.handle) ? body.handle : undefined;
  const lang = typeof body.lang === "string" && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(body.lang) ? body.lang : undefined;
  const voice = LIVE_VOICES.includes(body.voice) ? body.voice : env.LIVE_VOICE;
  const strict = body.strict === true && !!lang;
  const model = liveModel(env);
  const setup = liveSetup({ model, voice, handle, lang, strict });
  const now = Date.now();
  const minutes = sessionMinutes(env);
  // (a Live session's cost is counted up front, for its whole length)
  meter.liveMinutes = minutes;
  const tokenBody = {
    uses: 1,
    // the token (and so the session) ends a little after the phone's own session cap
    expireTime: new Date(now + (minutes + 5) * 60 * 1000).toISOString(),
    // a session has to start within a minute of minting
    newSessionExpireTime: new Date(now + 60 * 1000).toISOString(),
    // everything is locked: a leaked token can only run this app's session
    bidiGenerateContentSetup: setup,
  };
  let res;
  try {
    res = await fetchImpl("https://generativelanguage.googleapis.com/v1alpha/auth_tokens", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify(tokenBody),
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    return fail(502, "token_failed", { message: `Couldn't reach Gemini: ${err?.message || err}` });
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    return fail(502, "token_failed", { message: `Gemini answered ${res.status}`, detail });
  }
  const data = await res.json();
  if (!data?.name) return fail(502, "token_failed", { message: "Gemini returned no token" });
  return json({
    token: data.name,
    wsUrl: "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained",
    model,
    setup,
    sessionMs: minutes * 60 * 1000,
    expiresAt: tokenBody.expireTime,
  });
}

/** POST /api/ask: one photo and a question → a normalised answer */
async function ask(request, env, deps, meter = { calls: [] }) {
  const { body, error } = await readJson(request, Math.ceil(MAX_IMAGE_BYTES * 1.4) + 32 * 1024);
  if (error === "too_large") return fail(413, "too_large", { message: "The photo is too big (1.5 MB at most)." });
  if (error) return fail(400, error);
  const image = typeof body.image === "string" ? body.image.replace(/^data:image\/\w+;base64,/, "") : "";
  if (!image || !/^[A-Za-z0-9+/=\s]+$/.test(image.slice(0, 2000))) return fail(400, "no_image");
  if (Math.floor((image.length * 3) / 4) > MAX_IMAGE_BYTES) return fail(413, "too_large", { message: "The photo is too big (1.5 MB at most)." });
  const width = Math.round(Number(body.width));
  const height = Math.round(Number(body.height));
  if (!(width > 0 && width <= 4096 && height > 0 && height <= 4096)) return fail(400, "bad_size");
  const question = typeof body.question === "string" ? body.question.slice(0, 500) : "";
  const history = Array.isArray(body.history)
    ? body.history
        .slice(-4)
        .filter((h) => h && typeof h.q === "string" && typeof h.a === "string")
        .map((h) => ({ q: h.q.slice(0, 300), a: h.a.slice(0, 600) }))
    : [];
  const lang = typeof body.lang === "string" && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(body.lang) ? body.lang : "";
  const available = providersAvailable(env);
  if (!available.length) return fail(503, "no_provider", { message: "No model API key is set on the server." });
  const wanted = body.provider === "claude" || body.provider === "gemini" ? body.provider : env.DEFAULT_PROVIDER || "gemini";
  const order = [wanted, wanted === "gemini" ? "claude" : "gemini"].filter((p) => available.includes(p));
  const req = { image, width, height, question, history, lang, strict: body.strict === true && !!lang, ...claudeChoice(body) };
  const errors = [];
  for (const name of order) {
    const t0 = Date.now();
    try {
      const answer = await deps.providers[name](env, req);
      if (answer.usage) meter.calls.push({ provider: name, model: answer.model, usage: answer.usage });
      return json({ ...answer, provider: name, ms: Date.now() - t0, ...(errors.length ? { fellBackFrom: errors[0].provider } : {}) });
    } catch (err) {
      const e = err instanceof ProviderError ? err : new ProviderError(name, String(err?.message || err));
      errors.push({ provider: e.provider, message: e.message, status: e.status });
      // on an error, try the other provider once
    }
  }
  const status = errors.every((e) => e.status === 429) ? 429 : 502;
  return fail(status, "ask_failed", { message: errors.map((e) => `${e.provider}: ${e.message}`).join(" · ") });
}

const LANG_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/** The Claude model and effort a request asks for (checked: a model name, one of the effort levels), else none */
export function claudeChoice(body) {
  const model = typeof body.model === "string" && /^claude-[a-z0-9][a-z0-9.-]{2,60}$/.test(body.model) ? body.model : undefined;
  const effort = EFFORTS.includes(body.effort) ? body.effort : undefined;
  return { model, effort };
}

/** A JPEG frame from a request body, or an error response */
function frameOf(body) {
  const image = typeof body.image === "string" ? body.image.replace(/^data:image\/\w+;base64,/, "") : "";
  if (!image || !/^[A-Za-z0-9+/=\s]+$/.test(image.slice(0, 2000))) return { error: fail(400, "no_image") };
  if (Math.floor((image.length * 3) / 4) > MAX_IMAGE_BYTES) return { error: fail(413, "too_large") };
  const width = Math.round(Number(body.width)), height = Math.round(Number(body.height));
  if (!(width > 0 && width <= 4096 && height > 0 && height <= 4096)) return { error: fail(400, "bad_size") };
  return { image, width, height };
}

const cleanSteps = (list) => (Array.isArray(list) ? list : []).slice(0, 8).filter((x) => x && typeof x.text === "string")
  .map((x) => ({
    text: x.text.slice(0, 160),
    done_when: typeof x.done_when === "string" ? x.done_when.slice(0, 160) : "",
    common_mistakes: (Array.isArray(x.common_mistakes) ? x.common_mistakes : []).filter((m) => typeof m === "string").slice(0, 4).map((m) => m.slice(0, 160)),
  }));

/** POST /api/turn: Claude live, one turn */
async function turn(request, env, deps, meter = { calls: [] }) {
  if (!env.ANTHROPIC_API_KEY && !deps.claude && !deps.claudeTurn) return fail(503, "no_claude", { message: "ANTHROPIC_API_KEY is not set on the server." });
  const { body, error } = await readJson(request, Math.ceil(MAX_IMAGE_BYTES * 1.4) + 32 * 1024);
  if (error) return fail(error === "too_large" ? 413 : 400, error);
  const f = frameOf(body);
  if (f.error) return f.error;
  const steps = cleanSteps(body.steps);
  const history = (Array.isArray(body.history) ? body.history : []).slice(-8)
    .filter((h) => h && typeof h.text === "string").map((h) => ({ who: h.who === "user" ? "user" : "you", text: h.text.slice(0, 400) }));
  const lang = typeof body.lang === "string" && LANG_RE.test(body.lang) ? body.lang : "";
  const req = {
    ...f,
    ...claudeChoice(body),
    job: body.job === "point" ? "point" : "plan",
    deep: body.deep === true,
    said: typeof body.said === "string" ? body.said.slice(0, 500) : "",
    steps,
    current: Math.max(0, Math.min(steps.length - 1, Math.round(Number(body.current)) || 0)),
    history,
    lang,
    strict: body.strict === true && !!lang,
  };
  if (body.stream !== false) return turnStreamed(req, body, env, deps, meter);
  const t0 = Date.now();
  try {
    const out = await (deps.claudeTurn || claudeTurn)(env, req, deps.claude);
    if (out.usage) meter.calls.push({ provider: "claude", model: out.model, usage: out.usage });
    return json({ ...out, ms: Date.now() - t0 });
  } catch (err) {
    return fail(err.status === 429 ? 429 : 502, "turn_failed", { message: String(err?.message || err).slice(0, 300) });
  }
}

/** The streamed turn: newline-delimited JSON events (claudeTurnStream), with ElevenLabs' audio in among them when
 *  the phone asks for it (body.tts: {voice}) and the server has a key */
function turnStreamed(req, body, env, deps, meter = { calls: [] }) {
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  // (what it used is added up as the stream ends: Claude's tokens, and what ElevenLabs said)
  meter.deferred = true;
  const write = (obj) => {
    if (obj.t === "end") {
      if (obj.usage) meter.calls.push({ provider: "claude", model: obj.model, usage: obj.usage });
      if (tts && obj.say) meter.ttsChars = (meter.ttsChars || 0) + obj.say.length;
    }
    return writer.write(enc.encode(`${JSON.stringify(obj)}\n`)).catch(() => {});
  };
  const tts = body.tts && env.ELEVENLABS_API_KEY ? { voice: typeof body.tts.voice === "string" ? body.tts.voice : "" } : null;
  (async () => {
    try {
      await (deps.claudeTurnStream || claudeTurnStream)(env, req, { write, tts, fetchImpl: deps.fetch }, deps.claude);
    } catch (err) {
      await write({ t: "error", status: err.status === 429 ? 429 : err.status === 503 ? 503 : 502, message: String(err?.message || err).slice(0, 300) });
    } finally {
      writer.close().catch(() => {});
      await meter.settle?.();
    }
  })();
  return new Response(readable, { headers: { "content-type": "application/x-ndjson; charset=utf-8", ...SECURITY_HEADERS } });
}

/** POST /api/check: is the open step done in this frame? */
async function check(request, env, deps, meter = { calls: [] }) {
  if (!env.ANTHROPIC_API_KEY && !deps.claude && !deps.claudeCheck) return fail(503, "no_claude");
  const { body, error } = await readJson(request, Math.ceil(MAX_IMAGE_BYTES * 1.4) + 8 * 1024);
  if (error) return fail(error === "too_large" ? 413 : 400, error);
  const f = frameOf(body);
  if (f.error) return f.error;
  const [step] = cleanSteps([body.step]);
  if (!step?.done_when) return fail(400, "no_step");
  try {
    const target = typeof body.target === "string" ? body.target.slice(0, 40) : "";
    // (a small picture of the whole frame, and a close-up of the target from when the step began, as well as the close-up now)
    const extra = (v) => (typeof v === "string" && /^[A-Za-z0-9+/=]+$/.test(v.slice(0, 2000)) && v.length < 400 * 1024 ? v : undefined);
    const thumb = extra(body.thumb), before = extra(body.before);
    const out = await (deps.claudeCheck || claudeCheck)(env, { ...f, thumb, before, step: { ...step, target }, model: claudeChoice(body).model }, deps.claude);
    if (out.usage) meter.calls.push({ provider: "claude", model: out.model, usage: out.usage });
    return json(out);
  } catch (err) {
    return fail(err.status === 429 ? 429 : 502, "check_failed", { message: String(err?.message || err).slice(0, 300) });
  }
}

/** POST /api/point: {image, width, height, label, step?, refine?, not_here?, hint?, provider?, model?} → one target,
 *  found or not: {found, point: [x, y], box: [x0, y0, x1, y1] (0–1 of the picture), confidence, provider, model} */
async function point(request, env, deps, meter = { calls: [] }) {
  const { body, error } = await readJson(request, Math.ceil(MAX_IMAGE_BYTES * 1.4) + 8 * 1024);
  if (error) return fail(error === "too_large" ? 413 : 400, error);
  const f = frameOf(body);
  if (f.error) return f.error;
  const str = (v, n) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");
  const label = str(body.label, 40);
  if (!label) return fail(400, "no_label");
  const req = {
    ...f,
    label,
    step: str(body.step, 160),
    hint: str(body.hint, 200),
    refine: body.refine === true,
    notHere: Math.max(0, Math.min(5, Math.round(Number(body.not_here)) || 0)),
    provider: body.provider === "gemini" || body.provider === "claude" ? body.provider : "",
    model: claudeChoice(body).model,
  };
  const t0 = Date.now();
  try {
    const out = await (deps.pointAt || pointAt)(env, req, { fetchImpl: deps.fetch, client: deps.claude });
    if (out.usage) meter.calls.push({ provider: out.provider, model: out.model, usage: out.usage });
    return json({ ...out, ms: Date.now() - t0 });
  } catch (err) {
    const status = err.status === 429 ? 429 : err.status === 503 ? 503 : 502;
    return fail(status, "point_failed", { message: String(err?.message || err).slice(0, 300) });
  }
}

/** A response of newline-delimited JSON events, written by `run(write)` as they come; an error becomes an event of its
 *  own ({t:"error", status, message}). What it used is added to the day's spend as it ends. */
function ndjson(meter, run) {
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  meter.deferred = true;
  const write = (obj) => writer.write(enc.encode(`${JSON.stringify(obj)}\n`)).catch(() => {});
  (async () => {
    try {
      await run(write);
    } catch (err) {
      await write({ t: "error", status: err.status === 429 ? 429 : err.status === 503 ? 503 : 502, message: String(err?.message || err).slice(0, 300) });
    } finally {
      writer.close().catch(() => {});
      await meter.settle?.();
    }
  })();
  return new Response(readable, { headers: { "content-type": "application/x-ndjson; charset=utf-8", ...SECURITY_HEADERS } });
}

/** POST /api/draw: {subject, w, h, px?, color?, image? (the spot, a JPEG), provider?, model?, effort?, deep?} → the
 *  artist's drawing as it's written: {t:"view"}, {t:"el"} each, {t:"end"} (src/artist.js) */
async function drawArt(request, env, deps, meter = { calls: [] }) {
  const { body, error } = await readJson(request, 700 * 1024);
  if (error) return fail(error === "too_large" ? 413 : 400, error);
  const str = (v, n) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");
  const subject = str(body.subject, 300);
  if (!subject) return fail(400, "no_subject");
  const provider = body.provider === "claude" || body.provider === "gemini" ? body.provider : "";
  if (!drawProvider(env, provider) && !deps.claudeDraw && !deps.geminiDraw) return fail(503, "no_artist", { message: "No model API key is set on the server." });
  const dim = (v, d) => Math.max(100, Math.min(2000, Math.round(Number(v)) || d));
  const image = typeof body.image === "string" && /^[A-Za-z0-9+/=]+$/.test(body.image.slice(0, 2000)) && body.image.length < 600 * 1024 ? body.image : undefined;
  const choice = claudeChoice(body);
  const req = {
    subject,
    w: dim(body.w, 1000),
    h: dim(body.h, 750),
    px: Math.max(0, Math.min(4000, Math.round(Number(body.px)) || 0)),
    color: str(body.color, 40),
    image,
    provider,
    model: choice.model,
    // ("deep" in Settings: more thought on it)
    effort: choice.effort || (body.deep === true ? "high" : undefined),
  };
  return ndjson(meter, (write) => artistDraw(env, req, {
    write: (obj) => {
      if (obj.t === "end" && obj.usage) meter.calls.push({ provider: obj.provider, model: obj.model, usage: obj.usage });
      return write(obj);
    },
    fetchImpl: deps.fetch,
  }, deps));
}

/** POST /api/build: {subject, focus?, image? (what they're looking at, a JPEG), provider?, model?, effort?, deep?} → a
 *  3D model as it's written: {t:"meta"}, {t:"part"} each, {t:"end"} (src/builder.js) */
async function buildModel(request, env, deps, meter = { calls: [] }) {
  const { body, error } = await readJson(request, 700 * 1024);
  if (error) return fail(error === "too_large" ? 413 : 400, error);
  const str = (v, n) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");
  const subject = str(body.subject, 300);
  if (!subject) return fail(400, "no_subject");
  const provider = body.provider === "claude" || body.provider === "gemini" ? body.provider : "";
  if (!buildProvider(env, provider) && !deps.claudeBuild && !deps.geminiBuild) return fail(503, "no_builder", { message: "No model API key is set on the server." });
  const image = typeof body.image === "string" && /^[A-Za-z0-9+/=]+$/.test(body.image.slice(0, 2000)) && body.image.length < 600 * 1024 ? body.image : undefined;
  const choice = claudeChoice(body);
  const req = {
    subject,
    focus: str(body.focus, 200),
    show: str(body.show, 200),
    target: str(body.target, 100),
    xray: Array.isArray(body.xray) && body.xray.length === 4 && body.xray.every((n) => Number.isFinite(n) && n >= 0 && n <= 1000) ? body.xray : null,
    image,
    provider,
    model: choice.model,
    effort: choice.effort || (body.deep === true ? "high" : undefined),
  };
  return ndjson(meter, (write) => builderBuild(env, req, {
    write: (obj) => {
      if (obj.t === "end" && obj.usage) meter.calls.push({ provider: obj.provider, model: obj.model, usage: obj.usage });
      return write(obj);
    },
    fetchImpl: deps.fetch,
  }, deps));
}

/** POST /api/say: {text, voice} → spoken MP3 (ElevenLabs) */
async function say(request, env, deps, meter = {}) {
  const { body, error } = await readJson(request, 8 * 1024);
  if (error) return fail(400, error);
  const text = typeof body.text === "string" ? body.text.trim().slice(0, 600) : "";
  if (!text) return fail(400, "no_text");
  meter.ttsChars = text.length;
  try {
    const pcm = body.format === "pcm";
    const res = await elevenSay(env, { text, voice: body.voice, format: pcm ? "pcm" : "mp3" }, deps.fetch);
    return new Response(res.body, { headers: { "content-type": pcm ? "audio/pcm;rate=24000" : "audio/mpeg", ...SECURITY_HEADERS } });
  } catch (err) {
    return fail(err instanceof VoiceError ? err.status : 502, "say_failed", { message: String(err?.message || err).slice(0, 300) });
  }
}

/** POST /api/stt-token: a single-use token for ElevenLabs' realtime speech-to-text (the phone streams to it directly) */
async function sttToken(env, deps, meter = {}) {
  // (a realtime transcription runs while the button's held: 30 s at most)
  meter.sttSeconds = 30;
  try {
    return json(await elevenSttToken(env, deps.fetch));
  } catch (err) {
    return fail(err instanceof VoiceError ? err.status : 502, "stt_token_failed", { message: String(err?.message || err).slice(0, 300) });
  }
}

/** POST /api/listen?lang=…: a clip of speech (audio/wav) → its words (ElevenLabs) */
async function listen(request, env, deps, meter = {}) {
  const type = (request.headers.get("content-type") || "").split(";")[0];
  if (!/^audio\/(wav|x-wav|webm|mp4|mpeg|ogg)$/.test(type)) return fail(415, "not_audio");
  const len = Number(request.headers.get("content-length") || 0);
  if (len > 2 * 1024 * 1024) return fail(413, "too_large");
  const audio = await request.arrayBuffer();
  if (!audio.byteLength || audio.byteLength > 2 * 1024 * 1024) return fail(audio.byteLength ? 413 : 400, audio.byteLength ? "too_large" : "no_audio");
  const lang = new URL(request.url).searchParams.get("lang") || "";
  // (how long it is: a 16 kHz 16-bit WAV's samples, else roughly by its size)
  meter.sttSeconds = type === "audio/wav" || type === "audio/x-wav" ? Math.max(0, audio.byteLength - 44) / 32000 : audio.byteLength / 16000;
  try {
    return json(await elevenListen(env, { audio, type, lang: LANG_RE.test(lang) ? lang : "" }, deps.fetch));
  } catch (err) {
    return fail(err instanceof VoiceError ? err.status : 502, "listen_failed", { message: String(err?.message || err).slice(0, 300) });
  }
}

const hostOf = (origin) => {
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
};

/** The Worker, with its outside calls injectable for tests */
export function makeWorker(deps = {}) {
  const d = { fetch: (...a) => fetch(...a), providers: PROVIDERS, ...deps };
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      if (!url.pathname.startsWith("/api/")) {
        if (env.ASSETS) return env.ASSETS.fetch(request);
        return new Response("Not found", { status: 404 });
      }
      const route = { "/api/session": "session", "/api/live-token": "token", "/api/ask": "ask", "/api/turn": "turn", "/api/check": "check", "/api/say": "say", "/api/listen": "listen", "/api/stt-token": "stt", "/api/ping": "ping", "/api/point": "point", "/api/draw": "draw", "/api/build": "build" }[url.pathname];
      if (!route) return fail(404, "not_found");
      const method = route === "session" ? "GET" : "POST";
      if (request.method !== method) return fail(405, "method_not_allowed", {}, { allow: method });
      // only from this site (a browser sends Origin on POSTs; none at all is a script, which still needs the code).
      // The host is what's compared: behind a tunnel or proxy the page is https while the request arrives as http.
      const origin = request.headers.get("origin");
      if (origin && hostOf(origin) !== url.host) return fail(403, "wrong_origin");
      if (!env.ACCESS_CODE) return fail(503, "not_configured", { message: "ACCESS_CODE is not set on the server." });
      const given = request.headers.get("x-access-code") || "";
      const codes = String(env.ACCESS_CODE).split(",").map((c) => c.trim()).filter(Boolean);
      if (!codes.some((c) => sameCode(given, c))) return fail(401, "bad_code");
      const lim = await limited(env, route, clientIp(request));
      if (!lim.ok) return fail(429, "rate_limited", { retryAfter: lim.retryAfter }, { "retry-after": String(lim.retryAfter) });
      // the day's spending for this code: what's paid for stops at the cap
      const key = codeKey(given);
      const paid = route !== "session" && route !== "ping";
      if (paid) {
        const cap = await overCap(env, key);
        if (cap.over) return fail(429, "daily_cap", { message: "Today's spending limit for this access code is used up. It starts again at midnight UTC.", spent: +cap.spent.toFixed(4), cap: cap.cap });
      }
      // what this request uses, added to the day's spend once it's done (a streamed turn: when its stream ends)
      const meter = { calls: [], ttsChars: 0, sttSeconds: 0, liveMinutes: 0, deferred: false, settled: false };
      meter.settle = () => {
        if (meter.settled) return;
        meter.settled = true;
        return addSpend(env, key, costOf(meter, PRICES.geminiLive?.perMinute));
      };
      try {
        if (route === "session") {
          return json({
            ok: true,
            live: !!env.GEMINI_API_KEY, // Gemini Live
            claude: !!env.ANTHROPIC_API_KEY, // Claude live
            elevenlabs: !!env.ELEVENLABS_API_KEY,
            providers: providersAvailable(env),
            sessionMs: sessionMinutes(env) * 60000,
            voices: LIVE_VOICES,
            elevenVoices: ELEVEN_VOICES.map(([id, name]) => ({ id, name })),
            claudeModel: modelFor("plan", env).model,
            claudeEffort: modelFor("plan", env).effort,
            jobs: Object.fromEntries(Object.keys(JOB_DEFAULTS).map((job) => [job, modelFor(job, env)])),
            // what finds targets precisely, and when it's asked
            pointing: { provider: pointProvider(env), passes: env.POINT_PASSES === "one" ? "one" : "two" },
            // who draws what's asked for (the artist), if anyone
            artist: drawProvider(env) || (d.claudeDraw ? "claude" : null),
            builder: buildProvider(env) || (d.claudeBuild ? "claude" : null),
            spend: await overCap(env, codeKey(given)).then((c) => ({ today: +c.spent.toFixed(4), cap: c.cap })),
          });
        }
        // (warms the connection the moment the talk button's pressed)
        if (route === "ping") return json({ ok: true });
        const handlers = {
          token: () => liveToken(request, env, d.fetch, meter),
          turn: () => turn(request, env, d, meter),
          check: () => check(request, env, d, meter),
          say: () => say(request, env, d, meter),
          listen: () => listen(request, env, d, meter),
          stt: () => sttToken(env, d, meter),
          point: () => point(request, env, d, meter),
          draw: () => drawArt(request, env, d, meter),
          build: () => buildModel(request, env, d, meter),
          ask: () => ask(request, env, d, meter),
        };
        const res = await handlers[route]();
        if (!meter.deferred) await meter.settle();
        return res;
      } catch (err) {
        return fail(500, "server_error", { message: String(err?.message || err).slice(0, 200) });
      }
    },
  };
}

export default makeWorker();
