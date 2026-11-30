// Pointing precisely (part 3): the phone keeps the last few frames it sent at full resolution, so that when a mark
// lands on a small target (a port, a hole, a button) it can crop round it and ask again, close up, for a tight box and
// the exact point (POST /api/point: Gemini when the server has a key for it, else Claude), then map that back to the
// frame. The frame's tracker reference goes with it, so the mark is moved to where that spot is *now*.
// The same route finds a target afresh in the current frame: after "Not there" (with a red X drawn on each wrong spot),
// after a mistake, or when the tracker has lost a mark.
import { bytesToBase64 } from "./camera.js";
import { cropAround, fromCrop, isSmall, markFrom, POINTING } from "./lib/pointing.js";

const KEEP = 6;

export class Pointer {
  /** api(path, opts) → JSON; provider() → "gemini" | "claude" | null; choice() → {model?} for Claude */
  constructor({ api, provider, choice = () => ({}) }) {
    Object.assign(this, { api, provider, choice });
    this.frames = new Map(); // frame id → { bitmap, ref, w, h }
    this.waiting = []; // fresh captures asked for, taken on the next tracked frame
    this.last = null; // the last pointing's timings and result, for ?debug=1
  }

  get ready() {
    return !!this.provider();
  }

  /** Keep the video as it is now, for a frame just sent to the model (call in the frame callback) */
  async keep(id, video, ref) {
    if (typeof createImageBitmap !== "function") return;
    try {
      const bitmap = await createImageBitmap(video);
      this.frames.set(id, { bitmap, ref, w: bitmap.width, h: bitmap.height });
      while (this.frames.size > KEEP) {
        const [old, f] = this.frames.entries().next().value;
        f.bitmap.close?.();
        this.frames.delete(old);
      }
    } catch {
      /* (a frame that couldn't be copied: no second pass for it) */
    }
  }

  /** The next tracked frame, for a fresh look (the app calls take() right after tracking it) */
  capture() {
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  async take(video, ref) {
    if (!this.waiting.length) return;
    const waiting = this.waiting.splice(0);
    let shot = null;
    try {
      const bitmap = await createImageBitmap(video);
      shot = { bitmap, ref, w: bitmap.width, h: bitmap.height };
    } catch {
      /* none */
    }
    for (const r of waiting) r(shot);
  }

  /** A second, close-up look at a mark placed from frame `frameId` (when it's small, or always with `full`, which first
   *  asks again on the whole frame). Resolves with {spec, ref} to move the mark to, or null to leave it. */
  async refine(spec, frameId, { full = false, step = "" } = {}) {
    const f = this.frames.get(frameId);
    if (!f || !this.ready) return null;
    return this.look(f, spec, { full, step });
  }

  /** Find a target afresh in the frame the camera sees now. `notHere`: spots (0–1 of this frame) the user said were
   *  wrong, drawn as red Xs. Resolves with {spec, ref} or {notFound: true}. */
  async find(label, { kind = "arrow", step = "", hint = "", notHere = [] } = {}) {
    if (!this.ready) return null;
    const f = await this.capture();
    if (!f) return null;
    const out = await this.look(f, { kind, label }, { full: true, step, hint, notHere });
    f.bitmap.close?.();
    return out;
  }

  /** Pass 1 (on the whole frame, when asked or when there's no position yet) and pass 2 (a close-up, for a small
   *  target) */
  async look(f, spec, { full, step = "", hint = "", notHere = [] }) {
    const t0 = performance.now();
    const passes = [];
    let res = spec.point ? { point: spec.point, box: spec.box, found: true } : null;
    try {
      if (full || !res) {
        const pic = await draw(f.bitmap, { long: 768, notHere });
        const r = await this.ask({ ...pic, label: spec.label, step, hint, refine: false, notHere: notHere.length });
        passes.push(r);
        if (!r.found) return this.done(t0, passes, { notFound: true });
        res = r;
      }
      const aspect = f.w / f.h;
      if (isSmall({ kind: spec.kind, box: res.box, w: 0, h: 0 }, aspect)) {
        const crop = cropAround(res.point[0], res.point[1], res.box, f.w, f.h);
        const pic = await draw(f.bitmap, { crop, out: POINTING.cropOut, notHere });
        const r = await this.ask({ ...pic, label: spec.label, step, hint, refine: true, notHere: notHere.filter((p) => inCrop(p, crop, f)).length });
        passes.push(r);
        // (a close-up that can't see it keeps the first answer)
        if (r.found && r.confidence >= 0.3) res = fromCrop(r, crop, f.w, f.h);
      }
    } catch (err) {
      console.warn("pointing failed:", err.message);
      return this.done(t0, passes, null);
    }
    if (!passes.length) return this.done(t0, passes, null);
    const next = markFrom(res, { kind: spec.kind || "arrow", label: spec.label });
    return this.done(t0, passes, next ? { spec: next, ref: f.ref } : null);
  }

  ask({ image, w, h, label, step, hint, refine, notHere }) {
    return this.api("/api/point", {
      timeoutMs: 15000, // (a mark found later than this would land where the thing was, not where it is)
      method: "POST",
      body: JSON.stringify({ image, width: w, height: h, label: label || "the target", step, hint, refine, not_here: notHere, ...this.choice() }),
    });
  }

  done(t0, passes, out) {
    this.last = { ms: performance.now() - t0, passes: passes.map((p) => ({ provider: p.provider, model: p.model, ms: p.ms, found: p.found, usage: p.usage })), found: !!out?.spec };
    this.onPassed?.(this.last);
    return out;
  }

  clear() {
    for (const f of this.frames.values()) f.bitmap.close?.();
    this.frames.clear();
  }
}

const inCrop = ([x, y], c, f) => x * f.w >= c.x0 && x * f.w <= c.x0 + c.side && y * f.h >= c.y0 && y * f.h <= c.y0 + c.side;

let canvas = null;
/** A picture to send: the whole bitmap at `long` px on its long side, or a square crop drawn at `out` px; with a red X
 *  on each wrong spot. → {image (base64 JPEG), w, h} */
async function draw(bitmap, { long = 768, crop = null, out = 512, notHere = [] }) {
  canvas ||= document.createElement("canvas");
  const W = bitmap.width, H = bitmap.height;
  let w, h, sx = 0, sy = 0, sw = W, sh = H;
  if (crop) {
    [w, h, sx, sy, sw, sh] = [out, out, crop.x0, crop.y0, crop.side, crop.side];
  } else {
    const k = Math.min(1, long / Math.max(W, H));
    [w, h] = [Math.round(W * k), Math.round(H * k)];
  }
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d");
  g.drawImage(bitmap, sx, sy, sw, sh, 0, 0, w, h);
  if (notHere.length) {
    const r = Math.max(10, Math.round(Math.max(w, h) * 0.03));
    g.strokeStyle = "#ff2020";
    g.lineWidth = Math.max(3, r / 3);
    g.lineCap = "round";
    for (const [u, v] of notHere) {
      const x = ((u * W - sx) / sw) * w, y = ((v * H - sy) / sh) * h;
      g.beginPath();
      g.moveTo(x - r, y - r);
      g.lineTo(x + r, y + r);
      g.moveTo(x + r, y - r);
      g.lineTo(x - r, y + r);
      g.stroke();
    }
  }
  const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.82));
  const image = blob ? bytesToBase64(new Uint8Array(await blob.arrayBuffer())) : canvas.toDataURL("image/jpeg", 0.82).split(",")[1];
  return { image, w, h };
}
