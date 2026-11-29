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
    const { source, iw, ih, marks, buddy, root, spot } = this.scene();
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
      drawShape(ctx, { ...m.shape, action: null }, m.shown[0] * k, m.shown[1] * k, { k, M, t: m.drawn ? Infinity : t - inkAt("body"), alpha, color });
      if (m.shape.action?.strokes.length) drawShape(ctx, m.shape.action, m.shown[0] * k, m.shown[1] * k, { k, M: m.xf || null, t: m.drawn ? Infinity : t - inkAt("act"), alpha, color });
      if (m.pill) {
        const shown = m.glyphs ? m.glyphs.filter((g) => g.style.opacity !== "0").length : Infinity;
        if (shown > 0) {
          const p = at(m.pill);
          drawPill(ctx, m.label, p.x + p.w / 2, p.y + p.h / 2, { k, alpha, num: m.num, color, shown: m.num ? shown - 1 : shown, size: m.kind === "note" ? 24 : 23 });
        }
      }
    }
    // the cursor buddy: its shadow on the surface, then it (lifted off it while it flies, squashed as it lands)
    const bv = buddy?.view;
    if (bv) {
      const tri = () => {
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(5.6, 15);
        ctx.lineTo(0, 12.4);
        ctx.lineTo(-5.6, 15);
        ctx.closePath();
        ctx.fill();
      };
      ctx.save();
      ctx.globalAlpha = bv.shadow.opacity;
      ctx.translate(bv.shadow.at[0] * k, bv.shadow.at[1] * k);
      ctx.rotate((bv.angle * Math.PI) / 180);
      ctx.scale(1.25 * bv.shadow.scale * k, 1.25 * bv.shadow.scale * k);
      ctx.filter = "blur(1.6px)";
      ctx.fillStyle = "#000";
      tri();
      ctx.restore();
      ctx.save();
      ctx.translate(bv.at[0] * k, bv.at[1] * k);
      if (bv.squash) ctx.scale(1 + bv.squash, 1 - bv.squash);
      ctx.rotate((bv.angle * Math.PI) / 180);
      ctx.scale(1.25 * bv.scale * k, 1.25 * bv.scale * k);
      ctx.fillStyle = "#4f8cff";
      ctx.shadowColor = "rgba(79,140,255,0.9)";
      ctx.shadowBlur = 8 * k;
      tri();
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
      const b = box(banner, kind === "caution" ? "#3a2a05" : kind === "need_view" ? "#0d2140" : "#15181d", 16);
      text(root.querySelector("#banner-text").textContent, b.x + 44 * k, b.y + 12 * k, b.w - 58 * k, 15, 600, kind === "caution" ? "#ffe3a3" : "#e6efff");
    }
    for (const id of ["cap-user", "cap-model"]) {
      const el = root.querySelector(`#${id}`);
      if (!el || !el.textContent || el.classList.contains("faded")) continue;
      const b = box(el, "rgba(0,0,0,0.55)", 12);
      text(el.textContent, b.x + 12 * k, b.y + 5 * k, b.w - 24 * k, 15, id === "cap-user" ? 400 : 550, id === "cap-user" ? "#c9ced6" : "#fff", 1.3, "center");
    }
    const card = root.querySelector("#card");
    if (card && !card.hidden) {
      const b = box(card, "rgba(16,18,22,0.9)", 20);
      text(root.querySelector("#step-count").textContent.toUpperCase(), b.x + 16 * k, b.y + 13 * k, b.w, 13, 700, card.classList.contains("all-done") ? "#3ddc84" : "#ffd23f");
      text(root.querySelector("#step-text").textContent, b.x + 16 * k, b.y + 36 * k, b.w - 32 * k, 20, 650, "#f4f5f7");
    }
    // a small name in the corner
    ctx.globalAlpha = 0.85;
    text("showme", 14 * k, H - 26 * k - 10 * k, 200 * k, 13, 800, "rgba(255,255,255,0.75)");
    ctx.globalAlpha = 1;
  }
}

/** A file name for a clip of this type */
export const clipName = (type) => `showme-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.${type.includes("mp4") ? "mp4" : "webm"}`;
