// The rear camera (and the mic, in the same permission prompt), a callback for every new video frame, and frames
// captured as JPEG for the model with an id, a time and the tracker's reference for that exact frame.

export async function openCamera({ audio = true } = {}) {
  if (!navigator.mediaDevices?.getUserMedia) {
    const err = new Error(window.isSecureContext ? "This browser can't use the camera." : "The camera needs https (or localhost).");
    err.code = "no_camera_api";
    throw err;
  }
  const video = { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } };
  const mic = audio ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } : false;
  try {
    return await navigator.mediaDevices.getUserMedia({ video, audio: mic });
  } catch (err) {
    // the mic refused or missing shouldn't cost the camera
    if (audio && (err.name === "NotFoundError" || err.name === "NotAllowedError" || err.name === "OverconstrainedError")) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video, audio: false });
        s.micError = err;
        return s;
      } catch (err2) {
        err2.code = err2.name === "NotAllowedError" ? "camera_denied" : "camera_failed";
        throw err2;
      }
    }
    err.code = err.name === "NotAllowedError" ? "camera_denied" : "camera_failed";
    throw err;
  }
}

/** Just the mic (AR mode, where the camera belongs to the AR session) */
export async function openMic() {
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  } catch (err) {
    err.code = err.name === "NotAllowedError" ? "mic_denied" : "mic_failed";
    throw err;
  }
}

/** Call `cb(now, meta)` for each new frame the video shows (requestVideoFrameCallback where there is one) */
export function onEveryFrame(video, cb) {
  let stopped = false;
  if (typeof video.requestVideoFrameCallback === "function") {
    const step = (now, meta) => {
      if (stopped) return;
      cb(now, meta);
      video.requestVideoFrameCallback(step);
    };
    video.requestVideoFrameCallback(step);
  } else {
    let last = -1;
    const step = (now) => {
      if (stopped) return;
      if (video.currentTime !== last && video.readyState >= 2) {
        last = video.currentTime;
        cb(now, null);
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  return () => {
    stopped = true;
  };
}

/** Frames for the model: the video drawn small (768 px on its long side by default), as JPEG */
export class FrameGrabber {
  constructor({ longSide = 768, quality = 0.7, stamp = true } = {}) {
    this.longSide = longSide;
    this.quality = quality;
    this.stamp = stamp;
    this.canvas = document.createElement("canvas");
    this.ctx = this.canvas.getContext("2d");
    this.nextId = 1;
    this.sent = []; // { id, time, ref, w, h }, the last few seconds
    this.latencies = []; // how long after sending a frame the model answered about it (when it named the frame)
  }

  /** Draw the frame the video shows now; returns { id, time, w, h, canvas } (call in the frame callback so the
   *  tracker's ref is for the same frame) */
  grab(video, vw, vh, ref, longSide = this.longSide) {
    const k = Math.min(1, longSide / Math.max(vw, vh));
    const w = Math.round(vw * k), h = Math.round(vh * k);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.ctx.drawImage(video, 0, 0, w, h);
    // (what's drawn over the picture for the model: what you drew with your finger)
    this.overlay?.(this.ctx, w, h);
    const id = this.nextId++;
    if (this.stamp) {
      // the frame's number, small in a corner, so the model can say which frame it pointed in (it's told so)
      const s = Math.max(11, Math.round(h * 0.028));
      this.ctx.font = `600 ${s}px ui-monospace, Menlo, monospace`;
      const text = `F${id}`;
      const tw = this.ctx.measureText(text).width;
      this.ctx.fillStyle = "rgba(0,0,0,0.72)";
      this.ctx.fillRect(4, h - s - 10, tw + 10, s + 6);
      this.ctx.fillStyle = "#fff";
      this.ctx.fillText(text, 9, h - 8);
    }
    const frame = { id, time: performance.now(), ref, w, h, canvas: this.canvas };
    this.sent.push({ id, time: frame.time, ref, w, h });
    while (this.sent.length > 12) this.sent.shift();
    return frame;
  }

  /** The frame as base64 JPEG (no data: prefix) */
  async jpeg(quality = this.quality) {
    const blob = await new Promise((res) => this.canvas.toBlob(res, "image/jpeg", quality));
    if (!blob) return this.canvas.toDataURL("image/jpeg", quality).split(",")[1];
    return blobToBase64(blob);
  }

  /** Which sent frame a model's answer arriving now is about: the one it names (when it's one we sent recently), else
   *  the last one sent long enough ago for the model to have answered about it: `lagMs`, or, once the model has named
   *  frames, a little under how long it usually takes */
  pick(frameId, lagMs = 300, now = performance.now()) {
    if (Number.isFinite(frameId)) {
      const named = this.sent.find((f) => f.id === Math.round(frameId));
      if (named && named.time <= now) {
        this.latencies.push(now - named.time);
        if (this.latencies.length > 8) this.latencies.shift();
        return named;
      }
    }
    const lag = this.typicalLag(lagMs);
    let best = null;
    for (const f of this.sent) if (f.time <= now - lag) best = f;
    return best ?? this.sent[0] ?? null;
  }

  typicalLag(fallback = 300) {
    if (!this.latencies.length) return fallback;
    const s = this.latencies.slice().sort((a, b) => a - b);
    return Math.min(1600, Math.max(fallback, s[s.length >> 1] - 150));
  }
}

export async function blobToBase64(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  return bytesToBase64(buf);
}

export function bytesToBase64(bytes) {
  let s = "";
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(s);
}

export function base64ToBytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** For a step check: a close-up round the target (side `side` px of the video, centred on (cx, cy) in video pixels,
 *  kept inside the frame) drawn at `out` px, and a small picture of the whole frame (`thumbSide` px on its long side) */
const cropCanvas = typeof document !== "undefined" ? document.createElement("canvas") : null;
const thumbCanvas = typeof document !== "undefined" ? document.createElement("canvas") : null;
export function checkShot(video, vw, vh, cx, cy, side, out = 384, thumbSide = 256) {
  side = Math.round(Math.min(side, vw, vh));
  const x0 = Math.round(Math.min(Math.max(0, cx - side / 2), vw - side));
  const y0 = Math.round(Math.min(Math.max(0, cy - side / 2), vh - side));
  cropCanvas.width = out;
  cropCanvas.height = out;
  cropCanvas.getContext("2d").drawImage(video, x0, y0, side, side, 0, 0, out, out);
  const k = thumbSide / Math.max(vw, vh);
  thumbCanvas.width = Math.round(vw * k);
  thumbCanvas.height = Math.round(vh * k);
  thumbCanvas.getContext("2d").drawImage(video, 0, 0, thumbCanvas.width, thumbCanvas.height);
  const jpeg = (c, q) => new Promise((r) => c.toBlob(r, "image/jpeg", q)).then((b) => (b ? blobToBase64(b) : c.toDataURL("image/jpeg", q).split(",")[1]));
  return { w: out, h: out, crop: { x0, y0, side }, image: jpeg(cropCanvas, 0.8), thumb: jpeg(thumbCanvas, 0.7) };
}

/** For the artist: the spot a drawing goes in (a box {x0, y0, x1, y1} of the video, 0–1, with a little room round it)
 *  as a JPEG, `long` px on its long side → base64, or null if there's no picture */
const spotCanvas = typeof document !== "undefined" ? document.createElement("canvas") : null;
export async function spotShot(video, box, long = 512) {
  const vw = video?.videoWidth, vh = video?.videoHeight;
  if (!vw || !vh || !spotCanvas) return null;
  const pad = 0.06;
  const x0 = Math.max(0, (box.x0 - pad) * vw), y0 = Math.max(0, (box.y0 - pad) * vh);
  const x1 = Math.min(vw, (box.x1 + pad) * vw), y1 = Math.min(vh, (box.y1 + pad) * vh);
  const w = x1 - x0, h = y1 - y0;
  if (w < 8 || h < 8) return null;
  const k = Math.min(1, long / Math.max(w, h));
  spotCanvas.width = Math.max(1, Math.round(w * k));
  spotCanvas.height = Math.max(1, Math.round(h * k));
  try {
    spotCanvas.getContext("2d").drawImage(video, x0, y0, w, h, 0, 0, spotCanvas.width, spotCanvas.height);
    const blob = await new Promise((r) => spotCanvas.toBlob(r, "image/jpeg", 0.8));
    return blob ? await blobToBase64(blob) : spotCanvas.toDataURL("image/jpeg", 0.8).split(",")[1];
  } catch {
    return null;
  }
}
