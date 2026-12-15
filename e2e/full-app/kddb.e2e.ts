import { randomUUID } from "node:crypto";
import { type Browser, expect, test } from "@playwright/test";
import { signLocalKd3Voucher, signLocalKd4Voucher } from "./fishpi.mjs";

const hbOrigin = "http://127.0.0.1:4235";
const gameOrigin = "http://127.0.0.1:8798";
async function login(browser: Browser, role: string) {
  const context = await browser.newContext({ baseURL: hbOrigin });
  const req = context.request;
  await req.get(`/__local/full-app/login?role=${role}`);
  const { user, csrfToken } = await (await req.get("/api/session")).json();
  expect(user?.fishpiId).toBeTruthy();
  const post = (url: string, data: object = {}) =>
    req.post(url, {
      headers: { Origin: hbOrigin, "X-CSRF-Token": csrfToken },
      data,
    });
  return { context, req, user, post };
}
test("非管理员出资，禁止自领、重复使用身份、换人和跨红包领取，余款不足按余额发放", async ({
  browser,
  request,
}) => {
  const [owner, first, second, third, fourth] = await Promise.all([
    login(browser, "directAuthor"),
    login(browser, "recipient"),
    login(browser, "recipient2"),
    login(browser, "recipient3"),
    login(browser, "latecomer"),
  ]);

  try {
    expect(owner.user.isAdmin).toBe(false);
    const page = await owner.context.newPage();
    await page.goto("/new");
    await page
      .getByRole("button", { name: /矿洞夺宝/ })
      .first()
      .click();
    await expect(page.getByText(/同一张地图一起挖矿/).last()).toBeVisible();
    const next = () =>
      page.getByRole("button", { name: "下一步", exact: true }).first().click();
    await next();
    await page.locator("#hb-code-total").fill("20");
    await page.locator("#hb-code-total").press("Enter");
    await next();
    await page.locator("#hb-title").fill("凭证验收");
    const [save] = await Promise.all([
      page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === "/api/activities" &&
          r.request().method() === "POST",
      ),
      page.getByRole("button", { name: "保存并去支付" }).first().click(),
    ]);
    expect(save.status(), (await save.text()).slice(0, 200)).toBe(200);
    const original = save.request().postDataJSON().activity;
    const draft = (await save.json()).activity;
    const bad = await owner.post("/api/activities", {
      requestId: randomUUID(),
      activity: {
        ...original,
        judge: { ...original.judge, judgeId: randomUUID() },
      },
    });
    expect(bad.status(), await bad.text()).toBe(400);
    const more = await owner.post("/api/activities", {
      requestId: randomUUID(),
      activity: { ...original, title: "另一个矿洞" },
    });
    expect(more.status(), (await more.text()).slice(0, 160)).toBe(200);
    const pendingDraft = (await more.json()).activity;
    const other = pendingDraft.id;
    const id = draft.id;
    const path = `/api/me/activities/${id}`;
    const pay = `${path}/fpc/pay?version=${draft.version}`;
    const open = () => owner.post(`${path}/open`, { version: draft.version });
    expect((await open()).status()).toBe(409);
    expect((await first.post(pay)).status()).toBe(404);
    expect((await owner.post(pay)).status()).toBe(200);
    expect((await open()).status()).toBe(200);
    const info = await (await owner.req.get(`/api/hongbao/${id}`)).json();
    expect(info).toMatchObject({
      id,
      sender: String(owner.user.fishpiId),
      unit: "FPC",
      units: { pool: 20 },
    });
    const pool = async () => (await owner.req.get(`${path}/fpc`)).json();
    const enter = async (player: typeof owner) => {
      const { nonce } = await (
        await request.get(`${gameOrigin}/v3/api/nonce?hb=${id}`)
      ).json();
      const identity = await player.post(
        `/api/activities/${id}/page-identity`,
        { nonce },
      );
      expect(identity.status(), await identity.text()).toBe(200);
      const { token } = await identity.json();
      return () =>
        request.post(`${gameOrigin}/v3/api/hello?hb=${id}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
    };
    expect((await (await enter(owner))()).status()).toBe(403);
    const hello = await enter(first);
    expect((await hello()).status()).toBe(200);
    expect((await hello()).status()).toBe(401);
    const claim = (
      player: typeof owner,
      input: string,
      submissionId = randomUUID(),
    ) =>
      player.post(`/api/activities/${id}/claim`, {
        participationMode: "code",
        input,
        submissionId,
      });
    const ticket = {
      hongbao: id,
      openedAt: Date.parse(info.openedAt),
      userId: Number(first.user.fishpiId),
      points: 25,
    };
    const valid = await signLocalKd4Voucher(ticket);
    expect((await claim(owner, valid)).status()).toBe(403);
    const denied = async (
      player: typeof owner,
      input: string,
      reason: string,
    ) => {
      const r = await claim(player, input);
      expect(r.status(), await r.text()).toBe(200);
      expect(await r.json()).toMatchObject({
        result: "judged",
        message: expect.stringContaining(reason),
        moved: { added: "0.00" },
      });
    };
    await denied(second, valid, "不是你的");
    await denied(
      third,
      await signLocalKd4Voucher({
        ...ticket,
        userId: Number(third.user.fishpiId),
        hongbao: other,
      }),
      "不是这个红包",
    );
    await denied(
      fourth,
      await signLocalKd3Voucher({
        ...ticket,
        userId: Number(fourth.user.fishpiId),
      }),
      "缺少红包标识",
    );
    expect(await pool()).toMatchObject({ issued: 0, held: 0 });
    const unique = randomUUID();
    const result = await claim(first, valid, unique);
    expect(result.status(), await result.text()).toBe(200);
    expect(await result.json()).toMatchObject({
      result: "judged",
      settled: { claim: { amount: "20.00" } },
    });
    const replay = await claim(first, valid, unique);
    expect((await replay.json()).settled.claim.id).toBe(
      (await result.json()).settled.claim.id,
    );
    const again = await claim(first, valid);
    expect(await again.json()).toMatchObject({ result: "already_claimed" });
    await expect
      .poll(pool, { timeout: 20000 })
      .toMatchObject({ issued: 20, held: 0, settling: false });
    const close = await owner.post(`${path}/fpc/refund`);
    expect(await close.json()).toMatchObject({
      status: "closed",
      amount: 20,
      refunded: 0,
      issued: 20,
    });

    // The sandbox loses the initial receipt for a 13-point issue. Even after
    // ending this game, its unconfirmed payout must block a premature refund.
    const pendingPath = `/api/me/activities/${other}`;
    expect(
      (
        await owner.post(
          `${pendingPath}/fpc/pay?version=${pendingDraft.version}`,
        )
      ).status(),
    ).toBe(200);
    expect(
      (
        await owner.post(`${pendingPath}/open`, {
          version: pendingDraft.version,
        })
      ).status(),
    ).toBe(200);
    const otherInfo = await (
      await owner.req.get(`/api/hongbao/${other}`)
    ).json();
    const holdTicket = await signLocalKd4Voucher({
      ...ticket,
      hongbao: other,
      openedAt: Date.parse(otherInfo.openedAt),
      points: 13,
    });
    const { attemptCooldown } = await result.json();
    if (attemptCooldown)
      await page.waitForTimeout(
        Math.max(0, attemptCooldown.nextAllowedAt - attemptCooldown.serverTime),
      );
    const taken = await first.post(`/api/activities/${other}/claim`, {
      participationMode: "code",
      input: holdTicket,
      submissionId: randomUUID(),
    });
    expect(await taken.json()).toMatchObject({
      result: "judged",
      settled: { claim: { amount: "13.00" } },
    });
    const { activity } = await (await owner.req.get(pendingPath)).json();
    expect(
      (
        await owner.post(`${pendingPath}/end`, { version: activity.version })
      ).status(),
    ).toBe(200);
    const pendingPool = async () =>
      (await owner.req.get(`${pendingPath}/fpc`)).json();
    expect(await pendingPool()).toMatchObject({
      status: "funded",
      held: 13,
      refunded: 0,
    });
    expect((await owner.post(`${pendingPath}/fpc/refund`)).status()).toBe(409);
    const tooLate = await second.post(`/api/activities/${other}/claim`, {
      participationMode: "code",
      submissionId: randomUUID(),
      input: await signLocalKd4Voucher({
        ...ticket,
        hongbao: other,
        openedAt: Date.parse(otherInfo.openedAt),
        userId: Number(second.user.fishpiId),
        points: 1,
      }),
    });
    expect(await tooLate.json()).toMatchObject({ result: "ended" });
    await owner.post(`${pendingPath}/fpc/reconcile`);
    await expect
      .poll(pendingPool, { timeout: 20000 })
      .toMatchObject({ issued: 13, held: 0, settling: false });
    expect((await owner.post(`${pendingPath}/fpc/refund`)).status()).toBe(503);
    expect(
      await (await owner.post(`${pendingPath}/fpc/refund`)).json(),
    ).toMatchObject({ status: "refunded", refunded: 7, issued: 13 });
  } finally {
    await Promise.all(
      [owner, first, second, third, fourth].map((p) => p.context.close()),
    );
  }
});
