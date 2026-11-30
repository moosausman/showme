// Talking. The mic is off until the big button's tapped (the default: tap, say it, tap again to send) or held (hold
// mode); it's asked for with its own getUserMedia, separate from the camera, and its track is stopped the moment it's
// done, so the phone's mic light goes off.
// - Tap mode: the first tap starts listening, the second sends what you said. A pause while you think doesn't stop it.
//   A second tap too quick to have said anything (under ~0.35 s) is taken for a double tap and nothing's sent
//   (onShort); listening 25 s to nothing at all turns the mic off (onIdle); 45 s sends what there is.
// - Hold mode: holding for under ~250 ms is taken for an accidental tap and nothing is sent.
// - Hands-free: see arm().
//
// Events (callbacks): onBegin() once it's really listening, onChunk(pcm, rms) for each 40 ms of 16 kHz audio after
// that (what came before it began is kept and sent first), onEnd({cancelled}) when it stops, onLevel(rms) for the
// waveform.

import { Vad } from "./lib/vad.js";

export const TALK = {
  minHoldMs: 250, // shorter than this, in hold mode, is an accidental tap
  minTapMs: 350, // tap mode: a second tap sooner than this is a double tap, not something said
  noSpeechMs: 25000, // tap mode: the mic goes off if nothing at all's been heard in this long
  maxMs: 45000, // what's been said is sent after this long, whatever happens
  speechRms: 0.012, // (loud enough to be someone talking, near the phone)
};

export class Talk {
  /** openMic() → MediaStream; sound: { startMic(stream), stopMic(), onChunk }; mode() → "hold" | "tap" | "free";
   *  echo() → whether showme's speaking (hands-free: its voice through the mic isn't you); onArm(on): hands-free
   *  started or stopped listening for you */
  constructor({ openMic, sound, mode, now = () => performance.now(), onBegin, onChunk, onEnd, onLevel, onError, echo = () => false, onArm = null, onShort = null, onIdle = null }) {
    Object.assign(this, { openMic, sound, mode, now, onBegin, onChunk, onEnd, onLevel, onError, echo, onArm, onShort, onIdle });
    this.state = "idle"; // idle | opening | pending (held, under minHoldMs) | listening | armed (hands-free, waiting for you)
    this.stream = null;
    this.buffer = [];
    this.free = false;
  }

  /** Whether you're being listened to (hands-free waiting for you to talk isn't: it's `armed`) */
  get active() {
    return this.state !== "idle" && this.state !== "armed";
  }

  get armed() {
    return this.free;
  }

  // ---------------------------------------------------------------- hands-free (lib/vad.js)
  // The mic's opened once and kept open; when you start talking, it's as if the button went down (with what you said
  // in the half second before it noticed, kept and sent first), and when you stop, as if it came up. The button
  // pauses and resumes it. The phone's mic light stays on while it's listening for you: that's the point.

  /** Start listening for you, hands-free */
  async arm() {
    if (this.state !== "idle") return;
    this.free = true;
    this.state = "opening";
    this.vad ||= new Vad();
    this.vad.reset();
    this.preroll = [];
    let stream;
    try {
      stream = await this.openMic();
    } catch (err) {
      this.state = "idle";
      this.free = false;
      this.onError?.(err);
      return;
    }
    if (this.state !== "opening" || !this.free) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.stream = stream;
    this.sound.onChunk = (pcm, rms) => this.chunk(pcm, rms);
    if (!(await this.startMic(stream))) return;
    if (this.state !== "opening") return;
    this.state = "armed";
    this.onArm?.(true);
  }

  /** The mic's sound into the PCM chunks; false (and everything let go, and said) if it can't start. A stream with no
   *  audio track (the browser's own recognition has the mic) has no chunks, and that's fine. */
  async startMic(stream) {
    if (typeof stream.getAudioTracks === "function" && !stream.getAudioTracks().length) return true;
    try {
      await this.sound.startMic(stream);
      return true;
    } catch (err) {
      // (it never got going: nothing left on, nothing stuck "opening", so the next tap works)
      this.free = false;
      this.state = "idle";
      this.sound.onChunk = null;
      stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
      this.onError?.(err);
      return false;
    }
  }

  /** Stop listening for you (what you were saying, if anything, is dropped) */
  disarm() {
    if (!this.free) return;
    this.free = false;
    if (this.state === "idle") return;
    this.stop(true);
    this.onArm?.(false);
  }

  /** The button went down (hold mode), or was tapped (tap mode: start, or stop if it's already listening;
   *  hands-free: pause, or listen again) */
  async press() {
    if (this.mode() === "free") return this.free ? this.disarm() : this.arm();
    if (this.mode() === "tap" && this.active) {
      // the second tap: send it (unless it came too soon to have said anything, or before the mic was even on)
      if (this.now() - this.t0 < TALK.minTapMs || this.state === "opening") {
        this.stop(true);
        this.onShort?.();
        return;
      }
      return this.stop(false);
    }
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
    if (!(await this.startMic(stream))) return;
    if (this.state !== "opening") return;
    this.state = "pending";
    if (this.released) return this.release();
    // in tap mode (or once held long enough) it's really listening
    if (this.mode() === "tap") this.begin();
    else this.holdTimer = setTimeout(() => this.state === "pending" && this.begin(), Math.max(0, TALK.minHoldMs - (this.now() - this.t0)));
  }

  /** The button came up (hold mode only) */
  release() {
    if (this.mode() === "tap" || this.mode() === "free") return;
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
    if (this.free) return this.freeChunk(pcm, rms);
    const now = this.now();
    if (rms > TALK.speechRms) {
      this.heard = true;
      this.lastLoud = now;
    }
    if (this.state === "pending" || this.state === "opening") this.buffer.push([pcm, rms]);
    else if (this.state === "listening") this.onChunk?.(pcm, rms);
    if (now - this.t0 > TALK.maxMs) return this.stop(false);
    // (tap mode keeps listening through pauses, till it's tapped again; but not for ever to nothing at all)
    if (this.mode() === "tap" && this.state === "listening" && !this.heard && now - this.t0 > TALK.noSpeechMs) {
      this.stop(true);
      this.onIdle?.();
    }
  }

  /** Hands-free: a chunk while waiting for you (kept, the last half second of them) or while you talk */
  freeChunk(pcm, rms) {
    const ev = this.vad.push(rms, 40, !!this.echo());
    if (this.state === "armed") {
      this.preroll.push([pcm, rms]);
      if (this.preroll.length > 12) this.preroll.shift();
      if (ev === "start") {
        this.state = "listening";
        this.t0 = this.now();
        this.onBegin?.();
        for (const [p, r] of this.preroll) this.onChunk?.(p, r);
        this.preroll = [];
      }
    } else if (this.state === "listening") {
      this.onChunk?.(pcm, rms);
      if (ev === "end" || ev === "cancel") {
        this.state = "armed";
        this.onEnd?.({ cancelled: ev === "cancel" });
      }
    }
  }

  /** Stop: the mic track is stopped at once (the phone's mic light goes off) */
  stop(cancelled) {
    if (this.state === "idle") return;
    if (this.free && this.state !== "opening" && !cancelled) {
      // (hands-free: the end of what you said, and listening for you again)
      if (this.state === "listening") {
        this.state = "armed";
        this.vad.reset();
        this.onEnd?.({ cancelled: false });
      }
      return;
    }
    this.free = false;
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
