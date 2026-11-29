// 3 × 3 matrices as flat arrays of 9 numbers, row-major: [a b c; d e f; g h i]. A homography maps (x, y) to
// ((a x + b y + c) / w, (d x + e y + f) / w) with w = g x + h y + i.

export const I3 = () => [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** A · B */
export function mul(A, B) {
  const r = new Array(9);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      r[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
    }
  }
  return r;
}

/** A⁻¹, or null when A is singular */
export function inv(A) {
  const [a, b, c, d, e, f, g, h, i] = A;
  const A0 = e * i - f * h, B0 = -(d * i - f * g), C0 = d * h - e * g;
  const det = a * A0 + b * B0 + c * C0;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const k = 1 / det;
  return [
    A0 * k, -(b * i - c * h) * k, (b * f - c * e) * k,
    B0 * k, (a * i - c * g) * k, -(a * f - c * d) * k,
    C0 * k, -(a * h - b * g) * k, (a * e - b * d) * k,
  ];
}

/** H scaled so its last entry is 1 (when it can be) */
export function normalize(H) {
  const s = H[8];
  if (!Number.isFinite(s) || Math.abs(s) < 1e-12) return H.slice();
  return H.map((v) => v / s);
}

/** H applied to a point; null when the point goes to infinity */
export function apply(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  if (!Number.isFinite(w) || Math.abs(w) < 1e-9) return null;
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

/** H's Jacobian at (x, y): how a tiny step there is moved, [j00, j01, j10, j11] (row-major: dx' = j00 dx + j01 dy,
 *  dy' = j10 dx + j11 dy); null when the point goes to infinity. It's how the surface round a point turns, tilts and
 *  grows, which the marks drawn on it follow (lib/surface.js). */
export function jacobian(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  if (!Number.isFinite(w) || Math.abs(w) < 1e-9) return null;
  const px = (H[0] * x + H[1] * y + H[2]) / w;
  const py = (H[3] * x + H[4] * y + H[5]) / w;
  return [(H[0] - px * H[6]) / w, (H[1] - px * H[7]) / w, (H[3] - py * H[6]) / w, (H[4] - py * H[7]) / w];
}

/** How much H scales area near (x, y), as a linear factor (√|det J|) */
export function localScale(H, x, y) {
  const J = jacobian(H, x, y);
  if (!J) return 1;
  return Math.sqrt(Math.abs(J[0] * J[3] - J[1] * J[2]));
}

/** Whether a frame-to-frame homography is a plausible camera move for an image w × h: finite, not folding the
 *  image over, not shrinking or growing it by more than `maxScale` in one step, and not moving its centre by more
 *  than `maxShift` of its size */
export function plausible(H, w, h, maxScale = 1.25, maxShift = 0.25) {
  if (!H || !H.every(Number.isFinite)) return false;
  const corners = [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => apply(H, x, y));
  if (corners.some((p) => !p)) return false;
  // still convex and the same way round (not mirrored)
  for (let k = 0; k < 4; k++) {
    const [a, b, c] = [corners[k], corners[(k + 1) % 4], corners[(k + 2) % 4]];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (!(cross > 0)) return false;
  }
  const s = localScale(H, w / 2, h / 2);
  if (!(s < maxScale && s > 1 / maxScale)) return false;
  const c = apply(H, w / 2, h / 2);
  if (!c) return false;
  return Math.abs(c[0] - w / 2) < w * maxShift && Math.abs(c[1] - h / 2) < h * maxShift;
}
