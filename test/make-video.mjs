// A scripted fake-camera video for testing tracking without a phone: a desk with a laptop (its HDMI port at a known
// place), a TV remote, papers to give the tracker texture; a camera that pans, zooms and tilts; a hand that goes over
// the port and an HDMI plug that goes into it. Every frame carries its number as a barcode (bottom right), and
// truth.json says where the port and the remote's Input button are in each frame, so a test can measure how far a
// tracked mark is from the real spot.
//
//   node test/make-video.mjs  → test/videos/hdmi.y4m (for --use-file-for-fake-video-capture) + test/videos/truth.json
import { createWriteStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export const W = 360, H = 640, FPS = 20, SECONDS = 12; // (portrait, as a phone held upright gives)
const FRAMES = FPS * SECONDS;
export const WORLD = { w: 1600, h: 1000 };
export const HDMI = [760, 560];
export const INPUT = [852, 327];
// every port on the laptop's side (where they're drawn: makeWorld), for labelling them all in the tests
export const PORTS = { usb_a: [560, 560], usb_blue: [640, 560], hdmi: [760, 560], usb_c: [880, 560], jack: [960, 560], light: [1040, 560], sd: [1170, 560] };
export const PLUG_AT = 7.0; // s
export const HAND = [5.6, 7.0]; // s
export const BITS = 12;
// the barcode: BITS blocks of 10 × 10 px along the bottom right
export const BAR = { x: W - BITS * 10 - 8, y: H - 16, size: 10 };

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The camera at time t: world → frame is R(θ)·(p − c)·s + frame centre */
export function cameraAt(t) {
  // (every period divides 12 s, so the video loops without a jump)
  const c = [800 + 90 * Math.sin((2 * Math.PI * t) / 6), 470 + 70 * Math.sin((2 * Math.PI * t) / 4 + 0.7)];
  const s = 0.7 * (1 + 0.1 * Math.sin((2 * Math.PI * t) / 6));
  const th = 0.06 * Math.sin((2 * Math.PI * t) / 12);
  return { c, s, th };
}
export function worldToFrame(cam, [x, y]) {
  const dx = (x - cam.c[0]) * cam.s, dy = (y - cam.c[1]) * cam.s;
  const [co, si] = [Math.cos(cam.th), Math.sin(cam.th)];
  return [co * dx - si * dy + W / 2, si * dx + co * dy + H / 2];
}

function makeWorld() {
  const { w, h } = WORLD;
  const img = new Uint8ClampedArray(w * h * 3);
  const r = rng(7);
  const set = (x, y, c) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = (y * w + x) * 3;
    img[i] = c[0];
    img[i + 1] = c[1];
    img[i + 2] = c[2];
  };
  const rect = (x0, y0, x1, y1, c) => {
    for (let y = Math.max(0, y0 | 0); y < Math.min(h, y1); y++) for (let x = Math.max(0, x0 | 0); x < Math.min(w, x1); x++) set(x, y, c);
  };
  const disc = (cx, cy, rr, c) => {
    for (let y = cy - rr; y <= cy + rr; y++) for (let x = cx - rr; x <= cx + rr; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= rr * rr) set(x | 0, y | 0, c);
  };
  // a wooden desk: grain along x, with knots
  const ph = Array.from({ length: 6 }, () => r() * 10);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const g = Math.sin(y / 7 + Math.sin(x / 90 + ph[0]) * 2.2) * 0.5 + Math.sin(y / 2.3 + x / 400 + ph[1]) * 0.25 + (r() - 0.5) * 0.35;
      set(x, y, [150 + g * 28, 108 + g * 20, 68 + g * 12]);
    }
  }
  // papers with lines of "text" and sticky notes: texture for the tracker
  for (let k = 0; k < 26; k++) {
    const pw = 120 + r() * 180, phh = 90 + r() * 160;
    const px = r() * (w - pw), py = r() * (h - phh);
    const tint = r() < 0.3 ? [250, 228, 120] : [236, 236, 230];
    rect(px, py, px + pw, py + phh, tint);
    for (let ly = py + 12; ly < py + phh - 10; ly += 11 + r() * 4) {
      let lx = px + 10;
      while (lx < px + pw - 20) {
        const ww = 8 + r() * 30;
        rect(lx, ly, Math.min(lx + ww, px + pw - 10), ly + 4, [40 + r() * 60, 40 + r() * 60, 60 + r() * 60]);
        lx += ww + 5 + r() * 6;
      }
    }
  }
  // a mug and some pens
  disc(220, 820, 70, [190, 60, 50]);
  disc(220, 820, 50, [60, 30, 20]);
  for (let k = 0; k < 5; k++) {
    const x0 = 60 + k * 40, y0 = 110 + r() * 60;
    rect(x0, y0, x0 + 14, y0 + 220, [[30, 80, 200], [20, 20, 20], [200, 40, 40], [40, 150, 60], [230, 180, 30]][k]);
  }
  // the laptop's side, with speckles and a seam
  rect(300, 380, 1300, 700, [58, 61, 67]);
  for (let k = 0; k < 2200; k++) set((300 + r() * 1000) | 0, (380 + r() * 320) | 0, [80 + r() * 40, 82 + r() * 40, 88 + r() * 40]);
  rect(300, 470, 1300, 476, [35, 37, 41]);
  rect(300, 640, 1300, 648, [30, 32, 36]);
  for (let k = 0; k < 14; k++) rect(340 + k * 22, 660, 352 + k * 22, 690, [30, 32, 36]); // vents
  // ports: USB-A, HDMI, USB-C, audio jack, a light
  const port = (cx, cy, pw, phh, inner) => {
    rect(cx - pw / 2 - 3, cy - phh / 2 - 3, cx + pw / 2 + 3, cy + phh / 2 + 3, [120, 124, 132]);
    rect(cx - pw / 2, cy - phh / 2, cx + pw / 2, cy + phh / 2, [12, 12, 14]);
    if (inner) rect(cx - pw / 2 + 6, cy - 3, cx + pw / 2 - 6, cy + 3, inner);
  };
  port(560, 560, 56, 22, [230, 230, 230]);
  port(640, 560, 56, 22, [40, 90, 200]);
  // HDMI: a trapezoid, wider at the top
  {
    const [cx, cy] = HDMI;
    for (let y = -16; y <= 16; y++) {
      const half = 40 - (y > 4 ? (y - 4) * 0.9 : 0);
      for (let x = -half - 3; x <= half + 3; x++) set(cx + x, cy + y, [120, 124, 132]);
    }
    for (let y = -13; y <= 13; y++) {
      const half = 37 - (y > 4 ? (y - 4) * 0.9 : 0);
      for (let x = -half; x <= half; x++) set(cx + x, cy + y, [10, 10, 12]);
    }
    rect(cx - 30, cy - 4, cx + 30, cy + 2, [170, 150, 60]);
  }
  port(880, 560, 34, 14, null);
  disc(960, 560, 12, [120, 124, 132]);
  disc(960, 560, 8, [10, 10, 12]);
  disc(1040, 560, 6, [60, 230, 120]);
  rect(1100, 540, 1240, 580, [120, 124, 132]); // an SD slot
  rect(1104, 554, 1236, 566, [10, 10, 12]);
  // the TV remote, lying above the laptop, with its Input button red
  rect(820, 290, 1090, 366, [22, 22, 26]);
  for (let row = 0; row < 2; row++) for (let col = 0; col < 5; col++) disc(900 + col * 38, 309 + row * 36, 10, [150, 150, 158]);
  disc(INPUT[0], INPUT[1], 15, [210, 40, 40]);
  disc(1070, 327, 8, [60, 160, 60]);
  return img;
}

function hand(t) {
  // a hand coming up from below over the port and going away again
  const [a, b] = HAND;
  if (t < a || t > b) return null;
  const k = (t - a) / (b - a);
  const reach = Math.sin(Math.PI * k); // 0 → 1 → 0
  return { cx: HDMI[0] + 30, cy: HDMI[1] + 260 - reach * 250, rx: 95, ry: 70 };
}

function sample(world, x, y, t) {
  const { w, h } = WORLD;
  if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) return [90, 70, 50];
  // the plug, once it's in: a grey plug and its cable down to the bottom of the desk
  if (t >= PLUG_AT) {
    const [px, py] = HDMI;
    if (x > px - 42 && x < px + 42 && y > py - 20 && y < py + 40) return [175, 178, 184];
    if (x > px - 16 && x < px + 16 && y >= py + 40) return [28, 28, 30];
  }
  const hd = hand(t);
  if (hd && ((x - hd.cx) / hd.rx) ** 2 + ((y - hd.cy) / hd.ry) ** 2 <= 1) return [224, 172, 140];
  if (hd && x > hd.cx - 55 && x < hd.cx + 55 && y > hd.cy && y < hd.cy + 400) return [214, 162, 130];
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
  const out = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const i = (y0 * w + x0) * 3 + c;
    const a = world[i], b = world[i + 3], d = world[i + w * 3], e = world[i + w * 3 + 3];
    out[c] = (a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy;
  }
  return out;
}

async function main() {
  const out = fileURLToPath(new URL("./videos/", import.meta.url));
  await mkdir(out, { recursive: true });
  const world = makeWorld();
  const file = createWriteStream(`${out}hdmi.y4m`);
  file.write(`YUV4MPEG2 W${W} H${H} F${FPS}:1 Ip A1:1\n`);
  const truth = [];
  const rgb = new Float32Array(W * H * 3);
  for (let f = 0; f < FRAMES; f++) {
    const t = f / FPS;
    const cam = cameraAt(t);
    const [co, si] = [Math.cos(-cam.th), Math.sin(-cam.th)];
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const dx = (x - W / 2) / cam.s, dy = (y - H / 2) / cam.s;
        const wx = co * dx - si * dy + cam.c[0], wy = si * dx + co * dy + cam.c[1];
        const p = sample(world, wx, wy, t);
        const i = (y * W + x) * 3;
        rgb[i] = p[0];
        rgb[i + 1] = p[1];
        rgb[i + 2] = p[2];
      }
    }
    // the frame number
    for (let b = 0; b < BITS; b++) {
      const on = (f >> (BITS - 1 - b)) & 1;
      for (let y = BAR.y; y < BAR.y + BAR.size; y++) {
        for (let x = BAR.x + b * BAR.size; x < BAR.x + (b + 1) * BAR.size; x++) {
          const i = (y * W + x) * 3;
          rgb[i] = rgb[i + 1] = rgb[i + 2] = on ? 245 : 10;
        }
      }
    }
    const Y = Buffer.alloc(W * H), U = Buffer.alloc((W / 2) * (H / 2)), V = Buffer.alloc((W / 2) * (H / 2));
    for (let i = 0; i < W * H; i++) Y[i] = Math.round(16 + 0.257 * rgb[i * 3] + 0.504 * rgb[i * 3 + 1] + 0.098 * rgb[i * 3 + 2]);
    for (let y = 0; y < H / 2; y++) {
      for (let x = 0; x < W / 2; x++) {
        let r = 0, g = 0, bl = 0;
        for (const [ox, oy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          const i = ((y * 2 + oy) * W + x * 2 + ox) * 3;
          r += rgb[i] / 4;
          g += rgb[i + 1] / 4;
          bl += rgb[i + 2] / 4;
        }
        U[y * (W / 2) + x] = Math.round(128 - 0.148 * r - 0.291 * g + 0.439 * bl);
        V[y * (W / 2) + x] = Math.round(128 + 0.439 * r - 0.368 * g - 0.071 * bl);
      }
    }
    file.write("FRAME\n");
    file.write(Y);
    file.write(U);
    file.write(V);
    const hd = worldToFrame(cam, HDMI), inp = worldToFrame(cam, INPUT);
    const hh = hand(t);
    truth.push({
      f,
      t,
      hdmi: [hd[0] / W, hd[1] / H],
      input: [inp[0] / W, inp[1] / H],
      covered: !!hh && ((HDMI[0] - hh.cx) / hh.rx) ** 2 + ((HDMI[1] - hh.cy) / hh.ry) ** 2 <= 1.3,
      plugged: t >= PLUG_AT,
      scale: cam.s,
      roll: cam.th, // (radians: how far the camera has turned, for checking that marks turn with what they're on)
      ports: Object.fromEntries(Object.entries(PORTS).map(([k, p]) => {
        const q = worldToFrame(cam, p);
        return [k, [Math.round((q[0] / W) * 1e4) / 1e4, Math.round((q[1] / H) * 1e4) / 1e4]];
      })),
      // the hand going over the port (an ellipse), in the frame: for a stand-in hand tracker in the tests
      hand: hh ? (() => {
        const c = worldToFrame(cam, [hh.cx, hh.cy]);
        return { cx: c[0] / W, cy: c[1] / H, rx: (hh.rx * cam.s) / W, ry: (hh.ry * cam.s) / H };
      })() : null,
    });
  }
  await new Promise((r) => file.end(r));
  await writeFile(`${out}truth.json`, JSON.stringify({ width: W, height: H, fps: FPS, frames: FRAMES, bits: BITS, bar: BAR, truth }));
  console.log(`wrote ${out}hdmi.y4m (${FRAMES} frames, ${W}×${H} at ${FPS} fps) and truth.json`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
