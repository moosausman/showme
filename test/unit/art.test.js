// The artist: its SVG read as it's written (lib/svgart.js), each element as the pen's strokes and fills (lib/art.js),
// the call to the model (src/artist.js) and the /api/draw route.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { mulAffine, parseColor, parseTransform, shapePath, SvgStream } from "../../public/lib/svgart.js";
import { artElement, artFit, scribble } from "../../public/lib/art.js";
import { claudeDraw, drawProvider, geminiDraw } from "../../src/artist.js";
import { ART_SYSTEM, artUserText } from "../../src/prompts.js";
import { makeWorker, resetLimits } from "../../src/worker.js";
import { claudeCost } from "../../public/lib/prices.js";

const DRAGON = readFileSync(new URL("../../public/mock/art/dragon.svg", import.meta.url), "utf8");

/** An SVG fed in pieces of `n` characters → { view, els, stream } */
function read(svg, n = 7, limits) {
  const els = [];
  let view = null, full = 0;
  const stream = new SvgStream({ onView: (v) => (view = v), onElement: (e) => els.push(e), onFull: () => full++, ...(limits ? { limits } : {}) });
  for (let i = 0; i < svg.length; i += n) stream.feed(svg.slice(i, i + n));
  stream.end();
  return { view, els, stream, full };
}

beforeEach(() => resetLimits());

test("colours as a model writes them", () => {
  assert.equal(parseColor("#E8455E"), "#e8455e");
  assert.equal(parseColor("#abc"), "#aabbcc");
  assert.equal(parseColor("#11223344"), "#112233");
  assert.equal(parseColor("rgb(255, 0, 128)"), "#ff0080");
  assert.equal(parseColor("rgba(100%,0%,0%,0.5)"), "#ff0000");
  assert.equal(parseColor("hsl(0, 100%, 50%)"), "#ff0000");
  assert.equal(parseColor("crimson"), "#dc143c");
  assert.equal(parseColor("none"), "none");
  assert.equal(parseColor("transparent"), "none");
  assert.deepEqual(parseColor("url(#g1)"), { url: "g1" });
  assert.equal(parseColor("currentColor"), "currentColor");
  assert.equal(parseColor("blurple"), null);
});

test("transforms compose as SVG's do", () => {
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-9);
  assert.ok(near(parseTransform("translate(10 20)"), [1, 0, 0, 1, 10, 20]));
  assert.ok(near(parseTransform("scale(2)"), [2, 0, 0, 2, 0, 0]));
  // (rotate about a point leaves that point where it is)
  const R = parseTransform("rotate(90 50 50)");
  assert.ok(Math.abs(R[0] * 50 + R[2] * 50 + R[4] - 50) < 1e-9 && Math.abs(R[1] * 50 + R[3] * 50 + R[5] - 50) < 1e-9);
  // a list applies right to left: scale, then translate
  const M = parseTransform("translate(10,0) scale(2)");
  assert.deepEqual([M[0] * 5 + M[4], M[3] * 5 + M[5]], [20, 10]);
  assert.ok(near(mulAffine([1, 0, 0, 1, 5, 5], [2, 0, 0, 2, 0, 0]), [2, 0, 0, 2, 5, 5]));
});

test("each shape's outline as path data", () => {
  assert.equal(shapePath("line", { x1: "0", y1: "0", x2: "10", y2: "5" }), "M0 0L10 5");
  assert.equal(shapePath("polygon", { points: "0,0 10,0 10,10" }), "M0 0L10 0L10 10Z");
  assert.equal(shapePath("polyline", { points: "1 2 3 4" }), "M1 2L3 4");
  assert.match(shapePath("circle", { cx: "5", cy: "5", r: "2" }), /^M3 5A2 2 0 1 0 7 5A2 2 0 1 0 3 5Z$/);
  assert.match(shapePath("rect", { x: "0", y: "0", width: "10", height: "4", rx: "1" }), /^M1 0H9A1 1 0 0 1 10 1/);
  assert.equal(shapePath("rect", { x: "0", y: "0", width: "10", height: "0" }), "");
  assert.equal(shapePath("circle", { cx: "5", cy: "5", r: "0" }), "");
});

test("an SVG read as it's written: its viewBox, then each shape the moment it's whole, painted as its groups say", () => {
  const svg = `Sure! \`\`\`svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 750" fill="none" stroke="#2a1b3d" stroke-width="8">
<!-- plan: a cat; it has a > in it -->
<defs><linearGradient id="g"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient>
<path id="hidden" d="M0 0L5 5"/></defs>
<g transform="translate(10 20)" opacity="0.5"><path d="M100 200C150 100 250 100 300 200Z" fill="#e8455e"/>
<circle cx="500" cy="300" r="40" fill="url(#g)" stroke="none"/></g>
<path d='M10 10L50 50'/>
<rect x="5" y="5" width="20" height="10" style="fill: #ffc94a; stroke: none"/>
<text x="1" y="1">a label <tspan>here</tspan></text>
<path d="M0 0L9 9" stroke="none" fill="none"/>
<polyline points="1,2 3,4 5,6" fill-rule="evenodd" stroke-linecap="butt"/>
</svg>\`\`\``;
  for (const n of [1, 5, 64, 10000]) {
    const { view, els } = read(svg, n);
    assert.deepEqual(view, { x: 0, y: 0, w: 1000, h: 750 }, `chunk ${n}`);
    assert.deepEqual(els.map((e) => e.tag), ["path", "circle", "path", "rect", "polyline"], `chunk ${n}`);
    const [body, ball, line, rect, poly] = els;
    // (the group's transform and opacity, the root's stroke)
    assert.deepEqual(body.m, [1, 0, 0, 1, 10, 20]);
    assert.equal(body.fill, "#e8455e");
    assert.equal(body.stroke, "#2a1b3d");
    assert.equal(body.fo, 0.5);
    assert.equal(body.sw, 8);
    // (a gradient is its middle colour)
    assert.equal(ball.fill, "#800080");
    assert.equal(ball.stroke, null);
    // (an open line with no fill of its own: a line)
    assert.equal(line.fill, null);
    assert.equal(line.stroke, "#2a1b3d");
    assert.equal(line.m, undefined);
    // (style="…" declarations)
    assert.equal(rect.fill, "#ffc94a");
    assert.equal(rect.stroke, null);
    assert.equal(poly.cap, "butt");
  }
});

test("a fill nobody said is SVG's black on a closed shape; an element with nothing to paint, or inside something skipped, isn't one", () => {
  const { els, stream } = read(`<svg viewBox="0 0 10 10"><path d="M0 0L5 0L5 5Z"/><path d="M0 0L5 5" stroke="red" fill="none" stroke-opacity="0"/><mask><path d="M1 1L2 2Z" fill="red"/></mask><symbol><circle r="3" fill="red"/></symbol></svg>`);
  assert.equal(els.length, 1);
  assert.equal(els[0].fill, "#000000");
  assert.equal(stream.skipped, 1);
});

test("a background over the whole box isn't drawn (it would hide the real surface)", () => {
  const { els, stream } = read(`<svg viewBox="0 0 1000 750"><rect width="1000" height="750" fill="#fdf6e3"/><g transform="scale(2)"><rect width="480" height="370" fill="#fff"/></g><rect x="10" y="10" width="200" height="100" fill="#e8455e"/></svg>`);
  assert.equal(els.length, 1);
  assert.equal(els[0].fill, "#e8455e");
  assert.equal(stream.skipped, 2);
});

test("an SVG over its limits stops, and says so once", () => {
  const many = `<svg viewBox="0 0 10 10">${Array.from({ length: 30 }, (_, i) => `<circle cx="${i}" cy="1" r="1" fill="red"/>`).join("")}</svg>`;
  const r = read(many, 7, { elements: 12, pathChars: 9000, textChars: 1e6 });
  assert.equal(r.els.length, 12);
  assert.equal(r.full, 1);
  const long = read(`<svg><path d="M${"1 1L".repeat(50)}2 2" stroke="red"/></svg>`, 7, { elements: 10, pathChars: 40, textChars: 1e6 });
  assert.equal(long.els.length, 0);
  assert.equal(long.stream.skipped, 1);
  const big = read(`<svg>${"<!-- x -->".repeat(50)}</svg>`, 7, { elements: 10, pathChars: 40, textChars: 100 });
  assert.equal(big.full, 1);
});

test("the canned dragon reads whole, in any size of pieces", () => {
  const a = read(DRAGON, 3), b = read(DRAGON, 4096);
  assert.ok(a.els.length >= 50, `${a.els.length} elements`);
  assert.deepEqual(a.els, b.els);
  assert.deepEqual(a.view, { x: 0, y: 0, w: 1000, h: 750 });
  // (all of it inside its group's move down the box)
  assert.ok(a.els.every((e) => e.m?.[5] === 28));
});

test("an element as the pen's strokes and fill, fitted into the box on the screen", () => {
  const fit = artFit({ x: 0, y: 0, w: 1000, h: 500 }, { x: -100, y: -100, w: 200, h: 200 });
  // (as big as fits, in the middle: 200 wide, 100 high)
  assert.equal(fit.k, 0.2);
  assert.deepEqual([fit.ox, fit.oy], [-100, -50]);
  const el = { tag: "path", d: "M0 0L500 0L500 250Z", fill: "#e8455e", fo: 0.9, stroke: "#2a1b3d", sw: 10, so: 1 };
  const { strokes, fill } = artElement(el, fit, "t");
  assert.equal(strokes.length, 1);
  // (its width scaled to the screen: 10 units at 0.2 px a unit)
  assert.equal(strokes[0].pen.size, 2);
  assert.equal(strokes[0].color, "#2a1b3d");
  assert.ok(strokes[0].pts.length > 20, "a line's points every few px, so the pen moves along it");
  const xs = strokes[0].pts.map((p) => p[0]);
  assert.ok(Math.min(...xs) >= -101 && Math.max(...xs) <= 1, `drawn where it goes: ${Math.min(...xs)}..${Math.max(...xs)}`);
  assert.equal(fill.color, "#e8455e");
  assert.equal(fill.alpha, 0.9);
  assert.match(fill.d, /^M-100 -50L/);
  assert.deepEqual([Math.round(fill.box.w), Math.round(fill.box.h)], [100, 50]);
  // a transform moves it, and scales its line
  const moved = artElement({ ...el, m: [2, 0, 0, 2, 100, 0] }, fit, "t");
  assert.equal(moved.strokes[0].pen.size, 4);
  assert.ok(Math.min(...moved.strokes[0].pts.map((p) => p[0])) > -81);
  // a hairline is still a line; nothing to paint, nothing drawn
  assert.equal(artElement({ ...el, sw: 0.5 }, fit).strokes[0].pen.size, 0.9);
  assert.deepEqual(artElement({ ...el, d: "nonsense" }, fit), { strokes: [], fill: null });
  assert.equal(artElement({ ...el, fill: null }, fit).fill, null);
  assert.equal(artElement({ ...el, stroke: null }, fit).strokes.length, 0);
});

test("colouring a shape in: the pen's scribble stays inside its box", () => {
  const box = { x: 10, y: 20, w: 100, h: 60 };
  const pts = scribble(box, "s");
  assert.ok(pts.length > 10);
  assert.ok(pts.every(([x, y]) => x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h));
});

test("the artist's prompt and request", () => {
  assert.match(ART_SYSTEM, /back to front/);
  assert.match(ART_SYSTEM, /Don't deliberate/);
  const t = artUserText({ subject: "a cat on a shelf", w: 1000, h: 640, px: 180, color: "pink", photo: true });
  assert.match(t, /^Draw: a cat on a shelf/);
  assert.match(t, /viewBox="0 0 1000 640"/);
  assert.match(t, /That's small/);
  assert.match(t, /colour they asked for: pink/);
  assert.match(t, /The photo: the spot/);
  assert.match(artUserText({ subject: "x", w: 1000, h: 1000 }), /no photo/);
});

test("who draws: Claude when there's a key for it, else Gemini, or whoever's asked for", () => {
  assert.equal(drawProvider({ ANTHROPIC_API_KEY: "a", GEMINI_API_KEY: "g" }), "claude");
  assert.equal(drawProvider({ GEMINI_API_KEY: "g" }), "gemini");
  assert.equal(drawProvider({ ANTHROPIC_API_KEY: "a", GEMINI_API_KEY: "g", DRAW_PROVIDER: "gemini" }), "gemini");
  assert.equal(drawProvider({ ANTHROPIC_API_KEY: "a" }, "gemini"), null);
  assert.equal(drawProvider({}), null);
});

/** A stand-in Anthropic client streaming `text` in pieces; `refuseFast`: a request in fast mode is turned down */
function streamingClaude(text, { refuseFast = false, refuse = null, stop = "end_turn" } = {}) {
  const calls = [];
  let aborted = 0;
  const create = async (params) => {
    calls.push(params);
    if (refuseFast && params.speed === "fast") throw Object.assign(new Error("fast mode isn't available"), { status: 400 });
    if (refuse && refuse.test(params.model)) throw Object.assign(new Error("this model needs 30-day retention"), { status: 400 });
    const s = (async function* () {
      yield { type: "message_start", message: { usage: { input_tokens: 2600, cache_read_input_tokens: 2000 } } };
      for (let i = 0; i < text.length; i += 11) yield { type: "content_block_delta", delta: { type: "text_delta", text: text.slice(i, i + 11) } };
      yield { type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 3100 } };
    })();
    s.controller = { abort: () => aborted++ };
    return s;
  };
  return { calls, aborted: () => aborted, messages: { create }, beta: { messages: { create } } };
}

test("Claude draws: Opus 5.5, low effort, in fast mode, streamed; each element written as it comes, then the end", async () => {
  const stub = streamingClaude(DRAGON);
  const out = [];
  await claudeDraw({ ANTHROPIC_API_KEY: "k" }, { subject: "a dragon", w: 1000, h: 750, px: 300, image: "aGk=" }, { write: (e) => out.push(e) }, stub);
  const p = stub.calls[0];
  assert.equal(p.model, "claude-opus-5-5");
  assert.equal(p.output_config.effort, "low");
  assert.equal(p.speed, "fast");
  assert.equal(p.stream, true);
  assert.equal(p.thinking, undefined, "Opus 5.5 always thinks: not turned off, which it'd refuse");
  assert.equal(p.system[0].text, ART_SYSTEM);
  assert.equal(p.system[0].cache_control.type, "ephemeral");
  assert.equal(p.messages[0].content[0].type, "image");
  assert.deepEqual(p.betas, ["server-side-fallback-2026-07-01"]);
  assert.equal(out[0].t, "view");
  const els = out.filter((e) => e.t === "el");
  assert.ok(els.length >= 50);
  const end = out[out.length - 1];
  assert.equal(end.t, "end");
  assert.equal(end.n, els.length);
  assert.equal(end.model, "claude-opus-5-5");
  assert.equal(end.usage.speed, "fast");
  assert.equal(end.usage.output_tokens, 3100);
  // (fast mode is priced at twice the usual rate)
  assert.ok(Math.abs(claudeCost("claude-opus-5-5", end.usage) - 2 * claudeCost("claude-opus-5-5", { ...end.usage, speed: "standard" })) < 1e-12);
});

test("Claude draws with Fable 5.2 when it's picked (fast, always thinking: no thinking setting), and with Opus 5.5 when the account can't use Fable", async () => {
  const fable = streamingClaude(DRAGON);
  const out = [];
  await claudeDraw({ ANTHROPIC_API_KEY: "k" }, { subject: "a dragon", w: 1000, h: 750, model: "claude-fable-5-2" }, { write: (e) => out.push(e) }, fable);
  assert.equal(fable.calls.length, 1);
  assert.equal(fable.calls[0].model, "claude-fable-5-2");
  assert.equal(fable.calls[0].speed, "fast");
  assert.equal(fable.calls[0].thinking, undefined, "Fable always thinks: a thinking setting other than adaptive is refused");
  assert.equal(out[out.length - 1].model, "claude-fable-5-2");
  const refused = streamingClaude(DRAGON, { refuse: /fable/ });
  const out2 = [];
  await claudeDraw({ ANTHROPIC_API_KEY: "k" }, { subject: "a dragon", w: 1000, h: 750, model: "claude-fable-5-2" }, { write: (e) => out2.push(e) }, refused);
  assert.deepEqual(refused.calls.map((c) => `${c.model}:${c.speed || "standard"}`), ["claude-fable-5-2:fast", "claude-fable-5-2:standard", "claude-opus-5-5:fast"]);
  const end = out2[out2.length - 1];
  assert.equal(end.t, "end");
  assert.equal(end.model, "claude-opus-5-5", "the drawing says which model drew it");
  assert.ok(out2.filter((e) => e.t === "el").length >= 50);
});

test("Claude draws: fast mode turned down → the usual speed; a model that can stop thinking doesn't think; deep thinks harder", async () => {
  const stub = streamingClaude(DRAGON, { refuseFast: true });
  const out = [];
  await claudeDraw({ ANTHROPIC_API_KEY: "k" }, { subject: "x", w: 1000, h: 750 }, { write: (e) => out.push(e) }, stub);
  assert.equal(stub.calls.length, 2);
  assert.equal(stub.calls[1].speed, undefined);
  assert.equal(out[out.length - 1].usage.speed, "standard");
  const sonnet = streamingClaude(DRAGON);
  await claudeDraw({ ANTHROPIC_API_KEY: "k", CLAUDE_DRAW_MODEL: "claude-sonnet-5-5" }, { subject: "x", w: 1000, h: 750 }, { write: () => {} }, sonnet);
  assert.deepEqual(sonnet.calls[0].thinking, { type: "between_tools" });
  assert.equal(sonnet.calls[0].speed, undefined, "fast mode only where the model has it");
  const deep = streamingClaude(DRAGON);
  await claudeDraw({ ANTHROPIC_API_KEY: "k", CLAUDE_DRAW_SPEED: "standard" }, { subject: "x", w: 1000, h: 750, effort: "high" }, { write: () => {} }, deep);
  assert.equal(deep.calls[0].output_config.effort, "high");
  assert.equal(deep.calls[0].speed, undefined);
});

test("Claude draws: too many elements stops the stream; nothing drawable or a refusal is an error", async () => {
  const many = `<svg viewBox="0 0 10 10">${Array.from({ length: 400 }, (_, i) => `<circle cx="${i % 10}" cy="1" r="1" fill="red"/>`).join("")}</svg>`;
  const stub = streamingClaude(many);
  const out = [];
  await claudeDraw({ ANTHROPIC_API_KEY: "k" }, { subject: "x", w: 1000, h: 750 }, { write: (e) => out.push(e) }, stub);
  const end = out[out.length - 1];
  assert.equal(end.stop, "limit");
  assert.equal(end.n, 360);
  await assert.rejects(claudeDraw({ ANTHROPIC_API_KEY: "k" }, { subject: "x", w: 1000, h: 750 }, { write: () => {} }, streamingClaude("I can't draw that.")), /nothing to draw/);
  await assert.rejects(claudeDraw({ ANTHROPIC_API_KEY: "k" }, { subject: "x", w: 1000, h: 750 }, { write: () => {} }, streamingClaude(DRAGON.slice(0, 900), { stop: "refusal" })), /declined/);
});

test("Gemini draws when there's no Claude: its server-sent events read the same way", async () => {
  const pieces = DRAGON.match(/[\s\S]{1,300}/g);
  const sse = pieces.map((t, i) => `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: t }] }, ...(i === pieces.length - 1 ? { finishReason: "STOP" } : {}) }], usageMetadata: { promptTokenCount: 2000, candidatesTokenCount: 3000 } })}\n\n`).join("");
  let sent = null;
  const fetchImpl = async (url, opts) => {
    sent = { url, body: JSON.parse(opts.body) };
    return new Response(sse, { headers: { "content-type": "text/event-stream" } });
  };
  const out = [];
  await geminiDraw({ GEMINI_API_KEY: "g" }, { subject: "a dragon", w: 1000, h: 750, image: "aGk=" }, { write: (e) => out.push(e), fetchImpl });
  assert.match(sent.url, /:streamGenerateContent\?alt=sse$/);
  assert.equal(sent.body.systemInstruction.parts[0].text, ART_SYSTEM);
  assert.equal(sent.body.contents[0].parts[0].inlineData.data, "aGk=");
  const end = out[out.length - 1];
  assert.equal(end.provider, "gemini");
  assert.ok(end.n >= 50);
  assert.equal(end.usage.output_tokens, 3000);
});

async function readEvents(res) {
  const text = await res.text();
  return text.trim().split("\n").map((l) => JSON.parse(l));
}
const ENV = { ACCESS_CODE: "secret-code", ANTHROPIC_API_KEY: "a-key" };
const post = (body) => new Request("https://showme.example/api/draw", { method: "POST", headers: { "content-type": "application/json", "x-access-code": "secret-code" }, body: JSON.stringify(body) });

test("/api/draw: checked, then the drawing streamed as events, and what it cost added to the day's spend", async () => {
  const stub = streamingClaude(DRAGON);
  const w = makeWorker({ claude: stub });
  assert.equal((await w.fetch(post({ w: 1000 }), ENV)).status, 400);
  assert.equal((await w.fetch(post({ subject: "a dragon" }), { ACCESS_CODE: "secret-code" })).status, 503);
  const res = await w.fetch(post({ subject: "  a   dragon  ", w: 5000, h: 10, px: 320, color: "red", image: "aGk=", deep: true }), ENV);
  assert.equal(res.headers.get("content-type"), "application/x-ndjson; charset=utf-8");
  const evs = await readEvents(res);
  assert.equal(evs[0].t, "view");
  assert.equal(evs[evs.length - 1].t, "end");
  const p = stub.calls[0];
  // (its size kept in bounds, "deep" thinking harder)
  assert.match(p.messages[0].content[1].text, /^Draw: a dragon\n/);
  assert.match(p.messages[0].content[1].text, /viewBox="0 0 2000 100"/);
  assert.equal(p.output_config.effort, "high");
  const session = await (await w.fetch(new Request("https://showme.example/api/session", { headers: { "x-access-code": "secret-code" } }), ENV)).json();
  assert.equal(session.artist, "claude");
});

test("/api/draw: an artist that fails before drawing anything is an error event", async () => {
  const w = makeWorker({ claudeDraw: async () => { throw Object.assign(new Error("Claude is rate limited"), { status: 429 }); } });
  const evs = await readEvents(await w.fetch(post({ subject: "a dragon" }), ENV));
  assert.deepEqual(evs, [{ t: "error", status: 429, message: "Claude is rate limited" }]);
});

test("a Claude turn's drawing goes to the phone with its subject (the artist draws it), no path needed", async () => {
  const { turnActions } = await import("../../src/providers.js");
  const actions = turnActions({ sketch: [{ kind: "drawing", points: [[40, 100], [280, 400]], name: "", color: "", subject: "a cat asleep on the shelf" }] }, { width: 320, height: 640, current: 0 });
  const draw = actions.find((a) => a.name === "draw");
  assert.ok(draw, JSON.stringify(actions));
  assert.equal(draw.args.shapes[0].subject, "a cat asleep on the shelf");
  assert.equal(draw.args.shapes[0].kind, "drawing");
  // (in Gemini's 0–1000 [y, x], as the phone takes it)
  assert.deepEqual(draw.args.shapes[0].points[0], [156, 125]);
});

test("parts that move: read from data-move and data-pivot (through their group's transform), one id a part", () => {
  const { els } = read(`<svg viewBox="0 0 100 100"><g transform="translate(0 10)" data-move="sway" data-pivot="50 50"><path d="M0 0L5 5" stroke="red"/><g data-move="spin"><circle r="3" fill="blue"/></g></g><rect x="1" y="1" width="3" height="3" fill="red" data-move="pulse"/><circle r="2" fill="red" data-move="dance"/></svg>`);
  assert.deepEqual(els.map((e) => e.mv), [{ id: 1, kind: "sway", pivot: [50, 60] }, { id: 1, kind: "sway", pivot: [50, 60] }, { id: 2, kind: "pulse" }, undefined]);
  // (the dragon's: its wings, its tail, its fire, its embers)
  const kinds = [...new Map(read(DRAGON).els.filter((e) => e.mv).map((e) => [e.mv.id, e.mv.kind])).values()];
  assert.deepEqual(kinds, ["sway", "sway", "sway", "flicker", "bob"]);
});

test("how a moving part moves: eased in, then each in its own way about its pivot; soft colour shimmers", async () => {
  const { artMotion, artShimmer, movePivot, shimmers } = await import("../../public/lib/art.js");
  const size = { w: 400, h: 300 };
  const at = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  // (at the start, nothing's moved yet)
  for (const kind of ["sway", "bob", "flicker", "pulse", "swim", "drift"]) {
    const { m } = artMotion({ kind, pivot: [100, 200], phase: 0.3 }, 0, size);
    assert.deepEqual(at(m, 120, 150).map((v) => Math.round(v * 1000) / 1000), [120, 150], kind);
  }
  // a sway turns about its pivot: the pivot stays put, a point above it moves
  const sway = artMotion({ kind: "sway", pivot: [100, 200], phase: 1 }, 2000, size).m;
  assert.deepEqual(at(sway, 100, 200).map(Math.round), [100, 200]);
  assert.ok(Math.abs(at(sway, 100, 100)[0] - 100) > 0.5);
  // a spin goes all the way round; a bob only up and down; a flicker dims a little
  const spin = artMotion({ kind: "spin", pivot: [0, 0] }, 0.35 * 1000 + 1600, size).m;
  assert.ok(Math.abs(spin[0] + 1) < 1e-6, "half a turn in 1.6 s");
  const bob = artMotion({ kind: "bob", phase: 0 }, 650, size).m;
  assert.equal(bob[4], 0);
  assert.ok(Math.abs(bob[5]) > 1);
  assert.ok(artMotion({ kind: "flicker", pivot: [0, 0], phase: 0 }, 1000, size).alpha < 1);
  assert.deepEqual(movePivot({ kind: "sway", box: { x0: 0, y0: 0, x1: 10, y1: 20 } }), [5, 20]);
  assert.deepEqual(movePivot({ kind: "spin", box: { x0: 0, y0: 0, x1: 10, y1: 20 } }), [5, 10]);
  assert.equal(artShimmer(0), 1);
  assert.ok(shimmers({ alpha: 0.6 }, false) && !shimmers({ alpha: 0.2 }, false) && !shimmers({ alpha: 0.6 }, true) && !shimmers({ alpha: 1 }, false));
});
