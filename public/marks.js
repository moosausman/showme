// The marks over the video, drawn by Max's pen: the cursor buddy flies to each thing, then draws its arrow, loop or box
// a stroke at a time in marker ink (lib/hand.js, lib/pen.js), writes its label by hand a letter at a time, and moves
// on. Marks follow the thing they're on (the tracker), on a spring; a spotlight dims everything but the current
// target; a glyph shows the step's action (press, plug, rotate…). The model can also write a note by something
// (kind "note": the words, then an arrow to it) and sketch round it (kind "sketch": lines, arrows, ticks…). And the
// artist's drawings (a sketch with `art`: lib/art.js): a whole illustration, its strokes and colour coming as it's
// drawn (artPush), the pen drawing each as it comes, colouring each shape in, and keeping up when they come quickly.
//
// A mark the tracker loses fades ("finding it…"); one off screen is shown as an arrow at the screen's edge; one whose
// place isn't known (tracking broke: tracker.js) is hidden until the tracker sees its place again.
// Colours: the current step's marks in the accent colour, a step with a mistake in orange, a step done in green.
// With reduced motion, everything's there at once: nothing is drawn in, glides, pulses or nudges.
import { coverMap, screenSize, toImage, toScreen } from "./lib/cover.js";
import { emptiestSide } from "./lib/ink.js";
import { actionMotion, arrowLength, markShape, sketchShape } from "./lib/markshape.js";
import { inkPath, progressAt, tipAt, writeMs, writer } from "./lib/pen.js";
import { ease, IDENTITY, inv2, isIdentity, scaled, surfaceMatrix, svgMatrix, turnOf, xf, xfBox } from "./lib/surface.js";
import { handDepth, handPaths, handShape } from "./lib/handshape.js";
import { artDrawMs, artElement, artFillMs, artFit, artLiftMs, artMotion, artShimmer, movePivot, scribble, shimmers } from "./lib/art.js";
import { pace, strokeLength } from "./lib/hand.js";
import { layoutTags } from "./lib/labels.js";

const NS = "http://www.w3.org/2000/svg";
const el = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  parent?.appendChild(n);
  return n;
};
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const f1 = (n) => n.toFixed(1);

const LOST_CONF = 0.42;
const REPOINT_AFTER_MS = 1300;
const REPOINT_EVERY_MS = 4500;
const UNSURE_REPOINT_MS = 2500; // a step's mark unsure this long (its place not seen again): it's looked for afresh
const SPRING = { k: 1600, c: 2 * Math.sqrt(1600), deadband: 1.2 }; // critically damped (no overshoot), quick (~50 ms behind a moving target); moves under a pixel or so (jitter) ignored
const SIZE = { min: 36, maxW: 0.8, maxH: 0.6 }; // a circle or box: at least this many px, at most this share of the screen
const HOP_MS = 260; // the pen's hop from one mark to the next, at least
const GAP_MS = 60; // between a mark's parts (its loop, its glyph, its label)
const SURFACE = { tilt: 0.8, maxAniso: 1.9, followMs: 70 }; // ink on the surface (lib/surface.js): how much of its tilt to show, the most squash, how quickly it follows
const ART_BEHIND_MS = 1800; // the most the pen lets an artist's drawing get ahead of it before it goes quicker
const GHOST_PEN = { size: 1, ghost: true }; // (the pen colouring a shape in: it moves, but leaves no line)

export const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export class MarkLayer {
  /** svg: the overlay; labels: a div over it for the handwriting; tracker: optional; safe(): {top, bottom} insets */
  constructor({ svg, labels, tracker = null, safe = () => ({ top: 0, bottom: 0 }), onLost = null }) {
    this.svg = svg;
    this.labels = labels;
    this.tracker = tracker;
    this.safe = safe;
    this.onLost = onLost;
    this.marks = [];
    this.iw = 16;
    this.ih = 9;
    this.nextId = 1;
    this.dim = false;
    this.gray = null; // () => {gray, w, h} for the emptier-side choice when there's no tracker frame (a frozen frame)
    this.ar = null; // the ARView, in AR mode
    this.focusStep = 0; // the step whose target gets the spotlight
    this.wrongStep = 0; // a step with a mistake on it: its marks turn orange
    this.drawDelay = null; // (sx, sy) → ms before the pen can start there (while the buddy flies to it)
    this.pen = null; // where the pen is, while it's drawing or writing: {at, mark, coming, writing}
    this.penFree = 0; // when the pen's done with what it has to draw
    this.reduced = reducedMotion();
    // the ink's gradient: the logo's colours, peach to pink to purple, across each stroke
    const defs = svg.querySelector("defs") || svg.insertBefore(document.createElementNS(NS, "defs"), svg.firstChild);
    if (!svg.querySelector("#ink-grad")) {
      defs.insertAdjacentHTML("beforeend", `<linearGradient id="ink-grad" x1="0" y1="0" x2="1" y2="0.35"><stop offset="0" stop-color="#FFB07C"/><stop offset="0.52" stop-color="#F2709C"/><stop offset="1" stop-color="#B07CFF"/></linearGradient>`);
    }
    this.spot = this.buildSpot();
    this.layer = el("g", { class: "marks" }, svg);
    this.leaders = el("g", { class: "leaders" }, svg);
    this.edges = el("g", { class: "edges" }, svg);
    this.last = performance.now();
    this.handShapes = []; // your hands on the screen (lib/handshape.js): the ink goes under them
    this.occluded = [this.layer, this.leaders]; // what goes under them (and the buddy: occlude())
  }

  /** Something else that goes under your hands (the buddy) */
  occlude(node) {
    this.occluded.push(node);
  }

  /** Your hands, as found in the camera frame (hands.js: [{lm}], normalised): the marks are hidden where they are, as
   *  if drawn on the thing behind them, with a soft edge; a label your hand's over fades */
  setHands(hands) {
    const map = this.map();
    const shapes = (hands || []).map((h) => handShape(h.lm, (u, v) => toScreen(map, u, v))).filter(Boolean);
    this.handShapes = shapes;
    if (!this.handMask) {
      const defs = this.svg.querySelector("defs") || this.svg.insertBefore(document.createElementNS(NS, "defs"), this.svg.firstChild);
      const mask = el("mask", { id: "hands-mask", maskUnits: "userSpaceOnUse", maskContentUnits: "userSpaceOnUse" }, defs);
      this.handMask = { mask, bg: el("rect", { fill: "#fff" }, mask), soft: el("g", { class: "hand-soft" }, mask), core: el("g", { class: "hand-core" }, mask) };
    }
    const hm = this.handMask;
    const on = shapes.length > 0;
    if (on) {
      const pad = Math.max(map.W, map.H);
      for (const n of [hm.mask, hm.bg]) {
        n.setAttribute("x", f1(-pad));
        n.setAttribute("y", f1(-pad));
        n.setAttribute("width", f1(map.W + pad * 2));
        n.setAttribute("height", f1(map.H + pad * 2));
      }
      // (a soft edge: a wider, half-dark copy round the hand itself)
      const paths = (grow, alpha) => shapes.flatMap((sh) => handPaths(sh, grow)).map((p) =>
        `<path d="${p.d}" fill="${p.fill ? "#000" : "none"}" stroke="#000" stroke-width="${p.width.toFixed(1)}" stroke-linecap="round" stroke-linejoin="round" opacity="${alpha}"/>`).join("");
      hm.soft.innerHTML = paths(Math.max(6, shapes[0].size * 0.08), 0.5);
      hm.core.innerHTML = paths(0, 1);
    }
    if (on !== !!this.handsOn) {
      this.handsOn = on;
      for (const n of this.occluded) on ? n.setAttribute("mask", "url(#hands-mask)") : n.removeAttribute("mask");
      this.svg.classList.toggle("hands", on);
    }
    for (const m of this.marks) {
      if (!m.pill) continue;
      let under = false;
      if (on && m.pillAt) {
        const w = m.pill.offsetWidth || 60, h = m.pill.offsetHeight || 24;
        const cx = m.pillAt[0] + w / 2, cy = m.pillAt[1] + h / 2;
        under = shapes.some((sh) => handDepth(sh, cx, cy, Math.min(w, h) * 0.3) > 0);
      }
      if (under !== !!m.underHand) {
        m.underHand = under;
        m.pill.classList.toggle("under-hand", under);
      }
    }
  }

  /** Whether your hand is over a screen point now (with `pad` px to spare) */
  handOver(x, y, pad = 0) {
    return this.handShapes.some((sh) => handDepth(sh, x, y, pad) > 0);
  }

  setImageSize(iw, ih) {
    if (iw > 0 && ih > 0) {
      this.iw = iw;
      this.ih = ih;
    }
  }

  map() {
    const r = this.svg.getBoundingClientRect();
    return coverMap(r.width, r.height, this.iw, this.ih);
  }

  /** Add a mark ({kind, x, y, w, h, label, point, box, action, num}; or {kind: "note", x, y, text}; or
   *  {kind: "sketch", x, y, shapes: [{kind, points: [[u, v]…]}]}), normalised in the frame `ref` was taken at. With a
   *  tracker and a ref it's latency-compensated and follows the thing; else it stays where it was put (a frozen
   *  frame). It's drawn when the pen gets to it. */
  add(spec, { ref = null, step = 0, follow = true, delay = null, immediate = false, drawn = false } = {}) {
    const m = {
      id: this.nextId++,
      spec,
      step,
      kind: spec.kind,
      label: spec.kind === "note" ? spec.text || "" : spec.label || "",
      num: spec.num || 0,
      u: spec.x,
      v: spec.y,
      scale: 1,
      conf: 1,
      anchor: null,
      born: performance.now(),
      lostSince: 0,
      lastRepoint: 0,
      state: "ok",
      shown: null, // [sx, sy] on screen, on its spring
      vel: [0, 0],
      aim: null, // the spring's target, with the jitter filtered out
      xf: IDENTITY, // how the surface under it has turned and tilted since it was made (eased: lib/surface.js)
      M: IDENTITY, // what its drawing is drawn through: xf, and a sketch's growth
    };
    if (this.ar && ref?.ar) {
      // AR mode: pinned in the world, from where the camera was when the model saw it
      m.pin = this.ar.pin(ref, spec.x, spec.y);
      this.updatePin(m, this.map());
    } else if (follow && this.tracker?.ready && this.tracker.tw) {
      m.anchor = this.tracker.anchor(ref, spec.x, spec.y, { float: !!spec.model });
      const a = m.anchor ? this.tracker.get(m.anchor) : null;
      if (a) {
        m.u = a.u;
        m.v = a.v;
        m.conf = a.conf;
      }
    }
    if (spec.art) m.art = this.artStart(spec, m);
    if (spec.model) m.model3d = this.modelStart(spec, m);
    this.marks.push(m);
    this.build(m);
    if (m.art) m.g.classList.add("art");
    if (m.model3d) m.g.classList.add("model3d");
    // when the pen gets to it: after what it's drawing now, and after the buddy's flown there
    const now = performance.now();
    if ((this.reduced || drawn) && !m.art) {
      // (all there at once: with reduced motion, or already drawn, by your finger)
      m.t0 = now - m.total - 1;
      m.drawn = true;
      m.g.classList.add("drawn");
      this.renderInk(m, Infinity);
      this.renderWrite(m, 1);
      m.dot?.classList.add("on");
    } else if (immediate) {
      // (drawn now, whatever else the pen's doing: a tick as a step's done)
      m.t0 = now;
    } else {
      const map = this.map();
      const fly = delay ?? (this.drawDelay ? this.drawDelay(...toScreen(map, m.u, m.v)) : 0);
      m.t0 = Math.max(now + fly, this.penFree > now ? this.penFree + HOP_MS : now + fly);
      this.penFree = m.t0 + m.total;
    }
    m.delay = m.t0 - now;
    return m;
  }

  /** Labels for several things at once ([{x, y, text}] in the frame `ref` was taken at: "what are all these ports?"):
   *  where each goes is worked out for all of them together (lib/labels.js: none on another, on another's thing or off
   *  the clear part of the screen, their lines not crossing), then the pen writes them one after another, left to
   *  right, each with its line to a dot on its thing */
  addTags(list, { ref = null, step = 0 } = {}) {
    const map = this.map(), safe = this.safe();
    // (each label's size, as it'll be written)
    const probe = document.createElement("div");
    probe.className = "pill hand note tag";
    probe.style.visibility = "hidden";
    this.labels.appendChild(probe);
    const items = list.map((l) => {
      probe.textContent = l.text;
      const [x, y] = toScreen(map, l.x, l.y);
      return { x, y, w: (probe.offsetWidth || l.text.length * 10) + 4, h: (probe.offsetHeight || 24) + 2 };
    });
    probe.remove();
    const avoid = this.marks.filter((o) => o.shown && !o.spec.tag).map((o) => {
      const e = o.sext || o.extent || { x0: -20, y0: -20, x1: 20, y1: 20 };
      return { x0: o.shown[0] + e.x0, y0: o.shown[1] + e.y0, x1: o.shown[0] + e.x1, y1: o.shown[1] + e.y1 };
    });
    const offs = layoutTags(items, { W: map.W, H: map.H, top: safe.top, bottom: safe.bottom, avoid });
    const order = list.map((_, i) => i).sort((a, b) => items[a].x - items[b].x || items[a].y - items[b].y);
    return order.map((i) => this.add({ kind: "note", x: list[i].x, y: list[i].y, text: list[i].text, tag: true, off: [offs[i].dx, offs[i].dy] }, { ref, step }));
  }

  /** Move a mark to a better spot (a second, closer look; "Not there"; found again; pointed at again), given in the
   *  frame `ref` was taken at. It glides there from where it is, rather than popping. */
  move(m, spec, ref = null) {
    if (!this.marks.includes(m)) return false;
    const was = m.spec;
    m.spec = { ...spec, kind: m.kind, action: spec.action ?? was.action, num: spec.num ?? was.num };
    m.num = m.spec.num || 0;
    if (spec.label && m.label !== spec.label) {
      m.label = spec.label;
      if (m.pill) this.fillPill(m, true);
    }
    if (m.pin) return false; // (AR pins stay put)
    if (m.anchor) {
      this.tracker.drop(m.anchor);
      m.anchor = null;
    }
    // (the new anchor starts from the screen as it is now: the turn the surface had made so far goes into the drawing
    // itself, so it doesn't swing back)
    if (!isIdentity(m.xf)) {
      const turn = turnOf(m.xf);
      if (m.angle != null) m.angle += turn;
      if (m.noteOff) m.noteOff = xf([Math.cos(turn), -Math.sin(turn), Math.sin(turn), Math.cos(turn)], ...m.noteOff);
      m.xf = IDENTITY;
    }
    if (this.tracker?.ready && this.tracker.tw && ref) {
      m.anchor = this.tracker.anchor(ref, spec.x, spec.y, { float: !!spec.model });
      const a = m.anchor ? this.tracker.get(m.anchor) : null;
      if (a) {
        m.u = a.u;
        m.v = a.v;
        m.conf = a.conf;
      }
    } else {
      m.u = spec.x;
      m.v = spec.y;
    }
    m.lostSince = 0;
    m.moved = (m.moved || 0) + 1;
    m.g.dataset.moved = String(m.moved);
    // (its shape is fitted to the new box on the next frame)
    m.built = null;
    return true;
  }

  /** The real outline of a circle or box mark's thing (a closed line round it, normalised, in the current frame:
   *  outline.js): its loop goes round that instead of an oval. Only before the pen's got to it. */
  setOutline(m, pts) {
    // (not once any of its ink is down: the pen doesn't start again)
    if (!this.marks.includes(m) || m.drawn || m.inked || m.kind === "arrow") return false;
    const now = performance.now();
    if (m.t0 < now + 60) m.t0 = now + 60;
    const map = this.map();
    const [sx, sy] = toScreen(map, m.u, m.v);
    // (in the frame the mark's drawn in: the screen as it was when it was made, before the surface turned)
    const back = inv2(m.xf);
    m.outline = { pts: pts.map(([u, v]) => { const [x, y] = toScreen(map, u, v); return xf(back, x - sx, y - sy); }), scale: m.scale || 1 };
    m.built = null;
    m.g.dataset.outline = "1";
    // (its ink may take a little longer or shorter than the oval's: the pen's next mark waits for it)
    this.shape(m, map);
    this.penFree = Math.max(this.penFree, m.t0 + m.total);
    return true;
  }

  // ---------------------------------------------------------------- 3D models (model3d.js draws them)

  /** A 3D model about to be built ({kind: "sketch", x, y, model: {size, subject}}): its square, in px round its anchor
   *  as it is on the screen now, kept all in view (off the screen's edges, the top bar and the card). The model itself
   *  is drawn by model3d.js, into that square, wherever the mark's got to. */
  modelStart(spec, m) {
    const map = this.map(), safe = this.safe();
    // an X-ray: on the thing itself (its box in the frame the model saw, round where its middle's got to now), a square
    // round it to draw in, and room for its outline (outline.js, set when it's traced)
    if (spec.model.xray) {
      const [u0, v0, u1, v1] = spec.model.xray.box;
      const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
      const a = toScreen(map, m.u - (cu - u0), m.v - (cv - v0)), b = toScreen(map, m.u + (u1 - cu), m.v + (v1 - cv));
      const [nx, ny] = toScreen(map, m.u, m.v);
      const w = Math.max(40, b[0] - a[0]), h = Math.max(40, b[1] - a[1]);
      const S = Math.max(w, h) * 1.15, mx = (a[0] + b[0]) / 2 - nx, my = (a[1] + b[1]) / 2 - ny;
      return { live: true, subject: spec.model.subject || "", xray: { box: { x: a[0] - nx, y: a[1] - ny, w, h }, outline: null }, box: { x: mx - S / 2, y: my - S / 2, w: S, h: S } };
    }
    const room = Math.min(map.W - 20, map.H - safe.top - safe.bottom - 20);
    const S = clamp(spec.model.size || room * 0.7, Math.min(170, room), Math.max(170, room));
    const [nx, ny] = toScreen(map, m.u, m.v);
    const x0 = clamp(nx - S / 2, 10, map.W - 10 - S), y0 = clamp(ny - S / 2, safe.top + 10, map.H - safe.bottom - 10 - S);
    return { live: true, subject: spec.model.subject || "", box: { x: x0 - nx, y: y0 - ny, w: S, h: S } };
  }

  // ---------------------------------------------------------------- the artist's drawings (lib/art.js)

  /** A drawing the artist is about to draw ({kind: "sketch", x, y, art: {box: [u0, v0, u1, v1], subject}}): the box it
   *  goes in, in px round its anchor as it is on the screen now (where the thing it's on has got to since the frame
   *  the model saw), kept all in view: off the screen's edges, the top bar and the card. Its strokes and fills come as
   *  it's drawn (artPush). */
  artStart(spec, m) {
    const map = this.map();
    const [ax, ay] = toScreen(map, spec.x, spec.y);
    const b = spec.art.box;
    const [bx0, by0] = toScreen(map, b[0], b[1]), [bx1, by1] = toScreen(map, b[2], b[3]);
    // (the anchor now, and the box round it as it was round the model's point)
    const [nx, ny] = toScreen(map, m.u, m.v);
    let [x0, y0, x1, y1] = [Math.min(bx0, bx1) - ax + nx, Math.min(by0, by1) - ay + ny, Math.max(bx0, bx1) - ax + nx, Math.max(by0, by1) - ay + ny];
    const safe = this.safe();
    const lo = [10, safe.top + 8], hi = [map.W - 10, map.H - safe.bottom - 8];
    if (hi[0] - lo[0] > 80 && hi[1] - lo[1] > 80) {
      [x0, y0, x1, y1] = [Math.max(lo[0], x0), Math.max(lo[1], y0), Math.min(hi[0], x1), Math.min(hi[1], y1)];
      // (a box that's mostly out of view: the clear part of the screen instead)
      if (x1 - x0 < 60 || y1 - y0 < 60) [x0, y0, x1, y1] = [lo[0], lo[1], hi[0], hi[1]];
    }
    return {
      live: true,
      box: { x: x0 - nx, y: y0 - ny, w: x1 - x0, h: y1 - y0 },
      at: [nx, ny], // (where its anchor was on the screen as it began)
      view: null,
      fit: null,
      tEnd: 0, // when (ms after the mark's t0) the pen's done with what's come so far
      last: null, // where the pen lifted last
      n: 0, // elements read
      shape: {
        kind: "sketch", art: true, dot: false, ms: 0,
        strokes: [], pens: [], times: [], colors: [], alphas: [], ghost: [],
        fills: [], // {d, color, alpha, rule, box, t0, t1}
        els: [], // each element: {fill: index | null, strokes: [index…]}
        order: [], // what's painted, bottom to top: {f: fill} or {s: stroke}
        parts: [{ kind: "drawing", name: spec.art.subject || "", from: 0, to: 0 }],
        cache: { fills: [], strokes: [] }, // (what's finished, as Path2Ds, for a recorded clip: lib/markshape.js)
        moves: {}, // the parts that move once it's done, by id: {kind, pivot, box, phase} (lib/art.js artMotion)
        still: this.reduced, // (with reduced motion, nothing moves: in a clip either)
        size: { w: 0, h: 0 }, // (the drawing's size, for how far its parts move)
      },
      wraps: [], // each moving part's group on the screen: {id, node}
    };
  }

  /** The artist's SVG's viewBox (before any of its elements: what they're fitted into the box by) */
  artView(m, view) {
    if (m.art && !m.art.fit && view?.w > 0 && view?.h > 0) m.art.view = { x: +view.x || 0, y: +view.y || 0, w: +view.w, h: +view.h };
  }

  /** One element of the artist's drawing (lib/svgart.js), as it comes: its strokes and fill, timed after what the pen
   *  has still to draw (quicker when it's behind), and its ink on the screen. How many things it added. */
  artPush(m, el) {
    const a = m.art;
    if (!a?.live || !this.marks.includes(m)) return 0;
    a.fit ||= artFit(a.view, a.box);
    const { strokes, fill, mv } = artElement(el, a.fit, `${m.seed}:${a.n++}`);
    if (!strokes.length && !fill) return 0;
    const sh = a.shape;
    sh.size = { w: a.box.w, h: a.box.h };
    const rel = performance.now() - m.t0;
    // (the pen's behind: it draws quicker to catch up, so it's never far behind the artist)
    const behind = a.tEnd - Math.max(0, rel);
    const f = this.reduced ? 0 : behind > ART_BEHIND_MS ? clamp(ART_BEHIND_MS / behind, 0.22, 1) : 1;
    let t = Math.max(a.tEnd, rel, 0);
    const e = { fill: null, strokes: [], mv: null };
    if (mv) {
      // (a part that moves once it's done: what it's made of so far, to find its middle and its base)
      const g = (sh.moves[mv.id] ||= { kind: mv.kind, pivot: mv.pivot || null, box: null, phase: (mv.id * 2.399) % (Math.PI * 2) });
      for (const p of [...strokes.flatMap((st) => st.pts), ...(fill ? [[fill.box.x, fill.box.y], [fill.box.x + fill.box.w, fill.box.y + fill.box.h]] : [])]) {
        g.box = g.box ? { x0: Math.min(g.box.x0, p[0]), y0: Math.min(g.box.y0, p[1]), x1: Math.max(g.box.x1, p[0]), y1: Math.max(g.box.y1, p[1]) } : { x0: p[0], y0: p[1], x1: p[0], y1: p[1] };
      }
      e.mv = mv.id;
    }
    const add = (pts, pen, color, alpha, ghost, ms) => {
      if (a.last) t += artLiftMs(Math.hypot(pts[0][0] - a.last[0], pts[0][1] - a.last[1])) * f;
      const i = sh.strokes.length;
      sh.strokes.push(pts);
      sh.pens.push(pen);
      sh.colors.push(color);
      sh.alphas.push(alpha);
      sh.ghost.push(ghost);
      sh.times.push({ t0: t, t1: t + ms * f });
      t += ms * f;
      a.last = pts[pts.length - 1];
      return i;
    };
    for (const s of strokes) {
      const pts = pace(s.pts);
      e.strokes.push(add(pts, s.pen, s.color, s.alpha, false, artDrawMs(strokeLength(pts))));
    }
    if (fill) {
      let t0, t1;
      if (strokes.length) {
        // (coloured in as its outline closes)
        t0 = Math.max(0, t - 90 * f);
        t1 = t0 + 340 * Math.max(f, 0.4);
      } else {
        // (a shape with no outline: the pen scribbles across it and the colour floods in as it goes)
        const g = add(scribble(fill.box, `${m.seed}:${a.n}`), GHOST_PEN, null, 0, true, artFillMs(fill.box));
        ({ t0, t1 } = sh.times[g]);
      }
      e.fill = sh.fills.length;
      // (soft colour, not in a moving part, shimmers once it's done)
      sh.fills.push({ ...fill, t0, t1, shimmer: !mv && shimmers(fill, strokes.length > 0) });
    }
    a.tEnd = t;
    const ei = sh.els.length;
    sh.els.push(e);
    if (e.fill != null) sh.order.push({ f: e.fill, e: ei });
    for (const i of e.strokes) sh.order.push({ s: i, e: ei });
    sh.ms = Math.max(t, ...(e.fill != null ? [sh.fills[e.fill].t1] : []), sh.ms);
    sh.parts[0].to = sh.strokes.length;
    const made = this.artNode(m, e);
    for (const [i, node] of made) m.bodyPaths[i] = node;
    return strokes.length + (fill ? 1 : 0);
  }

  /** One element's ink on the screen, under what comes after it: its fill (unseen until it's coloured in), then its
   *  strokes (each drawn in by the pen); → [[stroke index, its paths]…] */
  artNode(m, e) {
    const sh = m.art.shape;
    // (a moving part's elements go in a group of their own, one after another as they were written, so it moves whole)
    let parent = m.body;
    if (e.mv != null) {
      const last = m.art.wraps[m.art.wraps.length - 1];
      if (last?.id === e.mv && last.node.parentNode === m.body && last.node === m.body.lastChild) parent = last.node;
      else {
        parent = el("g", { class: "mv" }, m.body);
        m.art.wraps.push({ id: e.mv, node: parent });
      }
    }
    const g = el("g", { class: "el" }, parent);
    if (e.fill != null) {
      const f = sh.fills[e.fill];
      f.node = el("path", { class: "art-fill", d: f.d, fill: f.color, "fill-rule": f.rule, opacity: "0" }, g);
      f.k = 0;
    }
    return e.strokes.map((i) => {
      const st = el("g", { class: "st own" }, g);
      st.style.setProperty("--c", sh.colors[i]);
      const ink = el("path", { class: "ink" }, st);
      if (sh.alphas[i] < 0.999) ink.setAttribute("opacity", sh.alphas[i].toFixed(3));
      return [i, { halo: null, ink, k: -1 }];
    });
  }

  /** All of the artist's drawing so far, on the screen again (a mark rebuilt) → the strokes' paths, by index */
  artDom(m) {
    m.art.wraps = [];
    const list = [];
    for (const e of m.art.shape.els) for (const [i, node] of this.artNode(m, e)) list[i] = node;
    return list;
  }

  /** The artist's drawing colouring in: each fill as far as it's come in `t` ms after the mark began (Infinity: all) */
  renderFills(m, t) {
    for (const f of m.art?.shape.fills || []) {
      if (!f.node) continue;
      const p = clamp((t - f.t0) / Math.max(1, f.t1 - f.t0), 0, 1);
      const k = p >= 1 ? 1 : Math.round(p * 24) / 24;
      if (k === f.k) continue;
      f.k = k;
      f.node.setAttribute("opacity", (f.alpha * k).toFixed(3));
    }
  }

  /** The artist's done (or gave up): the drawing ends once the pen's drawn what came; one that drew nothing goes.
   *  What was waiting for the pen is drawn after it. */
  artEnd(m) {
    const a = m.art;
    if (!a?.live) return;
    a.live = false;
    if (!this.marks.includes(m)) return;
    if (!a.shape.strokes.length && !a.shape.fills.length) {
      this.clear((x) => x === m);
      return;
    }
    const end = Math.max(a.tEnd, ...a.shape.fills.map((f) => f.t1));
    a.shape.ms = end;
    m.total = end;
    if (m.phases[0]) m.phases[0].t1 = end;
    this.repen();
  }

  /** When the pen's free again, and when each mark still waiting for it gets it (one after another, after what's
   *  being drawn; a drawing still coming holds up what's after it) */
  repen() {
    const now = performance.now();
    let free = now;
    for (const x of [...this.marks].sort((p, q) => p.id - q.id)) {
      if (x.drawn) continue;
      if (!Number.isFinite(x.t0)) {
        x.t0 = Number.isFinite(free) ? Math.max(now, free + HOP_MS) : Infinity;
        x.delay = x.t0 - now;
      }
      free = Math.max(free, x.t0 + x.total);
    }
    this.penFree = free;
  }

  /** Follow marks that were put on a frozen frame, from the frame `ref` was taken at (back to the live video) */
  follow(ref) {
    if (!this.tracker?.ready) return;
    for (const m of this.marks) {
      if (m.anchor) continue;
      m.anchor = this.tracker.anchor(ref, m.spec.x, m.spec.y, { float: !!m.spec.model });
    }
  }

  /** Stop following (freeze a frame): marks stay where they are on it */
  unfollow() {
    for (const m of this.marks) {
      if (m.anchor) this.tracker?.drop(m.anchor);
      m.anchor = null;
      m.u = m.spec.x;
      m.v = m.spec.y;
      m.conf = 1;
    }
  }

  /** Remove marks (all, or one step's), fading them out; `as: "done"` turns them green first */
  clear(filter = () => true, { as = "" } = {}) {
    const keep = [];
    for (const m of this.marks) {
      if (!filter(m)) {
        keep.push(m);
        continue;
      }
      if (m.anchor) this.tracker?.drop(m.anchor);
      for (const id of m.wrongSpots || []) this.tracker?.drop(id);
      // (an artist's drawing that's going: no more of it)
      if (m.art?.live) {
        m.art.live = false;
        m.art.cancel?.();
      }
      // (a 3D model: no more of it coming, and model3d.js lets it go)
      if (m.model3d) {
        m.model3d.live = false;
        m.model3d.cancel?.();
        this.onClear?.(m);
      }
      if (m.pin) this.ar?.drop(m.pin);
      if (as) {
        m.g.classList.add(as);
        m.pill?.classList.add(as);
      }
      m.g.classList.add("leaving");
      m.pill?.classList.add("leaving");
      m.edge?.remove();
      m.leader?.remove();
      setTimeout(() => {
        m.g.remove();
        m.pill?.remove();
      }, as ? 900 : 320);
    }
    this.marks = keep;
    // (what's gone isn't waiting for the pen)
    this.repen();
  }

  setDim(on) {
    this.dim = on;
    this.svg.classList.toggle("dim", on);
    this.labels.classList.toggle("dim", on);
  }

  // ---------------------------------------------------------------- building

  /** The target's box on the screen, relative to the mark's point (its centre offset, and its size), in px */
  targetBox(m, map) {
    const s = m.scale || 1;
    const box = m.spec.box;
    const [bw, bh] = box ? screenSize(map, box[2] - box[0], box[3] - box[1]) : screenSize(map, m.spec.w || 0, m.spec.h || 0);
    const [ox, oy] = box ? screenSize(map, (box[0] + box[2]) / 2 - m.spec.x, (box[1] + box[3]) / 2 - m.spec.y) : [0, 0];
    return { ox: ox * s, oy: oy * s, w: bw * s, h: bh * s };
  }

  /** A circle or box's size on screen: the target's box, kept readable at any distance */
  shapeSize(m, map) {
    const t = this.targetBox(m, map);
    const w = t.w || screenSize(map, 0.07, 0)[0], h = t.h || screenSize(map, 0, 0.07)[1];
    return { w: clamp(w, SIZE.min, map.W * SIZE.maxW), h: clamp(h, SIZE.min, map.H * SIZE.maxH) };
  }

  /** An arrow's fit to its target: its tip clear of the target's box, its length in proportion */
  arrowFit(m, map) {
    const t = this.targetBox(m, map);
    const size = Math.max(t.w, t.h);
    const gap = clamp(size / 2 + 6, 10, 48);
    return { gap, length: clamp(Math.max(arrowLength(map.W, map.H), gap + 56), 64, 150), size };
  }

  /** The mark: its shape (round its target at (0, 0), in screen pixels), handwriting, leader line and edge arrow */
  build(m) {
    const map = this.map();
    const g = el("g", { class: `mark mark-${m.kind}`, "data-id": m.id, "data-state": "ok", "data-step": m.step }, this.layer);
    m.g = g;
    m.seed = `${m.id}:${m.label}`;
    m.body = el("g", { class: "body" }, g);
    if (m.label || m.num) {
      const pill = document.createElement("div");
      pill.className = m.kind === "note" ? `pill hand note${m.spec.tag ? " tag" : ""}` : "pill hand";
      this.labels.appendChild(pill);
      m.pill = pill;
      this.fillPill(m);
      if (m.kind !== "note") {
        m.leader = el("g", { class: "leader" }, this.leaders);
        el("path", { class: "halo" }, m.leader);
        el("path", { class: "line" }, m.leader);
      }
    }
    this.shape(m, map);
    const edge = el("g", { class: "edge" }, this.edges);
    el("path", { d: "M0 -11 L13 0 L0 11 Z", class: "edge-tri" }, edge);
    m.edge = edge;
  }

  /** The handwriting: a span a letter (and the step's number first, circled), each uncovered as the pen writes it */
  fillPill(m, written = false) {
    m.pill.textContent = "";
    const add = (text, cls, parent = m.pill) => {
      const s = document.createElement("span");
      s.className = cls;
      s.textContent = text;
      if (!written && !this.reduced) s.style.opacity = "0";
      parent.appendChild(s);
      return s;
    };
    if (m.num) add(String(m.num), "g num");
    // (a word's letters kept together, so a note wraps only between words)
    m.label.split(/(\s+)/).forEach((part) => {
      if (!part) return;
      if (/^\s+$/.test(part)) return add(" ", "g sp");
      const word = document.createElement("span");
      word.className = "w";
      m.pill.appendChild(word);
      for (const ch of part) add(ch, "g", word);
    });
    m.glyphs = [...m.pill.querySelectorAll(".g")];
    m.writer = null;
    m.pill.classList.toggle("only-num", !m.label);
  }

  /** (Re)draw the shape's strokes and its action glyph, fitted to the target as it is now; and when each part of it
   *  is drawn: its strokes, its glyph and its label (a note: its words, then the arrow to its thing) */
  shape(m, map) {
    const action = m.spec.action || "";
    if (m.kind === "arrow") {
      const fit = this.arrowFit(m, map);
      const angle = m.angle ?? this.inAngle(m, map, fit.length);
      m.shape = markShape("arrow", { seed: m.seed, angle, length: fit.length, gap: fit.gap, w: fit.size, h: fit.size, action });
      m.angle = m.shape.angle;
      m.tail = m.shape.tail;
      m.built = { w: fit.size, h: fit.size };
    } else if (m.kind === "note" && m.spec.plain) {
      // (a label: the words right on the spot, no arrow)
      m.noteOff = [0, 0];
      m.angle = -Math.PI / 2;
      m.tail = [0, 0];
      m.shape = { kind: "note", strokes: [], pens: [], times: [], ms: 0, dot: false, tail: [0, 0], angle: m.angle };
      m.built = { w: 0, h: 0 };
    } else if (m.kind === "note") {
      // the words where there's room near it, an arrow from them to it; a label (one of several put up at once:
      // addTags), where they were laid out together, with a thin line to a dot on its thing
      m.noteOff ||= m.spec.off ? [...m.spec.off] : this.noteSpot(m, map);
      const d = Math.hypot(m.noteOff[0], m.noteOff[1]);
      const reachOut = this.noteReach(m, m.noteOff);
      m.angle = Math.atan2(m.noteOff[1], m.noteOff[0]);
      m.shape = m.spec.tag
        ? markShape("leader", { seed: m.seed, angle: m.angle, length: Math.max(12, d - reachOut + 2), gap: 4.4 })
        : markShape("arrow", { seed: m.seed, angle: m.angle, length: Math.max(30, d - reachOut), gap: 10, w: 0, h: 0 });
      m.tail = m.shape.tail;
      m.built = { w: 0, h: 0 };
    } else if (m.kind === "sketch" && m.model3d) {
      // (a 3D model: no ink of its own, model3d.js draws it in its square)
      m.shape = { kind: "sketch", strokes: [], pens: [], times: [], colors: [], ms: 0, dot: false, parts: [] };
      m.sketchScale ||= m.scale || 1;
      m.built = { w: 1, h: 1 };
    } else if (m.kind === "sketch" && m.art) {
      // the artist's drawing: what's come of it so far (artPush adds the rest as it comes)
      m.shape = m.art.shape;
      m.sketchScale ||= m.scale || 1;
      m.built = { w: 1, h: 1 };
    } else if (m.kind === "sketch") {
      // (its points, in pixels round the first one, as they are on the screen now)
      const [ax, ay] = toScreen(map, m.spec.x, m.spec.y);
      const shapes = (m.spec.shapes || []).map((sh) => ({ ...sh, points: (sh.points || []).map(([u, v]) => { const [x, y] = toScreen(map, u, v); return [x - ax, y - ay]; }) }));
      m.shape = { kind: "sketch", ...sketchShape(shapes, m.seed), dot: false };
      m.sketchScale = m.scale || 1;
      m.built = { w: 1, h: 1 };
    } else {
      m.built = this.shapeSize(m, map);
      // (round the thing's own outline, when there is one: setOutline; grown or shrunk with it since)
      const k = m.outline ? (m.scale || 1) / m.outline.scale : 0;
      const outline = k ? m.outline.pts.map(([x, y]) => [x * k, y * k]) : null;
      m.shape = markShape(m.kind, { seed: m.seed, w: m.built.w, h: m.built.h, action, outline });
    }
    m.body.textContent = "";
    m.act?.remove();
    const paths = (parent, shape) => shape.strokes.map((pts, i) => {
      const hl = !!shape.pens[i].highlight;
      const g = el("g", { class: hl ? "st hl" : "st" }, parent);
      return { halo: hl ? null : el("path", { class: "halo" }, g), ink: el("path", { class: "ink" }, g), k: -1 };
    });
    m.bodyPaths = m.shape.art ? this.artDom(m) : paths(m.body, m.shape);
    // (a stroke with a colour of its own: a pink heart, your finger's ink)
    if (!m.shape.art) m.shape.colors?.forEach((c, i) => {
      if (!c || !m.bodyPaths[i]) return;
      const g = m.bodyPaths[i].ink.parentNode;
      g.style.setProperty("--c", c);
      g.classList.add("own");
    });
    if (m.kind === "arrow") {
      // the target's dot and its ring
      m.ring = el("circle", { class: "ring", r: 13 }, m.body);
      m.dot = el("circle", { class: "dot", r: 4.5 }, m.body);
    } else if (m.spec.tag) {
      // (a label's line ends in a small ring on its thing: "this spot", without covering it)
      m.dot = el("g", { class: "dot tagdot" }, m.body);
      el("circle", { class: "h", r: 3.6 }, m.dot);
      el("circle", { class: "i", r: 3.6 }, m.dot);
    }
    const act = m.shape.action;
    if (act?.strokes.length) {
      m.act = el("g", { class: `act act-${act.name}` }, m.g);
      m.actPaths = paths(m.act, act);
    } else {
      m.act = null;
      m.actPaths = [];
    }
    m.g.dataset.action = act?.name || "";
    // what's drawn when
    const phases = [];
    let t = 0;
    const ink = (which, shape) => {
      if (!shape?.strokes.length) return;
      phases.push({ type: "ink", which, shape, t0: t, t1: t + shape.ms });
      t += shape.ms + GAP_MS;
    };
    const write = () => {
      if (!m.glyphs?.length) return;
      const ms = writeMs(m.glyphs.length);
      phases.push({ type: "write", t0: t, t1: t + ms });
      t += ms + GAP_MS;
    };
    if (m.shape.art) {
      // (the artist's: one phase, as long as what's come so far; open-ended while more's coming)
      const end = m.art.live ? Infinity : m.shape.ms;
      phases.push({ type: "ink", which: "body", shape: m.shape, t0: 0, t1: end });
      t = end + GAP_MS;
    } else if (m.kind === "note") {
      write();
      ink("body", m.shape);
    } else {
      ink("body", m.shape);
      ink("act", act);
      write();
    }
    m.phases = phases;
    m.total = Math.max(0, t - GAP_MS);
    // (a mark redrawn after it was drawn, or with reduced motion: all at once)
    if (m.drawn || (this.reduced && !m.art?.live)) {
      this.renderInk(m, Infinity);
      if (m.art) this.renderFills(m, Infinity);
      m.dot?.classList.add("on");
      m.g.classList.add("drawn");
    }
    // how far the drawing reaches round its target (its label goes outside it; the artist's: the box it goes in)
    const pts = [...m.shape.strokes, ...(act?.strokes || [])].flat();
    const ab = m.art?.box || m.model3d?.box;
    m.extent = ab ? { x0: ab.x, y0: ab.y, x1: ab.x + ab.w, y1: ab.y + ab.h } : pts.length
      ? { x0: Math.min(...pts.map((p) => p[0])), y0: Math.min(...pts.map((p) => p[1])), x1: Math.max(...pts.map((p) => p[0])), y1: Math.max(...pts.map((p) => p[1])) }
      : { x0: -20, y0: -20, x1: 20, y1: 20 };
  }

  /** Where a note's words go: away from its thing, on the side with the most room: on the screen's clear part, off
   *  other marks, their labels and their arrows */
  noteSpot(m, map) {
    const safe = this.safe();
    const [sx, sy] = toScreen(map, m.u, m.v);
    const pw = m.pill?.offsetWidth || 120, ph = m.pill?.offsetHeight || 30;
    const tries = [];
    for (const D of [80 + pw * 0.3, 120 + pw * 0.35]) {
      for (let k = 0; k < 8; k++) {
        const a = -Math.PI / 2 + (k * Math.PI) / 4;
        tries.push([Math.cos(a) * D, Math.sin(a) * D * 0.85]);
      }
    }
    const busy = [];
    for (const o of this.marks) {
      if (o === m || !o.shown) continue;
      busy.push({ x: o.shown[0] - 24, y: o.shown[1] - 24, w: 48, h: 48 });
      const tl = o.tail && xf(o.M, o.tail[0], o.tail[1]);
      if (tl) busy.push({ x: o.shown[0] + Math.min(0, tl[0]) - 10, y: o.shown[1] + Math.min(0, tl[1]) - 10, w: Math.abs(tl[0]) + 20, h: Math.abs(tl[1]) + 20 });
      if (o.pill && o.pillAt) busy.push({ x: o.pillAt[0] - 6, y: o.pillAt[1] - 6, w: o.pill.offsetWidth + 12, h: o.pill.offsetHeight + 12 });
      const e = o.kind === "sketch" && (o.sext || o.extent);
      if (e) busy.push({ x: o.shown[0] + e.x0, y: o.shown[1] + e.y0, w: e.x1 - e.x0, h: e.y1 - e.y0 });
    }
    const score = ([dx, dy]) => {
      const x = sx + dx - pw / 2, y = sy + dy - ph / 2;
      const out = Math.max(0, 8 - x) + Math.max(0, x + pw - (map.W - 8)) + Math.max(0, safe.top + 8 - y) + Math.max(0, y + ph - (map.H - safe.bottom - 8));
      const hit = busy.reduce((s, b) => s + Math.max(0, Math.min(x + pw, b.x + b.w) - Math.max(x, b.x)) * Math.max(0, Math.min(y + ph, b.y + b.h) - Math.max(y, b.y)), 0);
      return out * 40 + hit + Math.hypot(dx, dy) * 0.2 + (dy > 0 ? 20 : 0);
    };
    return tries.reduce((best, t) => (score(t) < score(best) ? t : best));
  }

  /** How far from a note's centre its arrow starts (the edge of its words, towards its thing) */
  noteReach(m, off) {
    const pw = (m.pill?.offsetWidth || 120) / 2 + 6, ph = (m.pill?.offsetHeight || 30) / 2 + 6;
    const d = Math.hypot(off[0], off[1]) || 1;
    const [ux, uy] = [Math.abs(off[0]) / d, Math.abs(off[1]) / d];
    return Math.min(ux ? pw / ux : Infinity, uy ? ph / uy : Infinity);
  }

  /** Refit a mark when the thing on screen has grown or shrunk (the phone moved closer or away), or it was moved */
  resize(m, map) {
    if (!m.built) return this.shape(m, map);
    if (m.kind === "note" || m.kind === "sketch") return;
    const s = m.kind === "arrow" ? this.arrowFit(m, map) : this.shapeSize(m, map);
    const [w, h] = m.kind === "arrow" ? [s.size, s.size] : [s.w, s.h];
    const tol = m.kind === "arrow" ? 0.35 : 0.12;
    if (Math.abs(w / (m.built.w || 1) - 1) < tol && Math.abs(h / (m.built.h || 1) - 1) < tol) return;
    this.shape(m, map);
  }

  /** The direction an arrow comes in from: where the picture round the target is emptiest, its tail on screen */
  inAngle(m, map, L) {
    const safe = this.safe();
    let src = null;
    if (this.tracker?.gray && this.tracker.tw && m.anchor) src = { gray: this.tracker.gray, w: this.tracker.tw, h: this.tracker.th };
    else if (this.gray) src = this.gray();
    const w = src?.w || 100, h = src?.h || 100;
    const k = w / (map.iw * map.scale); // image pixels (of `src`) per screen pixel
    const [u0, v0] = toImage(map, 16, safe.top + 16);
    const [u1, v1] = toImage(map, map.W - 16, map.H - safe.bottom - 16);
    const avoid = this.marks.filter((o) => o !== m && o.shown).map((o) => {
      const tl = o.tail ? xf(o.M, o.tail[0], o.tail[1]) : [0, 0];
      const [u, v] = toImage(map, o.shown[0] + tl[0], o.shown[1] + tl[1]);
      return [u * w, v * h];
    });
    // (room for the label beyond the tail: about half its width, more for a long one)
    const room = 30 + Math.min(70, (m.label || "").length * 5);
    return emptiestSide(src?.gray || null, w, h, m.u * w, m.v * h, 24 * k, L * k, {
      bounds: [u0 * w, v0 * h, u1 * w, v1 * h],
      avoid,
      reach: (L + room) * k,
    });
  }

  // ---------------------------------------------------------------- drawing: the pen

  /** The ink of a mark's strokes as far as they're drawn `t` ms after it began (Infinity: all) */
  renderInk(m, t) {
    for (const ph of m.phases) {
      if (ph.type !== "ink") continue;
      const list = ph.which === "body" ? m.bodyPaths : m.actPaths;
      const prog = progressAt(ph.shape.times, t - ph.t0);
      ph.shape.strokes.forEach((pts, i) => {
        const p = prog[i];
        const key = p >= 1 ? 1 : Math.round(p * 80) / 80;
        const el = list[i];
        if (!el || el.k === key) return;
        el.k = key;
        const d = p > 0 ? inkPath(pts, ph.shape.pens[i], p) : "";
        el.ink.setAttribute("d", d);
        el.halo?.setAttribute("d", d);
      });
    }
  }

  /** A mark's handwriting as far as it's written at `k` (0 to 1); where the pen is on it, in px from the label's
   *  top left */
  renderWrite(m, k) {
    const gl = m.glyphs || [];
    if (!gl.length) return null;
    if (!m.writer) {
      m.writer = writer(gl.map((s, i) => {
        const next = gl[i + 1];
        return { ink: s.classList.contains("sp") ? 0.5 : s.offsetWidth || 8, lift: next ? Math.max(0, next.offsetLeft - (s.offsetLeft + s.offsetWidth)) + 4 : 0 };
      }));
    }
    if (k >= 1) {
      for (const s of gl) {
        s.style.opacity = "";
        s.style.clipPath = "";
      }
      return null;
    }
    const w = m.writer(k);
    gl.forEach((s, i) => {
      if (i < w.i) {
        s.style.opacity = "";
        s.style.clipPath = "";
      } else if (i === w.i) {
        s.style.opacity = "";
        s.style.clipPath = w.lift >= 0 ? "" : `inset(-40% ${((1 - w.r) * 100).toFixed(1)}% -40% -20%)`;
      } else s.style.opacity = "0";
    });
    const s = gl[w.i];
    const next = gl[w.i + 1];
    const x = w.lift >= 0 && next ? s.offsetLeft + s.offsetWidth + (next.offsetLeft - s.offsetLeft - s.offsetWidth) * w.lift : s.offsetLeft + s.offsetWidth * w.r;
    return [x, s.offsetTop + s.offsetHeight * 0.72];
  }

  /** Where the pen is on a mark `t` ms after it began, on the screen (and whether it's writing); null once it's done */
  tipOf(m, t) {
    const [sx, sy] = m.shown;
    const label = () => (m.pillAt ? [m.pillAt[0], m.pillAt[1]] : [sx, sy]);
    for (const ph of m.phases) {
      if (t > ph.t1) continue;
      const k = clamp((t - ph.t0) / Math.max(1, ph.t1 - ph.t0), 0, 1);
      if (ph.type === "write") {
        const [lx, ly] = label();
        const at = this.renderWrite(m, k) || [0, 0];
        return { at: [lx + at[0], ly + at[1]], writing: true };
      }
      // the stroke under way (or, between two, on its way from one to the next)
      const local = t - ph.t0;
      const times = ph.shape.times;
      // (the artist's drawing, before its first stroke: in the middle of where it goes)
      if (!times.length) {
        const b = m.art?.box;
        const q = b ? xf(m.M, b.x + b.w / 2, b.y + b.h / 2) : [0, 0];
        return { at: [sx + q[0], sy + q[1]], writing: false, waiting: true };
      }
      let i = times.findIndex((s) => local <= s.t1);
      if (i < 0) {
        // (the artist's drawing, with more to come: where the pen lifted last)
        if (ph.shape.art && m.art?.live) {
          const q = xf(m.M, ...tipAt(ph.shape.strokes[times.length - 1], 1));
          return { at: [sx + q[0], sy + q[1]], writing: false, waiting: true };
        }
        i = times.length - 1;
      }
      const s = times[i];
      let p;
      if (local < s.t0 && i > 0) {
        const a = tipAt(ph.shape.strokes[i - 1], 1), b = ph.shape.strokes[i][0];
        const f = (local - times[i - 1].t1) / Math.max(1, s.t0 - times[i - 1].t1);
        p = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      } else p = tipAt(ph.shape.strokes[i], clamp((local - s.t0) / Math.max(1, s.t1 - s.t0), 0, 1));
      const q = xf(m.M, p[0], p[1]);
      return { at: [sx + q[0], sy + q[1]], writing: false };
    }
    return null;
  }

  // ---------------------------------------------------------------- the spotlight

  buildSpot() {
    const g = el("g", { class: "spot", "aria-hidden": "true" }, this.svg);
    return {
      g,
      dim: el("rect", { class: "spot-dim" }, g),
      f1: el("rect", { class: "spot-feather f1" }, g),
      f2: el("rect", { class: "spot-feather f2" }, g),
      glow: el("rect", { class: "spot-glow" }, g),
      edge: el("rect", { class: "spot-edge" }, g),
      on: false,
      box: null,
    };
  }

  /** Dim everything but the focused step's first target: a soft rounded cutout with a glowing edge */
  placeSpot(map) {
    const sp = this.spot;
    const m = this.marks.find((x) => x.step === this.focusStep && x.shown && (x.kind === "arrow" || x.kind === "circle" || x.kind === "box"));
    const show = !!m && m.state === "ok" && !this.dim;
    if (show !== sp.on) {
      sp.on = show;
      sp.g.classList.toggle("on", show);
    }
    if (!m) return;
    const t = this.targetBox(m, map);
    const pad = 12;
    const w = clamp(Math.max(t.w, 28) + pad * 2, 48, map.W * 0.85), h = clamp(Math.max(t.h, 28) + pad * 2, 48, map.H * 0.6);
    // (the hole is on the surface too: turned and tilted with the mark's drawing)
    const M = m.xf;
    const [ox, oy] = xf(M, t.ox, t.oy);
    const cx = m.shown[0] + ox, cy = m.shown[1] + oy;
    const x = -w / 2, y = -h / 2, r = Math.min(26, Math.min(w, h) / 2);
    const S = Math.max(map.W, map.H) * 3;
    const tr = svgMatrix(M, cx, cy);
    const rect = (n, inset) => {
      n.setAttribute("x", f1(x + inset));
      n.setAttribute("y", f1(y + inset));
      n.setAttribute("width", f1(Math.max(1, w - inset * 2)));
      n.setAttribute("height", f1(Math.max(1, h - inset * 2)));
      n.setAttribute("rx", f1(Math.max(0, r - inset)));
      n.setAttribute("transform", tr);
    };
    // (the dark is one huge stroke round the hole: no mask to redraw every frame)
    rect(sp.dim, -S / 2);
    sp.dim.setAttribute("stroke-width", f1(S));
    rect(sp.f1, 3);
    rect(sp.f2, 8);
    rect(sp.glow, 0);
    rect(sp.edge, 0);
    sp.g.dataset.tone = m.wrong ? "wrong" : "";
    const bb = xfBox(M, { x0: x, y0: y, x1: -x, y1: -y });
    sp.box = { x: cx + bb.x0, y: cy + bb.y0, w: bb.x1 - bb.x0, h: bb.y1 - bb.y0, cx, cy, hw: w, hh: h, r, M };
  }

  // ---------------------------------------------------------------- every frame

  /** Called every animation frame */
  frame(now = performance.now()) {
    const dt = Math.min(100, now - this.last);
    this.last = now;
    const map = this.map();
    this.pen = null;
    if (!this.marks.length) {
      if (this.spot.on) this.placeSpot(map);
      return;
    }
    const safe = this.safe();
    const pills = [];
    for (const m of [...this.marks].sort((a, b) => a.t0 - b.t0)) {
      if (m.pin) this.updatePin(m, map);
      else if (m.anchor) {
        const a = this.tracker.get(m.anchor);
        if (a) {
          m.u = a.u;
          m.v = a.v;
          m.scale = a.scale;
          m.conf = a.conf;
          m.unsure = a.sure === false;
        } else {
          m.conf = 0; // the tracker started over (a camera change): keep it where it was, faded
          m.unsure = false;
        }
      }
      // (found again after it was unsure: straight to where it is, not gliding there across the screen)
      if (m.unsure) m.shown = null;
      this.spring(m, toScreen(map, m.u, m.v), dt);
      const [sx, sy] = m.shown;
      // the surface under it: its drawing turns and tilts with the thing (eased, so the tracker's jitter doesn't show)
      // (when the tracker can't say, it keeps the turn it had rather than swinging back flat)
      const J = m.anchor ? this.tracker.surface?.(m.anchor) : null;
      const target = J ? surfaceMatrix(J, SURFACE) : m.anchor ? m.xf : IDENTITY;
      if (this.reduced) m.xf = target;
      else m.xf = ease(m.xf, target, 1 - Math.exp(-dt / SURFACE.followMs)) || m.xf;
      m.M = scaled(m.xf, m.kind === "sketch" ? (m.scale || 1) / (m.sketchScale || 1) : 1);
      m.sext = m.extent ? xfBox(m.M, m.extent) : null;
      // off screen, or under the step card / the top bar: point to it from the edge of the clear area instead (a
      // sketch: only when all of it is)
      const out = (x, y) => x < 6 || x > map.W - 6 || y < safe.top - 4 || y > map.H - safe.bottom + 4;
      const e = m.sext;
      const off = m.kind === "sketch" && e
        ? out(sx + e.x0, sy + e.y0) && out(sx + e.x1, sy + e.y1) && out(sx + e.x0, sy + e.y1) && out(sx + e.x1, sy + e.y0) && out(sx + (e.x0 + e.x1) / 2, sy + (e.y0 + e.y1) / 2)
        : out(sx, sy);
      // (only what points at a step's target is "lost" and looked for: a drawing, a note or a label on something plain
      // has few points of its own to follow, and the scene's motion carries it fine)
      const pointer = m.kind === "arrow" || m.kind === "circle" || m.kind === "box";
      const lost = (m.anchor || m.pin) && pointer ? m.conf < LOST_CONF : false;
      // unsure: tracking broke and its place hasn't been seen again: hidden (not left on the glass over whatever's
      // there now), back when it's found
      const state = m.unsure ? "unsure" : off ? "off" : lost ? "lost" : "ok";
      if (state !== m.state) {
        m.state = state;
        m.g.dataset.state = state;
        m.g.classList.toggle("finding", state === "lost");
        m.g.classList.toggle("off", state === "off");
        m.g.classList.toggle("unsure", state === "unsure");
        m.pill?.classList.toggle("finding", state === "lost");
        m.pill?.classList.toggle("off", state === "off");
        m.pill?.classList.toggle("unsure", state === "unsure");
        m.edge.classList.toggle("on", state === "off" && m.kind !== "sketch");
        if (state === "unsure") m.unsureSince = now;
      }
      const wrong = m.step > 0 && m.step === this.wrongStep;
      if (wrong !== !!m.wrong) {
        m.wrong = wrong;
        m.g.classList.toggle("wrong", wrong);
        m.pill?.classList.toggle("wrong", wrong);
        m.edge.classList.toggle("wrong", wrong);
      }
      // (lost, or unsure for a while without its place turning up again: what it points at is looked for afresh)
      const looking = (lost && !off) || (m.unsure && pointer && now - (m.unsureSince || now) > UNSURE_REPOINT_MS);
      if (looking) {
        if (!m.lostSince) m.lostSince = now;
        if (now - m.lostSince > REPOINT_AFTER_MS && now - m.lastRepoint > REPOINT_EVERY_MS) {
          m.lastRepoint = now;
          this.onLost?.(m);
        }
      } else m.lostSince = 0;
      m.g.setAttribute("transform", svgMatrix(m.M, sx, sy));
      m.g.dataset.turn = ((turnOf(m.xf) * 180) / Math.PI).toFixed(1);
      m.g.dataset.sx = f1(sx);
      m.g.dataset.sy = f1(sy);
      m.g.dataset.conf = m.conf.toFixed(2);
      this.resize(m, map);
      if (off) {
        // an arrow at the edge, pointing to where it is
        const ex = clamp(sx, 22, map.W - 22), ey = clamp(sy, safe.top + 22, map.H - safe.bottom - 22);
        const ang = Math.atan2(sy - ey, sx - ex);
        m.edge.setAttribute("transform", `translate(${f1(ex)} ${f1(ey)}) rotate(${f1((ang * 180) / Math.PI)})`);
        m.edgeAt = [ex, ey, ang];
      }
      if (m.pill) pills.push(m.kind === "note" ? this.placeNote(m, map) : this.placePill(m, map, safe, pills));
      // drawing: the pen on it, or the mark done
      if (!m.drawn) {
        const t = now - m.t0;
        if (t >= m.total) {
          m.drawn = true;
          m.g.classList.add("drawn");
          this.renderInk(m, Infinity);
          this.renderWrite(m, 1);
          m.dot?.classList.add("on");
          if (m.art) {
            // (the artist's drawing, finished: a glow across it, and the buddy's pleased)
            this.renderFills(m, Infinity);
            m.g.classList.add("art-done");
            this.onArtDone?.(m);
          }
        } else if (t >= 0) {
          m.inked = true;
          this.renderInk(m, t);
          if (m.art) this.renderFills(m, t);
          if (t > (m.phases[0]?.t1 ?? 0) * 0.5) m.dot?.classList.add("on");
          if (!this.pen) {
            // (between the artist's strokes, waiting for the next: hovering by where it lifted, thinking)
            const tip = this.tipOf(m, t);
            this.pen = tip?.waiting ? { at: tip.at, mark: m, coming: true, inMs: 0, waiting: true } : { ...tip, mark: m };
          }
        } else if (!this.pen) {
          // coming: the pen's on its way to where it starts
          const first = m.phases[0];
          const at = first?.type === "write" ? (m.pillAt ? [m.pillAt[0], m.pillAt[1] + (m.pill?.offsetHeight || 20) * 0.7] : [sx, sy]) : this.tipOf(m, 0)?.at || [sx, sy];
          this.pen = { at, mark: m, coming: true, inMs: -t };
        }
      } else this.animate(m, now);
    }
    this.placeSpot(map);
  }

  /** Move a mark's on-screen position towards where it should be, on a critically damped spring; moves smaller than a
   *  pixel or so (the tracker's jitter) are ignored. With reduced motion it's just there. */
  spring(m, [tx, ty], dt) {
    if (!m.shown || this.reduced) {
      m.shown = [tx, ty];
      m.aim = [tx, ty];
      m.vel = [0, 0];
      return;
    }
    const d = Math.hypot(tx - m.aim[0], ty - m.aim[1]);
    if (d > SPRING.deadband) {
      const k = (d - SPRING.deadband) / d;
      m.aim[0] += (tx - m.aim[0]) * k;
      m.aim[1] += (ty - m.aim[1]) * k;
    }
    for (let left = dt / 1000; left > 1e-6; left -= 0.008) {
      const h = Math.min(0.008, left);
      for (const i of [0, 1]) {
        const a = SPRING.k * (m.aim[i] - m.shown[i]) - SPRING.c * m.vel[i];
        m.vel[i] += a * h;
        m.shown[i] += m.vel[i] * h;
      }
    }
  }

  /** The artist's drawing, come alive once it's drawn (lib/art.js): its moving parts move, its soft colour shimmers */
  artAnimate(m, now) {
    const sh = m.art.shape;
    const t = now - (m.t0 + m.total);
    for (const w of m.art.wraps) {
      const mv = sh.moves[w.id];
      if (!mv) continue;
      movePivot(mv);
      const { m: M, alpha } = artMotion(mv, t, sh.size);
      w.node.setAttribute("transform", `matrix(${M.map((v) => v.toFixed(4)).join(" ")})`);
      if (alpha != null) w.node.setAttribute("opacity", alpha.toFixed(3));
    }
    sh.fills.forEach((f, i) => {
      if (!f.node || !f.shimmer) return;
      f.node.setAttribute("opacity", (f.alpha * artShimmer(t, i)).toFixed(3));
    });
  }

  /** The action glyph's motion (or the arrow's own, for "plug"), once it's drawn; the artist's drawing come alive */
  animate(m, now) {
    if (m.art && !this.reduced) return this.artAnimate(m, now);
    const act = m.shape?.action;
    if (!act?.motion || this.reduced) return;
    const mo = actionMotion(act, now - m.t0 - m.total);
    const target = act.strokes.length ? m.act : m.body;
    if (!mo || !target) return;
    target.setAttribute("transform", `translate(${f1(mo.dx)} ${f1(mo.dy)}) rotate(${f1(mo.rotate)}) scale(${mo.scale.toFixed(3)})`);
    if (act.motion === "pulse") target.setAttribute("opacity", mo.opacity.toFixed(2));
  }

  /** An AR mark: where its pin in the world is on the screen now (in AR mode the "image" is the screen itself) */
  updatePin(m, map) {
    const p = this.ar?.project(m.pin, map.W, map.H);
    if (!p) {
      m.conf = 0;
      return;
    }
    if (p.inFront) {
      m.u = p.x / map.W;
      m.v = p.y / map.H;
    } else {
      // behind the phone: off the bottom of the screen
      m.u = 0.5;
      m.v = 1.6;
    }
    m.conf = p.conf;
    m.pinState = p.state;
  }

  /** A note's words: where they were put, by its thing (kept on the clear part of the screen) */
  placeNote(m, map) {
    const safe = this.safe();
    const pw = m.pill.offsetWidth || 120, ph = m.pill.offsetHeight || 30;
    const [sx, sy] = m.shown;
    // (the words stay upright, where they were written on the surface: their arrow is drawn through the same turn)
    const off = xf(m.M, ...(m.noteOff || [0, -80]));
    const x = clamp(sx + off[0] - pw / 2, 8, map.W - pw - 8), y = clamp(sy + off[1] - ph / 2, safe.top + 6, map.H - safe.bottom - ph - 6);
    m.pill.style.transform = `translate(${f1(x)}px, ${f1(y)}px)`;
    m.pillAt = [x, y];
    return { x, y, w: pw, h: ph };
  }

  /** Put a mark's label where there's most room: beyond an arrow's tail, or on the clearest side of a loop; never off
   *  the clear part of the screen (under the card or the top bar), not on another label; with a leader line when it
   *  had to move away from its mark. Returns its rectangle. */
  placePill(m, map, safe, others) {
    const [sx, sy] = m.shown;
    const pw = m.pill.offsetWidth || 80, ph = m.pill.offsetHeight || 28;
    const area = { x0: 8, y0: safe.top + 6, x1: map.W - 8, y1: map.H - safe.bottom - 6 };
    const fit = (x, y) => [clamp(x, area.x0, area.x1 - pw), clamp(y, area.y0, area.y1 - ph)];
    const overlap = (x, y) => others.reduce((s, o) => s + Math.max(0, Math.min(x + pw, o.x + o.w) - Math.max(x, o.x)) * Math.max(0, Math.min(y + ph, o.y + o.h) - Math.max(y, o.y)), 0);
    let x, y, from;
    if (m.state === "off" && m.edgeAt) {
      // beside the arrow at the edge, on the side away from it
      const [ex, ey, ang] = m.edgeAt;
      [x, y] = fit(ex - Math.cos(ang) * (pw / 2 + 20) - pw / 2, ey - Math.sin(ang) * (ph / 2 + 16) - ph / 2);
      from = null;
    } else if (m.kind === "arrow") {
      // beyond its tail, as the arrow is on the screen now (turned with the surface)
      const tl = xf(m.M, m.tail[0], m.tail[1]);
      const len = Math.hypot(tl[0], tl[1]) || 1;
      const L = len + 6;
      const dx = tl[0] / len, dy = tl[1] / len;
      [x, y] = fit(sx + dx * L + (dx * pw) / 2 - pw / 2, sy + dy * L + (dy * ph) / 2 - ph / 2);
      // (out of another label's way, along the arrow's line)
      for (let i = 0; i < 4 && overlap(x, y) > 0; i++) [x, y] = fit(x + dx * (ph + 4), y + dy * (ph + 4));
      from = [sx + tl[0], sy + tl[1]];
    } else {
      // the side of the loop with the most room (and no other label), kept unless another is clearly better; outside
      // everything drawn round the target, its action glyph too
      const e = m.sext || m.extent || { x0: -20, y0: -20, x1: 20, y1: 20 };
      const g = 4;
      const sides = {
        above: [sx - pw / 2, sy + e.y0 - g - ph, [sx, sy + e.y0 + 4]],
        below: [sx - pw / 2, sy + e.y1 + g, [sx, sy + e.y1 - 4]],
        right: [sx + e.x1 + g, sy - ph / 2, [sx + e.x1 - 4, sy]],
        left: [sx + e.x0 - g - pw, sy - ph / 2, [sx + e.x0 + 4, sy]],
      };
      const score = (k) => {
        const [x0, y0] = sides[k];
        const [cx, cy] = fit(x0, y0);
        return Math.hypot(cx - x0, cy - y0) * 3 + overlap(cx, cy) / 20 + (k === "above" ? 0 : k === "below" ? 4 : 8);
      };
      let side = m.pillSide || "above";
      for (const k of Object.keys(sides)) if (score(k) + 6 < score(side)) side = k;
      m.pillSide = side;
      [x, y] = fit(sides[side][0], sides[side][1]);
      from = sides[side][2];
    }
    m.pill.style.transform = `translate(${f1(x)}px, ${f1(y)}px)`;
    m.pillAt = [x, y];
    // a leader line when the label couldn't sit right by its mark
    if (m.leader) {
      const cx = from ? clamp(from[0], x, x + pw) : 0, cy = from ? clamp(from[1], y, y + ph) : 0;
      const far = !!from && m.drawn && Math.hypot(cx - from[0], cy - from[1]) > 14 && m.state !== "off";
      if (far !== !!m.leaderOn) {
        m.leaderOn = far;
        m.leader.classList.toggle("on", far);
      }
      if (far) {
        const d = `M${f1(from[0])} ${f1(from[1])}L${f1(cx)} ${f1(cy)}`;
        for (const p of m.leader.children) p.setAttribute("d", d);
      }
    }
    return { x, y, w: pw, h: ph };
  }

  /** Where the buddy rests by the focused step's first mark once it's drawn: beside its arrow's tail, or by its loop */
  lead() {
    const ok = (x) => x.shown && x.state !== "off";
    const m = this.marks.find((x) => ok(x) && (!this.focusStep || x.step === this.focusStep)) || this.marks.find(ok);
    if (!m) return null;
    if (m.kind === "arrow" || m.kind === "note") {
      const tl = xf(m.M, m.tail[0], m.tail[1]);
      const len = Math.hypot(tl[0], tl[1]);
      const [px, py] = len > 1 ? [-tl[1] / len, tl[0] / len] : [-Math.sin(m.angle), Math.cos(m.angle)];
      return { at: [m.shown[0] + tl[0] * 0.92 + px * 20, m.shown[1] + tl[1] * 0.92 + py * 20], target: m.shown, mark: m };
    }
    const e = m.sext || m.extent || { x1: 20, y0: -20 };
    return { at: [m.shown[0] + e.x1 + 6, m.shown[1] + e.y0 - 6], target: m.shown, mark: m };
  }
}
