// Reading an SVG path (the "d" of <path>), as a model writes one to draw something freehand: its strokes, as points.
// Every command (M L H V C S Q T A Z, and their relative forms) is followed; curves and arcs are flattened into short
// steps. Each M starts a new stroke (a pen lift). Bounded, so a runaway path can't cost much: at most MAX_CHARS of it
// are read, MAX_STROKES strokes, MAX_POINTS points in all.

export const MAX_CHARS = 2400;
export const MAX_STROKES = 40;
export const MAX_POINTS = 2400;

const ARGS = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };
const TOKEN = /[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;

/** A path's text, cleaned: only what a path can hold, at most `maxChars` (MAX_CHARS) */
export function cleanPath(d, maxChars = MAX_CHARS) {
  return typeof d === "string" ? d.replace(/[^MmLlHhVvCcSsQqTtAaZz0-9eE.,+\-\s]/g, " ").replace(/\s+/g, " ").trim().slice(0, maxChars) : "";
}

// how many pixels a unit of the path is (parsePath's `scale`: curves are flattened into steps of about 2.5 px)
let unit = 1;
/** How many steps to flatten a curve of about this length into */
const steps = (len) => Math.max(4, Math.min(48, Math.ceil((len * unit) / 2.5)));

/** An SVG arc (endpoint form) as points, after the arc's start (the SVG spec's centre conversion) */
function arcPoints(x1, y1, rx, ry, rot, large, sweep, x2, y2) {
  if (rx === 0 || ry === 0 || (x1 === x2 && y1 === y2)) return [[x2, y2]];
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  const phi = (rot * Math.PI) / 180, cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  const xp = cos * dx + sin * dy, yp = -sin * dx + cos * dy;
  const lam = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
  if (lam > 1) {
    rx *= Math.sqrt(lam);
    ry *= Math.sqrt(lam);
  }
  const num = rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp;
  const den = rx * rx * yp * yp + ry * ry * xp * xp;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cxp = (k * rx * yp) / ry, cyp = (-k * ry * xp) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2, cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t1 = ang(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
  let dt = ang((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  else if (sweep && dt < 0) dt += 2 * Math.PI;
  const n = steps(Math.abs(dt) * Math.max(rx, ry));
  const out = [];
  for (let i = 1; i <= n; i++) {
    const t = t1 + (dt * i) / n;
    const x = rx * Math.cos(t), y = ry * Math.sin(t);
    out.push([cos * x - sin * y + cx, sin * x + cos * y + cy]);
  }
  out[out.length - 1] = [x2, y2];
  return out;
}

const cubic = (p0, p1, p2, p3) => {
  const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) + Math.hypot(p3[0] - p2[0], p3[1] - p2[1]);
  const n = steps(len);
  return Array.from({ length: n }, (_, i) => {
    const t = (i + 1) / n, u = 1 - t;
    return [u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0], u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]];
  });
};
const quad = (p0, p1, p2) => {
  const n = steps(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1]));
  return Array.from({ length: n }, (_, i) => {
    const t = (i + 1) / n, u = 1 - t;
    return [u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]];
  });
};

/** A path's strokes: [[x, y], …] each (in the path's own units), every curve and arc flattened; [] if it can't be
 *  read. A stroke of one point (a lone M) is left out. Bounded by MAX_CHARS, MAX_STROKES and MAX_POINTS, or by the
 *  limits given (the artist's drawings: lib/art.js), and `scale`: how many pixels a unit will be drawn at. */
export function parsePath(d, { maxChars = MAX_CHARS, maxStrokes = MAX_STROKES, maxPoints = MAX_POINTS, scale = 1 } = {}) {
  unit = scale > 0 && Number.isFinite(scale) ? scale : 1;
  try {
    return readPath(cleanPath(d, maxChars), maxStrokes, maxPoints);
  } finally {
    unit = 1;
  }
}

function readPath(clean, MAX_STROKES, MAX_POINTS) {
  const tokens = clean.match(TOKEN) || [];
  const strokes = [];
  let cur = null, at = [0, 0], start = [0, 0], cmd = "", lastCtrl = null, lastCmd = "", total = 0, i = 0;
  const num = () => {
    const v = Number(tokens[i++]);
    return Number.isFinite(v) ? v : 0;
  };
  const isNum = (t) => t !== undefined && !/^[A-Za-z]$/.test(t);
  const push = (pts) => {
    for (const p of pts) {
      if (total >= MAX_POINTS) return;
      cur.push(p);
      total++;
    }
  };
  const begin = (p) => {
    if (cur && cur.length >= 2) strokes.push(cur);
    cur = strokes.length < MAX_STROKES ? [p] : null;
    if (cur) total++;
  };
  while (i < tokens.length && total < MAX_POINTS) {
    if (!isNum(tokens[i])) cmd = tokens[i++];
    else if (!cmd) {
      i++; // (a number before any command)
      continue;
    }
    const c = cmd.toLowerCase(), rel = cmd !== cmd.toUpperCase();
    if (c !== "z" && !isNum(tokens[i])) continue; // (a command with nothing after it)
    if (c !== "z" && tokens.length - i < ARGS[c]) break;
    const ox = rel ? at[0] : 0, oy = rel ? at[1] : 0;
    if (c === "m") {
      at = [ox + num(), oy + num()];
      start = at;
      begin(at);
      if (!cur) break; // (as many strokes as there's room for)
      cmd = rel ? "l" : "L"; // (pairs after an M are lines)
      lastCtrl = null;
    } else if (!cur) {
      // (drawn before any M: skipped)
      i += ARGS[c] || 0;
      if (c === "z") cmd = "";
      continue;
    } else if (c === "l") {
      at = [ox + num(), oy + num()];
      push([at]);
    } else if (c === "h") {
      at = [ox + num(), at[1]];
      push([at]);
    } else if (c === "v") {
      at = [at[0], oy + num()];
      push([at]);
    } else if (c === "c") {
      const p1 = [ox + num(), oy + num()], p2 = [ox + num(), oy + num()], p3 = [ox + num(), oy + num()];
      push(cubic(at, p1, p2, p3));
      [at, lastCtrl] = [p3, p2];
    } else if (c === "s") {
      const p1 = lastCtrl && /[cs]/i.test(lastCmd) ? [2 * at[0] - lastCtrl[0], 2 * at[1] - lastCtrl[1]] : at;
      const p2 = [ox + num(), oy + num()], p3 = [ox + num(), oy + num()];
      push(cubic(at, p1, p2, p3));
      [at, lastCtrl] = [p3, p2];
    } else if (c === "q") {
      const p1 = [ox + num(), oy + num()], p2 = [ox + num(), oy + num()];
      push(quad(at, p1, p2));
      [at, lastCtrl] = [p2, p1];
    } else if (c === "t") {
      const p1 = lastCtrl && /[qt]/i.test(lastCmd) ? [2 * at[0] - lastCtrl[0], 2 * at[1] - lastCtrl[1]] : at;
      const p2 = [ox + num(), oy + num()];
      push(quad(at, p1, p2));
      [at, lastCtrl] = [p2, p1];
    } else if (c === "a") {
      const [rx, ry, rot, large, sweep] = [num(), num(), num(), num(), num()];
      const end = [ox + num(), oy + num()];
      push(arcPoints(at[0], at[1], rx, ry, rot, large ? 1 : 0, sweep ? 1 : 0, end[0], end[1]));
      at = end;
    } else if (c === "z") {
      push([start]);
      at = start;
      cmd = "";
    } else {
      i++; // (anything else: skipped)
    }
    if (!/[cs]/.test(c) && !/[qt]/.test(c)) lastCtrl = null;
    lastCmd = c;
  }
  if (cur && cur.length >= 2) strokes.push(cur);
  return strokes;
}

/** Strokes' box {x0, y0, x1, y1} */
export function strokesBox(strokes) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of strokes) for (const [x, y] of s) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
}

/** Strokes fitted into a box {x, y, w, h} (px): scaled the same both ways, as big as fits, in its middle */
export function fitStrokes(strokes, box) {
  if (!strokes.length) return [];
  const b = strokesBox(strokes);
  const bw = Math.max(1e-6, b.x1 - b.x0), bh = Math.max(1e-6, b.y1 - b.y0);
  const k = Math.min(box.w / bw, box.h / bh);
  const ox = box.x + (box.w - bw * k) / 2 - b.x0 * k, oy = box.y + (box.h - bh * k) / 2 - b.y0 * k;
  return strokes.map((s) => s.map(([x, y]) => [ox + x * k, oy + y * k]));
}
