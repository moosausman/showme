// The artist's drawing on the phone (src/artist.js draws it; lib/svgart.js reads its SVG): each element as what Max's
// pen does with it, in pixels round the drawing's anchor, fitted into the box the drawing goes in.
//
// - Its outline: each subpath a stroke, in the element's colour and width (scaled to the screen), drawn by the pen in
//   Max's ink (lib/pen.js: tapered, heavier where it's slow), barely shaken (the illustrator's line is the point).
// - Its fill: the closed shape, coloured in as its outline closes; a shape with no outline (a shadow, a highlight, a
//   glow) is coloured in with a quick scribble of the pen across it, the colour flooding in as it goes.
// - How long each takes: an illustrator's quick, sure strokes (artDrawMs), the pen hopping between them (artLiftMs);
//   marks.js draws them quicker when the drawing's coming faster than the pen can draw it.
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
  return { strokes, fill };
}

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
