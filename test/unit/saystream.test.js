import assert from "node:assert/strict";
import { test } from "node:test";
import { SayParser } from "../../src/saystream.js";
import { modelFor, thinkingOff } from "../../src/models.js";

function run(chunks) {
  const out = { deltas: [], sentences: [], done: null };
  const p = new SayParser({ onDelta: (d) => out.deltas.push(d), onSentence: (s) => out.sentences.push(s), onDone: (say, left) => (out.done = { say, left }) });
  for (const c of chunks) p.push(c);
  out.end = p.end();
  return out;
}

test("the spoken words come out first, sentence by sentence, whatever the chunking; the JSON after", () => {
  const text = `<say>Nice, that's the HDMI port. Now grab the remote and press Input.</say>\n<json>{"steps": [], "step_done": 0}</json>`;
  for (const size of [1, 3, 7, 50, text.length]) {
    const chunks = [];
    for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
    const o = run(chunks);
    assert.equal(o.deltas.join(""), "Nice, that's the HDMI port. Now grab the remote and press Input.", `size ${size}`);
    assert.deepEqual(o.sentences, ["Nice, that's the HDMI port."], `size ${size}`);
    assert.deepEqual(o.done, { say: "Nice, that's the HDMI port. Now grab the remote and press Input.", left: "Now grab the remote and press Input." });
    assert.equal(o.end.rest.trim(), `<json>{"steps": [], "step_done": 0}</json>`);
  }
});

test("an empty say, a short one, and an answer that never closed its <say>", () => {
  assert.equal(run(["<say></say><json>{}</json>"]).done.say, "");
  const short = run(["<say>OK. Plug it in.</say>"]);
  assert.deepEqual(short.sentences, []); // ("OK." is too short to go alone)
  assert.equal(short.done.left, "OK. Plug it in.");
  const open = run(["<say>Plug it in here", " please"]);
  assert.equal(open.end.say, "Plug it in here please");
});

test("an answer without <say> at all is kept whole for the JSON", () => {
  const o = run([`{"say": "hi", "steps": []}`]);
  assert.equal(o.end.say, "");
  assert.equal(o.end.rest, `{"say": "hi", "steps": []}`);
});

test("each job has its model; the request, then the server, then the default decide", () => {
  assert.deepEqual(modelFor("plan"), { model: "claude-sonnet-5-5", effort: "low" });
  assert.deepEqual(modelFor("check"), { model: "claude-haiku-5-5", effort: "low" });
  assert.deepEqual(modelFor("snapshot"), { model: "claude-opus-5-5", effort: "high" });
  assert.deepEqual(modelFor("deep"), { model: "claude-opus-5-5", effort: "high" });
  assert.equal(modelFor("plan", { CLAUDE_MODEL: "claude-opus-5-5" }).model, "claude-opus-5-5"); // (the older setting)
  assert.equal(modelFor("check", { CLAUDE_CHECK_MODEL: "claude-sonnet-5-5" }).model, "claude-sonnet-5-5");
  assert.deepEqual(modelFor("check", { CLAUDE_CHECK_MODEL: "x" }, { model: "claude-haiku-5-5", effort: "medium" }), { model: "claude-haiku-5-5", effort: "medium" });
  assert.deepEqual(thinkingOff("claude-haiku-5-5"), { type: "disabled" });
  assert.deepEqual(thinkingOff("claude-sonnet-5-5"), { type: "between_tools" });
  assert.equal(thinkingOff("claude-opus-5-5"), null);
});
