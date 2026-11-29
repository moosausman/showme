// Max's hand (ported from moosausman/max web/src/lib/hand.ts, in plain JS): how a person's pen moves and what it
// leaves, for every mark showme draws on the camera view.
//
// - pace(): a stroke's points again, one for each moment of a hand drawing it, so a stroke drawn "as far as k of its
//   time" (lib/pen.js drawnCount, which counts points) goes as a hand goes: it sets off, speeds up, slows on a bend
//   (the two-thirds power law: the tighter the bend, the slower) and at a corner, where it stops for a moment. The
//   points are close where it's slow, so the ink (lib/pen.js), whose weight goes by them, is heavier there and lighter
//   where it's quick, and the pen (the cursor buddy), on the same points, moves the same way.
// - Shapes as a hand makes them: a loop round something that overshoots where it started and doesn't quite close, a
//   line that drifts and flicks up at its end, a box in one stroke that runs on past its corner, an arrow that bows a
//   little with its head drawn in one go, a highlighter's flat nib; each a little different (by a seed: the same each
//   time for the same mark), with the slight shake of a real line.
import { seeded } from "./ink.js";

const TAU = Math.PI * 2;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const r2 = (n) => Math.round(n * 100) / 100;
const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** A stroke's length */
export function strokeLength(pts) {
  let n = 0;
  for (let i = 1; i < pts.length; i++) n += dist(pts[i - 1], pts[i]);
  return n;
}

/** The points every `step` along a stroke (its first and last kept) */
function even(pts, step) {
  const out = [pts[0]];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]];
    const d = dist(a, b);
    if (!d) continue;
    let s = step - carry;
    while (s <= d) {
      out.push([a[0] + ((b[0] - a[0]) * s) / d, a[1] + ((b[1] - a[1]) * s) / d]);
      s += step;
    }
    carry = d - (s - step);
  }
  const last = pts[pts.length - 1];
  if (dist(out[out.length - 1], last) > step * 0.25) out.push(last);
  else out[out.length - 1] = last;
  return out;
}

/** A movement's progress at a time (both 0 to 1): mostly a hand's (minimum jerk), never quite stopped */
const reach = (t, firm) => (1 - firm) * t + firm * (10 * t ** 3 - 15 * t ** 4 + 6 * t ** 5);

/** A stroke's points as a hand draws it, one each moment (see the top). A dot, or a stroke too short to have a pace,
 *  is as it was. */
export function pace(points) {
  const len = strokeLength(points);
  if (points.length < 2 || len < 4) return points;
  const ds = clamp(len / 500, 0.5, 2);
  const u = even(points, ds);
  const n = u.length;
  if (n < 3) return points;
  // how much it turns about each point (its bend), and where it turns sharply (a corner)
  const w = Math.max(1, Math.round(5 / ds));
  const dir = (i, j) => Math.atan2(u[j][1] - u[i][1], u[j][0] - u[i][0]);
  const turn = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const [a, b] = [Math.max(0, i - w), Math.min(n - 1, i + w)];
    if (a === i || b === i) continue;
    let t = dir(i, b) - dir(a, i);
    while (t > Math.PI) t -= TAU;
    while (t < -Math.PI) t += TAU;
    turn[i] = Math.abs(t);
  }
  const corners = [];
  for (let i = 1; i < n - 1; i++) {
    if (turn[i] < 1.05 || turn[i] < turn[i - 1] || turn[i] < turn[i + 1]) continue;
    if (corners.length && (i - corners[corners.length - 1]) * ds < 10) continue;
    if (i * ds < 6 || (n - 1 - i) * ds < 6) continue;
    corners.push(i);
  }
  // the speed the bend allows (v ~ curvature^(-1/3)), smoothed, and so how long each bit takes
  const bend = turn.map((t) => t / (2 * w * ds));
  const speed = bend.map((k) => (k + 1 / 90) ** (-1 / 3));
  const smooth = speed.map((_, i) => {
    let s = 0, c = 0;
    for (let j = Math.max(0, i - 3); j <= Math.min(n - 1, i + 3); j++) {
      s += speed[j];
      c++;
    }
    return s / c;
  });
  const effort = [0];
  for (let i = 1; i < n; i++) effort.push(effort[i - 1] + (2 * ds) / (smooth[i - 1] + smooth[i]));
  // each movement (corner to corner), with a moment's pause at each corner
  const ends = [0, ...corners, n - 1];
  const moves = ends.slice(1).map((e, k) => ({ a: ends[k], b: e, time: (effort[e] - effort[ends[k]]) ** 0.85 }));
  const pause = corners.length ? 0.07 * (moves.reduce((s, m) => s + m.time, 0) / moves.length) : 0;
  const total = moves.reduce((s, m) => s + m.time, 0) + pause * corners.length;
  const count = clamp(Math.round(len / 2.2), 12, 700);
  const at = (e, a, b) => {
    let lo = a, hi = b;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (effort[mid] <= e) lo = mid;
      else hi = mid;
    }
    const span = effort[hi] - effort[lo] || 1;
    const f = clamp((e - effort[lo]) / span, 0, 1);
    return [r2(u[lo][0] + (u[hi][0] - u[lo][0]) * f), r2(u[lo][1] + (u[hi][1] - u[lo][1]) * f)];
  };
  const out = [];
  for (let k = 0; k < count; k++) {
    let t = (k / (count - 1)) * total;
    let p = null;
    for (let m = 0; m < moves.length && !p; m++) {
      const mv = moves[m];
      if (t <= mv.time || m === moves.length - 1) {
        const tau = clamp(t / (mv.time || 1), 0, 1);
        const firm = m === 0 || m === moves.length - 1 ? 0.62 : 0.5;
        p = at(effort[mv.a] + (effort[mv.b] - effort[mv.a]) * reach(tau, firm), mv.a, mv.b);
        break;
      }
      t -= mv.time;
      if (t <= pause) {
        p = [r2(u[mv.b][0]), r2(u[mv.b][1])];
        break;
      }
      t -= pause;
    }
    out.push(p ?? u[n - 1]);
  }
  out[0] = points[0];
  out[out.length - 1] = points[points.length - 1];
  return out;
}

/** The slight shake of a hand's line: each point moved a little across the stroke, smoothly (never at its ends, so an
 *  arrow still ends where it points) */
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

/** A loop round a box {x, y, w, h}, as a hand draws one: an oval round something compact, a long loop with round ends
 *  round something long, started near the top, going on a little past where it began and not quite closing, slightly
 *  tilted and uneven. Every corner of the box is inside it, with room to spare. */
export function handOval(b, seed, pad) {
  const r = seeded(`oval:${seed}`);
  const [cx, cy] = [b.x + b.w / 2, b.y + b.h / 2];
  const p = pad ?? 7 + Math.min(5, b.h * 0.1);
  const wide = b.w >= b.h;
  const long = Math.max(b.w, b.h) / Math.max(1, Math.min(b.w, b.h));
  const stadium = long >= 2;
  const tilt = (r() - 0.5) * 2 * Math.min(0.06, (0.35 * p) / Math.max(1, Math.max(b.w, b.h) / 2));
  const drift = (-0.015 + r() * 0.07) * Math.min(1, 50 / Math.max(b.w, b.h, 1));
  const lump = [0.008 + r() * 0.012, r() * TAU, 0.004 + r() * 0.008, r() * TAU];
  const ccw = r() < 0.75; // (most hands go round anticlockwise)
  const lead = r();
  const sweep = TAU + 0.28 + r() * 0.3;
  let [ax, by] = [b.w / 2 + p, b.h / 2 + p * 0.9];
  if (stadium) {
    const [half, across] = wide ? [b.w / 2, b.h / 2] : [b.h / 2, b.w / 2];
    const rad = across + p * 0.9;
    const reachOut = half + rad - Math.sqrt(Math.max(1, rad * rad - across * across)) + 2;
    if (wide) [ax, by] = [Math.max(reachOut, rad), rad];
    else [ax, by] = [rad, Math.max(reachOut, rad)];
  } else {
    [ax, by] = [ax * 1.12, by * 1.12];
  }
  const corners = [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]];
  const trace = (A, B) => {
    const R = stadium ? Math.min(A, B) : 0;
    const L = stadium ? 4 * (A - R) + 4 * (B - R) + TAU * R : 0;
    const at = (u) => {
      if (!stadium) {
        const t = -Math.PI / 2 + u * TAU;
        const [c, sn] = [Math.cos(t), Math.sin(t)];
        const e = 2 / 2.25; // (a little squarer than an ellipse)
        return [A * Math.sign(c) * Math.abs(c) ** e, B * Math.sign(sn) * Math.abs(sn) ** e];
      }
      let d = (((u % 1) + 1) % 1) * L;
      const segs = [
        [A - R, (k) => [k, -B]],
        [(Math.PI / 2) * R, (k) => { const a = -Math.PI / 2 + k / R; return [A - R + R * Math.cos(a), -(B - R) + R * Math.sin(a)]; }],
        [2 * (B - R), (k) => [A, -(B - R) + k]],
        [(Math.PI / 2) * R, (k) => { const a = k / R; return [A - R + R * Math.cos(a), B - R + R * Math.sin(a)]; }],
        [2 * (A - R), (k) => [A - R - k, B]],
        [(Math.PI / 2) * R, (k) => { const a = Math.PI / 2 + k / R; return [-(A - R) + R * Math.cos(a), B - R + R * Math.sin(a)]; }],
        [2 * (B - R), (k) => [-A, B - R - k]],
        [(Math.PI / 2) * R, (k) => { const a = Math.PI + k / R; return [-(A - R) + R * Math.cos(a), -(B - R) + R * Math.sin(a)]; }],
        [A - R, (k) => [-(A - R) + k, -B]],
      ];
      for (const [len, f] of segs) {
        if (d <= len) return f(d);
        d -= len;
      }
      return [0, -B];
    };
    const u0 = stadium ? 0.04 + lead * 0.06 : 0.02 + lead * 0.08;
    const steps = clamp(Math.round((Math.PI * (A + B) * 1.2) / 3), 40, 600);
    const out = [];
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      const u = u0 + (ccw ? -1 : 1) * (sweep / TAU) * f;
      const [x0, y0] = at(u);
      const t = u * TAU;
      const rho = (1 + drift * f) * (1 + lump[0] * Math.sin(2 * t + lump[1]) + lump[2] * Math.sin(3 * t + lump[3]));
      const [x, y] = [x0 * rho, y0 * rho];
      out.push([r2(cx + x * Math.cos(tilt) - y * Math.sin(tilt)), r2(cy + x * Math.sin(tilt) + y * Math.cos(tilt))]);
    }
    return out;
  };
  for (let k = 0; k < 40; k++) {
    const pts = trace(ax, by);
    if (corners.every((c) => windsRound(pts, c) && clearOf(pts, c) >= 3)) return shake(pts, seed, 0.45);
    if (stadium ? wide : true) by *= 1.025;
    if (stadium ? !wide : true) ax *= 1.025;
    if (stadium) {
      if (wide) ax += 1;
      else by += 1;
    }
  }
  return shake(trace(ax, by), seed, 0.45);
}

/** A loop round the outline of a thing (a closed line round it, in px: lib/contour.js), as a hand draws one: a little
 *  outside it all the way round (`pad`), started near its top, going on past where it began and not quite closing,
 *  slightly uneven. Like handOval, but the shape of the thing itself: the pen goes round the real remote, not a
 *  generic oval near it. */
export function handOutline(poly, seed, pad = 7) {
  const r = seeded(`outline:${seed}`);
  if (!Array.isArray(poly) || poly.length < 4) return [];
  // which way round it was traced (screen y is down: a positive area is clockwise on screen)
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const [a, b] = [poly[i], poly[(i + 1) % poly.length]];
    area += a[0] * b[1] - b[0] * a[1];
  }
  const cw = area > 0;
  // outward, by `pad`: each point along its normal (its neighbours' direction, turned)
  const n = poly.length;
  const out = poly.map((p, i) => {
    const a = poly[(i - 1 + n) % n], b = poly[(i + 1) % n];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const L = Math.hypot(dx, dy) || 1;
    const [nx, ny] = cw ? [-dy / L, dx / L] : [dy / L, -dx / L];
    return [p[0] + nx * pad, p[1] + ny * pad];
  });
  // evenly spaced, about 3 px apart, starting at its top (a little either side), going anticlockwise mostly
  let perim = 0;
  const cum = [0];
  for (let i = 1; i <= n; i++) cum.push((perim += dist(out[i - 1], out[i % n])));
  const at = (d) => {
    d = ((d % perim) + perim) % perim;
    let i = 1;
    while (i < cum.length - 1 && cum[i] < d) i++;
    const k = (d - cum[i - 1]) / Math.max(1e-9, cum[i] - cum[i - 1]);
    const [a, b] = [out[i - 1], out[i % n]];
    return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
  };
  let top = 0;
  out.forEach((p, i) => p[1] < out[top][1] && (top = i));
  const ccw = r() < 0.75;
  // (going "anticlockwise on screen" means against the way it was traced when that was clockwise)
  const sign = (ccw ? -1 : 1) * (cw ? 1 : -1);
  const start = cum[top] + (r() - 0.5) * perim * 0.06;
  const sweep = perim * (1.08 + r() * 0.07);
  const steps = clamp(Math.round(sweep / 3), 30, 900);
  const cx = out.reduce((s, p) => s + p[0], 0) / n, cy = out.reduce((s, p) => s + p[1], 0) / n;
  const drift = 0.02 + r() * 0.03; // (it ends a little wider than it began: not quite closing)
  const lump = [0.01 + r() * 0.01, r() * TAU];
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const [x, y] = at(start + sign * sweep * f);
    const rho = 1 + drift * f + lump[0] * Math.sin(TAU * 2 * f + lump[1]);
    pts.push([r2(cx + (x - cx) * rho), r2(cy + (y - cy) * rho)]);
  }
  return shake(pts, seed, 0.45);
}

function windsRound(pts, c) {
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    let d = Math.atan2(pts[i][1] - c[1], pts[i][0] - c[0]) - Math.atan2(pts[i - 1][1] - c[1], pts[i - 1][0] - c[0]);
    while (d > Math.PI) d -= TAU;
    while (d < -Math.PI) d += TAU;
    total += d;
  }
  return Math.abs(total) >= TAU * 0.98;
}
const clearOf = (pts, c) => pts.reduce((m, q) => Math.min(m, dist(q, c)), Infinity);

/** A line under something from x1 to x2 at y, as a hand draws one: started a little before, a slight sag and drift, a
 *  little flick at its end; never more than `room` from y either way */
export function handLine(x1, x2, y, seed, room = 4) {
  const r = seeded(`line:${seed}`);
  const [a, b] = [x1 - 1 - r() * 3, x2 + 1 + r() * 4];
  const len = b - a;
  const sag = (r() - 0.5) * Math.min(3, len * 0.02);
  const rise = (r() - 0.6) * Math.min(3, len * 0.012);
  const peak = 0.35 + r() * 0.3;
  const flick = (r() < 0.6 ? -1 : 1) * (0.8 + r() * 1.6);
  const count = clamp(Math.round(len / 4), 8, 300);
  const pts = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const bow = sag * Math.sin(Math.PI * (t < peak ? (0.5 * t) / peak : 0.5 + (0.5 * (t - peak)) / (1 - peak)));
    const tail = t > 0.93 ? flick * ((t - 0.93) / 0.07) ** 2 : 0;
    pts.push([r2(a + len * t), r2(clamp(y + bow + rise * t + tail, y - room, y + room))]);
  }
  return shake(pts, seed, 0.35);
}

/** A box round something in one stroke: from near the top left, round, and on past where it began; each side a
 *  little bowed, its corners a touch round */
export function handBox(b, seed, padding = 8) {
  const r = seeded(`box:${seed}`);
  const p = padding;
  const j = (n) => (r() - 0.5) * 2 * n;
  const c = [[b.x - p + j(1.5), b.y - p + j(1.5)], [b.x + b.w + p + j(1.5), b.y - p + j(1.5)], [b.x + b.w + p + j(1.5), b.y + b.h + p + j(1.5)], [b.x - p + j(1.5), b.y + b.h + p + j(1.5)]];
  const path = [];
  const side = (u, v) => {
    const d = dist(u, v);
    const count = Math.max(4, Math.round(d / 4));
    const bow = j(Math.min(1.6, d * 0.012));
    for (let i = 1; i <= count; i++) {
      const t = i / count;
      const s = Math.sin(Math.PI * t) * bow;
      const [nx, ny] = [-(v[1] - u[1]) / (d || 1), (v[0] - u[0]) / (d || 1)];
      path.push([r2(u[0] + (v[0] - u[0]) * t + nx * s), r2(u[1] + (v[1] - u[1]) * t + ny * s)]);
    }
  };
  path.push([c[0][0] + 2, c[0][1] + 3]);
  side(path[0], c[1]);
  side(c[1], c[2]);
  side(c[2], c[3]);
  side(c[3], c[0]);
  side(c[0], [c[0][0] + 10 + r() * 8, c[0][1] + j(1.2)]);
  return shake(roundCorners(path, 3), seed, 0.35);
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
export function handArrowBody(tail, tip, seed, bowBy = 1) {
  const r = seeded(`arrow:${seed}`);
  const d = dist(tail, tip);
  const [nx, ny] = [-(tip[1] - tail[1]) / (d || 1), (tip[0] - tail[0]) / (d || 1)];
  const bow = (r() < 0.5 ? -1 : 1) * d * (0.08 + r() * 0.08) * bowBy;
  const at = 0.45 + r() * 0.15;
  const ctrl = [tail[0] + (tip[0] - tail[0]) * at + nx * bow, tail[1] + (tip[1] - tail[1]) * at + ny * bow];
  const count = clamp(Math.round(d / 3), 12, 160);
  const pts = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count, u = 1 - t;
    pts.push([r2(u * u * tail[0] + 2 * u * t * ctrl[0] + t * t * tip[0]), r2(u * u * tail[1] + 2 * u * t * ctrl[1] + t * t * tip[1])]);
  }
  return shake(pts, seed, 0.6);
}

/** A stroke through some points, smoothly (a Catmull-Rom curve), with a hand's shake */
export function handCurve(points, seed) {
  if (points.length < 2) return points.slice();
  if (points.length === 2) return handArrowBody(points[0], points[1], seed, 0.5);
  const out = [];
  const P = [points[0], ...points, points[points.length - 1]];
  for (let i = 1; i < P.length - 2; i++) {
    const [p0, p1, p2, p3] = [P[i - 1], P[i], P[i + 1], P[i + 2]];
    const n = clamp(Math.round(dist(p1, p2) / 3), 4, 80);
    for (let k = i === 1 ? 0 : 1; k <= n; k++) {
      const t = k / n, t2 = t * t, t3 = t2 * t;
      const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([r2(f(p0[0], p1[0], p2[0], p3[0])), r2(f(p0[1], p1[1], p2[1], p3[1]))]);
    }
  }
  return shake(out, seed, 0.5);
}

/** An arc round (0, 0), radius R, from angle a0 to a1 (radians, clockwise on the screen), a little uneven */
export function handArc(R, a0, a1, seed) {
  const r = seeded(`arc:${seed}`);
  const wob = [0.02 + r() * 0.02, r() * TAU];
  const n = clamp(Math.round((Math.abs(a1 - a0) * R) / 3), 12, 200);
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    const rr = R * (1 + wob[0] * Math.sin(2 * a + wob[1]));
    pts.push([r2(Math.cos(a) * rr), r2(Math.sin(a) * rr)]);
  }
  return shake(pts, seed, 0.5);
}

/** An arrow's head at `tip`, pointing along `angle` (radians, the way the line goes into it), drawn in one stroke as a
 *  hand does: one barb, into the tip, out along the other, the two never quite the same */
export function handHead(tip, angle, seed, size = 14) {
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

/** A tick (✓) beside a point, two quick strokes' worth in one */
export function handTick(c, size, seed) {
  const r = seeded(`tick:${seed}`);
  const s = size;
  const a = [c[0] - s * 0.5, c[1] - s * 0.05 + r() * 2];
  const m = [c[0] - s * 0.12, c[1] + s * 0.38];
  const b = [c[0] + s * 0.6, c[1] - s * 0.55 + r() * 3];
  return shake([...handArrowBody(a, m, `${seed}:1`, 0.2), ...handArrowBody(m, b, `${seed}:2`, 0.3).slice(1)], seed, 0.3);
}

/** A cross (✗) on a point: two strokes */
export function handCross(c, size, seed) {
  const s = size / 2;
  return [handArrowBody([c[0] - s, c[1] - s], [c[0] + s, c[1] + s], `${seed}:a`, 0.25), handArrowBody([c[0] + s, c[1] - s * 0.9], [c[0] - s * 0.9, c[1] + s], `${seed}:b`, 0.25)];
}
