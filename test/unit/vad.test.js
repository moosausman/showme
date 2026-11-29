// Hands-free: when you start and stop talking, from the mic's loudness (lib/vad.js)
import assert from "node:assert/strict";
import { test } from "node:test";
import { Vad } from "../../public/lib/vad.js";

/** Feed `ms` of chunks at a loudness (a number, or a function of the chunk's index); the events, with when (ms) */
function feed(vad, parts, echo = () => false) {
  const events = [];
  let t = 0;
  for (const [ms, rms] of parts) {
    for (let i = 0; i < ms / 40; i++, t += 40) {
      const e = vad.push(typeof rms === "function" ? rms(i) : rms, 40, echo(t));
      if (e) events.push([e, t]);
    }
  }
  return events;
}
// speech: loud, with the dips of syllables and short gaps between words
const speech = (i) => (i % 9 === 8 ? 0.012 : 0.06 + 0.03 * Math.sin(i));

test("silence and a quiet room: nothing", () => {
  assert.deepEqual(feed(new Vad(), [[5000, 0.003]]), []);
});

test("a sentence: it starts soon after the first word, and ends a little after the last", () => {
  const ev = feed(new Vad(), [[1000, 0.003], [2000, speech], [2000, 0.003]]);
  assert.equal(ev.length, 2);
  const [[a, ta], [b, tb]] = ev;
  assert.equal(a, "start");
  assert.ok(ta >= 1000 + 160 && ta < 1000 + 400, `started at ${ta}`);
  assert.equal(b, "end");
  assert.ok(tb >= 3000 + 1000 && tb < 3000 + 1400, `ended at ${tb}`);
});

test("a click, a clunk, a cough: not talking, or cancelled", () => {
  assert.deepEqual(feed(new Vad(), [[1000, 0.003], [80, 0.2], [2000, 0.003]]), [], "a click is too short to start");
  const cough = feed(new Vad(), [[1000, 0.003], [240, 0.2], [2000, 0.003]]);
  assert.deepEqual(cough.map((e) => e[0]), ["start", "cancel"], "a cough starts but says nothing");
});

test("a fan humming: the floor rises to it, and talking over it still counts", () => {
  const vad = new Vad();
  const ev = feed(vad, [[6000, (i) => 0.014 + 0.002 * Math.sin(i * 0.7)], [1500, (i) => 0.014 + speech(i)], [2000, 0.014]]);
  assert.ok(vad.floor > 0.008, `the floor learnt the hum: ${vad.floor}`);
  assert.deepEqual(ev.map((e) => e[0]), ["start", "end"]);
  assert.ok(ev[0][1] > 6000, "the hum alone never started it");
});

test("while showme's speaking: its own voice through the mic isn't you, talking over it is", () => {
  const echoing = () => true;
  // its voice coming back, fairly loud
  assert.deepEqual(feed(new Vad(), [[1000, 0.003], [3000, (i) => 0.035 + 0.01 * Math.sin(i)], [1000, 0.003]], echoing), []);
  // you, louder, over it
  const over = feed(new Vad(), [[1000, 0.003], [1500, (i) => 0.12 + 0.03 * Math.sin(i)], [2000, 0.003]], echoing);
  assert.equal(over[0]?.[0], "start");
});
