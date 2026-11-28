// Push to talk. The mic is off until the big button is held (or, in tap mode, tapped); it's asked for with its own
// getUserMedia, separate from the camera, and its track is stopped the moment it's let go, so the phone's mic light
// goes off. Holding for under ~250 ms is taken for an accidental tap and nothing is sent. In tap mode it also stops by
// itself after ~1.2 s of quiet once you've spoken (or after a while if you never do).
//
// Events (callbacks): onBegin() once it's really listening (past the accidental-tap time), onChunk(pcm, rms) for
// each 40 ms of 16 kHz audio after that (what was said in the first 250 ms is kept and sent first), onEnd({cancelled})
// when it stops, onLevel(rms) for the waveform.

export const TALK = {
  minHoldMs: 250, // shorter than this, in hold mode, is an accidental tap
  silenceMs: 1200, // tap mode: stops after this much quiet once there's been speech
  noSpeechMs: 8000, // tap mode: stops if nothing's said at all
  maxMs: 30000, // stops whatever happens
  speechRms: 0.02,
};

export class Talk {
  /** openMic() → MediaStream; sound: { startMic(stream), stopMic(), onChunk }; mode() → "hold" | "tap" */
  constructor({ openMic, sound, mode, now = () => performance.now(), onBegin, onChunk, onEnd, onLevel, onError }) {
    Object.assign(this, { openMic, sound, mode, now, onBegin, onChunk, onEnd, onLevel, onError });
    this.state = "idle"; // idle | opening | pending (held, under minHoldMs) | listening
    this.stream = null;
    this.buffer = [];
  }

  get active() {
    return this.state !== "idle";
  }

  /** The button went down (hold mode), or was tapped (tap mode: start, or stop if it's already listening) */
  async press() {
    if (this.mode() === "tap" && this.active) return this.stop(false);
    if (this.active) return;
    this.state = "opening";
    this.t0 = this.now();
    this.heard = false;
    this.lastLoud = this.t0;
    this.released = false;
    this.buffer = [];
    let stream;
    try {
      stream = await this.openMic();
    } catch (err) {
      this.state = "idle";
      this.onError?.(err);
      return;
    }
    if (this.state !== "opening") {
      // (let go, or stopped, while the mic was opening)
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.stream = stream;
    this.sound.onChunk = (pcm, rms) => this.chunk(pcm, rms);
    await this.sound.startMic(stream);
    if (this.state !== "opening") return;
    this.state = "pending";
    if (this.released) return this.release();
    // in tap mode (or once held long enough) it's really listening
    if (this.mode() === "tap") this.begin();
    else this.holdTimer = setTimeout(() => this.state === "pending" && this.begin(), Math.max(0, TALK.minHoldMs - (this.now() - this.t0)));
  }

  /** The button came up (hold mode only) */
  release() {
    if (this.mode() === "tap") return;
    if (this.state === "opening") {
      this.released = true;
      if (this.now() - this.t0 < TALK.minHoldMs) this.stop(true);
      return;
    }
    if (this.state === "idle") return;
    this.stop(this.state === "pending" && this.now() - this.t0 < TALK.minHoldMs);
  }

  begin() {
    this.state = "listening";
    this.onBegin?.();
    for (const [pcm, rms] of this.buffer) this.onChunk?.(pcm, rms);
    this.buffer = [];
  }

  chunk(pcm, rms) {
    if (this.state === "idle") return;
    this.onLevel?.(rms);
    const now = this.now();
    if (rms > TALK.speechRms) {
      this.heard = true;
      this.lastLoud = now;
    }
    if (this.state === "pending" || this.state === "opening") this.buffer.push([pcm, rms]);
    else if (this.state === "listening") this.onChunk?.(pcm, rms);
    if (now - this.t0 > TALK.maxMs) return this.stop(false);
    if (this.mode() === "tap" && this.state === "listening") {
      if (this.heard && now - this.lastLoud > TALK.silenceMs) this.stop(false);
      else if (!this.heard && now - this.t0 > TALK.noSpeechMs) this.stop(true);
    }
  }

  /** Stop: the mic track is stopped at once (the phone's mic light goes off) */
  stop(cancelled) {
    if (this.state === "idle") return;
    const wasListening = this.state === "listening";
    clearTimeout(this.holdTimer);
    this.state = "idle";
    this.sound.stopMic();
    this.sound.onChunk = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.buffer = [];
    this.onEnd?.({ cancelled: cancelled || !wasListening });
  }
}
