// Local harness only. The merchant and sandbox operations never leave this process.
import { createHash, randomBytes, randomUUID, webcrypto } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { profiles } from "./upstream.mjs";

export const FISHPI_MINE_JUDGE_ID = "f154b100-6d69-4e65-8000-000000000001";
export const FISHPI_LOCAL_GAME_ALIAS =
  "https://kddb-sandbox.fishpi.invalid/v3/";
export const FISHPI_LOCAL_GAME_DEFAULT_URL = "http://127.0.0.1:8788/v3/";

/** Local-only EC P-256 keypair for hb.identity JWT signing in the FishPi sandbox. */
export const FISHPI_LOCAL_PAGE_IDENTITY_KEYS = JSON.stringify([
  {
    kty: "EC",
    crv: "P-256",
    kid: "fishpi-local-id-1",
    x: "QYEvVZHTUR1V5VpmGTmDeZLUEfwDqvV8jzJSF6tg9AQ",
    y: "YanGos8dqwYXde0VkrUE329f4WpotMU8DoPER2YwckA",
    d: "60AjJTes7CaUkkv_pkyKcA-6m8wp4Kc4Y_jutpXxgpQ",
  },
]);

/** Local-only EC P-256 keypair matching kddb-fishpi/game/.dev.vars.fishpi (k1). */
export const FISHPI_LOCAL_CLAIM_PRIVATE_JWK = {
  kty: "EC",
  crv: "P-256",
  x: "L9O7emxZM9WwADWp0BXLYZgLfKAfDDflOW78nuk4JO4",
  y: "4Bk8bFovpWGsRK8F0MPU54PRM43xXUh02k3bciH43wk",
  d: "tXiLlQ5oQyCnEFry7byz95ZRk3RMOm3owUValSU3rLw",
};
export const FISHPI_LOCAL_CLAIM_PUBLIC_JWK = {
  kty: "EC",
  crv: "P-256",
  x: FISHPI_LOCAL_CLAIM_PRIVATE_JWK.x,
  y: FISHPI_LOCAL_CLAIM_PRIVATE_JWK.y,
};

export const sandboxBindings = {
  AUTH_PROVIDER: "fishpi",
  ADMIN_FISHPI_IDS: "730001",
  FISHPI_CREDIT_MODE: "sandbox",
  FISHPI_APP_ID: "app_mock",
  FISHPI_APP_SECRET: "test-only-fishpi-secret",
  FISHPI_CODE_JUDGE_ID: FISHPI_MINE_JUDGE_ID,
  FISHPI_LOCAL_GAME_ALIAS,
  FISHPI_LOCAL_GAME_URL: FISHPI_LOCAL_GAME_DEFAULT_URL,
  PAGE_IDENTITY_KEYS: FISHPI_LOCAL_PAGE_IDENTITY_KEYS,
};

export function fishpiSandboxBindings(env = process.env) {
  return {
    ...sandboxBindings,
    FISHPI_LOCAL_GAME_URL:
      env.HB_FISHPI_GAME_URL?.trim() || FISHPI_LOCAL_GAME_DEFAULT_URL,
  };
}
const ns = "http://specs.openid.net/auth/2.0";
const endpoint = "https://fishpi.cn/openid";

export function assertion(url, origin, role) {
  const args = url.searchParams;
  const callback = new URL(args.get("openid.return_to"));
  if (
    args.get("openid.realm") !== origin ||
    args.get("fishpi.scope") !== "profile.read" ||
    args.get("openid.mode") !== "checkid_setup" ||
    args.get("openid.ns") !== ns ||
    callback.origin !== origin ||
    callback.pathname !== "/api/auth/callback" ||
    !/^[\w-]{32,256}$/.test(callback.searchParams.get("state") ?? "")
  )
    return new Response("Invalid callback", { status: 400 });
  const identity = `${endpoint}/id/${profiles[role].id}`;
  const fields = {
    ns,
    mode: "id_res",
    op_endpoint: endpoint,
    identity,
    claimed_id: identity,
    return_to: callback.href,
    assoc_handle: role,
    response_nonce: randomUUID(),
    signed:
      "op_endpoint,identity,claimed_id,return_to,assoc_handle,response_nonce",
    sig: `local-${role}`,
  };
  for (const [key, value] of Object.entries(fields))
    callback.searchParams.set(`openid.${key}`, value);
  return new Response(null, {
    status: 302,
    headers: { Location: callback.href, "Cache-Control": "no-store" },
  });
}

// Stored outside the application's migration history. SQLite omits IF NOT EXISTS
// in sqlite_master, so share the canonical statement with the restart check.
export const mockCreditSchema = `CREATE TABLE mock_credit (
      merchant TEXT PRIMARY KEY, trade TEXT UNIQUE, kind TEXT, amount INTEGER, account TEXT, paid INTEGER DEFAULT 0)`;

export async function seedFishpi(db) {
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO users (id,provider,external_id,username,display_name,active,created_at,updated_at)
      VALUES('fishpi-issuer','system','fpc','FishPiCredit','鱼排积分',0,0,0)`),
    db.prepare(`INSERT OR IGNORE INTO points_systems
      (id,owner_id,status,name,unit,step,issuer_name,base_url,host,intro,arrival,created_at,updated_at)
      VALUES('cf1e7400-03fb-4a3b-95e3-a261cb777000','fishpi-issuer','online','鱼排积分','FPC',100,
      'FishPi Credit','https://fishpi-credit.invalid','credit.yuis.cc','本地模拟，由发起人出资。','本地模拟到账',0,0)`),
    db.prepare("UPDATE points_settings SET enabled=1 WHERE id='global'"),
    db.prepare(
      "UPDATE judge_settings SET enabled=1, network_enabled=0 WHERE id='global'",
    ),
    db.prepare("UPDATE balance_settings SET page_enabled=1 WHERE id='global'"),
    db.prepare(
      mockCreditSchema.replace("CREATE TABLE", "CREATE TABLE IF NOT EXISTS"),
    ),
  ]);
}

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function signLocalVoucher(payload) {
  const key = await webcrypto.subtle.importKey(
    "jwk",
    FISHPI_LOCAL_CLAIM_PRIVATE_JWK,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const sig = await webcrypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(payload),
  );
  return `${payload}.${Buffer.from(sig).toString("base64url")}`;
}

export async function signLocalKd4Voucher({
  hongbao,
  openedAt,
  userId,
  points,
  kid = "k1",
}) {
  return signLocalVoucher(
    `kd4.${hongbao}.${openedAt}.${userId}.${points}.${kid}`,
  );
}

export async function signLocalKd3Voucher({
  openedAt,
  userId,
  points,
  kid = "k1",
}) {
  return signLocalVoucher(`kd3.${openedAt}.${userId}.${points}.${kid}`);
}

/**
 * Build an in-memory local sandbox copy of kddb-fishpi/judge.js using ONLY the
 * local sandbox alias URL and local test public key. Production judge.js is never modified.
 */
export async function buildLocalMineJudge(kddbRoot) {
  const sourcePath = join(kddbRoot, "judge.js");
  const raw = await readFile(sourcePath, "utf8");
  const pagePattern = /page:\s*"https:\/\/hbweb-kddb\.lafi\.sh\/v3\/"/;
  if (!pagePattern.test(raw))
    throw new Error("KDDB_LOCAL_PAGE_PATCH_TARGET_NOT_FOUND");
  const keyPattern =
    /(k1:\s*\{\s*kty:\s*"EC",\s*crv:\s*"P-256",\s*x:\s*")[^"]+("\s*,\s*y:\s*")[^"]+("\s*,?\s*\})/;
  if (!keyPattern.test(raw))
    throw new Error("KDDB_LOCAL_KEY_PATCH_TARGET_NOT_FOUND");
  const code = raw
    .replace(pagePattern, `page: "${FISHPI_LOCAL_GAME_ALIAS}"`)
    .replace(
      keyPattern,
      `$1${FISHPI_LOCAL_CLAIM_PUBLIC_JWK.x}$2${FISHPI_LOCAL_CLAIM_PUBLIC_JWK.y}$3`,
    );

  const openedAtIso = "2026-10-24T11:00:00+08:00";
  const openedAtMs = Date.parse(openedAtIso);
  const validAlpha = await signLocalKd4Voucher({
    hongbao: "hb-alpha",
    openedAt: openedAtMs,
    userId: 10000,
    points: 3,
  });
  const legacyKd3 = await signLocalKd3Voucher({
    openedAt: openedAtMs,
    userId: 10000,
    points: 3,
  });
  const wrongUser = await signLocalKd4Voucher({
    hongbao: "hb-alpha",
    openedAt: openedAtMs,
    userId: 10001,
    points: 3,
  });
  const tampered = validAlpha.replace(".10000.3.", ".10000.4.");
  const pointsUnit = { name: "鱼排积分", unit: "FPC", step: "1" };
  const tests = JSON.stringify(
    {
      params: {},
      tests: [
        {
          name: "kd4 凭证对得上：按 FPC 最小单位结算",
          hongbao: {
            id: "hb-alpha",
            openedAt: openedAtIso,
            points: pointsUnit,
          },
          input: validAlpha,
          expect: {
            add: 3,
            settle: true,
            settled: 3,
            message: "领取 3",
            announce: "领走了 3",
          },
        },
        {
          name: "同一毫秒不同活动 ID 的红包不能复用凭证",
          hongbao: {
            id: "hb-beta",
            openedAt: openedAtIso,
            points: pointsUnit,
          },
          input: validAlpha,
          expect: {
            add: 0,
            settle: false,
            settled: null,
            messageIncludes: "这个红包的",
          },
        },
        {
          name: "有活动 ID 时拒绝降级使用 kd3 凭证",
          hongbao: {
            id: "hb-alpha",
            openedAt: openedAtIso,
            points: pointsUnit,
          },
          input: legacyKd3,
          expect: {
            add: 0,
            settle: false,
            settled: null,
            messageIncludes: "缺少红包标识",
          },
        },
        {
          name: "跨用户凭证不能领取",
          hongbao: {
            id: "hb-alpha",
            openedAt: openedAtIso,
            points: pointsUnit,
          },
          input: wrongUser,
          expect: {
            add: 0,
            settle: false,
            settled: null,
            messageIncludes: "不是你的",
          },
        },
        {
          name: "篡改签名的凭证被拒绝",
          hongbao: {
            id: "hb-alpha",
            openedAt: openedAtIso,
            points: pointsUnit,
          },
          input: tampered,
          expect: {
            add: 0,
            settle: false,
            settled: null,
            messageIncludes: "凭证核对不上",
          },
        },
        {
          name: "非凭证输入提示去游戏页领取",
          hongbao: {
            id: "hb-alpha",
            openedAt: openedAtIso,
            points: pointsUnit,
          },
          input: "dig 1 1",
          expect: {
            add: 0,
            settle: false,
            settled: null,
            messageIncludes: "请在矿洞夺宝里领取",
          },
        },
      ],
    },
    null,
    2,
  );
  return { code, tests };
}

/**
 * Deploy and feature the local FishPi Mine judge through the real /api/judge/check
 * Dynamic Worker pipeline so every DB trigger and sandbox check runs for real.
 */
export async function seedLocalMineJudge({ db, apiWorker, origin, kddbRoot }) {
  if (!existsSync(join(kddbRoot, "judge.js"))) return false;
  const { code, tests } = await buildLocalMineJudge(kddbRoot);
  const fingerprint = sha256Hex(code);
  // The self-tests sign new ECDSA samples on every start. Their signatures
  // change even for identical code and must not invalidate paid drafts.
  const current = await db
    .prepare(
      `SELECT f.n FROM judge_features f
       JOIN judges j ON j.id = f.judge_id
       JOIN judge_versions v ON v.judge_id = f.judge_id AND v.n = f.n
       WHERE f.judge_id = ?1 AND j.listed_at IS NOT NULL AND j.taken_down_at IS NULL
         AND v.passed = 1 AND v.withdrawn_at IS NULL
         AND v.fingerprint = ?2`,
    )
    .bind(FISHPI_MINE_JUDGE_ID, fingerprint)
    .first();
  if (current) return true;

  const now = Date.now();
  let admin = await db
    .prepare(
      "SELECT id FROM users WHERE provider = 'fishpi' AND external_id = '730001'",
    )
    .first();
  if (!admin) {
    const adminId = "fishpi-mine-admin";
    await db
      .prepare(
        `INSERT OR IGNORE INTO users
          (id, provider, external_id, username, display_name, avatar_url, active, created_at, updated_at)
         VALUES (?1, 'fishpi', '730001', 'author', '鱼排管理员', NULL, 1, ?2, ?2)`,
      )
      .bind(adminId, now)
      .run();
    admin = await db
      .prepare(
        "SELECT id FROM users WHERE provider = 'fishpi' AND external_id = '730001'",
      )
      .first();
  }
  const adminId = admin.id;
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO judges
          (id, author_id, name, description, code_public, listed_at, featurable, created_at, updated_at)
         VALUES (?1, ?2, '矿洞夺宝', '同一张地图一起挖矿，每人至多领取一次', 'always', NULL, 1, ?3, ?3)`,
      )
      .bind(FISHPI_MINE_JUDGE_ID, adminId, now),
    db
      .prepare(
        "UPDATE judges SET listed_at = COALESCE(listed_at, ?1), code_public = 'always', featurable = 1, updated_at = MAX(updated_at, ?1) WHERE id = ?2",
      )
      .bind(now, FISHPI_MINE_JUDGE_ID),
  ]);

  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = sha256Hex(`hb.session-token.v1:${rawToken}`);
  const csrfToken = randomBytes(24).toString("base64url");
  await db
    .prepare(
      `INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at, created_at, last_seen_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5)`,
    )
    .bind(tokenHash, adminId, csrfToken, now + 600_000, now)
    .run();

  let deployedN = null;
  const port = new URL(origin).port;
  const cookie =
    port && port !== "4215" ? `hb_session_fishpi_${port}` : "hb_session_fishpi";
  try {
    const response = await apiWorker.fetch(`${origin}/api/judge/check`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        Cookie: `${cookie}=${rawToken}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({
        code,
        tests,
        judge: { id: FISHPI_MINE_JUDGE_ID },
      }),
    });
    const text = await response.text();
    if (!response.ok)
      throw new Error(`MINE_JUDGE_DEPLOY_HTTP_${response.status}: ${text}`);
    const payload = JSON.parse(text);
    if (!payload.check?.passed)
      throw new Error(`MINE_JUDGE_TESTS_FAILED: ${text}`);
    const ver = await db
      .prepare(
        "SELECT n FROM judge_versions WHERE judge_id = ?1 AND fingerprint = ?2 AND passed = 1 ORDER BY n DESC LIMIT 1",
      )
      .bind(FISHPI_MINE_JUDGE_ID, fingerprint)
      .first();
    if (!ver?.n) throw new Error("MINE_JUDGE_VERSION_NOT_RECORDED");
    deployedN = ver.n;
  } finally {
    await db
      .prepare("DELETE FROM sessions WHERE token_hash = ?1")
      .bind(tokenHash)
      .run();
  }

  const featureAt = Date.now();
  await db.batch([
    db
      .prepare(
        `INSERT INTO judge_features (judge_id, n, position, created_by, created_at, updated_at)
         VALUES (?1, ?2, 0, ?3, ?4, ?4)
         ON CONFLICT(judge_id) DO UPDATE SET n = excluded.n, updated_at = MAX(updated_at, excluded.updated_at)`,
      )
      .bind(FISHPI_MINE_JUDGE_ID, deployedN, adminId, featureAt),
    db
      .prepare(
        `INSERT INTO judge_stats (judge_id, hongbao, judged, claimed, last_opened_at, public_n, refreshed_at)
         VALUES (?1, 0, 0, 0, NULL, ?2, ?3)
         ON CONFLICT(judge_id) DO UPDATE SET public_n = excluded.public_n, refreshed_at = excluded.refreshed_at`,
      )
      .bind(FISHPI_MINE_JUDGE_ID, deployedN, featureAt),
  ]);
  return true;
}

export function mockNotification(order) {
  const fields = {
    app_id: sandboxBindings.FISHPI_APP_ID,
    merchant_order_no: order.merchant,
    order_no: order.trade,
    status: "success",
    amount: `${order.amount}.00`,
    fee_amount: "0.00",
    payee_amount: "0.00",
  };
  const raw = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join("&");
  return new URLSearchParams({
    ...fields,
    sign_type: "MD5",
    sign: createHash("md5")
      .update(raw + sandboxBindings.FISHPI_APP_SECRET)
      .digest("hex"),
  }).toString();
}

export function fishpiUpstream(ResponseImpl, database, origin, faults = false) {
  const json = (data, status = 200) =>
    new ResponseImpl(JSON.stringify({ code: status === 200 ? 0 : -1, data }), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  const reject = () => json({}, 400);
  const dropped = new Set();
  return async (request) => {
    const url = new URL(request.url);
    if (url.href === `${endpoint}/verify`) {
      const body = await request.json();
      const role = body["openid.assoc_handle"];
      if (
        !Object.hasOwn(profiles, role) ||
        body["openid.mode"] !== "check_authentication" ||
        body["openid.sig"] !== `local-${role}`
      )
        return new ResponseImpl("is_valid:false");
      return new ResponseImpl(
        `ns:${ns}\nis_valid:true\nscope:profile.read\ntoken_type:Bearer\naccess_token:mock-${role}\n`,
      );
    }
    if (url.href === `${endpoint}/user/profile`) {
      const role = request.headers
        .get("Authorization")
        ?.replace(/^Bearer mock-/, "");
      if (!Object.hasOwn(profiles, role)) return reject();
      const p = profiles[role];
      return json({
        userId: p.id,
        userName: p.username,
        userNickname: p.name,
        userAvatarURL: p.avatar_url,
      });
    }
    if (
      url.origin !== "https://fishpi-credit.invalid" ||
      request.method !== "POST"
    )
      return reject();
    const db = database();
    const body = await request.json();
    if (
      body.app_id !== sandboxBindings.FISHPI_APP_ID ||
      body.app_secret !== sandboxBindings.FISHPI_APP_SECRET
    )
      return reject();
    const {
      merchant_order_no: merchant,
      amount,
      order_no: trade,
      payer_oid: payer,
      recipient_username: recipient,
    } = body;
    const find = (key) =>
      db
        .prepare("SELECT * FROM mock_credit WHERE merchant=?")
        .bind(key)
        .first();
    const record = async (key, kind, account) => {
      if (!Number.isSafeInteger(amount) || amount <= 0 || !account || !key)
        return null;
      await db
        .prepare(
          "INSERT OR IGNORE INTO mock_credit(merchant,trade,kind,amount,account) VALUES(?,?,?,?,?)",
        )
        .bind(key, randomUUID().replaceAll("-", ""), kind, amount, account)
        .run();
      const saved = await find(key);
      return saved.kind === kind &&
        saved.amount === amount &&
        saved.account === account
        ? saved
        : null;
    };
    if (url.pathname === "/api/v1/merchant/orders") {
      // Match the application registration and payer-only checkout.
      if (
        typeof payer !== "string" ||
        !/^[1-9]\d{0,18}$/.test(payer) ||
        body.notify_url !== `${origin}/api/fishpi/notify` ||
        body.return_url !== `${origin}/fishpi/return`
      )
        return reject();
      const order = await record(merchant, "order", payer);
      return order
        ? json({
            order_no: order.trade,
            payment_url: `https://fishpi-credit.invalid/paying?order_no=${order.trade}`,
            expires_at: new Date(Date.now() + 1800000).toISOString(),
          })
        : reject();
    }
    if (
      url.pathname === "/api/v1/merchant/point-issues" ||
      url.pathname === "/sandbox/issue-query"
    ) {
      const lookup = url.pathname === "/sandbox/issue-query";
      const paid = lookup
        ? await find(merchant)
        : await record(merchant, "issue", recipient);
      if (paid?.kind !== "issue") return reject();
      if (faults && !lookup && amount === 13) return json({}, 503);
      return json({
        order_no: paid.trade,
        recipient_username: paid.account,
        amount: `${paid.amount}.00`,
        status: "success",
        settlement_status: "completed",
      });
    }
    const order = await db
      .prepare("SELECT * FROM mock_credit WHERE trade=? AND kind='order'")
      .bind(trade)
      .first();
    if (!order) return reject();
    if (url.pathname === "/sandbox/pay" && payer === order.account) {
      await db
        .prepare("UPDATE mock_credit SET paid=1 WHERE trade=?")
        .bind(trade)
        .run();
      return json({
        notification: mockNotification(order),
        order_no: trade,
        payer_oid: payer,
        distributable: order.amount,
      });
    }
    if (
      url.pathname === "/sandbox/refund" &&
      order.paid &&
      body.refund_no === `R${order.merchant}` &&
      amount <= order.amount
    ) {
      if (faults && !dropped.has(trade)) {
        dropped.add(trade);
        return json({}, 503);
      }
      const refund = await record(body.refund_no, "refund", trade);
      return refund
        ? json({
            order_no: trade,
            refund_no: refund.merchant,
            refund_amount: refund.amount,
            refund_status: "completed",
          })
        : reject();
    }
    return reject();
  };
}
