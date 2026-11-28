// Pointing accuracy (plan §10): photos with the right spot labelled → how often each model's first mark lands on it.
//
//   node test/eval-pointing.mjs [--url http://127.0.0.1:8787] [--code CODE] [--providers gemini,claude] [--live]
//
// Put photos in test/photos/ and describe them in test/photos/labels.json (see labels.example.json): for each, the
// question and the target as a box [x0, y0, x1, y1] in 0–1 of the photo. Snapshot mode is asked through the running
// server's /api/ask (npm run dev or npm run serve, with real keys); --live also sends each photo as a single frame
// into a Gemini Live session (through /api/live-token) and waits for its point_at. Every call costs money: 30 photos
// × 2 providers is 60 snapshot calls, plus 30 short Live sessions with --live. Results go to test/out/eval.json.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { normMarks } from "../public/lib/norm.js";

const arg = (name, dflt) => (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : dflt);
const URL_BASE = arg("url", "http://127.0.0.1:8787");
const CODE = arg("code", process.env.ACCESS_CODE || "");
const PROVIDERS = arg("providers", "gemini,claude").split(",");
const LIVE = process.argv.includes("--live");
const dir = fileURLToPath(new URL("./photos/", import.meta.url));
const out = fileURLToPath(new URL("./out/", import.meta.url));

/** A JPEG's width and height, from its start-of-frame marker */
export function jpegSize(buf) {
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return null;
}

const hit = (mark, box, margin = 0.02) => !!mark && mark.x >= box[0] - margin && mark.x <= box[2] + margin && mark.y >= box[1] - margin && mark.y <= box[3] + margin;

async function askSnapshot(provider, item, image, size) {
  const t0 = Date.now();
  const res = await fetch(`${URL_BASE}/api/ask`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-access-code": CODE, origin: URL_BASE },
    body: JSON.stringify({ image, ...size, question: item.question, provider }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { error: data.message || data.error || `HTTP ${res.status}`, ms: Date.now() - t0 };
  const mark = data.steps?.[0]?.marks?.[0] ?? null;
  return { provider: data.provider, mark, ms: Date.now() - t0, needView: data.need_view };
}

async function askLive(item, image) {
  const t0 = Date.now();
  const tok = await fetch(`${URL_BASE}/api/live-token`, { method: "POST", headers: { "content-type": "application/json", "x-access-code": CODE, origin: URL_BASE }, body: "{}" }).then((r) => r.json());
  if (!tok.token) return { error: tok.message || tok.error || "no token" };
  return new Promise((resolve) => {
    const ws = new WebSocket(`${tok.wsUrl}?access_token=${encodeURIComponent(tok.token)}`);
    const done = (r) => {
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        /* closed */
      }
      resolve({ ...r, ms: Date.now() - t0 });
    };
    const timer = setTimeout(() => done({ error: "no point_at within 25 s" }), 25000);
    ws.onopen = () => ws.send(JSON.stringify({ setup: tok.setup }));
    ws.onmessage = async (ev) => {
      const msg = JSON.parse(typeof ev.data === "string" ? ev.data : await ev.data.text());
      if (msg.setupComplete) {
        ws.send(JSON.stringify({ realtimeInput: { video: { data: image, mimeType: "image/jpeg" } } }));
        ws.send(JSON.stringify({ realtimeInput: { text: `${item.question} (Point at it.)` } }));
      }
      for (const call of msg.toolCall?.functionCalls ?? []) {
        ws.send(JSON.stringify({ toolResponse: { functionResponses: [{ id: call.id, name: call.name, response: { ok: true } }] } }));
        if (call.name === "point_at") return done({ mark: normMarks(call.args?.marks, "gemini")[0] ?? null });
        if (call.name === "need_view") return done({ needView: call.args?.instruction, mark: null });
      }
    };
    ws.onerror = () => done({ error: "websocket error" });
  });
}

async function main() {
  let labels;
  try {
    labels = JSON.parse(await readFile(`${dir}labels.json`, "utf8"));
  } catch {
    console.log("No test/photos/labels.json yet: copy labels.example.json, add your photos, and label each target.");
    process.exit(1);
  }
  const rows = [];
  for (const item of labels) {
    const buf = await readFile(`${dir}${item.file}`);
    const size = jpegSize(buf);
    if (!size) {
      console.log(`skip ${item.file}: not a JPEG`);
      continue;
    }
    if (buf.length > 1.5 * 1024 * 1024) {
      console.log(`skip ${item.file}: over 1.5 MB (resize it)`);
      continue;
    }
    const image = buf.toString("base64");
    const row = { file: item.file, question: item.question };
    for (const p of PROVIDERS) {
      const r = await askSnapshot(p, item, image, size);
      row[p] = { ...r, hit: hit(r.mark, item.target.box) };
    }
    if (LIVE) {
      const r = await askLive(item, image);
      row.live = { ...r, hit: hit(r.mark, item.target.box) };
    }
    rows.push(row);
    console.log(`${item.file}: ${[...PROVIDERS, ...(LIVE ? ["live"] : [])].map((p) => `${p} ${row[p].error ? `error (${row[p].error})` : row[p].hit ? "hit" : "miss"} ${row[p].ms ?? "?"} ms`).join(" · ")}`);
  }
  const summary = {};
  for (const p of [...PROVIDERS, ...(LIVE ? ["live"] : [])]) {
    const ok = rows.filter((r) => !r[p].error);
    const ms = ok.map((r) => r[p].ms).sort((a, b) => a - b);
    summary[p] = { photos: rows.length, answered: ok.length, hits: ok.filter((r) => r[p].hit).length, hitRate: ok.length ? ok.filter((r) => r[p].hit).length / ok.length : null, medianMs: ms[ms.length >> 1] ?? null };
  }
  console.table(summary);
  await mkdir(out, { recursive: true });
  await writeFile(`${out}eval.json`, JSON.stringify({ summary, rows }, null, 2));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
