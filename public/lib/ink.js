// Helpers for the hand-drawn marks (the shapes themselves are Rough.js's: lib/markshape.js): a seeded random number
// generator (Max's `seeded`, moosausman/max lib/maxSketch.ts), a stroke's length and end direction, SVG paths, the
// cursor buddy's flight, and which side of a target is emptiest for an arrow to come in from.

const TAU = Math.PI * 2;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** A small seeded random number generator (FNV-1a hash of the seed, then mulberry32) */
export function seeded(seed) {
  let h = 2166136261;
  for (const ch of String(seed)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function strokeLength(pts) {
  let n = 0;
  for (let i = 1; i < pts.length; i++) n += dist(pts[i - 1], pts[i]);
  return n;
}

/** The way a stroke goes at its end (radians), over its last few units */
export function endAngle(pts) {
  const last = pts[pts.length - 1];
  let i = pts.length - 2;
  while (i > 0 && dist(pts[i], last) < 12) i--;
  const from = pts[Math.max(0, i)];
  return Math.atan2(last[1] - from[1], last[0] - from[0]);
}

/** Points as an SVG path */
export function pathD(pts) {
  if (!pts.length) return "";
  let d = `M${pts[0][0]} ${pts[0][1]}`;
  for (let i = 1; i < pts.length; i++) d += `L${pts[i][0]} ${pts[i][1]}`;
  return d;
}

/** Clicky's arc for the cursor buddy flying from one place to another (Max's flightAt): `p` from 0 to 1 */
export function flightAt(from, to, p) {
  const d = dist(from, to);
  const ctrl = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2 - Math.min(d * 0.2, 80)];
  const k = clamp(p, 0, 1);
  const t = k * k * (3 - 2 * k);
  const u = 1 - t;
  const at = [u * u * from[0] + 2 * u * t * ctrl[0] + t * t * to[0], u * u * from[1] + 2 * u * t * ctrl[1] + t * t * to[1]];
  const tx = 2 * u * (ctrl[0] - from[0]) + 2 * t * (to[0] - ctrl[0]);
  const ty = 2 * u * (ctrl[1] - from[1]) + 2 * t * (to[1] - ctrl[1]);
  return { at, angle: (Math.atan2(ty, tx) * 180) / Math.PI + 90, scale: 1 + Math.sin(k * Math.PI) * 0.25 };
}

/** Which way an arrow should come in from: of the directions given (radians), the one whose ray from the target
 *  crosses the least detail in `gray` (a w × h luminance image), and keeps the tail inside `bounds` (in the same
 *  pixel units as x, y, r0, r1), away from `avoid` points. Returns an angle (the direction from target to tail). */
export function emptiestSide(gray, w, h, x, y, r0, r1, { bounds = null, avoid = [], dirs = 16, reach = r1 } = {}) {
  let best = -Math.PI / 4, bestScore = Infinity;
  for (let k = 0; k < dirs; k++) {
    const a = (k / dirs) * TAU;
    const [cx, cy] = [Math.cos(a), Math.sin(a)];
    let energy = 0, n = 0;
    if (gray) {
      for (let s = r0; s <= r1; s += Math.max(1, (r1 - r0) / 18)) {
        for (const off of [-0.18, 0, 0.18]) {
          const aa = a + off;
          const px = Math.round(x + Math.cos(aa) * s), py = Math.round(y + Math.sin(aa) * s);
          if (px < 1 || py < 1 || px >= w - 1 || py >= h - 1) continue;
          const i = py * w + px;
          energy += Math.abs(gray[i + 1] - gray[i - 1]) + Math.abs(gray[i + w] - gray[i - w]);
          n++;
        }
      }
    }
    let score = n ? energy / n : 0;
    // (the tail, and its label beyond it, must stay inside the bounds: `reach` is how far that goes)
    const tail = [x + cx * reach, y + cy * reach];
    if (bounds) {
      const [bx0, by0, bx1, by1] = bounds;
      const out = Math.max(0, bx0 - tail[0]) + Math.max(0, tail[0] - bx1) + Math.max(0, by0 - tail[1]) + Math.max(0, tail[1] - by1);
      score += out * 4;
    }
    for (const p of avoid) {
      const d = Math.hypot(tail[0] - p[0], tail[1] - p[1]);
      if (d < r1) score += (r1 - d) * 2;
    }
    // a slight liking for coming in from above and to one side, as a hand usually does
    score += (Math.sin(a) > 0.6 ? 2 : 0) + Math.abs(Math.cos(a)) * -0.5;
    if (score < bestScore) {
      bestScore = score;
      best = a;
    }
  }
  return best;
}
