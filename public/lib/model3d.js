// 3D models of real things ("how does a jet engine work?"): what the builder writes (src/builder.js asks a model for
// it; public/model3d.js builds it with three.js), a part at a time, each the moment it's whole. Pure, so it's tested
// on its own (test/unit/model3d.test.js) and run the same way on the server and the phone.
//
// A model is a first object {"model": its name, "view": {"yaw", "pitch"}}, then one object per part:
//   {"id", "name", "shape": box | sphere | cylinder | cone | torus | capsule | lathe | extrude | tube | gear | text | group,
//    its sizes (below), "pos": [x, y, z], "rot": [x, y, z] (degrees), "scale", "material" (one of MATERIALS, its look
//    and surface: a colour and finish of its own, which "color", "metal" and "rough" override), "color", "metal", "rough", "opacity",
//    "glow", "parent": an earlier part's id, "repeat": {"count", "around": "x" | "y" | "z"} or {"count", "step": [x, y, z]},
//    "move": {"kind": spin | sway | pump | pulse | beat | orbit, "axis", "speed", "amount"}, "label", "about", "explode"}
// in model units: y up, x right, z towards the viewer, the whole thing about 2 across round the origin. Read from a
// stream (PartStream): objects found by their braces, so one to a line, pretty-printed or in an array all read;
// anything that isn't a part (prose, code fences) is skipped.
import { parseColor } from "./svgart.js";

export const SHAPES = ["box", "sphere", "cylinder", "cone", "torus", "capsule", "lathe", "extrude", "tube", "gear", "text", "group"];
// (what a part can be made of: each gets its look and its surface for free, from one word)
export const MATERIALS = ["brushed metal", "chrome", "brass", "copper", "pcb", "rubber", "plastic", "glass", "mesh", "wood", "fabric", "screen", "carbon"];
export const MOVES = ["spin", "sway", "pump", "pulse", "beat", "orbit", "insert", "press", "turn"];
// (the moves that show someone how to do something, over and over: a plug or a card going in, a button pressed, a
// knob or a key turned; see moveAt)
export const DEMO_MOVES = ["insert", "press", "turn"];
export const PART_LIMITS = { parts: 120, points: 64, outline: 128, holes: 8, repeat: 48, labels: 8, chars: 400000 };
// (the colours a part gets when it says none: muted, so the labelled colour-coding stands out)
const PALETTE = ["#9aa3b5", "#c9ccd6", "#7d8799", "#b5a28a", "#8fa7b8", "#a9b59a"];

const MATERIAL_WORDS = [[/alumin|steel|metal|iron|tin|silver/, "brushed metal"], [/chrom|mirror|polish/, "chrome"], [/brass|gold/, "brass"], [/copper|bronze/, "copper"], [/circuit|board|pcb/, "pcb"], [/rubber|silicone|tyre|tire/, "rubber"], [/glass|clear|acrylic/, "glass"], [/mesh|grille|grill|vent|perforat/, "mesh"], [/wood|oak|timber/, "wood"], [/fabric|cloth|cotton|felt/, "fabric"], [/screen|display|lcd|oled/, "screen"], [/carbon/, "carbon"], [/plastic|abs|nylon/, "plastic"]];
// (how a material's finished, metalness and roughness, when the part doesn't say)
const MATERIAL_FINISH = { "brushed metal": [0.85, 0.32], chrome: [1, 0.06], brass: [0.9, 0.28], copper: [0.9, 0.3], pcb: [0.15, 0.55], rubber: [0, 0.94], plastic: [0, 0.42], glass: [0, 0.05], mesh: [0.6, 0.4], wood: [0, 0.68], fabric: [0, 0.96], screen: [0.1, 0.18], carbon: [0.35, 0.35] };
// (the colour a material has when the part says none)
const MATERIAL_COLORS = { "brushed metal": "#b8bec7", chrome: "#d9dde3", brass: "#c9a24a", copper: "#c4743f", pcb: "#1f7a3e", rubber: "#2b2b2e", plastic: "#cfd3d9", glass: "#cfe6f2", mesh: "#9aa1aa", wood: "#a8743f", fabric: "#5d6470", screen: "#101826", carbon: "#454a53" };

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const num = (v, d, lo, hi) => {
  const n = Number(v);
  return Number.isFinite(n) ? clamp(n, lo, hi) : d;
};
const str = (v, n) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");
const vec3 = (v, d, lo, hi) => (Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every((x) => Number.isFinite(Number(x))) ? v.slice(0, 3).map((x) => clamp(Number(x), lo, hi)) : d);
const r3 = (n) => Math.round(n * 1000) / 1000;

/** A point list: up to `max` points of `dims` numbers each (anything else dropped), or null with fewer than `min` */
function points(v, dims, min, max, lo = -10, hi = 10) {
  if (!Array.isArray(v)) return null;
  const out = [];
  for (const p of v) {
    if (out.length >= max) break;
    if (!Array.isArray(p) || p.length < dims) continue;
    const q = p.slice(0, dims).map(Number);
    if (q.every(Number.isFinite)) out.push(q.map((x) => r3(clamp(x, lo, hi))));
  }
  return out.length >= min ? out : null;
}

/** The model's own line: { title, view: {yaw, pitch} (degrees: the angle it's first seen from) } */
export function cleanMeta(o) {
  const v = o?.view && typeof o.view === "object" ? o.view : {};
  return { title: str(o?.model ?? o?.title, 80) || "a model", view: { yaw: num(v.yaw, -32, -180, 180), pitch: num(v.pitch, 18, -60, 80) } };
}

/** A part as written → the part, cleaned (every number bounded, every list capped, a shape it can build, a parent
 *  that exists), or null if there's nothing to build. `seen`: the ids so far (its own is added to it); `state`:
 *  {labels} (how many are numbered so far; up to PART_LIMITS.labels are) */
export function cleanPart(o, seen = new Set(), state = { labels: 0 }, limits = PART_LIMITS) {
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const shape = String(o.shape || o.type || "").toLowerCase().trim();
  if (!SHAPES.includes(shape)) return null;
  // its id: as given (tidied), unique
  let id = str(o.id, 40).toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || `part${seen.size + 1}`;
  if (seen.has(id)) {
    let k = 2;
    while (seen.has(`${id}_${k}`)) k++;
    id = `${id}_${k}`;
  }
  const p = { id, name: str(o.name, 60) || id.replace(/_/g, " "), shape };
  const size = (v, d) => r3(num(v, d, 0.002, 4));
  switch (shape) {
    case "box":
      p.size = vec3(o.size, [0.2, 0.2, 0.2], 0.002, 4).map(r3);
      p.round = r3(num(o.round, 0, 0, Math.min(...p.size) / 2));
      break;
    case "sphere":
      p.r = size(o.r ?? o.radius, 0.1);
      break;
    case "cylinder":
      p.r = size(o.r ?? o.radius, 0.1);
      p.r2 = r3(num(o.r2 ?? o.radiusTop, p.r, 0, 4));
      p.h = size(o.h ?? o.height, 0.2);
      p.open = o.open === true;
      break;
    case "cone":
      p.r = size(o.r ?? o.radius, 0.1);
      p.h = size(o.h ?? o.height, 0.2);
      break;
    case "torus":
      p.r = size(o.r ?? o.radius, 0.2);
      p.tube = r3(num(o.tube, Math.max(0.005, p.r * 0.15), 0.002, p.r));
      p.arc = num(o.arc, 360, 1, 360);
      break;
    case "capsule":
      p.r = size(o.r ?? o.radius, 0.08);
      p.h = r3(num(o.h ?? o.height, 0.2, 0, 4));
      break;
    case "lathe": {
      // (a profile [radius, y] turned round the y axis: radii can't go below 0)
      const prof = points(o.profile ?? o.points, 2, 2, limits.points);
      if (!prof) return null;
      p.profile = prof.map(([r, y]) => [Math.max(0, r), y]);
      p.arc = num(o.arc, 360, 1, 360);
      break;
    }
    case "extrude": {
      const outline = points(o.outline ?? o.points, 2, 3, limits.outline);
      if (!outline) return null;
      p.outline = outline;
      p.holes = (Array.isArray(o.holes) ? o.holes : []).map((h) => points(h, 2, 3, limits.points)).filter(Boolean).slice(0, limits.holes);
      p.depth = size(o.depth, 0.1);
      p.bevel = r3(num(o.bevel, 0, 0, 0.2));
      break;
    }
    case "tube": {
      const path = points(o.path ?? o.points, 3, 2, limits.points);
      if (!path) return null;
      p.path = path;
      p.r = r3(num(o.r ?? o.radius, 0.02, 0.002, 0.5));
      p.closed = o.closed === true;
      if (o.flow) {
        const f = typeof o.flow === "object" ? o.flow : {};
        p.flow = { color: parseColor(f.color) || null, speed: num(f.speed, 0.4, 0.02, 3), count: Math.round(num(f.count, 10, 2, 40)), size: r3(num(f.size, Math.max(0.012, p.r * 1.6), 0.004, 0.2)) };
      }
      break;
    }
    case "text": {
      // (a printed marking: "HDMI", "+", "AAA", "12", lying in the x-y plane, facing +z)
      const text = str(o.text, 24);
      if (!text) return null;
      p.text = text;
      p.size = size(o.size ?? o.h, 0.06);
      break;
    }
    case "gear":
      p.r = size(o.r ?? o.radius, 0.2);
      p.teeth = Math.round(num(o.teeth, 16, 4, 64));
      p.depth = size(o.depth, 0.06);
      p.tooth = r3(num(o.tooth, p.r * 0.14, 0.002, p.r * 0.5));
      p.hole = r3(num(o.hole, 0, 0, p.r * 0.8));
      break;
    default:
      break;
  }
  p.pos = vec3(o.pos ?? o.position, [0, 0, 0], -10, 10).map(r3);
  p.rot = vec3(o.rot ?? o.rotation, [0, 0, 0], -720, 720).map(r3);
  const s = o.scale;
  p.scale = typeof s === "number" && Number.isFinite(s) ? [s, s, s].map((x) => r3(clamp(x, 0.01, 20))) : vec3(s, [1, 1, 1], 0.01, 20).map(r3);
  const c = parseColor(o.color);
  const own = typeof c === "string" && /^#[0-9a-f]{6}$/.test(c);
  // (what it's made of: one of the materials, by its word, roughly: "aluminium" is brushed metal, "circuit board" a pcb)
  const mat = String(o.material || "").toLowerCase();
  const material = MATERIALS.find((m) => mat === m) || MATERIAL_WORDS.find(([re]) => re.test(mat))?.[1] || "";
  if (material) p.material = material;
  p.color = own ? c : MATERIAL_COLORS[material] || PALETTE[seen.size % PALETTE.length];
  const [metal, rough] = MATERIAL_FINISH[material] || [0.1, 0.55];
  p.metal = r3(num(o.metal ?? o.metalness, metal, 0, 1));
  p.rough = r3(num(o.rough ?? o.roughness, rough, 0.02, 1));
  p.opacity = r3(num(o.opacity, material === "glass" ? 0.25 : 1, 0.05, 1));
  p.glow = r3(num(o.glow, 0, 0, 2));
  const parent = str(o.parent, 40).toLowerCase().replace(/[^a-z0-9_-]+/g, "_");
  p.parent = parent && seen.has(parent) ? parent : null;
  if (o.repeat && typeof o.repeat === "object") {
    const count = Math.round(num(o.repeat.count, 0, 0, limits.repeat));
    if (count >= 2) {
      const around = String(o.repeat.around || "").toLowerCase();
      if (["x", "y", "z"].includes(around)) p.repeat = { count, around };
      else {
        const step = vec3(o.repeat.step, null, -4, 4);
        if (step) p.repeat = { count, step: step.map(r3) };
      }
    }
  }
  if (o.move && typeof o.move === "object") {
    const kind = String(o.move.kind || o.move.type || "").toLowerCase();
    if (MOVES.includes(kind)) {
      const axis = ["x", "y", "z"].includes(String(o.move.axis).toLowerCase()) ? String(o.move.axis).toLowerCase() : "y";
      const d = MOVE_DEFAULTS[kind];
      // (how far: units for pump, press and insert, a share of its size for pulse and beat, degrees for the rest; an
      // insert or a turn can go the other way, from the minus side or the other way round)
      const range = kind === "pump" || kind === "insert" || kind === "press" ? 2 : kind === "pulse" || kind === "beat" ? 0.6 : 180;
      const lo = kind === "insert" || kind === "turn" ? -range : 0;
      p.move = { kind, axis, speed: r3(num(o.move.speed, d.speed, 0.02, 6)), amount: r3(num(o.move.amount, d.amount, lo, range)), phase: r3(num(o.move.phase, 0, -10, 10)) };
    }
  }
  const label = str(o.label, 28);
  if (label && state.labels < limits.labels) p.label = { text: label, n: ++state.labels };
  // (the part they act on, when it's showing someone how: lit up all the while)
  if (o.target === true) p.target = true;
  // (an X-ray's casing: its outside, the part that's lined up on the real thing)
  if (o.casing === true) p.casing = true;
  const about = str(o.about, 160);
  if (about) p.about = about;
  const ex = vec3(o.explode, null, -3, 3);
  if (ex) p.explode = ex.map(r3);
  seen.add(id);
  return p;
}

// how much each kind of movement moves when it doesn't say (speed: turns or cycles a second; amount: degrees for sway,
// units for pump, a share of its size for pulse and beat)
export const MOVE_DEFAULTS = { spin: { speed: 0.6, amount: 0 }, sway: { speed: 0.4, amount: 12 }, pump: { speed: 1, amount: 0.08 }, pulse: { speed: 0.8, amount: 0.08 }, beat: { speed: 1.1, amount: 0.07 }, orbit: { speed: 0.25, amount: 0 }, insert: { speed: 0.4, amount: 0.4 }, press: { speed: 0.6, amount: 0.03 }, turn: { speed: 0.4, amount: 90 } };

/** Reads a model as it's written: objects found by their braces (strings and escapes minded), the first with "model"
 *  is its meta (onMeta), each with a shape a part (onPart, cleaned); `full` once it's at its limit of parts or
 *  characters (stop reading then: the rest isn't built or paid for) */
export class PartStream {
  constructor({ onMeta = () => {}, onPart = () => {}, limits = PART_LIMITS } = {}) {
    Object.assign(this, { onMeta, onPart, limits });
    this.meta = null;
    this.seen = new Set();
    this.state = { labels: 0 };
    this.count = 0;
    this.chars = 0;
    this.full = false;
    this.buf = "";
    this.depth = 0;
    this.inStr = false;
    this.esc = false;
  }

  feed(text) {
    if (this.full || !text) return;
    this.chars += text.length;
    for (const ch of text) {
      if (this.depth === 0) {
        if (ch === "{") {
          this.depth = 1;
          this.buf = "{";
        }
        continue;
      }
      this.buf += ch;
      if (this.inStr) {
        if (this.esc) this.esc = false;
        else if (ch === "\\") this.esc = true;
        else if (ch === '"') this.inStr = false;
        continue;
      }
      if (ch === '"') this.inStr = true;
      else if (ch === "{") this.depth++;
      else if (ch === "}" && --this.depth === 0) {
        this.object(this.buf);
        this.buf = "";
        if (this.full) return;
      }
      // (a runaway object: dropped)
      if (this.buf.length > 60000) {
        this.buf = "";
        this.depth = 0;
        this.inStr = false;
      }
    }
    if (this.chars > this.limits.chars) this.full = true;
  }

  object(text) {
    let o;
    try {
      o = JSON.parse(text);
    } catch {
      try {
        // (a trailing comma before a closing bracket: tolerated)
        o = JSON.parse(text.replace(/,\s*([}\]])/g, "$1"));
      } catch {
        return;
      }
    }
    if (!this.meta && (o.model != null || o.title != null) && !o.shape) {
      this.meta = cleanMeta(o);
      this.onMeta(this.meta);
      return;
    }
    const p = cleanPart(o, this.seen, this.state, this.limits);
    if (!p) return;
    this.count++;
    this.onPart(p);
    if (this.count >= this.limits.parts) this.full = true;
  }

  /** The end of the stream: nothing's left half-read (an unfinished object is dropped) */
  end() {
    this.buf = "";
    this.depth = 0;
  }
}

const TAU = Math.PI * 2;

/** A heart's beat: two pushes a cycle, "lub" then a smaller "dub" (0 at rest, up to 1) */
export function beatCurve(x) {
  const f = x - Math.floor(x);
  const bump = (c, w) => Math.exp(-(((f - c) / w) ** 2));
  return Math.min(1, bump(0.12, 0.06) + 0.62 * bump(0.32, 0.06));
}

/** Where a moving part is `t` s into its movement → { angle (radians, round its axis), offset (along its axis), scale
 *  (a factor) }; spin and orbit turn steadily, sway rocks, pump goes back and forth, pulse swells, beat beats */
export function moveAt(move, t) {
  const out = { angle: 0, offset: 0, scale: 1 };
  if (!move) return out;
  const w = TAU * move.speed * t + move.phase;
  switch (move.kind) {
    case "spin":
    case "orbit":
      out.angle = w;
      break;
    case "sway":
      out.angle = ((move.amount * Math.PI) / 180) * Math.sin(w);
      break;
    case "pump":
      out.offset = move.amount * Math.sin(w);
      break;
    case "pulse":
      out.scale = 1 + move.amount * (0.5 + 0.5 * Math.sin(w));
      break;
    case "beat":
      out.scale = 1 + move.amount * beatCurve(move.speed * t + move.phase / TAU);
      break;
    case "insert": {
      // (comes from `amount` away along its axis, slides in, rests in its place, then shrinks away and starts again)
      const c = demoCycle(move, t);
      if (c < 0.45) out.offset = move.amount * (1 - ease(c / 0.45));
      else if (c > 0.85) out.scale = c < 0.93 ? 1 - (c - 0.85) / 0.08 : 0.001;
      if (c >= 0.93) out.offset = move.amount;
      break;
    }
    case "press": {
      // (pressed in by `amount` along its axis (towards minus), held, let go, then a rest)
      const k = pressCurve(demoCycle(move, t));
      out.offset = k ? -move.amount * k : 0;
      break;
    }
    case "turn":
      out.angle = ((move.amount * Math.PI) / 180) * pressCurve(demoCycle(move, t));
      break;
    default:
      break;
  }
  return out;
}

const ease = (x) => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2);
/** Where a showing move is in its cycle, 0 to 1 */
const demoCycle = (move, t) => (((move.speed * t + move.phase / TAU) % 1) + 1) % 1;
/** In, held, out, rest: 0 → 1 → 1 → 0 → 0 over a cycle */
function pressCurve(c) {
  if (c < 0.25) return ease(c / 0.25);
  if (c < 0.55) return 1;
  if (c < 0.8) return 1 - ease((c - 0.55) / 0.25);
  return 0;
}

/** A part flying into its place as it's built: 0 → 1 over its time, overshooting a little (ease out back) */
export function flyIn(u) {
  const x = clamp(u, 0, 1) - 1;
  const c = 1.55;
  return 1 + (c + 1) * x * x * x + c * x * x;
}

/** The numbered labels round a model, out of the way of it and of each other: items [{px, py (the part's spot on the
 *  screen), w, h (the label's size)}] in their number's order, box {x0, y0, x1, y1} (the model's outline on the
 *  screen), screen {W, H, top, bottom} → [{x, y (the label's top left), side: "left" | "right" | "above" | "below" |
 *  "in", ax, ay (where its line starts)}]. Each on the side of the model its part's on: beside it, stacked down that
 *  side in the order of their parts' heights, if there's room for it there; if there isn't (a wide model), above or
 *  below it, where it's clear of the other labels and their lines; just inside its edge only if there's nowhere else.
 *  `prev`: what this gave last frame (in the same order): each label keeps its spot, carried along with its part, for
 *  as long as it's still clear, and doesn't change sides for a few pixels' move, so labels don't jump about as the
 *  model sways and the phone moves */
export function layoutLabels(items, box, screen, opts = {}) {
  // (kept where they were if that's clean; if it leaves some label without a clean place, or a line running under
  // another label (the model's turned under them), laid out afresh too, and whichever's cleaner kept: labels that
  // stay put mustn't keep a muddle going)
  const kept = layoutOnce(items, box, screen, opts);
  if (!opts.prev) return kept.out;
  const mess = (r) => r.untidy * 10 + tangles(items, r.out);
  const m = mess(kept);
  if (!m) return kept.out;
  const fresh = layoutOnce(items, box, screen, { ...opts, prev: null });
  return mess(fresh) < m ? fresh.out : kept.out;
}

/** How many labels' lines run under another label: the muddle a layout's in */
function tangles(items, out) {
  let n = 0;
  out.forEach((a, i) => {
    if (!a) return;
    const it = items[i];
    if (out.some((b, j) => j !== i && b && lineUnder(a.ax, a.ay, it.px, it.py, { x: b.x, y: b.y, w: items[j].w, h: items[j].h }))) n++;
  });
  return n;
}

/** Whether the line from (x0, y0) to (x1, y1) runs under the box r ({x, y, w, h}), a pixel in from its edge */
function lineUnder(x0, y0, x1, y1, r) {
  let t0 = 0, t1 = 1;
  const dx = x1 - x0, dy = y1 - y0;
  for (const [p, q] of [[-dx, x0 - (r.x + 1)], [dx, r.x + r.w - 1 - x0], [-dy, y0 - (r.y + 1)], [dy, r.y + r.h - 1 - y0]]) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
      if (t0 > t1) return false;
    }
  }
  return true;
}

/** One go at laying the labels out → { out, untidy: how many couldn't be put anywhere clean } */
function layoutOnce(items, box, screen, { gap = 14, spacing = 6, prev = null } = {}) {
  let untidy = 0;
  const cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
  const lo = screen.top + 6, hi = screen.H - screen.bottom - 6;
  const out = items.map(() => null);
  const taken = []; // (the labels placed so far, with their lines)
  const put = (i, x, top, side, rightEnd, col = side, row = null) => {
    const it = items[i];
    x = clamp(x, 4, screen.W - 4 - it.w);
    out[i] = { x, y: top, side, ax: rightEnd ? x + it.w : x, ay: top + it.h / 2, col, row, dx: x - it.px, rightEnd };
    taken.push({ ...out[i], w: it.w, h: it.h, px: it.px, py: it.py });
  };
  const was = (i) => prev?.[i] || null;
  const clash = (x, top, it) => taken.find((r) => x < r.x + r.w + spacing && r.x < x + it.w + spacing && top < r.y + r.h + spacing && r.y < top + it.h + spacing);
  // (whether the line from (x0, y0) to (x1, y1) crosses label t's line)
  const cross = (x0, y0, x1, y1, t) => {
    const side = (ax, ay, bx, by, px, py) => Math.sign((bx - ax) * (py - ay) - (by - ay) * (px - ax));
    return side(x0, y0, x1, y1, t.ax, t.ay) * side(x0, y0, x1, y1, t.px, t.py) < 0 && side(t.ax, t.ay, t.px, t.py, x0, y0) * side(t.ax, t.ay, t.px, t.py, x1, y1) < 0;
  };
  // (whether the line from (x0, y0) to (x1, y1) runs under the label r: its box, a pixel in from its edge)
  const under = lineUnder;

  /** A column down one side, in the order of their parts' heights, kept on the screen: beside the model, or just
   *  inside its edge */
  const column = (list, side, outside) => {
    const placed = [];
    let y = -Infinity;
    for (const i of [...list].sort((a, b) => items[a].py - items[b].py)) {
      const it = items[i];
      const top = Math.max(it.py - it.h / 2, y + spacing, lo);
      placed.push({ i, top });
      y = top + it.h;
    }
    // (pushed back up if it ran off the bottom)
    let over = placed.length ? placed[placed.length - 1].top + items[placed[placed.length - 1].i].h - hi : 0;
    for (let k = placed.length - 1; k >= 0 && over > 0; k--) {
      const room = k > 0 ? placed[k].top - (placed[k - 1].top + items[placed[k - 1].i].h + spacing) : placed[k].top - lo;
      const move = Math.min(over, Math.max(0, room));
      for (let j = k; j < placed.length; j++) placed[j].top -= move;
      over -= move;
    }
    for (const { i, top } of placed) {
      const it = items[i];
      if (outside) put(i, side === "left" ? box.x0 - gap - it.w : box.x1 + gap, top, side, side === "left");
      else {
        const x = side === "left" ? Math.max(4, box.x0 + 4) : Math.min(screen.W - 4 - it.w, box.x1 - 4 - it.w);
        put(i, x, top, "in", it.px > x + it.w / 2, side);
      }
    }
  };

  /** Above or below the model, on its side: in the row nearest the model, at the first place, hanging off its part's
   *  spot towards its side if it can, where it's clear of the other labels, its line doesn't run under one or cross
   *  another's, and no line already drawn runs under it → whether it found one */
  const stack = (i, side) => {
    const it = items[i];
    const p = was(i), stacked = p && (p.side === "above" || p.side === "below");
    const first = stacked && Math.abs(it.py - cy) < 10 ? p.side === "above" : it.py < cy;
    let up = first;
    const rowTop = (row) => (up ? box.y0 - gap - it.h - row * (it.h + spacing) : box.y1 + gap + row * (it.h + spacing));
    const clear = (x, top, rightEnd) => {
      const r = { x, y: top, w: it.w, h: it.h }, ax = rightEnd ? x + it.w : x, ay = top + it.h / 2;
      return !taken.some((t) => under(ax, ay, it.px, it.py, t) || under(t.ax, t.ay, t.px, t.py, r) || cross(ax, ay, it.px, it.py, t));
    };
    // (where it was last frame, carried along with its part, if it's still clear there)
    if (stacked && p.col === side && p.row != null) {
      up = p.side === "above";
      const top = rowTop(p.row), x = clamp(it.px + p.dx, 4, screen.W - 4 - it.w);
      if ((up ? top >= lo : top + it.h <= hi) && !clash(x, top, it) && clear(x, top, p.rightEnd)) {
        put(i, x, top, up ? "above" : "below", p.rightEnd, side, p.row);
        return true;
      }
    }
    const hang = side === "left" ? it.px + 6 - it.w : it.px - 6, other = side === "left" ? it.px - 6 : it.px + 6 - it.w;
    const shifts = [1, 2, 3, 4, 5, 6].flatMap((k) => [hang + (side === "left" ? -1 : 1) * k * 24, other + (side === "left" ? 1 : -1) * k * 24]);
    const mine = (x) => (clamp(x, 4, screen.W - 4 - it.w) + it.w / 2 < cx) === (side === "left");
    // (first hanging off its spot towards its side, a row further out if need be; then the other way, or shifted
    // along, staying on its side; then anywhere; its line from either end; last, anywhere it's clear of the other
    // labels even if the lines can't be kept clear)
    const passes = [[hang], [other, ...shifts].filter(mine), shifts, [hang, other, ...shifts]];
    // (on the side of the model its part's nearer first, then the other: a part near the middle, crowded out below,
    // can be labelled clearly above; only then anywhere, lines or not)
    const tries = [[first, 0], [first, 1], [first, 2], [!first, 0], [!first, 1], [!first, 2], [first, 3]];
    for (const [dir, pass] of tries) {
      up = dir;
      for (let row = 0; row < 8; row++) {
        const top = rowTop(row);
        if (up ? top < lo : top + it.h > hi) break;
        for (const x0 of passes[pass]) {
          const x = clamp(x0, 4, screen.W - 4 - it.w);
          if (clash(x, top, it)) continue;
          const near = it.px > x + it.w / 2;
          for (const rightEnd of [near, !near]) {
            if (pass < 3 && !clear(x, top, rightEnd)) continue;
            if (pass === 3 && !clear(x, top, rightEnd)) untidy++;
            put(i, x, top, up ? "above" : "below", rightEnd, side, row);
            return true;
          }
        }
      }
    }
    return false;
  };

  // beside the model, each that there's room for there; then the rest above or below it, the parts nearest each side
  // first; then just inside its edge, any that are left
  // (a label stays on the side it was on till its part's a little way past the middle; one that was beside the model
  // stays there with a little less room, one that wasn't needs a little more)
  const sideOf = (i) => (was(i)?.col && Math.abs(items[i].px - cx) < 16 ? was(i).col : items[i].px < cx ? "left" : "right");
  const sides = ["left", "right"].map((side) => {
    const idx = items.map((it, i) => i).filter((i) => sideOf(i) === side);
    const fits = (i) => {
      const slack = was(i) ? (was(i).side === side ? 8 : -8) : 0;
      return side === "left" ? box.x0 - gap - items[i].w >= 4 - slack : box.x1 + gap + items[i].w <= screen.W - 4 + slack;
    };
    column(idx.filter(fits), side, true);
    return [side, idx.filter((i) => !fits(i)).sort((a, b) => (side === "left" ? items[a].px - items[b].px : items[b].px - items[a].px))];
  });
  for (const [side, rest] of sides) {
    const left = rest.filter((i) => !stack(i, side));
    untidy += left.length;
    column(left, side, false);
  }
  return { out, untidy };
}

const STOP = new Set(["the", "a", "an", "and", "of", "to", "in", "on", "its", "it", "this", "that", "with", "for", "part", "parts", "at", "by", "or"]);
// (words too common to mean a part when they're said: "it pulls in air" isn't about the bypass air)
const GENERIC = new Set(["air", "water", "gas", "oil", "side", "top", "bottom", "front", "back", "left", "right", "main", "inner", "outer", "upper", "lower", "small", "large", "big", "little", "end", "one", "two", "first", "second", "new", "old", "hot", "cold"]);
// (a word as it's compared: lower case, letters and digits, a plural's s off)
const stem = (w) => {
  const s = w.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return s.length > 3 && s.endsWith("s") && !s.endsWith("ss") ? s.slice(0, -1) : s;
};
// (the same word, or one with an ending the other hasn't: compress/compressor, valve/valves)
const same = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && (b.startsWith(a) || a.startsWith(b)) && Math.abs(a.length - b.length) <= 2);

/** The words of a label worth listening for: what names it, not what any part might be ("Combustion chamber" →
 *  combustion, chamber; "Bypass air" → bypass; "Left ventricle" → ventricle) */
export function labelWords(text) {
  const words = String(text || "").split(/\s+/).map(stem).filter((w) => w.length >= 3 && !STOP.has(w));
  const own = words.filter((w) => !GENERIC.has(w));
  return own.length ? own : words;
}

/** Which labelled part was named last in what's been said so far: parts [{id, words}] → its id, or null */
export function lastNamed(said, parts) {
  const words = String(said || "").split(/\s+/).map(stem);
  for (let i = words.length - 1; i >= 0; i--) {
    const w = words[i];
    if (w.length < 3 || STOP.has(w)) continue;
    for (const p of parts) if (p.words.some((x) => same(x, w))) return p.id;
  }
  return null;
}
