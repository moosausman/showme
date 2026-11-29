// Your hands in the picture, found on the phone by MediaPipe's hand landmarker (vision.js): 21 points each, up to two
// hands, about 30 times a second. What they're for:
//   - the ink goes under your fingers (marks.js setHands: the hands' shapes, lib/handshape.js, mask the marks);
//   - pointing with your real finger: what it's pointing at goes to the model with what you say ("this one?");
//   - "that's it": your fingertip on the open step's target lights it up, before you press;
//   - checking: a step isn't judged done while your hand's over its target (it knows exactly, not just from the
//     tracker's points going missing).
// `?hands=fake` takes them from window.__showmeFakeHands(video) instead (the tests); `?hands=off` turns it off.
import { handDepth, handShape, isPointing, pointedAt } from "./lib/handshape.js";
import { loadVision, modelUrl, visionWanted } from "./vision.js";

const EVERY_MS = 33; // a look at most 30 times a second
const SLOW_MS = 66; // (15 on a phone where a look takes long)
const KEEP_MS = 3000; // looks kept: was a hand over the target when that frame was taken?

export class Hands {
  constructor({ mode = null } = {}) {
    this.mode = mode; // "fake" | "real" | "on" | "off" | null (decide: vision.js visionWanted)
    this.ready = false;
    this.hands = []; // [{ lm: [[u, v] × 21], handed, score }], normalised to the camera frame
    this.history = [];
    this.lastAt = 0;
    this.ms = 0;
    this.looks = 0;
    this.error = null;
  }

  get wanted() {
    return this.mode === "fake" || visionWanted(this.mode);
  }

  /** Load the landmarker (once, in the background); resolves when it's ready, or it couldn't be */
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
        const modelAssetPath = await modelUrl("hands");
        const options = (delegate) => ({
          baseOptions: { modelAssetPath, delegate },
          runningMode: "VIDEO",
          numHands: 2,
          minHandDetectionConfidence: 0.5,
          minHandPresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });
        try {
          this.landmarker = await vision.HandLandmarker.createFromOptions(fileset, options("GPU"));
        } catch {
          this.landmarker = await vision.HandLandmarker.createFromOptions(fileset, options("CPU"));
        }
        this.ready = true;
        return true;
      } catch (err) {
        this.error = err;
        console.warn("hand tracking isn't available:", err?.message || err);
        return false;
      } finally {
        this.starting = null;
      }
    })();
    return this.starting;
  }

  /** Look for hands in the video's current frame (vw × vh), at most every EVERY_MS; the hands found (the last look's,
   *  between looks) */
  detect(video, vw, vh, now = performance.now()) {
    if (!this.ready || !(vw > 0 && vh > 0)) return this.hands;
    if (now - this.lastAt < (this.ms > 30 ? SLOW_MS : EVERY_MS)) return this.hands;
    this.lastAt = now;
    const t0 = performance.now();
    let found = [];
    try {
      if (this.mode === "fake") found = window.__showmeFakeHands?.(video) || [];
      else {
        const ts = Math.max((this.ts || 0) + 1, Math.round(now)); // (its timestamps must go up)
        this.ts = ts;
        const r = this.landmarker.detectForVideo(video, ts);
        found = (r.landmarks || []).map((lm, i) => ({
          lm: lm.map((p) => [p.x, p.y]),
          handed: r.handedness?.[i]?.[0]?.categoryName || r.handednesses?.[i]?.[0]?.categoryName || "",
          score: r.handedness?.[i]?.[0]?.score ?? 1,
        }));
      }
    } catch (err) {
      this.error = err;
      found = [];
    }
    this.ms = this.ms * 0.8 + (performance.now() - t0) * 0.2;
    this.looks++;
    this.hands = found;
    this.history.push({ t: now, hands: found, vw, vh });
    while (this.history.length && now - this.history[0].t > KEEP_MS) this.history.shift();
    return found;
  }

  /** Forget them (the camera stopped, a frame was frozen) */
  clear() {
    this.hands = [];
    this.history = [];
  }

  /** The look at (or just before) time t */
  at(t) {
    let best = null;
    for (const h of this.history) if (h.t <= t + 16) best = h;
    return best;
  }

  /** Whether a hand was over the point (u, v) of the frame (normalised) at time t, give or take `pad` (a share of the
   *  frame's long side); null when it isn't known (no looks then) */
  coveredAt(t, u, v, pad = 0.015) {
    const look = this.at(t);
    if (!look || t - look.t > 250) return null;
    const { vw, vh } = look;
    const k = Math.max(vw, vh);
    return look.hands.some((h) => handDepth(handShape(h.lm, (a, b) => [a * vw, b * vh]), u * vw, v * vh, pad * k) > 0);
  }

  /** A hand pointing now: { at: what it points at, tip: its fingertip, lm }, normalised; or null */
  pointing() {
    for (const h of this.hands) if (isPointing(h.lm)) return { at: pointedAt(h.lm), tip: h.lm[8], lm: h.lm };
    return null;
  }
}
