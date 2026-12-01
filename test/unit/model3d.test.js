// 3D models' shared parts (public/lib/model3d.js): reading what the builder writes as it streams, cleaning each part,
// how parts move, where the labels go, and which part's being talked about.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { beatCurve, cleanMeta, cleanPart, flyIn, labelWords, lastNamed, layoutLabels, moveAt, PART_LIMITS, PartStream } from "../../public/lib/model3d.js";

const ENGINE = readFileSync(new URL("../../public/mock/model3d/jet-engine.jsonl", import.meta.url), "utf8");
const TANK = readFileSync(new URL("../../public/mock/model3d/tank.jsonl", import.meta.url), "utf8");

/** Text fed in pieces of `n` characters → { meta, parts, stream } */
function read(text, n = 9) {
  const parts = [];
  let meta = null;
  const stream = new PartStream({ onMeta: (m) => (meta = m), onPart: (p) => parts.push(p) });
  for (let i = 0; i < text.length; i += n) stream.feed(text.slice(i, i + n));
  stream.end();
  return { meta, parts, stream };
}

test("a model streamed in pieces: its name, then each part the moment it's whole (the canned jet engine)", () => {
  const { meta, parts } = read(ENGINE, 7);
  assert.equal(meta.title, "turbofan jet engine");
  assert.deepEqual(meta.view, { yaw: -38, pitch: 16 });
  assert.equal(parts.length, 18);
  assert.deepEqual(parts.filter((p) => p.label).map((p) => `${p.label.n} ${p.label.text}`), ["1 Fan", "2 Compressor", "3 Combustor", "4 Turbine", "5 Exhaust", "6 Bypass air"]);
  const fan = parts.find((p) => p.id === "fan");
  assert.equal(fan.parent, "lp");
  assert.deepEqual(fan.repeat, { count: 20, around: "x" });
  assert.equal(fan.about.startsWith("Pulls in"), true);
  assert.equal(parts.find((p) => p.id === "lp").move.kind, "spin");
  assert.equal(parts.find((p) => p.id === "bypass_flow").flow.count, 11);
});

test("the canned tank: every part read, its labels in the order they're explained, wheels in rows that each turn, tracks that run round", () => {
  const { meta, parts } = read(TANK, 13);
  assert.equal(meta.title, "main battle tank");
  assert.equal(parts.length, TANK.trim().split("\n").length - 1, "no part dropped");
  assert.deepEqual(parts.filter((p) => p.label).map((p) => p.label.text), ["Armour", "Engine", "Drive sprocket", "Tracks", "Road wheels", "Turret", "Main gun"]);
  const wheels = parts.find((p) => p.id === "wheels_left");
  assert.deepEqual(wheels.repeat, { count: 6, step: [0.188, 0, 0] });
  assert.equal(wheels.move.kind, "spin");
  assert.ok(wheels.holes.length >= 4, "holes, so the turning shows");
  const pins = parts.find((p) => p.id === "track_pins_left");
  assert.equal(pins.closed, true);
  assert.ok(pins.flow.count >= 20);
  // (the turret turns, with the gun in it; the gun rocks up and down in the turret)
  assert.equal(parts.find((p) => p.id === "turret").parent, "turret_ring");
  assert.equal(parts.find((p) => p.id === "barrel").parent, "gun");
  assert.equal(parts.find((p) => p.id === "gun").parent, "turret_ring");
  assert.deepEqual(["turret_ring", "gun"].map((id) => parts.find((p) => p.id === id).move.kind), ["sway", "sway"]);
  // (every parent written before its children)
  const seen = new Set();
  for (const p of parts) {
    if (p.parent) assert.ok(seen.has(p.parent), `${p.id} before its parent`);
    seen.add(p.id);
  }
});

test("what isn't a part is skipped: prose, code fences, an array round them, pretty-printed objects, a trailing comma", () => {
  const text = 'Sure! Here it is:\n```json\n[{"model": "a lamp"},\n{"id": "base", "shape": "cylinder", "r": 0.4, "h": 0.1,},\n{\n  "id": "shade",\n  "shape": "lathe",\n  "profile": [[0.2, 0.5], [0.45, 0.9]],\n  "note": "a } in a string", "name": "Shade \\"cone\\""\n}]\n```\nHope that helps.';
  const { meta, parts } = read(text, 5);
  assert.equal(meta.title, "a lamp");
  assert.deepEqual(parts.map((p) => p.id), ["base", "shade"]);
  assert.equal(parts[1].name, 'Shade "cone"');
});

test("each part cleaned: unknown shapes dropped, ids made unique, numbers bounded, parents that exist, colours named or not", () => {
  const seen = new Set(), state = { labels: 0 };
  assert.equal(cleanPart({ id: "x", shape: "teapot" }, seen, state), null);
  assert.equal(cleanPart({ id: "x", shape: "lathe", profile: [[1, 2]] }, seen, state), null, "a lathe needs two points");
  const a = cleanPart({ id: "Main Body!", shape: "box", size: [9, -1, "x"], color: "steelblue", metal: 7, opacity: 0 }, seen, state);
  assert.equal(a.id, "main_body");
  assert.deepEqual(a.size, [0.2, 0.2, 0.2], "a size that isn't three numbers is the default");
  assert.equal(a.color, "#4682b4");
  assert.equal(a.metal, 1);
  assert.equal(a.opacity, 0.05);
  const b = cleanPart({ id: "main body", shape: "sphere", r: 99, parent: "nowhere", rot: [1e6, 0, 0] }, seen, state);
  assert.equal(b.id, "main_body_2");
  assert.equal(b.r, 4);
  assert.equal(b.parent, null);
  assert.equal(b.rot[0], 720);
  const c = cleanPart({ id: "kid", shape: "gear", teeth: 300, parent: "main_body", repeat: { count: 999, around: "q", step: [0.1, 0, 0] }, move: { kind: "spin", axis: "w" } }, seen, state);
  assert.equal(c.teeth, 64);
  assert.equal(c.parent, "main_body");
  assert.deepEqual(c.repeat, { count: PART_LIMITS.repeat, step: [0.1, 0, 0] });
  assert.equal(c.move.axis, "y");
  // (at most 8 numbered labels, in order)
  for (let i = 0; i < 10; i++) cleanPart({ id: `l${i}`, shape: "sphere", label: `Part ${i}` }, seen, state);
  assert.equal(state.labels, 8);
});

test("what a part's made of, by its word: its look and finish for free, unless the part gives its own; printed markings", () => {
  const seen = new Set(), state = { labels: 0 };
  const board = cleanPart({ id: "board", shape: "box", size: [1, 0.05, 0.6], material: "PCB" }, seen, state);
  assert.equal(board.material, "pcb");
  assert.equal(board.color, "#1f7a3e", "a circuit board's green");
  assert.deepEqual([board.metal, board.rough], [0.15, 0.55]);
  // (roughly worded: aluminium is brushed metal, a speaker grille is mesh, an LCD a screen; its own colour and metal win)
  const lid = cleanPart({ id: "lid", shape: "box", material: "anodised aluminium", color: "#ff0000", metal: 0.2 }, seen, state);
  assert.deepEqual([lid.material, lid.color, lid.metal, lid.rough], ["brushed metal", "#ff0000", 0.2, 0.32]);
  assert.equal(cleanPart({ id: "g", shape: "box", material: "speaker grille" }, seen, state).material, "mesh");
  assert.equal(cleanPart({ id: "d", shape: "box", material: "LCD" }, seen, state).material, "screen");
  // (glass is see-through unless it says how much; a word that's no material is none)
  const pane = cleanPart({ id: "pane", shape: "box", material: "glass" }, seen, state);
  assert.equal(pane.opacity, 0.25);
  assert.equal(cleanPart({ id: "pane2", shape: "box", material: "glass", opacity: 0.6 }, seen, state).opacity, 0.6);
  const paint = cleanPart({ id: "paint", shape: "box", material: "unobtainium" }, seen, state);
  assert.equal(paint.material, undefined);
  assert.deepEqual([paint.metal, paint.rough, paint.opacity], [0.1, 0.55, 1]);
  // (a marking: its words, at most 24 characters, and its height; none without words)
  const mark = cleanPart({ id: "hdmi", shape: "text", text: "  HDMI  ", size: 0.04, color: "white" }, seen, state);
  assert.deepEqual([mark.text, mark.size, mark.color], ["HDMI", 0.04, "#ffffff"]);
  assert.equal(cleanPart({ id: "long", shape: "text", text: "x".repeat(40) }, seen, state).text.length, 24);
  assert.equal(cleanPart({ id: "blank", shape: "text", text: "" }, seen, state), null);
});

test("a model that runs on is stopped at its limit of parts", () => {
  const lines = Array.from({ length: 200 }, (_, i) => JSON.stringify({ id: `p${i}`, shape: "sphere", r: 0.05 })).join("\n");
  const { parts, stream } = read(lines, 400);
  assert.equal(parts.length, PART_LIMITS.parts);
  assert.equal(stream.full, true);
});

test("the meta line: a name and an angle, bounded", () => {
  assert.deepEqual(cleanMeta({ model: "x", view: { yaw: 900, pitch: -90 } }), { title: "x", view: { yaw: 180, pitch: -60 } });
  assert.deepEqual(cleanMeta({}), { title: "a model", view: { yaw: -32, pitch: 18 } });
});

test("how parts move: spin turns steadily, sway rocks, pump goes to and fro, pulse swells, a heart beats twice", () => {
  const spin = { kind: "spin", speed: 0.5, amount: 0, phase: 0 };
  assert.ok(Math.abs(moveAt(spin, 1).angle - Math.PI) < 1e-9, "half a turn a second");
  const sway = { kind: "sway", speed: 1, amount: 10, phase: 0 };
  assert.ok(Math.abs(moveAt(sway, 0.25).angle - (10 * Math.PI) / 180) < 1e-9);
  const pump = { kind: "pump", speed: 1, amount: 0.1, phase: 0 };
  assert.ok(Math.abs(moveAt(pump, 0.25).offset - 0.1) < 1e-9);
  assert.ok(moveAt({ kind: "pulse", speed: 1, amount: 0.1, phase: 0 }, 0.25).scale > 1.09);
  // (lub at 0.12 of the beat, a smaller dub at 0.32, still in between)
  assert.ok(beatCurve(0.12) > 0.95 && beatCurve(0.32) > 0.55 && beatCurve(0.32) < 0.7 && beatCurve(0.7) < 0.01);
  assert.deepEqual(moveAt(null, 1), { angle: 0, offset: 0, scale: 1 });
});

test("showing how: a plug slides in from away and comes again, a button's pressed and let go, a key's turned and back; the part to act on is marked", () => {
  const ins = { kind: "insert", speed: 0.5, amount: 0.4, phase: 0 };
  assert.ok(Math.abs(moveAt(ins, 0).offset - 0.4) < 1e-9, "it starts away");
  assert.ok(moveAt(ins, 0.3).offset < 0.4 && moveAt(ins, 0.3).offset > 0, "on its way in");
  assert.equal(moveAt(ins, 1.2).offset, 0, "in its place");
  assert.ok(moveAt(ins, 1.75).scale < 1, "then it goes, to come again");
  assert.ok(Math.abs(moveAt(ins, 2).offset - 0.4) < 1e-9 && moveAt(ins, 2).scale === 1, "and comes again");
  const press = { kind: "press", speed: 1, amount: 0.03, phase: 0 };
  assert.equal(moveAt(press, 0).offset, 0);
  assert.ok(Math.abs(moveAt(press, 0.4).offset + 0.03) < 1e-9, "held in");
  assert.equal(moveAt(press, 0.9).offset, 0, "let go");
  assert.ok(Math.abs(moveAt({ kind: "turn", speed: 1, amount: 90, phase: 0 }, 0.4).angle - Math.PI / 2) < 1e-9);
  const seen = new Set(), state = { labels: 0 };
  const card = cleanPart({ id: "card", shape: "box", size: [0.1, 0.01, 0.15], move: { kind: "insert", axis: "z", amount: -0.5 } }, seen, state);
  assert.deepEqual([card.move.kind, card.move.amount], ["insert", -0.5], "an insert can come from the minus side");
  assert.equal(cleanPart({ id: "slot", shape: "box", target: true, label: "SD slot" }, seen, state).target, true);
  assert.equal(cleanPart({ id: "x", shape: "box", target: "yes" }, seen, state).target, undefined);
  assert.equal(cleanPart({ id: "y", shape: "box", move: { kind: "pump", amount: -1 } }, seen, state).move.amount, 0, "only an insert or a turn goes the other way");
});

test("a part's flight in: from 0 to 1, overshooting a little before it settles", () => {
  assert.ok(Math.abs(flyIn(0)) < 1e-12);
  assert.ok(Math.abs(flyIn(1) - 1) < 1e-12);
  const peak = Math.max(...Array.from({ length: 101 }, (_, i) => flyIn(i / 100)));
  assert.ok(peak > 1.02 && peak < 1.15, `overshoot ${peak}`);
});

test("labels: on their parts' side of the model, stacked clear of each other, on the screen", () => {
  const box = { x0: 100, y0: 300, x1: 300, y1: 500 };
  const scr = { W: 390, H: 844, top: 70, bottom: 170 };
  const items = [
    { px: 150, py: 350, w: 60, h: 26 }, { px: 160, py: 352, w: 90, h: 26 }, { px: 260, py: 400, w: 70, h: 26 },
    { px: 280, py: 401, w: 80, h: 26 }, { px: 140, py: 480, w: 70, h: 26 }, { px: 290, py: 700, w: 70, h: 26 },
  ];
  const out = layoutLabels(items, box, scr);
  assert.equal(out.length, items.length);
  for (let i = 0; i < items.length; i++) {
    const o = out[i], it = items[i];
    assert.ok(o.x >= 4 && o.x + it.w <= scr.W - 4, `label ${i} off the screen sideways`);
    assert.ok(o.y >= scr.top && o.y + it.h <= scr.H - scr.bottom, `label ${i} off the clear part of the screen`);
    assert.equal(o.side === "left" || (o.side !== "right" && o.x + it.w / 2 < 200), it.px < 200, `label ${i} on the wrong side`);
    for (let j = 0; j < i; j++) {
      const p = out[j], q = items[j];
      const overlap = o.x < p.x + q.w && p.x < o.x + it.w && o.y < p.y + q.h && p.y < o.y + it.h;
      assert.ok(!overlap, `labels ${j} and ${i} overlap`);
    }
  }
});

test("labels round a wide model (a tank): no room beside it, so stacked above and below it, never over it", () => {
  const box = { x0: 30, y0: 470, x1: 330, y1: 560 }; // (wide and flat, nearly the screen's width)
  const scr = { W: 390, H: 844, top: 70, bottom: 170 };
  const items = [
    { px: 70, py: 520, w: 92, h: 30 }, { px: 300, py: 500, w: 90, h: 30 }, { px: 290, py: 545, w: 150, h: 30 },
    { px: 250, py: 552, w: 88, h: 30 }, { px: 110, py: 553, w: 140, h: 30 }, { px: 220, py: 485, w: 86, h: 30 }, { px: 60, py: 495, w: 112, h: 30 },
  ];
  const out = layoutLabels(items, box, scr);
  for (let i = 0; i < items.length; i++) {
    const o = out[i], it = items[i];
    assert.ok(o.side === "above" || o.side === "below", `label ${i} is ${o.side}`);
    assert.equal(o.side === "above", it.py < (box.y0 + box.y1) / 2, `label ${i} on the wrong side of the middle`);
    assert.ok(o.y + it.h <= box.y0 || o.y >= box.y1, `label ${i} over the model`);
    assert.ok(o.x >= 4 && o.x + it.w <= scr.W - 4 && o.y >= scr.top && o.y + it.h <= scr.H - scr.bottom, `label ${i} off the clear screen`);
    for (let j = 0; j < i; j++) {
      const p = out[j], q = items[j];
      assert.ok(!(o.x < p.x + q.w && p.x < o.x + it.w && o.y < p.y + q.h && p.y < o.y + it.h), `labels ${j} and ${i} overlap`);
    }
  }
  // (no two labels' lines cross)
  const cross = (a, b, c, d) => {
    const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
    return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
  };
  for (let i = 0; i < items.length; i++) for (let j = 0; j < i; j++) {
    assert.ok(!cross([out[i].ax, out[i].ay], [items[i].px, items[i].py], [out[j].ax, out[j].ay], [items[j].px, items[j].py]), `labels ${j} and ${i}: their lines cross`);
  }
  // (no label's line runs under another label: you'd think it came from that one)
  for (let i = 0; i < items.length; i++) {
    const o = out[i], it = items[i];
    for (let k = 1; k < 40; k++) {
      const x = o.ax + ((it.px - o.ax) * k) / 40, y = o.ay + ((it.py - o.ay) * k) / 40;
      for (let j = 0; j < items.length; j++) {
        if (j === i) continue;
        const p = out[j], q = items[j];
        assert.ok(!(x > p.x + 1 && x < p.x + q.w - 1 && y > p.y + 1 && y < p.y + q.h - 1), `label ${i}'s line runs under label ${j}`);
      }
    }
  }
});

test("labels don't jump about: moved a few pixels (the model swaying, a hand shaking), each moves with its part", () => {
  const scr = { W: 390, H: 844, top: 70, bottom: 170 };
  const items = [
    { px: 70, py: 520, w: 92, h: 30 }, { px: 300, py: 500, w: 90, h: 30 }, { px: 290, py: 545, w: 150, h: 30 },
    { px: 250, py: 552, w: 88, h: 30 }, { px: 110, py: 553, w: 140, h: 30 }, { px: 220, py: 485, w: 86, h: 30 }, { px: 60, py: 495, w: 112, h: 30 },
  ];
  const box = { x0: 30, y0: 470, x1: 330, y1: 560 };
  let out = layoutLabels(items, box, scr);
  for (let f = 1; f <= 40; f++) {
    // (a wobble, and the outline breathing a little as parts sway)
    const dx = Math.round(4 * Math.sin(f / 3)), dy = Math.round(3 * Math.cos(f / 4)), grow = Math.round(3 * Math.sin(f / 5));
    const moved = items.map((it) => ({ ...it, px: it.px + dx, py: it.py + dy }));
    const next = layoutLabels(moved, { x0: box.x0 + dx - grow, y0: box.y0 + dy, x1: box.x1 + dx + grow, y1: box.y1 + dy }, scr, { prev: out });
    for (let i = 0; i < items.length; i++) {
      const jump = Math.hypot(next[i].x - out[i].x, next[i].y - out[i].y);
      assert.ok(jump < 16, `frame ${f}: label ${i} jumped ${jump.toFixed(0)} px (${out[i].side} → ${next[i].side})`);
    }
    out = next;
  }
  // (a part a little past the middle keeps its label on the side it was on)
  const one = [{ px: 170, py: 600, w: 80, h: 28 }];
  const a = layoutLabels(one, { x0: 20, y0: 500, x1: 360, y1: 580 }, scr);
  const b = layoutLabels([{ ...one[0], px: 186 }], { x0: 20, y0: 500, x1: 360, y1: 580 }, scr, { prev: a });
  assert.equal(b[0].col, a[0].col);
});

test("which part's being talked about: the last one named, by the words that name it (not 'air' for the bypass air)", () => {
  const parts = [["fan", "Fan"], ["bypass", "Bypass air"], ["lv", "Left ventricle"], ["cc", "Combustion chamber"], ["valves", "Valves"]].map(([id, t]) => ({ id, words: labelWords(t) }));
  assert.deepEqual(labelWords("Bypass air"), ["bypass"]);
  assert.deepEqual(labelWords("Left ventricle"), ["ventricle"]);
  assert.equal(lastNamed("Up front, the fan pulls in a huge gulp of air.", parts), "fan");
  assert.equal(lastNamed("most of the push comes from the bypass air", parts), "bypass");
  assert.equal(lastNamed("blood leaves through the left ventricles, then the valve", parts), "valves");
  assert.equal(lastNamed("in the combustion chamber, fuel burns", parts), "cc");
  assert.equal(lastNamed("nothing here", parts), null);
});
