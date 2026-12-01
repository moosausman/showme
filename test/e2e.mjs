// End-to-end tests in Chromium with a fake camera (test/videos/hdmi.y4m, made by test/make-video.mjs) at iPhone size:
//
//   1. live (scripted): marks placed from the true port position in the frame the "model" saw, after a model's
//      latency; how far the drawn mark is from the real port as the camera moves (the tracker + latency compensation),
//      auto-advance, the done state
//   2. live (protocol): the real LiveClient against a stand-in Gemini Live WebSocket: setup, frames at 1/s, mic
//      audio, the model's audio and tool calls, tool responses, a GoAway and a resumed reconnect
//   3. live failing twice → snapshot mode
//   4. snapshot (mock answer): freeze, marks, Next/Back, back to the live view with the marks following
//   5. the access code
//   6. AR mode, with a stand-in WebXR device (test/fake-xr.js)
//   7. history, the share card, a recorded clip, settings
//   8. Claude live, with ElevenLabs (the server's answers stood in for)
//   9. checking the user's work: a mock scenario for each verdict (done, wrong, not yet, can't see)
//
// Screenshots and a report go to test/out/.   node test/e2e.mjs [--headed] [--only <part of a test's name>]
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { loadPlaywright } from "./pw.mjs";
import { cropAround } from "../public/lib/pointing.js";

const { chromium } = await loadPlaywright();
const root = fileURLToPath(new URL("..", import.meta.url));
const out = `${root}test/out/`;
const videoFile = `${root}test/videos/hdmi.y4m`;
const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
await mkdir(out, { recursive: true });

if (!existsSync(videoFile)) {
  console.log("making the fake camera video…");
  await run("node", [`${root}test/make-video.mjs`]);
}
let truth = JSON.parse(await readFile(`${root}test/videos/truth.json`, "utf8"));
if (!truth.truth?.[0]?.ports) {
  // (an older truth.json, from before it had every port: made again, the same video with more truth)
  console.log("making the fake camera video's truth again…");
  await run("node", [`${root}test/make-video.mjs`]);
  truth = JSON.parse(await readFile(`${root}test/videos/truth.json`, "utf8"));
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: "inherit" });
    p.on("exit", (code) => (code ? reject(new Error(`${cmd} exited ${code}`)) : resolve()));
  });
}

const server = spawn("node", [`${root}test/serve.mjs`, "--port", String(PORT), "--fake-providers"], { stdio: ["ignore", "pipe", "inherit"] });
await new Promise((resolve, reject) => {
  server.stdout.on("data", (d) => String(d).includes("showme on") && resolve());
  server.on("exit", () => reject(new Error("server exited")));
});

const browser = await chromium.launch({
  headless: !process.argv.includes("--headed"),
  args: [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    `--use-file-for-fake-video-capture=${videoFile}`,
    "--autoplay-policy=no-user-gesture-required",
  ],
});

const results = [];
const report = {};
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;
async function test(name, fn) {
  if (only && !name.includes(only)) return;
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`ok   ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  } catch (err) {
    results.push({ name, ok: false, error: String(err?.stack || err) });
    console.log(`FAIL ${name}\n     ${String(err?.message || err).split("\n").join("\n     ")}`);
  }
}
function check(cond, msg) {
  if (!cond) throw new Error(msg);
}

/** The test's eyes: the frame number from a frame's barcode, and where the port and the Input button are in it */
function vision(T) {
  const decode = (src, w, h) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(src, 0, 0, w, h);
    let f = 0;
    for (let b = 0; b < T.bits; b++) {
      const x = Math.round(((T.bar.x + b * T.bar.size + T.bar.size / 2) / T.width) * w);
      const y = Math.round(((T.bar.y + T.bar.size / 2) / T.height) * h);
      const d = ctx.getImageData(x, y, 1, 1).data;
      f = (f << 1) | ((d[0] + d[1] + d[2]) / 3 > 128 ? 1 : 0);
    }
    return f % T.frames;
  };
  window.__truth = T;
  window.__decodeFrame = decode;
  window.__showmeMockVision = (canvas) => {
    const f = decode(canvas, canvas.width, canvas.height);
    const t = T.truth[f];
    const [hx, hy] = [14 / T.width, 14 / T.height];
    return {
      f,
      hdmi: { point: [Math.round(t.hdmi[1] * 1000), Math.round(t.hdmi[0] * 1000)] },
      input: { box: [t.input[1] - hy, t.input[0] - hx, t.input[1] + hy, t.input[0] + hx].map((v) => Math.round(v * 1000)) },
      // (every port on the laptop's side, for labelling them all)
      ...Object.fromEntries(Object.entries(t.ports || {}).map(([k, p]) => [k, { point: [Math.round(p[1] * 1000), Math.round(p[0] * 1000)] }])),
    };
  };
  window.__measure = () => {
    const v = document.getElementById("video");
    if (!v.videoWidth) return null;
    const f = decode(v, v.videoWidth, v.videoHeight);
    const t = T.truth[f];
    const r = document.getElementById("overlay").getBoundingClientRect();
    const scale = Math.max(r.width / v.videoWidth, r.height / v.videoHeight);
    const offX = (r.width - v.videoWidth * scale) / 2, offY = (r.height - v.videoHeight * scale) / 2;
    const at = (p) => [p[0] * v.videoWidth * scale + offX, p[1] * v.videoHeight * scale + offY];
    const marks = [...document.querySelectorAll("#overlay .mark:not(.leaving)")].map((g) => ({
      id: +g.dataset.id,
      kind: g.classList.contains("mark-arrow") ? "arrow" : g.classList.contains("mark-circle") ? "circle" : "box",
      sx: +g.dataset.sx,
      sy: +g.dataset.sy,
      state: g.dataset.state,
      conf: +g.dataset.conf,
      turn: +(g.dataset.turn || 0),
      moved: +(g.dataset.moved || 0),
    }));
    return { f, covered: t.covered, plugged: t.plugged, roll: t.roll, W: r.width, H: r.height, hdmi: at(t.hdmi), input: at(t.input), marks, step: document.getElementById("step-count").textContent, ms: performance.now() };
  };
}

async function phone({ intro = false } = {}) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    permissions: ["camera", "microphone"],
  });
  await context.addInitScript(vision, truth);
  // (the first-launch cards have been seen: the intro has its own test)
  if (!intro) await context.addInitScript(() => localStorage.setItem("showme:intro", "seen"));
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("     page error:", e.message));
  return { context, page };
}

const shot = (page, name) => page.screenshot({ path: `${out}${name}.png` });

// ---------------------------------------------------------------- 1. live, scripted, against the truth

await test("live (scripted): marks stick to the port and auto-advance", async () => {
  const { context, page } = await phone();
  await page.goto(`${BASE}/?mock=live&speak=0&script=/__test/live-hdmi.json`);
  await page.click("#btn-start");
  const t0 = Date.now();
  const samples = [];
  const shots = { 3800: "live-1-pointing", 7600: "live-2-moved", 18800: "live-3-step-two", 22600: "live-4-done" };
  while (Date.now() - t0 < 23000) {
    const s = await page.evaluate(() => window.__measure());
    if (s) samples.push({ ...s, t: Date.now() - t0 });
    for (const [at, name] of Object.entries(shots)) {
      if (Date.now() - t0 >= +at) {
        await shot(page, name);
        delete shots[at];
      }
    }
    await page.waitForTimeout(80);
  }
  const responses = await page.evaluate(() => window.__showme.client?.responses ?? []);
  const texts = await page.evaluate(() => window.__showme.client?.texts ?? []);
  const stats = await page.evaluate(() => window.__showme.tracker.stats);

  // error of each mark against the real thing, as a share of the screen's width, once it has drawn in
  const byMark = {};
  for (const s of samples) {
    for (const m of s.marks) {
      const target = m.kind === "arrow" ? s.hdmi : s.input;
      const e = Math.hypot(m.sx - target[0], m.sy - target[1]) / s.W;
      (byMark[m.id] ||= { kind: m.kind, errs: [], lost: 0, n: 0, coveredErrs: [], first: s.t }).n++;
      const b = byMark[m.id];
      if (s.t - b.first < 300) continue; // (drawing in)
      if (m.state === "lost") b.lost++;
      if (s.covered) b.coveredErrs.push(e);
      else b.errs.push(e);
    }
  }
  const q = (a, p) => (a.length ? a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))] : NaN);
  const pct = (v) => `${(v * 100).toFixed(1)}%`;
  const marksReport = Object.entries(byMark).map(([id, b]) => ({ id: +id, kind: b.kind, samples: b.errs.length, median: q(b.errs, 0.5), p90: q(b.errs, 0.9), max: Math.max(...b.errs), whileCovered: q(b.coveredErrs, 0.5), lostShare: b.lost / b.n }));
  // ink on the surface: each mark's drawing turns as the camera rolls (from its first sample on, in degrees)
  const turns = { errs: [], span: 0 };
  const firstOf = {};
  for (const s of samples) {
    for (const m of s.marks) {
      if (m.state !== "ok" || s.covered) continue;
      // (pointed at again, a mark starts from the screen as it is then: its turn so far goes into its drawing)
      if (firstOf[m.id]?.moved !== m.moved) firstOf[m.id] = { turn: m.turn, roll: s.roll, moved: m.moved };
      const f0 = firstOf[m.id];
      const want = ((s.roll - f0.roll) * 180) / Math.PI, got = m.turn - f0.turn;
      turns.errs.push(Math.abs(got - want));
      turns.span = Math.max(turns.span, Math.abs(want));
    }
  }
  console.log(`     ink on the surface: turned with the camera to within ${q(turns.errs, 0.5).toFixed(2)}° (median), ${q(turns.errs, 0.9).toFixed(2)}° (p90), over turns of up to ${turns.span.toFixed(1)}°`);
  report.live = { timeline: samples.map((s) => ({ t: s.t, f: s.f, covered: s.covered, plugged: s.plugged, marks: s.marks.map((m) => ({ id: m.id, state: m.state, conf: m.conf, err: +(Math.hypot(m.sx - (m.kind === "arrow" ? s.hdmi : s.input)[0], m.sy - (m.kind === "arrow" ? s.hdmi : s.input)[1]) / s.W).toFixed(3) })) })), marks: marksReport, tracker: stats, responses: responses.map((r) => ({ name: r.name, ...r.response })), texts };
  for (const m of marksReport) console.log(`     mark ${m.id} (${m.kind}): median ${pct(m.median)}, p90 ${pct(m.p90)}, max ${pct(m.max)} of screen width over ${m.samples} samples; lost ${pct(m.lostShare)} of the time`);

  check(turns.span > 2 && q(turns.errs, 0.5) < 1 && q(turns.errs, 0.9) < 2, `marks didn't turn with the camera: median ${q(turns.errs, 0.5)}°, p90 ${q(turns.errs, 0.9)}° over ${turns.span}°`);
  const steps = samples.map((s) => s.step);
  check(steps.includes("Step 1 of 2"), "never showed step 1 of 2");
  check(steps.includes("Step 2 of 2"), "never advanced to step 2");
  check(steps[steps.length - 1] === "All done", `ended on "${steps[steps.length - 1]}", not All done`);
  const points = responses.filter((r) => r.name === "point_at");
  check(points.length === 4 && points.every((r) => r.response.ok && r.response.placed === 1), `point_at responses: ${JSON.stringify(points)}`);
  check(responses.some((r) => r.name === "set_steps" && r.response.ok), "set_steps not answered ok");
  // every mark must stay on its target: within 5% of the screen width (plan §10), even the one the model didn't name
  // a frame for (by then the app has learnt how long the model takes)
  // (the port's arrow is pointed at three times: the same mark, moved; then the Input button's circle)
  check(marksReport.length === 2 && marksReport[0].kind === "arrow" && marksReport[1].kind === "circle", `expected the arrow and the circle, got ${JSON.stringify(marksReport)}`);
  const tasks = await page.evaluate(() => import("/history.js").then((m) => m.listTasks()));
  report.live.history = tasks.map((t) => ({ question: t.question, steps: t.steps.length, done: t.done, shot: !!t.shot?.image, marks: t.shot?.marks?.length }));
  check(tasks.length === 1 && tasks[0].done && tasks[0].steps.length === 2, `history: ${JSON.stringify(report.live.history)}`);
  check(tasks[0].question === "How do I connect this to the TV?", `the task's question: ${tasks[0].question}`);
  check(tasks[0].shot?.image?.startsWith("data:image/jpeg") && tasks[0].shot.marks.length === 1, "the task has no picture with its mark");
  for (const m of marksReport) check(m.median < 0.05 && m.p90 < 0.07, `mark ${m.id} drifted: median ${pct(m.median)}, p90 ${pct(m.p90)}`);
  await context.close();
});

// ---------------------------------------------------------------- 2. the real LiveClient against a stand-in server

await test("live (protocol): setup, frames, audio, tool calls, GoAway and a resumed reconnect", async () => {
  const { context, page } = await phone();
  // (hold to talk, chosen: this checks holding the button; tap mode has its own test)
  await context.addInitScript(() => localStorage.setItem("showme:settings", JSON.stringify({ voice: "Kore", lang: "fr-FR", talk: "hold", talkChosen: true })));
  const conns = [];
  await page.routeWebSocket(/generativelanguage\.googleapis\.com/, (ws) => {
    const c = { url: ws.url(), setup: null, frames: 0, audio: 0, texts: [], responses: [], events: [] };
    conns.push(c);
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.setup) {
        c.setup = msg.setup;
        ws.send(JSON.stringify({ setupComplete: {} }));
        if (conns.length === 1) {
          const silence = Buffer.alloc(9600).toString("base64"); // 0.2 s at 24 kHz
          setTimeout(() => ws.send(JSON.stringify({ sessionResumptionUpdate: { newHandle: "handle-1", resumable: true } })), 300);
          setTimeout(() => ws.send(JSON.stringify({ serverContent: { outputTranscription: { text: "Sure. Plug it in here." } } })), 500);
          setTimeout(() => ws.send(JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: silence } }] } } })), 550);
          setTimeout(() => ws.send(JSON.stringify({ toolCall: { functionCalls: [{ id: "c1", name: "set_steps", args: { steps: [{ text: "Plug the HDMI cable in", done_when: "the plug is in" }, { text: "Press Input", done_when: "the menu is open" }] } }] } })), 800);
          setTimeout(() => ws.send(JSON.stringify({ toolCall: { functionCalls: [{ id: "c2", name: "point_at", args: { step: 1, marks: [{ kind: "arrow", label: "HDMI port", point: [600, 420] }] } }] } })), 2600);
          setTimeout(() => ws.send(JSON.stringify({ serverContent: { turnComplete: true } })), 2700);
          setTimeout(() => ws.send(JSON.stringify({ goAway: { timeLeft: "2s" } })), 4200);
        }
        return;
      }
      if (msg.realtimeInput?.video) c.frames++;
      if (msg.realtimeInput?.audio) {
        c.audio++;
        if (c.events.at(-1) !== "audio") c.events.push("audio");
      }
      if (msg.realtimeInput?.activityStart) c.events.push("start");
      if (msg.realtimeInput?.activityEnd) c.events.push("end");
      if (msg.realtimeInput?.text) c.texts.push(msg.realtimeInput.text);
      if (msg.toolResponse) c.responses.push(...msg.toolResponse.functionResponses);
    });
  });
  await page.goto(`${BASE}/?code=test`);
  await page.click("#btn-start");
  await page.waitForTimeout(1500);
  const before = conns[0]?.audio ?? -1;
  // a tap too short to count: nothing sent
  const btn = await page.locator("#btn-talk").boundingBox();
  await page.mouse.move(btn.x + btn.width / 2, btn.y + btn.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(90);
  await page.mouse.up();
  await page.waitForTimeout(300);
  const afterTap = [...(conns[0]?.events ?? [])];
  // hold to talk for 1.5 s
  await page.mouse.down();
  await page.waitForTimeout(700);
  const held = await page.evaluate(() => ({ state: document.getElementById("btn-talk").dataset.state, tracks: window.__showme.talk.stream?.getAudioTracks().map((t) => t.readyState) }));
  await shot(page, "talk-listening");
  await page.waitForTimeout(800);
  await page.mouse.up();
  await page.waitForTimeout(400);
  const released = await page.evaluate(() => ({ stream: !!window.__showme.talk.stream, state: document.getElementById("btn-talk").dataset.state }));
  await page.waitForTimeout(1200);
  await shot(page, "protocol-1-live");
  await page.waitForTimeout(3000);
  const status = await page.textContent("#status-text");
  const step = await page.textContent("#step-count");
  const nMarks = await page.locator("#overlay .mark:not(.leaving)").count();
  report.protocol = conns.map((c) => ({ url: c.url.replace(/access_token=[^&]+/, "access_token=…"), frames: c.frames, audio: c.audio, responses: c.responses, texts: c.texts, handle: c.setup?.sessionResumption?.handle ?? null }));
  const [a, b] = conns;
  check(a && a.url.includes("BidiGenerateContentConstrained?access_token=auth_tokens%2Ffake"), `first connection URL: ${a?.url}`);
  check(a.setup?.model?.startsWith("models/") && a.setup.tools?.[0]?.functionDeclarations?.length === 13, "setup missing model or tools");
  check(a.frames >= 3 && a.frames <= 6, `expected ~1 frame a second, got ${a.frames} in ~4 s`);
  check(before === 0, `audio was sent before the button was held (${before} chunks)`);
  check(afterTap.length === 0, `a 90 ms tap sent something: ${afterTap}`);
  check(held.state === "listening" && held.tracks?.[0] === "live", `while held: ${JSON.stringify(held)}`);
  check(!released.stream, "the mic stream wasn't let go on release");
  check(a.events.join(",") === "start,audio,end", `expected start, audio, end; got ${a.events}`);
  check(a.audio >= 25 && a.audio <= 55, `expected ~1.5 s of audio (~37 chunks, more if the runner is slow to let go), got ${a.audio}`);
  check(a.setup.realtimeInputConfig?.automaticActivityDetection?.disabled === true, "automatic voice detection is still on");
  check(a.responses.some((r) => r.id === "c1" && r.name === "set_steps" && r.response.ok), "set_steps not answered");
  check(a.responses.some((r) => r.id === "c2" && r.name === "point_at" && r.response.ok && r.response.frame_id > 0), `point_at not answered with a frame: ${JSON.stringify(a.responses)}`);
  check(a.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName === "Kore", "the chosen voice wasn't used");
  check(/Always speak .*\(fr-FR\)/.test(a.setup.systemInstruction.parts[0].text), "the chosen language wasn't used");
  check(b, "didn't reconnect after GoAway");
  check(b.setup?.sessionResumption?.handle === "handle-1", `reconnect didn't resume: ${JSON.stringify(b.setup?.sessionResumption)}`);
  check(b.frames >= 1, "no frames after reconnecting");
  check(!b.texts.some((t) => t.includes("Continuing a task")), "a resumed session was re-told the task");
  check(step === "Step 1 of 2", `card: ${step}`);
  check(nMarks === 1, `marks: ${nMarks}`);
  check(/Hold to talk|Talking|Thinking/.test(status), `status: ${status}`);
  await context.close();
});

// ---------------------------------------------------------------- 3. live failing → snapshot

await test("live failing twice falls back to snapshot mode", async () => {
  const { context, page } = await phone();
  let tries = 0;
  await page.routeWebSocket(/generativelanguage\.googleapis\.com/, (ws) => {
    tries++;
    ws.close({ code: 1011, reason: "internal error" });
  });
  await page.goto(`${BASE}/?code=test`);
  await page.click("#btn-start");
  await page.waitForSelector("#app[data-mode='snapshot']", { timeout: 15000 });
  const toast = await page.textContent("#toast");
  check(tries === 2, `expected 2 tries, got ${tries}`);
  check(/snapshot/i.test(toast), `toast: ${toast}`);
  check(await page.isVisible("#askbar"), "no ask bar");
  await shot(page, "fallback-snapshot");
  await context.close();
});

// ---------------------------------------------------------------- 4. snapshot mode

await test("snapshot: ask, marks on the frozen frame, steps, back to live with the marks following", async () => {
  const { context, page } = await phone();
  await page.goto(`${BASE}/?mock=1`);
  await page.click("#btn-start");
  await page.waitForSelector("#askbar:not([hidden])");
  await page.waitForTimeout(800);
  await page.fill("#ask-input", "how do I connect this to the TV?");
  await page.click("#btn-send");
  await page.waitForSelector("#overlay .mark", { timeout: 5000 });
  await page.waitForTimeout(900);
  check(await page.isVisible("#frozen"), "frame not frozen");
  check((await page.textContent("#step-count")) === "Step 1 of 3", "not on step 1 of 3");
  check((await page.textContent("#cap-model")).includes("HDMI"), "the answer wasn't shown");
  await shot(page, "snapshot-1-answer");
  await page.click("#btn-next");
  await page.waitForTimeout(700);
  check((await page.textContent("#step-count")) === "Step 2 of 3", "Next didn't move on");
  check((await page.locator("#overlay .mark-circle:not(.leaving)").count()) === 1, "step 2's circle isn't drawn");
  await shot(page, "snapshot-2-next");
  await page.click("#btn-back");
  await page.waitForTimeout(300);
  check((await page.textContent("#step-count")) === "Step 1 of 3", "Back didn't go back");
  await page.click("#btn-live");
  await page.waitForTimeout(1500);
  check(!(await page.isVisible("#frozen")), "still frozen");
  const followed = await page.evaluate(() => window.__showme.marks.marks.map((m) => !!m.anchor));
  check(followed.length === 1 && followed[0], `marks not following the live video: ${followed}`);
  await shot(page, "snapshot-3-live");
  await context.close();
});

// ---------------------------------------------------------------- 8. Claude live, with ElevenLabs

/** A short WAV of silence (what the stand-in ElevenLabs "says") */
function silentWav(ms = 300, rate = 16000) {
  const n = Math.round((rate * ms) / 1000);
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  return b;
}

/** A streamed turn as the server sends it: the words piece by piece, then (optionally) audio, the actions, the end */
function ndjsonTurn(reply, { audio = false, model = "claude-sonnet-5-5" } = {}) {
  const lines = [];
  for (const w of reply.say.split(" ")) lines.push({ t: "sayd", text: `${w} ` });
  lines.push({ t: "time", stage: "ttft", ms: 310 });
  lines.push({ t: "say", text: reply.say });
  if (audio) lines.push({ t: "audio", data: Buffer.alloc(96000).toString("base64"), rate: 24000 }); // 2 s
  lines.push({ t: "actions", actions: reply.actions });
  lines.push({ t: "end", say: reply.say, model, usage: { input_tokens: 1800, output_tokens: 120, cache_read_input_tokens: 2400 } });
  return lines.map((l) => JSON.stringify(l)).join("\n") + "\n";
}

// ---------------------------------------------------------------- speech: tap to talk, every ear, every failure

/** A stand-in for the browser's own speech recognition (used with no ElevenLabs): it hears "show me", stops by
 *  itself after a moment (as browsers do on a pause), and when started again hears "the port"; stopped, it ends */
function fakeRecognition() {
  window.__srN = 0; // (which time it's been started: a test can set it back)
  class FakeSR {
    constructor() {
      this.continuous = false;
      this.interimResults = false;
      this.lang = "";
      window.__srStarts = (window.__srStarts || 0) + 1;
    }
    start() {
      const k = window.__srN++;
      this.timers = [];
      const words = k === 0 ? "show me" : "the port";
      const result = (final) => ({ results: [Object.assign([{ transcript: words }], { isFinal: final })] });
      this.timers.push(setTimeout(() => this.onresult?.(result(false)), 250));
      this.timers.push(setTimeout(() => this.onresult?.(result(true)), 600));
      // (the first one stops by itself, as a browser does on a pause)
      if (k === 0) this.timers.push(setTimeout(() => this.onend?.(), 900));
    }
    stop() {
      this.timers.forEach(clearTimeout);
      setTimeout(() => this.onend?.(), 30);
    }
    abort() {
      this.timers?.forEach(clearTimeout);
    }
  }
  window.SpeechRecognition = FakeSR;
  window.webkitSpeechRecognition = FakeSR;
}

await test("speech: tap to talk is the default (tap, say it, tap again); each ear hears it, a failing one falls back to the next, and nothing's lost without a word", async () => {
  // a Claude session with stand-ins for the server: its turns (recorded), realtime speech-to-text (a socket that
  // does as it's told), batch speech-to-text (answers as told), with or without ElevenLabs
  const session = async ({ rt = "ok", listen = "ok", elevenlabs = true, settings = null, recognition = false, turnMs = 250, audio = false } = {}) => {
    const { context, page } = await phone();
    if (settings) await context.addInitScript((st) => localStorage.setItem("showme:settings", JSON.stringify(st)), settings);
    if (recognition) await context.addInitScript(fakeRecognition);
    const calls = { turn: [], listen: 0, stt: 0, rt: [] };
    await page.route("**/api/session", (r) => r.fulfill({ json: { ok: true, live: false, claude: true, elevenlabs, providers: ["claude"], sessionMs: 300000, voices: [], elevenVoices: [{ id: "21m00Tcm4TlvDq8ikWAM", name: "Rachel" }], jobs: { plan: { model: "claude-sonnet-5-5", effort: "low" } } } }));
    await page.route("**/api/ping", (r) => r.fulfill({ json: { ok: true } }));
    await page.route("**/api/check", (r) => r.fulfill({ json: { status: "not_yet", what_is_off: "", confidence: 0.5 } }));
    await page.route("**/api/say", (r) => r.fulfill({ body: Buffer.alloc(9600), headers: { "content-type": "audio/pcm;rate=24000" } }));
    await page.route("**/api/turn", async (r) => {
      const body = JSON.parse(r.request().postData());
      calls.turn.push({ said: body.said, at: Date.now() });
      await new Promise((res) => setTimeout(res, turnMs));
      r.fulfill({ body: ndjsonTurn({ say: `You said: ${body.said}`, actions: [] }, { audio }), headers: { "content-type": "application/x-ndjson" } });
    });
    await page.route("**/api/listen**", (r) => {
      calls.listen++;
      if (listen === "fail") return r.fulfill({ status: 503, json: { error: "listen_failed", message: "ElevenLabs is busy" } });
      r.fulfill({ json: { text: listen === "empty" ? "" : "What now?", language: "eng" } });
    });
    await page.route("**/api/stt-token", (r) => {
      calls.stt++;
      if (rt === "no-token") return r.fulfill({ status: 500, json: { error: "stt_token_failed" } });
      r.fulfill({ json: { token: "single-use", url: "wss://api.elevenlabs.io/v1/speech-to-text/realtime", model: "scribe_v2_realtime" } });
    });
    await page.routeWebSocket(/api\.elevenlabs\.io/, (ws) => {
      const c = { chunks: 0, commits: 0 };
      calls.rt.push(c);
      ws.onMessage((raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.commit) {
          c.commits++;
          // ("ok": the words; "silent": never answers; "empty": answers with no words)
          if (rt === "ok") setTimeout(() => ws.send(JSON.stringify({ message_type: "committed_transcript", text: "Which one is it?" })), 80);
          if (rt === "empty") setTimeout(() => ws.send(JSON.stringify({ message_type: "committed_transcript", text: "" })), 80);
        } else if (msg.message_type === "input_audio_chunk" && ++c.chunks === 5 && rt === "ok") ws.send(JSON.stringify({ message_type: "partial_transcript", text: "Which one" }));
      });
    });
    await page.goto(`${BASE}/?code=test&debug=1`);
    await page.click("#btn-start");
    await page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
    await page.waitForTimeout(1200);
    return { context, page, calls };
  };
  const tapTalk = async (page, ms) => {
    await page.waitForFunction(() => document.getElementById("btn-talk").dataset.state === "idle", null, { timeout: 8000 });
    await page.click("#btn-talk");
    await page.waitForSelector("#btn-talk[data-state='listening']", { timeout: 3000 });
    await page.waitForTimeout(ms);
    await page.click("#btn-talk");
  };
  const toastText = (page) => page.evaluate(() => (document.getElementById("toast").hidden ? "" : document.getElementById("toast").textContent));
  const results = {};

  // 1. the default: tap, a long pause in the middle (it keeps listening), tap again → realtime's words → a turn
  {
    const { context, page, calls } = await session();
    check((await page.textContent("#status-text")) === "Tap to talk", `the status: ${await page.textContent("#status-text")}`);
    await page.click("#btn-talk");
    await page.waitForSelector("#btn-talk[data-state='listening']", { timeout: 3000 });
    check(/^(Listening · tap to send|Tap to send)$/.test(await page.textContent("#status-text")), `while listening: ${await page.textContent("#status-text")}`);
    await page.waitForTimeout(3200);
    check(await page.evaluate(() => window.__showme.talk.active), "it stopped listening on its own in a pause");
    await page.click("#btn-talk");
    await page.waitForFunction(() => window.__showme.S.timings.turn?.how === "realtime", null, { timeout: 6000 });
    await page.waitForFunction(() => /Thinking|Talking|Tap to talk/.test(document.getElementById("status-text").textContent), null, { timeout: 4000 });
    const st = await page.evaluate(() => ({ stream: !!window.__showme.talk.stream, status: document.getElementById("status-text").textContent }));
    check(calls.turn.some((t) => t.said === "Which one is it?"), `the words didn't reach Claude: ${JSON.stringify(calls.turn)}`);
    check(!st.stream, "the mic wasn't let go after sending");
    check(!/Claude/.test(st.status), `the status names the engine: ${st.status}`);
    results.realtime = calls.rt[0];
    await context.close();
  }
  // 2. an older saved "hold" (the old default, never chosen) is tap now
  {
    const { context, page } = await session({ settings: { talk: "hold" } });
    check((await page.textContent("#status-text")) === "Tap to talk" && (await page.evaluate(() => window.__showme.talk.mode())) === "tap", "an old saved hold wasn't moved to tap");
    await context.close();
  }
  // 3. realtime can't start (no token) → the whole clip to batch → a turn
  {
    const { context, page, calls } = await session({ rt: "no-token" });
    await tapTalk(page, 1200);
    await page.waitForFunction(() => window.__showme.S.timings.turn?.how === "batch", null, { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll("#btn-talk").length && true, null, { timeout: 1000 });
    await page.waitForTimeout(500);
    check(calls.listen === 1 && calls.turn.some((t) => t.said === "What now?"), `batch after realtime failed: ${JSON.stringify(calls)}`);
    // (the words replace the "…" shown while it listened)
    const cap = await page.textContent("#cap-user");
    check(cap.trim() === "What now?", `the caption of what you said: "${cap}"`);
    await context.close();
  }
  // 4. realtime opens but never answers the commit → batch after a short wait → a turn
  {
    const { context, page, calls } = await session({ rt: "silent" });
    await tapTalk(page, 1000);
    await page.waitForFunction(() => window.__showme.S.timings.turn?.how === "batch", null, { timeout: 9000 });
    await page.waitForTimeout(400);
    check(calls.rt[0]?.commits === 1 && calls.listen === 1 && calls.turn.some((t) => t.said === "What now?"), `a silent realtime didn't fall back: ${JSON.stringify(calls)}`);
    await context.close();
  }
  // 5. no words at all → "didn't catch that", no turn, and it's ready again
  {
    const { context, page, calls } = await session({ rt: "empty" });
    await tapTalk(page, 900);
    await page.waitForFunction(() => /Didn't catch that/.test(document.getElementById("toast").textContent) && !document.getElementById("toast").hidden, null, { timeout: 6000 });
    check(calls.turn.length === 0, "a turn with no words");
    await page.waitForSelector("#btn-talk[data-state='idle']", { timeout: 3000 });
    await context.close();
  }
  // 6. batch fails too (the server) → said so, not "didn't catch that", and ready again
  {
    const { context, page, calls } = await session({ rt: "no-token", listen: "fail" });
    await tapTalk(page, 900);
    await page.waitForFunction(() => /Couldn't hear that/.test(document.getElementById("toast").textContent) && !document.getElementById("toast").hidden, null, { timeout: 6000 });
    check(calls.turn.length === 0, "a turn when nothing was heard");
    await page.waitForSelector("#btn-talk[data-state='idle']", { timeout: 3000 });
    results.failed = await toastText(page);
    await context.close();
  }
  // 7. a quick double tap: nothing sent, and how to do it
  {
    const { context, page, calls } = await session();
    await page.click("#btn-talk");
    await page.waitForTimeout(120);
    await page.click("#btn-talk");
    await page.waitForTimeout(500);
    const t = await toastText(page);
    check(/Tap once, say it, then tap again/.test(t), `no hint after a double tap: "${t}"`);
    check(calls.turn.length === 0 && (calls.rt[0]?.commits || 0) === 0 && calls.listen === 0, `a double tap sent something: ${JSON.stringify(calls)}`);
    check(await page.evaluate(() => !window.__showme.talk.stream), "the mic stayed on after a double tap");
    // (and a proper tap, say, tap still works after it)
    await tapTalk(page, 900);
    await page.waitForFunction(() => window.__showme.S.timings.turn?.how === "realtime", null, { timeout: 6000 });
    await context.close();
  }
  // 8. talking while it's thinking: both are answered, in order
  {
    const { context, page, calls } = await session({ turnMs: 1800 });
    await tapTalk(page, 800);
    await page.waitForFunction(() => /Thinking/.test(document.getElementById("status-text").textContent), null, { timeout: 4000 });
    // (a second question, while the first's being thought about)
    await page.click("#btn-talk");
    await page.waitForSelector("#btn-talk[data-state='listening']", { timeout: 3000 });
    await page.waitForTimeout(800);
    await page.click("#btn-talk");
    await page.waitForFunction(() => window.__showme.S.timings.turn?.end && true, null, { timeout: 9000 });
    await page.waitForTimeout(3000);
    check(calls.turn.length === 2 && calls.turn.every((t) => t.said === "Which one is it?"), `talking while it thought: ${JSON.stringify(calls.turn)}`);
    await context.close();
  }
  // 9. tapping while it's talking: it stops at once and listens
  {
    const { context, page } = await session({ audio: true });
    await page.evaluate(() => window.__showme.client.sendText("How do I connect this?"));
    await page.waitForFunction(() => window.__showme.sound.playing, null, { timeout: 6000 });
    await page.click("#btn-talk");
    await page.waitForSelector("#btn-talk[data-state='listening']", { timeout: 3000 });
    check(await page.evaluate(() => !window.__showme.sound.playing), "it went on talking after the tap");
    await page.click("#btn-talk");
    await context.close();
  }
  // 10. a tap while it's reconnecting: said so, not lost silently
  {
    const { context, page } = await session();
    await page.evaluate(() => (window.__showme.S.phase = "reconnecting"));
    await page.click("#btn-talk");
    const t = await toastText(page);
    check(/reconnecting/i.test(t) && (await page.evaluate(() => !window.__showme.talk.active)), `a tap while reconnecting: "${t}"`);
    await context.close();
  }
  // 11. no ElevenLabs: the browser's own recognition, which stops by itself on a pause, is started again, and all
  // of what was said goes on the second tap
  {
    const { context, page, calls } = await session({ elevenlabs: false, recognition: true });
    await tapTalk(page, 2200);
    await page.waitForFunction(() => window.__showme.S.timings.turn?.how === "browser", null, { timeout: 6000 });
    await page.waitForTimeout(400);
    const starts = await page.evaluate(() => window.__srStarts || 0);
    check(starts >= 2, `the browser's recognition wasn't started again after it stopped by itself: ${starts}`);
    check(calls.turn.some((t) => t.said === "show me the port"), `not all of what was said went: ${JSON.stringify(calls.turn)}`);
    await context.close();
  }
  // 12. snapshot mode's mic: tap, say it (the browser's recognition, started again when it stops by itself), tap
  // again → asked; a double tap → how to do it
  {
    const { context, page } = await phone();
    await context.addInitScript(fakeRecognition);
    await page.goto(`${BASE}/?mock=1`);
    await page.click("#btn-start");
    await page.waitForSelector("#btn-hold:not([hidden])", { timeout: 8000 });
    await page.click("#btn-hold");
    await page.waitForTimeout(120);
    await page.click("#btn-hold");
    await page.waitForTimeout(200);
    check(/Tap once, say it, then tap again/.test(await toastText(page)), `snapshot: no hint after a double tap: "${await toastText(page)}"`);
    await page.evaluate(() => (window.__srN = 0));
    await page.click("#btn-hold");
    await page.waitForTimeout(2200);
    await page.click("#btn-hold");
    await page.waitForFunction(() => window.__showme.S.history?.length >= 1, null, { timeout: 8000 });
    const q = await page.evaluate(() => window.__showme.S.history[0].q);
    check(q === "show me the port", `snapshot: what was asked: "${q}"`);
    await context.close();
  }
  // 13. Gemini Live, tap to talk: a tap starts the turn and streams the mic, the second ends it
  {
    const { context, page } = await phone();
    const c = { events: [], audio: 0 };
    await page.routeWebSocket(/generativelanguage\.googleapis\.com/, (ws) => {
      ws.onMessage((raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.setup) return ws.send(JSON.stringify({ setupComplete: {} }));
        if (msg.realtimeInput?.activityStart) c.events.push("start");
        if (msg.realtimeInput?.audio) {
          c.audio++;
          if (c.events.at(-1) !== "audio") c.events.push("audio");
        }
        if (msg.realtimeInput?.activityEnd) c.events.push("end");
      });
    });
    await page.goto(`${BASE}/?code=test`);
    await page.click("#btn-start");
    await page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
    check((await page.evaluate(() => window.__showme.S.engine)) === "gemini", "not on Gemini Live");
    await page.waitForTimeout(800);
    await tapTalk(page, 1200);
    await page.waitForTimeout(400);
    check(c.events.join(",") === "start,audio,end" && c.audio >= 20, `Gemini, tap to talk: ${JSON.stringify(c)}`);
    check(await page.evaluate(() => !window.__showme.talk.stream), "Gemini: the mic stayed on");
    await context.close();
  }
  // 14. the mic refused: it says so, and the next tap tries again (nothing stuck)
  {
    const { context, page } = await phone();
    await context.addInitScript(() => {
      const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.__micAsks = 0;
      navigator.mediaDevices.getUserMedia = (c) => {
        if (c?.audio && !c.video) {
          window.__micAsks++;
          return Promise.reject(Object.assign(new Error("Permission denied"), { name: "NotAllowedError" }));
        }
        return real(c);
      };
    });
    await page.goto(`${BASE}/?mock=live&speak=0`);
    await page.click("#btn-start");
    await page.waitForSelector("#btn-talk[data-state='idle']", { timeout: 8000 });
    await page.click("#btn-talk");
    await page.waitForTimeout(400);
    const t1 = await toastText(page);
    await page.click("#btn-talk");
    await page.waitForTimeout(400);
    const st = await page.evaluate(() => ({ asks: window.__micAsks, state: window.__showme.talk.state }));
    check(/needs the microphone/.test(t1) && st.asks === 2 && st.state === "idle", `the mic refused: "${t1}" ${JSON.stringify(st)}`);
    await context.close();
  }
  // 15. the sound asleep when you tap (an iPhone suspends it): woken by the tap, and the mic's heard
  {
    const { context, page } = await phone();
    await page.goto(`${BASE}/?mock=live&speak=0`);
    await page.click("#btn-start");
    await page.waitForSelector("#btn-talk[data-state='idle']", { timeout: 8000 });
    await page.evaluate(() => window.__showme.sound.ctx.suspend());
    await page.click("#btn-talk");
    await page.waitForTimeout(1200);
    const heard = await page.evaluate(() => ({ ctx: window.__showme.sound.ctx.state, chunks: window.__showme.client.talks?.at(-1)?.chunks || 0 }));
    await page.click("#btn-talk");
    check(heard.ctx === "running" && heard.chunks > 10, `the sound wasn't woken by the tap: ${JSON.stringify(heard)}`);
    await context.close();
  }
  report.speech = results;
  console.log(`     realtime: ${results.realtime?.chunks} chunks, ${results.realtime?.commits} commit; a failed hearing says: "${results.failed}"`);
});

await test("Claude live: you ask, Claude points and talks (ElevenLabs), and moves on when the step is done", async () => {
  const { context, page } = await phone();
  // (the older settings, which become the planning model and effort; and a model of its own for checks)
  await context.addInitScript(() => localStorage.setItem("showme:settings", JSON.stringify({ claudeModel: "claude-opus-5-5", claudeEffort: "medium", checkModel: "claude-sonnet-5-5" })));
  const calls = { turn: [], check: 0, say: [], listen: [], stt: 0, rt: [], ping: 0 };
  await page.route("**/api/session", (r) => r.fulfill({ json: { ok: true, live: false, claude: true, elevenlabs: true, providers: ["claude"], sessionMs: 300000, voices: [], elevenVoices: [{ id: "21m00Tcm4TlvDq8ikWAM", name: "Rachel" }], jobs: { plan: { model: "claude-sonnet-5-5", effort: "low" } } } }));
  await page.route("**/api/ping", (r) => {
    calls.ping++;
    r.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/turn", async (r) => {
    const body = JSON.parse(r.request().postData());
    calls.turn.push({ model: body.model, effort: body.effort, job: body.job, said: body.said, steps: body.steps.length, current: body.current, image: body.image.length, w: body.width, h: body.height, history: body.history.length, tts: body.tts?.voice });
    const n = calls.turn.length;
    const reply = n === 1
      ? { say: "Plug the HDMI cable into this port.", actions: [
          { name: "set_steps", args: { steps: [{ text: "Plug the HDMI cable in", done_when: "the plug is in the port", common_mistakes: ["the plug is in the USB-C port"] }, { text: "Press Input on the remote", done_when: "the input menu shows" }] } },
          { name: "point_at", args: { step: 1, marks: [{ kind: "arrow", label: "HDMI port", point: [600, 420] }] } }] }
      : body.said.startsWith("[phone] next: Step 1 is done")
        ? { say: "Now press Input.", actions: [{ name: "step_done", args: { step: 1 } }, { name: "point_at", args: { step: 2, marks: [{ kind: "circle", label: "Input", box: [300, 500, 380, 640] }] } }] }
        : { say: "It's the port on the side.", actions: [] };
    await new Promise((res) => setTimeout(res, 300)); // (Claude thinking)
    // (the first turn comes with its audio, as the server sends it with ElevenLabs; the others without, so the phone
    // asks for the words to be spoken)
    r.fulfill({ body: ndjsonTurn(reply, { audio: n === 1, model: body.model }), headers: { "content-type": "application/x-ndjson" } });
  });
  await page.route("**/api/check", (r) => {
    calls.check++;
    const body = JSON.parse(r.request().postData());
    calls.checkBodies = [...(calls.checkBodies || []), { mistakes: body.step.common_mistakes, target: body.target, model: body.model, w: body.width, h: body.height, thumb: body.thumb?.length || 0 }];
    const usage = { input_tokens: 900, output_tokens: 30 };
    // (step 1: "not yet" the first time, then done; step 2 is never done, so the test can look at it: the checks go
    // on while showme's talking, so a check that said "done" to anything would finish step 2 too, quicker than the
    // test can look)
    const first = body.step.text === "Plug the HDMI cable in";
    if (first) calls.firstStep = (calls.firstStep || 0) + 1;
    r.fulfill({ json: first && calls.firstStep >= 2 ? { status: "done", what_is_off: "", confidence: 0.95, model: body.model, usage } : { status: "not_yet", what_is_off: "", confidence: 0.9, model: body.model, usage } });
  });
  await page.route("**/api/say", (r) => {
    calls.say.push(JSON.parse(r.request().postData()));
    r.fulfill({ body: Buffer.alloc(9600), headers: { "content-type": "audio/pcm;rate=24000" } });
  });
  await page.route("**/api/listen**", (r) => {
    calls.listen.push({ type: r.request().headers()["content-type"], bytes: r.request().postDataBuffer().length });
    r.fulfill({ json: { text: "What now?", language: "eng" } });
  });
  // realtime speech-to-text: the first press streams to it; the second gets "too many" (so batch, after letting go)
  await page.route("**/api/stt-token", (r) => {
    calls.stt++;
    if (calls.stt === 1) r.fulfill({ json: { token: "single-use", url: "wss://api.elevenlabs.io/v1/speech-to-text/realtime", model: "scribe_v2_realtime" } });
    else r.fulfill({ status: 429, json: { error: "rate_limited" } });
  });
  await page.routeWebSocket(/api\.elevenlabs\.io/, (ws) => {
    const c = { url: ws.url(), chunks: 0, commits: 0 };
    calls.rt.push(c);
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.commit) {
        c.commits++;
        setTimeout(() => ws.send(JSON.stringify({ message_type: "committed_transcript", text: "Which one is it?" })), 80);
      } else if (msg.message_type === "input_audio_chunk") {
        if (++c.chunks === 5) ws.send(JSON.stringify({ message_type: "partial_transcript", text: "Which one" }));
      }
    });
  });
  // (tap to talk, the default: tap, talk for `ms`, tap again to send)
  const talkFor = async (ms) => {
    await page.waitForFunction(() => document.getElementById("btn-talk").dataset.state === "idle", null, { timeout: 8000 });
    await page.click("#btn-talk");
    await page.waitForSelector("#btn-talk[data-state='listening']", { timeout: 3000 });
    await page.waitForTimeout(ms);
    await page.click("#btn-talk");
  };
  await page.goto(`${BASE}/?code=test&checkms=1500&debug=1`);
  await page.click("#btn-start");
  await page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
  check((await page.evaluate(() => window.__showme.S.engine)) === "claude", "not on the Claude engine");
  await page.waitForTimeout(1300); // (a frame or two)
  await page.evaluate(() => window.__showme.client.sendText("How do I connect this to the TV?"));
  // the caption: each word lit as the streamed voice says it
  const lit = [];
  for (let i = 0; i < 16; i++) {
    lit.push(await page.evaluate(() => [...document.querySelectorAll("#cap-model span")].map((s) => ({ said: "s", now: "n", next: "x" })[s.className] || "-").join("")));
    await page.waitForTimeout(120);
  }
  check(lit.some((x) => x.includes("s") && x.includes("x")), `the caption isn't lit word by word: ${lit.join(" ")}`);
  await page.waitForFunction(() => document.getElementById("step-count").textContent === "Step 1 of 2", null, { timeout: 6000 });
  await page.waitForSelector("#overlay .mark-arrow", { timeout: 3000 });
  await page.waitForTimeout(600);
  await shot(page, "claude-1-pointing");
  // a spoken question: tap, 1.2 s of the fake mic, tap again: streamed to realtime speech-to-text, the words ready
  // on the second tap → a turn
  await talkFor(1200);
  await page.waitForFunction(() => window.__showme.S.timings.turn?.how === "realtime", null, { timeout: 6000 });
  // the checks (a close-up round the target) find it done → step 2
  await page.waitForFunction(() => document.getElementById("step-count").textContent === "Step 2 of 2", null, { timeout: 15000 }).catch(async (err) => {
    // (what the checks were doing, to see why)
    const st = await page.evaluate(() => {
      const { S, client, tracker, marks } = window.__showme;
      const m = marks.marks.find((x) => x.kind === "arrow");
      return { current: S.current, done: S.done, steps: S.steps.length, count: document.getElementById("step-count").textContent, checks: S.checks, reasons: S.checkReasons, last: S.lastVerdict, checking: client.checking, busy: client.busy, speaking: client.speaking, watch: S.watch && { since: S.watch.since, last: S.watch.last, event: S.watch.event, changed: S.watch.changed, before: !!S.watch.before }, mark: m && { state: m.state, unsure: m.unsure, conf: m.conf }, tracker: tracker.stats, err: client.checkError, now: performance.now() };
    });
    console.log(`     check calls: ${calls.check}; turns: ${JSON.stringify(calls.turn.map((t) => [t.said?.slice(0, 50), t.current]))}; ${JSON.stringify(st)}`);
    throw err;
  });
  await page.waitForSelector("#overlay .mark-circle", { timeout: 3000 });
  await page.waitForTimeout(500);
  await shot(page, "claude-2-next-step");
  // a second question, with realtime unavailable: the clip goes to batch speech-to-text after the second tap
  await talkFor(1000);
  await page.waitForFunction(() => window.__showme.S.timings.turn?.how === "batch" && window.__showme.S.timings.turn?.end, null, { timeout: 8000 });
  const responses = await page.evaluate(() => window.__showme.client.responses);
  const timings = await page.evaluate(() => window.__showme.S.timings);
  const overlayText = await page.textContent("#debug");
  report.claude = { calls, responses, timings };
  check(calls.turn[0].said === "How do I connect this to the TV?" && calls.turn[0].image > 1000 && calls.turn[0].w > 0, `first turn: ${JSON.stringify(calls.turn[0])}`);
  check(calls.turn.every((t) => t.model === "claude-opus-5-5" && t.effort === "medium"), `the chosen model and effort weren't sent: ${JSON.stringify(calls.turn.map((t) => [t.job, t.model, t.effort]))}`);
  check(calls.turn.every((t) => t.tts === "21m00Tcm4TlvDq8ikWAM"), "the turns didn't ask for the ElevenLabs voice");
  check(calls.rt.length === 1 && calls.rt[0].chunks > 10 && calls.rt[0].commits === 1 && /token=single-use/.test(calls.rt[0].url) && /commit_strategy=manual/.test(calls.rt[0].url), `realtime: ${JSON.stringify(calls.rt)}`);
  check(calls.turn.some((t) => t.said === "Which one is it?" && t.steps === 2), "the realtime words didn't reach Claude with the steps");
  check(calls.listen.length === 1 && calls.listen[0].type === "audio/wav" && calls.listen[0].bytes > 16000, `listen: ${JSON.stringify(calls.listen)}`);
  check(calls.turn.some((t) => t.said === "What now?"), "the batch words didn't reach Claude");
  check(calls.ping >= 2, `the connection wasn't warmed on press: ${calls.ping}`);
  check(calls.check >= 2, `checks: ${calls.check}`);
  check(calls.turn.some((t) => t.said.startsWith("[phone] next: Step 1 is done") && t.current === 1), "no turn after the step was done");
  const cb = calls.checkBodies?.[0];
  check(cb?.mistakes?.[0] === "the plug is in the USB-C port" && cb.target === "HDMI port", `the check didn't get the step's mistakes and target: ${JSON.stringify(cb)}`);
  check(cb?.model === "claude-sonnet-5-5" && cb.w === 384 && cb.h === 384 && cb.thumb > 500, `the check wasn't a close-up with a thumbnail on its own model: ${JSON.stringify(cb)}`);
  check(calls.say.every((x) => x.format === "pcm"), "speech wasn't asked for as PCM");
  check(["Nice!", "Not quite.", "Next step."].every((t) => calls.say.some((x) => x.text === t)), `the quick clips weren't made: ${JSON.stringify(calls.say.map((x) => x.text))}`);
  check(!calls.say.some((x) => x.text === "Plug the HDMI cable into this port."), "words that came with their audio were spoken again");
  check(calls.say.some((x) => x.text === "It's the port on the side." && x.voice === "21m00Tcm4TlvDq8ikWAM"), `say: ${JSON.stringify(calls.say)}`);
  check(responses.some((r) => r.name === "point_at" && r.response.ok && r.response.frame_id > 0), "point_at wasn't placed on a frame");
  check(timings.turn.release > 0 && timings.turn.firstWord >= timings.turn.sent && timings.check?.cropped, `timings: ${JSON.stringify(timings)}`);
  check(await page.evaluate(() => window.__showme.S.eyeShown > 0), "no eye by the target while it was being checked");
  // what it cost: in the overlay, and kept with the task
  const cost = await page.evaluate(() => ({ dollars: window.__showme.meter.dollars, calls: Object.keys(window.__showme.meter.calls), tts: window.__showme.meter.ttsChars, stt: window.__showme.meter.sttSeconds, task: window.__showme.S.task?.cost }));
  check(cost.dollars > 0 && cost.calls.includes("claude-opus-5-5") && cost.calls.includes("claude-sonnet-5-5") && cost.tts > 0 && cost.stt > 1 && cost.task?.dollars > 0, `the cost wasn't counted: ${JSON.stringify(cost)}`);
  check(/cost ~\$[\d.]+ · opus/.test(overlayText), `the overlay doesn't show the cost: ${overlayText}`);
  check(/1st word/.test(overlayText) && /capture→verdict/.test(overlayText), `the debug overlay doesn't show the timings: ${overlayText}`);
  await context.close();
});

// ---------------------------------------------------------------- 9. checking the user's work: done, wrong, not yet, can't see

async function scenario(name, until, ms) {
  const { context, page } = await phone();
  await page.goto(`${BASE}/?mock=live&speak=0&scenario=${name}`);
  await page.click("#btn-start");
  const t0 = Date.now();
  const seen = [];
  while (Date.now() - t0 < ms) {
    seen.push(await page.evaluate(() => ({
      t: performance.now(),
      count: document.getElementById("step-count").textContent,
      text: document.getElementById("step-text").textContent,
      wrong: document.getElementById("card").classList.contains("wrong"),
      note: document.getElementById("step-note").textContent,
      banner: document.getElementById("banner").hidden ? "" : document.getElementById("banner-text").textContent,
      caption: document.getElementById("cap-model").textContent,
      texts: window.__showme.client?.texts?.length ?? 0,
      verdict: window.__showme.S.lastVerdict ? `${window.__showme.S.lastVerdict.status}/${window.__showme.S.lastVerdict.action}${window.__showme.S.lastVerdict.hidden ? "/hidden" : ""}` : "",
      mark: window.__showme.marks.marks.map((m) => `${m.kind}:${m.state}:${m.conf.toFixed(2)}`).join(","),
    })));
    if (until && until(seen[seen.length - 1])) break;
    await page.waitForTimeout(250);
  }
  const texts = await page.evaluate(() => window.__showme.client?.texts ?? []);
  const reactions = await page.evaluate(() => ({ ...(window.__showme.buddy.reactions || {}) }));
  return { context, page, seen, last: seen[seen.length - 1], texts, reactions };
}

await test("pointing: a small target gets a close-up second look; Not there points again, with a red X where it isn't", async () => {
  const { context, page } = await phone();
  const calls = { point: [], turn: 0 };
  const VW = 360, VH = 640; // (the fake camera's size: the frames kept for close-ups are at full size)
  // the test's eyes: which frame of the video a picture is (from its barcode), and a pixel's colour in it
  const look = (b64, at) => page.evaluate(async ({ b64, at }) => {
    const img = new Image();
    img.src = `data:image/jpeg;base64,${b64}`;
    await img.decode();
    const f = window.__decodeFrame(img, img.width, img.height);
    let rgb = null;
    if (at) {
      const c = document.createElement("canvas");
      [c.width, c.height] = [img.width, img.height];
      const g = c.getContext("2d");
      g.drawImage(img, 0, 0);
      rgb = [...g.getImageData(Math.round(at[0] * img.width), Math.round(at[1] * img.height), 1, 1).data].slice(0, 3);
    }
    return { f, w: img.width, h: img.height, rgb };
  }, { b64, at });
  let seen = null; // { f, point, box }: the last whole-frame answer, which a close-up is round
  let wrongPlaced = false;
  await page.route("**/api/session", (r) => r.fulfill({ json: { ok: true, live: false, claude: true, elevenlabs: false, providers: ["claude"], sessionMs: 300000, voices: [], elevenVoices: [], pointing: { provider: "claude", passes: "two" } } }));
  await page.route("**/api/check", (r) => r.fulfill({ json: { status: "not_yet", what_is_off: "", confidence: 0.9 } }));
  await page.route("**/api/turn", async (r) => {
    const body = JSON.parse(r.request().postData());
    calls.turn++;
    const { f } = await look(body.image);
    const t = truth.truth[f];
    const g = (n) => Math.round(n * 1000);
    let reply;
    if (calls.turn === 1) {
      // a rough point, off the port by about 10% of the frame's width
      const [u, v] = [t.hdmi[0] + 0.1, t.hdmi[1] + 0.03];
      seen = { f, point: [u, v], box: [u - 0.03, v - 0.02, u + 0.03, v + 0.02] };
      reply = { say: "Plug it in here.", actions: [
        { name: "set_steps", args: { steps: [{ text: "Plug the HDMI cable in", done_when: "the plug is in the port" }] } },
        { name: "point_at", args: { step: 1, marks: [{ kind: "arrow", label: "HDMI port", point: [g(v), g(u)], box: [g(v - 0.02), g(u - 0.03), g(v + 0.02), g(u + 0.03)] }] } }] };
    } else {
      // on the wrong thing (the remote's Input button), with a big box: no second look
      wrongPlaced = true;
      const [u, v] = t.input;
      reply = { say: "It's this one.", actions: [{ name: "point_at", args: { step: 1, marks: [{ kind: "arrow", label: "HDMI port", point: [g(v), g(u)], box: [g(v - 0.15), g(u - 0.15), g(v + 0.15), g(u + 0.15)] }] } }] };
    }
    const lines = [{ t: "say", text: reply.say }, { t: "actions", actions: reply.actions }, { t: "end", say: reply.say }];
    r.fulfill({ body: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", headers: { "content-type": "application/x-ndjson" } });
  });
  await page.route("**/api/point", async (r) => {
    const body = JSON.parse(r.request().postData());
    const call = { refine: body.refine, notHere: body.not_here, w: body.width, h: body.height, label: body.label, step: body.step };
    calls.point.push(call);
    await new Promise((res) => setTimeout(res, 500)); // (the model looking)
    const answer = (json) => r.fulfill({ json: { provider: "claude", model: "claude-haiku-5-5", ms: 500, ...json } });
    if (!body.refine) {
      // a fresh look at the whole frame: where the port really is (or, the second time, nothing)
      const { f } = await look(body.image);
      call.f = f;
      if (wrongPlaced) call.rgb = (await look(body.image, truth.truth[f].input)).rgb;
      if (calls.point.filter((c) => !c.refine).length >= 2) return answer({ found: false, point: null, box: null, confidence: 0.2 });
      const [u, v] = truth.truth[f].hdmi;
      seen = { f, point: [u, v], box: [u - 0.02, v - 0.012, u + 0.02, v + 0.012] };
      return answer({ found: true, point: seen.point, box: seen.box, confidence: 0.9 });
    }
    // a close-up round the last answer: the port's true position in the crop
    const crop = cropAround(seen.point[0], seen.point[1], seen.box, VW, VH);
    const [tu, tv] = truth.truth[seen.f].hdmi;
    const cu = (tu * VW - crop.x0) / crop.side, cv = (tv * VH - crop.y0) / crop.side;
    call.crop = crop;
    answer({ found: true, point: [cu, cv], box: [cu - 0.05, cv - 0.04, cu + 0.05, cv + 0.04], confidence: 0.9 });
  });
  const err = async () => {
    const s = await page.evaluate(() => window.__measure());
    const m = s?.marks.find((x) => x.kind === "arrow");
    return m && !s.covered ? Math.hypot(m.sx - s.hdmi[0], m.sy - s.hdmi[1]) : null;
  };
  const errs = async (ms) => {
    const out = [];
    for (const t0 = Date.now(); Date.now() - t0 < ms; await page.waitForTimeout(80)) {
      const e = await err();
      if (e != null) out.push(e);
    }
    out.sort((a, b) => a - b);
    return out.length ? out[out.length >> 1] : null;
  };
  await page.goto(`${BASE}/?code=test&debug=1`);
  await page.click("#btn-start");
  await page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
  await page.waitForTimeout(1300);
  await page.evaluate(() => window.__showme.client.sendText("How do I connect this to the TV?"));
  await page.waitForSelector("#overlay .mark-arrow", { timeout: 6000 });
  // the rough point, before the close-up's answer arrives
  await page.waitForTimeout(250);
  const before = await errs(300);
  await page.waitForFunction(() => document.querySelector("#overlay .mark-arrow")?.dataset.moved === "1", null, { timeout: 6000 });
  await page.waitForTimeout(450);
  const after = await errs(1200);
  await shot(page, "pointing-1-refined");
  const first = calls.point[0];
  check(first?.refine === true && first.w === 512 && first.h === 512 && first.label === "HDMI port" && /HDMI/.test(first.step), `the second look wasn't a close-up: ${JSON.stringify(first)}`);
  check(before > 30 && after < 20, `the close-up didn't fix the mark: ${before?.toFixed(1)} px off before, ${after?.toFixed(1)} after`);
  // now on the wrong thing; "Not there"
  await page.evaluate(() => window.__showme.client.sendText("Where is it?"));
  await page.waitForFunction(() => window.__showme.client.history.some((h) => h.text === "It's this one."), null, { timeout: 6000 });
  await page.waitForTimeout(900);
  const onWrong = await errs(300);
  // (the model's second point moved the same mark there; "Not there" moves it once more)
  const moved = () => page.evaluate(() => +(document.querySelector("#overlay .mark-arrow:not(.leaving)")?.dataset.moved || 0));
  const movedBefore = await moved();
  await page.click("#btn-notthere");
  await page.waitForFunction((n) => +(document.querySelector("#overlay .mark-arrow:not(.leaving)")?.dataset.moved || 0) > n, movedBefore, { timeout: 8000 });
  await page.waitForTimeout(450);
  const fixed = await errs(1200);
  await shot(page, "pointing-2-not-there");
  const fresh = calls.point.find((c) => !c.refine);
  const second = calls.point[calls.point.indexOf(fresh) + 1];
  check(fresh && fresh.notHere === 1 && Math.max(fresh.w, fresh.h) === Math.min(768, VH), `"Not there" didn't ask afresh with the wrong spot: ${JSON.stringify(fresh)}`);
  check(fresh.rgb && fresh.rgb[0] > 150 && fresh.rgb[1] < 110, `no red X on the wrong spot: ${JSON.stringify(fresh.rgb)}`);
  check(second?.refine === true, "a small target found afresh didn't get a close-up too");
  check(onWrong > 60 && fixed < 20, `"Not there" didn't move the mark onto the port: ${onWrong?.toFixed(1)} px off before, ${fixed?.toFixed(1)} after`);
  // and when it can't be found at all, it says so
  await page.click("#btn-notthere");
  await page.waitForFunction(() => /can't find the HDMI port/i.test(document.getElementById("banner").textContent), null, { timeout: 6000 });
  const overlayText = await page.textContent("#debug");
  check(/point \(claude/.test(overlayText), `the overlay doesn't show the pointing: ${overlayText}`);
  report.pointing = { before, after, onWrong, fixed, calls: calls.point };
  console.log(`     close-up: ${before.toFixed(0)} → ${after.toFixed(0)} px off; not there: ${onWrong.toFixed(0)} → ${fixed.toFixed(0)} px off`);
  await context.close();
});

await test("drawings: Max's pen draws each mark and writes its label by hand (the buddy on the tip), spotlight, numbers, notes, sketches, action glyphs, colours, labels clear of the card", async () => {
  const { context, page } = await phone();
  await page.goto(`${BASE}/?mock=live&speak=0&script=/__test/live-draw.json`);
  await page.click("#btn-start");
  await page.waitForSelector("#overlay .mark-arrow", { timeout: 6000 });
  // while it's drawing: the buddy is the pen, on the tip of the stroke or the letter being written
  const pen = [];
  for (let i = 0; i < 60; i++) {
    pen.push(await page.evaluate(() => {
      const L = window.__showme.marks, b = window.__showme.buddy;
      const m = L.marks.find((x) => x.kind === "arrow");
      return {
        drawing: !!L.pen && !L.pen.coming, coming: !!L.pen?.coming, writing: !!L.pen?.writing, kind: L.pen?.mark?.kind,
        gap: L.pen && !L.pen.coming && b.at ? Math.hypot(b.at[0] - L.pen.at[0], b.at[1] - L.pen.at[1]) : null,
        letters: m?.glyphs?.filter((g) => g.style.opacity !== "0").length ?? 0, ink: m?.bodyPaths?.[0]?.ink.getAttribute("d")?.length ?? 0,
      };
    }));
    if (await page.evaluate(() => window.__showme.marks.marks.length >= 4 && window.__showme.marks.marks.every((m) => m.drawn))) break;
    await page.waitForTimeout(90);
  }
  const drawingSamples = pen.filter((p) => p.drawing && p.gap != null);
  check(drawingSamples.length > 5 && drawingSamples.every((p) => p.gap < 3), `the buddy isn't on the pen's tip while drawing: ${JSON.stringify(drawingSamples.slice(0, 5))}`);
  // the buddy in the scene: it lifted off to fly (its shadow left below), and it's heard: the pen's whisper, the
  // flight's sweep of air, the tick as it touched down
  const scene = await page.evaluate(() => ({ stats: window.__showme.sound.stats, ctx: !!window.__showme.sound.ctx, maxLift: window.__showme.buddy.maxLift ?? null }));
  check(scene.ctx && scene.stats.pen > 0 && scene.stats.whoosh > 0 && scene.stats.land > 0, `the pen and the buddy weren't heard: ${JSON.stringify(scene)}`);
  check(scene.maxLift > 8, `the buddy didn't lift off to fly: ${scene.maxLift}`);
  check(pen.some((p) => p.coming), "the buddy didn't fly to the next mark before it was drawn");
  check(pen.some((p) => p.writing) && pen.some((p) => p.kind === "note") && pen.some((p) => p.kind === "sketch"), `not everything was drawn by the pen: ${[...new Set(pen.map((p) => p.kind))]}`);
  const inks = pen.map((p) => p.ink).filter((n) => n > 0);
  check(inks.length > 3 && inks[0] < inks[inks.length - 1], `the arrow wasn't drawn in a stroke at a time: ${inks.slice(0, 8)}`);
  const letters = pen.map((p) => p.letters);
  check(letters.some((n) => n > 0 && n < letters[letters.length - 1]), `the label wasn't written a letter at a time: ${letters.join(",")}`);
  await page.waitForFunction(() => window.__showme.marks.marks.length >= 4 && window.__showme.marks.marks.every((m) => m.drawn), null, { timeout: 8000 });
  const look = () => page.evaluate(() => {
    const r = (el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, w: b.width, h: b.height };
    };
    const all = window.__showme.marks.marks.filter((m) => !m.g.classList.contains("leaving"));
    const ms = all.filter((m) => ["arrow", "circle", "box"].includes(m.kind));
    const spot = document.querySelector("#overlay .spot");
    const edge = spot.querySelector(".spot-edge");
    return {
      marks: ms.map((m) => ({
        id: m.id, kind: m.kind, step: m.step, action: m.g.dataset.action, num: m.pill?.querySelector(".num")?.textContent || "",
        sx: m.shown[0], sy: m.shown[1], cls: m.g.getAttribute("class"), state: m.state,
        body: m.body.getAttribute("transform") || "", act: m.act?.getAttribute("transform") || "", actOpacity: m.act?.getAttribute("opacity") || "",
        actName: m.act ? m.act.getAttribute("class") : "", pill: m.pill ? r(m.pill) : null, pillCls: m.pill?.className || "",
      })),
      note: all.filter((m) => m.kind === "note").map((m) => ({ text: m.pill.textContent, ink: m.bodyPaths.filter((p) => p.ink.getAttribute("d")).length, pill: r(m.pill) }))[0],
      sketch: all.filter((m) => m.kind === "sketch").map((m) => ({ strokes: m.bodyPaths.filter((p) => p.ink.getAttribute("d")).length }))[0],
      // (where it is on the screen: it's turned and tilted with the surface, so its own x and y are round its centre)
      spot: { on: spot.classList.contains("on"), tone: spot.dataset.tone || "", ...(({ x, y, width: w, height: h }) => ({ x, y, w, h }))(edge.getBoundingClientRect()) },
      card: r(document.getElementById("card")),
      top: r(document.querySelector(".topbar") || document.getElementById("status")),
      W: innerWidth,
      H: innerHeight,
    };
  });
  const a = await look();
  await page.waitForTimeout(280);
  const b = await look();
  // (a third look a little later: two looks can land either side of the nudge's turn, the same distance from it)
  await page.waitForTimeout(190);
  const b2 = await look();
  await shot(page, "draw-1-pen-notes-sketch");
  const [arrow, circle] = a.marks;
  check(arrow.num === "1" && circle.num === "2", `the step's two targets aren't numbered: ${arrow.num}, ${circle.num}`);
  check(a.note?.text === "HDMI 1, not USB" && a.note.ink >= 2, `the note wasn't written with its arrow: ${JSON.stringify(a.note)}`);
  check(a.sketch?.strokes >= 3, `the sketch wasn't drawn: ${JSON.stringify(a.sketch)}`);
  // (the spotlight's on the first target while it's in view; when the video's taken it under the card, it's off)
  if (arrow.state === "ok") check(a.spot.on && arrow.sx >= a.spot.x && arrow.sx <= a.spot.x + a.spot.w && arrow.sy >= a.spot.y && arrow.sy <= a.spot.y + a.spot.h, `the spotlight isn't on the first target: ${JSON.stringify({ spot: a.spot, at: [arrow.sx, arrow.sy] })}`);
  else check(!a.spot.on, "the spotlight's on a target that's out of view");
  check(arrow.action === "plug" && (arrow.body !== b.marks[0].body || arrow.body !== b2.marks[0].body), `the plug arrow doesn't nudge: ${arrow.body} → ${b.marks[0].body} → ${b2.marks[0].body}`);
  for (const m of a.marks) {
    const p = m.pill;
    check(p && p.x >= 0 && p.x + p.w <= a.W && p.y >= a.top.y + a.top.h - 2 && p.y + p.h <= a.card.y + 2, `label ${m.id} is off screen or under the card/top bar: ${JSON.stringify({ p, card: a.card, top: a.top })}`);
  }
  // a mistake: the step's marks and the spotlight turn orange
  await page.waitForFunction(() => document.getElementById("card").classList.contains("wrong"), null, { timeout: 6000 });
  await page.waitForTimeout(100);
  const w = await look();
  check(w.marks.every((m) => /\bwrong\b/.test(m.cls) && /\bwrong\b/.test(m.pillCls)) && w.spot.tone === "wrong", `the marks didn't turn orange: ${JSON.stringify(w.marks.map((m) => m.cls))} ${w.spot.tone}`);
  await shot(page, "draw-2-wrong");
  // done: they turn green as they go
  await page.waitForFunction(() => document.querySelector("#overlay .mark.leaving.done"), null, { timeout: 6000 });
  // step 2: press → a ring pulsing on the point
  await page.waitForFunction(() => document.querySelector("#overlay .mark[data-action='press']:not(.leaving) .act-press"), null, { timeout: 6000 });
  await page.waitForTimeout(1700);
  const p1 = await look();
  await page.waitForTimeout(350);
  const p2 = await look();
  check(p1.marks[0].actOpacity !== p2.marks[0].actOpacity && p1.marks[0].act !== p2.marks[0].act, `the press ring doesn't pulse: ${p1.marks[0].act} / ${p2.marks[0].act}`);
  await shot(page, "draw-3-press");
  // step 3: rotate clockwise → an arc arrow
  await page.waitForFunction(() => document.querySelector("#overlay .mark:not(.leaving) .act-rotate_cw"), null, { timeout: 6000 });
  await page.waitForTimeout(1500);
  await shot(page, "draw-4-rotate");
  await context.close();

  // with reduced motion: no waiting, no gliding, nothing moving
  const r = await phone();
  await r.page.emulateMedia({ reducedMotion: "reduce" });
  await r.page.goto(`${BASE}/?mock=live&speak=0&script=/__test/live-draw.json`);
  await r.page.click("#btn-start");
  await r.page.waitForFunction(() => document.querySelectorAll("#overlay .mark:not(.leaving)").length >= 4, null, { timeout: 6000 });
  const now = await r.page.evaluate(() => ({ drawn: window.__showme.marks.marks.every((m) => m.drawn || m.t0 + m.total < performance.now()), pen: window.__showme.marks.pen }));
  await r.page.waitForTimeout(1500);
  const still = await r.page.evaluate(() => ({ reduced: window.__showme.marks.reduced, body: window.__showme.marks.marks[0].body.getAttribute("transform"), letters: window.__showme.marks.marks[0].glyphs.every((g) => g.style.opacity !== "0") }));
  check(still.reduced && now.drawn && !now.pen && !still.body && still.letters, `reduced motion still draws in or moves: ${JSON.stringify({ now, still })}`);
  await r.context.close();
});

// ---------------------------------------------------------------- your hands (a stand-in hand tracker, from the truth)

/** In the page: a stand-in for MediaPipe's hand landmarker (?hands=fake). window.__fakeHands says what it "sees":
 *  "cover" the video's own hand going over the port (truth.hand, as a hand's 21 points); "touch" a hand pointing with
 *  its fingertip on the port; "point" one pointing at the remote's Input button; null nothing. */
function fakeHands() {
  // a hand held up, palm to the camera, in frame pixels: its wrist at `at`, its knuckles up (size: wrist to fingertip)
  const makeHand = (at, size, out, turn = 0) => {
    const P = [[0, 0]];
    const knuckles = [[-0.2, -0.2], [-0.13, -0.52], [0, -0.55], [0.13, -0.52], [0.24, -0.46]];
    const lengths = [0.15, 0.14, 0.15, 0.14, 0.12];
    knuckles.forEach(([kx, ky], f) => {
      const L = lengths[f];
      P.push([kx, ky]);
      if (out[f]) {
        const dir = f === 0 ? [-0.6, -0.8] : [0, -1];
        for (let j = 1; j <= 3; j++) P.push([kx + dir[0] * L * j, ky + dir[1] * L * j]);
      } else P.push([kx, ky - L * 0.6], [kx, ky + L * 0.1], [kx, ky + L * 0.7]);
    });
    const c = Math.cos(turn), s = Math.sin(turn);
    return P.map(([x, y]) => [at[0] + (c * x - s * y) * size, at[1] + (s * x + c * y) * size]);
  };
  window.__fakeHands = null;
  window.__showmeFakeHands = (video) => {
    const T = window.__truth, mode = window.__fakeHands;
    if (!mode || !video.videoWidth) return [];
    const t = T.truth[window.__decodeFrame(video, video.videoWidth, video.videoHeight)];
    const W = T.width, H = T.height;
    const norm = (pts) => pts.map(([x, y]) => [x / W, y / H]);
    if (mode === "cover") {
      if (!t.hand) return [];
      const { cx, cy, rx } = t.hand;
      // (the palm over the ellipse, which is where the video's hand is: its middle on the ellipse's, as wide as it)
      const size = (rx * W * 2 * 1.2) / 0.49;
      return [{ lm: norm(makeHand([cx * W, cy * H + size * 0.27], size, [true, true, true, true, true])), handed: "Right", score: 0.95 }];
    }
    const [tx, ty] = mode === "touch" ? t.hdmi : t.input;
    // pointing: the index fingertip (point 8) on the target, the hand below it
    const size = H * 0.32;
    const lm = makeHand([0, 0], size, [false, true, false, false, false]);
    const dx = tx * W - lm[8][0], dy = ty * H - lm[8][1] + (mode === "point" ? size * 0.2 : 0);
    return [{ lm: norm(lm.map(([x, y]) => [x + dx, y + dy])), handed: "Right", score: 0.95 }];
  };
}

await test("hands: the ink goes under your fingers; your fingertip on the target lights it up; pointing while you talk tells the model what you mean", async () => {
  const { context, page } = await phone();
  await context.addInitScript(fakeHands);
  await page.goto(`${BASE}/?mock=live&speak=0&hands=fake&script=/__test/live-hdmi.json`);
  await page.click("#btn-start");
  await page.waitForFunction(() => window.__showme.marks.marks.some((m) => m.kind === "arrow" && m.drawn), null, { timeout: 8000 });
  // 1. the video's hand goes over the port (5.6 to 7 s into each 12 s loop): the marks are masked by it there
  await page.evaluate(() => (window.__fakeHands = "cover"));
  const seen = { covered: 0, maskedOverPort: 0, clear: 0, maskedWhenClear: 0, pillFaded: 0 };
  const t0 = Date.now();
  while (Date.now() - t0 < 12500) {
    const s = await page.evaluate(() => {
      const m = window.__measure();
      const L = window.__showme.marks;
      const mask = document.querySelector("#overlay .marks").getAttribute("mask");
      const arrow = L.marks.find((x) => x.kind === "arrow");
      return { covered: m.covered, mask, over: L.handOver(m.hdmi[0], m.hdmi[1]), faded: !!arrow?.pill?.classList.contains("under-hand"), buddyMasked: !!window.__showme.buddy.wrap.getAttribute("mask"), hands: window.__showme.hands.hands.length };
    });
    if (s.covered) {
      seen.covered++;
      if (s.mask === "url(#hands-mask)" && s.over && s.buddyMasked) seen.maskedOverPort++;
      if (s.faded) seen.pillFaded++;
      if (seen.covered === 4) await shot(page, "hands-1-under");
    } else if (!s.hands) {
      // (no hand found in the same instant the mask was read: there's no mask)
      seen.clear++;
      if (s.mask) seen.maskedWhenClear++;
    }
    await page.waitForTimeout(70);
  }
  console.log(`     the hand over the port: masked in ${seen.maskedOverPort} of ${seen.covered} samples; no mask in ${seen.clear - seen.maskedWhenClear} of ${seen.clear} with no hand`);
  check(seen.covered >= 3 && seen.maskedOverPort >= seen.covered * 0.8, `the marks weren't hidden under the hand: ${JSON.stringify(seen)}`);
  check(seen.clear > 20 && seen.maskedWhenClear === 0, `a mask with no hand there: ${JSON.stringify(seen)}`);
  // 2. "that's it": a fingertip on the port lights the arrow up, with its ting
  await page.evaluate(() => (window.__fakeHands = "touch"));
  await page.waitForFunction(() => document.querySelector("#overlay .mark-arrow.touching"), null, { timeout: 4000 });
  const touched = await page.evaluate(() => ({ lock: window.__showme.sound.stats.lock, touches: window.__showme.S.touches }));
  await shot(page, "hands-2-touch");
  check(touched.lock >= 1 && touched.touches === 1, `no "that's it": ${JSON.stringify(touched)}`);
  // a recorded clip has the ink under the hand too: its ink layer has a hole where the hand is
  const clip = await page.evaluate(async () => {
    const rec = window.__showme.recorder;
    rec.start();
    await new Promise((r) => setTimeout(r, 700));
    const L = rec.layer, k = rec.k, m = window.__measure();
    const sh = window.__showme.marks.handShapes[0];
    const out = { layer: !!L };
    if (L && sh) {
      const g = L.getContext("2d");
      // the middle of the palm: under the hand; anything drawn there was cut out
      const palm = sh.palm.reduce((a, p) => [a[0] + p[0] / sh.palm.length, a[1] + p[1] / sh.palm.length], [0, 0]);
      out.underHand = g.getImageData(Math.round(palm[0] * k), Math.round(palm[1] * k), 1, 1).data[3];
      const all = g.getImageData(0, 0, L.width, L.height).data;
      let inked = 0;
      for (let i = 3; i < all.length; i += 4 * 97) if (all[i] > 0) inked++;
      out.inked = inked;
      out.port = m.hdmi;
    }
    await rec.stop();
    return out;
  });
  check(clip.layer && clip.underHand === 0 && clip.inked > 0, `the clip's ink wasn't cut out under the hand: ${JSON.stringify(clip)}`);
  // 3. pointing at the remote while holding the talk button: the ring shows, the frame has it, the model's told
  await page.evaluate(() => (window.__fakeHands = "point"));
  await page.waitForFunction(() => window.__showme.hands.pointing(), null, { timeout: 3000 });
  // (the buddy, resting, looks where you point)
  await page.waitForTimeout(300);
  const attn = await page.evaluate(() => {
    const b = window.__showme.buddy, a = b.attention;
    return a ? { lean: a.lean, age: performance.now() - a.t } : null;
  });
  check(attn && attn.lean >= 10 && attn.age < 500, `the buddy doesn't look where you point: ${JSON.stringify(attn)}`);
  const tb = await page.locator("#btn-talk").boundingBox();
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(900);
  const during = await page.evaluate(() => {
    const r = document.querySelector("#overlay .reticle");
    const m = window.__measure();
    const tr = r.getAttribute("transform")?.match(/translate\(([-\d.]+) ([-\d.]+)\)/);
    return { on: r.classList.contains("on"), at: tr ? [+tr[1], +tr[2]] : null, input: m.input, W: m.W };
  });
  await shot(page, "hands-3-pointing");
  await page.mouse.up();
  // (tap to talk: the second tap sends it)
  await page.click("#btn-talk");
  await page.waitForFunction(() => (window.__showme.client.texts || []).some((t) => t.startsWith("[phone] pointing:")), null, { timeout: 4000 });
  const told = await page.evaluate(() => window.__showme.client.texts.find((t) => t.startsWith("[phone] pointing:")));
  check(during.on && during.at, `the ring didn't show while pointing and talking: ${JSON.stringify(during)}`);
  const off = Math.hypot(during.at[0] - during.input[0], during.at[1] - during.input[1]) / during.W;
  check(off < 0.08, `the ring isn't on what the finger points at: ${(off * 100).toFixed(1)}% of the width away`);
  check(/ringed in cyan/.test(told), `the model wasn't told about the pointing: ${told}`);
  await context.close();
});

// ---------------------------------------------------------------- the tracker: through quick moves, and back again

/** A synthetic desk seen by a camera that follows `plan` (still, wobbling, moving to a place A/B/C), fed frame by
 *  frame to a Tracker of its own, with five marks made early on: where each is, against where it really is, every
 *  frame (in the page, so it's the real tracker and jsfeat) */
const trackScene = async (opts) => {
    const { Tracker } = await import("/tracker.js");
    const W = 360, H = 640;
    // ---- the world: a long desk, three places (A: where the marks go; B: to the right; C: far left, never seen first)
    const WW = 4200, WH = 1400;
    let seed = 11;
    const r = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const world = document.createElement("canvas");
    world.width = WW;
    world.height = WH;
    const g = world.getContext("2d");
    g.fillStyle = "#8a6440";
    g.fillRect(0, 0, WW, WH);
    for (let y = 0; y < WH; y += 3) {
      g.fillStyle = `rgba(${60 + r() * 40},${40 + r() * 30},${20 + r() * 20},${0.15 + r() * 0.2})`;
      g.fillRect(0, y, WW, 1 + r() * 2);
    }
    for (let k = 0; k < 120; k++) {
      const pw = 120 + r() * 220, ph = 90 + r() * 200, px = r() * (WW - pw), py = r() * (WH - ph);
      g.save();
      g.translate(px + pw / 2, py + ph / 2);
      g.rotate((r() - 0.5) * 0.5);
      g.fillStyle = r() < 0.3 ? "#f5df7a" : r() < 0.5 ? "#9fd3f0" : "#ecece6";
      g.fillRect(-pw / 2, -ph / 2, pw, ph);
      g.fillStyle = "#334";
      for (let ly = -ph / 2 + 12; ly < ph / 2 - 10; ly += 11 + r() * 4) {
        let lx = -pw / 2 + 10;
        while (lx < pw / 2 - 20) {
          const ww = 8 + r() * 30;
          g.fillRect(lx, ly, Math.min(ww, pw / 2 - 10 - lx), 4);
          lx += ww + 5 + r() * 6;
        }
      }
      g.restore();
    }
    for (let k = 0; k < 90; k++) {
      g.fillStyle = `hsl(${r() * 360},60%,${30 + r() * 40}%)`;
      g.beginPath();
      g.arc(r() * WW, r() * WH, 10 + r() * 40, 0, Math.PI * 2);
      g.fill();
    }
    // ---- the camera: world → frame = R(th)·(p − c)·s + frame centre
    const toFrame = (cam, [x, y]) => {
      const dx = (x - cam.c[0]) * cam.s, dy = (y - cam.c[1]) * cam.s, co = Math.cos(cam.th), si = Math.sin(cam.th);
      return [co * dx - si * dy + W / 2, si * dx + co * dy + H / 2];
    };
    const toWorld = (cam, [u, v]) => {
      const X = u - W / 2, Y = v - H / 2, co = Math.cos(-cam.th), si = Math.sin(-cam.th);
      return [(co * X - si * Y) / cam.s + cam.c[0], (si * X + co * Y) / cam.s + cam.c[1]];
    };
    const A = [2200, 700], B = [3300, 700], C = [700, 650];
    const ease = (t) => (t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t));
    const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const FPS = 30;
    const plan = opts.plan;
    // the camera at time t (s): the segments of the plan, one after another
    const camAt = (t) => {
      let t0 = 0, c = A, s = 0.8, th = 0;
      for (const seg of plan) {
        const t1 = t0 + seg.d;
        const to = { A, B, C }[seg.to] || c;
        const k = seg.kind === "move" ? ease((t - t0) / seg.d) : seg.kind === "wobble" ? 0 : 0;
        if (t < t1) {
          if (seg.kind === "move") return { c: lerp(c, to, k), s, th, phase: seg.name };
          if (seg.kind === "wobble") {
            const p = (t - t0) / seg.d;
            return { c: [c[0] + 160 * Math.sin(p * Math.PI * 2), c[1] + 60 * Math.sin(p * Math.PI * 4)], s: s * (1 + 0.12 * Math.sin(p * Math.PI * 2)), th: 0.08 * Math.sin(p * Math.PI * 2), phase: seg.name };
          }
          return { c, s, th, phase: seg.name };
        }
        if (seg.kind === "move") c = to;
        t0 = t1;
      }
      return { c, s, th, phase: "end" };
    };
    const total = plan.reduce((a, s) => a + s.d, 0);
    const frame = document.createElement("canvas");
    frame.width = W;
    frame.height = H;
    const f = frame.getContext("2d");
    const draw = (cam, alpha = 1) => {
      const co = Math.cos(cam.th), si = Math.sin(cam.th);
      f.globalAlpha = alpha;
      f.setTransform(co * cam.s, si * cam.s, -si * cam.s, co * cam.s, W / 2 - (co * cam.c[0] - si * cam.c[1]) * cam.s, H / 2 - (si * cam.c[0] + co * cam.c[1]) * cam.s);
      f.drawImage(world, 0, 0);
      f.setTransform(1, 0, 0, 1, 0, 0);
      f.globalAlpha = 1;
    };
    const tr = new Tracker();
    const anchors = [];
    const log = [];
    let prevCam = camAt(0);
    const placeAt = opts.placeAt;
    const pts = [[0.3, 0.3], [0.7, 0.35], [0.5, 0.5], [0.25, 0.72], [0.75, 0.7]];
    let tms = 0;
    for (let i = 0; i <= total * FPS; i++) {
      const t = i / FPS;
      const cam = camAt(t);
      // the exposure: blurred by how far the camera moved during it (half the frame time)
      const move = Math.hypot(...toFrame(cam, cam.c).map((v, k) => v - toFrame(prevCam, cam.c)[k]));
      const subs = Math.min(12, Math.max(1, Math.round(move / 6)));
      f.fillStyle = "#000";
      f.fillRect(0, 0, W, H);
      if (subs === 1 || !opts.blur) draw(cam);
      else for (let k = 0; k < subs; k++) {
        const q = 0.5 + 0.5 * (k / (subs - 1));
        draw({ c: lerp(prevCam.c, cam.c, q), s: prevCam.s + (cam.s - prevCam.s) * q, th: prevCam.th + (cam.th - prevCam.th) * q }, 1 / (k + 1));
      }
      const t0 = performance.now();
      tr.process(frame, W, H);
      tms += performance.now() - t0;
      if (Math.abs(t - placeAt) < 1e-6) {
        for (const [u, v] of pts) anchors.push({ id: tr.anchor(null, u, v), w: toWorld(cam, [u * W, v * H]) });
        // (one more that floats, as a 3D model's does: held on the screen through a break, never hidden)
        if (opts.float) anchors.float = tr.anchor(null, 0.5, 0.5, { float: true });
      }
      if (anchors.length) {
        const rows = anchors.map((a) => {
          const s = tr.get(a.id);
          const truth = toFrame(cam, a.w);
          const tin = truth[0] >= 0 && truth[0] <= W && truth[1] >= 0 && truth[1] <= H;
          if (!s) return { gone: true };
          const at = [s.u * W, s.v * H];
          const shown = s.sure && s.visible;
          return { tin, shown, sure: s.sure, err: Math.hypot(at[0] - truth[0], at[1] - truth[1]) };
        });
        const fl = anchors.float != null ? tr.get(anchors.float) : null;
        log.push({ t: +t.toFixed(3), phase: cam.phase, move: +move.toFixed(1), q: +tr.stats.quality.toFixed(2), broken: tr.broken, seg: tr.seg, kfs: tr.kfs.length, rows, float: fl && { sure: fl.sure, u: fl.u, v: fl.v } });
      }
      prevCam = cam;
    }
    return { log, stats: tr.stats, msPerFrame: tms / (total * FPS) };
  };

await test("tracker: marks stay on their spot through a wobble; a whip away hides them (never left over the wrong place), somewhere new keeps them hidden, and coming back puts them exactly where they were", async () => {
  const { context, page } = await phone();
  await page.goto(`${BASE}/?code=test`);
  await page.waitForFunction(() => !!window.jsfeat);
  const plan = [
    { kind: "still", d: 1.0, name: "A still" },
    { kind: "wobble", d: 2.0, name: "A wobble" },
    { kind: "move", d: 0.35, to: "B", name: "fast to B" },
    { kind: "still", d: 1.6, name: "B still" },
    { kind: "move", d: 0.35, to: "A", name: "fast back to A" },
    { kind: "still", d: 1.2, name: "A again" },
    { kind: "move", d: 0.12, to: "C", name: "whip to C" },
    { kind: "still", d: 1.5, name: "C (new)" },
    { kind: "move", d: 0.12, to: "A", name: "whip back to A" },
    { kind: "still", d: 1.5, name: "A after whip" },
    { kind: "move", d: 2.0, to: "B", name: "slow to B" },
    { kind: "move", d: 2.0, to: "A", name: "slow back to A" },
    { kind: "still", d: 1.0, name: "A at last" },
  ];
  const res = await page.evaluate(trackScene, { plan, placeAt: 0.5, blur: true, float: true });
  const phases = {};
  for (const row of res.log) {
    const p = (phases[row.phase] ||= { frames: 0, errs: [], wrong: 0, hiddenIn: 0, inView: 0, firstShown: null, n: 0 });
    p.frames++;
    for (const a of row.rows) {
      if (a.gone) continue;
      if (a.shown && a.tin) p.errs.push(a.err);
      if (a.shown && (!a.tin || a.err > 40)) p.wrong++;
      if (a.tin) p.inView++;
      if (a.tin && !a.shown) p.hiddenIn++;
    }
    if (p.firstShown == null && row.rows.some((a) => a.shown)) p.firstShown = p.frames - 1;
  }
  const med = (xs) => (xs.length ? xs.slice().sort((a, b) => a - b)[xs.length >> 1] : NaN);
  const max = (xs) => (xs.length ? Math.max(...xs) : NaN);
  for (const [name, p] of Object.entries(phases)) console.log(`     ${name.padEnd(15)} error ${med(p.errs).toFixed(1)} px (max ${max(p.errs).toFixed(1)}), shown where it isn't ${p.wrong}, hidden in view ${p.hiddenIn}/${p.inView}`);
  console.log(`     tracker: ${res.stats.breaks} breaks, found again ${res.stats.found}, checked ${res.stats.verified}, ${res.msPerFrame.toFixed(1)} ms a frame`);
  const P = (n) => phases[n];
  check(med(P("A wobble").errs) < 4 && max(P("A wobble").errs) < 10, `marks drifted in the wobble: ${med(P("A wobble").errs)} / ${max(P("A wobble").errs)}`);
  const wrong = Object.values(phases).reduce((n, p) => n + p.wrong, 0);
  check(wrong <= 3, `marks were shown where they aren't ${wrong} times`);
  check(P("C (new)").errs.length === 0 && P("C (new)").wrong === 0, "marks were shown somewhere they never were");
  for (const n of ["A again", "A after whip", "A at last"]) {
    check(P(n).firstShown != null && P(n).firstShown <= 6, `${n}: the marks weren't back within 6 frames (${P(n).firstShown})`);
    check(med(P(n).errs) < 2 && max(P(n).errs) < 8, `${n}: back, but not where they were: ${med(P(n).errs).toFixed(1)} px (max ${max(P(n).errs).toFixed(1)})`);
  }
  check(res.stats.breaks >= 2 && res.stats.found >= 2, `the whips didn't break tracking and get found again: ${JSON.stringify(res.stats)}`);
  // one that floats (a 3D model's) is never hidden, through every break; held on the screen, not thrown off it
  const fl = res.log.filter((r) => r.float);
  const hiddenFloat = fl.filter((r) => !r.float.sure).length, brokenFrames = res.log.filter((r) => r.broken).length;
  console.log(`     floating: hidden ${hiddenFloat} of ${fl.length} frames (tracking broken in ${brokenFrames})`);
  check(brokenFrames > 0 && hiddenFloat === 0 && fl.every((r) => Number.isFinite(r.float.u) && Number.isFinite(r.float.v)), `a floating anchor was hidden in a break (${hiddenFloat} frames)`);
  await context.close();
});

await test("checks (Claude): your hand leaving the target is looked at at once, with the before picture; an unsure done gets a second opinion", async () => {
  const { context, page } = await phone();
  await context.addInitScript(fakeHands);
  const checks = [];
  let handLeftAt = 0;
  // (which frame of the video a picture is, from its barcode)
  const look = (b64) => page.evaluate(async (b) => {
    const img = new Image();
    img.src = `data:image/jpeg;base64,${b}`;
    await img.decode();
    return { f: window.__decodeFrame(img, img.width, img.height) };
  }, b64);
  await page.route("**/api/session", (r) => r.fulfill({ json: { ok: true, live: false, claude: true, elevenlabs: false, providers: ["claude"], sessionMs: 300000, voices: [], elevenVoices: [], jobs: { plan: { model: "claude-sonnet-5-5", effort: "low" } } } }));
  await page.route("**/api/ping", (r) => r.fulfill({ json: { ok: true } }));
  let turns = 0;
  await page.route("**/api/turn", async (r) => {
    const body = JSON.parse(r.request().postData());
    turns++;
    let reply = { say: "", actions: [] };
    if (turns === 1) {
      const { f } = await look(body.image);
      const t = truth.truth[f];
      const g = (n) => Math.round(n * 1000);
      reply = { say: "Plug the HDMI cable in here.", actions: [
        { name: "set_steps", args: { steps: [{ text: "Plug the HDMI cable in", done_when: "the plug is in the port" }] } },
        { name: "point_at", args: { step: 1, marks: [{ kind: "arrow", label: "HDMI port", point: [g(t.hdmi[1]), g(t.hdmi[0])] }] } }] };
    }
    r.fulfill({ body: ndjsonTurn(reply, { audio: false, model: body.model }), headers: { "content-type": "application/x-ndjson" } });
  });
  await page.route("**/api/check", (r) => {
    const body = JSON.parse(r.request().postData());
    const at = Date.now();
    const afterHand = handLeftAt && at - handLeftAt < 2500 && !checks.some((c) => c.afterHand);
    checks.push({ at, afterHand, before: body.before?.length || 0, model: body.model || "" });
    // (unsure the first time after your hand left; sure when the smarter model looks again)
    const v = /sonnet/.test(body.model || "") ? { status: "done", what_is_off: "", confidence: 0.95 } : afterHand ? { status: "done", what_is_off: "", confidence: 0.6 } : { status: "not_yet", what_is_off: "", confidence: 0.9 };
    r.fulfill({ json: { ...v, model: body.model || "claude-haiku-5-5", usage: { input_tokens: 900, output_tokens: 20 } } });
  });
  await page.goto(`${BASE}/?code=test&checkms=60000&debug=1&hands=fake&speak=0`);
  await page.click("#btn-start");
  await page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
  await page.waitForTimeout(1200);
  await page.evaluate(() => window.__showme.client.sendText("How do I connect this to the TV?"));
  await page.waitForFunction(() => window.__showme.marks.marks.some((m) => m.kind === "arrow" && m.drawn), null, { timeout: 10000 });
  // the target as it was when the step began, kept to compare with
  await page.waitForFunction(() => !!window.__showme.S.watch?.before, null, { timeout: 6000 });
  // your fingertip on the port for a moment, then away
  await page.evaluate(() => (window.__fakeHands = "touch"));
  await page.waitForTimeout(1300);
  handLeftAt = Date.now();
  await page.evaluate(() => (window.__fakeHands = null));
  await page.waitForFunction(() => document.getElementById("step-count").textContent === "All done", null, { timeout: 9000 });
  const state = await page.evaluate(() => ({ reasons: window.__showme.S.checkReasons, overlay: document.getElementById("debug").textContent }));
  const first = checks.find((c) => c.afterHand);
  console.log(`     checks: ${JSON.stringify(checks.map((c) => ({ ms: c.at - (handLeftAt || c.at), before: c.before > 0, model: c.model })))}`);
  check(first && first.at - handLeftAt < 1600, `no look straight after the hand left: ${JSON.stringify(checks)}`);
  check(first.before > 0, "the look didn't take the before picture along");
  check((state.reasons?.["hand-left"] || 0) >= 1, `no hand-left check: ${JSON.stringify(state.reasons)}`);
  check(checks.some((c) => /sonnet/.test(c.model)), `the unsure done got no second opinion: ${JSON.stringify(checks)}`);
  check(/check \(/.test(state.overlay) && /→ /.test(state.overlay), "the debug overlay doesn't show the checks");
  await context.close();
});

await test("checks (Claude): it keeps watching while it talks (your hand at the port and away, mid-sentence, is caught, and it stops to say nice); a quick 'not yet' gets a smarter look at once; the before picture is from when the step began", async () => {
  const { context, page } = await phone();
  await context.addInitScript(fakeHands);
  const checks = [];
  let handLeftAt = 0, doneAfter = Infinity;
  await page.route("**/api/session", (r) => r.fulfill({ json: { ok: true, live: false, claude: true, elevenlabs: false, providers: ["claude"], sessionMs: 300000, voices: [], elevenVoices: [], jobs: { plan: { model: "claude-sonnet-5-5", effort: "low" } } } }));
  await page.route("**/api/ping", (r) => r.fulfill({ json: { ok: true } }));
  const look = (b64) => page.evaluate(async (b) => {
    const img = new Image();
    img.src = `data:image/jpeg;base64,${b}`;
    await img.decode();
    return window.__decodeFrame(img, img.width, img.height);
  }, b64);
  const portAt = async (b64) => {
    const t = truth.truth[await look(b64)];
    return [Math.round(t.hdmi[1] * 1000), Math.round(t.hdmi[0] * 1000)];
  };
  let turns = 0;
  await page.route("**/api/turn", async (r) => {
    const body = JSON.parse(r.request().postData());
    turns++;
    let reply = { say: "", actions: [] }, long = false;
    if (turns === 1) {
      reply = { say: "Plug the HDMI cable in here.", actions: [
        { name: "set_steps", args: { steps: [{ text: "Plug the HDMI cable in", done_when: "the plug is in the port", action: "plug" }, { text: "Push it all the way in", done_when: "the plug is flush with the port", action: "plug" }] } },
        { name: "point_at", args: { step: 1, marks: [{ kind: "arrow", label: "HDMI port", point: await portAt(body.image) }] } }] };
    } else if (/next: Step 1 is done/.test(body.said)) {
      // (step 2, said slowly: six seconds of it, while you get on with it)
      reply = { say: "Now push it all the way in until it stops.", actions: [{ name: "point_at", args: { step: 2, marks: [{ kind: "arrow", label: "HDMI port", point: await portAt(body.image) }] } }] };
      long = true;
    }
    let text = ndjsonTurn(reply, { audio: false, model: body.model });
    if (long) text = text.replace(/\n(\{"t":"actions")/, `\n${JSON.stringify({ t: "audio", data: Buffer.alloc(24000 * 2 * 6).toString("base64"), rate: 24000 })}\n$1`);
    r.fulfill({ body: text, headers: { "content-type": "application/x-ndjson" } });
  });
  await page.route("**/api/check", async (r) => {
    const body = JSON.parse(r.request().postData());
    const at = Date.now();
    const state = await page.evaluate(() => ({ busy: window.__showme.client.busy, playing: window.__showme.sound.playing, step: window.__showme.S.current + 1, beforeFrom: window.__showme.S.watch?.beforeFrom || "", reason: window.__showme.S.lastCheckReason }));
    const smart = /sonnet/.test(body.model || "");
    checks.push({ at, ms: handLeftAt ? at - handLeftAt : null, model: body.model || "", before: !!body.before, ...state });
    // (step 1: the quick checker sees it; step 2: done only once your hand's been at it, and the quick checker
    // misses it: only the smarter look sees it)
    const afterHand = at > doneAfter && state.step === 2;
    const v = state.step === 1 ? { status: "done", confidence: 0.95 } : smart && afterHand ? { status: "done", confidence: 0.95 } : { status: "not_yet", confidence: 0.9 };
    r.fulfill({ json: { ...v, what_is_off: "", model: body.model || "claude-haiku-5-5", usage: { input_tokens: 900, output_tokens: 20 } } });
  });
  await page.goto(`${BASE}/?code=test&checkms=60000&debug=1&hands=fake`);
  await page.click("#btn-start");
  await page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
  await page.waitForTimeout(1200);
  await page.evaluate(() => window.__showme.client.sendText("How do I connect this to the TV?"));
  await page.waitForFunction(() => window.__showme.marks.marks.some((m) => m.kind === "arrow" && m.drawn && m.step === 1), null, { timeout: 10000 });
  const touch = async () => {
    await page.evaluate(() => (window.__fakeHands = "touch"));
    await page.waitForTimeout(1300);
    handLeftAt = Date.now();
    await page.evaluate(() => (window.__fakeHands = null));
  };
  // step 1: done, seen at once
  await touch();
  await page.waitForFunction(() => window.__showme.S.current === 1, null, { timeout: 8000 });
  // step 2 is being said (six seconds of it): you do it while it's still talking
  await page.waitForFunction(() => window.__showme.client.busy && window.__showme.sound.playing && window.__showme.marks.marks.some((m) => m.kind === "arrow" && m.drawn && m.step === 2), null, { timeout: 10000 });
  await page.waitForFunction(() => !!window.__showme.S.watch?.before, null, { timeout: 6000 });
  const n1 = checks.length;
  doneAfter = Date.now() + 600;
  await touch();
  await page.waitForFunction(() => document.getElementById("step-count").textContent === "All done", null, { timeout: 9000 });
  const doneAt = Date.now();
  await page.waitForTimeout(300);
  const end = await page.evaluate(() => ({ playing: window.__showme.sound.playing, cut: window.__showme.client.cutTurn === window.__showme.client.turnId, reasons: window.__showme.S.checkReasons }));
  const mine = checks.slice(n1).map((c) => ({ ...c, ms: c.at - handLeftAt }));
  console.log(`     step 2's looks: ${JSON.stringify(mine.map((c) => ({ ms: c.ms, why: c.reason, model: c.model, busy: c.busy, playing: c.playing, before: c.before, from: c.beforeFrom })))}; all done ${doneAt - handLeftAt} ms after the hand left`);
  // (your hand leaving is seen a little before the test lets go when the video's own hand passes over the port)
  const i = mine.findIndex((c) => c.reason === "hand-left" && c.at > doneAfter - 600);
  const first = mine[i], next = mine[i + 1];
  check(first && first.ms < 1600, `no look straight after the hand left while it was talking: ${JSON.stringify(mine)}`);
  check(first.busy && first.playing, `the look wasn't while it was still talking: ${JSON.stringify(first)}`);
  check(first.before && first.beforeFrom === "start", `the before picture wasn't from when the step began: ${JSON.stringify(first)}`);
  check(next && /sonnet/.test(next.model) && next.at - first.at < 1500, `the quick 'not yet' got no smarter look at once: ${JSON.stringify(mine)}`);
  check(doneAt - handLeftAt < 4500, `it took ${doneAt - handLeftAt} ms to see step 2 was done`);
  check(end.cut && !end.playing, `it kept talking about the step after it was done: ${JSON.stringify(end)}`);
  check((end.reasons?.second || 0) >= 1, `no second look counted: ${JSON.stringify(end.reasons)}`);
  await context.close();
});

await test("checks (Claude): a quick 'wrong' isn't said until the smarter look agrees (a not-done step said wrongly stays quiet)", async () => {
  const { context, page } = await phone();
  await context.addInitScript(fakeHands);
  const checks = [];
  let phase = "a";
  await page.route("**/api/session", (r) => r.fulfill({ json: { ok: true, live: false, claude: true, elevenlabs: false, providers: ["claude"], sessionMs: 300000, voices: [], elevenVoices: [], jobs: { plan: { model: "claude-sonnet-5-5", effort: "low" } } } }));
  await page.route("**/api/ping", (r) => r.fulfill({ json: { ok: true } }));
  let turns = 0;
  await page.route("**/api/turn", async (r) => {
    const body = JSON.parse(r.request().postData());
    turns++;
    let reply = { say: "", actions: [] };
    if (turns === 1) {
      const f = await page.evaluate(async (b) => {
        const img = new Image();
        img.src = `data:image/jpeg;base64,${b}`;
        await img.decode();
        return window.__decodeFrame(img, img.width, img.height);
      }, body.image);
      const t = truth.truth[f];
      reply = { say: "Plug it in here.", actions: [
        { name: "set_steps", args: { steps: [{ text: "Plug the HDMI cable in", done_when: "the plug is in the HDMI port" }] } },
        { name: "point_at", args: { step: 1, marks: [{ kind: "arrow", label: "HDMI port", point: [Math.round(t.hdmi[1] * 1000), Math.round(t.hdmi[0] * 1000)] }] } }] };
    }
    r.fulfill({ body: ndjsonTurn(reply, { audio: false, model: body.model }), headers: { "content-type": "application/x-ndjson" } });
  });
  await page.route("**/api/check", (r) => {
    const body = JSON.parse(r.request().postData());
    const smart = /sonnet/.test(body.model || "");
    checks.push({ phase, smart, at: Date.now() });
    // (the quick checker always says it's wrong; the smarter one: not yet, the first time; wrong, the second)
    const v = !smart ? { status: "wrong", what_is_off: "That's not plugged in yet.", confidence: 0.9 } : phase === "a" ? { status: "not_yet", what_is_off: "", confidence: 0.9 } : { status: "wrong", what_is_off: "That's the USB-C port; HDMI is the wider one to the left.", confidence: 0.9 };
    r.fulfill({ json: { ...v, model: body.model || "claude-haiku-5-5", usage: { input_tokens: 900, output_tokens: 20 } } });
  });
  await page.goto(`${BASE}/?code=test&checkms=60000&debug=1&hands=fake&speak=0`);
  await page.click("#btn-start");
  await page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
  await page.waitForTimeout(1200);
  await page.evaluate(() => window.__showme.client.sendText("How do I connect this to the TV?"));
  await page.waitForFunction(() => window.__showme.marks.marks.some((m) => m.kind === "arrow" && m.drawn), null, { timeout: 10000 });
  const touch = async () => {
    await page.evaluate(() => (window.__fakeHands = "touch"));
    await page.waitForTimeout(1300);
    await page.evaluate(() => (window.__fakeHands = null));
  };
  await touch();
  await page.waitForFunction(() => window.__showme.S.checkReasons?.second >= 1, null, { timeout: 6000 });
  await page.waitForTimeout(1500);
  const a = await page.evaluate(() => ({ wrong: window.__showme.S.wrong, verdict: window.__showme.S.lastVerdict }));
  check(checks.some((c) => c.phase === "a" && c.smart), `the quick 'wrong' got no smarter look: ${JSON.stringify(checks)}`);
  check(!a.wrong, `a 'wrong' the smarter look didn't agree with was said: ${JSON.stringify(a)}`);
  phase = "b";
  await page.waitForTimeout(1000);
  await touch();
  await page.waitForFunction(() => !!window.__showme.S.wrong, null, { timeout: 8000 });
  const b = await page.evaluate(() => window.__showme.S.wrong);
  console.log(`     looks: ${JSON.stringify(checks.map((c) => `${c.phase}:${c.smart ? "sonnet" : "quick"}`))}; said: "${b}"`);
  check(/USB-C/.test(b), `the agreed 'wrong' wasn't the smarter look's words: ${b}`);
  await context.close();
});

await test("checks (Claude): a check that never gets an answer gives up after 12 s, and the next one goes", async () => {
  const { context, page } = await phone();
  const checks = [];
  await page.route("**/api/session", (r) => r.fulfill({ json: { ok: true, live: false, claude: true, elevenlabs: false, providers: ["claude"], sessionMs: 300000, voices: [], elevenVoices: [], jobs: { plan: { model: "claude-sonnet-5-5", effort: "low" } } } }));
  await page.route("**/api/ping", (r) => r.fulfill({ json: { ok: true } }));
  let turns = 0;
  await page.route("**/api/turn", (r) => {
    turns++;
    const reply = turns === 1
      ? { say: "Plug it in here.", actions: [
          { name: "set_steps", args: { steps: [{ text: "Plug the HDMI cable in", done_when: "the plug is in the port" }] } },
          { name: "point_at", args: { step: 1, marks: [{ kind: "arrow", label: "HDMI port", point: [600, 420] }] } }] }
      : { say: "", actions: [] };
    r.fulfill({ body: ndjsonTurn(reply, { audio: false }), headers: { "content-type": "application/x-ndjson" } });
  });
  // the first check hangs (a stalled connection); the next gets an answer
  await page.route("**/api/check", (r) => {
    checks.push(Date.now());
    if (checks.length === 1) return; // (never answered)
    r.fulfill({ json: { status: "not_yet", what_is_off: "", confidence: 0.8, model: "claude-haiku-5-5" } });
  });
  await page.goto(`${BASE}/?code=test&checkms=1500&debug=1&speak=0`);
  await page.click("#btn-start");
  await page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
  await page.waitForTimeout(1200);
  await page.evaluate(() => window.__showme.client.sendText("How do I connect this to the TV?"));
  await page.waitForFunction(() => window.__showme.marks.marks.some((m) => m.kind === "arrow"), null, { timeout: 10000 });
  await page.waitForFunction(() => (window.__showme.client.checkErrors || 0) >= 1, null, { timeout: 20000 });
  const err = await page.evaluate(() => window.__showme.client.checkError);
  await page.waitForTimeout(3500);
  console.log(`     checks at ${checks.map((t) => t - checks[0]).join(", ")} ms; the first gave up: ${err.message}`);
  check(/too long/.test(err.message), `the hung check didn't time out: ${JSON.stringify(err)}`);
  check(checks.length >= 2 && checks[1] - checks[0] >= 11000 && checks[1] - checks[0] < 17000, `the next check didn't go after the hung one gave up: ${checks.map((t) => t - checks[0])}`);
  await context.close();
});

await test("outlines: a loop goes round the thing's own shape (the segmenter's outline), and not when it isn't believable", async () => {
  const { context, page } = await phone();
  // a stand-in segmenter: a lopsided diamond round the point it's asked about (no oval looks like that)
  await context.addInitScript(() => {
    window.__showmeFakeOutline = (u, v) => [[u, v - 0.03], [u + 0.1, v], [u + 0.01, v + 0.025], [u - 0.03, v + 0.01]];
  });
  await page.goto(`${BASE}/?mock=live&speak=0&outline=fake&script=/__test/live-outline.json`);
  await page.click("#btn-start");
  await page.waitForFunction(() => window.__showme.marks.marks.some((m) => m.kind === "circle" && m.drawn), null, { timeout: 8000 });
  const r = await page.evaluate(() => {
    const m = window.__showme.marks.marks.find((x) => x.kind === "circle");
    const pts = m.shape.strokes[0];
    // the loop's farthest reach from its centre in each direction: a diamond reaches further right than up
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    return { outlined: m.g.dataset.outline, shape: !!m.shape.outline, right: Math.max(...xs), up: -Math.min(...ys), stats: window.__showme.outliner.stats, last: window.__showme.S.lastOutline };
  });
  await shot(page, "outline-1");
  check(r.outlined === "1" && r.shape, `the loop wasn't drawn round the outline: ${JSON.stringify(r)}`);
  check(r.right > r.up * 1.25, `the loop isn't the outline's shape (reaches ${r.right} right, ${r.up} up)`);
  await context.close();
});

// ---------------------------------------------------------------- hands-free (its own browser: a fake mic that talks)

/** A WAV for Chrome's fake mic: quiet, then a voice-like sound (a 140 Hz voice with its harmonics, in syllables) for
 *  1.6 s, quiet, a click, quiet; looped by Chrome */
async function talkingWav(file) {
  const rate = 16000, secs = 9, n = rate * secs;
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    let v = (Math.random() - 0.5) * 0.004; // (a quiet room)
    if (t > 1.5 && t < 3.1) {
      const syll = Math.max(0, Math.sin(Math.PI * 4.5 * (t - 1.5))) ** 0.6; // (about four syllables a second)
      let voice = 0;
      for (let h = 1; h <= 12; h++) voice += Math.sin(2 * Math.PI * 140 * h * t + h) * (h === 3 || h === 4 ? 0.9 : 1 / h);
      v += voice * 0.09 * (0.25 + 0.75 * syll);
    }
    if (t > 6 && t < 6.03) v += (Math.random() - 0.5) * 0.9; // (a click: not talking)
    pcm[i] = Math.max(-32767, Math.min(32767, Math.round(v * 32767)));
  }
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + n * 2, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(n * 2, 40);
  await writeFile(file, Buffer.concat([head, Buffer.from(pcm.buffer)]));
}

await test("hands-free: the phone propped up, you just talk: it hears you start and stop, keeps what came before it noticed, and a click isn't talking", async () => {
  const wav = `${out}talking.wav`;
  await talkingWav(wav);
  const b = await chromium.launch({
    headless: !process.argv.includes("--headed"),
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${videoFile}`, `--use-file-for-fake-audio-capture=${wav}`, "--autoplay-policy=no-user-gesture-required"],
  });
  const context = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ["camera", "microphone"] });
  await context.addInitScript(vision, truth);
  await context.addInitScript(() => {
    localStorage.setItem("showme:intro", "seen");
    localStorage.setItem("showme:settings", JSON.stringify({ talk: "free" }));
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("     page error:", e.message));
  await page.goto(`${BASE}/?mock=live&speak=0&script=/__test/live-hdmi.json`);
  await page.click("#btn-start");
  await page.waitForFunction(() => window.__showme.talk.armed, null, { timeout: 6000 });
  // (waiting for you: between the times the fake mic's voice plays)
  await page.waitForFunction(() => document.getElementById("btn-talk").dataset.state === "armed", null, { timeout: 12000 });
  const armed = await page.evaluate(() => ({ state: document.getElementById("btn-talk").dataset.state, status: document.getElementById("status-text").textContent }));
  await shot(page, "handsfree-1-armed");
  // (the WAV loops every 9 s: its voice from 1.5 to 3.1 s, its click at 6 s)
  await page.waitForFunction(() => (window.__showme.client.talks || []).filter((t) => t.end != null).length >= 2, null, { timeout: 22000 });
  const r = await page.evaluate(() => ({ talks: window.__showme.client.talks.map((t) => ({ ms: Math.round((t.end ?? performance.now()) - t.start), chunks: t.chunks, cancelled: !!t.cancelled })), still: window.__showme.talk.armed, turns: window.__showme.S.freeTurns }));
  console.log(`     hands-free: ${JSON.stringify(r.talks)}`);
  check(armed.state === "armed" && /Just talk/.test(armed.status), `not listening for you hands-free: ${JSON.stringify(armed)}`);
  const said = r.talks.filter((t) => !t.cancelled);
  check(said.length >= 2, `didn't hear the voice each time it played: ${JSON.stringify(r.talks)}`);
  // each turn: about the voice's 1.6 s plus the second of quiet that ends it; with the half second before it noticed
  for (const t of said) check(t.ms > 1600 && t.ms < 3600 && t.chunks * 40 > 1800, `a turn's length or audio is off: ${JSON.stringify(t)}`);
  check(r.talks.length === said.length, `the click counted as talking: ${JSON.stringify(r.talks)}`);
  check(r.still, "it stopped listening for you after a turn");
  // the button pauses it
  await page.click("#btn-talk");
  await page.waitForFunction(() => !window.__showme.talk.armed, null, { timeout: 3000 });
  const paused = await page.evaluate(() => ({ state: document.getElementById("btn-talk").dataset.state, mic: !!window.__showme.talk.stream }));
  check(!paused.mic, `the mic stayed open when paused: ${JSON.stringify(paused)}`);
  await b.close();
});

await test("doodles: the model doodles on things in colour (they stick); you draw with your finger and it answers; you tap a drawing to ask about it", async () => {
  const { context, page } = await phone();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${BASE}/?mock=live&speak=0&script=mock/doodle-script.json`);
  await page.click("#btn-start");
  // the model's doodles and its note, drawn by the pen
  await page.waitForFunction(() => {
    const ms = window.__showme.marks.marks;
    return ms.some((m) => m.kind === "sketch" && m.drawn) && ms.some((m) => m.kind === "note" && m.drawn);
  }, null, { timeout: 12000 });
  const drawn = await page.evaluate(() => {
    const m = window.__showme.marks.marks.find((x) => x.kind === "sketch" && !x.spec.finger);
    const colours = m.bodyPaths.map((p) => p.ink.parentNode.style.getPropertyValue("--c"));
    return { kinds: m.spec.shapes.map((s) => s.name || s.kind), strokes: m.bodyPaths.filter((p) => p.ink.getAttribute("d")).length, colours: [...new Set(colours)] };
  });
  check(drawn.kinds.join() === "crown,sparkles,heart,route", `doodles: ${JSON.stringify(drawn.kinds)}`);
  // and its own freehand drawing (a plug), an ellipse, and a plain label (words on the spot, no arrow)
  await page.waitForFunction(() => window.__showme.marks.marks.filter((m) => m.kind === "sketch" && m.drawn && !m.spec.finger).length >= 2 && window.__showme.marks.marks.some((m) => m.kind === "note" && m.spec.plain && m.drawn), null, { timeout: 8000 });
  const own = await page.evaluate(() => {
    const m = window.__showme.marks.marks.find((x) => x.kind === "sketch" && x.spec.shapes?.[0]?.kind === "drawing");
    const label = window.__showme.marks.marks.find((x) => x.kind === "note" && x.spec.plain);
    const d = label.pill.getBoundingClientRect(), o = document.getElementById("overlay").getBoundingClientRect();
    return {
      kinds: m.spec.shapes.map((s) => s.kind), strokes: m.bodyPaths.filter((p) => p.ink.getAttribute("d")).length,
      label: { text: label.pill.textContent, arrow: label.bodyPaths.length, off: Math.hypot(d.left + d.width / 2 - o.left - label.shown[0], d.top + d.height / 2 - o.top - label.shown[1]) },
    };
  });
  check(own.kinds.join() === "drawing,ellipse" && own.strokes >= 5, `the freehand drawing: ${JSON.stringify(own)}`);
  check(own.label.text.includes("Input") && own.label.arrow === 0 && own.label.off < 30, `the plain label: ${JSON.stringify(own.label)}`);
  check(drawn.strokes >= 20, `the doodles weren't all inked: ${drawn.strokes} strokes`);
  check(["#b28dff", "#ff6fb5", "#4db8ff", "#ffd23f"].every((c) => drawn.colours.includes(c)), `the doodles' colours: ${JSON.stringify(drawn.colours)}`);
  // they stick to the port as the camera moves (their offset from it holds)
  const offsets = async (pick, n = 8) => {
    const out = [];
    for (let i = 0; i < n; i++) {
      out.push(await page.evaluate((pickSrc) => {
        const s = window.__measure();
        const m = window.__showme.marks.marks.find(new Function(`return ${pickSrc}`)());
        return s && m?.shown && !s.covered ? [(m.shown[0] - s.hdmi[0]) / s.W, (m.shown[1] - s.hdmi[1]) / s.W] : null;
      }, pick));
      await page.waitForTimeout(200);
    }
    const ok = out.filter(Boolean);
    return Math.max(...ok.map((o) => Math.hypot(o[0] - ok[0][0], o[1] - ok[0][1])));
  };
  const doodleDrift = await offsets("(x) => x.kind === 'sketch' && !x.spec.finger");
  check(doodleDrift < 0.06, `the doodles didn't stay on the port: their offset moved ${(doodleDrift * 100).toFixed(1)}% of the screen's width`);
  await shot(page, "doodles");

  // you draw a loop round the port with your finger: your ink, in your colour, stuck to it; the model sees it and answers
  // (round the port as it is on the screen at each moment, as you would while the phone moves)
  const R = 34;
  let at = await page.evaluate(() => window.__measure().hdmi);
  await page.mouse.move(at[0] + R, at[1]);
  await page.mouse.down();
  const trail = [];
  for (let i = 1; i <= 26; i++) {
    at = await page.evaluate(() => window.__measure().hdmi);
    const a = (i / 24) * Math.PI * 2;
    const [fx, fy] = [at[0] + Math.cos(a) * R, at[1] + Math.sin(a) * R];
    await page.mouse.move(fx, fy);
    // (the buddy comes over and trails your finger)
    if (i > 12) trail.push(await page.evaluate(([x, y]) => ({ following: window.__showme.buddy.following, gap: Math.hypot(window.__showme.buddy.at[0] - x, window.__showme.buddy.at[1] - y) }), [fx, fy]));
  }
  await page.mouse.up();
  check(trail.some((t) => t.following === "chase") && Math.min(...trail.map((t) => t.gap)) < 60, `the buddy didn't trail your finger: ${JSON.stringify(trail.slice(-3))}`);
  // your loop goes round the port (its middle on it), and stays round it
  const round = () => page.evaluate(() => {
    const m = window.__showme.marks.marks.find((x) => x.spec.finger);
    const s = window.__measure();
    if (!m?.shown || !s || s.covered) return null;
    const k = (m.scale || 1) / (m.sketchScale || 1);
    const pts = m.shape.strokes[0];
    const xs = pts.map((p) => m.shown[0] + p[0] * k), ys = pts.map((p) => m.shown[1] + p[1] * k);
    return Math.hypot((Math.min(...xs) + Math.max(...xs)) / 2 - s.hdmi[0], (Math.min(...ys) + Math.max(...ys)) / 2 - s.hdmi[1]) / s.W;
  });
  const offs = [];
  for (let i = 0; i < 8; i++) {
    offs.push(await round());
    await page.waitForTimeout(150);
  }
  const worst = Math.max(...offs.filter((o) => o != null));
  check(worst < 0.05, `your loop isn't round the port: its middle is ${(worst * 100).toFixed(1)}% of the screen's width off it (${offs.map((o) => o?.toFixed(3)).join(", ")})`);
  const ink = await page.evaluate(() => {
    const m = window.__showme.marks.marks.find((x) => x.spec.finger);
    return m ? { colour: m.bodyPaths[0].ink.parentNode.style.getPropertyValue("--c"), points: m.spec.shapes[0].points.length, anchored: !!m.anchor, drawn: m.drawn } : null;
  });
  check(ink && ink.colour === "#4df0ff" && ink.points > 10 && ink.anchored && ink.drawn, `your ink: ${JSON.stringify(ink)}`);
  await page.waitForFunction(() => window.__showme.client.texts.some((t) => t.startsWith("[phone] drew")), null, { timeout: 5000 });
  const told = await page.evaluate(() => {
    const t = window.__showme.client.texts.find((x) => x.startsWith("[phone] drew"));
    // (the frame that went just before it, with your ink on it)
    const c = window.__showme.grabber.canvas, d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let cyan = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] < 140 && d[i + 1] > 190 && d[i + 2] > 190) cyan++;
    return { t, cyan };
  });
  check(/a loop round something/.test(told.t), `the model wasn't told what you drew: ${told.t}`);
  check(told.cyan > 200, `your ink wasn't on the frame the model saw: ${told.cyan} cyan pixels`);
  await page.waitForFunction(() => /that's the HDMI port/i.test(document.getElementById("cap-model").textContent), null, { timeout: 5000 });
  const inkDrift = await offsets("(x) => !!x.spec.finger", 6);
  check(inkDrift < 0.05, `your ink didn't stay on the port: its offset moved ${(inkDrift * 100).toFixed(1)}%`);
  await shot(page, "doodles-finger");

  // you tap the crown: it lights up and the model says what it is
  const crown = await page.evaluate(() => {
    const m = window.__showme.marks.marks.find((x) => x.kind === "sketch" && x.spec.shapes?.[0]?.name === "crown");
    const k = (m.scale || 1) / (m.sketchScale || 1);
    // (the crown's own strokes: the first few)
    const pts = m.shape.strokes.slice(0, 2).flat();
    const xs = pts.map((p) => m.shown[0] + p[0] * k), ys = pts.map((p) => m.shown[1] + p[1] * k);
    return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
  });
  await page.mouse.click(crown[0], crown[1]);
  const lit = await page.evaluate(() => window.__showme.marks.marks.some((m) => m.g.classList.contains("tapped")));
  await page.waitForFunction(() => window.__showme.client.texts.some((t) => t.startsWith("[phone] tapped")), null, { timeout: 3000 });
  const tapped = await page.evaluate(() => window.__showme.client.texts.find((t) => t.startsWith("[phone] tapped")));
  check(lit, "the tapped drawing didn't light up");
  check(/your crown \(a doodle\)/.test(tapped), `the model wasn't told what was tapped: ${tapped}`);
  await page.waitForFunction(() => /a crown for the HDMI port/i.test(document.getElementById("cap-model").textContent), null, { timeout: 5000 });
  check(!errors.length, `page errors: ${errors.join("; ")}`);
  await context.close();
});

await test("artist: a drawing asked for is drawn by the artist, stroke by stroke and coloured in, the buddy sketching; it stays on the wall, all of it in view; tapped, it's named; clips have it", async () => {
  const { context, page } = await phone();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // (the canned drawing, written a little quicker than a model in fast mode would: the pen has to keep up)
  await page.goto(`${BASE}/?mock=live&speak=0&script=/__test/live-art.json&artrate=2500`);
  await page.click("#btn-start");
  await page.waitForSelector("#overlay .mark.art", { timeout: 8000 });
  const samples = [];
  for (let i = 0; i < 220; i++) {
    samples.push(await page.evaluate(() => {
      const L = window.__showme.marks, b = window.__showme.buddy;
      const m = L.marks.find((x) => x.art);
      if (!m) return null;
      return {
        t: performance.now(), strokes: m.art.shape.strokes.length, live: m.art.live, drawn: !!m.drawn,
        inked: m.bodyPaths.filter((p) => p?.ink.getAttribute("d")).length,
        filled: m.art.shape.fills.filter((f) => +f.node?.getAttribute("opacity") > 0).length,
        pen: L.pen ? { waiting: !!L.pen.waiting, coming: !!L.pen.coming, mine: L.pen.mark === m } : null,
        gap: L.pen && !L.pen.coming && b.at ? Math.hypot(b.at[0] - L.pen.at[0], b.at[1] - L.pen.at[1]) : null,
        bubble: b.bubble?.text || "", mode: b.mode, shown: m.shown.slice(), anchor: !!m.anchor,
        box: { ...m.art.box }, at: m.art.at.slice(), W: innerWidth, H: innerHeight,
      };
    }));
    if (samples[samples.length - 1]?.drawn) break;
    await page.waitForTimeout(80);
  }
  const ok = samples.filter(Boolean);
  check(ok.length > 10 && ok[ok.length - 1].drawn, `the drawing wasn't finished: ${JSON.stringify(ok[ok.length - 1])}`);
  check(ok.some((x) => x.bubble === "Sketching…"), "the buddy didn't say it was sketching");
  // drawn as it came, a stroke at a time, by the pen, and coloured in as it went
  const inked = ok.map((x) => x.inked);
  check(inked.some((n) => n > 5 && n < inked[inked.length - 1] / 2), `it wasn't drawn in stroke by stroke: ${inked.filter((_, i) => i % 6 === 0).join(",")}`);
  const filled = ok.map((x) => x.filled);
  check(filled.some((n) => n > 2 && n < filled[filled.length - 1]), `it wasn't coloured in as it went: ${filled.filter((_, i) => i % 6 === 0).join(",")}`);
  const drawing = ok.filter((x) => x.pen?.mine && !x.pen.coming && x.gap != null);
  check(drawing.length > 5 && drawing.every((x) => x.gap < 3), `the buddy isn't on the pen while it draws: ${JSON.stringify(drawing.slice(0, 4))}`);
  // the pen kept up: it was done soon after the artist was (the stream took ~3.5 s; the pen, at most a few more)
  const streamEnd = ok.find((x) => !x.live), last = ok[ok.length - 1];
  check(streamEnd && last.t - streamEnd.t < 9000, `the pen fell behind: done ${((last.t - (streamEnd?.t || 0)) / 1000).toFixed(1)} s after the artist`);
  // all of it in view as it began; and it's stuck to the scene (it moves with it)
  const first = ok[0];
  const [x0, y0, x1, y1] = [first.at[0] + first.box.x, first.at[1] + first.box.y, first.at[0] + first.box.x + first.box.w, first.at[1] + first.box.y + first.box.h];
  check(first.anchor && x0 >= 0 && x1 <= first.W && y0 >= 0 && y1 <= first.H, `the drawing's box wasn't all in view: ${JSON.stringify({ x0, y0, x1, y1, W: first.W, H: first.H })}`);
  const moved = Math.max(...ok.map((x) => Math.hypot(x.shown[0] - first.shown[0], x.shown[1] - first.shown[1])));
  check(moved > 4, `the drawing didn't move with the scene: ${moved.toFixed(1)} px`);
  await page.waitForTimeout(300);
  const end = await page.evaluate(() => {
    const m = window.__showme.marks.marks.find((x) => x.art);
    return { done: m.g.classList.contains("art-done"), bubble: window.__showme.buddy.bubble?.text || "", hop: window.__showme.buddy.reactions?.hop || 0, last: window.__showme.S.artLast, strokes: m.art.shape.strokes.length, fills: m.art.shape.fills.length };
  });
  check(end.done && end.bubble === "Done" && end.hop >= 1 && end.last?.n >= 50 && end.strokes > 60 && end.fills > 25, `the finish: ${JSON.stringify(end)}`);
  await shot(page, "artist-done");
  // it comes alive: the parts the artist marked move (the wings and the tail sway, the fire flickers, the embers bob)
  const pose = () => page.evaluate(() => window.__showme.marks.marks.find((x) => x.art).art.wraps.map((w) => w.node.getAttribute("transform") || ""));
  const p1 = await pose();
  await page.waitForTimeout(450);
  const p2 = await pose();
  check(p1.length >= 4 && p1.every((t, i) => t && t !== p2[i]), `the drawing didn't come alive: ${JSON.stringify({ p1, p2 })}`);
  // a clip draws it too: its fills and strokes, in its own colours (lib/markshape.js drawShape)
  const clip = await page.evaluate(async () => {
    const { drawShape } = await import("/lib/markshape.js");
    const m = window.__showme.marks.marks.find((x) => x.art);
    const c = document.createElement("canvas");
    c.width = 500;
    c.height = 400;
    const ctx = c.getContext("2d");
    // (as it is a moment after it's done, its parts moving)
    drawShape(ctx, m.shape, 250, 200, { t: m.total + 1500 });
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let red = 0, gold = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] > 200 && d[i + 1] < 100 && d[i + 2] > 60 && d[i + 2] < 130) red++;
      if (d[i] > 230 && d[i + 1] > 170 && d[i + 2] < 110) gold++;
    }
    return { red, gold };
  });
  check(clip.red > 2000 && clip.gold > 200, `a clip doesn't draw the drawing: ${JSON.stringify(clip)}`);
  // tapped, it's named for the model
  const at = await page.evaluate(() => {
    const m = window.__showme.marks.marks.find((x) => x.art);
    return [m.shown[0], m.shown[1]];
  });
  await page.mouse.click(at[0], at[1]);
  await page.waitForFunction(() => window.__showme.client.texts.some((t) => t.startsWith("[phone] tapped")), null, { timeout: 3000 });
  const tapped = await page.evaluate(() => window.__showme.client.texts.find((t) => t.startsWith("[phone] tapped")));
  check(/your drawing of a red dragon/.test(tapped), `the model wasn't told what was tapped: ${tapped}`);
  check(!errors.length, `page errors: ${errors.join("; ")}`);
  await context.close();

  // through the server: Claude's turn asks for a drawing; the phone streams /api/draw (the Worker's route, the
  // stand-in artist writing the dragon element by element) and draws it as it comes, the cost counted
  const v = await phone();
  await v.page.route("**/api/session", (r) => r.fulfill({ json: { ok: true, live: false, claude: true, elevenlabs: false, artist: "claude", providers: ["claude"], sessionMs: 300000, voices: [], elevenVoices: [], jobs: { plan: { model: "claude-sonnet-5-5", effort: "low" } } } }));
  await v.page.route("**/api/check", (r) => r.fulfill({ json: { status: "not_yet", what_is_off: "", confidence: 0.5 } }));
  await v.page.route("**/api/turn", (r) => r.fulfill({ body: ndjsonTurn({ say: "A dragon, coming up.", actions: [{ name: "draw", args: { step: 0, shapes: [{ kind: "drawing", subject: "a red dragon breathing fire", points: [[220, 80], [620, 920]] }] } }] }), headers: { "content-type": "application/x-ndjson" } }));
  const drawBodies = [];
  v.page.on("request", (q) => q.url().endsWith("/api/draw") && drawBodies.push(JSON.parse(q.postData())));
  await v.page.goto(`${BASE}/?code=test&debug=1`);
  await v.page.click("#btn-start");
  await v.page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
  await v.page.waitForTimeout(1200);
  await v.page.evaluate(() => window.__showme.client.sendText("Draw a dragon on the wall"));
  await v.page.waitForFunction(() => window.__showme.marks.marks.some((m) => m.art && m.drawn), null, { timeout: 40000 });
  const served = await v.page.evaluate(() => ({ last: window.__showme.S.artLast, strokes: window.__showme.marks.marks.find((m) => m.art).art.shape.strokes.length, cost: window.__showme.meter.calls["claude-opus-5-5"] || null, debug: document.getElementById("debug").textContent }));
  const db = drawBodies[0];
  check(db && db.subject === "a red dragon breathing fire" && db.w > 0 && db.h > 0 && db.px > 100 && typeof db.image === "string" && db.image.length > 1000, `what the phone asked the artist: ${JSON.stringify(db && { ...db, image: db.image?.length })}`);
  check(served.last?.n >= 50 && served.last.model === "claude-opus-5-5" && served.last.speed === "fast" && served.strokes > 60, `the served drawing: ${JSON.stringify(served.last)}`);
  check(served.cost?.calls === 1 && served.cost.output === 3000, `its cost wasn't counted: ${JSON.stringify(served.cost)}`);
  check(/draw \(claude-opus-5-5, fast\): 1st shape \d+ ms, \d+ shapes in \d+ ms/.test(served.debug), `the debug overlay doesn't show the drawing: ${served.debug.split("\n").filter((l) => /draw/.test(l)).join(" | ")}`);
  await v.context.close();

  // the artist gone wrong: the buddy says so and the empty drawing goes; the artist's drawing cleared while it's
  // drawing stops coming
  const f = await phone();
  await f.page.route("**/mock/art/*.svg", (r) => r.fulfill({ status: 500, body: "no" }));
  await f.page.goto(`${BASE}/?mock=live&speak=0&script=/__test/live-art.json`);
  await f.page.click("#btn-start");
  await f.page.waitForFunction(() => window.__showme.S.artLast?.error, null, { timeout: 8000 });
  await f.page.waitForTimeout(400);
  const failed = await f.page.evaluate(() => ({ marks: window.__showme.marks.marks.filter((m) => m.art).length, bubble: window.__showme.buddy.bubble?.text || "", busy: window.__showme.S.artBusy }));
  check(failed.marks === 0 && failed.bubble === "My pen slipped!" && failed.busy === 0, `a failed drawing: ${JSON.stringify(failed)}`);
  await f.context.close();
  const c = await phone();
  await c.page.goto(`${BASE}/?mock=live&speak=0&script=/__test/live-art.json&artrate=600`);
  await c.page.click("#btn-start");
  await c.page.waitForFunction(() => window.__showme.marks.marks.find((m) => m.art)?.art.shape.strokes.length > 3, null, { timeout: 10000 });
  const cut = await c.page.evaluate(async () => {
    const L = window.__showme.marks;
    L.clear();
    await new Promise((r) => setTimeout(r, 1500));
    return { marks: L.marks.length, busy: window.__showme.S.artBusy, penFree: Number.isFinite(L.penFree) };
  });
  check(cut.marks === 0 && cut.busy === 0 && cut.penFree, `a cleared drawing kept coming: ${JSON.stringify(cut)}`);
  await c.context.close();
});

await test("3D models: 'how does a jet engine work?' builds one in the scene part by part, numbered labels with lines to their parts; the fan spins and the air flows; each part lights up as it's named; a drag turns it (no ink), a tap says what a part does, a double tap pulls it apart; the eraser clears it", async () => {
  const { context, page } = await phone();
  await page.goto(`${BASE}/?mock=live&speak=0&script=mock/model-script.json&buildrate=16`);
  await page.click("#btn-start");
  await page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
  const model = () => page.evaluate(() => {
    const md = [...window.__showme.models.items.values()][0];
    return md ? { parts: md.parts.size, done: md.done, pen: !!window.__showme.models.pen, labels: md.labels.length, hl: md.hilite && performance.now() < md.hilite.until ? md.hilite.id : null, yaw: md.yaw, explode: md.explode, at: md.at && { cx: md.at.cx, cy: md.at.cy, S: md.at.S } } : null;
  });
  // being built: a part at a time, the buddy at each as it lands (watched all the way through the build: the model's
  // hidden for a moment whenever a quick move of the camera breaks the tracking)
  await page.waitForFunction(() => [...window.__showme.models.items.values()][0]?.parts.size >= 3, null, { timeout: 10000 });
  let early = await model();
  for (let i = 0; i < 300; i++) {
    const now = await model();
    if (now.done) break;
    if (now.pen) {
      early = now;
      break;
    }
    await page.waitForTimeout(40);
  }
  // (each part lit, recorded in the page as it happens: a slow look from here could miss one)
  await page.evaluate(() => {
    const M = window.__showme.models, lit = (window.__lit = []), hl = M.highlight.bind(M);
    M.highlight = (md, id, ms) => {
      if (lit[lit.length - 1] !== id) lit.push(id);
      return hl(md, id, ms);
    };
  });
  await page.waitForFunction(() => [...window.__showme.models.items.values()][0]?.done, null, { timeout: 15000 });
  await page.waitForTimeout(300);
  // made of real stuff: its brushed metal has its grain (in its colour and its shine), and a flame has none
  const stuff = await page.evaluate(() => {
    const md = [...window.__showme.models.items.values()][0], mat = (id) => md.parts.get(id)?.meshes[0]?.material;
    return { nacelle: !!mat("nacelle")?.map, shine: !!mat("nacelle")?.roughnessMap, spinner: mat("spinner")?.metalness, flame: !!mat("flame")?.map };
  });
  check(stuff.nacelle && stuff.shine && stuff.spinner >= 0.85 && !stuff.flame, `its parts aren't made of what they say: ${JSON.stringify(stuff)}`);
  const look = () => page.evaluate(() => {
    const md = [...window.__showme.models.items.values()][0];
    // (it's really drawn in its square: some of the canvas there isn't see-through)
    const c = document.getElementById("models"), k = c.width / c.clientWidth;
    const t = document.createElement("canvas");
    t.width = t.height = Math.max(1, Math.round(md.at.S * k));
    const g = t.getContext("2d");
    g.drawImage(c, md.at.x0 * k, md.at.y0 * k, t.width, t.height, 0, 0, t.width, t.height);
    const px = g.getImageData(0, 0, t.width, t.height).data;
    let drawn = 0;
    for (let i = 3; i < px.length; i += 4) if (px[i] > 40) drawn++;
    return {
      drawn: drawn / (px.length / 4),
      labels: [...document.querySelectorAll("#model-labels .m3-label")].map((el) => el.textContent),
      lines: [...document.querySelectorAll("#model-labels .m3-line")].filter((l) => Number.isFinite(+l.getAttribute("x2"))).length,
      spin: md.parts.get("lp").holder.quaternion.toArray(),
      dot: md.parts.get("bypass_flow").flow.dots[0].dot.position.toArray(),
      title: md.title,
      last: window.__showme.S.modelLast,
    };
  });
  const a = await look();
  await page.waitForTimeout(400);
  const b = await look();
  await shot(page, "model3d-1-built");
  console.log(`     ${a.last?.n} parts, the first after ${Math.round(a.last?.first)} ms; drawn over ${(a.drawn * 100).toFixed(0)}% of its square; labels ${a.labels.join(", ")}`);
  check(!early.done && early.pen, `it wasn't built a part at a time with the buddy at it: ${JSON.stringify(early)}`);
  check(a.title === "turbofan jet engine" && a.last?.n === 18, `not the whole model: ${JSON.stringify(a.last)}`);
  check(a.drawn > 0.06, `the model isn't drawn in its square (${a.drawn})`);
  check(a.labels.length === 6 && /1\s*Fan/.test(a.labels[0]) && a.lines === 6, `the labels: ${JSON.stringify(a.labels)} (${a.lines} lines)`);
  check(a.spin.join() !== b.spin.join(), "the fan doesn't spin");
  check(a.dot.join() !== b.dot.join(), "the air doesn't flow");
  // the walk through it: each part lights up as it's named (the [phone] built note's answer)
  await page.waitForFunction(() => window.__lit.length >= 4, null, { timeout: 14000 }).catch(() => {});
  const lit = await page.evaluate(() => [...window.__lit]);
  await shot(page, "model3d-2-named");
  console.log(`     lit as named: ${lit.join(" → ")}`);
  check(lit.slice(0, 3).join() === "fan,hpc,combustor", `the parts didn't light up as they were named: ${lit.join(", ")}`);
  // a drag turns it, and draws no ink
  const m0 = await model();
  await page.mouse.move(m0.at.cx, m0.at.cy);
  await page.mouse.down();
  await page.mouse.move(m0.at.cx + 90, m0.at.cy + 10, { steps: 8 });
  await page.mouse.up();
  const m1 = await model();
  const ink = await page.evaluate(() => window.__showme.marks.marks.filter((m) => m.spec.finger).length);
  check(Math.abs(m1.yaw - m0.yaw) > 25 && ink === 0, `a drag didn't turn it (yaw ${m0.yaw} → ${m1.yaw}), or drew (${ink})`);
  // a tap on a label: what its part does, said at once (once it's settled after the turn; the labels move with the
  // model: whichever was under the finger)
  await page.waitForTimeout(700);
  // (when the label's showing: on the panning video the model's sometimes partly off the screen, its labels hidden)
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.waitForFunction(() => {
      const md = [...window.__showme.models.items.values()][0];
      const l = md.labels.find((x) => x.it.spec.id === "fan");
      return l?.at && +l.el.style.opacity > 0.4;
    }, null, { timeout: 6000 });
    const fan = await page.evaluate(() => {
      const md = [...window.__showme.models.items.values()][0];
      const l = md.labels.find((x) => x.it.spec.id === "fan");
      return [l.at.x + l.w / 2, l.at.y + l.h / 2];
    });
    await page.mouse.click(fan[0], fan[1]);
    if (await page.waitForFunction(() => window.__showme.S.partTaps >= 1, null, { timeout: 1500 }).then(() => true, () => false)) break;
  }
  // (polled each frame: with software rendering a frame can take longer than half a second)
  await page.waitForFunction(() => window.__showme.S.partTaps >= 1, null, { timeout: 3000 });
  const tapped = await page.evaluate(() => {
    const md = [...window.__showme.models.items.values()][0];
    const p = md.parts.get(window.__showme.S.partTap.id).spec;
    return { id: p.id, said: `${p.label?.text || p.name}: ${p.about}`, cap: document.getElementById("cap-model").textContent, lit: md.hilite?.id };
  });
  console.log(`     tapped: ${tapped.id}; said "${tapped.cap.slice(0, 50)}…"`);
  check(tapped.cap.startsWith(tapped.said.slice(0, 40)) && tapped.lit === tapped.id, `a tapped part didn't say what it does: ${JSON.stringify(tapped)}`);
  // asked out loud to turn it round, spin it, take it apart and put it back (the model_view tool): it does each
  const asked = await page.evaluate(async () => {
    const M = window.__showme.models, md = [...M.items.values()][0];
    const wait = (f, ms = 20000) => new Promise((res) => { const t0 = performance.now(); const go = () => (f() || performance.now() - t0 > ms ? res(f()) : setTimeout(go, 50)); go(); });
    const y0 = md.yaw;
    M.view("turn");
    const turned = await wait(() => md.yawTo == null && Math.abs(md.yaw - (y0 + 150)) < 0.01);
    M.view("apart");
    const apart = await wait(() => md.explode > 0.9);
    M.view("together");
    const together = await wait(() => md.explode < 0.05);
    return { turned, apart, together, yaw: [y0, md.yaw], none: M.view("fly") };
  });
  check(asked.turned && asked.apart && asked.together && asked.none === null, `asked out loud, it wasn't turned, taken apart and put back: ${JSON.stringify(asked)}`);
  // a double tap: pulled apart, to see inside (where the model is now: it's moved with the panning video since)
  await page.waitForTimeout(400);
  const mNow = await model();
  await page.mouse.dblclick(mNow.at.cx, mNow.at.cy);
  await page.waitForFunction(() => [...window.__showme.models.items.values()][0].explode > 0.8, null, { timeout: 3000 });
  await shot(page, "model3d-3-apart");
  // the eraser clears it, labels and all
  await page.click("#btn-clear");
  await page.waitForFunction(() => window.__showme.models.items.size === 0 && !document.querySelector("#model-labels .m3-label"), null, { timeout: 3000 });
  await context.close();

  // through the server: Claude's turn asks for a model; the phone streams /api/build (the Worker's route, the stand-in
  // builder writing the jet engine part by part) and builds it as it comes, the cost counted; built, Claude's told
  // its numbered parts
  const v = await phone();
  await v.page.route("**/api/session", (r) => r.fulfill({ json: { ok: true, live: false, claude: true, elevenlabs: false, builder: "claude", providers: ["claude"], sessionMs: 300000, voices: [], elevenVoices: [], jobs: { plan: { model: "claude-sonnet-5-5", effort: "low" } } } }));
  const said = [];
  await v.page.route("**/api/turn", (r) => {
    const body = JSON.parse(r.request().postData());
    said.push(body.said);
    const reply = said.length === 1 ? { say: "Here's one, cut open.", actions: [{ name: "build_model", args: { step: 0, subject: "a turbofan jet engine", focus: "how air flows through it", at: [480, 500] } }] } : { say: "", actions: [] };
    r.fulfill({ body: ndjsonTurn(reply), headers: { "content-type": "application/x-ndjson" } });
  });
  const buildBodies = [];
  v.page.on("request", (q) => q.url().endsWith("/api/build") && buildBodies.push(JSON.parse(q.postData())));
  await v.page.goto(`${BASE}/?code=test&debug=1&speak=0`);
  await v.page.click("#btn-start");
  await v.page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
  await v.page.waitForTimeout(1200);
  await v.page.evaluate(() => window.__showme.client.sendText("How does a jet engine work?"));
  await v.page.waitForFunction(() => [...window.__showme.models.items.values()][0]?.done, null, { timeout: 30000 });
  await v.page.waitForFunction(() => window.__showme.client.history?.some((h) => /\[phone\] built/.test(h.text)) || false, null, { timeout: 8000 }).catch(() => {});
  const served = await v.page.evaluate(() => ({ last: window.__showme.S.modelLast, cost: window.__showme.meter.calls["claude-opus-5-5"] || null }));
  const bb = buildBodies[0];
  const built = said.find((t) => /^\[phone\] built/.test(t || ""));
  check(bb && bb.subject === "a turbofan jet engine" && bb.focus === "how air flows through it" && typeof bb.image === "string" && bb.image.length > 1000, `what the phone asked the builder: ${JSON.stringify(bb && { ...bb, image: bb.image?.length })}`);
  check(served.last?.n === 18 && served.last.model === "claude-opus-5-5" && served.last.speed === "fast", `the served model: ${JSON.stringify(served.last)}`);
  check(served.cost?.calls === 1 && served.cost.output === 2400, `its cost wasn't counted: ${JSON.stringify(served.cost)}`);
  check(built && /1\. Fan, 2\. Compressor, 3\. Combustor, 4\. Turbine, 5\. Exhaust, 6\. Bypass air/.test(built), `Claude wasn't told the parts to walk them through: ${built}`);
  await v.context.close();
});

await test("3D models: a tank fills its square without being cut off; its wheels each turn on their own axle, its tracks run round, its turret turns; the labels go above and below it, clear of it and each other, no line under another label", async () => {
  const { context, page } = await phone();
  await page.goto(`${BASE}/?mock=live&speak=0&script=mock/tank-script.json&buildrate=40`);
  await page.click("#btn-start");
  await page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
  await page.waitForFunction(() => [...window.__showme.models.items.values()][0]?.done, null, { timeout: 20000 });
  await page.waitForTimeout(600);
  const look = () => page.evaluate(() => {
    const M = window.__showme.models, md = [...M.items.values()][0];
    const wheels = md.parts.get("wheels_left").holder.children;
    const v = md.camera.position.clone();
    // (how much of its square it fills, and whether any of it's outside: every vertex as the camera sees it)
    let x0 = 1, x1 = -1, y0 = 1, y1 = -1;
    md.scene.updateMatrixWorld(true);
    md.scene.traverse((o) => {
      if (!o.isMesh || o.userData.skip) return;
      const pos = o.geometry.attributes.position;
      for (let i = 0; i < pos.count; i += 2) {
        v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld).project(md.camera);
        x0 = Math.min(x0, v.x), x1 = Math.max(x1, v.x), y0 = Math.min(y0, v.y), y1 = Math.max(y1, v.y);
      }
    });
    const box = M.outlineOf(md);
    const labels = md.labels.filter((l) => l.at).map((l) => ({ id: l.it.spec.id, x: l.at.x, y: l.at.y, w: l.w, h: l.h, side: l.at.side, ax: l.at.ax, ay: l.at.ay, px: l.px, py: l.py }));
    return {
      parts: md.parts.size, ndc: [x0, x1, y0, y1], box, labels,
      wheels: wheels.map((c) => c.quaternion.toArray().map((n) => +n.toFixed(4)).join()),
      wheelX: wheels.map((c) => c.getWorldPosition(v.clone()).x),
      pin: md.parts.get("track_pins_left").flow.dots[0].dot.position.toArray(),
      turret: md.parts.get("turret_ring").holder.quaternion.toArray(),
    };
  });
  const a = await look();
  await page.waitForTimeout(500);
  const b = await look();
  await shot(page, "model3d-4-tank");
  const [x0, x1, y0, y1] = a.ndc;
  console.log(`     ${a.parts} parts; fills ${((x1 - x0) * 50).toFixed(0)}% of its square across; labels ${a.labels.map((l) => `${l.id}:${l.side}`).join(", ")}`);
  check(a.parts === 36, `not the whole tank: ${a.parts}`);
  check(x0 > -1.01 && x1 < 1.01 && y0 > -1.01 && y1 < 1.01, `the tank's cut off at its square's edge: ${a.ndc.map((n) => n.toFixed(2))}`);
  // (room is kept for its gun's whole swing, so it fills less while the gun's turned away: but never as little as
  // when parts were measured mid-flight, a third to a half)
  check(x1 - x0 > 1.2, `the tank's small in its square: ${((x1 - x0) * 50).toFixed(0)}% across`);
  check(new Set(a.wheels).size === 1 && a.wheels[0] !== b.wheels[0] && a.wheels[0] !== "0,0,0,1", `the road wheels don't each turn: ${a.wheels[0]} → ${b.wheels[0]}`);
  check(a.wheelX.every((x, i) => i === 0 || x > a.wheelX[i - 1] + 0.1), `the road wheels aren't in a row along the tank: ${a.wheelX.map((x) => x.toFixed(2))}`);
  check(a.pin.join() !== b.pin.join(), "the track's links don't run round");
  check(a.turret.join() !== b.turret.join(), "the turret doesn't turn");
  check(a.labels.length === 7, `the labels: ${a.labels.map((l) => l.id).join(", ")}`);
  // the labels, frame after frame as it sways: never on the tank or on each other; a line under a label only now and
  // then (for a frame, while one moves somewhere clearer)
  let unders = 0;
  const frames = [a, b];
  for (let k = 0; k < 6; k++) {
    await page.waitForTimeout(150);
    frames.push(await look());
  }
  for (const f of frames) {
    let under = null;
    for (const l of f.labels) {
      check(l.side !== "in" && (l.y + l.h <= f.box.y0 + 1 || l.y >= f.box.y1 - 1 || l.x + l.w <= f.box.x0 + 1 || l.x >= f.box.x1 - 1), `the ${l.id} label is over the tank: ${JSON.stringify(l)}`);
      for (const o of f.labels) {
        if (o === l) continue;
        check(!(l.x < o.x + o.w && o.x < l.x + l.w && l.y < o.y + o.h && o.y < l.y + l.h), `the ${l.id} and ${o.id} labels overlap`);
        for (let k = 1; k < 30; k++) {
          const x = l.ax + ((l.px - l.ax) * k) / 30, y = l.ay + ((l.py - l.ay) * k) / 30;
          if (x > o.x + 1 && x < o.x + o.w - 1 && y > o.y + 1 && y < o.y + o.h - 1) under = `the ${l.id} label's line runs under the ${o.id} label`;
        }
      }
    }
    if (under) unders++;
  }
  console.log(`     a line under a label in ${unders} of ${frames.length} frames`);
  check(unders <= 2, `lines ran under labels in ${unders} of ${frames.length} frames`);
  await context.close();
});

await test("3D models: one cut open shows its inside to the camera whichever way it was turned (an air fryer the real builder wrote, its casing turned 135° by it): its inner parts' labels aren't hidden behind the casing", async () => {
  const { context, page } = await phone();
  await page.route("**/__test/fryer.json", (r) => r.fulfill({ contentType: "application/json", body: JSON.stringify({ name: "fryer", events: [{ at: 300, type: "tool", name: "build_model", seenAgo: 200, args: { step: 0, subject: "an air fryer, cut open", focus: "how hot air cooks the food", at: [470, 500] } }], replies: {} }) }));
  await page.goto(`${BASE}/?mock=live&speak=0&script=/__test/fryer.json&buildrate=40`);
  await page.click("#btn-start");
  await page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
  await page.waitForFunction(() => [...window.__showme.models.items.values()][0]?.done, null, { timeout: 20000 });
  await page.waitForTimeout(800);
  const seen = await page.evaluate(() => {
    const md = [...window.__showme.models.items.values()][0];
    return md.labels.map((l) => ({ id: l.it.spec.id, hidden: l.line.classList.contains("behind") }));
  });
  await shot(page, "model3d-5-cutaway");
  const hidden = seen.filter((l) => l.hidden).map((l) => l.id);
  console.log(`     ${seen.length} labels; hidden behind something: ${hidden.join(", ") || "none"}`);
  check(seen.length === 6 && hidden.length <= 1, `its inside isn't showing: ${hidden.length} of ${seen.length} labels hidden (${hidden.join(", ")})`);
  await context.close();
});

await test("3D models guide: a step got wrong twice is shown on a model of the thing (the part to act on glowing, the plug going in, the buddy pointing at it), then pointed at on the real one; not shown again", async () => {
  const { context, page } = await phone();
  await page.goto(`${BASE}/?mock=live&speak=0&scenario=stuck&buildrate=30`);
  await page.click("#btn-start");
  await page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
  // the first time it's said what's off; the second, it's a stuck note: show them how
  await page.waitForFunction(() => window.__showme.client.texts?.some((t) => /^\[phone\] stuck/.test(t)), null, { timeout: 20000 });
  const notes = await page.evaluate(() => window.__showme.client.texts.filter((t) => /^\[phone\] (wrong|stuck)/.test(t)).map((t) => t.slice(0, 20)));
  await page.waitForFunction(() => [...window.__showme.models.items.values()][0]?.done, null, { timeout: 20000 });
  // (from here, each mark put up or moved on the real thing: the step's arrow glides to its place again)
  await page.evaluate(() => {
    const M = window.__showme.marks, pointed = (window.__pointed = []);
    for (const k of ["add", "move"]) {
      const f = M[k].bind(M);
      M[k] = (...a) => {
        const spec = k === "add" ? a[0] : a[1];
        pointed.push(spec?.label || "");
        return f(...a);
      };
    }
  });
  await page.waitForTimeout(300);
  const look = () => page.evaluate(() => {
    const M = window.__showme.models, md = [...M.items.values()][0];
    const plug = [...md.parts.values()].find((it) => ["insert", "press", "turn"].includes(it.spec.move?.kind));
    const target = md.parts.get(md.targetId);
    const at = target && M.toScreen(md, M.labelPoint(md, target));
    return { show: md.how, target: md.targetId, glow: target?.meshes[0].material.emissive.getHexString(), plug: plug && plug.holder.position.toArray().concat(plug.holder.scale.x), lead: M.lead && { at: M.lead.target, d: at ? Math.hypot(M.lead.target[0] - at[0], M.lead.target[1] - at[1]) : 99 } };
  });
  const a = await look();
  // (the port's printed marking beside it: its letters on a see-through plane)
  const mark = await page.evaluate(() => {
    const it = [...window.__showme.models.items.values()][0].parts.get("hdmi_mark"), m = it?.meshes[0]?.material;
    return m ? { letters: !!m.map, blend: !!m.userData.blend, w: +it.meshes[0].geometry.parameters.width.toFixed(3) } : null;
  });
  check(mark?.letters && mark.blend && mark.w > 0.04, `the HDMI marking isn't drawn: ${JSON.stringify(mark)}`);
  // (the plug over a whole go: coming in, in its place, and going to come again)
  const plugs = new Set([a.plug?.join()]);
  for (let k = 0; k < 9; k++) {
    await page.waitForTimeout(300);
    plugs.add((await look()).plug?.join());
  }
  await shot(page, "model3d-6-shown-how");
  // the built note: say how, then point at the same part on the real one; and it does
  await page.waitForFunction(() => window.__pointed.includes("HDMI port"), null, { timeout: 8000 });
  const built = await page.evaluate(() => window.__showme.client.texts.find((t) => /^\[phone\] built/.test(t)) || "");
  console.log(`     notes: ${notes.join(" | ")}; built: shows "${a.show}", the ${a.target} glowing #${a.glow}; the buddy ${a.lead ? Math.round(a.lead.d) + " px from it" : "elsewhere"}`);
  check(notes.length === 2 && /wrong/.test(notes[0]) && /stuck/.test(notes[1]), `not "wrong" then "stuck": ${notes.join(", ")}`);
  check(a.show && a.target === "hdmi", `not a model showing how: ${JSON.stringify(a)}`);
  check(a.glow && a.glow !== "000000" && a.glow !== "111111", `the part to act on isn't lit: #${a.glow}`);
  check(a.plug && plugs.size >= 3, `the plug isn't shown going in: ${[...plugs].join(" / ")}`);
  check(a.lead && a.lead.d < 6, `the buddy isn't at the part to act on: ${JSON.stringify(a.lead)}`);
  check(/showing how to push the HDMI plug/.test(built) && /point_at for the HDMI port on their real one/.test(built), `the built note: ${built.slice(0, 200)}`);
  check(await page.evaluate(() => window.__showme.S.shownFor === 1), "it'd show the same step again");
  await context.close();
});

await test("X-ray: 'x-ray this remote' darkens the real remote within its outline, a beam scans across it and its insides show as it passes, glowing, lined up on it; labelled, walked through; the eraser takes it all away", async () => {
  // (its own browser, on a still camera: frame 40 of the video, the remote whole in view, so where it is is known)
  const still = `${root}test/videos/still40.y4m`;
  if (!existsSync(still)) {
    const src = await readFile(videoFile);
    const head = src.indexOf(10) + 1, size = 360 * 640 * 1.5, frame = src.subarray(head + 40 * (6 + size) + 6, head + 40 * (6 + size) + 6 + size);
    const parts = [src.subarray(0, head)];
    for (let k = 0; k < 20; k++) parts.push(Buffer.from("FRAME\n"), frame);
    await writeFile(still, Buffer.concat(parts));
  }
  const b = await chromium.launch({ headless: !process.argv.includes("--headed"), args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${still}`] });
  const context = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ["camera", "microphone"] });
  await context.addInitScript(() => localStorage.setItem("showme:intro", "seen"));
  // (a stand-in hand tracker: a hand with its index finger out, its fingertip at window.__tip, normalised in the frame)
  await context.addInitScript(() => {
    window.__tip = null;
    window.__showmeFakeHands = () => {
      const tip = window.__tip;
      if (!tip) return [];
      const P = [[0, 0]], L = [0.15, 0.14, 0.15, 0.14, 0.12];
      [[-0.2, -0.2], [-0.13, -0.52], [0, -0.55], [0.13, -0.52], [0.24, -0.46]].forEach(([kx, ky], f) => {
        P.push([kx, ky]);
        if (f === 1) for (let j = 1; j <= 3; j++) P.push([kx, ky - L[f] * j]);
        else P.push([kx, ky - L[f] * 0.6], [kx, ky + L[f] * 0.1], [kx, ky + L[f] * 0.7]);
      });
      const lm = P.map(([x, y]) => [x * 0.17, y * 0.3]);
      return [{ lm: lm.map(([x, y]) => [x + tip[0] - lm[8][0], y + tip[1] - lm[8][1]]), handed: "Right", score: 0.95 }];
    };
  });
  const page = await context.newPage();
  await page.goto(`${BASE}/?mock=live&speak=0&hands=fake&script=mock/xray-script.json&buildrate=12`);
  await page.click("#btn-start");
  await page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
  // mid-scan: the remote darkened within its outline, some of its insides shown, not all
  await page.waitForFunction(() => {
    const md = [...window.__showme.models.items.values()][0];
    return md && [...md.parts.values()].some((it) => it.revealed && it.meshes.length);
  }, null, { timeout: 15000 });
  const mid = await page.evaluate(() => {
    const md = [...window.__showme.models.items.values()][0];
    const c = document.getElementById("xray"), r = md.at.xray.rect, k = c.width / c.clientWidth;
    const px = c.getContext("2d").getImageData(Math.round(((r.x0 + r.x1) / 2) * k), Math.round(((r.y0 + r.y1) / 2) * k), 1, 1).data;
    return { revealed: [...md.parts.values()].filter((it) => it.revealed && it.meshes.length).length, parts: md.parts.size, beam: !!md.beam, tint: px[3], clip: !!document.getElementById("models").style.clipPath };
  });
  await shot(page, "xray-1-scan");
  await page.waitForFunction(() => [...window.__showme.models.items.values()][0]?.done, null, { timeout: 25000 });
  await page.waitForTimeout(500);
  const done = await page.evaluate(() => {
    const M = window.__showme.models, md = [...M.items.values()][0];
    const v = md.camera.position.clone();
    let x0 = 1, x1 = -1, y0 = 1, y1 = -1;
    for (const p of md.casingHull) {
      v.copy(p).project(md.camera);
      x0 = Math.min(x0, v.x), x1 = Math.max(x1, v.x), y0 = Math.min(y0, v.y), y1 = Math.max(y1, v.y);
    }
    const at = md.at, r = at.xray.rect;
    return { parts: md.parts.size, revealed: [...md.parts.values()].filter((it) => it.revealed).length, labels: md.labels.filter((l) => +l.el.style.opacity > 0.4).length, rect: [r.x0, r.x1, r.y0, r.y1], casing: [at.x0 + ((x0 + 1) / 2) * at.S, at.x0 + ((x1 + 1) / 2) * at.S, at.y0 + ((1 - y1) / 2) * at.S, at.y0 + ((1 - y0) / 2) * at.S], sway: md.yaw === md.view.yaw };
  });
  // the walk through: each part lit as it's named
  await page.waitForFunction(() => window.__showme.client.texts?.some((t) => /^\[phone\] built: your X-ray/.test(t)), null, { timeout: 8000 });
  const lit = [];
  for (let i = 0; i < 40 && lit.length < 3; i++) {
    const hl = await page.evaluate(() => { const md = [...window.__showme.models.items.values()][0]; return md.hilite && performance.now() < md.hilite.until ? md.hilite.id : null; });
    if (hl && lit[lit.length - 1] !== hl) lit.push(hl);
    await page.waitForTimeout(200);
  }
  await shot(page, "xray-2-insides");
  // your fingertip on the real remote's power button: it lights up in the X-ray, the signal surges through to the LED,
  // and held there, it's said what it is; your finger's painted back in front of the insides
  await page.waitForFunction(() => !window.__showme.client.texts?.length || performance.now() > 0, null, { timeout: 1000 });
  const tip = await page.evaluate(async () => {
    const { toImage } = await import("/lib/cover.js");
    const M = window.__showme.models, md = [...M.items.values()][0], mesh = md.parts.get("pwr").meshes[0];
    const v = mesh.geometry.boundingBox.getCenter(mesh.position.clone()).applyMatrix4(mesh.matrixWorld);
    const [x, y] = M.toScreen(md, v);
    return { x, y, uv: toImage(window.__showme.marks.map(), x, y) };
  });
  await page.evaluate((uv) => (window.__tip = uv), tip.uv);
  await page.waitForFunction(() => (window.__showme.S.feels || 0) >= 1, null, { timeout: 8000, polling: 100 });
  const felt = await page.evaluate(({ x, y }) => {
    const S = window.__showme.S, M = window.__showme.models, md = [...M.items.values()][0];
    const c = document.getElementById("xray-hand"), k = c ? c.width / c.clientWidth : 1;
    const px = c ? c.getContext("2d").getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data[3] : 0;
    return { felt: S.felt, lit: md.hilite && performance.now() < md.hilite.until ? md.hilite.id : null, surge: M.surgeOf(md, performance.now()), hand: px, lock: window.__showme.sound.stats.lock };
  }, tip);
  await page.evaluate(() => (window.__tip = null));
  console.log(`     touched the real power button: ${JSON.stringify(felt)}`);
  check(felt.felt === "pwr" && felt.lit === "pwr" && felt.surge > 0 && felt.hand > 200, `a fingertip on the real thing didn't light up its part, surge and show the finger: ${JSON.stringify(felt)}`);
  await page.waitForFunction(() => { const md = [...window.__showme.models.items.values()][0]; return !md.feel?.id; }, null, { timeout: 4000, polling: 100 });
  // a drag doesn't turn it out of line with the real one
  const yaw0 = await page.evaluate(() => [...window.__showme.models.items.values()][0].yaw);
  await page.mouse.move((done.rect[0] + done.rect[1]) / 2, (done.rect[2] + done.rect[3]) / 2);
  await page.mouse.down();
  await page.mouse.move((done.rect[0] + done.rect[1]) / 2 + 80, (done.rect[2] + done.rect[3]) / 2, { steps: 6 });
  await page.mouse.up();
  const yaw1 = await page.evaluate(() => [...window.__showme.models.items.values()][0].yaw);
  const w = done.rect[1] - done.rect[0], cw = done.casing[1] - done.casing[0];
  console.log(`     mid-scan ${mid.revealed} of ${mid.parts} shown; done: ${done.revealed}/${done.parts}, ${done.labels} labels; the casing ${Math.round(cw)} px wide on the remote's ${Math.round(w)}; lit ${lit.join(" → ")}`);
  check(mid.beam && mid.clip && mid.tint > 150, `the remote isn't darkened within its outline while it scans: ${JSON.stringify(mid)}`);
  check(mid.revealed < mid.parts, `its insides weren't shown as the beam passed (all at once): ${mid.revealed}/${mid.parts}`);
  check(done.revealed === done.parts && done.labels >= 5, `not all of it shown and labelled: ${JSON.stringify(done)}`);
  check(Math.abs(cw - w) < w * 0.06 && Math.abs((done.casing[0] + done.casing[1]) / 2 - (done.rect[0] + done.rect[1]) / 2) < w * 0.05, `its casing isn't lined up on the remote: ${done.casing.map(Math.round)} vs ${done.rect.map(Math.round)}`);
  check(lit.length >= 2, `its parts weren't lit as they were named: ${lit.join(", ")}`);
  check(yaw1 === yaw0, `a drag turned it out of line: ${yaw0} → ${yaw1}`);
  // a double tap pulls its insides out of the real remote: up, bigger, turned to a three-quarter view, apart in layers
  // (the casing lifted off like a lid), no longer clipped to the remote; turnable; a double tap puts them back, lined up
  const pose = () => page.evaluate(() => {
    const M = window.__showme.models, md = [...M.items.values()][0];
    const off = (id) => md.parts.get(id).holder.position.clone().sub(md.parts.get(id).base.pos).length();
    return { lift: md.lift || 0, explode: md.explode, yaw: md.yaw, view: md.view.yaw, at: [md.at.cx, md.at.cy, md.at.S], clip: !!document.getElementById("models").style.clipPath, hint: md.hint?.textContent || "", lid: off("case"), board: off("pcb") };
  });
  const p0 = await pose();
  await page.mouse.dblclick(p0.at[0], p0.at[1]);
  await page.waitForFunction(() => { const md = [...window.__showme.models.items.values()][0]; return md.lift > 0.95 && md.explode > 0.95; }, null, { timeout: 12000, polling: 100 });
  const p1 = await pose();
  await shot(page, "xray-3-pulled-out");
  await page.mouse.move(p1.at[0], p1.at[1]);
  await page.mouse.down();
  await page.mouse.move(p1.at[0] + 60, p1.at[1], { steps: 5 });
  await page.mouse.up();
  const p2 = await pose();
  await page.mouse.dblclick(p2.at[0], p2.at[1]);
  await page.waitForFunction(() => { const md = [...window.__showme.models.items.values()][0]; return md.lift < 0.01 && md.explode < 0.01 && md.yaw === md.view.yaw; }, null, { timeout: 15000, polling: 100 });
  const p3 = await pose();
  console.log(`     pulled out: up ${Math.round(p0.at[1] - p1.at[1])} px, ${Math.round(p0.at[2])} → ${Math.round(p1.at[2])} px across, turned ${Math.round(p1.yaw - p1.view)}°, the lid off ${p1.lid.toFixed(2)} (the board ${p1.board.toFixed(2)}); turned by a drag to ${Math.round(p2.yaw)}°; back: ${Math.round(p3.at[2])} px, ${p3.yaw}°`);
  check(p1.at[1] < p0.at[1] - 20 && p1.at[2] > p0.at[2] * 1.1 && Math.abs(p1.yaw - p1.view) > 20 && !p1.clip && /put it back/.test(p1.hint), `its insides didn't come out of the remote: ${JSON.stringify({ p0, p1 })}`);
  check(p1.lid > p1.board + 0.2, `it didn't come apart in layers, the casing off like a lid: ${JSON.stringify(p1)}`);
  check(Math.abs(p2.yaw - p1.yaw) > 15, `pulled out, a drag didn't turn it: ${p1.yaw} → ${p2.yaw}`);
  check(Math.abs(p3.at[2] - p0.at[2]) < 2 && p3.clip && p3.yaw === p3.view && /pull its insides out/.test(p3.hint), `put back, it isn't lined up on the remote again: ${JSON.stringify({ p0, p3 })}`);
  // the eraser: gone, the remote as it was
  await page.click("#btn-clear");
  await page.waitForFunction(() => window.__showme.models.items.size === 0 && !document.getElementById("models").style.clipPath, null, { timeout: 3000 });
  await b.close();
});

await test("clear: the eraser wipes the drawings, the note and the labels (stopping a drawing that's still coming), keeps the step's arrow, and goes away", async () => {
  const { context, page } = await phone();
  await page.goto(`${BASE}/?mock=live&speak=0&script=/__test/live-clear.json&artrate=400`);
  await page.click("#btn-start");
  await page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
  // everything's up, and the artist's drawing has started (slowly: 400 ms an element)
  await page.waitForFunction(() => {
    const ms = window.__showme.marks.marks;
    return ms.some((m) => m.kind === "arrow") && ms.some((m) => m.kind === "note" && !m.spec.tag) && ms.filter((m) => m.spec.tag).length === 2 && ms.some((m) => m.art?.n > 0);
  }, null, { timeout: 12000 });
  await page.waitForSelector("#btn-clear:not([hidden])", { timeout: 2000 });
  const before = await page.evaluate(() => ({ marks: window.__showme.marks.marks.map((m) => m.kind + (m.art ? ":art" : m.spec.tag ? ":tag" : "")), busy: window.__showme.S.artBusy }));
  const art = await page.evaluate(() => window.__showme.marks.marks.find((m) => m.art)?.art.n);
  await page.click("#btn-clear");
  await page.waitForTimeout(250);
  const after = await page.evaluate(() => ({ marks: window.__showme.marks.marks.map((m) => m.kind), hidden: document.getElementById("btn-clear").hidden, left: document.querySelectorAll("#overlay .mark:not(.leaving)").length }));
  await page.waitForTimeout(1500);
  const later = await page.evaluate(() => ({ marks: window.__showme.marks.marks.length, busy: window.__showme.S.artBusy, pills: document.querySelectorAll("#labels .pill:not(.leaving)").length }));
  console.log(`     before: ${before.marks.join(", ")} (drawing at element ${art}); after: ${after.marks.join(", ")}; drawing still coming: ${later.busy}`);
  check(after.marks.length === 1 && after.marks[0] === "arrow", `the eraser didn't leave just the step's arrow: ${JSON.stringify(after.marks)}`);
  check(after.hidden, "the eraser's still there with nothing to clear");
  check(later.marks === 1 && !later.busy, `the drawing kept coming after it was cleared: ${JSON.stringify(later)}`);
  check(later.pills <= 1, `labels or the note are still on the screen: ${later.pills}`);
  await context.close();
});

await test("labels: 'what are all these ports?' names every one at once, written one after another, none on another, each line to its own port, and they stay on them", async () => {
  const { context, page } = await phone();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${BASE}/?mock=live&speak=0&script=/__test/live-labels.json`);
  await page.click("#btn-start");
  await page.waitForFunction(() => window.__showme.marks.marks.filter((m) => m.spec.tag).length === 5, null, { timeout: 8000 });
  // written one after another, by the pen
  const seen = [];
  for (let i = 0; i < 160; i++) {
    const st = await page.evaluate(() => {
      const L = window.__showme.marks;
      const tags = L.marks.filter((m) => m.spec.tag);
      return { drawn: tags.filter((m) => m.drawn).length, writing: L.pen?.writing ? L.pen.mark.label : "", all: tags.every((m) => m.drawn) };
    });
    seen.push(st);
    if (st.all) break;
    await page.waitForTimeout(70);
  }
  const written = [...new Set(seen.map((x) => x.writing).filter(Boolean))];
  check(written.length >= 4, `the labels weren't written one by one by the pen: ${written.join(", ")}`);
  check(seen.some((x) => x.drawn > 0 && x.drawn < 5), "the labels all appeared at once");
  check(seen[seen.length - 1].all, "the labels weren't all written");
  await page.waitForTimeout(250);
  const look = await page.evaluate(() => {
    const T = window.__truth, v = document.getElementById("video");
    const f = window.__decodeFrame(v, v.videoWidth, v.videoHeight);
    const r = document.getElementById("overlay").getBoundingClientRect();
    const scale = Math.max(r.width / v.videoWidth, r.height / v.videoHeight);
    const offX = (r.width - v.videoWidth * scale) / 2, offY = (r.height - v.videoHeight * scale) / 2;
    const at = ([u, w]) => [u * v.videoWidth * scale + offX, w * v.videoHeight * scale + offY];
    const port = { "USB 3": "usb_blue", HDMI: "hdmi", "USB-C": "usb_c", Headphones: "jack" };
    return {
      W: innerWidth,
      tags: window.__showme.marks.marks.filter((m) => m.spec.tag).map((m) => {
        const p = m.pill.getBoundingClientRect();
        const truth = port[m.label] ? at(T.truth[f].ports[port[m.label]]) : at(T.truth[f].input);
        return { text: m.label, state: m.state, pill: { x0: p.left, y0: p.top, x1: p.right, y1: p.bottom }, dot: m.dot?.classList.contains("on"), ink: !!m.bodyPaths[0]?.ink.getAttribute("d"), off: Math.hypot(m.shown[0] - truth[0], m.shown[1] - truth[1]) };
      }),
    };
  });
  const tags = look.tags.filter((t) => t.state !== "off");
  check(tags.length >= 4, `too few labels in view: ${JSON.stringify(look.tags.map((t) => [t.text, t.state]))}`);
  for (const t of tags) {
    check(t.dot && t.ink, `label "${t.text}" has no line or dot`);
    check(t.off < 30, `label "${t.text}" isn't on its thing: ${t.off.toFixed(1)} px off`);
    check(t.pill.x0 >= -1 && t.pill.x1 <= look.W + 1, `label "${t.text}" is off the screen`);
  }
  for (let a = 0; a < tags.length; a++) for (let b = a + 1; b < tags.length; b++) {
    const A = tags[a].pill, B = tags[b].pill;
    const ov = Math.max(0, Math.min(A.x1, B.x1) - Math.max(A.x0, B.x0)) * Math.max(0, Math.min(A.y1, B.y1) - Math.max(A.y0, B.y0));
    check(ov < 6, `labels "${tags[a].text}" and "${tags[b].text}" overlap: ${ov.toFixed(0)} px²`);
  }
  await shot(page, "labels");
  // tapped, it's named
  const hdmi = await page.evaluate(() => {
    const m = window.__showme.marks.marks.find((x) => x.spec.tag && x.label === "HDMI");
    const r = m.pill.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  });
  await page.mouse.click(hdmi[0], hdmi[1]);
  await page.waitForFunction(() => window.__showme.client.texts.some((t) => t.startsWith("[phone] tapped")), null, { timeout: 3000 });
  const tapped = await page.evaluate(() => window.__showme.client.texts.find((t) => t.startsWith("[phone] tapped")));
  check(/your label "HDMI"/.test(tapped), `the model wasn't told what was tapped: ${tapped}`);
  check(!errors.length, `page errors: ${errors.join("; ")}`);
  await context.close();
});

await test("hello: the first time, before you've asked anything, the buddy says hi and names a few things it sees (nothing decorative); only once", async () => {
  const { context, page } = await phone();
  await page.goto(`${BASE}/?mock=live&speak=0&script=/__test/live-hello.json&hello=1`);
  await page.click("#btn-start");
  await page.waitForFunction(() => window.__showme.client?.texts?.some((t) => t.startsWith("[phone] hello")), null, { timeout: 6000 });
  await page.waitForFunction(() => window.__showme.marks.marks.filter((m) => m.spec.tag && m.drawn).length === 3, null, { timeout: 8000 });
  const note = await page.evaluate(() => window.__showme.client.texts.find((t) => t.startsWith("[phone] hello")));
  check(/first time/.test(note) && /label up to five/.test(note) && /no doodles, nothing decorative/.test(note), `the hello note: ${note}`);
  check(await page.evaluate(() => !window.__showme.marks.marks.some((m) => m.kind === "sketch")), "the hello drew something decorative");
  await page.waitForFunction(() => /I can see your laptop's ports/i.test(document.getElementById("cap-model")?.textContent || ""), null, { timeout: 5000 });
  await shot(page, "hello");
  const count = await page.evaluate(() => window.__showme.client.texts.filter((t) => t.startsWith("[phone] hello")).length);
  check(count === 1, `it said hello ${count} times`);
  // (not again: no intro, no ?hello=1)
  await page.goto(`${BASE}/?mock=live&speak=0&script=/__test/live-hello.json`);
  await page.click("#btn-start");
  await page.waitForTimeout(2200);
  check(await page.evaluate(() => !window.__showme.client?.texts?.some((t) => t.startsWith("[phone] hello"))), "it said hello again");
  await context.close();
});

await test("captions: never over the middle of the view, the step card or the mic, through the whole demo, on a tall phone and a short one", async () => {
  for (const [w, h] of [[390, 844], [375, 667]]) {
    const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, permissions: ["camera", "microphone"] });
    await context.addInitScript(vision, truth);
    await context.addInitScript(() => localStorage.setItem("showme:intro", "seen"));
    const page = await context.newPage();
    await page.goto(`${BASE}/?mock=live&speak=0&demo=1`);
    await page.click("#btn-start");
    const bad = [];
    let n = 0, seen = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 16000) {
      const st = await page.evaluate(() => {
        const r = (id) => {
          const e = document.getElementById(id);
          if (!e || e.hidden) return null;
          const b = e.getBoundingClientRect();
          return b.height ? { top: Math.round(b.top), bottom: Math.round(b.bottom) } : null;
        };
        const vis = (e) => e.textContent && !e.classList.contains("faded") && getComputedStyle(e).display !== "none";
        const capM = document.getElementById("cap-model"), capU = document.getElementById("cap-user");
        return { card: r("card"), talk: r("talk"), capM: vis(capM) ? r("cap-model") : null, capU: vis(capU) ? r("cap-user") : null, H: innerHeight };
      });
      n++;
      for (const c of [st.capM, st.capU]) {
        if (!c) continue;
        seen++;
        const over = (b) => b && c.bottom > b.top + 2 && c.top < b.bottom - 2;
        if (over(st.card) || over(st.talk) || (c.bottom > st.H * 0.4 && c.top < st.H * 0.6)) bad.push({ ms: Date.now() - t0, cap: c, card: st.card });
      }
      await page.waitForTimeout(200);
    }
    console.log(`     ${w}×${h}: ${seen} captions seen in ${n} looks, ${bad.length} in the way`);
    check(seen > 10, `${w}×${h}: hardly any captions were seen (${seen})`);
    check(!bad.length, `${w}×${h}: captions in the way: ${JSON.stringify(bad.slice(0, 3))}`);
    await context.close();
  }
});

await test("first launch: three cards (point it, tap to talk, it checks your work), why the browser asks, then the camera", async () => {
  const { context, page } = await phone({ intro: true });
  await page.goto(`${BASE}/?code=test`);
  await page.waitForSelector("#intro:not([hidden])", { timeout: 4000 });
  const titles = await page.$$eval("#intro .intro-card h2", (h) => h.map((x) => x.textContent));
  check(titles.join(" | ") === "Point it at the thing | Tap to talk | It checks your work", `the cards: ${titles}`);
  await shot(page, "intro-1");
  check(await page.isHidden("#intro-perm"), "the permission note shows too early");
  await page.click("#intro-next");
  await page.click("#intro-next");
  await page.waitForTimeout(450);
  check(await page.isVisible("#intro-perm") && (await page.textContent("#intro-next")) === "Turn on the camera", "no word about the camera and mic before the browser asks");
  await shot(page, "intro-3");
  await page.click("#intro-next");
  await page.waitForFunction(() => document.getElementById("intro").hidden && (document.getElementById("app").dataset.phase !== "idle" || !document.getElementById("start-error").hidden), null, { timeout: 8000 });
  check(await page.evaluate(() => localStorage.getItem("showme:intro") === "seen"), "the intro would show again");
  await page.reload();
  await page.waitForTimeout(500);
  check(await page.isHidden("#intro"), "the intro showed a second time");
  await context.close();
});

await test("the screen: 48 px tap targets, the card and the mic in thumb reach, the safe areas; and held sideways", async () => {
  const { context, page } = await phone();
  await page.goto(`${BASE}/?mock=live&speak=0&script=/__test/live-draw.json`);
  await page.click("#btn-start");
  await page.waitForFunction(() => window.__showme.marks.marks.length >= 2 && !document.getElementById("card").hidden, null, { timeout: 8000 });
  await page.waitForTimeout(2500);
  const measure = () => page.evaluate(() => {
    const r = (el) => el.getBoundingClientRect();
    const buttons = [...document.querySelectorAll("button")].filter((b) => b.offsetParent && r(b).width > 0 && !b.closest("#sheet, #intro, #start, .menu"));
    return {
      small: buttons.filter((b) => r(b).width < 47.5 || r(b).height < 47.5).map((b) => `${b.id || b.className}: ${Math.round(r(b).width)}×${Math.round(r(b).height)}`),
      card: r(document.getElementById("card")).toJSON(),
      talk: r(document.getElementById("btn-talk")).toJSON(),
      top: r(document.getElementById("top")).toJSON(),
      W: innerWidth,
      H: innerHeight,
    };
  });
  const p = await measure();
  check(!p.small.length, `tap targets under 48 px: ${p.small.join(", ")}`);
  check(p.talk.bottom <= p.H && p.talk.left + p.talk.width / 2 > p.W * 0.4 && p.talk.left + p.talk.width / 2 < p.W * 0.6 && p.talk.top > p.H * 0.75, `the mic isn't centred at the bottom: ${JSON.stringify(p.talk)}`);
  check(p.card.bottom <= p.talk.top + 1 && p.card.top > p.H * 0.5, `the card isn't above the mic, in the bottom half: ${JSON.stringify(p.card)}`);
  await shot(page, "ui-portrait");
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(900);
  const l = await measure();
  const overlap = (a, b) => !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
  check(!overlap(l.card, l.talk) && l.card.bottom <= l.H && l.talk.bottom <= l.H && l.card.top > l.top.bottom, `held sideways, the card and the mic overlap or don't fit: ${JSON.stringify({ card: l.card, talk: l.talk })}`);
  await shot(page, "ui-landscape");
  await context.close();
});

await test("battery and limits: frames and tracking rest when nothing's happening, talking wakes them; the camera stops in the background; the daily cap ends the session", async () => {
  const { context, page } = await phone();
  await page.goto(`${BASE}/?mock=live&speak=0&script=/__test/live-empty.json`);
  await page.click("#btn-start");
  await page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
  // no task and nobody talking: after a few seconds it rests
  await page.waitForFunction(() => document.getElementById("status-text").textContent === "Paused", null, { timeout: 12000 });
  const rest = async () => page.evaluate(() => ({ frames: window.__showme.grabber.nextId, tracked: window.__showme.tracker.tick }));
  const a = await rest();
  await page.waitForTimeout(2000);
  const b = await rest();
  check(b.frames === a.frames && b.tracked === a.tracked, `still sending frames or tracking while resting: ${JSON.stringify({ a, b })}`);
  // talking wakes it (tap, talk, tap)
  await page.click("#btn-talk");
  await page.waitForTimeout(1300);
  await page.click("#btn-talk");
  await page.waitForTimeout(600);
  const c = await rest();
  check(c.frames > b.frames && c.tracked > b.tracked, `talking didn't wake it: ${JSON.stringify({ b, c })}`);
  // in the background: the session ends and the camera's let go
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForSelector("#app[data-phase='idle']", { timeout: 4000 });
  const tracks = await page.evaluate(() => document.getElementById("video").srcObject?.getTracks().filter((t) => t.readyState === "live").length ?? 0);
  check(tracks === 0 && /background/i.test(await page.textContent("#start-error")), "the camera stayed on in the background");
  await context.close();

  // the day's spending limit for the code: the session ends, saying so
  const lim = await phone();
  await lim.page.route("**/api/session", (r) => r.fulfill({ json: { ok: true, live: false, claude: true, elevenlabs: false, providers: ["claude"], sessionMs: 300000, voices: [], elevenVoices: [], spend: { today: 5.01, cap: 5 } } }));
  await lim.page.route("**/api/turn", (r) => r.fulfill({ status: 429, json: { error: "daily_cap", message: "Today's spending limit for this access code is used up. It starts again at midnight UTC." } }));
  await lim.page.goto(`${BASE}/?code=test`);
  await lim.page.click("#btn-start");
  await lim.page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
  await lim.page.waitForTimeout(800);
  await lim.page.evaluate(() => window.__showme.client.sendText("Hello"));
  await lim.page.waitForSelector("#app[data-phase='idle']", { timeout: 6000 });
  check(/limit for this access code/i.test(await lim.page.textContent("#start-error")), `the cap wasn't explained: ${await lim.page.textContent("#start-error")}`);
  await lim.context.close();
});

await test("demo: ?demo=1: no debug, a big card and captions, a clip from the task's start to its recap; wrong port caught → right port → nice → recap", async () => {
  const { context, page } = await phone();
  // (even with the debug overlay turned on in settings, the demo hides it)
  await context.addInitScript(() => localStorage.setItem("showme:settings", JSON.stringify({ debug: true })));
  await page.goto(`${BASE}/?mock=live&demo=1&speak=0`);
  await page.click("#btn-start");
  await page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
  check(await page.isHidden("#debug") && (await page.getAttribute("#status", "data-demo")) === "" && (await page.getAttribute("#app", "data-demo")) === "true", "debug UI or the demo chip is showing");
  // the task starts: recording starts with it
  await page.waitForFunction(() => document.getElementById("btn-rec").getAttribute("aria-pressed") === "true", null, { timeout: 6000 });
  await page.waitForFunction(() => window.__showme.marks.marks.some((m) => m.kind === "note" && m.drawn), null, { timeout: 8000 });
  await shot(page, "demo-1-pointing");
  const big = await page.evaluate(() => ({ step: parseFloat(getComputedStyle(document.getElementById("step-text")).fontSize), cap: parseFloat(getComputedStyle(document.getElementById("cap-model")).fontSize) }));
  check(big.step >= 26 && big.cap >= 23, `the card or captions aren't big: ${JSON.stringify(big)}`);
  // the wrong port: caught, said, orange, pointed again
  await page.waitForFunction(() => document.getElementById("card").classList.contains("wrong"), null, { timeout: 9000 });
  await page.waitForTimeout(700);
  check(/HDMI 2/.test(await page.textContent("#step-note")) && /HDMI 2/.test(await page.textContent("#cap-model")), "what's off wasn't said and shown");
  await shot(page, "demo-2-wrong");
  // the right port: nice, the next step; then all done with the recap
  await page.waitForFunction(() => document.getElementById("step-count").textContent === "Step 2 of 2", null, { timeout: 9000 });
  check(!(await page.evaluate(() => document.getElementById("card").classList.contains("wrong"))), "still orange after the fix");
  await page.waitForFunction(() => document.getElementById("step-count").textContent === "All done", null, { timeout: 9000 });
  check((await page.textContent("#step-text")) === "2 steps, 1 fix", `recap: ${await page.textContent("#step-text")}`);
  await page.waitForTimeout(300);
  await shot(page, "demo-3-recap");
  // the clip stops a moment after the recap, and is offered to share
  await page.waitForFunction(() => document.getElementById("sheet-title")?.textContent === "Your clip" && !document.getElementById("sheet").hidden, null, { timeout: 8000 });
  const clip = await page.evaluate(() => ({ size: window.__showme.lastClip?.blob?.size || 0, ms: window.__showme.lastClip?.ms || 0 }));
  check(clip.size > 10000 && clip.ms > 8000, `the clip: ${JSON.stringify(clip)}`);
  await shot(page, "demo-4-clip");
  await context.close();
});

await test("checks: 'done' waits for a second unsure done, then moves on and recaps", async () => {
  const { context, page, seen, last, texts } = await scenario("done", (x) => x.count === "All done", 20000);
  const firstStep2 = seen.findIndex((x) => x.count === "Step 2 of 2");
  check(firstStep2 > 0, `never moved to step 2: ${[...new Set(seen.map((x) => `${x.verdict} ${x.mark}`))].join(" | ")}`);
  // one unsure "done" (at 6.5 s) must not have moved it on; the second (9 s) does
  const at7 = seen.find((x) => x.t - seen[0].t > 6800 && x.t - seen[0].t < 8500);
  check(!at7 || at7.count === "Step 1 of 2", "moved on after one unsure 'done'");
  check(last.count === "All done" && last.text === "2 steps, no fixes", `recap: ${last.count} · ${last.text}`);
  check((await page.evaluate(() => window.__showme.S.celebrated)) >= 2 && (await page.evaluate(() => document.getElementById("flash").classList.contains("on"))), "no green flash when a step was done");
  check(texts.some((t) => t.startsWith("[phone] next: Step 1 is done")), "the model wasn't told to point at the next step");
  await shot(page, "check-done");
  await context.close();
});

await test("checks: 'wrong' says what's off, turns the card orange, points again; fixing it moves on; the recap counts the fix", async () => {
  const { context, page, seen, last, texts, reactions } = await scenario("wrong", (x) => x.count === "All done", 22000);
  // (the buddy: a quick shake at "not quite", a hop at each "nice")
  check(reactions.shrug >= 1 && reactions.hop >= 1, `the buddy didn't react: ${JSON.stringify(reactions)}`);
  const w = seen.find((x) => x.wrong);
  check(w, "the card never turned orange");
  check(w.note.includes("HDMI is the wider one"), `what's off isn't on the card: ${w.note}`);
  check(seen.some((x) => x.caption.includes("That's the USB-C port")), "what's off wasn't said");
  check(texts.some((t) => t.startsWith("[phone] wrong:") && t.includes("Call point_at for the right target again")), "no re-point after the mistake");
  check(last.text === "2 steps, 1 fix", `recap: ${last.text}`);
  await context.close();
  // (a screenshot of the orange card)
  const again = await scenario("wrong", (x) => x.wrong, 12000);
  await again.page.waitForTimeout(700);
  await shot(again.page, "check-wrong");
  await again.context.close();
});

await test("checks: 'not yet' stays quiet, then one hint after ~20 s", async () => {
  const { context, seen, texts } = await scenario("not_yet", null, 27000);
  const hints = texts.filter((t) => t.startsWith("[phone] hint:"));
  check(hints.length === 1, `expected one hint, got ${hints.length}`);
  const during = seen.filter((x) => x.count);
  check(during.length > 20 && during.every((x) => x.count === "Step 1 of 2" && !x.wrong), "something other than waiting happened");
  check(seen.some((x) => x.caption.startsWith("Tip:")), "the hint wasn't shown");
  await context.close();
});

await test("checks: 'can't see' asks to be shown the target, then carries on", async () => {
  const { context, page, seen, last } = await scenario("cant_see", (x) => x.count === "Step 2 of 2", 20000);
  const asked = seen.filter((x) => x.banner.includes("Your hand is covering the port"));
  check(asked.length > 0, "didn't ask to see the target");
  check(last.count === "Step 2 of 2", `didn't carry on: ${last.count}`);
  void page;
  await context.close();
});

// ---------------------------------------------------------------- 10. push to talk: tap mode

await test("push to talk (tap mode): a tap starts listening, a second tap stops it and the mic is let go", async () => {
  const { context, page } = await phone();
  await context.addInitScript(() => localStorage.setItem("showme:settings", JSON.stringify({ talk: "tap" })));
  await page.goto(`${BASE}/?mock=live&speak=0`);
  await page.click("#btn-start");
  await page.waitForSelector("#btn-talk[data-state='idle']", { timeout: 8000 });
  check((await page.textContent("#status-text")) === "Tap to talk", "the status doesn't say how to talk");
  check(await page.evaluate(() => !window.__showme.talk.stream), "the mic is on before anything was tapped");
  await page.click("#btn-talk");
  await page.waitForSelector("#btn-talk[data-state='listening']", { timeout: 3000 });
  const live = await page.evaluate(() => window.__showme.talk.stream?.getAudioTracks()[0]?.readyState);
  await page.waitForTimeout(600);
  await page.click("#btn-talk");
  await page.waitForTimeout(300);
  const after = await page.evaluate(() => ({ stream: !!window.__showme.talk.stream, state: document.getElementById("btn-talk").dataset.state }));
  check(live === "live", `the mic wasn't on while listening: ${live}`);
  check(!after.stream && after.state !== "listening", `still listening after the second tap: ${JSON.stringify(after)}`);
  await context.close();
});

// ---------------------------------------------------------------- 7. history, share card, clip, settings

await test("history, the share card, a recorded clip and settings", async () => {
  const { context, page } = await phone();
  await page.goto(`${BASE}/?mock=1`);
  await page.click("#btn-start");
  await page.waitForSelector("#askbar:not([hidden])");
  await page.waitForTimeout(600);
  // record while asking and going through the steps
  await page.click("#btn-rec");
  await page.fill("#ask-input", "how do I connect this to the TV?");
  await page.click("#btn-send");
  await page.waitForSelector("#overlay .mark", { timeout: 5000 });
  await page.waitForTimeout(1200);
  for (let i = 0; i < 3; i++) {
    await page.click("#btn-next");
    await page.waitForTimeout(500);
  }
  check((await page.textContent("#step-count")) === "All done", "not done");
  check(await page.isVisible("#btn-share"), "no Share button when done");
  await page.click("#btn-rec");
  await page.waitForSelector("#sheet:not([hidden]) video.preview", { timeout: 8000 });
  const clip = await page.evaluate(() => ({ size: window.__showme.lastClip.blob.size, type: window.__showme.lastClip.type, ms: window.__showme.lastClip.ms }));
  const playable = await page.evaluate(() => new Promise((r) => {
    const v = document.querySelector("#sheet video");
    if (v.readyState >= 1) return r(true);
    v.onloadedmetadata = () => r(true);
    v.onerror = () => r(false);
    setTimeout(() => r(v.readyState >= 1), 3000);
  }));
  report.clip = { ...clip, playable };
  check(clip.size > 20000 && clip.ms > 3000, `the clip is too small: ${JSON.stringify(clip)}`);
  check(playable, "the clip doesn't load in a video element");
  await shot(page, "clip");
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 5000 }), page.click("#sheet .row-actions .btn:not(.ghost)")]);
  check(/^showme-.*\.(webm|mp4)$/.test(dl.suggestedFilename()), `clip file name: ${dl.suggestedFilename()}`);
  await page.click("#sheet [data-close].round");
  // the share card
  await page.click("#btn-share");
  await page.waitForSelector("#sheet:not([hidden]) img.preview");
  const card = await page.evaluate(() => new Promise((r) => {
    const img = document.querySelector("#sheet img.preview");
    const done = () => r([img.naturalWidth, img.naturalHeight]);
    img.complete ? done() : (img.onload = done);
  }));
  check(card[0] === 1080 && card[1] === 1350, `card size ${card}`);
  await page.waitForTimeout(400);
  await shot(page, "share-sheet");
  const [png] = await Promise.all([page.waitForEvent("download", { timeout: 5000 }), page.click("#sheet .row-actions .btn")]);
  await png.saveAs(`${out}share-card.png`);
  await page.click("#sheet [data-close].round");
  // history: the task is there, with its card; do it again; delete
  await page.click("#btn-menu");
  await page.click("#menu-history");
  await page.waitForSelector("#sheet .tasks li");
  check((await page.locator("#sheet .tasks li").count()) === 1, "history should have one task");
  check((await page.textContent("#sheet .t-meta")).includes("done ✓"), "the task isn't shown as done");
  await page.waitForTimeout(400); // (the sheet slides up)
  await shot(page, "history");
  await page.click("#sheet .tasks button");
  await page.waitForSelector("#sheet img.preview");
  check(!(await page.isHidden("#sheet-back")), "no way back to the list");
  await page.click("#sheet .row-actions .btn.danger");
  await page.waitForSelector("#sheet .empty");
  await page.click("#sheet [data-close].round");
  // settings
  await page.click("#btn-menu");
  await page.click("#menu-settings");
  await page.selectOption("#set-lang", "ur-PK");
  await page.selectOption("#set-voice", "Leda");
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("showme:settings")));
  check(saved.lang === "ur-PK" && saved.voice === "Leda", `settings not kept: ${JSON.stringify(saved)}`);
  await page.waitForTimeout(400);
  await shot(page, "settings");
  await context.close();
});

// ---------------------------------------------------------------- 6. AR mode (a stand-in WebXR device)

await test("AR mode: a mark pinned in 3D from a frame seen 1.2 s earlier stays on the button", async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ["camera", "microphone"] });
  await context.addInitScript({ content: await readFile(`${root}test/fake-xr.js`, "utf8") });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("     page error:", e.message));
  await page.goto(`${BASE}/?mock=live&speak=0&script=/__test/live-ar.json`);
  await page.waitForSelector("#ar-row:not([hidden])", { timeout: 3000 });
  await page.click("#btn-start");
  await page.waitForSelector("#app[data-ar='true']", { timeout: 5000 });
  const t0 = Date.now();
  const errs = [];
  let shotTaken = false;
  while (Date.now() - t0 < 9500) {
    const s = await page.evaluate(async () => {
      const truth = await window.__fakeXR.truthScreen();
      const g = document.querySelector("#overlay .mark:not(.leaving)");
      if (!truth || !g) return null;
      return { err: Math.hypot(+g.dataset.sx - truth.x, +g.dataset.sy - truth.y) / innerWidth, state: g.dataset.state, pin: window.__showme.marks.marks[0]?.pinState };
    });
    if (s) errs.push({ ...s, t: Date.now() - t0 });
    if (!shotTaken && errs.length > 25) {
      await shot(page, "ar-pinned");
      shotTaken = true;
    }
    await page.waitForTimeout(100);
  }
  const settled = errs.filter((e, i) => i > 3).map((e) => e.err).sort((a, b) => a - b);
  const median = settled[settled.length >> 1], p90 = settled[Math.floor(settled.length * 0.9)];
  const pinStates = [...new Set(errs.map((e) => e.pin))];
  const sent = await page.evaluate(() => window.__showme.client.frames.length);
  report.ar = { samples: settled.length, median, p90, max: settled[settled.length - 1], pinStates, framesSent: sent, hits: await page.evaluate(() => window.__fakeXR.hits), anchors: await page.evaluate(() => window.__fakeXR.anchors) };
  console.log(`     AR mark: median ${(median * 100).toFixed(1)}%, p90 ${(p90 * 100).toFixed(1)}% of screen width over ${settled.length} samples; pin ${pinStates.join(" → ")}; ${sent} frames sent`);
  check(settled.length > 30, `too few samples (${settled.length})`);
  check(pinStates.includes("anchored"), `the mark was never anchored: ${pinStates}`);
  check(median < 0.02 && p90 < 0.04, `the AR mark is off the button: median ${(median * 100).toFixed(1)}%`);
  check(sent >= 6, `expected ~1 camera frame a second to the model, got ${sent}`);
  check((await page.textContent("#step-count")) === "All done", "didn't finish");
  await context.close();
});

// ---------------------------------------------------------------- 5. the access code

await test("the access code: asked for, a wrong one refused, the right one remembered", async () => {
  const { context, page } = await phone();
  // (a WebSocket route has to be in place before the page loads)
  await page.routeWebSocket(/generativelanguage\.googleapis\.com/, (ws) => ws.onMessage(() => ws.send(JSON.stringify({ setupComplete: {} }))));
  await page.goto(`${BASE}/`);
  await shot(page, "start");
  await page.click("#btn-start");
  await page.waitForSelector("#code-row:not([hidden])");
  await page.waitForSelector("#start-error:not([hidden])");
  const prompt = await page.textContent("#start-error");
  check(/access code/i.test(prompt), `no prompt for the code: "${prompt}"`);
  await page.fill("#code-input", "wrong");
  await page.click("#btn-start");
  await page.waitForTimeout(800);
  check(/didn't work/.test(await page.textContent("#start-error")), "wrong code not refused");
  await page.fill("#code-input", "test");
  await page.click("#btn-start");
  await page.waitForSelector("#app[data-phase='live']", { timeout: 8000 });
  check((await page.evaluate(() => localStorage.getItem("showme:code"))) === "test", "code not remembered");
  await context.close();
});

await browser.close();
server.kill();
report.results = results;
await writeFile(`${out}report.json`, JSON.stringify(report, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed · screenshots and report.json in test/out/`);
process.exit(failed ? 1 : 0);
