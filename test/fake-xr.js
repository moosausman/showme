// A stand-in WebXR AR device for the end-to-end test (injected before the page loads): a camera that wanders, a wall
// 1.3 m in front of it with a red button on it, hit tests that find the wall, anchors, and a camera image (a real
// WebGL texture, as camera-access gives) showing the wall and the button from where the camera is. The test compares
// where showme draws its mark with where the button really is on the screen.
(() => {
  const WALL_Z = -1.3;
  const TARGET = [0.0, -0.1, WALL_Z];
  const SPOTS = [[-0.35, 0.25], [0.3, 0.3], [-0.25, -0.35], [0.4, -0.2], [0, 0.45], [-0.5, 0]];
  let math = null;
  const load = () => (math ||= import("/lib/xrmath.js"));
  const poseAt = (ms) => {
    const s = ms / 1000;
    return { pos: [0.12 * Math.sin(s / 1.3), 0.05 * Math.sin(s / 1.7), 0.15 * Math.sin(s / 2.1)], yaw: 0.12 * Math.sin(s / 2.3), pitch: 0.08 * Math.sin(s / 1.9) };
  };
  const fake = { session: null, last: null, hits: 0, anchors: 0 };
  window.__fakeXR = fake;

  class FakeFrame {
    constructor(session, t) {
      this.session = session;
      this.t = t;
    }
    getViewerPose() {
      return { emulatedPosition: false, views: [this.session.view] };
    }
    getHitTestResults(src) {
      const r = src.ray;
      const o = [r.origin.x, r.origin.y, r.origin.z], d = [r.direction.x, r.direction.y, r.direction.z];
      if (!(d[2] < -1e-6)) return [];
      const k = (WALL_Z - o[2]) / d[2];
      const p = { x: o[0] + d[0] * k, y: o[1] + d[1] * k, z: WALL_Z };
      fake.hits++;
      return [{
        getPose: () => ({ transform: { position: p } }),
        createAnchor: async () => {
          fake.anchors++;
          return { anchorSpace: { fixed: p }, delete() {} };
        },
      }];
    }
    getPose(space) {
      return space?.fixed ? { transform: { position: space.fixed } } : null;
    }
  }

  class FakeSession extends EventTarget {
    constructor(m) {
      super();
      this.m = m;
      this.enabledFeatures = ["hit-test", "anchors", "dom-overlay", "camera-access", "local"];
      this.domOverlayState = { type: "screen" };
      this.renderState = { baseLayer: null };
      this.t0 = performance.now();
      this.W = innerWidth;
      this.H = innerHeight;
      this.camW = 360;
      this.camH = Math.round((360 * this.H) / this.W);
      this.cam = document.createElement("canvas");
      this.cam.width = this.camW;
      this.cam.height = this.camH;
      // (shown behind the page, as the phone shows the camera behind a DOM overlay)
      this.cam.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;z-index:-1";
      document.body.prepend(this.cam);
      this.proj = m.perspective(1.05, this.W / this.H);
      this.step(performance.now());
    }
    step(now) {
      const { pos, yaw, pitch } = poseAt(now - this.t0);
      const c2w = this.m.poseMatrix(pos, yaw, pitch);
      const view = this.m.invert(c2w);
      this.view = {
        projectionMatrix: new Float32Array(this.proj),
        transform: { matrix: new Float32Array(c2w), inverse: { matrix: new Float32Array(view) } },
        camera: { width: this.camW, height: this.camH },
      };
      fake.last = { proj: this.proj, view };
      this.draw(view);
    }
    draw(view) {
      // the wall, a few coloured spots on it, and the red button
      const ctx = this.cam.getContext("2d");
      const g = ctx.createLinearGradient(0, 0, this.camW, this.camH);
      g.addColorStop(0, "#8d8478");
      g.addColorStop(1, "#5f5a52");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, this.camW, this.camH);
      const at = (p) => this.m.projectPoint(p, this.proj, view, this.camW, this.camH);
      ctx.fillStyle = "#2f3a4a";
      for (const [x, y] of SPOTS) {
        const s = at([x, y, WALL_Z]);
        ctx.fillRect(s.x - 14, s.y - 10, 28, 20);
      }
      const t = at(TARGET);
      ctx.fillStyle = "#222";
      ctx.beginPath();
      ctx.arc(t.x, t.y, 15, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#e02020";
      ctx.beginPath();
      ctx.arc(t.x, t.y, 10, 0, Math.PI * 2);
      ctx.fill();
    }
    updateRenderState(s) {
      Object.assign(this.renderState, s);
    }
    async requestReferenceSpace() {
      return { kind: "local" };
    }
    requestAnimationFrame(cb) {
      return window.requestAnimationFrame((t) => {
        if (this.ended) return;
        this.step(performance.now());
        cb(t, new FakeFrame(this, t));
      });
    }
    async requestHitTestSource({ offsetRay }) {
      return { ray: offsetRay, cancel() {} };
    }
    async end() {
      if (this.ended) return;
      this.ended = true;
      this.cam.remove();
      this.dispatchEvent(new Event("end"));
    }
  }

  const xr = {
    isSessionSupported: async (mode) => mode === "immersive-ar",
    requestSession: async (mode) => {
      if (mode !== "immersive-ar") throw new Error("not supported");
      const m = await load();
      fake.session = new FakeSession(m);
      return fake.session;
    },
  };
  Object.defineProperty(navigator, "xr", { value: xr, configurable: true });
  for (const C of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) if (C) C.prototype.makeXRCompatible = async () => {};
  window.XRWebGLLayer = class {
    constructor() {
      this.framebuffer = null;
    }
  };
  window.XRWebGLBinding = class {
    constructor(session, gl) {
      this.session = session;
      this.gl = gl;
      this.tex = gl.createTexture();
    }
    // the camera image, as a texture the right way up for GL (its first row at the bottom), like the real one
    getCameraImage() {
      const gl = this.gl;
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.session.cam);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return this.tex;
    }
  };
  if (!window.XRRay) window.XRRay = class { constructor(o, d) { this.origin = o; this.direction = d; } };

  /** Where the button really is on the screen now */
  fake.truthScreen = () => {
    if (!fake.last || !math) return null;
    return import("/lib/xrmath.js").then((m) => m.projectPoint(TARGET, fake.last.proj, fake.last.view, innerWidth, innerHeight));
  };
  /** The test's eyes: the red button's centre in a frame sent to the model */
  window.__showmeMockVision = (canvas) => {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const { width: w, height: h } = canvas;
    const d = ctx.getImageData(0, 0, w, h).data;
    let sx = 0, sy = 0, n = 0;
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      if (d[i] > 170 && d[i + 1] < 80 && d[i + 2] < 80) {
        sx += x;
        sy += y;
        n++;
      }
    }
    if (!n) return {};
    return { target: { point: [Math.round((sy / n / h) * 1000), Math.round((sx / n / w) * 1000)] } };
  };
})();
