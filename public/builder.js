// The builder, on the phone: a 3D model the live model asked for ("how does a jet engine work?") is written by the
// builder (src/builder.js, by /api/build), streamed: its name first, then each part the moment it's whole, which goes
// straight to the model on the screen (model3d.js push), so it's built while the rest is still being written.
//
// In the scripted demo (?mock=live) and the tests, a canned model (public/mock/model3d/) is read here instead, a line
// at a time as if it were being written, by the same reader the server uses (lib/model3d.js).
import { readLines } from "./claude-live.js";
import { PartStream } from "./lib/model3d.js";

// the canned models, by a word in what's asked for (the first word found wins), and the one for anything else
const CANNED = [["tank", "tank"], ["fryer", "air-fryer"], ["raspberry", "raspberry-pi"], ["hdmi", "laptop-hdmi"], ["remote", "remote-xray"], ["guitar", "guitar"], ["engine", "jet-engine"]];
const CANNED_ELSE = "jet-engine";

/** A 3D model: {subject, focus, image?, model?, deep?} → its name to `onMeta`, its parts one at a time to `onPart`, as
 *  they come → {provider, model, usage, n} once it's done. `stream` is the app's streamed request (apiStream);
 *  `mock`: a canned model, `rate` lines a second. Throws if nothing came. */
export async function buildModel({ body, stream, mock = false, rate = 0, signal = null, onMeta = () => {}, onPart = () => {} }) {
  if (mock) return cannedModel(body.subject, { rate, signal, onMeta, onPart });
  const res = await stream("/api/build", body, { signal });
  let end = null, error = null, n = 0;
  await readLines(res, (ev) => {
    if (ev.t === "meta") onMeta(ev);
    else if (ev.t === "part") {
      n++;
      const { t, ...part } = ev;
      void t;
      onPart(part);
    } else if (ev.t === "end") end = ev;
    else if (ev.t === "error") error = ev;
  });
  if (error && !n) throw Object.assign(new Error(error.message || "The builder couldn't build that."), { status: error.status || 502 });
  if (!n) throw Object.assign(new Error("The model had nothing in it."), { status: 502 });
  return end || { n };
}

/** A canned model, read as if it were being written (the scripted demo, the tests) */
async function cannedModel(subject, { rate = 0, signal, onMeta, onPart }) {
  const s = String(subject || "").toLowerCase();
  const name = CANNED.find(([word]) => s.includes(word))?.[1] || CANNED_ELSE;
  const res = await fetch(`mock/model3d/${name}.jsonl`, { cache: "no-store" });
  if (!res.ok) throw Object.assign(new Error(`No canned model ${name}`), { status: 404 });
  const text = await res.text();
  let n = 0;
  const parts = new PartStream({ onMeta, onPart: (p) => (n++, onPart(p)) });
  // (about as quick as a model in fast mode writes them, unless told otherwise)
  const perSec = rate > 0 ? rate : 7;
  for (const line of text.split("\n")) {
    if (signal?.aborted) break;
    parts.feed(`${line}\n`);
    await new Promise((r) => setTimeout(r, 1000 / perSec));
  }
  parts.end();
  return { provider: "mock", model: "canned", n };
}
