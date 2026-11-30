// Cleaning what a model says it wants drawn. Shared by the Worker (snapshot answers from Gemini or Claude) and the
// phone (live tool calls), so both end up with the same shape:
//
//   mark  = { kind: "arrow" | "circle" | "box", x, y, w, h, label, point, box }   0–1 of the frame: x, y where it's
//           drawn (an arrow's tip on the point, a circle round the box's centre), w, h the box's size; point [x, y] the
//           exact spot to act on, box [x0, y0, x1, y1] the tight box round the target (null when none was given)
//   step  = { text, done_when, action, marks: [mark] }   action: what the hands do ("plug", "press"… or "")
//   answer = { say, caution, need_view, steps: [step] }
//
// Coordinate conventions coming in:
//   "gemini": point [y, x], box [ymin, xmin, ymax, xmax], normalised 0–1000 (Gemini's own convention)
//   "pixels": point [x, y], box [x0, y0, x1, y1], in pixels of an image `size.width` × `size.height` (Claude)
import { COLORS, doodleName } from "./doodles.js";
import { cleanPath, parsePath } from "./svgpath.js";

export const LIMITS = {
  steps: 6, // snapshot answers
  liveSteps: 8, // a live procedure
  marks: 3,
  label: 24,
  labelWords: 3,
  text: 140,
  doneWhen: 140,
  say: 600,
  caution: 220,
  needView: 140,
  note: 48, // a handwritten note: a few words
  sketch: 8, // shapes in one sketch (a few doodles round something, say)
  sketchPoints: 10, // points in one shape (a route along a cable)
  subject: 240, // what the artist's to draw (a drawing with a subject: public/artist.js)
  labels: 12, // "what are all these ports?": labels at once (lib/labels.js)
  tag: 28, // one of them: a name
};
export const KINDS = ["arrow", "circle", "box"];

const clamp01 = (n) => Math.min(1, Math.max(0, n));
const num = (v) => {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (typeof v === "string" && v.trim() !== "") return Number.isFinite(+v) ? +v : NaN;
  return NaN;
};

/** A string with its whitespace collapsed, at most `max` characters (cut at a word, with an ellipsis) */
export function cleanText(s, max) {
  if (typeof s !== "string") return "";
  s = s.replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.5 ? cut.slice(0, sp) : cut).replace(/[\s,.;:–-]+$/, "") + "…";
}

/** A label for a pill: at most three words and 24 characters, no trailing punctuation */
export function cleanLabel(s) {
  if (typeof s !== "string") return "";
  const words = s.replace(/\s+/g, " ").trim().split(" ").filter(Boolean).slice(0, LIMITS.labelWords);
  let out = words.join(" ").replace(/[.,;:!?]+$/, "");
  if (out.length > LIMITS.label) out = out.slice(0, LIMITS.label).trimEnd();
  return out;
}

/** Numbers from an array, or from an object with the named keys */
function pick(v, keys) {
  if (Array.isArray(v)) return v.map(num);
  if (v && typeof v === "object") return keys.map((k) => num(v[k]));
  return [];
}

/** A point as [x, y] in 0–1, or null */
function readPoint(p, conv, size) {
  if (conv === "gemini") {
    const [y, x] = pick(p, ["y", "x"]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return [clamp01(x / 1000), clamp01(y / 1000)];
  }
  const [x, y] = pick(p, ["x", "y"]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !size?.width || !size?.height) return null;
  return [clamp01(x / size.width), clamp01(y / size.height)];
}

/** A box as [x0, y0, x1, y1] in 0–1 (sorted), or null */
function readBox(b, conv, size) {
  let x0, y0, x1, y1;
  if (conv === "gemini") {
    const v = pick(b, ["ymin", "xmin", "ymax", "xmax"]);
    [y0, x0, y1, x1] = v.map((n) => n / 1000);
  } else {
    if (!size?.width || !size?.height) return null;
    const v = pick(b, ["x0", "y0", "x1", "y1"]);
    [x0, y0, x1, y1] = [v[0] / size.width, v[1] / size.height, v[2] / size.width, v[3] / size.height];
  }
  if (![x0, y0, x1, y1].every(Number.isFinite)) return null;
  [x0, x1] = [clamp01(Math.min(x0, x1)), clamp01(Math.max(x0, x1))];
  [y0, y1] = [clamp01(Math.min(y0, y1)), clamp01(Math.max(y0, y1))];
  return [x0, y0, x1, y1];
}

/** One mark, cleaned; null when it has nowhere to go */
export function normMark(m, conv = "gemini", size = null) {
  if (!m || typeof m !== "object") return null;
  const point = m.point != null ? readPoint(m.point, conv, size) : null;
  const box = m.box != null ? readBox(m.box, conv, size) : null;
  if (!point && !box) return null;
  let kind = typeof m.kind === "string" ? m.kind.toLowerCase().trim() : "";
  if (kind === "rect" || kind === "rectangle" || kind === "square") kind = "box";
  if (kind === "ellipse" || kind === "oval" || kind === "ring") kind = "circle";
  if (kind === "pointer" || kind === "point") kind = "arrow";
  if (!KINDS.includes(kind)) kind = box ? "circle" : "arrow";
  // every mark has a box (what to highlight) and a point (the exact spot to act on): an arrow sits on the point, a
  // circle or box round the box. With only one of them, the other is made from it.
  const centre = box ? [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2] : null;
  const at = point ?? centre;
  let x, y, w = 0, h = 0;
  if (box) {
    w = box[2] - box[0];
    h = box[3] - box[1];
  }
  if (kind === "arrow") [x, y] = at;
  else {
    [x, y] = centre ?? at;
    // a circle or box needs a size; a point alone gets a small one
    if (w < 0.01) w = 0.07;
    if (h < 0.01) h = 0.07;
  }
  const r = (n) => Math.round(n * 10000) / 10000;
  return { kind, x: r(x), y: r(y), w: r(w), h: r(h), label: cleanLabel(m.label), point: at.map(r), box: box ? box.map(r) : null };
}

/** What a step asks the hands to do (lib/markshape.js draws it), or "" */
export const ACTIONS = ["press", "plug", "unplug", "rotate_cw", "rotate_ccw", "slide_left", "slide_right", "slide_up", "slide_down", "pull", "flip", "read"];
export function cleanAction(a) {
  const v = typeof a === "string" ? a.toLowerCase().trim().replace(/[\s-]+/g, "_") : "";
  const alias = { push: "press", tap: "press", insert: "plug", connect: "plug", remove: "unplug", disconnect: "unplug", turn_cw: "rotate_cw", turn_ccw: "rotate_ccw", clockwise: "rotate_cw", anticlockwise: "rotate_ccw", counterclockwise: "rotate_ccw", look: "read", toggle: "flip", switch: "flip" }[v];
  return ACTIONS.includes(alias || v) ? alias || v : "";
}

/** A handwritten note by something: {x, y (what it's about, 0–1), text (a few words)}, or null */
export function normNote(n, conv = "gemini", size = null) {
  if (!n || typeof n !== "object") return null;
  const at = readPoint(n.at ?? n.point, conv, size);
  const text = cleanText(typeof n.text === "string" ? n.text : "", LIMITS.note);
  if (!at || !text) return null;
  // (with no arrow: the words right at the spot, a label on the thing)
  return { kind: "note", x: at[0], y: at[1], text, ...(n.arrow === false ? { plain: true } : {}) };
}

/** Labels for several things at once ("what are all these ports?"): [{x, y (the thing, 0–1), text (its name)}], up
 *  to 12, each a name of a few words; one that says the same as another at the same spot is left out */
export function normLabels(list, conv = "gemini", size = null) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const l of list) {
    if (!l || typeof l !== "object") continue;
    const at = readPoint(l.at ?? l.point, conv, size);
    const text = cleanText(typeof l.text === "string" ? l.text : typeof l.label === "string" ? l.label : "", LIMITS.tag);
    if (!at || !text) continue;
    if (out.some((o) => (o.text.toLowerCase() === text.toLowerCase() && Math.hypot(o.x - at[0], o.y - at[1]) < 0.05) || Math.hypot(o.x - at[0], o.y - at[1]) < 0.004)) continue;
    out.push({ x: at[0], y: at[1], text });
    if (out.length >= LIMITS.labels) break;
  }
  return out;
}

export const SKETCH_KINDS = ["line", "arrow", "curve", "circle", "box", "tick", "cross", "underline", "highlight", "doodle", "route", "drawing", "polygon", "ellipse"];
const ONE_POINT = ["tick", "cross", "circle", "box", "doodle", "drawing", "ellipse"]; // (the rest need two, a polygon three)

/** A sketch: shapes ({kind, points}, a doodle with its `name`, a drawing with its `path` or its `subject` (the
 *  artist draws it), any with a `color`) with their points 0–1, anchored at the first point; or null */
export function normSketch(list, conv = "gemini", size = null) {
  if (!Array.isArray(list)) return null;
  const shapes = list
    .filter((sh) => sh && typeof sh === "object")
    .map((sh) => {
      const kind = typeof sh.kind === "string" ? sh.kind.toLowerCase().trim() : "";
      const points = (Array.isArray(sh.points) ? sh.points : []).slice(0, LIMITS.sketchPoints).map((p) => readPoint(p, conv, size)).filter(Boolean);
      const out = { kind, points };
      if (kind === "doodle") out.name = doodleName(sh.name ?? sh.doodle);
      if (kind === "drawing") {
        out.path = cleanPath(sh.path ?? sh.d);
        // (what the artist's to draw: a drawing with one is the artist's, src/artist.js; its path, if any, is a stand-in)
        const subject = cleanText(typeof sh.subject === "string" ? sh.subject : typeof sh.what === "string" ? sh.what : "", LIMITS.subject);
        if (subject) out.subject = subject;
      }
      const color = typeof sh.color === "string" ? sh.color.toLowerCase().trim() : "";
      if (COLORS[color]) out.color = color;
      return out;
    })
    .filter((sh) => SKETCH_KINDS.includes(sh.kind) && sh.points.length >= (ONE_POINT.includes(sh.kind) ? 1 : sh.kind === "polygon" ? 3 : 2))
    .filter((sh) => sh.kind !== "doodle" || sh.name)
    .filter((sh) => sh.kind !== "drawing" || sh.subject || parsePath(sh.path).length)
    .slice(0, LIMITS.sketch);
  if (!shapes.length) return null;
  const [x, y] = shapes[0].points[0];
  return { kind: "sketch", x, y, shapes };
}

/** Up to three marks */
export function normMarks(list, conv, size) {
  if (!Array.isArray(list)) return [];
  return list.map((m) => normMark(m, conv, size)).filter(Boolean).slice(0, LIMITS.marks);
}

/** Steps for a live procedure (set_steps): text and done_when, no marks */
export function normLiveSteps(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((s) => (typeof s === "string" ? { text: s } : s))
    .filter((s) => s && typeof s === "object")
    .map((s) => ({
      text: cleanText(s.text, LIMITS.text),
      done_when: cleanText(s.done_when ?? s.doneWhen, LIMITS.doneWhen),
      common_mistakes: (Array.isArray(s.common_mistakes) ? s.common_mistakes : []).map((m) => cleanText(m, LIMITS.doneWhen)).filter(Boolean).slice(0, 4),
      action: cleanAction(s.action),
    }))
    .filter((s) => s.text)
    .slice(0, LIMITS.liveSteps);
}

/** A whole snapshot answer, cleaned and clamped */
export function normAnswer(raw, conv = "gemini", size = null) {
  const o = raw && typeof raw === "object" ? raw : {};
  const steps = (Array.isArray(o.steps) ? o.steps : [])
    .filter((s) => s && typeof s === "object")
    .map((s) => ({
      text: cleanText(s.text, LIMITS.text),
      done_when: cleanText(s.done_when ?? s.doneWhen, LIMITS.doneWhen),
      action: cleanAction(s.action),
      marks: normMarks(s.marks, conv, size),
    }))
    .filter((s) => s.text)
    .slice(0, LIMITS.steps);
  const nullable = (v, max) => {
    const t = cleanText(v, max);
    return t ? t : null;
  };
  return {
    say: cleanText(o.say, LIMITS.say),
    caution: nullable(o.caution, LIMITS.caution),
    need_view: nullable(o.need_view ?? o.needView, LIMITS.needView),
    steps,
  };
}

/** The first JSON object in a model's text (it may be fenced, or have words around it) */
export function parseLooseJson(text) {
  if (typeof text !== "string") return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : text;
  try {
    return JSON.parse(body);
  } catch {
    /* look for the outermost braces */
  }
  const a = body.indexOf("{");
  const b = body.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    return JSON.parse(body.slice(a, b + 1));
  } catch {
    return null;
  }
}
