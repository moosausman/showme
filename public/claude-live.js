// Claude live: live mode with Claude as the brain. Claude has no real-time voice-and-video API, so this builds one
// from turns, with the same interface as LiveClient (the app can't tell them apart):
//
//   ears   only while the talk button's held (push to talk). With ElevenLabs: streamed to its realtime
//          speech-to-text as you talk (the words are ready the moment you let go), or the clip sent after (batch)
//          if realtime isn't available. Without: the browser's own speech recognition.
//   eyes   the newest camera frame (the app sends one a second)
//   brain  each thing said: POST /api/turn, streamed. Claude writes the spoken words first, and the server turns each
//          sentence into speech (ElevenLabs, raw PCM) while Claude is still writing the steps and marks, which
//          arrive last as the same tool calls Gemini Live makes.
//   voice  the streamed audio, played as it arrives; or the phone's own voice
//   watch  checks of the open step, when the app asks (it watches the tracker for a change that's settled):
//          done / wrong / not_yet / cant_see, decided on by the app (lib/verdict.js)
//
// Every turn and check is timed (this.timeline, this.checkTimeline) for the ?debug=1 overlay and the latency bench.
//
// Events: open {resumed} · user-text {text} · user-partial {text} · model-text {text} (pieces) · audio {data, rate}
//         · turn · tool {id, name, args} · busy {on} · check {status, what_is_off, confidence, step, frame, ref}
//         · timing {kind, ...} · heard-nothing · closed

import { bytesToBase64 } from "./camera.js";

export class ClaudeLive extends EventTarget {
  /** api(path, opts) → JSON; stream(path, body) → Response (streamed); speak(text) → Promise (the phone's voice, or
   *  ElevenLabs for words that didn't come with the turn); hush(); playing() → is showme's voice still playing;
   *  state() → {steps, current, done, target}; lang() → {lang, strict}; choice(job) → {model?, effort?, deep?};
   *  ears: "elevenlabs" | "browser"; tts: () => voice id to have the server speak with, or null */
  constructor({ api, apiRaw, stream, speak, hush, playing, state, lang, choice, ears, tts, extra = null }) {
    super();
    Object.assign(this, { api, apiRaw, stream, speak, hush, playing, state, lang, choice, ears, tts, extra });
    this.ready = false;
    this.sessionMs = 10 * 60 * 1000;
    this.frame = null; // { b64, id, w, h, time }
    this.history = [];
    this.busy = false;
    this.queued = null;
    this.nextId = 1;
    this.responses = [];
    this.chunks = [];
    this.talking = false; // the user (the talk button held)
    this.speaking = false; // showme talking
    this.realtimeOff = false;
    this.timeline = null;
    this.checkTimeline = null;
  }

  emit(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  async connect() {
    this.ready = true;
    this.emit("open", { resumed: false });
  }

  close() {
    this.ready = false;
    try {
      this.rec?.abort();
    } catch {
      /* stopped */
    }
    this.rec = null;
    this.rt?.close();
    this.rt = null;
    this.hush?.();
  }

  // ---------------------------------------------------------------- eyes and the app's notes

  sendFrame(b64, frame) {
    this.frame = { b64, id: frame?.id, w: frame?.w, h: frame?.h, time: performance.now() };
    return true;
  }

  /** Which model checks: the one chosen for checks (Settings), or, for a second opinion, a smarter one */
  checkModel(second = false) {
    const chosen = this.choice("check");
    if (!second) return chosen;
    return { model: chosen.model && !/haiku/.test(chosen.model) ? chosen.model : "claude-sonnet-5-5" };
  }

  /** Stop what showme's saying now, and the rest of this turn's words with it (you started talking, or the step got
   *  done while it was still on about it) */
  cut() {
    if (!this.busy && !this.speaking) return false;
    this.cutTurn = this.turnId;
    this.hush?.();
    return true;
  }

  /** A [phone] note from the app, or something typed */
  sendText(text) {
    if (!text) return false;
    if (!text.startsWith("[phone]")) this.emit("user-text", { text });
    this.turn(text);
    return true;
  }

  respond(id, name, response) {
    this.responses.push({ id, name, response });
    return true;
  }

  // ---------------------------------------------------------------- ears: only while you're talking (tapped, or held)

  /** The user started talking (pressed the button): showme stops speaking and listens */
  talkStart() {
    if (!this.ready) return false;
    if (this.speaking) this.cut();
    this.talking = true;
    this.chunks = [];
    this.heard = "";
    this.timeline = { press: performance.now() };
    if (this.ears === "browser") this.startRecognition();
    else if (!this.realtimeOff) this.openRealtime();
    return true;
  }

  /** 40 ms of 16 kHz mic audio while talking (ElevenLabs ears): streamed to realtime, and kept for a batch fallback */
  sendAudio(pcm) {
    if (!this.talking || this.ears !== "elevenlabs") return true;
    this.chunks.push(pcm);
    this.rt?.send(pcm);
    return true;
  }

  /** The user let go: what they said goes to Claude (unless it was cancelled: an accidental tap) */
  async talkEnd({ cancelled = false } = {}) {
    if (!this.talking) return false;
    this.talking = false;
    this.talkEndedAt = performance.now();
    if (this.timeline) this.timeline.release = this.talkEndedAt;
    if (this.ears === "browser") {
      this.cancelled = cancelled;
      if (!this.rec) {
        // (the browser had already stopped listening by itself and couldn't start again: what it heard goes now)
        if (!cancelled) this.heardText(this.recDone || "");
        return true;
      }
      try {
        this.rec.stop();
      } catch {
        /* stopped */
      }
      return true;
    }
    const clip = this.chunks;
    this.chunks = [];
    const rt = this.rt;
    this.rt = null;
    if (cancelled) {
      rt?.close();
      return true;
    }
    if (clip.length < 5) {
      // (under ~200 ms of sound: nothing to hear, and it says so rather than doing nothing)
      rt?.close();
      this.emit("heard-nothing", {});
      return true;
    }
    // realtime: the words are (nearly) ready; else the clip goes to batch speech-to-text
    let text = null;
    if (rt) {
      text = await rt.commit().catch(() => null);
      rt.close();
      if (text != null && this.timeline) this.timeline.how = "realtime";
    }
    if (text == null) return this.hear(clip);
    this.heardText(text);
    return true;
  }

  heardText(text) {
    text = (text || "").trim();
    if (this.timeline) this.timeline.heard = performance.now();
    if (!text || /^\(.*\)$|^\[.*\]$/.test(text)) return this.emit("heard-nothing"); // (no words, or just "(music)")
    this.emit("user-text", { text });
    this.turn(text);
  }

  /** ElevenLabs realtime speech-to-text for this press (the socket opens as the button goes down) */
  openRealtime() {
    const rt = new RealtimeStt({ apiRaw: this.apiRaw, lang: this.lang().lang, onPartial: (text) => this.emit("user-partial", { text }) });
    this.rt = rt;
    rt.open().catch((err) => {
      // (a plan without realtime transcription: batch from now on)
      if (err.status && err.status !== 429) this.realtimeOff = true;
      if (this.rt === rt) this.rt = null;
    });
  }

  /** Batch speech-to-text: the whole clip after letting go */
  async hear(chunks) {
    if (this.timeline) this.timeline.how = "batch";
    const wav = toWav(chunks, 16000);
    try {
      const { lang } = this.lang();
      const res = await this.apiRaw(`/api/listen?lang=${encodeURIComponent(lang || "")}`, { method: "POST", headers: { "content-type": "audio/wav" }, body: wav });
      this.heardText(res.text);
    } catch (err) {
      console.warn("couldn't hear that:", err.message);
      // (the server couldn't do it, not silence: said differently)
      this.emit("heard-nothing", { error: String(err?.message || err).slice(0, 120), status: err?.status || 0 });
    }
  }

  /** No ElevenLabs: the browser's own recognition, while you talk (words appear as they're heard). Browsers stop
   *  listening by themselves on a pause: while you're still talking it starts again, keeping what it heard. */
  startRecognition(keep = false) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      this.emit("heard-nothing", { error: "this browser can't hear you without ElevenLabs on the server" });
      return;
    }
    try {
      this.rec?.abort();
    } catch {
      /* none */
    }
    if (!keep) {
      this.recDone = "";
      this.recRestarts = 0;
      this.cancelled = false;
    }
    const rec = new SR();
    this.rec = rec;
    rec.lang = this.lang().lang || navigator.language;
    rec.continuous = true;
    rec.interimResults = true;
    const join = (...parts) => parts.map((p) => (p || "").trim()).filter(Boolean).join(" ");
    let finalText = "", interim = "", error = "";
    rec.onresult = (e) => {
      interim = "";
      finalText = "";
      for (let i = 0; i < e.results.length; i++) {
        if (e.results[i].isFinal) finalText += e.results[i][0].transcript;
        else interim += e.results[i][0].transcript;
      }
      this.heard = join(this.recDone, finalText, interim);
      this.emit("user-partial", { text: this.heard });
    };
    rec.onerror = (e) => {
      error = e?.error || "error";
    };
    rec.onend = () => {
      if (this.rec !== rec) return;
      this.recDone = join(this.recDone, finalText || interim);
      // still talking: the browser stopped on its own (a pause, its time limit); it listens again, unless it can't
      if (this.talking && !this.cancelled && !/not-allowed|service-not-allowed|audio-capture/.test(error) && this.recRestarts++ < 30) {
        return this.startRecognition(true);
      }
      this.rec = null;
      if (this.timeline) this.timeline.how = "browser";
      // (still talking but it can't listen again: what it heard waits for the second tap, talkEnd)
      if (this.talking || this.cancelled) return;
      this.heardText(this.recDone);
    };
    safeStart(rec);
  }

  // ---------------------------------------------------------------- brain

  /** One turn, streamed: what was said (or a [phone] note) and the newest frame → words first, then actions */
  async turn(said) {
    if (!this.ready) return;
    if (this.busy) {
      // (said while Claude's thinking: answered next, the newest only)
      this.queued = said;
      return;
    }
    this.busy = true;
    this.emit("busy", { on: true });
    const isNote = said.startsWith("[phone]");
    // (which turn this is, and whether it's about the steps (a note from the app) or answering you)
    const turnId = (this.turnId = (this.turnId || 0) + 1);
    this.turnNote = isNote;
    // (what the app knows about what was said: pointing with a finger at something while saying it)
    const extra = !isNote && this.extra?.();
    if (extra) said = `${said}\n[phone: ${extra}]`;
    // pointing again (after a mistake, or a lost mark) is its own, quicker job
    const job = /^\[phone\] (wrong|Re-point)/.test(said) ? "point" : "plan";
    const tl = isNote || !this.timeline || this.timeline.sent ? { press: null } : this.timeline;
    this.timeline = tl;
    tl.job = job;
    try {
      // wait a moment for a frame if there's none yet, or (just after the user let go) for one taken after
      for (let i = 0; i < 15 && !this.frame; i++) await new Promise((r) => setTimeout(r, 100));
      const after = this.talkEndedAt && performance.now() - this.talkEndedAt < 1500 ? this.talkEndedAt : 0;
      for (let i = 0; i < 24 && after && this.frame.time < after; i++) await new Promise((r) => setTimeout(r, 25));
      const f = this.frame;
      if (!f) throw new Error("no camera frame yet");
      tl.frameAge = performance.now() - f.time;
      const st = this.state();
      const voice = this.tts?.();
      tl.sent = performance.now();
      const res = await this.stream("/api/turn", {
        image: f.b64, width: f.w, height: f.h, said, job,
        steps: st.steps.map((s) => ({ text: s.text, done_when: s.done_when })), current: st.current, history: this.history,
        ...this.lang(), ...this.choice(job),
        ...(voice ? { tts: { voice } } : {}),
      });
      tl.firstByte = performance.now();
      let say = "";
      let audio = false;
      await readLines(res, (ev) => {
        if (!this.ready) return;
        if (ev.t === "sayd") {
          tl.firstWord ??= performance.now();
          this.emit("model-text", { text: ev.text });
        } else if (ev.t === "say") {
          tl.say = performance.now();
          say = ev.text;
        } else if (ev.t === "audio") {
          if (this.cutTurn === turnId) return; // (cut short: the rest isn't said)
          if (!audio) {
            audio = true;
            tl.firstAudio = performance.now();
            this.speaking = true;
          }
          this.emit("audio", { data: ev.data, rate: ev.rate });
        } else if (ev.t === "actions") {
          tl.actions = performance.now();
          // what it does on screen, about the frame it looked at
          for (const a of ev.actions || []) {
            const args = a.name === "point_at" || a.name === "write" || a.name === "draw" ? { ...a.args, frame: f.id } : a.args;
            this.emit("tool", { id: `claude-${this.nextId++}`, name: a.name, args });
          }
        } else if (ev.t === "time") (tl.server ||= {})[ev.stage] = ev.ms;
        else if (ev.t === "end") {
          tl.end = performance.now();
          tl.model = ev.model;
          tl.usage = ev.usage;
        } else if (ev.t === "error") throw Object.assign(new Error(ev.message), { status: ev.status });
      });
      if (!this.ready) return;
      tl.sayChars = say.length;
      tl.audio = audio;
      if (!isNote) this.history.push({ who: "user", text: said });
      if (say) this.history.push({ who: "you", text: say });
      if (this.history.length > 16) this.history.splice(0, this.history.length - 16);
      this.emit("turn");
      this.emit("timing", { kind: "turn", ...tl });
      if (say && !audio && this.cutTurn !== turnId) {
        // no streamed audio (the phone's own voice, or ElevenLabs failed): say it now
        this.speaking = true;
        tl.firstAudio = performance.now();
        try {
          await this.speak(say);
        } finally {
          this.speaking = false;
        }
      } else if (audio) {
        // (speaking until the streamed audio's played out)
        while (this.ready && this.playing?.()) await new Promise((r) => setTimeout(r, 100));
        this.speaking = false;
      }
    } catch (err) {
      console.warn("turn failed:", err.message);
      if (err.status === 401 || err.status === 503 || err.code === "daily_cap") {
        this.close();
        this.emit("closed", { reason: err.message, fatal: true });
      } else this.emit("model-text", { text: "Sorry, I missed that. Say it again?" });
    } finally {
      this.busy = false;
      this.emit("busy", { on: false });
      if (this.queued && this.ready) {
        const q = this.queued;
        this.queued = null;
        this.turn(q);
      }
    }
  }

  // ---------------------------------------------------------------- watch: how is the open step going?

  /** Check the open step in `shot` ({b64, thumb, before, w, h, ref, id, capturedAt}: a close-up round the target, a
   *  small picture of the whole frame, and the close-up from when the step began; taken by the app when something
   *  happened there), or the newest frame. `second`: a second opinion (on an unsure "done", or on a "not yet" just
   *  after something happened) from a smarter model than the quick checker (Sonnet, unless the checker chosen in
   *  Settings is already a bigger one). The verdict goes to the app as a "check" event; it decides what to do
   *  (lib/verdict.js). */
  async checkStep(shot = null, reason = "", second = false) {
    if (!this.ready || this.checking) return false;
    const st = this.state();
    if (!st.steps.length || st.done) return false;
    const step = st.steps[st.current];
    const f = shot || this.frame;
    if (!step?.done_when || !f) return false;
    if (!shot && f.id === this.lastChecked) return false;
    this.checking = true;
    this.lastChecked = f.id;
    const t0 = performance.now();
    try {
      const res = await this.api("/api/check", {
        method: "POST",
        timeoutMs: 12000, // (a look that takes longer than this is out of date anyway: the next one goes)
        body: JSON.stringify({
          image: f.b64, width: f.w, height: f.h, ...(shot?.thumb ? { thumb: shot.thumb } : {}), ...(shot?.before ? { before: shot.before } : {}),
          step: { text: step.text, done_when: step.done_when, common_mistakes: step.common_mistakes || [] },
          target: st.target || "", ...this.checkModel(second),
        }),
      });
      const now = this.state();
      this.checkTimeline = { kind: "check", reason, capture: shot?.capturedAt, sent: t0, verdict: performance.now(), status: res.status, confidence: res.confidence, model: res.model, cropped: !!shot?.thumb, before: !!shot?.before };
      this.emit("timing", this.checkTimeline);
      // (only if it's still the same step)
      if (now.current === st.current && !now.done) this.emit("check", { ...res, step: st.current + 1, frame: f.id, ref: shot?.ref, ms: performance.now() - t0, reason, second });
      return true;
    } catch (err) {
      // (shown in ?debug=1: a check that fails is otherwise silent)
      this.checkError = { at: performance.now(), status: err.status || 0, message: String(err?.message || err).slice(0, 120) };
      this.checkErrors = (this.checkErrors || 0) + 1;
      console.warn("step check failed:", this.checkError);
      if (err.status === 401) this.close();
      return false;
    } finally {
      this.checking = false;
    }
  }
}

/** Newline-delimited JSON events from a streamed response, each handed to `on` as it arrives */
export async function readLines(res, on) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) on(JSON.parse(line));
    }
  }
  if (buf.trim()) on(JSON.parse(buf));
}

/** ElevenLabs realtime speech-to-text over a WebSocket, for one press of the talk button: the mic streams to it while
 *  held; on release a commit, and the committed words come back (usually well under a second) */
export class RealtimeStt {
  constructor({ apiRaw, lang, onPartial }) {
    Object.assign(this, { apiRaw, lang, onPartial });
    this.queue = [];
    this.partial = "";
    this.closed = false;
  }

  async open() {
    const t = await this.apiRaw("/api/stt-token", { method: "POST", body: "{}" });
    if (this.closed) return;
    const q = new URLSearchParams({ model_id: t.model, token: t.token, audio_format: "pcm_16000", commit_strategy: "manual" });
    if (this.lang) q.set("language_code", this.lang.split("-")[0]);
    const ws = new WebSocket(`${t.url}?${q}`);
    this.ws = ws;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("realtime speech-to-text took too long to open")), 3000);
      ws.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error("realtime speech-to-text failed"));
      };
    });
    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.message_type === "partial_transcript") {
        this.partial = msg.text || "";
        this.onPartial?.(this.partial);
      } else if (msg.message_type === "committed_transcript") this.committed?.(msg.text || "");
      else if (/error|exceeded|limited/.test(msg.message_type || "")) this.failed?.(new Error(msg.message_type));
    };
    for (const pcm of this.queue) this.sendNow(pcm);
    this.queue = [];
  }

  send(pcm) {
    if (this.ws?.readyState === WebSocket.OPEN) this.sendNow(pcm);
    else if (!this.closed) this.queue.push(pcm);
  }

  sendNow(pcm) {
    this.ws.send(JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: bytesToBase64(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)), commit: false, sample_rate: 16000 }));
  }

  /** Finish: the committed words (or, if they don't come quickly, what was heard so far) */
  commit() {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return reject(new Error("not open"));
      const timer = setTimeout(() => (this.partial ? resolve(this.partial) : reject(new Error("no words in time"))), 2500);
      this.committed = (text) => {
        clearTimeout(timer);
        resolve(text || this.partial);
      };
      this.failed = (err) => {
        clearTimeout(timer);
        reject(err);
      };
      this.ws.send(JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: 16000 }));
    });
  }

  close() {
    this.closed = true;
    try {
      this.ws?.close();
    } catch {
      /* closed */
    }
  }
}

function safeStart(rec) {
  try {
    rec.start();
  } catch {
    /* already started */
  }
}

/** 16-bit mono PCM chunks as a WAV file */
export function toWav(chunks, rate) {
  const n = chunks.reduce((s, c) => s + c.length, 0);
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + n * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, n * 2, true);
  let o = 44;
  for (const c of chunks) for (let i = 0; i < c.length; i++, o += 2) v.setInt16(o, c[i], true);
  return new Uint8Array(buf);
}
