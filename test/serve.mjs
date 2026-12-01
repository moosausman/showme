// A local server without wrangler: the Worker (src/worker.js) on /api/*, public/ for everything else, and test/
// under /__test/ (fake-camera truth, test scripts). Secrets come from .dev.vars or the environment.
//
//   node test/serve.mjs [--port 8787] [--fake-providers] [--fake-voice]
//
// --fake-providers answers /api/ask with public/mock/mock-response.json and /api/live-token with a fake token, so the
// server routes, the access code and the rate limits can be tried with no API keys. --fake-voice (with it) adds
// ElevenLabs stand-ins: silence for speech, fixed words for speech-to-text (to try the latency bench with no keys).
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { makeWorker } from "../src/worker.js";
import { normAnswer } from "../public/lib/norm.js";
import { SvgStream } from "../public/lib/svgart.js";
import { PartStream } from "../public/lib/model3d.js";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const args = process.argv.slice(2);
const port = Number(args[args.indexOf("--port") + 1]) || Number(process.env.PORT) || 8787;
const fake = args.includes("--fake-providers");
const fakeVoice = fake && args.includes("--fake-voice");

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".y4m": "application/octet-stream",
  ".wasm": "application/wasm",
  ".task": "application/octet-stream",
  ".tflite": "application/octet-stream",
  ".woff2": "font/woff2",
};

async function devVars() {
  const env = {};
  try {
    const text = await readFile(join(root, ".dev.vars"), "utf8");
    for (const line of text.split("\n")) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (m && !line.trim().startsWith("#")) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch {
    /* none */
  }
  return env;
}

// the [vars] from wrangler.toml
async function tomlVars() {
  const env = {};
  const text = await readFile(join(root, "wrangler.toml"), "utf8");
  const block = text.split("[vars]")[1]?.split(/\n\[/)[0] ?? "";
  for (const line of block.split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*"([^"]*)"/.exec(line);
    if (m) env[m[1]] = m[2];
  }
  return env;
}

async function serveFile(dir, path) {
  const p = normalize(join(dir, decodeURIComponent(path)));
  if (!p.startsWith(dir)) return new Response("Forbidden", { status: 403 });
  let file = p;
  try {
    const s = await stat(file);
    if (s.isDirectory()) file = join(file, "index.html");
    const body = await readFile(file);
    return new Response(body, { headers: { "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-store" } });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

const env = { ...(await tomlVars()), ...(await devVars()), ...Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(GEMINI_|ANTHROPIC_|ELEVENLABS_|ACCESS_CODE|CLAUDE_|DEFAULT_PROVIDER|LIVE_)/.test(k))) };
if (fake) {
  env.GEMINI_API_KEY ||= "fake";
  env.ACCESS_CODE ||= "test";
}
const publicDir = join(root, "public");
const testDir = join(root, "test");
env.ASSETS = { fetch: (req) => serveFile(publicDir, new URL(req.url).pathname) };

const deps = {};
if (fake) {
  const mock = JSON.parse(await readFile(join(publicDir, "mock/mock-response.json"), "utf8"));
  deps.providers = { gemini: async () => normAnswer(mock, "gemini"), claude: async () => normAnswer(mock, "gemini") };
  deps.fetch = async () => new Response(JSON.stringify({ name: "auth_tokens/fake" }), { headers: { "content-type": "application/json" } });
  // (Claude live stand-ins: a check that always says "not yet", a turn that says hello)
  deps.claudeCheck = async () => ({ status: "not_yet", what_is_off: "", confidence: 0.5 });
  deps.claudeTurn = async () => ({ say: "Hello from the stand-in.", actions: [] });
  // (pointing: always the middle of the picture)
  deps.pointAt = async () => ({ found: true, point: [0.5, 0.5], box: [0.45, 0.45, 0.55, 0.55], confidence: 0.5, provider: "claude", model: "claude-haiku-5-5", usage: { input_tokens: 400, output_tokens: 30 } });
  // (the artist: the canned dragon, read and written element by element as the real one is, a little at a time)
  const dragon = await readFile(join(publicDir, "mock/art/dragon.svg"), "utf8");
  deps.claudeDraw = async (env, req, { write }) => {
    let n = 0;
    const svg = new SvgStream({ onView: (v) => write({ t: "view", ...v }), onElement: (el) => (n++, write({ t: "el", ...el })) });
    for (let i = 0; i < dragon.length; i += 400) {
      svg.feed(dragon.slice(i, i + 400));
      await new Promise((r) => setTimeout(r, 15));
    }
    svg.end();
    write({ t: "end", provider: "claude", model: "claude-opus-5-5", usage: { input_tokens: 2400, output_tokens: 3000, speed: "fast" }, n, stop: "end_turn" });
  };
  // (whichever draws: the stand-in Gemini key would otherwise pick a real Gemini call)
  deps.geminiDraw = deps.claudeDraw;
  // (the builder: a canned model, the tank if that's what's asked for, else the jet engine, read and written part by
  // part as the real one is, a line at a time)
  const canned = { tank: await readFile(join(publicDir, "mock/model3d/tank.jsonl"), "utf8"), engine: await readFile(join(publicDir, "mock/model3d/jet-engine.jsonl"), "utf8") };
  deps.claudeBuild = async (env, req, { write }) => {
    const parts = new PartStream({ onMeta: (m) => write({ t: "meta", ...m }), onPart: (p) => write({ t: "part", ...p }) });
    const text = /tank/i.test(req.subject || "") ? canned.tank : canned.engine;
    for (const line of text.split("\n")) {
      parts.feed(`${line}\n`);
      await new Promise((r) => setTimeout(r, 40));
    }
    parts.end();
    write({ t: "end", provider: "claude", model: "claude-opus-5-5", usage: { input_tokens: 2600, output_tokens: 2400, speed: "fast" }, n: parts.count, stop: "end_turn" });
  };
  deps.geminiBuild = deps.claudeBuild;
  deps.claudeTurnStream = async (env, req, { write, tts }) => {
    write({ t: "time", stage: "ttft", ms: 5 });
    write({ t: "sayd", text: "Hello from the stand-in." });
    write({ t: "say", text: "Hello from the stand-in." });
    if (tts) write({ t: "audio", data: Buffer.alloc(4800).toString("base64"), rate: 24000 });
    write({ t: "actions", actions: [] });
    write({ t: "end", say: "Hello from the stand-in." });
  };
}
if (fakeVoice) {
  env.ELEVENLABS_API_KEY ||= "fake";
  env.ANTHROPIC_API_KEY ||= "fake"; // (its calls are the stand-ins above)
  const tokenFetch = deps.fetch;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  deps.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes("/text-to-speech/")) {
      await wait(60);
      // (about a second of silence: PCM, or bytes standing in for an MP3)
      return new Response(new Uint8Array(u.includes("pcm_") ? 48000 : 16000), { headers: { "content-type": u.includes("pcm_") ? "audio/pcm" : "audio/mpeg" } });
    }
    if (u.endsWith("/speech-to-text")) {
      await wait(250);
      return Response.json({ text: "How do I connect my laptop to this TV?", language_code: "eng" });
    }
    if (u.includes("/single-use-token/")) return Response.json({ token: "fake-single-use" });
    return tokenFetch(url, opts);
  };
}
const worker = makeWorker(deps);

const server = createServer(async (req, res) => {
  try {
    // (behind a tunnel, the address the phone used: its scheme and host, as the tunnel passes them on)
    const proto = String(req.headers["x-forwarded-proto"] || "http").split(",")[0].trim();
    const host = String(req.headers["x-forwarded-host"] || req.headers.host).split(",")[0].trim();
    const url = new URL(req.url, `${proto === "https" ? "https" : "http"}://${host}`);
    let response;
    if (url.pathname.startsWith("/__test/")) response = await serveFile(testDir, url.pathname.slice("/__test".length));
    else {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      const request = new Request(url, { method: req.method, headers, body: req.method === "GET" || req.method === "HEAD" ? undefined : body });
      response = await worker.fetch(request, env);
    }
    const type = response.headers.get("content-type") || "";
    if (response.ok && response.body && /ndjson|audio\/pcm|audio\/mpeg/.test(type)) {
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.flushHeaders?.();
      const reader = response.body.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        res.write(Buffer.from(value));
      }
      res.end();
      return;
    }
    const body = Buffer.from(await response.arrayBuffer());
    // API errors, in this window (with what the API said), so they can be seen and fixed
    if (url.pathname.startsWith("/api/") && response.status >= 400) {
      let why = "";
      try {
        const j = JSON.parse(body.toString("utf8"));
        why = [j.error, j.message, j.detail && String(j.detail).replace(/\s+/g, " ").slice(0, 200)].filter(Boolean).join(" · ");
      } catch {
        /* not JSON */
      }
      console.log(`${new Date().toLocaleTimeString()}  ${req.method} ${url.pathname} → ${response.status}  ${why}`);
    }
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(body);
  } catch (err) {
    res.writeHead(500, { "content-type": "text/plain" });
    res.end(String(err?.stack || err));
  }
});

server.listen(port, "127.0.0.1", () => {
  const keys = ["GEMINI_API_KEY", "ANTHROPIC_API_KEY", "ELEVENLABS_API_KEY", "ACCESS_CODE"].map((k) => `${k} ${env[k] ? "set" : "missing"}`).join(", ");
  console.log(`showme on http://127.0.0.1:${port}  (${fake ? "fake providers; " : ""}${keys})`);
  console.log(`  demo with no keys:  http://127.0.0.1:${port}/?mock=live   or   ?mock=1`);
});
