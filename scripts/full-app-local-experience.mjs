import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { localExperienceDefaults } from "./full-app-local-tools.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const offset =
  process.env.HB_FISHPI === "1"
    ? process.env.HB_FISHPI_TEST === "1"
      ? 30
      : 20
    : 0;
const child = spawn(
  process.execPath,
  [join(root, "scripts/full-app-server.mjs")],
  {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      HB_FULL_APP_LOCAL_EXPERIENCE: "1",
      HB_FULL_APP_LOCAL_PORT:
        process.env.HB_FULL_APP_LOCAL_PORT ??
        String(localExperienceDefaults.publicPort + offset),
      HB_FULL_APP_LOCAL_CONTROL_PORT:
        process.env.HB_FULL_APP_LOCAL_CONTROL_PORT ??
        String(localExperienceDefaults.controlPort + offset),
      HB_FULL_APP_LOCAL_INTERNAL_PORT:
        process.env.HB_FULL_APP_LOCAL_INTERNAL_PORT ??
        String(localExperienceDefaults.internalPort + offset),
    },
  },
);

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exitCode = code ?? 1;
});
