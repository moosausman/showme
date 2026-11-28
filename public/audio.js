// Sound: one AudioContext, started from the Start tap (iPhone needs a tap before it plays anything). The mic goes out
// as 16 kHz PCM chunks; the model's voice (24 kHz PCM) comes back as chunks queued one after another, stopped at once
// when the user talks over it. Plus a chime for a step done.
import { base64ToBytes } from "./camera.js";

export class Sound {
  constructor() {
    this.ctx = null;
    this.next = 0;
    this.sources = new Set();
    this.onChunk = null; // (Int16Array, rms) => void
    this.level = 0;
  }

  /** Create and resume the context. Must be called from a tap. */
  async unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) throw Object.assign(new Error("This browser can't play sound."), { code: "no_audio" });
      this.ctx = new AC({ latencyHint: "interactive" });
      this.out = this.ctx.createGain();
      this.out.connect(this.ctx.destination);
    }
    // Safari 16.4+: play and record together, through the speaker
    try {
      if (navigator.audioSession) navigator.audioSession.type = "play-and-record";
    } catch {
      /* not there */
    }
    if (this.ctx.state !== "running") await this.ctx.resume();
    // a moment of silence, which wakes the output on iOS
    const b = this.ctx.createBuffer(1, 1, 22050);
    const s = this.ctx.createBufferSource();
    s.buffer = b;
    s.connect(this.out);
    s.start(0);
  }

  /** Start sending the mic (an audio track from the camera's stream) as PCM chunks */
  async startMic(stream) {
    const track = stream.getAudioTracks()[0];
    if (!track) throw Object.assign(new Error("No microphone."), { code: "no_mic" });
    if (!this.worklet) {
      await this.ctx.audioWorklet.addModule("pcm-worklet.js");
      this.worklet = true;
    }
    this.micSource = this.ctx.createMediaStreamSource(new MediaStream([track]));
    this.node = new AudioWorkletNode(this.ctx, "pcm-capture", { numberOfInputs: 1, numberOfOutputs: 0 });
    this.node.port.onmessage = (e) => {
      const pcm = new Int16Array(e.data.pcm);
      this.level = e.data.rms;
      this.onChunk?.(pcm, e.data.rms);
    };
    this.micSource.connect(this.node);
    if (this.recDest) this.micSource.connect(this.recDest);
  }

  stopMic() {
    try {
      this.micSource?.disconnect();
      this.node?.port.close();
    } catch {
      /* gone already */
    }
    this.micSource = null;
    this.node = null;
  }

  /** Queue a chunk of the model's voice (base64 16-bit PCM at `rate`); returns how long until it starts (s) */
  play(b64, rate = 24000) {
    return this.playPcm(base64ToBytes(b64), rate);
  }

  /** Queue raw 16-bit little-endian PCM bytes; returns how long until they start playing (s) */
  playPcm(bytes, rate = 24000) {
    if (!this.ctx) return 0;
    const n = bytes.length >> 1;
    if (!n) return 0;
    const view = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
    const f = new Float32Array(n);
    for (let i = 0; i < n; i++) f[i] = view.getInt16(i * 2, true) / 0x8000;
    const buf = this.ctx.createBuffer(1, n, rate);
    buf.copyToChannel(f, 0);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.out);
    const t = Math.max(this.ctx.currentTime + 0.04, this.next);
    src.start(t);
    this.next = t + buf.duration;
    this.sources.add(src);
    src.onended = () => this.sources.delete(src);
    return t - this.ctx.currentTime;
  }

  /** Play encoded audio (an MP3 from ElevenLabs) through the same output; resolves when it's finished (or stopped) */
  async playEncoded(bytes) {
    if (!this.ctx) return;
    const buf = await this.ctx.decodeAudioData(bytes.slice ? bytes.slice(0) : bytes);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.out);
    const t = Math.max(this.ctx.currentTime + 0.02, this.next);
    src.start(t);
    this.next = t + buf.duration;
    this.sources.add(src);
    return new Promise((resolve) => {
      src.onended = () => {
        this.sources.delete(src);
        resolve();
      };
    });
  }

  /** Stop the model's voice now (the user talked over it) */
  flush() {
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        /* ended */
      }
    }
    this.sources.clear();
    this.next = 0;
  }

  /** Whether the model's voice is playing */
  get playing() {
    return !!this.ctx && this.ctx.currentTime < this.next;
  }

  /** A stream of everything heard in the session (showme's voice, the chime and the mic), for a recorded clip */
  recordStream() {
    if (!this.ctx) return null;
    this.recDest = this.ctx.createMediaStreamDestination();
    this.out.connect(this.recDest);
    this.micSource?.connect(this.recDest);
    return this.recDest.stream;
  }

  stopRecordStream() {
    if (!this.recDest) return;
    try {
      this.out.disconnect(this.recDest);
      this.micSource?.disconnect(this.recDest);
    } catch {
      /* gone */
    }
    this.recDest = null;
  }

  /** A short cue: "listen" (a soft rising blip as the mic opens), "wrong" (two soft falling notes) */
  cue(kind) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime + 0.01;
    const notes = kind === "listen" ? [[740, 0, 0.09, 0.08], [988, 0.05, 0.11, 0.07]] : kind === "wrong" ? [[392, 0, 0.16, 0.12], [311, 0.12, 0.24, 0.12]] : [];
    for (const [freq, at, len, vol] of notes) {
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.type = kind === "wrong" ? "triangle" : "sine";
      o.frequency.value = freq;
      g.gain.setValueAtTime(0, t + at);
      g.gain.linearRampToValueAtTime(vol, t + at + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0008, t + at + len);
      o.connect(g).connect(this.out);
      o.start(t + at);
      o.stop(t + at + len + 0.02);
    }
  }

  /** A short two-note chime for a step done */
  chime() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime + 0.01;
    [
      [880, 0, 0.16],
      [1318.5, 0.09, 0.28],
    ].forEach(([freq, at, len]) => {
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.type = "sine";
      o.frequency.value = freq;
      g.gain.setValueAtTime(0, t + at);
      g.gain.linearRampToValueAtTime(0.18, t + at + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0008, t + at + len);
      o.connect(g).connect(this.out);
      o.start(t + at);
      o.stop(t + at + len + 0.02);
    });
  }
}
