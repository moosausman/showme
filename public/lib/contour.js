// The outline of the thing a mark is round, from a segmentation mask (outline.js: MediaPipe's interactive segmenter,
// given the point the model pointed at): the connected region under that point, its boundary traced, simplified and
// smoothed into a closed line the pen can go round (lib/hand.js handOutline). And whether it's believable: about the
// size of the box the model gave, not the whole wall, not a speck, not spilling off the edges of the picture.

/** The region of `mask` (w × h, one byte a pixel) that holds (x, y), as the pixels of the same class as it that join
 *  it: { comp (1 where it is), area, box: [x0, y0, x1, y1] }; null if (x, y) is off the mask */
export function regionAt(mask, w, h, x, y) {
  x = Math.round(x);
  y = Math.round(y);
  if (!(x >= 0 && y >= 0 && x < w && y < h)) return null;
  const cls = mask[y * w + x];
  const comp = new Uint8Array(w * h);
  const stack = [y * w + x];
  comp[y * w + x] = 1;
  let area = 0, x0 = x, y0 = y, x1 = x, y1 = y;
  while (stack.length) {
    const i = stack.pop();
    area++;
    const px = i % w, py = (i / w) | 0;
    if (px < x0) x0 = px;
    if (px > x1) x1 = px;
    if (py < y0) y0 = py;
    if (py > y1) y1 = py;
    if (px > 0 && !comp[i - 1] && mask[i - 1] === cls) (comp[i - 1] = 1), stack.push(i - 1);
    if (px < w - 1 && !comp[i + 1] && mask[i + 1] === cls) (comp[i + 1] = 1), stack.push(i + 1);
    if (py > 0 && !comp[i - w] && mask[i - w] === cls) (comp[i - w] = 1), stack.push(i - w);
    if (py < h - 1 && !comp[i + w] && mask[i + w] === cls) (comp[i + w] = 1), stack.push(i + w);
  }
  return { comp, area, box: [x0, y0, x1 + 1, y1 + 1] };
}

/** The region's outer boundary, in order round it (Moore-neighbour tracing): pixel corners-ish points [x, y] */
export function traceBoundary(comp, w, h) {
  const at = (x, y) => x >= 0 && y >= 0 && x < w && y < h && comp[y * w + x] === 1;
  // the start: the first pixel of the region, scanning down from the top
  let start = -1;
  for (let i = 0; i < w * h; i++) if (comp[i]) { start = i; break; }
  if (start < 0) return [];
  const sx = start % w, sy = (start / w) | 0;
  // the 8 neighbours, clockwise from west
  const N = [[-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1]];
  const out = [];
  let [cx, cy] = [sx, sy];
  let dir = 0; // where to start looking round the current pixel: the west of the first one is outside it
  for (let steps = 0; steps < w * h * 4; steps++) {
    let next = null, nd = -1;
    for (let k = 0; k < 8; k++) {
      const d = (dir + k) % 8;
      if (at(cx + N[d][0], cy + N[d][1])) {
        next = [cx + N[d][0], cy + N[d][1]];
        nd = d;
        break;
      }
    }
    if (!next) {
      out.push([cx, cy]); // (a single pixel)
      break;
    }
    // (back at the start, about to go the way it went first: all the way round. A pixel can be passed twice where
    // the region narrows to a neck, so arriving back alone isn't enough)
    if (out.length > 1 && cx === sx && cy === sy && next[0] === out[1][0] && next[1] === out[1][1]) break;
    out.push([cx, cy]);
    [cx, cy] = next;
    // (next time, start looking from the neighbour it backtracked from, which is outside)
    dir = (nd + 6) % 8;
  }
  return out;
}

/** A line simplified (Ramer–Douglas–Peucker): points within `eps` of it dropped */
export function simplify(pts, eps) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const L = Math.hypot(bx - ax, by - ay) || 1;
    let far = -1, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((bx - ax) * (ay - pts[i][1]) - (ax - pts[i][0]) * (by - ay)) / L;
      if (d > far) (far = d), (idx = i);
    }
    if (far > eps) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** A closed line smoothed (Chaikin's corner cutting, `n` times) */
export function smoothClosed(pts, n = 2) {
  let p = pts;
  for (let k = 0; k < n; k++) {
    const q = [];
    for (let i = 0; i < p.length; i++) {
      const a = p[i], b = p[(i + 1) % p.length];
      q.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    p = q;
  }
  return p;
}

/** The outline round the thing at (x, y) in a mask (w × h), checked against the box the model gave ({x0, y0, x1, y1}
 *  in mask pixels): { points: a closed line in mask pixels, area, box } or { reject: why } */
export function outlineAt(mask, w, h, x, y, expect = null) {
  const r = regionAt(mask, w, h, x, y);
  if (!r) return { reject: "off the picture" };
  const [x0, y0, x1, y1] = r.box;
  const edges = (x0 <= 0) + (y0 <= 0) + (x1 >= w) + (y1 >= h);
  if (r.area < 24) return { reject: "a speck" };
  if (r.area > w * h * 0.45) return { reject: "most of the picture" };
  if (edges >= 2) return { reject: "runs off the picture" };
  if (expect) {
    const ea = Math.max(1, (expect.x1 - expect.x0) * (expect.y1 - expect.y0));
    const ratio = r.area / ea;
    if (ratio < 0.2) return { reject: `much smaller than the target (${ratio.toFixed(2)})` };
    if (ratio > 3.2) return { reject: `much bigger than the target (${ratio.toFixed(2)})` };
  }
  const line = traceBoundary(r.comp, w, h);
  if (line.length < 8) return { reject: "too small to go round" };
  const eps = Math.max(0.8, Math.sqrt(r.area) * 0.025);
  const pts = smoothClosed(simplify(line, eps), 2);
  return { points: pts, area: r.area, box: r.box };
}
