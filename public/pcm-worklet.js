// The mic, as 16-bit PCM at 16 kHz in 40 ms chunks (640 samples), with each chunk's loudness. Runs in the audio
// thread. Each output sample is the mean of the input samples it covers (a crude low-pass, enough for speech).
class PcmCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.pos = 0;
    this.acc = 0;
    this.cnt = 0;
    this.size = 640;
    this.buf = new Int16Array(this.size);
    this.n = 0;
    this.energy = 0;
    this.samples = 0;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i];
      this.energy += v * v;
      this.samples++;
      this.acc += v;
      this.cnt++;
      this.pos += 1;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        let s = this.acc / this.cnt;
        this.acc = 0;
        this.cnt = 0;
        s = s < -1 ? -1 : s > 1 ? 1 : s;
        this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        if (this.n === this.size) {
          const rms = Math.sqrt(this.energy / Math.max(1, this.samples));
          this.port.postMessage({ pcm: this.buf.buffer, rms }, [this.buf.buffer]);
          this.buf = new Int16Array(this.size);
          this.n = 0;
          this.energy = 0;
          this.samples = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor("pcm-capture", PcmCapture);
