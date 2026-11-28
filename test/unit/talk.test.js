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

test("tap: starts on a tap, stops after 1.2 s of quiet once you've spoken", async () => {
  const r = rig("tap");
  await r.talk.press();
  assert.equal(r.log[1], "begin");
  r.feed(0.001, 10); // quiet before speaking doesn't stop it
  assert.ok(r.talk.active);
  r.feed(0.05, 20); // speech
  r.feed(0.001, Math.ceil(TALK.silenceMs / 40) - 2);
  assert.ok(r.talk.active);
  r.feed(0.001, 4);
  assert.equal(r.talk.active, false);
  assert.equal(r.log.at(-1), "end");
});

test("tap: a second tap stops it; never speaking stops it, cancelled", async () => {
  const r = rig("tap");
  await r.talk.press();
  r.feed(0.05, 5);
  await r.talk.press();
  assert.equal(r.talk.active, false);
  const q = rig("tap");
  await q.talk.press();
  q.feed(0.001, Math.ceil(TALK.noSpeechMs / 40) + 2);
  assert.equal(q.log.at(-1), "end cancelled");
});
