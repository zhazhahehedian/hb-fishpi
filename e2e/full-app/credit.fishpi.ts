import { randomUUID } from "node:crypto";
import { type Browser, expect, test } from "@playwright/test";
import {
  emptyActivityInput,
  encodeActivityEmoji,
  FPC_SYSTEM_ID,
} from "../../packages/contracts/src";
import { mockNotification } from "./fishpi.mjs";

const origin = "http://127.0.0.1:4225";
async function login(browser: Browser, role: string) {
  const context = await browser.newContext({ baseURL: origin });
  const req = context.request;
  await req.get(`/__local/full-app/login?role=${role}`);
  const session = await (await req.get("/api/session")).json();
  expect(session.user?.fishpiId, JSON.stringify(session)).toBeTruthy();
  const headers = { Origin: origin, "X-CSRF-Token": session.csrfToken };
  return {
    context,
    req,
    user: session.user,
    post: (url: string, data: object = {}) => req.post(url, { headers, data }),
  };
}

test("鱼排出资 500，领取 7 和 13，查回丢失的响应，退款 480", async ({
  browser,
  request,
}) => {
  const author = await login(browser, "author");
  expect(author.user.isAdmin).toBe(true);
  const first = await login(browser, "recipient");
  const second = await login(browser, "recipient2");
  const create = await author.post("/api/activities", {
    requestId: randomUUID(),
    activity: {
      ...emptyActivityInput(),
      title: "鱼排联调",
      funding: "points",
      pointsSystemId: FPC_SYSTEM_ID,
      participationMode: "direct",
      deadline: { mode: "duration", value: 1, unit: "days" },
      money: { mode: "custom", amounts: ["7.00", "13.00", "480.00"] },
    },
  });
  expect(create.status(), await create.text()).toBe(200);
  const {
    activity: { id, version },
  } = await create.json();
  const path = `/api/me/activities/${id}`;
  const pool = async () => (await author.req.get(`${path}/fpc`)).json();
  const pay = `${path}/fpc/pay?version=${version}`;
  expect((await first.post(pay)).status()).toBe(404);
  expect((await author.post(`${path}/open`, { version })).status()).toBe(409);
  const payments = await Promise.all([author.post(pay), author.post(pay)]);
  for (const result of payments)
    expect(result.status(), await result.text()).toBe(200);
  const state = async () =>
    (await request.get("http://127.0.0.1:4226/state")).json();
  const order = (await state()).credit.find(
    (o: { kind: string; amount: number }) =>
      o.kind === "order" && o.amount === 500,
  );
  const notify = `/api/fishpi/notify?${mockNotification(order)}`;
  expect((await request.get(`${notify}&amount=500`)).status()).toBe(400);
  expect(
    (await request.get(notify.replace("amount=500", "amount=501"))).status(),
  ).toBe(400);
  expect((await request.get(notify)).status()).toBe(200);
  const opened = await author.post(`${path}/open`, { version });
  expect(opened.status(), await opened.text()).toBe(200);
  expect((await author.post(`${path}/fpc/refund`)).status()).toBe(409);
  const claim = (actor: typeof first) =>
    actor.post(`/api/activities/${id}/claim`, {
      participationMode: "direct",
      submissionId: randomUUID(),
    });
  for (const actor of [first, second]) {
    const r = await claim(actor);
    expect(r.status(), await r.text()).toBe(200);
  }
  await expect.poll(async () => (await pool()).issued).toBe(7);
  const renamed = await login(browser, "recipientRenamed");
  expect(renamed.user.id).toBe(first.user.id);
  await claim(renamed);
  const latest = await (await author.req.get(path)).json();
  expect(
    (await state()).claims.filter(
      (r: { activity_id: string }) => r.activity_id === id,
    ),
  ).toHaveLength(2);
  const end = await author.post(`${path}/end`, {
    version: latest.activity.version,
  });
  expect(end.status(), await end.text()).toBe(200);
  expect((await pool()).held).toBeGreaterThan(0);
  expect((await author.post(`${path}/fpc/reconcile`)).status()).toBe(200);
  expect((await author.post(`${path}/fpc/refund`)).status()).toBe(409);
  await expect
    .poll(pool, { timeout: 20000 })
    .toMatchObject({ issued: 20, held: 0 });
  expect((await author.post(`${path}/fpc/refund`)).status()).toBe(503);
  expect((await pool()).status).toBe("refunding");
  const refund = await author.post(`${path}/fpc/refund`);
  expect(await refund.json()).toMatchObject({
    status: "refunded",
    refunded: 480,
    issued: 20,
    amount: 500,
  });
  expect((await author.post(`${path}/fpc/refund`)).status()).toBe(200);
  expect((await request.get(notify)).status()).toBe(200);
  expect((await pool()).status).toBe("refunded");
  const final = await state();
  expect(
    final.credit
      .filter((o: { kind: string }) => o.kind === "issue")
      .map((o: { amount: number }) => o.amount)
      .sort((a: number, b: number) => a - b),
  ).toEqual([7, 13]);
  expect(
    final.credit.filter(
      (o: { kind: string; account: string }) =>
        o.kind === "refund" && o.account === order.trade,
    ),
  ).toHaveLength(1);
  expect(
    final.payouts.find((p: { amount_minor: number }) => p.amount_minor === 1300)
      ?.attempts,
  ).toBe(2);
  const page = await author.context.newPage();
  await page.goto(`/🧧/${encodeActivityEmoji(id)}`);
  await expect(page.getByText("已发 20 FPC，已退 480 FPC")).toBeVisible();
  for (const actor of [author, first, second, renamed])
    await actor.context.close();
});

test("收银台联调的草稿显示真实扣款提醒，付款后仍不开包", async ({
  browser,
}) => {
  const author = await login(browser, "author");
  const create = await author.post("/api/activities", {
    requestId: randomUUID(),
    activity: {
      ...emptyActivityInput(),
      title: "收银台联调界面",
      funding: "points",
      pointsSystemId: FPC_SYSTEM_ID,
      participationMode: "direct",
      deadline: { mode: "duration", value: 1, unit: "days" },
      money: { mode: "fixed", totalAmount: "1.00", count: 1 },
    },
  });
  expect(create.status(), await create.text()).toBe(200);
  const {
    activity: { id },
  } = await create.json();
  const page = await author.context.newPage();
  const path = `/🧧/${encodeActivityEmoji(id)}`;
  const cashier = "https://fishpi-credit.invalid/paying?order_no=001";
  let paid = false;
  const summary = () => ({
    status: paid ? "paid" : "draft",
    amount: 1,
    issued: 0,
    held: 0,
    refunded: 0,
    checkout: {
      limit: 1,
      payee: paid ? 0 : null,
      url: null,
      refundNotified: false,
    },
  });
  await page.route(`**/api/me/activities/${id}/fpc`, (route) =>
    route.fulfill({ json: summary() }),
  );
  await page.route(`**/api/me/activities/${id}/fpc/pay?*`, (route) =>
    route.fulfill({
      json: {
        ...summary(),
        status: "pending",
        checkout: { ...summary().checkout, url: cashier },
      },
    }),
  );
  await page.route("https://fishpi-credit.invalid/**", (route) =>
    route.fulfill({ body: "cashier" }),
  );
  await page.goto(path);
  await expect(page.getByText(/扣除真实积分/)).toBeVisible();
  await page.getByRole("button", { name: "前往鱼排支付 1 FPC" }).click();
  await expect(page).toHaveURL(cashier);
  paid = true;
  await page.goto(path);
  await expect(
    page.getByText("已支付 1 FPC，全部由鱼排系统收取。红包尚未开放。"),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: /模拟支付|继续开放|原单退回|前往鱼排支付/,
    }),
  ).toHaveCount(0);
  await author.context.close();
});

test("从发红包表单进入模拟支付，提前结束后退回全额", async ({ browser }) => {
  const { context } = await login(browser, "author");
  const page = await context.newPage();
  await page.goto("/new");
  await page
    .getByRole("button", { name: /拼手气/ })
    .first()
    .click();
  await page.locator("#hb-random-total").fill("50");
  await page.locator("#hb-random-count").fill("2");
  await page.locator("#hb-random-count").press("Enter");
  await page.getByLabel("口令 1").fill(`鱼排联调${randomUUID().slice(0, 6)}`);
  await page.getByLabel("口令 1").press("Enter");
  await page.locator("#hb-title").fill("鱼排模拟支付");
  await page.getByRole("button", { name: "保存并去支付" }).first().click();
  await page.getByRole("button", { name: "模拟支付 50 FPC 并开放" }).click();
  await page
    .getByRole("button", { name: "提前结束", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "确认结束，停止领取" }).click();
  await page.getByRole("button", { name: "原单退回 50 FPC" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "积分订单尚未确认" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "原单退回 50 FPC" }).click();
  await expect(page.getByText("已发 0 FPC，已退 50 FPC")).toBeVisible();
  await context.close();
});

test("最后一份发完后结算，不创建零元退款", async ({ browser }) => {
  const author = await login(browser, "author");
  const last = await login(browser, "recipient3");
  const create = await author.post("/api/activities", {
    requestId: randomUUID(),
    activity: {
      ...emptyActivityInput(),
      title: "领完即止",
      funding: "points",
      pointsSystemId: FPC_SYSTEM_ID,
      participationMode: "direct",
      deadline: { mode: "duration", value: 1, unit: "days" },
      money: { mode: "fixed", totalAmount: "5.00", count: 1 },
    },
  });
  expect(create.status(), await create.text()).toBe(200);
  const {
    activity: { id, version },
  } = await create.json();
  const path = `/api/me/activities/${id}`;
  const payment = `${path}/fpc/pay?version=${version}`;
  expect(
    (await author.req.post(payment, { headers: { Origin: origin } })).status(),
  ).toBe(403);
  expect((await author.post(payment)).status()).toBe(200);
  expect((await author.post(`${path}/open`, { version })).status()).toBe(200);
  const claim = `/api/activities/${id}/claim`;
  const payload = () => ({
    participationMode: "direct",
    submissionId: randomUUID(),
  });
  expect((await author.post(claim, payload())).status()).toBe(403);
  const submitted = payload();
  const claimed = await last.post(claim, submitted);
  expect(claimed.status(), await claimed.text()).toBe(200);
  await last.post(claim, submitted);
  const received = await last.context.newPage();
  await received.goto(`/🧧/${encodeActivityEmoji(id)}`);
  await expect(
    received.getByRole("status").filter({ hasText: /已领取 5 FPC/ }),
  ).toHaveCount(1);
  await expect(received.getByText("已发放").first()).toBeVisible();
  await expect
    .poll(async () => (await author.req.get(`${path}/fpc`)).json())
    .toMatchObject({ issued: 5, held: 0 });
  const done = await author.post(`${path}/fpc/refund`);
  expect(await done.json()).toMatchObject({
    status: "closed",
    issued: 5,
    refunded: 0,
  });
  await last.context.close();
  await author.context.close();
});
