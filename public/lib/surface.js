// Ink on the thing, not on the glass. A mark is drawn in the screen's frame as it was when the mark was made; from then
// on, how the surface round it has turned, tilted and grown on the screen is the tracker's homography's Jacobian there
// (tracker.surface). That 2 × 2 is put on the mark's drawing, so an arrow turns as the phone rolls, and a loop round a
// port on the side of a laptop flattens into an ellipse as the phone tips: it looks drawn on the thing.
//
// How much it grows is left out (marks are refitted to the target's size and kept readable, near or far: marks.js),
// and how much it squashes is tamed (a mark seen nearly edge on would be a sliver): only its turn is followed in full.
//
// 2 × 2 matrices here are [a, b, c, d], row-major: x' = a x + b y, y' = c x + d y.

export const IDENTITY = Object.freeze([1, 0, 0, 1]);

/** A 2 × 2 as R(phi) · diag(s1, s2) · R(theta), with s1 ≥ |s2| (s2 < 0 when it mirrors) */
export function svd2([a, b, c, d]) {
  const E = (a + d) / 2, F = (a - d) / 2, G = (c + b) / 2, H = (c - b) / 2;
  const Q = Math.hypot(E, H), R = Math.hypot(F, G);
  const a1 = Math.atan2(G, F), a2 = Math.atan2(H, E);
  return { phi: (a2 + a1) / 2, s1: Q + R, s2: Q - R, theta: (a2 - a1) / 2 };
}

/** R(phi) · diag(s1, s2) · R(theta) */
export function compose2(phi, s1, s2, theta) {
  const cp = Math.cos(phi), sp = Math.sin(phi), ct = Math.cos(theta), st = Math.sin(theta);
  return [cp * s1 * ct - sp * s2 * st, -cp * s1 * st - sp * s2 * ct, sp * s1 * ct + cp * s2 * st, -sp * s1 * st + cp * s2 * ct];
}

/** The matrix to draw a mark with, from the surface's Jacobian since the mark was made: its turn in full, its squash
 *  softened (`tilt`: 1 is all of it, 0 none) and limited (`maxAniso`: the most one way may be longer than the other),
 *  its growth left out (determinant 1). Identity when there's nothing to go on. */
export function surfaceMatrix(J, { tilt = 0.8, maxAniso = 2 } = {}) {
  if (!J || !J.every(Number.isFinite)) return IDENTITY;
  const det = J[0] * J[3] - J[1] * J[2];
  if (!(det > 1e-6)) return IDENTITY; // (folded over or flattened: not a view of a surface)
  const n = Math.sqrt(det);
  const { phi, s1, s2, theta } = svd2(J.map((v) => v / n));
  if (!(s2 > 0)) return IDENTITY;
  const r = Math.min(maxAniso, Math.pow(s1 / s2, tilt));
  const k = Math.sqrt(r);
  return compose2(phi, k, 1 / k, theta);
}

/** A matrix scaled by k */
export const scaled = (M, k) => (k === 1 ? M : [M[0] * k, M[1] * k, M[2] * k, M[3] * k]);

/** A point (or offset) through a matrix */
export const xf = (M, x, y) => [M[0] * x + M[1] * y, M[2] * x + M[3] * y];

/** The screen box round a box {x0, y0, x1, y1} once it's through a matrix (its four corners) */
export function xfBox(M, e) {
  const pts = [xf(M, e.x0, e.y0), xf(M, e.x1, e.y0), xf(M, e.x0, e.y1), xf(M, e.x1, e.y1)];
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** How far a matrix turns things (radians): the turn of its nearest rotation */
export function turnOf(M) {
  const { phi, theta } = svd2(M);
  return phi + theta;
}

/** Step `cur` towards `target` by k (0 to 1), entry by entry (they're close frame to frame); null when it's there */
export function ease(cur, target, k, eps = 0.002) {
  let far = false;
  for (let i = 0; i < 4; i++) if (Math.abs(target[i] - cur[i]) > eps) far = true;
  if (!far) return null;
  return cur.map((v, i) => v + (target[i] - v) * k);
}

/** A matrix as SVG's transform attribute, with its origin at (x, y) (SVG's matrix() is column-major) */
export const svgMatrix = (M, x, y) =>
  `matrix(${M[0].toFixed(4)} ${M[2].toFixed(4)} ${M[1].toFixed(4)} ${M[3].toFixed(4)} ${x.toFixed(1)} ${y.toFixed(1)})`;

/** Whether a matrix is (close enough to) the identity */
export const isIdentity = (M, eps = 1e-3) => Math.abs(M[0] - 1) < eps && Math.abs(M[1]) < eps && Math.abs(M[2]) < eps && Math.abs(M[3] - 1) < eps;

/** A matrix's inverse (the identity if it hasn't one) */
export function inv2([a, b, c, d]) {
  const det = a * d - b * c;
  if (!(Math.abs(det) > 1e-9)) return IDENTITY;
  return [d / det, -b / det, -c / det, a / det];
}
