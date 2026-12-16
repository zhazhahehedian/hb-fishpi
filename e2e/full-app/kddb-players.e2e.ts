import { expect, type FrameLocator, type Page, test } from "@playwright/test";

type Transfer = {
  kind: "order" | "issue" | "refund";
  trade: string;
  account: string;
  amount: number;
  paid: number;
};

function button(root: Page | FrameLocator, name: string) {
  return root.getByRole("button", { name, exact: true }).first();
}

async function practice(page: Page, game: FrameLocator, touch: boolean) {
  const guide = game.getByRole("dialog", { name: "练习", exact: true });
  const cells = guide.locator(".is-focused button.map-cell:enabled");
  const action = (name: string) => guide.getByRole("button", { name, exact: true });
  const shot = async (step: string) => {
    if (process.env.KDDB_SHOTS)
      await page.screenshot({ path: `test-results/mine-${touch ? "phone" : "desktop"}-${step}.png` });
  };
  await expect(guide).toBeVisible();
  await action("关掉音效").click();
  await action("打开音效").click();
  await shot("start");
  await cells.nth(4).click();
  await expect(guide.locator(".guide-score")).toContainText("3 FPC");
  await cells.nth(2).click();
  await action("▶ 移到新卡").click();
  await cells.first().click();
  await expect(guide).toContainText("这次没有损失");
  await cells.first().click();
  await action("望远镜 1").click();
  if (touch) {
    await cells.nth(2).tap();
    await expect(guide.locator(".in-look")).toHaveCount(1);
    await cells.nth(2).tap();
  } else await cells.nth(2).click();
  await expect(guide).toContainText("你看到了钻石");
  await shot("peek");
  await action("见好就收").click();
  await action("取消").click();
  await action("见好就收").click();
  await action("领取").click();
  await expect(guide).toContainText("模拟已领");
  await shot("done");
  await action("开始挖宝").click();
  await expect(game.locator(".earned")).toContainText("0 FPC");
  await button(game, "怎么玩").click();
  await button(game, "练习一下").click();
  await action("关闭练习").click();
  await expect(guide).toHaveCount(0);
}

async function enter(page: Page, link: string, touch = false) {
  await page.goto(link);
  await expect(
    page.getByText("参与免费，奖励发到你的模拟鱼排账号。"),
  ).toBeAttached();
  await expect(
    page.getByText("在矿洞里挖宝，点「见好就收」领取"),
  ).toBeAttached();
  await button(page, "打开").click();
  await button(page, "允许").click();
  const game = page.frameLocator('iframe[src*="/v3/"]').first();
  await button(game, "开挖").click();
  await practice(page, game, touch);
  await expect(game.locator(".earned")).toContainText("FPC");
  return game;
}

// With the local seed and the built-in default rules, A1 and A2 both yield emeralds.
async function dig(game: FrameLocator, cell: string) {
  await game
    .getByRole("button", { name: `${cell}，点按挖开` })
    .first()
    .click();
  await expect(game.locator(".earned")).toContainText("3 FPC");
}

async function collect(game: FrameLocator) {
  await button(game, "见好就收").click();
  await button(game, "领取").click();
  await expect(game.locator(".claim-done")).toBeVisible({ timeout: 20000 });
}

test("矿洞双人实玩，作者出资 1000，两人各到账 3，原单退回 994", async ({
  browser,
  baseURL,
  request,
}) => {
  const ledger = async (): Promise<Transfer[]> =>
    (await (await request.get("http://127.0.0.1:4236/state")).json()).credit;
  const prior = new Set((await ledger()).map((row) => row.trade));
  async function signIn(role: string, width: number) {
    const profile = await browser.newContext({
      baseURL,
      viewport: { width, height: 880 },
      hasTouch: width < 500,
    });
    await profile.request.get(`/__local/full-app/login?role=${role}`);
    return profile.newPage();
  }
  const [owner, desktop, mobile] = await Promise.all([
    signIn("author", 1380),
    signIn("recipient", 1330),
    signIn("recipient2", 414),
  ]);
  try {
    await owner.goto("/new");
    await owner
      .getByRole("button", { name: /矿洞夺宝/ })
      .first()
      .click();
    await expect(owner.getByText(/内置游戏 · 第/).first()).toBeVisible();
    await button(owner, "下一步").click();
    await owner.locator("#hb-code-total").fill("1000");
    await owner.locator("#hb-code-total").press("Enter");
    await button(owner, "下一步").click();
    await owner.locator("#hb-title").fill("双人矿洞");
    await button(owner, "保存并去支付").click();
    await button(owner, "模拟支付 1000 FPC 并开放").click();
    await expect(button(owner, "提前结束")).toBeVisible();
    const [one, two] = await Promise.all([
      enter(desktop, owner.url()),
      enter(mobile, owner.url(), true),
    ]);
    await dig(one, "A1");
    await expect(
      two.locator('.hit-cell.revealed[aria-label^="A1："]').first(),
    ).toBeVisible();
    await dig(two, "A2");
    await Promise.all([collect(one), collect(two)]);
    await expect(owner.getByText(/已发 6 · 待核对 0 · 剩余 994/)).toBeVisible({
      timeout: 20000,
    });
    await button(owner, "提前结束").click();
    await button(owner, "确认结束，停止领取").click();
    const refund = button(owner, "原单退回 994 FPC");
    await refund.click();
    await expect(
      owner.getByRole("alert").filter({ hasText: "积分订单尚未确认" }),
    ).toBeVisible();
    await refund.click();
    await expect(owner.getByText("已发 6 FPC，已退 994 FPC")).toBeVisible();
    const rows = (await ledger()).filter((row) => !prior.has(row.trade));
    expect(rows).toHaveLength(4);
    const order = rows.find((row) => row.kind === "order");
    expect(order).toMatchObject({ amount: 1000, paid: 1, account: "730001" });
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "issue",
          account: "FullAppRecipient",
          amount: 3,
        }),
        expect.objectContaining({
          kind: "issue",
          account: "FullAppSecond",
          amount: 3,
        }),
        expect.objectContaining({
          kind: "refund",
          account: order?.trade,
          amount: 994,
        }),
      ]),
    );
  } finally {
    await Promise.all(
      [owner, desktop, mobile].map((page) => page.context().close()),
    );
  }
});
