// A mark's strokes, as Max's hand draws them (lib/hand.js), worked out once and drawn three ways: as SVG over the video
// (marks.js), onto a canvas for a recorded clip (recorder.js) and onto a share card (sharecard.js), so all three look
// the same: marker ink (lib/pen.js, perfect-freehand) on a dark halo, each stroke drawn in as long as it is.
//
// A step's action adds a glyph showing what to do: press → a ring pulsing on the point; plug → the arrow nudging in;
// unplug / pull → an arrow nudging out; rotate_cw / rotate_ccw → an arc arrow round the target; slide_<dir> → an arrow
// alongside; flip → an up-and-down arrow; read → a magnifier on the box. The glyph's motion is done by marks.js.
//
// And what the model sketches (the draw tool): lines, arrows and curves through points, loops, boxes, ticks, crosses,
// underlines and highlights, doodles (lib/doodles.js: a star, a crown, sparkles…) and dashed routes, in pixels round an
// anchor, each in the marker's colour or one of its own. And what you draw with your finger ("finger": your strokes as
// you drew them, in your own colour).
import { COLORS, doodle, drawing, ellipse, polygon, route } from "./doodles.js";
import { artMotion, artShimmer, movePivot } from "./art.js";
import { endAngle, handArc, handArrowBody, handBox, handCross, handCurve, handHead, handLine, handOutline, handOval, handTick, pace, strokeLength } from "./hand.js";
import { FINE, HIGHLIGHTER, inkPath, MARKER, progressAt, strokeTimes } from "./pen.js";

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

export const INK = "#f2709c"; // (the current step: drawn as the logo's gradient, INK_GRAD, where a canvas can)
export const INK_GRAD = ["#FFB07C", "#F2709C", "#B07CFF"];
export const GOOD = "#6fd19a";
export const WRONG = "#ff8a7a";
export const HALO = "rgba(0,0,0,0.6)";
export const ACTIONS = ["press", "plug", "unplug", "rotate_cw", "rotate_ccw", "slide_left", "slide_right", "slide_up", "slide_down", "pull", "flip", "read"];
export const SKETCH = ["line", "arrow", "curve", "circle", "box", "tick", "cross", "underline", "highlight", "doodle", "route", "drawing", "polygon", "ellipse"];
const SKETCH_MS = 4500; // a sketch is drawn in this long at most, however much is in it
const LEADER = { size: 2.2, thinning: 0.15, taper: 3, natural: true }; // a label's line: thin and even, a callout's
export const FINGER = "#4df0ff"; // your own ink (what you draw with your finger), so it's never taken for the model's

/** How long an arrow is on a screen W × H (before it's fitted to its target) */
export const arrowLength = (W, H) => clamp(Math.min(W, H) * 0.19, 64, 120);

/** Strokes, each with its pen, its colour (if it has its own) and whether it's quick (an arrowhead, a tick), paced as a
 *  hand draws them and timed */
function timed(list) {
  const strokes = list.map((s) => (s.fast || s.asDrawn ? s.pts : pace(s.pts)));
  const pens = list.map((s) => s.pen || MARKER);
  const colors = list.map((s) => s.color || null);
  const fast = list.map((s, i) => (s.fast ? i : -1)).filter((i) => i >= 0);
  const { times, ms } = strokeTimes(strokes, { fast });
  return { strokes, pens, times, ms, ...(colors.some(Boolean) ? { colors } : {}) };
}

/** A colour by name (or #hex), or null for the marker's own */
export function inkColor(c) {
  if (!c) return null;
  const k = String(c).toLowerCase().trim();
  if (COLORS[k]) return COLORS[k];
  return /^#[0-9a-f]{6}$/.test(k) ? k : null;
}

/** An arrow from `tail` to `tip`, bowed a little, with its head */
function arrow(tail, tip, seed, head = 14, bow = 1) {
  const body = handArrowBody(tail, tip, seed, bow);
  return [{ pts: body }, { pts: handHead(tip, endAngle(body), seed, head), fast: true }];
}

/** The strokes of a mark round its target at (0, 0), in pixels:
 *  arrow: { strokes, pens, times, ms, tail, angle, dot: true }   (angle: the direction from the target to the tail)
 *  circle / box: { strokes, pens, times, ms, w, h, dot: false }  (w × h: the thing it goes round)
 *  and, for a step's action, `action`: { name, strokes, pens, times, ms, motion, dir } (see the top of this file) */
export function markShape(kind, { seed = "", angle = -Math.PI / 4, length = 90, gap = 11, w = 40, h = 40, action = "", outline = null } = {}) {
  let shape;
  if (kind === "leader") {
    // a label's thin line, from its words to a dot on its thing (lib/labels.js)
    const dir = [Math.cos(angle), Math.sin(angle)];
    const tail = [dir[0] * length, dir[1] * length];
    const tip = [dir[0] * gap, dir[1] * gap];
    return { kind, ...timed([{ pts: handArrowBody(tail, tip, seed, 0.25), pen: LEADER }]), tail, angle, dot: true, ring: true, w: 0, h: 0 };
  }
  if (kind === "arrow") {
    const dir = [Math.cos(angle), Math.sin(angle)];
    const tail = [dir[0] * length, dir[1] * length];
    const tip = [dir[0] * gap, dir[1] * gap];
    shape = { kind, ...timed(arrow(tail, tip, seed, 15)), tail, angle, dot: true, w, h };
  } else if (outline?.length >= 4) {
    // round the thing's own outline (outline.js), as wide and high as that is
    const xs = outline.map((p) => p[0]), ys = outline.map((p) => p[1]);
    const [ow, oh] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
    shape = { kind, ...timed([{ pts: handOutline(outline, seed, clamp(Math.min(ow, oh) * 0.08 + 5, 5, 10)) }]), w: ow, h: oh, dot: false, outline: true };
  } else {
    const box = { x: -w / 2, y: -h / 2, w, h };
    shape = { kind, ...timed([{ pts: kind === "box" ? handBox(box, seed, 7) : handOval(box, seed) }]), w, h, dot: false };
  }
  if (ACTIONS.includes(action)) shape.action = actionGlyph(action, shape, seed);
  return shape;
}

/** What to do, drawn round the target (its box w × h at (0, 0); an arrow's angle if there is one) */
function actionGlyph(name, shape, seed) {
  const { w, h } = shape;
  const half = Math.max(w, h) / 2;
  const s = `${name}:${seed}`;
  const angle = shape.angle ?? -Math.PI / 4;
  const dir = [Math.cos(angle), Math.sin(angle)];
  const glyph = (list, motion, extra = {}) => ({ name, ...timed(list), motion, ...extra });
  if (name === "press") {
    const r = clamp(Math.min(w, h) * 0.45, 12, 40);
    return glyph([{ pts: handArc(r, -Math.PI / 2, Math.PI * 1.55, s) }], "pulse");
  }
  if (name === "plug") {
    // the arrow itself nudges in; a circle or box gets an arrow of its own
    if (shape.kind === "arrow") return { name, strokes: [], pens: [], times: [], ms: 0, motion: "nudge-in", dir: [-dir[0], -dir[1]] };
    return glyph(arrow([dir[0] * (half + 60), dir[1] * (half + 60)], [dir[0] * (half + 10), dir[1] * (half + 10)], s, 12), "nudge-in", { dir: [-dir[0], -dir[1]] });
  }
  if (name === "unplug" || name === "pull") {
    // (beside an arrow, across from it; else up and to the right)
    const out = shape.kind === "arrow" ? [-dir[1], dir[0]] : [Math.SQRT1_2, -Math.SQRT1_2];
    return glyph(arrow([out[0] * (half + 10), out[1] * (half + 10)], [out[0] * (half + 62), out[1] * (half + 62)], s, 12), "nudge-out", { dir: out });
  }
  if (name === "rotate_cw" || name === "rotate_ccw") {
    // an arc over the top, outside the loop round the target, its head at the end it turns towards
    const R = clamp(half * 1.15 + 24, 30, 140);
    const cw = name === "rotate_cw";
    const [a0, a1] = cw ? [Math.PI * 1.08, Math.PI * 1.92] : [Math.PI * 1.92, Math.PI * 1.08];
    const arc = handArc(R, a0, a1, s);
    return glyph([{ pts: arc }, { pts: handHead(arc[arc.length - 1], endAngle(arc), s, 15), fast: true }], cw ? "turn-cw" : "turn-ccw");
  }
  if (name.startsWith("slide_")) {
    const d = { slide_left: [-1, 0], slide_right: [1, 0], slide_up: [0, -1], slide_down: [0, 1] }[name];
    // alongside the target, on the side across from where it goes
    const side = [Math.abs(d[1]), Math.abs(d[0])];
    const off = [side[0] * (w / 2 + 22), side[1] * (h / 2 + 22)];
    const L = clamp(Math.max(w, h), 40, 110);
    return glyph(arrow([off[0] - (d[0] * L) / 2, off[1] - (d[1] * L) / 2], [off[0] + (d[0] * L) / 2, off[1] + (d[1] * L) / 2], s, 12, 0.3), "nudge", { dir: d });
  }
  if (name === "flip") {
    const x = w / 2 + 24, L = clamp(h, 36, 100);
    const body = handCurve([[x, -L / 2], [x + 7, 0], [x, L / 2]], s);
    return glyph([{ pts: body }, { pts: handHead(body[body.length - 1], endAngle(body), `${s}:b`, 11), fast: true }, { pts: handHead(body[0], endAngle(body.slice().reverse()), `${s}:a`, 11), fast: true }], "bob");
  }
  if (name === "read") {
    // a magnifier at the box's top-right corner
    const c = [w / 2 + 4, -h / 2 - 4], r = 11;
    const glass = handArc(r, -Math.PI / 2, Math.PI * 1.6, s).map(([x, y]) => [x + c[0], y + c[1]]);
    return glyph([{ pts: glass }, { pts: handArrowBody([c[0] + r * 0.7, c[1] + r * 0.7], [c[0] + r * 1.9, c[1] + r * 1.9], `${s}:h`, 0.1), fast: true }], "");
  }
  return null;
}

/** A sketch the model drew (the draw tool): shapes in pixels round an anchor at (0, 0) →
 *  { strokes, pens, times, ms, extent, parts }; parts: each shape's strokes ({kind, name, from, to}: strokes from..to-1),
 *  so a tap can tell which of them it was on */
export function sketchShape(shapes, seed = "") {
  const list = [];
  const parts = [];
  shapes.forEach((sh, i) => {
    const s = `${seed}:${i}`;
    const P = sh.points;
    if (!P?.length) return;
    const color = inkColor(sh.color);
    const from = list.length;
    const xs = P.map((p) => p[0]), ys = P.map((p) => p[1]);
    const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    const c = [box.x + box.w / 2, box.y + box.h / 2];
    const small = { x: c[0] - 14, y: c[1] - 14, w: 28, h: 28 };
    if (sh.kind === "arrow" && P.length >= 2) {
      const body = P.length === 2 ? handArrowBody(P[0], P[1], s, 0.6) : handCurve(P, s);
      list.push({ pts: body }, { pts: handHead(body[body.length - 1], endAngle(body), s, 14), fast: true });
    } else if ((sh.kind === "line" || sh.kind === "curve") && P.length >= 2) {
      list.push({ pts: P.length === 2 && sh.kind === "line" ? handArrowBody(P[0], P[1], s, 0.15) : handCurve(P, s) });
    } else if (sh.kind === "circle") {
      list.push({ pts: handOval(box.w || box.h ? box : small, s) });
    } else if (sh.kind === "box") {
      list.push({ pts: handBox(box.w || box.h ? box : small, s, 4) });
    } else if (sh.kind === "tick") {
      list.push({ pts: handTick(c, clamp(Math.max(box.w, box.h), 18, 60), s) });
    } else if (sh.kind === "cross") {
      for (const pts of handCross(c, clamp(Math.max(box.w, box.h), 16, 50), s)) list.push({ pts, fast: true });
    } else if (sh.kind === "underline" && P.length >= 2) {
      list.push({ pts: handLine(box.x, box.x + box.w, Math.max(...ys), s) });
    } else if (sh.kind === "highlight" && P.length >= 2) {
      // a highlighter's band from the first point to the last, as thick as the box is tall (a line of text)
      const nib = clamp(box.h || 18, 12, 40);
      list.push({ pts: handLine(box.x, box.x + box.w, c[1], s, 2), pen: { ...HIGHLIGHTER, size: nib, nib, highlight: true } });
    } else if (sh.kind === "doodle") {
      // in the box given (two corners), or this big round the one point
      const size = P.length >= 2 && box.w > 4 && box.h > 4 ? clamp(Math.min(box.w, box.h) / 2, 12, 170) : 28;
      for (const st of doodle(sh.name, P.length >= 2 ? c : P[0], size, s)) list.push({ pts: st.pts, fast: st.fast, pen: st.fine || size < 22 ? FINE : MARKER, color });
    } else if (sh.kind === "route" && P.length >= 2) {
      for (const st of route(P, s)) list.push({ pts: st.pts, fast: st.fast, pen: st.fine ? FINE : MARKER, color });
    } else if (sh.kind === "drawing" && sh.path) {
      // (a freehand drawing: in the box given, or this big round the one point)
      const bx = P.length >= 2 && box.w > 4 && box.h > 4 ? box : { x: P[0][0] - 45, y: P[0][1] - 45, w: 90, h: 90 };
      const nib = Math.min(bx.w, bx.h) < 70 ? FINE : MARKER;
      // (a short stroke, an antenna or a whisker, tapers less, or it'd be all taper)
      for (const st of drawing(sh.path, bx, s)) list.push({ pts: st.pts, fast: st.fast, pen: { ...nib, taper: clamp(strokeLength(st.pts) * 0.15, 3, nib.taper) }, color });
    } else if (sh.kind === "polygon" && P.length >= 3) {
      list.push({ pts: polygon(P, s) });
    } else if (sh.kind === "ellipse") {
      list.push({ pts: ellipse(box.w > 4 && box.h > 4 ? box : small, s) });
    } else if (sh.kind === "finger" && P.length >= 2) {
      // (your own strokes, as you drew them: not redrawn by Max's hand)
      list.push({ pts: P, asDrawn: true, pen: FINE, color: color || FINGER });
    }
    if (color && list.length) for (let k = from; k < list.length; k++) list[k].color ||= color;
    if (list.length > from) parts.push({ kind: sh.kind, name: sh.name || "", from, to: list.length });
  });
  const shape = timed(list);
  shape.parts = parts;
  if (shape.ms > SKETCH_MS) {
    // (a big drawing is drawn quicker, so it's all there in a few seconds)
    const k = SKETCH_MS / shape.ms;
    shape.times = shape.times.map((t) => ({ t0: t.t0 * k, t1: t.t1 * k }));
    shape.ms = SKETCH_MS;
  }
  const pts = shape.strokes.flat();
  shape.extent = pts.length
    ? { x0: Math.min(...pts.map((p) => p[0])), y0: Math.min(...pts.map((p) => p[1])), x1: Math.max(...pts.map((p) => p[0])), y1: Math.max(...pts.map((p) => p[1])) }
    : { x0: 0, y0: 0, x1: 0, y1: 0 };
  return shape;
}

/** Where an action glyph has moved to at time `t` (ms): {dx, dy, scale, rotate (deg), opacity} */
export function actionMotion(action, t) {
  if (!action?.motion) return null;
  const wave = 0.5 - 0.5 * Math.cos((t / 1100) * Math.PI * 2); // 0 → 1 → 0 every 1.1 s
  const [dx, dy] = action.dir || [0, 0];
  switch (action.motion) {
    case "nudge-in":
    case "nudge-out":
    case "nudge":
      return { dx: dx * 7 * wave, dy: dy * 7 * wave, scale: 1, rotate: 0, opacity: 1 };
    case "pulse": {
      const p = (t % 1400) / 1400;
      return { dx: 0, dy: 0, scale: 0.8 + p * 0.55, rotate: 0, opacity: 1 - p };
    }
    case "turn-cw":
    case "turn-ccw":
      return { dx: 0, dy: 0, scale: 1, rotate: (action.motion === "turn-cw" ? 1 : -1) * 12 * wave, opacity: 1 };
    case "bob":
      return { dx: 0, dy: (wave - 0.5) * 8, scale: 1, rotate: 0, opacity: 1 };
    default:
      return null;
  }
}

/** Draw a shape's ink on a 2D canvas with its target at (x, y), as it was `t` ms after it began (Infinity: all of it):
 *  a dark halo, then the ink (`color`), and for an arrow the target's dot. `k` scales it (a canvas bigger than the
 *  screen). */
export function drawShape(ctx, shape, x, y, { alpha = 1, t = Infinity, k = 1, color = INK, M = null } = {}) {
  if (alpha <= 0 || typeof Path2D === "undefined") return;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(k, k);
  // (turned and tilted with the surface it's on: lib/surface.js, [a, b, c, d] row-major)
  if (M) ctx.transform(M[0], M[2], M[1], M[3], 0, 0);
  ctx.globalAlpha = alpha;
  ctx.lineJoin = "round";
  if (shape.art) {
    drawArt(ctx, shape, t, alpha);
    ctx.restore();
    return;
  }
  const parts = [[shape, t], ...(shape.action?.strokes.length ? [[shape.action, t - shape.ms]] : [])];
  // (the current step's ink: the logo's gradient across the whole drawing, as on screen)
  let grad = null;
  if (color === INK && typeof ctx.createLinearGradient === "function") {
    const all = parts.flatMap(([s]) => s.strokes.flat());
    if (all.length) {
      const xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      grad = ctx.createLinearGradient(x0, y0, x1, y0 + (y1 - y0) * 0.35);
      INK_GRAD.forEach((c, i) => grad.addColorStop(i / (INK_GRAD.length - 1), c));
    }
  }
  for (const [s, at] of parts) {
    const prog = progressAt(s.times, at);
    s.strokes.forEach((pts, i) => {
      if (prog[i] <= 0) return;
      const pen = s.pens[i];
      const ink = s.colors?.[i] || grad || color;
      const path = new Path2D(inkPath(pts, pen, prog[i]));
      if (pen.highlight) {
        ctx.globalAlpha = alpha * 0.38;
        ctx.fillStyle = ink;
        ctx.fill(path);
        ctx.globalAlpha = alpha;
        return;
      }
      ctx.strokeStyle = HALO;
      ctx.lineWidth = 3.6;
      ctx.stroke(path);
      ctx.fillStyle = ink;
      ctx.fill(path);
    });
  }
  if (shape.dot && shape.ring && progressAt(shape.times, t)[0] > 0.5) {
    // (a label's ring on its thing)
    ctx.beginPath();
    ctx.arc(0, 0, 3.6, 0, Math.PI * 2);
    ctx.strokeStyle = HALO;
    ctx.lineWidth = 3.6;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.8;
    ctx.stroke();
  } else if (shape.dot && progressAt(shape.times, t)[0] > 0.5) {
    ctx.fillStyle = color;
    ctx.strokeStyle = HALO;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

/** The artist's drawing (marks.js artPush) on a canvas, as it was `t` ms in: each element's fill (as far as it's
 *  coloured in) then its strokes (as far as they're drawn), bottom to top, in its own colours. What's finished is kept
 *  (its Path2D), so a long clip doesn't outline every stroke again every frame. */
function drawArt(ctx, shape, t, alpha) {
  const prog = progressAt(shape.times, t);
  // (the drawing's own cache: a recorded clip draws a copy of the shape each frame, the cache in it the same object)
  const done = shape.cache || { fills: [], strokes: [] };
  // (once it's done and come alive: its moving parts where they've got to, its soft colour shimmering)
  const T = t - (shape.ms || 0);
  const alive = Number.isFinite(t) && T > 0 && !shape.still;
  for (const o of shape.order) {
    const mv = alive && o.e != null && shape.els?.[o.e]?.mv != null ? shape.moves?.[shape.els[o.e].mv] : null;
    let a = 1;
    if (mv) {
      movePivot(mv);
      const { m, alpha: flick } = artMotion(mv, T, shape.size);
      ctx.save();
      ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
      if (flick != null) a = flick;
    }
    if (o.f != null) {
      const f = shape.fills[o.f];
      const p = clamp((t - f.t0) / Math.max(1, f.t1 - f.t0), 0, 1);
      if (p > 0) {
        ctx.globalAlpha = alpha * a * f.alpha * p * (alive && f.shimmer ? artShimmer(T, o.f) : 1);
        ctx.fillStyle = f.color;
        ctx.fill((done.fills[o.f] ||= new Path2D(f.d)), f.rule || "nonzero");
      }
    } else {
      const i = o.s;
      if (!shape.ghost[i] && prog[i] > 0) {
        const path = prog[i] >= 1 ? (done.strokes[i] ||= new Path2D(inkPath(shape.strokes[i], shape.pens[i], 1))) : new Path2D(inkPath(shape.strokes[i], shape.pens[i], prog[i]));
        ctx.globalAlpha = alpha * a * (shape.alphas[i] ?? 1);
        ctx.fillStyle = shape.colors[i] || INK;
        ctx.fill(path);
      }
    }
    if (mv) ctx.restore();
  }
  ctx.globalAlpha = alpha;
}

/** The handwriting's font: Max's (Patrick Hand, then Excalifont for what it hasn't) */
export const HAND_FONT = `"Patrick Hand", "Excalifont", "Segoe Print", "Bradley Hand", cursive`;

/** A handwritten label on a canvas, centred at (x, y): accent ink on a dark halo, its number first when it has one;
 *  `shown`: how many letters are written so far */
export function drawPill(ctx, text, x, y, { k = 1, alpha = 1, num = 0, color = INK, size = 21, shown = Infinity } = {}) {
  if ((!text && !num) || alpha <= 0) return;
  const label = (num ? `${num}  ` : "") + (text || "");
  const visible = label.slice(0, Math.min(label.length, shown + (num ? 3 : 0)));
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = `400 ${size * k}px ${HAND_FONT}`;
  ctx.textBaseline = "middle";
  const tw = ctx.measureText(label).width;
  ctx.lineJoin = "round";
  ctx.strokeStyle = HALO;
  ctx.lineWidth = 4 * k;
  ctx.strokeText(visible, x - tw / 2, y);
  ctx.fillStyle = color;
  ctx.fillText(visible, x - tw / 2, y);
  ctx.restore();
}

/** Where a mark's label goes, relative to its target: beyond an arrow's tail, or above a loop */
export function pillOffset(shape, pw, ph) {
  if (shape.kind === "arrow") {
    const L = Math.hypot(shape.tail[0], shape.tail[1]) + 8;
    const dx = Math.cos(shape.angle), dy = Math.sin(shape.angle);
    return [dx * L + (dx * pw) / 2, dy * L + (dy * ph) / 2];
  }
  return [0, -shape.h / 2 - 12 - ph / 2];
}

export function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  roundRectPath(ctx, x, y, w, h, r);
}

/** A rounded rectangle added to the path being built (as a hole in it, with "evenodd") */
export function roundRectPath(ctx, x, y, w, h, r) {
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Text wrapped to a width, as lines */
export function wrapLines(ctx, text, width) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const w of words) {
    const t = line ? `${line} ${w}` : w;
    if (ctx.measureText(t).width > width && line) {
      lines.push(line);
      line = w;
    } else line = t;
  }
  if (line) lines.push(line);
  return lines;
}
