// A share card: the picture with its marks, what was asked, and the steps, as one 1080 × 1350 image (the shape a
// phone's share sheet and most feeds show whole). Shared with the system share sheet where there is one, else saved.
import { emptiestSide } from "./lib/ink.js";
import { drawPill, drawShape, INK, markShape, pillOffset, roundRect, wrapLines } from "./lib/markshape.js";

const W = 1080, H = 1350, PIC_H = 780, PAD = 64;
const FONT = `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;

/** An image source (a canvas, an image, or a data: URL) as something drawable, with its size */
async function drawable(src) {
  if (typeof src === "string") {
    const img = new Image();
    img.src = src;
    await img.decode();
    return { el: img, w: img.naturalWidth, h: img.naturalHeight };
  }
  return { el: src, w: src.width || src.videoWidth, h: src.height || src.videoHeight };
}

function grayOf(el, w, h) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(el, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const g = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
  return g;
}

/** Render the card. `shot`: { image, marks: [{kind, x, y, w, h, label}] } (marks normalised to the image) */
export async function renderCard({ shot, question, steps = [], done = false, say = "" }) {
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#060508";
  ctx.fillRect(0, 0, W, H);

  // the picture, cropped to fill its band, centred on the marks
  if (shot?.image) {
    const img = await drawable(shot.image);
    const scale = Math.max(W / img.w, PIC_H / img.h);
    const marks = shot.marks || [];
    const cx = marks.length ? marks.reduce((s, m) => s + m.x, 0) / marks.length : 0.5;
    const cy = marks.length ? marks.reduce((s, m) => s + m.y, 0) / marks.length : 0.5;
    const ox = Math.min(0, Math.max(W - img.w * scale, W / 2 - cx * img.w * scale));
    const oy = Math.min(0, Math.max(PIC_H - img.h * scale, PIC_H / 2 - cy * img.h * scale));
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, PIC_H);
    ctx.clip();
    ctx.drawImage(img.el, ox, oy, img.w * scale, img.h * scale);
    // a soft fade into the text below
    const fade = ctx.createLinearGradient(0, PIC_H - 160, 0, PIC_H);
    fade.addColorStop(0, "rgba(6,5,8,0)");
    fade.addColorStop(1, "rgba(6,5,8,1)");
    ctx.fillStyle = fade;
    ctx.fillRect(0, PIC_H - 160, W, 160);
    // its marks, drawn as on the phone, a little bigger
    const k = 2;
    const gw = 160, gh = Math.max(1, Math.round((img.h / img.w) * 160));
    const gray = grayOf(img.el, gw, gh);
    marks.forEach((m, i) => {
      const x = ox + m.x * img.w * scale, y = oy + m.y * img.h * scale;
      const seed = `card:${i}:${m.label}`;
      let shape;
      if (m.kind === "arrow") {
        const L = 120;
        const angle = emptiestSide(gray, gw, gh, m.x * gw, m.y * gh, (24 * gw) / W, (L * k * gw) / W, {
          bounds: [((-ox + 40) / (img.w * scale)) * gw, ((-oy + 40) / (img.h * scale)) * gh, ((W - ox - 40) / (img.w * scale)) * gw, ((PIC_H - oy - 120) / (img.h * scale)) * gh],
        });
        shape = markShape("arrow", { seed, angle, length: L });
      } else {
        shape = markShape(m.kind, { seed, w: Math.max(24, (m.w * img.w * scale) / k), h: Math.max(24, (m.h * img.h * scale) / k) });
      }
      drawShape(ctx, shape, x, y, { k });
      if (m.label) {
        const [dx, dy] = pillOffset({ ...shape, tail: shape.tail?.map((v) => v * k), h: (shape.h || 0) * k }, 160, 52);
        drawPill(ctx, m.label, Math.min(W - 120, Math.max(120, x + dx)), Math.min(PIC_H - 40, Math.max(40, y + dy)), { k: 2 });
      }
    });
    ctx.restore();
  }

  // what was asked, and the steps
  let y = shot?.image ? PIC_H + 10 : 140;
  ctx.fillStyle = "#eeedf1";
  ctx.font = `700 48px ${FONT}`;
  const q = question ? `“${question.replace(/[“”"]/g, "")}”` : say || "showme";
  for (const line of wrapLines(ctx, q, W - PAD * 2).slice(0, 2)) {
    ctx.fillText(line, PAD, y + 48);
    y += 60;
  }
  y += 18;
  ctx.font = `500 34px ${FONT}`;
  const shown = steps.slice(0, 5);
  shown.forEach((s, i) => {
    if (y > H - 190) return;
    // the step's number in a dot
    ctx.fillStyle = done ? "#6fd19a" : INK;
    ctx.beginPath();
    ctx.arc(PAD + 22, y + 22, 22, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#111";
    ctx.font = `800 26px ${FONT}`;
    const num = String(i + 1);
    ctx.fillText(num, PAD + 22 - ctx.measureText(num).width / 2, y + 31);
    ctx.fillStyle = "#e6e8ec";
    ctx.font = `500 34px ${FONT}`;
    const lines = wrapLines(ctx, s.text, W - PAD * 2 - 70).slice(0, 2);
    lines.forEach((line, j) => ctx.fillText(line, PAD + 70, y + 34 + j * 44));
    y += 24 + lines.length * 44;
  });
  if (steps.length > shown.length) {
    ctx.fillStyle = "#8f8e98";
    ctx.fillText(`+ ${steps.length - shown.length} more`, PAD + 70, y + 34);
  }

  // the footer: the cursor, the name, and whether it was done
  const fy = H - 92;
  // (Max's pointer, in the logo's colours)
  ctx.save();
  ctx.translate(PAD + 10, fy - 4);
  ctx.rotate((-35 * Math.PI) / 180);
  const lg = ctx.createLinearGradient(-15, 0, 15, 10);
  lg.addColorStop(0, "#FFB07C");
  lg.addColorStop(0.52, "#F2709C");
  lg.addColorStop(1, "#B07CFF");
  ctx.fillStyle = lg;
  ctx.shadowColor = "rgba(242,112,156,0.5)";
  ctx.shadowBlur = 10;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(15, 33);
  ctx.lineTo(-15, 33);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = "#eeedf1";
  ctx.font = `800 40px ${FONT}`;
  ctx.fillText("showme", PAD + 40, fy + 30);
  if (done) {
    const label = "Done ✓";
    ctx.font = `700 30px ${FONT}`;
    const tw = ctx.measureText(label).width;
    roundRect(ctx, W - PAD - tw - 36, fy - 6, tw + 36, 52, 26);
    ctx.fillStyle = "#6fd19a";
    ctx.fill();
    ctx.fillStyle = "#062b14";
    ctx.fillText(label, W - PAD - tw - 18, fy + 30);
  }
  return c;
}

export const toBlob = (canvas, type = "image/png", q) => new Promise((r) => canvas.toBlob(r, type, q));

/** Share a file with the system share sheet, or save it when there isn't one. Returns "shared", "saved" or
 *  "cancelled". */
export async function shareFile(blob, name, { title = "showme", text = "" } = {}) {
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title, text });
      return "shared";
    } catch (err) {
      if (err?.name === "AbortError") return "cancelled";
    }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  return "saved";
}
