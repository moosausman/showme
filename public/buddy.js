// The cursor buddy: a small triangle that rests in a corner, flies on Clicky's arc to each new mark and is the pen
// that draws it (on the tip of the stroke being drawn, the letter being written), then rests by it as it moves, and
// flies home when the marks go. It breathes while showme is talking and pulses
// while it's listening. (The triangle and the arc are Max's: moosausman/max lib/cursor.ts TRI, lib/maxBoard.ts
// flightAt, after Clicky's.)
import { flightAt } from "./lib/ink.js";
import { reducedMotion } from "./marks.js";

const TRI = "M0 0L5.6 15L0 12.4L-5.6 15Z"; // (an arrow cursor: Max's triangle, notched)
const REST_ANGLE = -35;
const FLY_MS = 650;

export class Buddy {
  /** bounds() → {width, height, top, bottom}: the screen, and how much of its top and bottom is covered */
  constructor(svg, bounds) {
    this.bounds = bounds;
    const NS = "http://www.w3.org/2000/svg";
    this.g = document.createElementNS(NS, "g");
    this.g.setAttribute("class", "buddy");
    this.g.innerHTML = `<circle class="buddy-pulse" r="16"/><g class="buddy-turn"><path class="buddy-tri" d="${TRI}" transform="scale(1.25)"/></g>`;
    svg.appendChild(this.g);
    this.turnEl = this.g.querySelector(".buddy-turn");
    this.at = null;
    this.angle = REST_ANGLE;
    this.flight = null;
    this.following = null;
    this.mode = "idle";
    this.reduced = reducedMotion();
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
        this.flight = d > 3 ? { from: this.at.slice(), t0: now, ms } : null;
      }
    }
    let angle = REST_ANGLE, scale = 1;
    if (this.flight) {
      const k = (now - this.flight.t0) / this.flight.ms;
      if (k >= 1) this.flight = null;
      else {
        const f = flightAt(this.flight.from, target, k);
        this.at = f.at;
        angle = f.angle;
        scale = f.scale;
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
      }
    }
    this.drawing = !!pen && !pen.coming;
    this.g.classList.toggle("drawing", this.drawing);
    this.angle += ((((angle - this.angle) % 360) + 540) % 360 - 180) * (this.drawing ? 0.15 : 0.3);
    const bob = this.drawing ? 0 : this.mode === "talking" ? Math.sin(now / 160) * 1.6 : Math.sin(now / 520) * 1.2;
    this.g.setAttribute("transform", `translate(${this.at[0].toFixed(1)} ${(this.at[1] + bob).toFixed(1)})`);
    this.turnEl.setAttribute("transform", `rotate(${this.angle.toFixed(1)}) scale(${scale.toFixed(3)})`);
  }
}
