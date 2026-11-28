// A mark's hand-drawn strokes, worked out once and drawn three ways: as SVG over the video (marks.js), onto a canvas
// for a recorded clip (recorder.js) and onto a share card (sharecard.js), so all three look the same.
import { endAngle, handArrowBody, handBox, handHead, handOval } from "./ink.js";

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

export const INK = "#ffd23f";
export const INK_LIGHT = "#fff3c2";

/** How long an arrow is on a screen W × H */
export const arrowLength = (W, H) => clamp(Math.min(W, H) * 0.19, 64, 120);

/** The strokes of a mark round its target at (0, 0), in pixels:
 *  arrow: { strokes: [body, head], tail, angle, dot: true }   (angle: the direction from the target to the tail)
 *  circle / box: { strokes: [loop], w, h, dot: false }        (w × h: the thing it goes round) */
export function markShape(kind, { seed = "", angle = -Math.PI / 4, length = 90, gap = 11, w = 40, h = 40 } = {}) {
  if (kind === "arrow") {
    const dir = [Math.cos(angle), Math.sin(angle)];
    const tail = [dir[0] * length, dir[1] * length];
    const tip = [dir[0] * gap, dir[1] * gap];
    const body = handArrowBody(tail, tip, seed);
    const head = handHead(tip, endAngle(body), seed, 15);
    return { kind, strokes: [body, head], tail, angle, dot: true };
  }
  const box = { x: -w / 2, y: -h / 2, w, h };
  return { kind, strokes: [kind === "box" ? handBox(box, seed, 6) : handOval(box, seed, 6)], w, h, dot: false };
}

/** Draw a shape on a 2D canvas with its target at (x, y): a dark shadow, the ink, a lighter second pass, and for an
 *  arrow the target's dot. `progress` (0 to 1) draws only the first part of each stroke, as it's drawn in. `k`
 *  scales the stroke widths (for a canvas bigger than the screen). */
export function drawShape(ctx, shape, x, y, { alpha = 1, progress = 1, k = 1 } = {}) {
  if (alpha <= 0) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha = alpha;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const n = shape.strokes.length;
  const passes = [
    ["rgba(0,0,0,0.42)", 8 * k, 0, 0],
    [INK, 4.2 * k, 0, 0],
    [INK_LIGHT, 2 * k, 1.4 * k, 0.9 * k, 0.5],
  ];
  for (const [color, width, dx, dy, a = 1] of passes) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.globalAlpha = alpha * a;
    shape.strokes.forEach((pts, i) => {
      // strokes are drawn one after another
      const p = clamp(progress * n - i, 0, 1);
      const count = Math.ceil(pts.length * p);
      if (count < 2) return;
      ctx.beginPath();
      ctx.moveTo(pts[0][0] * k + dx, pts[0][1] * k + dy);
      for (let j = 1; j < count; j++) ctx.lineTo(pts[j][0] * k + dx, pts[j][1] * k + dy);
      ctx.stroke();
    });
  }
  if (shape.dot && progress > 0.5) {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = INK;
    ctx.strokeStyle = "rgba(0,0,0,0.5)";
    ctx.lineWidth = 1.5 * k;
    ctx.beginPath();
    ctx.arc(0, 0, 4.5 * k, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

/** A label pill (yellow, dark text) centred at (x, y) */
export function drawPill(ctx, text, x, y, { k = 1, alpha = 1 } = {}) {
  if (!text || alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = `650 ${14 * k}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  const tw = ctx.measureText(text).width;
  const w = tw + 20 * k, h = 26 * k;
  roundRect(ctx, x - w / 2, y - h / 2, w, h, h / 2);
  ctx.fillStyle = INK;
  ctx.shadowColor = "rgba(0,0,0,0.35)";
  ctx.shadowBlur = 10 * k;
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.fillStyle = "#111";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x - tw / 2, y + 0.5 * k);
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
