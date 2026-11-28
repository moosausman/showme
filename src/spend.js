// The daily spending cap, per access code, on top of the rate limits: what each request cost (Claude's and Gemini's
// tokens, ElevenLabs' characters and seconds; prices in public/lib/prices.js) is added up per code per UTC day, and
// once a code's day reaches DAILY_SPEND_CAP_USD (default $5; 0 turns it off) its paid routes answer 429 daily_cap
// until midnight UTC.
//
// Kept in memory per Worker instance; bind a KV namespace as SPEND (wrangler.toml) for one count across instances.
// The code itself is never stored or logged: only a short hash of it.
import { callCost, voiceCost } from "../public/lib/prices.js";

const mem = new Map(); // `${day}:${key}` → dollars

export const today = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

/** The daily cap in dollars (0: no cap) */
export function capOf(env) {
  const v = Number(env.DAILY_SPEND_CAP_USD);
  return Number.isFinite(v) && v >= 0 && env.DAILY_SPEND_CAP_USD !== "" && env.DAILY_SPEND_CAP_USD != null ? v : 5;
}

/** A short, one-way name for an access code (FNV-1a), so the code itself is never kept */
export function codeKey(code) {
  let h = 2166136261;
  for (const ch of String(code)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return `c${(h >>> 0).toString(36)}`;
}

/** What a code has spent today, in dollars */
export async function spentToday(env, key, now = Date.now()) {
  const k = `${today(now)}:${key}`;
  let v = mem.get(k) || 0;
  if (env.SPEND?.get) {
    try {
      v = Math.max(v, Number(await env.SPEND.get(k)) || 0);
    } catch {
      /* KV unreachable: this instance's count */
    }
  }
  return v;
}

/** Add to what a code has spent today */
export async function addSpend(env, key, dollars, now = Date.now()) {
  if (!(dollars > 0)) return;
  const k = `${today(now)}:${key}`;
  const v = (await spentToday(env, key, now)) + dollars;
  mem.set(k, v);
  // (yesterday's go)
  for (const old of mem.keys()) if (!old.startsWith(today(now))) mem.delete(old);
  if (env.SPEND?.put) {
    try {
      await env.SPEND.put(k, String(v), { expirationTtl: 2 * 86400 });
    } catch {
      /* KV unreachable */
    }
  }
}

/** Whether a code's day is used up: { over, spent, cap } */
export async function overCap(env, key, now = Date.now()) {
  const cap = capOf(env);
  const spent = await spentToday(env, key, now);
  return { over: cap > 0 && spent >= cap, spent, cap };
}

/** What a request cost, from what it used: { calls: [{provider, model, usage}], ttsChars, sttSeconds, liveMinutes } */
export function costOf({ calls = [], ttsChars = 0, sttSeconds = 0, liveMinutes = 0 } = {}, livePerMinute = 0) {
  let d = voiceCost({ ttsChars, sttSeconds }) + liveMinutes * (livePerMinute || 0);
  for (const c of calls) d += callCost(c) || 0;
  return d;
}

export function resetSpend() {
  mem.clear();
}
