import assert from "node:assert/strict";
import { test } from "node:test";
import { coverMap, screenSize, toImage, toScreen, visibleRect } from "../../public/lib/cover.js";
import { apply, I3, inv, localScale, mul, normalize, plausible } from "../../public/lib/homography.js";

const near = (a, b, eps = 1e-6, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ""} ${a} ≉ ${b}`);

test("cover mapping: a landscape camera on a portrait phone crops the sides", () => {
  // 1280 × 720 video on a 390 × 844 screen: scaled to fill the height, the sides cut off
  const m = coverMap(390, 844, 1280, 720);
  near(m.scale, 844 / 720);
  const shownW = 1280 * m.scale;
  near(m.offX, (390 - shownW) / 2);
  near(m.offY, 0);
  // the centre of the image is the centre of the screen
  const [cx, cy] = toScreen(m, 0.5, 0.5);
  near(cx, 195);
  near(cy, 422);
  // the image's left edge is off screen; its top edge is the screen's top
  assert.ok(toScreen(m, 0, 0)[0] < 0);
  near(toScreen(m, 0, 0)[1], 0);
  near(toScreen(m, 0, 1)[1], 844);
  // what's visible is a vertical band in the middle
  const [u0, v0, u1, v1] = visibleRect(m);
  near(v0, 0);
  near(v1, 1);
  near(u0, 0.5 - 390 / shownW / 2, 1e-9);
  near(u1, 0.5 + 390 / shownW / 2, 1e-9);
});

test("cover mapping: a landscape camera on a landscape screen of another shape crops top and bottom", () => {
  const m = coverMap(1000, 400, 1280, 720);
  near(m.scale, 1000 / 1280);
  near(m.offX, 0);
  assert.ok(m.offY < 0);
  near(toScreen(m, 1, 0.5)[0], 1000);
  near(toScreen(m, 0.5, 0.5)[1], 200);
});

test("cover mapping: a grid of points goes to the screen and back", () => {
  for (const [W, H, iw, ih] of [[390, 844, 1280, 720], [844, 390, 1280, 720], [390, 844, 720, 1280], [500, 500, 640, 480]]) {
    const m = coverMap(W, H, iw, ih);
    for (let u = 0; u <= 1; u += 0.125) {
      for (let v = 0; v <= 1; v += 0.125) {
        const [sx, sy] = toScreen(m, u, v);
        const [u2, v2] = toImage(m, sx, sy);
        near(u2, u, 1e-9);
        near(v2, v, 1e-9);
      }
    }
    // a square in the image stays a square on the screen (cover mapping is a uniform scale)
    const [w, h] = screenSize(m, 0.1, 0.1 * (iw / ih));
    near(w, h, 1e-9);
  }
});

test("homography: inverse, composition, scale", () => {
  const H = [1.1, 0.05, 12, -0.03, 0.97, -7, 0.0001, -0.0002, 1];
  const Hi = inv(H);
  const P = normalize(mul(H, Hi));
  P.forEach((v, i) => near(v, I3()[i], 1e-9));
  const p = apply(H, 100, 50);
  const back = apply(Hi, p[0], p[1]);
  near(back[0], 100, 1e-6);
  near(back[1], 50, 1e-6);
  near(localScale([2, 0, 0, 0, 2, 0, 0, 0, 1], 10, 10), 2, 1e-9);
  assert.equal(inv([1, 2, 3, 2, 4, 6, 0, 0, 1]), null);
});

test("homography: plausible camera moves", () => {
  const w = 480, h = 270;
  assert.ok(plausible(I3(), w, h));
  assert.ok(plausible([1, 0, 8, 0, 1, -5, 0, 0, 1], w, h)); // a small pan
  const a = 0.05;
  assert.ok(plausible([Math.cos(a) * 1.05, -Math.sin(a), 4, Math.sin(a), Math.cos(a) * 1.05, 2, 0, 0, 1], w, h));
  assert.ok(!plausible([3, 0, 0, 0, 3, 0, 0, 0, 1], w, h)); // too much zoom for one frame
  assert.ok(!plausible([1, 0, 300, 0, 1, 0, 0, 0, 1], w, h)); // jumped
  assert.ok(!plausible([-1, 0, w, 0, 1, 0, 0, 0, 1], w, h)); // mirrored
  assert.ok(!plausible([1, 0, 0, 0, 1, 0, NaN, 0, 1], w, h));
});
