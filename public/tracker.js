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
// Quick moves: each point's search starts where the last frame's motion says it'll be (so a pan is followed further
// than the pyramid alone could), and a frame's motion is only believed when most of its points agree with it. A frame
// that can't be tracked while the camera's still is a glitch (the marks are held); otherwise tracking's broken (a
// whip of the phone, a blur, the lens covered), and the marks aren't left stuck to the glass over whatever's there
// now, or carried on a guess: they're "unsure" (the app hides them) until the place they're on is seen again. For that the
// tracker remembers views of the scene (keyframes: their ORB features, lib/keyframes.js) as marks are made and the
// camera moves on, and matches the frame now against them; a match puts every mark from before back where it is now.
// A mark that's been off screen a while is checked the same way as it comes back into view (the chain drifts a
// little). The chain C holds within a "segment"; a break starts a new one, and a match joins the old one to it.
//
// Coordinates in and out are normalised to the full camera frame (0–1); inside, they're pixels of the small image.
import { apply, I3, inv, jacobian, localScale, mul, normalize, plausible } from "./lib/homography.js";
import { believable, covers, matchDescriptors, spread } from "./lib/keyframes.js";

const LONG_SIDE = 480;
const LEVELS = 4;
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
const MAX_SHIFT = 0.35; // a frame's motion moving the picture's middle further than this share of it isn't believed
const TRUST = { inliers: 10, share: 0.3 }; // a frame's motion is believed when this many points, and this share of them, agree with it
const STILL = 0.03; // a frame that can't be tracked while the camera's this still (share of the frame a frame) is a glitch, held
const JOLT = 16; // ...unless the picture's changed this much all over (mean grey-level difference, at an eighth of its size)
// keyframes: at most `max`, one every `every` frames at most (while there are marks and the view's new), `features` ORB
// features each (`small` of them from a copy at 0.7 size), corners at least `border` px in from the edge
const KF = { max: 8, every: 12, features: 200, levels: [[0.7, 120], [0.5, 80]], border: 17, minFeatures: 40, blur: 3, still: 0.015 };
// finding marks again: one keyframe tried every `every` frames (`eagerEvery` for `eager` frames after a break); a match
// needs `inliers` pairs that agree, a `share` of all pairs; a mark back in view after `offFor` frames off screen, or
// found again, is checked (up to `checks` tries) once the camera's `still` (a sharp frame: the surest match)
const RELOC = { every: 3, eagerEvery: 2, eager: 24, inliers: 16, share: 0.25, tol: 3, offFor: 30, checks: 4, still: 0.015, shortBreak: 8 };
const UMAX = Array.from({ length: 16 }, (_, v) => Math.round(Math.sqrt(225 - v * v))); // (a circle of radius 15)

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
    this.Ci = I3();
    this.history = [];
    this.hasPrev = false;
    this.epoch++;
    for (const a of this.anchors.values()) a.lost = true;
    this.lastH = null; // the last frame's motion: where the next frame's points start being looked for
    this.failRun = 0; // frames in a row that couldn't be tracked
    this.broken = false;
    this.brokeAt = -Infinity;
    this.seg = 1;
    this.kfs = [];
    this.nextKf = 1;
    this.kfAt = -Infinity;
    this.relocAt = -Infinity;
    this.relocTurn = 0;
    this.orb = null;
    this.feat = null;
    this.relocs = { tries: 0, found: 0, verified: 0, breaks: 0, ms: 0 };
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
      // (each point looked for where the last frame's motion says it'll be)
      const P = this.lastH;
      if (P) {
        for (let i = 0; i < this.count; i++) {
          const q = apply(P, this.prevXY[i * 2], this.prevXY[i * 2 + 1]);
          this.currXY[i * 2] = q ? q[0] : this.prevXY[i * 2];
          this.currXY[i * 2 + 1] = q ? q[1] : this.prevXY[i * 2 + 1];
        }
      }
      jf.optical_flow_lk.guess = !!P;
      jf.optical_flow_lk.track(this.prev, this.curr, this.prevXY, this.currXY, this.count, WIN, 20, this.status, 0.01, 0.0007);
      jf.optical_flow_lk.guess = false;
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
          // (only when most points agree: in a blurred frame a few can line up with a motion that isn't the camera's)
          const m = inliers >= TRUST.inliers && inliers >= good * TRUST.share ? this._refit(good) : null;
          if (m && plausible(m, tw, th, 1.25, MAX_SHIFT)) {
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
    if (quality > 0) {
      this.C = normalize(mul(H, this.C));
      this.lastH = H;
      this.failRun = 0;
      // (tracking again after a break: a new segment; what was marked before is found again by its keyframes)
      if (this.broken) this._mend();
    } else if (this.hasPrev) {
      // a frame that can't be tracked: with the camera still, a glitch (the marks are held where they are); moving
      // (a whip, a blur), or twice running, a break: the marks are hidden till their place is seen again, rather
      // than left on the glass or carried on a guess
      this.stats.fails++;
      const shift = this.lastH ? Math.hypot(this.lastH[2], this.lastH[5]) : 0;
      // (a still camera whose picture's all changed at once has been whipped away, or covered: a break too)
      if (this.failRun > 0 || shift > tw * STILL || this._jolt() > JOLT) this._break();
      this.failRun++;
      this.lastH = null;
    }
    this.Ci = inv(this.C) || this.Ci;
    this.tick++;
    this.history.push({ tick: this.tick, time: now, C: this.C, quality });
    if (this.history.length > HISTORY) this.history.shift();
    this._bookkeep();

    this._seed();
    if (!this.broken && this.anchors.size) {
      this._maybeKeyframe(quality);
      this._relocalize();
    }
    [this.prev, this.curr] = [this.curr, this.prev];
    this.hasPrev = true;
    this.stats = { points: this.count, good, inliers, quality, ms: performance.now() - t0, fails: this.stats.fails, tick: this.tick, broken: this.broken, seg: this.seg, kfs: this.kfs.length, ...this.relocs };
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
    return { epoch: this.epoch, seg: this.seg, tick: this.tick, C: this.C.slice(), time: performance.now() };
  }

  /** Whether a frame's ref is still in the tracker's chain (not from before it started over, or before a break) */
  _sameChain(ref) {
    return !!ref && ref.epoch === this.epoch && (ref.seg ?? this.seg) === this.seg && !this.broken;
  }

  /** A normalised point in the frame `ref` was taken at, where it is now; null if it can't be known. `reliable` is
   *  false when tracking failed in between (the camera moved too fast). */
  map(ref, u, v) {
    if (!this._sameChain(ref) || !this.tw) return null;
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
    if (!this._sameChain(ref) || !this.tw) return null;
    const Ci = inv(this.C);
    if (!Ci) return null;
    const p = apply(mul(ref.C, Ci), u * this.tw, v * this.th);
    return p ? [p[0] / this.tw, p[1] / this.th] : null;
  }

  /** Start following a point seen in the frame `ref` was taken at (or in the current frame, with no ref). `float`: for
   *  something that only needs to stay put in the scene, not on a particular thing (a 3D model in a clear space): when
   *  tracking breaks it's held where it is on the screen, not hidden, and goes on from there with the scene */
  anchor(ref, u, v, { float = false } = {}) {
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
      // (where it is in the segment's world, frame 0's pixels: put back from this when it's found again; one made while
      // tracking's broken belongs to the segment that starts when it's tracking again, being placed in a frame of it)
      seg: this.broken ? this.seg + 1 : this.seg,
      w: apply(this.Ci, at.u * this.tw, at.v * this.th) || [at.u * this.tw, at.v * this.th],
      unsure: false,
      float,
      seen: [], // keyframes it's in, newest last
      at: {}, // where it is in each of them (their pixels): put back from this, exactly, when one's matched
      offSince: -1,
      verify: 0, // (tries left at checking where it is against a keyframe)
    };
    this.anchors.set(id, a);
    this._seedLocal(a);
    // (a keyframe soon, if no remembered view covers where it is)
    this.kfAt = -Infinity;
    return id;
  }

  /** How the surface round an anchor has turned, tilted and grown on the screen since the anchor was made: the
   *  Jacobian of the scene's motion there, [j00, j01, j10, j11] (dimensionless, so the same on the screen); null if it
   *  can't be known. Marks draw themselves through it (lib/surface.js), so they look drawn on the thing. */
  surface(id) {
    const a = this.anchors.get(id);
    if (!a || a.lost || a.unsure || !a.Cb) return null;
    if (a.Jtick === this.tick) return a.J;
    const Ci = inv(a.Cb);
    a.J = Ci ? jacobian(mul(this.C, Ci), a.pb[0], a.pb[1]) : null;
    a.Jtick = this.tick;
    return a.J;
  }

  /** An anchor's state: { u, v, scale, conf, visible, suspect, sure }; `sure` false while where it is isn't known
   *  (tracking broke, and its place hasn't been seen again yet) */
  get(id) {
    const a = this.anchors.get(id);
    if (!a || a.lost) return null;
    const visible = a.x >= 0 && a.y >= 0 && a.x <= this.tw && a.y <= this.th;
    return { u: a.x / this.tw, v: a.y / this.th, scale: a.scale, conf: a.conf, visible, suspect: a.suspect > 2, local: a.local, sure: !a.unsure && (!this.broken || a.float) };
  }

  /** An anchor's confidence when the frame `ref` was taken (was the target in plain view then?) */
  confAt(id, ref) {
    const a = this.anchors.get(id);
    if (!a || !ref || ref.epoch !== this.epoch) return null;
    let best = null;
    for (const h of a.history) if (h.tick <= ref.tick) best = h;
    return best ? best.conf : a.conf;
  }

  /** Whether something was going over an anchor's spot around the frame `ref` was taken at: its patch moving apart
   *  from the scene (a hand), in that frame or the two either side; null if it can't be known. Only that: a patch
   *  that's just hard to follow (a plain surface, a blurred or late frame) isn't covered. */
  coveredAt(id, ref) {
    const a = this.anchors.get(id);
    if (!a || a.unsure || !ref || ref.epoch !== this.epoch) return null;
    let seen = false;
    for (const h of a.history) {
      if (Math.abs(h.tick - ref.tick) > 2) continue;
      seen = true;
      if (h.sus) return true;
    }
    return seen ? false : null;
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
      if (a.lost || a.unsure) continue;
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
      a.history.push({ tick: this.tick + 1, conf: inFrame ? a.conf : Math.min(a.conf, 0.3), sus: a.suspect > 0 });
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
      if (a.lost || a.unsure) continue;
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
    if (!a || a.lost || a.unsure) return null;
    return { motion: a.motion ?? 0, change: a.change ?? 0, suspect: a.suspect > 0, conf: a.conf };
  }

  // ---------------------------------------------------------------- breaks, keyframes, finding marks again

  /** How much the whole picture changed since the last frame: the mean difference of their smallest pyramid levels */
  _jolt() {
    const a = this.curr.data[LEVELS - 1], b = this.prev.data[LEVELS - 1];
    if (!a || !b || a.cols !== b.cols) return 0;
    const n = a.cols * a.rows;
    let d = 0;
    for (let i = 0; i < n; i++) d += Math.abs(a.data[i] - b.data[i]);
    return d / n;
  }

  /** Tracking's broken (frames in a row that couldn't be tracked): where everything is isn't known any more */
  _break() {
    if (this.broken) return;
    this.broken = true;
    this.brokeAt = this.tick;
    this.lastH = null;
    this.relocs.breaks++;
    for (const a of this.anchors.values()) {
      if (a.lost) continue;
      if (!a.float) a.unsure = true;
      this._dropLocal(a);
    }
  }

  /** Tracking again after a break: a new segment of the chain. What was marked before stays unsure until a keyframe
   *  of its own segment is matched (_relocalize); after a short break, marks whose segment has no keyframe to be found
   *  by are taken to be where the chain left them (better than gone for good) */
  _mend() {
    const short = this.tick - this.brokeAt <= RELOC.shortBreak;
    const old = this.seg;
    this.broken = false;
    this.seg++;
    const findable = new Set(this.kfs.map((k) => k.seg));
    for (const a of this.anchors.values()) {
      // (one that floats goes on in the new segment from where it was held, its old views of the scene forgotten)
      if (a.float && !a.lost && a.seg === old) {
        a.seg = this.seg;
        a.seen = [];
        a.at = {};
        a.verify = 0;
        continue;
      }
      if (a.lost || !a.unsure) continue;
      if (short && a.seg === old && !findable.has(old)) {
        a.seg = this.seg;
        a.unsure = false;
        a.conf = Math.min(a.conf, 0.5);
      }
    }
  }

  /** Every frame, after the marks have moved: where each is in its segment's world (to put it back from), and the
   *  ones coming back into view after a while away, to be checked against a keyframe */
  _bookkeep() {
    // (where each is in the world is kept from calm frames only: in a quick move its patch can be fooled by the blur)
    const calm = !this.lastH || Math.hypot(this.lastH[2], this.lastH[5]) < this.tw * 0.03;
    for (const a of this.anchors.values()) {
      if (a.lost || a.unsure) continue;
      const w = calm ? apply(this.Ci, a.x, a.y) : null;
      if (w) a.w = w;
      const inFrame = a.x >= 0 && a.y >= 0 && a.x <= this.tw && a.y <= this.th;
      if (!inFrame) {
        if (a.offSince < 0) a.offSince = this.tick;
      } else {
        if (a.offSince >= 0 && this.tick - a.offSince >= RELOC.offFor) a.verify = RELOC.checks;
        a.offSince = -1;
      }
    }
  }

  /** This frame's ORB features (worked out once a frame, when needed): FAST corners on smaller, smoothed copies of it
   *  (at 0.7 and 0.5 its size: quicker, and something seen nearer or further away still matches), the strongest
   *  spread over the picture, each with its angle (which way the picture round it is brightest, so a turned phone
   *  still matches) and its descriptor → { n, pts: Float32Array [x, y…] (px of this frame), desc: Uint8Array (n × 32) } */
  _features() {
    if (this.feat && this.feat.tick === this.tick) return this.feat;
    const jf = this.jsfeat;
    const t = jf.U8_t | jf.C1_t;
    if (!this.orb) {
      this.orb = {
        levels: KF.levels.map(([k]) => {
          const w = Math.round(this.tw * k), h = Math.round(this.th * k);
          return { k, img: new jf.matrix_t(w, h, t), blur: new jf.matrix_t(w, h, t), threshold: 20 };
        }),
        desc: new jf.matrix_t(32, KF.features, t),
      };
    }
    const o = this.orb;
    const pts = new Float32Array(KF.features * 2);
    const desc = new Uint8Array(KF.features * 32);
    let n = 0;
    KF.levels.forEach(([k, budget], li) => {
      const L = o.levels[li];
      // (half size is the tracker's own pyramid's next level, already made; other sizes are made from the frame)
      const half = k === 0.5 && this.curr.data[1]?.cols === L.img.cols && this.curr.data[1]?.rows === L.img.rows;
      if (!half) jf.imgproc.resample(this.latest, L.img, L.img.cols, L.img.rows);
      jf.imgproc.gaussian_blur(half ? this.curr.data[1] : L.img, L.blur, KF.blur, 0);
      const img = L.blur;
      jf.fast_corners.set_threshold(L.threshold);
      const found = jf.fast_corners.detect(img, this.corners, KF.border);
      // (its threshold nudged to find a few times the corners it keeps)
      if (found < budget * 2 && L.threshold > 6) L.threshold -= 2;
      else if (found > budget * 6 && L.threshold < 80) L.threshold += 2;
      const list = spread(this.corners.slice(0, found).sort((p, q) => q.score - p.score), img.cols, img.rows, { cell: Math.round(48 * k), perCell: 3, max: Math.min(budget, KF.features - n) });
      if (!list.length) return;
      for (const p of list) p.angle = icAngle(img.data, img.cols, p.x, p.y);
      jf.orb.describe(img, list, list.length, o.desc);
      desc.set(o.desc.data.subarray(0, list.length * 32), n * 32);
      for (const p of list) {
        pts[n * 2] = p.x / k;
        pts[n * 2 + 1] = p.y / k;
        n++;
      }
    });
    // (the corners this frame were found again for this: the tracker's own are looked for afresh if it needs them)
    this._detectedAt = -1;
    this.feat = { tick: this.tick, n, pts: pts.slice(0, n * 2), desc: desc.slice(0, n * 32) };
    return this.feat;
  }

  /** Remember this view (a keyframe), when there are marks, tracking's good, and none of this segment's keyframes
   *  covers it already; the marks in view are noted as in it (or in the one that covers the view) */
  _maybeKeyframe(quality) {
    if (quality < 0.45 || this.tick - this.kfAt < KF.every) return;
    // (only with the camera nearly still: a frame taken mid-move is blurred, and the chain's least sure then)
    if (this.lastH && Math.hypot(this.lastH[2], this.lastH[5]) > this.tw * KF.still) return;
    let k = null;
    for (const kf of this.kfs) if (kf.seg === this.seg && covers(mul(kf.C, this.Ci), this.tw, this.th)) k = kf;
    const fresh = !k;
    if (!k) {
      const f = this._features();
      this.kfAt = this.tick;
      if (f.n < KF.minFeatures) return; // (too plain to be found again by)
      k = { id: this.nextKf++, seg: this.seg, tick: this.tick, C: this.C.slice(), n: f.n, pts: f.pts, desc: f.desc };
      this.kfs.push(k);
      // (at most KF.max: the oldest that no mark's in goes first, else the oldest)
      while (this.kfs.length > KF.max) {
        const used = new Set();
        for (const a of this.anchors.values()) if (!a.lost) for (const id of a.seen) used.add(id);
        const i = this.kfs.findIndex((x) => !used.has(x.id));
        const [gone] = this.kfs.splice(i >= 0 ? i : 0, 1);
        for (const a of this.anchors.values()) {
          a.seen = a.seen.filter((id) => id !== gone.id);
          delete a.at[gone.id];
        }
      }
    } else this.kfAt = this.tick;
    const m = Math.min(this.tw, this.th) * 0.04;
    // (where each mark in view is in it: this frame's pixels for a new one; through the chain for one taken earlier)
    const toK = fresh ? null : mul(k.C, this.Ci);
    for (const a of this.anchors.values()) {
      if (a.lost || a.unsure || a.seg !== k.seg) continue;
      if (!(a.x > m && a.y > m && a.x < this.tw - m && a.y < this.th - m)) continue;
      if (!a.seen.includes(k.id)) {
        const p = fresh ? [a.x, a.y] : apply(toK, a.x, a.y);
        if (!p) continue;
        a.seen.push(k.id);
        a.at[k.id] = p;
        if (a.seen.length > 4) delete a.at[a.seen.shift()];
      }
    }
  }

  /** Finding marks again: the unsure ones (tracking broke since), and the ones just back in view after a while off
   *  screen. One keyframe tried every few frames (one they're in: the newest first, in turn); a match puts them where
   *  it says they are */
  _relocalize() {
    // (every frame just after a break, while the marks are hidden; every few frames otherwise)
    const eager = this.tick - this.brokeAt <= RELOC.eager;
    if (this.tick - this.relocAt < (eager ? RELOC.eagerEvery : RELOC.every)) return;
    // (the unsure, whenever; checking one that's in view, only with the camera still, for a sharp frame)
    const still = !this.lastH || Math.hypot(this.lastH[2], this.lastH[5]) < this.tw * RELOC.still;
    const inView = (a) => a.x >= 0 && a.y >= 0 && a.x <= this.tw && a.y <= this.th;
    const want = [...this.anchors.values()].filter((a) => !a.lost && (a.unsure || (a.verify > 0 && still && inView(a))));
    if (!want.length) return;
    // (the keyframes they're in: each one's first (taken as it was made: the chain was surest of it then) ahead of the
    // rest, newest first)
    const first = [...new Set(want.map((a) => a.seen[0]).filter(Boolean))];
    const rest = [...new Set(want.flatMap((a) => a.seen.slice(1)))].filter((id) => !first.includes(id));
    const byId = new Map(this.kfs.map((k) => [k.id, k]));
    const newest = (ids) => ids.map((id) => byId.get(id)).filter(Boolean).sort((p, q) => q.tick - p.tick);
    const list = [...newest(first), ...newest(rest)];
    if (!list.length) return;
    this.relocAt = this.tick;
    const k = list[this.relocTurn++ % list.length];
    const t0 = performance.now();
    this.relocs.tries++;
    const H = this._match(k);
    this.relocs.ms = this.relocs.ms * 0.8 + (performance.now() - t0) * 0.2;
    if (H) this._found(k, H);
    // (a try used up for each mark being checked that's in that keyframe)
    for (const a of want) if (!a.unsure && a.verify > 0 && a.seen.includes(k.id)) a.verify--;
  }

  /** The frame now matched against a keyframe: the homography from the keyframe's pixels to the frame's, or null */
  _match(k) {
    const jf = this.jsfeat;
    const f = this._features();
    if (f.n < RELOC.inliers || k.n < RELOC.inliers) return null;
    const pairs = matchDescriptors(f.desc, f.n, k.desc, k.n, { maxDist: 64, ratio: 0.8 });
    if (pairs.length < RELOC.inliers) return null;
    if (!this.rel) {
      const N = KF.features;
      this.rel = {
        from: Array.from({ length: N }, () => ({ x: 0, y: 0 })), to: Array.from({ length: N }, () => ({ x: 0, y: 0 })),
        inFrom: Array.from({ length: N }, () => ({ x: 0, y: 0 })), inTo: Array.from({ length: N }, () => ({ x: 0, y: 0 })),
        model: new jf.matrix_t(3, 3, jf.F32_t | jf.C1_t), fit: new jf.matrix_t(3, 3, jf.F32_t | jf.C1_t), mask: new jf.matrix_t(N, 1, jf.U8_t | jf.C1_t),
        params: new jf.ransac_params_t(4, RELOC.tol, 0.6, 0.995),
      };
    }
    const r = this.rel;
    const n = pairs.length;
    pairs.forEach(([i, j], q) => {
      r.from[q].x = k.pts[j * 2];
      r.from[q].y = k.pts[j * 2 + 1];
      r.to[q].x = f.pts[i * 2];
      r.to[q].y = f.pts[i * 2 + 1];
    });
    if (!jf.motion_estimator.ransac(r.params, this.kernel, r.from, r.to, n, r.model, r.mask, 1500)) return null;
    let m = 0;
    for (let q = 0; q < n; q++) {
      if (!r.mask.data[q]) continue;
      r.inFrom[m].x = r.from[q].x;
      r.inFrom[m].y = r.from[q].y;
      r.inTo[m].x = r.to[q].x;
      r.inTo[m].y = r.to[q].y;
      m++;
    }
    if (m < RELOC.inliers || m < n * RELOC.share) return null;
    let H = Array.from(r.model.data.subarray(0, 9));
    if (this.kernel.run(r.inFrom, r.inTo, r.fit, m) > 0) {
      const g = Array.from(r.fit.data.subarray(0, 9));
      if (g.every(Number.isFinite)) H = g;
    }
    H = normalize(H);
    return believable(H, this.tw, this.th) ? H : null;
  }

  /** A keyframe matched: `H` takes its pixels to the frame's now. Its segment's world, seen now through H · its chain,
   *  joins this segment's (every mark from that segment put back where it is now, every keyframe of it kept usable);
   *  in this segment, the marks just back in view and in it are moved to where it says they are */
  _found(k, H) {
    const T = normalize(mul(H, k.C)); // (k's segment's world → the frame now)
    if (k.seg !== this.seg) {
      const X = mul(this.Ci, T); // (k's segment's world → this segment's)
      const Xi = inv(X);
      if (!Xi) return;
      const from = k.seg;
      for (const a of this.anchors.values()) {
        if (a.lost || a.seg !== from) continue;
        // (one that's in the keyframe: exactly where it is in it; the rest, through the world of their segment)
        const p = a.at[k.id] ? apply(H, a.at[k.id][0], a.at[k.id][1]) : apply(T, a.w[0], a.w[1]);
        if (!p) continue;
        this._putBack(a, p);
        a.Cb = mul(a.Cb, Xi);
        a.seg = this.seg;
        // (checked again once the camera's still: found mid-move, from a blurred frame, it can be a little out)
        a.verify = RELOC.checks;
      }
      for (const kf of this.kfs) {
        if (kf.seg !== from) continue;
        kf.C = normalize(mul(kf.C, Xi));
        kf.seg = this.seg;
      }
      this.relocs.found++;
      return;
    }
    // (a check from a frame taken mid-move isn't trusted: only with the camera still)
    const still = !this.lastH || Math.hypot(this.lastH[2], this.lastH[5]) < this.tw * RELOC.still;
    if (!still) return;
    for (const a of this.anchors.values()) {
      if (a.lost || a.unsure || a.seg !== this.seg || !(a.verify > 0) || !a.at[k.id]) continue;
      const p = apply(H, a.at[k.id][0], a.at[k.id][1]);
      a.verify = 0;
      if (!p) continue;
      if (Math.hypot(p[0] - a.x, p[1] - a.y) > 1.5) this._putBack(a, p);
      this.relocs.verified++;
    }
  }

  /** A mark put back at (x, y) of the frame now: sure again, its patch started afresh there */
  _putBack(a, p) {
    this._dropLocal(a);
    [a.x, a.y] = p;
    a.g = [p[0], p[1]];
    a.w = apply(this.Ci, p[0], p[1]) || a.w;
    a.unsure = false;
    a.suspect = 0;
    a.conf = Math.max(a.conf, 0.8);
    a.raw = 0.8;
    a.patch = null;
    a.refPatch = null;
    a.motion = 0;
    a.history.push({ tick: this.tick, conf: a.conf });
    if (a.history.length > HISTORY) a.history.shift();
    this._seedLocal(a);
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
      for (const a of this.anchors.values()) if (!a.lost && !a.unsure && a.local < LOCAL_MIN && a.suspect === 0) this._seedLocal(a);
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
    for (const a of this.anchors.values()) if (!a.lost && !a.unsure && a.local < LOCAL_MIN && a.suspect === 0) this._seedLocal(a);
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

/** Which way the picture round (x, y) is brightest (its intensity centroid, in a circle of radius 15), in radians:
 *  ORB turns its descriptor by it */
function icAngle(g, w, x, y) {
  let m01 = 0, m10 = 0;
  for (let v = -15; v <= 15; v++) {
    const u0 = UMAX[Math.abs(v)];
    const row = (y + v) * w + x;
    for (let u = -u0; u <= u0; u++) {
      const val = g[row + u];
      m10 += u * val;
      m01 += v * val;
    }
  }
  return Math.atan2(m01, m10);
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
