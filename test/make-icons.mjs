// Renders public/icons/icon.svg to the PNGs the manifest and iOS want. Needs Playwright (npx playwright install
// chromium, if it isn't already there).
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { loadPlaywright } from "./pw.mjs";
const { chromium } = await loadPlaywright();

const dir = fileURLToPath(new URL("../public/icons/", import.meta.url));
const svg = await readFile(`${dir}icon.svg`, "utf8");
const browser = await chromium.launch();
const page = await browser.newPage();
const sizes = [
  ["icon-192.png", 192, 0],
  ["icon-512.png", 512, 0],
  ["apple-touch-icon.png", 180, 0],
  ["icon-maskable-512.png", 512, 0.12],
];
for (const [name, size, pad] of sizes) {
  await page.setViewportSize({ width: size, height: size });
  const inner = Math.round(size * (1 - pad * 2));
  // a maskable icon keeps its drawing inside the safe circle and fills the square behind it
  const body = pad
    ? `<div style="width:${size}px;height:${size}px;background:#0b0d10;display:grid;place-items:center"><div style="width:${inner}px;height:${inner}px">${svg.replace("<svg ", `<svg width="${inner}" height="${inner}" `).replace(/rx="112"/, 'rx="0"')}</div></div>`
    : svg.replace("<svg ", `<svg width="${size}" height="${size}" `).replace(/rx="112"/, name.startsWith("apple") ? 'rx="0"' : 'rx="112"');
  await page.setContent(`<html><body style="margin:0;background:transparent">${body}</body></html>`);
  await page.screenshot({ path: `${dir}${name}`, omitBackground: !pad && !name.startsWith("apple"), clip: { x: 0, y: 0, width: size, height: size } });
  console.log("wrote", name);
}
await browser.close();
