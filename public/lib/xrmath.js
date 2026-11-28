// 4 × 4 matrices as WebXR gives them: 16 numbers, column-major. Enough for AR mode (xr.js): turning a point the model
// pointed at in a camera frame into a ray in the world (from where the camera was then), and a pinned point in the
// world into a place on the screen (from where the camera is now).

/** m · [x, y, z, w] */
export function mulVec(m, [x, y, z, w]) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12] * w,
    m[1] * x + m[5] * y + m[9] * z + m[13] * w,
    m[2] * x + m[6] * y + m[10] * z + m[14] * w,
    m[3] * x + m[7] * y + m[11] * z + m[15] * w,
  ];
}

/** a · b */
export function mul(a, b) {
  const r = new Array(16);
  for (let c = 0; c < 4; c++) for (let row = 0; row < 4; row++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + row] * b[c * 4 + k];
    r[c * 4 + row] = s;
  }
  return r;
}

/** m⁻¹, or null */
export function invert(m) {
  const inv = new Array(16);
  inv[0] = m[5] * m[10] * m[15] - m[5] * m[11] * m[14] - m[9] * m[6] * m[15] + m[9] * m[7] * m[14] + m[13] * m[6] * m[11] - m[13] * m[7] * m[10];
  inv[4] = -m[4] * m[10] * m[15] + m[4] * m[11] * m[14] + m[8] * m[6] * m[15] - m[8] * m[7] * m[14] - m[12] * m[6] * m[11] + m[12] * m[7] * m[10];
  inv[8] = m[4] * m[9] * m[15] - m[4] * m[11] * m[13] - m[8] * m[5] * m[15] + m[8] * m[7] * m[13] + m[12] * m[5] * m[11] - m[12] * m[7] * m[9];
  inv[12] = -m[4] * m[9] * m[14] + m[4] * m[10] * m[13] + m[8] * m[5] * m[14] - m[8] * m[6] * m[13] - m[12] * m[5] * m[10] + m[12] * m[6] * m[9];
  inv[1] = -m[1] * m[10] * m[15] + m[1] * m[11] * m[14] + m[9] * m[2] * m[15] - m[9] * m[3] * m[14] - m[13] * m[2] * m[11] + m[13] * m[3] * m[10];
  inv[5] = m[0] * m[10] * m[15] - m[0] * m[11] * m[14] - m[8] * m[2] * m[15] + m[8] * m[3] * m[14] + m[12] * m[2] * m[11] - m[12] * m[3] * m[10];
  inv[9] = -m[0] * m[9] * m[15] + m[0] * m[11] * m[13] + m[8] * m[1] * m[15] - m[8] * m[3] * m[13] - m[12] * m[1] * m[11] + m[12] * m[3] * m[9];
  inv[13] = m[0] * m[9] * m[14] - m[0] * m[10] * m[13] - m[8] * m[1] * m[14] + m[8] * m[2] * m[13] + m[12] * m[1] * m[10] - m[12] * m[2] * m[9];
  inv[2] = m[1] * m[6] * m[15] - m[1] * m[7] * m[14] - m[5] * m[2] * m[15] + m[5] * m[3] * m[14] + m[13] * m[2] * m[7] - m[13] * m[3] * m[6];
  inv[6] = -m[0] * m[6] * m[15] + m[0] * m[7] * m[14] + m[4] * m[2] * m[15] - m[4] * m[3] * m[14] - m[12] * m[2] * m[7] + m[12] * m[3] * m[6];
  inv[10] = m[0] * m[5] * m[15] - m[0] * m[7] * m[13] - m[4] * m[1] * m[15] + m[4] * m[3] * m[13] + m[12] * m[1] * m[7] - m[12] * m[3] * m[5];
  inv[14] = -m[0] * m[5] * m[14] + m[0] * m[6] * m[13] + m[4] * m[1] * m[14] - m[4] * m[2] * m[13] - m[12] * m[1] * m[6] + m[12] * m[2] * m[5];
  inv[3] = -m[1] * m[6] * m[11] + m[1] * m[7] * m[10] + m[5] * m[2] * m[11] - m[5] * m[3] * m[10] - m[9] * m[2] * m[7] + m[9] * m[3] * m[6];
  inv[7] = m[0] * m[6] * m[11] - m[0] * m[7] * m[10] - m[4] * m[2] * m[11] + m[4] * m[3] * m[10] + m[8] * m[2] * m[7] - m[8] * m[3] * m[6];
  inv[11] = -m[0] * m[5] * m[11] + m[0] * m[7] * m[9] + m[4] * m[1] * m[11] - m[4] * m[3] * m[9] - m[8] * m[1] * m[7] + m[8] * m[3] * m[5];
  inv[15] = m[0] * m[5] * m[10] - m[0] * m[6] * m[9] - m[4] * m[1] * m[10] + m[4] * m[2] * m[9] + m[8] * m[1] * m[6] - m[8] * m[2] * m[5];
  const det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  return inv.map((v) => v / det);
}

const norm3 = ([x, y, z]) => {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
};

/** The ray in the world through a point (u, v) of a view's image (0–1, origin top-left), for a view with this
 *  projection matrix and camera-to-world transform: { origin, direction } */
export function rayThrough(u, v, projection, cameraToWorld) {
  const pinv = invert(projection);
  if (!pinv) return null;
  const x = 2 * u - 1, y = 1 - 2 * v;
  const toCam = (z) => {
    const p = mulVec(pinv, [x, y, z, 1]);
    return [p[0] / p[3], p[1] / p[3], p[2] / p[3]];
  };
  const near = toCam(-1), far = toCam(1);
  const wn = mulVec(cameraToWorld, [...near, 1]);
  const wf = mulVec(cameraToWorld, [...far, 1]);
  const origin = mulVec(cameraToWorld, [0, 0, 0, 1]).slice(0, 3);
  return { origin, direction: norm3([wf[0] - wn[0], wf[1] - wn[1], wf[2] - wn[2]]) };
}

/** Where a point in the world is on a screen W × H, seen with this projection and world-to-camera (view) matrix:
 *  { x, y, inFront } */
export function projectPoint(p, projection, view, W, H) {
  const c = mulVec(view, [p[0], p[1], p[2], 1]);
  const clip = mulVec(projection, c);
  if (!(clip[3] > 1e-6)) return { x: NaN, y: NaN, inFront: false };
  return { x: ((clip[0] / clip[3] + 1) / 2) * W, y: ((1 - clip[1] / clip[3]) / 2) * H, inFront: true };
}

/** A point a distance along a ray */
export const along = (ray, d) => ray.origin.map((o, i) => o + ray.direction[i] * d);

/** A perspective projection (for tests and the fake XR device): vertical field of view in radians */
export function perspective(fovy, aspect, near = 0.05, far = 100) {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
}

/** A camera-to-world transform: at `pos`, turned `yaw` about y then `pitch` about x (radians) */
export function poseMatrix(pos, yaw = 0, pitch = 0) {
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  // R = Ry(yaw) · Rx(pitch), column-major
  return [cy, 0, -sy, 0, sy * sp, cp, cy * sp, 0, sy * cp, -sp, cy * cp, 0, pos[0], pos[1], pos[2], 1];
}
