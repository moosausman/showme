// Reading Claude's streamed answer as it arrives: "<say>…</say><json>…</json>". The words inside <say> come out as
// they're written (for the caption), and each finished sentence as soon as it ends (so speech can start on it while
// the rest is still being written); everything after </say> is kept for the JSON.

export class SayParser {
  constructor({ onDelta = () => {}, onSentence = () => {}, onDone = () => {} } = {}) {
    this.onDelta = onDelta;
    this.onSentence = onSentence;
    this.onDone = onDone;
    this.buf = "";
    this.state = "before"; // before | in | after
    this.say = "";
    this.pending = ""; // said, not yet a whole sentence
    this.rest = "";
  }

  push(text) {
    if (this.state === "after") {
      this.rest += text;
      return;
    }
    this.buf += text;
    for (;;) {
      if (this.state === "before") {
        const i = this.buf.indexOf("<say>");
        if (i < 0) {
          // (no <say> at all, and plenty written: the model answered in another shape; keep it all for the end)
          if (this.buf.length > 400 && !/<s?a?y?$/.test(this.buf)) {
            this.rest = this.buf;
            this.buf = "";
            this.state = "after";
            this.onDone("", "");
          }
          return;
        }
        this.buf = this.buf.slice(i + 5);
        this.state = "in";
      }
      if (this.state === "in") {
        const end = this.buf.indexOf("</say>");
        if (end >= 0) {
          this.emit(this.buf.slice(0, end));
          this.rest = this.buf.slice(end + 6);
          this.buf = "";
          this.state = "after";
          this.finish();
          return;
        }
        // all but what might be the start of "</say>"
        const keep = Math.max(0, this.buf.length - 6);
        if (keep) {
          this.emit(this.buf.slice(0, keep));
          this.buf = this.buf.slice(keep);
        }
        return;
      }
    }
  }

  emit(text) {
    if (!text) return;
    this.say += text;
    this.onDelta(text);
    this.pending += text;
    // whole sentences, as soon as they end (not tiny ones: "OK." waits for more)
    for (;;) {
      const m = /^([\s\S]*?[.!?…])(\s+)/.exec(this.pending);
      if (!m || m[1].trim().length < 12) break;
      this.onSentence(m[1].trim());
      this.pending = this.pending.slice(m[0].length);
    }
  }

  finish() {
    const left = this.pending.trim();
    this.pending = "";
    this.onDone(this.say.trim(), left);
  }

  /** The stream ended: { say, rest } (what came after </say>, for the JSON) */
  end() {
    if (this.state === "in") {
      this.emit(this.buf);
      this.buf = "";
      this.state = "after";
      this.finish();
    } else if (this.state === "before") {
      this.rest = this.buf;
      this.state = "after";
      this.onDone("", "");
    }
    return { say: this.say.trim(), rest: this.rest };
  }
}
