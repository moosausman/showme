import assert from "node:assert/strict";
import { test } from "node:test";
import { Talk, TALK } from "../../public/talk.js";

/** A stand-in mic and clock: chunks are fed by hand */
function rig(mode = "hold") {
  let t = 0;
  const log = [];
  const tracks = [];
  const sound = { onChunk: null, startMic: async () => log.push("mic on"), stopMic: () => log.push("mic off") };
  const talk = new Talk({
    openMic: async () => {
      const track = { readyState: "live", stop() { this.readyState = "ended"; } };
      tracks.push(track);
      return { getTracks: () => [track] };
    },
    sound,
    mode: () => mode,
    now: () => t,
    onBegin: () => log.push("begin"),
    onChunk: (pcm, rms) => log.push(`chunk ${rms}`),
    onEnd: (e) => log.push(`end${e.cancelled ? " cancelled" : ""}`),
  });
  const tick = (ms) => (t += ms);
  const feed = (rms, n = 1) => {
    for (let i = 0; i < n; i++) {
      t += 40;
      sound.onChunk?.(new Int16Array(640), rms);
    }
  };
  return { talk, log, tracks, tick, feed, set mode(m) { mode = m; } };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("hold: listening only while held; the first 250 ms are kept; the track stops on release", async () => {
  const r = rig("hold");
  await r.talk.press();
  r.feed(0.05, 3); // (120 ms, before it's really listening)
  r.tick(150);
  await wait(TALK.minHoldMs + 30);
  assert.deepEqual(r.log.slice(0, 2), ["mic on", "begin"]);
  assert.equal(r.log.filter((x) => x.startsWith("chunk")).length, 3); // the buffered ones, sent after begin
  r.feed(0.05, 5);
  r.talk.release();
  assert.equal(r.log.at(-1), "end");
  assert.ok(r.log.includes("mic off"));
  assert.equal(r.tracks[0].readyState, "ended");
  assert.equal(r.talk.active, false);
  r.feed(0.05, 3); // (after release: nothing)
  assert.equal(r.log.filter((x) => x.startsWith("chunk")).length, 8);
});

test("hold: a tap under 250 ms is ignored (nothing sent), and the mic is let go", async () => {
  const r = rig("hold");
  await r.talk.press();
  r.feed(0.05, 2);
  r.tick(50);
  r.talk.release();
  assert.ok(!r.log.includes("begin"));
  assert.equal(r.log.filter((x) => x.startsWith("chunk")).length, 0);
  assert.equal(r.log.at(-1), "end cancelled");
  assert.equal(r.tracks[0].readyState, "ended");
});

test("hold: let go while the mic was still opening", async () => {
  const r = rig("hold");
  const p = r.talk.press();
  r.talk.release();
  await p;
  assert.equal(r.tracks[0].readyState, "ended");
  assert.ok(!r.log.includes("begin"));
});

test("tap: starts on a tap and keeps listening through pauses, till the second tap sends it", async () => {
  const r = rig("tap");
  await r.talk.press();
  assert.equal(r.log[1], "begin");
  r.feed(0.001, 10); // quiet before speaking doesn't stop it
  r.feed(0.05, 20); // speech
  r.feed(0.001, 100); // a 4 s pause to think: still listening
  assert.ok(r.talk.active);
  r.feed(0.05, 10);
  await r.talk.press(); // the second tap: sent
  assert.equal(r.talk.active, false);
  assert.equal(r.log.at(-1), "end");
  assert.equal(r.tracks[0].readyState, "ended");
});

test("tap: a second tap too soon to have said anything is a double tap: nothing's sent, and it says how", async () => {
  let shorts = 0;
  const r = rig("tap");
  r.talk.onShort = () => shorts++;
  await r.talk.press();
  r.feed(0.05, 3); // 120 ms
  await r.talk.press();
  assert.equal(r.log.at(-1), "end cancelled");
  assert.equal(shorts, 1);
  // (and the next tap starts listening again)
  await r.talk.press();
  assert.ok(r.talk.active);
});

test("tap: listening a long while to nothing turns the mic off; 45 s of talking is sent", async () => {
  let idle = 0;
  const q = rig("tap");
  q.talk.onIdle = () => idle++;
  await q.talk.press();
  q.feed(0.001, Math.ceil(TALK.noSpeechMs / 40) + 2);
  assert.equal(q.log.at(-1), "end cancelled");
  assert.equal(idle, 1);
  const r = rig("tap");
  await r.talk.press();
  r.feed(0.05, Math.ceil(TALK.maxMs / 40) + 2);
  assert.equal(r.log.at(-1), "end");
  assert.equal(r.talk.active, false);
});

test("tap: tapped again while the mic's still opening: let go, nothing sent", async () => {
  const r = rig("tap");
  const p = r.talk.press();
  await r.talk.press();
  await p;
  assert.equal(r.tracks[0].readyState, "ended");
  assert.equal(r.talk.active, false);
});

test("the mic's sound can't start (no audio, a broken context): it says so and isn't stuck, so the next tap works", async () => {
  const errors = [];
  let fail = true;
  const sound = { onChunk: null, startMic: async () => { if (fail) throw Object.assign(new Error("No microphone."), { code: "no_mic" }); }, stopMic: () => {} };
  const track = () => ({ readyState: "live", stop() { this.readyState = "ended"; } });
  const tracks = [];
  const talk = new Talk({
    openMic: async () => { const t = track(); tracks.push(t); return { getTracks: () => [t], getAudioTracks: () => [t] }; },
    sound, mode: () => "tap", onBegin: () => {}, onChunk: () => {}, onEnd: () => {}, onError: (e) => errors.push(e.code),
  });
  await talk.press();
  assert.deepEqual(errors, ["no_mic"]);
  assert.equal(talk.state, "idle");
  assert.equal(tracks[0].readyState, "ended");
  fail = false;
  await talk.press();
  assert.equal(talk.state, "listening");
});

test("the browser's own recognition has the mic (a stream with no audio track): it still listens, tap to tap", async () => {
  let began = 0, ended = 0;
  const sound = { onChunk: null, startMic: async () => { throw new Error("shouldn't be called"); }, stopMic: () => {} };
  const talk = new Talk({ openMic: async () => ({ getTracks: () => [], getAudioTracks: () => [] }), sound, mode: () => "tap", onBegin: () => began++, onChunk: () => {}, onEnd: () => ended++ });
  let t = 0;
  talk.now = () => t;
  await talk.press();
  assert.equal(talk.state, "listening");
  t += 2000;
  await talk.press();
  assert.equal(talk.state, "idle");
  assert.deepEqual([began, ended], [1, 1]);
});
