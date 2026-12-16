// Single-host acceptance service. The Worker runtime stays on loopback.
// Only the filtered HTTP adapter below is reachable from the Caddy bridge.
import { cp, readFile, realpath } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readD1Migrations } from "@cloudflare/vitest-plugin";
import { applyLocalMigrations } from "../../scripts/full-app-migrations.mjs";
import {
  buildMineJudge,
  FISHPI_MINE_JUDGE_ID,
  fishpiGameRoom,
  fishpiGameWorker,
  groupGameRules,
  installMineJudge,
} from "./mine-judge.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const output =
  process.env.HB_FPC_BUILD_DIR || join(root, ".wrangler", "fpc-build");
const gameRoot = process.env.KDDB_ROOT || join(root, "../kddb-fishpi");
const fromWrangler = createRequire(
  await realpath(join(root, "node_modules/wrangler/package.json")),
);
const dependency = (name) =>
  import(pathToFileURL(fromWrangler.resolve(name)).href);
if (process.argv[2] === "--build") {
  const { build } = await dependency("esbuild");
  const mineRules = {
    name: "fishpi-mine-rules",
    setup(builder) {
      builder.onLoad(
        { filter: /[\\/]game[\\/]shared[\\/]rules\.mjs$/ },
        async ({ path }) => ({
          contents: groupGameRules(await readFile(path, "utf8")),
          loader: "js",
        }),
      );
      builder.onLoad(
        { filter: /[\\/]game[\\/]worker[\\/]room\.mjs$/ },
        async ({ path }) => ({
          contents: fishpiGameRoom(await readFile(path, "utf8")),
          loader: "js",
        }),
      );
      builder.onLoad(
        { filter: /[\\/]game[\\/]worker[\\/]index\.mjs$/ },
        async ({ path }) => ({
          contents: fishpiGameWorker(await readFile(path, "utf8")),
          loader: "js",
        }),
      );
    },
  };
  for (const [name, entry] of [
    ["web", "apps/web/src/worker.ts"],
    ["api", "apps/api/src/index.ts"],
    ["game", join(gameRoot, "game/worker/index.mjs")],
  ]) {
    await build({
      entryPoints: [name === "game" ? entry : join(root, entry)],
      bundle: true,
      plugins: name === "game" ? [mineRules] : [],
      format: "esm",
      platform: "neutral",
      target: "es2022",
      conditions: ["workerd", "worker", "browser"],
      external: ["cloudflare:workers", "cloudflare:sockets"],
      outfile: join(output, `${name}.mjs`),
    });
  }
  const bundledGame = await readFile(join(output, "game.mjs"), "utf8");
  if (
    !bundledGame.includes('"group2"') ||
    !bundledGame.includes("stochasticRound")
  )
    throw new Error("FISHPI_GROUP_RULES_NOT_BUNDLED");
  await cp(join(gameRoot, "page/frontend/dist-v3"), join(output, "mine/v3"), {
    recursive: true,
  });
  await cp(join(gameRoot, "judge.js"), join(output, "judge.js"));
  process.exit(0);
}

const origin = "https://hb.sn0w.icu";
export async function startCheckout({ env, transport = fetch, prepare }) {
  const state = env.STATE_DIRECTORY;
  const credential = async (name) =>
    (await readFile(join(env.CREDENTIALS_DIRECTORY, name), "utf8")).trim();
  const [appId, secret, ...extra] = (await credential("merchant")).split(
    /\r?\n/,
  );
  if (!appId || !secret || extra.length)
    throw new Error("Invalid credential file");
  const admin = env.ADMIN_FISHPI_IDS ?? "";
  const limit = env.FISHPI_CHECKOUT_MAX_FPC ?? "";
  const scope = env.FISHPI_MINE_SCOPE ?? "";
  if (
    !/^[1-9]\d{0,14}$/.test(admin) ||
    !["", "self", "group", "public"].includes(scope) ||
    (limit &&
      (scope !== "group" && scope !== "public"
        ? limit !== "1"
        : !/^[1-9]\d{0,5}$/.test(limit)))
  )
    throw new Error("Invalid FishPi test configuration");
  const mine = scope ? JSON.parse(await credential("mine")) : null;
  const { Miniflare, Response, convertV4MiniflareOptions } =
    await dependency("miniflare");
  const allowed = new Set([
    "POST https://fishpi.cn/openid/verify",
    "GET https://fishpi.cn/openid/user/profile",
    "POST https://credit.yuis.cc/api/v1/merchant/orders",
    ...(mine
      ? ["POST https://credit.yuis.cc/api/v1/merchant/point-issues"]
      : []),
  ]);
  async function upstream(req) {
    if (!allowed.has(`${req.method} ${req.url}`))
      return new Response(null, { status: 403 });
    const headers = {};
    for (const key of ["content-type", "authorization"]) {
      if (req.headers.has(key)) headers[key] = req.headers.get(key);
    }
    const result = await transport(req.url, {
      method: req.method,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(19000),
      body: req.method === "POST" ? await req.arrayBuffer() : undefined,
    });
    console.info("FishPi upstream", new URL(req.url).pathname, result.status);
    return new Response(await result.arrayBuffer(), {
      status: result.status,
      headers: {
        "content-type": result.headers.get("content-type") || "text/plain",
      },
    });
  }
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      rootPath: output,
      host: "127.0.0.1",
      port: 0,
      logRequests: false,
      resourcePersistencePath: join(state, "data"),
      resourceTmpPath: join(state, "runtime"),
      workers: [
        {
          name: "web",
          routes: ["hb.sn0w.icu/*"],
          modules: true,
          scriptPath: join(output, "web.mjs"),
          compatibilityDate: "2026-10-03",
          compatibilityFlags: ["nodejs_compat"],
          serviceBindings: { API: "api" },
          outboundService: () => new Response(null, { status: 403 }),
          assets: {
            directory: join(output, "client"),
            binding: "ASSETS",
            routerConfig: { has_user_worker: true },
            run_worker_first: [
              "/api",
              "/api/*",
              "/fishpi/return",
              "/%F0%9F%A7%A7/*",
              "/🧧/*",
            ],
            assetConfig: { not_found_handling: "single-page-application" },
          },
        },
        {
          name: "api",
          modules: true,
          scriptPath: join(output, "api.mjs"),
          compatibilityDate: "2026-10-03",
          bindings: {
            APP_ORIGIN: origin,
            AUTH_PROVIDER: "fishpi",
            APP_ENV: "production",
            LDC_NETWORK_MODE: "disabled",
            FISHPI_APP_ID: appId,
            FISHPI_APP_SECRET: secret,
            FISHPI_CREDIT_MODE: "checkout",
            ADMIN_FISHPI_IDS: admin,
            FISHPI_CHECKOUT_MAX_FPC: limit,
            ...(mine && {
              FISHPI_MINE_SCOPE: scope,
              FISHPI_CODE_JUDGE_ID: FISHPI_MINE_JUDGE_ID,
              PAGE_IDENTITY_KEYS: JSON.stringify([mine.identity]),
            }),
            ENCRYPTION_KEYS: JSON.stringify({
              v1: await credential("encryption"),
            }),
            ENCRYPTION_KEY_VERSION: "v1",
            PASSWORD_DIGEST_KEY: await credential("digest"),
          },
          d1Databases: { DB: "hb-fpc-checkout" },
          durableObjects: {
            ACTIVITY_DO: { className: "ActivityDO", useSQLite: true },
            MERCHANT_DO: { className: "MerchantDO", useSQLite: true },
          },
          workerLoaders: { LOADER: {} },
          queueProducers: { PAYMENT_QUEUE: "hb-fpc-payments" },
          queueConsumers: {
            "hb-fpc-payments": {
              maxBatchSize: 1,
              maxBatchTimeout: 0,
              maxRetries: 2,
            },
          },
          outboundService: upstream,
        },
        ...(mine
          ? [
              {
                name: "game",
                modules: true,
                scriptPath: join(output, "game.mjs"),
                compatibilityDate: "2026-10-01",
                bindings: {
                  HB_ORIGIN: origin,
                  PAGE_ORIGIN: origin,
                  JUDGE_ID: FISHPI_MINE_JUDGE_ID,
                  MIN_JUDGE_VERSION: "1",
                  CLAIM_KID: "k1",
                  CLAIM_KEY: JSON.stringify(mine.claim),
                  TICKET_KEY: mine.ticket,
                  ...(env.FISHPI_ART === "1" && { FISHPI_ART: "1" }),
                  ...(scope === "self" && { FISHPI_SELF_OID: admin }),
                  ...(scope === "public" && { FISHPI_ALLOW_SELF: "1" }),
                },
                outboundService: async (req) => {
                  const url = new URL(req.url);
                  if (
                    req.method !== "GET" ||
                    url.origin !== origin ||
                    !/^\/api\/(page-identity\/keys|hongbao\/[a-f0-9-]{36})$/.test(
                      url.pathname,
                    )
                  )
                    return new Response(null, { status: 403 });
                  const answer = await api.fetch(origin + url.pathname);
                  return new Response(await answer.arrayBuffer(), {
                    status: answer.status,
                    headers: { "Content-Type": "application/json" },
                  });
                },
                durableObjects: {
                  MINE: { className: "MineObject", useSQLite: true },
                  PRESENCE: { className: "PresenceObject", useSQLite: true },
                },
                serviceBindings: {
                  ASSETS: async (req) => {
                    const path = new URL(req.url).pathname;
                    let file = path === "/v3/" ? "/v3/index.html" : path;
                    if (file.startsWith("/assets/minecraft/1.21.4/")) {
                      file = "/v3" + file;
                    }
                    const match =
                      /^\/v3\/(?:assets\/[\w-]+\.(js|css)|(index|director)\.html|assets\/minecraft\/1\.21\.4\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(png|gif|mp3|json))$/.exec(
                        file,
                      );
                    if (!match) return new Response(null, { status: 404 });
                    const ext = match[2] ? "html" : match[1] || match[3];
                    const types = {
                      html: "text/html; charset=utf-8",
                      js: "application/javascript; charset=utf-8",
                      css: "text/css; charset=utf-8",
                      json: "application/json; charset=utf-8",
                      png: "image/png",
                      gif: "image/gif",
                      mp3: "audio/mpeg",
                    };
                    try {
                      return new Response(
                        await readFile(join(output, "mine", file)),
                        {
                          headers: {
                            "content-type": types[ext],
                            "cache-control": match[2]
                              ? "no-store"
                              : "public, max-age=86400",
                          },
                        },
                      );
                    } catch {
                      return new Response(null, { status: 404 });
                    }
                  },
                },
              },
            ]
          : []),
      ],
    }),
  );
  await runtime.ready;
  const db = await runtime.getD1Database("DB", "api");
  await applyLocalMigrations(
    db,
    await readD1Migrations(join(root, "apps/api/migrations")),
  );
  if (
    !(await db.prepare("SELECT id FROM users WHERE id='fishpi-issuer'").first())
  ) {
    const sql = await readFile(
      join(root, "deploy/fishpi/checkout.sql"),
      "utf8",
    );
    await db.batch(
      sql
        .split(";")
        .filter((s) => s.trim())
        .map((s) => db.prepare(s)),
    );
  }
  const web = await runtime.getWorker("web");
  const api = await runtime.getWorker("api");
  const game = mine ? await runtime.getWorker("game") : null;
  if (mine) {
    await prepare?.(db);
    const owner = await db
      .prepare(
        "SELECT id FROM users WHERE provider='fishpi' AND external_id=? AND active=1",
      )
      .bind(admin)
      .first();
    if (!owner)
      throw new Error(
        "Sign in the FishPi administrator before enabling the mine",
      );
    await db.batch([
      db.prepare(
        "UPDATE judge_settings SET enabled=1, network_enabled=0, daily_deploy_limit=50, daily_deploy_limit_plus=50 WHERE id='global'",
      ),
      db.prepare(
        "UPDATE balance_settings SET page_enabled=1 WHERE id='global'",
      ),
      db.prepare(
        "UPDATE points_systems SET intro='发起人出资，免费挖矿',arrival='到账以鱼排账单为准' WHERE id='cf1e7400-03fb-4a3b-95e3-a261cb777000'",
      ),
    ]);
    await installMineJudge({
      db,
      apiWorker: api,
      origin,
      adminId: owner.id,
      ...(await buildMineJudge(
        output,
        origin + "/v3/",
        mine.claim,
        scope === "group" || scope === "public",
      )),
    });
  }
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, origin);
      const path = url.pathname;
      if (
        req.headers.host !== "hb.sn0w.icu" ||
        url.origin !== origin ||
        url.username ||
        url.password ||
        path.startsWith("/cdn-cgi") ||
        path.startsWith("/__") ||
        path.startsWith("/api/fishpi/return") ||
        path.startsWith("/api/admin") ||
        path.startsWith("/api/mini") ||
        path.startsWith("/api/open") ||
        path.startsWith("/api/test") ||
        path.startsWith("/api/internal") ||
        (path.startsWith("/%") && !path.startsWith("/%F0%9F%A7%A7/"))
      ) {
        res.writeHead(404).end();
        return;
      }
      const headers = new Headers();
      for (const key of [
        "cookie",
        "content-type",
        "accept",
        "origin",
        "sec-fetch-site",
        "sec-fetch-mode",
        "x-csrf-token",
        "accept-language",
      ]) {
        if (typeof req.headers[key] === "string")
          headers.set(key, req.headers[key]);
      }
      const method = req.method;
      const gaming =
        game &&
        (path.startsWith("/v3/") || path.startsWith("/assets/minecraft/"));
      if (gaming) {
        headers.delete("cookie");
        if (req.headers.authorization)
          headers.set("authorization", req.headers.authorization);
      }
      if (
        method !== "GET" &&
        method !== "HEAD" &&
        !(
          method === "POST" &&
          (path === "/api/auth/logout" ||
            (gaming &&
              path.startsWith("/v3/api/") &&
              headers.get("origin") === origin))
        )
      ) {
        const player =
          mine &&
          /^\/api\/activities\/[a-f0-9-]{36}\/(page-identity|claim)$/.test(
            path,
          );
        const draftEdit =
          mine &&
          scope === "public" &&
          (method === "PATCH" || method === "DELETE") &&
          /^\/api\/me\/activities\/[a-f0-9-]{36}$/.test(path);
        const mutation =
          player ||
          draftEdit ||
          path === "/api/activities" ||
          /^\/api\/me\/activities\/[a-f0-9-]{36}\/fpc\/pay$/.test(path) ||
          (mine &&
            (/^\/api\/me\/activities\/[a-f0-9-]{36}\/(open|end)$/.test(path) ||
              new RegExp(
                "^/api/me/judges/" +
                  FISHPI_MINE_JUDGE_ID +
                  "/versions/[1-9][0-9]*/(fill|check|try)$",
              ).test(path)));
        if (
          !admin ||
          !mutation ||
          (!draftEdit && method !== "POST") ||
          headers.get("origin") !== origin
        ) {
          res.writeHead(403).end();
          return;
        }
        const session = await api.fetch(`${origin}/api/session`, {
          headers,
          redirect: "manual",
        });
        const id = session.ok ? (await session.json()).user?.fishpiId : null;
        if (
          !id ||
          (scope !== "public" &&
            (player && scope === "group" ? id === admin : id !== admin))
        ) {
          res.writeHead(403).end();
          return;
        }
      }
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > (path === "/api/activities" ? 1048576 : 65536)) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      const response = await (gaming ? game : web).fetch(url.href, {
        method,
        headers,
        redirect: "manual",
        body: chunks.length ? Buffer.concat(chunks) : undefined,
      });
      const out = {};
      response.headers.forEach((v, k) => {
        if (
          ![
            "set-cookie",
            "content-encoding",
            "content-length",
            "transfer-encoding",
            "connection",
          ].includes(k)
        )
          out[k] = v;
      });
      if (gaming)
        out["content-security-policy"] =
          "frame-ancestors 'self'; script-src 'self'; object-src 'none'; base-uri 'none'";
      const cookies = response.headers.getSetCookie();
      if (cookies.length) out["set-cookie"] = cookies;
      const data = response.body
        ? Buffer.from(await response.arrayBuffer())
        : undefined;
      res.writeHead(response.status, out).end(data);
    } catch (error) {
      console.error("Request failed", error.name);
      if (!res.headersSent) res.writeHead(502);
      res.end();
    }
  });
  const { WebSocketServer } = createRequire(fromWrangler.resolve("miniflare"))(
    "ws",
  );
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 65536 });
  server.on("upgrade", async (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    try {
      const url = new URL(req.url, origin);
      const playing = /^\/v3\/api\/(live|presence)$/.test(url.pathname);
      if (
        !game ||
        url.origin !== origin ||
        req.headers.host !== url.host ||
        req.headers.origin !== origin ||
        (!playing &&
          !/^\/api\/activities\/[a-f0-9-]{36}\/live$/.test(url.pathname))
      )
        return socket.destroy();
      const result = await (playing ? game : api).fetch(url.href, {
        headers: {
          Upgrade: "websocket",
          Origin: origin,
          ...(!playing && { Cookie: req.headers.cookie || "" }),
        },
      });
      const peer = result.webSocket;
      if (!peer) return socket.destroy();
      sockets.handleUpgrade(req, socket, head, (client) => {
        peer.accept();
        peer.addEventListener("message", (e) => client.send(e.data));
        peer.addEventListener("close", () => client.close());
        peer.addEventListener("error", () => client.terminate());
        client.on("message", (msg, binary) =>
          peer.send(binary ? msg : msg.toString()),
        );
        client.on("close", () => peer.close());
        client.on("error", () => client.terminate());
      });
    } catch {
      socket.destroy();
    }
  });
  const maintenance = setInterval(async () => {
    try {
      await api.scheduled({ cron: "*/5 * * * *" });
    } catch {
      console.error("Maintenance failed");
    }
  }, 300000);
  return {
    db,
    server,
    async close() {
      clearInterval(maintenance);
      for (const socket of sockets.clients) socket.terminate();
      await new Promise((resolve) => server.close(resolve));
      await runtime.dispose();
    },
  };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const service = await startCheckout({ env: process.env });
  service.server.listen(4360, process.env.HB_CADDY_BRIDGE || "127.0.0.1", () =>
    console.info("FishPi checkout ready"),
  );
  for (const signal of ["SIGTERM", "SIGINT"])
    process.once(signal, () => service.close().then(() => process.exit(0)));
}
