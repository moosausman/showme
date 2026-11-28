// Pictures made the way the phone makes them, in a headless browser (Playwright), for the evals: a whole photo at
// 768 px, a close-up crop drawn at a given size, and a small thumbnail.
import { loadPlaywright } from "./pw.mjs";

export async function imager() {
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const draw = (args) => page.evaluate(async ({ crop, long, out, q }) => {
    const img = window.__img;
    const W = img.naturalWidth, H = img.naturalHeight;
    const c = document.createElement("canvas");
    let sx = 0, sy = 0, sw = W, sh = H;
    if (crop) {
      [sx, sy, sw, sh] = [crop.x0, crop.y0, crop.side, crop.side];
      [c.width, c.height] = [out, out];
    } else {
      const k = Math.min(1, long / Math.max(W, H));
      [c.width, c.height] = [Math.round(W * k), Math.round(H * k)];
    }
    c.getContext("2d").drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
    return { image: c.toDataURL("image/jpeg", q).split(",")[1], w: c.width, h: c.height };
  }, args);
  return {
    async load(buf) {
      return page.evaluate(async (b64) => {
        const img = new Image();
        img.src = `data:image/jpeg;base64,${b64}`;
        await img.decode();
        window.__img = img;
        return { width: img.naturalWidth, height: img.naturalHeight };
      }, buf.toString("base64"));
    },
    full: (long = 768) => draw({ crop: null, long, out: 0, q: 0.82 }),
    crop: (crop, out = 512, q = 0.82) => draw({ crop, long: 0, out, q }),
    close: () => browser.close(),
  };
}

/** The phone's close-up for a check (app.js targetShot): a square about three times the target's box, between a
 *  quarter and 60% of the short side, round its centre, kept inside the photo */
export function checkCrop(box, W, H) {
  const short = Math.min(W, H);
  const size = Math.max((box[2] - box[0]) * W, (box[3] - box[1]) * H);
  const side = Math.round(Math.min(short * 0.6, Math.max(short * 0.25, size * 3)));
  const cx = ((box[0] + box[2]) / 2) * W, cy = ((box[1] + box[3]) / 2) * H;
  return { x0: Math.round(Math.min(Math.max(0, cx - side / 2), W - side)), y0: Math.round(Math.min(Math.max(0, cy - side / 2), H - side)), side };
}
