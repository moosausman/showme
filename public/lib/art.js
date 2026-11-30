// The artist's drawing on the phone (src/artist.js draws it; lib/svgart.js reads its SVG): each element as what Max's
// pen does with it, in pixels round the drawing's anchor, fitted into the box the drawing goes in.
//
// - Its outline: each subpath a stroke, in the element's colour and width (scaled to the screen), drawn by the pen in
//   Max's ink (lib/pen.js: tapered, heavier where it's slow), barely shaken (the illustrator's line is the point).
// - Its fill: the closed shape, coloured in as its outline closes; a shape with no outline (a shadow, a highlight, a
//   glow) is coloured in with a quick scribble of the pen across it, the colour flooding in as it goes.
// - How long each takes: an illustrator's quick, sure strokes (artDrawMs), the pen hopping between them (artLiftMs);
//   marks.js draws them quicker when the drawing's coming faster than the pen can draw it.
// - Once it's drawn, it comes alive: the parts the artist marked move (artMotion: a tail sways, a wheel spins, fire
//   flickers, fish swim), and soft colour (a glow, fire, water) shimmers a little (artShimmer).
import { shake, strokeLength } from "./hand.js";
import { parsePath } from "./svgpath.js";

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const r1 = (n) => Math.round(n * 10) / 10;

export const ART_PATH = { maxChars: 9000, maxStrokes: 80, maxPoints: 4000 };
export const ART_PEN = { thinning: 0.3, taperMax: 9 }; // (a fine pen: its lines stay near the width they were given)

/** The SVG's viewBox {x, y, w, h} fitted into a box {x, y, w, h} (px): as big as fits, in its middle → {k, ox, oy},
 *  a point (x, y) of the SVG being at (ox + x k, oy + y k) */
export function artFit(view, box) {
  const v = view?.w > 0 && view?.h > 0 ? view : { x: 0, y: 0, w: Math.max(1, box.w), h: Math.max(1, box.h) };
  const k = Math.min(box.w / v.w, box.h / v.h);
  return { k, ox: box.x + (box.w - v.w * k) / 2 - v.x * k, oy: box.y + (box.h - v.h * k) / 2 - v.y * k };
}

/** Points every `step` px or so along a line (so a straight one can shake a little, and the pen moves along it) */
function densify(pts, step = 3) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]];
    const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}

/** A box round points */
function boxOf(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** One element of the artist's SVG (lib/svgart.js) fitted (`fit`, artFit) → { strokes: [{pts, pen, color, alpha}],
 *  fill: {d, color, alpha, rule, box} | null }, in px */
export function artElement(el, fit, seed = "") {
  const m = Array.isArray(el?.m) && el.m.length === 6 && el.m.every(Number.isFinite) ? el.m : null;
  const det = m ? Math.abs(m[0] * m[3] - m[1] * m[2]) : 1;
  const k = fit.k * Math.sqrt(det || 1); // (how many px a unit of its own is: its width and how finely it's flattened)
  const subs = parsePath(el?.d, { ...ART_PATH, scale: k });
  if (!subs.length) return { strokes: [], fill: null };
  const at = ([x, y]) => {
    const [X, Y] = m ? [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]] : [x, y];
    return [fit.ox + X * fit.k, fit.oy + Y * fit.k];
  };
  const px = subs.map((s) => s.map(at));
  const strokes = [];
  if (el.stroke && el.so > 0.01) {
    const size = clamp((el.sw || 1) * k, 0.9, 16);
    px.forEach((pts, i) => {
      const line = densify(pts, 3);
      const len = strokeLength(line);
      if (len < 0.8) return;
      strokes.push({
        pts: size > 1.2 ? shake(line, `${seed}:${i}`, Math.min(0.35, size * 0.08)) : line,
        pen: { size, thinning: ART_PEN.thinning, taper: clamp(len * 0.12, 1.5, ART_PEN.taperMax), natural: true },
        color: el.stroke,
        alpha: clamp(el.so, 0, 1),
      });
    });
  }
  let fill = null;
  const closed = px.filter((s) => s.length >= 3);
  if (el.fill && el.fo > 0.01 && closed.length) {
    const d = closed.map((s) => `M${s.map(([x, y]) => `${r1(x)} ${r1(y)}`).join("L")}Z`).join("");
    const box = boxOf(closed.flat());
    if (box.w > 0.5 && box.h > 0.5) fill = { d, color: el.fill, alpha: clamp(el.fo, 0, 1), rule: el.rule === "evenodd" ? "evenodd" : "nonzero", box };
  }
  // (a part that moves once the drawing's done: its pivot on the screen)
  const mv = el.mv && typeof el.mv === "object" && Number.isFinite(el.mv.id) ? { id: el.mv.id, kind: String(el.mv.kind), ...(Array.isArray(el.mv.pivot) && el.mv.pivot.every(Number.isFinite) ? { pivot: [fit.ox + el.mv.pivot[0] * fit.k, fit.oy + el.mv.pivot[1] * fit.k] } : {}) } : null;
  return { strokes, fill, mv };
}

const TAU = Math.PI * 2;

/** Where a moving part of the artist's drawing is `t` ms after the drawing was finished (easing in over 0.7 s):
 *  mv {kind, pivot: [x, y], phase} (px round the drawing's anchor), size {w, h} (the drawing's) →
 *  {m: [a, b, c, d, e, f] (to draw it through), alpha (for fire, a candle, a glow: its flicker) or null} */
export function artMotion(mv, t, size) {
  const k = clamp(t / 700, 0, 1);
  const s = Math.max(0, t) / 1000;
  const ph = mv.phase || 0;
  const [px, py] = mv.pivot || [0, 0];
  const W = size?.w || 200, H = size?.h || 200;
  const rot = (a) => {
    const c = Math.cos(a), n = Math.sin(a);
    return [c, n, -n, c, px - c * px + n * py, py - n * px - c * py];
  };
  const scale = (sx, sy) => [sx, 0, 0, sy, px - sx * px, py - sy * py];
  const move = (x, y) => [1, 0, 0, 1, x, y];
  switch (mv.kind) {
    case "sway":
      return { m: rot(k * 0.055 * Math.sin((TAU * s) / 2.8 + ph)), alpha: null };
    case "bob":
      return { m: move(0, -k * clamp(H * 0.025, 2, 9) * Math.sin((TAU * s) / 2.6 + ph)), alpha: null };
    case "spin":
      // (turning steadily, once it's got going)
      return { m: rot((TAU * Math.max(0, s - 0.35)) / 3.2 + ph * 0), alpha: null };
    case "flicker": {
      const n = 0.5 * Math.sin(TAU * s * 1.7 + ph) + 0.3 * Math.sin(TAU * s * 3.1 + ph * 2) + 0.2 * Math.sin(TAU * s * 5.3 + ph * 3);
      return { m: scale(1 + k * 0.035 * n, 1 + k * 0.08 * n), alpha: 1 - k * 0.14 * (0.5 + 0.5 * Math.sin(TAU * s * 2.3 + ph)) };
    }
    case "pulse": {
      const p = 0.5 + 0.5 * Math.sin((TAU * s) / 1.2 + ph);
      return { m: scale(1 + k * 0.05 * p, 1 + k * 0.05 * p), alpha: null };
    }
    case "swim":
      return { m: move(k * clamp(W * 0.05, 3, 16) * Math.sin((TAU * s) / 3.8 + ph), k * clamp(H * 0.012, 1, 4) * Math.sin((TAU * s) / 1.9 + ph)), alpha: null };
    case "drift":
      return { m: move(k * clamp(W * 0.035, 3, 14) * Math.sin((TAU * s) / 8 + ph), 0), alpha: null };
    default:
      return { m: [1, 0, 0, 1, 0, 0], alpha: null };
  }
}

/** A moving part's pivot, when the artist gave none: its middle, or its base for what sways or flickers from where
 *  it stands (from its box, {x0, y0, x1, y1}) */
export function movePivot(mv) {
  if (!mv.pivot && mv.box) {
    const b = mv.box;
    mv.pivot = mv.kind === "sway" || mv.kind === "flicker" ? [(b.x0 + b.x1) / 2, b.y1] : [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
  }
  return mv.pivot || [0, 0];
}

/** Soft colour (a glow, fire, water: a fill the artist made see-through, with no outline) shimmering a little, `t` ms
 *  after the drawing was finished: how much of its opacity it has (1: all) */
export function artShimmer(t, i = 0) {
  const k = clamp(t / 700, 0, 1), s = Math.max(0, t) / 1000;
  return 1 - k * 0.12 * (0.5 + 0.5 * Math.sin(TAU * s * 1.3 + i * 1.7) * Math.sin(TAU * s * 0.7 + i));
}
/** Whether a fill shimmers: soft colour (see-through, not a shadow's faint grey), no outline of its own */
export const shimmers = (fill, stroked) => !stroked && fill.alpha >= 0.35 && fill.alpha <= 0.82;

/** The pen colouring a shape in: a quick zigzag across its box (no ink of its own: the colour floods in under it) */
export function scribble(box, seed = "") {
  const inset = 0.14;
  const x0 = box.x + box.w * inset, x1 = box.x + box.w * (1 - inset);
  const y0 = box.y + box.h * inset, y1 = box.y + box.h * (1 - inset);
  const rows = clamp(Math.round(box.h / 16), 1, 5);
  const pts = [];
  // (each a little different: which side it starts from)
  const flip = seed.length % 2 === 1;
  for (let r = 0; r <= rows; r++) {
    const y = rows ? y0 + ((y1 - y0) * r) / rows : (y0 + y1) / 2;
    const left = (r % 2 === 0) !== flip;
    pts.push([left ? x0 : x1, y], [left ? x1 : x0, y + (rows ? (y1 - y0) / rows / 2 : 0)]);
  }
  return densify(pts, 4);
}

/** How long one of the artist's strokes takes to draw (ms): quick and sure, longer for a long one */
export const artDrawMs = (len) => Math.round(clamp(110 + len * 1.15, 120, 900));
/** How long the pen takes to lift and hop to its next stroke */
export const artLiftMs = (d) => Math.round(clamp(30 + d * 0.22, 30, 150));
/** How long colouring a shape in takes (its scribble) */
export const artFillMs = (box) => Math.round(clamp(120 + Math.sqrt(Math.max(1, box.w * box.h)) * 2.2, 160, 700));
