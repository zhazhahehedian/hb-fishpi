import { FPC_SYSTEM_ID } from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import type { ApiBindings } from "../env";
import { epaySignature } from "../payments/real-protocol";
import type { PointsPaymentRow } from "../points/payments";

// The public merchant API has no documented pool allocation or partial refund.
// Only the loopback harness supplies these capabilities. No live payment fallback.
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
  path: string,
  fields: Record<string, string | number>,
) {
  requireSandbox(env);
  const response = await fetch(`https://fishpi-credit.invalid${path}`, {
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
  if (response.ok) {
    const body = await response.json<{
      code: number;
      data?: Record<string, unknown>;
    }>();
    if (body?.code === 0 && body.data) return body.data;
  }
  throw new ActivityError(
    503,
    "FPC_UNCERTAIN",
    "积分订单尚未确认，请稍后核对原单",
  );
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
    !/^(0|[1-9]\d*)(\.00)?$/.test(params.get("payee_amount") ?? "") ||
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
  requireSandbox(env);
  if (
    !(await verifyNotification(
      params,
      env.FISHPI_APP_ID ?? "",
      env.FISHPI_APP_SECRET ?? "",
    ))
  )
    return false;
  const order = await env.DB.prepare(
    "SELECT * FROM fishpi_orders WHERE merchant_no=? AND order_no=?",
  )
    .bind(params.get("merchant_order_no"), params.get("order_no"))
    .first<{ amount: number; activity_id: string; status: string }>();
  if (!order || !matchesAmount(params.get("amount"), order.amount))
    return false;
  if (params.get("status") === "refunded") {
    // A notification contains no refund amount. Never infer a partial refund.
    return order.status === "refunded";
  }
  await env.DB.prepare(
    "UPDATE fishpi_orders SET status='paid',updated_at=? WHERE activity_id=? AND status='pending'",
  )
    .bind(Date.now(), order.activity_id)
    .run();
  return true;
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
  if (row.system_id !== FPC_SYSTEM_ID || !sandbox(env)) return uncertain;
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
    // A previous worker may have died after sending. Never blindly send again.
    const data = row.query_first
      ? await credit(env, "/sandbox/issue-query", fields)
      : await credit(env, "/api/v1/merchant/point-issues", fields);
    const tradeNo = confirmedIssue(
      data,
      row.recipient_username,
      row.amount_minor,
    );
    return tradeNo ? { status: "confirmed" as const, tradeNo } : uncertain;
  } catch {
    return row.query_first
      ? uncertain
      : { status: "retry" as const, delayMs: 2000 };
  }
}
