// Drawing on the camera view with your finger, and tapping what's drawn there.
//
// - Drag: your own ink, drawn as you go (in your colour: lib/markshape.js FINGER, never the model's). Each point is
//   placed (`place`) as you draw it: where it is on the thing you're drawing on, in the frame the stroke began in, so
//   a loop drawn round something while the phone moves still goes round it. When you lift your finger, the stroke is
//   handed over (onStroke), to stay on the thing as a mark does. Strokes a moment apart are one drawing: once you've
//   stopped for DONE_MS, it's handed over whole (onDrawing), for the model to see.
// - Tap: on one of the marks (marksAt finds which), it's handed over (onTap), to ask the model about it.
// Only while `enabled()` (a live session, not frozen); otherwise touches go on through.
import { FINGER } from "./lib/markshape.js";
import { FINE, inkPath } from "./lib/pen.js";
import { tidyIndices } from "./lib/finger.js";

const NS = "http://www.w3.org/2000/svg";
const MOVE_PX = 9; // a touch that moves further than this is drawing, not a tap
const TAP_MS = 450;
export const DONE_MS = 1100; // a drawing's done once you've stopped this long

export class FingerPad {
  /** el: the layer that gets the touches; svg: where the stroke's drawn as you go */
  constructor({ el, svg, enabled = () => true, begin = () => null, place = (x, y) => [x, y], marksAt = () => null, onStroke = () => {}, onDrawing = () => {}, onTap = () => {} }) {
    Object.assign(this, { el, svg, enabled, begin, place, marksAt, onStroke, onDrawing, onTap });
    this.stroke = null;
    this.drawing = []; // this drawing's strokes so far: { pts (px, as drawn on the screen), placed (on the thing) }
    this.timer = 0;
    el.addEventListener("pointerdown", (e) => this.down(e));
    el.addEventListener("pointermove", (e) => this.move(e));
    el.addEventListener("pointerup", (e) => this.up(e));
    el.addEventListener("pointercancel", () => this.cancel());
  }

  at(e) {
    const r = this.el.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  down(e) {
    if (!e.isPrimary || !this.enabled()) return;
    e.preventDefault();
    clearTimeout(this.timer);
    this.el.setPointerCapture?.(e.pointerId);
    const p = this.at(e);
    const ref = this.begin();
    this.stroke = { id: e.pointerId, pts: [p], placed: [this.place(...p, ref)], ref, t0: performance.now(), moved: false, path: null };
  }

  move(e) {
    const s = this.stroke;
    if (!s || e.pointerId !== s.id) return;
    const p = this.at(e);
    const last = s.pts[s.pts.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 1.5) return;
    s.pts.push(p);
    s.placed.push(this.place(...p, s.ref));
    if (!s.moved && Math.hypot(p[0] - s.pts[0][0], p[1] - s.pts[0][1]) > MOVE_PX) s.moved = true;
    if (s.moved) this.render(s);
  }

  up(e) {
    const s = this.stroke;
    if (!s || e.pointerId !== s.id) return;
    this.stroke = null;
    s.path?.remove();
    if (!s.moved) {
      if (performance.now() - s.t0 < TAP_MS) {
        const m = this.marksAt(...s.pts[0]);
        if (m) this.onTap(m, s.pts[0]);
      }
      if (this.drawing.length) this.wait();
      return;
    }
    const keep = tidyIndices(s.pts);
    const pts = keep.map((i) => s.pts[i]);
    const placed = keep.map((i) => s.placed[i]);
    this.drawing.push({ pts, placed, ref: s.ref });
    this.onStroke(pts, placed, s.ref);
    this.wait();
  }

  cancel() {
    this.stroke?.path?.remove();
    this.stroke = null;
    if (this.drawing.length) this.wait();
  }

  /** (the drawing's handed over once you've stopped for a moment) */
  wait() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const strokes = this.drawing;
      this.drawing = [];
      if (strokes.length) this.onDrawing(strokes);
    }, DONE_MS);
  }

  /** Your stroke as you draw it: the finer pen, your colour, on a dark halo */
  render(s) {
    if (!s.path) {
      s.path = document.createElementNS(NS, "g");
      s.path.setAttribute("class", "finger-live");
      for (const cls of ["halo", "ink"]) {
        const p = document.createElementNS(NS, "path");
        p.setAttribute("class", cls);
        s.path.appendChild(p);
      }
      s.path.style.setProperty("--c", FINGER);
      this.svg.appendChild(s.path);
    }
    const d = inkPath(s.pts, FINE, 1);
    for (const p of s.path.children) p.setAttribute("d", d);
  }
}
