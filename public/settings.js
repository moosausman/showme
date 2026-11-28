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

const DEFAULTS = { lang: "auto", voice: "Puck", speak: true, ar: true };

export function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || "{}");
    return {
      ...DEFAULTS,
      ...(LANGUAGES.some(([v]) => v === s.lang) ? { lang: s.lang } : {}),
      ...(VOICES.some(([v]) => v === s.voice) ? { voice: s.voice } : {}),
      ...(typeof s.speak === "boolean" ? { speak: s.speak } : {}),
      ...(typeof s.ar === "boolean" ? { ar: s.ar } : {}),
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
