// Max's pen (ported from moosausman/max web/src/components/max/ink.ts, lib/pen.ts, lib/cursor.ts and the writing bits
// of lib/maxBoard.ts): the ink a stroke leaves, and when each stroke and letter is drawn.
//
// - Ink: a stroke through a hand's points (lib/hand.js pace), as perfect-freehand (MIT, Excalidraw's freehand pen)
//   outlines it: tapered where it starts and lifts, heavier where the pen was slow (its points close together) and
//   lighter where it was quick. `upto` draws only the first part (0 to 1), which is how a stroke is drawn as you watch:
//   the pen (the cursor buddy) is on its tip.
// - A highlighter is a flat nib dragged along: its band has the nib's straight slanted ends.
// - Timing: a stroke takes as long as it is (with a least and a most), the pen lifting and hopping between strokes;
//   writing goes a letter at a time.
import { getStroke } from "../vendor/perfect-freehand.mjs";

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

export const MARKER = { size: 4.6, thinning: 0.45, taper: 16, natural: true };
export const FINE = { size: 2.8, thinning: 0.5, taper: 10, natural: true };
export const HIGHLIGHTER = { size: 20, thinning: 0, taper: 0 };

// the pen's pace, for a phone's screen (Max's whiteboard pace, at these distances)
export const PEN = {
  inkPerPx: 2.5, inkMin: 260, inkMax: 950, // a curve, an outline, a mark
  fastPerPx: 0.8, fastMin: 70, fastMax: 220, // a tick, an arrowhead
  letterMs: 40, writeMin: 220, writeMax: 1300, // handwriting, a letter at a time (Clicky types at 30 to 60 ms a letter)
  liftFastMin: 40, liftFastMax: 160,
};

/** How long a stroke of this length takes to draw */
export const drawMs = (len, fast = false) => Math.round(fast ? clamp(len * PEN.fastPerPx, PEN.fastMin, PEN.fastMax) : clamp(len * PEN.inkPerPx, PEN.inkMin, PEN.inkMax));
/** How long writing this many letters takes */
export const writeMs = (letters) => Math.round(clamp(120 + letters * PEN.letterMs, PEN.writeMin, PEN.writeMax));
/** How long the pen takes to lift and hop to the next stroke of a mark */
export const liftMs = (d) => Math.round(clamp(d * 0.45, PEN.liftFastMin, PEN.liftFastMax));

/** How far a stroke's drawn at `upto` (0 to 1): the points drawn (at least two), and the pen's tip, the last of them */
export const drawnCount = (points, upto) => Math.min(points.length, Math.max(2, Math.ceil(points.length * clamp(upto, 0, 1))));
export const tipAt = (points, upto) => points[Math.max(0, drawnCount(points, upto) - 1)];

const len = (s) => s.slice(1).reduce((n, p, i) => n + Math.hypot(p[0] - s[i][0], p[1] - s[i][1]), 0);

/** A mark's strokes, timed from 0: each drawn for as long as it is, the pen hopping between them.
 *  → { times: [{t0, t1}], ms } */
export function strokeTimes(strokes, { fast = [] } = {}) {
  const out = [];
  let t = 0;
  strokes.forEach((s, i) => {
    if (i > 0) {
      const a = strokes[i - 1][strokes[i - 1].length - 1];
      t += liftMs(Math.hypot(s[0][0] - a[0], s[0][1] - a[1]));
    }
    const d = drawMs(len(s), fast.includes(i));
    out.push({ t0: t, t1: t + d });
    t += d;
  });
  return { times: out, ms: t };
}

/** How far each stroke is drawn `t` ms after the mark began (0 to 1 each) */
export const progressAt = (times, t) => times.map((s) => clamp((t - s.t0) / Math.max(1, s.t1 - s.t0), 0, 1));

/** How hard the pen pressed at each point: harder where its points are close (it was slow), lighter where they're far
 *  apart (quick), against the stroke's own pace; a touch lighter as it sets down */
function pressures(points) {
  const n = points.length;
  const gaps = points.map((p, i) => (i ? Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) : 0));
  gaps[0] = gaps[1] ?? 0;
  const mean = gaps.reduce((a, b) => a + b, 0) / Math.max(1, n) || 1;
  let last = 0.55;
  return gaps.map((g, i) => {
    const want = Math.max(0.2, Math.min(0.95, 0.62 - 0.32 * (g / mean - 1)));
    last += (want - last) * 0.35;
    const land = 0.75 + 0.25 * Math.min(1, i / Math.max(1, n * 0.07));
    return last * land;
  });
}

/** The SVG path of a stroke's ink through `points`, drawn as far as `upto` (a filled outline) */
export function inkPath(points, pen = MARKER, upto = 1) {
  if (pen.nib !== undefined) return chiselPath(points, pen.nib, upto);
  const part = points.slice(0, drawnCount(points, upto));
  if (part.length < 2) return "";
  const press = pen.natural ? pressures(points) : null;
  const outline = getStroke(press ? part.map((q, i) => [q[0], q[1], press[i]]) : part, {
    size: pen.size,
    thinning: pen.thinning ?? 0.5,
    smoothing: pen.natural ? 0.5 : 0.6,
    streamline: pen.natural ? 0.22 : 0.4,
    simulatePressure: !press,
    start: { taper: pen.taper ?? 0, cap: true },
    end: { taper: upto >= 1 ? pen.taper ?? 0 : 0, cap: true },
  });
  return outlineToPath(outline);
}

/** A highlighter's band along a stroke: its flat nib (`nib` long, held at a slant) dragged along it */
export function chiselPath(points, nib, upto = 1, slant = 0.32) {
  const count = Math.min(points.length, Math.max(2, Math.ceil(points.length * clamp(upto, 0, 1))));
  const part = points.slice(0, count);
  if (part.length < 2) return "";
  const [dx, dy] = [Math.sin(slant) * nib * 0.5, Math.cos(slant) * nib * 0.5];
  const f = (n) => Math.round(n * 10) / 10;
  const top = part.map((q) => [f(q[0] + dx), f(q[1] - dy)]);
  const bottom = part.map((q) => [f(q[0] - dx), f(q[1] + dy)]).reverse();
  return `M${[...top, ...bottom].map(([x, y]) => `${x},${y}`).join(" L")} Z`;
}

/** An outline's points as a smooth closed path (each segment through the midpoints of its neighbours) */
function outlineToPath(pts) {
  if (pts.length < 3) return "";
  const r = (n) => Math.round(n * 10) / 10;
  let d = `M${r(pts[0][0])},${r(pts[0][1])} Q`;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    d += `${r(x0)},${r(y0)} ${r((x0 + x1) / 2)},${r((y0 + y1) / 2)} `;
  }
  return `${d}Z`;
}

/** A hand writing letters one after another: given each letter's ink (how wide it is) and how far the pen lifts to
 *  the next, where it is at k (0 to 1): which letter, how much of it is inked (r), or how far through the lift after
 *  it (lift, -1 while writing). Lifts go faster than ink. (Max's maxBoard.ts writer) */
export function writer(glyphs) {
  const LIFT = 0.35;
  const spans = [];
  let at = 0;
  for (const g of glyphs) {
    const a = at;
    const b = a + Math.max(1, g.ink);
    const c = b + Math.max(0, g.lift) * LIFT;
    spans.push({ a, b, c });
    at = c;
  }
  const total = at || 1;
  return (k) => {
    if (!spans.length) return { i: 0, r: 1, lift: -1 };
    const x = clamp(k, 0, 1) * total;
    for (let i = 0; i < spans.length; i++) {
      const s = spans[i];
      if (x < s.b) return { i, r: Math.max(0, (x - s.a) / (s.b - s.a)), lift: -1 };
      if (x < s.c && i < spans.length - 1) return { i, r: 1, lift: (x - s.b) / (s.c - s.b) };
    }
    return { i: spans.length - 1, r: 1, lift: -1 };
  };
}
