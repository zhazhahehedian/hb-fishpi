import {
  FPC_SYSTEM_ID,
  type LdcActivityInput,
  ldcTotalMinor,
} from "@hb/contracts";
import { Hono } from "hono";
import {
  ActivityError,
  activityConflict,
  activityNotFound,
} from "../activities/errors";
import { refreshActivityLifecycle } from "../activities/lifecycle";
import { activityStatus } from "../activities/service";
import { type ActivityRow, ownedActivity } from "../activities/storage";
import { requireAuth, requireProtectedMutation } from "../auth/session";
import type { ApiBindings, ApiContext } from "../env";
import { wakeActivityPoints } from "../points/payments";
import { acceptPayment, credit, requireSandbox, units } from "./credit";

function pending(): never {
  throw new ActivityError(
    409,
    "FPC_PENDING",
    "订单待核对，请稍后重试。未确认的积分仍保留在原单。",
  );
}

function total(row: ActivityRow) {
  return ldcTotalMinor(JSON.parse(row.config) as LdcActivityInput);
}

// Both the read model and the atomic transition to refunding must agree on
// submissions that can still produce a payment. A never-opened draft is safe.
export function unsettledFor(
  id: "o.activity_id" | "fishpi_orders.activity_id",
) {
  return `(EXISTS(SELECT 1 FROM redemption_submissions s WHERE s.activity_id=${id}
      AND s.purpose='claim' AND s.outcome='pending')
    OR EXISTS(SELECT 1 FROM activity_code c JOIN activities a ON a.id=c.activity_id
      WHERE c.activity_id=${id} AND a.opened_at IS NOT NULL
        AND (c.pending_minor!=0 OR (c.protocol>=5 AND c.settled_at IS NULL)))
    OR EXISTS(SELECT 1 FROM code_judge_people cp WHERE cp.activity_id=${id}
      AND cp.settled_at IS NULL))`;
}

async function read(env: ApiBindings, id: string) {
  return env.DB.prepare(`SELECT o.*,
    COALESCE(SUM(CASE WHEN p.status='confirmed' THEN p.amount_minor ELSE 0 END),0) AS issued,
    COALESCE(SUM(CASE WHEN p.status NOT IN ('confirmed','failed') THEN p.amount_minor ELSE 0 END),0) AS held,
    COALESCE((SELECT c.pending_minor FROM activity_code c WHERE c.activity_id=o.activity_id),0) AS pending,
    ${unsettledFor("o.activity_id")} AS unsettled
    FROM fishpi_orders o LEFT JOIN points_payments p ON p.activity_id=o.activity_id WHERE o.activity_id=? GROUP BY o.activity_id`)
    .bind(id)
    .first<{
      merchant_no: string;
      order_no: string | null;
      payer_oid: string;
      amount: number;
      allocated: number;
      refunded: number;
      issued: number;
      held: number;
      pending: number;
      unsettled: number;
      status: string;
    }>();
}

async function pay(env: ApiBindings, row: ActivityRow, payer: string) {
  if (row.openedAt !== null || row.scheduledOpenAt !== null) activityConflict();
  const amount = total(row);
  const count = units(amount);
  await env.DB.prepare(`INSERT INTO fishpi_orders(activity_id,merchant_no,payer_oid,amount,status,updated_at)
    SELECT id,?,?,?,'creating',? FROM activities WHERE id=? AND version=? AND opened_at IS NULL
      AND deleted_at IS NULL AND points_system_id=? AND scheduled_open_at IS NULL
    ON CONFLICT(activity_id) DO NOTHING`)
    .bind(
      `M${crypto.randomUUID().replaceAll("-", "")}`,
      payer,
      amount,
      Date.now(),
      row.id,
      row.version,
      FPC_SYSTEM_ID,
    )
    .run();
  const order = await read(env, row.id);
  if (!order || order.payer_oid !== payer || order.amount !== amount)
    activityConflict();
  const merchant = order.merchant_no;
  // Only the simulator guarantees idempotent creation/payment by merchant number.
  if (order.status === "creating") {
    const created = await credit(env, "/api/v1/merchant/orders", {
      merchant_order_no: merchant,
      payer_oid: payer,
      amount: count,
      order_name: row.title,
      notify_url: `${env.APP_ORIGIN}/api/fishpi/notify`,
      return_url: `${env.APP_ORIGIN}/fishpi/return`,
    });
    if (
      typeof created.order_no !== "string" ||
      !/^[\w-]{1,80}$/.test(created.order_no)
    )
      pending();
    await env.DB.prepare(
      "UPDATE fishpi_orders SET order_no=?,status='pending',updated_at=? WHERE merchant_no=? AND status='creating'",
    )
      .bind(created.order_no, Date.now(), merchant)
      .run();
  }
  const current = await read(env, row.id);
  if (current?.status === "funded") return;
  if (!current?.order_no || !["pending", "paid"].includes(current.status))
    pending();
  const proof = await credit(env, "/sandbox/pay", {
    order_no: current.order_no,
    payer_oid: payer,
  });
  if (typeof proof.notification !== "string") pending();
  const notification = new URLSearchParams(proof.notification);
  if (
    notification.get("order_no") !== current.order_no ||
    notification.get("merchant_order_no") !== merchant ||
    notification.get("status") !== "success" ||
    !(await acceptPayment(env, notification)) ||
    proof.order_no !== current.order_no ||
    proof.payer_oid !== payer ||
    proof.distributable !== count
  )
    pending();
  await env.DB.prepare(`UPDATE fishpi_orders SET allocated=amount,status='funded',updated_at=?
    WHERE merchant_no=? AND status='paid' AND order_no=?`)
    .bind(Date.now(), merchant, current.order_no)
    .run();
}

// The transition and the reservation trigger serialize refund vs. a final claim.
// No new shares after refunding, no release while a transfer or code settlement is unresolved.
async function refund(env: ApiBindings, row: ActivityRow) {
  if (row.openedAt !== null) {
    const settled = await refreshActivityLifecycle(env, row.id);
    if (!settled) pending();
  }
  await env.DB.prepare(`UPDATE fishpi_orders SET status='refunding',updated_at=?
    WHERE activity_id=? AND status='funded'
    AND EXISTS(SELECT 1 FROM activities a WHERE a.id=fishpi_orders.activity_id
      AND (a.opened_at IS NULL OR a.ended_at IS NOT NULL
        OR (a.participation_mode!='code' AND a.claimed_count>=a.total_count)))
    AND NOT ${unsettledFor("fishpi_orders.activity_id")}
    AND NOT EXISTS(SELECT 1 FROM points_payments p WHERE p.activity_id=fishpi_orders.activity_id
      AND p.status NOT IN ('confirmed','failed'))`)
    .bind(Date.now(), row.id)
    .run();
  const o = await read(env, row.id);
  if (o?.status === "refunded" || o?.status === "closed") return;
  if (
    !o?.order_no ||
    o.status !== "refunding" ||
    o.held ||
    o.pending ||
    o.unsettled
  )
    pending();
  const remaining = o.allocated - o.issued;
  if (remaining !== 0) {
    const receipt = await credit(env, "/sandbox/refund", {
      order_no: o.order_no,
      refund_no: `R${o.merchant_no}`,
      amount: units(remaining),
    });
    if (
      receipt.order_no !== o.order_no ||
      receipt.refund_no !== `R${o.merchant_no}` ||
      receipt.refund_amount !== units(remaining) ||
      receipt.refund_status !== "completed"
    )
      pending();
  }
  await env.DB.prepare(`UPDATE fishpi_orders SET status=?,refunded=?,updated_at=?
    WHERE activity_id=? AND status='refunding'`)
    .bind(remaining ? "refunded" : "closed", remaining, Date.now(), row.id)
    .run();
}

async function summary(env: ApiBindings, row: ActivityRow) {
  const o = await read(env, row.id);
  const ended = row.openedAt !== null && activityStatus(row) !== "active";
  return {
    status: o?.status ?? "draft",
    amount: units(o?.amount ?? total(row)),
    issued: (o?.issued ?? 0) / 100,
    held: ((o?.held ?? 0) + (o?.pending ?? 0)) / 100,
    settling: Boolean(o?.pending || (ended && o?.unsettled)),
    refunded: (o?.refunded ?? 0) / 100,
  };
}

async function packet(env: ApiBindings, id: string, userId: string) {
  requireSandbox(env);
  const row = await ownedActivity(env, id, userId);
  if (row.pointsSystemId !== FPC_SYSTEM_ID || row.deletedAt !== null)
    activityNotFound();
  return row;
}

export const fishpiRoutes = new Hono<ApiContext>()
  .get("/fishpi/notify", async (c) => {
    c.header("Cache-Control", "no-store");
    return (await acceptPayment(c.env, new URL(c.req.url).searchParams))
      ? c.text("ok")
      : c.text("invalid", 400);
  })
  .get("/me/activities/:id/fpc", async (c) => {
    const session = await requireAuth(c);
    const row = await packet(c.env, c.req.param("id"), session.user.id);
    return c.json(await summary(c.env, row), 200, {
      "Cache-Control": "no-store",
    });
  })
  .post("/me/activities/:id/fpc/:action", async (c) => {
    const { user } = await requireProtectedMutation(c);
    const row = await packet(c.env, c.req.param("id"), user.id);
    if (!user.fishpiId) activityNotFound();
    if (c.req.param("action") === "pay") {
      if (c.req.query("version") !== String(row.version)) activityConflict();
      await pay(c.env, row, user.fishpiId);
    } else if (c.req.param("action") === "refund") await refund(c.env, row);
    else if (c.req.param("action") === "reconcile") {
      // In local Miniflare there is no scheduled sweep after a restart.
      const now = Date.now();
      await c.env.DB.prepare(`UPDATE points_payments SET status='pending',query_first=1,lease_token=NULL,
        lease_until=NULL,next_run_at=?1,updated_at=?1 WHERE activity_id=?2 AND system_id=?3
        AND ((status='sending' AND lease_until<?1) OR status='unknown')`)
        .bind(now, row.id, FPC_SYSTEM_ID)
        .run();
      await wakeActivityPoints(c.env, row.id);
    } else activityNotFound();
    return c.json(await summary(c.env, row));
  });
