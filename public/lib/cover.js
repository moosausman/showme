// The video (and the frozen frame) fill the screen with `object-fit: cover`, so part of the image is cropped off.
// Everything drawn over it goes through this mapping: normalised image coordinates (0–1 of the full camera frame)
// to CSS pixels on the screen, and back. Getting this wrong is the commonest bug in camera overlays.

/** The cover mapping for an image iw × ih shown in a box W × H */
export function coverMap(W, H, iw, ih) {
  if (!(W > 0 && H > 0 && iw > 0 && ih > 0)) return { scale: 1, offX: 0, offY: 0, W: W || 0, H: H || 0, iw: iw || 1, ih: ih || 1 };
  const scale = Math.max(W / iw, H / ih);
  return { scale, offX: (W - iw * scale) / 2, offY: (H - ih * scale) / 2, W, H, iw, ih };
}

/** A normalised image point (u, v) on the screen */
export function toScreen(map, u, v) {
  return [u * map.iw * map.scale + map.offX, v * map.ih * map.scale + map.offY];
}

/** A screen point as a normalised image point */
export function toImage(map, sx, sy) {
  return [(sx - map.offX) / (map.iw * map.scale), (sy - map.offY) / (map.ih * map.scale)];
}

/** How many screen pixels one unit of normalised width / height is */
export function screenSize(map, w, h) {
  return [w * map.iw * map.scale, h * map.ih * map.scale];
}

/** The part of the image that's on the screen, normalised: [u0, v0, u1, v1] */
export function visibleRect(map) {
  const [u0, v0] = toImage(map, 0, 0);
  const [u1, v1] = toImage(map, map.W, map.H);
  return [Math.max(0, u0), Math.max(0, v0), Math.min(1, u1), Math.min(1, v1)];
}
