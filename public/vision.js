// MediaPipe's vision tasks (Google, Apache 2.0), loaded only when they're wanted: the hand landmarker (hands.js) and
// the interactive segmenter (outline.js). Its code and WebAssembly come from this app's own copy, made by `npm install`
// (scripts/vendor.mjs: public/vendor/mediapipe/), or else from jsDelivr at the same version; the models from Google's
// own storage. About 15 MB of WebAssembly and 8 MB per model, fetched once and then cached by the browser.
export const MEDIAPIPE_VERSION = "1.2.3";
const LOCAL = new URL("vendor/mediapipe/", import.meta.url).href;
const CDN = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/`;
export const MODELS = {
  hands: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
  outline: "https://storage.googleapis.com/mediapipe-models/interactive_segmenter/magic_touch/float32/1/magic_touch.tflite",
};

let loading = null;

/** { vision: the module, fileset: its WebAssembly, from: "local" | "cdn" } (once; later calls share it) */
export function loadVision() {
  loading ||= (async () => {
    for (const [from, base] of [["local", LOCAL], ["cdn", CDN]]) {
      try {
        const vision = await import(/* @vite-ignore */ `${base}vision_bundle.mjs`);
        const fileset = await vision.FilesetResolver.forVisionTasks(`${base}wasm`);
        return { vision, fileset, from };
      } catch (err) {
        if (from === "cdn") throw err;
      }
    }
  })();
  loading.catch(() => (loading = null));
  return loading;
}

/** A model's address: this app's own copy if it has one (public/vendor/mediapipe/models/), else Google's */
export async function modelUrl(name) {
  const own = `${LOCAL}models/${MODELS[name].split("/").pop()}`;
  try {
    const r = await fetch(own, { method: "HEAD" });
    if (r.ok) return own;
  } catch {
    /* not here */
  }
  return MODELS[name];
}

/** Whether to fetch all that now: not on a connection that's asked to save data, or a slow one, or a browser being
 *  driven by a test (unless the test asks for it) */
export function visionWanted(param) {
  if (param === "off") return false;
  if (param === "real" || param === "on") return true;
  if (typeof navigator === "undefined") return false;
  if (navigator.webdriver) return false;
  const c = navigator.connection;
  if (c?.saveData || /(^|-)2g$/.test(c?.effectiveType || "")) return false;
  return true;
}
