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
import { cashierUrl, checkout, credit } from "../src/fishpi/credit";
import { epaySignature } from "../src/payments/real-protocol";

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
    const invalidApp = await post("pay");
    expect(invalidApp.status).toBe(409);
    expect(await invalidApp.text()).toContain("核对应用凭据");
    expect(await state()).toMatchObject({ status: "draft" });
    expect((await post("pay")).status).toBe(503);
    expect(await state()).toMatchObject({ status: "creating" });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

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
});
