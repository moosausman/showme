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
    this.stats = { pen: 0, whoosh: 0, land: 0, lock: 0, scan: 0, blip: 0 }; // (how many of each were made: for the tests)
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

  /** Load the mic's worklet ahead of time (at the start), so the first tap to talk doesn't wait for it and lose the
   *  start of what was said */
  prepareMic() {
    if (!this.ctx?.audioWorklet) return Promise.resolve(false);
    this.workletLoading ||= this.ctx.audioWorklet.addModule("pcm-worklet.js").then(() => (this.worklet = true)).catch((err) => {
      this.workletLoading = null;
      throw err;
    });
    return this.workletLoading;
  }

  /** Start sending the mic (an audio track from the camera's stream) as PCM chunks */
  async startMic(stream) {
    const track = stream.getAudioTracks()[0];
    if (!track) throw Object.assign(new Error("No microphone."), { code: "no_mic" });
    if (!this.ctx) await this.unlock();
    if (!this.worklet) await this.prepareMic();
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

  // ---------------------------------------------------------------- the pen and the buddy, heard
  // All made here from filtered noise (no files): a felt-tip's whisper while ink goes down, following the pen's speed;
  // a soft sweep of air as the buddy flies, panned the way it goes; a tiny tick as the pen touches down; a soft "ting"
  // when your finger's on the right thing. Quiet under showme's voice; off with the other sounds. Through the same
  // output as the voice, so a recorded clip has them.

  noise() {
    if (!this.noiseBuf) {
      const n = this.ctx.sampleRate * 2;
      this.noiseBuf = this.ctx.createBuffer(1, n, this.ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      let seed = 12345;
      for (let i = 0; i < n; i++) {
        seed = (seed * 1103515245 + 12345) >>> 0;
        d[i] = (seed / 4294967296) * 2 - 1;
      }
    }
    const s = this.ctx.createBufferSource();
    s.buffer = this.noiseBuf;
    return s;
  }

  /** The pen moving at `speed` px/s (0: lifted), writing or drawing: called every frame while showme draws */
  pen(speed, writing = false) {
    if (!this.ctx || this.muted) return this.penStop();
    const now = this.ctx.currentTime;
    const v = Math.min(1, Math.max(0, speed) / 900);
    if (v <= 0.02) {
      if (this.penNode) {
        this.penNode.gain.gain.setTargetAtTime(0, now, 0.04);
        if (!this.penIdleAt) this.penIdleAt = now;
        else if (now - this.penIdleAt > 1.5) this.penStop();
      }
      return;
    }
    this.penIdleAt = 0;
    if (!this.penNode) {
      const src = this.noise();
      src.loop = true;
      const band = this.ctx.createBiquadFilter();
      band.type = "bandpass";
      band.Q.value = 0.8;
      band.frequency.value = 2400;
      const air = this.ctx.createBiquadFilter();
      air.type = "highpass";
      air.frequency.value = 900;
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      src.connect(band).connect(air).connect(gain).connect(this.out);
      src.start();
      this.penNode = { src, band, gain };
      this.stats.pen++;
    }
    // (a hand's grain: never quite even)
    const grain = 0.85 + Math.random() * 0.3;
    const duck = this.playing ? 0.45 : 1;
    this.penNode.gain.gain.setTargetAtTime(Math.pow(v, 0.7) * 0.06 * grain * duck, now, 0.03);
    this.penNode.band.frequency.setTargetAtTime(1700 + v * 1700 + (writing ? 500 : 0), now, 0.05);
  }

  penStop() {
    if (!this.penNode) return;
    try {
      this.penNode.src.stop();
      this.penNode.src.disconnect();
    } catch {
      /* stopped */
    }
    this.penNode = null;
    this.penIdleAt = 0;
  }

  /** The buddy flying `dx` px across the screen in `ms`: a soft sweep of air, panned the way it goes */
  whoosh(dx, ms) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime + 0.005, len = Math.max(0.16, Math.min(0.7, ms / 1000));
    const src = this.noise();
    const band = this.ctx.createBiquadFilter();
    band.type = "bandpass";
    band.Q.value = 1.4;
    band.frequency.setValueAtTime(380, t);
    band.frequency.exponentialRampToValueAtTime(1500, t + len * 0.45);
    band.frequency.exponentialRampToValueAtTime(520, t + len);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(this.playing ? 0.025 : 0.05, t + len * 0.4);
    gain.gain.exponentialRampToValueAtTime(0.0005, t + len);
    let node = src.connect(band).connect(gain);
    if (this.ctx.createStereoPanner) {
      const pan = this.ctx.createStereoPanner();
      const p = Math.max(-0.8, Math.min(0.8, dx / 320));
      pan.pan.setValueAtTime(-p * 0.5, t);
      pan.pan.linearRampToValueAtTime(p, t + len);
      node = node.connect(pan);
    }
    node.connect(this.out);
    src.start(t, Math.random() * 1.2);
    src.stop(t + len + 0.05);
    this.stats.whoosh++;
  }

  /** The pen touching down to draw: a tiny soft tick */
  land() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime + 0.005;
    const src = this.noise();
    const hp = this.ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 2600;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.07, t);
    gain.gain.exponentialRampToValueAtTime(0.0005, t + 0.035);
    src.connect(hp).connect(gain).connect(this.out);
    src.start(t, Math.random());
    src.stop(t + 0.05);
    this.stats.land++;
  }

  /** An X-ray's beam passing over the thing (`ms` long): a soft rising sweep of air, with a faint tone gliding up
   *  under it */
  scan(ms) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime + 0.01, len = Math.max(0.4, Math.min(2, ms / 1000));
    const vol = this.playing ? 0.012 : 0.026;
    const src = this.noise();
    const band = this.ctx.createBiquadFilter();
    band.type = "bandpass";
    band.Q.value = 6;
    band.frequency.setValueAtTime(500, t);
    band.frequency.exponentialRampToValueAtTime(3200, t + len);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(vol, t + len * 0.2);
    gain.gain.linearRampToValueAtTime(vol * 0.7, t + len * 0.8);
    gain.gain.exponentialRampToValueAtTime(0.0005, t + len);
    src.connect(band).connect(gain).connect(this.out);
    src.start(t, Math.random());
    src.stop(t + len + 0.05);
    const o = this.ctx.createOscillator(), og = this.ctx.createGain();
    o.type = "triangle";
    o.frequency.setValueAtTime(330, t);
    o.frequency.exponentialRampToValueAtTime(660, t + len);
    og.gain.setValueAtTime(0, t);
    og.gain.linearRampToValueAtTime(vol * 0.35, t + len * 0.3);
    og.gain.exponentialRampToValueAtTime(0.0003, t + len);
    o.connect(og).connect(this.out);
    o.start(t);
    o.stop(t + len + 0.05);
    this.stats.scan++;
  }

  /** A part found by an X-ray's beam: a short soft blip, the `n`th a step up a pentatonic scale from the last (a few
   *  found at once: one) */
  blip(n = 1) {
    if (!this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    if (this.blipAt && now - this.blipAt < 0.05) return;
    this.blipAt = now;
    const t = now + 0.005;
    const steps = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24];
    const freq = 880 * Math.pow(2, steps[(Math.max(1, n) - 1) % steps.length] / 12);
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(this.playing ? 0.012 : 0.028, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0005, t + 0.12);
    o.connect(g).connect(this.out);
    o.start(t);
    o.stop(t + 0.14);
    this.stats.blip++;
  }

  /** Your finger's on the right thing: a soft, high "ting" */
  lock() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime + 0.01;
    for (const [freq, at, vol] of [[1568, 0, 0.05], [2349.3, 0.06, 0.035]]) {
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.type = "sine";
      o.frequency.value = freq;
      g.gain.setValueAtTime(0, t + at);
      g.gain.linearRampToValueAtTime(vol, t + at + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0006, t + at + 0.32);
      o.connect(g).connect(this.out);
      o.start(t + at);
      o.stop(t + at + 0.35);
    }
    this.stats.lock++;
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
