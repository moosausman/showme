// What the artist draws (src/artist.js): an SVG, read as it's written. The model's SVG arrives a few characters at a
// time; SvgStream reads each tag as soon as it's whole and hands on each shape (path, circle, ellipse, line, polyline,
// polygon, rect) as one element: its outline as path data in the SVG's own units, its transform (its own and its
// groups', composed) and how it's painted (fill and stroke, their colours, the stroke's width, their opacities),
// inherited from its groups as SVG does. A gradient is painted as its middle colour. Text, images, filters, masks, clip
// paths, patterns, <use> and anything inside <defs> but gradients are skipped. Bounded: so many elements, so long a
// path, so much text in all.
//
// A part can move once the drawing's done: data-move="sway" (or bob, spin, flicker, pulse, swim, drift) on a group or a
// shape, and data-pivot="x y" (in the coordinates of the shapes inside) for what it moves about. Each shape in it says
// so (`mv`: {id, kind, pivot?}, the pivot in the SVG's own units); a moving part inside another doesn't move by itself.
//
// Shared: the server reads the model's SVG with it (and sends the phone its elements), and the scripted demo reads its
// own canned drawings with it on the phone (public/artist.js).

export const ART_LIMITS = { elements: 360, pathChars: 9000, textChars: 200000 };
// how a part may move once the drawing's done (data-move on a group or a shape: public/lib/art.js artMotion)
export const MOVES = ["sway", "bob", "spin", "flicker", "pulse", "swim", "drift"];

const IDENTITY = [1, 0, 0, 1, 0, 0];
const r2 = (n) => Math.round(n * 100) / 100;

// the colour names a model is likely to write (CSS's, the common ones)
const NAMED = {
  black: "#000000", white: "#ffffff", red: "#ff0000", green: "#008000", blue: "#0000ff", yellow: "#ffff00", orange: "#ffa500",
  purple: "#800080", pink: "#ffc0cb", brown: "#a52a2a", gray: "#808080", grey: "#808080", silver: "#c0c0c0", gold: "#ffd700",
  crimson: "#dc143c", maroon: "#800000", navy: "#000080", teal: "#008080", cyan: "#00ffff", aqua: "#00ffff", magenta: "#ff00ff",
  fuchsia: "#ff00ff", lime: "#00ff00", olive: "#808000", indigo: "#4b0082", violet: "#ee82ee", coral: "#ff7f50", salmon: "#fa8072",
  tomato: "#ff6347", orangered: "#ff4500", firebrick: "#b22222", darkred: "#8b0000", hotpink: "#ff69b4", deeppink: "#ff1493",
  lavender: "#e6e6fa", plum: "#dda0dd", orchid: "#da70d6", khaki: "#f0e68c", beige: "#f5f5dc", ivory: "#fffff0", tan: "#d2b48c",
  chocolate: "#d2691e", sienna: "#a0522d", peru: "#cd853f", wheat: "#f5deb3", skyblue: "#87ceeb", lightblue: "#add8e6",
  steelblue: "#4682b4", royalblue: "#4169e1", dodgerblue: "#1e90ff", turquoise: "#40e0d0", forestgreen: "#228b22",
  darkgreen: "#006400", seagreen: "#2e8b57", limegreen: "#32cd32", lightgreen: "#90ee90", darkgray: "#a9a9a9", darkgrey: "#a9a9a9",
  lightgray: "#d3d3d3", lightgrey: "#d3d3d3", dimgray: "#696969", slategray: "#708090", darkslategray: "#2f4f4f", goldenrod: "#daa520",
  darkorange: "#ff8c00", lightyellow: "#ffffe0", lemonchiffon: "#fffacd", mintcream: "#f5fffa", snow: "#fffafa", whitesmoke: "#f5f5f5",
};

const hex2 = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");

/** A colour as a model writes one → "#rrggbb", "none", {url: id} (a gradient), "currentColor", or null (can't tell) */
export function parseColor(v) {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  if (!s) return null;
  if (s === "none" || s === "transparent") return "none";
  if (s === "currentcolor") return "currentColor";
  const url = /^url\(\s*['"]?#([^'")\s]+)['"]?\s*\)/.exec(s);
  if (url) return { url: url[1] };
  let m = /^#([0-9a-f]{3,8})$/.exec(s);
  if (m) {
    const h = m[1];
    if (h.length === 3 || h.length === 4) return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`;
    if (h.length === 6 || h.length === 8) return `#${h.slice(0, 6)}`;
    return null;
  }
  m = /^rgba?\(\s*([\d.]+%?)[\s,]+([\d.]+%?)[\s,]+([\d.]+%?)/.exec(s);
  if (m) {
    const c = (x) => (x.endsWith("%") ? (parseFloat(x) * 255) / 100 : parseFloat(x));
    return `#${hex2(c(m[1]))}${hex2(c(m[2]))}${hex2(c(m[3]))}`;
  }
  m = /^hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%/.exec(s);
  if (m) {
    const [h, sat, l] = [(parseFloat(m[1]) % 360) / 360, parseFloat(m[2]) / 100, parseFloat(m[3]) / 100];
    const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat, p = 2 * l - q;
    const f = (t) => {
      t = (t + 1) % 1;
      return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
    };
    return `#${hex2(f(h + 1 / 3) * 255)}${hex2(f(h) * 255)}${hex2(f(h - 1 / 3) * 255)}`;
  }
  return NAMED[s] || null;
}

/** Two affine transforms [a, b, c, d, e, f] (SVG's matrix(a b c d e f)) composed: `p` applied after `q` */
export function mulAffine(p, q) {
  return [
    p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1],
    p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3],
    p[0] * q[4] + p[2] * q[5] + p[4], p[1] * q[4] + p[3] * q[5] + p[5],
  ];
}

/** An SVG transform list ("translate(10 20) rotate(30)") → [a, b, c, d, e, f]; what can't be read is left out */
export function parseTransform(s) {
  let M = IDENTITY;
  if (typeof s !== "string") return M;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/gi;
  let m;
  while ((m = re.exec(s))) {
    const n = (m[2].match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || []).map(Number);
    const kind = m[1].toLowerCase();
    let t = null;
    if (kind === "matrix" && n.length >= 6) t = n.slice(0, 6);
    else if (kind === "translate" && n.length >= 1) t = [1, 0, 0, 1, n[0], n[1] ?? 0];
    else if (kind === "scale" && n.length >= 1) t = [n[0], 0, 0, n[1] ?? n[0], 0, 0];
    else if (kind === "rotate" && n.length >= 1) {
      const a = (n[0] * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
      t = [cos, sin, -sin, cos, 0, 0];
      if (n.length >= 3) t = mulAffine(mulAffine([1, 0, 0, 1, n[1], n[2]], t), [1, 0, 0, 1, -n[1], -n[2]]);
    } else if (kind === "skewx" && n.length >= 1) t = [1, 0, Math.tan((n[0] * Math.PI) / 180), 1, 0, 0];
    else if (kind === "skewy" && n.length >= 1) t = [1, Math.tan((n[0] * Math.PI) / 180), 0, 1, 0, 0];
    if (t && t.every(Number.isFinite)) M = mulAffine(M, t);
  }
  return M;
}

const isIdentity = (m) => m.every((v, i) => Math.abs(v - IDENTITY[i]) < 1e-9);

/** A length (a number, maybe with "px"); NaN if it's anything else (a percentage, an em) */
function len(v) {
  if (v == null) return NaN;
  const m = /^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*(px)?\s*$/i.exec(String(v));
  return m ? Number(m[1]) : NaN;
}

/** A tag's attributes, with any style="…" declarations among them (they win, as in CSS) */
export function attrsOf(text) {
  const out = {};
  const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(text))) out[m[1]] = m[2] ?? m[3] ?? "";
  if (out.style) {
    for (const decl of out.style.split(";")) {
      const i = decl.indexOf(":");
      if (i > 0) out[decl.slice(0, i).trim().toLowerCase()] = decl.slice(i + 1).trim();
    }
  }
  return out;
}

const PAINT_KEYS = ["fill", "stroke", "stroke-width", "fill-opacity", "stroke-opacity", "fill-rule", "stroke-linecap", "color"];

/** A shape's outline as path data, in its own units: "" if it has none */
export function shapePath(tag, a) {
  const f = (n) => r2(n);
  if (tag === "path") return typeof a.d === "string" ? a.d.trim() : "";
  if (tag === "line") {
    const [x1, y1, x2, y2] = ["x1", "y1", "x2", "y2"].map((k) => len(a[k] ?? 0));
    return [x1, y1, x2, y2].every(Number.isFinite) ? `M${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}` : "";
  }
  if (tag === "polyline" || tag === "polygon") {
    const n = (String(a.points || "").match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || []).map(Number);
    if (n.length < 4) return "";
    const pts = [];
    for (let i = 0; i + 1 < n.length; i += 2) pts.push(`${f(n[i])} ${f(n[i + 1])}`);
    return `M${pts.join("L")}${tag === "polygon" ? "Z" : ""}`;
  }
  if (tag === "circle" || tag === "ellipse") {
    const cx = len(a.cx ?? 0), cy = len(a.cy ?? 0);
    const rx = tag === "circle" ? len(a.r) : len(a.rx ?? a.ry), ry = tag === "circle" ? rx : len(a.ry ?? a.rx);
    if (![cx, cy, rx, ry].every(Number.isFinite) || rx <= 0 || ry <= 0) return "";
    return `M${f(cx - rx)} ${f(cy)}A${f(rx)} ${f(ry)} 0 1 0 ${f(cx + rx)} ${f(cy)}A${f(rx)} ${f(ry)} 0 1 0 ${f(cx - rx)} ${f(cy)}Z`;
  }
  if (tag === "rect") {
    const x = len(a.x ?? 0), y = len(a.y ?? 0), w = len(a.width), h = len(a.height);
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return "";
    let rx = len(a.rx), ry = len(a.ry);
    if (!Number.isFinite(rx)) rx = Number.isFinite(ry) ? ry : 0;
    if (!Number.isFinite(ry)) ry = rx;
    rx = Math.max(0, Math.min(rx, w / 2));
    ry = Math.max(0, Math.min(ry, h / 2));
    if (!rx || !ry) return `M${f(x)} ${f(y)}H${f(x + w)}V${f(y + h)}H${f(x)}Z`;
    return `M${f(x + rx)} ${f(y)}H${f(x + w - rx)}A${f(rx)} ${f(ry)} 0 0 1 ${f(x + w)} ${f(y + ry)}V${f(y + h - ry)}A${f(rx)} ${f(ry)} 0 0 1 ${f(x + w - rx)} ${f(y + h)}H${f(x + rx)}A${f(rx)} ${f(ry)} 0 0 1 ${f(x)} ${f(y + h - ry)}V${f(y + ry)}A${f(rx)} ${f(ry)} 0 0 1 ${f(x + rx)} ${f(y)}Z`;
  }
  return "";
}

const SHAPES = new Set(["path", "circle", "ellipse", "line", "polyline", "polygon", "rect"]);
const GROUPS = new Set(["svg", "g", "a"]);
// (what's skipped, with all that's inside it)
const SKIP = new Set(["text", "title", "desc", "metadata", "style", "script", "foreignobject", "filter", "mask", "clippath", "pattern", "symbol", "marker", "image", "use", "switch", "animate", "animatetransform", "set"]);

/** An SVG read as it's written (see the top): feed() it text, end() it; `onView({x, y, w, h})` once for the root's
 *  viewBox, `onElement(el)` for each shape as soon as it's whole, `onFull()` once if it's over its limits. An element:
 *  { tag, d, m?: [a, b, c, d, e, f], fill: "#rrggbb" | null, fo, stroke: "#rrggbb" | null, sw, so, rule?, cap? } */
export class SvgStream {
  constructor({ onView = () => {}, onElement = () => {}, onFull = () => {}, limits = ART_LIMITS } = {}) {
    Object.assign(this, { onView, onElement, onFull, limits });
    this.buf = "";
    this.at = 0;
    this.read = 0; // characters read in all
    this.count = 0; // elements handed on
    this.skipped = 0; // shapes left out (too long, nothing to paint)
    this.full = false;
    this.view = null;
    this.stack = [{ tag: "#root", fill: "#000000", fillSet: false, stroke: "none", sw: 1, opacity: 1, fo: 1, so: 1, rule: "nonzero", cap: "round", color: "#000000", m: IDENTITY }];
    this.skip = null; // {name, depth}
    this.defs = 0;
    this.grads = new Map(); // gradient id → its middle colour
    this.grad = null; // the gradient being read: {id, href, stops: [{offset, color}]}
    this.moves = 0; // moving parts so far
  }

  feed(text) {
    if (this.full || typeof text !== "string" || !text) return;
    this.read += text.length;
    if (this.read > this.limits.textChars) {
      this.stop();
      return;
    }
    this.buf += text;
    this.scan();
  }

  end() {
    if (!this.full) this.scan();
    this.buf = "";
    this.at = 0;
  }

  stop() {
    if (this.full) return;
    this.full = true;
    this.onFull();
  }

  scan() {
    const b = this.buf;
    while (!this.full) {
      const lt = b.indexOf("<", this.at);
      if (lt < 0) {
        this.at = b.length;
        break;
      }
      let close = -1, kind = "tag";
      if (b.startsWith("<!--", lt)) {
        close = b.indexOf("-->", lt + 4);
        kind = "comment";
        if (close >= 0) close += 2;
      } else if (b.startsWith("<![CDATA[", lt)) {
        close = b.indexOf("]]>", lt + 9);
        kind = "cdata";
        if (close >= 0) close += 2;
      } else if (b.startsWith("<?", lt) || b.startsWith("<!", lt)) {
        close = b.indexOf(">", lt + 2);
        kind = "decl";
      } else {
        // the tag's end: the first ">" that isn't inside a quoted value
        let q = "";
        for (let i = lt + 1; i < b.length; i++) {
          const c = b[i];
          if (q) {
            if (c === q) q = "";
          } else if (c === '"' || c === "'") q = c;
          else if (c === ">") {
            close = i;
            break;
          } else if (c === "<") {
            // (a stray "<": not a tag after all)
            close = -2;
            this.at = i;
            break;
          }
        }
        if (close === -2) continue;
      }
      if (close < 0) {
        this.at = lt; // (not whole yet: wait for more)
        break;
      }
      this.at = close + 1;
      if (kind === "tag") this.tag(b.slice(lt + 1, close));
    }
    // (what's been read is let go of)
    if (this.at > 8192) {
      this.buf = this.buf.slice(this.at);
      this.at = 0;
    }
  }

  tag(inner) {
    const closing = inner.startsWith("/");
    const selfClosing = !closing && /\/\s*$/.test(inner);
    const nm = /^\/?\s*([\w:.-]+)/.exec(inner);
    if (!nm) return;
    const name = nm[1].toLowerCase().replace(/^svg:/, "");
    if (closing) return this.closeTag(name);
    const a = attrsOf(inner.slice(nm[0].length));
    // inside something skipped: only its own kind nests (and a gradient's stops are read)
    if (this.skip) {
      if (name === this.skip.name && !selfClosing) this.skip.depth++;
      return;
    }
    if (name === "lineargradient" || name === "radialgradient") {
      const href = (a.href || a["xlink:href"] || "").replace(/^#/, "");
      this.grad = { id: a.id || "", href, stops: [] };
      if (selfClosing) this.closeTag(name);
      return;
    }
    if (name === "stop") {
      if (this.grad) {
        const color = parseColor(a["stop-color"] || "#000000");
        const off = parseFloat(a.offset);
        if (typeof color === "string" && color.startsWith("#")) this.grad.stops.push({ offset: Number.isFinite(off) ? (String(a.offset).includes("%") ? off / 100 : off) : this.grad.stops.length ? 1 : 0, color });
      }
      return;
    }
    if (name === "defs") {
      if (!selfClosing) this.defs++;
      return;
    }
    if (SKIP.has(name)) {
      if (!selfClosing) this.skip = { name, depth: 1 };
      return;
    }
    if (GROUPS.has(name)) {
      if (name === "svg" && !this.view) this.readView(a);
      if (!selfClosing) this.stack.push(this.inherit(name, a));
      return;
    }
    if (SHAPES.has(name) && !this.defs) this.shape(name, a);
  }

  closeTag(name) {
    if (this.skip) {
      if (name === this.skip.name && --this.skip.depth <= 0) this.skip = null;
      return;
    }
    if (name === "lineargradient" || name === "radialgradient") {
      const g = this.grad;
      this.grad = null;
      if (!g?.id) return;
      let color = null;
      if (g.stops.length) {
        // its middle colour: the stop nearest halfway, or the two either side of it, mixed
        const s = g.stops.slice().sort((p, q) => p.offset - q.offset);
        const lo = [...s].reverse().find((x) => x.offset <= 0.5) || s[0], hi = s.find((x) => x.offset >= 0.5) || s[s.length - 1];
        const span = hi.offset - lo.offset;
        const t = span > 1e-6 ? (0.5 - lo.offset) / span : 0;
        const ch = (c, i) => parseInt(c.slice(1 + i * 2, 3 + i * 2), 16);
        color = `#${[0, 1, 2].map((i) => hex2(ch(lo.color, i) + (ch(hi.color, i) - ch(lo.color, i)) * t)).join("")}`;
      } else if (g.href) color = this.grads.get(g.href) || null;
      if (color) this.grads.set(g.id, color);
      return;
    }
    if (name === "defs") {
      this.defs = Math.max(0, this.defs - 1);
      return;
    }
    if (GROUPS.has(name) && this.stack.length > 1 && this.stack[this.stack.length - 1].tag === name) this.stack.pop();
  }

  readView(a) {
    const n = (String(a.viewBox || a.viewbox || "").match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || []).map(Number);
    let v = null;
    if (n.length === 4 && n[2] > 0 && n[3] > 0) v = { x: n[0], y: n[1], w: n[2], h: n[3] };
    else {
      const w = len(a.width), h = len(a.height);
      if (w > 0 && h > 0) v = { x: 0, y: 0, w, h };
    }
    if (v) {
      this.view = v;
      this.onView(v);
    }
  }

  /** The paint state inside an element or group: its parent's, with its own attributes over it */
  inherit(tag, a) {
    const p = this.stack[this.stack.length - 1];
    const s = { ...p, tag };
    const color = parseColor(a.color);
    if (typeof color === "string" && color.startsWith("#")) s.color = color;
    if (a.fill != null) {
      const c = this.paint(a.fill, s.color);
      if (c !== undefined) {
        s.fill = c;
        s.fillSet = true;
      }
    }
    if (a.stroke != null) {
      const c = this.paint(a.stroke, s.color);
      if (c !== undefined) s.stroke = c;
    }
    const sw = len(a["stroke-width"]);
    if (Number.isFinite(sw) && sw >= 0) s.sw = sw;
    const op = parseFloat(a.opacity);
    if (Number.isFinite(op)) s.opacity = p.opacity * Math.max(0, Math.min(1, op));
    const fo = parseFloat(a["fill-opacity"]);
    if (Number.isFinite(fo)) s.fo = Math.max(0, Math.min(1, fo));
    const so = parseFloat(a["stroke-opacity"]);
    if (Number.isFinite(so)) s.so = Math.max(0, Math.min(1, so));
    if (a["fill-rule"] === "evenodd" || a["fill-rule"] === "nonzero") s.rule = a["fill-rule"];
    if (["round", "butt", "square"].includes(a["stroke-linecap"])) s.cap = a["stroke-linecap"];
    if (a.transform) s.m = mulAffine(p.m, parseTransform(a.transform));
    if (a.display === "none" || a.visibility === "hidden") s.hidden = true;
    // (a part that moves once it's drawn: its pivot in the SVG's own units)
    const move = String(a["data-move"] || "").toLowerCase().trim();
    if (MOVES.includes(move) && !p.mv) {
      const pv = (String(a["data-pivot"] || "").match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || []).map(Number);
      const m = s.m;
      s.mv = { id: ++this.moves, kind: move, ...(pv.length >= 2 ? { pivot: [r2(m[0] * pv[0] + m[2] * pv[1] + m[4]), r2(m[1] * pv[0] + m[3] * pv[1] + m[5])] } : {}) };
    }
    return s;
  }

  /** A paint value → "#rrggbb" or "none"; undefined when it can't be read (then it inherits) */
  paint(v, current) {
    const c = parseColor(v);
    if (c === "currentColor") return current;
    if (c && typeof c === "object") return this.grads.get(c.url) || undefined;
    return c ?? undefined;
  }

  shape(tag, a) {
    if (this.count >= this.limits.elements) {
      this.stop();
      return;
    }
    const s = this.inherit(tag, a);
    if (s.hidden) return;
    const d = shapePath(tag, a);
    if (!d || d.length > this.limits.pathChars) {
      this.skipped++;
      return;
    }
    // (a background, which it was told not to draw: a rect over most of the box would hide the real surface)
    if (tag === "rect" && this.view && s.fill !== "none" && len(a.width) * len(a.height) * Math.abs(s.m[0] * s.m[3] - s.m[1] * s.m[2]) >= 0.8 * this.view.w * this.view.h) {
      this.skipped++;
      return;
    }
    // an open line with no fill said anywhere is a line, not a black blob (SVG would fill it: models mean a line)
    const open = tag === "line" || tag === "polyline" || (tag === "path" && !/[zZ]/.test(d));
    let fill = s.fill !== "none" ? s.fill : null;
    if (fill && !s.fillSet && open && s.stroke !== "none") fill = null;
    const stroke = s.stroke !== "none" && s.sw > 0 ? s.stroke : null;
    const fo = r2(s.opacity * s.fo), so = r2(s.opacity * s.so);
    if ((!fill || fo <= 0.01) && (!stroke || so <= 0.01)) {
      this.skipped++;
      return;
    }
    const el = { tag, d, fill: fill && fo > 0.01 ? fill : null, fo, stroke: stroke && so > 0.01 ? stroke : null, sw: r2(s.sw), so };
    if (!isIdentity(s.m)) el.m = s.m.map((v) => Math.round(v * 10000) / 10000);
    if (s.rule === "evenodd") el.rule = "evenodd";
    if (s.cap !== "round") el.cap = s.cap;
    if (s.mv) el.mv = s.mv;
    this.count++;
    this.onElement(el);
  }
}
