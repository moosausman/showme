// Making marks stick to things as the phone moves (plan §6.4).
//
// Every camera frame: grayscale at 480 px on its long side → corners → pyramidal Lucas–Kanade optical flow from the
// last frame → a homography by RANSAC (jsfeat, MIT), refitted by least squares on all its inliers (_refit); scene
// points that keep drifting from it are dropped and replaced (_pruneScene). The homographies are chained into C_t,
// frame 0 → frame t, so the transform from any recent frame F to now is C_now · C_F⁻¹. That's the latency
// compensation: a model's coordinates for frame F, arriving a second later, go through it to where the thing is now.
//
// Each mark is an "anchor": moved every frame by the scene's homography, or (when they agree) by the median flow of a
// small patch of points around it, which follows the thing itself where the scene isn't flat. When the patch and the
// scene disagree (a hand going over it) the scene wins and the anchor is "suspect"; when too few points survive, its
// confidence drops and the app fades the mark and asks the model to point again.
//
// Coordinates in and out are normalised to the full camera frame (0–1); inside, they're pixels of the small image.
import { apply, I3, inv, jacobian, localScale, mul, normalize, plausible } from "./lib/homography.js";

const LONG_SIDE = 480;
const LEVELS = 3;
const MAX_POINTS = 420;
const GLOBAL_TARGET = 220;
const GLOBAL_MIN = 110;
const LOCAL_TARGET = 18;
const LOCAL_MIN = 5;
const HISTORY = 240; // ticks (~8 s at 30 fps)
const WIN = 17;
const RANSAC_TOL = 2.5; // px: a point within this of the model is an inlier
const REFIT_TOL = 1.2; // px: the points the first refit explains this well are fitted again
const DRIFT_TOL = 1.5; // px: a scene point whose recent residuals add up to more than this is dropped
const DRIFT_KEEP = 0.9; // (how much of a point's residual so far is kept each frame)

export class Tracker {
  constructor() {
    this.jsfeat = typeof window !== "undefined" ? window.jsfeat : null;
    this.ready = !!this.jsfeat;
    this.canvas = document.createElement("canvas");
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    this.epoch = 0;
    this.tw = 0;
    this.th = 0;
    this.anchors = new Map();
    this.nextAnchor = 1;
    this.stats = { points: 0, inliers: 0, quality: 0, ms: 0, fails: 0 };
    this.gray = null; // the last frame's luminance (Uint8Array tw × th)
  }

  _allocate(tw, th) {
    const jf = this.jsfeat;
    this.tw = tw;
    this.th = th;
    this.canvas.width = tw;
    this.canvas.height = th;
    const type = jf.U8_t | jf.C1_t;
    this.prev = new jf.pyramid_t(LEVELS);
    this.curr = new jf.pyramid_t(LEVELS);
    this.prev.allocate(tw, th, type);
    this.curr.allocate(tw, th, type);
    this.prevXY = new Float32Array(MAX_POINTS * 2);
    this.currXY = new Float32Array(MAX_POINTS * 2);
    this.status = new Uint8Array(MAX_POINTS);
    this.owner = new Int32Array(MAX_POINTS); // -1 the scene's, else an anchor's id
    this.drift = new Float32Array(MAX_POINTS * 2); // a scene point's recent residuals, added up (leakily)
    this.count = 0;
    this.corners = [];
    for (let i = 0; i < tw * th; i++) this.corners.push(new jf.keypoint_t(0, 0, 0, 0));
    this.fastThreshold = 18;
    this.model = new jf.matrix_t(3, 3, jf.F32_t | jf.C1_t);
    this.mask = new jf.matrix_t(MAX_POINTS, 1, jf.U8_t | jf.C1_t);
    this.kernel = new jf.motion_model.homography2d();
    this.params = new jf.ransac_params_t(4, RANSAC_TOL, 0.5, 0.995);
    this.from = Array.from({ length: MAX_POINTS }, () => ({ x: 0, y: 0 }));
    this.to = Array.from({ length: MAX_POINTS }, () => ({ x: 0, y: 0 }));
    this.tick = 0;
    this.C = I3();
    this.history = [];
    this.hasPrev = false;
    this.epoch++;
    for (const a of this.anchors.values()) a.lost = true;
  }

  /** Drop everything (a camera switch, a resize) */
  reset() {
    if (this.tw) this._allocate(this.tw, this.th);
  }

  /** Track one frame of `source` (a video element or canvas whose frame is vw × vh) */
  process(source, vw, vh, now = performance.now()) {
    if (!this.ready || !(vw > 0 && vh > 0)) return;
    const t0 = performance.now();
    const k = LONG_SIDE / Math.max(vw, vh);
    const tw = Math.round(vw * k) & ~1, th = Math.round(vh * k) & ~1;
    if (tw !== this.tw || th !== this.th) this._allocate(tw, th);
    const jf = this.jsfeat;
    this.ctx.drawImage(source, 0, 0, tw, th);
    const img = this.ctx.getImageData(0, 0, tw, th);
    jf.imgproc.grayscale(img.data, tw, th, this.curr.data[0]);
    this.curr.build(this.curr.data[0], true);
    this.latest = this.curr.data[0]; // (stays this frame's after the swap below, until the next frame)
    this.gray = this.latest.data;

    let H = I3();
    let quality = 0;
    let inliers = 0;
    let good = 0;
    if (this.hasPrev && this.count > 0) {
      jf.optical_flow_lk.track(this.prev, this.curr, this.prevXY, this.currXY, this.count, WIN, 20, this.status, 0.01, 0.0007);
      if (this.anchors.size) this._forwardBackward();
      // the scene's motion, from every surviving point
      for (let i = 0; i < this.count; i++) {
        if (!this.status[i]) continue;
        const x = this.currXY[i * 2], y = this.currXY[i * 2 + 1];
        if (!(x >= 1 && y >= 1 && x < tw - 1 && y < th - 1)) {
          this.status[i] = 0;
          continue;
        }
        this.from[good].x = this.prevXY[i * 2];
        this.from[good].y = this.prevXY[i * 2 + 1];
        this.to[good].x = x;
        this.to[good].y = y;
        good++;
      }
      if (good >= 10) {
        const ok = jf.motion_estimator.ransac(this.params, this.kernel, this.from, this.to, good, this.model, this.mask, 400);
        if (ok) {
          for (let i = 0; i < good; i++) inliers += this.mask.data[i];
          const m = inliers >= 8 ? this._refit(good) : null;
          if (m && plausible(m, tw, th)) {
            H = normalize(m);
            quality = Math.min(1, inliers / 60) * Math.min(1, (inliers / good) / 0.5);
          }
        }
      }
      if (quality > 0) this._pruneScene(H);
      // marks: the scene's motion, or their own patch's when it agrees
      this._moveAnchors(H, quality);
      this._patches();
      // keep the points that survived
      let n = 0;
      for (let i = 0; i < this.count; i++) {
        if (!this.status[i]) continue;
        this.prevXY[n * 2] = this.currXY[i * 2];
        this.prevXY[n * 2 + 1] = this.currXY[i * 2 + 1];
        this.owner[n] = this.owner[i];
        this.drift[n * 2] = this.drift[i * 2];
        this.drift[n * 2 + 1] = this.drift[i * 2 + 1];
        n++;
      }
      this.count = n;
    }
    if (quality > 0) this.C = normalize(mul(H, this.C));
    else this.stats.fails++;
    this.tick++;
    this.history.push({ tick: this.tick, time: now, C: this.C, quality });
    if (this.history.length > HISTORY) this.history.shift();

    this._seed();
    [this.prev, this.curr] = [this.curr, this.prev];
    this.hasPrev = true;
    this.stats = { points: this.count, good, inliers, quality, ms: performance.now() - t0, fails: this.stats.fails, tick: this.tick };
  }

  /** The frame's homography, fitted on all of RANSAC's inliers rather than its best four-point sample (which is exact
   *  at those four points and can be several pixels out elsewhere: chained frame after frame, that's how a mark placed
   *  from a frame seen a second ago landed off its target); then fitted again on the points the first fit explains
   *  well. Least squares (jsfeat's normalised DLT). Falls back to RANSAC's own if a fit fails. */
  _refit(good) {
    const jf = this.jsfeat;
    if (!this.inFrom) {
      this.inFrom = Array.from({ length: MAX_POINTS }, () => ({ x: 0, y: 0 }));
      this.inTo = Array.from({ length: MAX_POINTS }, () => ({ x: 0, y: 0 }));
      this.fit = new jf.matrix_t(3, 3, jf.F32_t | jf.C1_t);
    }
    let m = Array.from(this.model.data.subarray(0, 9));
    let keep = (i) => this.mask.data[i];
    for (const tol of [RANSAC_TOL, REFIT_TOL]) {
      let n = 0;
      for (let i = 0; i < good; i++) {
        if (!keep(i)) continue;
        this.inFrom[n].x = this.from[i].x;
        this.inFrom[n].y = this.from[i].y;
        this.inTo[n].x = this.to[i].x;
        this.inTo[n].y = this.to[i].y;
        n++;
      }
      if (n < 8 || this.kernel.run(this.inFrom, this.inTo, this.fit, n) <= 0) break;
      const f = Array.from(this.fit.data.subarray(0, 9));
      if (!f.every(Number.isFinite)) break;
      m = f;
      // (the points this fit explains to within `tol` px, for the next one)
      keep = (i) => {
        const q = apply(m, this.from[i].x, this.from[i].y);
        return q && Math.hypot(q[0] - this.to[i].x, q[1] - this.to[i].y) <= tol;
      };
    }
    return m;
  }

  /** Drops the scene's points that don't move as the scene does: one far off this frame (on a hand, or lost), or one
   *  off by a little, the same way, frame after frame (sliding along an edge, or across something plain). Kept, those
   *  stay inliers, and a few of them together bend each frame's fit the same way: near a mark, that adds up to its
   *  being a few percent off within a second. New points replace them (_seed). A mark's own patch points have their
   *  own checks (_forwardBackward, _moveAnchors). */
  _pruneScene(H) {
    for (let i = 0; i < this.count; i++) {
      if (!this.status[i] || this.owner[i] !== -1) continue;
      const q = apply(H, this.prevXY[i * 2], this.prevXY[i * 2 + 1]);
      if (!q) continue;
      const rx = this.currXY[i * 2] - q[0], ry = this.currXY[i * 2 + 1] - q[1];
      const dx = (this.drift[i * 2] = this.drift[i * 2] * DRIFT_KEEP + rx);
      const dy = (this.drift[i * 2 + 1] = this.drift[i * 2 + 1] * DRIFT_KEEP + ry);
      if (Math.hypot(rx, ry) > RANSAC_TOL || Math.hypot(dx, dy) > DRIFT_TOL) this.status[i] = 0;
    }
  }

  /** Where the current frame is, for mapping things seen in it later (taken when a frame is sent to the model) */
  ref() {
    return { epoch: this.epoch, tick: this.tick, C: this.C.slice(), time: performance.now() };
  }

  /** A normalised point in the frame `ref` was taken at, where it is now; null if it can't be known. `reliable` is
   *  false when tracking failed in between (the camera moved too fast). */
  map(ref, u, v) {
    if (!ref || ref.epoch !== this.epoch || !this.tw) return null;
    const Ci = inv(ref.C);
    if (!Ci) return null;
    const M = mul(this.C, Ci);
    const p = apply(M, u * this.tw, v * this.th);
    if (!p) return null;
    let failed = 0;
    for (const h of this.history) if (h.tick > ref.tick && h.quality === 0) failed++;
    const tooOld = this.history.length && ref.tick < this.history[0].tick;
    return { u: p[0] / this.tw, v: p[1] / this.th, scale: localScale(M, u * this.tw, v * this.th), reliable: failed <= 2 && !tooOld, failed };
  }

  /** The other way: a normalised point in the current frame, where it was in the frame `ref` was taken at (what you
   *  draw with your finger, a point at a time, kept in the frame your stroke began in); null if it can't be known */
  back(ref, u, v) {
    if (!ref || ref.epoch !== this.epoch || !this.tw) return null;
    const Ci = inv(this.C);
    if (!Ci) return null;
    const p = apply(mul(ref.C, Ci), u * this.tw, v * this.th);
    return p ? [p[0] / this.tw, p[1] / this.th] : null;
  }

  /** Start following a point seen in the frame `ref` was taken at (or in the current frame, with no ref) */
  anchor(ref, u, v) {
    if (!this.tw) return null;
    let at = { u, v, scale: 1, reliable: true };
    if (ref) {
      const m = this.map(ref, u, v);
      if (m) at = m;
      else at.reliable = false;
    }
    const id = this.nextAnchor++;
    const a = {
      id,
      x: at.u * this.tw,
      y: at.v * this.th,
      g: [at.u * this.tw, at.v * this.th],
      scale: at.scale || 1,
      conf: at.reliable ? 0.9 : 0.45,
      raw: at.reliable ? 0.9 : 0.45,
      local: 0,
      suspect: 0,
      lost: false,
      history: [],
      born: this.tick,
      // (the frame it was made in, and where it was in it: how the surface there has turned since is read from these)
      Cb: this.C.slice(),
      pb: [at.u * this.tw, at.v * this.th],
    };
    this.anchors.set(id, a);
    this._seedLocal(a);
    return id;
  }

  /** How the surface round an anchor has turned, tilted and grown on the screen since the anchor was made: the
   *  Jacobian of the scene's motion there, [j00, j01, j10, j11] (dimensionless, so the same on the screen); null if it
   *  can't be known. Marks draw themselves through it (lib/surface.js), so they look drawn on the thing. */
  surface(id) {
    const a = this.anchors.get(id);
    if (!a || a.lost || !a.Cb) return null;
    if (a.Jtick === this.tick) return a.J;
    const Ci = inv(a.Cb);
    a.J = Ci ? jacobian(mul(this.C, Ci), a.pb[0], a.pb[1]) : null;
    a.Jtick = this.tick;
    return a.J;
  }

  /** An anchor's state: { u, v, scale, conf, visible, suspect } */
  get(id) {
    const a = this.anchors.get(id);
    if (!a || a.lost) return null;
    const visible = a.x >= 0 && a.y >= 0 && a.x <= this.tw && a.y <= this.th;
    return { u: a.x / this.tw, v: a.y / this.th, scale: a.scale, conf: a.conf, visible, suspect: a.suspect > 2, local: a.local };
  }

  /** An anchor's confidence when the frame `ref` was taken (was the target in plain view then?) */
  confAt(id, ref) {
    const a = this.anchors.get(id);
    if (!a || !ref || ref.epoch !== this.epoch) return null;
    let best = null;
    for (const h of a.history) if (h.tick <= ref.tick) best = h;
    return best ? best.conf : a.conf;
  }

  drop(id) {
    if (!this.anchors.delete(id)) return;
    // its patch's points become the scene's
    for (let i = 0; i < this.count; i++) if (this.owner[i] === id) this.owner[i] = -1;
  }

  /** The marks' own points tracked back again: a point that doesn't come back to where it started was sliding along
   *  an edge, or caught on something moving, and is dropped */
  _forwardBackward() {
    const jf = this.jsfeat;
    const idx = [];
    for (let i = 0; i < this.count; i++) if (this.owner[i] !== -1 && this.status[i]) idx.push(i);
    if (!idx.length) return;
    const n = idx.length;
    if (!this.fbFrom || this.fbFrom.length < n * 2) {
      this.fbFrom = new Float32Array(MAX_POINTS * 2);
      this.fbTo = new Float32Array(MAX_POINTS * 2);
      this.fbStatus = new Uint8Array(MAX_POINTS);
    }
    idx.forEach((i, k) => {
      this.fbFrom[k * 2] = this.currXY[i * 2];
      this.fbFrom[k * 2 + 1] = this.currXY[i * 2 + 1];
    });
    jf.optical_flow_lk.track(this.curr, this.prev, this.fbFrom, this.fbTo, n, WIN, 20, this.fbStatus, 0.01, 0.0007);
    idx.forEach((i, k) => {
      const e = Math.hypot(this.fbTo[k * 2] - this.prevXY[i * 2], this.fbTo[k * 2 + 1] - this.prevXY[i * 2 + 1]);
      if (!this.fbStatus[k] || e > 0.7) this.status[i] = 0;
    });
  }

  _moveAnchors(H, quality) {
    if (!this.anchors.size) return;
    const tw = this.tw;
    // how far the patch may wander from where the scene's motion alone puts the mark: in one frame, and in all
    const stepTol = Math.max(4, tw * 0.02);
    const driftTol = Math.max(6, tw * 0.03);
    for (const a of this.anchors.values()) {
      if (a.lost) continue;
      // where the scene's motion alone takes the mark (g), from where it was (a.x) and from where the scene alone
      // took it all along (a.g)
      const g = quality > 0 ? apply(H, a.x, a.y) : null;
      if (quality > 0) a.g = apply(H, a.g[0], a.g[1]) ?? a.g;
      // the patch's motion: how far its points moved beyond where the scene's motion took them (its residual), or,
      // when there's no scene motion this frame, how far they moved
      const dxs = [], dys = [];
      for (let i = 0; i < this.count; i++) {
        if (this.owner[i] !== a.id || !this.status[i]) continue;
        const px = this.prevXY[i * 2], py = this.prevXY[i * 2 + 1];
        const base = quality > 0 ? apply(H, px, py) : [px, py];
        if (!base) continue;
        dxs.push(this.currXY[i * 2] - base[0]);
        dys.push(this.currXY[i * 2 + 1] - base[1]);
      }
      a.local = dxs.length;
      let raw;
      if (dxs.length >= LOCAL_MIN) {
        const from = g ?? [a.x, a.y];
        const l = [from[0] + median(dxs), from[1] + median(dys)];
        // the patch's points moving apart from each other means they're on different things (a hand and the port);
        // the patch moving off from where the scene puts it, quickly or bit by bit, means it's following something
        // else (a hand going over it)
        const spread = mad(dxs) + mad(dys);
        const off = g && (Math.hypot(l[0] - g[0], l[1] - g[1]) > stepTol || Math.hypot(l[0] - a.g[0], l[1] - a.g[1]) > driftTol);
        if (off || spread > stepTol) {
          [a.x, a.y] = quality > 0 ? a.g : [a.x, a.y];
          a.suspect++;
          raw = 0.3;
          if (a.suspect > 2) this._dropLocal(a); // reseeded once it's clear again
        } else {
          [a.x, a.y] = l;
          // (the scene's estimate follows a trusted patch slowly, so real depth differences don't trip the check)
          a.g = [a.g[0] + (l[0] - a.g[0]) * 0.03, a.g[1] + (l[1] - a.g[1]) * 0.03];
          a.suspect = Math.max(0, a.suspect - 1);
          raw = g ? 1 : 0.7;
        }
      } else if (g) {
        [a.x, a.y] = g;
        a.g = [a.g[0] + (g[0] - a.g[0]) * 0.3, a.g[1] + (g[1] - a.g[1]) * 0.3];
        // the scene's motion alone: fine for a flat scene, but its patch is gone (covered, or turned away)
        raw = a.suspect ? 0.35 : dxs.length ? 0.6 : 0.55;
        a.suspect = Math.max(0, a.suspect - 1);
      } else {
        raw = 0.15;
      }
      if (g) a.scale *= localScale(H, a.x, a.y);
      raw *= 0.55 + 0.45 * quality;
      a.raw = raw;
      a.conf = a.conf * 0.75 + raw * 0.25;
      // (out of the frame counts as not seen: the model can't have seen it there either)
      const inFrame = a.x >= 0 && a.y >= 0 && a.x <= tw && a.y <= this.th;
      a.history.push({ tick: this.tick + 1, conf: inFrame ? a.conf : Math.min(a.conf, 0.3) });
      if (a.history.length > HISTORY) a.history.shift();
    }
  }

  /** A 12 × 12 sample of the picture round each mark (its size following the mark's): `motion` is how much it differs
   *  from the last frame's (a hand moving there), `change` how much from the one kept at the last check (something
   *  there is different now). Both are mean differences in grey levels (0–255), smoothed a little. */
  _patches() {
    const g = this.latest?.data;
    if (!g) return;
    const N = 12;
    for (const a of this.anchors.values()) {
      if (a.lost) continue;
      const R = Math.max(10, Math.min(this.tw * 0.12, this.tw * 0.05 * (a.scale || 1)));
      const cur = new Uint8Array(N * N);
      let k = 0;
      for (let j = 0; j < N; j++) {
        const y = Math.round(a.y + ((j + 0.5) / N - 0.5) * 2 * R);
        for (let i = 0; i < N; i++, k++) {
          const x = Math.round(a.x + ((i + 0.5) / N - 0.5) * 2 * R);
          cur[k] = x >= 0 && y >= 0 && x < this.tw && y < this.th ? g[y * this.tw + x] : 0;
        }
      }
      const diff = (p) => {
        if (!p) return 0;
        let d = 0;
        for (let i = 0; i < cur.length; i++) d += Math.abs(cur[i] - p[i]);
        return d / cur.length;
      };
      a.motion = (a.motion ?? 0) * 0.5 + diff(a.patch) * 0.5;
      if (!a.refPatch) a.refPatch = cur;
      a.change = diff(a.refPatch);
      a.patch = cur;
    }
  }

  /** How a mark's patch is doing: { motion, change, suspect, conf } (see _patches) */
  activity(id) {
    const a = this.anchors.get(id);
    if (!a || a.lost) return null;
    return { motion: a.motion ?? 0, change: a.change ?? 0, suspect: a.suspect > 0, conf: a.conf };
  }

  /** Keep a mark's patch as it is now, to compare later ones with (called when its step is checked) */
  markRef(id) {
    const a = this.anchors.get(id);
    if (a?.patch) a.refPatch = a.patch;
  }

  _dropLocal(a) {
    for (let i = 0; i < this.count; i++) if (this.owner[i] === a.id) this.status[i] = 0;
    a.local = 0;
  }

  /** Corners in the current frame (FAST, its threshold nudged to keep a few hundred of them) */
  _detect() {
    if (this._detectedAt === this.tick) return this._detected;
    const jf = this.jsfeat;
    jf.fast_corners.set_threshold(this.fastThreshold);
    const n = jf.fast_corners.detect(this.latest, this.corners, 6);
    if (n < 300 && this.fastThreshold > 6) this.fastThreshold -= 2;
    else if (n > 1500 && this.fastThreshold < 60) this.fastThreshold += 3;
    const list = this.corners.slice(0, n).sort((p, q) => q.score - p.score);
    this._detected = list;
    this._detectedAt = this.tick;
    return list;
  }

  _occupancy(cell) {
    const cols = Math.ceil(this.tw / cell);
    const occ = new Uint8Array(cols * Math.ceil(this.th / cell));
    for (let i = 0; i < this.count; i++) {
      const cx = (this.prevXY[i * 2] / cell) | 0, cy = (this.prevXY[i * 2 + 1] / cell) | 0;
      occ[cy * cols + cx]++;
    }
    return { occ, cols };
  }

  _add(x, y, owner) {
    if (this.count >= MAX_POINTS) return false;
    this.prevXY[this.count * 2] = x;
    this.prevXY[this.count * 2 + 1] = y;
    this.owner[this.count] = owner;
    this.drift[this.count * 2] = 0;
    this.drift[this.count * 2 + 1] = 0;
    this.count++;
    return true;
  }

  /** Top the scene's points up when they've thinned out, spread over the frame */
  _seed() {
    let global = 0;
    for (let i = 0; i < this.count; i++) if (this.owner[i] === -1) global++;
    if (global >= GLOBAL_MIN && this.tick % 20 !== 0) {
      for (const a of this.anchors.values()) if (!a.lost && a.local < LOCAL_MIN && a.suspect === 0) this._seedLocal(a);
      return;
    }
    if (global >= GLOBAL_TARGET) return;
    // (the new points are in the current frame, which becomes `prev` after the swap)
    const cell = 20;
    const { occ, cols } = this._occupancy(cell);
    for (const p of this._detect()) {
      if (global >= GLOBAL_TARGET) break;
      const ci = ((p.y / cell) | 0) * cols + ((p.x / cell) | 0);
      if (occ[ci] >= 2) continue;
      if (!this._add(p.x, p.y, -1)) break;
      occ[ci]++;
      global++;
    }
    for (const a of this.anchors.values()) if (!a.lost && a.local < LOCAL_MIN && a.suspect === 0) this._seedLocal(a);
  }

  /** Points close round an anchor, for its own patch */
  _seedLocal(a) {
    if (!this.latest) return;
    if (a.x < 0 || a.y < 0 || a.x > this.tw || a.y > this.th) return;
    const R = Math.max(16, this.tw * 0.05);
    let n = 0;
    for (let i = 0; i < this.count; i++) if (this.owner[i] === a.id) n++;
    for (const p of this._detect()) {
      if (n >= LOCAL_TARGET) break;
      if (Math.abs(p.x - a.x) > R || Math.abs(p.y - a.y) > R) continue;
      if (!this._add(p.x, p.y, a.id)) break;
      n++;
    }
    a.local = n;
  }
}

function median(list) {
  const s = list.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function mad(list) {
  const m = median(list);
  return median(list.map((v) => Math.abs(v - m)));
}
