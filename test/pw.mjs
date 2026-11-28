// Playwright, from the project (npm i -D playwright) or from a directory on NODE_PATH (a global install).
import { createRequire } from "node:module";

export async function loadPlaywright() {
  try {
    return await import("playwright");
  } catch {
    /* not in the project */
  }
  const require = createRequire(import.meta.url);
  for (const base of (process.env.NODE_PATH || "").split(":").filter(Boolean)) {
    try {
      return require(require.resolve("playwright", { paths: [base] }));
    } catch {
      /* not there */
    }
  }
  throw new Error("Playwright isn't installed: npm i -D playwright && npx playwright install chromium");
}
