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
  ["", "Default for this job"],
  ["claude-fable-5-2", "Claude Fable 5.2 · biggest (slower, costs more)"],
  ["claude-opus-5-5", "Claude Opus 5.5 · very capable"],
  ["claude-sonnet-5-5", "Claude Sonnet 5.5 · balanced"],
  ["claude-haiku-5-5", "Claude Haiku 5.5 · fastest"],
  ["custom", "Another model…"],
];
export const EFFORTS = [
  ["", "Default (low)"],
  ["low", "Low · quickest replies"],
  ["medium", "Medium"],
  ["high", "High"],
  ["xhigh", "Extra high"],
  ["max", "Max · slowest, most careful"],
];
const MODEL_RE = /^claude-[a-z0-9][a-z0-9.-]{2,60}$/;

const DEFAULTS = { lang: "auto", voice: "Puck", speak: true, ar: true, engine: "claude", voiceOut: "elevenlabs", elVoice: "21m00Tcm4TlvDq8ikWAM", talk: "tap", planModel: "", checkModel: "", pointModel: "", snapshotModel: "", drawModel: "", buildModel: "", planEffort: "", deep: false, sounds: true, captions: true, sensitivity: "normal", debug: false, vision: true };

/** The jobs Claude does, and what each is set to (blank: the job's default, set on the server) */
export const JOBS = [
  ["planModel", "Planning and talking", "Sonnet 5.5"],
  ["checkModel", "Checking each step", "Haiku 5.5"],
  ["pointModel", "Pointing again", "Haiku 5.5"],
  ["snapshotModel", "Snapshot answers", "Opus 5.5"],
  ["drawModel", "Drawing what you ask for", "Opus 5.5"],
  ["buildModel", "3D models", "Opus 5.5"],
];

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
      // (the older single model and effort settings are the planning job's now)
      ...(typeof s.claudeModel === "string" && MODEL_RE.test(s.claudeModel) ? { planModel: s.claudeModel } : {}),
      ...(EFFORTS.some(([v]) => v && v === s.claudeEffort) ? { planEffort: s.claudeEffort } : {}),
      ...Object.fromEntries(JOBS.map(([k]) => [k, s[k]]).filter(([, v]) => typeof v === "string" && MODEL_RE.test(v))),
      ...(EFFORTS.some(([v]) => v && v === s.planEffort) ? { planEffort: s.planEffort } : {}),
      ...(typeof s.deep === "boolean" ? { deep: s.deep } : {}),
      // (tap to talk is the default now: an older saved "hold", which was the default then and never chosen, is tap)
      ...(s.talk === "tap" || s.talk === "free" || (s.talk === "hold" && s.talkChosen === true) ? { talk: s.talk } : {}),
      ...(s.talkChosen === true ? { talkChosen: true } : {}),
      ...(typeof s.sounds === "boolean" ? { sounds: s.sounds } : {}),
      ...(typeof s.captions === "boolean" ? { captions: s.captions } : {}),
      ...(["careful", "normal", "quick"].includes(s.sensitivity) ? { sensitivity: s.sensitivity } : {}),
      ...(typeof s.debug === "boolean" ? { debug: s.debug } : {}),
      ...(typeof s.vision === "boolean" ? { vision: s.vision } : {}),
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

/** The Claude model (and effort) to send for a job (nothing: the job's default on the server). "Deep" plans with the
 *  most capable model at high effort, unless a planning model's been picked. */
export function claudeChoice(s, job = "plan") {
  const pick = (k) => (s[k] ? { model: s[k] } : {});
  if (job === "check") return pick("checkModel");
  if (job === "point") return pick("pointModel");
  if (job === "snapshot") return pick("snapshotModel");
  if (job === "draw") return { ...pick("drawModel"), ...(s.deep ? { deep: true } : {}) };
  if (job === "build") return { ...pick("buildModel"), ...(s.deep ? { deep: true } : {}) };
  return { ...pick("planModel"), ...(s.planEffort ? { effort: s.planEffort } : {}), ...(s.deep ? { deep: true } : {}) };
}

/** Whether the first-launch cards have been seen on this phone */
export function introSeen() {
  try {
    return localStorage.getItem("showme:intro") === "seen";
  } catch {
    return false;
  }
}
export function markIntroSeen() {
  try {
    localStorage.setItem("showme:intro", "seen");
  } catch {
    /* private mode */
  }
}
