// A hand, from MediaPipe's 21 landmarks (0 the wrist; 1–4 the thumb; 5–8 the index finger; 9–12 the middle; 13–16
// the ring; 17–20 the little finger; each from its knuckle out to its tip), as shapes on the screen: each finger a
// thick line with round ends, as wide as a finger of a hand that size; the palm a rounded polygon; the wrist and a bit
// of the forearm. The marks are hidden under these (marks.js), so the ink goes under your fingers as if it were drawn
// on the thing. Also: whether a finger's pointing, and at what.
//
// Landmarks come normalised to the camera frame ([u, v], 0–1); `toScreen(u, v)` → [x, y] puts them on the screen.

export const FINGERS = [
  { name: "thumb", chain: [1, 2, 3, 4], width: 0.3 },
  { name: "index", chain: [5, 6, 7, 8], width: 0.26 },
  { name: "middle", chain: [9, 10, 11, 12], width: 0.27 },
  { name: "ring", chain: [13, 14, 15, 16], width: 0.25 },
  { name: "little", chain: [17, 18, 19, 20], width: 0.22 },
];
const PALM = [0, 1, 2, 5, 9, 13, 17];

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const unit = (v) => {
  const n = Math.hypot(v[0], v[1]) || 1;
  return [v[0] / n, v[1] / n];
};

/** The hand's size on the screen: wrist to the middle finger's knuckle (px) */
export const palmLength = (P) => dist(P[0], P[9]);

/** A hand's shapes on the screen: { fingers: [{points, width}], palm: points, palmWidth, forearm: {points, width}, size } */
export function handShape(lm, toScreen) {
  if (!Array.isArray(lm) || lm.length < 21) return null;
  const P = lm.map(([u, v]) => toScreen(u, v));
  const L = palmLength(P);
  if (!(L > 2)) return null;
  const fingers = FINGERS.map((f) => {
    const pts = f.chain.map((i) => P[i]);
    // (past the tip landmark a little: the fingertip's pad and nail)
    const tip = pts[3], dir = unit(sub(tip, pts[2]));
    pts.push([tip[0] + dir[0] * L * 0.1, tip[1] + dir[1] * L * 0.1]);
    // (each finger starts inside the palm, so there's no gap at its knuckle)
    const base = pts[0];
    pts.unshift([base[0] + (P[0][0] - base[0]) * 0.25, base[1] + (P[0][1] - base[1]) * 0.25]);
    return { name: f.name, points: pts, width: f.width * L };
  });
  // the wrist and the start of the forearm, away from the fingers
  const away = unit(sub(P[0], P[9]));
  const forearm = { points: [P[0], [P[0][0] + away[0] * L * 0.9, P[0][1] + away[1] * L * 0.9]], width: L * 0.62 };
  return { fingers, palm: PALM.map((i) => P[i]), palmWidth: L * 0.22, forearm, size: L };
}

/** The hand as an SVG path for each part: `d` strings, with their stroke widths (round caps and joins) */
export function handPaths(shape, grow = 0) {
  if (!shape) return [];
  const line = (pts) => pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");
  return [
    { d: `${line(shape.palm)}Z`, width: shape.palmWidth + grow, fill: true },
    { d: line(shape.forearm.points), width: shape.forearm.width + grow },
    ...shape.fingers.map((f) => ({ d: line(f.points), width: f.width + grow })),
  ];
}

/** How far (px) a screen point is inside the hand (> 0 inside, < 0 outside), give or take `pad` */
export function handDepth(shape, x, y, pad = 0) {
  if (!shape) return -Infinity;
  let best = -Infinity;
  const seg = (a, b, w) => {
    const ab = sub(b, a), ap = [x - a[0], y - a[1]];
    const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1]) / (ab[0] * ab[0] + ab[1] * ab[1] || 1)));
    const d = Math.hypot(x - (a[0] + ab[0] * t), y - (a[1] + ab[1] * t));
    best = Math.max(best, w / 2 + pad - d);
  };
  for (const f of shape.fingers) for (let i = 1; i < f.points.length; i++) seg(f.points[i - 1], f.points[i], f.width);
  seg(shape.forearm.points[0], shape.forearm.points[1], shape.forearm.width);
  const poly = shape.palm;
  for (let i = 0; i < poly.length; i++) seg(poly[i], poly[(i + 1) % poly.length], shape.palmWidth);
  if (inPolygon(poly, x, y)) best = Math.max(best, pad + shape.palmWidth / 2);
  return best;
}

export const handCovers = (shape, x, y, pad = 0) => handDepth(shape, x, y, pad) > 0;

function inPolygon(poly, x, y) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Whether a finger is straight: its joints nearly in a line (knuckle → middle joint → tip) */
function straight(lm, [a, b, , d]) {
  const v1 = unit(sub(lm[b], lm[a])), v2 = unit(sub(lm[d], lm[b]));
  return v1[0] * v2[0] + v1[1] * v2[1] > 0.82;
}
/** Whether a finger is out from the palm (its tip further from the wrist than its middle joint, by a margin) */
const extended = (lm, chain, k = 1.15) => dist(lm[0], lm[chain[3]]) > dist(lm[0], lm[chain[1]]) * k;

/** Whether the hand is pointing: the index finger out and straight, the middle finger curled in (or it's a V), and
 *  the ring and little fingers not both out (an open hand is waving, not pointing). The thumb can be anywhere. */
export function isPointing(lm) {
  if (!Array.isArray(lm) || lm.length < 21) return false;
  const [, index, middle, ring, little] = FINGERS.map((f) => f.chain);
  if (!extended(lm, index, 1.2) || !straight(lm, index)) return false;
  if (extended(lm, middle, 1.1)) return false;
  return [ring, little].filter((c) => extended(lm, c, 1.1)).length <= 1;
}

/** What a pointing finger points at: just past its tip, along it (normalised, like the landmarks) */
export function pointedAt(lm) {
  if (!Array.isArray(lm) || lm.length < 21) return null;
  const tip = lm[8], dir = unit(sub(lm[8], lm[6]));
  const L = dist(lm[0], lm[9]);
  return [tip[0] + dir[0] * L * 0.28, tip[1] + dir[1] * L * 0.28];
}

/** The index fingertip (normalised) */
export const fingertip = (lm) => (Array.isArray(lm) && lm.length >= 21 ? lm[8] : null);
