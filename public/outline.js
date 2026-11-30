// Outlines that hug the real thing: when the model rings something, the phone asks MediaPipe's interactive segmenter
// (vision.js, "magic touch") what thing is under the point it gave, traces that thing's edge (lib/contour.js), and the
// pen goes round the real remote, button or plug (lib/hand.js handOutline) instead of an oval near it. If what comes
// back isn't believable (the whole wall; a speck; much bigger or smaller than the box the model gave) the oval stays.
// About 50–150 ms on a phone, once per mark, while the buddy's still flying there.
// `?outline=fake` takes it from window.__showmeFakeOutline(u, v) instead (the tests); `?outline=off` turns it off.
import { outlineAt } from "./lib/contour.js";
import { loadVision, modelUrl, visionWanted } from "./vision.js";

const LONG_SIDE = 256; // (the picture it's given: enough for an edge, quick to look at)

export class Outliner {
  constructor({ mode = null } = {}) {
    this.mode = mode;
    this.ready = false;
    this.canvas = null;
    this.stats = { traced: 0, kept: 0, rejected: [] };
  }

  get wanted() {
    return this.mode === "fake" || visionWanted(this.mode);
  }

  start() {
    if (this.ready) return Promise.resolve(true);
    if (this.starting) return this.starting;
    if (this.mode === "fake") {
      this.ready = true;
      return Promise.resolve(true);
    }
    if (!this.wanted) return Promise.resolve(false);
    this.starting = (async () => {
      try {
        const { vision, fileset } = await loadVision();
        const modelAssetPath = await modelUrl("outline");
        const options = (delegate) => ({ baseOptions: { modelAssetPath, delegate }, outputCategoryMask: true, outputConfidenceMasks: false });
        try {
          this.seg = await vision.InteractiveSegmenterLegacy.createFromOptions(fileset, options("GPU"));
        } catch {
          this.seg = await vision.InteractiveSegmenterLegacy.createFromOptions(fileset, options("CPU"));
        }
        // (a first look at nothing: its first one is slow, setting up the GPU, and the first mark can't wait for that)
        const warm = document.createElement("canvas");
        warm.width = warm.height = LONG_SIDE;
        try {
          this.seg.segment(warm, { keypoint: { x: 0.5, y: 0.5 } }, () => {});
        } catch {
          /* it'll be slow the first time, that's all */
        }
        this.ready = true;
        return true;
      } catch (err) {
        console.warn("outlines aren't available:", err?.message || err);
        return false;
      } finally {
        this.starting = null;
      }
    })();
    return this.starting;
  }

  /** The outline round the thing at (u, v) in the video's current frame (vw × vh), checked against the box the model
   *  gave (normalised {x0, y0, x1, y1}, or null): { points: a closed line, normalised } or { reject: why } */
  trace(video, vw, vh, u, v, box = null) {
    if (!this.ready) return { reject: "not ready" };
    this.stats.traced++;
    const t0 = performance.now();
    let res;
    if (this.mode === "fake") {
      const pts = window.__showmeFakeOutline?.(u, v);
      res = pts?.length ? { points: pts } : { reject: "nothing there" };
    } else {
      // a close-up round the target, about 3.5 times its size: the segmenter picks out whatever fills its picture, so
      // in the whole frame it takes the remote for the button; in a close-up the button's the thing (and the remote's
      // body, running off the close-up's edges, is turned down by outlineAt)
      const bw = box ? (box.x1 - box.x0) * vw : vw * 0.08, bh = box ? (box.y1 - box.y0) * vh : vh * 0.08;
      const side = Math.min(Math.min(vw, vh), Math.max(56, Math.max(bw, bh) * 3.5));
      const x0 = Math.min(Math.max(0, u * vw - side / 2), vw - side), y0 = Math.min(Math.max(0, v * vh - side / 2), vh - side);
      const n = LONG_SIDE;
      this.canvas ||= document.createElement("canvas");
      const c = this.canvas;
      if (c.width !== n || c.height !== n) [c.width, c.height] = [n, n];
      c.getContext("2d", { willReadFrequently: true }).drawImage(video, x0, y0, side, side, 0, 0, n, n);
      // (the target and its box in the close-up, 0–1)
      const cu = (u * vw - x0) / side, cv = (v * vh - y0) / side;
      const cbox = box ? { x0: (box.x0 * vw - x0) / side, y0: (box.y0 * vh - y0) / side, x1: (box.x1 * vw - x0) / side, y1: (box.y1 * vh - y0) / side } : null;
      let found = { reject: "no answer" };
      try {
        this.seg.segment(c, { keypoint: { x: cu, y: cv } }, (result) => {
          const m = result.categoryMask;
          if (!m) return;
          // (the mask's only good inside this callback: read it here)
          const expect = cbox ? { x0: cbox.x0 * m.width, y0: cbox.y0 * m.height, x1: cbox.x1 * m.width, y1: cbox.y1 * m.height } : null;
          const o = outlineAt(m.getAsUint8Array(), m.width, m.height, cu * m.width, cv * m.height, expect);
          // (back to the whole frame, 0–1)
          found = o.points ? { points: o.points.map(([x, y]) => [(x0 + (x / m.width) * side) / vw, (y0 + (y / m.height) * side) / vh]) } : o;
        });
      } catch (err) {
        found = { reject: String(err?.message || err) };
      }
      res = found;
    }
    this.stats.ms = Math.round(performance.now() - t0);
    if (res.points) this.stats.kept++;
    else this.stats.rejected = [...this.stats.rejected.slice(-9), res.reject];
    return res;
  }
}
