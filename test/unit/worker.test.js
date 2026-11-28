import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { claude, gemini, ProviderError } from "../../src/providers.js";
import { LIVE_TOOLS, liveSetup } from "../../src/prompts.js";
import { allow, makeWorker, resetLimits, sameCode } from "../../src/worker.js";

const ENV = { ACCESS_CODE: "secret-code", GEMINI_API_KEY: "g-key", ANTHROPIC_API_KEY: "a-key", GEMINI_LIVE_MODEL: "gemini-live-test" };
const IMG = Buffer.from("fake jpeg bytes").toString("base64");
const ANSWER = { say: "Hi", caution: null, need_view: null, steps: [{ text: "Do it", done_when: "", marks: [] }] };

function req(path, { method = "POST", code = "secret-code", body, headers = {} } = {}) {
  return new Request(`https://showme.example${path}`, {
    method,
    headers: { "content-type": "application/json", ...(code ? { "x-access-code": code } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}
const askBody = (extra = {}) => ({ image: IMG, width: 1024, height: 768, question: "what is this?", ...extra });

beforeEach(() => resetLimits());

test("access codes compare equal only when equal", () => {
  assert.ok(sameCode("abc", "abc"));
  assert.ok(!sameCode("abc", "abd"));
  assert.ok(!sameCode("abc", "abcd"));
  assert.ok(!sameCode("", "abc"));
  assert.ok(!sameCode(undefined, "abc"));
});

test("every /api route needs the access code", async () => {
  const w = makeWorker({ providers: { gemini: async () => ANSWER } });
  for (const [path, method] of [["/api/session", "GET"], ["/api/ask", "POST"], ["/api/live-token", "POST"]]) {
    const none = await w.fetch(req(path, { method, code: null, body: method === "POST" ? {} : undefined }), ENV);
    assert.equal(none.status, 401, path);
    const wrong = await w.fetch(req(path, { method, code: "nope", body: method === "POST" ? {} : undefined }), ENV);
    assert.equal(wrong.status, 401, path);
  }
  const ok = await w.fetch(req("/api/session", { method: "GET" }), ENV);
  assert.equal(ok.status, 200);
  const session = await ok.json();
  assert.deepEqual({ ...session, voices: undefined }, { ok: true, live: true, providers: ["gemini", "claude"], sessionMs: 300000, voices: undefined });
  assert.ok(session.voices.includes("Puck"));
});

test("without ACCESS_CODE the API refuses everything", async () => {
  const w = makeWorker();
  const res = await w.fetch(req("/api/session", { method: "GET" }), { GEMINI_API_KEY: "x" });
  assert.equal(res.status, 503);
});

test("other origins, wrong methods and unknown routes are refused", async () => {
  const w = makeWorker({ providers: { gemini: async () => ANSWER } });
  assert.equal((await w.fetch(req("/api/ask", { body: askBody(), headers: { origin: "https://evil.example" } }), ENV)).status, 403);
  assert.equal((await w.fetch(req("/api/ask", { method: "GET" }), ENV)).status, 405);
  assert.equal((await w.fetch(req("/api/nope", { method: "GET" }), ENV)).status, 404);
  assert.equal((await w.fetch(req("/api/ask", { body: askBody(), headers: { origin: "https://showme.example" } }), ENV)).status, 200);
});

test("non-API requests go to the static assets", async () => {
  const w = makeWorker();
  const res = await w.fetch(req("/index.html", { method: "GET" }), { ...ENV, ASSETS: { fetch: async () => new Response("page") } });
  assert.equal(await res.text(), "page");
});

test("/api/ask: validates the photo", async () => {
  const w = makeWorker({ providers: { gemini: async () => ANSWER } });
  assert.equal((await w.fetch(req("/api/ask", { body: "{not json" }), ENV)).status, 400);
  assert.equal((await w.fetch(req("/api/ask", { body: askBody({ image: "" }) }), ENV)).status, 400);
  assert.equal((await w.fetch(req("/api/ask", { body: askBody({ image: "<script>" }) }), ENV)).status, 400);
  assert.equal((await w.fetch(req("/api/ask", { body: askBody({ width: 0 }) }), ENV)).status, 400);
  const big = "A".repeat(Math.ceil((1.6 * 1024 * 1024 * 4) / 3));
  assert.equal((await w.fetch(req("/api/ask", { body: askBody({ image: big }) }), ENV)).status, 413);
});

test("/api/ask: asks the chosen provider, and the other once when it fails", async () => {
  const calls = [];
  const providers = {
    gemini: async (env, r) => {
      calls.push(["gemini", r]);
      throw new ProviderError("gemini", "boom");
    },
    claude: async (env, r) => {
      calls.push(["claude", r]);
      return ANSWER;
    },
  };
  const w = makeWorker({ providers });
  const res = await w.fetch(req("/api/ask", { body: askBody({ history: [{ q: "a", a: "b" }, { bad: 1 }], lang: "en-CA" }) }), ENV);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.provider, "claude");
  assert.equal(data.fellBackFrom, "gemini");
  assert.deepEqual(calls.map((c) => c[0]), ["gemini", "claude"]);
  assert.deepEqual(calls[0][1].history, [{ q: "a", a: "b" }]);
  assert.equal(calls[0][1].lang, "en-CA");

  // both failing is a 502 naming both
  const w2 = makeWorker({ providers: { gemini: providers.gemini, claude: async () => { throw new ProviderError("claude", "nope"); } } });
  const res2 = await w2.fetch(req("/api/ask", { body: askBody() }), ENV);
  assert.equal(res2.status, 502);
  assert.match((await res2.json()).message, /gemini: boom.*claude: nope/);

  // asking for claude asks claude first; with no Anthropic key, only gemini
  calls.length = 0;
  await w.fetch(req("/api/ask", { body: askBody({ provider: "claude" }) }), ENV);
  assert.deepEqual(calls.map((c) => c[0]), ["claude"]);
  calls.length = 0;
  await w.fetch(req("/api/ask", { body: askBody({ provider: "claude" }) }), { ...ENV, ANTHROPIC_API_KEY: "" });
  assert.deepEqual(calls.map((c) => c[0]), ["gemini"]);
});

test("/api/ask is rate limited per client", async () => {
  const w = makeWorker({ providers: { gemini: async () => ANSWER } });
  let last;
  for (let i = 0; i < 31; i++) last = await w.fetch(req("/api/ask", { body: askBody(), headers: { "cf-connecting-ip": "1.2.3.4" } }), ENV);
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers.get("retry-after")) > 0);
  // another client isn't affected
  const other = await w.fetch(req("/api/ask", { body: askBody(), headers: { "cf-connecting-ip": "5.6.7.8" } }), ENV);
  assert.equal(other.status, 200);
});

test("the rate limiter's window slides", () => {
  const lim = { max: 2, windowMs: 1000 };
  assert.ok(allow("k", lim, 0).ok);
  assert.ok(allow("k", lim, 10).ok);
  assert.ok(!allow("k", lim, 20).ok);
  assert.ok(allow("k", lim, 1001).ok);
});

test("/api/live-token mints a one-use token with the whole setup locked in", async () => {
  let sent;
  const fetchStub = async (url, init) => {
    sent = { url, init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ name: "auth_tokens/abc123" }), { headers: { "content-type": "application/json" } });
  };
  const w = makeWorker({ fetch: fetchStub });
  const res = await w.fetch(req("/api/live-token", { body: { handle: "resume-me_1", lang: "fr-CA" } }), ENV);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(sent.url, "https://generativelanguage.googleapis.com/v1alpha/auth_tokens");
  assert.equal(sent.init.headers["x-goog-api-key"], "g-key");
  assert.equal(sent.body.uses, 1);
  assert.ok(Date.parse(sent.body.newSessionExpireTime) > Date.now());
  assert.ok(Date.parse(sent.body.expireTime) > Date.parse(sent.body.newSessionExpireTime));
  assert.equal(sent.body.bidiGenerateContentSetup.model, "models/gemini-live-test");
  assert.deepEqual(sent.body.bidiGenerateContentSetup.sessionResumption, { handle: "resume-me_1" });
  assert.match(sent.body.bidiGenerateContentSetup.systemInstruction.parts[0].text, /fr-CA/);
  assert.equal(data.token, "auth_tokens/abc123");
  assert.match(data.wsUrl, /^wss:\/\/generativelanguage\.googleapis\.com\/ws\/.*BidiGenerateContentConstrained$/);
  assert.deepEqual(data.setup, sent.body.bidiGenerateContentSetup);
  // the API key itself never goes back to the phone
  assert.ok(!JSON.stringify(data).includes("g-key"));
  // a handle that isn't one is ignored
  await w.fetch(req("/api/live-token", { body: { handle: "bad handle with spaces <>" } }), ENV);
  assert.deepEqual(sent.body.bidiGenerateContentSetup.sessionResumption, {});
});

test("/api/live-token: a chosen voice and language are locked in; anything else falls back", async () => {
  let sent;
  const w = makeWorker({ fetch: async (url, init) => ((sent = JSON.parse(init.body)), new Response(JSON.stringify({ name: "auth_tokens/x" }))) });
  await w.fetch(req("/api/live-token", { body: { voice: "Kore", lang: "ur-PK", strict: true } }), ENV);
  const setup = sent.bidiGenerateContentSetup;
  assert.equal(setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Kore");
  assert.match(setup.systemInstruction.parts[0].text, /Always speak .*\(ur-PK\)/);
  await w.fetch(req("/api/live-token", { body: { voice: "<script>", lang: "en-US" } }), { ...ENV, LIVE_VOICE: "Charon" });
  assert.equal(sent.bidiGenerateContentSetup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Charon");
  assert.match(sent.bidiGenerateContentSetup.systemInstruction.parts[0].text, /device language is .*\(en-US\); use it unless/);
});

test("/api/ask passes a chosen language to the provider", async () => {
  let got;
  const w = makeWorker({ providers: { gemini: async (env, r) => ((got = r), ANSWER) } });
  await w.fetch(req("/api/ask", { body: askBody({ lang: "fr-FR", strict: true }) }), ENV);
  assert.equal(got.lang, "fr-FR");
  assert.equal(got.strict, true);
  await w.fetch(req("/api/ask", { body: askBody({ strict: true }) }), ENV);
  assert.equal(got.strict, false); // (strict needs a language)
});

test("/api/live-token without a Gemini key, or when Gemini refuses", async () => {
  const w = makeWorker({ fetch: async () => new Response("quota", { status: 429 }) });
  assert.equal((await w.fetch(req("/api/live-token", { body: {} }), { ...ENV, GEMINI_API_KEY: "" })).status, 503);
  const res = await w.fetch(req("/api/live-token", { body: {} }), ENV);
  assert.equal(res.status, 502);
  assert.equal((await res.json()).error, "token_failed");
});

test("the live setup: audio out, transcripts, resumption, compression, the six tools", () => {
  const s = liveSetup({ model: "m", voice: "Kore" });
  assert.equal(s.model, "models/m");
  assert.deepEqual(s.generationConfig.responseModalities, ["AUDIO"]);
  assert.equal(s.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Kore");
  assert.deepEqual(s.inputAudioTranscription, {});
  assert.deepEqual(s.outputAudioTranscription, {});
  assert.ok(s.contextWindowCompression.slidingWindow);
  assert.deepEqual(s.sessionResumption, {});
  assert.deepEqual(s.tools[0].functionDeclarations.map((f) => f.name), ["set_steps", "point_at", "step_done", "need_view", "caution", "clear_marks"]);
  assert.equal(liveSetup({ model: "models/x" }).model, "models/x");
  const point = LIVE_TOOLS.find((t) => t.name === "point_at");
  assert.deepEqual(point.parameters.properties.marks.items.properties.kind.enum, ["arrow", "circle", "box"]);
});

test("gemini(): asks for JSON in its own convention and normalises it", async () => {
  let sent;
  const fetchStub = async (url, init) => {
    sent = { url, init, body: JSON.parse(init.body) };
    const answer = { say: "That's the port.", caution: "", need_view: "", steps: [{ text: "Plug in", done_when: "plugged", marks: [{ kind: "arrow", label: "HDMI", point: [500, 250], box: [] }] }] };
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "thinking…", thought: true }, { text: JSON.stringify(answer) }] } }] }));
  };
  const a = await gemini({ GEMINI_API_KEY: "k", GEMINI_MODEL: "gm" }, { image: IMG, width: 10, height: 10, question: "q" }, fetchStub);
  assert.match(sent.url, /models\/gm:generateContent$/);
  assert.equal(sent.init.headers["x-goog-api-key"], "k");
  assert.equal(sent.body.generationConfig.responseMimeType, "application/json");
  assert.equal(sent.body.contents[0].parts[0].inlineData.data, IMG);
  assert.deepEqual(a.steps[0].marks[0], { kind: "arrow", x: 0.25, y: 0.5, w: 0, h: 0, label: "HDMI" });
  assert.equal(a.caution, null);
  await assert.rejects(gemini({ GEMINI_API_KEY: "k" }, { image: IMG }, async () => new Response("no", { status: 500 })), ProviderError);
});

test("claude(): structured output in pixels, normalised; a refusal or two bad answers is an error", async () => {
  const calls = [];
  const fake = (replies) => {
    let i = 0;
    const create = async (params) => {
      calls.push(params);
      return replies[Math.min(i++, replies.length - 1)];
    };
    return { messages: { create }, beta: { messages: { create } } };
  };
  const good = { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ say: "ok", caution: "", need_view: "", steps: [{ text: "Press", done_when: "", marks: [{ kind: "circle", label: "Reset", point: [], box: [100, 100, 300, 200] }] }] }) }] };
  const a = await claude({ CLAUDE_MODEL: "claude-sonnet-5-5" }, { image: IMG, width: 400, height: 400, question: "q" }, fake([good]));
  assert.deepEqual(a.steps[0].marks[0], { kind: "circle", x: 0.5, y: 0.375, w: 0.5, h: 0.25, label: "Reset" });
  const p = calls[0];
  assert.equal(p.model, "claude-sonnet-5-5");
  assert.equal(p.output_config.format.type, "json_schema");
  assert.equal(p.fallbacks, "default");
  assert.deepEqual(p.betas, ["server-side-fallback-2026-07-01"]);
  assert.equal(p.messages[0].content[0].source.data, IMG);
  assert.ok(!("temperature" in p) && !("thinking" in p));

  // a non-JSON answer is retried once
  calls.length = 0;
  const b = await claude({}, { image: IMG, width: 400, height: 400 }, fake([{ stop_reason: "end_turn", content: [{ type: "text", text: "oops" }] }, good]));
  assert.equal(calls.length, 2);
  assert.equal(b.say, "ok");
  await assert.rejects(claude({}, { image: IMG, width: 1, height: 1 }, fake([{ stop_reason: "refusal", content: [] }])), /declined/);
  await assert.rejects(claude({}, { image: IMG, width: 1, height: 1 }, fake([{ stop_reason: "end_turn", content: [{ type: "text", text: "nope" }] }])), /wasn't JSON/);
  // the fallback can be turned off
  calls.length = 0;
  await claude({ CLAUDE_FALLBACKS: "off" }, { image: IMG, width: 400, height: 400 }, fake([good]));
  assert.ok(!("fallbacks" in calls[0]));
});
