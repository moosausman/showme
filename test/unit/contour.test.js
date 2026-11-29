// The outline of the thing a mark goes round, from a segmentation mask (lib/contour.js)
import assert from "node:assert/strict";
import { test } from "node:test";
import { outlineAt, regionAt, simplify, smoothClosed, traceBoundary } from "../../public/lib/contour.js";

/** A w × h mask: `bg` everywhere, `fg` where inside(x, y) */
const maskOf = (w, h, inside, fg = 0, bg = 255) => {
  const m = new Uint8Array(w * h).fill(bg);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (inside(x, y)) m[y * w + x] = fg;
  return m;
};
const disc = (cx, cy, r) => (x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;

test("the region under the point: whatever class is there (the segmenter marks its pick 0 and the rest 255)", () => {
  const m = maskOf(60, 50, disc(30, 25, 10));
  const r = regionAt(m, 60, 50, 30, 25);
  assert.ok(Math.abs(r.area - Math.PI * 100) < 25, `area ${r.area}`);
  assert.deepEqual(r.box, [20, 15, 41, 36]);
  // a second disc of the same class elsewhere isn't joined to it
  const two = maskOf(80, 50, (x, y) => disc(20, 25, 8)(x, y) || disc(60, 25, 8)(x, y));
  assert.ok(regionAt(two, 80, 50, 20, 25).box[2] < 40);
  assert.equal(regionAt(m, 60, 50, -1, 3), null);
});

test("its boundary goes all the way round, on the region's edge", () => {
  const W = 70, H = 60, m = maskOf(W, H, disc(35, 30, 14));
  const r = regionAt(m, W, H, 35, 30);
  const line = traceBoundary(r.comp, W, H);
  assert.ok(line.length > 2 * Math.PI * 14 * 0.8 && line.length < 2 * Math.PI * 14 * 1.6, `${line.length} points`);
  for (const [x, y] of line) {
    const d = Math.hypot(x - 35, y - 30);
    assert.ok(d > 12 && d <= 14.5, `(${x}, ${y}) is ${d} from the centre`);
  }
  // round: the angle covered is a full turn
  const angles = line.map(([x, y]) => Math.atan2(y - 30, x - 35));
  let total = 0;
  for (let i = 1; i < angles.length; i++) {
    let d = angles[i] - angles[i - 1];
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    total += d;
  }
  assert.ok(Math.abs(Math.abs(total) - 2 * Math.PI) < 0.3, `turned ${total}`);
});

test("a region with a narrow neck is still gone all the way round", () => {
  // two blobs joined by a one-pixel-wide bridge
  const W = 60, H = 30;
  const m = maskOf(W, H, (x, y) => disc(15, 15, 8)(x, y) || disc(45, 15, 8)(x, y) || (y === 15 && x >= 15 && x <= 45));
  const line = traceBoundary(regionAt(m, W, H, 15, 15).comp, W, H);
  const xs = line.map((p) => p[0]);
  assert.ok(Math.min(...xs) <= 8 && Math.max(...xs) >= 52, `it reached ${Math.min(...xs)}–${Math.max(...xs)}`);
});

test("simplified and smoothed: fewer points, the same shape", () => {
  const W = 80, H = 80, m = maskOf(W, H, disc(40, 40, 25));
  const line = traceBoundary(regionAt(m, W, H, 40, 40).comp, W, H);
  const s = simplify(line, 1);
  assert.ok(s.length < line.length / 3, `${s.length} of ${line.length}`);
  const sm = smoothClosed(s, 2);
  assert.equal(sm.length, s.length * 4);
  for (const [x, y] of sm) assert.ok(Math.abs(Math.hypot(x - 40, y - 40) - 25) < 2.5);
});

test("believable or not: about the target's size, not the whole wall, not a speck, not off the edges", () => {
  const W = 100, H = 100;
  const m = maskOf(W, H, disc(50, 50, 12));
  const good = outlineAt(m, W, H, 50, 50, { x0: 36, y0: 36, x1: 64, y1: 64 });
  assert.ok(good.points?.length > 8, JSON.stringify(good.reject));
  // the model's box far bigger than what was found
  assert.match(outlineAt(m, W, H, 50, 50, { x0: 0, y0: 0, x1: 90, y1: 90 }).reject, /smaller/);
  // the point on the background: that's most of the picture
  assert.match(outlineAt(m, W, H, 5, 5).reject, /most of the picture|runs off/);
  assert.match(outlineAt(maskOf(W, H, disc(50, 50, 1.5)), W, H, 50, 50).reject, /speck/);
  // a region running off two edges (a table top)
  assert.match(outlineAt(maskOf(W, H, (x, y) => x > 60 && y > 60), W, H, 80, 80).reject, /off the picture/);
});
