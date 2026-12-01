// Bundles the parts of three.js that public/model3d.js uses (scripts/three-entry.js) into one minified module,
// public/vendor/three.min.js, so the phone loads a few hundred kilobytes once (and only when a 3D model's asked for)
// instead of three.js's 2 MB. Run after updating three:   npm run three
import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const { version } = JSON.parse(await readFile(`${root}node_modules/three/package.json`, "utf8"));
await build({
  entryPoints: [`${root}scripts/three-entry.js`],
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2020",
  legalComments: "none",
  banner: { js: `/* three.js r${version.split(".")[1]} (${version}), MIT License, Copyright 2010-2026 three.js authors: the parts showme uses (scripts/three-entry.js) */` },
  outfile: `${root}public/vendor/three.min.js`,
  logLevel: "warning",
});
const license = await readFile(`${root}node_modules/three/LICENSE`, "utf8");
await writeFile(`${root}public/vendor/three.LICENSE`, `${license.trim()}\n\nBundled from the npm package three@${version} by scripts/three-bundle.mjs (only the parts in scripts/three-entry.js).\n`);
console.log(`three ${version} → public/vendor/three.min.js`);
