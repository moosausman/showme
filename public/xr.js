// AR mode (Android Chrome): true 3D anchoring with WebXR. The phone's AR tracking knows where the camera is at every
// frame, so a point the model pointed at in a frame it saw a second ago becomes a ray in the world from where the
// camera was then; a hit test finds the real surface along it, and an anchor pins the mark there. Walk around and it
// stays on the thing (no re-pointing after big moves, as the 2D tracker needs).
//
//   immersive-ar with hit-test, plus (where available) anchors, dom-overlay (the app's own UI and SVG marks drawn over
//   the AR view) and camera-access (the camera image, to send frames to the model).
//
// Without camera-access there's nothing to send the model, so AR mode needs it. iPhone Safari has no WebXR AR: AR mode
// is offered only where navigator.xr says immersive-ar is supported.
import { along, projectPoint, rayThrough } from "./lib/xrmath.js";

const HISTORY = 300; // frames (~10 s at 30 fps)
const HIT_WAIT_MS = 1200; // no surface found by then: pin at a guessed depth
const GUESS_DEPTH = 0.6; // metres

export async function arSupported() {
  try {
    return !!navigator.xr && (await navigator.xr.isSessionSupported("immersive-ar"));
  } catch {
    return false;
  }
}

const VERT = `attribute vec2 p; varying vec2 uv; void main() { uv = (p + 1.0) * 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;
const FRAG = `precision mediump float; uniform sampler2D t; varying vec2 uv; void main() { gl_FragColor = texture2D(t, uv); }`;

export class ARView extends EventTarget {
  /** root: the element shown over the AR view (dom-overlay); onFrame(rec): every frame, with its pose record */
  constructor({ root, onFrame }) {
    super();
    this.root = root;
    this.onFrame = onFrame;
    this.history = [];
    this.tick = 0;
    this.pins = new Map();
    this.nextPin = 1;
    this.camera = document.createElement("canvas"); // the latest camera image grabbed
    this.wantCamera = 0; // grab the camera image on the next frame, at this long side
  }

  /** Start the AR session. Call from a tap. */
  async start() {
    const session = await navigator.xr.requestSession("immersive-ar", {
      requiredFeatures: ["hit-test"],
      optionalFeatures: ["anchors", "dom-overlay", "camera-access", "local-floor"],
      domOverlay: { root: this.root },
    });
    this.session = session;
    const enabled = session.enabledFeatures ?? [];
    this.features = { anchors: enabled.includes("anchors"), camera: enabled.includes("camera-access"), overlay: !!session.domOverlayState };
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", { xrCompatible: true, alpha: true }) || canvas.getContext("webgl", { xrCompatible: true, alpha: true });
    if (!gl) throw Object.assign(new Error("No WebGL for AR."), { code: "ar_failed" });
    await gl.makeXRCompatible?.();
    this.gl = gl;
    session.updateRenderState({ baseLayer: new XRWebGLLayer(session, gl) });
    this.ref = await session.requestReferenceSpace("local");
    this.binding = this.features.camera && typeof XRWebGLBinding !== "undefined" ? new XRWebGLBinding(session, gl) : null;
    if (!this.binding) {
      await session.end().catch(() => {});
      throw Object.assign(new Error("This phone's browser doesn't share the camera with AR (camera-access)."), { code: "ar_no_camera" });
    }
    this._setupBlit();
    session.addEventListener("end", () => {
      this.session = null;
      this.dispatchEvent(new CustomEvent("end"));
    });
    session.requestAnimationFrame(this._loop);
    return this.features;
  }

  end() {
    this.session?.end().catch(() => {});
  }

  _setupBlit() {
    const gl = this.gl;
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    this.prog = prog;
    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.fbo = gl.createFramebuffer();
    this.fboTex = gl.createTexture();
    this.fboSize = [0, 0];
  }

  /** The camera image (a WebGL texture this frame only), drawn small into an RGBA target and read back into
   *  this.camera, top row first */
  _grab(view, longSide) {
    const gl = this.gl;
    const cam = view.camera;
    const tex = this.binding.getCameraImage(cam);
    if (!tex) return false;
    const k = Math.min(1, longSide / Math.max(cam.width, cam.height));
    const w = Math.round(cam.width * k), h = Math.round(cam.height * k);
    if (this.fboSize[0] !== w || this.fboSize[1] !== h) {
      gl.bindTexture(gl.TEXTURE_2D, this.fboTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.fboTex, 0);
      this.fboSize = [w, h];
      this.pixels = new Uint8Array(w * h * 4);
      this.camera.width = w;
      this.camera.height = h;
      this.camCtx = this.camera.getContext("2d");
      this.image = this.camCtx.createImageData(w, h);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(gl.getUniformLocation(this.prog, "t"), 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    const loc = gl.getAttribLocation(this.prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, this.pixels);
    // (GL's rows go bottom up)
    const row = w * 4;
    for (let y = 0; y < h; y++) this.image.data.set(this.pixels.subarray((h - 1 - y) * row, (h - y) * row), y * row);
    this.camCtx.putImageData(this.image, 0, 0);
    return true;
  }

  _loop = (t, frame) => {
    const session = this.session;
    if (!session) return;
    session.requestAnimationFrame(this._loop);
    const gl = this.gl;
    const layer = session.renderState.baseLayer;
    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const pose = frame.getViewerPose(this.ref);
    if (!pose) {
      this.tracking = false;
      return;
    }
    this.tracking = !pose.emulatedPosition;
    const view = pose.views[0];
    const rec = {
      ar: true,
      tick: ++this.tick,
      time: performance.now(),
      projection: Array.from(view.projectionMatrix),
      cameraToWorld: Array.from(view.transform.matrix),
      view: Array.from(view.transform.inverse.matrix),
    };
    this.history.push(rec);
    if (this.history.length > HISTORY) this.history.shift();
    this.current = rec;
    if (this.wantCamera) {
      const longSide = this.wantCamera;
      this.wantCamera = 0;
      try {
        rec.grabbed = this._grab(view, longSide);
      } catch {
        rec.grabbed = false;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
    }
    this._updatePins(frame);
    this.onFrame?.(rec, frame);
  };

  /** Grab the camera image (into this.camera) on the next frame; that frame's record has `grabbed` set */
  grabNext(longSide = 768) {
    this.wantCamera = Math.max(this.wantCamera, longSide);
  }

  /** Pin the thing at (u, v) of the camera image of frame `rec` (when the model saw it) in the world. Returns a pin id. */
  pin(rec, u, v) {
    const ref = rec?.ar ? rec : this.current;
    if (!ref || !this.session) return null;
    const ray = rayThrough(u, v, ref.projection, ref.cameraToWorld);
    if (!ray) return null;
    const id = this.nextPin++;
    const p = { id, ray, pos: along(ray, GUESS_DEPTH), state: "searching", conf: 0.5, since: performance.now(), anchor: null };
    this.pins.set(id, p);
    try {
      const offsetRay = typeof XRRay !== "undefined"
        ? new XRRay({ x: ray.origin[0], y: ray.origin[1], z: ray.origin[2], w: 1 }, { x: ray.direction[0], y: ray.direction[1], z: ray.direction[2], w: 0 })
        : { origin: ray.origin, direction: ray.direction };
      this.session.requestHitTestSource({ space: this.ref, offsetRay }).then((src) => {
        if (this.pins.get(id) === p && p.state === "searching") p.source = src;
        else src.cancel?.();
      }, () => (p.state = "guessed"));
    } catch {
      p.state = "guessed";
    }
    return id;
  }

  _updatePins(frame) {
    const now = performance.now();
    for (const p of this.pins.values()) {
      if (p.state === "searching" && p.source) {
        const hit = frame.getHitTestResults(p.source)[0];
        if (hit) {
          const hp = hit.getPose(this.ref)?.transform.position;
          if (hp) {
            p.pos = [hp.x, hp.y, hp.z];
            p.state = "hit";
            p.conf = 0.9;
            if (this.features.anchors && hit.createAnchor) {
              hit.createAnchor().then((a) => {
                if (this.pins.get(p.id) === p) {
                  p.anchor = a;
                  p.state = "anchored";
                  p.conf = 1;
                } else a.delete?.();
              }, () => {});
            }
          }
          p.source.cancel?.();
          p.source = null;
        }
      }
      if (p.state === "searching" && now - p.since > HIT_WAIT_MS) {
        // no surface found along it (none detected yet): keep the guessed depth
        p.source?.cancel?.();
        p.source = null;
        p.state = "guessed";
        p.conf = 0.6;
      }
      if (p.anchor) {
        const ap = frame.getPose(p.anchor.anchorSpace, this.ref);
        if (ap) {
          const q = ap.transform.position;
          p.pos = [q.x, q.y, q.z];
          p.conf = 1;
        } else p.conf = 0.3; // the phone lost track of where it is
      }
    }
  }

  /** Where a pin is on a screen W × H now: { x, y, conf, inFront } */
  project(id, W, H) {
    const p = this.pins.get(id);
    if (!p || !this.current) return null;
    const s = projectPoint(p.pos, this.current.projection, this.current.view, W, H);
    return { ...s, conf: this.tracking === false ? Math.min(p.conf, 0.3) : p.conf, state: p.state };
  }

  drop(id) {
    const p = this.pins.get(id);
    if (!p) return;
    p.source?.cancel?.();
    p.anchor?.delete?.();
    this.pins.delete(id);
  }
}
