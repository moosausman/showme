// Pointing in two passes (shared by the phone and the pointing eval): a rough point on the whole frame, then, for a
// small target (a port, a hole, a button, a switch), a close-up crop round it asked again for a precise box and point,
// mapped back to the frame. All coordinates here are 0–1 of the picture they're about.

export const POINTING = {
  smallSide: 0.12, // a target whose box is smaller than this (of the frame's long side) gets a second pass
  cropShare: 0.25, // the close-up: about a quarter of the frame's long side…
  cropBoxes: 3, // …or three times the target's box, whichever is bigger
  cropOut: 512, // drawn at this many pixels
  hitMargin: 0.02, // a point this close outside the labelled box still counts as a hit
};

/** Whether a mark ({x, y, w, h, kind, box?}) is a small target, worth a second look close up */
export function isSmall(mark, aspect = 1) {
  const box = mark.box;
  const w = box ? box[2] - box[0] : mark.w || 0;
  const h = box ? box[3] - box[1] : mark.h || 0;
  if (!w && !h) return mark.kind === "arrow"; // (a bare point: an arrow is for a small target)
  // (the long side, in units of the frame's long side)
  const wl = aspect >= 1 ? w : w * aspect;
  const hl = aspect >= 1 ? h / aspect : h;
  return Math.max(wl, hl) < POINTING.smallSide;
}

/** The close-up for the second pass, in pixels of a W × H frame: a square round (x, y) (0–1), kept inside the frame */
export function cropAround(x, y, box, W, H) {
  const long = Math.max(W, H);
  const bw = box ? (box[2] - box[0]) * W : 0, bh = box ? (box[3] - box[1]) * H : 0;
  let side = Math.max(POINTING.cropShare * long, POINTING.cropBoxes * Math.max(bw, bh));
  side = Math.round(Math.min(side, W, H));
  const x0 = Math.round(Math.min(Math.max(0, x * W - side / 2), W - side));
  const y0 = Math.round(Math.min(Math.max(0, y * H - side / 2), H - side));
  return { x0, y0, side };
}

/** A result about the crop ({point, box} in 0–1 of the crop) → the same in 0–1 of the whole W × H frame */
export function fromCrop(res, crop, W, H) {
  const fx = (u) => (crop.x0 + u * crop.side) / W;
  const fy = (v) => (crop.y0 + v * crop.side) / H;
  return {
    ...res,
    point: res.point ? [fx(res.point[0]), fy(res.point[1])] : null,
    box: res.box ? [fx(res.box[0]), fy(res.box[1]), fx(res.box[2]), fy(res.box[3])] : null,
  };
}

/** A pointing result ({point, box}, 0–1) as a mark spec for the marks layer, keeping its kind and label */
export function markFrom(res, { kind = "arrow", label = "" } = {}) {
  const box = res.box && res.box[2] > res.box[0] && res.box[3] > res.box[1] ? res.box : null;
  const point = res.point || (box ? [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2] : null);
  if (!point) return null;
  const r = (n) => Math.round(n * 10000) / 10000;
  const w = box ? box[2] - box[0] : 0, h = box ? box[3] - box[1] : 0;
  // an arrow sits on the point; a circle or box round the box
  const [x, y] = kind === "arrow" || !box ? point : [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  return {
    kind,
    x: r(x),
    y: r(y),
    w: r(kind === "arrow" ? w : Math.max(w, 0.04)),
    h: r(kind === "arrow" ? h : Math.max(h, 0.04)),
    label,
    point: point.map(r),
    box: box ? box.map(r) : null,
  };
}

/** Whether a point lands on a labelled box (with a small margin) */
export function hits(point, box, margin = POINTING.hitMargin) {
  return !!point && point[0] >= box[0] - margin && point[0] <= box[2] + margin && point[1] >= box[1] - margin && point[1] <= box[3] + margin;
}

/** How much two boxes overlap (intersection over union) */
export function iou(a, b) {
  if (!a || !b) return 0;
  const ix = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
  const iy = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const inter = ix * iy;
  const area = (q) => Math.max(0, q[2] - q[0]) * Math.max(0, q[3] - q[1]);
  const u = area(a) + area(b) - inter;
  return u > 0 ? inter / u : 0;
}
