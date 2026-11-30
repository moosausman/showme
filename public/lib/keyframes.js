// Remembered views of the scene, so a mark can be found again (tracker.js): each one a frame's ORB features (corners,
// and a 256-bit descriptor of the picture round each), and where the tracker's chain was then. When tracking breaks
// (a whip of the phone, the lens covered) or a mark comes back into view after a while, the frame now is matched
// against them: descriptors paired by Hamming distance (matchDescriptors), a homography fitted to the pairs (by
// RANSAC, in tracker.js), and the marks put back where that says they are. Pure, so it's tested on its own.
import { apply, localScale } from "./homography.js";

/** Bits set in a 32-bit integer */
export function popcount(v) {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** Each of `a`'s descriptors (n of them, 32 bytes each, in a Uint8Array whose buffer starts at a multiple of 4) paired
 *  with its nearest of `b`'s (m) by Hamming distance, kept when it's near enough (`maxDist` bits of 256) and clearly
 *  nearer than the next nearest (`ratio`: Lowe's test) → [[i (a's), j (b's), distance]…] */
export function matchDescriptors(a, n, b, m, { maxDist = 64, ratio = 0.8 } = {}) {
  const A = new Int32Array(a.buffer, a.byteOffset, n * 8);
  const B = new Int32Array(b.buffer, b.byteOffset, m * 8);
  const out = [];
  for (let i = 0; i < n; i++) {
    const o = i * 8;
    const a0 = A[o], a1 = A[o + 1], a2 = A[o + 2], a3 = A[o + 3], a4 = A[o + 4], a5 = A[o + 5], a6 = A[o + 6], a7 = A[o + 7];
    let best = 257, second = 257, bj = -1;
    for (let j = 0; j < m; j++) {
      const q = j * 8;
      const d = popcount(a0 ^ B[q]) + popcount(a1 ^ B[q + 1]) + popcount(a2 ^ B[q + 2]) + popcount(a3 ^ B[q + 3]) +
        popcount(a4 ^ B[q + 4]) + popcount(a5 ^ B[q + 5]) + popcount(a6 ^ B[q + 6]) + popcount(a7 ^ B[q + 7]);
      if (d < best) {
        second = best;
        best = d;
        bj = j;
      } else if (d < second) second = d;
    }
    if (bj >= 0 && best <= maxDist && best < ratio * second) out.push([i, bj, best]);
  }
  return out;
}

/** Whether a remembered view already covers the frame now: where the frame's middle lands in it (`toKf`: the frame now
 *  → the keyframe's, both w × h), well inside it, and things there about the same size */
export function covers(toKf, w, h) {
  const c = apply(toKf, w / 2, h / 2);
  if (!c) return false;
  const s = localScale(toKf, w / 2, h / 2);
  return c[0] > w * 0.3 && c[0] < w * 0.7 && c[1] > h * 0.3 && c[1] < h * 0.7 && s > 0.8 && s < 1.25;
}

/** Whether a homography from a remembered view to the frame now could be the camera having moved: finite, not folding
 *  the picture over, things no more than 3× bigger or smaller, not stretched much more one way than the other */
export function believable(H, w, h) {
  if (!H || !H.every(Number.isFinite)) return false;
  const P = [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => apply(H, x, y));
  if (P.some((p) => !p)) return false;
  for (let k = 0; k < 4; k++) {
    const [a, b, c] = [P[k], P[(k + 1) % 4], P[(k + 2) % 4]];
    if (!((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) > 0)) return false;
  }
  const s = localScale(H, w / 2, h / 2);
  if (!(s > 1 / 3 && s < 3)) return false;
  // (the frame's two sides, as they land: much longer one way than the other is a bad fit, not a camera)
  const side = (p, q) => Math.hypot(q[0] - p[0], q[1] - p[1]);
  const r = (side(P[0], P[1]) + side(P[3], P[2])) / (side(P[0], P[3]) + side(P[1], P[2])) / (w / h);
  return r > 0.4 && r < 2.5;
}

/** Corners spread over the picture: the strongest first, at most `perCell` in each `cell`-px square, `max` in all
 *  (corners: [{x, y, score}…], sorted strongest first) → the ones kept */
export function spread(corners, w, h, { cell = 40, perCell = 4, max = 300 } = {}) {
  const cols = Math.ceil(w / cell), rows = Math.ceil(h / cell);
  const occ = new Uint8Array(cols * rows);
  const out = [];
  for (const p of corners) {
    if (out.length >= max) break;
    const i = Math.min(rows - 1, (p.y / cell) | 0) * cols + Math.min(cols - 1, (p.x / cell) | 0);
    if (occ[i] >= perCell) continue;
    occ[i]++;
    out.push(p);
  }
  return out;
}
