// What you draw on the camera view with your finger, and what you tap: kept tidy, put in words for the model, and
// which mark a tap was on. (The gesture itself is public/fingerpad.js.)

const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** Which of a stroke's points (as you drew them) to keep: none closer than `min` px to the last one kept, at most
 *  `most`; their indices */
export function tidyIndices(points, min = 2.5, most = 160) {
  if (!points?.length) return [];
  const keep = [0];
  for (let i = 1; i < points.length; i++) if (dist(points[keep[keep.length - 1]], points[i]) >= min) keep.push(i);
  if (keep.length === 1 && points.length > 1) keep.push(points.length - 1);
  if (keep.length <= most) return keep;
  const step = (keep.length - 1) / (most - 1);
  return Array.from({ length: most }, (_, i) => keep[Math.round(i * step)]);
}

/** A stroke's points as you drew them, thinned (see tidyIndices) */
export const tidyStroke = (points, min, most) => tidyIndices(points, min, most).map((i) => points[i]);

/** The box round some strokes {x0, y0, x1, y1} */
export function boxOf(strokes) {
  const pts = strokes.flat();
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** What a stroke is, roughly: "loop" (round something: it comes back near where it began), "line" (fairly straight),
 *  "dot" (hardly moved) or "scribble" */
export function strokeKind(pts) {
  if (pts.length < 2) return "dot";
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += dist(pts[i - 1], pts[i]);
  if (len < 14) return "dot";
  const ends = dist(pts[0], pts[pts.length - 1]);
  const b = boxOf([pts]);
  const span = Math.max(b.x1 - b.x0, b.y1 - b.y0);
  if (ends < Math.max(24, span * 0.35) && len > span * 2.2) return "loop";
  if (ends > len * 0.8) return "line";
  return "scribble";
}

/** Where on the frame (0–1 coordinates) a point is, in words: "the middle", "the top left"… */
export function whereOnFrame(u, v) {
  const col = u < 0.34 ? "left" : u > 0.66 ? "right" : "";
  const row = v < 0.34 ? "top" : v > 0.66 ? "bottom" : "";
  if (!row && !col) return "the middle";
  if (!row) return `the middle ${col}`;
  if (!col) return `the ${row} middle`;
  return `the ${row} ${col}`;
}

/** A drawing (its strokes, in px on the screen) in a few words for the model: what it looks like and where on the
 *  frame (`toFrame`: a screen point → 0–1 of the frame), e.g. "a loop round something near the middle left" */
export function describeDrawing(strokes, toFrame = (x, y) => [x, y]) {
  const list = strokes.filter((s) => s.length);
  if (!list.length) return "";
  const kinds = list.map(strokeKind);
  const b = boxOf(list);
  const [cu, cv] = toFrame((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
  if (list.length === 1 && kinds[0] === "loop") return `a loop round something near ${whereOnFrame(cu, cv)}`;
  if (list.length === 1 && kinds[0] === "line") {
    const end = toFrame(...list[0][list[0].length - 1]);
    return `a line pointing to something near ${whereOnFrame(end[0], end[1])}`;
  }
  if (list.length === 1 && kinds[0] === "dot") return `a dot on something near ${whereOnFrame(cu, cv)}`;
  if (kinds.includes("loop")) return `${list.length} strokes, a loop among them, near ${whereOnFrame(cu, cv)}`;
  return `${list.length === 1 ? "a scribble" : `${list.length} strokes`} near ${whereOnFrame(cu, cv)}`;
}

/** Which of some boxes ({id, x0, y0, x1, y1}, in px) a tap at (x, y) is on, the smallest of those it's in (or within
 *  `reach` px of); null if none */
export function hitTest(boxes, x, y, reach = 14) {
  let best = null, bestArea = Infinity;
  for (const b of boxes) {
    if (x < b.x0 - reach || x > b.x1 + reach || y < b.y0 - reach || y > b.y1 + reach) continue;
    const area = Math.max(1, (b.x1 - b.x0) * (b.y1 - b.y0));
    if (area < bestArea) [best, bestArea] = [b, area];
  }
  return best;
}
