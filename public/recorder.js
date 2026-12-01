// Replay: a clip of the session as you saw it (the camera, the marks drawing in and following, the cursor buddy, the
// captions and the step card) with showme's voice and yours, to share or save. Phones can't screen-record from a web
// page, so it's drawn again onto a canvas each frame and recorded with MediaRecorder.
import { coverMap } from "./lib/cover.js";
import { drawPill, drawShape, GOOD, INK, roundRect, roundRectPath, WRONG, wrapLines } from "./lib/markshape.js";

const MAX_MS = 90_000;
const FONT = `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
const TYPES = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];

export const canRecord = () =>
  typeof MediaRecorder !== "undefined" && typeof HTMLCanvasElement.prototype.captureStream === "function";

export class Recorder {
  /** scene() → { source, iw, ih, marks, buddy, root } : what's on screen now (root: the app element, for the rest) */
  constructor({ scene, sound, onTick }) {
    this.scene = scene;
    this.sound = sound;
    this.onTick = onTick;
    this.rec = null;
  }

  get recording() {
    return !!this.rec;
  }

  start() {
    if (this.rec) return;
    const { root } = this.scene();
    const r = root.getBoundingClientRect();
    const k = Math.min(2, 1080 / Math.max(r.width, r.height));
    this.k = k;
    this.canvas = document.createElement("canvas");
    this.canvas.width = Math.round((r.width * k) / 2) * 2;
    this.canvas.height = Math.round((r.height * k) / 2) * 2;
    this.ctx = this.canvas.getContext("2d");
    const stream = this.canvas.captureStream(30);
    const audio = this.sound.recordStream?.();
    for (const t of audio?.getAudioTracks() ?? []) stream.addTrack(t);
    this.mime = TYPES.find((t) => MediaRecorder.isTypeSupported(t)) || "";
    this.chunks = [];
    this.rec = new MediaRecorder(stream, this.mime ? { mimeType: this.mime, videoBitsPerSecond: 4_000_000 } : {});
    this.rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.t0 = performance.now();
    this.rec.start(1000);
    const loop = (now) => {
      if (!this.rec) return;
      this.draw(now);
      this.onTick?.(now - this.t0);
      if (now - this.t0 > MAX_MS) this.stop();
      else this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  /** Stop; resolves with { blob, type, ms } */
  stop() {
    if (!this.rec) return Promise.resolve(null);
    const rec = this.rec;
    this.rec = null;
    cancelAnimationFrame(this.raf);
    const ms = performance.now() - this.t0;
    this.sound.stopRecordStream?.();
    return new Promise((resolve) => {
      rec.onstop = () => {
        const type = (this.mime || rec.mimeType || "video/webm").split(";")[0];
        resolve({ blob: new Blob(this.chunks, { type }), type, ms });
      };
      try {
        rec.stop();
      } catch {
        resolve(null);
      }
    });
  }

  draw(now) {
    const { source, iw, ih, marks, buddy, root, spot, hands, reticle, models = null } = this.scene();
    const ctx = this.ctx;
    const k = this.k;
    const W = this.canvas.width, H = this.canvas.height;
    const rootRect = root.getBoundingClientRect();
    const at = (el) => {
      const r = el.getBoundingClientRect();
      return { x: (r.left - rootRect.left) * k, y: (r.top - rootRect.top) * k, w: r.width * k, h: r.height * k };
    };
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);
    // the camera (or the frozen frame), as the screen shows it
    if (source && iw && ih) {
      const map = coverMap(W, H, iw, ih);
      try {
        ctx.drawImage(source, map.offX, map.offY, iw * map.scale, ih * map.scale);
      } catch {
        /* no frame yet */
      }
    }
    // the spotlight round the target
    if (spot?.on && spot.box) {
      const b = spot.box;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      if (b.M) {
        // (the hole turned and tilted with the surface, as on screen)
        const M = b.M;
        ctx.translate(b.cx * k, b.cy * k);
        ctx.transform(M[0], M[2], M[1], M[3], 0, 0);
        roundRectPath(ctx, (-b.hw / 2) * k, (-b.hh / 2) * k, b.hw * k, b.hh * k, b.r * k);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      } else roundRectPath(ctx, b.x * k, b.y * k, b.w * k, b.h * k, Math.min(26, Math.min(b.w, b.h) / 2) * k);
      ctx.fillStyle = "rgba(0,0,0,0.42)";
      ctx.fill("evenodd");
      ctx.restore();
    }
    // the 3D models (their own canvas: model3d.js), and their labels with their lines
    if (models?.canvas && models.items?.size) {
      try {
        // (an X-ray as it's seen: the real thing darkened within its outline under it, its insides only within that
        // outline unless they've been pulled out, and your hand in front of them)
        const xr = models.xrayShown && models.xrayCanvas;
        if (xr) ctx.drawImage(models.xrayCanvas, 0, 0, W, H);
        ctx.save();
        if (xr && models.clipPts?.length > 2) {
          ctx.beginPath();
          models.clipPts.forEach(([x, y], i) => (i ? ctx.lineTo(x * k, y * k) : ctx.moveTo(x * k, y * k)));
          ctx.closePath();
          ctx.clip();
        }
        ctx.drawImage(models.canvas, 0, 0, W, H);
        ctx.restore();
        if (xr && models.handShown && models.handCanvas) ctx.drawImage(models.handCanvas, 0, 0, W, H);
      } catch {
        /* not drawn yet */
      }
      for (const l of models.clipLabels()) {
        ctx.save();
        ctx.globalAlpha = l.alpha;
        ctx.strokeStyle = "rgba(255,255,255,0.9)";
        ctx.lineWidth = 1.6 * k;
        ctx.beginPath();
        ctx.moveTo(l.line[0] * k, l.line[1] * k);
        ctx.lineTo(l.line[2] * k, l.line[3] * k);
        ctx.stroke();
        ctx.restore();
        drawPill(ctx, l.text, (l.x + l.w / 2) * k, (l.y + l.h / 2) * k, { k, alpha: l.alpha, num: l.num, size: 21 });
      }
    }
    // the ink and the buddy: on a layer of their own when your hands are in view, so they can be cut out of it (the ink
    // goes under your fingers in the clip too, as on the screen); the labels on top, faded where a hand's over them
    const pills = [];
    const handShapes = hands || [];
    let L = ctx;
    if (handShapes.length) {
      this.layer ||= document.createElement("canvas");
      if (this.layer.width !== W || this.layer.height !== H) [this.layer.width, this.layer.height] = [W, H];
      L = this.layer.getContext("2d");
      L.clearRect(0, 0, W, H);
    }
    ((ctx) => {
      // the marks, drawn in as they were (the pen's strokes and the handwriting as far as they'd got), in their colours
      for (const m of marks) {
        if (!m.shape || !m.shown || m.state === "off" || m.g?.classList.contains("leaving")) continue;
        const t = now - (m.t0 ?? m.born);
        if (t < 0) continue;
        const alpha = m.state === "lost" ? 0.4 : 1;
        const color = m.wrong ? WRONG : m.g?.classList.contains("done") ? GOOD : INK;
        const inkAt = (which) => m.phases?.find((p) => p.type === "ink" && p.which === which)?.t0 ?? 0;
        // (through the surface's turn and tilt, and a sketch's growth: marks.js m.M)
        const M = m.M || null;
        // (the artist's drawing goes on moving once it's drawn: its time, not "all of it")
        drawShape(ctx, { ...m.shape, action: null }, m.shown[0] * k, m.shown[1] * k, { k, M, t: m.drawn && !m.art ? Infinity : t - inkAt("body"), alpha, color });
        if (m.shape.action?.strokes.length) drawShape(ctx, m.shape.action, m.shown[0] * k, m.shown[1] * k, { k, M: m.xf || null, t: m.drawn ? Infinity : t - inkAt("act"), alpha, color });
        if (m.pill) {
          const shown = m.glyphs ? m.glyphs.filter((g) => g.style.opacity !== "0").length : Infinity;
          if (shown > 0) pills.push({ m, alpha: alpha * (m.underHand ? 0.18 : 1), color, shown });
        }
      }
      // the cursor buddy (Max's pointer: petite, pink, a breath of glow): its shadow on the surface, then it (lifted off
      // it while it flies, squashed as it lands; a spinning ring while it thinks), and a word in its bubble
      const bv = buddy?.view;
      if (bv) {
        const PINK = "#f4a6c2", K = 11 / 15;
        const tri = () => {
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(6.8, 15);
          ctx.lineTo(-6.8, 15);
          ctx.closePath();
          ctx.fill();
        };
        ctx.save();
        ctx.globalAlpha = bv.shadow.opacity;
        ctx.translate(bv.shadow.at[0] * k, bv.shadow.at[1] * k);
        ctx.rotate((bv.angle * Math.PI) / 180);
        ctx.scale(K * bv.shadow.scale * k, K * bv.shadow.scale * k);
        ctx.filter = "blur(1.6px)";
        ctx.fillStyle = "#000";
        tri();
        ctx.restore();
        ctx.save();
        ctx.translate(bv.at[0] * k, bv.at[1] * k);
        ctx.shadowColor = "rgba(244,166,194,0.7)";
        ctx.shadowBlur = 6 * k;
        if (bv.spin) {
          ctx.strokeStyle = PINK;
          ctx.lineWidth = 2.2 * k;
          ctx.lineCap = "round";
          const a = ((performance.now() / 800) % 1) * Math.PI * 2;
          ctx.beginPath();
          ctx.arc(0, 0, 6.5 * k, a, a + Math.PI);
          ctx.stroke();
        } else {
          if (bv.squash) ctx.scale(1 + bv.squash, 1 - bv.squash);
          ctx.rotate((bv.angle * Math.PI) / 180);
          ctx.scale(K * bv.scale * k, K * bv.scale * k);
          ctx.fillStyle = PINK;
          tri();
        }
        ctx.restore();
        const bb = bv.bubble;
        if (bb && bb.opacity > 0) {
          ctx.save();
          ctx.globalAlpha = bb.opacity;
          ctx.translate((bb.x + (bb.flip ? bb.w : 0)) * k, bb.y * k);
          ctx.scale(bb.scale, bb.scale);
          ctx.translate(bb.flip ? -bb.w * k : 0, 0);
          roundRect(ctx, 0, 0, bb.w * k, 21 * k, 7 * k);
          ctx.fillStyle = PINK;
          ctx.shadowColor = "rgba(244,166,194,0.7)";
          ctx.shadowBlur = 6 * k;
          ctx.fill();
          ctx.shadowBlur = 0;
          ctx.fillStyle = "#1d1026";
          ctx.font = `600 ${12.5 * k}px ${FONT}`;
          ctx.textBaseline = "alphabetic";
          ctx.fillText(bb.text, 9 * k, 14.5 * k);
          ctx.restore();
        }
      }
    })(L);
    if (L !== ctx) {
      cutHands(L, handShapes, k);
      ctx.drawImage(this.layer, 0, 0);
    }
    for (const { m, alpha, color, shown } of pills) {
      const p = at(m.pill);
      drawPill(ctx, m.label, p.x + p.w / 2, p.y + p.h / 2, { k, alpha, num: m.num, color, shown: m.num ? shown - 1 : shown, size: m.kind === "note" ? 24 : 23 });
    }
    // where your finger's pointing, while you talk: the cyan ring
    if (reticle) {
      ctx.save();
      ctx.translate(reticle[0] * k, reticle[1] * k);
      ctx.lineCap = "round";
      ctx.strokeStyle = "rgba(0,0,0,0.55)";
      ctx.lineWidth = 5.5 * k;
      ctx.beginPath();
      ctx.arc(0, 0, 17 * k, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = "#4df0ff";
      ctx.lineWidth = 2.4 * k;
      ctx.setLineDash([5 * k, 4 * k]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineWidth = 2 * k;
      ctx.beginPath();
      for (const [a, b] of [[-25, -11], [11, 25]]) {
        ctx.moveTo(a * k, 0);
        ctx.lineTo(b * k, 0);
        ctx.moveTo(0, a * k);
        ctx.lineTo(0, b * k);
      }
      ctx.stroke();
      ctx.fillStyle = "#4df0ff";
      ctx.beginPath();
      ctx.arc(0, 0, 2.6 * k, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    // the banner, captions and step card, where they are on screen
    const box = (el, fill, radius) => {
      const b = at(el);
      roundRect(ctx, b.x, b.y, b.w, b.h, radius * k);
      ctx.fillStyle = fill;
      ctx.fill();
      return b;
    };
    const text = (str, x, y, maxW, size, weight, color, lh = 1.3, align = "left") => {
      ctx.font = `${weight} ${size * k}px ${FONT}`;
      ctx.fillStyle = color;
      ctx.textBaseline = "alphabetic";
      const lines = wrapLines(ctx, str, maxW);
      lines.forEach((l, i) => {
        const w = ctx.measureText(l).width;
        ctx.fillText(l, align === "center" ? x + (maxW - w) / 2 : x, y + size * k + i * size * k * lh);
      });
      return lines.length * size * k * lh;
    };
    const banner = root.querySelector("#banner");
    if (banner && !banner.hidden) {
      const kind = banner.dataset.kind;
      const b = box(banner, kind === "caution" ? "rgba(58,44,24,0.92)" : kind === "need_view" ? "rgba(40,30,62,0.92)" : "rgba(20,19,25,0.9)", 20);
      text(root.querySelector("#banner-text").textContent, b.x + 44 * k, b.y + 12 * k, b.w - 58 * k, 15, 500, kind === "caution" ? "#ffe7c2" : "#ece2ff");
    }
    for (const id of ["cap-user", "cap-model"]) {
      const el = root.querySelector(`#${id}`);
      if (!el || !el.textContent || el.classList.contains("faded")) continue;
      // (Max's subtitle for showme's words, the soft pink pill for yours)
      const b = box(el, id === "cap-user" ? "rgba(92,40,62,0.75)" : "rgba(15,13,22,0.82)", 16);
      text(el.textContent, b.x + 12 * k, b.y + 5 * k, b.w - 24 * k, 15, id === "cap-user" ? 450 : 550, id === "cap-user" ? "#f6eef2" : "#fff", 1.3, "center");
    }
    const card = root.querySelector("#card");
    if (card && !card.hidden) {
      const b = box(card, "rgba(20,19,25,0.9)", 26);
      text(root.querySelector("#step-count").textContent.toUpperCase(), b.x + 16 * k, b.y + 13 * k, b.w, 12, 600, card.classList.contains("all-done") ? "#6fd19a" : card.classList.contains("wrong") ? "#ff8a7a" : "#8f8e98");
      text(root.querySelector("#step-text").textContent, b.x + 16 * k, b.y + 36 * k, b.w - 32 * k, 20, 550, "#eeedf1");
    }
    // a small name in the corner
    ctx.globalAlpha = 0.85;
    text("showme", 14 * k, H - 26 * k - 10 * k, 200 * k, 13, 800, "rgba(255,255,255,0.75)");
    ctx.globalAlpha = 1;
  }
}

/** A file name for a clip of this type */
export const clipName = (type) => `showme-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.${type.includes("mp4") ? "mp4" : "webm"}`;

/** Your hands cut out of a layer (their shapes on the screen, lib/handshape.js, at `k` canvas pixels a screen pixel) */
function cutHands(ctx, shapes, k) {
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.strokeStyle = ctx.fillStyle = "#000";
  const line = (pts, width, fill = false) => {
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x * k, y * k) : ctx.moveTo(x * k, y * k)));
    if (fill) {
      ctx.closePath();
      ctx.fill();
    }
    ctx.lineWidth = width * k;
    ctx.stroke();
  };
  for (const sh of shapes) {
    line(sh.palm, sh.palmWidth, true);
    line(sh.forearm.points, sh.forearm.width);
    for (const f of sh.fingers) line(f.points, f.width);
  }
  ctx.restore();
}
