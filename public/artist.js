// The artist, on the phone: a drawing the model asked for ("draw a dragon on the wall") is drawn by the artist
// (src/artist.js, by /api/draw), streamed: each element of its SVG comes the moment it's whole, and goes straight to
// the drawing's mark (marks.js artPush), so the pen draws it while the rest is still being written.
//
// In the scripted demo (?mock=live) and the tests, a canned drawing (public/mock/art/) is read here instead, a few
// characters at a time as if it were being written, by the same reader the server uses (lib/svgart.js).
import { readLines } from "./claude-live.js";
import { SvgStream } from "./lib/svgart.js";

// the canned drawings, by a word in what's asked for (the first is drawn for anything else)
const CANNED = [["dragon", "dragon"], ["panda", "red-panda"]];

/** The artist's drawing: {subject, w, h, px, color, image?, deep?} → its elements, one at a time, to `onElement`
 *  (and its viewBox to `onView`) as they come → {provider, model, usage, n} once it's done. `stream` is the app's
 *  streamed request (apiStream); `mock`: a canned drawing, `rate` characters a second. Throws if nothing came. */
export async function drawArt({ body, stream, mock = false, rate = 0, signal = null, onView = () => {}, onElement = () => {} }) {
  if (mock) return cannedArt(body.subject, { rate, signal, onView, onElement });
  const res = await stream("/api/draw", body, { signal });
  let end = null, error = null, n = 0;
  await readLines(res, (ev) => {
    if (ev.t === "view") onView(ev);
    else if (ev.t === "el") {
      n++;
      onElement(ev);
    } else if (ev.t === "end") end = ev;
    else if (ev.t === "error") error = ev;
  });
  if (error && !n) throw Object.assign(new Error(error.message || "The artist couldn't draw that."), { status: error.status || 502 });
  if (!n) throw Object.assign(new Error("The artist's drawing had nothing in it."), { status: 502 });
  return end || { n };
}

/** A canned drawing, read as if it were being written (the scripted demo, the tests) */
async function cannedArt(subject, { rate = 0, signal, onView, onElement }) {
  const s = String(subject || "").toLowerCase();
  const name = (CANNED.find(([word]) => s.includes(word)) || CANNED[0])[1];
  const res = await fetch(`mock/art/${name}.svg`, { cache: "no-store" });
  if (!res.ok) throw Object.assign(new Error(`No canned drawing ${name}`), { status: 404 });
  const text = await res.text();
  let n = 0;
  const svg = new SvgStream({ onView, onElement: (el) => (n++, onElement(el)) });
  // (about as quick as a model in fast mode writes, unless told otherwise)
  const perSec = rate > 0 ? rate : 900;
  const chunk = 48;
  for (let i = 0; i < text.length; i += chunk) {
    if (signal?.aborted) break;
    svg.feed(text.slice(i, i + chunk));
    await new Promise((r) => setTimeout(r, (chunk / perSec) * 1000));
  }
  svg.end();
  return { provider: "mock", model: "canned", n };
}
