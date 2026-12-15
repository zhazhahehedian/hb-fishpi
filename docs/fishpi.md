# 摸鱼派红包站接入计划

首期由一个发起人出资，玩家免费挖矿，每人最多结算一次。以下以 500 FPC 举例，金额由发起人设置。多人合资和付费入场留待以后讨论。

## 2026-12-15 接口核对与本地进展

[FishPi Credit 公告](https://fishpi.cn/article/1783302732604)指向 credit.yuis.cc。[商户文档](https://credit.yuis.cc/docs/merchant/)把积分写作 **FPC**。本次按这个系统理解需求中的 FDC，数据库、接口和界面统一用 FPC。没有验证其他名为 FDC 的服务。

| 环节 | 原站实现 | 鱼排接入 |
| --- | --- | --- |
| 登录 | Connect 授权码换令牌，再取用户资料 | [FishPi OpenID](https://fishpi.cn/article/1782119519493) 只请求 profile.read。服务端校验一次性状态、浏览器 Cookie、回调地址和签名字段，向固定的 /openid/verify 提交 JSON，解析纯文本，再用 Bearer 请求 /openid/user/profile。校验身份 URL 与 userId 相符，不保存上游令牌。 |
| 出资 | 商户直发不预扣。站内余额转入另走 /epay/pay/submit.php | POST /api/v1/merchant/orders，JSON 携带 app_id、app_secret、merchant_order_no、payer_oid 和整数 amount。正式流程会返回收银台链接。当前模拟收银台仅由作者确认。 |
| 支付结果 | [LDC 适配器](../apps/api/src/payments/real-protocol.ts)通过 /epay/api.php 按 out_trade_no 查单 | GET 通知验 MD5，核对应用、商户单号、平台单号、金额和状态。前端跳回不作为证据。消费单有平台留存，必须另有可分配额度证明。 |
| 发奖 | POST /lpay/distribute，Basic 认证，数字 ID 和用户名，金额可精确到分 | POST /api/v1/merchant/point-issues，应用密钥和 recipient_username，正整数 FPC。单独审核，回执需同时匹配收款人、金额、平台单号、success 与 completed。 |
| 查单和退款 | 商户直发没有托管余款，站内余额解锁只改站内账 | [公开目录](https://credit.yuis.cc/docs/api/)列出商户订单列表，收银台查询依赖用户登录。未确认商户服务端按发奖单号查单、发起原单部分退款的契约。退款通知没有本次退款金额，不能据此结算。 |

### 体验鱼排模式

1. Windows 在仓库根目录运行 `pwsh -File scripts/dev-local.ps1`，进入[模拟账号页](http://127.0.0.1:4215/__local/full-app)。原站入口保留在 4195，可用 `-Legacy` 启动。两套站点的登录 Cookie 与数据库分开。模拟账号页只在本机使用。
2. 用作者账号[发红包](http://127.0.0.1:4215/new)，选择拼手气、固定均分或自定义金额，保存并去支付。在红包页核对金额，点「模拟支付并开放」。普通红包支持口令或直接领取。矿洞夺宝使用下方独立启动命令。
3. 用另一个浏览器配置文件选领取者，打开作者分享的链接。参与者免费，发起人不能自领。作者可提前结束，待所有发奖完成后点「原单退回」退还余款。全部领完时点「完成结算」，不产生退款单。付款后开放失败时也可从草稿继续开放或全额退款。
4. 体验数据保存在 `.wrangler/fishpi-local`。发奖遇到未确认结果先保留占用。重启后如有搁置任务，可在作者页点「核对原单」，未到期租约需等到期。核对不到的单保留给人工复核。

### 实现边界

- [登录](../apps/api/src/fishpi/openid.ts)由 API Worker 的 `AUTH_PROVIDER=fishpi` 选择，配合 `APP_ORIGIN` 和独立的 `ADMIN_FISHPI_IDS`。未设置登录方式的旧环境沿用 Connect。正式身份接入应使用独立数据库，保持生产密钥和开发数据隔离。当前验收使用模拟身份，尚未用真实 FishPi 账号授权。
- [出资订单](../apps/api/src/fishpi/orders.ts)按红包 ID 唯一。下单锁定草稿，支付通知仅把 pending 推进到 paid。本地模拟器另行证明可分配额度等于面额后，才进入 funded。[0079 迁移](../apps/api/migrations/0079_fishpi_orders.sql)在开包和领取写入时检查出资与余额，每个红包独立核算。金额字段按百分之一保存。
- [支付适配](../apps/api/src/fishpi/credit.ts)只接受回环地址和 sandbox 模式，目标固定为测试域名。[模拟上游](../e2e/full-app/fishpi.mjs)实现下单和发积分的协议样例，额外的 /sandbox/pay、/sandbox/issue-query、/sandbox/refund 都是本地约定。模拟账本按单号去重，不代表真实鱼排账户有余额或代发权限。生产环境没有真实扣款开关。
- 退款按可分配额减已确认发放额计算。存在未决发奖时拒绝结算。退款失败停在 refunding，重试沿用同一退款单号，核对原订单和退款金额后才进入 refunded。余额为零直接 closed。
- 独立浏览器验收运行 `bun run test:e2e:fishpi`，使用 4225–4228 和临时数据库。覆盖重复付款、签名篡改、回调重放、改名重复领取、丢失发奖响应、退款失败重试、全额退及耗尽。原站另跑 `bun run test:e2e:full-app`。
- 下一步请运营方提供下文资金流问题的书面规则与测试应用。确认出资、可用额度、发奖、对账和原单退款后，再接正式收银台，并单独验收真实授权与资金流水。矿洞夺宝已接入本地沙箱。

## 原站本地体验

基于 [LeUKi/hb](https://github.com/LeUKi/hb) 的 `6a1b2c2`。当前登录和付款使用完整应用提供的模拟上游，页面仍有 LINUX DO 和 LDC 字样。真实凭证不参与本地体验。不要将本地角色选择页暴露到公网。

- [选择模拟账号](http://127.0.0.1:4195/__local/full-app) 后进入[首页](http://127.0.0.1:4195/)。用两个浏览器配置文件分别选作者和领取者，避免覆盖会话。
- Windows 在仓库根目录运行 `pwsh -File scripts/dev-local.ps1 -Legacy`。脚本优先使用本机为该仓库准备的工具，退出后不改变全局 PATH。若换电脑，按 README 准备 Node 22.20.0、Bun 1.3.13 和锁文件依赖即可直接运行 `bun run dev:full-app`。
- 每次启动构建一次网页。前端改动后重启预览。数据保存在 `.wrangler/full-app-local-experience`。独立验收使用 `bun run test:e2e:full-app`，测试端口为 4193 和 4194，不会使用体验站的业务记录。
- 当前 Windows 副本为该仓库设置了 `core.autocrlf=input`。保留 LF，避免判定器指纹和本地迁移历史散列随换行符改变。初次运行的 CRLF 模拟数据库另存于 `.wrangler/full-app-local-experience-crlf-backup`。
- 本地验证使用现有 Edge 跑完 18 项应用流程。Windows 上类型检查和涉及判定器、登录、链接预览的 121 项工具测试通过。完整工具测试依赖 Python、POSIX 路径和换行规则，在 Ubuntu 22.04 的独立 WSL 副本通过 410 项。两个环境各自安装依赖。

## 矿洞夺宝本地试玩

把 `hb-fishpi` 和 `kddb-fishpi` 放在同一级目录。使用现有 Windows Node 22.20 和 Bun 1.3.13。首次运行时在游戏仓库根目录和 `page/frontend` 各执行一次 `npm ci`。如果官方源连接超时，可用 `npm ci --registry=https://registry.npmmirror.com --ignore-scripts --no-audit --no-fund` 按锁文件安装。

在红包站目录运行下列命令。它构建游戏 v3，启动 4255 的红包站和 8795 的游戏站。4256–4258 供本地服务使用。原有 4195 和 4215 可继续运行。

```powershell
Set-Location E:\workspace\Other\hb-fishpi
pwsh -File scripts/dev-local.ps1 -Mine
```

1. 在[模拟账号页](http://127.0.0.1:4255/__local/full-app)选择作者，进入[发红包](http://127.0.0.1:4255/new)，选择「矿洞夺宝」，填写整数奖池和标题，保存后点「模拟支付并开放」。
2. 用另一个浏览器配置文件选择领取者，打开分享链接，点「打开」和「允许」。玩家点格子免费挖矿，点「见好就收」后确认领取。每个账号每个红包只能结算一次，发起人不能自领。
3. 作者可提前结束。玩家应在结束前提交领取，游戏里尚未提交的分数会作废。已提交的奖励须等判定和发奖完成。若有待核对的付款，可点「核对原单」。之后点「原单退回」或「完成结算」。

两个站点使用模拟账号、本地密钥、固定地图种子和模拟积分。红包数据保存在 `.wrangler/fishpi-local-4255`。游戏端使用 `game/.wrangler/fishpi-state`，本地预览使用原创矿石、道具图标及合成音效。构建时部分资源地址由运行中的游戏 Worker 解析。预览不生成线上发布目录。

### 通过 SSH 验收矿洞

在服务器上使用独立目录、Linux 依赖和非特权用户启动沙箱。两个仓库仍为相邻目录。运行 `HB_MINE_PORT_OFFSET=100 node scripts/dev-mine.mjs` 后，红包页、验证码和游戏页分别监听回环地址的 4355、4358 和 8895 端口。红包数据在 `.wrangler/fishpi-local-4355`。游戏数据目录不随端口变化，多套实例要分开目录。

本机通过现有 SSH 连接转发同号端口。将下方的 `preview-host` 换成自己的 SSH 目标。控制接口 4356 和内部服务 4357 留在服务器。沙箱包含模拟登录、签名和积分接口，不要接入公网反向代理，也不要配置真实密钥。

```powershell
ssh -N -C -o ExitOnForwardFailure=yes -L 127.0.0.1:4355:127.0.0.1:4355 -L 127.0.0.1:4358:127.0.0.1:4358 -L 127.0.0.1:8895:127.0.0.1:8895 preview-host
```

隧道建立后打开[服务器模拟账号页](http://127.0.0.1:4355/__local/full-app)。同一浏览器配置中的 Cookie 可以跨端口，测试服务器和本机时请分开浏览器配置。

### 校验和退款

- 鱼排模式下，代码红包只接受配置的内置矿洞判定器及其精选版本。沙箱将约定的 HTTPS 页面别名映射至指定的本机游戏页。游戏通过 `hb.identity` 交换带一次性随机数的签名身份。
- FPC 游戏端用 P-256 签发 `kd4` 凭证。判定器核验红包 ID、开放毫秒、玩家、金额及签名。即使两个红包同毫秒开放，也不能互用凭证。原站旧版游戏仍使用原有协议。
- [退款接口](../apps/api/src/fishpi/orders.ts)在原单进入退款状态前，检查待处理提交、待结算奖励、未完成的玩家结算与未确认的发奖。原单可退余额等于已分配额度减去确认发放额。付款超时后先查单，重复请求使用同一退款单号。
- [双人实玩测试](../e2e/full-app/kddb-players.e2e.ts)验证桌面和手机宽度的玩家共享地图，1000 FPC 出资，两人各到账 3 FPC，退回 994 FPC。[异常路径测试](../e2e/full-app/kddb.e2e.ts)覆盖非管理员出资、自领、身份重放、同毫秒跨红包、旧凭证、跨玩家、重复领取、奖池耗尽、过期提交和丢失付款回执。

### 回归命令

先用上面的命令构建 v3，再在红包站根目录运行以下测试。矿洞验收用独立端口 4235–4238、8798 和临时数据库。

```powershell
bun run --cwd apps/api test test/fishpi.test.ts
bun run test:e2e:fishpi
bun run test:e2e:kddb
bun run typecheck
```

游戏仓库也可以单独运行 `node cli/test.mjs`、`node cli/check.mjs` 和 `node --test game/test/rules.test.mjs game/test/worker.test.mjs`。如需分开启动两个服务，在红包仓库运行 `pwsh -File scripts/dev-local.ps1`，在游戏仓库运行 `pwsh -File scripts/dev-fishpi.ps1 -Rebuild`，默认端口分别为 4215 和 8788。


## 鱼排应用登记

| 字段 | 登记值 |
| --- | --- |
| 名称 | 鱼排红包 |
| 主页 | `https://hb.sn0w.icu/` |
| 通知 | `https://hb.sn0w.icu/api/fishpi/notify` |
| 返回 | `https://hb.sn0w.icu/fishpi/return` |
| 限本人付款 | 建议开启，发起人的鱼排 OID 对应订单的 `payer_oid` |

[内测期的公网配置](../deploy/fishpi/registration.Caddyfile)只展示应用介绍。支付返回页丢弃查询参数并跳转到主页，通知接口暂时返回 503。不能据此确认已付款。正式收款前要切换到完成验签、核单和持久化的服务，在上线环境核对回调和发奖权限。不得反向代理到 SSH 验收沙箱。

## 先确认积分流向

[鱼排商户文档](https://credit.yuis.cc/docs/merchant/)把下单和发积分分开，前者有平台留存和开发者奖励，后者需要单独审核。[接口目录](https://credit.yuis.cc/docs/api/)列有订单列表，尚不能据此认定可用应用密钥按商户单号查询发奖结果。正式收款前向运营方确认以下问题。

1. 允许单个应用为不同发起人代发红包吗？发积分从哪个账户、额度扣减，是否有日限额、手续费或到账延迟？
2. 发起人付 500 FPC 后，能实际用于奖励的额度是多少？能否冻结和解冻，或部分退还未发金额？原单是否还可能被撤销？
3. 同一应用重复提交同一商户单号会怎样？如何通过服务端查询发放、入账、退款的最终状态？发放中途用户改名，平台如何确定收款人？

若能按发起人授权从其账户逐笔发奖，沿用原站的逐笔扣款，关闭时只释放未用额度。若仅支持平台应用发奖，则需要明确的出资订单、可分配额度和余款处理协议。规则未确认前只用模拟订单，不能把普通消费订单的面额当作可发奖余额，也不能用再次发积分冒充退款。

## 建议改造顺序

| 步骤 | 源码入口 | 主要改动与验收 |
| --- | --- | --- |
| 1. 鱼排身份 | [OAuth](../apps/api/src/auth/oauth.ts)、[会话](../apps/api/src/auth/session.ts)、[管理员](../apps/api/src/admin/authorization.ts) | 按[官方登录说明](https://fishpi.cn/article/1782119519493)只申请 profile.read。服务端校验一次性登录状态、回调地址并调用 /openid/verify，再读取 /openid/user/profile。以 fishpi 和 userId 作为联合身份，userName 用于发放，昵称只作展示。重名不合并，改名不重复领。管理员按鱼排 ID 单独配置，禁用旧信任等级、论坛私信和同名账号授权。 |
| 2. 整数奖池 | [金额契约](../packages/contracts/src/amount.ts)、[开包检查](../apps/api/src/points/funding.ts)、[红包信息](../apps/api/src/activities/hongbao-info.ts) | 复用三方积分的金额和预算逻辑。新增受控的 FPC 来源，避免让普通发起人提供应用密钥。保留原有 LDC、站内余额与 FPC 的账本边界。开包时核对本次和其他未结承诺，余额不足不开放。 |
| 3. 发奖与对账 | [发放任务](../apps/api/src/points/payments.ts)、[发行方调用](../apps/api/src/points/issuer.ts)、[发放适配接口](../apps/api/src/payments/adapter.ts) | 在三方积分任务中增加独立的 FPC 服务端适配，保留任务租约和唯一单号。不要把旧 LDC 商户协议直连鱼排。应用密钥只放服务端。确认出资时验签并核对应用、单号、金额和状态。发奖前核对账号归属，调用 POST /api/v1/merchant/point-issues。核对响应收款人、金额和入账状态。超时或结果不明时保留占用，先查原单，无法确认则人工核对。 |
| 4. 矿洞夺宝 | [身份签发](../apps/api/src/activities/page-identity.ts)、[网页桥接](../apps/web/src/components/shell/page-bridge.ts)、[判定](../apps/api/src/judge/claims.ts) | 保留 hb.ready、hb.identity、hb.submit。游戏仓库需同步调整 SDK 来源、HB_ORIGIN、PAGE_ORIGIN、JUDGE_ID、判定器页面地址与自有签名密钥。检查鱼排 ID 是否满足现有数字长度与精度约束。错用户、错红包、过期和重放凭证都不能付款。 |

### 金额示例

红包站内部按百分之一记账，整数积分在内部使用 `step = 100`。500 FPC 对应 `totalMinor = 50000`。游戏从红包信息读取 `unit = "FPC"`、`step = "1"`、`units.pool = 500`。玩家领 7 时，凭证写 7，站内扣 700，给鱼排的 amount 为 7。支付边界校验正整数及整除条件，拒绝取整。

### 上线前的联调样例

[模拟上游](../e2e/full-app/fishpi.mjs) 已支持鱼排登录、出资、发奖和查单。模拟一个已确认可分配 500 FPC 的红包，两位玩家分别领取 7、13。重复回调、重复领取和并发重试后只有两笔入账，余量 480。若第二笔超时，仍保留这 13 的占用，直到查明结果。覆盖跨账号重复 ID、改名、奖池耗尽、提前结束、退款失败和服务重启后恢复。最终用已审核应用单独验证实际资金流。

## 视觉范围

在 [现有样式](../apps/web/src/styles.css) 上调整背景、窗口、浮层与控件，保留现有组件和红包识别色。正文与金额优先保证对比度，手机、深色模式和减少透明度要各自检查。[Liquid Glass React](https://github.com/rdev/liquid-glass-react) 可用于后续局部折射试验，Safari 和 Firefox 对其折射效果支持有限，首版不引入额外渲染依赖。
