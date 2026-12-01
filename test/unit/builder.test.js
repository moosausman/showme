// The builder: a 3D model written by a model as it streams (src/builder.js), and the /api/build route.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { buildProvider, claudeBuild } from "../../src/builder.js";
import { BUILD_SYSTEM, buildUserText } from "../../src/prompts.js";
import { makeWorker, resetLimits } from "../../src/worker.js";

const ENGINE = readFileSync(new URL("../../public/mock/model3d/jet-engine.jsonl", import.meta.url), "utf8");

beforeEach(() => resetLimits());

/** A stand-in Claude that streams `text` back a few characters at a time; `refuse`: models it turns away */
function streamingClaude(text, { refuse = null, refuseFast = false } = {}) {
  const calls = [];
  const create = async (params) => {
    calls.push(params);
    if (refuseFast && params.speed === "fast") throw Object.assign(new Error("fast mode isn't available"), { status: 400 });
    if (refuse && refuse.test(params.model)) throw Object.assign(new Error("this model needs 30-day retention"), { status: 400 });
    const s = (async function* () {
      yield { type: "message_start", message: { usage: { input_tokens: 2700, cache_read_input_tokens: 2400 } } };
      for (let i = 0; i < text.length; i += 13) yield { type: "content_block_delta", delta: { type: "text_delta", text: text.slice(i, i + 13) } };
      yield { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2300 } };
    })();
    s.controller = { abort: () => {} };
    return s;
  };
  return { calls, messages: { create }, beta: { messages: { create } } };
}

test("the builder's brief: JSON lines, the shapes, moving parts, numbered labels with what they do, quick", () => {
  for (const s of ["box", "sphere", "cylinder", "cone", "torus", "capsule", "lathe", "extrude", "tube", "gear", "group"]) assert.match(BUILD_SYSTEM, new RegExp(`"${s}"`));
  for (const k of ["spin", "sway", "pump", "pulse", "beat", "orbit"]) assert.match(BUILD_SYSTEM, new RegExp(`"${k}"`));
  assert.match(BUILD_SYSTEM, /one per line/);
  assert.match(BUILD_SYSTEM, /"label"/);
  assert.match(BUILD_SYSTEM, /"about"/);
  assert.match(BUILD_SYSTEM, /"flow"/);
  assert.match(BUILD_SYSTEM, /cut the casing open|glass/);
  assert.match(BUILD_SYSTEM, /don't deliberate/i);
  assert.match(BUILD_SYSTEM, /"closed": true for a loop/);
  assert.match(BUILD_SYSTEM, /looks still when it spins/);
  // (showing how to do something: the part they act on marked, the thing they move moving as it should)
  for (const k of ["insert", "press", "turn"]) assert.match(BUILD_SYSTEM, new RegExp(`"${k}"`));
  assert.match(BUILD_SYSTEM, /"target": true/);
  assert.equal(buildUserText({ subject: "a Raspberry Pi 5", show: "slide the microSD card in, contacts up", target: "the microSD slot" }), "Build: a Raspberry Pi 5\nShow how to: slide the microSD card in, contacts up\nThe part they act on: the microSD slot");
  assert.doesNotMatch(buildUserText({ subject: "x", target: "y" }), /act on/, "a target only with something to show");
  assert.equal(buildUserText({ subject: "a heart", focus: "how blood flows" }), "Build: a heart\nIt should make clear: how blood flows");
  assert.match(buildUserText({ subject: "x", photo: true }), /The photo/);
});

test("Claude builds: Opus 5.5, low effort, in fast mode, streamed; its name, then each part as it comes, then the end", async () => {
  const stub = streamingClaude(ENGINE);
  const out = [];
  await claudeBuild({ ANTHROPIC_API_KEY: "k" }, { subject: "a jet engine", focus: "how air flows", image: "aGk=" }, { write: (e) => out.push(e) }, stub);
  const p = stub.calls[0];
  assert.equal(p.model, "claude-opus-5-5");
  assert.equal(p.output_config.effort, "low");
  assert.equal(p.speed, "fast");
  assert.equal(p.stream, true);
  assert.equal(p.thinking, undefined);
  assert.equal(p.system[0].text, BUILD_SYSTEM);
  assert.equal(p.system[0].cache_control.type, "ephemeral");
  assert.equal(p.messages[0].content[0].type, "image");
  assert.match(p.messages[0].content[1].text, /^Build: a jet engine\nIt should make clear: how air flows/);
  assert.deepEqual(p.betas, ["server-side-fallback-2026-07-01"]);
  assert.equal(out[0].t, "meta");
  assert.equal(out[0].title, "turbofan jet engine");
  const parts = out.filter((e) => e.t === "part");
  assert.equal(parts.length, 18);
  assert.equal(parts[0].id, "nacelle");
  const end = out[out.length - 1];
  assert.equal(end.t, "end");
  assert.equal(end.n, 18);
  assert.equal(end.model, "claude-opus-5-5");
  assert.equal(end.usage.speed, "fast");
});

test("Claude builds: the biggest model when it's picked, Opus 5.5 when the account can't use it; nothing built is an error", async () => {
  const refused = streamingClaude(ENGINE, { refuse: /fable/ });
  const out = [];
  await claudeBuild({ ANTHROPIC_API_KEY: "k" }, { subject: "a jet engine", model: "claude-fable-5-2" }, { write: (e) => out.push(e) }, refused);
  assert.deepEqual(refused.calls.map((c) => `${c.model}:${c.speed || "standard"}`), ["claude-fable-5-2:fast", "claude-fable-5-2:standard", "claude-opus-5-5:fast"]);
  assert.equal(out[out.length - 1].model, "claude-opus-5-5");
  await assert.rejects(claudeBuild({ ANTHROPIC_API_KEY: "k" }, { subject: "x" }, { write: () => {} }, streamingClaude("I'd rather not.")), /nothing to build/);
});

test("who builds: the one asked for if there's a key for it, else Claude, else Gemini", () => {
  assert.equal(buildProvider({ ANTHROPIC_API_KEY: "a", GEMINI_API_KEY: "g" }), "claude");
  assert.equal(buildProvider({ GEMINI_API_KEY: "g" }), "gemini");
  assert.equal(buildProvider({ ANTHROPIC_API_KEY: "a", GEMINI_API_KEY: "g" }, "gemini"), "gemini");
  assert.equal(buildProvider({ ANTHROPIC_API_KEY: "a", BUILD_PROVIDER: "gemini" }), null);
  assert.equal(buildProvider({}), null);
});

async function readEvents(res) {
  const text = await res.text();
  return text.trim().split("\n").map((l) => JSON.parse(l));
}
const ENV = { ACCESS_CODE: "secret-code", ANTHROPIC_API_KEY: "a-key" };
const post = (body) => new Request("https://showme.example/api/build", { method: "POST", headers: { "content-type": "application/json", "x-access-code": "secret-code" }, body: JSON.stringify(body) });

test("/api/build: checked, then the model streamed as events; the session says there's a builder", async () => {
  const stub = streamingClaude(ENGINE);
  const w = makeWorker({ claude: stub });
  assert.equal((await w.fetch(post({ focus: "x" }), ENV)).status, 400);
  assert.equal((await w.fetch(post({ subject: "a jet engine" }), { ACCESS_CODE: "secret-code" })).status, 503);
  const res = await w.fetch(post({ subject: "  a   jet engine ", focus: "how air flows", image: "aGk=", deep: true }), ENV);
  assert.equal(res.headers.get("content-type"), "application/x-ndjson; charset=utf-8");
  const evs = await readEvents(res);
  assert.equal(evs[0].t, "meta");
  assert.equal(evs.filter((e) => e.t === "part").length, 18);
  assert.equal(evs[evs.length - 1].t, "end");
  const p = stub.calls[0];
  assert.match(p.messages[0].content[1].text, /^Build: a jet engine\n/);
  assert.equal(p.output_config.effort, "high", "deep thinks harder");
  const session = await (await w.fetch(new Request("https://showme.example/api/session", { headers: { "x-access-code": "secret-code" } }), ENV)).json();
  assert.equal(session.builder, "claude");
});

test("/api/build: showing how to do something: what to show and the part they act on go to the builder", async () => {
  const stub = streamingClaude(ENGINE);
  const w = makeWorker({ claude: stub });
  await readEvents(await w.fetch(post({ subject: "a Raspberry Pi 5", show: "  slide the   microSD card in ", target: "the microSD slot" }), ENV));
  assert.match(stub.calls[0].messages[0].content.at(-1).text, /Show how to: slide the microSD card in\nThe part they act on: the microSD slot/);
});

test("Claude's turn asking to show how: build_model with what to show and the part they act on (a target only with a show)", async () => {
  const { turnActions } = await import("../../src/providers.js");
  const req = { width: 320, height: 640, current: 0 };
  const a = turnActions({ model: { subject: "a Raspberry Pi 5", focus: "", at: [], show: " slide the card  in ", target: "the microSD slot" } }, req).find((x) => x.name === "build_model");
  assert.deepEqual([a.args.subject, a.args.show, a.args.target], ["a Raspberry Pi 5", "slide the card in", "the microSD slot"]);
  const b = turnActions({ model: { subject: "a heart", focus: "how blood flows", at: [], show: "", target: "the valve" } }, req).find((x) => x.name === "build_model");
  assert.deepEqual([b.args.show, b.args.target], [undefined, undefined]);
});

test("asked out loud to show the model differently (take it apart, turn it round…): Claude's view to an action; none for nothing or a word it doesn't know", async () => {
  const { turnActions } = await import("../../src/providers.js");
  const req = { width: 320, height: 640, current: 0 };
  for (const how of ["apart", "together", "turn", "spin", "zoom"]) assert.deepEqual(turnActions({ view: { do: how } }, req).find((x) => x.name === "model_view"), { name: "model_view", args: { do: how } });
  assert.equal(turnActions({ view: { do: "" } }, req).find((x) => x.name === "model_view"), undefined);
  assert.equal(turnActions({ view: { do: "explode" } }, req).find((x) => x.name === "model_view"), undefined);
  assert.equal(turnActions({}, req).find((x) => x.name === "model_view"), undefined);
});

test("an X-ray: Claude's box (the picture's pixels) to 0–1000 [y0, x0, y1, x1]; the builder told what and where; the route passes the box; the casing marked", async () => {
  const { turnActions } = await import("../../src/providers.js");
  const { cleanPart } = await import("../../public/lib/model3d.js");
  const req = { width: 320, height: 640, current: 0 };
  const a = turnActions({ xray: { subject: " a PS5,  standing up ", box: [160, 64, 32, 448] } }, req).find((x) => x.name === "xray");
  assert.deepEqual(a.args, { subject: "a PS5, standing up", box: [100, 100, 700, 500] });
  assert.equal(turnActions({ xray: { subject: "a TV", box: [10, 10, 12, 12] } }, req).find((x) => x.name === "xray"), undefined, "too small a box is no X-ray");
  assert.equal(turnActions({ xray: { subject: "", box: [] } }, req).find((x) => x.name === "xray"), undefined);
  assert.equal(buildUserText({ subject: "a TV remote", xray: [331, 383, 447, 967] }), "X-ray: a TV remote\nIt's in the photo at [y0, x0, y1, x1] = [331, 383, 447, 967] (0-1000): build what's inside it, its casing lined up on it.");
  assert.match(BUILD_SYSTEM, /"casing": true/);
  assert.equal(cleanPart({ id: "case", shape: "box", casing: true }, new Set(), { labels: 0 }).casing, true);
  const stub = streamingClaude(ENGINE);
  const w = makeWorker({ claude: stub });
  await readEvents(await w.fetch(post({ subject: "a TV remote", xray: [331, 383, 447, 967] }), ENV));
  assert.match(stub.calls[0].messages[0].content.at(-1).text, /^X-ray: a TV remote\nIt's in the photo at/);
  await readEvents(await w.fetch(post({ subject: "a TV remote", xray: [331, 383, 1447, 967] }), ENV));
  assert.match(stub.calls[1].messages[0].content.at(-1).text, /^Build: a TV remote$/, "a box off the picture isn't passed on");
});

test("/api/build: a builder that fails before building anything is an error event", async () => {
  const w = makeWorker({ claudeBuild: async () => { throw Object.assign(new Error("Claude is rate limited"), { status: 429 }); } });
  const evs = await readEvents(await w.fetch(post({ subject: "a heart" }), ENV));
  assert.equal(evs.length, 1);
  assert.equal(evs[0].t, "error");
  assert.equal(evs[0].status, 429);
});
