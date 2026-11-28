import assert from "node:assert/strict";
import { test } from "node:test";
import { along, invert, mul, perspective, poseMatrix, projectPoint, rayThrough } from "../../public/lib/xrmath.js";

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

test("inverse and product", () => {
  const m = poseMatrix([0.3, -0.2, 1.5], 0.4, -0.25);
  mul(m, invert(m)).forEach((v, i) => near(v, I[i], 1e-9));
  assert.equal(invert(new Array(16).fill(0)), null);
});

test("a point projected, and the ray back through that pixel, passes through the point", () => {
  const proj = perspective(1.0, 390 / 844);
  for (const [pos, yaw, pitch] of [[[0, 0, 0], 0, 0], [[0.4, 1.2, 0.3], 0.5, -0.3], [[-1, 0.2, 2], -0.8, 0.1]]) {
    const camToWorld = poseMatrix(pos, yaw, pitch);
    const view = invert(camToWorld);
    // a point 1.3 m in front of the camera, a little off centre
    const p = along(rayThrough(0.37, 0.62, proj, camToWorld), 1.3);
    const s = projectPoint(p, proj, view, 390, 844);
    assert.ok(s.inFront);
    near(s.x, 0.37 * 390, 1e-6);
    near(s.y, 0.62 * 844, 1e-6);
    // and the ray through that pixel goes through p
    const r = rayThrough(s.x / 390, s.y / 844, proj, camToWorld);
    const d = Math.hypot(...p.map((v, i) => v - r.origin[i]));
    along(r, d).forEach((v, i) => near(v, p[i], 1e-6));
  }
});

test("the centre of the image looks straight ahead (−z), and a point behind the camera isn't on screen", () => {
  const proj = perspective(1.0, 1);
  const r = rayThrough(0.5, 0.5, proj, I);
  r.direction.forEach((v, i) => near(v, [0, 0, -1][i]));
  assert.equal(projectPoint([0, 0, 1], proj, I, 100, 100).inFront, false);
  // up in the world is up on the screen
  const up = projectPoint([0, 0.1, -1], proj, I, 100, 100);
  assert.ok(up.y < 50);
});
