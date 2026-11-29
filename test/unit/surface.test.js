// Ink on the surface (lib/surface.js) and the homography's Jacobian it comes from (lib/homography.js)
import assert from "node:assert/strict";
import { test } from "node:test";
import { apply, jacobian, localScale, mul } from "../../public/lib/homography.js";
import { compose2, ease, IDENTITY, isIdentity, scaled, surfaceMatrix, svd2, svgMatrix, turnOf, xf, xfBox } from "../../public/lib/surface.js";

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);
const closeM = (A, B, eps = 1e-6) => A.forEach((v, i) => close(v, B[i], eps));
const rot = (a) => [Math.cos(a), -Math.sin(a), Math.sin(a), Math.cos(a)];
const mul2 = (A, B) => [A[0] * B[0] + A[1] * B[2], A[0] * B[1] + A[1] * B[3], A[2] * B[0] + A[3] * B[2], A[2] * B[1] + A[3] * B[3]];
const det = (A) => A[0] * A[3] - A[1] * A[2];

test("a 2 × 2 splits into turn · stretch · turn and goes back together exactly", () => {
  let seed = 3;
  const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < 200; i++) {
    const A = [r() * 3, r() * 3, r() * 3, r() * 3];
    const { phi, s1, s2, theta } = svd2(A);
    assert.ok(s1 >= Math.abs(s2) - 1e-9, "s1 is the larger");
    closeM(compose2(phi, s1, s2, theta), A, 1e-9);
    close(s1 * s2, det(A), 1e-9);
  }
});

test("the Jacobian of a homography is its local linear part (checked against small steps)", () => {
  const H = [1.1, 0.08, 12, -0.05, 0.95, -7, 0.0004, -0.0003, 1];
  for (const [x, y] of [[0, 0], [120, 80], [300, 410]]) {
    const J = jacobian(H, x, y);
    const p = apply(H, x, y), px = apply(H, x + 1e-3, y), py = apply(H, x, y + 1e-3);
    close(J[0], (px[0] - p[0]) / 1e-3, 1e-4);
    close(J[2], (px[1] - p[1]) / 1e-3, 1e-4);
    close(J[1], (py[0] - p[0]) / 1e-3, 1e-4);
    close(J[3], (py[1] - p[1]) / 1e-3, 1e-4);
    close(localScale(H, x, y), Math.sqrt(Math.abs(det(J))), 1e-9);
  }
  assert.equal(jacobian([1, 0, 0, 0, 1, 0, 1, 0, 0], 0, 0), null, "a point sent to infinity has none");
});

test("a phone rolling 25°: the mark turns 25° with it, at the same size", () => {
  const a = (25 * Math.PI) / 180;
  const M = surfaceMatrix(rot(a));
  closeM(M, rot(a), 1e-9);
  close(turnOf(M), a, 1e-9);
});

test("coming closer or going away isn't followed (marks are refitted to stay readable): only the turn", () => {
  const M = surfaceMatrix(scaled(rot(0.3), 2.5));
  closeM(M, rot(0.3), 1e-9);
  close(det(M), 1, 1e-9);
});

test("a surface tipped away: the mark flattens with it, softened, and never past the limit", () => {
  // seen at an angle: squashed to 0.6 of its height (and turned a little)
  const J = mul2(rot(0.2), [1, 0, 0, 0.6]);
  const M = surfaceMatrix(J, { tilt: 1, maxAniso: 10 });
  const s = svd2(M);
  close(s.s1 / s.s2, 1 / 0.6, 1e-9);
  close(det(M), 1, 1e-9);
  // softened: some of the squash, not all
  const soft = svd2(surfaceMatrix(J, { tilt: 0.5, maxAniso: 10 }));
  close(soft.s1 / soft.s2, Math.sqrt(1 / 0.6), 1e-9);
  // nearly edge on: held at the limit instead of becoming a sliver
  const edge = svd2(surfaceMatrix([1, 0, 0, 0.05], { tilt: 1, maxAniso: 1.9 }));
  close(edge.s1 / edge.s2, 1.9, 1e-9);
  // and it's squashed along the surface's own direction (up-down here), not some other way
  const Mv = surfaceMatrix([1, 0, 0, 0.5], { tilt: 1, maxAniso: 10 });
  assert.ok(Math.abs(xf(Mv, 0, 1)[1]) < Math.abs(xf(Mv, 1, 0)[0]), "shorter up-down than across");
});

test("nothing to go on, a mirror or a fold: drawn flat (the identity)", () => {
  for (const J of [null, [NaN, 0, 0, 1], [1, 0, 0, -1], [0, 0, 0, 0], [1, 2, 2, 4]]) assert.deepEqual(surfaceMatrix(J), IDENTITY);
});

test("a chained camera move: the turn read off C_now · C_birth⁻¹ is the roll between them", () => {
  // two frames' camera: rolled 0.1 rad then 0.35 rad (and moved), each a homography of the image
  const cam = (th, dx, s) => [s * Math.cos(th), -s * Math.sin(th), dx, s * Math.sin(th), s * Math.cos(th), 3, 0, 0, 1];
  const Cb = cam(0.1, 4, 1), Cn = cam(0.35, -20, 1.2);
  const inv = (H) => {
    const [a, b, c, d, e, f] = H;
    const k = 1 / (a * e - b * d);
    return [e * k, -b * k, (b * f - c * e) * k, -d * k, a * k, -(a * f - c * d) * k, 0, 0, 1];
  };
  const J = jacobian(mul(Cn, inv(Cb)), 100, 200);
  close(turnOf(surfaceMatrix(J)), 0.25, 1e-9);
});

test("boxes, easing, SVG's order", () => {
  const b = xfBox(rot(Math.PI / 2), { x0: -10, y0: -2, x1: 10, y1: 2 });
  close(b.x0, -2); close(b.x1, 2); close(b.y0, -10); close(b.y1, 10);
  assert.equal(ease([1, 0, 0, 1], [1, 0.0005, 0, 1], 0.5), null, "already there");
  closeM(ease([1, 0, 0, 1], [0, -1, 1, 0], 0.5), [0.5, -0.5, 0.5, 0.5]);
  // SVG's matrix(a b c d e f) is x' = a x + c y + e: the row-major [a, b, c, d] goes in as a, c, b, d
  assert.equal(svgMatrix([1, 2, 3, 4], 5, 6), "matrix(1.0000 3.0000 2.0000 4.0000 5.0 6.0)");
  assert.ok(isIdentity(IDENTITY) && !isIdentity(rot(0.01)));
});
