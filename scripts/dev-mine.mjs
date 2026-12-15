// Local-only preview. Keep the existing 4195 and 4215 instances running.
import { execFileSync, spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const game = resolve(root, "../kddb-fishpi");
// Keep the browser and both services on matching loopback ports over SSH.
const offset = Number(process.env.HB_MINE_PORT_OFFSET ?? 0);
if (!Number.isInteger(offset) || offset < 0 || offset > 65535 - 8795)
  throw new Error("Invalid HB_MINE_PORT_OFFSET");
const hbOrigin = `http://127.0.0.1:${4255 + offset}`;
const gameOrigin = `http://127.0.0.1:${8795 + offset}`;
execFileSync(
  process.execPath,
  [
    "node_modules/vite/bin/vite.js",
    "build",
    "--config",
    "vite.v3.config.ts",
    "--mode",
    "site",
  ],
  { cwd: resolve(game, "page/frontend"), stdio: "inherit" },
);
const start = (cwd, entry, env) =>
  spawn(process.execPath, [entry], {
    cwd,
    env: { ...process.env, ...env },
    stdio: "inherit",
  });
const children = [
  start(game, "scripts/fishpi-server.mjs", {
    KDDB_PORT: String(8795 + offset),
    KDDB_PAGE_ORIGIN: gameOrigin,
    KDDB_HB_ORIGIN: hbOrigin,
    KDDB_EPHEMERAL: "0",
  }),
  start(root, "scripts/full-app-server.mjs", {
    HB_FULL_APP_LOCAL_EXPERIENCE: "1",
    HB_FISHPI: "1",
    HB_FISHPI_TEST: "0",
    HB_KDDB_REQUIRED: "1",
    HB_KDDB_ROOT: game,
    HB_FULL_APP_LOCAL_PORT: String(4255 + offset),
    HB_FULL_APP_LOCAL_CONTROL_PORT: String(4256 + offset),
    HB_FULL_APP_LOCAL_INTERNAL_PORT: String(4257 + offset),
    HB_FULL_APP_CAP_PORT: String(4258 + offset),
    HB_FISHPI_GAME_URL: `${gameOrigin}/v3/`,
  }),
];
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) {
    if (child.exitCode === null && !child.signalCode) child.kill();
  }
}
for (const child of children) child.once("exit", (code) => stop(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => stop(0));
console.info(`Local accounts: ${hbOrigin}/__local/full-app`);
