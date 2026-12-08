import { existsSync } from "node:fs";
import { chromium, defineConfig } from "@playwright/test";

function resolveBrowserPath() {
  if (process.env.SKYLENS_BROWSER) return process.env.SKYLENS_BROWSER;
  if (process.env.CI) return undefined;
  try {
    if (existsSync(chromium.executablePath())) return undefined;
  } catch {
    // Fall through to system browser discovery.
  }
  if (process.platform === "win32") {
    for (const edge of [
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    ]) {
      if (existsSync(edge)) return edge;
    }
  }
  return undefined;
}

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/pages.spec.js",
  fullyParallel: true,
  workers: 2,
  timeout: 25_000,
  use: {
    baseURL: "http://127.0.0.1:4191",
    viewport: { width: 1440, height: 900 },
    launchOptions: { executablePath: resolveBrowserPath() },
    trace: "retain-on-failure",
  },
});
