// "What are all these ports?": many labels at once, each a name in Max's hand by its thing with a thin line to a dot on
// it. Where each label goes is worked out for all of them together (layoutTags), so none sits on another, on another
// label's thing, or off the clear part of the screen, and their lines don't cross: each tried round its point (above
// first, then below, the diagonals, the sides; near before far), the most crowded first, keeping the best spot.

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

// the directions a label can go from its thing, with how much each is preferred (above reads best over a row of ports)
const DIRS = [
  [0, -1, 0], [0, 1, 5], [0.7, -0.7, 9], [-0.7, -0.7, 9], [0.7, 0.7, 13], [-0.7, 0.7, 13], [1, 0, 16], [-1, 0, 16],
  [0.4, -0.92, 7], [-0.4, -0.92, 7], [0.4, 0.92, 11], [-0.4, 0.92, 11],
];
const GAPS = [32, 46, 64, 88, 114]; // (a line long enough to read as a callout, not an exclamation mark)

const overlap = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

/** Whether two segments cross */
function crosses([p, q], [r, s]) {
  const d = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const d1 = d(r, s, p), d2 = d(r, s, q), d3 = d(p, q, r), d4 = d(p, q, s);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/** The point of a box nearest to p */
const nearest = (b, [x, y]) => [clamp(x, b.x0, b.x1), clamp(y, b.y0, b.y1)];

/** Where several labels go round their things: items [{x, y (the thing, px), w, h (its label)}], the screen
 *  {W, H, top, bottom (what's covered at its top and bottom), avoid: [{x0, y0, x1, y1}] (other marks)} → for each,
 *  {dx, dy}: its label's centre from its thing */
export function layoutTags(items, { W, H, top = 0, bottom = 0, avoid = [], margin = 6 } = {}) {
  const area = { x0: margin, y0: top + margin, x1: W - margin, y1: H - bottom - margin };
  // (each thing's own spot: no label on it)
  const spots = items.map((it) => ({ x0: it.x - 9, y0: it.y - 9, x1: it.x + 9, y1: it.y + 9 }));
  const near = items.map((a) => items.filter((b) => b !== a && Math.hypot(b.x - a.x, b.y - a.y) < 120).length);
  const order = items.map((_, i) => i).sort((a, b) => near[b] - near[a] || items[a].x - items[b].x);
  const placed = []; // {box, line}
  const out = new Array(items.length);
  for (const i of order) {
    const it = items[i];
    let best = null;
    for (const gap of GAPS) {
      for (const [ux, uy, pref] of DIRS) {
        // (its nearest edge `gap` from the thing, along the direction)
        const cx = it.x + ux * (gap + (it.w / 2) * Math.abs(ux)), cy = it.y + uy * (gap + (it.h / 2) * Math.abs(uy));
        const box = { x0: cx - it.w / 2, y0: cy - it.h / 2, x1: cx + it.w / 2, y1: cy + it.h / 2 };
        const out_ = it.w * it.h - overlap(box, area);
        let score = out_ * 60 + gap * 1.4 + pref;
        for (const p of placed) score += overlap(box, p.box) * 25;
        spots.forEach((s, j) => {
          if (j !== i) score += overlap(box, s) * 40;
        });
        for (const a of avoid) score += overlap(box, a) * 6;
        const line = [[it.x, it.y], nearest(box, [it.x, it.y])];
        for (const p of placed) if (crosses(line, p.line)) score += 900;
        // (its line mustn't run over another thing)
        spots.forEach((s, j) => {
          if (j !== i && segmentHitsBox(line, s)) score += 300;
        });
        if (!best || score < best.score) best = { score, box, line, dx: cx - it.x, dy: cy - it.y };
      }
      if (best && best.score < gap * 1.4 + 20) break; // (a clear spot this close: no need to look further out)
    }
    placed.push({ box: best.box, line: best.line });
    out[i] = { dx: Math.round(best.dx * 10) / 10, dy: Math.round(best.dy * 10) / 10 };
  }
  return out;
}

/** Whether a segment passes through a box */
function segmentHitsBox([p, q], b) {
  const steps = 12;
  for (let k = 1; k < steps; k++) {
    const x = p[0] + ((q[0] - p[0]) * k) / steps, y = p[1] + ((q[1] - p[1]) * k) / steps;
    if (x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1) return true;
  }
  return false;
}

/** The boxes the labels end up in (for checking): items as above, offsets from layoutTags */
export function tagBoxes(items, offsets) {
  return items.map((it, i) => {
    const cx = it.x + offsets[i].dx, cy = it.y + offsets[i].dy;
    return { x0: cx - it.w / 2, y0: cy - it.h / 2, x1: cx + it.w / 2, y1: cy + it.h / 2 };
  });
}
