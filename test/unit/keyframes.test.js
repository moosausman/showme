// The tracker's memory of the scene (public/lib/keyframes.js): Hamming matching of ORB descriptors, whether a
// remembered view covers the frame now, whether a match is believable, corners spread over the picture.
import assert from "node:assert/strict";
import test from "node:test";
import { believable, covers, matchDescriptors, popcount, spread } from "../../public/lib/keyframes.js";

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}
/** n random 32-byte descriptors */
function descriptors(n, r) {
  const d = new Uint8Array(n * 32);
  for (let i = 0; i < d.length; i++) d[i] = Math.floor(r() * 256);
  return d;
}

test("bits set in a 32-bit number", () => {
  assert.equal(popcount(0), 0);
  assert.equal(popcount(0b1011), 3);
  assert.equal(popcount(0xffffffff | 0), 32);
  assert.equal(popcount(0x80000000 | 0), 1);
});

test("descriptors are paired with their nearest by Hamming distance; noisy copies are found, strangers and look-alikes aren't", () => {
  const r = rng(3);
  const b = descriptors(60, r);
  // a: 20 of b's with a few bits flipped (the same corners seen again), then 20 strangers
  const a = new Uint8Array(40 * 32);
  const picked = [];
  for (let i = 0; i < 20; i++) {
    const j = (i * 7) % 60;
    picked.push(j);
    a.set(b.subarray(j * 32, j * 32 + 32), i * 32);
    for (let f = 0; f < 12; f++) a[i * 32 + Math.floor(r() * 32)] ^= 1 << Math.floor(r() * 8);
  }
  a.set(descriptors(20, r), 20 * 32);
  const pairs = matchDescriptors(a, 40, b, 60, { maxDist: 64, ratio: 0.8 });
  const found = new Map(pairs.map(([i, j]) => [i, j]));
  for (let i = 0; i < 20; i++) assert.equal(found.get(i), picked[i], `copy ${i} not paired with its original`);
  for (let i = 20; i < 40; i++) assert.ok(!found.has(i), `stranger ${i} was paired`);
  // two look-alikes in b: the ratio test drops the pair rather than guess between them
  const twins = new Uint8Array(2 * 32);
  twins.set(b.subarray(0, 32), 0);
  twins.set(b.subarray(0, 32), 32);
  assert.equal(matchDescriptors(b.subarray(0, 32).slice(), 1, twins, 2).length, 0);
});

test("a remembered view covers the frame now when its middle lands well inside it, about the same size", () => {
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  assert.equal(covers(I, 480, 270), true);
  assert.equal(covers([1, 0, 480 * 0.15, 0, 1, 0, 0, 0, 1], 480, 270), true);
  assert.equal(covers([1, 0, 480 * 0.3, 0, 1, 0, 0, 0, 1], 480, 270), false, "moved on: a new view");
  assert.equal(covers([1.5, 0, -120, 0, 1.5, -67.5, 0, 0, 1], 480, 270), false, "much nearer: a new view");
});

test("a match is believable only if it could be the camera having moved", () => {
  const W = 480, H = 270;
  assert.equal(believable([1, 0, 0, 0, 1, 0, 0, 0, 1], W, H), true);
  assert.equal(believable([1.6, 0.2, -100, -0.1, 1.5, -60, 0, 0, 1], W, H), true);
  assert.equal(believable([-1, 0, W, 0, 1, 0, 0, 0, 1], W, H), false, "mirrored");
  assert.equal(believable([5, 0, 0, 0, 5, 0, 0, 0, 1], W, H), false, "five times bigger");
  assert.equal(believable([3, 0, 0, 0, 0.5, 0, 0, 0, 1], W, H), false, "stretched one way");
  assert.equal(believable([1, 0, 0, 0, 1, 0, NaN, 0, 1], W, H), false);
});

test("corners are spread over the picture: the strongest first, a few a cell, so many in all", () => {
  const corners = [];
  // a crowd in one corner, a few elsewhere
  for (let i = 0; i < 50; i++) corners.push({ x: 5 + (i % 7), y: 5 + Math.floor(i / 7), score: 100 - i });
  for (let i = 0; i < 10; i++) corners.push({ x: 100 + i * 30, y: 150, score: 10 });
  const kept = spread(corners, 480, 270, { cell: 40, perCell: 3, max: 12 });
  assert.equal(kept.length, 12);
  assert.equal(kept.filter((p) => p.x < 40 && p.y < 40).length, 3, "no more than three from the crowded cell");
  assert.deepEqual(kept.slice(0, 3).map((p) => p.score), [100, 99, 98], "the strongest of the crowd");
});
