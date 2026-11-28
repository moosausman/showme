// Claude live: live mode with Claude as the brain. Claude has no real-time voice-and-video API, so this builds one
// from turns, with the same interface as LiveClient (the app can't tell them apart):
//
//   ears   only while the talk button's held (push to talk): that clip turned into words by ElevenLabs
//          (POST /api/listen); or, without ElevenLabs, the browser's own speech recognition
//   eyes   the newest camera frame (the app sends one a second)
//   brain  each time you say something: POST /api/turn with your words, that frame, the steps and the conversation
//          → what to say and what to do on screen, as the same tool calls Gemini Live makes
//   voice  the app's speak() (ElevenLabs, else the phone's voice); talking over it stops it
//   watch  while a step is open, every few seconds: how does it look in the newest frame? (POST /api/check: done,
//          wrong, not_yet or cant_see) The app decides what to do about it (lib/verdict.js)
//
// Events: open {resumed} · user-text {text} · model-text {text} · turn · tool {id, name, args} · busy {on} ·
//         check {status, what_is_off, confidence, step, frame} · closed

const CHECK_EVERY_MS = 2500;

export class ClaudeLive extends EventTarget {
  /** api(path, opts) → JSON; speak(text) → Promise (resolves when it's said); hush(): stop speaking;
   *  state() → {steps, current, done}; lang() → {lang, strict}; ears: "elevenlabs" | "browser" */
  constructor({ api, apiRaw, speak, hush, state, lang, ears }) {
    super();
    this.api = api;
    this.apiRaw = apiRaw;
    this.speak = speak;
    this.hush = hush;
    this.state = state;
    this.lang = lang;
    this.ears = ears;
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
  }

  emit(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  async connect() {
    this.ready = true;
    this.emit("open", { resumed: false });
    this.watch = setInterval(() => this.checkStep(), CHECK_EVERY_MS);
  }

  close() {
    this.ready = false;
    clearInterval(this.watch);
    try {
      this.rec?.abort();
    } catch {
      /* stopped */
    }
    this.rec = null;
    this.hush?.();
  }

  // ---------------------------------------------------------------- eyes and the app's notes

  sendFrame(b64, frame) {
    this.frame = { b64, id: frame?.id, w: frame?.w, h: frame?.h, time: performance.now() };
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

  // ---------------------------------------------------------------- ears: only while the talk button's held

  /** The user started talking (pressed the button): showme stops speaking and listens */
  talkStart() {
    if (!this.ready) return false;
    if (this.speaking) this.hush?.();
    this.talking = true;
    this.chunks = [];
    this.heard = "";
    if (this.ears === "browser") this.startRecognition();
    return true;
  }

  /** 40 ms of 16 kHz mic audio while talking (ElevenLabs ears) */
  sendAudio(pcm) {
    if (this.talking && this.ears === "elevenlabs") this.chunks.push(pcm);
    return true;
  }

  /** The user let go: what they said goes to Claude (unless it was cancelled: an accidental tap) */
  talkEnd({ cancelled = false } = {}) {
    if (!this.talking) return false;
    this.talking = false;
    this.talkEndedAt = performance.now();
    if (this.ears === "browser") {
      this.cancelled = cancelled;
      try {
        this.rec?.stop();
      } catch {
        /* stopped */
      }
      return true;
    }
    const clip = this.chunks;
    this.chunks = [];
    // (at least ~300 ms of audio, or there's nothing to hear)
    if (!cancelled && clip.length >= 8) this.hear(clip);
    return true;
  }

  async hear(chunks) {
    const wav = toWav(chunks, 16000);
    try {
      const { lang } = this.lang();
      const res = await this.apiRaw(`/api/listen?lang=${encodeURIComponent(lang || "")}`, { method: "POST", headers: { "content-type": "audio/wav" }, body: wav });
      const text = (res.text || "").trim();
      if (!text || /^\(.*\)$|^\[.*\]$/.test(text)) return this.emit("heard-nothing"); // (no words, or just "(music)")
      this.emit("user-text", { text });
      this.turn(text);
    } catch (err) {
      console.warn("couldn't hear that:", err.message);
      this.emit("heard-nothing");
    }
  }

  /** No ElevenLabs: the browser's own recognition, for one press of the button (words appear as they're heard) */
  startRecognition() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return;
    try {
      this.rec?.abort();
    } catch {
      /* none */
    }
    const rec = new SR();
    this.rec = rec;
    this.cancelled = false;
    rec.lang = this.lang().lang || navigator.language;
    rec.continuous = true;
    rec.interimResults = true;
    let finalText = "";
    rec.onresult = (e) => {
      let interim = "";
      finalText = "";
      for (let i = 0; i < e.results.length; i++) {
        if (e.results[i].isFinal) finalText += e.results[i][0].transcript;
        else interim += e.results[i][0].transcript;
      }
      this.emit("user-partial", { text: (finalText + interim).trim() });
      this.heard = (finalText + interim).trim();
    };
    rec.onend = () => {
      if (this.rec !== rec) return;
      this.rec = null;
      const text = (finalText || this.heard || "").trim();
      if (this.cancelled || !text) return this.emit("heard-nothing");
      this.emit("user-text", { text });
      this.turn(text);
    };
    safeStart(rec);
  }

  // ---------------------------------------------------------------- brain

  /** One turn: what was said (or a [phone] note) and the newest frame → words and actions */
  async turn(said) {
    if (!this.ready) return;
    if (this.busy) {
      // (said while Claude's thinking: answered next, the newest only)
      this.queued = said;
      return;
    }
    this.busy = true;
    this.emit("busy", { on: true });
    try {
      // wait a moment for a frame if there's none yet, or (just after the user let go) for one taken after
      for (let i = 0; i < 15 && !this.frame; i++) await new Promise((r) => setTimeout(r, 100));
      const after = this.talkEndedAt && performance.now() - this.talkEndedAt < 1500 ? this.talkEndedAt : 0;
      for (let i = 0; i < 6 && after && this.frame.time < after; i++) await new Promise((r) => setTimeout(r, 100));
      const f = this.frame;
      if (!f) throw new Error("no camera frame yet");
      const st = this.state();
      const isNote = said.startsWith("[phone]");
      const res = await this.api("/api/turn", {
        method: "POST",
        body: JSON.stringify({ image: f.b64, width: f.w, height: f.h, said, steps: st.steps.map((s) => ({ text: s.text, done_when: s.done_when })), current: st.current, history: this.history, ...this.lang() }),
      });
      if (!this.ready) return;
      if (!isNote) this.history.push({ who: "user", text: said });
      if (res.say) this.history.push({ who: "you", text: res.say });
      if (this.history.length > 16) this.history.splice(0, this.history.length - 16);
      // what it does on screen, about the frame it looked at
      for (const a of res.actions || []) {
        const args = a.name === "point_at" ? { ...a.args, frame: f.id } : a.args;
        this.emit("tool", { id: `claude-${this.nextId++}`, name: a.name, args });
      }
      if (res.say) {
        this.emit("model-text", { text: res.say });
        this.emit("turn");
        this.speaking = true;
        try {
          await this.speak(res.say);
        } finally {
          this.speaking = false;
        }
      } else this.emit("turn");
    } catch (err) {
      console.warn("turn failed:", err.message);
      if (err.status === 401 || err.status === 503) {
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

  /** Check the open step in the newest frame; the verdict goes to the app as a "check" event (it decides what to do:
   *  lib/verdict.js) */
  async checkStep() {
    if (!this.ready || this.busy || this.checking) return;
    const st = this.state();
    if (!st.steps.length || st.done) return;
    const step = st.steps[st.current];
    const f = this.frame;
    if (!step?.done_when || !f || f.id === this.lastChecked) return;
    this.checking = true;
    this.lastChecked = f.id;
    const t0 = performance.now();
    try {
      const res = await this.api("/api/check", {
        method: "POST",
        body: JSON.stringify({ image: f.b64, width: f.w, height: f.h, step: { text: step.text, done_when: step.done_when, common_mistakes: step.common_mistakes || [] }, target: st.target || "", ...this.lang() }),
      });
      const now = this.state();
      // (only if it's still the same step)
      if (now.current === st.current && !now.done) this.emit("check", { ...res, step: st.current + 1, frame: f.id, ms: performance.now() - t0 });
    } catch (err) {
      if (err.status === 401) this.close();
    } finally {
      this.checking = false;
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
