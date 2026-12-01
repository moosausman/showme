// 3D models on the camera view ("how does a jet engine work?"): the builder (src/builder.js, by /api/build) writes the
// model a part at a time; each part is made here with three.js the moment it comes, and flies into its place, so the
// model's built while they watch. It lives in the scene like a drawing (its mark, marks.js: stuck to the thing it's
// next to by the tracker, hidden while tracking's unsure, wiped by the eraser), and it does more than sit there:
// - what moves in the real thing moves (a fan spins, a piston pumps, a heart beats), and dots run along its flows
// - its key parts have numbered labels, in the order they're explained, with lines to them; a label whose part is
//   behind something else fades; a part lights up as showme says its name (say)
// - drag to turn it, pinch to make it bigger or smaller, tap a part to hear what it does (onTapPart), double-tap to
//   pull it apart and see inside; left alone, it turns gently to and fro
// - an ink outline round each part, so it looks drawn, in the app's hand, rather than rendered
// One WebGL canvas for every model: each is drawn into its own square of it, from its own camera.
import { DEMO_MOVES, flyIn, labelWords, lastNamed, layoutLabels, moveAt } from "./lib/model3d.js";
import { turnOf } from "./lib/surface.js";
import { handPaths } from "./lib/handshape.js";

let T = null; // three.js: loaded when the first model's asked for (public/vendor/three.min.js)
/** A rounded box's outline ({x, y, w, h}): an X-ray's when the thing's own couldn't be traced */
function roundRect({ x, y, w, h }) {
  const r = Math.min(w, h) * 0.08, pts = [];
  for (const [cx, cy, a0] of [[x + w - r, y + r, -90], [x + w - r, y + h - r, 0], [x + r, y + h - r, 90], [x + r, y + r, 180]]) {
    for (let k = 0; k <= 4; k++) {
      const a = ((a0 + k * 22.5) * Math.PI) / 180;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  }
  return pts;
}

const loadThree = () => (T ? Promise.resolve(T) : import("./vendor/three.min.js").then((m) => (T = m)));

const BUILD_MS = 560; // a part's flight into its place
const STAGGER_MS = 85; // ...each starting at least this long after the one before
const SWAY = { deg: 14, ms: 11000, restMs: 3500 }; // to and fro once it's built, till it's touched (and again after a while)
const INK = [0.106, 0.094, 0.157]; // the outline's colour (linear RGB)
const OUTLINE_PX = 1.7;
const HILITE = 0xf2709c; // a part being talked about (the app's pink)
const GHOST = { opacity: 0.24, tint: 0xe4ebf5, mix: 0.6 }; // ...and the rest then: faint, and paler (a dark model still shows)
const TARGET = 0xffd23f; // the part to act on, when it's showing someone how: a highlighter's yellow, glowing on and off
const PAPER = 0xfbf7ef; // a part as it's first drawn in: the paper, ink round it, before its colour washes in
const BOIL_FPS = 8; // the ink's wobble, redrawn this often, as a hand-drawn line is (not while motion's reduced)
const SCAN_MS = 1500;
// (an X-ray's insides pulled out of the real thing: how much bigger, how far up, turned how far, and how fast)
const LIFT = { grow: 1.7, up: 0.85, yaw: 34, pitch: 30, ms: 380, top: 70, bottom: 170 };
// (the walk-through: how far a model turns to show the part being talked about, how quickly, and how far off its middle
// a part has to be for it to, in model units: a model's about 2 across)
const FOCUS = { deg: 35, ms: 650, min: 0.16 };
// (an X-ray pulled apart in layers: how far apart each layer goes, a share of its size, and the casing's lift above them)
const LAYERS = { gap: 0.2, lid: 1.4 };
const SURGE_MS = 1600; // (what flows through an X-rayed thing rushing, after it's touched)
const FEEL = { holdMs: 550, litMs: 450, againMs: 900 }; // (a fingertip on the real thing under an X-ray) // an X-ray's beam, once across the thing
const XRAY = { glow: 0x5fd7ff, tint: "rgba(2, 12, 30, 0.8)", grid: "rgba(110, 220, 255, 0.07)", edge: "rgba(150, 230, 255, 0.9)" };
const HILITE_MS = 2400;
const TAP = { ms: 350, px: 9, doubleMs: 300 };
const FOV = 28;

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const ease = (t) => t * t * (3 - 2 * t);
const rad = (d) => (d * Math.PI) / 180;

export class Models3D {
  /** canvas: the WebGL canvas over the video; labels: the layer the labels go in; root: what touches come through
   *  (#app), pad: the touch layer (only touches on it are the models'); onTapPart(model, part): a part was tapped;
   *  onBuilt(model): the last part's in place */
  constructor({ canvas, labels, root, pad, sound = null, reduced = false, onTapPart = () => {}, onBuilt = () => {} }) {
    Object.assign(this, { canvas, labels, root, pad, sound, reduced, onTapPart, onBuilt });
    this.items = new Map(); // mark → model
    this.renderer = null;
    this.pen = null; // where the buddy should be while a model's being built ({at: [x, y]})
    this.gesture = null;
    this.lastTap = null;
    this.hinted = false;
    this.svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.svg.setAttribute("class", "m3-lines");
    labels.appendChild(this.svg);
    root.addEventListener("pointerdown", (e) => this.down(e), { capture: true });
    window.addEventListener("pointermove", (e) => this.move(e));
    window.addEventListener("pointerup", (e) => this.up(e));
    window.addEventListener("pointercancel", (e) => this.up(e, true));
    this.stats = { models: 0, parts: 0, frames: 0, ms: 0 };
  }

  get building() {
    for (const md of this.items.values()) if (!md.done) return true;
    return false;
  }

  /** A model's begun (its mark is up): three.js loads if it hasn't, its scene's set up; parts can come before that
   *  (they wait) */
  start(mark, { subject = "", show = "", target = "", xray = false } = {}) {
    // (how: what it's showing them how to do, if anything; actOn: the part they act on, as asked for; xray: its
    // insides, showing through the real thing, lined up on it)
    const md = { mark, subject, how: show, actOn: target, targetId: null, xray, casingHull: [], title: subject, view: { yaw: -32, pitch: 18 }, parts: new Map(), order: [], queue: [], ready: false, done: false, last: 0, yaw: -32, pitch: 18, zoom: 1, touchedAt: 0, explode: 0, explodeTo: 0, hilite: null, labels: [], center: null, radius: 0, born: performance.now(), builtAt: 0 };
    this.items.set(mark, md);
    this.stats.models++;
    loadThree().then(() => {
      if (!this.items.has(mark)) return;
      this.init();
      this.setup(md);
      md.ready = true;
      for (const p of md.queue.splice(0)) this.add(md, p);
      if (md.ending) this.end(mark);
    }).catch((err) => {
      console.warn("3D models need WebGL and three.js:", err?.message || err);
      md.failed = true;
    });
    return md;
  }

  /** The model's name and the angle it's best seen from */
  meta(mark, meta) {
    const md = this.items.get(mark);
    if (!md || !meta) return;
    md.title = meta.title || md.title;
    if (meta.view) {
      md.view = { ...meta.view };
      if (!md.touchedAt) [md.yaw, md.pitch] = [meta.view.yaw, meta.view.pitch];
    }
  }

  /** A part's come (public/lib/model3d.js cleanPart): made, and on its way into place */
  push(mark, part) {
    const md = this.items.get(mark);
    if (!md) return;
    if (!md.ready) md.queue.push(part);
    else this.add(md, part);
  }

  /** The last part's come: once it's in place, onBuilt */
  end(mark) {
    const md = this.items.get(mark);
    if (!md) return;
    if (!md.ready) {
      md.ending = true;
      return;
    }
    md.ended = true;
  }

  /** A model's gone (its mark was cleared): everything of it let go */
  remove(mark) {
    const md = this.items.get(mark);
    if (!md) return;
    this.items.delete(mark);
    for (const l of md.labels) {
      l.el.remove();
      l.line.remove();
      l.dot.remove();
    }
    md.hint?.remove();
    if (md.xray) this.xrayOff();
    md.scene?.traverse((o) => {
      if (o.geometry && !o.userData.sharedGeometry) o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of mats) {
        if (m.userData?.shared) continue;
        // (its own copies of a surface; the surfaces themselves are kept for the next model)
        for (const k of ["map", "bumpMap", "alphaMap", "emissiveMap", "roughnessMap"]) if (m[k] && !m[k].userData?.shared) m[k].dispose();
        m.dispose();
      }
    });
    if (!this.items.size && this.renderer) {
      this.renderer.setScissorTest(false);
      this.renderer.clear();
    }
  }

  // ---------------------------------------------------------------- setting up

  init() {
    if (this.renderer) return;
    const r = new T.WebGLRenderer({ canvas: this.canvas, alpha: true, antialias: true, preserveDrawingBuffer: true, powerPreference: "high-performance" });
    r.setClearColor(0x000000, 0);
    r.autoClear = false;
    r.outputColorSpace = T.SRGBColorSpace;
    r.toneMapping = T.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;
    this.renderer = r;
    this.env = this.environment();
    this.shadowTex = this.shadowTexture();
    this.ray = new T.Raycaster();
  }

  /** Soft studio light to reflect (an HDR room: a dim box, a few bright panels), so metal looks like metal */
  environment() {
    const scene = new T.Scene();
    const room = new T.Mesh(new T.BoxGeometry(10, 10, 10), new T.MeshBasicMaterial({ color: new T.Color(0.38, 0.4, 0.44), side: T.BackSide }));
    scene.add(room);
    const panel = (w, h, at, look, k) => {
      const m = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ color: new T.Color(k, k, k * 1.02), side: T.DoubleSide }));
      m.position.set(...at);
      m.lookAt(...look);
      scene.add(m);
    };
    panel(4, 2.5, [-2.5, 4.4, 2], [0, 0, 0], 7);
    panel(2.5, 4, [4.4, 1, 1], [0, 0, 0], 2.6);
    panel(5, 1, [0, -4.4, 0], [0, 0, 0], 0.7);
    const pm = new T.PMREMGenerator(this.renderer);
    const tex = pm.fromScene(scene, 0.04).texture;
    pm.dispose();
    return tex;
  }

  /** A soft round shadow, for under a model (a radial fade on a canvas) */
  shadowTexture() {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const g = c.getContext("2d");
    const grad = g.createRadialGradient(64, 64, 4, 64, 64, 64);
    grad.addColorStop(0, "rgba(0,0,0,0.55)");
    grad.addColorStop(0.55, "rgba(0,0,0,0.22)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    const t = new T.CanvasTexture(c);
    t.colorSpace = T.SRGBColorSpace;
    return t;
  }

  /** A model's own scene and camera: its lights, its root, its shadow */
  setup(md) {
    const scene = new T.Scene();
    scene.environment = this.env;
    scene.add(new T.HemisphereLight(0xeef3ff, 0x2a2420, 0.55));
    const key = new T.DirectionalLight(0xffffff, 1.7);
    key.position.set(-2.2, 3.4, 2.6);
    scene.add(key);
    const fill = new T.DirectionalLight(0xdfe8ff, 0.45);
    fill.position.set(3, 0.6, -1.5);
    scene.add(fill);
    md.root = new T.Group();
    scene.add(md.root);
    const shadow = new T.Mesh(new T.PlaneGeometry(1, 1), new T.MeshBasicMaterial({ map: this.shadowTex, transparent: true, depthWrite: false, opacity: 0.9 }));
    shadow.rotation.x = -Math.PI / 2;
    shadow.renderOrder = -1;
    shadow.visible = false;
    shadow.userData.skip = true;
    scene.add(shadow);
    md.shadow = shadow;
    md.scene = scene;
    md.camera = new T.PerspectiveCamera(FOV, 1, 0.02, 60);
    md.bounds = new T.Box3();
    md.hull = []; // (the corners of its parts as they're placed, and as far as they swing: what the camera fits)
  }

  // ---------------------------------------------------------------- a part

  /** A part's geometry (its own, in its own frame), or null for a group */
  geometry(p, { phiStart = 0 } = {}) {
    switch (p.shape) {
      case "box": {
        const [w, h, d] = p.size;
        if (!(p.round > 0.002)) return new T.BoxGeometry(w, h, d);
        // (rounded: a rounded rectangle pushed out, with its edges bevelled round)
        const r = Math.min(p.round, w / 2 - 0.001, h / 2 - 0.001, d / 2 - 0.001);
        const iw = w - 2 * r, ih = h - 2 * r;
        const s = new T.Shape();
        s.moveTo(-iw / 2, -ih / 2 - 0);
        s.lineTo(iw / 2, -ih / 2);
        s.lineTo(iw / 2, ih / 2);
        s.lineTo(-iw / 2, ih / 2);
        s.closePath();
        const g = new T.ExtrudeGeometry(s, { depth: Math.max(0.0005, d - 2 * r), bevelEnabled: true, bevelThickness: r, bevelSize: r, bevelSegments: 4, curveSegments: 6 });
        g.translate(0, 0, -(d - 2 * r) / 2);
        return g;
      }
      case "sphere":
        return new T.SphereGeometry(p.r, 40, 24);
      case "cylinder":
        return new T.CylinderGeometry(p.r2, p.r, p.h, 48, 1, p.open);
      case "cone":
        return new T.ConeGeometry(p.r, p.h, 48);
      case "torus":
        return new T.TorusGeometry(p.r, p.tube, 20, 64, rad(p.arc));
      case "capsule":
        return new T.CapsuleGeometry(p.r, p.h, 8, 24);
      case "lathe":
        return new T.LatheGeometry(p.profile.map(([r, y]) => new T.Vector2(r, y)), 64, phiStart, rad(p.arc));
      case "extrude": {
        const s = new T.Shape(p.outline.map(([x, y]) => new T.Vector2(x, y)));
        for (const h of p.holes || []) s.holes.push(new T.Path(h.map(([x, y]) => new T.Vector2(x, y))));
        const g = new T.ExtrudeGeometry(s, { depth: p.depth, bevelEnabled: p.bevel > 0, bevelThickness: p.bevel, bevelSize: p.bevel, bevelSegments: 2, curveSegments: 12 });
        g.translate(0, 0, -p.depth / 2);
        return g;
      }
      case "tube": {
        const curve = new T.CatmullRomCurve3(p.path.map(([x, y, z]) => new T.Vector3(x, y, z)), p.closed, "catmullrom", 0.5);
        const g = new T.TubeGeometry(curve, Math.max(24, p.path.length * 12), p.r, 12, p.closed);
        g.userData.curve = curve;
        return g;
      }
      case "gear":
        return this.gearGeometry(p);
      case "text": {
        const { aspect } = this.textTexture(p.text);
        return new T.PlaneGeometry(p.size * aspect, p.size);
      }
      default:
        return null;
    }
  }

  /** Where a cut-open lathe's sweep starts so its gap faces the way the model's first seen (the model can't know which
   *  side three.js leaves open, so whatever it turned it to, the inside shows): the view's direction in the part's own
   *  frame (its turn and those of the parts it hangs from, in their places), and the gap centred on it */
  cutFacing(md, p) {
    if (p.shape !== "lathe" || !(p.arc < 359) || p.repeat) return 0;
    const q = new T.Quaternion();
    const chain = [];
    for (let id = p.parent; id; id = md.parts.get(id)?.spec.parent) {
      const c = md.parts.get(id);
      if (!c) break;
      chain.unshift(c);
    }
    for (const c of chain) q.multiply(c.base.quat);
    q.multiply(new T.Quaternion().setFromEuler(new T.Euler(rad(p.rot[0]), rad(p.rot[1]), rad(p.rot[2]), "XYZ")));
    const yaw = rad(md.view?.yaw ?? -32), pitch = rad(md.view?.pitch ?? 18);
    const toCam = new T.Vector3(Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw)).applyQuaternion(q.invert());
    // (three.js sweeps a lathe from +z towards +x: x = r sin φ, z = r cos φ; the gap's middle is at start + π + arc/2)
    if (Math.hypot(toCam.x, toCam.z) < 1e-3) return 0;
    return Math.atan2(toCam.x, toCam.z) - Math.PI - rad(p.arc) / 2;
  }

  /** A cut-open lathe's wall: its inside (the outline a wall's thickness in) and the two faces where it's cut */
  cutaway(p, phiStart) {
    const maxR = Math.max(...p.profile.map(([r]) => r));
    const w = Math.min(0.05, Math.max(0.012, maxR * 0.06));
    const inside = p.profile.map(([r, y]) => [Math.max(0, r - w), y]);
    const inner = new T.LatheGeometry(inside.map(([r, y]) => new T.Vector2(r, y)), 64, phiStart, rad(p.arc));
    const pos = [];
    for (const phi of [phiStart, phiStart + rad(p.arc)]) {
      const sx = Math.sin(phi), cz = Math.cos(phi);
      for (let j = 0; j + 1 < p.profile.length; j++) {
        const [r0, y0] = p.profile[j], [r1, y1] = p.profile[j + 1], q0 = inside[j][0], q1 = inside[j + 1][0];
        const A = [r0 * sx, y0, r0 * cz], B = [r1 * sx, y1, r1 * cz], C = [q1 * sx, y1, q1 * cz], D = [q0 * sx, y0, q0 * cz];
        pos.push(...A, ...B, ...C, ...A, ...C, ...D);
      }
    }
    const caps = new T.BufferGeometry();
    caps.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
    caps.computeVertexNormals();
    for (const g of [inner, caps]) g.computeBoundingBox();
    return { inner, caps };
  }

  /** A part in an X-ray: seen through, glowing at its edges as on a radiograph (its own colour a little in the glow, so
   *  parts stay told apart; a casing, just its outline) */
  xrayMaterial(p) {
    const casing = !!p.casing;
    const tint = new T.Color(XRAY.glow).lerp(new T.Color(p.color), casing ? 0.1 : 0.42).multiplyScalar(1 + Math.min(1, p.glow) * 0.6);
    const m = new T.ShaderMaterial({
      uniforms: { tint: { value: tint }, opacity: { value: 0 }, rim: { value: casing ? 2.6 : 1.3 }, base: { value: casing ? 0.03 : 0.34 }, hi: { value: new T.Color(0xffffff) }, hiAmt: { value: 0 } },
      vertexShader: `varying vec3 vN; varying vec3 vV;
        void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform vec3 tint; uniform float opacity; uniform float rim; uniform float base; uniform vec3 hi; uniform float hiAmt;
        varying vec3 vN; varying vec3 vV;
        void main() {
          float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), rim);
          vec3 c = mix(tint * 0.9, vec3(0.88, 0.98, 1.0), f);
          gl_FragColor = vec4(mix(c, hi, hiAmt), (base + (1.0 - base) * f) * opacity);
        }`,
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      side: T.DoubleSide,
    });
    m.userData.opacity = 1;
    m.userData.glow = 0;
    m.userData.xray = true;
    return m;
  }

  /** The X-ray's layer, under the 3D one: the real thing darkened within its outline, a faint grid, its edge glowing,
   *  the scan's beam; the 3D drawn only within the outline (unless it's pulled apart: then its insides spill out) */
  drawXray(md, at, now) {
    if (!this.xrayCanvas) {
      this.xrayCanvas = document.createElement("canvas");
      this.xrayCanvas.id = "xray";
      this.canvas.parentNode.insertBefore(this.xrayCanvas, this.canvas);
    }
    const c = this.xrayCanvas, W = this.canvas.clientWidth, H = this.canvas.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1);
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) [c.width, c.height] = [Math.round(W * dpr), Math.round(H * dpr)];
    const g = c.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const pts = at.xray.outline, r = at.xray.rect;
    const path = () => {
      g.beginPath();
      pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.closePath();
    };
    g.save();
    g.globalAlpha = Math.min(1, (now - md.born) / 350);
    path();
    g.fillStyle = XRAY.tint;
    g.fill();
    g.save();
    g.clip();
    g.strokeStyle = XRAY.grid;
    g.lineWidth = 1;
    g.beginPath();
    for (let x = r.x0 + 7; x < r.x1; x += 14) g.moveTo(x, r.y0), g.lineTo(x, r.y1);
    for (let y = r.y0 + 7; y < r.y1; y += 14) g.moveTo(r.x0, y), g.lineTo(r.x1, y);
    g.stroke();
    if (md.beam) {
      const bx = md.beam.x, gr = g.createLinearGradient(bx - 46, 0, bx + 4, 0);
      gr.addColorStop(0, "rgba(95, 215, 255, 0)");
      gr.addColorStop(0.8, "rgba(95, 215, 255, 0.28)");
      gr.addColorStop(1, "rgba(225, 250, 255, 0.95)");
      g.fillStyle = gr;
      g.fillRect(bx - 46, r.y0 - 4, 50, r.h + 8);
    }
    g.restore();
    path();
    g.shadowColor = XRAY.edge;
    g.shadowBlur = 10;
    g.strokeStyle = XRAY.edge;
    g.lineWidth = 1.6;
    g.stroke();
    g.restore();
    this.canvas.style.clipPath = md.explode > 0.05 ? "" : `polygon(${pts.map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(", ")})`;
    this.clipPts = md.explode > 0.05 ? null : pts; // (for a recorded clip, which can't see the page's clip)
    this.xrayShown = true;
  }

  /** Your real hand over an X-ray: the camera's own picture of it painted back over the insides, so your finger's in
   *  front of them, as it's in front of the ink (marks.js hides the ink under it the same way). `this.hands`: your
   *  hands' shapes on the screen (lib/handshape.js), kept up to date by the app */
  drawHandOver(on) {
    const shapes = on ? this.hands || [] : [];
    if (!shapes.length && !this.handShown) return;
    const c = (this.handCanvas ||= (() => {
      const n = document.createElement("canvas");
      n.id = "xray-hand";
      this.canvas.parentNode.insertBefore(n, this.canvas.nextSibling);
      return n;
    })());
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1);
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) [c.width, c.height] = [Math.round(W * dpr), Math.round(H * dpr)];
    const g = c.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    this.handShown = false;
    const v = (this.video ||= this.root.querySelector("video"));
    if (!shapes.length || !v?.videoWidth) return;
    // (the hand's shape, a little bigger, its edge soft, as a mask; then the camera's picture only where it is)
    g.save();
    g.lineCap = g.lineJoin = "round";
    g.strokeStyle = g.fillStyle = "#fff";
    for (const [grow, alpha] of [[shapes[0].size * 0.12, 0.45], [shapes[0].size * 0.04, 1]]) {
      g.globalAlpha = alpha;
      for (const sh of shapes) {
        for (const p of handPaths(sh, grow)) {
          const path = new Path2D(p.d);
          g.lineWidth = p.width;
          g.stroke(path);
          if (p.fill) g.fill(path);
        }
      }
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-in";
    // (only the part of the camera's picture the hand covers: a phone's frame is big to copy every frame)
    const k = Math.max(W / v.videoWidth, H / v.videoHeight), ox = (W - v.videoWidth * k) / 2, oy = (H - v.videoHeight * k) / 2;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const sh of shapes) {
      const pad = sh.size * 0.5;
      for (const [x, y] of [...sh.palm, ...sh.forearm.points, ...sh.fingers.flatMap((f) => f.points)]) {
        x0 = Math.min(x0, x - pad), y0 = Math.min(y0, y - pad), x1 = Math.max(x1, x + pad), y1 = Math.max(y1, y + pad);
      }
    }
    [x0, y0, x1, y1] = [Math.max(x0, ox, 0), Math.max(y0, oy, 0), Math.min(x1, ox + v.videoWidth * k, W), Math.min(y1, oy + v.videoHeight * k, H)];
    if (x1 > x0 && y1 > y0) g.drawImage(v, (x0 - ox) / k, (y0 - oy) / k, (x1 - x0) / k, (y1 - y0) / k, x0, y0, x1 - x0, y1 - y0);
    g.restore();
    this.handShown = true;
  }

  xrayOff() {
    if (!this.xrayShown) return;
    this.xrayShown = false;
    this.clipPts = null;
    this.canvas.style.clipPath = "";
    const c = this.xrayCanvas;
    c?.getContext("2d").clearRect(0, 0, c.width, c.height);
  }

  /** The faces where a part's cut open: its colour, lighter and matt, as a cutaway drawing shades a section */
  sectionMaterial(p) {
    const m = new T.MeshStandardMaterial({ color: new T.Color(p.color).lerp(new T.Color(0xffffff), 0.42), roughness: 0.85, metalness: 0, side: T.DoubleSide, transparent: p.opacity < 0.999, opacity: p.opacity, depthWrite: p.opacity > 0.6 });
    m.userData.opacity = p.opacity;
    m.userData.glow = 0;
    m.userData.color = m.color.clone();
    return m;
  }

  /** A toothed wheel: its outline (trapezoid teeth round a circle), with its hole, pushed out to its depth */
  gearGeometry(p) {
    const s = new T.Shape();
    const n = p.teeth, r = p.r - p.tooth, R = p.r;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, step = (Math.PI * 2) / n;
      const pts = [[r, a], [R, a + step * 0.18], [R, a + step * 0.5], [r, a + step * 0.68]];
      pts.forEach(([rr, aa], k) => {
        const [x, y] = [rr * Math.cos(aa), rr * Math.sin(aa)];
        if (i === 0 && k === 0) s.moveTo(x, y);
        else s.lineTo(x, y);
      });
    }
    s.closePath();
    if (p.hole > 0) {
      const h = new T.Path();
      h.absarc(0, 0, p.hole, 0, Math.PI * 2, true);
      s.holes.push(h);
    }
    const g = new T.ExtrudeGeometry(s, { depth: p.depth, bevelEnabled: true, bevelThickness: Math.min(0.01, p.depth * 0.15), bevelSize: Math.min(0.008, p.tooth * 0.25), bevelSegments: 1, curveSegments: 18 });
    g.translate(0, 0, -p.depth / 2);
    return g;
  }

  /** The part's material: real-ish (metal, roughness, see-through, glowing), lit by the room */
  material(p, geo = null) {
    if (p.shape === "text") {
      // (a printed marking: its letters, lit as the surface they're on is)
      // (drawn just in front of the face it's printed on, so the two don't flicker)
      const m = new T.MeshStandardMaterial({ color: new T.Color(p.color), map: this.textTexture(p.text).texture, transparent: true, alphaTest: 0.05, roughness: 0.6, metalness: 0, side: T.DoubleSide, emissive: new T.Color(p.color), emissiveIntensity: p.glow, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
      Object.assign(m.userData, { opacity: p.opacity, glow: p.glow, color: m.color.clone(), emissive: m.emissive.clone(), blend: true, alphaTest: 0.05 });
      return m;
    }
    const glass = p.opacity < 0.999;
    const m = new T.MeshStandardMaterial({
      color: new T.Color(p.color),
      metalness: p.metal,
      roughness: p.rough,
      transparent: glass,
      opacity: p.opacity,
      // (a lathe, a pipe's wall, an open cylinder: seen from inside too; glass both sides, so its back shows through)
      side: p.shape === "lathe" || p.shape === "tube" || (p.shape === "cylinder" && p.open) || glass ? T.DoubleSide : T.FrontSide,
      depthWrite: !glass || p.opacity > 0.6,
      emissive: new T.Color(p.color),
      emissiveIntensity: p.glow,
      envMapIntensity: 1,
    });
    if (p.material) this.surface(m, p, geo);
    Object.assign(m.userData, { opacity: m.opacity, glow: m.emissiveIntensity, color: m.color.clone(), emissive: m.emissive.clone(), alphaTest: m.alphaTest });
    return m;
  }

  /** A part's material, by its word: its finish, and its surface painted on (a circuit board's traces and pads, a
   *  grille's holes, brushed metal's grain, wood's grain, a screen's glow), as many times over as its size wants */
  surface(m, p, geo) {
    const size = geo?.boundingBox ? geo.boundingBox.getSize(new T.Vector3()) : new T.Vector3(0.3, 0.3, 0.3);
    const span = Math.max(size.x, size.y, size.z, 0.05);
    const tile = (tex, unit) => {
      const t = tex.clone();
      t.wrapS = t.wrapT = T.RepeatWrapping;
      const k = Math.max(1, Math.min(14, Math.round(span / unit)));
      t.repeat.set(k, k);
      t.needsUpdate = true;
      return t;
    };
    switch (p.material) {
      case "brushed metal":
      case "brass":
      case "copper":
        // (its grain in its colour and in its shine: streaks catch the light)
        m.map = tile(this.texture("brushed"), 0.35);
        m.roughnessMap = m.map;
        break;
      case "pcb":
        m.map = tile(this.texture("pcb"), 0.8);
        break;
      case "rubber":
      case "plastic":
        m.bumpMap = tile(this.texture("grain"), 0.25);
        m.bumpScale = p.material === "rubber" ? 0.6 : 0.15;
        break;
      case "glass":
        m.envMapIntensity = 1.6;
        break;
      case "mesh":
        // (holes cut right through: the parts behind a grille show)
        m.alphaMap = tile(this.texture("mesh"), 0.5);
        m.alphaTest = 0.5 * Math.min(1, m.opacity);
        m.side = T.DoubleSide;
        break;
      case "wood":
        m.map = tile(this.texture("wood"), 0.6);
        break;
      case "fabric":
        m.map = tile(this.texture("fabric"), 0.12);
        break;
      case "screen":
        m.emissiveMap = this.texture("screen");
        m.emissive = new T.Color(0x9fd6ff);
        m.emissiveIntensity = Math.max(0.85, p.glow);
        break;
      case "carbon":
        // (the weave, in its colour and its shine)
        m.map = tile(this.texture("carbon"), 0.3);
        m.roughnessMap = m.map;
        break;
    }
  }

  /** A material's surface, painted once on a little canvas (light where it's raised or bright, as the part's colour
   *  multiplies it): its grain, its traces, its holes */
  texture(kind) {
    this.textures ||= {};
    if (this.textures[kind]) return this.textures[kind];
    const n = 256, c = document.createElement("canvas");
    c.width = c.height = n;
    const g = c.getContext("2d");
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const fill = (style) => {
      g.fillStyle = style;
      g.fillRect(0, 0, n, n);
    };
    if (kind === "brushed") {
      fill("#ececec");
      for (let i = 0; i < 900; i++) {
        const y = rnd() * n, l = 20 + rnd() * 120, x = rnd() * n, v = 200 + rnd() * 55;
        g.strokeStyle = `rgba(${v},${v},${v},0.55)`;
        g.lineWidth = 0.6 + rnd();
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x + l, y + (rnd() - 0.5));
        g.stroke();
      }
    } else if (kind === "pcb") {
      // (a board: buses of parallel tracks bending at 45 degrees, vias, solder pads in pairs, a little silkscreen)
      fill("#c4d0c4");
      g.lineCap = g.lineJoin = "round";
      for (let b = 0; b < 9; b++) {
        const lanes = 2 + Math.floor(rnd() * 4), gap = 7;
        let x = rnd() * n, y = rnd() * n, dir = Math.floor(rnd() * 4) * 90;
        const path = [[x, y]];
        for (let k = 0; k < 3; k++) {
          const d = 30 + rnd() * 70, a = (dir * Math.PI) / 180;
          x += Math.cos(a) * d;
          y += Math.sin(a) * d;
          path.push([x, y]);
          dir += rnd() < 0.5 ? 45 : -45;
        }
        g.strokeStyle = "#eef6ec";
        g.lineWidth = 2.6;
        for (let l = 0; l < lanes; l++) {
          g.beginPath();
          path.forEach(([px, py], i) => (i ? g.lineTo : g.moveTo).call(g, px + l * gap * 0.7, py + l * gap * 0.7));
          g.stroke();
          const [ex, ey] = path[path.length - 1];
          g.fillStyle = "#fff6cc";
          g.beginPath();
          g.arc(ex + l * gap * 0.7, ey + l * gap * 0.7, 3.4, 0, Math.PI * 2);
          g.fill();
        }
      }
      // (vias: a ring with a hole)
      for (let i = 0; i < 40; i++) {
        const x = rnd() * n, y = rnd() * n;
        g.fillStyle = "#fff6cc";
        g.beginPath();
        g.arc(x, y, 3, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = "#6f7a6f";
        g.beginPath();
        g.arc(x, y, 1.3, 0, Math.PI * 2);
        g.fill();
      }
      // (pads in pairs, where the little parts sit, with their outline printed round them)
      for (let i = 0; i < 16; i++) {
        const x = rnd() * (n - 24), y = rnd() * (n - 12), v = rnd() < 0.5;
        g.fillStyle = "#fff3c0";
        if (v) {
          g.fillRect(x, y, 6, 5);
          g.fillRect(x, y + 10, 6, 5);
        } else {
          g.fillRect(x, y, 5, 6);
          g.fillRect(x + 10, y, 5, 6);
        }
        g.strokeStyle = "rgba(255,255,255,0.8)";
        g.lineWidth = 1;
        g.strokeRect(x - 3, y - 3, v ? 12 : 21, v ? 21 : 12);
      }
    } else if (kind === "grain") {
      const img = g.createImageData(n, n);
      for (let i = 0; i < img.data.length; i += 4) {
        const v = 110 + rnd() * 120;
        img.data.set([v, v, v, 255], i);
      }
      g.putImageData(img, 0, 0);
    } else if (kind === "mesh") {
      fill("#ffffff");
      g.fillStyle = "#000000";
      const step = 32;
      for (let y = 0; y < n; y += step) for (let x = (y / step) % 2 ? step / 2 : 0; x < n + step; x += step) {
        g.beginPath();
        g.arc(x, y + step / 2, step * 0.36, 0, Math.PI * 2);
        g.fill();
      }
    } else if (kind === "wood") {
      fill("#e6d2b5");
      for (let i = 0; i < 46; i++) {
        const y0 = (i / 46) * n, a = 3 + rnd() * 6, f = 0.02 + rnd() * 0.03;
        g.strokeStyle = `rgba(110, 70, 35, ${0.18 + rnd() * 0.3})`;
        g.lineWidth = 0.8 + rnd() * 2;
        g.beginPath();
        for (let x = 0; x <= n; x += 4) g.lineTo(x, y0 + a * Math.sin(x * f + i));
        g.stroke();
      }
    } else if (kind === "fabric") {
      fill("#e2e2e2");
      for (let i = 0; i < n; i += 4) {
        g.fillStyle = i % 8 ? "rgba(255,255,255,0.35)" : "rgba(0,0,0,0.18)";
        g.fillRect(i, 0, 2, n);
        g.fillStyle = i % 8 ? "rgba(0,0,0,0.12)" : "rgba(255,255,255,0.3)";
        g.fillRect(0, i, n, 2);
      }
    } else if (kind === "carbon") {
      const s = 16;
      for (let y = 0; y < n; y += s) for (let x = 0; x < n; x += s) {
        const gr = g.createLinearGradient(x, y, x + s, y + s);
        const on = ((x + y) / s) % 2;
        gr.addColorStop(0, on ? "#ffffff" : "#8a8a8a");
        gr.addColorStop(1, on ? "#8a8a8a" : "#ffffff");
        g.fillStyle = gr;
        g.fillRect(x, y, s, s);
      }
    } else if (kind === "screen") {
      const gr = g.createLinearGradient(0, 0, n, n);
      gr.addColorStop(0, "#1b3a6b");
      gr.addColorStop(1, "#08111f");
      g.fillStyle = gr;
      g.fillRect(0, 0, n, n);
      g.fillStyle = "rgba(160, 210, 255, 0.55)";
      for (let i = 0; i < 6; i++) g.fillRect(28, 40 + i * 30, 60 + rnd() * 140, 9);
      g.fillStyle = "rgba(255, 180, 90, 0.7)";
      g.fillRect(28, 222, 80, 12);
    }
    const t = new T.CanvasTexture(c);
    if (kind !== "grain" && kind !== "mesh") t.colorSpace = T.SRGBColorSpace;
    t.userData.shared = true;
    return (this.textures[kind] = t);
  }

  /** A printed marking's letters, white on nothing (its material's colour colours them): the texture and how wide it is
   *  for its height */
  textTexture(text) {
    this.texts ||= new Map();
    if (this.texts.has(text)) return this.texts.get(text);
    const c = document.createElement("canvas"), g = c.getContext("2d"), h = 96;
    g.font = `700 ${h * 0.78}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    const w = Math.max(h * 0.6, Math.ceil(g.measureText(text).width + h * 0.24));
    c.width = w;
    c.height = h;
    g.font = `700 ${h * 0.78}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    g.fillStyle = "#ffffff";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(text, w / 2, h * 0.54);
    const texture = new T.CanvasTexture(c);
    texture.colorSpace = T.SRGBColorSpace;
    texture.userData.shared = true;
    const out = { texture, aspect: w / h };
    this.texts.set(text, out);
    return out;
  }

  /** The ink round a solid part: its back faces pushed out a pixel or two along their normals, drawn dark */
  outlineMaterial() {
    if (this.inkMat) return this.inkMat;
    this.inkMat = new T.ShaderMaterial({
      uniforms: { px: { value: OUTLINE_PX }, res: { value: new T.Vector2(512, 512) }, ink: { value: new T.Color(...INK) }, alpha: { value: 1 }, boil: { value: 0 } },
      // (the ink as a pen draws it: a little thicker here and thinner there, and, like a hand-drawn line in an
      // animation, drawn afresh a few times a second, so it lives)
      vertexShader: `uniform float px; uniform vec2 res; uniform float boil;
        float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 45.164))) * 43758.5453); }
        void main() {
          vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          vec3 n = normalize(normalMatrix * normal);
          vec2 dir = (projectionMatrix * vec4(n, 0.0)).xy;
          float l = length(dir);
          float w = 0.72 + 0.62 * hash(floor(position * 37.0) + boil);
          if (l > 1e-5) clip.xy += dir / l * px * w * 2.0 / res * clip.w;
          gl_Position = clip;
        }`,
      fragmentShader: `uniform vec3 ink; uniform float alpha; void main() { gl_FragColor = vec4(ink, alpha); }`,
      side: T.BackSide,
    });
    this.inkMat.userData.shared = true;
    return this.inkMat;
  }

  add(md, p) {
    const now = performance.now();
    const holder = new T.Group(); // (the part: its transform; inside, its copies)
    holder.name = p.id;
    holder.userData.part = p.id;
    const phiStart = this.cutFacing(md, p);
    const geo = md.xray && p.shape === "text" ? null : this.geometry(p, { phiStart });
    const meshes = [];
    // (a row's step is in the same frame as the part's place: undo the part's own turn and size to line copies up in it)
    const turn = new T.Quaternion().setFromEuler(new T.Euler(rad(p.rot[0]), rad(p.rot[1]), rad(p.rot[2]), "XYZ"));
    const step = p.repeat?.step ? new T.Vector3(...p.repeat.step).applyQuaternion(turn.clone().invert()).divide(new T.Vector3(...p.scale)) : null;
    if (geo) {
      geo.computeBoundingBox();
      const mat = md.xray ? this.xrayMaterial(p) : this.material(p, geo);
      const copies = p.repeat?.count || 1;
      for (let i = 0; i < copies; i++) {
        const mesh = new T.Mesh(geo, mat);
        mesh.userData.part = p.id;
        if (i > 0) mesh.userData.sharedGeometry = true;
        // (copies round an axis through the parent's centre, or in a row)
        const copy = new T.Group();
        if (p.repeat?.around) {
          const axis = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[p.repeat.around];
          copy.quaternion.setFromAxisAngle(new T.Vector3(...axis), (i / copies) * Math.PI * 2);
          // (the part's own place and turn go inside the copy: the copy turns round the parent's centre)
          const inner = new T.Group();
          inner.position.set(...p.pos);
          inner.rotation.set(rad(p.rot[0]), rad(p.rot[1]), rad(p.rot[2]), "XYZ");
          inner.scale.set(...p.scale);
          inner.add(mesh);
          copy.add(inner);
        } else {
          if (step) copy.position.copy(step).multiplyScalar(i);
          copy.add(mesh);
        }
        holder.add(copy);
        meshes.push(mesh);
        // (cut open: a wall with a thickness, its inside and the faces where it's cut, as a cutaway drawing shows them)
        if (p.shape === "lathe" && p.arc < 359 && !p.repeat && !md.xray) {
          const { inner, caps } = this.cutaway(p, phiStart);
          const wall = new T.Mesh(inner, mat);
          const face = new T.Mesh(caps, this.sectionMaterial(p));
          for (const x of [wall, face]) {
            x.userData.part = p.id;
            copy.add(x);
            meshes.push(x);
          }
        }
        // (the ink round it, if it's solid enough to have an edge)
        if (p.opacity >= 0.6 && p.shape !== "tube" && p.shape !== "text" && p.material !== "mesh" && !md.xray) {
          const ink = new T.Mesh(geo, this.outlineMaterial());
          ink.userData.sharedGeometry = true;
          ink.userData.skip = true;
          ink.renderOrder = 0;
          mesh.add(ink);
        }
      }
    }
    // (the holder carries the part's place, turn and size, unless the copies go round an axis: then they carry them)
    const own = !p.repeat?.around;
    const base = {
      pos: new T.Vector3(...(own ? p.pos : [0, 0, 0])),
      quat: turn.clone(),
      scale: new T.Vector3(...(own ? p.scale : [1, 1, 1])),
    };
    if (!own) base.quat.identity();
    const parent = p.parent && md.parts.get(p.parent)?.holder;
    (parent || md.root).add(holder);
    holder.position.copy(base.pos);
    holder.quaternion.copy(base.quat);
    holder.scale.copy(base.scale);
    // (dots along a flow)
    let flow = null;
    if (p.flow && geo?.userData.curve) {
      const dotGeo = new T.SphereGeometry(p.flow.size, 10, 8);
      const dotMat = new T.MeshBasicMaterial({ color: new T.Color(p.flow.color || p.color), transparent: true, opacity: 0.95, toneMapped: false });
      flow = { curve: geo.userData.curve, dots: [] };
      for (const copy of holder.children) {
        const host = copy.children[0]?.isMesh ? copy : copy.children[0];
        for (let i = 0; i < p.flow.count; i++) {
          const dot = new T.Mesh(dotGeo, dotMat);
          dot.userData.skip = true;
          dot.userData.sharedGeometry = i > 0 || copy !== holder.children[0];
          host.add(dot);
          flow.dots.push({ dot, k: i / p.flow.count });
        }
      }
    }
    const it = { spec: p, holder, meshes, base, step, flow, t0: Math.max(now, md.last + STAGGER_MS), landed: 0, from: null };
    if (p.target && !md.targetId) md.targetId = p.id;
    // (a group has no shape to fly in: it's in its place at once, so the parts that go in it fly into a settled place)
    if (!geo) it.t0 = now - BUILD_MS;
    else md.last = it.t0;
    md.parts.set(p.id, it);
    md.order.push(p.id);
    this.stats.parts++;
    // where it flies in from: out from the middle of what's built so far, a little smaller
    this.fit(md, it);
    const c = md.center || new T.Vector3();
    const at = this.partCenter(it);
    const dir = at.clone().sub(c);
    if (dir.length() < 1e-3) dir.set(0, 1, 0);
    dir.normalize().multiplyScalar(Math.max(0.35, md.radius * 0.7));
    // (into the holder's parent's frame)
    const parentObj = holder.parent;
    parentObj.updateMatrixWorld(true);
    const inv = new T.Matrix4().copy(parentObj.matrixWorld).invert();
    const w0 = at.clone().add(dir).applyMatrix4(inv), w1 = at.clone().applyMatrix4(inv);
    it.from = base.pos.clone().add(w0.sub(w1));
    if (md.xray) {
      // (an X-ray's parts don't fly in: each is where it is, and shows when the scan's beam goes over it)
      it.t0 = now - BUILD_MS;
      it.landed = now;
      holder.position.copy(base.pos);
      holder.quaternion.copy(base.quat);
      holder.scale.setScalar(0.0001);
      if (!geo) it.revealed = now;
    } else if (this.reduced || !geo) it.t0 = now - BUILD_MS;
    else this.place(it, 0);
    // its label
    if (p.label) this.addLabel(md, it);
  }

  /** The part as it is t ms into its flight: from where it flew in from to its place, growing to its size */
  place(it, u) {
    const e = flyIn(u);
    const h = it.holder;
    h.position.lerpVectors(it.from, it.base.pos, e);
    const k = 0.35 + 0.65 * Math.min(1.04, e);
    h.scale.copy(it.base.scale).multiplyScalar(k);
    const a = Math.min(1, u * 2.2);
    // (drawn in first, paper inside its ink, then its colour washes in, as the pen colours in a drawing)
    const wash = Math.min(1, Math.max(0, (u - 0.3) / 0.55));
    for (const mat of new Set(it.meshes.map((m) => m.material))) {
      if (mat.isShaderMaterial) {
        mat.uniforms.opacity.value = mat.userData.opacity * a;
        continue;
      }
      mat.transparent = !!mat.userData.blend || a < 1 || mat.userData.opacity < 0.999;
      mat.opacity = mat.userData.opacity * a;
      if (mat.userData.alphaTest) mat.alphaTest = mat.userData.alphaTest * Math.max(a, 0.02);
      if (mat.userData.color) mat.color.set(PAPER).lerp(mat.userData.color, wash * wash * (3 - 2 * wash));
    }
  }

  /** Where a part's label points: its first copy's middle as it is now, following it as it moves (a planet in its
   *  orbit); for a ring of copies (fan blades, bolts round a flange), a steady spot up the ring, so the label doesn't
   *  bob round with whichever blade came first */
  labelPoint(md, it) {
    if (!it.spec.repeat?.around || it.meshes.length < 2) return this.partCenter(it);
    const b = new T.Box3();
    for (const m of it.meshes) {
      m.updateMatrixWorld(true);
      b.union(m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld));
    }
    const c = b.getCenter(new T.Vector3()), size = b.getSize(new T.Vector3());
    return c.add(new T.Vector3(0, size.y * 0.32, 0));
  }

  /** The middle of a part as it is now (world: the model's frame): its first copy's */
  partCenter(it) {
    const mesh = it.meshes[0];
    if (!mesh) return new T.Vector3().setFromMatrixPosition(it.holder.matrixWorld);
    mesh.updateMatrixWorld(true);
    const b = mesh.geometry.boundingBox;
    return b.getCenter(new T.Vector3()).applyMatrix4(mesh.matrixWorld);
  }

  /** The model's extent with this part in its place: what the camera frames. The part and everything it hangs from
   *  are put in their places for this (not where they are on a flight in, nor turned by how they move), else a part
   *  measured while its parent's still flying in would stretch the extent and the model would be framed too small */
  fit(md, it) {
    const chain = [];
    for (let h = it.holder; h && h !== md.root; h = h.parent) {
      const c = h.userData.part && md.parts.get(h.userData.part);
      if (c) chain.push(c);
    }
    const keep = chain.map(({ holder: h }) => [h.position.clone(), h.quaternion.clone(), h.scale.clone()]);
    for (const { holder: h, base } of chain) {
      h.position.copy(base.pos);
      h.quaternion.copy(base.quat);
      h.scale.copy(base.scale);
    }
    md.root.updateMatrixWorld(true);
    const take = () => {
      md.root.updateMatrixWorld(true);
      for (const p of this.cornersOf(it)) {
        md.hull.push(p);
        md.bounds.expandByPoint(p);
        if (it.spec.casing) md.casingHull.push(p);
      }
    };
    take();
    // (as far as it swings: each part it hangs from, and itself, turned to the ends of how it moves, one at a time)
    for (const c of chain) {
      const mv = c.spec.move;
      if (!mv || !["sway", "spin", "orbit"].includes(mv.kind)) continue;
      const axis = new T.Vector3(...{ x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[mv.axis]);
      const turns = mv.kind === "sway" ? [-mv.amount, mv.amount] : [90, 180, 270];
      // (a row's copies each turn on their own, where they are, as animate turns them)
      const row = c.spec.repeat?.step ? c.holder.children : null;
      const local = row && axis.clone().applyQuaternion(c.base.quat.clone().invert()).normalize();
      for (const deg of turns) {
        const q = new T.Quaternion().setFromAxisAngle(axis, rad(deg));
        if (row) for (const copy of row) copy.quaternion.setFromAxisAngle(local, rad(deg));
        else {
          c.holder.quaternion.copy(c.base.quat).premultiply(q);
          c.holder.position.copy(c.base.pos);
          if (mv.kind === "orbit") c.holder.position.applyQuaternion(q);
        }
        take();
      }
      if (row) for (const copy of row) copy.quaternion.identity();
      c.holder.quaternion.copy(c.base.quat);
      c.holder.position.copy(c.base.pos);
    }
    chain.forEach(({ holder: h }, i) => [h.position, h.quaternion, h.scale].forEach((v, j) => v.copy(keep[i][j])));
    md.root.updateMatrixWorld(true);
    if (md.bounds.isEmpty()) return;
    const s = md.bounds.getBoundingSphere(new T.Sphere());
    md.target = { center: s.center.clone(), radius: Math.max(0.2, s.radius) };
    if (!md.center) {
      md.center = md.target.center.clone();
      md.radius = Math.max(md.target.radius, 1);
    }
    // (its shadow on the ground, under it)
    const size = md.bounds.getSize(new T.Vector3());
    md.shadow.visible = !md.xray;
    md.shadow.position.set((md.bounds.min.x + md.bounds.max.x) / 2, md.bounds.min.y - 0.02, (md.bounds.min.z + md.bounds.max.z) / 2);
    md.shadow.scale.set(Math.max(0.4, size.x * 1.35), Math.max(0.4, size.z * 1.6), 1);
  }

  /** A part's corners where it is now (the model's frame): each copy's own box, turned as it is, so a long thing at
   *  an angle is framed by its shape, not by a square box round it; a row by its first and last copies, a ring by
   *  the box round all of its copies */
  cornersOf(it) {
    const out = [];
    const corners = (b, mat) => {
      for (let k = 0; k < 8; k++) out.push(new T.Vector3(k & 1 ? b.max.x : b.min.x, k & 2 ? b.max.y : b.min.y, k & 4 ? b.max.z : b.min.z).applyMatrix4(mat));
    };
    if (!it.meshes.length) return out;
    if (it.spec.repeat?.around) {
      const b = new T.Box3();
      for (const m of it.meshes) b.union(m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld));
      corners(b, new T.Matrix4());
    } else for (const m of new Set([it.meshes[0], it.meshes[it.meshes.length - 1]])) corners(m.geometry.boundingBox, m.matrixWorld);
    return out;
  }

  addLabel(md, it) {
    const el = document.createElement("div");
    el.className = "m3-label pill hand";
    const n = document.createElement("span");
    n.className = "num";
    n.textContent = String(it.spec.label.n);
    const t = document.createElement("span");
    t.className = "t";
    t.textContent = it.spec.label.text;
    el.append(n, t);
    el.style.opacity = "0";
    this.labels.appendChild(el);
    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("class", "m3-line");
    const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    dot.setAttribute("class", "m3-dot");
    dot.setAttribute("r", "3.4");
    this.svg.append(line, dot);
    md.labels.push({ it, el, line, dot, words: labelWords(it.spec.label.text), w: 0, h: 0, shown: 0 });
    md.labels.sort((a, b) => a.it.spec.label.n - b.it.spec.label.n);
  }

  // ---------------------------------------------------------------- every frame

  /** Where a model is on the screen: its middle and its size (px), through its mark's place, the surface's turn and
   *  how much nearer or further it's got; null if it isn't shown */
  screenOf(md) {
    const m = md.mark;
    const b = m.model3d?.box;
    if (!b || !m.shown || m.state === "off" || m.state === "unsure" || m.g?.classList.contains("leaving")) return null;
    const M = m.M || [1, 0, 0, 1];
    const det = Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2])) || 1;
    const ox = b.x + b.w / 2, oy = b.y + b.h / 2;
    const cx = m.shown[0] + M[0] * ox + M[1] * oy, cy = m.shown[1] + M[2] * ox + M[3] * oy;
    const S = b.w * det * md.zoom;
    const out = { cx, cy, S, x0: cx - S / 2, y0: cy - S / 2, x1: cx + S / 2, y1: cy + S / 2, turn: m.xf ? turnOf(m.xf) : 0 };
    // (an X-ray: the real thing's box and outline as they are now, carried as the model is)
    const xr = m.model3d?.xray;
    if (xr) {
      const tx = ([x, y]) => [m.shown[0] + M[0] * x + M[1] * y, m.shown[1] + M[2] * x + M[3] * y];
      const xb = xr.box;
      const cs = [[xb.x, xb.y], [xb.x + xb.w, xb.y], [xb.x + xb.w, xb.y + xb.h], [xb.x, xb.y + xb.h]].map(tx);
      const xs = cs.map((p) => p[0]), ys = cs.map((p) => p[1]);
      const rect = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
      rect.w = rect.x1 - rect.x0;
      rect.h = rect.y1 - rect.y0;
      out.xray = { rect, outline: (xr.outline || roundRect(xb)).map(tx) };
      // (its insides pulled out: up off the real thing, bigger, into the clear part of the screen above it)
      const L = ease(md.lift || 0);
      if (L > 0.001) {
        const W = this.canvas.clientWidth || 390, H = this.canvas.clientHeight || 844;
        const S2 = Math.min(S * LIFT.grow, W * 0.96, (H - LIFT.top - LIFT.bottom) * 0.82);
        const cx2 = clamp(cx, S2 / 2 + 4, W - S2 / 2 - 4);
        const cy2 = clamp(cy - S * LIFT.up, LIFT.top + S2 / 2, Math.max(LIFT.top + S2 / 2, H - LIFT.bottom - S2 / 2));
        const [lx, ly, lS] = [cx + (cx2 - cx) * L, cy + (cy2 - cy) * L, S + (S2 - S) * L];
        Object.assign(out, { cx: lx, cy: ly, S: lS, x0: lx - lS / 2, y0: ly - lS / 2, x1: lx + lS / 2, y1: ly + lS / 2 });
      }
    }
    return out;
  }

  /** Every animation frame: each model animated and drawn into its square, its labels placed */
  frame(now = performance.now(), screen = null /* {top, bottom}: the clear part of the screen */) {
    this.pen = null;
    this.lead = null;
    let xrayed = false;
    if (!this.items.size || !this.renderer) return;
    const t0 = performance.now();
    const r = this.renderer;
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
    if (!W || !H) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (this.size?.W !== W || this.size?.H !== H || this.size?.dpr !== dpr) {
      r.setPixelRatio(dpr);
      r.setSize(W, H, false);
      this.size = { W, H, dpr };
    }
    r.setScissorTest(false);
    r.clear();
    r.setScissorTest(true);
    const dt = Math.min(100, now - (this.lastFrame || now));
    this.lastFrame = now;
    const scr = { W, H, top: screen?.top ?? 60, bottom: screen?.bottom ?? 160 };
    for (const md of this.items.values()) {
      // (nothing to frame till a part with a shape of its own has come)
      if (!md.ready || !md.center) continue;
      const at = this.screenOf(md);
      if (!at) {
        this.hideLabels(md);
        md.hint && (md.hint.style.opacity = "0");
        continue;
      }
      md.at = at;
      this.animate(md, now, dt);
      // its camera: round its middle, at its angle (the surface's turn too), far enough back to fit it
      const cam = md.camera;
      const k = 1 - Math.exp(-dt / 220);
      const sway = (md.xray && !md.explodeTo) || this.reduced || now - Math.max(md.touchedAt, md.builtAt || md.born) < (md.touchedAt ? SWAY.restMs : 0) ? 0 : SWAY.deg * Math.sin(((now - md.born) / SWAY.ms) * Math.PI * 2);
      const yaw = rad(md.yaw + (md.focusOff || 0) + (md.touchedAt && now - md.touchedAt < SWAY.restMs ? 0 : sway)), pitch = rad(clamp(md.pitch, -60, 75));
      const fwd = new T.Vector3(Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw));
      const right = new T.Vector3(0, 1, 0).cross(fwd).normalize();
      const up = fwd.clone().cross(right);
      // how far back it has to be for all of it to fit, seen from this angle: every corner of its parts in view
      const tanH = Math.tan(rad(FOV / 2));
      let need = 0.3;
      const c = new T.Vector3();
      // (an X-ray: its casing fills the real thing's box, so its insides line up on it; else all of it fits its square)
      const xr = md.xray && at.xray && (md.lift || 0) < 0.5;
      const hull = xr && md.casingHull.length ? md.casingHull : md.hull;
      const kx = xr ? Math.max(0.05, at.xray.rect.w / at.S) : 1, ky = xr ? Math.max(0.05, at.xray.rect.h / at.S) : 1;
      for (const p of hull) {
        c.copy(p).sub(md.center);
        need = Math.max(need, Math.max(Math.abs(c.dot(right)) / kx, Math.abs(c.dot(up)) / ky) / tanH + c.dot(fwd));
      }
      const want = need * (xr ? 1 : 1.06) * (1 + md.explode * 0.35);
      md.dist = md.dist ? md.dist + (want - md.dist) * k : want;
      const dist = md.dist;
      // looking at the middle of its outline as it's seen from here, the near end bigger (a long thing at an angle, a
      // gun out in front: it sits in the middle of its square, not wherever the middle of its extent falls)
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const p of hull) {
        c.copy(p).sub(md.center);
        const depth = Math.max(0.05, dist - c.dot(fwd)) * tanH;
        const xn = c.dot(right) / depth, yn = c.dot(up) / depth;
        x0 = Math.min(x0, xn), x1 = Math.max(x1, xn), y0 = Math.min(y0, yn), y1 = Math.max(y1, yn);
      }
      const goal = md.center.clone().addScaledVector(fwd, md.target.center.clone().sub(md.center).dot(fwd));
      if (hull.length) goal.addScaledVector(right, ((x0 + x1) / 2) * tanH * dist).addScaledVector(up, ((y0 + y1) / 2) * tanH * dist);
      md.center.lerp(goal, k);
      cam.position.copy(md.center).addScaledVector(fwd, dist);
      cam.up.set(0, 1, 0);
      cam.lookAt(md.center);
      // (turned with the surface it's on, as the drawings are)
      if (at.turn) cam.rotateZ(at.turn);
      cam.updateMatrixWorld(true);
      // its square of the canvas (in CSS pixels: the renderer scales them)
      r.setViewport(at.x0, H - at.y1, at.S, at.S);
      r.setScissor(at.x0, H - at.y1, at.S, at.S);
      if (this.inkMat) this.inkMat.uniforms.res.value.set(at.S, at.S);
      r.clearDepth();
      r.render(md.scene, cam);
      this.pen = this.penFor(md) || this.pen;
      this.lead = this.leadFor(md, now) || this.lead;
      this.placeLabels(md, at, scr, now);
      this.placeHint(md, at, now, scr);
      if (md.xray && at.xray) {
        this.drawXray(md, at, now);
        xrayed = true;
      }
    }
    if (!xrayed) this.xrayOff();
    this.drawHandOver(xrayed);
    this.stats.frames++;
    this.stats.ms = this.stats.ms * 0.9 + (performance.now() - t0) * 0.1;
  }

  /** A model's parts as they are now: flying in, moving as they do, pulled apart, lit up */
  animate(md, now, dt) {
    md.explode += (md.explodeTo - md.explode) * (1 - Math.exp(-dt / 200));
    // turned as asked out loud: eased round to it (a drag takes over)
    if (md.yawTo != null) {
      const d = md.yawTo - md.yaw;
      if (Math.abs(d) < 0.5 || this.gesture?.md === md) {
        if (Math.abs(d) < 0.5) md.yaw = md.yawTo;
        md.yawTo = null;
      } else md.yaw += d * (1 - Math.exp(-dt / (Math.abs(d) > 200 ? 700 : 380)));
      md.touchedAt = now;
    }
    // the walk-through, filmed: the model turned a little to show the part being talked about, head on (not an X-ray,
    // which stays lined up; not while it's being handled; back as it was once the talk's moved on)
    if (!md.xray && !this.reduced) {
      const hl = md.hilite && now < md.hilite.until ? md.hilite.id : null;
      let want = 0;
      if (hl && now - (md.touchedAt || 0) > SWAY.restMs && md.explode < 0.05) {
        const it = md.parts.get(hl);
        const c = it?.landed ? this.partCenter(it).sub(md.target?.center || md.center) : null;
        if (c && Math.hypot(c.x, c.z) > FOCUS.min) {
          const face = (Math.atan2(c.x, c.z) * 180) / Math.PI;
          want = clamp(((face - md.yaw + 540) % 360) - 180, -FOCUS.deg, FOCUS.deg);
        }
      }
      md.focusOff = (md.focusOff || 0) + (want - (md.focusOff || 0)) * (1 - Math.exp(-dt / FOCUS.ms));
    }
    // an X-ray's insides pulled out of the real thing: lifted, turned to show them off (and turnable), and back in
    if (md.xray) {
      const to = md.explodeTo ? 1 : 0, lift = md.lift || 0;
      md.lift = Math.abs(to - lift) < 0.002 ? to : lift + (to - lift) * (1 - Math.exp(-dt / LIFT.ms));
      if (!md.explodeTo) md.turned = false;
      if (!md.turned) {
        const k = 1 - Math.exp(-dt / LIFT.ms);
        const ty = md.view.yaw + LIFT.yaw * md.lift, tp = md.view.pitch + (LIFT.pitch - md.view.pitch) * md.lift;
        md.yaw = Math.abs(ty - md.yaw) < 0.01 ? ty : md.yaw + (ty - md.yaw) * k;
        md.pitch = Math.abs(tp - md.pitch) < 0.01 ? tp : md.pitch + (tp - md.pitch) * k;
      }
    }
    let flying = null;
    // an X-ray's scan: a beam across it, again and again while it's built and once more after the last part's come;
    // each part shows as the beam goes over it
    if (md.xray) {
      const r = md.at?.xray?.rect;
      const t = now - (md.scanT0 ??= now);
      if ((md.ended || md.mark.model3d?.ended) && md.scanStop == null) md.scanStop = (Math.floor(t / SCAN_MS) + 2) * SCAN_MS;
      md.beam = r && (md.scanStop == null || t < md.scanStop) ? { x: r.x0 - 14 + (r.w + 28) * ((t % SCAN_MS) / SCAN_MS) } : null;
      // (each pass of the beam heard as a soft rising sweep)
      const pass = Math.floor(t / SCAN_MS);
      if (md.beam && pass !== md.pass) {
        md.pass = pass;
        this.sound?.scan?.(SCAN_MS);
      }
    }
    for (const it of md.parts.values()) {
      if (md.xray && !it.revealed) {
        const [px] = it.meshes.length ? this.toScreen(md, new T.Vector3().setFromMatrixPosition(it.holder.matrixWorld)) : [0];
        if (!it.meshes.length || (md.beam && Number.isFinite(px) && md.beam.x >= px - 2) || (md.scanStop != null && now - md.scanT0 >= md.scanStop)) {
          it.revealed = now;
          // (found: a blip, each a little higher than the last)
          if (it.meshes.length) this.sound?.blip ? this.sound.blip((md.found = (md.found || 0) + 1)) : this.sound?.land?.();
        } else {
          it.holder.scale.setScalar(0.0001);
          flying = it;
          continue;
        }
      }
      const u = (now - it.t0) / BUILD_MS;
      if (u < 1) {
        if (u >= 0) {
          this.place(it, u);
          flying = it;
          if (!it.ticked) {
            it.ticked = true;
            this.sound?.land?.();
          }
        } else it.holder.scale.setScalar(0.0001);
        continue;
      }
      if (!it.landed) {
        it.landed = now;
        this.place(it, 1);
      }
      const p = it.spec, h = it.holder;
      h.position.copy(it.base.pos);
      h.quaternion.copy(it.base.quat);
      h.scale.copy(it.base.scale);
      if (p.move && p.repeat?.step) {
        // (a row of copies, each moving on its own: wheels each turning on their own axle, pistons pumping in turn)
        const axis = { x: new T.Vector3(1, 0, 0), y: new T.Vector3(0, 1, 0), z: new T.Vector3(0, 0, 1) }[p.move.axis];
        const local = axis.clone().applyQuaternion(it.base.quat.clone().invert()).normalize();
        const n = h.children.length;
        h.children.forEach((copy, i) => {
          const phase = p.move.kind === "pump" ? (i * Math.PI * 2) / n : 0;
          const mv = moveAt({ ...p.move, phase: p.move.phase + phase }, (now - it.landed) / 1000);
          copy.quaternion.setFromAxisAngle(local, mv.angle);
          copy.position.copy(it.step).multiplyScalar(i).addScaledVector(local, mv.offset);
          copy.scale.setScalar(mv.scale);
        });
      } else if (p.move) {
        const mv = moveAt(p.move, (now - it.landed) / 1000);
        const axis = { x: new T.Vector3(1, 0, 0), y: new T.Vector3(0, 1, 0), z: new T.Vector3(0, 0, 1) }[p.move.axis];
        if (p.move.kind === "orbit") {
          const q = new T.Quaternion().setFromAxisAngle(axis, mv.angle);
          h.position.applyQuaternion(q);
          h.quaternion.premultiply(q);
        } else if (mv.angle) h.quaternion.premultiply(new T.Quaternion().setFromAxisAngle(axis, mv.angle));
        if (mv.offset) h.position.addScaledVector(axis, mv.offset);
        if (mv.scale !== 1) h.scale.multiplyScalar(mv.scale);
      }
      // pulled apart: along its own way out, or out from the middle
      if (md.explode > 0.001 && (p.explode || !p.parent)) {
        const v = md.xray ? this.layerOut(md, it) : p.explode ? new T.Vector3(...p.explode) : this.outward(md, it);
        h.position.addScaledVector(v, md.explode);
      }
      // dots running along its flow
      if (it.flow) {
        // (surging for a moment when the real thing's touched under an X-ray: what flows through it rushes, bigger)
        const surge = this.surgeOf(md, now);
        it.flowS = (it.flowS ?? 0) + (dt / 1000) * p.flow.speed * (1 + 3 * surge);
        const s = it.flowS;
        for (const d of it.flow.dots) {
          const u2 = (d.k + s) % 1;
          d.dot.position.copy(it.flow.curve.getPointAt(u2));
          // (dots come in at one end and fade out at the other, unless it's a loop: a track, a belt, a circuit)
          const fade = p.closed ? 1 : Math.min(1, u2 * 8, (1 - u2) * 8);
          d.dot.scale.setScalar((0.4 + 0.6 * fade) * (1 + 0.7 * surge));
        }
      }
    }
    // the part being talked about lit up, and everything else ghostly, so it shows even when it's inside
    const hl = md.hilite && now < md.hilite.until ? md.hilite.id : null;
    const fk = 1 - Math.exp(-dt / 160);
    for (const it of md.parts.values()) {
      const on = it.spec.id === hl || (hl && this.inside(md, it, hl));
      if (!it.meshes.length) continue;
      const mats = [...new Set(it.meshes.map((m) => m.material))];
      const mat = mats[0];
      const target = it.spec.target && it.landed;
      if (mat.isShaderMaterial) {
        // (an X-ray: a white flash as the beam finds it, pink while it's talked about, the rest dimmer then)
        const flash = it.revealed ? Math.max(0, 1 - (now - it.revealed) / 450) : 0;
        const appear = it.revealed ? Math.min(1, (now - it.revealed) / 220) : 0;
        const fade = hl && !on ? 0.4 : 1;
        // (what gives off light blinks fast while the signal surges through: an IR LED firing, as a camera sees one)
        const blink = it.spec.glow > 0 ? this.surgeOf(md, now) * (Math.sin(now / 45) > 0 ? 1 : 0.15) : 0;
        for (const m of mats) {
          m.uniforms.hi.value.setHex(on ? HILITE : blink ? 0xffe2f4 : 0xffffff);
          m.uniforms.hiAmt.value = Math.max(on ? 0.45 + 0.2 * Math.sin(now / 140) : flash * 0.85, blink * 0.95);
          m.uniforms.opacity.value = m.userData.opacity * appear * Math.max(fade, blink);
        }
        continue;
      }
      if (on) {
        mat.emissive.setHex(HILITE);
        mat.emissiveIntensity = 0.38 + 0.22 * Math.sin(now / 140);
        it.lit = true;
      } else if (target) {
        mat.emissive.setHex(TARGET);
        mat.emissiveIntensity = 0.22 + 0.3 * (0.5 + 0.5 * Math.sin(now / 230));
        it.lit = true;
      } else if (it.lit) {
        mat.emissive.copy(mat.userData.emissive || new T.Color(it.spec.color));
        mat.emissiveIntensity = mat.userData.glow;
        it.lit = false;
      }
      if (!it.landed) continue;
      const shows = target || this.showsHow(md, it);
      const want = hl && !on && !shows ? GHOST.opacity : 1;
      const was = it.fade ?? 1;
      it.fade = Math.abs(want - was) < 0.002 ? want : was + (want - was) * fk;
      if (it.fade === was && was === 1) continue;
      for (const m of mats) {
        const o = m.userData.opacity * it.fade;
        m.opacity = o;
        m.transparent = !!m.userData.blend || o < 0.999;
        // (a grille's holes and a marking's letters cut by their alpha: the cut fades with them, or they'd vanish)
        if (m.userData.alphaTest) m.alphaTest = m.userData.alphaTest * Math.max(it.fade, 0.02);
        m.depthWrite = o > 0.6;
        // (an x-ray: the fainter it is, the paler)
        (m.userData.color ||= m.color.clone());
        m.color.copy(m.userData.color).lerp(this.ghostTint ||= new T.Color(GHOST.tint), ((1 - it.fade) / (1 - GHOST.opacity)) * GHOST.mix);
      }
    }
    if (this.inkMat) {
      this.inkMat.uniforms.alpha.value = hl ? 0.35 : 1;
      this.inkMat.transparent = !!hl;
      if (!this.reduced) this.inkMat.uniforms.boil.value = Math.floor((now / 1000) * BOIL_FPS) % 97;
    }
    // (the part that's landing, for the buddy: placed once the camera has); built: onBuilt
    md.flying = flying;
    if (!flying && !md.done && (md.ended || md.mark.model3d?.ended) && md.parts.size) {
      md.done = true;
      md.builtAt = now;
      this.onBuilt(md);
    }
  }

  /** Where the buddy is while a model's being built: on the part that's landing, or waiting by the model's corner */
  penFor(md) {
    if (md.done || !md.parts.size || !md.at) return null;
    const at = md.flying ? this.toScreen(md, this.partCenter(md.flying)) : [md.at.x1 - 8, md.at.y0 + 8];
    return at.every(Number.isFinite) ? { at, waiting: true, mark: md.mark } : null;
  }

  /** Whether a part's part of showing how (the thing being moved, pressed or turned, or in it): never ghosted */
  showsHow(md, it) {
    for (let c = it; c; c = c.spec.parent ? md.parts.get(c.spec.parent) : null) if (DEMO_MOVES.includes(c.spec.move?.kind)) return true;
    return false;
  }

  /** Where the buddy is once a model's built: beside the part being talked about (or tapped), pointing at it; showing
   *  someone how, beside the part they act on; else nowhere in particular (null) */
  leadFor(md, now) {
    if (!md.done || !md.at) return null;
    const talk = md.hilite && now < md.hilite.until;
    const id = talk ? md.hilite.id : md.targetId;
    const it = id && md.parts.get(id);
    if (!it?.landed) return null;
    const at = this.toScreen(md, this.labelPoint(md, it));
    if (!at.every(Number.isFinite)) return null;
    return { at: [at[0] + 18, at[1] - 22], target: at, mark: md.mark, talk: !!talk };
  }

  /** Which way a part moves when the model's pulled apart, when it doesn't say: out from the middle */
  outward(md, it) {
    if (it.out) return it.out;
    const h = it.holder;
    const keep = [h.position.clone(), h.quaternion.clone(), h.scale.clone()];
    h.position.copy(it.base.pos);
    h.quaternion.copy(it.base.quat);
    h.scale.copy(it.base.scale);
    md.root.updateMatrixWorld(true);
    const c = this.partCenter(it).sub(md.target?.center || new T.Vector3());
    [h.position, h.quaternion, h.scale].forEach((v, i) => v.copy(keep[i]));
    it.out = c.lengthSq() > 1e-4 ? c.multiplyScalar(0.55) : new T.Vector3();
    return it.out;
  }

  /** An X-ray pulled apart, as an exploded assembly drawing shows a thing: its insides in layers, apart along its
   *  slimmest way (a remote's or a TV's front to back), in the order they sit, the casing lifted off the top like a lid
   *  → this part's way out */
  layerOut(md, it) {
    if (!md.layers) {
      const hull = md.casingHull.length ? md.casingHull : md.hull;
      const lo = new T.Vector3(Infinity, Infinity, Infinity), hi = new T.Vector3(-Infinity, -Infinity, -Infinity);
      for (const q of hull) {
        lo.min(q);
        hi.max(q);
      }
      const size = hi.clone().sub(lo), mid = lo.clone().add(hi).multiplyScalar(0.5);
      const axis = size.x <= size.y && size.x <= size.z ? new T.Vector3(1, 0, 0) : size.y <= size.z ? new T.Vector3(0, 1, 0) : new T.Vector3(0, 0, 1);
      // (the way that faced the camera in the photo is up: the front comes off first)
      const view = new T.Vector3(Math.sin(rad(md.view.yaw)) * Math.cos(rad(md.view.pitch)), Math.sin(rad(md.view.pitch)), Math.cos(rad(md.view.yaw)) * Math.cos(rad(md.view.pitch)));
      if (axis.dot(view) < 0) axis.negate();
      const span = Math.max(size.x, size.y, size.z, 0.2);
      // each top part's height along it, at rest; parts about level share a layer
      const top = [...md.parts.values()].filter((x) => x.meshes.length && !x.spec.parent);
      const height = new Map();
      for (const x of top) {
        const h = x.holder, keep = [h.position.clone(), h.quaternion.clone(), h.scale.clone()];
        h.position.copy(x.base.pos);
        h.quaternion.copy(x.base.quat);
        h.scale.copy(x.base.scale);
        md.root.updateMatrixWorld(true);
        height.set(x.spec.id, this.partCenter(x).sub(mid).dot(axis));
        [h.position, h.quaternion, h.scale].forEach((v, i) => v.copy(keep[i]));
      }
      md.root.updateMatrixWorld(true);
      const order = top.filter((x) => !x.spec.casing).sort((a, b) => height.get(a.spec.id) - height.get(b.spec.id));
      const layerOf = new Map();
      let n = -1, last = -Infinity;
      for (const x of order) {
        const h = height.get(x.spec.id);
        if (h - last > span * 0.015) n++;
        last = h;
        layerOf.set(x.spec.id, n);
      }
      const gap = span * LAYERS.gap, count = n + 1;
      md.layers = new Map();
      for (const [id, l] of layerOf) md.layers.set(id, axis.clone().multiplyScalar((l - (count - 1) / 2) * gap));
      for (const x of top) if (x.spec.casing) md.layers.set(x.spec.id, axis.clone().multiplyScalar(((count - 1) / 2 + LAYERS.lid) * gap));
    }
    return md.layers.get(it.spec.id) || new T.Vector3();
  }

  /** Whether a part is inside (a child of) the part with id `id` */
  inside(md, it, id) {
    let p = it.spec.parent;
    while (p) {
      if (p === id) return true;
      p = md.parts.get(p)?.spec.parent;
    }
    return false;
  }

  /** A point of the model (its frame) on the screen, px */
  /** The model's outline on the screen as it is now (its parts as they've landed, moving, pulled apart): the box
   *  round their corners, in px; null before any have landed */
  outlineOf(md) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const it of md.parts.values()) {
      if (!it.landed) continue;
      for (const p of this.cornersOf(it)) {
        const [x, y] = this.toScreen(md, p);
        x0 = Math.min(x0, x), x1 = Math.max(x1, x), y0 = Math.min(y0, y), y1 = Math.max(y1, y);
      }
    }
    if (!(x1 > x0)) return null;
    // (no bigger than its square: the model's drawn only in there)
    const at = md.at;
    return { x0: Math.max(x0, at.x0), y0: Math.max(y0, at.y0), x1: Math.min(x1, at.x1), y1: Math.min(y1, at.y1) };
  }

  toScreen(md, v) {
    const q = v.clone().project(md.camera);
    const at = md.at;
    return [at.x0 + ((q.x + 1) / 2) * at.S, at.y0 + ((1 - q.y) / 2) * at.S];
  }

  hideLabels(md) {
    for (const l of md.labels) {
      l.el.style.opacity = "0";
      l.line.style.opacity = "0";
      l.dot.style.opacity = "0";
    }
  }

  /** The labels: each by its part's side of the model, stacked clear of each other, a line to its part; faded when
   *  its part is behind something; lit when its part's talked about */
  placeLabels(md, at, scr, now) {
    const list = md.labels.filter((l) => l.it.landed && now - l.it.landed > 120 && (!md.xray || (l.it.revealed && now - l.it.revealed > 150)));
    for (const l of md.labels) if (!list.includes(l)) l.el.style.opacity = "0";
    if (!list.length) return;
    const items = list.map((l) => {
      if (!l.w) {
        l.w = l.el.offsetWidth || 90;
        l.h = l.el.offsetHeight || 28;
      }
      const c = this.labelPoint(md, l.it);
      const [px, py] = this.toScreen(md, c);
      l.px = px;
      l.py = py;
      l.world = c;
      return { px, py, w: l.w, h: l.h };
    });
    const spots = layoutLabels(items, this.outlineOf(md) || at, scr, { prev: list.map((l) => l.at || null) });
    const hl = md.hilite && now < md.hilite.until ? md.hilite.id : null;
    list.forEach((l, i) => {
      const s = spots[i];
      if (!s) return;
      // (behind something else: what the camera meets first on the way to it isn't it)
      const hidden = md.xray ? false : this.occluded(md, l);
      // (the one being talked about is always clear: the rest of the model's ghostly then)
      const a = hidden && l.it.spec.id !== hl ? 0.45 : 1;
      l.el.style.transform = `translate(${s.x.toFixed(1)}px, ${s.y.toFixed(1)}px)`;
      l.el.style.opacity = String(a);
      l.el.classList.toggle("on", l.it.spec.id === hl);
      l.line.setAttribute("x1", s.ax.toFixed(1));
      l.line.setAttribute("y1", s.ay.toFixed(1));
      l.line.setAttribute("x2", l.px.toFixed(1));
      l.line.setAttribute("y2", l.py.toFixed(1));
      l.line.style.opacity = String(a);
      l.line.classList.toggle("behind", hidden);
      l.dot.setAttribute("cx", l.px.toFixed(1));
      l.dot.setAttribute("cy", l.py.toFixed(1));
      l.dot.style.opacity = String(a);
      // (and where it was the frame before: a tap's aimed at what was on the screen as the finger went down, and a
      // slow frame can move the label on before the tap's seen)
      l.was = l.at || s;
      l.at = s;
    });
  }

  /** Whether a point's on a label, where it is or where it was shown a frame ago */
  onLabel(l, x, y) {
    return [l.at, l.was].some((s) => s && x >= s.x - 4 && x <= s.x + l.w + 4 && y >= s.y - 4 && y <= s.y + l.h + 4);
  }

  /** Whether a label's part is behind something else from where the camera is */
  occluded(md, l) {
    if (!l.world) return false;
    const cam = md.camera;
    const dir = l.world.clone().sub(cam.position);
    const d = dir.length();
    this.ray.set(cam.position, dir.normalize());
    this.ray.far = d;
    const hits = this.ray.intersectObject(md.root, true).filter((h) => !h.object.userData.skip && h.object.material?.opacity > 0.5);
    if (!hits.length) return false;
    const first = hits[0];
    if (first.object.userData.part === l.it.spec.id) return false;
    return d - first.distance > md.radius * 0.08;
  }

  /** The first time a model's built: how to play with it, under it, for a few seconds */
  placeHint(md, at, now, scr = null) {
    if (!md.done) return;
    if (!md.hint && !this.hinted) {
      this.hinted = true;
      md.hint = document.createElement("div");
      md.hint.className = "m3-hint";
      md.hint.textContent = md.xray ? "touch a part on the real one · double-tap to pull its insides out" : "drag to turn · tap a part · double-tap to open it up";
      this.labels.appendChild(md.hint);
      md.hintAt = now;
    }
    if (!md.hint) return;
    // (pulled out: how to turn it and put it back, shown again)
    const out = !!(md.xray && md.explodeTo);
    if (md.xray && out !== !!md.hintOut) {
      md.hintOut = out;
      md.hint.textContent = out ? "drag to turn · tap a part · double-tap to put it back" : "touch a part on the real one · double-tap to pull its insides out";
      md.hintW = 0;
      md.hintAt = now;
    }
    const t = now - md.hintAt;
    md.hint.style.opacity = t < 5200 ? "1" : "0";
    // (under the model and its labels, kept on the screen; over them if there's no room under)
    const w = (md.hintW ||= md.hint.offsetWidth || 300), h = (md.hintH ||= md.hint.offsetHeight || 30), W = this.canvas.clientWidth || 390;
    const x = clamp(at.cx - w / 2, 8, Math.max(8, W - 8 - w));
    let y0 = at.y0, y1 = at.y1;
    for (const l of md.labels) if (l.at && l.el.style.opacity !== "0") (y0 = Math.min(y0, l.at.y)), (y1 = Math.max(y1, l.at.y + l.h));
    const H = this.canvas.clientHeight || 844;
    const y = scr && y1 + 6 + h > H - scr.bottom && y0 - 6 - h >= scr.top ? y0 - 6 - h : y1 + 6;
    md.hint.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  }

  // ---------------------------------------------------------------- talking about it

  /** What showme's said so far: the labelled part named last lights up (each as its name's said) */
  say(text) {
    for (const md of this.items.values()) {
      if (!md.labels.length) continue;
      // (a part that's just been tapped stays lit while what it does is said, whatever else that names: "Turbine: …
      // carry that spin forward to the fan and compressor")
      if (md.pinned && performance.now() < md.pinned.until) continue;
      const id = lastNamed(text, md.labels.map((l) => ({ id: l.it.spec.id, words: l.words })));
      if (id && id !== md.saidId) {
        md.saidId = id;
        this.highlight(md, id);
      }
      if (!text) md.saidId = null;
    }
  }

  highlight(md, id, ms = HILITE_MS) {
    md.hilite = { id, until: performance.now() + ms };
  }

  /** How much what flows through a model is surging now (0 to 1): for a moment after the real thing's touched */
  surgeOf(md, now) {
    return md.surge ? Math.max(0, 1 - (now - md.surge) / SURGE_MS) : 0;
  }

  /** The newest model shown differently, as asked out loud: "apart" (an X-ray's insides out of the real thing, in
   *  layers), "together", "turn" (round to another side), "spin" (one whole turn), "zoom" (closer) → what was done, or
   *  null when there's no model or nothing to do */
  view(how) {
    const md = [...this.items.values()].filter((m) => m.ready).pop();
    if (!md || !["apart", "together", "turn", "spin", "zoom"].includes(how)) return null;
    const now = performance.now();
    md.touchedAt = now;
    // (an X-ray turned or brought closer comes out of the real thing first: in it, it stays lined up)
    if (how === "apart" || (md.xray && how !== "together")) md.explodeTo = 1;
    if (how === "together") {
      md.explodeTo = 0;
      md.yawTo = null;
    }
    if (how === "turn" || how === "spin") {
      if (md.xray) md.turned = true;
      md.yawTo = (md.yawTo ?? md.yaw) + (how === "spin" ? 360 : 150);
    }
    if (how === "zoom") md.zoom = clamp(md.zoom * 1.35, 0.5, 2.4);
    this.sound?.whoosh?.(0, how === "spin" ? 700 : 420);
    return how;
  }

  /** Whether an X-ray's up (so the app keeps looking for your fingertip on the real thing) */
  xrayUp() {
    for (const md of this.items.values()) if (md.xray && md.ready) return true;
    return false;
  }

  /** Your fingertips on the screen ([[x, y]…]) over the real thing an X-ray's on: the part under one lights up in the
   *  X-ray (the rest dim), and what flows through the thing surges, as a press would send it; held there a moment, that
   *  part's returned, once a touch, to be said → {md, part} or null */
  feel(tips, now) {
    let md = null;
    for (const m of this.items.values()) if (m.xray && m.done && m.explode < 0.05 && m.at) md = m;
    if (!md) return null;
    let id = null;
    for (const [x, y] of tips) if ((id = this.pick(md, x, y, { parts: true }))) break;
    const f = (md.feel ||= { id: null, since: 0, left: 0, said: null });
    if (!id) {
      // (gone for a moment: the same part can be said again when it's touched again)
      if (f.id) f.left = now;
      f.id = null;
      if (f.said && now - f.left > FEEL.againMs) f.said = null;
      return null;
    }
    if (id !== f.id) {
      f.id = id;
      f.since = now;
      md.surge = now;
    }
    this.highlight(md, id, FEEL.litMs);
    if (now - md.surge > SURGE_MS * 0.6) md.surge = now - SURGE_MS * 0.3; // (held: it keeps flowing)
    if (now - f.since < FEEL.holdMs || f.said === id) return null;
    f.said = id;
    md.saidId = id;
    md.pinned = { id, until: now + 3200 };
    this.highlight(md, id, 3200);
    return { md, part: md.parts.get(id).spec };
  }

  /** A model's labelled parts, in order: [{n, text, id, about}] */
  labelsOf(md) {
    return md.labels.map((l) => ({ n: l.it.spec.label.n, text: l.it.spec.label.text, id: l.it.spec.id, about: l.it.spec.about || "" }));
  }

  // ---------------------------------------------------------------- touch

  /** The model under a point on the screen (with a little margin), topmost first */
  at(x, y) {
    let best = null;
    for (const md of this.items.values()) {
      const a = md.at && this.screenOf(md) ? md.at : null;
      if (!a || !md.ready || !md.parts.size) continue;
      if (x >= a.x0 - 6 && x <= a.x1 + 6 && y >= a.y0 - 6 && y <= a.y1 + 6) best = md;
      // (or one of its labels)
      for (const l of md.labels) if (this.onLabel(l, x, y)) return md;
    }
    return best;
  }

  down(e) {
    if (e.target !== this.pad && e.target !== this.canvas) return;
    const r = this.root.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const g = this.gesture;
    if (g && g.pointers.size === 1 && !g.pointers.has(e.pointerId)) {
      // a second finger: pinching
      e.stopPropagation();
      e.preventDefault();
      g.pointers.set(e.pointerId, { x, y });
      const [a, b] = [...g.pointers.values()];
      g.dist0 = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      g.zoom0 = g.md.zoom;
      g.moved = true;
      return;
    }
    const md = this.at(x, y);
    if (!md) return;
    e.stopPropagation();
    e.preventDefault();
    // (what's under the finger as it touches: what they saw there; the model may have moved by the time they let go.
    // Timed by when the finger touched, not when the page got to it: a slow frame doesn't make a tap a long press)
    this.gesture = { md, pointers: new Map([[e.pointerId, { x, y }]]), x0: x, y0: y, t0: e.timeStamp || performance.now(), yaw0: md.yaw, pitch0: md.pitch, moved: false, pick: this.pick(md, x, y) };
  }

  move(e) {
    const g = this.gesture;
    if (!g || !g.pointers.has(e.pointerId)) return;
    const r = this.root.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    g.pointers.set(e.pointerId, { x, y });
    const md = g.md;
    // (an X-ray stays lined up on the real thing; pulled out, it can be turned)
    if (md.xray && !md.explodeTo) {
      if (!g.moved && Math.hypot(x - g.x0, y - g.y0) > TAP.px) g.moved = true;
      return;
    }
    if (md.xray && g.moved) md.turned = true;
    if (g.pointers.size >= 2) {
      const [a, b] = [...g.pointers.values()];
      md.zoom = clamp(g.zoom0 * (Math.hypot(a.x - b.x, a.y - b.y) / g.dist0), 0.5, 2.4);
      md.touchedAt = performance.now();
      return;
    }
    const dx = x - g.x0, dy = y - g.y0;
    if (!g.moved && Math.hypot(dx, dy) > TAP.px) g.moved = true;
    if (!g.moved) return;
    md.yaw = g.yaw0 - dx * 0.5;
    md.pitch = clamp(g.pitch0 + dy * 0.4, -60, 75);
    md.touchedAt = performance.now();
  }

  up(e, cancelled = false) {
    const g = this.gesture;
    if (!g || !g.pointers.has(e.pointerId)) return;
    g.pointers.delete(e.pointerId);
    if (g.pointers.size) return;
    this.gesture = null;
    const now = performance.now();
    if (cancelled || g.moved || (e.timeStamp || now) - g.t0 > TAP.ms) return;
    const md = g.md;
    // a double tap: pulled apart, or put back together
    const last = this.lastTap;
    if (last && last.md === md && now - last.at < TAP.doubleMs && Math.hypot(g.x0 - last.x, g.y0 - last.y) < 40) {
      clearTimeout(last.timer);
      this.lastTap = null;
      md.explodeTo = md.explodeTo ? 0 : 1;
      md.touchedAt = now;
      this.sound?.whoosh?.(0, 380);
      return;
    }
    const tap = { md, at: now, x: g.x0, y: g.y0, id: g.pick };
    tap.timer = setTimeout(() => {
      if (this.lastTap === tap) this.lastTap = null;
      const id = tap.id;
      if (id && md.parts.has(id) && this.items.has(md.mark)) {
        this.highlight(md, id, 3200);
        md.saidId = id;
        md.pinned = { id, until: performance.now() + 3200 };
        this.onTapPart(md, md.parts.get(id).spec);
      }
    }, TAP.doubleMs);
    this.lastTap = tap;
  }

  /** The part at a point on the screen: a label's, or the first thing the camera meets there */
  pick(md, x, y, { parts = false } = {}) {
    // (a label where it is now first, then where it was a frame ago; a fingertip on the real thing: only its parts)
    if (!parts) {
      for (const l of md.labels) {
        const s = l.at;
        if (s && x >= s.x - 4 && x <= s.x + l.w + 4 && y >= s.y - 4 && y <= s.y + l.h + 4) return l.it.spec.id;
      }
      for (const l of md.labels) if (this.onLabel(l, x, y)) return l.it.spec.id;
    }
    const at = md.at;
    if (!at) return null;
    const ndc = new T.Vector2(((x - at.x0) / at.S) * 2 - 1, 1 - ((y - at.y0) / at.S) * 2);
    this.ray.far = Infinity;
    this.ray.setFromCamera(ndc, md.camera);
    let hits = this.ray.intersectObject(md.root, true).filter((h) => !h.object.userData.skip && h.object.userData.part && h.object.material?.opacity > 0.15);
    // (an X-ray: what's inside, shown, not the casing round it all)
    if (md.xray) hits = hits.filter((h) => {
      const it = md.parts.get(h.object.userData.part);
      return it?.revealed && !it.spec.casing;
    });
    // (a glass casing in front: what's behind it is what they meant)
    const solid = hits.find((h) => h.object.material.opacity > 0.6) || hits[0];
    if (!solid) return null;
    // (the labelled part it belongs to, if it's inside one: the fan's blade → the fan)
    let id = solid.object.userData.part;
    let it = md.parts.get(id);
    while (it && !it.spec.label && it.spec.parent) {
      const up = md.parts.get(it.spec.parent);
      if (!up) break;
      if (up.spec.label) return up.spec.id;
      it = up;
    }
    return id;
  }

  /** For a recorded clip: each model's labels as they're shown ([{text, num, x, y, w, h, alpha}]) */
  clipLabels() {
    const out = [];
    for (const md of this.items.values()) {
      for (const l of md.labels) {
        if (!l.at || l.el.style.opacity === "0") continue;
        out.push({ text: l.it.spec.label.text, num: l.it.spec.label.n, x: l.at.x, y: l.at.y, w: l.w, h: l.h, alpha: Number(l.el.style.opacity) || 1, line: [l.at.ax, l.at.ay, l.px, l.py] });
      }
    }
    return out;
  }
}
