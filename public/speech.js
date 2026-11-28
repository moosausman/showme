// Snapshot mode's voice: the browser's own speech recognition (hold to talk) and speech synthesis. Safari has had
// recognition since 14.5; installed home-screen apps are inconsistent, so the typed box always stays.

const SR = typeof window !== "undefined" ? window.SpeechRecognition || window.webkitSpeechRecognition : null;
export const canListen = () => !!SR;
export const canSpeak = () => typeof window !== "undefined" && "speechSynthesis" in window;

export class Listener {
  constructor({ lang, onPartial } = {}) {
    this.lang = lang || navigator.language || "en-US";
    this.onPartial = onPartial;
    this.rec = null;
    this.text = "";
  }

  start() {
    if (!SR) throw Object.assign(new Error("This browser can't listen. Type instead."), { code: "no_speech" });
    this.text = "";
    this.done = new Promise((resolve) => {
      const rec = new SR();
      this.rec = rec;
      rec.lang = this.lang;
      rec.interimResults = true;
      rec.continuous = true;
      rec.onresult = (e) => {
        let s = "";
        for (let i = 0; i < e.results.length; i++) s += e.results[i][0].transcript;
        this.text = s.trim();
        this.onPartial?.(this.text);
      };
      rec.onerror = () => resolve(this.text);
      rec.onend = () => resolve(this.text);
      try {
        rec.start();
      } catch {
        resolve("");
      }
    });
  }

  /** Stop listening; resolves with what was heard */
  async stop() {
    try {
      this.rec?.stop();
    } catch {
      /* stopped */
    }
    const t = await Promise.race([this.done, new Promise((r) => setTimeout(() => r(this.text), 1500))]);
    return t || this.text;
  }
}

export function say(text, lang) {
  if (!canSpeak() || !text) return;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    if (lang) u.lang = lang;
    u.rate = 1.04;
    speechSynthesis.speak(u);
  } catch {
    /* no voice */
  }
}

export function hush() {
  try {
    if (canSpeak()) speechSynthesis.cancel();
  } catch {
    /* none */
  }
}

/** Say it and resolve when it's been said (or after a while, if the browser never says it ended); `onWord(charIndex)`
 *  as each word is spoken, where the browser says */
export function sayAndWait(text, lang, onWord = null) {
  if (!canSpeak() || !text) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, 1500 + text.length * 90);
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      if (lang) u.lang = lang;
      u.rate = 1.04;
      u.onend = done;
      u.onerror = done;
      if (onWord) u.onboundary = (e) => (e.name === "word" || e.name === undefined) && onWord(e.charIndex);
      speechSynthesis.speak(u);
    } catch {
      done();
    }
  });
}
