import { defineConfig } from "@playwright/test";

// UI tests run the screens in the installed Edge against the simulated API (src/api.ts),
// so they need no engine, network or test files. The engine has its own Rust tests, and
// scripts/e2e-browser.mjs runs the real app end to end.
export default defineConfig({
  testDir: "e2e",
  timeout: 30_000,
  fullyParallel: true,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:1420",
    channel: "msedge", // the Edge already on Windows; no browser download
    viewport: { width: 1120, height: 680 },
  },
  webServer: {
    command: "npm run dev",
    url: "http://localhost:1420",
    reuseExistingServer: true,
  },
});
