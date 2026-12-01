// showme: the phone side. Live mode (Gemini Live: voice both ways, 1 frame a second, tool calls that draw) with
// snapshot mode as its fallback (one photo, one answer). See README.md for how it fits together.
//
// Phases: idle → connecting → live (listening | talking) ⇄ reconnecting; snapshot; ended; error.
import { Buddy } from "./buddy.js";
import { checkShot, FrameGrabber, onEveryFrame, openCamera, openMic, spotShot } from "./camera.js";
import { drawArt } from "./artist.js";
import { buildModel } from "./builder.js";
import { Models3D } from "./model3d.js";
import { Sound } from "./audio.js";
import { normAnswer, normLabels, normLiveSteps, normMarks, normNote, normSketch } from "./lib/norm.js";
import { LiveClient } from "./live.js";
import { MarkLayer } from "./marks.js";
import { MockLive } from "./mock-live.js";
import { canListen, hush, Listener, say, sayAndWait } from "./speech.js";
import { ClaudeLive } from "./claude-live.js";
import { Tracker } from "./tracker.js";
import { CLAUDE_MODELS, claudeChoice, EFFORTS, effectiveLang, introSeen, isModelName, JOBS, LANGUAGES, loadSettings, markIntroSeen, saveSettings, VOICES } from "./settings.js";
import { ago, clearTasks, deleteTask, getTask, listTasks, newTaskId, saveTask } from "./history.js";
import { renderCard as renderShareCard, shareFile, toBlob } from "./sharecard.js";
import { canRecord, clipName, Recorder } from "./recorder.js";
import { ARView, arSupported } from "./xr.js";
import { cleanVerdict, judge, newJudge, recap, rulesFor } from "./lib/verdict.js";
import { Talk } from "./talk.js";
import { Pointer } from "./pointing.js";
import { formatDollars, Meter } from "./cost.js";
import { isSmall } from "./lib/pointing.js";
import { FingerPad } from "./fingerpad.js";
import { describeDrawing, hitTest } from "./lib/finger.js";
import { FINGER } from "./lib/markshape.js";
import { toImage, toScreen } from "./lib/cover.js";
import { Hands } from "./hands.js";
import { Outliner } from "./outline.js";
import { xf } from "./lib/surface.js";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const MOCK = params.get("mock"); // "1" (snapshot answers) or "live" (a scripted live session)
// ?demo=1: the demo (for the clip): no debug anything, the best voice, a big card and captions, and a clip recorded
// from the task's start to its recap
const DEMO = params.has("demo");
const DEBUG = !DEMO && (params.has("debug") || loadSettings().debug);
const LAG_MS = Number(params.get("lag")) || 600; // a frame is only "seen" this long after it's sent (a real model takes longer than this to answer about one)
const FRAME_MS = 1000; // one frame a second to the model (its limit)
const IDLE_PAUSE_MS = 20000; // nothing happening this long: stop sending frames and checking
const TASK_PAUSE_MS = 120000; // (the same while a step is open: you're probably off doing it, so it keeps watching)
const NO_TASK_PAUSE_MS = 6000; // no task (and nobody talking) this long: the same
const TRACK_MIN_MS = 32; // the tracker at 30 frames a second at most
const CODE_KEY = "showme:code";
const LOST_CONF = 0.42;
// when to check the open step (Claude): something changed round the target, then it's held still this long; again
// soon after an unsure "done"; and now and then anyway (in case the tracker missed it)
const CHECK = { change: 14, moving: 12, still: 5, settleMs: 600, confirmMs: 1200, backupMs: Number(params.get("checkms")) || 4500, backupNoMarkMs: 3000, gapMs: 900,
  handHereMs: 350, handAwayMs: 300, coveredMaxMs: 12000 }; // (your hand at the target this long, then away this long: look now; while it covers the target, no look, for a while at most)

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
  task: null, // the task being done, as kept in history
  judge: null, // how the open step's checks are going (lib/verdict.js)
  wrong: null, // what's off, when the last check found a mistake (the card turns orange)
  fixes: 0, // mistakes caught and fixed in this task
  recap: "",
  lastUser: "", // what the user said last (a task's question)
  timings: {}, // the last turn's and the last check's, for ?debug=1
  settings: loadSettings(),
};

let stream = null;
let client = null;
let stopFrames = null;
const sound = new Sound();
const tracker = new Tracker();
const grabber = new FrameGrabber({ stamp: params.get("stamp") !== "0" });
const snapGrabber = new FrameGrabber({ longSide: 1024, quality: 0.8, stamp: false });
// what this session costs, roughly (public/cost.js)
const meter = new Meter();
// finding targets precisely: a second, close-up look at small ones; "Not there"; a lost mark found again
const pointer = new Pointer({
  api: (path, opts) => api(path, opts),
  provider: () => (MOCK || S.ar ? null : S.server?.pointing?.provider || null),
  choice: () => claudeChoice(S.settings, "point"),
});
pointer.onPassed = (t) => {
  S.timings.point = t;
  for (const p of t.passes) meter.call(p);
};

const bounds = () => {
  const r = overlay.getBoundingClientRect();
  return { width: r.width, height: r.height, ...insets() };
};
function insets() {
  const top = $("top").getBoundingClientRect().bottom || 0;
  let bottom = 16;
  for (const id of ["card", "askbar", "talk"]) {
    const n = $(id);
    const r = n.getBoundingClientRect();
    if (!n.hidden && r.height > 0) bottom = Math.max(bottom, window.innerHeight - r.top + 8);
  }
  return { top, bottom };
}

const marks = new MarkLayer({ svg: overlay, labels: $("labels"), tracker, safe: insets, onLost: repoint });
const buddy = new Buddy(overlay, bounds, { onFly: (dx, ms) => sound.whoosh(dx, ms), onLand: () => sound.land() });
// (a new mark draws itself in once the buddy has flown to it)
marks.drawDelay = (sx, sy) => buddy.delayFor(sx, sy);
// (the artist's drawing finished: the buddy says so, and a chime)
marks.onArtDone = () => {
  buddy.say("Done", 1400);
  buddy.react("hop");
  sound.chime();
};
// 3D models (model3d.js), each in its mark's square; a model's mark cleared (the eraser, a new task) lets it go
const models = new Models3D({
  canvas: $("models"),
  labels: $("model-labels"),
  root: app,
  pad: $("pad"),
  sound,
  reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
  onTapPart: (md, part) => tapPart(md, part),
  onBuilt: (md) => modelBuilt(md),
});
marks.onClear = (m) => models.remove(m);

// (Settings → "Hands and outlines" off, or ?hands=off / ?outline=off, and they're not loaded, or not used once they are)
const hands = new Hands({ mode: params.get("hands") ?? (S.settings.vision === false ? "off" : null) });
const outliner = new Outliner({ mode: params.get("outline") ?? (S.settings.vision === false ? "off" : null) });
const visionOn = (which) => !!params.get(which) || S.settings.vision !== false;
marks.occlude(buddy.wrap);
window.__showme = { S, marks, buddy, tracker, grabber, sound, meter, hands, outliner, models, get client() { return client; }, get talk() { return talk; } };

// ------------------------------------------------------------------ ui helpers

function setPhase(phase) {
  S.phase = phase;
  app.dataset.phase = phase;
  updateStatus();
}

function setMode(mode) {
  S.mode = mode;
  app.dataset.mode = mode;
  $("menu-mode").textContent = mode === "live" ? "Switch to snapshot" : "Switch to live";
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
    const t = talkState();
    if (t === "listening") [text, tone] = ["Listening", "live"];
    else if (t === "speaking") [text, tone] = ["Talking", "talking"];
    else if (t === "thinking") [text, tone] = ["Thinking…", "busy"];
    else if (t === "armed") [text, tone] = ["Just talk", "live"];
    else if (framesPaused()) [text, tone] = ["Paused", ""];
    else [text, tone] = [S.settings.talk === "hold" ? "Hold to talk" : S.settings.talk === "free" ? "Hands-free paused" : "Tap to talk", "live"];
    // (tap mode, listening: how to send it; shorter where the long one doesn't fit: below)
    if (t === "listening" && talk.mode() === "tap") text = S.shortListen ? "Tap to send" : "Listening · tap to send";
  } else if (S.phase === "snapshot") [text, tone] = S.busy ? ["Looking…", "busy"] : ["Snapshot", ""];
  else if (S.phase === "ended") [text, tone] = ["Ended", ""];
  else if (S.phase === "error") [text, tone] = ["Something's wrong", "bad"];
  if (el.dataset.text !== text) {
    $("status-text").textContent = text;
    el.dataset.text = text;
    // (it doesn't fit in its pill on this screen: the short one, from now on)
    const st = $("status-text");
    if (text === "Listening · tap to send" && st.scrollWidth > st.clientWidth + 1) {
      S.shortListen = true;
      text = "Tap to send";
      st.textContent = text;
      el.dataset.text = text;
    }
  }
  el.dataset.tone = tone;
  // (thinking, too, while it waits on the artist's next stroke)
  buddy.setMode(S.busy || S.thinking || marks.pen?.waiting ? "thinking" : sound.playing || S.saying || S.mockTalking ? "talking" : talk.active ? "listening" : "idle");
  const btn = $("btn-talk");
  const state = S.mode === "live" && S.phase === "live" ? talkState() : "off";
  if (btn.dataset.state !== state) {
    btn.dataset.state = state;
    app.dataset.talk = state;
    btn.setAttribute("aria-pressed", String(state === "listening"));
    btn.setAttribute("aria-label", S.settings.talk === "free" ? (talk.armed ? "Hands-free is on: tap to pause it" : "Tap to listen hands-free") : S.settings.talk === "hold" ? "Hold to talk" : state === "listening" ? "Tap to send" : "Tap to talk");
  }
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
    layoutBottom();
    return;
  }
  b.dataset.kind = kind;
  $("banner-text").textContent = text;
  b.hidden = false;
  layoutBottom();
  if (ms) bannerTimer = setTimeout(() => banner(null), ms);
}

// captions: what the user said (dim) and what showme said (bright), fading a while after each turn
const caps = { user: "", model: "", userTimer: 0, modelTimer: 0, lastModel: "" };
function caption(who, text, append = true) {
  const el = $(who === "user" ? "cap-user" : "cap-model");
  const joiner = append && /[.!?]$/.test(caps[who]) && /^[^\s.,!?]/.test(text) ? " " : "";
  caps[who] = append ? (caps[who] + joiner + text).replace(/\s+/g, " ") : text;
  if (who === "model") {
    if (!append) S.voice = null;
    caps.shown = caps.model;
    renderModelCaption(true);
  } else {
    // keep the end of a long one
    el.textContent = (caps.user.length > 110 ? "…" + caps.user.slice(-108) : caps.user).trim();
  }
  el.classList.remove("faded");
  clearTimeout(caps[`${who}Timer`]);
  caps[`${who}Timer`] = setTimeout(() => el.classList.add("faded"), who === "user" ? 5000 : 7000);
}
function endCaption(who) {
  if (who === "model") caps.lastModel = caps.model;
  caps[who] = "";
}

/** What showme says, big, two lines at most: the part being spoken, each word lit as it's said (by the phone's voice's
 *  word timings, or by how far the streamed voice has played) */
function renderModelCaption(force = false) {
  const el = $("cap-model");
  // (what's on screen stays after the turn's over, while it's still being said)
  const text = (caps.shown || "").trim();
  const said = spokenChars(text.length);
  if (!force && said === caps.saidShown && text === caps.textShown) return;
  caps.saidShown = said;
  caps.textShown = text;
  // (a 3D model's part lights up as its name's said)
  if (models.items.size) models.say(said != null ? text.slice(0, said) : text);
  const words = [...text.matchAll(/\S+/g)].map((m) => ({ w: m[0], a: m.index, b: m.index + m[0].length }));
  if (!words.length) return (el.textContent = "");
  // the window: from the start of the sentence being said; with no telling how far it's got, the last ~130 characters
  let from = 0;
  if (said != null) {
    for (let i = 0; i < words.length; i++) {
      if (words[i].a > said) break;
      if (i > 0 && /[.!?]$/.test(words[i - 1].w)) from = i;
    }
    while (from < words.length - 1 && text.length - words[from].a > 130 && words[from].a < said - 60) from++;
  } else while (from < words.length - 1 && text.length - words[from].a > 130) from++;
  el.textContent = "";
  for (const [i, w] of words.slice(from).entries()) {
    const span = document.createElement("span");
    span.textContent = (i ? " " : "") + w.w;
    if (said != null) span.className = w.b <= said ? "said" : w.a <= said ? "now" : "next";
    el.appendChild(span);
  }
}

/** How much of what showme's saying has been said (characters), or null when there's no telling (it's shown whole) */
function spokenChars(total) {
  const v = S.voice;
  if (!v) return null;
  if (v.kind === "words") return v.char;
  if (v.kind === "audio" && sound.ctx) {
    // (the streamed voice: as far through what's been sent as it's played)
    const end = Math.max(sound.next, v.start + 0.05);
    if (sound.ctx.currentTime >= end && !sound.playing) return total;
    return Math.round(total * Math.min(1, Math.max(0, (sound.ctx.currentTime - v.start) / (end - v.start))));
  }
  return null;
}

// ------------------------------------------------------------------ the step card

function renderCard() {
  const card = $("card");
  const n = S.steps.length;
  marks.focusStep = n && !S.done ? S.current + 1 : 0;
  marks.wrongStep = S.wrong && !S.done ? S.current + 1 : 0;
  if (!n) {
    card.hidden = true;
    layoutBottom();
    return;
  }
  card.hidden = false;
  card.classList.toggle("all-done", S.done);
  card.classList.toggle("wrong", !!S.wrong && !S.done);
  $("step-note").textContent = S.wrong && !S.done ? S.wrong : "";
  $("step-note").hidden = !(S.wrong && !S.done);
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
    $("step-text").textContent = S.recap || (n === 1 ? S.steps[0].text : "That's everything. Ask about something else any time.");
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
  $("next-text").textContent = S.done ? "Close" : S.current === n - 1 ? "Done" : "Next";
  $("btn-live").hidden = !(S.mode === "snapshot" && S.frozen);
  $("btn-share").hidden = !S.done;
  $("btn-repeat").hidden = S.done || S.mode !== "live";
  layoutBottom();
}

/** Where the captions go: just above the card and the talk button; or, when those are tall enough that the captions
 *  would sit over the middle of the view (where the thing you're looking at is), at the top, under the top bar and
 *  any banner. Measured again whenever the card, the button or a banner changes size (watchLayout). */
function layoutBottom() {
  cancelAnimationFrame(layoutBottom.raf);
  layoutBottom.raf = requestAnimationFrame(() => {
    const { top, bottom } = insets();
    app.style.setProperty("--above-card", `${bottom}px`);
    const b = $("banner");
    const under = Math.max(top, !b.hidden && b.offsetHeight ? b.getBoundingClientRect().bottom : 0);
    app.style.setProperty("--caps-top", `${Math.round(under + 8)}px`);
    // (the captions, two lines and what you said, are about 130 px; their top would be above the middle: at the top)
    const sideways = matchMedia("(orientation: landscape) and (max-height: 520px)").matches;
    const atTop = !sideways && S.mode === "live" && innerHeight - bottom - 130 < innerHeight * 0.46;
    if (app.dataset.capsTop !== String(atTop)) app.dataset.capsTop = String(atTop);
  });
}
/** The captions' place, measured again whenever what's under or over them changes size */
function watchLayout() {
  if (typeof ResizeObserver !== "function") return;
  const ro = new ResizeObserver(() => layoutBottom());
  for (const id of ["card", "talk", "askbar", "banner", "top"]) if ($(id)) ro.observe($(id));
}

function celebrate() {
  const card = $("card");
  card.classList.remove("completed");
  void card.offsetWidth;
  card.classList.add("completed");
  // a green flash round the screen, and a tick by the pen at what was done, and a word from the buddy
  S.celebrated = (S.celebrated || 0) + 1;
  buddy.say("Nice!");
  buddy.react("hop");
  const flash = $("flash");
  flash.classList.remove("on");
  void flash.offsetWidth;
  flash.classList.add("on");
  const m = currentMark();
  if (m?.shown && m.state === "ok" && S.mode === "live") {
    const map = marks.map();
    const [u, v] = [m.u + 26 / (map.iw * map.scale), m.v - 30 / (map.ih * map.scale)];
    const tick = marks.add({ kind: "sketch", x: u, y: v, shapes: [{ kind: "tick", points: [[u, v]] }] }, { ref: tracker.tw ? tracker.ref() : null, step: -1, immediate: true });
    tick.g.classList.add("tick-done");
    setTimeout(() => marks.clear((x) => x === tick), 1300);
  }
  sound.chime();
  navigator.vibrate?.(30);
}

/** Move to step index i (0-based); `tellModel`: the user did it, so the model hears about it */
function goToStep(i, { tellModel = false, why = "" } = {}) {
  const n = S.steps.length;
  if (!n) return;
  const was = S.current;
  S.pendingDone = null;
  S.judge = newJudge(performance.now());
  S.wrong = null;
  if (i >= n) {
    S.done = true;
    S.current = n - 1;
    marks.clear(() => true, { as: "done" });
  } else {
    S.done = false;
    S.current = Math.max(0, i);
    if (S.current !== was) marks.clear((m) => m.step !== S.current + 1 && m.step !== 0, { as: S.current > was ? "done" : "" });
  }
  if (S.mode === "snapshot") showSnapshotMarks();
  renderCard();
  if (S.task) {
    S.task.reached = S.done ? S.steps.length : S.current;
    S.task.done = S.done;
    keepTask();
  }
  if (tellModel && S.mode === "live" && client?.ready) {
    if (S.done) client.sendText(`[phone] The user marked the last step done (${why}). The procedure is finished.`);
    else client.sendText(`[phone] The user ${why}. Now on step ${S.current + 1} of ${n}: "${S.steps[S.current].text}". Say it briefly and call point_at for it.`);
  }
}

// ------------------------------------------------------------------ tool calls (live)

function handleTool({ id, name, args }) {
  S.lastActivity = performance.now();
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
      S.judge = newJudge(performance.now());
      S.wrong = null;
      S.fixes = 0;
      S.misses = {};
      S.shownFor = null;
      S.recap = "";
      marks.clear();
      renderCard();
      startTask({ mode: "live", question: S.lastUser, steps });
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
      const action = S.steps[step - 1]?.action || "";
      for (const [i, spec] of specs.entries()) Object.assign(spec, { action, num: specs.length > 1 ? i + 1 : 0 });
      // the step's marks that are already up glide to their new places; the rest are drawn
      // (a note or a sketch on the step stays: it's not what's being pointed at)
      const pointing = (m) => m.kind === "arrow" || m.kind === "circle" || m.kind === "box";
      const had = marks.marks.filter((m) => m.step === step && pointing(m) && !m.g.classList.contains("leaving"));
      const reuse = had.slice(0, specs.length).filter((m, i) => m.kind === specs[i].kind && !m.pin);
      marks.clear((m) => (m.step === step || m.step === 0 || step === 0) && pointing(m) && !reuse.includes(m));
      const placed = specs.map((spec, i) => (reuse[i] ? (marks.move(reuse[i], spec, frame?.ref ?? null), reuse[i]) : marks.add(spec, { ref: frame?.ref ?? null, step })));
      for (const m of placed) if ((m.kind === "circle" || m.kind === "box") && !reuse.includes(m)) traceOutline(m);
      marks.setDim(false);
      if (frame) lookAgain(placed, frame.id);
      if (S.task && !S.task.shot && specs.length) setTimeout(() => takeShot().then((shot) => S.task && !S.task.shot && shot && ((S.task.shot = shot), keepTask())), 600);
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
        const hidden = marks.marks.some((m) => m.step === step && m.anchor && (tracker.coveredAt(m.anchor, seen?.ref) === true || handOverTarget(m, seen?.time, seen?.ref)));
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
    case "step_check": {
      // (Gemini Live's verdicts go through the same rules as Claude's checks)
      const d = onCheck({ ...args, frame: Number.isFinite(Number(args.frame)) ? grabber.pick(Number(args.frame), LAG_MS)?.id : grabber.pick(undefined, LAG_MS)?.id });
      return { ok: true, decision: d.action, ...(d.action === "wait" ? { note: d.why } : {}) };
    }
    case "need_view": {
      banner("need_view", String(args.instruction || "Show me more of it.").slice(0, 140));
      buddy.react("shrug");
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
    case "write": {
      // a few words in showme's hand by something, with an arrow to it
      const note = normNote(args, "gemini");
      if (!note) return { ok: false, error: "a note needs text and a point, at: [y, x] in 0-1000" };
      const frame = grabber.pick(Number(args.frame), LAG_MS);
      const step = Number.isFinite(Number(args.step)) ? Math.round(Number(args.step)) : S.steps.length ? S.current + 1 : 0;
      marks.add(note, { ref: frame?.ref ?? null, step });
      marks.setDim(false);
      return { ok: true, frame_id: frame?.id ?? null };
    }
    case "label": {
      // several things named at once ("what are all these ports?"), laid out together; they replace the last set
      const list = normLabels(args.labels, "gemini");
      if (!list.length) return { ok: false, error: "no labels: each needs text and at: [y, x] in 0-1000" };
      const frame = grabber.pick(Number(args.frame), LAG_MS);
      const step = Number.isFinite(Number(args.step)) ? Math.round(Number(args.step)) : 0;
      marks.clear((m) => !!m.spec.tag);
      marks.addTags(list, { ref: frame?.ref ?? null, step });
      marks.setDim(false);
      return { ok: true, frame_id: frame?.id ?? null, labelled: list.length };
    }
    case "build_model": {
      // a 3D model of a real thing, to show how it works or what's inside it: built by the builder, a part at a time
      if (!builders()) return { ok: false, error: "there's no builder on the server" };
      const subject = String(args.subject || "").replace(/\s+/g, " ").trim().slice(0, 300);
      if (!subject) return { ok: false, error: "a model needs a subject: what to build" };
      const frame = grabber.pick(Number(args.frame), LAG_MS);
      const step = Number.isFinite(Number(args.step)) ? Math.round(Number(args.step)) : S.steps.length ? S.current + 1 : 0;
      const said = (v, n) => String(v || "").replace(/\s+/g, " ").trim().slice(0, n);
      startModel({ subject, focus: said(args.focus, 200), at: args.at, show: said(args.show, 200), target: said(args.target, 100) }, frame, step);
      marks.setDim(false);
      return { ok: true, building: subject, note: "it's being built on their screen now, part by part; you'll get a [phone] built note with its parts when it's done" };
    }
    case "xray": {
      // an X-ray of a thing in front of them: its insides, built by the builder, showing through it, lined up on it
      if (!builders()) return { ok: false, error: "there's no builder on the server" };
      const subject = String(args.subject || "").replace(/\s+/g, " ").trim().slice(0, 300);
      const box = Array.isArray(args.box) && args.box.length >= 4 ? args.box.slice(0, 4).map(Number) : null;
      if (!subject || !box?.every(Number.isFinite)) return { ok: false, error: "an X-ray needs what it is and its box in the frame" };
      const b = [Math.min(box[0], box[2]), Math.min(box[1], box[3]), Math.max(box[0], box[2]), Math.max(box[1], box[3])].map((n) => Math.min(1000, Math.max(0, n)));
      if (b[2] - b[0] < 20 || b[3] - b[1] < 20) return { ok: false, error: "that box is too small to X-ray" };
      const frame = grabber.pick(Number(args.frame), LAG_MS);
      startModel({ subject, xray: b }, frame, S.steps.length ? S.current + 1 : 0);
      marks.setDim(false);
      return { ok: true, xray: subject, note: "its insides are appearing through it on their screen now; you'll get a [phone] built note with its parts when it's done" };
    }
    case "model_view": {
      // the model or X-ray on their screen shown differently: pulled apart (an X-ray's insides out of the real thing),
      // put back, turned round, spun, brought closer
      const done = models.view(String(args.do || ""));
      return done ? { ok: true, shown: done } : { ok: false, error: "there's no model on their screen to show differently" };
    }
    case "draw": {
      // a sketch round something: lines, arrows, curves, a loop or a box, a tick, a cross, an underline, a highlight;
      // and a drawing of something with a subject, which the artist draws (startArt)
      const sketch = normSketch(args.shapes, "gemini");
      if (!sketch) return { ok: false, error: "nothing to draw: shapes need a kind and points, [y, x] in 0-1000" };
      const frame = grabber.pick(Number(args.frame), LAG_MS);
      const step = Number.isFinite(Number(args.step)) ? Math.round(Number(args.step)) : S.steps.length ? S.current + 1 : 0;
      // (two of the artist's drawings at a time at most: each is a model call of its own)
      const asked = artists() ? sketch.shapes.filter((sh) => sh.kind === "drawing" && sh.subject) : [];
      const art = asked.slice(0, 2);
      const rest = sketch.shapes.filter((sh) => !asked.includes(sh));
      if (rest.length) marks.add({ ...sketch, x: rest[0].points[0][0], y: rest[0].points[0][1], shapes: rest }, { ref: frame?.ref ?? null, step });
      for (const sh of art) startArt(sh, frame, step);
      marks.setDim(false);
      return { ok: true, frame_id: frame?.id ?? null, drawn: rest.length, ...(art.length ? { drawing: art.length, note: "the artist is drawing it now, in the box you gave: it takes a little while" } : {}) };
    }
    default:
      return { ok: false, error: `unknown tool ${name}` };
  }
}

// ------------------------------------------------------------------ 3D models

/** Whether there's a builder to make a 3D model (the server's, or the scripted demo's canned one) */
const builders = () => MOCK === "live" || !!S.server?.builder;

/** A 3D model the model asked for ({subject, focus, at: [y, x] in 0–1000, where it goes}): its square goes there (kept
 *  in view; the middle of the clear part of the screen if it didn't say), the buddy flies there, and the builder's
 *  parts are built into it one at a time as they're written (builder.js, model3d.js). With the frame they're looking
 *  at, so a model of the thing in front of them can look like it. One at a time: a new one replaces the last. */
async function startModel({ subject, focus = "", at = null, show = "", target = "", xray = null }, frame, step) {
  marks.clear((m) => !!m.model3d);
  const map = marks.map(), safe = insets();
  // (an X-ray goes on the thing itself: [y0, x0, y1, x1] 0–1000 in the frame the model saw)
  const xbox = xray ? [xray[1] / 1000, xray[0] / 1000, xray[3] / 1000, xray[2] / 1000] : null;
  let [u, v] = xbox ? [(xbox[0] + xbox[2]) / 2, (xbox[1] + xbox[3]) / 2] : Array.isArray(at) && at.length >= 2 && at.every(Number.isFinite) ? [at[1] / 1000, at[0] / 1000] : toImage(map, map.W / 2, (safe.top + map.H - safe.bottom) / 2);
  u = Math.min(0.95, Math.max(0.05, u));
  v = Math.min(0.95, Math.max(0.05, v));
  const m = marks.add({ kind: "sketch", x: u, y: v, shapes: [], model: { subject, ...(xbox ? { xray: { box: xbox } } : {}) } }, { ref: frame?.ref ?? null, step });
  const md = models.start(m, { subject, show, target, xray: !!xbox });
  if (xbox) traceXray(m);
  if (show) S.shownFor = step;
  const ctl = new AbortController();
  m.model3d.cancel = () => ctl.abort();
  S.building = (S.building || 0) + 1;
  buddy.say("Building…", 2600);
  const t0 = performance.now();
  let first = null;
  try {
    const image = MOCK ? null : await spotShot(video, { x0: 0, y0: 0, x1: 1, y1: 1 }, 640).catch(() => null);
    const info = await buildModel({
      body: { subject, focus, ...(show ? { show, target } : {}), ...(xray ? { xray } : {}), image: image || undefined, ...claudeChoice(S.settings, "build") },
      stream: apiStream,
      mock: MOCK === "live",
      rate: Number(params.get("buildrate")) || 0,
      signal: ctl.signal,
      onMeta: (meta) => models.meta(m, meta),
      onPart: (p) => {
        first ??= performance.now() - t0;
        models.push(m, p);
      },
    });
    if (info?.usage) meter.call({ provider: info.provider, model: info.model, usage: info.usage });
    S.modelLast = { subject, n: info?.n || 0, model: info?.model || "", speed: info?.usage?.speed || "", first, ms: performance.now() - t0, at: Date.now() };
    m.model3d.ended = true;
    models.end(m);
  } catch (err) {
    if (!ctl.signal.aborted) {
      console.warn("the builder couldn't build that:", err?.message || err);
      S.modelLast = { subject, error: String(err?.message || err).slice(0, 160), first, ms: performance.now() - t0, at: Date.now() };
      if (!md.parts.size) {
        marks.clear((x) => x === m);
        if (!capReached(err)) buddy.say("Couldn't build that", 2200);
      } else {
        m.model3d.ended = true;
        models.end(m);
      }
    }
  } finally {
    S.building--;
  }
}

/** A model's last part is in place: the live model's told its numbered parts, to walk them through it (each lights up
 *  as its name's said: model3d.js say) */
function modelBuilt(md) {
  S.modelsBuilt = (S.modelsBuilt || 0) + 1;
  buddy.say("Done", 1400);
  buddy.react("hop");
  sound.chime();
  const parts = models.labelsOf(md);
  if (!parts.length || S.mode !== "live" || !client?.ready) return;
  const list = parts.map((p) => `${p.n}. ${p.text}`).join(", ");
  // (an X-ray: its insides, through the real one)
  if (md.xray) {
    client.sendText(`[phone] built: your X-ray of ${md.title} is on their screen now, its insides showing through the real one, lined up on it, the main ones numbered: ${list}. Walk them through it now: name each part in that order, one short sentence each on what it does (each lights up as you say its name). Then, in one short sentence, tell them to touch any part of the real one to hear what's under their finger, or double-tap to pull its insides out. No more than 30 seconds in all.`);
    return;
  }
  // (showing them how to do a step: say how, on the model, then point at the same part on theirs)
  if (md.how) {
    const target = (md.actOn || md.parts.get(md.targetId)?.spec.label?.text || "that part").replace(/^the /i, "");
    client.sendText(`[phone] built: your 3D model of ${md.title} is on their screen now, showing how to ${md.how}: the ${target} glowing yellow and the move shown on it, over and over (its parts: ${list}). Say how in one or two short sentences, naming the ${target}, then call point_at for the ${target} on their real one, so they can do it. Then stop and let them try.`);
    return;
  }
  client.sendText(`[phone] built: your 3D model of ${md.title} is on their screen now, its key parts numbered: ${list}. Walk them through it now: name each part in that order, one short sentence each on what it does (each lights up as you say its name). No more than 30 seconds in all.`);
}

/** A part of a model tapped: what it does, said at once (the builder wrote it); tapped again, the model's asked for more */
function tapPart(md, part) {
  const now = performance.now();
  const again = S.partTap?.id === part.id && now - S.partTap.at < 8000;
  S.partTap = { id: part.id, at: now };
  S.partTaps = (S.partTaps || 0) + 1;
  navigator.vibrate?.(10);
  sound.lock?.();
  const name = part.label?.text || part.name;
  if (part.about && !again) {
    tell(`${name}: ${part.about}`);
    return;
  }
  client?.sendText(`[phone] tapped: the user tapped the ${name} of your 3D model of ${md.title}. Tell them more about it in a sentence or two: what it does and how it connects to the rest.`);
}

// ------------------------------------------------------------------ the artist's drawings

/** Whether there's an artist to draw what's asked for (the server's, or the scripted demo's canned drawings) */
const artists = () => MOCK === "live" || !!S.server?.artist;

/** A drawing the model asked for ({kind: "drawing", subject, points: two corners of its box}): its mark goes where the
 *  box is, the buddy flies there and starts sketching, and the artist's drawing (artist.js, src/artist.js) is drawn
 *  into it stroke by stroke as it comes. With a close-up of the spot, so it can pick colours that stand out on it. */
async function startArt(sh, frame, step) {
  const P = sh.points;
  // (its box: as given, at least a fair size; round its one point if it only gave one)
  let [x0, y0, x1, y1] = P.length >= 2 ? [Math.min(P[0][0], P[1][0]), Math.min(P[0][1], P[1][1]), Math.max(P[0][0], P[1][0]), Math.max(P[0][1], P[1][1])] : [P[0][0] - 0.2, P[0][1] - 0.18, P[0][0] + 0.2, P[0][1] + 0.18];
  const grow = (a, b, least) => (b - a >= least ? [a, b] : [(a + b) / 2 - least / 2, (a + b) / 2 + least / 2]);
  [x0, x1] = grow(x0, x1, 0.14);
  [y0, y1] = grow(y0, y1, 0.12);
  const box = [x0, y0, x1, y1];
  const m = marks.add({ kind: "sketch", x: (x0 + x1) / 2, y: (y0 + y1) / 2, shapes: [{ kind: "drawing", subject: sh.subject, points: [[x0, y0], [x1, y1]] }], art: { box, subject: sh.subject } }, { ref: frame?.ref ?? null, step });
  // (the viewBox it's asked to draw in: the box's shape on the screen, 1000 on its long side)
  const bw = Math.max(1, m.art.box.w), bh = Math.max(1, m.art.box.h);
  const aspect = Math.min(2.5, Math.max(0.4, bw / bh));
  const [w, h] = aspect >= 1 ? [1000, Math.round(1000 / aspect)] : [Math.round(1000 * aspect), 1000];
  const ctl = new AbortController();
  m.art.cancel = () => ctl.abort();
  S.artBusy = (S.artBusy || 0) + 1;
  buddy.say("Sketching…", 2200);
  const t0 = performance.now();
  let first = null;
  try {
    const image = MOCK ? null : await spotShot(video, { x0, y0, x1, y1 }).catch(() => null);
    const info = await drawArt({
      body: { subject: sh.subject, w, h, px: Math.round(Math.max(bw, bh)), color: sh.color || "", image: image || undefined, ...claudeChoice(S.settings, "draw") },
      stream: apiStream,
      mock: MOCK === "live",
      rate: Number(params.get("artrate")) || 0,
      signal: ctl.signal,
      onView: (v) => marks.artView(m, v),
      onElement: (el) => {
        first ??= performance.now() - t0;
        marks.artPush(m, el);
      },
    });
    if (info?.usage) meter.call({ provider: info.provider, model: info.model, usage: info.usage });
    S.artLast = { subject: sh.subject, n: info?.n || 0, model: info?.model || "", speed: info?.usage?.speed || "", first, ms: performance.now() - t0, stop: info?.stop || "", at: Date.now() };
  } catch (err) {
    if (!ctl.signal.aborted) {
      console.warn("the artist couldn't draw that:", err?.message || err);
      S.artLast = { subject: sh.subject, error: String(err?.message || err).slice(0, 160), first, ms: performance.now() - t0, at: Date.now() };
      if (!capReached(err) && !m.art.shape.strokes.length) buddy.say("My pen slipped!", 2000);
    }
  } finally {
    S.artBusy--;
    marks.artEnd(m);
  }
}

// ------------------------------------------------------------------ checking the user's work

/** The open step's first target, as its mark */
const currentMark = () => marks.marks.find((m) => m.step === S.current + 1 && (m.kind === "arrow" || m.kind === "circle" || m.kind === "box")) || null;

/** Whether the open step's target was out of the camera's view (not just under the step card, which the camera still
 *  sees past) */
const outOfFrame = (m) => m.u < -0.02 || m.u > 1.02 || m.v < -0.02 || m.v > 1.02;

/** Steps that move or change their target themselves (a basket pulled out, a plug pushed in, a knob turned): the
 *  tracker losing the target's patch then is the step being done, not the target being covered */
const STEP_MOVES = new Set(["pull", "unplug", "plug", "slide_left", "slide_right", "slide_up", "slide_down", "flip", "rotate_cw", "rotate_ccw"]);

/** Whether the tracker's word counts for the target being covered (its patch moving apart from the scene, as a hand
 *  going over it does: tracker.coveredAt; not just a patch that's hard to follow, on a plain surface or a slow
 *  phone's late frames): only when your hands aren't being found (with them, a hand over it would have shown) and
 *  the step doesn't move its target */
const trackerSaysCovered = () => !(hands.ready && visionOn("hands")) && !STEP_MOVES.has(S.steps[S.current]?.action);

/** Whether the open step's target was covered or out of view in a frame (by the tracker, or AR) */
function targetHidden(frameId) {
  const m = currentMark();
  // (no mark, or where it is isn't known since tracking broke: nothing says it's hidden)
  if (!m || m.unsure) return false;
  if (outOfFrame(m)) return true;
  if (m.pin) return m.conf < LOST_CONF;
  const sent = grabber.sent.find((f) => f.id === frameId);
  if (handOverTarget(m, sent?.time, sent?.ref)) return true;
  if (!trackerSaysCovered()) return false;
  if (m.anchor && sent?.ref) return tracker.coveredAt(m.anchor, sent.ref) === true;
  return m.state === "lost";
}

/** Whether your hand was over a target's spot in the frame taken at `time` (its tracker ref: where the target was in
 *  it). Known exactly when the hands are being found (hands.js), not just from the tracker's points going missing. */
function handOverTarget(m, time, ref) {
  if (!hands.ready || time == null) return false;
  let [u, v] = [m.u, m.v];
  if (ref && m.anchor) [u, v] = tracker.back(ref, m.u, m.v) || [u, v];
  // (the target's own spot under your hand: a hand beside it, holding the plug that's in it, doesn't hide it)
  return hands.coveredAt(time, u, v, 0.004) === true;
}

/** The same, for a frame by the tracker's ref (a check's close-up) */
function targetHiddenAt(ref) {
  const m = currentMark();
  if (!m || m.unsure) return false;
  if (outOfFrame(m)) return true;
  if (handOverTarget(m, ref?.time, ref)) return true;
  if (!trackerSaysCovered()) return false;
  if (m.anchor) return tracker.coveredAt(m.anchor, ref) === true;
  return m.state === "lost";
}

/** Say something to the user: Gemini says it in its own voice (asked to); otherwise showme's voice, with a caption */
function tell(text, note = "say") {
  if (!text) return;
  if (S.engine === "gemini") {
    client?.sendText(`[phone] ${note}: Say this to the user in one short sentence: "${text}"`);
    return;
  }
  caption("model", text, false);
  if (!(MOCK && params.get("speak") === "0")) speakText(text);
}

/** A step check's verdict ({status, what_is_off, confidence, step, frame}): what to do about it (lib/verdict.js) */
function onCheck(v) {
  if (v.usage) {
    meter.call({ provider: "claude", model: v.model, usage: v.usage });
    noteCost();
  }
  if (!S.steps.length || S.done) return { action: "none" };
  if (v.step && Number(v.step) !== S.current + 1) return { action: "none", why: "another step" };
  const now = performance.now();
  S.judge ||= newJudge(now);
  const hidden = v.ref ? targetHiddenAt(v.ref) : targetHidden(v.frame);
  // (a mistake is said out loud, and stops you: the quick checker's "wrong" (often just "not done yet", said wrongly)
  // is looked at again by the smarter model first, and only said if it agrees)
  if (S.engine === "claude" && v.status === "wrong" && !v.second && S.watch) {
    S.watch.secondAt = now + 100;
    S.lastVerdict = { ...cleanVerdict(v), action: "wait", why: "a second look first", hidden, ms: v.ms, at: now };
    return { action: "wait", why: "a second look first" };
  }
  const fixesBefore = S.judge.fixes;
  const d = judge(S.judge, v, { now, frame: v.frame ?? null, hidden, rules: rulesFor(S.settings.sensitivity) });
  S.lastVerdict = { ...cleanVerdict(v), action: d.action, hidden, ms: v.ms, at: now };
  if (S.judge.fixes > fixesBefore) S.fixes++;
  if (DEBUG) console.log("check", S.lastVerdict);
  // (a "done" it wasn't sure of: look again soon)
  if (d.action === "wait" && v.status === "done" && S.watch) S.watch.confirmAt = now + CHECK.confirmMs;
  // (a look right after you did something, your hand leaving or the thing changing, that says "not yet" (or can't
  // see it, when it isn't covered): the smarter model looks at once, as the quick one can miss a big change)
  if (d.action === "wait" && !v.second && (v.reason === "hand-left" || v.reason === "settled") && (v.status === "not_yet" || (v.status === "cant_see" && !hidden)) && S.watch) {
    S.watch.secondAt = now + 150;
    S.seconds = (S.seconds || 0) + 1;
  }
  const n = S.current + 1;
  if (d.action === "advance") {
    celebrate();
    goToStep(S.current + 1);
    if (S.engine === "claude") aboutTheStep(() => playClip("nice"));
    if (S.done) finishTask();
    else if (S.engine === "claude") client?.sendText(`[phone] next: Step ${n} is done (the phone already said "nice"). Say step ${n + 1} in one short sentence and call point_at for it.`);
    else client?.sendText(`[phone] next: Step ${n} is done. Say a quick "nice" and step ${n + 1} in one short sentence, and call point_at for it.`);
  } else if (d.action === "wrong") {
    S.wrong = d.text;
    renderCard();
    const card = $("card");
    card.classList.remove("shake");
    void card.offsetWidth;
    card.classList.add("shake");
    buddy.say("Not quite");
    buddy.react("shrug");
    navigator.vibrate?.([60, 40, 60]);
    sound.cue("wrong");
    if (S.task) {
      S.task.fixes = S.fixes;
      keepTask();
    }
    S.misses ||= {};
    S.misses[n] = (S.misses[n] || 0) + 1;
    const stuck = S.misses[n] >= 2 && S.shownFor !== n && builders();
    if (stuck) S.stuckAt = n;
    if (S.engine === "gemini") client?.sendText(stuck ? stuckNote(n, d.text) : `[phone] wrong: The user made a mistake on step ${n}: "${d.text}". Tell them exactly that in one short sentence and call point_at for the right target again.`);
    else if (stuck) {
      // (the second time on this step: not the same words again, but shown how, on a model of the thing)
      const text = d.text;
      aboutTheStep(() => {
        playClip("wrong");
        tell(text);
        client?.sendText(stuckNote(n, text));
      });
    } else {
      const text = d.text;
      aboutTheStep(() => {
        if (S.engine === "claude") playClip("wrong");
        tell(text);
      });
      const m = currentMark();
      if (S.engine === "claude" && pointer.ready && m?.label) findAgain(m, { hint: `The user made a mistake: ${d.text} Point at the right target.` });
      else client?.sendText(`[phone] wrong: The user made a mistake on step ${n}: "${d.text}". Call point_at for the right target again. Say nothing.`);
    }
  } else if (d.action === "hint") {
    client?.sendText(`[phone] hint: The user has been on step ${n} for a while without progress. Give one short, useful hint, no new steps.`);
  } else if (d.action === "show_me") {
    const label = currentMark()?.label;
    const text = d.text || (label ? `Show me the ${label}.` : "I can't see it. Show me where you're working.");
    banner("need_view", text, 6000);
    buddy.react("shrug");
    aboutTheStep(() => tell(text, "show"));
  }
  return d;
}

/** The note when someone's got the same step wrong twice: show them how, on a 3D model of the thing, then on theirs */
function stuckNote(n, text) {
  return `[phone] stuck: That's the second time step ${n} has gone wrong ("${text}"). Saying it again won't help: show them how. Call build_model with subject (the thing they're working on, as it is in front of them), show (what to do on it, in a few words) and target (the part they act on), and say one short line while it builds, like "Here, let me show you." A [phone] built note comes when it's ready.`;
}

/** Something to say about the step the moment a look finds it (done, or something's off), with showme maybe still
 *  talking: about the step (a note from the app), it stops there and says this; answering you, it finishes first */
function aboutTheStep(fn) {
  const c = client;
  const talking = () => c.busy || c.speaking || sound.playing;
  if (S.engine !== "claude" || !c || !talking()) return fn();
  if (c.turnNote) {
    c.cut();
    return fn();
  }
  const t0 = performance.now();
  const wait = setInterval(() => {
    if (client !== c || performance.now() - t0 > 20000) return clearInterval(wait);
    if (talking()) return;
    clearInterval(wait);
    fn();
  }, 150);
}

/** A task's cost so far, kept with it */
function noteCost() {
  if (!S.task) return;
  const cost = { dollars: +(meter.dollars - (S.task.costFrom || 0)).toFixed(4), partial: meter.partial };
  if (cost.dollars !== S.task.cost?.dollars) {
    S.task.cost = cost;
    keepTask();
  }
}

/** The last step's done: the recap */
function finishTask() {
  S.recap = recap(S.steps.length, S.fixes);
  if (S.task) {
    S.task.fixes = S.fixes;
    S.task.recap = S.recap;
    keepTask();
  }
  renderCard();
  if (S.engine === "gemini") client?.sendText(`[phone] done: That was the last step. Say a short "well done" and nothing else.`);
  else tell(`All done: ${S.recap}.`);
  // (the demo's clip ends a moment after the recap's been said)
  if (DEMO && recorder.recording) setTimeout(() => recorder.recording && stopRecording(), 3500);
}

/** The tracker lost a mark: find it again (with the pointing model when there is one, else ask the live model) */
function repoint(m) {
  if (S.mode !== "live" || !client?.ready) return;
  // (only what points at a step's target: a drawing, a note or a label that's lost isn't asked about)
  if (!(m.kind === "arrow" || m.kind === "circle" || m.kind === "box") || m.spec.tag || m.step < 0) return;
  const step = m.step || S.current + 1;
  if (pointer.ready && m.label && S.engine === "claude") return findAgain(m, {});
  client.sendText(`[phone] Re-point step ${step}: I lost track of "${m.label || "the target"}". Call point_at again from the newest frame (or need_view if you can't see it).`);
}

/** After marks are placed from a frame: a second look. Small targets get a close-up pass. With Gemini to point and
 *  Claude to talk, every target also gets Gemini's own coordinates (it's trained for them), on the whole frame. */
function lookAgain(placed, frameId) {
  const p = S.server?.pointing;
  if (!pointer.ready || !p) return;
  const claudeTalks = S.engine === "claude";
  const aspect = (video.videoWidth || 16) / (video.videoHeight || 9);
  for (const m of placed) {
    if (!m.label) continue;
    const small = isSmall(m.spec, aspect);
    const full = p.provider === "gemini" && claudeTalks;
    if (!full && (!small || p.passes === "one")) continue;
    const step = S.steps[(m.step || S.current + 1) - 1]?.text || "";
    m.g.dataset.refining = "1";
    pointer.refine(m.spec, frameId, { full, step }).then((out) => {
      delete m.g.dataset.refining;
      if (out?.spec) marks.move(m, out.spec, out.ref);
    });
  }
}

/** Find a mark's target afresh in the current frame; `notHere` spots are where the user said it isn't */
async function findAgain(m, { hint = "", notHere = [] } = {}) {
  if (m.finding) return;
  m.finding = true;
  m.g.dataset.refining = "1";
  try {
    const step = S.steps[(m.step || S.current + 1) - 1]?.text || "";
    const out = await pointer.find(m.label, { kind: m.kind, step, hint, notHere });
    if (out?.spec) marks.move(m, out.spec, out.ref);
    return out;
  } finally {
    m.finding = false;
    delete m.g?.dataset.refining;
  }
}

/** "Not there": the mark's on the wrong thing. Point again, telling the model where it isn't. */
async function notThere() {
  const m = currentMark() || marks.marks.find((x) => x.state !== "off");
  if (!m) return;
  navigator.vibrate?.(20);
  // (each wrong spot is tracked, so it can be shown where it is now, a red X on the picture the model's sent)
  m.wrongSpots = [...(m.wrongSpots || []), tracker.tw ? tracker.anchor(tracker.ref(), m.u, m.v) : null].filter(Boolean).slice(-3);
  const spots = m.wrongSpots.map((id) => tracker.get(id)).filter(Boolean).map((a) => [a.u, a.v]);
  if (!spots.length) spots.push([m.u, m.v]);
  if (pointer.ready && m.label) {
    toast("Looking again…", 1500);
    const out = await findAgain(m, { notHere: spots });
    if (out?.notFound) {
      const text = `I can't find the ${m.label}. Show me more of it.`;
      banner("need_view", text, 6000);
      buddy.react("shrug");
      tell(text, "show");
    }
    return;
  }
  // (no pointing model: ask the live model)
  const [u, v] = spots[spots.length - 1];
  client?.sendText(`[phone] not_there: The user says the mark for "${m.label || "the target"}" on step ${m.step || S.current + 1} (at [${Math.round(v * 1000)}, ${Math.round(u * 1000)}] in the newest frame, [y, x] 0-1000) is on the wrong thing. Look again and call point_at for the right spot. Say nothing.`);
}

// ------------------------------------------------------------------ live mode

/** Whether to stop sending frames and checking: nothing's happened for a while (nobody talking, nothing moving at the
 *  target, nothing from the model), or there's no task and nobody's talked for a few seconds. Talking, or a hand at
 *  the target, starts it again at once. */
function framesPaused() {
  const task = S.steps.length && !S.done;
  const idle = performance.now() - Math.max(S.lastVoiceAt, S.lastActivity || 0, S.awaitingReply ? performance.now() : 0);
  return idle > (task ? TASK_PAUSE_MS : IDLE_PAUSE_MS) || (!task && !marks.marks.length && idle > NO_TASK_PAUSE_MS);
}

/** Something's happening at the target (a hand there, or what's there changed), for framesPaused */
function noteActivity(now) {
  const m = currentMark();
  const act = m?.anchor ? tracker.activity(m.anchor) : null;
  if (act && (act.motion > CHECK.moving || act.change > CHECK.change)) S.lastActivity = now;
}

async function getToken(handle) {
  const { lang, strict } = effectiveLang(S.settings);
  const res = await api("/api/live-token", { method: "POST", body: JSON.stringify({ handle, lang, strict, voice: S.settings.voice }) });
  return res;
}

/** Which live engine to use: the one chosen in Settings, or the other one when the server only has that */
function liveEngine() {
  const srv = S.server || {};
  const want = S.settings.engine === "gemini" ? "gemini" : "claude";
  if (want === "claude" && srv.claude) return "claude";
  if (want === "gemini" && srv.live) return "gemini";
  return srv.claude ? "claude" : srv.live ? "gemini" : null;
}

/** Say something: with ElevenLabs where the server has it (and it's chosen), else with the phone's own voice.
 *  Resolves when it's been said. */
/** Whether showme speaks with ElevenLabs (the server has a key, and it's chosen) */
const usesEleven = () => !!S.server?.elevenlabs && (S.settings.voiceOut !== "device" || DEMO) && !MOCK;

/** ElevenLabs speech as raw PCM, each piece played as it arrives; resolves with the bytes once all have arrived */
async function streamSpeech(text) {
  const res = await fetch("/api/say", { method: "POST", headers: { "content-type": "application/json", "x-access-code": code() || S.code || "" }, body: JSON.stringify({ text, voice: S.settings.elVoice, format: "pcm" }) });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const reader = res.body.getReader();
  const all = [];
  let carry = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    let bytes = value;
    if (carry) {
      bytes = new Uint8Array([...carry, ...value]);
      carry = null;
    }
    if (bytes.length % 2) {
      carry = bytes.slice(-1);
      bytes = bytes.slice(0, -1);
    }
    if (!bytes.length) continue;
    all.push(bytes);
    if (!stopSpeaking.at || stopSpeaking.at < S.sayingSince) {
      const startsIn = sound.playPcm(bytes, 24000);
      if (S.voice?.kind !== "audio" || S.voice.text !== text) S.voice = { kind: "audio", start: sound.ctx.currentTime + startsIn, text };
    }
  }
  return all;
}

/** Say something: with ElevenLabs where the server has it (and it's chosen), else with the phone's own voice.
 *  Resolves when it's been said. */
async function speakText(text) {
  if (!text) return;
  const { lang } = effectiveLang(S.settings);
  S.saying = true;
  S.sayingSince = performance.now();
  try {
    if (usesEleven()) {
      try {
        meter.tts(text.length);
        await streamSpeech(text);
        while (sound.playing) await new Promise((r) => setTimeout(r, 80));
        return;
      } catch (err) {
        console.warn("ElevenLabs voice failed, using the phone's:", err.message);
      }
    }
    S.voice = { kind: "words", char: 0 };
    await sayAndWait(text, lang, (char) => (S.voice = { kind: "words", char }));
    S.voice = null;
  } finally {
    S.saying = false;
  }
}

// Short clips made once a session ("nice!", "not quite", "next step"), played the moment they're needed while the
// full sentence is still on its way
const CLIPS = { nice: "Nice!", wrong: "Not quite.", next: "Next step." };
async function prepareClips() {
  S.clips = {};
  if (!usesEleven()) return;
  for (const [k, text] of Object.entries(CLIPS)) {
    meter.tts(text.length);
    try {
      const res = await fetch("/api/say", { method: "POST", headers: { "content-type": "application/json", "x-access-code": code() || S.code || "" }, body: JSON.stringify({ text, voice: S.settings.elVoice, format: "pcm" }) });
      if (res.ok) S.clips[k] = new Uint8Array(await res.arrayBuffer());
    } catch {
      /* the phone's voice, then */
    }
  }
}
function playClip(k) {
  if (MOCK && params.get("speak") === "0") return;
  const clip = S.clips?.[k];
  if (clip && clip.length > 1) sound.playPcm(clip.length % 2 ? clip.slice(0, -1) : clip, 24000);
  else say(CLIPS[k], effectiveLang(S.settings).lang);
}
const stopSpeaking = () => {
  stopSpeaking.at = performance.now();
  sound.flush();
  hush();
  S.saying = false;
};

async function startLive() {
  setMode("live");
  setPhase("connecting");
  banner(null);
  // your hands (the ink goes under them; pointing; checks), then outlines of what's ringed: loaded in the background,
  // one after the other, a moment after the session's up (not competing with its first answer for the connection),
  // and used once they're ready
  setTimeout(() => {
    if (S.mode !== "live" || S.phase === "idle") return;
    if (visionOn("hands")) hands.mode = params.get("hands") || null;
    if (visionOn("outline")) outliner.mode = params.get("outline") || null;
    (visionOn("hands") ? hands.start() : Promise.resolve()).then(() => visionOn("outline") && outliner.start());
  }, MOCK ? 0 : 2500);
  const engine = MOCK === "live" ? "mock" : liveEngine();
  S.engine = engine;
  if (!engine) return fallBack("Live mode needs a Claude or Gemini key on the server. Switched to snapshot mode.");
  const ears = S.server?.elevenlabs ? "elevenlabs" : "browser";
  client = engine === "mock"
    ? new MockLive({ scriptUrl: safePath(params.get("script")) || (/^[a-z_]+$/.test(params.get("scenario") || "") ? `mock/scenario-${params.get("scenario")}.json` : DEMO ? "mock/demo-script.json" : "mock/live-script.json"), speak: params.get("speak") !== "0" })
    : engine === "claude"
      ? new ClaudeLive({
          api, apiRaw: api, stream: apiStream, speak: speakText, hush: stopSpeaking, playing: () => sound.playing,
          state: () => ({ steps: S.steps, current: S.current, done: S.done, target: currentMark()?.label || "" }),
          lang: () => effectiveLang(S.settings),
          choice: (job) => claudeChoice(S.settings, job),
          tts: () => (usesEleven() ? S.settings.elVoice : null),
          ears,
          extra: pointingNote,
        })
      : new LiveClient({ getToken });
  const c = client;
  c.addEventListener("busy", (e) => {
    if (client !== c) return;
    S.thinking = e.detail.on;
    // (a turn under way needs a frame, paused or not)
    if (e.detail.on) {
      S.lastActivity = performance.now();
      S.forceFrame = true;
    }
  });
  c.addEventListener("timing", (e) => {
    if (client !== c) return;
    const t = e.detail;
    S.timings[t.kind] = t;
    if (t.usage) meter.call({ provider: "claude", model: t.model, usage: t.usage });
    if (t.kind === "turn") {
      if (t.audio && t.sayChars) meter.tts(t.sayChars);
      if (t.press != null && t.release != null && t.how && t.how !== "browser") meter.stt((t.release - t.press) / 1000);
    }
    noteCost();
  });
  c.addEventListener("usage", (e) => client === c && (meter.live(e.detail.tokens), noteCost()));
  c.addEventListener("check", (e) => client === c && onCheck(e.detail));
  c.addEventListener("open", (e) => {
    if (client !== c) return;
    setPhase("live");
    S.lastVoiceAt = performance.now();
    if (S.settings.talk === "free") armHandsFree();
    if (!e.detail.resumed && S.redo) {
      S.redo();
      S.redo = null;
    } else if (!e.detail.resumed && S.steps.length && !S.done) {
      // a new session (not a resumed one) in the middle of a task: tell it where we are
      const list = S.steps.map((s, i) => `${i + 1}. ${s.text} (done when: ${s.done_when})`).join(" ");
      c.sendText(`[phone] Continuing a task from a previous session. Steps: ${list} We're on step ${S.current + 1}. Call point_at for it when you can see it. Don't call set_steps again unless the user asks for something new.`);
    }
    if (!e.detail.resumed && engine === "claude") prepareClips();
    if (!e.detail.resumed) helloOnce(c);
    S.lastActivity = performance.now();
    // the session's time limit runs from its start (a resumed connection doesn't restart it)
    if (!e.detail.resumed) {
      clearTimeout(S.sessionTimer);
      S.sessionTimer = setTimeout(() => endLive("Session limit reached. Tap Start to keep going; your steps are kept."), S.server?.sessionMs || c.sessionMs || 300000);
    }
  });
  c.addEventListener("audio", (e) => {
    if (client !== c) return;
    const startsIn = sound.play(e.detail.data, e.detail.rate);
    if (!S.voice || S.voice.kind !== "audio" || !sound.playing) S.voice = { kind: "audio", start: sound.ctx.currentTime + startsIn };
    // (when the first of a turn's audio will actually be heard, for the timings)
    if (c.timeline && !c.timeline.playStart) c.timeline.playStart = performance.now() + startsIn * 1000;
    if (S.awaitingReply && S.speechEndAt) {
      const ms = performance.now() - S.speechEndAt;
      // (Gemini Live: release → its first audio, for ?debug=1)
      if (S.engine === "gemini") S.timings.turn = { job: "live", model: "gemini live", how: "gemini", release: S.speechEndAt, firstAudio: performance.now(), playStart: performance.now() + startsIn * 1000 };
      S.awaitingReply = false;
      S.slowReplies = ms > 3000 ? S.slowReplies + 1 : 0;
      if (S.slowReplies >= 3 && !MOCK) fallBack("Live replies are slow here, so it switched to snapshot mode.");
    }
  });
  c.addEventListener("interrupted", () => sound.flush());
  c.addEventListener("user-text", (e) => {
    if (caps.model) endCaption("model");
    // (the words heard so far were shown as they came, or the "…" while it listened: these replace them)
    caption("user", e.detail.text, !caps.partial && caps.user !== "…");
    caps.partial = false;
    S.lastUser = caps.user.trim();
    S.lastVoiceAt = performance.now();
  });
  c.addEventListener("user-partial", (e) => {
    if (client !== c) return;
    caps.partial = true;
    caption("user", e.detail.text, false);
  });
  c.addEventListener("heard-nothing", (e) => {
    if (client !== c) return;
    S.awaitingReply = false;
    caption("user", "", false);
    S.heardNothing = { at: performance.now(), error: e.detail?.error || "" };
    // (the server or the browser couldn't do it: said so; else it heard no words)
    if (e.detail?.error) toast(`Couldn't hear that: ${e.detail.error}. Try again.`, 3500);
    else toast(talk.mode() === "hold" ? "Didn't catch that. Hold the button while you talk." : "Didn't catch that. Tap the mic, say it, then tap again.", 2600);
  });
  c.addEventListener("model-text", (e) => {
    S.awaitingReply = false;
    S.lastSay = `${S.lastSayTurn ? S.lastSay : ""}${S.lastSayTurn ? " " : ""}${e.detail.text}`.trim();
    S.lastSayTurn = true;
    if (caps.user) endCaption("user");
    caption("model", e.detail.text);
    if (S.task && (S.task.say || "").length < 240) {
      S.task.say = `${S.task.say || ""}${e.detail.text}`.replace(/\s+/g, " ").trim();
      keepTask();
    }
    S.mockTalking = MOCK === "live";
    clearTimeout(S.mockTalkTimer);
    S.mockTalkTimer = setTimeout(() => (S.mockTalking = false), 1800);
  });
  c.addEventListener("turn", () => {
    S.lastSayTurn = false;
    endCaption("model");
    endCaption("user");
  });
  c.addEventListener("tool", (e) => client === c && handleTool(e.detail));
  c.addEventListener("reconnecting", () => client === c && setPhase("reconnecting"));
  c.addEventListener("closed", (e) => {
    if (client !== c) return;
    if (!e.detail.fatal) return;
    console.warn("live connection closed:", e.detail.reason);
    // (the day's spending limit: nothing else will work either)
    if (/spending limit/i.test(e.detail.reason || "")) return endLive("Today's limit for this access code is used up. It starts again at midnight UTC.");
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
  if (engine === "claude" && ears === "browser" && !(window.SpeechRecognition || window.webkitSpeechRecognition)) {
    toast("This browser can't listen, so type your questions (⋯ → Switch to snapshot), or add an ElevenLabs key on the server.", 6000);
  }
}

// ------------------------------------------------------------------ push to talk

/** What the talk button shows: listening (held), speaking (showme's voice), thinking (waiting for the answer), idle */
function talkState() {
  if (talk.active) return "listening";
  if (sound.playing || S.saying || S.mockTalking) return "speaking";
  if (S.thinking || (S.awaitingReply && performance.now() - S.speechEndAt < 8000)) return "thinking";
  if (talk.armed) return "armed";
  return "idle";
}

const levels = new Array(28).fill(0);
const talk = new Talk({
  // (the browser's own recognition, without ElevenLabs, needs the mic to itself: no stream of our own then)
  openMic: () => (talkUsesRecognition() ? Promise.resolve(silentStream()) : openMic()),
  sound,
  mode: () => (S.settings.talk === "hold" ? "hold" : S.settings.talk === "free" ? "free" : "tap"),
  // (hands-free: showme's own voice coming back through the mic has to be beaten to count: lib/vad.js)
  echo: () => sound.playing || !!S.saying || !!S.mockTalking,
  onArm: (on) => {
    S.handsFree = on;
    if (on) S.lastVoiceAt = performance.now();
  },
  onBegin: () => {
    S.talkBegun = true;
    S.pointedInTalk = null;
    S.lastVoiceAt = performance.now();
    // (hands-free: talking over showme stops it, as pressing the button does)
    if (talk.armed) {
      stopSpeaking();
      S.forceFrame = true;
      S.freeTurns = (S.freeTurns || 0) + 1;
    }
    if (caps.model) endCaption("model");
    caption("user", talkUsesRecognition() || S.engine === "gemini" ? "" : "…", false);
    client?.talkStart?.();
    sound.cue("listen");
    navigator.vibrate?.(8);
  },
  onChunk: (pcm) => {
    S.lastVoiceAt = performance.now();
    if (client?.ready && S.mode === "live") client.sendAudio(pcm);
  },
  onLevel: (rms) => {
    levels.push(Math.min(1, rms * 12));
    levels.shift();
  },
  onEnd: ({ cancelled }) => {
    $("btn-talk").classList.remove("down");
    const begun = S.talkBegun;
    S.talkBegun = false;
    // (an accidental tap never began: nothing to end)
    if (!client?.ready || !begun) return;
    // (pointing with a finger while talking: Gemini (and the mock) are told as it ends; Claude's turn takes it along)
    if (!cancelled && S.engine !== "claude") {
      const note = pointingNote();
      if (note) client.sendText(`[phone] pointing: ${note}`);
    }
    client.talkEnd?.({ cancelled });
    if (cancelled) {
      if (caps.user === "…") caption("user", "", false);
      return;
    }
    const now = performance.now();
    S.lastVoiceAt = now;
    S.speechEndAt = now;
    S.awaitingReply = true;
    // a fresh look at what's there now, for the answer
    S.forceFrame = true;
  },
  onError: (err) => toast(err.code === "mic_denied" ? "showme needs the microphone to hear you. Allow it for this site." : `The mic didn't start (${err.message}).`, 5000),
  // (tap mode: tapped again before there was time to say anything; or listening a long while to nothing)
  onShort: () => toast("Tap once, say it, then tap again to send.", 2600),
  onIdle: () => toast("Didn't hear anything, so the mic's off. Tap to try again.", 3000),
});

const talkUsesRecognition = () => S.engine === "claude" && !S.server?.elevenlabs;

/** Hands-free (Settings → Talking): listening for you from the start of a session, the mic kept open. It needs to hear
 *  the mic itself, which the browser's own recognition doesn't allow: without ElevenLabs on Claude, it's tap instead. */
function armHandsFree() {
  if (talk.armed || S.mode !== "live" || !client?.ready) return;
  if (talkUsesRecognition()) {
    toast("Hands-free needs ElevenLabs on the server (or Gemini). Tap the mic to talk.", 5000);
    return;
  }
  talk.arm();
}
/** A stand-in stream when the browser's recognition has the mic (so the button still works the same way) */
function silentStream() {
  return { getTracks: () => [], getAudioTracks: () => [] };
}

function pressTalk(e) {
  e?.preventDefault?.();
  // (a tap while it's connecting again isn't lost silently: it says so)
  if (S.mode === "live" && (S.phase === "reconnecting" || S.phase === "connecting" || (S.phase === "live" && !client?.ready))) {
    toast("One moment: reconnecting…", 1800);
    return;
  }
  if (S.mode !== "live" || S.phase !== "live") return;
  // (the audio's woken inside the tap itself: on an iPhone, the mic gives nothing if it's woken later)
  sound.unlock().catch(() => {});
  // talking over showme stops it at once
  stopSpeaking();
  $("btn-talk").classList.add("down");
  if (e?.pointerId != null) $("btn-talk").setPointerCapture?.(e.pointerId);
  S.forceFrame = true;
  if (S.engine === "claude" && !MOCK) fetch("/api/ping", { method: "POST", headers: { "x-access-code": code() || S.code || "" } }).catch(() => {});
  talk.press();
}
function releaseTalk(e) {
  e?.preventDefault?.();
  $("btn-talk").classList.remove("down");
  talk.release();
}

/** The waveform round the talk button while listening */
function drawWave() {
  const c = $("talk-wave");
  if (!talk.active && !talk.armed) {
    if (c.dataset.on) {
      c.getContext("2d").clearRect(0, 0, c.width, c.height);
      delete c.dataset.on;
    }
    return;
  }
  c.dataset.on = "1";
  const ctx = c.getContext("2d");
  const w = c.width, h = c.height;
  ctx.clearRect(0, 0, w, h);
  const g = ctx.createLinearGradient(0, 0, w, 0);
  ["#FFB07C", "#F2709C", "#B07CFF"].forEach((c, i) => g.addColorStop(i / 2, c));
  ctx.fillStyle = g;
  const n = levels.length, bw = w / n;
  // (with the browser's recognition there's no level to show: a gentle pulse instead)
  const fake = talkUsesRecognition();
  for (let i = 0; i < n; i++) {
    const v = fake ? 0.25 + 0.2 * Math.sin(performance.now() / 180 + i * 0.6) : levels[i];
    const bh = Math.max(3, v * h);
    ctx.globalAlpha = 0.35 + 0.65 * (i / n);
    ctx.fillRect(i * bw + bw * 0.2, (h - bh) / 2, bw * 0.6, bh);
  }
  ctx.globalAlpha = 1;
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
  // the tracker (at 480 px, at most 30 times a second; every other frame on a slow phone) rests when there's nothing
  // to follow and nothing on its way (it needs its history for a mark the model is about to place)
  const tnow = performance.now();
  const needed = marks.marks.length || S.frozen || S.ar || !framesPaused() || pointer.waiting.length;
  if (needed && tnow - (S.trackedAt || 0) >= TRACK_MIN_MS && (S.trackMs < 24 || S.frameNo % 2 === 0)) {
    tracker.process(video, vw, vh);
    S.trackedAt = tnow;
    noteActivity(tnow);
  }
  if (pointer.waiting.length) pointer.take(video, tracker.ref());
  seeHands(vw, vh, tnow);
  if (S.mode !== "live" || S.phase !== "live" || !client?.ready) return;
  const now = performance.now();
  if (S.engine === "claude") maybeCheck(vw, vh, now);
  if (framesPaused() && !S.forceFrame) return;
  if (now - S.lastFrameAt < FRAME_MS && !S.forceFrame) return;
  S.forceFrame = false;
  S.lastFrameAt = now;
  const frame = grabber.grab(video, vw, vh, tracker.ref());
  const c = client;
  if (pointer.ready) pointer.keep(frame.id, video, frame.ref);
  const then = S.afterFrame;
  S.afterFrame = null;
  grabber.jpeg().then((b64) => c === client && c.sendFrame(b64, frame)).then(() => c === client && then?.());
}

/** Claude live: whether to check the open step now, and if so a close-up round its target and a thumbnail of the
 *  frame. What happens at the target is watched all the time, while showme's talking too: your hand at the target and
 *  then away from it ("hand-left"), or a change there (the tracker's patch round it) and then still for
 *  CHECK.settleMs ("settled"). The look goes as soon as it can (one at a time, not while you're talking: the moment
 *  you stop). A backup timer catches what the tracker missed. */
function maybeCheck(vw, vh, now) {
  if (!S.steps.length || S.done) return;
  const w = (S.watch ||= { since: now, changed: false, stillSince: 0, last: now, confirmAt: 0 });
  if (w.step !== S.current) Object.assign(w, { step: S.current, since: now, changed: false, stillSince: 0, last: now, confirmAt: 0, secondAt: 0, event: "", before: null, beforeTaking: false, handNear: 0, handAway: 0, start: startFrame(vw, vh) });
  const m = currentMark();
  // your hand at the target (doing the step), then away from it: the moment to look (kept until a look can go)
  const near = !!m && handNearTarget(m);
  if (near) {
    w.handNear ||= now;
    w.handAway = 0;
  } else if (w.handNear) {
    w.handAway ||= now;
    if (now - w.handAway >= CHECK.handAwayMs) {
      if (w.handAway - w.handNear >= CHECK.handHereMs) w.event = "hand-left";
      w.handNear = 0;
      w.handAway = 0;
    }
  }
  // the target as it was when the step began, before you'd touched it: later looks compare with it
  if (!w.before && !w.beforeTaking && m?.drawn && m.anchor) {
    const fromStart = beforeShot(w, m, vw, vh);
    const shot = fromStart || (m.state === "ok" && !near && tracker.get(m.anchor)?.visible && tracker.get(m.anchor)?.sure ? targetShot(m, vw, vh) : null);
    if (shot) {
      w.beforeTaking = true;
      w.beforeFrom = fromStart ? "start" : "now";
      const step = S.current;
      shot.image.then((b64) => {
        if (S.watch === w && w.step === step) w.before = b64;
      });
    }
  }
  // what's changed at the target since the last look, and whether it's still now
  const act = m?.anchor ? tracker.activity(m.anchor) : null;
  if (act) {
    if (act.change > CHECK.change || act.motion > CHECK.moving || act.suspect) w.changed = true;
    if (act.motion > CHECK.still) w.stillSince = 0;
    else w.stillSince ||= now;
  }
  // a look can go now? (one at a time; not while you're talking; not while it's all resting)
  if (client.checking || talk.active || framesPaused()) return;
  // (your hand leaving, and a second look, go at once; anything else waits a moment after the last look)
  if (now - w.last < CHECK.gapMs && w.event !== "hand-left" && !(w.secondAt && now >= w.secondAt)) return;
  let reason = w.event;
  if (!reason && w.changed && w.stillSince && now - w.stillSince >= CHECK.settleMs) reason = "settled";
  if (!reason && w.confirmAt && now >= w.confirmAt) reason = "confirm";
  if (!reason && w.secondAt && now >= w.secondAt) reason = "second";
  if (!reason && now - w.last >= (act ? CHECK.backupMs : CHECK.backupNoMarkMs)) reason = "timer";
  if (!reason) return;
  // (your hand still over the target: a look couldn't see it, so wait for it to move; for a while at most)
  if (near && reason !== "confirm" && now - w.handNear < CHECK.coveredMaxMs) return;
  const dueSecond = !!w.secondAt && now >= w.secondAt;
  w.last = now;
  w.event = "";
  w.changed = false;
  w.confirmAt = 0;
  w.secondAt = 0;
  // (straight after your hand left, and again a moment later to be sure)
  if (reason === "hand-left") w.confirmAt = now + CHECK.confirmMs * 1.5;
  const shot = targetShot(m, vw, vh);
  const ref = tracker.ref();
  const c = client;
  const capturedAt = performance.now();
  const before = w.before;
  // (an unsure "done" being looked at again, or a "not yet" right after you did something: a second opinion from a
  // smarter model)
  const second = dueSecond || (reason === "confirm" && S.judge?.streak?.status === "done");
  S.checks = (S.checks || 0) + 1;
  S.checkReasons = { ...(S.checkReasons || {}), [reason]: ((S.checkReasons || {})[reason] || 0) + 1 };
  S.lastCheckReason = reason;
  Promise.all([shot.image, shot.thumb]).then(([image, thumb]) => {
    if (c !== client) return;
    c.checkStep({ b64: image, thumb, before, w: shot.w, h: shot.h, ref, id: `c${capturedAt.toFixed(0)}`, capturedAt }, reason, second).then((ok) => ok && m?.anchor && tracker.markRef(m.anchor));
  });
}

/** The frame as a step begins (a copy, 960 px on its long side, and where the tracker was), for the "before" picture:
 *  taken then, it shows the thing before you've touched it, even when you're quicker than the step's mark */
const startCanvas = document.createElement("canvas");
function startFrame(vw, vh) {
  if (!vw || !vh || video.readyState < 2) return null;
  const k = Math.min(1, 960 / Math.max(vw, vh));
  startCanvas.width = Math.round(vw * k);
  startCanvas.height = Math.round(vh * k);
  try {
    startCanvas.getContext("2d").drawImage(video, 0, 0, startCanvas.width, startCanvas.height);
  } catch {
    return null;
  }
  return { canvas: startCanvas, vw, vh, ref: tracker.tw ? tracker.ref() : null, at: performance.now() };
}

/** The "before" close-up: where the open step's target is now, found in the frame the step began with (through the
 *  tracker), cropped the same as a look's close-up; null if it can't be (no frame, or the tracker started over) */
function beforeShot(w, m, vw, vh) {
  const st = w.start;
  if (!st || st.vw !== vw || st.vh !== vh || !st.ref || !m?.anchor) return null;
  const a = tracker.get(m.anchor);
  const at = a?.sure ? tracker.back(st.ref, a.u, a.v) : null;
  if (!at || !(at[0] > -0.05 && at[0] < 1.05 && at[1] > -0.05 && at[1] < 1.05)) return null;
  const side = targetSide(m, a, vw, vh);
  return checkShot(st.canvas, st.canvas.width, st.canvas.height, at[0] * st.canvas.width, at[1] * st.canvas.height, side * (st.canvas.width / vw), 384, 512);
}

/** Whether your hand is at the open step's target now (on it or close by: doing the step) */
function handNearTarget(m) {
  if (!hands.ready || !hands.hands.length || !m?.shown || m.state !== "ok") return false;
  const map = marks.map();
  const t = marks.targetBox(m, map);
  const [ox, oy] = xf(m.xf, t.ox, t.oy);
  return marks.handOver(m.shown[0] + ox, m.shown[1] + oy, Math.max(36, Math.max(t.w || 0, t.h || 0) * 0.75));
}

/** A close-up round the open step's target (about three and a half times its size, 40% to 85% of the frame's short
 *  side: enough round it to see a basket's been pulled out or a lid's off, which a tight close-up of the handle
 *  can't), or the middle of the frame when there's no mark; with the whole frame too, 512 px on its long side */
function targetShot(m, vw, vh) {
  const a = m?.anchor ? tracker.get(m.anchor) : null;
  if (!a || !a.visible || !a.sure) return checkShot(video, vw, vh, vw / 2, vh / 2, Math.min(vw, vh) * 0.85, 384, 512);
  return checkShot(video, vw, vh, a.u * vw, a.v * vh, targetSide(m, a, vw, vh), 384, 512);
}
/** How big a look's close-up is round the target (video px) */
function targetSide(m, a, vw, vh) {
  const short = Math.min(vw, vh);
  const size = Math.max(m.spec.w || 0.07, m.spec.h || 0.07) * Math.max(vw, vh) * (a.scale || 1);
  return Math.min(short * 0.85, Math.max(short * 0.4, size * 3.5));
}

function endLive(message) {
  talk.stop(true);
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
  stopSpeaking();
  S.busy = true;
  app.dataset.busy = "true";
  updateStatus();
  // freeze the frame being asked about (and keep it at full resolution, for close-ups of small targets)
  const ref = tracker.ref();
  const shot = snapGrabber.grab(video, vw, vh, ref);
  const still = pointer.ready && typeof createImageBitmap === "function" ? createImageBitmap(video).catch(() => null) : null;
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
        body: JSON.stringify({ image, width: shot.w, height: shot.h, question, history: S.history, ...effectiveLang(S.settings), ...claudeChoice(S.settings, "snapshot"), provider: params.get("provider") || undefined }),
      });
    }
    if (answer.usage) meter.call({ provider: answer.provider, model: answer.model, usage: answer.usage });
    showAnswer(answer, question);
    noteCost();
    if (still) lookCloser(await still, ref);
  } catch (err) {
    if (err.status === 401) return codeRejected();
    if (capReached(err)) return unfreeze();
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
    if (S.settings.speak) speakText(a.say);
  }
  S.caution = a.caution;
  if (a.need_view) {
    banner("need_view", a.need_view, 8000);
  } else if (a.caution) banner("caution", a.caution, 9000);
  else banner(null);
  S.steps = a.steps;
  S.current = 0;
  S.done = false;
  if (a.steps.length) {
    startTask({ mode: "snapshot", question, steps: a.steps, say: a.say, shot: shotOf(frozen, a.steps[0].marks || []) });
  }
  // nothing to show on this frame (or it needs another view): back to the live camera
  if (!S.steps.length || a.need_view) unfreeze();
  showSnapshotMarks();
  renderCard();
}

/** Snapshot mode: a close-up look at each small target in the answer, on the frozen frame (the marks on screen move) */
async function lookCloser(bitmap, ref) {
  if (!bitmap) return;
  const f = { bitmap, ref, w: bitmap.width, h: bitmap.height };
  const steps = S.steps;
  try {
    for (const [i, step] of steps.entries()) {
      for (const [j, spec] of (step.marks || []).entries()) {
        if (!spec.label || !isSmall(spec, f.w / f.h)) continue;
        const out = await pointer.look(f, spec, { full: false, step: step.text });
        if (S.steps !== steps || !out?.spec) continue;
        step.marks[j] = out.spec;
        const m = marks.marks.find((x) => x.step === i + 1 && x.label === spec.label && x.spec.x === spec.x && x.spec.y === spec.y);
        if (m && i === S.current) marks.move(m, out.spec, S.frozen ? null : ref);
      }
    }
  } finally {
    bitmap.close?.();
  }
}

/** In snapshot mode, the current step's marks (on the frozen frame, or followed on the live video) */
function showSnapshotMarks() {
  marks.clear();
  const step = S.steps[S.current];
  if (!step || S.done) return;
  const ref = S.frozenRef;
  const list = step.marks || [];
  for (const [i, spec] of list.entries()) {
    marks.add({ ...spec, action: step.action || "", num: list.length > 1 ? i + 1 : 0 }, { ref, step: S.current + 1, follow: !S.frozen });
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
function grayOf(canvas, version = 0) {
  if (grayCache?.src === canvas && grayCache.w === canvas.width && grayCache.version === version) return grayCache;
  const w = 320, h = Math.round((canvas.height / canvas.width) * 320);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) gray[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
  grayCache = { src: canvas, gray, w, h, version };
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
  // (a request that hangs, on a phone's patchy connection, gives up instead of holding everything after it up: a step
  // check waiting for an answer that never comes stopped every check after it)
  const { timeoutMs = 90000, ...rest } = opts;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(path, { ...rest, signal: ctl.signal, headers: { "content-type": "application/json", "x-access-code": code() || S.code || "", ...(rest.headers || {}) } });
  } catch {
    clearTimeout(timer);
    if (ctl.signal.aborted) throw Object.assign(new Error("The server took too long to answer."), { status: 0, timeout: true });
    throw Object.assign(new Error(navigator.onLine ? "Couldn't reach the server." : "You're offline."), { status: 0 });
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* not JSON (or it timed out reading it) */
  }
  clearTimeout(timer);
  if (!res.ok) {
    throw Object.assign(new Error(data?.message || data?.error || `HTTP ${res.status}`), { status: res.status, code: data?.error, retryAfter: data?.retryAfter });
  }
  return data;
}

/** A streamed request (newline-delimited JSON): the Response, once its headers are in */
async function apiStream(path, body, { signal = null } = {}) {
  // (the answer has to start within 30 s and be done within 3 minutes, or it's given up: a turn that hangs would keep
  // showme "thinking" for good, with no checks and no new turns; `signal` gives up on it sooner)
  const ctl = new AbortController();
  const start = setTimeout(() => ctl.abort(), 30000);
  setTimeout(() => ctl.abort(), 180000);
  signal?.addEventListener("abort", () => ctl.abort(), { once: true });
  let res;
  try {
    res = await fetch(path, { method: "POST", signal: ctl.signal, headers: { "content-type": "application/json", "x-access-code": code() || S.code || "" }, body: JSON.stringify(body) });
  } catch {
    clearTimeout(start);
    if (ctl.signal.aborted) throw Object.assign(new Error("The server took too long to answer."), { status: 0, timeout: true });
    throw Object.assign(new Error(navigator.onLine ? "Couldn't reach the server." : "You're offline."), { status: 0 });
  }
  clearTimeout(start);
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw Object.assign(new Error(data?.message || data?.error || `HTTP ${res.status}`), { status: res.status, code: data?.error });
  }
  return res;
}

/** The server's daily spending limit for this code is used up */
function capReached(err) {
  if (err?.code !== "daily_cap") return false;
  banner("error", "Today's limit for this access code is used up. It starts again at midnight UTC.", 9000);
  return true;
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
  meter.reset();
  $("btn-start").disabled = true;
  const typed = $("code-input").value.trim();
  if (typed) keepCode(typed);
  if (mode === "live" && S.arSupported && S.settings.ar && !S.arFailed && !stream) return startAR();
  try {
    // in the tap, before anything waits: iPhone allows sound only from a tap
    // (and the mic's worklet loaded now, so the first tap to talk hears from its first word)
    const unlocking = sound.unlock().then(() => sound.prepareMic()).catch(() => {});
    const opening = stream ? Promise.resolve(stream) : openCamera({ audio: false });
    const checking = MOCK ? Promise.resolve({ live: true }) : api("/api/session");
    const [s, session] = await Promise.all([opening, checking, unlocking]).then(([a, b]) => [a, b]);
    stream = s;
    video.srcObject = stream;
    await video.play().catch(() => {});
    await new Promise((r) => (video.videoWidth ? r() : video.addEventListener("loadedmetadata", r, { once: true })));
    marks.setImageSize(video.videoWidth, video.videoHeight);
    if (!stopFrames) stopFrames = onEveryFrame(video, onFrame);
    keepAwake(true);
    $("code-row").hidden = true;
    if (!tracker.ready) toast("Tracking didn't load, so marks won't follow the camera.", 4000);
    S.server = session;
    const engineOk = MOCK || !!liveEngine();
    const live = mode === "live" && engineOk;
    if (mode === "live" && !live) toast(!engineOk ? "Live mode isn't set up on this server; using snapshot mode." : "Using snapshot mode.", 4000);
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

// ------------------------------------------------------------------ AR mode (Android): marks pinned in 3D

async function startAR() {
  const ar = new ARView({ root: app, onFrame: onARFrame });
  // the AR session first, while this is still the tap
  const starting = ar.start();
  const unlocking = sound.unlock().then(() => sound.prepareMic()).catch(() => {});
  try {
    await starting;
  } catch (err) {
    console.warn("AR didn't start:", err.message);
    S.arFailed = true;
    toast(err.code === "ar_no_camera" ? "AR here can't share the camera, so marks follow the video instead." : "AR didn't start, so marks follow the video instead.", 5000);
    $("btn-start").disabled = false;
    return start("live");
  }
  try {
    const [session] = await Promise.all([MOCK ? { live: true } : api("/api/session"), unlocking]);
    stream = null;
    S.server = session;
    S.ar = ar;
    marks.ar = ar;
    marks.gray = () => (ar.camera.width ? grayOf(ar.camera, ar.grabs) : null);
    app.dataset.ar = "true";
    document.documentElement.classList.add("ar");
    ar.addEventListener("end", onAREnd);
    $("code-row").hidden = true;
    keepAwake(true);
    if (!MOCK && !liveEngine()) {
      toast("Live mode isn't set up on this server.", 4000);
      return end();
    }
    await startLive();
  } catch (err) {
    ar.end();
    stopEverything();
    setPhase("idle");
    if (err.status === 401) {
      $("code-row").hidden = false;
      keepCode("");
      showStartError("Enter your access code to start.");
    } else showStartError(err.code === "mic_denied" ? "Live mode needs the microphone. Allow it for this site, then tap Start." : err.message || String(err));
  } finally {
    $("btn-start").disabled = false;
  }
}

/** Every AR frame: the marks follow (from the phone's own idea of where it is), and once a second a camera image
 *  goes to the model */
function onARFrame(rec) {
  const ar = S.ar;
  if (!ar) return;
  const r = overlay.getBoundingClientRect();
  if (marks.iw !== r.width || marks.ih !== r.height) marks.setImageSize(r.width, r.height);
  drawOnce(performance.now());
  if (rec.grabbed) ar.grabs = (ar.grabs || 0) + 1;
  if (rec.grabbed && S.arModelFrame && client?.ready) {
    S.arModelFrame = false;
    const frame = grabber.grab(ar.camera, ar.camera.width, ar.camera.height, rec);
    const c = client;
    grabber.jpeg().then((b64) => c === client && c.sendFrame(b64, frame));
  }
  // (a clip being recorded needs the camera image more often than once a second)
  if (recorder.recording && rec.tick % 3 === 0) ar.grabNext(480);
  if (S.mode !== "live" || S.phase !== "live" || !client?.ready) return;
  const now = performance.now();
  if (framesPaused() && !S.forceFrame) return;
  if (now - S.lastFrameAt < FRAME_MS && !S.forceFrame) return;
  S.forceFrame = false;
  S.lastFrameAt = now;
  S.arModelFrame = true;
  ar.grabNext(768);
}

function onAREnd() {
  if (!S.ar) return;
  leaveAR();
  if (client) endLive("AR ended. Tap Start to carry on; your steps are kept.");
}

function leaveAR() {
  const ar = S.ar;
  S.ar = null;
  marks.ar = null;
  marks.gray = null;
  app.dataset.ar = "";
  document.documentElement.classList.remove("ar");
  ar?.end();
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
  if (S.ar) leaveAR();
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
  if (recorder.recording) stopRecording();
  endLive();
  stopEverything();
  S.task = null;
  S.steps = [];
  S.done = false;
  S.caution = null;
  setPhase("idle");
}

// ------------------------------------------------------------------ history: tasks kept on this phone

/** A new task (a procedure set by the model, or a snapshot answer), kept in history */
function startTask({ mode, question, steps, say: said = "", shot = null }) {
  S.task = {
    id: newTaskId(),
    at: Date.now(),
    mode,
    question: (question || "").slice(0, 200),
    say: said,
    steps: steps.map((x) => ({ text: x.text, done_when: x.done_when, ...(x.marks ? { marks: x.marks } : {}) })),
    reached: 0,
    done: false,
    lang: effectiveLang(S.settings).lang,
    shot,
    costFrom: meter.dollars,
  };
  // (the demo: a clip of the whole task)
  if (DEMO && S.mode === "live" && canRecord() && !recorder.recording) startRecording();
  keepTask();
}

let keepTimer = 0;
function keepTask() {
  clearTimeout(keepTimer);
  const t = S.task;
  keepTimer = setTimeout(() => t && saveTask(t).catch(() => {}), 400);
}

/** A picture of `src` (a canvas or the video) at 640 px, with these marks: for the history and the share card */
function shotOf(src, specs) {
  const w0 = src.videoWidth || src.width, h0 = src.videoHeight || src.height;
  if (!w0 || !h0) return null;
  const k = Math.min(1, 640 / Math.max(w0, h0));
  const c = document.createElement("canvas");
  c.width = Math.round(w0 * k);
  c.height = Math.round(h0 * k);
  c.getContext("2d").drawImage(src, 0, 0, c.width, c.height);
  return { image: c.toDataURL("image/jpeg", 0.8), w: c.width, h: c.height, marks: specs.map((m) => ({ kind: m.kind, x: m.x, y: m.y, w: m.w, h: m.h, label: m.label })) };
}

/** The picture on screen now, with the marks where they are now */
async function takeShot() {
  const src = S.frozen ? frozen : video;
  const live = marks.marks.filter((m) => m.state !== "off" && ["arrow", "circle", "box"].includes(m.kind)).map((m) => ({ kind: m.kind, x: m.u, y: m.v, w: (m.spec.w || 0) * (m.scale || 1), h: (m.spec.h || 0) * (m.scale || 1), label: m.label }));
  return shotOf(src, live);
}

// ------------------------------------------------------------------ sheets: settings, history, share card, clips

const sheet = { stack: [] };
function openSheet(title, render, { push = false } = {}) {
  if (!push) sheet.stack = [];
  sheet.stack.push({ title, render });
  showSheet();
}
function showSheet() {
  const top = sheet.stack[sheet.stack.length - 1];
  if (!top) return closeSheet();
  $("sheet-title").textContent = top.title;
  $("sheet-back").hidden = sheet.stack.length < 2;
  const body = $("sheet-body");
  body.innerHTML = "";
  top.render(body);
  $("sheet").hidden = false;
}
function closeSheet() {
  sheet.stack = [];
  $("sheet").hidden = true;
  $("sheet-body").innerHTML = "";
  for (const u of sheet.urls || []) URL.revokeObjectURL(u);
  sheet.urls = [];
}
const h = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "on") for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
    else if (k === "class") n.className = v;
    else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid);
  return n;
};

/** Settings: a Claude model for each job, how hard planning thinks, and "deep" */
function claudeFields(st, select, changed) {
  const jobs = S.server?.jobs || {};
  const modelRow = ([key, label, fallback]) => {
    const job = { planModel: "plan", checkModel: "check", pointModel: "point", snapshotModel: "snapshot" }[key];
    const known = CLAUDE_MODELS.some(([v]) => v && v !== "custom" && v === st[key]);
    const current = !st[key] ? "" : known ? st[key] : "custom";
    const custom = h("input", {
      type: "text", placeholder: "claude-…", value: known ? "" : st[key], autocapitalize: "off", spellcheck: "false",
      on: { change: (e) => {
        const v = e.target.value.trim();
        if (!v || isModelName(v)) changed({ [key]: v });
        else toast("That doesn't look like a Claude model name (claude-…).");
      } },
    });
    const customRow = h("span", { class: "custom-model", ...(current === "custom" ? {} : { hidden: true }) }, custom);
    const def = jobs[job]?.model || fallback;
    return h("label", { class: "field" }, label,
      select(`set-${key}`, CLAUDE_MODELS.map(([v, l]) => [v, v === "" ? `${l}: ${def}` : l]), current, (v) => {
        customRow.hidden = v !== "custom";
        if (v === "custom") return custom.focus();
        changed({ [key]: v });
      }),
      customRow);
  };
  return h("div", {},
    ...JOBS.map(modelRow),
    h("label", { class: "field" }, "Planning effort",
      select("set-effort", EFFORTS, st.planEffort, (v) => changed({ planEffort: v })),
      h("small", {}, "How hard Claude thinks before it answers. Low feels best live; checks always run without extended thinking.")),
    h("label", { class: "field" }, "Deep mode",
      select("set-deep", [["off", "Off: quick answers"], ["on", "On: plans with Opus at high effort (slower)"]], st.deep ? "on" : "off", (v) => changed({ deep: v === "on" }))));
}

async function settingsSheet() {
  if (!S.server && !MOCK && code()) S.server = await api("/api/session").catch(() => null);
  openSheet("Settings", (body) => {
    const st = S.settings;
    const select = (id, options, value, onChange) =>
      h("select", { id, on: { change: (e) => onChange(e.target.value) } }, options.map(([v, label]) => h("option", { value: v, ...(v === value ? { selected: true } : {}) }, label)));
    const changed = (patch, note) => {
      S.settings = { ...S.settings, ...patch };
      saveSettings(S.settings);
      if (note && client) toast(note);
    };
    body.append(
      h("label", { class: "field" }, "Language", select("set-lang", LANGUAGES, st.lang, (v) => changed({ lang: v }, "The new language starts with the next session.")),
        h("small", {}, "What showme speaks and listens in. “Same as this phone” follows whatever language you speak.")),
      h("label", { class: "field" }, "Talking",
        select("set-talk", [["tap", "Tap to talk, tap again to send"], ["hold", "Hold the button while you talk"], ["free", "Hands-free: prop the phone up and just talk"]], st.talk, (v) => {
          changed({ talk: v, talkChosen: true });
          if (v === "free") armHandsFree();
          else talk.disarm();
        }),
        h("small", {}, "Tap or hold: the mic is only on while you talk. Hands-free: it stays on, listening for you. The phone's mic light shows it either way.")),
      h("label", { class: "field" }, "Live mode runs on", select("set-engine", [["claude", "Claude"], ["gemini", "Gemini Live"]], st.engine, (v) => changed({ engine: v }, "This starts with the next session.")),
        h("small", {}, "Claude answers each thing you say, and checks the step when it sees you do something. Gemini Live talks back instantly, but needs a Gemini key on the server.")),
      claudeFields(st, select, changed),
      h("label", { class: "field" }, "Voice (Claude and snapshot answers)",
        select("set-voiceout", [...(S.server?.elevenlabs ? (S.server.elevenVoices || []).map((v) => [`el:${v.id}`, `ElevenLabs · ${v.name}`]) : []), ["device", "This phone's own voice"]],
          st.voiceOut === "device" || !S.server?.elevenlabs ? "device" : `el:${st.elVoice}`,
          (v) => changed(v === "device" ? { voiceOut: "device" } : { voiceOut: "elevenlabs", elVoice: v.slice(3) })),
        h("small", {}, S.server?.elevenlabs ? "ElevenLabs also hears you in Claude live mode." : S.server ? "Add an ElevenLabs key on the server for a better voice, and for hearing you on any phone." : "Start once to see the voices the server has.")),
      h("label", { class: "field" }, "Gemini Live voice", select("set-voice", VOICES, st.voice, (v) => changed({ voice: v }, "The new voice starts with the next session."))),
      h("label", { class: "field" }, "Read snapshot answers out loud",
        select("set-speak", [["on", "Yes"], ["off", "No"]], st.speak ? "on" : "off", (v) => changed({ speak: v === "on" }))),
      h("label", { class: "field" }, "Checking your work",
        select("set-sensitivity", [["careful", "Careful: surer before it moves on"], ["normal", "Normal"], ["quick", "Quick: moves on sooner"]], st.sensitivity, (v) => changed({ sensitivity: v })),
        h("small", {}, "However it's set, it never moves on while your hand is over the part that matters.")),
      h("label", { class: "field" }, "Captions",
        select("set-captions", [["on", "On: what's said, word by word"], ["off", "Off"]], st.captions ? "on" : "off", (v) => {
          changed({ captions: v === "on" });
          $("captions").hidden = v !== "on";
        })),
      h("label", { class: "field" }, "Sounds",
        select("set-sounds", [["on", "On: a cue as it listens, a chime when a step's done"], ["off", "Off"]], st.sounds ? "on" : "off", (v) => {
          changed({ sounds: v === "on" });
          sound.muted = v !== "on";
        })),
      h("label", { class: "field" }, "Hands and outlines",
        select("set-vision", [["on", "On: ink goes under your hand, point with your finger, outlines"], ["off", "Off"]], st.vision === false ? "off" : "on", (v) => {
          changed({ vision: v === "on" });
          if (v !== "on") {
            marks.setHands([]);
            hands.clear();
            S.pointing = null;
          }
        }),
        h("small", {}, "Found on this phone, nothing sent anywhere. About 23 MB to download the first time.")),
      h("label", { class: "field" }, "Timings and tracking on screen (debug)",
        select("set-debug", [["off", "Off"], ["on", "On (from the next start)"]], st.debug ? "on" : "off", (v) => changed({ debug: v === "on" }))),
    );
    if (S.arSupported) {
      body.append(h("label", { class: "field" }, "Live mode on this phone",
        select("set-ar", [["on", "AR: marks pinned in 3D"], ["off", "Camera: marks follow the video"]], st.ar ? "on" : "off", (v) => {
          changed({ ar: v === "on" });
          $("ar-toggle").checked = v === "on";
        })));
    }
    body.append(h("p", { class: "fine" }, "Settings and history stay on this phone."));
  });
}

async function historySheet() {
  const tasks = await listTasks();
  openSheet("History", (body) => {
    if (!tasks.length) {
      body.append(h("p", { class: "empty" }, "Nothing yet. What you ask showme to help with shows up here."));
      return;
    }
    body.append(h("ul", { class: "tasks" }, tasks.map((t) =>
      h("li", {}, h("button", { type: "button", on: { click: () => taskSheet(t.id) } },
        t.shot?.image ? h("img", { src: t.shot.image, alt: "" }) : h("span", { class: "noimg" }),
        h("span", { class: "t-text" },
          h("span", { class: "t-q", dir: "auto" }, t.question || t.steps[0]?.text || "A question"),
          h("span", { class: "t-meta" }, `${t.steps.length} step${t.steps.length === 1 ? "" : "s"} · ${t.done ? "done ✓" : t.reached ? `got to step ${t.reached + 1}` : "not finished"} · ${ago(t.at)}${t.cost?.dollars ? ` · ~${formatDollars(t.cost.dollars)}${t.cost.partial ? "+" : ""}` : ""}`)))))));
    body.append(h("div", { class: "row-actions" }, h("button", { class: "btn danger", type: "button", on: { click: async () => {
      if (!confirm("Delete all of your history on this phone?")) return;
      await clearTasks();
      historySheet();
    } } }, "Clear history")));
  });
}

async function taskSheet(id) {
  const t = await getTask(id);
  if (!t) return;
  const card = await renderShareCard({ shot: t.shot, question: t.question, steps: t.steps, done: t.done, say: t.say });
  const url = card.toDataURL("image/jpeg", 0.9);
  openSheet(t.question || "A task", (body) => {
    body.append(h("img", { class: "preview", src: url, alt: "The share card for this task" }));
    body.append(h("div", { class: "row-actions" },
      h("button", { class: "btn", type: "button", on: { click: () => doAgain(t) } }, "Do it again"),
      h("button", { class: "btn ghost", type: "button", on: { click: () => shareCanvas(card, t.question) } }, "Share"),
      h("button", { class: "btn danger", type: "button", on: { click: async () => {
        await deleteTask(t.id);
        sheet.stack.pop();
        historySheet();
      } } }, "Delete")));
  }, { push: true });
}

async function shareCanvas(canvas, question) {
  const blob = await toBlob(canvas);
  const how = await shareFile(blob, "showme.png", { title: "showme", text: question ? `“${question}”, shown by showme` : "Shown by showme" });
  if (how === "saved") toast("Saved the card.");
}

/** The share card for what's on screen now */
async function shareNow() {
  const shot = (S.task?.done && S.task.shot) || (await takeShot());
  const card = await renderShareCard({ shot, question: S.task?.question || S.lastUser, steps: S.steps, done: S.done, say: S.task?.say });
  const url = card.toDataURL("image/jpeg", 0.9);
  openSheet("Share card", (body) => {
    body.append(h("img", { class: "preview", src: url, alt: "The share card" }));
    body.append(h("div", { class: "row-actions" }, h("button", { class: "btn", type: "button", on: { click: () => shareCanvas(card, S.task?.question) } }, navigator.canShare ? "Share" : "Save")));
  });
}

/** Start a past task again: its steps on the card, and in live mode the model told where to begin */
async function doAgain(t) {
  closeSheet();
  // (the old marks were on another picture: the steps come back without them)
  S.steps = t.steps.map((x) => ({ text: x.text, done_when: x.done_when }));
  S.current = 0;
  S.done = false;
  S.task = null;
  startTask({ mode: S.mode, question: t.question, steps: S.steps, say: "" });
  const tell = () => {
    const list = S.steps.map((x, i) => `${i + 1}. ${x.text} (done when: ${x.done_when})`).join(" ");
    client?.sendText(`[phone] The user wants to do this again: "${t.question}". Steps: ${list} Start from step 1: say it briefly and call point_at when you can see it. Don't call set_steps unless the user asks for something different.`);
  };
  if (S.phase === "idle") {
    S.redo = tell;
    await start(S.mode);
  } else if (S.mode === "live" && client?.ready) tell();
  renderCard();
}

// ------------------------------------------------------------------ replay: recording a clip

const recorder = new Recorder({
  sound,
  scene: () => {
    const src = S.ar ? S.ar.camera : S.frozen ? frozen : video;
    return { source: src, iw: src.videoWidth || src.width, ih: src.videoHeight || src.height, marks: marks.marks, buddy, root: app, spot: marks.spot, hands: marks.handShapes, reticle: S.reticleAt || null, models };
  },
  onTick: (ms) => {
    const sec = Math.floor(ms / 1000);
    $("rec-time").textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
  },
});
window.__showme.recorder = recorder;

function startRecording() {
  if (!canRecord()) return toast("This browser can't record clips.");
  try {
    recorder.start();
  } catch (err) {
    return toast(`Couldn't start recording (${err.message}).`);
  }
  $("btn-rec").setAttribute("aria-pressed", "true");
  $("btn-rec").setAttribute("aria-label", "Stop recording");
}

async function stopRecording() {
  $("btn-rec").setAttribute("aria-pressed", "false");
  $("btn-rec").setAttribute("aria-label", "Record a clip");
  $("rec-time").textContent = "";
  const clip = await recorder.stop();
  if (!clip?.blob?.size) return toast("Nothing was recorded.");
  const url = URL.createObjectURL(clip.blob);
  window.__showme.lastClip = clip;
  openSheet("Your clip", (body) => {
    (sheet.urls ||= []).push(url);
    body.append(h("video", { class: "preview", src: url, controls: true, playsinline: true }));
    body.append(h("p", { class: "fine" }, `${Math.round(clip.ms / 1000)} s · ${clip.type.includes("mp4") ? "MP4" : "WebM"}${S.mode === "snapshot" ? " · spoken snapshot answers aren't in the sound (the browser's voice can't be recorded)" : ""}`));
    body.append(h("div", { class: "row-actions" },
      h("button", { class: "btn", type: "button", on: { click: async () => {
        const how = await shareFile(clip.blob, clipName(clip.type), { title: "showme", text: "Shown by showme" });
        if (how === "saved") toast("Saved the clip.");
      } } }, navigator.canShare ? "Share" : "Save"),
      h("button", { class: "btn ghost", type: "button", on: { click: closeSheet } }, "Discard")));
  });
}

// ------------------------------------------------------------------ wiring

$("btn-start").addEventListener("click", () => start(S.mode));
$("btn-start-snapshot").addEventListener("click", () => {
  setMode("snapshot");
  start("snapshot");
});
$("code-input").addEventListener("keydown", (e) => e.key === "Enter" && start(S.mode));
$("btn-end").addEventListener("click", end);
function switchMode() {
  if (S.ar) {
    // snapshot mode uses the plain camera
    endLive();
    stopEverything();
    setMode("snapshot");
    return start("snapshot");
  }
  if (S.mode === "live") {
    endLive();
    startSnapshot();
  } else {
    unfreeze();
    S.liveFailures = 0;
    startLive();
  }
}
function toggleMenu(open = $("menu").hidden) {
  $("menu").hidden = !open;
  $("btn-menu").setAttribute("aria-expanded", String(open));
}
$("btn-menu").addEventListener("click", (e) => {
  e.stopPropagation();
  toggleMenu();
});
document.addEventListener("click", (e) => !$("menu").hidden && !$("menu").contains(e.target) && toggleMenu(false));
$("menu-mode").addEventListener("click", () => (toggleMenu(false), switchMode()));
$("menu-share").addEventListener("click", () => (toggleMenu(false), shareNow()));
$("menu-history").addEventListener("click", () => (toggleMenu(false), historySheet()));
$("menu-settings").addEventListener("click", () => (toggleMenu(false), settingsSheet()));
$("btn-history").addEventListener("click", historySheet);
$("btn-settings").addEventListener("click", settingsSheet);
$("btn-share").addEventListener("click", shareNow);
$("btn-rec").addEventListener("click", () => (recorder.recording ? stopRecording() : startRecording()));
$("btn-clear").addEventListener("click", clearDrawings);
$("sheet").addEventListener("click", (e) => e.target.closest("[data-close]") && closeSheet());
$("sheet-back").addEventListener("click", () => {
  sheet.stack.pop();
  showSheet();
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!$("sheet").hidden) closeSheet();
  toggleMenu(false);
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
$("btn-notthere").addEventListener("click", notThere);
const talkBtn = $("btn-talk");
talkBtn.addEventListener("pointerdown", pressTalk);
talkBtn.addEventListener("pointerup", releaseTalk);
talkBtn.addEventListener("pointercancel", releaseTalk);
talkBtn.addEventListener("contextmenu", (e) => e.preventDefault());
// (on a computer: hold the space bar)
document.addEventListener("keydown", (e) => {
  if (e.code === "Space" && !e.repeat && S.mode === "live" && S.phase === "live" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "")) pressTalk(e);
});
document.addEventListener("keyup", (e) => e.code === "Space" && talk.active && releaseTalk(e));
$("btn-repeat").addEventListener("click", () => {
  if (S.engine === "gemini") client?.sendText("[phone] repeat: Say the current step again, briefly.");
  else if (S.lastSay) {
    caption("model", S.lastSay, false);
    if (!(MOCK && params.get("speak") === "0")) speakText(S.lastSay);
  } else if (S.steps[S.current]) tell(S.steps[S.current].text);
});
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

// tap to talk (snapshot mode): tap, say it, tap again, as in live mode
let listener = null;
const hold = $("btn-hold");
hold.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  if (listener) return stopListening();
  if (S.busy) return;
  hush();
  try {
    listener = new Listener({ lang: effectiveLang(S.settings).lang, onPartial: (t) => caption("user", t, false) });
    listener.start();
    listener.startedAt = performance.now();
    hold.classList.add("held");
  } catch (err) {
    listener = null;
    toast(err.message);
  }
});
async function stopListening() {
  if (!listener) return;
  const l = listener;
  listener = null;
  hold.classList.remove("held");
  // (tapped again before there was time to say anything)
  if (performance.now() - l.startedAt < 350) {
    l.cancel();
    toast("Tap once, say it, then tap again.", 2600);
    return;
  }
  const text = await l.stop();
  if (text) ask(text);
  else toast("Didn't catch that. Tap the mic, say it, then tap again, or type.");
}

window.addEventListener("offline", () => banner("error", "You're offline."));
window.addEventListener("online", () => $("banner").dataset.kind === "error" && banner(null));
window.addEventListener("resize", layoutBottom);
document.addEventListener("visibilitychange", () => {
  // a session left running in the background costs money and can't see anything useful: the camera, tracking and
  // checks stop with it
  if (document.hidden && S.mode === "live" && client) endLive("Paused while showme was in the background. Tap Start to carry on.");
  else if (document.hidden && stream && S.mode === "snapshot") {
    stopFrames?.();
    stopFrames = null;
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
    S.cameraAsleep = true;
  }
  if (!document.hidden && S.cameraAsleep && S.phase === "snapshot") {
    S.cameraAsleep = false;
    openCamera({ audio: false }).then((s) => {
      stream = s;
      video.srcObject = s;
      video.play().catch(() => {});
      if (!stopFrames) stopFrames = onEveryFrame(video, onFrame);
    }).catch(() => toast("The camera didn't come back. Tap ✕ and Start again."));
  }
  if (!document.hidden && stream) keepAwake(true);
});

/** A small eye by the target while its step is being checked */
function placeEye(now) {
  const eye = $("eye");
  if (client?.checking) S.eyeUntil = now + 700;
  // (and for a moment after a check's verdict, so one answered between two frames shows it too)
  const verdictAt = client?.checkTimeline?.verdict;
  if (verdictAt) S.eyeUntil = Math.max(S.eyeUntil || 0, verdictAt + 700);
  const m = S.eyeUntil > now && S.mode === "live" ? currentMark() : null;
  const on = !!m?.shown && m.state === "ok";
  if (eye.hidden === on) eye.hidden = !on;
  if (on) S.eyeShown = (S.eyeShown || 0) + 1;
  if (!on) return;
  const e = m.sext || m.extent || { x0: -20, y0: -20 };
  const x = Math.max(4, m.shown[0] + Math.min(-30, e.x0 - 6)), y = Math.max(insets().top + 4, m.shown[1] + Math.min(-34, e.y0 - 22));
  eye.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
}

/** The last turn's and check's timings, for ?debug=1: each stage in ms from letting go of the button (or, for a
 *  note from the phone, from sending it), and the server's own (from receiving the request) */
function timingText() {
  const t = S.timings.turn, c = S.timings.check;
  const out = [];
  if (t) {
    const zero = t.release ?? t.sent;
    const ms = (v) => (v == null ? "–" : Math.round(v - zero));
    out.push(`turn (${t.job || "plan"}, ${t.model || "?"}, heard ${t.how || "-"})`);
    if (t.press != null && t.release != null) out.push(`  held ${Math.round(t.release - t.press)}`);
    out.push(`  heard ${ms(t.heard)} sent ${ms(t.sent)} 1st byte ${ms(t.firstByte)} 1st word ${ms(t.firstWord)}`);
    out.push(`  say ${ms(t.say)} 1st audio ${ms(t.firstAudio)} PLAY ${ms(t.playStart ?? t.firstAudio)} actions ${ms(t.actions)} end ${ms(t.end)}`);
    if (t.server) out.push(`  server: ${Object.entries(t.server).map(([k, v]) => `${k} ${Math.round(v)}`).join(" ")}`);
    if (t.frameAge != null) out.push(`  frame age ${Math.round(t.frameAge)}`);
  }
  out.push(meter.text() + (S.server?.spend ? ` · today ${formatDollars(S.server.spend.today)} of ${formatDollars(S.server.spend.cap)}` : ""));
  const p = S.timings.point;
  if (p) out.push(`point (${p.passes.map((x) => `${x.provider} ${Math.round(x.ms || 0)}${x.found ? "" : " ✗"}`).join(" → ") || "-"}): ${Math.round(p.ms)} ms${p.found ? "" : ", not found"}`);
  if (c) {
    out.push(`check (${c.reason || "-"}, ${c.model || "?"}${c.cropped ? ", close-up" : ""}${c.before ? ", before" : ""}): ${c.status} ${c.confidence != null ? Number(c.confidence).toFixed(2) : ""}`);
    out.push(`  capture→verdict ${c.capture != null ? Math.round(c.verdict - c.capture) : "–"}  request ${Math.round(c.verdict - c.sent)}`);
  }
  // what the check decided, and why (the rules: lib/verdict.js), and any check that failed
  const v = S.lastVerdict;
  if (v) out.push(`  → ${v.action}${v.hidden ? " (target hidden)" : ""}  ${S.checks || 0} checks ${JSON.stringify(S.checkReasons || {})}`);
  const e = client?.checkError;
  if (e) out.push(`  check failed ×${client.checkErrors}: ${e.status || ""} ${e.message}`);
  if (S.steps.length && !S.done && framesPaused()) out.push("  paused: nothing's happened for a while (talk or move to wake it)");
  // the artist's last drawing: how soon its first shape came, how many, how long it all took
  const a = S.artLast;
  if (a) {
    const ms = (v) => (v == null ? "–" : Math.round(v));
    out.push(a.error
      ? `draw "${a.subject.slice(0, 30)}": failed after ${ms(a.ms)} ms: ${a.error}`
      : `draw (${a.model || "?"}${a.speed ? `, ${a.speed}` : ""}): 1st shape ${ms(a.first)} ms, ${a.n} shapes in ${ms(a.ms)} ms${a.stop && a.stop !== "end_turn" && a.stop !== "stop" ? ` (${a.stop})` : ""}`);
  }
  if (S.artBusy) out.push(`  drawing ${S.artBusy} now`);
  return out.length ? `\n${out.join("\n")}` : "";
}

// ------------------------------------------------------------------ drawing with your finger, tapping what's drawn

// ------------------------------------------------------------------ your hands (hands.js)

/** Every camera frame: where your hands are (the ink goes under them), what a pointing finger's on, and your fingertip
 *  on the open step's target */
function seeHands(vw, vh, now) {
  // (only when there's something for it to do: marks to go under, you talking, to point while you do, or an X-ray to
  // touch the real thing under; the battery)
  const wanted = marks.marks.some((m) => m.step >= 0 || m.spec.finger) || talk.active || models.xrayUp();
  if (!hands.ready || !visionOn("hands") || !wanted || S.frozen || S.ar || S.phase === "idle" || S.mode !== "live") {
    if (marks.handShapes.length) marks.setHands([]);
    S.pointing = null;
    return;
  }
  const looks = hands.looks;
  hands.detect(video, vw, vh, now);
  if (hands.looks === looks) return; // (no new look this frame)
  marks.setHands(hands.hands);
  // (your hands in view: you're doing something, so it keeps watching)
  if (hands.hands.length) S.lastActivity = now;
  const p = hands.pointing();
  // (the buddy, resting, looks at your fingertip, and leans towards where you point)
  const map = marks.map();
  if (p?.at) buddy.attend(toScreen(map, p.at[0], p.at[1]), 14);
  else if (hands.hands[0]?.lm?.[8]) buddy.attend(toScreen(map, hands.hands[0].lm[8][0], hands.hands[0].lm[8][1]), 5);
  if (p) {
    const was = S.pointing;
    const at = was ? [was.at[0] + (p.at[0] - was.at[0]) * 0.4, was.at[1] + (p.at[1] - was.at[1]) * 0.4] : p.at;
    S.pointing = { at, since: was?.since ?? now, last: now };
    // (held for a moment while you talk: "this one?" means this one)
    if (talk.active && now - S.pointing.since > 250) S.pointedInTalk = { ...S.pointing };
  } else if (S.pointing && now - S.pointing.last > 300) S.pointing = null;
  touchTarget(now);
  feelXray(now);
}

/** Your fingertip on the real thing under an X-ray: the part under it lights up in the X-ray (the rest dim) and what
 *  flows through it surges, as a press would send it; held there a moment, it's said what that part is (models.feel) */
function feelXray(now) {
  if (!models.xrayUp()) return;
  // (your hands' shapes, so your real finger's painted in front of the insides)
  models.hands = marks.handShapes;
  const map = marks.map();
  const tips = hands.hands.filter((h) => h.lm?.[8]).map((h) => toScreen(map, h.lm[8][0], h.lm[8][1]));
  const found = models.feel(tips, now);
  if (!found) return;
  S.feels = (S.feels || 0) + 1;
  S.felt = found.part.id;
  navigator.vibrate?.(8);
  sound.lock?.();
  const name = found.part.label?.text || found.part.name;
  tell(found.part.about ? `${name}: ${found.part.about}` : name);
}

/** A circle or box mark just placed: the outline of the thing it rings (outline.js), for the pen to go round instead
 *  of an oval; looked at on the next frame, while the buddy's still flying there */
function traceOutline(m) {
  if (!outliner.ready || !visionOn("outline") || S.frozen || S.ar) return;
  requestAnimationFrame(() => {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !marks.marks.includes(m) || m.drawn) return;
    const map = marks.map();
    const t = marks.targetBox(m, map);
    const [sx, sy] = toScreen(map, m.u, m.v);
    const [cx, cy] = [sx + t.ox, sy + t.oy];
    const a = toImage(map, cx - t.w / 2, cy - t.h / 2), b = toImage(map, cx + t.w / 2, cy + t.h / 2);
    const box = t.w > 2 && t.h > 2 ? { x0: a[0], y0: a[1], x1: b[0], y1: b[1] } : null;
    const asked = performance.now();
    const r = outliner.trace(video, vw, vh, m.u, m.v, box);
    const set = !!r.points && marks.setOutline(m, r.points);
    S.lastOutline = { asked: Math.round(asked), pen: Math.round(m.t0), ms: outliner.stats.ms, set, why: r.reject || "" };
  });
}

/** An X-ray's outline: the real thing's own edge (the segmenter's, round its middle), so its insides show only within
 *  it; kept as px round the mark's spot, as its box is, and carried with the scene. Without one, its box. */
function traceXray(m) {
  if (!outliner.ready || !visionOn("outline") || S.frozen || S.ar || !m.model3d?.xray) return;
  requestAnimationFrame(() => {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !marks.marks.includes(m)) return;
    const map = marks.map();
    const [nx, ny] = toScreen(map, m.u, m.v);
    const xb = m.model3d.xray.box;
    const a = toImage(map, nx + xb.x, ny + xb.y), b = toImage(map, nx + xb.x + xb.w, ny + xb.y + xb.h);
    const r = outliner.trace(video, vw, vh, m.u, m.v, { x0: a[0], y0: a[1], x1: b[0], y1: b[1] });
    if (r.points?.length >= 3) m.model3d.xray.outline = r.points.map(([pu, pv]) => {
      const [x, y] = toScreen(map, pu, pv);
      return [x - nx, y - ny];
    });
    S.lastXrayOutline = { ms: outliner.stats.ms, set: !!m.model3d.xray.outline, why: r.reject || "" };
  });
}

/** What the model's told when you pointed while talking (and the frame it sees has a cyan ring on the spot) */
function pointingNote() {
  const p = S.pointedInTalk;
  if (!p || performance.now() - p.last > 4000) return "";
  S.pointedInTalk = null;
  S.pointings = (S.pointings || 0) + 1;
  const [u, v] = p.at;
  return `as they said this, the user was pointing with their finger at the spot ringed in cyan in the picture (${whereWords(u, v)}): "this", "that" or "here" means that spot.`;
}
const whereWords = (u, v) => `${v < 0.36 ? "top" : v > 0.64 ? "bottom" : "middle"} ${u < 0.36 ? "left" : u > 0.64 ? "right" : "centre"}`.replace("middle centre", "centre");

/** "That's it": your fingertip on the open step's target, for a moment, lights it up (a ring tightening, a soft ting, a
 *  tap of the phone's buzzer) before you press, plug or turn it. Once a step, unless you go away and come back. */
function touchTarget(now) {
  const m = currentMark();
  const tips = hands.hands.map((h) => h.lm[8]);
  if (!m || m.state !== "ok" || !m.drawn || !m.shown || !tips.length || S.done) {
    S.touchSince = 0;
    return;
  }
  const map = marks.map();
  const t = marks.targetBox(m, map);
  const [ox, oy] = xf(m.xf, t.ox, t.oy);
  const cx = m.shown[0] + ox, cy = m.shown[1] + oy;
  const reach = Math.max(26, Math.min(t.w || 0, t.h || 0) / 2 + 14);
  const near = tips.some(([u, v]) => {
    const [x, y] = toScreen(map, u, v);
    return Math.hypot(x - cx, y - cy) < reach;
  });
  if (!near) {
    if (S.touchSince && now - S.touchSince > 600) S.touchedStep = -1; // (gone away: it can light up again)
    S.touchSince = 0;
    return;
  }
  S.touchSince ||= now;
  if (now - S.touchSince < 200 || S.touchedStep === S.current) return;
  S.touchedStep = S.current;
  S.touches = (S.touches || 0) + 1;
  m.g.classList.remove("touching");
  void m.g.getBoundingClientRect();
  m.g.classList.add("touching");
  setTimeout(() => m.g.classList.remove("touching"), 1400);
  sound.lock();
  navigator.vibrate?.(12);
}

/** The ring where a pointing finger's pointing: while you talk (and a moment after), so you see what it'll take */
const reticle = (() => {
  const NS = "http://www.w3.org/2000/svg";
  const g = document.createElementNS(NS, "g");
  g.setAttribute("class", "reticle");
  g.innerHTML = `<circle class="halo" r="17"/><circle class="ring" r="17"/><path class="cross" d="M-25 0H-11M11 0H25M0 -25V-11M0 11V25"/><circle class="dot" r="2.6"/>`;
  overlay.appendChild(g);
  return g;
})();
function placeReticle(now) {
  const p = S.pointing || S.pointedInTalk;
  const show = !!p && (talk.active || (S.pointedInTalk && now - S.pointedInTalk.last < 1500)) && !S.frozen;
  reticle.classList.toggle("on", show);
  S.reticleAt = null;
  if (!show) return;
  const [x, y] = toScreen(marks.map(), p.at[0], p.at[1]);
  reticle.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
  S.reticleAt = [x, y];
}

const INK_FADE_MS = 25000; // your drawing goes this long after you made it
const INK_NEW_MS = 4000; // a drawing begun this long after the last one replaces it

const pad = new FingerPad({
  el: $("pad"),
  svg: $("overlay"),
  enabled: () => S.mode === "live" && S.phase === "live" && !!client?.ready && !S.frozen && !S.ar,
  // (each point where it is on the thing, in the frame the stroke began in: the phone may move while you draw)
  begin: () => (tracker.tw ? tracker.ref() : null),
  place: (x, y, ref) => {
    // (the buddy comes over and trails your finger as you draw)
    buddy.chase([x, y]);
    const [u, v] = toImage(marks.map(), x, y);
    return (ref && tracker.back(ref, u, v)) || [u, v];
  },
  marksAt: markAt,
  onStroke: addInk,
  onDrawing: drawingDone,
  onTap: tapMark,
});
window.__showme.pad = pad;

/** Your stroke (its points placed in the frame `ref` was taken at), kept on the thing you drew it on, as a mark is,
 *  in your colour */
function addInk(_pts, P, ref) {
  const now = performance.now();
  if (S.inkDoneAt && now - S.inkDoneAt > INK_NEW_MS) clearInk();
  S.inkDoneAt = 0;
  marks.add({ kind: "sketch", x: P[0][0], y: P[0][1], shapes: [{ kind: "finger", points: P }], finger: true }, { ref, step: -2, drawn: true });
}

function clearInk() {
  clearTimeout(S.inkFade);
  marks.clear((m) => !!m.spec.finger);
}

/** You've stopped drawing: the model sees it (in the next frame, which goes now) and, unless you're talking (then it
 *  goes with what you say), is told you drew something, to answer */
function drawingDone(strokes) {
  S.inkDoneAt = performance.now();
  S.drawings = (S.drawings || 0) + 1;
  clearTimeout(S.inkFade);
  S.inkFade = setTimeout(clearInk, INK_FADE_MS);
  S.forceFrame = true;
  if (talk.active) return;
  // (its shape as it is on the thing, which holds still, rather than as your finger went over the screen, which moved)
  const map = marks.map();
  const what = describeDrawing(strokes.map((d) => d.placed.map(([u, v]) => toScreen(map, u, v))), (x, y) => toImage(map, x, y));
  S.afterFrame = () => client?.sendText(`[phone] drew: the user drew on the screen with their finger (the cyan strokes in the frame): ${what}. Answer what they mean in a sentence or two: what it is, or, if they're asking whether it's the right one, whether it is.`);
}

/** What you drew, on each frame that goes to the model (in your colour, so it can tell it's yours) */
grabber.overlay = (ctx, w, h) => {
  // where you're pointing with your finger, while you talk (or just after: the frame that goes with what you said): a
  // cyan ring on the spot
  const recent = S.pointedInTalk && performance.now() - S.pointedInTalk.last < 4000 ? S.pointedInTalk : null;
  if (S.pointedInTalk && !recent && !talk.active) S.pointedInTalk = null;
  const p = talk.active ? S.pointing || recent : recent;
  if (p) {
    const r = Math.max(w, h) * 0.03;
    ctx.save();
    for (const [color, width] of [["rgba(0,0,0,0.6)", 7], [FINGER, 3.5]]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = (width * Math.max(w, h)) / 768;
      ctx.beginPath();
      ctx.arc(p.at[0] * w, p.at[1] * h, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }
  const ink = marks.marks.filter((m) => m.spec.finger && m.shown && m.shape && !m.g.classList.contains("leaving"));
  if (!ink.length) return;
  const map = marks.map();
  ctx.save();
  ctx.lineCap = ctx.lineJoin = "round";
  for (const m of ink) {
    const M = m.M || [1, 0, 0, 1];
    for (const st of m.shape.strokes) {
      const P = st.map(([x, y]) => toImage(map, m.shown[0] + M[0] * x + M[1] * y, m.shown[1] + M[2] * x + M[3] * y)).map(([u, v]) => [u * w, v * h]);
      for (const [color, width] of [["rgba(0,0,0,0.6)", 8], [FINGER, 4.5]]) {
        ctx.strokeStyle = color;
        ctx.lineWidth = (width * Math.max(w, h)) / 768;
        ctx.beginPath();
        P.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.stroke();
      }
    }
  }
  ctx.restore();
};

/** What a tap at (x, y) on the screen is on: { m, part } (a mark, by its drawing or its label; for a sketch, which of
 *  its shapes), or null */
function markAt(x, y) {
  const o = $("overlay").getBoundingClientRect();
  const boxes = [];
  for (const m of marks.marks) {
    // (a 3D model's own: model3d.js takes touches on it)
    if (!m.shown || m.state === "off" || m.spec.finger || m.model3d || m.step < 0 || m.g.classList.contains("leaving")) continue;
    if (m.kind === "sketch" && m.shape?.parts?.length) {
      // (each of a sketch's shapes on its own: a sketch can be spread all over the screen)
      const M = m.M || [1, 0, 0, 1];
      for (const part of m.shape.parts) {
        const pts = m.shape.strokes.slice(part.from, part.to).flat();
        const xs = pts.map((p) => m.shown[0] + M[0] * p[0] + M[1] * p[1]), ys = pts.map((p) => m.shown[1] + M[2] * p[0] + M[3] * p[1]);
        boxes.push({ m, part, x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) });
      }
      continue;
    }
    const e = m.sext || m.extent || { x0: -20, y0: -20, x1: 20, y1: 20 };
    boxes.push({ m, x0: m.shown[0] + e.x0, y0: m.shown[1] + e.y0, x1: m.shown[0] + e.x1, y1: m.shown[1] + e.y1 });
    if (m.pill?.isConnected && !m.pill.classList.contains("leaving")) {
      const r = m.pill.getBoundingClientRect();
      if (r.width) boxes.push({ m, x0: r.left - o.left, y0: r.top - o.top, x1: r.right - o.left, y1: r.bottom - o.top });
    }
  }
  const hit = hitTest(boxes, x, y);
  return hit ? { m: hit.m, part: hit.part || null } : null;
}

/** A mark in words, for the model: "your arrow on "HDMI port" (step 1)", "your note "push till it clicks"", "your
 *  crown (a doodle)", "your drawing" */
function markWords(m, part = null) {
  if (m.kind === "note") return m.spec.tag ? `your label "${m.label}"` : `your note "${m.label}"`;
  if (m.kind === "sketch") {
    const what = part ? (part.kind === "doodle" ? `${part.name} (a doodle)` : part.kind === "drawing" ? (part.name ? `drawing of ${part.name}` : "drawing") : part.kind) : "sketch";
    return `your ${what}${m.step > 0 ? ` on step ${m.step}` : ""}`;
  }
  return `your ${m.kind} on "${m.label}"${m.step > 0 ? ` (step ${m.step})` : ""}`;
}

/** You tapped a mark: it lights up, and the model's asked to say what it is */
function tapMark({ m, part }) {
  for (const n of [m.g, m.pill]) {
    if (!n) continue;
    n.classList.remove("tapped");
    void n.getBoundingClientRect();
    n.classList.add("tapped");
    setTimeout(() => n.classList.remove("tapped"), 700);
  }
  const now = performance.now();
  if (now - (S.tappedAt || 0) < 1500) return;
  S.tappedAt = now;
  S.taps = (S.taps || 0) + 1;
  navigator.vibrate?.(10);
  client?.sendText(`[phone] tapped: the user tapped ${markWords(m, part)}. Tell them about it in a sentence or two: what it is and what to do with it.`);
}

// the draw loop: marks follow the tracker, the buddy follows the marks
// (in AR the page's own animation frames can stop while the AR session runs, so its frames draw too)
let lastDraw = 0;
function drawOnce(now) {
  if (now - lastDraw < 6) return;
  lastDraw = now;
  marks.frame(now);
  models.frame(now, insets());
  // (while a model's being built, the buddy's at the part that's landing)
  // (once one's built: beside the part being talked about; showing how, beside the part to act on, while that's the
  // step they're on)
  const ml = models.lead;
  const byModel = ml && (ml.talk || !S.steps.length || ml.mark.step === S.current + 1);
  buddy.frame(S.phase === "idle" ? null : byModel ? ml : marks.lead(), now, models.pen || marks.pen);
  penSound(now);
  placeReticle(now);
  updateStatus();
  drawWave();
  const showNotThere = !S.done && S.phase !== "idle" && marks.marks.some((m) => m.state !== "off" && (m.kind === "arrow" || m.kind === "circle" || m.kind === "box"));
  placeEye(now);
  if (S.voice) renderModelCaption();
  if ($("btn-notthere").hidden === showNotThere) $("btn-notthere").hidden = !showNotThere;
  const showClear = S.phase !== "idle" && marks.marks.some(clearable);
  if ($("btn-clear").hidden === showClear) $("btn-clear").hidden = !showClear;
  if (DEBUG) {
    const t = tracker.stats;
    const head = S.ar ? `AR ${S.ar.tracking ? "tracking" : "lost"} · pins ${S.ar.pins.size} · ${JSON.stringify(S.ar.features)}` : `pts ${t.points} good ${t.good} in ${t.inliers} q ${(t.quality || 0).toFixed(2)} ${(t.ms || 0).toFixed(1)}ms fails ${t.fails}`;
    $("debug").textContent = `${head}\n` + marks.marks.map((m) => `#${m.id} ${m.kind} ${m.state} c${m.conf.toFixed(2)} ${m.pin ? m.pinState : `loc${tracker.anchors.get(m.anchor)?.local ?? "-"}`}`).join("\n") + timingText();
  }
}
/** What the clear button takes away: drawings, sketches, notes, labels and your own ink; not what points at the open
 *  step's target (the step needs it), nor a tick going by */
function clearable(m) {
  if (m.g.classList.contains("leaving") || m.step === -1) return false;
  const pointer = m.kind === "arrow" || m.kind === "circle" || m.kind === "box";
  return !(pointer && S.steps.length && !S.done && m.step === S.current + 1);
}
/** The clear button: the drawings wiped off (one being drawn stops), the step's own marks kept */
function clearDrawings() {
  const n = marks.marks.filter(clearable).length;
  if (!n) return;
  marks.clear(clearable, { as: "erased" });
  sound.whoosh(160, 300);
  navigator.vibrate?.(12);
  buddy.say("Cleared", 1100);
  S.cleared = (S.cleared || 0) + n;
}

/** The pen heard as it draws: its speed on the screen (a felt-tip's whisper, louder the quicker it goes) */
function penSound(now) {
  const pen = marks.pen;
  if (pen?.at && !pen.coming) {
    const was = S.penWas, dt = now - (S.penWasAt || now);
    const speed = was && dt > 0 && dt < 200 ? Math.hypot(pen.at[0] - was[0], pen.at[1] - was[1]) / (dt / 1000) : 0;
    sound.pen(speed, !!pen.writing);
    S.penWas = pen.at.slice();
    S.penWasAt = now;
  } else {
    S.penWas = null;
    sound.pen(0);
  }
}
function draw(now) {
  drawOnce(now);
  requestAnimationFrame(draw);
}
requestAnimationFrame(draw);

// the first time: before they've asked anything, the buddy says hi and names what it sees, to show it understands it
const HELLO = "[phone] hello: it's their first time with showme. Say hi in one short sentence (under 12 words) that shows you can see what's in front of them, and label up to five of the useful things you can see (each its real name, as printed on it when you can read it: a port, a valve, a breaker, a button). If there's a device in view (a TV, a console, a remote, a laptop, an appliance), add a second short sentence inviting them to say \"x-ray\" to see inside it. No steps, no doodles, nothing decorative. Then wait for them to ask.";

/** The first launch's hello (after the intro, or ?hello=1): once, a moment after the camera's on, unless they've
 *  already started talking or a task's going: it says hi and labels a few of the things it can see */
function helloOnce(c) {
  if (!S.helloDue) return;
  S.helloDue = false;
  setTimeout(() => {
    if (client !== c || !c.ready || S.phase !== "live" || S.steps.length || S.thinking || talk.active || S.redo) return;
    S.helloed = true;
    c.sendText(HELLO);
  }, MOCK ? 700 : 1800);
}

/** First launch: point it, hold to talk, it checks your work; then why the browser asks for the camera and mic */
function showIntro() {
  const intro = $("intro");
  const cards = [...intro.querySelectorAll(".intro-card")];
  const dots = [...intro.querySelectorAll(".intro-dots i")];
  let i = 0;
  const show = () => {
    intro.style.setProperty("--i", String(i));
    cards.forEach((c, k) => c.setAttribute("aria-hidden", String(k !== i)));
    dots.forEach((d, k) => d.classList.toggle("on", k === i));
    const last = i === cards.length - 1;
    $("intro-perm").hidden = !last;
    $("intro-next").textContent = last ? "Turn on the camera" : "Next";
  };
  const done = (go) => {
    markIntroSeen();
    intro.hidden = true;
    if (!go) return;
    if (!$("code-row").hidden && !$("code-input").value) $("code-input").focus();
    else $("btn-start").click();
  };
  $("intro-next").onclick = () => (i < cards.length - 1 ? ((i += 1), show()) : done(true));
  $("intro-skip").onclick = () => done(false);
  // (a swipe goes back and forth)
  let x0 = null;
  intro.ontouchstart = (e) => (x0 = e.touches[0].clientX);
  intro.ontouchend = (e) => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0;
    x0 = null;
    if (Math.abs(dx) < 40) return;
    i = Math.max(0, Math.min(cards.length - 1, i + (dx < 0 ? 1 : -1)));
    show();
  };
  intro.hidden = false;
  show();
}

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
  watchLayout();
  $("captions").hidden = !S.settings.captions;
  sound.muted = !S.settings.sounds;
  // the first time: three quick cards, and what the browser's about to ask
  if (!MOCK && !params.has("demo") && !introSeen()) {
    showIntro();
    // (and once the camera's on, the buddy says hi and names a few things it sees: helloOnce)
    S.helloDue = true;
  }
  if (params.get("hello") === "1") S.helloDue = true;
  $("status").dataset.demo = MOCK && !DEMO ? "true" : "";
  if (DEMO) {
    app.dataset.demo = "true";
    // (the demo shows the card and captions whatever the settings say)
    $("captions").hidden = false;
  }
  setMode(S.mode);
  setPhase("idle");
  if (MOCK) $("btn-start").textContent = MOCK === "live" ? "Start the live demo" : "Start the snapshot demo";
  if (MOCK === "1") setMode("snapshot");
  // AR mode, where the phone has it (Android Chrome)
  $("ar-toggle").checked = S.settings.ar;
  $("ar-toggle").addEventListener("change", (e) => {
    S.settings = { ...S.settings, ar: e.target.checked };
    saveSettings(S.settings);
  });
  arSupported().then((ok) => {
    S.arSupported = ok && MOCK !== "1";
    $("ar-row").hidden = !S.arSupported;
  });
})();
