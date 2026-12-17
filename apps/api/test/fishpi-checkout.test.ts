import { env } from "cloudflare:test";
import {
  emptyActivityInput,
  encodeActivityEmoji,
  FPC_SYSTEM_ID,
} from "@hb/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createActivity, openActivity } from "../src/activities/service";
import { app } from "../src/app";
import { hashSessionToken } from "../src/auth/session";
import {
  cashierUrl,
  checkout,
  credit,
  requireMinePlayer,
} from "../src/fishpi/credit";
import { epaySignature } from "../src/payments/real-protocol";
import { pointsOpeningProblem } from "../src/points/funding";
import { ownedActivity } from "../src/activities/storage";

const origin = "https://hb.sn0w.icu";
const payer = "1782119519493";
const config = {
  ...env,
  APP_ORIGIN: origin,
  AUTH_PROVIDER: "fishpi",
  ADMIN_FISHPI_IDS: payer,
  FISHPI_CREDIT_MODE: "checkout",
  FISHPI_CHECKOUT_MAX_FPC: "10",
  FISHPI_APP_ID: "app_fixture",
  FISHPI_APP_SECRET: "test-only",
};
const orderNo = "000000000000000001";
const url = `https://credit.yuis.cc/paying?order_no=${orderNo}`;
const receipt = () =>
  Response.json({
    code: 0,
    data: {
      order_no: orderNo,
      payment_url: url,
      expires_at: new Date(Date.now() + 60000).toISOString(),
    },
  });

async function fixture() {
  const token = crypto.randomUUID();
  const cookie = `hb_session_fishpi=${token}`;
  const now = Date.now();
  const seed = (env as typeof env & { TEST_FISHPI_SEED: string })
    .TEST_FISHPI_SEED;
  await env.DB.batch([
    ...seed
      .split(";")
      .filter((s) => s.trim())
      .map((s) => env.DB.prepare(s)),
    env.DB.prepare(
      "INSERT OR IGNORE INTO users(id,provider,external_id,username,display_name,created_at,updated_at) VALUES('sender','fishpi',?,'sender','作者',1,1)",
    ).bind(payer),
    env.DB.prepare(
      "INSERT INTO sessions(token_hash,user_id,csrf_token,created_at,expires_at,last_seen_at) VALUES(?,'sender','csrf',?,?,?)",
    ).bind(await hashSessionToken(token), now, now + 60000, now),
  ]);
  const { id, version } = await createActivity(config, "sender", {
    requestId: crypto.randomUUID(),
    activity: {
      ...emptyActivityInput(),
      title: "鱼排收银台联调",
      funding: "points",
      pointsSystemId: FPC_SYSTEM_ID,
      participationMode: "direct",
      deadline: { mode: "duration", value: 1, unit: "days" },
      money: { mode: "custom", amounts: ["10.00"] },
    },
  });
  const path = `${origin}/api/me/activities/${id}/fpc`;
  const post = (action: string, overrides: Partial<typeof config> = {}) =>
    app.request(
      `${path}/${action}?version=${version}`,
      { method: "POST", headers: { cookie, origin, "X-CSRF-Token": "csrf" } },
      { ...config, ...overrides },
    );
  const state = async () =>
    (await app.request(path, { headers: { cookie } }, config)).json();
  return { id, version, post, state, cookie };
}

async function notify(
  merchant: string,
  fields: Record<string, string> = {},
  overrides: Partial<typeof config> = {},
) {
  const params = new URLSearchParams({
    merchant_order_no: merchant,
    order_no: orderNo,
    app_id: config.FISHPI_APP_ID,
    amount: "10.00",
    fee_amount: "0.00",
    payee_amount: "0.50",
    status: "success",
    sign_type: "MD5",
    ...fields,
  });
  params.set(
    "sign",
    await epaySignature(Object.fromEntries(params), config.FISHPI_APP_SECRET),
  );
  return app.request(
    `${origin}/api/fishpi/notify?${params}`,
    {},
    { ...config, ...overrides },
  );
}

afterEach(async () => {
  vi.restoreAllMocks();
  await env.DB.prepare("DELETE FROM fishpi_orders WHERE app_id=?")
    .bind(config.FISHPI_APP_ID)
    .run();
});

describe("FishPi merchant checkout with the network stubbed", () => {
  it("only sends creation to the official API and never uses a sandbox endpoint", async () => {
    for (const override of [
      { APP_ORIGIN: "http://127.0.0.1:4215" },
      { AUTH_PROVIDER: "linux_do" },
      { FISHPI_APP_SECRET: "" },
      { FISHPI_CREDIT_MODE: "live" },
    ])
      expect(checkout({ ...config, ...override })).toBe(false);
    const fetcher = vi.spyOn(globalThis, "fetch");
    for (const path of [
      "/sandbox/pay",
      "/sandbox/refund",
      "/sandbox/issue-query",
      "/api/v1/merchant/point-issues",
    ] as const)
      await expect(credit(config, path, {})).rejects.toMatchObject({
        code: "FPC_DISABLED",
      });
    expect(fetcher).not.toHaveBeenCalled();
    expect(
      cashierUrl(url.replace("yuis.cc", "yuimeta.com"), orderNo),
    ).toBeTruthy();
    for (const target of [
      `${url}1`,
      `${url}&next=x`,
      url.replace("https:", "http:"),
      url.replace("yuis.cc", "yuis.cc.example"),
      `${url}#abc`,
    ])
      expect(cashierUrl(target, orderNo)).toBeNull();
  });

  it("binds one cashier to its sender, ignores browser status and never allocates the payment", async () => {
    const { id, version, post, state, cookie } = await fixture();
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => receipt());
    expect((await post("pay", { ADMIN_FISHPI_IDS: "" })).status).toBe(403);
    for (const cap of ["", "9", "1.5"])
      expect((await post("pay", { FISHPI_CHECKOUT_MAX_FPC: cap })).status).toBe(
        403,
      );
    expect(fetcher).not.toHaveBeenCalled();
    const concurrent = await Promise.all([post("pay"), post("pay")]);
    expect(concurrent.some((r) => r.status === 200)).toBe(true);
    const response = await post("pay");
    expect(response.status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [input, init] = fetcher.mock.calls[0] ?? [];
    expect(input).toBe("https://credit.yuis.cc/api/v1/merchant/orders");
    expect(init).toMatchObject({ method: "POST", redirect: "manual" });
    const fields = JSON.parse(String(init?.body));
    expect(fields).toEqual({
      app_id: config.FISHPI_APP_ID,
      app_secret: config.FISHPI_APP_SECRET,
      payer_oid: payer,
      amount: 10,
      order_name: "鱼排收银台联调",
      merchant_order_no: expect.stringMatching(/^M[0-9a-f]{32}$/),
      notify_url: `${origin}/api/fishpi/notify`,
      return_url: `${origin}/fishpi/return`,
    });
    const merchant = fields.merchant_order_no;
    const body = await response.text();
    expect(body).not.toContain(config.FISHPI_APP_SECRET);
    expect(JSON.parse(body)).toMatchObject({
      status: "pending",
      checkout: { url, orderNo, merchantNo: merchant },
    });
    const returnCookie = response.headers.get("Set-Cookie")?.split(";")[0];
    const returned = await app.request(
      `${origin}/api/fishpi/return?status=success&next=https://example.com`,
      { headers: { cookie: `${cookie}; ${returnCookie}` } },
      config,
    );
    expect(returned.headers.get("Location")).toBe(
      encodeURI(`/🧧/${encodeActivityEmoji(id)}`),
    );
    expect(
      (
        await app.request(
          `${origin}/api/fishpi/return?status=success`,
          {},
          config,
        )
      ).headers.get("Location"),
    ).toBe("/me");
    for (const [field, value] of Object.entries({
      amount: "11.00",
      order_no: "1",
      merchant_order_no: "Mbad",
      payee_amount: "10.01",
    }))
      expect((await notify(merchant, { [field]: value })).status).toBe(400);
    expect(
      (await notify(merchant, { app_id: "other" }, { FISHPI_APP_ID: "other" }))
        .status,
    ).toBe(400);
    expect(await state()).toMatchObject({ status: "pending" });
    for (let i = 0; i < 2; i++)
      expect(
        (await notify(merchant, {}, { FISHPI_CHECKOUT_MAX_FPC: "" })).status,
      ).toBe(200);
    expect((await notify(merchant, { payee_amount: "0.00" })).status).toBe(400);
    expect(await state()).toMatchObject({
      status: "paid",
      checkout: { url: null, payee: 0.5 },
    });
    await expect(
      openActivity(config, id, "sender", version),
    ).rejects.toMatchObject({ code: "FPC_DISABLED" });
    for (const action of ["refund", "reconcile"])
      expect((await post(action)).status).toBe(503);
    expect((await notify(merchant, { status: "refunded" })).status).toBe(200);
    expect(await state()).toMatchObject({
      status: "paid",
      refunded: 0,
      checkout: { refundNotified: true, url: null },
    });
    expect(
      await env.DB.prepare(
        "SELECT allocated FROM fishpi_orders WHERE activity_id=?",
      )
        .bind(id)
        .first("allocated"),
    ).toBe(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("records a tax-free system payment once without reusing checkout funds for rewards", async () => {
    const { id, post, state } = await fixture();
    const upstream = vi.spyOn(globalThis, "fetch").mockResolvedValue(receipt());
    const { checkout } = await (await post("pay")).json<{
      checkout: { merchantNo: string };
    }>();
    const merchant = checkout.merchantNo;
    const fields = { fee_amount: "0.00", payee_amount: "0.00" };
    expect(
      (await notify(merchant, { ...fields, fee_amount: "1.00" })).status,
    ).toBe(400);
    expect(await state()).toMatchObject({ status: "pending" });
    for (let i = 0; i < 2; i++)
      expect((await notify(merchant, fields)).status).toBe(200);
    expect(await state()).toMatchObject({
      status: "paid",
      amount: 10,
      checkout: { payee: 0, url: null },
    });
    expect(
      await env.DB.prepare(
        "SELECT allocated FROM fishpi_orders WHERE activity_id=?",
      )
        .bind(id)
        .first("allocated"),
    ).toBe(0);
    const live = {
      ...config,
      FISHPI_CODE_JUDGE_ID: "f154b100-6d69-4e65-8000-000000000001",
      FISHPI_MINE_SCOPE: "self",
    };
    expect((await notify(merchant, fields, live)).status).toBe(200);
    expect((await post("pay", live)).status).toBe(403);
    expect(
      await env.DB.prepare(
        "SELECT status,allocated,mine_scope FROM fishpi_orders WHERE activity_id=?",
      )
        .bind(id)
        .first(),
    ).toEqual({ status: "paid", allocated: 0, mine_scope: null });
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("unlocks only a definitively rejected creation and hides the upstream body", async () => {
    const { post, state } = await fixture();
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json(
          { code: 403, message: config.FISHPI_APP_SECRET },
          { status: 403 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json({ code: 400, message: "应用待审核" }, { status: 400 }),
      )
      .mockResolvedValueOnce(
        Response.json(
          { error_code: "BAD_REQUEST", error_msg: "应用无效" },
          { status: 400 },
        ),
      )
      .mockResolvedValueOnce(new Response("proxy error", { status: 403 }));
    const denied = await post("pay");
    expect(denied.status).toBe(409);
    expect(await denied.text()).not.toContain(config.FISHPI_APP_SECRET);
    expect(await state()).toMatchObject({ status: "draft" });
    const reviewing = await post("pay");
    expect(reviewing.status).toBe(409);
    expect(await reviewing.text()).toContain("红包应用正在审核");
    expect(await state()).toMatchObject({ status: "draft" });
    const invalidApp = await post("pay");
    expect(invalidApp.status).toBe(409);
    expect(await invalidApp.text()).toContain("红包暂时无法收款");
    expect(await state()).toMatchObject({ status: "draft" });
    expect((await post("pay")).status).toBe(503);
    expect(await state()).toMatchObject({ status: "creating" });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it.each([
    [400, "BAD_REQUEST", "应用待审核", "红包应用正在审核"],
    [403, "FORBIDDEN", "应用不可用", "红包暂时无法收款"],
    [400, "BAD_REQUEST", config.FISHPI_APP_SECRET, "暂未收到鱼排的订单确认"],
  ] as const)(
    "explains %i %s without unlocking an uncertain order",
    async (status, error_code, error_msg, hint) => {
      const { post, state } = await fixture();
      const fetcher = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(
          Response.json({ error_code, error_msg }, { status }),
        );
      const result = await post("pay");
      expect(result.status).toBe(503);
      const text = await result.text();
      expect(text).toContain(hint);
      expect(text).not.toContain(config.FISHPI_APP_SECRET);
      expect(await state()).toMatchObject({
        status: "creating",
        checkout: { url: null },
      });
      expect((await post("pay")).status).toBe(409);
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps an uncertain creation for review and does not resend it", async () => {
    const { post, state } = await fixture();
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("lost response"));
    expect((await post("pay")).status).toBe(503);
    expect((await post("pay")).status).toBe(409);
    expect(await state()).toMatchObject({
      status: "creating",
      checkout: { url: null },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("suppresses expired links without losing late notifications", async () => {
    const { post, id } = await fixture();
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => receipt());
    await post("pay");
    await env.DB.prepare(
      "UPDATE fishpi_orders SET expires_at=1 WHERE activity_id=?",
    )
      .bind(id)
      .run();
    const body = await (await post("pay")).json<{
      checkout: { merchantNo: string; url: string | null };
    }>();
    expect(body.checkout.url).toBeNull();
    expect((await notify(body.checkout.merchantNo)).status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("allows any signed-in FishPi user to fund, open and self-play a public mine", async () => {
    const judgeId = "f154b100-6d69-4e65-8000-000000000001";
    const publicEnv = {
      ...config,
      FISHPI_CODE_JUDGE_ID: judgeId,
      FISHPI_MINE_SCOPE: "public",
    };
    const token = crypto.randomUUID();
    const cookie = `hb_session_fishpi=${token}`;
    const now = Date.now();
    const seed = (env as typeof env & { TEST_FISHPI_SEED: string })
      .TEST_FISHPI_SEED;
    await env.DB.batch([
      ...seed
        .split(";")
        .filter((s) => s.trim())
        .map((s) => env.DB.prepare(s)),
      env.DB.prepare(
        "INSERT OR IGNORE INTO users(id,provider,external_id,username,display_name,created_at,updated_at) VALUES('sender','fishpi',?,'sender','作者',1,1)",
      ).bind(payer),
      env.DB.prepare(
        "INSERT OR IGNORE INTO users(id,provider,external_id,username,display_name,created_at,updated_at) VALUES('member','fishpi','2026000001','member','社区发起人',1,1)",
      ),
      env.DB.prepare(
        "INSERT OR IGNORE INTO users(id,provider,external_id,username,display_name,created_at,updated_at) VALUES('guest','fishpi','2026000002','guest','社区玩家',1,1)",
      ),
      env.DB.prepare(
        "INSERT INTO sessions(token_hash,user_id,csrf_token,created_at,expires_at,last_seen_at) VALUES(?,'member','csrf',?,?,?)",
      ).bind(await hashSessionToken(token), now, now + 60000, now),
      env.DB.prepare(
        "INSERT INTO judge_checks (id, user_id, protocol, fingerprint, tests_digest, passed, kind, created_at, finished_at) VALUES (?, 'sender', 5, ?, ?, 1, 'deploy', ?, ?)",
      ).bind(crypto.randomUUID(), "a".repeat(64), "b".repeat(64), now, now),
      env.DB.prepare(
        "INSERT OR IGNORE INTO judges(id,author_id,name,description,code_public,featurable,created_at,updated_at) VALUES(?,'sender','矿洞夺宝','mine','always',1,?,?)",
      ).bind(judgeId, now, now),
      env.DB.prepare(
        `INSERT OR IGNORE INTO judge_versions(judge_id,n,fingerprint,code_ciphertext,protocol,tests_ciphertext,tests_digest,passed,declarations,deployed_at,checked_at)
         VALUES(?,1,?,'code',5,'tests',?,1,?,?,?)`,
      ).bind(
        judgeId,
        "a".repeat(64),
        "b".repeat(64),
        JSON.stringify({ meta: { points: true }, params: [], hongbao: null, check: false }),
        now,
        now,
      ),
      env.DB.prepare(
        "UPDATE judges SET listed_at=? WHERE id=?",
      ).bind(now, judgeId),
      env.DB.prepare(
        "INSERT OR REPLACE INTO judge_features(judge_id,n,position,created_by,created_at,updated_at) VALUES(?,1,0,'sender',?,?)",
      ).bind(judgeId, now, now),
    ]);
    const sessionRes = await app.request(
      `${origin}/api/session`,
      { headers: { cookie } },
      publicEnv,
    );
    const sessionBody = await sessionRes.json<{
      user: { fishpiMineScope: string; fishpiCheckoutLimit: number };
    }>();
    expect(sessionBody.user.fishpiMineScope).toBe("public");
    expect(sessionBody.user.fishpiCheckoutLimit).toBe(10);

    const activityId = crypto.randomUUID();
    const cfg = JSON.stringify({
      ...emptyActivityInput(),
      title: "社区公开矿洞",
      funding: "points",
      pointsSystemId: FPC_SYSTEM_ID,
      participationMode: "code",
      pageUrl: `${origin}/v3/`,
      deadline: { mode: "duration", value: 1, unit: "days" },
      money: { mode: "code", totalAmount: "10.00" },
    });
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO activities(id,author_id,creation_request_id,creation_digest,title,reward_type,participation_mode,payment_mode,funding,points_system_id,force_dedicated,join_square,allocation,config,total_count,version,created_at,updated_at)
         VALUES(?,'member',?,'digest','社区公开矿洞','ldc','code','simulation','points',?,1,1,'sequential',?,0,1,?,?)`,
      ).bind(activityId, crypto.randomUUID(), FPC_SYSTEM_ID, cfg, now, now),
      env.DB.prepare(
        `INSERT INTO activity_code(activity_id,protocol,prompt,fingerprint,code_ciphertext,tests_ciphertext,tests_digest,min_each_minor,judge_id,judge_version,created_at,updated_at)
         VALUES(?,5,'挖宝',?,'code','tests',?,1,?,1,?,?)`,
      ).bind(activityId, "a".repeat(64), "b".repeat(64), judgeId, now, now),
    ]);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(receipt());
    const payRes = await app.request(
      `${origin}/api/me/activities/${activityId}/fpc/pay?version=1`,
      { method: "POST", headers: { cookie, origin, "X-CSRF-Token": "csrf" } },
      publicEnv,
    );
    expect(payRes.status).toBe(200);
    const payBody = await payRes.json<{
      checkout: { merchantNo: string; url: string | null; mine: string };
    }>();
    expect(payBody.checkout.mine).toBe("public");
    expect(payBody.checkout.url).toBe(url);

    const notifyRes = await notify(
      payBody.checkout.merchantNo,
      { payee_amount: "0.00" },
      publicEnv,
    );
    expect(notifyRes.status).toBe(200);
    const row = await ownedActivity(publicEnv, activityId, "member");
    expect(await pointsOpeningProblem(publicEnv, row)).toBeNull();
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE activity_code SET seed_commitment=?,seed_ciphertext='seed' WHERE activity_id=?",
      ).bind("c".repeat(64), activityId),
      env.DB.prepare("UPDATE activities SET opened_at=? WHERE id=?").bind(
        now,
        activityId,
      ),
    ]);

    await expect(
      requireMinePlayer(publicEnv, activityId, "member"),
    ).resolves.toBeUndefined();
    await expect(
      requireMinePlayer(publicEnv, activityId, "guest"),
    ).resolves.toBeUndefined();
  });
});
