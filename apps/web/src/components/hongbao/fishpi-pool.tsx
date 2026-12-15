import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { HongbaoActivity } from "../../lib/hongbao";
import { Panel } from "../page/page";
import { Button } from "../ui/button";

type Pool = {
  status: string;
  amount: number;
  issued: number;
  held: number;
  settling?: boolean;
  refunded: number;
};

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
      q.state.data?.held || q.state.data?.settling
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
      throw new Error(data?.error?.message ?? "操作未完成，请核对订单");
    return data;
  };
  async function run(action: "open" | "end" | "refund" | "reconcile") {
    if (busy) return;
    setBusy(true);
    setError("");
    setConfirm(false);
    try {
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
      setError(e instanceof Error ? e.message : "请核对订单状态");
      setBusy(false);
      void query.refetch();
    }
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
