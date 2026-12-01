import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { claude, claudeTurn, gemini, ProviderError } from "../../src/providers.js";
import { LIVE_TOOLS, liveSetup } from "../../src/prompts.js";
import { allow, makeWorker, resetLimits, sameCode } from "../../src/worker.js";
import { codeKey, costOf, resetSpend, spentToday } from "../../src/spend.js";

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
  for (const [path, method] of [["/api/session", "GET"], ["/api/ask", "POST"], ["/api/live-token", "POST"], ["/api/turn", "POST"], ["/api/check", "POST"], ["/api/say", "POST"], ["/api/listen", "POST"]]) {
    const none = await w.fetch(req(path, { method, code: null, body: method === "POST" ? {} : undefined }), ENV);
    assert.equal(none.status, 401, path);
    const wrong = await w.fetch(req(path, { method, code: "nope", body: method === "POST" ? {} : undefined }), ENV);
    assert.equal(wrong.status, 401, path);
  }
  const ok = await w.fetch(req("/api/session", { method: "GET" }), ENV);
  assert.equal(ok.status, 200);
  const session = await ok.json();
  assert.equal(session.ok, true);
  assert.equal(session.live, true);
  assert.equal(session.claude, true);
  assert.equal(session.elevenlabs, false);
  assert.deepEqual(session.providers, ["gemini", "claude"]);
  assert.ok(session.voices.includes("Puck"));
  assert.ok(session.elevenVoices.length >= 3);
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
  // behind a tunnel: the page is https, the request arrives as http, the host is the same
  const viaTunnel = new Request("http://showme.example/api/ask", { method: "POST", headers: { "content-type": "application/json", "x-access-code": "secret-code", origin: "https://showme.example" }, body: JSON.stringify(askBody()) });
  assert.equal((await w.fetch(viaTunnel, ENV)).status, 200);
  assert.equal((await w.fetch(req("/api/ask", { body: askBody(), headers: { origin: "not a url" } }), ENV)).status, 403);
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

test("the live setup: audio out, transcripts, resumption, compression, the thirteen tools", () => {
  const s = liveSetup({ model: "m", voice: "Kore" });
  assert.equal(s.model, "models/m");
  assert.deepEqual(s.generationConfig.responseModalities, ["AUDIO"]);
  assert.equal(s.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Kore");
  assert.deepEqual(s.inputAudioTranscription, {});
  assert.deepEqual(s.outputAudioTranscription, {});
  assert.ok(s.contextWindowCompression.slidingWindow);
  assert.deepEqual(s.sessionResumption, {});
  assert.deepEqual(s.tools[0].functionDeclarations.map((f) => f.name), ["set_steps", "point_at", "step_done", "step_check", "write", "label", "draw", "build_model", "xray", "model_view", "need_view", "caution", "clear_marks"]);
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
  assert.deepEqual(a.steps[0].marks[0], { kind: "arrow", x: 0.25, y: 0.5, w: 0, h: 0, label: "HDMI", point: [0.25, 0.5], box: null });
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
  const a = await claude({ CLAUDE_SNAPSHOT_MODEL: "claude-sonnet-5-5" }, { image: IMG, width: 400, height: 400, question: "q" }, fake([good]));
  assert.deepEqual(a.steps[0].marks[0], { kind: "circle", x: 0.5, y: 0.375, w: 0.5, h: 0.25, label: "Reset", point: [0.5, 0.375], box: [0.25, 0.25, 0.75, 0.5] });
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

// ------------------------------------------------------------------ Claude live and ElevenLabs

const fakeClaude = (reply) => {
  const calls = [];
  const create = async (p) => (calls.push(p), { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(reply) }] });
  return { calls, messages: { create }, beta: { messages: { create } } };
};

test("claudeTurn: Claude's answer in pixels becomes the same tool calls Gemini Live makes", async () => {
  const c = fakeClaude({
    say: "Plug it in here.",
    steps: [{ text: "Plug the HDMI cable in", done_when: "the plug is in" }, { text: "Press Input", done_when: "the menu shows" }],
    point: { step: 1, marks: [{ kind: "arrow", label: "HDMI port", point: [200, 300], box: [] }, { kind: "circle", label: "Input", point: [], box: [100, 100, 300, 200] }] },
    step_done: 0, need_view: "", caution: "Unplug it first.", clear_marks: false,
  });
  const out = await claudeTurn({ CLAUDE_MODEL: "claude-sonnet-5-5" }, { image: IMG, width: 400, height: 400, said: "how do I connect this?", steps: [], current: 0, history: [] }, c);
  assert.equal(out.say, "Plug it in here.");
  assert.deepEqual(out.actions.map((a) => a.name), ["caution", "set_steps", "point_at"]);
  const point = out.actions.find((a) => a.name === "point_at").args;
  assert.equal(point.step, 1);
  assert.deepEqual(point.marks[0], { kind: "arrow", label: "HDMI port", point: [750, 500] });
  assert.deepEqual(point.marks[1], { kind: "circle", label: "Input", point: [375, 500], box: [250, 250, 500, 750] });
  const p = c.calls[0];
  assert.equal(p.output_config.format.type, "json_schema");
  assert.match(p.system[0].text, /showme/);
  assert.match(p.messages[0].content[1].text, /400 x 400 pixels[\s\S]*Now: how do I connect this\?/);
  // a step done, a view needed, marks cleared
  const c2 = fakeClaude({ say: "Nice.", steps: [], point: { step: 0, marks: [] }, step_done: 2, need_view: "Show me the TV", caution: "", clear_marks: true });
  const out2 = await claudeTurn({}, { image: IMG, width: 10, height: 10, steps: [{ text: "a" }, { text: "b" }], current: 1 }, c2);
  assert.deepEqual(out2.actions, [{ name: "step_done", args: { step: 2 } }, { name: "need_view", args: { instruction: "Show me the TV" } }, { name: "clear_marks", args: {} }]);
});

test("/api/turn and /api/check go to Claude with a cleaned request", async () => {
  let got;
  const w = makeWorker({
    claudeTurn: async (env, r) => ((got = r), { say: "hi", actions: [] }),
    claudeCheck: async (env, r) => ((got = r), { status: "wrong", what_is_off: "That's USB-C.", confidence: 0.9 }),
  });
  const t = await w.fetch(req("/api/turn", { body: { stream: false, image: IMG, width: 320, height: 640, said: "x".repeat(900), steps: [{ text: "s1", done_when: "d1" }, { bad: 1 }], current: 7, history: [{ who: "user", text: "q" }], lang: "fr-FR", strict: true } }), ENV);
  assert.equal(t.status, 200);
  assert.equal((await t.json()).say, "hi");
  assert.equal(got.said.length, 500);
  assert.deepEqual(got.steps, [{ text: "s1", done_when: "d1", common_mistakes: [] }]);
  assert.equal(got.current, 0);
  assert.equal(got.strict, true);
  const c = await w.fetch(req("/api/check", { body: { image: IMG, width: 320, height: 640, step: { text: "s1", done_when: "d1", common_mistakes: ["m1", 4] }, target: "HDMI port" } }), ENV);
  assert.deepEqual(await c.json(), { status: "wrong", what_is_off: "That's USB-C.", confidence: 0.9 });
  assert.deepEqual(got.step, { text: "s1", done_when: "d1", common_mistakes: ["m1"], target: "HDMI port" });
  assert.equal(got.thumb, undefined);
  assert.equal(got.before, undefined);
  // the close-up from when the step began goes along; something that isn't a picture doesn't
  await w.fetch(req("/api/check", { body: { image: IMG, width: 320, height: 640, step: { text: "s1", done_when: "d1" }, thumb: IMG, before: IMG } }), ENV);
  assert.equal(got.before, IMG);
  await w.fetch(req("/api/check", { body: { image: IMG, width: 320, height: 640, step: { text: "s1", done_when: "d1" }, before: "<script>" } }), ENV);
  assert.equal(got.before, undefined);
  assert.equal((await w.fetch(req("/api/check", { body: { image: IMG, width: 320, height: 640, step: { text: "s1" } } }), ENV)).status, 400);
  assert.equal((await w.fetch(req("/api/turn", { body: { image: IMG, width: 0, height: 1 } }), ENV)).status, 400);
  assert.equal((await makeWorker().fetch(req("/api/turn", { body: { image: IMG, width: 1, height: 1 } }), { ...ENV, ANTHROPIC_API_KEY: "" })).status, 503);
});

test("/api/say streams ElevenLabs' MP3; /api/listen sends the clip and returns the words", async () => {
  const sent = [];
  const fetchStub = async (url, init) => {
    sent.push({ url, init });
    if (url.includes("text-to-speech")) return new Response(new Uint8Array([0xff, 0xfb, 1, 2]), { headers: { "content-type": "audio/mpeg" } });
    return new Response(JSON.stringify({ text: " how do I connect this? ", language_code: "eng" }));
  };
  const w = makeWorker({ fetch: fetchStub });
  const env = { ...ENV, ELEVENLABS_API_KEY: "el-key" };
  const s1 = await w.fetch(req("/api/say", { body: { text: "Plug it in here.", voice: "JBFqnCBsd6RMkjVDRZzb" } }), env);
  assert.equal(s1.status, 200);
  assert.equal(s1.headers.get("content-type"), "audio/mpeg");
  assert.equal((await s1.arrayBuffer()).byteLength, 4);
  assert.match(sent[0].url, /\/v1\/text-to-speech\/JBFqnCBsd6RMkjVDRZzb\/stream\?output_format=mp3_44100_128$/);
  assert.equal(sent[0].init.headers["xi-api-key"], "el-key");
  assert.equal(JSON.parse(sent[0].init.body).model_id, "eleven_flash_v2_5");
  // an unknown voice falls back to the first
  await w.fetch(req("/api/say", { body: { text: "hi", voice: "../../admin" } }), env);
  assert.match(sent[1].url, /21m00Tcm4TlvDq8ikWAM/);
  const wav = new Uint8Array(44 + 3200);
  const l1 = await w.fetch(new Request("https://showme.example/api/listen?lang=en-CA", { method: "POST", headers: { "x-access-code": "secret-code", "content-type": "audio/wav" }, body: wav }), env);
  assert.deepEqual(await l1.json(), { text: "how do I connect this?", language: "eng" });
  const form = sent[2].init.body;
  assert.equal(form.get("model_id"), "scribe_v2");
  assert.equal(form.get("language_code"), "en");
  assert.equal((await form.get("file").arrayBuffer()).byteLength, wav.byteLength);
  // without a key, or not audio
  assert.equal((await w.fetch(req("/api/say", { body: { text: "hi" } }), ENV)).status, 503);
  assert.equal((await w.fetch(new Request("https://showme.example/api/listen", { method: "POST", headers: { "x-access-code": "secret-code", "content-type": "text/plain" }, body: "x" }), env)).status, 415);
});

test("a chosen Claude model and effort reach Claude; anything else is ignored", async () => {
  const c = fakeClaude({ say: "ok", steps: [], point: { step: 0, marks: [] }, step_done: 0, need_view: "", caution: "", clear_marks: false });
  const w = makeWorker({ claude: c });
  await w.fetch(req("/api/turn", { body: { image: IMG, width: 10, height: 10, said: "hi", model: "claude-opus-5-5", effort: "high" } }), ENV);
  assert.equal(c.calls[0].model, "claude-opus-5-5");
  assert.equal(c.calls[0].output_config.effort, "high");
  await w.fetch(req("/api/turn", { body: { image: IMG, width: 10, height: 10, said: "hi", model: "gpt-5; drop", effort: "extreme" } }), { ...ENV, CLAUDE_MODEL: "claude-sonnet-5-5", CLAUDE_EFFORT: "medium" });
  assert.equal(c.calls[1].model, "claude-sonnet-5-5");
  assert.equal(c.calls[1].output_config.effort, "medium");
  // the check uses the chosen model, always at low effort
  const cc = fakeClaude({ status: "done", what_is_off: "", confidence: 0.9 });
  await makeWorker({ claude: cc }).fetch(req("/api/check", { body: { image: IMG, width: 10, height: 10, step: { text: "a", done_when: "b" }, model: "claude-haiku-5-5", effort: "max" } }), ENV);
  assert.equal(cc.calls[0].model, "claude-haiku-5-5");
  assert.equal(cc.calls[0].output_config.effort, "low");
  // snapshot answers too
  const cs = fakeClaude({ say: "hi", caution: "", need_view: "", steps: [] });
  let got;
  const ws = makeWorker({ providers: { claude: (env, r) => ((got = r), claude(env, r, cs)) } });
  await ws.fetch(req("/api/ask", { body: askBody({ provider: "claude", model: "claude-opus-5-5", effort: "xhigh" }) }), ENV);
  assert.equal(cs.calls[0].model, "claude-opus-5-5");
  assert.equal(cs.calls[0].output_config.effort, "xhigh");
  assert.equal(got.model, "claude-opus-5-5");
});

test("claudeCheck: the step, its mistakes and target go in the prompt; the verdict comes back cleaned", async () => {
  const { claudeCheck } = await import("../../src/providers.js");
  const c = fakeClaude({ status: "wrong", what_is_off: "  That's the USB-C port.  ", confidence: 92 });
  const v = await claudeCheck({}, { image: IMG, width: 10, height: 10, step: { text: "Plug in HDMI", done_when: "the plug is in", common_mistakes: ["in the USB-C port"], target: "HDMI port" } }, c);
  assert.deepEqual({ ...v, usage: undefined }, { status: "wrong", what_is_off: "That's the USB-C port.", confidence: 0.92, model: "claude-haiku-5-5", usage: undefined });
  const text = c.calls[0].messages[0].content[1].text;
  assert.match(text, /Plug in HDMI.*target: HDMI port/);
  assert.match(text, /Common mistakes: in the USB-C port/);
  // Haiku, no extended thinking, a short answer, the fixed part as a cached system prompt
  assert.equal(c.calls[0].model, "claude-haiku-5-5");
  assert.deepEqual(c.calls[0].thinking, { type: "disabled" });
  assert.equal(c.calls[0].max_tokens, 300);
  assert.equal(c.calls[0].system[0].cache_control.type, "ephemeral");
  // a close-up and a thumbnail: the thumbnail first
  const c2 = fakeClaude({ status: "done", what_is_off: "", confidence: 0.9 });
  await claudeCheck({}, { image: "CROP", thumb: "THUMB", width: 10, height: 10, step: { text: "a", done_when: "b" } }, c2);
  assert.deepEqual(c2.calls[0].messages[0].content.slice(0, 2).map((x) => x.source.data), ["THUMB", "CROP"]);
  // with the target as it was when the step began: the whole frame, then before, then now; and which is which, in words
  const c5 = fakeClaude({ status: "done", what_is_off: "", confidence: 0.95 });
  await claudeCheck({}, { image: "CROP", thumb: "THUMB", before: "BEFORE", width: 10, height: 10, step: { text: "a", done_when: "b" } }, c5);
  const parts = c5.calls[0].messages[0].content;
  assert.deepEqual(parts.slice(0, 3).map((x) => x.source.data), ["THUMB", "BEFORE", "CROP"]);
  assert.match(parts[3].text, /pictures, in order: the whole frame now; the target when this step began \(before\); the target now, close up/);
  assert.match(c5.calls[0].system[0].text, /"before"/);
  // Sonnet 5.5 turns thinking off its own way; Opus can't, so it's left out
  const c3 = fakeClaude({ status: "done", what_is_off: "", confidence: 0.9 });
  await claudeCheck({}, { image: IMG, width: 10, height: 10, step: { text: "a", done_when: "b" }, model: "claude-sonnet-5-5" }, c3);
  assert.deepEqual(c3.calls[0].thinking, { type: "between_tools" });
  const c4 = fakeClaude({ status: "done", what_is_off: "", confidence: 0.9 });
  await claudeCheck({}, { image: IMG, width: 10, height: 10, step: { text: "a", done_when: "b" }, model: "claude-opus-5-5" }, c4);
  assert.equal(c4.calls[0].thinking, undefined);
  assert.deepEqual(c.calls[0].output_config.format.schema.properties.status.enum, ["done", "wrong", "not_yet", "cant_see"]);
});

// ------------------------------------------------------------------ the streamed turn: speak first

/** A stand-in Anthropic client whose create(stream: true) yields text in pieces, with a pause before the JSON */
function streamingClaude(text, { pauseBeforeJson = 0 } = {}) {
  const calls = [];
  const create = async (params) => {
    calls.push(params);
    return (async function* () {
      yield { type: "message_start", message: { usage: { input_tokens: 900, cache_read_input_tokens: 800 } } };
      for (let i = 0; i < text.length; i += 9) {
        if (pauseBeforeJson && text.slice(0, i).includes("</say>") && !text.slice(0, i - 9).includes("</say>")) await new Promise((r) => setTimeout(r, pauseBeforeJson));
        yield { type: "content_block_delta", delta: { type: "text_delta", text: text.slice(i, i + 9) } };
      }
      yield { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 80 } };
    })();
  };
  return { calls, messages: { create }, beta: { messages: { create } } };
}

async function readEvents(res) {
  const text = await res.text();
  return text.trim().split("\n").map((l) => JSON.parse(l));
}

test("/api/turn streams: the words first, ElevenLabs' audio while Claude's still writing, then the actions", async () => {
  const answer = `<say>That's the HDMI port. Plug the cable in there.</say>\n<json>{"steps": [{"text": "Plug it in", "done_when": "it's in", "common_mistakes": ["USB-C"]}], "point": {"step": 1, "marks": [{"kind": "arrow", "label": "HDMI", "point": [200, 300], "box": []}]}, "step_done": 0, "need_view": "", "caution": "", "clear_marks": false}</json>`;
  const claudeStub = streamingClaude(answer, { pauseBeforeJson: 120 });
  const ttsCalls = [];
  const fetchStub = async (url, init) => {
    ttsCalls.push({ url, text: JSON.parse(init.body).text });
    // PCM in odd-sized pieces (a sample split across chunks)
    const body = new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array([1, 2, 3]));
        c.enqueue(new Uint8Array([4, 5, 6, 7]));
        c.close();
      },
    });
    return new Response(body, { headers: { "content-type": "audio/pcm" } });
  };
  const w = makeWorker({ claude: claudeStub, fetch: fetchStub });
  const res = await w.fetch(req("/api/turn", { body: { image: IMG, width: 400, height: 400, said: "where?", tts: { voice: "21m00Tcm4TlvDq8ikWAM" } } }), { ...ENV, ELEVENLABS_API_KEY: "el" });
  assert.equal(res.headers.get("content-type"), "application/x-ndjson; charset=utf-8");
  const ev = await readEvents(res);
  const kinds = ev.map((e) => e.t);
  const idx = (k) => kinds.indexOf(k);
  assert.ok(idx("sayd") < idx("say") && idx("say") < idx("actions"), kinds.join(","));
  // the first sentence went to ElevenLabs on its own, before the say was finished; then the rest
  assert.deepEqual(ttsCalls.map((c) => c.text), ["That's the HDMI port.", "Plug the cable in there."]);
  assert.match(ttsCalls[0].url, /output_format=pcm_24000/);
  // audio before the actions (Claude was still writing the JSON), in whole samples
  assert.ok(idx("audio") > -1 && idx("audio") < idx("actions"), kinds.join(","));
  const bytes = ev.filter((e) => e.t === "audio").map((e) => Buffer.from(e.data, "base64")).reduce((a, b) => Buffer.concat([a, b]));
  assert.equal(bytes.length % 2, 0);
  assert.ok(ev.filter((e) => e.t === "audio").every((e) => Buffer.from(e.data, "base64").length % 2 === 0));
  assert.equal(ev.find((e) => e.t === "say").text, "That's the HDMI port. Plug the cable in there.");
  const actions = ev.find((e) => e.t === "actions").actions;
  assert.deepEqual(actions.map((a) => a.name), ["set_steps", "point_at"]);
  const stages = ev.filter((e) => e.t === "time").map((e) => e.stage);
  // (the first sentence's audio can start before the whole say is written: that's the point)
  assert.equal(stages[0], "ttft");
  assert.ok(stages.indexOf("say") < stages.indexOf("model_done"));
  assert.ok(stages.indexOf("tts_first") > 0 && stages.indexOf("tts_first") < stages.indexOf("model_done"), stages.join(","));
  assert.equal(stages.at(-1), "tts_done");
  const end = ev.at(-1);
  assert.equal(end.t, "end");
  assert.equal(end.usage.cache_read_input_tokens, 800);
  // the plan job: Sonnet, low effort, the streamed prompt (cached), no structured output
  const p = claudeStub.calls[0];
  assert.equal(p.model, "claude-sonnet-5-5");
  assert.equal(p.stream, true);
  assert.equal(p.output_config.effort, "low");
  assert.equal(p.output_config.format, undefined);
  assert.match(p.system[0].text, /<say>what to say now/);
});

test("/api/turn streamed without ElevenLabs: no audio; a re-point uses the point job's model; errors arrive as an event", async () => {
  const claudeStub = streamingClaude(`<say></say><json>{"point": {"step": 1, "marks": [{"kind": "arrow", "label": "x", "point": [5, 5], "box": []}]}}</json>`);
  const w = makeWorker({ claude: claudeStub });
  const ev = await readEvents(await w.fetch(req("/api/turn", { body: { image: IMG, width: 10, height: 10, said: "[phone] wrong: …", job: "point", tts: { voice: "x" } } }), ENV));
  assert.ok(!ev.some((e) => e.t === "audio"));
  assert.equal(claudeStub.calls[0].model, "claude-haiku-5-5");
  assert.equal(ev.find((e) => e.t === "actions").actions[0].name, "point_at");
  const deep = streamingClaude(`<say>ok</say><json>{}</json>`);
  await readEvents(await makeWorker({ claude: deep }).fetch(req("/api/turn", { body: { image: IMG, width: 10, height: 10, said: "hi", deep: true } }), ENV));
  assert.equal(deep.calls[0].model, "claude-opus-5-5");
  assert.equal(deep.calls[0].output_config.effort, "high");
  const broken = { messages: { create: async () => { throw new Error("boom"); } }, beta: { messages: { create: async () => { throw new Error("boom"); } } } };
  const ev2 = await readEvents(await makeWorker({ claude: broken }).fetch(req("/api/turn", { body: { image: IMG, width: 10, height: 10, said: "hi" } }), ENV));
  assert.equal(ev2[0].t, "error");
});

test("/api/say as PCM, /api/stt-token, /api/ping", async () => {
  const urls = [];
  const fetchStub = async (url) => {
    urls.push(url);
    if (url.includes("single-use-token")) return new Response(JSON.stringify({ token: "sut_123" }));
    return new Response(new Uint8Array([0, 0, 1, 0]));
  };
  const w = makeWorker({ fetch: fetchStub });
  const env = { ...ENV, ELEVENLABS_API_KEY: "el" };
  const s = await w.fetch(req("/api/say", { body: { text: "Nice!", format: "pcm" } }), env);
  assert.equal(s.headers.get("content-type"), "audio/pcm;rate=24000");
  assert.match(urls[0], /output_format=pcm_24000/);
  const t = await (await w.fetch(req("/api/stt-token", { body: {} }), env)).json();
  assert.deepEqual(t, { token: "sut_123", url: "wss://api.elevenlabs.io/v1/speech-to-text/realtime", model: "scribe_v2_realtime" });
  assert.match(urls[1], /\/v1\/single-use-token\/realtime_scribe$/);
  assert.equal((await w.fetch(req("/api/stt-token", { body: {} }), ENV)).status, 503);
  assert.deepEqual(await (await w.fetch(req("/api/ping", { body: {} }), ENV)).json(), { ok: true });
});

// ------------------------------------------------------------------ pointing

test("/api/point: Gemini (when there's a key) in its 0–1000 [y, x]; else Claude in pixels; both come back 0–1", async () => {
  let sent = null;
  const gFetch = async (url, init) => {
    sent = { url, body: JSON.parse(init.body) };
    const text = JSON.stringify({ found: true, box_2d: [400, 200, 600, 300], point: [500, 250], confidence: 0.9 });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 20 } }));
  };
  const w = makeWorker({ fetch: gFetch });
  const body = { image: IMG, width: 512, height: 512, label: "HDMI port", step: "Plug it in", refine: true, not_here: 1 };
  const g = await (await w.fetch(req("/api/point", { body }), { ...ENV, GEMINI_API_KEY: "g" })).json();
  assert.equal(g.provider, "gemini");
  assert.match(sent.url, /models\/gemini-3\.7-flash:generateContent$/);
  assert.match(sent.body.contents[0].parts[1].text, /Find: HDMI port[\s\S]*close-up[\s\S]*red X marks a spot[\s\S]*0-1000/);
  assert.deepEqual(g.point, [0.25, 0.5]);
  assert.deepEqual(g.box, [0.2, 0.4, 0.3, 0.6]);
  assert.deepEqual(g.usage, { input_tokens: 300, output_tokens: 20 });

  // Claude: Haiku, no extended thinking, pixels of the picture
  const c = fakeClaude({ found: true, box: [100, 200, 140, 260], point: [120, 230], confidence: 0.8 });
  const w2 = makeWorker({ claude: c });
  const noGemini = { ...ENV, GEMINI_API_KEY: "" };
  const r = await (await w2.fetch(req("/api/point", { body }), noGemini)).json();
  assert.equal(r.provider, "claude");
  assert.deepEqual(r.point, [120 / 512, 230 / 512]);
  assert.equal(c.calls[0].model, "claude-haiku-5-5");
  assert.deepEqual(c.calls[0].thinking, { type: "disabled" });
  assert.match(c.calls[0].messages[0].content[1].text, /512 x 512 pixels/);
  // the request can ask for Claude even with a Gemini key (the eval does)
  const r2 = await (await w2.fetch(req("/api/point", { body: { ...body, provider: "claude" } }), { ...ENV, GEMINI_API_KEY: "g" })).json();
  assert.equal(r2.provider, "claude");
  // not found; a label is needed
  const nf = makeWorker({ claude: fakeClaude({ found: false, box: [], point: [], confidence: 0.2 }) });
  const n = await (await nf.fetch(req("/api/point", { body }), noGemini)).json();
  assert.deepEqual([n.found, n.point, n.box], [false, null, null]);
  assert.equal((await w2.fetch(req("/api/point", { body: { ...body, label: "" } }), ENV)).status, 400);
});

test("the session says what points, and how many passes", async () => {
  const w = makeWorker();
  const s = await (await w.fetch(req("/api/session", { method: "GET" }), { ...ENV, GEMINI_API_KEY: "g" })).json();
  assert.deepEqual(s.pointing, { provider: "gemini", passes: "two" });
  const s2 = await (await w.fetch(req("/api/session", { method: "GET" }), { ...ENV, GEMINI_API_KEY: "", POINT_PASSES: "one" })).json();
  assert.deepEqual(s2.pointing, { provider: "claude", passes: "one" });
});

test("claudeTurn: notes and a sketch become write and draw, in Gemini's 0–1000 [y, x]", async () => {
  const c = fakeClaude({
    say: "This one.", steps: [], point: { step: 2, marks: [] }, step_done: 0, need_view: "", caution: "", clear_marks: false,
    notes: [{ text: "HDMI 1", at: [100, 200] }, { text: "", at: [1, 1] }],
    sketch: [{ kind: "arrow", points: [[0, 0], [200, 400]] }, { kind: "tick", points: [[300, 100]] }],
  });
  const out = await claudeTurn({}, { image: IMG, width: 400, height: 400, steps: [{ text: "a" }, { text: "b" }], current: 1 }, c);
  const write = out.actions.filter((a) => a.name === "write");
  assert.deepEqual(write, [{ name: "write", args: { step: 2, at: [500, 250], text: "HDMI 1" } }]);
  const draw = out.actions.find((a) => a.name === "draw");
  assert.deepEqual(draw.args, { step: 2, shapes: [{ kind: "arrow", points: [[0, 0], [1000, 500]] }, { kind: "tick", points: [[250, 750]] }] });
});

// ------------------------------------------------------------------ spending

test("a daily spending cap per access code: each paid request adds what it used; over the cap, 429 until tomorrow", async () => {
  resetSpend();
  // two codes; a cap of a tenth of a cent
  const env = { ...ENV, ACCESS_CODE: "secret-code, other-code", DAILY_SPEND_CAP_USD: "0.001" };
  const usage = { input_tokens: 20000, output_tokens: 100 }; // (Haiku: $0.00205)
  const w = makeWorker({ claudeCheck: async () => ({ status: "not_yet", what_is_off: "", confidence: 0.9, model: "claude-haiku-5-5", usage }) });
  const body = { image: IMG, width: 10, height: 10, step: { text: "a", done_when: "b" } };
  assert.equal((await w.fetch(req("/api/check", { body }), env)).status, 200);
  const spent = await spentToday(env, codeKey("secret-code"));
  assert.ok(Math.abs(spent - costOf({ calls: [{ provider: "claude", model: "claude-haiku-5-5", usage }] })) < 1e-9);
  const over = await w.fetch(req("/api/check", { body }), env);
  assert.equal(over.status, 429);
  assert.equal((await over.json()).error, "daily_cap");
  // the other code has its own day; the session (free) still answers, and says how much has gone
  assert.equal((await w.fetch(req("/api/check", { body, code: "other-code" }), env)).status, 200);
  const s = await (await w.fetch(req("/api/session", { method: "GET" }), env)).json();
  assert.ok(s.ok && s.spend.today > 0.001 && s.spend.cap === 0.001);
  // speech is counted by its characters, a clip heard by its length
  resetSpend();
  const w2 = makeWorker({ fetch: async () => new Response(new Uint8Array(4)) });
  const env2 = { ...env, ELEVENLABS_API_KEY: "el", DAILY_SPEND_CAP_USD: "10" };
  await w2.fetch(req("/api/say", { body: { text: "x".repeat(500) } }), env2);
  assert.ok(Math.abs((await spentToday(env2, codeKey("secret-code"))) - 0.025) < 1e-9);
  // 0 turns the cap off
  resetSpend();
  const env3 = { ...env, DAILY_SPEND_CAP_USD: "0" };
  for (let i = 0; i < 3; i++) assert.equal((await w.fetch(req("/api/check", { body }), env3)).status, 200);
});
