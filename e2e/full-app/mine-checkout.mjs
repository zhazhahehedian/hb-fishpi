// Full production gateway, disposable local identity, TLS and merchant.
// All requests stay on loopback. No credentials or persisted state are reused.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import { startCheckout } from "../../deploy/fishpi/checkout-server.mjs";
import { generateMineKeys } from "../../deploy/fishpi/generate-mine.mjs";
import { mockNotification, sandboxBindings } from "./fishpi.mjs";

const temp = await mkdtemp(join(tmpdir(), "mine-check-"));
const origin = "https://hb.sn0w.icu";
const admin = "1782119519493";
const key = join(temp, "tls.key"),
  cert = join(temp, "tls.crt");
execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=hb.sn0w.icu",
    "-keyout",
    key,
    "-out",
    cert,
  ],
  { stdio: "ignore" },
);
const id = crypto.randomUUID(),
  token = randomBytes(32).toString("base64url");
const scope = process.argv[2] || "self";
const group = scope === "group";
const pool = group ? 500 : 1;
let issued = 0;
const fault = process.argv[3];
const player = group ? crypto.randomUUID() : id;
const playerToken = group ? randomBytes(32).toString("base64url") : token;
const password = () => randomBytes(32).toString("base64");
const keys = generateMineKeys();
for (const [name, value] of Object.entries({
  merchant: [
    sandboxBindings.FISHPI_APP_ID,
    sandboxBindings.FISHPI_APP_SECRET,
  ].join("\n"),
  digest: password(),
  encryption: password(),
  mine: JSON.stringify(keys),
}))
  await writeFile(join(temp, name), value);
let order;
let checkoutAttempts = 0;
const sends = [];
const service = await startCheckout({
  env: {
    ADMIN_FISHPI_IDS: admin,
    FISHPI_MINE_SCOPE: scope,
    FISHPI_CHECKOUT_MAX_FPC: String(pool),
    CREDENTIALS_DIRECTORY: temp,
    STATE_DIRECTORY: temp,
  },
  async prepare(db) {
    const now = Date.now();
    for (const [userId, oid, name, session] of [
      [id, admin, "Owner", token],
      ...(group ? [[player, "1782119519494", "Player", playerToken]] : []),
    ]) {
      await db
        .prepare(
          "INSERT INTO users(id,provider,external_id,username,display_name,active,created_at,updated_at) VALUES(?,'fishpi',?,?,?,1,?,?)",
        )
        .bind(userId, oid, name, name, now, now)
        .run();
      await db
        .prepare(
          "INSERT INTO sessions(token_hash,user_id,csrf_token,created_at,expires_at,last_seen_at) VALUES(?,?,'csrf',?,?,?)",
        )
        .bind(
          createHash("sha256")
            .update("hb.session-token.v1:" + session)
            .digest("hex"),
          userId,
          now,
          now + 600000,
          now,
        )
        .run();
    }
  },
  async transport(url, options) {
    const fields = JSON.parse(Buffer.from(options.body).toString());
    assert.ok(
      Number.isInteger(fields.amount) &&
        fields.amount > 0 &&
        fields.amount <= pool,
    );
    assert.equal(fields.app_secret, sandboxBindings.FISHPI_APP_SECRET);
    let data;
    if (url === "https://credit.yuis.cc/api/v1/merchant/orders") {
      assert.equal(fields.payer_oid, admin);
      assert.equal(fields.amount, pool);
      checkoutAttempts++;
      if (fault === "checkout")
        return Response.json(
          { error_code: "BAD_REQUEST", error_msg: "应用待审核" },
          { status: 400 },
        );
      order = {
        merchant: fields.merchant_order_no,
        trade: "123456789",
        amount: pool,
      };
      data = {
        order_no: order.trade,
        payment_url: "https://credit.yuis.cc/paying?order_no=" + order.trade,
        expires_at: new Date(Date.now() + 600000).toISOString(),
      };
    } else {
      assert.equal(url, "https://credit.yuis.cc/api/v1/merchant/point-issues");
      issued = fields.amount;
      sends.push(fields.merchant_order_no);
      assert.equal(fields.recipient_username, group ? "Player" : "Owner");
      if (fault === "uncertain")
        return new Response("lost receipt", { status: 504 });
      data = {
        order_no: "987654321",
        amount: issued.toFixed(2),
        recipient_username: fields.recipient_username,
        status: "success",
        settlement_status: "completed",
      };
    }
    return Response.json({ code: 0, data }, { status: 201 });
  },
});
const tls = createServer(
  { key: await readFile(key), cert: await readFile(cert) },
  service.server.listeners("request")[0],
);
tls.on("upgrade", service.server.listeners("upgrade")[0]);
await new Promise((r) => tls.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({
  channel: process.platform === "win32" ? "msedge" : undefined,
  args: [
    "--no-proxy-server",
    "--host-resolver-rules=MAP hb.sn0w.icu:443 127.0.0.1:" +
      tls.address().port +
      ", MAP * ~NOTFOUND",
  ],
});
async function login(value) {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1380, height: 900 },
  });
  await context.addCookies([{ name: "hb_session_fishpi", value, url: origin }]);
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    if (url.hostname !== "credit.yuis.cc") return route.abort();
    return route.fulfill({ body: "TEST ONLY", contentType: "text/plain" });
  });
  const p = await context.newPage();
  p.setDefaultTimeout(12000);
  p.on("response", async (r) => {
    if (r.status() >= 400)
      console.log(
        "HTTP",
        r.status(),
        new URL(r.url()).pathname,
        (await r.text().catch(() => "")).slice(0, 220),
      );
  });
  p.on("pageerror", (e) => console.log(e.message));
  return p;
}
const owner = await login(token);
const page = group ? await login(playerToken) : owner;
const button = (p, name) =>
  p.getByRole("button", { name, exact: true }).first();
async function checkMine() {
  await owner.goto(origin + "/new");
  await owner
    .getByRole("button", { name: /矿洞夺宝/ })
    .first()
    .click();
  await expect(owner.getByText(/内置游戏 · 第/).first()).toBeVisible();
  await button(owner, "下一步").click();
  await expect(owner.locator("#hb-code-total")).toHaveValue(String(pool));
  await owner.locator("#hb-code-total").press("Enter");
  if (group) {
    await expect(owner.locator("#hb-param-initialChances")).toHaveValue("99");
    await expect(
      owner.getByText(/每人挖完 99 下/).first(),
    ).toBeVisible();
    await owner.getByText("自己定价", { exact: true }).first().click();
    const price = owner.locator("#hb-param-smallReward");
    const chances = owner.locator("#hb-param-initialChances");
    await price.fill("1");
    await chances.fill("99");
    await expect(owner.getByText(/每人挖完 99 下/).first()).toBeVisible();
    await price.fill("0.5");
    await chances.fill("30");
    await expect(owner.getByText(/鱼排仅支持整数 FPC/).first()).toBeVisible();
    await expect(owner.getByText(/每人挖完 99 下/)).toHaveCount(0);
    await price.fill("1");
    await chances.fill("10");
    await expect(owner.getByText(/每人挖完 10 下/).first()).toBeVisible();
    await expect(owner.getByText(/钻石 5 FPC/).first()).toBeVisible();
    await chances.fill("99");
    await expect(owner.getByText(/每人挖完 99 下/).first()).toBeVisible();
  }
  await button(owner, "下一步").click();
  await owner.locator("#hb-title").fill("本地实测");
  await button(owner, "保存并去支付").click();
  await button(owner, `前往鱼排支付 ${pool} FPC`).click();
  if (fault === "checkout") {
    await expect(owner.getByText(/红包应用正在审核/).first()).toBeVisible();
    const { merchant_no } = await service.db
      .prepare("SELECT merchant_no FROM fishpi_orders")
      .first();
    await button(owner, "刷新订单状态").click();
    await owner.reload();
    await expect(
      owner.getByText(/暂未获取到鱼排收银台链接/).first(),
    ).toBeVisible();
    await expect(
      owner.getByText(merchant_no, { exact: false }).first(),
    ).toBeVisible();
    await expect(button(owner, "复制商户单号")).toBeVisible();
    await expect(
      owner.getByRole("link", { name: "查看鱼排账单" }).first(),
    ).toHaveAttribute("href", "https://credit.yuis.cc/trade/");
    await expect(button(owner, `前往鱼排支付 ${pool} FPC`)).toHaveCount(0);
    assert.equal(checkoutAttempts, 1);
    assert.equal(sends.length, 0);
    console.log("PASS", scope, fault);
    return;
  }
  await owner.waitForURL("https://credit.yuis.cc/**");
  for (let i = 0; i < 2; i++) {
    const reply = await owner
      .context()
      .request.get(
        "https://127.0.0.1:" +
          tls.address().port +
          "/api/fishpi/notify?" +
          mockNotification(order),
        { headers: { Host: "hb.sn0w.icu" }, ignoreHTTPSErrors: true },
      );
    assert.equal(await reply.text(), "ok");
  }
  await owner.goto(origin + "/fishpi/return");
  await button(owner, "开放矿洞").click();
  await expect(button(owner, "提前结束")).toBeVisible();
  console.log("Opened", scope);
  const local = "https://127.0.0.1:" + tls.address().port;
  const packet = await service.db
    .prepare("SELECT activity_id FROM fishpi_orders")
    .first();
  const cover = /[13579bdf]$/i.test(packet.activity_id)
    ? "/milk-frog-hongbao.png"
    : "/tiger-hongbao.png";
  const checkPacket = async (p, expanded = true) => {
    await expect(p.locator("[data-fishpi-mine]").first()).toBeVisible();
    if (expanded)
      await expect(
        p.locator("[data-fishpi-mine] .packet-art img").first(),
      ).toHaveAttribute("src", cover);
    await expect(p.locator("body")).not.toContainText(
      /商户单号|平台单号|下载完整记录|判定记录|已判定|判定器的回复|kd4\./,
    );
    await expect(p.locator(".build-stamp").first()).toBeHidden();
  };
  await checkPacket(owner);
  await owner.reload();
  await expect(button(owner, "提前结束")).toBeVisible();
  await checkPacket(owner);
  const identity = async (cookie) =>
    owner
      .context()
      .request.post(
        local + "/api/activities/" + packet.activity_id + "/page-identity",
        {
          headers: {
            Host: "hb.sn0w.icu",
            Origin: origin,
            Cookie: "hb_session_fishpi=" + cookie,
            "X-CSRF-Token": "csrf",
          },
          data: { nonce: "nonce12345678" },
          ignoreHTTPSErrors: true,
        },
      );
  assert.equal((await identity(group ? token : "invalid")).status(), 403);
  if (fault === "refund") {
    for (const status of ["refunded", "success"]) {
      const res = await owner
        .context()
        .request.get(
          local + "/api/fishpi/notify?" + mockNotification(order, status),
          { headers: { Host: "hb.sn0w.icu" }, ignoreHTTPSErrors: true },
        );
      assert.equal(await res.text(), "ok");
    }
    assert.equal((await identity(playerToken)).status(), 403);
    await owner.reload();
    await expect(owner.getByText(/已冻结领取/).first()).toBeVisible();
    assert.equal(sends.length, 0);
  } else {
    if (group) await page.goto(owner.url());
    await checkPacket(page);
    let joined;
    page.on("response", async (res) => {
      if (new URL(res.url()).pathname.endsWith("/hello") && res.ok()) {
        joined = await res.json();
      }
    });
    await button(page, "打开").click();
    await button(page, "允许").click();
    const game = page.frameLocator('iframe[src*="/v3/"]').first();
    await button(game, "开挖").click();
    await button(game, "关闭练习").click();
    // The game counts tenths of an FPC. Checkout and payouts use whole FPC.
    await expect.poll(() => joined?.game?.pool).toBe(pool * 10);
    assert.equal(joined.game.rules.step, "0.1");
    assert.equal(joined.game.rules.bigMultiplier, 5);
    if (group) {
      assert.equal(joined.game.rules.smallReward, 10);
      assert.equal(joined.game.rules.initialChances, 99);
      assert.equal(joined.me.chances, 99);
    }
    // The one-point pool auto-collects once the player earns all ten units.
    for (let i = 0; i < 24; i++) {
      await game
        .getByRole("button", { name: /点按挖开/ })
        .first()
        .click();
      await page.waitForTimeout(1800);
      if (group && (await button(game, "见好就收").isEnabled())) {
        await button(game, "见好就收").click();
        await button(game, "领取").click();
        break;
      }
      if (await service.db.prepare("SELECT 1 FROM points_payments").first())
        break;
    }
    await expect
      .poll(
        async () =>
          (
            await service.db
              .prepare("SELECT status FROM points_payments")
              .first()
          )?.status,
        { timeout: 15000 },
      )
      .toBe(fault === "uncertain" ? "unknown" : "confirmed");
    assert.equal(sends.length, 1);
    assert.deepEqual(
      await service.db
        .prepare("SELECT allocated,mine_scope FROM fishpi_orders")
        .first(),
      { allocated: pool * 100, mine_scope: scope },
    );
    await owner.reload();
    await expect(
      owner
        .getByText(
          fault === "uncertain"
            ? /已发 0 · 待核对 1 · 剩余 0/
            : `已发 ${issued} · 剩余 ${pool - issued} FPC`,
        )
        .first(),
    ).toBeVisible();
    assert.equal(
      (
        await service.db
          .prepare(
            "SELECT amount_minor FROM points_payments WHERE query_first=1",
          )
          .first()
      ).amount_minor,
      issued * 100,
    );
    assert.equal(sends.length, 1);
  }
  if (!fault) {
    await checkPacket(owner, false);
    await page.reload();
    await checkPacket(page, false);
  }
  console.log("PASS", scope, fault || "success", pool, issued);
}
try {
  await checkMine();
} catch (e) {
  for (const frame of page.frames())
    console.log(
      "Page",
      (
        await frame
          .locator("body")
          .innerText({ timeout: 1500 })
          .catch(() => "")
      ).slice(-650),
    );
  console.log(
    await service.db
      .prepare("SELECT status,reason,attempts,query_first FROM points_payments")
      .all(),
  );
  throw e;
} finally {
  await browser.close();
  tls.close();
  await service.close();
  await rm(temp, { recursive: true, force: true });
}
