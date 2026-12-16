// Local harness only. The merchant and sandbox operations never leave this process.
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  buildMineJudge,
  FISHPI_MINE_JUDGE_ID,
  installMineJudge,
  signVoucher,
} from "../../deploy/fishpi/mine-judge.mjs";
import { profiles } from "./upstream.mjs";

export { FISHPI_MINE_JUDGE_ID };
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

const signLocalVoucher = (payload) =>
  signVoucher(FISHPI_LOCAL_CLAIM_PRIVATE_JWK, payload);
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
  return buildMineJudge(
    kddbRoot,
    FISHPI_LOCAL_GAME_ALIAS,
    FISHPI_LOCAL_CLAIM_PRIVATE_JWK,
  );
}

export async function seedLocalMineJudge({ db, apiWorker, origin, kddbRoot }) {
  if (!existsSync(join(kddbRoot, "judge.js"))) return false;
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
  return installMineJudge({
    db,
    apiWorker,
    origin,
    adminId: admin.id,
    ...(await buildLocalMineJudge(kddbRoot)),
  });
}

export function mockNotification(order, status = "success") {
  const fields = {
    app_id: sandboxBindings.FISHPI_APP_ID,
    merchant_order_no: order.merchant,
    order_no: order.trade,
    status,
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
