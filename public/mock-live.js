// ?mock=live: a stand-in for the Live session that plays a script of transcripts and tool calls at set times
// (public/mock/live-script.json, or ?script=/path.json), so the whole live UI runs with no API and no cost. It has
// the same interface as LiveClient.
//
// A script event:
//   { "at": ms, "type": "user-text" | "model-text", "text": "…" }
//   { "at": ms, "type": "tool", "name": "point_at", "args": {…}, "seenAgo": ms, "withFrame": true }
//   { "at": ms, "type": "turn" } · { "at": ms, "type": "interrupted" }
// A point_at answers as if the model saw the frame sent `seenAgo` ms earlier (the latency a real model has). In a
// test, a mark's "point" or "box" can be { "truth": "name" }: looked up, for the frame it "saw", by
// window.__showmeMockVision(canvas) (the test harness's stand-in for a model's eyes).

export class MockLive extends EventTarget {
  constructor({ scriptUrl = "mock/live-script.json", speak = true } = {}) {
    super();
    this.scriptUrl = scriptUrl;
    this.speak = speak && "speechSynthesis" in window;
    this.frames = [];
    this.timers = [];
    this.responses = [];
    this.texts = [];
    this.ready = false;
    this.sessionMs = 5 * 60 * 1000;
    this.nextId = 1;
  }

  emit(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  async connect() {
    const res = await fetch(this.scriptUrl, { cache: "no-store" });
    if (!res.ok) throw Object.assign(new Error(`No mock script at ${this.scriptUrl}`), { code: "mock_missing" });
    this.script = await res.json();
    await new Promise((r) => setTimeout(r, 350)); // (as if connecting)
    this.ready = true;
    this.t0 = performance.now();
    this.emit("open", { resumed: false });
    for (const ev of this.script.events || []) {
      this.timers.push(setTimeout(() => this.play(ev), Math.max(0, ev.at || 0)));
    }
  }

  play(ev) {
    if (!this.ready) return;
    if (ev.type === "user-text" || ev.type === "model-text") {
      // (each line of a script is a turn of its own)
      if (ev.type === "model-text") this.emit("turn");
      this.emit(ev.type, { text: ev.text });
      if (ev.type === "model-text" && this.speak) {
        try {
          const u = new SpeechSynthesisUtterance(ev.text);
          u.rate = 1.05;
          speechSynthesis.speak(u);
        } catch {
          /* no voice */
        }
      }
      return;
    }
    if (ev.type === "turn" || ev.type === "interrupted") return this.emit(ev.type);
    if (ev.type === "tool") {
      const args = structuredClone(ev.args || {});
      const now = performance.now();
      const seen = this.seenFrame(now - (ev.seenAgo ?? 900));
      if (args.marks && seen) {
        for (const m of args.marks) {
          for (const key of ["point", "box"]) {
            if (m[key] && typeof m[key] === "object" && !Array.isArray(m[key]) && m[key].truth) {
              const t = seen.truth?.[m[key].truth];
              if (t) m[key] = key === "point" ? t.point : t.box;
              else delete m[key];
            }
          }
        }
      }
      if (ev.withFrame && seen) args.frame = seen.id;
      this.emit("tool", { id: `mock-${this.nextId++}`, name: ev.name, args });
    }
  }

  seenFrame(time) {
    let best = null;
    for (const f of this.frames) if (f.time <= time) best = f;
    return best ?? this.frames[0] ?? null;
  }

  sendAudio() {
    return true;
  }

  sendFrame(_b64, frame) {
    const truth = frame?.canvas && typeof window.__showmeMockVision === "function" ? window.__showmeMockVision(frame.canvas) : null;
    this.frames.push({ id: frame?.id, time: performance.now(), truth });
    while (this.frames.length > 20) this.frames.shift();
    return true;
  }

  sendText(text) {
    this.texts.push(text);
    return true;
  }

  respond(id, name, response) {
    this.responses.push({ id, name, response });
    return true;
  }

  close() {
    this.ready = false;
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    try {
      speechSynthesis.cancel();
    } catch {
      /* none */
    }
  }
}
