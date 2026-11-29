// Hands-free: when you've started talking, and when you've stopped, from the mic's loudness alone (the 40 ms chunks'
// RMS: talk.js). The phone's propped up and your hands are on the task, so there's no button to hold.
// - The room's own noise is learnt as it goes (a floor that falls quickly and rises slowly), so a fan or a fridge
//   doesn't count as talking; talking is well above it, and above a minimum.
// - It's talking once it's been loud for a moment (a click or a clunk isn't), and it's stopped once it's been quiet
//   for a while (the pauses between words aren't). Too short to have said anything: cancelled, nothing sent.
// - While showme's speaking, its own voice comes back through the mic (echo cancellation takes most of it out, not
//   all): it has to be a lot louder then to count, which is you talking over it.

export const VAD = {
  minRms: 0.016, // never quieter than this counts
  overFloor: 3.2, // how far above the room's noise talking is
  onsetMs: 180, // loud this long: talking
  hangMs: 1100, // quiet this long: stopped
  minSpeechMs: 380, // shorter than this: nothing said (a cough, a clunk)
  maxMs: 30000, // stops whatever happens
  echo: 2.8, // how much louder it has to be while showme's speaking
};

export class Vad {
  constructor(opts = {}) {
    this.o = { ...VAD, ...opts };
    this.floor = 0.004;
    this.speaking = false;
    this.loud = 0;
    this.quiet = 0;
    this.spoken = 0;
    this.length = 0;
  }

  /** How loud it has to be now to count */
  threshold(echo = false) {
    return Math.max(this.o.minRms, this.floor * this.o.overFloor) * (echo ? this.o.echo : 1);
  }

  /** One chunk: its RMS and how long it was (ms); `echo`: showme's speaking. Returns "start" (you've started talking),
   *  "end" (you've stopped), "cancel" (that was nothing), or null */
  push(rms, ms = 40, echo = false) {
    const th = this.threshold(echo);
    if (!this.speaking) {
      // (the room's noise: learnt only while nobody's talking, falling quickly to the quiet, rising slowly to a hum)
      this.floor = rms < this.floor ? this.floor * 0.85 + rms * 0.15 : this.floor * 0.995 + Math.min(rms, th) * 0.005;
      this.loud = rms > th ? this.loud + ms : Math.max(0, this.loud - ms * 0.5);
      if (this.loud >= this.o.onsetMs) {
        this.speaking = true;
        this.quiet = 0;
        this.spoken = this.loud;
        this.length = this.loud;
        return "start";
      }
      return null;
    }
    this.length += ms;
    // (once talking, quieter counts as still talking: the ends of words, the gaps between them)
    if (rms > th * 0.55) {
      this.quiet = 0;
      this.spoken += ms;
    } else this.quiet += ms;
    if (this.quiet >= this.o.hangMs || this.length >= this.o.maxMs) {
      this.speaking = false;
      this.loud = 0;
      return this.spoken >= this.o.minSpeechMs ? "end" : "cancel";
    }
    return null;
  }

  /** Forget it (the mic closed): the floor's kept */
  reset() {
    this.speaking = false;
    this.loud = 0;
    this.quiet = 0;
  }
}
