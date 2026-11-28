// Hand-drawn marks: a loop round something, a box in one stroke, an arrow that bows a little with a head drawn in
// one go, each a little different (by a seed: the same each time for the same mark), with the slight shake of a real
// line. Ported from Max's pen (moosausman/max web/src/lib/hand.ts and lib/maxSketch.ts `seeded`), in plain JS.
// Every function returns points [x, y] in whatever units it's given (here: screen pixels, relative to the target).

const TAU = Math.PI * 2;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const r2 = (n) => Math.round(n * 100) / 100;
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

/** The slight shake of a hand's line: each point moved a little across the stroke, smoothly, never at its ends */
export function shake(pts, seed, amp = 0.55) {
  if (pts.length < 3 || amp <= 0) return pts;
  const r = seeded(`shake:${seed}`);
  const [p1, p2, p3] = [r() * TAU, r() * TAU, r() * TAU];
  const len = strokeLength(pts);
  let s = 0;
  return pts.map((q, i) => {
    if (i > 0) s += dist(pts[i - 1], q);
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    const d = dist(a, b) || 1;
    const [nx, ny] = [-(b[1] - a[1]) / d, (b[0] - a[0]) / d];
    const ease = Math.min(1, s / 6, (len - s) / 6);
    const j = amp * ease * (0.55 * Math.sin(s / 23 + p1) + 0.3 * Math.sin(s / 9.1 + p2) + 0.15 * Math.sin(s / 3.7 + p3));
    return [r2(q[0] + nx * j), r2(q[1] + ny * j)];
  });
}

/** A loop round a box {x, y, w, h}: started near the top, going on a little past where it began and not quite
 *  closing, slightly tilted and uneven (a simplified version of Max's handOval) */
export function handOval(b, seed, pad = 8) {
  const r = seeded(`oval:${seed}`);
  const [cx, cy] = [b.x + b.w / 2, b.y + b.h / 2];
  const ax = (b.w / 2 + pad) * 1.14;
  const by = (b.h / 2 + pad * 0.9) * 1.14;
  const tilt = (r() - 0.5) * 0.12;
  const drift = -0.015 + r() * 0.07;
  const lump = [0.01 + r() * 0.015, r() * TAU, 0.005 + r() * 0.01, r() * TAU];
  const ccw = r() < 0.75;
  const u0 = 0.02 + r() * 0.08;
  const sweep = TAU + 0.3 + r() * 0.3;
  const steps = clamp(Math.round((Math.PI * (ax + by) * 1.2) / 3), 40, 400);
  const e = 2 / 2.25; // (a little squarer than an ellipse)
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const u = u0 + (ccw ? -1 : 1) * (sweep / TAU) * f;
    const t = -Math.PI / 2 + u * TAU;
    const [c, sn] = [Math.cos(t), Math.sin(t)];
    const x0 = ax * Math.sign(c) * Math.abs(c) ** e;
    const y0 = by * Math.sign(sn) * Math.abs(sn) ** e;
    const rho = (1 + drift * f) * (1 + lump[0] * Math.sin(2 * t + lump[1]) + lump[2] * Math.sin(3 * t + lump[3]));
    const [x, y] = [x0 * rho, y0 * rho];
    out.push([r2(cx + x * Math.cos(tilt) - y * Math.sin(tilt)), r2(cy + x * Math.sin(tilt) + y * Math.cos(tilt))]);
  }
  return shake(out, seed, 0.6);
}

/** A box round {x, y, w, h} in one stroke: from near the top left, round, and on past where it began; each side a
 *  little bowed, its corners a touch round (Max's handBox) */
export function handBox(b, seed, padding = 8) {
  const r = seeded(`box:${seed}`);
  const p = padding;
  const j = (n) => (r() - 0.5) * 2 * n;
  const c = [
    [b.x - p + j(1.5), b.y - p + j(1.5)],
    [b.x + b.w + p + j(1.5), b.y - p + j(1.5)],
    [b.x + b.w + p + j(1.5), b.y + b.h + p + j(1.5)],
    [b.x - p + j(1.5), b.y + b.h + p + j(1.5)],
  ];
  const path = [[c[0][0] + 2, c[0][1] + 3]];
  const side = (u, v) => {
    const d = dist(u, v);
    const count = Math.max(4, Math.round(d / 4));
    const bow = j(Math.min(1.8, d * 0.014));
    const [nx, ny] = [-(v[1] - u[1]) / (d || 1), (v[0] - u[0]) / (d || 1)];
    for (let i = 1; i <= count; i++) {
      const t = i / count;
      const s = Math.sin(Math.PI * t) * bow;
      path.push([r2(u[0] + (v[0] - u[0]) * t + nx * s), r2(u[1] + (v[1] - u[1]) * t + ny * s)]);
    }
  };
  side(path[0], c[1]);
  side(c[1], c[2]);
  side(c[2], c[3]);
  side(c[3], c[0]);
  side(c[0], [c[0][0] + 10 + r() * 8, c[0][1] + j(1.2)]);
  return shake(roundCorners(path, 4), seed, 0.4);
}

function roundCorners(pts, radius) {
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const [a, q, b] = [pts[i - 1], pts[i], pts[i + 1]];
    let d = Math.abs(Math.atan2(b[1] - q[1], b[0] - q[0]) - Math.atan2(q[1] - a[1], q[0] - a[0]));
    if (d > Math.PI) d = TAU - d;
    if (d < 0.6) {
      out.push(q);
      continue;
    }
    const [da, db] = [dist(a, q), dist(q, b)];
    const rr = Math.min(radius, da / 2, db / 2);
    const s = [q[0] + ((a[0] - q[0]) * rr) / (da || 1), q[1] + ((a[1] - q[1]) * rr) / (da || 1)];
    const e = [q[0] + ((b[0] - q[0]) * rr) / (db || 1), q[1] + ((b[1] - q[1]) * rr) / (db || 1)];
    for (let k = 0; k <= 4; k++) {
      const t = k / 4;
      out.push([r2((1 - t) ** 2 * s[0] + 2 * (1 - t) * t * q[0] + t * t * e[0]), r2((1 - t) ** 2 * s[1] + 2 * (1 - t) * t * q[1] + t * t * e[1])]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** An arrow's body from `tail` to `tip`, bowed a little to one side as a quick hand draws it */
export function handArrowBody(tail, tip, seed) {
  const r = seeded(`arrow:${seed}`);
  const d = dist(tail, tip);
  const [nx, ny] = [-(tip[1] - tail[1]) / (d || 1), (tip[0] - tail[0]) / (d || 1)];
  const bow = (r() < 0.5 ? -1 : 1) * d * (0.1 + r() * 0.1);
  const at = 0.45 + r() * 0.15;
  const ctrl = [tail[0] + (tip[0] - tail[0]) * at + nx * bow, tail[1] + (tip[1] - tail[1]) * at + ny * bow];
  const count = clamp(Math.round(d / 3), 12, 120);
  const pts = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const u = 1 - t;
    pts.push([r2(u * u * tail[0] + 2 * u * t * ctrl[0] + t * t * tip[0]), r2(u * u * tail[1] + 2 * u * t * ctrl[1] + t * t * tip[1])]);
  }
  return shake(pts, seed, 0.7);
}

/** An arrow's head at `tip`, pointing along `angle` (radians, the way the line goes into it), drawn in one stroke as a
 *  hand does: one barb, into the tip, out along the other, the two never quite the same (Max's handHead) */
export function handHead(tip, angle, seed, size = 15) {
  const r = seeded(`head:${seed}`);
  const [s1, s2] = [size * (0.85 + r() * 0.3), size * (0.7 + r() * 0.3)];
  const [a1, a2] = [0.42 + r() * 0.2, 0.4 + r() * 0.2];
  const wing = (s, a) => [r2(tip[0] - s * Math.cos(angle + a)), r2(tip[1] - s * Math.sin(angle + a))];
  const w1 = wing(s1, a1), w2 = wing(s2, -a2);
  const line = (u, v, count) => Array.from({ length: count }, (_, i) => [r2(u[0] + ((v[0] - u[0]) * (i + 1)) / count), r2(u[1] + ((v[1] - u[1]) * (i + 1)) / count)]);
  return [w1, ...line(w1, tip, 5), ...line(tip, w2, 5)];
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
