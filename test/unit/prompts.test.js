// What the models are told about the newer things: screens, labelling everything, drawings that come alive.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ART_SYSTEM, CHECK_SYSTEM, CLAUDE_LIVE_SYSTEM, CLAUDE_STREAM_SYSTEM, LIVE_SYSTEM, POINT_SYSTEM } from "../../src/prompts.js";

test("screens: every live engine points at the on-screen item, a step a move, done when the screen shows it; the check and the pointing know", () => {
  for (const p of [LIVE_SYSTEM, CLAUDE_LIVE_SYSTEM, CLAUDE_STREAM_SYSTEM]) {
    assert.match(p, /Screens: when the camera's on a screen/);
    assert.match(p, /"box" round a menu item/);
    assert.match(p, /done_when is what\s+the screen shows next/);
    assert.match(p, /glare/);
  }
  assert.match(CHECK_SYSTEM, /On a screen/);
  assert.match(POINT_SYSTEM, /On a screen/);
});

test("labelling everything: both engines are told when and how", () => {
  assert.match(LIVE_SYSTEM, /- label: several things named at once/);
  assert.match(CLAUDE_LIVE_SYSTEM, /"labels": several things named at once/);
  assert.match(CLAUDE_STREAM_SYSTEM, /"labels": \[\{"text": "USB-C"/);
});

test("the artist grounds what it draws and brings it to life", () => {
  assert.match(ART_SYSTEM, /contact shadow/);
  // (composition: the face never covered; each part finished before the next, no pass of details over everything)
  assert.match(ART_SYSTEM, /The face is never\s+covered/);
  assert.match(ART_SYSTEM, /each part finished/);
  assert.match(ART_SYSTEM, /never a separate pass of details/);
  assert.match(ART_SYSTEM, /rough box/);
  assert.match(ART_SYSTEM, /data-move/);
  assert.match(ART_SYSTEM, /data-pivot="x y"/);
  for (const kind of ["sway", "bob", "spin", "flicker", "pulse", "swim", "drift"]) assert.match(ART_SYSTEM, new RegExp(`"${kind}"`));
});

test("nothing decorative unless it's asked for: the live models and the artist are told so", async () => {
  const { LIVE_SYSTEM, CLAUDE_LIVE_SYSTEM, CLAUDE_STREAM_SYSTEM, ART_SYSTEM } = await import("../../src/prompts.js");
  for (const p of [LIVE_SYSTEM, CLAUDE_LIVE_SYSTEM, CLAUDE_STREAM_SYSTEM]) {
    assert.match(p, /Never decorate on your own/);
    assert.match(p, /plumbers, electricians, engineers/);
    // (no example that'd suggest a sparkle or a crown on their own)
    assert.doesNotMatch(p, /"name": "sparkles"/);
  }
  assert.match(ART_SYSTEM, /Nothing that wasn't asked for/);
  assert.doesNotMatch(ART_SYSTEM, /\(fire, sparkles/);
});
