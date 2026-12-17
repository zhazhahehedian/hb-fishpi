import { FPC_SYSTEM_ID } from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import type { ApiBindings } from "../env";
import { epaySignature } from "../payments/real-protocol";
import type { PointsPaymentRow } from "../points/payments";

// The loopback harness has its own issuer, reconciliation and refund protocol.
export function sandbox(env: ApiBindings) {
  return (
    env.AUTH_PROVIDER === "fishpi" &&
    env.FISHPI_CREDIT_MODE === "sandbox" &&
    /^http:\/\/127\.0\.0\.1:\d+$/.test(env.APP_ORIGIN ?? "") &&
    !!env.FISHPI_APP_ID &&
    !!env.FISHPI_APP_SECRET
  );
}

export function requireSandbox(env: ApiBindings) {
  if (!sandbox(env))
    throw new ActivityError(503, "FPC_DISABLED", "鱼排积分支付尚未开放");
}

const merchantOrigin = "https://credit.yuis.cc";
const ordersPath = "/api/v1/merchant/orders";

// Checkout is a separate, opt-in acceptance mode for the registered site.
// Keeping the cap unset stops new checkouts without dropping late notifications.
export function checkout(env: ApiBindings) {
  return (
    env.AUTH_PROVIDER === "fishpi" &&
    env.FISHPI_CREDIT_MODE === "checkout" &&
    env.APP_ORIGIN === "https://hb.sn0w.icu" &&
    !!env.FISHPI_APP_ID?.trim() &&
    !!env.FISHPI_APP_SECRET?.trim()
  );
}

export function mineScope(env: ApiBindings) {
  const scope = env.FISHPI_MINE_SCOPE;
  return checkout(env) &&
    allowedFishpiCodeJudgeId(env) &&
    /^[1-9]\d{0,14}$/.test(env.ADMIN_FISHPI_IDS ?? "") &&
    (scope === "self" || scope === "group" || scope === "public")
    ? scope
    : null;
}

export async function requireMinePlayer(
  env: ApiBindings,
  id: string,
  userId: string,
) {
  const scope = mineScope(env);
  if (!scope) return requireSandbox(env);
  const eligible =
    scope === "public"
      ? await env.DB.prepare(`SELECT 1 FROM fishpi_orders o
          JOIN activities a ON a.id=o.activity_id JOIN activity_code c ON c.activity_id=a.id
          JOIN users author ON author.id=a.author_id AND author.provider='fishpi'
            AND author.external_id=o.payer_oid
          JOIN users u ON u.id=? AND u.provider='fishpi' AND u.active=1
            AND length(u.external_id) BETWEEN 1 AND 15
          WHERE o.activity_id=? AND o.app_id=? AND o.mine_scope IN ('public','group')
            AND o.status='funded' AND o.refund_notified_at IS NULL AND o.payee_minor=0
            AND a.participation_mode='code' AND c.judge_id=?`)
          .bind(userId, id, env.FISHPI_APP_ID, allowedFishpiCodeJudgeId(env))
          .first()
      : await env.DB.prepare(`SELECT 1 FROM fishpi_orders o
          JOIN activities a ON a.id=o.activity_id JOIN activity_code c ON c.activity_id=a.id
          JOIN users u ON u.id=? AND u.provider='fishpi' AND u.active=1
            AND length(u.external_id) BETWEEN 1 AND 15
          WHERE o.activity_id=? AND o.app_id=? AND o.mine_scope=? AND o.payer_oid=?
            AND o.status='funded' AND o.refund_notified_at IS NULL AND o.payee_minor=0
            AND a.participation_mode='code' AND c.judge_id=?
            AND ((o.mine_scope='self' AND u.id=a.author_id AND u.external_id=o.payer_oid)
              OR (o.mine_scope='group' AND u.id!=a.author_id))`)
          .bind(
            userId,
            id,
            env.FISHPI_APP_ID,
            scope,
            env.ADMIN_FISHPI_IDS,
            allowedFishpiCodeJudgeId(env),
          )
          .first();
  if (!eligible)
    throw new ActivityError(
      403,
      "FPC_RESTRICTED",
      "当前账号不能参与此矿洞，或奖池已冻结",
    );
}

export function checkoutLimit(env: ApiBindings) {
  const raw = env.FISHPI_CHECKOUT_MAX_FPC ?? "";
  return checkout(env) &&
    /^[1-9]\d*$/.test(raw) &&
    Number.isSafeInteger(Number(raw) * 100)
    ? Number(raw)
    : 0;
}

export function requireCredit(env: ApiBindings) {
  if (!checkout(env)) requireSandbox(env);
}

// The merchant guide uses yuimeta.com in its example and yuis.cc for the API.
// Accept only the documented cashier path for this exact order, even on resume.
export function cashierUrl(url: unknown, orderNo: unknown) {
  if (typeof orderNo !== "string" || !/^[\w-]{1,80}$/.test(orderNo))
    return null;
  const path = `/paying?order_no=${orderNo}`;
  return url === merchantOrigin + path ||
    url === `https://credit.yuimeta.com${path}`
    ? String(url)
    : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The single built-in Mine judge ID permitted for FishPi FPC code-judge red packets. */
export function allowedFishpiCodeJudgeId(env: ApiBindings) {
  const id = env.FISHPI_CODE_JUDGE_ID?.trim() ?? "";
  return UUID.test(id) ? id : null;
}

export function units(minor: number) {
  if (!Number.isSafeInteger(minor) || minor <= 0 || minor % 100 !== 0)
    throw new ActivityError(400, "INVALID_AMOUNT", "FPC 必须是正整数");
  return minor / 100;
}

function matchesAmount(value: unknown, minor: number) {
  return value === String(units(minor)) || value === `${units(minor)}.00`;
}

export async function credit(
  env: ApiBindings,
  path:
    | typeof ordersPath
    | "/sandbox/pay"
    | "/sandbox/issue-query"
    | "/sandbox/refund"
    | "/api/v1/merchant/point-issues",
  fields: Record<string, string | number>,
) {
  return requestCredit(env, path, fields, path === ordersPath && checkout(env));
}

// The live issuer is reachable only after the durable send guard in issue().
async function requestCredit(
  env: ApiBindings,
  path: string,
  fields: Record<string, string | number>,
  real: boolean,
) {
  if (!real) requireSandbox(env);
  else if (
    typeof fields.amount !== "number" ||
    !Number.isSafeInteger(fields.amount) ||
    fields.amount < 1 ||
    (path === ordersPath && fields.amount > checkoutLimit(env))
  )
    throw new ActivityError(403, "FPC_LIMIT", "当前金额不在收银台联调范围内");
  const origin = real ? merchantOrigin : "https://fishpi-credit.invalid";
  try {
    const response = await fetch(origin + path, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...fields,
        app_id: env.FISHPI_APP_ID,
        app_secret: env.FISHPI_APP_SECRET,
      }),
    });
    if (response.ok || (real && [400, 403].includes(response.status))) {
      const body = await response.json<{
        code?: number;
        message?: string;
        error_code?: string;
        error_msg?: string;
        data?: Record<string, unknown>;
      }>();
      if (response.ok && body?.code === 0 && body.data) return body.data;
      // Only an explicit merchant rejection is conclusive. A proxy error page,
      // a rate limit or a malformed success still requires manual review.
      // The live gateway uses error_code/error_msg on invalid credentials.
      // Never surface free-form gateway messages or discard ambiguous orders.
      const invalidApp =
        response.status === 400 &&
        body?.error_code === "BAD_REQUEST" &&
        body.error_msg === "应用无效";
      if (!response.ok && !body?.data) {
        const rejected =
          invalidApp || (typeof body?.code === "number" && body.code !== 0);
        const reason = body?.error_msg ?? body?.message;
        const unavailable = reason === "应用不可用" || reason === "应用待审核";
        const hint =
          reason === "应用待审核"
            ? "红包应用正在审核，暂时无法收款。"
            : "红包暂时无法收款，请联系站长检查应用审核状态和收款权限。";
        // A display hint by itself must never unlock a second payment attempt.
        if (rejected)
          throw new ActivityError(
            409,
            "FPC_REJECTED",
            invalidApp || unavailable || response.status === 403
              ? hint
              : "鱼排未接受订单，请检查红包信息或联系站长。",
          );
        if (unavailable) throw new ActivityError(503, "FPC_UNCERTAIN", hint);
      }
    }
  } catch (error) {
    if (error instanceof ActivityError) throw error;
    // Never include the request, credentials or upstream payload in errors.
  }
  throw new ActivityError(503, "FPC_UNCERTAIN", "暂未收到鱼排的订单确认。");
}

export async function verifyNotification(
  params: URLSearchParams,
  appId: string,
  secret: string,
) {
  const required = [
    "app_id",
    "merchant_order_no",
    "order_no",
    "amount",
    "fee_amount",
    "payee_amount",
    "status",
    "sign",
    "sign_type",
  ];
  if (
    [...params].length !== required.length ||
    !required.every((k) => params.get(k)) ||
    params.get("app_id") !== appId ||
    params.get("sign_type") !== "MD5" ||
    !/^(0|[1-9]\d*)(\.\d{2})?$/.test(params.get("payee_amount") ?? "") ||
    !/^0(\.00)?$/.test(params.get("fee_amount") ?? "") ||
    !/^[\w-]{1,80}$/.test(params.get("merchant_order_no") ?? "") ||
    !/^[\w-]{1,80}$/.test(params.get("order_no") ?? "") ||
    !/^[1-9]\d*(\.00)?$/.test(params.get("amount") ?? "") ||
    !["success", "refunded"].includes(params.get("status") ?? "")
  )
    return false;
  return (
    params.get("sign") ===
    (await epaySignature(Object.fromEntries(params), secret))
  );
}

export async function acceptPayment(env: ApiBindings, params: URLSearchParams) {
  requireCredit(env);
  if (
    !(await verifyNotification(
      params,
      env.FISHPI_APP_ID ?? "",
      env.FISHPI_APP_SECRET ?? "",
    ))
  )
    return false;
  const appId = checkout(env) ? env.FISHPI_APP_ID : null;
  const order = await env.DB.prepare(
    "SELECT amount,activity_id,status,payee_minor FROM fishpi_orders WHERE merchant_no=? AND order_no=? AND app_id IS ?",
  )
    .bind(params.get("merchant_order_no"), params.get("order_no"), appId)
    .first<{
      amount: number;
      activity_id: string;
      status: string;
      payee_minor: number | null;
    }>();
  if (!order || !matchesAmount(params.get("amount"), order.amount))
    return false;
  if (params.get("status") === "refunded") {
    if (!appId) return order.status === "refunded";
    // There is no refund amount. Record the signal and suppress the cashier,
    // without treating it as proof of a full or partial refund.
    await env.DB.prepare(
      "UPDATE fishpi_orders SET refund_notified_at=?1,updated_at=?1 WHERE activity_id=?2 AND refund_notified_at IS NULL",
    )
      .bind(Date.now(), order.activity_id)
      .run();
    return true;
  }
  const [whole, fraction = "00"] = (params.get("payee_amount") ?? "").split(
    ".",
  );
  const payee = Number(whole) * 100 + Number(fraction);
  if (!Number.isSafeInteger(payee) || payee > order.amount) return false;
  if (order.status !== "pending")
    return order.payee_minor === null || order.payee_minor === payee;
  const result = await env.DB.prepare(
    `UPDATE fishpi_orders SET payee_minor=?1,updated_at=?2,
      status=CASE WHEN mine_scope IN ('self','group','public') AND app_id IS NOT NULL AND ?1=0
        AND refund_notified_at IS NULL THEN 'funded' ELSE 'paid' END,
      allocated=CASE WHEN mine_scope IN ('self','group','public') AND app_id IS NOT NULL AND ?1=0
        AND refund_notified_at IS NULL THEN amount ELSE 0 END
      WHERE activity_id=?3 AND status='pending' AND (mine_scope IS NULL OR EXISTS(
        SELECT 1 FROM activities a JOIN users u ON u.id=a.author_id
        WHERE a.id=fishpi_orders.activity_id AND a.participation_mode='code'
          AND u.provider='fishpi' AND u.external_id=fishpi_orders.payer_oid))`,
  )
    .bind(payee, Date.now(), order.activity_id)
    .run();
  if (result.meta.changes) return true;
  return (
    (await env.DB.prepare(
      "SELECT payee_minor FROM fishpi_orders WHERE activity_id=?",
    )
      .bind(order.activity_id)
      .first("payee_minor")) === payee
  );
}

export function confirmedIssue(
  data: Record<string, unknown>,
  username: string,
  minor: number,
) {
  return data.status === "success" &&
    data.settlement_status === "completed" &&
    typeof data.order_no === "string" &&
    /^[\w-]{1,80}$/.test(data.order_no) &&
    data.recipient_username === username &&
    matchesAmount(data.amount, minor)
    ? data.order_no
    : null;
}

export async function issue(env: ApiBindings, row: PointsPaymentRow) {
  const uncertain = { status: "unknown" as const, reason: "unverified" };
  const live = mineScope(env);
  if (row.system_id !== FPC_SYSTEM_ID || (!sandbox(env) && !live))
    return uncertain;
  if (live && (row.query_first || !row.lease_token)) return uncertain;
  try {
    const user =
      await env.DB.prepare(`SELECT u.username FROM users u JOIN fishpi_orders o ON o.activity_id=?
      WHERE u.provider='fishpi' AND u.id=? AND u.external_id=? AND u.active=1 AND o.status='funded'`)
        .bind(row.activity_id, row.recipient_user_id, row.recipient_external_id)
        .first<{ username: string }>();
    // Reconcile the original recipient snapshot even after a rename. Before
    // a first send we also need the current owner of that username.
    if (!row.query_first && user?.username !== row.recipient_username)
      return uncertain;
    const fields = {
      merchant_order_no: row.out_trade_no,
      recipient_username: row.recipient_username,
      amount: units(row.amount_minor),
    };
    if (live) {
      await requireMinePlayer(env, row.activity_id, row.recipient_user_id);
      // Commit the one-way send decision before crossing the network. Even
      // after a crash an expired lease can only go to manual reconciliation.
      const locked =
        await env.DB.prepare(`UPDATE points_payments SET query_first=1
        WHERE id=? AND lease_token=? AND lease_until>? AND status='sending' AND query_first=0
          AND activity_id=? AND recipient_user_id=? AND recipient_username=? AND recipient_external_id=?
          AND out_trade_no=? AND amount_minor=? AND system_id=?
          AND EXISTS(SELECT 1 FROM users u WHERE u.id=points_payments.recipient_user_id AND u.active=1
            AND u.provider='fishpi' AND u.external_id=points_payments.recipient_external_id
            AND u.username=points_payments.recipient_username)
          AND EXISTS(SELECT 1 FROM fishpi_orders o WHERE o.activity_id=points_payments.activity_id
            AND o.app_id=? AND (o.mine_scope=? OR (?='public' AND o.mine_scope='group')) AND o.status='funded' AND o.payee_minor=0
            AND o.refund_notified_at IS NULL AND o.allocated=o.amount AND o.refunded=0
            AND (SELECT SUM(amount_minor) FROM points_payments WHERE activity_id=o.activity_id)<=o.allocated)`)
          .bind(
            row.id,
            row.lease_token,
            Date.now(),
            row.activity_id,
            row.recipient_user_id,
            row.recipient_username,
            row.recipient_external_id,
            row.out_trade_no,
            row.amount_minor,
            FPC_SYSTEM_ID,
            env.FISHPI_APP_ID,
            live,
            live,
          )
          .run();
      if (!locked.meta.changes) return uncertain;
    }
    // A previous worker may have died after sending. Never blindly send again.
    const data = row.query_first
      ? await credit(env, "/sandbox/issue-query", fields)
      : await requestCredit(
          env,
          "/api/v1/merchant/point-issues",
          fields,
          !!live,
        );
    if (
      data.merchant_order_no !== undefined &&
      data.merchant_order_no !== row.out_trade_no
    )
      return uncertain;
    const tradeNo = confirmedIssue(
      data,
      row.recipient_username,
      row.amount_minor,
    );
    return tradeNo ? { status: "confirmed" as const, tradeNo } : uncertain;
  } catch {
    return live || row.query_first
      ? uncertain
      : { status: "retry" as const, delayMs: 2000 };
  }
}
