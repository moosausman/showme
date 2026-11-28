// The latency bench (part 2): how long from letting go of the talk button to the first word heard, and from an
// action to its verdict. The old way (as it was before part 2) against the new, through the running server:
//
//   old  batch speech-to-text after letting go → one JSON turn (Sonnet) → the whole MP3 downloaded, then played;
//        a check of the full frame (Sonnet) every 2.5 s
//   new  realtime speech-to-text while holding (the words ready at once) → the streamed turn, its first sentence
//        spoken by ElevenLabs while Claude's still writing; a check of a close-up round the target and a thumbnail
//        (Haiku, no extended thinking) once the tracker sees a change settle (0.6 s)
//
//   node test/bench-latency.mjs [--url http://127.0.0.1:8787] [--code CODE] [--runs 3] [--photo frame.jpg]
//                               [--target 0.42,0.55] [--voice 21m00Tcm4TlvDq8ikWAM]
//
// The server needs real keys (ANTHROPIC_API_KEY and ELEVENLABS_API_KEY in its environment: npm run serve). The keys
// never leave it; this only talks to the server. Every run is paid: about 6 Claude calls, 3 speech clips and 2
// transcriptions. Needs Playwright (npm i -D playwright) to make the JPEGs, and Node 22+ for realtime (WebSocket).
// Results: a table, and test/out/latency.json.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { loadPlaywright } from "./pw.mjs";

const arg = (name, dflt) => (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : dflt);
const URL_BASE = arg("url", "http://127.0.0.1:8787");
const CODE = arg("code", process.env.ACCESS_CODE || "");
const RUNS = Math.max(1, Number(arg("runs", 3)) || 3);
const PHOTO = arg("photo", "");
const TARGET = arg("target", "0.42,0.55").split(",").map(Number);
const VOICE = arg("voice", "21m00Tcm4TlvDq8ikWAM");
const QUESTION = "How do I connect my laptop to this TV?";
const STEP = { text: "Plug the HDMI cable into the HDMI 1 port", done_when: "an HDMI plug is pushed fully into the HDMI 1 port", common_mistakes: ["the plug is in HDMI 2", "the plug is only half in"] };
const OLD = { model: "claude-sonnet-5-5", effort: "low", checkEveryMs: 2500 };
const SETTLE_MS = 600; // (the phone's own wait for the change to settle, before it checks)
const out = fileURLToPath(new URL("./out/", import.meta.url));

const headers = (type = "application/json") => ({ "content-type": type, ...(CODE ? { "x-access-code": CODE } : {}) });
const now = () => performance.now();
const median = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : null;
};

async function post(path, body, type) {
  const res = await fetch(`${URL_BASE}${path}`, { method: "POST", headers: headers(type), body: type ? body : JSON.stringify(body) });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${path}: HTTP ${res.status} ${text.slice(0, 200)}`);
  }
  return res;
}

/** The pictures the phone would send: the whole frame (768 px on its long side), and for a check a close-up round
 *  the target (384 px) with a thumbnail (256 px). From --photo, else a drawn stand-in for the back of a TV. */
async function pictures() {
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const photo = PHOTO ? `data:image/jpeg;base64,${(await readFile(PHOTO)).toString("base64")}` : null;
  const pics = await page.evaluate(async ({ photo, target }) => {
    let src;
    if (photo) {
      src = new Image();
      src.src = photo;
      await src.decode();
    } else {
      // the back of a TV: a dark panel, a row of labelled ports
      src = document.createElement("canvas");
      src.width = 720;
      src.height = 1280;
      const g = src.getContext("2d");
      g.fillStyle = "#2b2d31";
      g.fillRect(0, 0, 720, 1280);
      g.fillStyle = "#1b1c1f";
      g.fillRect(60, 520, 600, 300);
      const ports = [["HDMI 1", 150], ["HDMI 2", 300], ["USB", 450], ["LAN", 580]];
      for (const [label, x] of ports) {
        g.fillStyle = "#0d0d0e";
        g.fillRect(x - 45, 640, 90, 40);
        g.fillStyle = "#cfcfcf";
        g.font = "600 22px sans-serif";
        g.textAlign = "center";
        g.fillText(label, x, 720);
      }
      g.fillStyle = "#444";
      g.fillRect(240, 120, 240, 60);
    }
    const W = src.naturalWidth || src.width, H = src.naturalHeight || src.height;
    const jpeg = (c, q) => c.toDataURL("image/jpeg", q).split(",")[1];
    const draw = (w, h, sx = 0, sy = 0, sw = W, sh = H) => {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      c.getContext("2d").drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
      return c;
    };
    const k = 768 / Math.max(W, H);
    const full = { w: Math.round(W * k), h: Math.round(H * k) };
    full.b64 = jpeg(draw(full.w, full.h), 0.7);
    const side = Math.round(Math.min(W, H) * 0.35);
    const x0 = Math.round(Math.min(Math.max(0, target[0] * W - side / 2), W - side));
    const y0 = Math.round(Math.min(Math.max(0, target[1] * H - side / 2), H - side));
    const crop = { w: 384, h: 384, b64: jpeg(draw(384, 384, x0, y0, side, side), 0.8) };
    const t = 256 / Math.max(W, H);
    const thumb = jpeg(draw(Math.round(W * t), Math.round(H * t)), 0.7);
    return { full, crop, thumb };
  }, { photo, target: PHOTO ? TARGET : [150 / 720, 660 / 1280] });
  await browser.close();
  return pics;
}

/** 24 kHz PCM (from ElevenLabs) → 16 kHz, as the phone's mic sends it */
function to16k(pcm24) {
  const src = new Int16Array(pcm24.buffer, pcm24.byteOffset, pcm24.byteLength >> 1);
  const n = Math.floor((src.length * 2) / 3);
  const outPcm = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const x = i * 1.5, j = Math.floor(x), f = x - j;
    outPcm[i] = Math.round(src[j] * (1 - f) + (src[Math.min(src.length - 1, j + 1)] || 0) * f);
  }
  return outPcm;
}

function wav(pcm, rate) {
  const b = Buffer.alloc(44 + pcm.length * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + pcm.length * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(pcm.length * 2, 40);
  Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).copy(b, 44);
  return b;
}

/** Old: the whole clip to batch speech-to-text after letting go */
async function sttBatch(pcm16) {
  const t0 = now();
  const res = await post("/api/listen?lang=en", wav(pcm16, 16000), "audio/wav");
  const { text } = await res.json();
  return { ms: now() - t0, text };
}

/** New: streamed to realtime speech-to-text while "held" (at the speed it's spoken); the time is from letting go to
 *  the committed words */
async function sttRealtime(pcm16) {
  if (typeof WebSocket === "undefined") return { ms: null, text: "", note: "no WebSocket in this Node (22+ has it)" };
  const t = await (await post("/api/stt-token", {})).json();
  const q = new URLSearchParams({ model_id: t.model, token: t.token, audio_format: "pcm_16000", commit_strategy: "manual", language_code: "en" });
  const ws = new WebSocket(`${t.url}?${q}`);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error("realtime speech-to-text didn't open"));
  });
  let partial = "";
  let committed = null;
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.message_type === "partial_transcript") partial = msg.text || "";
    else if (msg.message_type === "committed_transcript") committed?.(msg.text || partial);
  };
  const CH = 640; // 40 ms
  for (let i = 0; i < pcm16.length; i += CH) {
    const piece = pcm16.subarray(i, i + CH);
    ws.send(JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: Buffer.from(piece.buffer, piece.byteOffset, piece.byteLength).toString("base64"), commit: false, sample_rate: 16000 }));
    await new Promise((r) => setTimeout(r, 40));
  }
  const t0 = now();
  const text = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(partial), 4000);
    committed = (txt) => {
      clearTimeout(timer);
      resolve(txt);
    };
    ws.send(JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: 16000 }));
  });
  const ms = now() - t0;
  ws.close();
  return { ms, text };
}

const turnBody = (pics, said) => ({ image: pics.full.b64, width: pics.full.w, height: pics.full.h, said, job: "plan", steps: [], current: 0, history: [], lang: "en" });

/** Old: one JSON turn, then the whole MP3 */
async function turnOld(pics, said) {
  const t0 = now();
  const res = await post("/api/turn", { ...turnBody(pics, said), stream: false, model: OLD.model, effort: OLD.effort });
  const turn = await res.json();
  const tTurn = now() - t0;
  const t1 = now();
  const mp3 = await (await post("/api/say", { text: turn.say, voice: VOICE })).arrayBuffer();
  const tSay = now() - t1;
  return { turn: tTurn, say: tSay, firstWord: tTurn + tSay, bytes: mp3.byteLength, model: turn.model, saidBack: turn.say };
}

/** New: the streamed turn with its audio (the server's default model for planning) */
async function turnNew(pics, said) {
  const t0 = now();
  const res = await post("/api/turn", { ...turnBody(pics, said), tts: { voice: VOICE } });
  const r = { server: {} };
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    r.firstByte ??= now() - t0;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const ev = JSON.parse(line);
      const t = now() - t0;
      if (ev.t === "sayd") r.firstText ??= t;
      else if (ev.t === "say") r.say = t;
      else if (ev.t === "audio") r.firstAudio ??= t;
      else if (ev.t === "actions") r.actions = t;
      else if (ev.t === "time") r.server[ev.stage] = ev.ms;
      else if (ev.t === "end") Object.assign(r, { end: t, model: ev.model, saidBack: ev.say });
      else if (ev.t === "error") throw new Error(`turn: ${ev.message}`);
      else if (ev.t === "tts_error") r.ttsError = ev.message;
    }
  }
  // (the phone starts playing 40 ms after the first audio arrives)
  r.firstWord = r.firstAudio != null ? r.firstAudio + 40 : null;
  return r;
}

async function checkOnce(body) {
  const t0 = now();
  const v = await (await post("/api/check", { step: STEP, target: "HDMI 1 port", ...body })).json();
  return { ms: now() - t0, status: v.status, confidence: v.confidence, model: v.model };
}

async function main() {
  console.log(`showme latency bench → ${URL_BASE} (${RUNS} run${RUNS > 1 ? "s" : ""}; paid calls)`);
  const session = await (await fetch(`${URL_BASE}/api/session`, { headers: headers() })).json().catch(() => ({}));
  if (!session.claude || !session.elevenlabs) throw new Error("the server needs ANTHROPIC_API_KEY and ELEVENLABS_API_KEY set (npm run serve, with them in your environment)");
  const pics = await pictures();
  const question24 = new Uint8Array(await (await post("/api/say", { text: QUESTION, voice: VOICE, format: "pcm" })).arrayBuffer());
  const pcm16 = to16k(question24.byteLength % 2 ? question24.subarray(0, -1) : question24);
  console.log(`question: ${(pcm16.length / 16000).toFixed(1)} s of speech · frame ${pics.full.w}×${pics.full.h} (${Math.round(pics.full.b64.length / 1024)} KB) · close-up 384×384 (${Math.round(pics.crop.b64.length / 1024)} KB) + thumb (${Math.round(pics.thumb.length / 1024)} KB)`);
  const runs = [];
  for (let i = 0; i < RUNS; i++) {
    const r = {};
    r.sttOld = await sttBatch(pcm16);
    r.sttNew = await sttRealtime(pcm16).catch((err) => ({ ms: null, text: "", note: err.message }));
    const said = r.sttNew.text || r.sttOld.text || QUESTION;
    r.turnOld = await turnOld(pics, said);
    r.turnNew = await turnNew(pics, said);
    r.checkOld = await checkOnce({ image: pics.full.b64, width: pics.full.w, height: pics.full.h, model: OLD.model });
    r.checkNew = await checkOnce({ image: pics.crop.b64, width: 384, height: 384, thumb: pics.thumb });
    r.checkNewSonnet = await checkOnce({ image: pics.crop.b64, width: 384, height: 384, thumb: pics.thumb, model: "claude-sonnet-5-5" });
    r.releaseToWordOld = r.sttOld.ms + r.turnOld.firstWord;
    r.releaseToWordNew = r.turnNew.firstWord != null ? (r.sttNew.ms ?? r.sttOld.ms) + r.turnNew.firstWord : null;
    // action → verdict: the old loop waited for its next 2.5 s tick (1.25 s on average); the new waits for the change
    // to settle
    r.actionToVerdictOld = OLD.checkEveryMs / 2 + r.checkOld.ms;
    r.actionToVerdictNew = SETTLE_MS + r.checkNew.ms;
    runs.push(r);
    console.log(`run ${i + 1}: release→first word ${Math.round(r.releaseToWordOld)} → ${r.releaseToWordNew != null ? Math.round(r.releaseToWordNew) : "–"} ms · action→verdict ${Math.round(r.actionToVerdictOld)} → ${Math.round(r.actionToVerdictNew)} ms`);
  }
  const m = (f) => median(runs.map(f));
  const row = (label, old, nu) => console.log(`  ${label.padEnd(34)} ${String(old == null ? "–" : Math.round(old)).padStart(6)} ${String(nu == null ? "–" : Math.round(nu)).padStart(8)}`);
  console.log(`\nmedians (ms)                         before    after`);
  row("speech-to-text (release → words)", m((r) => r.sttOld.ms), m((r) => r.sttNew.ms));
  row("turn: first byte", m((r) => r.turnOld.turn), m((r) => r.turnNew.firstByte));
  row("turn: first words written", m((r) => r.turnOld.turn), m((r) => r.turnNew.firstText));
  row("turn: first audio", m((r) => r.turnOld.firstWord), m((r) => r.turnNew.firstAudio));
  row("turn: actions (marks)", m((r) => r.turnOld.turn), m((r) => r.turnNew.actions));
  row("RELEASE → FIRST WORD (target 2000)", m((r) => r.releaseToWordOld), m((r) => r.releaseToWordNew));
  row("check request", m((r) => r.checkOld.ms), m((r) => r.checkNew.ms));
  row("ACTION → VERDICT (target 2000)", m((r) => r.actionToVerdictOld), m((r) => r.actionToVerdictNew));
  console.log(`\n  check models: before ${runs[0].checkOld.model}, after ${runs[0].checkNew.model} (${Math.round(m((r) => r.checkNew.ms))} ms) vs Sonnet on the same close-up ${Math.round(m((r) => r.checkNewSonnet.ms))} ms`);
  console.log(`  turn models: before ${runs[0].turnOld.model}, after ${runs[0].turnNew.model}`);
  if (runs[0].sttNew.note) console.log(`  realtime speech-to-text didn't run (${runs[0].sttNew.note}): "after" used batch's time`);
  if (runs[0].turnNew.ttsError) console.log(`  the streamed speech failed: ${runs[0].turnNew.ttsError}`);
  console.log("  (the check's accuracy, Haiku against Sonnet: node test/eval-checks.mjs --models claude-haiku-5-5,claude-sonnet-5-5)");
  await mkdir(out, { recursive: true });
  await writeFile(`${out}latency.json`, JSON.stringify({ at: new Date().toISOString(), url: URL_BASE, runs }, null, 2));
  console.log(`\nall the numbers: test/out/latency.json`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
