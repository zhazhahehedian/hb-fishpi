import { defineConfig } from "@playwright/test";
import fullApp from "./playwright.full-app.config";

export default defineConfig({
  ...fullApp,
  testMatch: "**/*.fishpi.ts",
  outputDir: "test-results/fishpi",
  use: {
    ...fullApp.use,
    channel: process.platform === "win32" ? "msedge" : undefined,
    baseURL: "http://127.0.0.1:4225",
  },
  webServer: {
    command: "node scripts/full-app-local-experience.mjs",
    env: { HB_FISHPI: "1", HB_FISHPI_TEST: "1" },
    url: "http://127.0.0.1:4226/ready",
    reuseExistingServer: false,
    timeout: 120000,
  },
});
