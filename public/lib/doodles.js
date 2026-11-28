// Doodles: little drawings the model can put on the camera view, in Max's hand (lib/hand.js) and pen (lib/pen.js),
// the way you'd doodle on a photo with a marker: a star, sparkles, a heart, a crown on a lamp, glasses on a poster, a
// burst round the right button, a dotted route for a cable. Each is drawn here once, by hand, in a box from -1 to 1
// (y down), as a few strokes: then put where it goes (`doodle`), a little tilted and uneven each time (by a seed:
// the same each time for the same doodle), shaken as a hand's line is, and drawn in a stroke at a time.
//
// A route (`route`) is a dashed line through points with an arrowhead at its end and a dot where it starts: "the
// cable goes this way".
//
// And what a model draws freehand (`drawing`): an SVG path (lib/svgpath.js), fitted into the box it goes in, each
// stroke in Max's hand; and a polygon through its corners.
import { endAngle, handCurve, handHead, shake } from "./hand.js";
import { seeded } from "./ink.js";
import { fitStrokes, parsePath } from "./svgpath.js";

const TAU = Math.PI * 2;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

/** Colours a doodle can be (the marker's yellow when none's given) */
export const COLORS = { yellow: "#ffd23f", pink: "#ff6fb5", red: "#ff5a5a", orange: "#ff9d4d", green: "#3ddc84", blue: "#4db8ff", purple: "#b28dff", white: "#ffffff" };

// ------------------------------------------------------------------ the shapes they're made of (in the -1…1 box)

/** Points round an ellipse, from angle a0 to a1 (radians; 0 is to the right, a quarter turn is down) */
const arc = (cx, cy, rx, ry, a0 = 0, a1 = TAU, n = 40) => Array.from({ length: n + 1 }, (_, i) => {
  const a = a0 + ((a1 - a0) * i) / n;
  return [cx + Math.cos(a) * rx, cy + Math.sin(a) * ry];
});
/** A loop round an ellipse, as a hand closes one: from the top-left, round, and a little past where it began */
const loop = (cx, cy, rx, ry = rx, start = -2.2) => arc(cx, cy, rx, ry, start, start + TAU * 1.06, 48);
/** A polygon's corners, closed (its first corner again, and a little past it) */
const closed = (pts) => {
  const [a, b] = pts;
  return [...pts, a, [a[0] + (b[0] - a[0]) * 0.12, a[1] + (b[1] - a[1]) * 0.12]];
};
const line = (a, b) => [a, b];
const rot = ([x, y], a) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
const mirror = (pts) => pts.map(([x, y]) => [-x, y]);
/** A four-pointed twinkle (concave sides: an astroid), tips w across and h up and down */
const twinkle = (cx, cy, w, h) => Array.from({ length: 49 }, (_, i) => {
  const a = -Math.PI / 2 + (TAU * i) / 48;
  return [cx + w * Math.cos(a) ** 3, cy + h * Math.sin(a) ** 3];
});
/** A small blob for a dot (an eye, the dot of an !): a tight spiral, so the ink fills it */
const dot = (cx, cy, r) => Array.from({ length: 25 }, (_, i) => {
  const a = (TAU * 2 * i) / 24;
  const rr = r * (0.25 + (0.75 * i) / 24);
  return [cx + Math.cos(a) * rr, cy + Math.sin(a) * rr];
});

// Each doodle: strokes, each { p: points, smooth: through them as a curve (else straight between them, with its
// corners), fast: a quick flick (a ray, a dash), fine: the finer pen }
const S = (p, o = {}) => ({ p, smooth: true, ...o });
const K = (p, o = {}) => ({ p, smooth: false, ...o });

const DRAW = {
  star: () => [K(closed(Array.from({ length: 10 }, (_, i) => rot([0, i % 2 ? -0.42 : -1], (TAU * i) / 10)).map(([x, y]) => [x, y + 0.08])))],
  sparkle: () => [S(twinkle(0, 0.08, 0.66, 0.92)), K(line([0.74, -0.86], [0.74, -0.5]), { fast: true, fine: true }), K(line([0.56, -0.68], [0.92, -0.68]), { fast: true, fine: true })],
  sparkles: () => [S(twinkle(-0.22, 0.18, 0.46, 0.72)), S(twinkle(0.56, -0.5, 0.26, 0.4), { fine: true }), S(twinkle(0.62, 0.62, 0.16, 0.24), { fine: true })],
  heart: () => [S(Array.from({ length: 64 }, (_, i) => {
    const t = (TAU * 1.04 * i) / 63;
    return [(16 * Math.sin(t) ** 3) / 17, -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 17 - 0.12];
  }))],
  burst: () => Array.from({ length: 10 }, (_, i) => {
    const a = -Math.PI / 2 + (TAU * i) / 10;
    const r1 = i % 2 ? 0.84 : 1;
    return K(line(rot([0.6, 0], a), rot([r1, 0], a)), { fast: true });
  }),
  lines: () => [-0.55, 0, 0.55].map((a) => K(line(rot([0.15, 0], a - Math.PI / 4), rot([1.1, 0], a - Math.PI / 4)).map(([x, y]) => [x - 0.45, y + 0.45]), { fast: true })),
  swirl: () => [S(Array.from({ length: 80 }, (_, i) => {
    const t = i / 79, a = t * TAU * 2.6;
    const r = 0.06 + 0.92 * t;
    return [Math.cos(a) * r, Math.sin(a) * r];
  }))],
  smiley: () => [S(loop(0, 0, 0.98)), K(line([-0.34, -0.42], [-0.34, -0.14]), { fast: true }), K(line([0.34, -0.42], [0.34, -0.14]), { fast: true }), S(arc(0, 0.02, 0.56, 0.5, 0.18 * Math.PI, 0.82 * Math.PI, 20))],
  sun: () => [S(loop(0, 0, 0.48)), ...Array.from({ length: 8 }, (_, i) => K(line(rot([0.66, 0], (TAU * i) / 8), rot([0.98, 0], (TAU * i) / 8)), { fast: true }))],
  cloud: () => [S([[-0.82, 0.42], [-0.98, 0.12], [-0.78, -0.12], [-0.6, -0.12], [-0.5, -0.46], [-0.16, -0.62], [0.12, -0.5], [0.3, -0.72], [0.66, -0.6], [0.74, -0.28], [0.96, -0.12], [0.98, 0.22], [0.8, 0.42], [-0.82, 0.42], [-0.92, 0.3]])],
  bolt: () => [K(closed([[-0.08, -1], [0.46, -1], [0.12, -0.18], [0.52, -0.18], [-0.36, 1], [-0.06, 0.12], [-0.46, 0.12]]))],
  crown: () => [
    K(closed([[-0.86, 0.56], [-0.96, -0.52], [-0.46, 0.02], [0, -0.74], [0.46, 0.02], [0.96, -0.52], [0.86, 0.56]])),
    K(line([-0.84, 0.3], [0.84, 0.3]), { fine: true }),
    S(dot(-0.96, -0.66, 0.1), { fine: true, fast: true }), S(dot(0, -0.88, 0.1), { fine: true, fast: true }), S(dot(0.96, -0.66, 0.1), { fine: true, fast: true }),
  ],
  flower: () => [...Array.from({ length: 5 }, (_, i) => {
    const a = -Math.PI / 2 + (TAU * i) / 5;
    return S(loop(0, 0, 0.36, 0.22, -2.6).map((q) => rot([q[0] + 0.58, q[1]], a)));
  }), S(loop(0, 0, 0.22))],
  exclaim: () => [K(line([0, -0.98], [0.02, 0.36])), S(dot(0.02, 0.78, 0.12), { fast: true })],
  question: () => [S([[-0.5, -0.42], [-0.38, -0.84], [0.06, -1], [0.48, -0.74], [0.42, -0.34], [0.04, -0.08], [0.02, 0.34]]), S(dot(0.02, 0.78, 0.12), { fast: true })],
  music: () => [S(loop(-0.32, 0.66, 0.3, 0.2)), K(line([-0.04, 0.6], [-0.02, -0.96])), S([[-0.02, -0.96], [0.38, -0.62], [0.5, -0.24], [0.3, 0.04]], { fine: true })],
  squiggle: () => [S(Array.from({ length: 40 }, (_, i) => [-1 + (2 * i) / 39, 0.22 * Math.sin((i / 39) * Math.PI * 3)]))],
  zigzag: () => [K(Array.from({ length: 9 }, (_, i) => [-1 + i / 4, i % 2 ? -0.28 : 0.28]))],
  eyes: () => [S(loop(-0.46, 0, 0.4, 0.56)), S(loop(0.46, 0, 0.4, 0.56)), S(dot(-0.34, 0.14, 0.15), { fast: true }), S(dot(0.58, 0.14, 0.15), { fast: true })],
  tophat: () => [K([[-0.56, 0.42], [-0.6, -0.96], [0.6, -0.96], [0.56, 0.42]]), S(loop(0, 0.5, 1, 0.2, -3)), K(line([-0.57, 0.18], [0.57, 0.18]), { fine: true })],
  partyhat: () => [
    K(closed([[-0.62, 0.84], [0, -0.78], [0.62, 0.84]])),
    S(dot(0, -0.86, 0.16), { fast: true }),
    K(line([-0.3, 0.02], [0.34, 0.18]), { fine: true, fast: true }), K(line([-0.48, 0.44], [0.5, 0.62]), { fine: true, fast: true }),
  ],
  glasses: () => [S(loop(-0.5, 0.02, 0.38)), S(loop(0.5, 0.02, 0.38)), S([[-0.13, -0.04], [0, -0.14], [0.13, -0.04]], { fine: true }), K(line([-0.88, -0.06], [-1, -0.3]), { fine: true, fast: true }), K(line([0.88, -0.06], [1, -0.3]), { fine: true, fast: true })],
  mustache: () => {
    // (its left half, from the dip in the middle along the top, out to the tip turned up, and back along the bottom)
    const half = [[0, -0.1], [-0.3, -0.32], [-0.6, -0.24], [-0.84, -0.32], [-1, -0.56], [-0.94, -0.22], [-0.72, 0.02], [-0.38, 0.14], [0, 0.06]];
    return [S([...half, ...mirror(half).reverse().slice(1), [-0.2, -0.24]])];
  },
  bubble: () => [S(loop(0.06, -0.2, 0.94, 0.62, -2.4)), K([[-0.38, 0.36], [-0.62, 0.94], [-0.04, 0.42]])],
  target: () => [S(loop(0, 0, 0.98)), S(loop(0, 0, 0.6)), S(dot(0, 0, 0.2), { fast: true })],
  bulb: () => {
    const head = arc(0, -0.3, 0.62, 0.62, 0.66 * Math.PI, 2.34 * Math.PI, 40);
    const [a, b] = [head[0], head[head.length - 1]];
    return [S([[-0.24, 0.56], [a[0], a[1] + 0.12], ...head, [b[0], b[1] + 0.12], [0.24, 0.56]]), K(line([-0.26, 0.68], [0.26, 0.68]), { fine: true }), K(line([-0.2, 0.84], [0.2, 0.84]), { fine: true }), S([[-0.4, -0.3], [-0.16, -0.12], [0, -0.42], [0.16, -0.12], [0.4, -0.3]], { fine: true })];
  },
  drop: () => [S([[0, -1], [0.34, -0.38], [0.56, 0.22], [0.4, 0.74], [0, 0.92], [-0.4, 0.74], [-0.56, 0.22], [-0.34, -0.38], [0, -1], [0.1, -0.86]])],
  flame: () => [
    S([[-0.04, 0.96], [0.5, 0.76], [0.66, 0.2], [0.46, -0.34], [0.3, -0.06], [0.16, -0.56], [0.02, -1], [-0.2, -0.46], [-0.36, -0.18], [-0.48, -0.44], [-0.66, 0.16], [-0.5, 0.72], [-0.04, 0.96]]),
    S([[0, 0.8], [0.24, 0.56], [0.2, 0.18], [0.02, -0.1], [-0.18, 0.2], [-0.22, 0.56], [0, 0.8]], { fine: true }),
  ],
  pin: () => [S([[0, 0.98], [0.3, 0.42], [0.56, -0.08], [0.5, -0.56], [0.2, -0.86], [-0.2, -0.86], [-0.5, -0.56], [-0.56, -0.08], [-0.3, 0.42], [0, 0.98]]), S(loop(0, -0.36, 0.2), { fine: true })],
  snowflake: () => Array.from({ length: 6 }, (_, k) => {
    // six arms out from the middle, each with a V near its end
    const a = -Math.PI / 2 + (k * TAU) / 6;
    return [K([[0, 0], rot([1, 0], a)]), K([rot([0.42, 0.26], a), rot([0.64, 0], a), rot([0.42, -0.26], a)], { fine: true, fast: true })];
  }).flat(),
};

/** The doodles there are, by name */
export const DOODLES = Object.keys(DRAW);

/** A doodle's name, from what a model called it (a few other words for some), or "" */
export function doodleName(name) {
  const n = String(name || "").toLowerCase().replace(/[^a-z]/g, "");
  if (DRAW[n]) return n;
  const also = { stars: "star", twinkle: "sparkle", glitter: "sparkles", love: "heart", hearts: "heart", rays: "burst", pop: "burst", spiral: "swirl", smile: "smiley", face: "smiley", lightning: "bolt", hat: "tophat", party: "partyhat", note: "music", wave: "squiggle", wavy: "squiggle", exclamation: "exclaim", bang: "exclaim", questionmark: "question", idea: "bulb", lightbulb: "bulb", water: "drop", fire: "flame", location: "pin", bullseye: "target", speech: "bubble", look: "eyes", snow: "snowflake", emphasis: "lines" };
  return also[n] || "";
}

/** The points of a stroke in the -1…1 box, on the page: through them smoothly, or straight with its corners, then
 *  shaken a little (Max's hand). */
function place(stroke, at, size, tilt, seed, jitter) {
  const pts = stroke.p.map(([x, y]) => {
    const [jx, jy] = jitter(x, y);
    const [rx, ry] = rot([x + jx, y + jy], tilt);
    return [at[0] + rx * size, at[1] + ry * size];
  });
  if (stroke.smooth && pts.length >= 3) return handCurve(pts, seed);
  return shake(densify(pts), seed, 0.5);
}

/** Points every `step` px or so along straight stretches (so a hand's shake has points to move) */
function densify(pts, step = 3) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]];
    const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}

const length = (pts) => pts.slice(1).reduce((n, p, i) => n + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]), 0);

/** A model's freehand drawing (an SVG path, in its own units) fitted into `box` {x, y, w, h} (px), in Max's hand:
 *  its strokes, each { pts, fast } (a short one is a quick flick) */
export function drawing(path, box, seed = "") {
  return fitStrokes(parsePath(path), box).map((pts, i) => {
    const hand = shake(densify(pts), `${seed}:${i}`, 0.55);
    return { pts: hand, fast: length(hand) < 18 };
  });
}

/** An ellipse filling a box {x, y, w, h} (px), as a hand draws one: from the top left, round, a little past where it
 *  began */
export function ellipse(b, seed = "") {
  const pts = loop(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2).map(([x, y]) => [x, y]);
  return handCurve(pts, seed);
}

/** A polygon through its corners (px), closed, in one stroke, in Max's hand */
export function polygon(corners, seed = "") {
  if (corners.length < 3) return [];
  const [a, b] = corners;
  const over = [a[0] + (b[0] - a[0]) * 0.1, a[1] + (b[1] - a[1]) * 0.1];
  return shake(densify([...corners, a, over]), seed, 0.5);
}

/** A doodle, `size` px from its middle to its edge, at `at` (px): its strokes, each { pts, fast, fine }. Each is a
 *  little different (`seed`): tilted a few degrees, its points a touch off. */
export function doodle(name, at, size, seed = "") {
  const make = DRAW[doodleName(name)];
  if (!make) return [];
  const r = seeded(`doodle:${seed}:${name}`);
  const tilt = (r() - 0.5) * 0.22;
  const wob = [r() * TAU, r() * TAU, 0.025 + r() * 0.02];
  const jitter = (x, y) => [wob[2] * Math.sin(y * 3.1 + wob[0]), wob[2] * Math.sin(x * 2.7 + wob[1])];
  return make().map((s, i) => ({ pts: place(s, at, size, tilt, `${seed}:${i}`, jitter), fast: !!s.fast, fine: !!s.fine }));
}

/** A dashed route through points (px): its dashes (each a quick stroke), the arrowhead at its end, a dot at its start */
export function route(points, seed = "", { dash = 13, gap = 9 } = {}) {
  if (!points || points.length < 2) return [];
  const path = points.length === 2 ? points : handCurve(points, seed);
  const out = [{ pts: dot(0, 0, 4).map(([x, y]) => [path[0][0] + x, path[0][1] + y]), fast: true, fine: true }];
  let run = [path[0]], on = true, left = dash;
  for (let i = 1; i < path.length; i++) {
    let [a, b] = [path[i - 1], path[i]];
    let d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (d > 0) {
      const step = Math.min(d, left);
      const q = [a[0] + ((b[0] - a[0]) * step) / d, a[1] + ((b[1] - a[1]) * step) / d];
      if (on) run.push(q);
      left -= step;
      d -= step;
      a = q;
      if (left <= 1e-6) {
        if (on && run.length >= 2) out.push({ pts: run, fast: true });
        on = !on;
        left = on ? dash : gap;
        run = [q];
      }
    }
  }
  if (on && run.length >= 2) out.push({ pts: run, fast: true });
  const end = path[path.length - 1];
  out.push({ pts: handHead(end, endAngle(path), seed, clamp(dash * 1.1, 10, 16)), fast: true });
  return out;
}
