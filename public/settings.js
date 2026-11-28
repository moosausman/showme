// What the person chose, kept on this phone: the language showme speaks and listens in, the live voice, whether
// snapshot answers are read out, and (on Android) whether live mode uses AR.

const KEY = "showme:settings";

export const LANGUAGES = [
  ["auto", "Same as this phone"],
  ["en-US", "English"],
  ["es-ES", "Español"],
  ["fr-FR", "Français"],
  ["de-DE", "Deutsch"],
  ["it-IT", "Italiano"],
  ["pt-BR", "Português"],
  ["nl-NL", "Nederlands"],
  ["pl-PL", "Polski"],
  ["tr-TR", "Türkçe"],
  ["ru-RU", "Русский"],
  ["ar-SA", "العربية"],
  ["ur-PK", "اردو"],
  ["hi-IN", "हिन्दी"],
  ["bn-BD", "বাংলা"],
  ["id-ID", "Bahasa Indonesia"],
  ["vi-VN", "Tiếng Việt"],
  ["zh-CN", "中文"],
  ["ja-JP", "日本語"],
  ["ko-KR", "한국어"],
];

export const VOICES = [
  ["Puck", "Puck · upbeat"],
  ["Kore", "Kore · firm"],
  ["Charon", "Charon · informative"],
  ["Fenrir", "Fenrir · excitable"],
  ["Aoede", "Aoede · breezy"],
  ["Leda", "Leda · youthful"],
  ["Orus", "Orus · firm"],
  ["Zephyr", "Zephyr · bright"],
];

export const CLAUDE_MODELS = [
  ["", "The server's default"],
  ["claude-opus-5-5", "Claude Opus 5.5 · most capable"],
  ["claude-sonnet-5-5", "Claude Sonnet 5.5 · balanced"],
  ["claude-haiku-5-5", "Claude Haiku 5.5 · fastest"],
  ["custom", "Another model…"],
];
export const EFFORTS = [
  ["", "The server's default"],
  ["low", "Low · quickest replies"],
  ["medium", "Medium"],
  ["high", "High"],
  ["xhigh", "Extra high"],
  ["max", "Max · slowest, most careful"],
];
const MODEL_RE = /^claude-[a-z0-9][a-z0-9.-]{2,60}$/;

const DEFAULTS = { lang: "auto", voice: "Puck", speak: true, ar: true, engine: "claude", voiceOut: "elevenlabs", elVoice: "21m00Tcm4TlvDq8ikWAM", claudeModel: "", claudeEffort: "", talk: "hold" };

export function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || "{}");
    return {
      ...DEFAULTS,
      ...(LANGUAGES.some(([v]) => v === s.lang) ? { lang: s.lang } : {}),
      ...(VOICES.some(([v]) => v === s.voice) ? { voice: s.voice } : {}),
      ...(typeof s.speak === "boolean" ? { speak: s.speak } : {}),
      ...(typeof s.ar === "boolean" ? { ar: s.ar } : {}),
      ...(s.engine === "claude" || s.engine === "gemini" ? { engine: s.engine } : {}),
      ...(s.voiceOut === "elevenlabs" || s.voiceOut === "device" ? { voiceOut: s.voiceOut } : {}),
      ...(typeof s.elVoice === "string" && /^[A-Za-z0-9]{10,40}$/.test(s.elVoice) ? { elVoice: s.elVoice } : {}),
      ...(typeof s.claudeModel === "string" && MODEL_RE.test(s.claudeModel) ? { claudeModel: s.claudeModel } : {}),
      ...(EFFORTS.some(([v]) => v && v === s.claudeEffort) ? { claudeEffort: s.claudeEffort } : {}),
      ...(s.talk === "hold" || s.talk === "tap" ? { talk: s.talk } : {}),
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* private mode: for this visit only */
  }
}

/** The language to use: the chosen one, or the phone's; and whether it was chosen (then always used) */
export function effectiveLang(s) {
  if (s.lang && s.lang !== "auto") return { lang: s.lang, strict: true };
  return { lang: navigator.language || "en-US", strict: false };
}

/** Whether a language is written right to left */
export const isRtl = (lang) => /^(ar|ur|he|fa|ps|sd|ug|yi)\b/i.test(lang || "");

/** Whether a typed model name looks like one */
export const isModelName = (v) => MODEL_RE.test(v);

/** The Claude model and effort to send with a request (nothing: the server's defaults) */
export function claudeChoice(s) {
  return { ...(s.claudeModel ? { model: s.claudeModel } : {}), ...(s.claudeEffort ? { effort: s.claudeEffort } : {}) };
}
