// Copies MediaPipe's vision tasks (code and WebAssembly) from node_modules into public/vendor/mediapipe/, so the app
// serves its own copy (vision.js falls back to jsDelivr at the same version without it). Runs after `npm install`.
//   node scripts/vendor.mjs            the code and the WebAssembly (~15 MB)
//   node scripts/vendor.mjs --models   also the models (~14 MB), to serve those yourself instead of from Google
import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const from = `${root}node_modules/@mediapipe/tasks-vision/`;
const to = `${root}public/vendor/mediapipe/`;

if (!existsSync(from)) {
  console.log("vendor: @mediapipe/tasks-vision isn't installed; the app will load it from jsDelivr");
  process.exit(0);
}
await mkdir(`${to}wasm`, { recursive: true });
const files = ["vision_bundle.mjs", "wasm/vision_wasm_internal.js", "wasm/vision_wasm_internal.wasm"];
for (const f of files) {
  const [a, b] = [from + f, to + f];
  const same = existsSync(b) && (await stat(a)).size === (await stat(b)).size && (await stat(a)).mtimeMs <= (await stat(b)).mtimeMs;
  if (!same) await copyFile(a, b);
}
await copyFile(`${root}node_modules/@mediapipe/tasks-vision/README.md`, `${to}README.md`).catch(() => {});
await writeFile(`${to}LICENSE.txt`, "MediaPipe (github.com/google-ai-edge/mediapipe), Copyright Google LLC, Apache License 2.0.\nCopied from the npm package @mediapipe/tasks-vision by scripts/vendor.mjs.\n");
if (process.argv.includes("--models")) {
  const { MODELS } = await import("../public/vision.js");
  await mkdir(`${to}models`, { recursive: true });
  for (const url of Object.values(MODELS)) {
    const out = `${to}models/${url.split("/").pop()}`;
    if (existsSync(out)) continue;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    await writeFile(out, new Uint8Array(await res.arrayBuffer()));
    console.log(`vendor: ${out}`);
  }
}
console.log(`vendor: MediaPipe ${JSON.parse(await (await import("node:fs/promises")).readFile(`${from}package.json`, "utf8")).version} → public/vendor/mediapipe/`);
