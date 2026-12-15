import { defineConfig } from "@playwright/test";
import fullApp from "./playwright.full-app.config";

export default defineConfig({
  ...fullApp,
  testMatch: ["**/kddb.e2e.ts", "**/kddb-players.e2e.ts"],
  outputDir: "test-results/kddb-fishpi",
  timeout: 120000,
  use: {
    ...fullApp.use,
    channel: process.platform === "win32" ? "msedge" : undefined,
    baseURL: "http://127.0.0.1:4235",
  },
  webServer: [
    {
      command: "node scripts/full-app-local-experience.mjs",
      env: {
        HB_FISHPI: "1",
        HB_FISHPI_TEST: "1",
        HB_KDDB_REQUIRED: "1",
        HB_FULL_APP_LOCAL_PORT: "4235",
        HB_FULL_APP_LOCAL_CONTROL_PORT: "4236",
        HB_FULL_APP_LOCAL_INTERNAL_PORT: "4237",
        HB_FULL_APP_CAP_PORT: "4238",
        HB_FISHPI_GAME_URL: "http://127.0.0.1:8798/v3/",
      },
      url: "http://127.0.0.1:4236/ready",
      reuseExistingServer: false,
      timeout: 120000,
    },
    {
      command: "node ../kddb-fishpi/scripts/fishpi-server.mjs",
      env: {
        KDDB_PORT: "8798",
        KDDB_HB_ORIGIN: "http://127.0.0.1:4235",
        KDDB_PAGE_ORIGIN: "http://127.0.0.1:8798",
        KDDB_EPHEMERAL: "1",
      },
      url: "http://127.0.0.1:8798/v3/",
      reuseExistingServer: false,
      timeout: 60000,
    },
  ],
});
