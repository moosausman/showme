// Your hands as shapes on the screen, and pointing (lib/handshape.js)
import assert from "node:assert/strict";
import { test } from "node:test";
import { fingertip, handCovers, handDepth, handPaths, handShape, isPointing, palmLength, pointedAt } from "../../public/lib/handshape.js";

// A right hand held up in front of the camera, palm towards it (normalised, as MediaPipe gives them): the wrist at the
// bottom; each finger knuckle → middle joint → end joint → tip. `fingers` says which are out (straight up) or curled.
export function hand({ out = [true, true, true, true, true], at = [0.5, 0.8], size = 1, turn = 0 } = {}) {
  const P = [[0, 0]];
  const knuckles = [[-0.08, -0.08], [-0.05, -0.2], [0, -0.21], [0.05, -0.2], [0.09, -0.18]];
  const lengths = [0.06, 0.055, 0.06, 0.055, 0.045];
  knuckles.forEach(([kx, ky], f) => {
    const L = lengths[f];
    P.push([kx, ky]);
    if (out[f]) {
      const dir = f === 0 ? [-0.6, -0.8] : [0, -1];
      for (let j = 1; j <= 3; j++) P.push([kx + dir[0] * L * j, ky + dir[1] * L * j]);
    } else {
      // curled down into the palm: out a little, then back towards the wrist
      P.push([kx, ky - L * 0.6], [kx + (f === 0 ? 0.03 : 0), ky + L * 0.1], [kx + (f === 0 ? 0.05 : 0), ky + L * 0.7]);
    }
  });
  const c = Math.cos(turn), s = Math.sin(turn);
  return P.map(([x, y]) => [at[0] + (c * x - s * y) * size, at[1] + (s * x + c * y) * size]);
}
const pointingHand = (o) => hand({ out: [false, true, false, false, false], ...o });
const toPx = (u, v) => [u * 400, v * 800];

test("the hand: a finger each, as wide as a finger of a hand that size; the palm; the wrist", () => {
  const sh = handShape(hand(), toPx);
  assert.equal(sh.fingers.length, 5);
  const L = palmLength(hand().map(([u, v]) => toPx(u, v)));
  assert.ok(Math.abs(sh.size - L) < 1e-9);
  for (const f of sh.fingers) assert.ok(f.width > 0.18 * L && f.width < 0.35 * L, `${f.name}: ${f.width} for a palm of ${L}`);
  assert.equal(handPaths(sh).length, 7, "palm, forearm and five fingers");
  assert.equal(handShape([[0, 0]], toPx), null, "not a hand");
});

test("covered: the palm and each fingertip are inside it; the space beside it isn't", () => {
  const lm = hand();
  const sh = handShape(lm, toPx);
  const palm = toPx(0.5, 0.7);
  assert.ok(handCovers(sh, ...palm));
  for (const i of [4, 8, 12, 16, 20]) assert.ok(handCovers(sh, ...toPx(...lm[i])), `fingertip ${i}`);
  assert.ok(!handCovers(sh, ...toPx(0.9, 0.3)), "far off");
  // between two spread fingers, above the knuckles: not covered unless padded
  const gap = toPx(0.475, 0.5);
  assert.ok(handDepth(sh, ...gap) < handDepth(sh, ...toPx(...lm[7])));
});

test("pointing: the index finger out and straight, the others curled; an open hand or a fist isn't", () => {
  assert.equal(isPointing(pointingHand()), true);
  assert.equal(isPointing(pointingHand({ turn: 0.6 })), true, "pointing off to the side");
  assert.equal(isPointing(hand()), false, "an open hand is waving, not pointing");
  assert.equal(isPointing(hand({ out: [false, false, false, false, false] })), false, "a fist");
  assert.equal(isPointing(hand({ out: [true, true, false, false, false] })), true, "the thumb out too still points");
  assert.equal(isPointing(hand({ out: [false, true, true, false, false] })), false, "a V isn't pointing");
  assert.equal(isPointing([[0, 0]]), false);
});

test("what it points at: just past the fingertip, along the finger", () => {
  const lm = pointingHand({ turn: 0.3 });
  const p = pointedAt(lm), tip = fingertip(lm);
  const along = [lm[8][0] - lm[6][0], lm[8][1] - lm[6][1]];
  const ahead = [p[0] - tip[0], p[1] - tip[1]];
  assert.ok(Math.hypot(...ahead) > 0.005, "past the tip");
  const cos = (along[0] * ahead[0] + along[1] * ahead[1]) / (Math.hypot(...along) * Math.hypot(...ahead));
  assert.ok(cos > 0.999, "along the finger");
});
