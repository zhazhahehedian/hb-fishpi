import { env } from "cloudflare:test";
import { emptyActivityInput, FPC_SYSTEM_ID } from "@hb/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAttachedPageUrl } from "../src/activities/attached-page";
import { createActivity } from "../src/activities/service";
import { isAdministrator } from "../src/admin/authorization";
import { app } from "../src/app";
import {
  allowedFishpiCodeJudgeId,
  confirmedIssue,
  credit,
  sandbox,
  units,
  verifyNotification,
} from "../src/fishpi/credit";
import {
  fishpiProfile,
  verificationBody,
  verifiedToken,
} from "../src/fishpi/openid";
import { unsettledFor } from "../src/fishpi/orders";
import { epaySignature } from "../src/payments/real-protocol";

const origin = "https://hb.example.test";
const config = {
  ...env,
  AUTH_PROVIDER: "fishpi",
  APP_ORIGIN: origin,
  ADMIN_LINUX_DO_IDS: "777",
  ADMIN_FISHPI_IDS: "1782119519493",
};
const endpoint = "https://fishpi.cn/openid";
const ns = "http://specs.openid.net/auth/2.0";
const id = "1782119519493";
const identity = `${endpoint}/id/${id}`;
const profile = {
  code: 0,
  data: {
    userId: id,
    userName: "fishpi_sandbox",
    userNickname: "昵称",
    userAvatarURL: "https://file.fishpi.cn/avatar.png",
  },
};
const token = `ns:${ns}\nis_valid:true\nscope:profile.read\ntoken_type:Bearer\naccess_token:test-only\n`;
function callback(returnTo: string) {
  const url = new URL(returnTo);
  for (const [key, value] of Object.entries({
    ns,
    mode: "id_res",
    op_endpoint: endpoint,
    claimed_id: identity,
    identity,
    return_to: returnTo,
    signed:
      "op_endpoint,identity,claimed_id,return_to,assoc_handle,response_nonce",
    assoc_handle: "test",
    response_nonce: "test",
    sig: "signed",
  }))
    url.searchParams.set(`openid.${key}`, value);
  return url;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("FishPi OpenID", () => {
  it("checks a state once, scopes the session and separates identical external IDs", async () => {
    await env.DB.prepare(`INSERT INTO users(id,provider,external_id,username,display_name,created_at,updated_at)
      VALUES('other-provider','linux_do',?,'fishpi_sandbox','昵称',1,1)`)
      .bind(id)
      .run();
    const begin = await app.request(
      `${origin}/api/auth/login?returnTo=%2Fnew`,
      {},
      config,
    );
    const login = new URL(begin.headers.get("Location") ?? "");
    expect(login.origin + login.pathname).toBe(`${endpoint}/login`);
    expect(login.searchParams.get("fishpi.scope")).toBe("profile.read");
    const url = callback(login.searchParams.get("openid.return_to") ?? "");
    const cookie = begin.headers.get("set-cookie")?.split(";")[0] ?? "";
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const request = new Request(input, init);
        expect(request.redirect).toBe("manual");
        if (request.url === `${endpoint}/verify`) {
          expect(await request.json()).toMatchObject({
            "openid.mode": "check_authentication",
          });
          return new Response(token);
        }
        expect(request.url).toBe(`${endpoint}/user/profile`);
        expect(request.headers.get("Authorization")).toBe("Bearer test-only");
        return Response.json(profile);
      });
    const call = () => app.request(url.href, { headers: { cookie } }, config);
    const done = await call();
    expect(done.headers.get("Location")).toBe("/new");
    const session =
      done.headers
        .getSetCookie()
        .find((v) => v.startsWith("hb_session_fishpi="))
        ?.split(";")[0] ?? "";
    const read = await app.request(
      `${origin}/api/session`,
      { headers: { cookie: session } },
      config,
    );
    const body = await read.json<{ user: { id: string } }>();
    expect(body.user).toMatchObject({
      fishpiId: id,
      username: "fishpi_sandbox",
      displayName: "昵称",
      isAdmin: true,
      trustLevel: null,
    });
    expect(body.user.id).not.toBe("other-provider");
    expect(JSON.stringify(body)).not.toContain("test-only");
    expect((await call()).headers.get("Location")).toContain("invalid_state");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(isAdministrator(config, "fishpi", "777")).toBe(false);
    expect(isAdministrator(config, "linux_do", "777")).toBe(false);
  });
  it("rejects altered callback, ambiguous fields, invalid token or another profile", () => {
    const params = callback(`${origin}/api/auth/callback?state=x`).searchParams;
    expect(() => verificationBody(params, origin, "y")).toThrow();
    params.append("openid.sig", "duplicate");
    expect(() => verificationBody(params, origin, "x")).toThrow();
    expect(() => verifiedToken(token.replace("true", "false"))).toThrow();
    expect(() =>
      verifiedToken(token.replace("profile.read", "points.read")),
    ).toThrow();
    expect(() => verifiedToken(`${token}is_valid:false`)).toThrow();
    expect(() => fishpiProfile(profile, `${identity}1`)).toThrow();
  });
});
describe("FishPi Credit", () => {
  it("never enables sandbox payment on a public host or by default", () => {
    const local = {
      ...config,
      FISHPI_APP_ID: "mock",
      FISHPI_APP_SECRET: "test",
    };
    expect(sandbox({ ...local, FISHPI_CREDIT_MODE: "sandbox" })).toBe(false);
    expect(sandbox({ ...local, APP_ORIGIN: "http://127.0.0.1:4215" })).toBe(
      false,
    );
  });
  it("accepts a 201 issue receipt without a merchant order echo", async () => {
    const path = "/api/v1/merchant/point-issues";
    const fields = {
      recipient_username: "player",
      merchant_order_no: "Pfixture",
      amount: 1,
    };
    const receipt = {
      order_no: "aaaaaaaaaaaa0000000002",
      status: "success",
      settlement_status: "completed",
      amount: "1.00",
      recipient_username: "player",
    };
    const upstream = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        Response.json({ code: 0, data: receipt }, { status: 201 }),
      );
    const data = await credit(
      {
        ...config,
        APP_ORIGIN: "http://127.0.0.1:4215",
        FISHPI_CREDIT_MODE: "sandbox",
        FISHPI_APP_ID: "app_fixture",
        FISHPI_APP_SECRET: "test-only",
      },
      path,
      fields,
    );
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(upstream.mock.calls[0]?.[0]).toBe(
      `https://fishpi-credit.invalid${path}`,
    );
    expect(confirmedIssue(data, fields.recipient_username, 100)).toBe(
      receipt.order_no,
    );
  });
  it("requires exact integer units and matching settlement", () => {
    expect(units(50000)).toBe(500);
    for (const value of [
      0,
      1,
      150,
      -100,
      Infinity,
      Number.MAX_SAFE_INTEGER + 1,
    ])
      expect(() => units(value)).toThrow();
    const data = {
      order_no: "P123",
      amount: "7.00",
      recipient_username: "name",
      status: "success",
      settlement_status: "completed",
    };
    expect(confirmedIssue(data, "name", 700)).toBe("P123");
    expect(confirmedIssue(data, "name", 800)).toBeNull();
    expect(confirmedIssue(data, "other", 700)).toBeNull();
    expect(
      confirmedIssue({ ...data, settlement_status: "processing" }, "name", 700),
    ).toBeNull();
  });
  it("verifies all notification fields and the application", async () => {
    const p = new URLSearchParams({
      app_id: "app",
      order_no: "123",
      merchant_order_no: "M123",
      amount: "500.00",
      fee_amount: "0.00",
      payee_amount: "0.00",
      status: "success",
      sign_type: "MD5",
    });
    p.set("sign", await epaySignature(Object.fromEntries(p), "secret"));
    expect(await verifyNotification(p, "app", "secret")).toBe(true);
    expect(await verifyNotification(p, "another", "secret")).toBe(false);
    p.set("amount", "100.00");
    expect(await verifyNotification(p, "app", "secret")).toBe(false);
  });

  it("checks a precomputed FishPi signature and preserves leading zeros", async () => {
    // Fixed fixture computed independently with Node crypto and a dummy key.
    const fields = new URLSearchParams({
      order_no: "000000000000000001",
      merchant_order_no: "M202607020001",
      app_id: "app_test",
      amount: "10.00",
      fee_amount: "0.00",
      payee_amount: "0.00",
      status: "success",
      sign: "b3db0984601da2a430b111a35c65c8c7",
      sign_type: "MD5",
    });
    const verify = (p: URLSearchParams) =>
      verifyNotification(p, "app_test", "test-key");
    expect(await verify(fields)).toBe(true);
    for (const [key, value] of [
      ["order_no", "1"],
      ["merchant_order_no", "M202607020002"],
      ["payee_amount", "10.00"],
      ["status", "refunded"],
      ["sign_type", "SHA256"],
    ] as const) {
      const changed = new URLSearchParams(fields);
      changed.set(key, value);
      expect(await verify(changed)).toBe(false);
    }
    fields.append("app_id", "app_test");
    expect(await verify(fields)).toBe(false);
  });

  it("remaps local game alias only in loopback sandbox, never in production", () => {
    const alias = "https://kddb-sandbox.fishpi.invalid/v3/";
    const localUrl = "http://127.0.0.1:8788/v3/";
    const prod = {
      ...config,
      FISHPI_CREDIT_MODE: "sandbox",
      FISHPI_APP_ID: "mock",
      FISHPI_APP_SECRET: "test",
      FISHPI_LOCAL_GAME_ALIAS: alias,
      FISHPI_LOCAL_GAME_URL: localUrl,
    };
    // Production APP_ORIGIN: strictly untouched
    expect(resolveAttachedPageUrl(prod, alias)).toBe(alias);
    // Non-sandbox mode on loopback: strictly untouched
    expect(
      resolveAttachedPageUrl(
        {
          ...prod,
          APP_ORIGIN: "http://127.0.0.1:4215",
          FISHPI_CREDIT_MODE: "live",
        },
        alias,
      ),
    ).toBe(alias);
    // Loopback sandbox with exact alias: remaps to validated loopback target
    const sb = { ...prod, APP_ORIGIN: "http://127.0.0.1:4215" };
    expect(resolveAttachedPageUrl(sb, alias)).toBe(localUrl);
    // Unrelated URLs are untouched even in sandbox
    expect(resolveAttachedPageUrl(sb, "https://other.example/v3/")).toBe(
      "https://other.example/v3/",
    );
    // Non-loopback target is refused
    expect(
      resolveAttachedPageUrl(
        { ...sb, FISHPI_LOCAL_GAME_URL: "https://evil.example/v3/" },
        alias,
      ),
    ).toBe(alias);
  });

  it("restricts FPC code-judge red packets exclusively to the configured built-in Mine judge", async () => {
    const builtinId = "f154b100-6d69-4e65-8000-000000000001";
    const otherId = "00000000-0000-4000-8000-000000000002";
    expect(allowedFishpiCodeJudgeId(config)).toBeNull();
    expect(
      allowedFishpiCodeJudgeId({ ...config, FISHPI_CODE_JUDGE_ID: "not-uuid" }),
    ).toBeNull();
    expect(
      allowedFishpiCodeJudgeId({ ...config, FISHPI_CODE_JUDGE_ID: builtinId }),
    ).toBe(builtinId);

    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT OR IGNORE INTO users (id,provider,external_id,username,display_name,active,created_at,updated_at)
         VALUES ('fp-author','fishpi','730001','fp_author','作者',1,?1,?1)`,
      ).bind(now),
      env.DB.prepare(
        `INSERT OR IGNORE INTO users (id,provider,external_id,username,display_name,active,created_at,updated_at)
         VALUES ('fishpi-issuer','system','fpc','FishPiCredit','鱼排积分',0,0,0)`,
      ),
      env.DB.prepare(
        `INSERT OR IGNORE INTO points_systems
          (id,owner_id,status,name,unit,step,issuer_name,base_url,host,intro,arrival,created_at,updated_at)
         VALUES (?1,'fishpi-issuer','online','鱼排积分','FPC',100,'FishPi Credit','https://fishpi-credit.invalid','credit.yuis.cc','test','test',0,0)`,
      ).bind(FPC_SYSTEM_ID),
      env.DB.prepare("UPDATE points_settings SET enabled=1 WHERE id='global'"),
      env.DB.prepare("UPDATE judge_settings SET enabled=1 WHERE id='global'"),
    ]);

    const baseCodeActivity = {
      ...emptyActivityInput(),
      title: "任意判定器尝试",
      funding: "points" as const,
      pointsSystemId: FPC_SYSTEM_ID,
      participationMode: "code" as const,
      deadline: { mode: "duration" as const, value: 1, unit: "days" as const },
      money: { mode: "code" as const, totalAmount: "10.00" },
      judge: {
        prompt: "test",
        code: "export function judge(){return {ok:false}}",
        tests: '{"tests":[]}',
        judgeId: otherId,
        version: 1,
      },
    };
    // Without FISHPI_CODE_JUDGE_ID -> rejected
    await expect(
      createActivity(config, "fp-author", {
        requestId: crypto.randomUUID(),
        activity: baseCodeActivity,
      }),
    ).rejects.toMatchObject({ status: 400 });
    // With FISHPI_CODE_JUDGE_ID set, another judgeId -> rejected
    await expect(
      createActivity(
        { ...config, FISHPI_CODE_JUDGE_ID: builtinId },
        "fp-author",
        {
          requestId: crypto.randomUUID(),
          activity: baseCodeActivity,
        },
      ),
    ).rejects.toMatchObject({ status: 400 });
    // Without judgeId (inline custom code) -> rejected
    const { judgeId: _omitted, ...inlineJudge } = baseCodeActivity.judge;
    await expect(
      createActivity(
        { ...config, FISHPI_CODE_JUDGE_ID: builtinId },
        "fp-author",
        {
          requestId: crypto.randomUUID(),
          activity: { ...baseCodeActivity, judge: inlineJudge },
        },
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("keeps each unfinished judgment, settlement or submission out of refunds", async () => {
    // Exercise the predicate used by the refund UPDATE. The browser tests
    // separately verify real D1 payments, a lost receipt and retries.
    const result = await env.DB.prepare(`WITH
      o(activity_id) AS (VALUES ('draft'),('settled'),('queued'),('pending'),('person'),('settling')),
      activities(id,opened_at) AS (SELECT activity_id, CASE WHEN activity_id='draft' THEN NULL ELSE 1 END FROM o),
      activity_code(activity_id,protocol,pending_minor,settled_at) AS
        (VALUES ('draft',5,0,NULL),('settled',5,0,2),('pending',5,500,2),('settling',5,0,NULL)),
      code_judge_people(activity_id,settled_at) AS (VALUES ('person',NULL),('settled',2)),
      redemption_submissions(activity_id,purpose,outcome) AS (VALUES ('queued','claim','pending'))
      SELECT activity_id FROM o WHERE NOT ${unsettledFor("o.activity_id")} ORDER BY activity_id`).all();
    expect(result.results).toEqual([
      { activity_id: "draft" },
      { activity_id: "settled" },
    ]);
  });
});
