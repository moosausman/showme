// The marks drawn over the video (plan §5.5): hand-drawn arrows, circles and boxes with a label pill, placed with the
// cover mapping, moved smoothly to where the tracker says the thing is, faded with a "finding it…" pulse when the
// tracker loses it, and shown as an arrow at the screen's edge when it's off screen.
import { coverMap, screenSize, toImage, toScreen } from "./lib/cover.js";
import { emptiestSide, pathD } from "./lib/ink.js";
import { arrowLength, markShape } from "./lib/markshape.js";

const NS = "http://www.w3.org/2000/svg";
const el = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  parent?.appendChild(n);
  return n;
};
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

const LOST_CONF = 0.42;
const REPOINT_AFTER_MS = 1300;
const REPOINT_EVERY_MS = 4500;

export class MarkLayer {
  /** svg: the overlay; labels: a div over it for the pills; tracker: optional; safe(): {top, bottom} insets in px */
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
    this.layer = el("g", { class: "marks" }, svg);
    this.edges = el("g", { class: "edges" }, svg);
    this.last = performance.now();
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

  /** Add a mark ({kind, x, y, w, h, label}, normalised in the frame `ref` was taken at). With a tracker and a ref
   *  it's latency-compensated and follows the thing; else it stays where it was put (a frozen frame). */
  add(spec, { ref = null, step = 0, follow = true } = {}) {
    const m = {
      id: this.nextId++,
      spec,
      step,
      kind: spec.kind,
      label: spec.label || "",
      u: spec.x,
      v: spec.y,
      scale: 1,
      conf: 1,
      anchor: null,
      born: performance.now(),
      lostSince: 0,
      lastRepoint: 0,
      state: "ok",
      shown: null, // [sx, sy] on screen, smoothed
    };
    if (this.ar && ref?.ar) {
      // AR mode: pinned in the world, from where the camera was when the model saw it
      m.pin = this.ar.pin(ref, spec.x, spec.y);
      this.updatePin(m, this.map());
    } else if (follow && this.tracker?.ready && this.tracker.tw) {
      m.anchor = this.tracker.anchor(ref, spec.x, spec.y);
      const a = m.anchor ? this.tracker.get(m.anchor) : null;
      if (a) {
        m.u = a.u;
        m.v = a.v;
        m.conf = a.conf;
      }
    }
    this.marks.push(m);
    this.build(m);
    return m;
  }

  /** Move a mark to a better spot (a second, closer look; "Not there"; found again), given in the frame `ref` was
   *  taken at. It glides there from where it is, rather than popping. */
  move(m, spec, ref = null) {
    if (!this.marks.includes(m)) return false;
    m.spec = { ...spec, kind: m.kind };
    if (m.label !== (spec.label || m.label)) {
      m.label = spec.label;
      if (m.pill) m.pill.textContent = m.label;
    }
    if (m.pin) return false; // (AR pins stay put)
    if (m.anchor) {
      this.tracker.drop(m.anchor);
      m.anchor = null;
    }
    if (this.tracker?.ready && this.tracker.tw && ref) {
      m.anchor = this.tracker.anchor(ref, spec.x, spec.y);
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
    return true;
  }

  /** Follow marks that were put on a frozen frame, from the frame `ref` was taken at (back to the live video) */
  follow(ref) {
    if (!this.tracker?.ready) return;
    for (const m of this.marks) {
      if (m.anchor) continue;
      m.anchor = this.tracker.anchor(ref, m.spec.x, m.spec.y);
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

  /** Remove marks (all, or one step's), fading them out */
  clear(filter = () => true) {
    const keep = [];
    for (const m of this.marks) {
      if (!filter(m)) {
        keep.push(m);
        continue;
      }
      if (m.anchor) this.tracker?.drop(m.anchor);
      for (const id of m.wrongSpots || []) this.tracker?.drop(id);
      if (m.pin) this.ar?.drop(m.pin);
      m.g.classList.add("leaving");
      m.pill?.classList.add("leaving");
      m.edge?.remove();
      setTimeout(() => {
        m.g.remove();
        m.pill?.remove();
      }, 320);
    }
    this.marks = keep;
  }

  setDim(on) {
    this.dim = on;
    this.svg.classList.toggle("dim", on);
    this.labels.classList.toggle("dim", on);
  }

  /** The mark's shape, in screen pixels round its target at (0, 0) */
  build(m) {
    const map = this.map();
    const g = el("g", { class: `mark mark-${m.kind}`, "data-id": m.id, "data-state": "ok" }, this.layer);
    m.g = g;
    const seed = `${m.id}:${m.label}`;
    m.seed = seed;
    if (m.kind === "arrow") {
      const L = arrowLength(map.W, map.H);
      m.shape = markShape("arrow", { seed, angle: this.inAngle(m, map, L), length: L });
      m.angle = m.shape.angle;
      m.tail = m.shape.tail;
      // the target dot and its ring
      el("circle", { class: "ring", r: 13 }, g);
      el("circle", { class: "dot", r: 4.5 }, g);
    } else {
      m.built = this.shapeSize(m, map);
      m.shape = markShape(m.kind, { seed, w: m.built.w, h: m.built.h });
    }
    const strokes = m.shape.strokes;
    m.paths = [];
    strokes.forEach((pts, i) => {
      const d = pathD(pts);
      const delay = i * 260;
      el("path", { class: "shadow", d, pathLength: 1, style: `animation-delay:${delay}ms` }, g);
      el("path", { class: "ink", d, pathLength: 1, style: `animation-delay:${delay}ms` }, g);
      // the second pass, slightly offset and lighter, as a marker gone over twice
      el("path", { class: "ink2", d, pathLength: 1, transform: "translate(1.4 0.9)", style: `animation-delay:${delay + 60}ms` }, g);
    });
    m.paths = [...g.querySelectorAll("path")];
    if (m.label) {
      const pill = document.createElement("div");
      pill.className = "pill";
      pill.textContent = m.label;
      this.labels.appendChild(pill);
      m.pill = pill;
    }
    const edge = el("g", { class: "edge" }, this.edges);
    el("path", { d: "M0 -11 L13 0 L0 11 Z", class: "edge-tri" }, edge);
    m.edge = edge;
  }

  shapeSize(m, map) {
    const [w, h] = screenSize(map, m.spec.w || 0.07, m.spec.h || 0.07);
    return { w: Math.max(18, w * m.scale), h: Math.max(18, h * m.scale), scale: m.scale };
  }

  /** Rebuild a circle or box when the thing on screen has grown or shrunk (the phone moved closer or away) */
  resize(m, map) {
    const s = this.shapeSize(m, map);
    if (Math.abs(s.w / m.built.w - 1) < 0.1 && Math.abs(s.h / m.built.h - 1) < 0.1) return;
    m.built = s;
    m.shape = markShape(m.kind, { seed: m.seed, w: s.w, h: s.h });
    const d = pathD(m.shape.strokes[0]);
    for (const p of m.paths) p.setAttribute("d", d);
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
      const [u, v] = toImage(map, o.shown[0] + (o.tail?.[0] || 0), o.shown[1] + (o.tail?.[1] || 0));
      return [u * w, v * h];
    });
    // (room for the label beyond the tail: about half its width, more for a long one)
    const room = 30 + Math.min(70, (m.label || "").length * 4);
    return emptiestSide(src?.gray || null, w, h, m.u * w, m.v * h, 24 * k, L * k, {
      bounds: [u0 * w, v0 * h, u1 * w, v1 * h],
      avoid,
      reach: (L + room) * k,
    });
  }

  /** Called every animation frame */
  frame(now = performance.now()) {
    const dt = Math.min(100, now - this.last);
    this.last = now;
    if (!this.marks.length) return;
    const map = this.map();
    const ease = 1 - Math.exp(-dt / 50);
    const safe = this.safe();
    for (const m of this.marks) {
      if (m.pin) this.updatePin(m, map);
      else if (m.anchor) {
        const a = this.tracker.get(m.anchor);
        if (a) {
          m.u = a.u;
          m.v = a.v;
          m.scale = a.scale;
          m.conf = a.conf;
        } else {
          m.conf = 0; // the tracker started over (a camera change): keep it where it was, faded
        }
      }
      const [tx, ty] = toScreen(map, m.u, m.v);
      if (!m.shown) m.shown = [tx, ty];
      else {
        m.shown[0] += (tx - m.shown[0]) * ease;
        m.shown[1] += (ty - m.shown[1]) * ease;
      }
      const [sx, sy] = m.shown;
      // off screen, or under the step card / the top bar: point to it from the edge of the clear area instead
      const off = sx < 6 || sx > map.W - 6 || sy < safe.top - 4 || sy > map.H - safe.bottom + 4;
      const lost = m.anchor || m.pin ? m.conf < LOST_CONF : false;
      const state = off ? "off" : lost ? "lost" : "ok";
      if (state !== m.state) {
        m.state = state;
        m.g.dataset.state = state;
        m.g.classList.toggle("finding", state === "lost");
        m.g.classList.toggle("off", state === "off");
        m.pill?.classList.toggle("finding", state === "lost");
        m.pill?.classList.toggle("off", state === "off");
        m.edge.classList.toggle("on", state === "off");
      }
      if (lost && !off) {
        if (!m.lostSince) m.lostSince = now;
        if (now - m.lostSince > REPOINT_AFTER_MS && now - m.lastRepoint > REPOINT_EVERY_MS) {
          m.lastRepoint = now;
          this.onLost?.(m);
        }
      } else m.lostSince = 0;
      m.g.setAttribute("transform", `translate(${sx.toFixed(1)} ${sy.toFixed(1)})`);
      m.g.dataset.sx = sx.toFixed(1);
      m.g.dataset.sy = sy.toFixed(1);
      m.g.dataset.conf = m.conf.toFixed(2);
      if (m.kind !== "arrow" && m.built) this.resize(m, map);
      if (m.pill) this.placePill(m, map, safe);
      if (off) {
        // an arrow at the edge, pointing to where it is
        const ex = clamp(sx, 22, map.W - 22), ey = clamp(sy, safe.top + 22, map.H - safe.bottom - 22);
        const ang = Math.atan2(sy - ey, sx - ex);
        m.edge.setAttribute("transform", `translate(${ex.toFixed(1)} ${ey.toFixed(1)}) rotate(${((ang * 180) / Math.PI).toFixed(1)})`);
        m.edgeAt = [ex, ey, ang];
      }
    }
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

  placePill(m, map, safe) {
    const [sx, sy] = m.shown;
    const pw = m.pill.offsetWidth || 80, ph = m.pill.offsetHeight || 26;
    let x, y;
    if (m.state === "off" && m.edgeAt) {
      // beside the arrow at the edge, on the side away from it
      const [ex, ey, ang] = m.edgeAt;
      x = ex - Math.cos(ang) * (pw / 2 + 20) - pw / 2;
      y = ey - Math.sin(ang) * (ph / 2 + 16) - ph / 2;
    } else if (m.kind === "arrow") {
      const L = Math.hypot(m.tail[0], m.tail[1]) + 8;
      const dx = Math.cos(m.angle), dy = Math.sin(m.angle);
      x = sx + dx * L + (dx * pw) / 2 - pw / 2;
      y = sy + dy * L + (dy * ph) / 2 - ph / 2;
    } else {
      const h = m.built?.h || 40;
      x = sx - pw / 2;
      y = sy - h / 2 - 12 - ph;
      if (y < safe.top + 8) y = sy + h / 2 + 12;
    }
    x = clamp(x, 8, map.W - pw - 8);
    y = clamp(y, safe.top + 6, map.H - safe.bottom - ph - 6);
    m.pill.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  }

  /** The first mark of a step, for the cursor buddy: where it is and where its arrow's tail is */
  lead() {
    const m = this.marks.find((x) => x.shown && x.state !== "off");
    if (!m) return null;
    if (m.kind === "arrow") {
      // just beside the arrow's tail (not on its label, which is beyond the tail)
      const [px, py] = [-Math.sin(m.angle), Math.cos(m.angle)];
      return { at: [m.shown[0] + m.tail[0] * 0.92 + px * 20, m.shown[1] + m.tail[1] * 0.92 + py * 20], target: m.shown, mark: m };
    }
    return { at: [m.shown[0] + (m.built?.w || 40) / 2 + 6, m.shown[1] - (m.built?.h || 40) / 2 - 6], target: m.shown, mark: m };
  }
}
