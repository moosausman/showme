// The pointing eval (part 3): on your own labelled photos, how often each model and approach puts its point on the
// target, how long it takes and what it costs. Use it to pick the defaults (POINT_PROVIDER, POINT_PASSES and the
// pointing model, CLAUDE_POINT_MODEL).
//
//   node test/eval-pointing.mjs [--url http://127.0.0.1:8787] [--code CODE] [--approaches a,b,…] [--dir test/pointing]
//
// Photos go in test/pointing/ (JPEGs), described in test/pointing/labels.json (see labels.example.json): for each,
// the question, a short label for the target ("HDMI port") and the target's box [x0, y0, x1, y1] in 0–1 of the
// photo (x across, y down). Mark "small": true on ports, holes, buttons and switches, or leave it out and it's worked
// out from the box.
//
// The approaches (each through your running server, which holds the keys; every call is paid):
//   turn              Claude's plan turn on its own (/api/turn: what the phone shows first)
//   snapshot          snapshot mode's answer (/api/ask, Claude)
//   claude-haiku      /api/point on the whole photo with Claude Haiku 5.5            (+zoom: then a close-up pass)
//   claude-sonnet     the same with Claude Sonnet 5.5                                 (+zoom)
//   gemini            /api/point with Gemini (gemini-3.7-flash), if the server has a Gemini key   (+zoom)
// "+zoom" is the two-pass approach: a rough point on the whole photo, then a close-up a quarter of the photo wide
// round it, asked again, mapped back. Pictures are made the way the phone makes them (768 px for the whole photo,
// 512 px for a close-up of the full-size photo), with Playwright (npm i -D playwright).
// Results: a table, and test/out/pointing-eval.json.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { normMarks } from "../public/lib/norm.js";
import { cropAround, fromCrop, hits, iou, isSmall, POINTING } from "../public/lib/pointing.js";
import { callCost } from "../public/lib/prices.js";
import { loadPlaywright } from "./pw.mjs";

const arg = (name, dflt) => (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : dflt);
const URL_BASE = arg("url", "http://127.0.0.1:8787");
const CODE = arg("code", process.env.ACCESS_CODE || "");
const dir = (arg("dir", "") || fileURLToPath(new URL("./pointing/", import.meta.url))).replace(/\/?$/, "/");
const out = fileURLToPath(new URL("./out/", import.meta.url));
const ALL = ["turn", "snapshot", "claude-haiku", "claude-haiku+zoom", "claude-sonnet", "claude-sonnet+zoom", "gemini", "gemini+zoom"];
const MODELS = { "claude-haiku": "claude-haiku-5-5", "claude-sonnet": "claude-sonnet-5-5" };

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

/** A labelled photo, from either format (the old {target: {box}} too) */
export function readLabel(item) {
  const box = item.box || item.target?.box;
  return { file: item.file, question: item.question || `Where is the ${item.label}?`, label: item.label || item.target?.label || "the target", box, small: item.small ?? isSmall({ kind: "arrow", box }, 1) };
}

/** One approach's results over all the photos → the summary row */
export function summarize(rows, approach) {
  const done = rows.map((r) => r[approach]).filter((x) => x && !x.error);
  const small = rows.filter((r) => r.small).map((r) => r[approach]).filter((x) => x && !x.error);
  const ms = done.map((x) => x.ms).sort((a, b) => a - b);
  const costs = done.map((x) => x.cost).filter((c) => c != null);
  const rate = (xs) => (xs.length ? +(xs.filter((x) => x.hit).length / xs.length).toFixed(3) : null);
  return {
    photos: rows.length,
    answered: done.length,
    hitRate: rate(done),
    smallHitRate: rate(small),
    meanIoU: done.length ? +(done.reduce((s, x) => s + (x.iou || 0), 0) / done.length).toFixed(3) : null,
    medianMs: ms.length ? ms[ms.length >> 1] : null,
    p90Ms: ms.length ? ms[Math.min(ms.length - 1, Math.floor(ms.length * 0.9))] : null,
    costPerPhoto: costs.length ? +(costs.reduce((a, b) => a + b, 0) / costs.length).toFixed(5) : null,
  };
}

/** The best approach: the highest hit rate, then (within 3 points of it) the quickest */
export function pick(summary) {
  const rows = Object.entries(summary).filter(([, s]) => s.hitRate != null);
  if (!rows.length) return null;
  const best = Math.max(...rows.map(([, s]) => s.hitRate));
  return rows.filter(([, s]) => s.hitRate >= best - 0.03).sort((a, b) => (a[1].medianMs ?? 1e9) - (b[1].medianMs ?? 1e9))[0][0];
}

async function post(path, body) {
  const t0 = Date.now();
  const res = await fetch(`${URL_BASE}${path}`, { method: "POST", headers: { "content-type": "application/json", ...(CODE ? { "x-access-code": CODE } : {}) }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error || `HTTP ${res.status}`);
  return { data, ms: Date.now() - t0 };
}

/** Pictures made as the phone makes them, in a headless browser */
async function imager() {
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const draw = (args) => page.evaluate(async ({ crop, long, out }) => {
    const img = window.__img;
    const W = img.naturalWidth, H = img.naturalHeight;
    const c = document.createElement("canvas");
    let sx = 0, sy = 0, sw = W, sh = H;
    if (crop) {
      [sx, sy, sw, sh] = [crop.x0, crop.y0, crop.side, crop.side];
      [c.width, c.height] = [out, out];
    } else {
      const k = Math.min(1, long / Math.max(W, H));
      [c.width, c.height] = [Math.round(W * k), Math.round(H * k)];
    }
    c.getContext("2d").drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
    return { image: c.toDataURL("image/jpeg", 0.82).split(",")[1], w: c.width, h: c.height };
  }, args);
  return {
    async load(buf) {
      await page.evaluate(async (b64) => {
        const img = new Image();
        img.src = `data:image/jpeg;base64,${b64}`;
        await img.decode();
        window.__img = img;
      }, buf.toString("base64"));
    },
    full: (long = 768) => draw({ crop: null, long, out: 0 }),
    crop: (crop, out = POINTING.cropOut) => draw({ crop, long: 0, out }),
    close: () => browser.close(),
  };
}

/** One approach on one photo → {hit, iou, point, box, ms, cost} or {error} */
async function run(approach, item, pics, size) {
  const t0 = Date.now();
  const score = (res, cost) => ({ point: res.point, box: res.box, hit: hits(res.point, item.box), iou: iou(res.box, item.box), ms: Date.now() - t0, cost });
  const { image, w, h } = pics.full;
  if (approach === "turn") {
    const { data } = await post("/api/turn", { image, width: w, height: h, said: item.question, steps: [], current: 0, history: [], stream: false });
    const pa = data.actions?.find((a) => a.name === "point_at");
    const m = normMarks(pa?.args?.marks, "gemini")[0];
    if (!m) return { error: "no mark", ms: Date.now() - t0 };
    return score({ point: m.point, box: m.box }, callCost({ provider: "claude", model: data.model, usage: data.usage }));
  }
  if (approach === "snapshot") {
    const { data } = await post("/api/ask", { image, width: w, height: h, question: item.question, provider: "claude" });
    const m = data.steps?.flatMap((s) => s.marks || [])[0];
    if (!m) return { error: data.need_view ? `needs a view: ${data.need_view}` : "no mark", ms: Date.now() - t0 };
    return score({ point: m.point || [m.x, m.y], box: m.box }, null);
  }
  const [base, zoom] = approach.split("+");
  const provider = base === "gemini" ? "gemini" : "claude";
  const model = MODELS[base];
  const ask = (pic, refine) => post("/api/point", { image: pic.image, width: pic.w, height: pic.h, label: item.label, step: item.question, refine, provider, ...(model ? { model } : {}) }).then((r) => r.data);
  let cost = 0;
  const add = (r) => {
    const c = callCost({ provider: r.provider, model: r.model, usage: r.usage });
    cost = cost == null || c == null ? null : cost + c;
  };
  const r1 = await ask(pics.full, false);
  add(r1);
  if (!r1.found) return { error: "not found", ms: Date.now() - t0, cost };
  let res = r1;
  if (zoom && pics.crop) {
    const crop = cropAround(r1.point[0], r1.point[1], r1.box, size.width, size.height);
    const r2 = await ask(await pics.crop(crop), true);
    add(r2);
    if (r2.found && r2.confidence >= 0.3) res = fromCrop(r2, crop, size.width, size.height);
  }
  return score(res, cost);
}

async function main() {
  let labels;
  try {
    labels = JSON.parse(await readFile(`${dir}labels.json`, "utf8")).map(readLabel);
  } catch {
    console.log(`No ${dir}labels.json yet: copy labels.example.json, add your photos, and label each target.`);
    process.exit(1);
  }
  const session = await fetch(`${URL_BASE}/api/session`, { headers: CODE ? { "x-access-code": CODE } : {} }).then((r) => r.json()).catch(() => ({}));
  if (!session.ok) throw new Error(`the server at ${URL_BASE} didn't answer (is it running? is the code right?)`);
  let approaches = (arg("approaches", "") || ALL.join(",")).split(",").filter((a) => ALL.includes(a));
  if (!session.live) approaches = approaches.filter((a) => !a.startsWith("gemini")); // (no Gemini key on the server)
  let img = null;
  try {
    img = await imager();
  } catch (err) {
    console.log(`${err.message}\n(without Playwright: whole photos only, sent as they are; no close-ups)`);
    approaches = approaches.filter((a) => !a.includes("+zoom"));
  }
  console.log(`pointing eval: ${labels.length} photos × ${approaches.join(", ")} (paid calls)`);
  const rows = [];
  for (const item of labels) {
    const buf = await readFile(`${dir}${item.file}`).catch(() => null);
    const size = buf && jpegSize(buf);
    if (!size || !item.box) {
      console.log(`skip ${item.file}: ${!buf ? "missing" : !size ? "not a JPEG" : "no box"}`);
      continue;
    }
    let pics;
    if (img) {
      await img.load(buf);
      pics = { full: await img.full(768), crop: (c) => img.crop(c) };
    } else {
      if (buf.length > 1.5 * 1024 * 1024) {
        console.log(`skip ${item.file}: over 1.5 MB (resize it, or install Playwright)`);
        continue;
      }
      pics = { full: { image: buf.toString("base64"), w: size.width, h: size.height }, crop: null };
    }
    const row = { file: item.file, label: item.label, small: item.small };
    for (const a of approaches) {
      try {
        row[a] = await run(a, item, pics, size);
      } catch (err) {
        row[a] = { error: err.message };
      }
    }
    rows.push(row);
    console.log(`${item.file}${item.small ? " (small)" : ""}: ${approaches.map((a) => `${a} ${row[a].error ? `✗ ${row[a].error}` : row[a].hit ? "hit" : "miss"}`).join(" · ")}`);
  }
  await img?.close();
  const summary = Object.fromEntries(approaches.map((a) => [a, summarize(rows, a)]));
  console.table(summary);
  const best = pick(summary);
  if (best) {
    const [base, zoom] = best.split("+");
    const how = best === "turn" || best === "snapshot" ? "no extra pointing pass needed" : `POINT_PROVIDER=${base === "gemini" ? "gemini" : "claude"}${MODELS[base] ? ` CLAUDE_POINT_MODEL=${MODELS[base]}` : ""} POINT_PASSES=${zoom ? "two" : "one"}`;
    console.log(`best: ${best} (${how})`);
  }
  await mkdir(out, { recursive: true });
  await writeFile(`${out}pointing-eval.json`, JSON.stringify({ at: new Date().toISOString(), summary, best, rows }, null, 2));
  console.log("all the numbers: test/out/pointing-eval.json");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
