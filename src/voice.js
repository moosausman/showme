// ElevenLabs: showme's voice (text to speech, streamed as MP3) and its ears (speech to text) for Claude live mode.
// The key stays here; the phone only ever gets the audio or the words.

export const ELEVEN_VOICES = [
  ["21m00Tcm4TlvDq8ikWAM", "Rachel · calm"],
  ["EXAVITQu4vr4xnAQ", "Sarah · soft"],
  ["JBFqnCBsd6RMkjVDRZzb", "George · warm"],
  ["nPczCjzI2devNBz1zQrb", "Brian · deep"],
  ["pNInz6obpgDQGcFmaJgB", "Adam · clear"],
];

export class VoiceError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

const BASE = "https://api.elevenlabs.io/v1";

/** Speak `text`: ElevenLabs' streamed response, as MP3, or (format "pcm") raw 16-bit PCM at 24 kHz, which the phone
 *  plays as it arrives */
export async function elevenSay(env, { text, voice, format = "mp3" }, fetchImpl = fetch) {
  if (!env.ELEVENLABS_API_KEY) throw new VoiceError("ELEVENLABS_API_KEY is not set", 503);
  const id = ELEVEN_VOICES.some(([v]) => v === voice) || voice === env.ELEVENLABS_VOICE_ID ? voice : env.ELEVENLABS_VOICE_ID || ELEVEN_VOICES[0][0];
  const outputFormat = format === "pcm" ? "pcm_24000" : "mp3_44100_128";
  const res = await fetchImpl(`${BASE}/text-to-speech/${encodeURIComponent(id)}/stream?output_format=${outputFormat}`, {
    method: "POST",
    headers: { "content-type": "application/json", "xi-api-key": env.ELEVENLABS_API_KEY, accept: format === "pcm" ? "audio/pcm" : "audio/mpeg" },
    body: JSON.stringify({ text, model_id: env.ELEVENLABS_TTS_MODEL || "eleven_flash_v2_5" }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new VoiceError(`ElevenLabs answered ${res.status}: ${detail}`, res.status === 429 ? 429 : res.status === 401 ? 503 : 502);
  }
  return res;
}

/** Hear a clip (audio bytes): { text, language } */
export async function elevenListen(env, { audio, type = "audio/wav", lang = "" }, fetchImpl = fetch) {
  if (!env.ELEVENLABS_API_KEY) throw new VoiceError("ELEVENLABS_API_KEY is not set", 503);
  const form = new FormData();
  form.append("model_id", env.ELEVENLABS_STT_MODEL || "scribe_v2");
  form.append("file", new Blob([audio], { type }), type.includes("wav") ? "speech.wav" : "speech.webm");
  if (lang) form.append("language_code", lang.split("-")[0]);
  const res = await fetchImpl(`${BASE}/speech-to-text`, {
    method: "POST",
    headers: { "xi-api-key": env.ELEVENLABS_API_KEY },
    body: form,
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new VoiceError(`ElevenLabs answered ${res.status}: ${detail}`, res.status === 429 ? 429 : res.status === 401 ? 503 : 502);
  }
  const data = await res.json();
  return { text: typeof data.text === "string" ? data.text.trim() : "", language: data.language_code || "" };
}

/** A single-use token for ElevenLabs' realtime speech-to-text, so the phone can stream its mic straight there while
 *  the button's held (the key never leaves the server). Plans without realtime transcription get an error here. */
export async function elevenSttToken(env, fetchImpl = fetch) {
  if (!env.ELEVENLABS_API_KEY) throw new VoiceError("ELEVENLABS_API_KEY is not set", 503);
  const res = await fetchImpl(`${BASE}/single-use-token/realtime_scribe`, {
    method: "POST",
    headers: { "xi-api-key": env.ELEVENLABS_API_KEY },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 200);
    throw new VoiceError(`ElevenLabs answered ${res.status}: ${detail}`, res.status === 429 ? 429 : 502);
  }
  const data = await res.json();
  if (!data?.token) throw new VoiceError("ElevenLabs returned no token");
  return {
    token: data.token,
    url: "wss://api.elevenlabs.io/v1/speech-to-text/realtime",
    model: env.ELEVENLABS_REALTIME_STT_MODEL || "scribe_v2_realtime",
  };
}
