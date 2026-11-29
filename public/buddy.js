// The cursor buddy: a small triangle that rests in a corner, flies on Clicky's arc to each new mark and is the pen
// that draws it (on the tip of the stroke being drawn, the letter being written), then rests by it as it moves, and
// flies home when the marks go. It breathes while showme is talking and pulses
// while it's listening. (The triangle and the arc are Max's: moosausman/max lib/cursor.ts TRI, lib/maxBoard.ts
// flightAt, after Clicky's.)
//
// It's in the scene, not on the glass: it lifts off to fly (nearer the camera, so a little bigger), with its soft
// shadow left on the surface below and a faint trail behind; it squashes as it lands to draw, its shadow meeting its
// tip, as a pen touching down; resting by a mark it hovers just above it, as big as the thing is near.
import { flightAt } from "./lib/ink.js";
import { reducedMotion } from "./marks.js";

const TRI = "M0 0L5.6 15L0 12.4L-5.6 15Z"; // (an arrow cursor: Max's triangle, notched)
const REST_ANGLE = -35;
const FLY_MS = 650;
const TRAIL = 9; // points in the trail behind it
const SQUASH_MS = 280;

export class Buddy {
  /** bounds() → {width, height, top, bottom}: the screen, and how much of its top and bottom is covered;
   *  onFly(dx, ms) as it takes off (for its sound), onLand() as it touches down to draw */
  constructor(svg, bounds, { onFly = null, onLand = null } = {}) {
    this.bounds = bounds;
    this.onFly = onFly;
    this.onLand = onLand;
    const NS = "http://www.w3.org/2000/svg";
    if (!svg.querySelector("#buddy-soft")) {
      const defs = svg.querySelector("defs") || svg.insertBefore(document.createElementNS(NS, "defs"), svg.firstChild);
      defs.insertAdjacentHTML("beforeend", `<filter id="buddy-soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1.8"/></filter>`);
    }
    // (in a frame of its own with no transform, so it can be masked by your hands in screen coordinates)
    this.wrap = document.createElementNS(NS, "g");
    this.wrap.setAttribute("class", "buddy-wrap");
    svg.appendChild(this.wrap);
    this.g = document.createElementNS(NS, "g");
    this.g.setAttribute("class", "buddy");
    this.g.innerHTML =
      `<path class="buddy-trail"/>` +
      `<g class="buddy-shadow"><path d="${TRI}" transform="scale(1.25)" filter="url(#buddy-soft)"/></g>` +
      `<circle class="buddy-pulse" r="16"/>` +
      `<g class="buddy-lift"><g class="buddy-squash"><g class="buddy-turn"><path class="buddy-tri" d="${TRI}" transform="scale(1.25)"/></g></g></g>`;
    this.wrap.appendChild(this.g);
    this.turnEl = this.g.querySelector(".buddy-turn");
    this.liftEl = this.g.querySelector(".buddy-lift");
    this.squashEl = this.g.querySelector(".buddy-squash");
    this.shadowEl = this.g.querySelector(".buddy-shadow");
    this.trailEl = this.g.querySelector(".buddy-trail");
    this.at = null;
    this.angle = REST_ANGLE;
    this.flight = null;
    this.following = null;
    this.mode = "idle";
    this.reduced = reducedMotion();
    this.trail = [];
    this.lift = 0;
    this.depth = 1;
    this.landAt = -1e9;
    this.view = null; // what's drawn, for a recorded clip: {at, lift, angle, scale, squash, shadow: {at, scale, opacity}}
  }

  /** How long to hold off drawing a new mark at (sx, sy) so the buddy gets there first (ms) */
  delayFor(sx, sy) {
    if (this.reduced || !this.at) return 0;
    return Math.hypot(sx - this.at[0], sy - this.at[1]) > 60 ? Math.round(FLY_MS * 0.75) : 0;
  }

  rest() {
    const b = this.bounds();
    return [b.width - 30, b.height - b.bottom - 30];
  }

  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.g.dataset.mode = mode;
  }

  /** Each animation frame: `lead` is {at, mark} for the mark to sit by, or null to go home; `pen` (marks.pen) is where
   *  the pen is while a mark's being drawn or written: the buddy is the pen, on its tip (flying there first when it's
   *  `coming`) */
  frame(lead, now = performance.now(), pen = null) {
    const home = this.rest();
    if (!this.at) this.at = home.slice();
    let target, id;
    if (pen && !this.reduced) {
      target = pen.at;
      id = `pen:${pen.mark.id}`;
    } else {
      target = lead ? lead.at : home;
      id = lead ? lead.mark.id : "home";
    }
    if (id !== this.following) {
      this.following = id;
      // (with reduced motion it doesn't fly: it's just there)
      if (this.reduced) this.at = target.slice();
      else {
        const d = Math.hypot(target[0] - this.at[0], target[1] - this.at[1]);
        // (to a mark about to be drawn: arriving as it begins; between a mark and its next part, a quick hop)
        const ms = pen?.coming ? Math.max(160, Math.min(FLY_MS, pen.inMs)) : pen ? Math.min(220, 80 + d * 0.6) : FLY_MS;
        this.flight = d > 3 ? { from: this.at.slice(), t0: now, ms, d, toPen: !!pen } : null;
        if (this.flight && d > 40) this.onFly?.(target[0] - this.at[0], ms);
      }
    }
    let angle = REST_ANGLE, scale = 1, lift = 0;
    if (this.flight) {
      const k = (now - this.flight.t0) / this.flight.ms;
      if (k >= 1) {
        // touched down: a squash, and (to draw) the pen's tick
        if (this.flight.d > 24) this.landAt = now;
        if (this.flight.toPen) this.onLand?.();
        this.flight = null;
      } else {
        const f = flightAt(this.flight.from, target, k);
        this.at = f.at;
        angle = f.angle;
        scale = f.scale;
        // up off the surface and back down: higher for a longer flight
        lift = Math.sin(Math.PI * Math.min(1, k)) * Math.min(34, 8 + this.flight.d * 0.06);
      }
    }
    if (!this.flight) {
      if (pen && !pen.coming) {
        // drawing or writing: on the pen's tip, held at Clicky's tilt
        this.at = target.slice();
      } else {
        // stay by it as it moves
        this.at[0] += (target[0] - this.at[0]) * 0.25;
        this.at[1] += (target[1] - this.at[1]) * 0.25;
        if (lead && !pen) {
          // point at the target
          angle = (Math.atan2(lead.target[1] - this.at[1], lead.target[0] - this.at[0]) * 180) / Math.PI - 90 + 180;
        }
        // hovering just above the surface (not while it's drawing: then it's on it)
        if (!this.reduced) lift = 4;
      }
    }
    this.drawing = !!pen && !pen.coming;
    this.g.classList.toggle("drawing", this.drawing);
    this.g.classList.toggle("flying", !!this.flight);
    this.angle += ((((angle - this.angle) % 360) + 540) % 360 - 180) * (this.drawing ? 0.15 : 0.3);
    // as big as the thing it's by is near (a little: it's a cursor, not a sticker)
    const want = lead?.mark?.scale && !this.flight ? Math.max(0.85, Math.min(1.3, Math.sqrt(lead.mark.scale))) : this.flight ? this.depth : 1;
    this.depth += (want - this.depth) * 0.08;
    this.lift += (lift - this.lift) * (this.flight ? 1 : 0.25);
    this.maxLift = Math.max(this.maxLift || 0, this.lift);
    const h = this.reduced ? 0 : this.lift;
    const bob = this.drawing || this.reduced ? 0 : this.mode === "talking" ? Math.sin(now / 160) * 1.6 : Math.sin(now / 520) * 1.2;
    // a squash as it lands, springing back
    const ts = now - this.landAt;
    const sq = !this.reduced && ts < SQUASH_MS ? 0.22 * Math.exp(-ts / 70) * Math.cos(ts / 38) : 0;
    const sc = scale * this.depth * (1 + h / 85);
    const [x, y] = this.at;
    this.g.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
    this.liftEl.setAttribute("transform", `translate(0 ${(-h * 0.55 + bob).toFixed(1)})`);
    this.squashEl.setAttribute("transform", sq ? `scale(${(1 + sq).toFixed(3)} ${(1 - sq).toFixed(3)})` : "");
    this.turnEl.setAttribute("transform", `rotate(${this.angle.toFixed(1)}) scale(${sc.toFixed(3)})`);
    // its shadow on the surface: under its tip when it's down, further off, larger and fainter the higher it is
    const shadow = { at: [2 + h * 0.45, 3 + h * 0.75], scale: this.depth * scale * (1 + h / 60), opacity: Math.max(0.1, 0.42 - h / 70) };
    this.shadowEl.setAttribute("transform", `translate(${shadow.at[0].toFixed(1)} ${shadow.at[1].toFixed(1)}) rotate(${this.angle.toFixed(1)}) scale(${shadow.scale.toFixed(3)})`);
    this.shadowEl.style.opacity = shadow.opacity.toFixed(2);
    // the trail: where it's been, in the last few frames of a flight, fading as it lands
    if (this.flight && !this.reduced) this.trail.push([x, y - h * 0.55]);
    else if (this.trail.length) this.trail.splice(0, 2);
    if (this.trail.length > TRAIL) this.trail.splice(0, this.trail.length - TRAIL);
    this.trailEl.setAttribute("d", this.trail.length > 1 ? this.trail.map(([px, py], i) => `${i ? "L" : "M"}${(px - x).toFixed(1)} ${(py - y).toFixed(1)}`).join("") : "");
    this.view = { at: [x, y + (-h * 0.55 + bob)], lift: h, angle: this.angle, scale: sc, squash: sq, shadow: { at: [x + shadow.at[0], y + shadow.at[1]], scale: shadow.scale, opacity: shadow.opacity } };
  }
}
