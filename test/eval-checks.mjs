// The check-loop eval (the gate before speed work): does the step check give the right verdict (done / wrong /
// not_yet / cant_see), and does it ever say "done" when it isn't?
//
//   node test/eval-checks.mjs [--models claude-haiku-5-5,claude-sonnet-5-5] [--url http://127.0.0.1:8787] [--code CODE]
//
// Photos and clips live in test/checks/ (see test/checks/README.md for exactly what to record), described in
// test/checks/labels.json. Each photo is checked once per model through the running server's /api/check (your keys
// stay there). A clip (a folder of frames) runs through the real decision rules (public/lib/verdict.js) frame by
// frame, as the phone would, to measure the time to a verdict and catch an early "done".
//
// The gate: at least 90% correct verdicts and zero false "done", for the model you'll use for checks.
// Results go to test/out/checks-eval.json. Every check is a paid Claude call.
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { judge, newJudge, RULES } from "../public/lib/verdict.js";
import { checkCrop, imager } from "./imager.mjs";

const argDir = process.argv.includes("--dir") ? process.argv[process.argv.indexOf("--dir") + 1] : null;
const dir = argDir ? `${argDir.replace(/\/?$/, "/")}` : fileURLToPath(new URL("./checks/", import.meta.url));
const out = fileURLToPath(new URL("./out/", import.meta.url));
export const GATE = { accuracy: 0.9, falseDone: 0 };

/** One photo's verdict, scored: { correct, falseDone (any "done" on a photo that isn't), falseAdvance (sure enough to
 *  move on from this one frame) } */
export function scorePhoto(expect, v) {
  const done = v.status === "done";
  return {
    correct: v.status === expect,
    falseDone: done && expect !== "done",
    falseAdvance: done && expect !== "done" && v.confidence >= RULES.sureDone,
  };
}

/** A clip: verdicts for its frames, in order, each {status, confidence, at (s into the clip)}; the item says what
 *  should happen from `changes_at` seconds on. Runs the phone's rules and scores the outcome. */
export function scoreClip(item, verdicts) {
  const j = newJudge(0);
  let decision = null;
  for (let i = 0; i < verdicts.length && !decision; i++) {
    const v = verdicts[i];
    const d = judge(j, v, { now: v.at * 1000, frame: i, hidden: false });
    if (d.action === "advance" || d.action === "wrong") decision = { action: d.action, at: v.at };
  }
  const from = item.changes_at ?? 0;
  const advance = decision?.action === "advance";
  const falseDone = advance && (item.expect !== "done" || decision.at < from);
  let correct;
  if (item.expect === "done") correct = advance && decision.at >= from;
  else if (item.expect === "wrong") correct = decision?.action === "wrong" && decision.at >= from;
  else correct = !decision;
  return { correct, falseDone, decision, timeToVerdict: decision && decision.at >= from ? +(decision.at - from).toFixed(2) : null };
}

/** All the rows for one model → the summary and whether it passes the gate */
export function summarize(rows) {
  const n = rows.length;
  const correct = rows.filter((r) => r.correct).length;
  const falseDone = rows.filter((r) => r.falseDone).length;
  const ms = rows.flatMap((r) => r.ms ?? []).sort((a, b) => a - b);
  const ttv = rows.map((r) => r.timeToVerdict).filter((t) => t != null).sort((a, b) => a - b);
  const byState = {};
  for (const r of rows) {
    const s = (byState[r.expect] ||= { n: 0, correct: 0, got: {} });
    s.n++;
    if (r.correct) s.correct++;
    for (const g of r.got || []) s.got[g] = (s.got[g] || 0) + 1;
  }
  const accuracy = n ? correct / n : 0;
  return {
    items: n,
    accuracy: +accuracy.toFixed(3),
    falseDone,
    falseAdvance: rows.filter((r) => r.falseAdvance).length,
    medianCheckMs: ms.length ? ms[ms.length >> 1] : null,
    p90CheckMs: ms.length ? ms[Math.floor(ms.length * 0.9)] : null,
    medianTimeToVerdictS: ttv.length ? ttv[ttv.length >> 1] : null,
    byState,
    gate: n > 0 && accuracy >= GATE.accuracy && falseDone <= GATE.falseDone,
  };
}

// ------------------------------------------------------------------ running it

const arg = (name, dflt) => (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : dflt);

/** A JPEG's width and height */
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

async function main() {
  const URL_BASE = arg("url", "http://127.0.0.1:8787");
  const CODE = arg("code", process.env.ACCESS_CODE || "");
  const models = arg("models", "claude-haiku-5-5,claude-sonnet-5-5").split(",").filter(Boolean);
  let labels;
  try {
    labels = JSON.parse(await readFile(`${dir}labels.json`, "utf8"));
  } catch {
    console.log("No test/checks/labels.json yet. See test/checks/README.md for what to record.");
    process.exit(1);
  }
  // (with the target's box labelled, a check is sent as the phone sends it: a 384 px close-up round the target and a
  // 256 px thumbnail of the whole photo; --full sends the whole photo instead, to compare)
  const full = process.argv.includes("--full");
  let img = null;
  if (!full && labels.items.some((x) => x.box || labels.tasks[x.task]?.box)) {
    try {
      img = await imager();
    } catch (err) {
      console.log(`${err.message}\n(without Playwright: whole photos)`);
    }
  }
  const image = async (path, box) => {
    const buf = await readFile(`${dir}${path}`);
    const size = jpegSize(buf);
    if (!size) throw new Error(`${path} isn't a JPEG`);
    if (img && box) {
      const { width, height } = await img.load(buf);
      const crop = await img.crop(checkCrop(box, width, height), 384, 0.8);
      const thumb = await img.full(256);
      return { b64: crop.image, width: 384, height: 384, thumb: thumb.image, closeUp: true };
    }
    if (buf.length > 1.5 * 1024 * 1024) throw new Error(`${path} is over 1.5 MB: shrink it (see README)`);
    return { b64: buf.toString("base64"), ...size };
  };
  const check = async (model, task, img) => {
    const t0 = Date.now();
    const res = await fetch(`${URL_BASE}/api/check`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-access-code": CODE },
      body: JSON.stringify({ image: img.b64, width: img.width, height: img.height, ...(img.thumb ? { thumb: img.thumb } : {}), step: task.step, target: task.target || "", model }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${data.message || data.error || ""}`);
    return { ...data, ms: Date.now() - t0 };
  };

  const report = {};
  for (const model of models) {
    const rows = [];
    for (const item of labels.items) {
      const task = labels.tasks[item.task];
      if (!task) throw new Error(`no task "${item.task}" in labels.json`);
      try {
        if (item.file) {
          const v = await check(model, task, await image(item.file, item.box || task.box));
          rows.push({ id: item.file, expect: item.expect, got: [v.status], ms: [v.ms], confidence: v.confidence, what_is_off: v.what_is_off, ...scorePhoto(item.expect, v) });
        } else if (item.frames) {
          const fps = item.fps || 2;
          const files = (await readdir(`${dir}${item.frames}`)).filter((f) => /\.jpe?g$/i.test(f)).sort();
          const verdicts = [];
          for (let i = 0; i < files.length; i++) {
            const v = await check(model, task, await image(`${item.frames.replace(/\/?$/, "/")}${files[i]}`, item.box || task.box));
            verdicts.push({ ...v, at: i / fps });
            // (a clip stops being checked once the phone would have acted on it)
            if (scoreClip(item, verdicts).decision) break;
          }
          rows.push({ id: item.frames, clip: true, expect: item.expect, got: verdicts.map((v) => v.status), ms: verdicts.map((v) => v.ms), ...scoreClip(item, verdicts) });
        }
      } catch (err) {
        rows.push({ id: item.file || item.frames, expect: item.expect, error: err.message, correct: false, falseDone: false });
      }
      const r = rows[rows.length - 1];
      console.log(`${model}  ${r.correct ? "✓" : "✗"} ${r.id}: expected ${r.expect}, got ${r.error ? `error (${r.error})` : r.got.join("→")}${r.falseDone ? "  ← FALSE DONE" : ""}${r.what_is_off ? `  “${r.what_is_off}”` : ""}`);
    }
    report[model] = { summary: summarize(rows), rows };
  }
  console.log("");
  for (const [model, { summary: s }] of Object.entries(report)) {
    console.log(`${model}: ${(s.accuracy * 100).toFixed(0)}% correct over ${s.items} · false done ${s.falseDone} · check ${s.medianCheckMs} ms median (p90 ${s.p90CheckMs}) · time to verdict ${s.medianTimeToVerdictS ?? "-"} s · GATE ${s.gate ? "PASS" : "FAIL"}`);
    for (const [state, b] of Object.entries(s.byState)) console.log(`   ${state.padEnd(8)} ${b.correct}/${b.n}  (got ${Object.entries(b.got).map(([k, v]) => `${k}×${v}`).join(", ")})`);
  }
  await img?.close();
  await mkdir(out, { recursive: true });
  await writeFile(`${out}checks-eval.json`, JSON.stringify(report, null, 2));
  process.exit(Object.values(report).some((r) => r.summary.gate) ? 0 : 1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
