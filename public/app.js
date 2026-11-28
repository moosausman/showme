// showme: the phone side. Live mode (Gemini Live: voice both ways, 1 frame a second, tool calls that draw) with
// snapshot mode as its fallback (one photo, one answer). See README.md for how it fits together.
//
// Phases: idle → connecting → live (listening | talking) ⇄ reconnecting; snapshot; ended; error.
import { Buddy } from "./buddy.js";
import { FrameGrabber, onEveryFrame, openCamera } from "./camera.js";
import { Sound } from "./audio.js";
import { normAnswer, normLiveSteps, normMarks } from "./lib/norm.js";
import { LiveClient } from "./live.js";
import { MarkLayer } from "./marks.js";
import { MockLive } from "./mock-live.js";
import { canListen, hush, Listener, say } from "./speech.js";
import { Tracker } from "./tracker.js";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const MOCK = params.get("mock"); // "1" (snapshot answers) or "live" (a scripted live session)
const DEBUG = params.has("debug");
const LAG_MS = Number(params.get("lag")) || 300; // a frame is only "seen" this long after it's sent
const FRAME_MS = 1000; // one frame a second to the model (its limit)
const IDLE_PAUSE_MS = 20000; // no task and nobody talking: stop sending frames
const SPEECH_RMS = 0.02;
const ECHO_GUARD_RMS = 0.07; // while showme talks, quieter than this is taken for its own voice coming back
const CODE_KEY = "showme:code";
const LOST_CONF = 0.42;

const app = $("app");
const video = $("video");
const frozen = $("frozen");
const overlay = $("overlay");

// ------------------------------------------------------------------ state

const S = {
  phase: "idle",
  mode: params.get("mode") === "snapshot" ? "snapshot" : "live",
  steps: [],
  current: 0,
  done: false,
  caution: null,
  pendingDone: null,
  frozen: false,
  frozenRef: null,
  history: [],
  micMuted: false,
  speaking: false,
  lastVoiceAt: 0,
  lastFrameAt: 0,
  liveFailures: 0,
  slowReplies: 0,
  speechEndAt: 0,
  awaitingReply: false,
  sessionTimer: 0,
  busy: false,
};

let stream = null;
let client = null;
let stopFrames = null;
const sound = new Sound();
const tracker = new Tracker();
const grabber = new FrameGrabber({ stamp: params.get("stamp") !== "0" });
const snapGrabber = new FrameGrabber({ longSide: 1024, quality: 0.8, stamp: false });

const bounds = () => {
  const r = overlay.getBoundingClientRect();
  return { width: r.width, height: r.height, ...insets() };
};
function insets() {
  const top = $("top").getBoundingClientRect().bottom || 0;
  let bottom = 16;
  for (const id of ["card", "askbar"]) {
    const n = $(id);
    if (!n.hidden) bottom = Math.max(bottom, window.innerHeight - n.getBoundingClientRect().top + 8);
  }
  return { top, bottom };
}

const marks = new MarkLayer({ svg: overlay, labels: $("labels"), tracker, safe: insets, onLost: repoint });
const buddy = new Buddy(overlay, bounds);

window.__showme = { S, marks, tracker, grabber, sound, get client() { return client; } };

// ------------------------------------------------------------------ ui helpers

function setPhase(phase) {
  S.phase = phase;
  app.dataset.phase = phase;
  updateStatus();
}

function setMode(mode) {
  S.mode = mode;
  app.dataset.mode = mode;
  $("btn-mode").textContent = mode === "live" ? "Snapshot" : "Live";
  $("askbar").hidden = mode !== "snapshot" || S.phase === "idle";
  $("btn-hold").hidden = !canListen();
  updateStatus();
}

function updateStatus() {
  const el = $("status");
  let text = "Ready", tone = "";
  if (S.phase === "connecting") [text, tone] = ["Connecting…", "busy"];
  else if (S.phase === "reconnecting") [text, tone] = ["Reconnecting…", "busy"];
  else if (S.phase === "live") {
    if (sound.playing) [text, tone] = ["Talking", "talking"];
    else if (framesPaused()) [text, tone] = ["Paused", ""];
    else [text, tone] = [S.micMuted ? "Mic off" : "Listening", "live"];
  } else if (S.phase === "snapshot") [text, tone] = S.busy ? ["Looking…", "busy"] : ["Snapshot", ""];
  else if (S.phase === "ended") [text, tone] = ["Ended", ""];
  else if (S.phase === "error") [text, tone] = ["Something's wrong", "bad"];
  if (el.dataset.text !== text) {
    $("status-text").textContent = text;
    el.dataset.text = text;
  }
  el.dataset.tone = tone;
  buddy.setMode(S.busy ? "thinking" : sound.playing || S.mockTalking ? "talking" : S.speaking ? "listening" : "idle");
}

let toastTimer = 0;
function toast(text, ms = 3200) {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}

let bannerTimer = 0;
function banner(kind, text, ms = 0) {
  const b = $("banner");
  clearTimeout(bannerTimer);
  if (!kind) {
    b.hidden = true;
    b.dataset.kind = "";
    return;
  }
  b.dataset.kind = kind;
  $("banner-text").textContent = text;
  b.hidden = false;
  if (ms) bannerTimer = setTimeout(() => banner(null), ms);
}

// captions: what the user said (dim) and what showme said (bright), fading a while after each turn
const caps = { user: "", model: "", userTimer: 0, modelTimer: 0, lastModel: "" };
function caption(who, text, append = true) {
  const el = $(who === "user" ? "cap-user" : "cap-model");
  const joiner = append && /[.!?]$/.test(caps[who]) && /^[^\s.,!?]/.test(text) ? " " : "";
  caps[who] = append ? (caps[who] + joiner + text).replace(/\s+/g, " ") : text;
  // keep the end of a long one
  const shown = caps[who].length > 160 ? "…" + caps[who].slice(-158) : caps[who];
  el.textContent = shown.trim();
  el.classList.remove("faded");
  clearTimeout(caps[`${who}Timer`]);
  caps[`${who}Timer`] = setTimeout(() => el.classList.add("faded"), who === "user" ? 5000 : 7000);
}
function endCaption(who) {
  if (who === "model") caps.lastModel = caps.model;
  caps[who] = "";
}

// ------------------------------------------------------------------ the step card

function renderCard() {
  const card = $("card");
  const n = S.steps.length;
  if (!n) {
    card.hidden = true;
    layoutBottom();
    return;
  }
  card.hidden = false;
  card.classList.toggle("all-done", S.done);
  card.classList.toggle("pending", !!S.pendingDone && S.pendingDone.step === S.current + 1);
  const dots = $("dots");
  dots.innerHTML = "";
  for (let i = 0; i < n; i++) {
    const d = document.createElement("i");
    if (i < S.current || S.done) d.className = "done";
    else if (i === S.current) d.className = "now";
    dots.appendChild(d);
  }
  if (S.done) {
    $("step-count").textContent = "All done";
    $("step-text").textContent = n === 1 ? S.steps[0].text : "That's everything. Ask about something else any time.";
    $("step-when").hidden = true;
  } else {
    const s = S.steps[S.current];
    $("step-count").textContent = n > 1 ? `Step ${S.current + 1} of ${n}` : "Here";
    $("step-text").textContent = s.text;
    $("step-when").textContent = s.done_when || "";
    $("step-when").hidden = !s.done_when;
  }
  $("caution-chip").hidden = !S.caution;
  $("btn-back").disabled = S.current === 0 && !S.done;
  $("btn-next").textContent = S.done ? "Close" : S.current === n - 1 ? "Done" : "Next";
  $("btn-live").hidden = !(S.mode === "snapshot" && S.frozen);
  layoutBottom();
}

function layoutBottom() {
  requestAnimationFrame(() => {
    app.style.setProperty("--above-card", `${insets().bottom}px`);
  });
}

function celebrate() {
  const card = $("card");
  card.classList.remove("completed");
  void card.offsetWidth;
  card.classList.add("completed");
  sound.chime();
  navigator.vibrate?.(30);
}

/** Move to step index i (0-based); `tellModel`: the user did it, so the model hears about it */
function goToStep(i, { tellModel = false, why = "" } = {}) {
  const n = S.steps.length;
  if (!n) return;
  const was = S.current;
  S.pendingDone = null;
  if (i >= n) {
    S.done = true;
    S.current = n - 1;
    marks.clear();
  } else {
    S.done = false;
    S.current = Math.max(0, i);
    if (S.current !== was) marks.clear((m) => m.step !== S.current + 1 && m.step !== 0);
  }
  if (S.mode === "snapshot") showSnapshotMarks();
  renderCard();
  if (tellModel && S.mode === "live" && client?.ready) {
    if (S.done) client.sendText(`[phone] The user marked the last step done (${why}). The procedure is finished.`);
    else client.sendText(`[phone] The user ${why}. Now on step ${S.current + 1} of ${n}: "${S.steps[S.current].text}". Say it briefly and call point_at for it.`);
  }
}

// ------------------------------------------------------------------ tool calls (live)

function handleTool({ id, name, args }) {
  let res;
  try {
    res = runTool(name, args || {});
  } catch (err) {
    res = { ok: false, error: String(err?.message || err) };
  }
  client?.respond(id, name, res);
  if (DEBUG) console.log("tool", name, args, res);
}

function runTool(name, args) {
  switch (name) {
    case "set_steps": {
      const steps = normLiveSteps(args.steps);
      if (!steps.length) return { ok: false, error: "no steps" };
      S.steps = steps;
      S.current = 0;
      S.done = false;
      S.pendingDone = null;
      marks.clear();
      renderCard();
      return { ok: true, steps: steps.length, current_step: 1 };
    }
    case "point_at": {
      const specs = normMarks(args.marks, "gemini");
      const frame = grabber.pick(Number(args.frame), LAG_MS);
      let step = Math.round(Number(args.step));
      if (!Number.isFinite(step)) step = S.steps.length ? S.current + 1 : 0;
      if (step >= 1 && step <= S.steps.length && (step !== S.current + 1 || S.done)) {
        // the model moved to another step ("go back", "skip"): follow it
        S.done = false;
        S.current = step - 1;
        S.pendingDone = null;
        renderCard();
      }
      marks.clear((m) => m.step === step || m.step === 0 || step === 0);
      for (const spec of specs) marks.add(spec, { ref: frame?.ref ?? null, step });
      marks.setDim(false);
      if ($("banner").dataset.kind === "need_view") banner(null);
      return { ok: true, frame_id: frame?.id ?? null, placed: specs.length, ...(specs.length < (args.marks?.length || 0) ? { note: "some marks had no valid point or box" } : {}) };
    }
    case "step_done": {
      if (!S.steps.length) return { ok: false, error: "there are no steps; call set_steps first" };
      const step = Math.round(Number(args.step)) || S.current + 1;
      if (S.done || step < S.current + 1) return { ok: true, note: "already done", current_step: S.done ? null : S.current + 1 };
      if (step === S.current + 1 && !S.pendingDone) {
        // was the target in plain view in the frame the model looked at? if not (a hand over it, out of view),
        // wait for the next clear frame before moving on
        const seen = grabber.pick(undefined, LAG_MS);
        const hidden = marks.marks.some((m) => m.step === step && m.anchor && (tracker.confAt(m.anchor, seen?.ref) ?? 1) < LOST_CONF);
        if (hidden) {
          S.pendingDone = { step, at: performance.now() };
          renderCard();
          setTimeout(() => {
            if (S.pendingDone?.step === step && client?.ready) client.sendText(`[phone] Check step ${step} again in this newest frame. If "${S.steps[step - 1].done_when}" is clearly visible, call step_done again.`);
          }, FRAME_MS + 200);
          return { ok: false, status: "confirm", message: "The target was covered or out of view in that frame. Look at the next frame and call step_done again if it's clearly done." };
        }
      }
      celebrate();
      goToStep(step);
      return S.done ? { ok: true, done: true } : { ok: true, next_step: S.current + 1, next_text: S.steps[S.current].text };
    }
    case "need_view": {
      banner("need_view", String(args.instruction || "Show me more of it.").slice(0, 140));
      marks.setDim(true);
      return { ok: true };
    }
    case "caution": {
      S.caution = String(args.text || "Be careful.").slice(0, 220);
      banner("caution", S.caution, 9000);
      navigator.vibrate?.([40, 60, 40]);
      renderCard();
      return { ok: true };
    }
    case "clear_marks": {
      marks.clear();
      return { ok: true };
    }
    default:
      return { ok: false, error: `unknown tool ${name}` };
  }
}

/** The tracker lost a mark: ask the model to point again */
function repoint(m) {
  if (S.mode !== "live" || !client?.ready) return;
  const step = m.step || S.current + 1;
  client.sendText(`[phone] Re-point step ${step}: I lost track of "${m.label || "the target"}". Call point_at again from the newest frame (or need_view if you can't see it).`);
}

// ------------------------------------------------------------------ live mode

function framesPaused() {
  const task = S.steps.length && !S.done;
  return !task && !marks.marks.length && performance.now() - S.lastVoiceAt > IDLE_PAUSE_MS;
}

async function getToken(handle) {
  const res = await api("/api/live-token", { method: "POST", body: JSON.stringify({ handle, lang: navigator.language }) });
  return res;
}

async function startLive() {
  setMode("live");
  setPhase("connecting");
  banner(null);
  client = MOCK === "live" ? new MockLive({ scriptUrl: safePath(params.get("script")) || "mock/live-script.json", speak: params.get("speak") !== "0" }) : new LiveClient({ getToken });
  const c = client;
  c.addEventListener("open", (e) => {
    if (client !== c) return;
    setPhase("live");
    S.lastVoiceAt = performance.now();
    if (!e.detail.resumed && S.steps.length && !S.done) {
      // a new session (not a resumed one) in the middle of a task: tell it where we are
      const list = S.steps.map((s, i) => `${i + 1}. ${s.text} (done when: ${s.done_when})`).join(" ");
      c.sendText(`[phone] Continuing a task from a previous session. Steps: ${list} We're on step ${S.current + 1}. Call point_at for it when you can see it. Don't call set_steps again unless the user asks for something new.`);
    }
    // the session's time limit runs from its start (a resumed connection doesn't restart it)
    if (!e.detail.resumed) {
      clearTimeout(S.sessionTimer);
      S.sessionTimer = setTimeout(() => endLive("Session limit reached. Tap Start to keep going; your steps are kept."), c.sessionMs || 300000);
    }
  });
  c.addEventListener("audio", (e) => {
    if (client !== c) return;
    sound.play(e.detail.data, e.detail.rate);
    if (S.awaitingReply && S.speechEndAt) {
      const ms = performance.now() - S.speechEndAt;
      S.awaitingReply = false;
      S.slowReplies = ms > 3000 ? S.slowReplies + 1 : 0;
      if (S.slowReplies >= 3 && !MOCK) fallBack("Live replies are slow here, so it switched to snapshot mode.");
    }
  });
  c.addEventListener("interrupted", () => sound.flush());
  c.addEventListener("user-text", (e) => {
    if (caps.model) endCaption("model");
    caption("user", e.detail.text);
    S.lastVoiceAt = performance.now();
  });
  c.addEventListener("model-text", (e) => {
    if (caps.user) endCaption("user");
    caption("model", e.detail.text);
    S.mockTalking = MOCK === "live";
    clearTimeout(S.mockTalkTimer);
    S.mockTalkTimer = setTimeout(() => (S.mockTalking = false), 1800);
  });
  c.addEventListener("turn", () => {
    endCaption("model");
    endCaption("user");
  });
  c.addEventListener("tool", (e) => client === c && handleTool(e.detail));
  c.addEventListener("reconnecting", () => client === c && setPhase("reconnecting"));
  c.addEventListener("closed", (e) => {
    if (client !== c) return;
    if (!e.detail.fatal) return;
    console.warn("live connection closed:", e.detail.reason);
    fallBack("The live connection dropped, so it switched to snapshot mode.");
  });

  for (;;) {
    try {
      await c.connect();
      S.liveFailures = 0;
      break;
    } catch (err) {
      if (client !== c) return;
      S.liveFailures++;
      if (err.status === 401) return codeRejected();
      console.warn("live connection failed:", err.message);
      if (err.code === "live_unavailable" || err.status === 503 || err.status === 429 || S.liveFailures >= 2) {
        return fallBack(err.status === 429 ? "Too many live sessions right now, so it switched to snapshot mode." : "Live mode couldn't connect, so it switched to snapshot mode.");
      }
      await new Promise((r) => setTimeout(r, 800));
    }
  }
  if (client !== c) return;
  if (!MOCK && stream?.getAudioTracks().length) {
    sound.onChunk = onMicChunk;
    try {
      await sound.startMic(stream);
    } catch (err) {
      toast(`The mic didn't start (${err.message}). You can type in snapshot mode.`);
    }
  } else if (!MOCK) {
    toast("No microphone, so live mode can only watch. Snapshot mode lets you type.", 5000);
  }
}

let quietChunks = 0, loudChunks = 0;
function onMicChunk(pcm, rms) {
  if (!client?.ready || S.mode !== "live") return;
  if (S.micMuted) return;
  const now = performance.now();
  // the user speaking (a simple level check, for pausing frames, the buddy and the reply-time check; the model's
  // own voice activity detection decides turns)
  if (rms > SPEECH_RMS && !(sound.playing && rms < ECHO_GUARD_RMS)) {
    loudChunks++;
    quietChunks = 0;
    if (loudChunks >= 2 && !S.speaking) {
      S.speaking = true;
      // a fresh look as they start asking
      if (now - S.lastFrameAt > 400) S.forceFrame = true;
    }
    S.lastVoiceAt = now;
  } else {
    quietChunks++;
    loudChunks = 0;
    if (S.speaking && quietChunks > 15) {
      S.speaking = false;
      S.speechEndAt = now - 600;
      S.awaitingReply = true;
    }
  }
  // echo guard: while showme talks, what's quiet is its own voice coming back through the mic: send silence instead
  if (sound.playing && rms < ECHO_GUARD_RMS) pcm = new Int16Array(pcm.length);
  client.sendAudio(pcm);
}

/** Every camera frame: track it, and once a second (while there's something going on) send it to the model */
function onFrame() {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return;
  if (vw !== marks.iw || vh !== marks.ih) {
    marks.setImageSize(vw, vh);
    if (tracker.tw) tracker.reset();
  }
  // (still tracked while a frame is frozen, so its marks can follow the live video again after; on a phone too slow
  // to track every frame, every other one, which optical flow's pyramid copes with)
  S.frameNo = (S.frameNo || 0) + 1;
  S.trackMs = (S.trackMs ?? 8) * 0.95 + (tracker.stats.ms || 0) * 0.05;
  if (S.trackMs < 24 || S.frameNo % 2 === 0) tracker.process(video, vw, vh);
  if (S.mode !== "live" || S.phase !== "live" || !client?.ready) return;
  const now = performance.now();
  if (framesPaused() && !S.forceFrame) return;
  if (now - S.lastFrameAt < FRAME_MS && !S.forceFrame) return;
  S.forceFrame = false;
  S.lastFrameAt = now;
  const frame = grabber.grab(video, vw, vh, tracker.ref());
  const c = client;
  grabber.jpeg().then((b64) => c === client && c.sendFrame(b64, frame));
}

function endLive(message) {
  clearTimeout(S.sessionTimer);
  sound.stopMic();
  sound.flush();
  const c = client;
  client = null;
  c?.close();
  if (message) {
    stopEverything();
    setPhase("idle");
    showStartError(message, false);
  }
}

function fallBack(message) {
  endLive();
  toast(message, 5000);
  startSnapshot();
}

// ------------------------------------------------------------------ snapshot mode

function startSnapshot() {
  // snapshot mode doesn't stream the mic (hold-to-talk uses the browser's own recognition): let it go
  for (const t of stream?.getAudioTracks() ?? []) {
    t.stop();
    stream.removeTrack(t);
  }
  setMode("snapshot");
  setPhase("snapshot");
  $("askbar").hidden = false;
  renderCard();
}

async function ask(question) {
  if (S.busy) return;
  question = (question || "").trim();
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw) return toast("The camera isn't ready yet.");
  hush();
  S.busy = true;
  app.dataset.busy = "true";
  updateStatus();
  // freeze the frame being asked about
  const ref = tracker.ref();
  const shot = snapGrabber.grab(video, vw, vh, ref);
  frozen.width = shot.w;
  frozen.height = shot.h;
  frozen.getContext("2d").drawImage(shot.canvas, 0, 0);
  frozen.hidden = false;
  S.frozen = true;
  S.frozenRef = ref;
  marks.clear();
  marks.gray = () => grayOf(frozen);
  S.steps = [];
  renderCard();
  if (question) caption("user", question, false);
  try {
    const image = await snapGrabber.jpeg();
    let answer;
    if (MOCK) {
      await new Promise((r) => setTimeout(r, 900));
      const res = await fetch(safePath(params.get("answer")) || "mock/mock-response.json", { cache: "no-store" });
      answer = { ...normAnswer(await res.json(), "gemini"), provider: "mock" };
    } else {
      answer = await api("/api/ask", {
        method: "POST",
        body: JSON.stringify({ image, width: shot.w, height: shot.h, question, history: S.history, lang: navigator.language, provider: params.get("provider") || undefined }),
      });
    }
    showAnswer(answer, question);
  } catch (err) {
    if (err.status === 401) return codeRejected();
    const msg = err.status === 429 ? `Too many questions for now. Try again in ${Math.ceil((err.retryAfter || 60) / 60)} min.` : err.status === 413 ? "That photo was too big." : `Couldn't get an answer: ${err.message}`;
    banner("error", msg, 6000);
    unfreeze();
  } finally {
    S.busy = false;
    app.dataset.busy = "false";
    updateStatus();
  }
}

function showAnswer(a, question) {
  S.history.push({ q: question || "(no question)", a: a.say || "" });
  if (S.history.length > 4) S.history.shift();
  if (a.say) {
    caption("model", a.say, false);
    say(a.say, navigator.language);
  }
  S.caution = a.caution;
  if (a.need_view) {
    banner("need_view", a.need_view, 8000);
  } else if (a.caution) banner("caution", a.caution, 9000);
  else banner(null);
  S.steps = a.steps;
  S.current = 0;
  S.done = false;
  // nothing to show on this frame (or it needs another view): back to the live camera
  if (!S.steps.length || a.need_view) unfreeze();
  showSnapshotMarks();
  renderCard();
}

/** In snapshot mode, the current step's marks (on the frozen frame, or followed on the live video) */
function showSnapshotMarks() {
  marks.clear();
  const step = S.steps[S.current];
  if (!step || S.done) return;
  const ref = S.frozenRef;
  for (const spec of step.marks || []) {
    const m = marks.add(spec, { ref, step: S.current + 1, follow: !S.frozen });
    void m;
  }
}

/** Back to the live video, the marks following the things they were put on */
function unfreeze() {
  if (!S.frozen) return;
  S.frozen = false;
  frozen.hidden = true;
  marks.follow(S.frozenRef);
  marks.gray = null;
  renderCard();
  updateStatus();
}

let grayCache = null;
function grayOf(canvas) {
  if (grayCache?.src === canvas && grayCache.w === canvas.width) return grayCache;
  const w = 320, h = Math.round((canvas.height / canvas.width) * 320);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) gray[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
  grayCache = { src: canvas, gray, w, h };
  return grayCache;
}

// ------------------------------------------------------------------ the server

function code() {
  try {
    return localStorage.getItem(CODE_KEY) || "";
  } catch {
    return S.code || "";
  }
}
function keepCode(c) {
  S.code = c;
  try {
    if (c) localStorage.setItem(CODE_KEY, c);
    else localStorage.removeItem(CODE_KEY);
  } catch {
    /* private mode: kept for this visit */
  }
}

async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(path, { ...opts, headers: { "content-type": "application/json", "x-access-code": code() || S.code || "", ...(opts.headers || {}) } });
  } catch {
    throw Object.assign(new Error(navigator.onLine ? "Couldn't reach the server." : "You're offline."), { status: 0 });
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    throw Object.assign(new Error(data?.message || data?.error || `HTTP ${res.status}`), { status: res.status, code: data?.error, retryAfter: data?.retryAfter });
  }
  return data;
}

function codeRejected() {
  keepCode("");
  endLive();
  stopEverything();
  setPhase("idle");
  $("code-row").hidden = false;
  showStartError("That access code didn't work. Check the link you were sent.", true);
}

/** Only same-site paths for ?script= and ?answer= */
function safePath(p) {
  if (!p) return null;
  return /^\/?[\w\-./]+\.json$/.test(p) && !p.includes("..") ? p : null;
}

// ------------------------------------------------------------------ start and stop

function showStartError(text, isError = true) {
  const e = $("start-error");
  e.textContent = text;
  e.hidden = !text;
  e.style.color = isError ? "" : "#c8cdd5";
}

async function start(mode) {
  showStartError("");
  $("btn-start").disabled = true;
  const typed = $("code-input").value.trim();
  if (typed) keepCode(typed);
  try {
    // in the tap, before anything waits: iPhone allows sound only from a tap
    const unlocking = sound.unlock().catch(() => {});
    const wantMic = mode === "live" && MOCK !== "live";
    const opening = stream ? Promise.resolve(stream) : openCamera({ audio: wantMic });
    const checking = MOCK ? Promise.resolve({ live: true }) : api("/api/session");
    const [s, session] = await Promise.all([opening, checking, unlocking]).then(([a, b]) => [a, b]);
    stream = s;
    if (s.micError && wantMic) toast("No microphone access, so you'll need to type (snapshot mode).", 5000);
    video.srcObject = stream;
    await video.play().catch(() => {});
    await new Promise((r) => (video.videoWidth ? r() : video.addEventListener("loadedmetadata", r, { once: true })));
    marks.setImageSize(video.videoWidth, video.videoHeight);
    if (!stopFrames) stopFrames = onEveryFrame(video, onFrame);
    keepAwake(true);
    $("code-row").hidden = true;
    if (!tracker.ready) toast("Tracking didn't load, so marks won't follow the camera.", 4000);
    const live = mode === "live" && session.live !== false && !(s.micError && !MOCK);
    if (mode === "live" && !live) toast(session.live === false ? "Live mode isn't set up on this server; using snapshot mode." : "Using snapshot mode.", 4000);
    if (live) await startLive();
    else startSnapshot();
  } catch (err) {
    stopEverything();
    setPhase("idle");
    if (err.status === 401) {
      $("code-row").hidden = false;
      keepCode("");
      showStartError(code() || typed ? "That access code didn't work." : "Enter your access code to start.");
    } else if (err.status === 429) showStartError("Too many tries for now. Wait a few minutes.");
    else if (err.code === "camera_denied") showStartError("showme needs the camera. Allow it in your browser's settings for this site, then tap Start.");
    else if (err.code === "no_camera_api") showStartError(err.message);
    else if (err.code === "camera_failed") showStartError(`The camera didn't start (${err.message}).`);
    else showStartError(err.message || String(err));
  } finally {
    $("btn-start").disabled = false;
  }
}

// keep the screen on while the camera's up (a phone dimming mid-step is the worst time)
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && !wakeLock && navigator.wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => (wakeLock = null));
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    /* not allowed here */
  }
}

function stopEverything() {
  keepAwake(false);
  clearTimeout(S.sessionTimer);
  hush();
  stopFrames?.();
  stopFrames = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  video.srcObject = null;
  frozen.hidden = true;
  S.frozen = false;
  marks.clear();
  banner(null);
  $("askbar").hidden = true;
  $("card").hidden = true;
}

function end() {
  endLive();
  stopEverything();
  S.steps = [];
  S.done = false;
  S.caution = null;
  setPhase("idle");
}

// ------------------------------------------------------------------ wiring

$("btn-start").addEventListener("click", () => start(S.mode));
$("btn-start-snapshot").addEventListener("click", () => {
  setMode("snapshot");
  start("snapshot");
});
$("code-input").addEventListener("keydown", (e) => e.key === "Enter" && start(S.mode));
$("btn-end").addEventListener("click", end);
$("btn-mode").addEventListener("click", () => {
  if (S.mode === "live") {
    endLive();
    startSnapshot();
  } else {
    unfreeze();
    S.liveFailures = 0;
    if (!stream?.getAudioTracks().length && !MOCK) {
      // live needs the mic: ask for it now
      const old = stream;
      openCamera({ audio: true })
        .then((s) => {
          stream = s;
          video.srcObject = s;
          old?.getTracks().forEach((t) => t.stop());
          return startLive();
        })
        .catch((err) => toast(`Live mode needs the mic (${err.message}).`));
    } else startLive();
  }
});
$("btn-mic").addEventListener("click", () => {
  S.micMuted = !S.micMuted;
  $("btn-mic").setAttribute("aria-pressed", String(S.micMuted));
  $("btn-mic").setAttribute("aria-label", S.micMuted ? "Unmute the mic" : "Mute the mic");
  updateStatus();
});
$("btn-next").addEventListener("click", () => {
  if (S.done) {
    S.steps = [];
    S.done = false;
    S.caution = null;
    marks.clear();
    renderCard();
    if (S.mode === "snapshot") unfreeze();
    return;
  }
  const last = S.current === S.steps.length - 1;
  celebrate();
  goToStep(S.current + 1, { tellModel: true, why: last ? "tapped Done" : "tapped Next" });
});
$("btn-back").addEventListener("click", () => {
  if (S.done) goToStep(S.steps.length - 1, { tellModel: true, why: "tapped Back" });
  else goToStep(S.current - 1, { tellModel: true, why: "tapped Back" });
});
$("btn-live").addEventListener("click", unfreeze);
$("askbar").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = $("ask-input").value;
  $("ask-input").value = "";
  $("ask-input").blur();
  if (S.mode === "live" && client?.ready) {
    client.sendText(q);
    caption("user", q, false);
  } else ask(q);
});

// hold to talk (snapshot mode)
let listener = null;
const hold = $("btn-hold");
hold.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  if (S.busy || listener) return;
  hush();
  try {
    listener = new Listener({ lang: navigator.language, onPartial: (t) => caption("user", t, false) });
    listener.start();
    hold.classList.add("held");
    hold.setPointerCapture?.(e.pointerId);
  } catch (err) {
    listener = null;
    toast(err.message);
  }
});
const release = async () => {
  if (!listener) return;
  const l = listener;
  listener = null;
  hold.classList.remove("held");
  const text = await l.stop();
  if (text) ask(text);
  else toast("Didn't catch that. Hold the mic while you talk, or type.");
};
hold.addEventListener("pointerup", release);
hold.addEventListener("pointercancel", release);

window.addEventListener("offline", () => banner("error", "You're offline."));
window.addEventListener("online", () => $("banner").dataset.kind === "error" && banner(null));
window.addEventListener("resize", layoutBottom);
document.addEventListener("visibilitychange", () => {
  // a session left running in the background costs money and can't see anything useful
  if (document.hidden && S.mode === "live" && client) endLive("Paused while showme was in the background. Tap Start to carry on.");
  if (!document.hidden && stream) keepAwake(true);
});

// the draw loop: marks follow the tracker, the buddy follows the marks
function draw(now) {
  marks.frame(now);
  buddy.frame(S.phase === "idle" ? null : marks.lead(), now);
  updateStatus();
  if (DEBUG) {
    const t = tracker.stats;
    $("debug").textContent = `pts ${t.points} good ${t.good} in ${t.inliers} q ${(t.quality || 0).toFixed(2)} ${(t.ms || 0).toFixed(1)}ms fails ${t.fails}\n` + marks.marks.map((m) => `#${m.id} ${m.kind} ${m.state} c${m.conf.toFixed(2)} loc${tracker.anchors.get(m.anchor)?.local ?? "-"}`).join("\n");
  }
  requestAnimationFrame(draw);
}
requestAnimationFrame(draw);

// first open
(function init() {
  const fromLink = params.get("code");
  if (fromLink) {
    keepCode(fromLink);
    params.delete("code");
    const q = params.toString();
    history.replaceState(null, "", location.pathname + (q ? `?${q}` : "") + location.hash);
  }
  $("code-row").hidden = !!MOCK || !!code();
  $("debug").hidden = !DEBUG;
  $("status").dataset.demo = MOCK ? "true" : "";
  setMode(S.mode);
  setPhase("idle");
  if (MOCK) $("btn-start").textContent = MOCK === "live" ? "Start the live demo" : "Start the snapshot demo";
  if (MOCK === "1") setMode("snapshot");
})();
