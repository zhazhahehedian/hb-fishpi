import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { useState } from "react";
import type { HongbaoActivity } from "../../lib/hongbao";
import { isFishpiMine } from "../../lib/hongbao";
import { Callout, Panel } from "../page/page";
import { Button } from "../ui/button";
import { CopyLabelButton } from "../ui/copy-button";

class PoolError extends Error {}

type Pool = {
  checkout?: {
    limit: number;
    mine?: "self" | "group" | "public" | null;
    merchantNo?: string;
    orderNo?: string;
    expiresAt?: number;
    payee: number | null;
    url: string | null;
    refundNotified: boolean;
  };
  status: string;
  amount: number;
  issued: number;
  held: number;
  settling?: boolean;
  refunded: number;
};

function checkoutMessage(pool: Pool, checkout: NonNullable<Pool["checkout"]>) {
  if (checkout.refundNotified)
    return "已收到退款通知，退款金额需在鱼排后台核对。";
  if (pool.status === "paid") {
    if (checkout.payee === 0)
      return `已支付 ${pool.amount} FPC，全部由鱼排系统收取。红包尚未开放。`;
    return checkout.payee == null
      ? `已支付 ${pool.amount} FPC，结算明细待核对。红包尚未开放。`
      : `已支付 ${pool.amount} FPC，开发者分成 ${checkout.payee} FPC。红包尚未开放。`;
  }
  if (
    pool.status === "pending" &&
    checkout.expiresAt &&
    checkout.expiresAt <= Date.now()
  )
    return "收银台链接已过期。如已付款，请核对原单，勿重复支付。";
  if (pool.status === "funded") return "支付已确认，可以开放矿洞。";
  if (!checkout.limit) return "暂未开放支付。";
  if (pool.amount > checkout.limit)
    return `每包上限 ${checkout.limit} FPC，请修改草稿金额。`;
  return pool.status === "pending"
    ? "等待鱼排支付通知。如已付款，请勿重复支付。"
    : checkout.mine === "self"
      ? "仅你可以挖矿，领取后积分会发回你的鱼排账号。"
      : checkout.mine === "public"
        ? "开放后所有鱼排用户（含发起人）均可参与挖矿领取，每人限领一次。"
        : checkout.mine === "group"
          ? "开放后其他鱼排用户可凭链接挖矿，发起人不能领取。"
          : "仅供管理员验证下单和支付通知。";
}

export function FishpiPool({
  activity,
  ended,
  csrf,
}: {
  activity: HongbaoActivity;
  ended: boolean;
  csrf: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const base = `/api/me/activities/${activity.id}`;
  const query = useQuery({
    queryKey: ["fpc", activity.id, activity.version, ended],
    queryFn: async (): Promise<Pool> => {
      const res = await fetch(`${base}/fpc`, { cache: "no-store" });
      if (!res.ok) throw new Error("无法读取奖池");
      return res.json();
    },
    refetchInterval: (q) =>
      (q.state.data?.held && q.state.dataUpdateCount < 30) ||
      q.state.data?.settling ||
      (q.state.data?.checkout?.url &&
        (q.state.data.checkout.expiresAt ?? 0) > Date.now()) ||
      (q.state.data?.status === "creating" && q.state.dataUpdateCount < 8)
        ? 2500
        : !activity.draft && !ended
          ? 10000
          : false,
  });
  const pool = query.data;
  if (!pool)
    return query.isError ? (
      <Button onClick={() => void query.refetch()}>重新读取鱼排奖池</Button>
    ) : null;
  const paid = pool.status === "funded";
  const done = pool.status === "refunded" || pool.status === "closed";
  const left = pool.amount - pool.issued - pool.held - pool.refunded;
  const post = async (path: string) => {
    const res = await fetch(base + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
      body: JSON.stringify({ version: activity.version }),
    });
    const data = await res.json();
    if (!res.ok)
      throw new PoolError(data?.error?.message ?? "操作未完成，请核对订单");
    return data;
  };
  async function run(
    action: "checkout" | "open" | "end" | "refund" | "reconcile",
  ) {
    if (busy) return;
    setBusy(true);
    setError("");
    setConfirm(false);
    try {
      if (action === "checkout") {
        const result: Pool = await post(`/fpc/pay?version=${activity.version}`);
        if (result.checkout?.url) {
          window.location.assign(result.checkout.url);
          return;
        }
        await query.refetch();
        setBusy(false);
        return;
      }
      if (action === "open") {
        if (
          !paid &&
          (await post(`/fpc/pay?version=${activity.version}`)).status !==
            "funded"
        )
          throw new Error("等待奖池确认");
        await post("/open");
      } else if (action === "end") await post("/end");
      else if (action === "reconcile") {
        await post("/fpc/reconcile");
        await query.refetch();
        setBusy(false);
        return;
      } else await post("/fpc/refund");
      window.location.reload();
    } catch (e) {
      setError(
        action === "checkout" && !(e instanceof PoolError)
          ? "无法确认下单结果，请刷新页面核对订单。"
          : e instanceof Error
            ? e.message
            : "请核对订单状态",
      );
      await query.refetch();
      setBusy(false);
    }
  }
  if (pool.checkout) {
    const checkout = pool.checkout;
    const mine = isFishpiMine(activity);
    const unconfirmed = pool.status === "creating" && !checkout.refundNotified;
    const showOrder =
      checkout.merchantNo &&
      (!mine || !paid || checkout.refundNotified || pool.held > 0 || error);
    const canPay =
      pool.amount <= checkout.limit &&
      !checkout.refundNotified &&
      (pool.status === "draft" ||
        (pool.status === "pending" &&
          !!checkout.url &&
          (checkout.expiresAt ?? 0) > Date.now()));
    return (
      <Panel className="grid gap-2 p-4">
        <h3 className="font-medium text-ink">
          {mine ? "矿洞奖池" : "鱼排收银台联调"} · {pool.amount} FPC
        </h3>
        {unconfirmed ? (
          <div role="status">
            <Callout
              tone="warning"
              icon={AlertTriangle}
              title={error || "暂未获取到鱼排收银台链接"}
            >
              扣款结果尚未确认，请先
              <a
                className="text-accent-ink underline underline-offset-2"
                href="https://credit.yuis.cc/trade/"
                target="_blank"
                rel="noreferrer"
              >
                查看鱼排账单
              </a>
              ，勿重复下单。若状态一直未更新，请将商户单号发给站长核对。
            </Callout>
          </div>
        ) : (
          <p aria-live="polite" className="text-sm text-ink-2">
            {paid && !activity.draft && !checkout.refundNotified
              ? `已发 ${pool.issued}${pool.held ? ` · 待核对 ${pool.held}` : ""} · 剩余 ${left} FPC`
              : checkoutMessage(pool, checkout)}
            {paid &&
              pool.held > 0 &&
              " 发放中的积分已预留。如长时间未到账，请核对鱼排账单，勿重复发分。"}
            {paid && ended && left > 0 && " 未发余款暂不自动退回。"}
            {paid && checkout.refundNotified && " 已冻结领取和新发放。"}
            {paid &&
              checkout.mine === "self" &&
              !activity.draft &&
              !ended &&
              " 仅限本人领取。"}
          </p>
        )}
        {showOrder && (
          <p className="break-all text-xs text-ink-3">
            商户单号 {checkout.merchantNo}
            {checkout.orderNo && (
              <>
                <br />
                平台单号 {checkout.orderNo}
              </>
            )}
          </p>
        )}
        {error && !unconfirmed && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        {canPay && (
          <p className="text-sm text-danger">
            {checkout.mine
              ? "确认付款会扣除真实积分。需返回本页开放矿洞，未领余款暂不自动退回。"
              : "收银台确认付款会扣除真实积分。付款后不会开放领取，本站暂不支持退款。"}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {unconfirmed && checkout.merchantNo && (
            <CopyLabelButton size="sm" value={checkout.merchantNo}>
              复制商户单号
            </CopyLabelButton>
          )}
          {paid &&
            checkout.mine &&
            !checkout.refundNotified &&
            (activity.draft ? (
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => void run("open")}
              >
                开放矿洞
              </Button>
            ) : (
              !ended &&
              left > 0 &&
              (confirm ? (
                <>
                  <Button
                    variant="danger"
                    disabled={busy}
                    onClick={() => void run("end")}
                  >
                    确认结束，余款暂不退回
                  </Button>
                  <Button onClick={() => setConfirm(false)}>取消</Button>
                </>
              ) : (
                <Button disabled={busy} onClick={() => setConfirm(true)}>
                  提前结束
                </Button>
              ))
            ))}
          {canPay && (
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => void run("checkout")}
            >
              {busy
                ? "正在前往收银台…"
                : pool.status === "pending"
                  ? "返回原收银台"
                  : `前往鱼排支付 ${pool.amount} FPC`}
            </Button>
          )}
          {showOrder && (
            <Button
              size={unconfirmed ? "sm" : "md"}
              disabled={busy || query.isFetching}
              onClick={() => void query.refetch()}
            >
              刷新订单状态
            </Button>
          )}
        </div>
      </Panel>
    );
  }
  return (
    <Panel className="grid gap-2 p-4">
      <h3 className="font-medium text-ink">
        鱼排奖池 · {pool.amount} FPC{" "}
        <span className="text-xs text-ink-3">本地模拟</span>
      </h3>
      <p aria-live="polite" className="text-sm text-ink-2">
        {done
          ? `已发 ${pool.issued} FPC，已退 ${pool.refunded} FPC`
          : !paid && pool.status !== "refunding"
            ? pool.status === "draft"
              ? "由你出资，领取者免费。支付后开放红包。"
              : "订单待确认，重试会核对原单。"
            : `已发 ${pool.issued} · 待核对 ${pool.held} · 剩余 ${left} FPC`}
      </p>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {!done && (
        <div className="flex flex-wrap gap-2">
          {activity.draft && pool.status !== "refunding" && (
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => void run("open")}
            >
              {paid ? "继续开放" : `模拟支付 ${pool.amount} FPC 并开放`}
            </Button>
          )}
          {!activity.draft &&
            !ended &&
            (confirm ? (
              <>
                <Button
                  variant="danger"
                  disabled={busy}
                  onClick={() => void run("end")}
                >
                  确认结束，停止领取
                </Button>
                <Button onClick={() => setConfirm(false)}>取消</Button>
              </>
            ) : (
              <Button disabled={busy} onClick={() => setConfirm(true)}>
                提前结束
              </Button>
            ))}
          {pool.held > 0 && (
            <Button disabled={busy} onClick={() => void run("reconcile")}>
              核对原单
            </Button>
          )}
          {(ended || activity.draft) &&
            (paid || pool.status === "refunding") &&
            (pool.held > 0 || pool.settling ? (
              <span className="text-sm">发奖核对完成后可结算</span>
            ) : (
              <Button disabled={busy} onClick={() => void run("refund")}>
                {left === 0 ? "完成结算" : `原单退回 ${left} FPC`}
              </Button>
            ))}
        </div>
      )}
    </Panel>
  );
}
