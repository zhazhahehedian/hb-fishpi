# 摸鱼派红包站接入计划

## 2026-12-16 矿洞夺宝小范围群测

每个红包 **1–500 FPC**，由已登记的鱼排管理员出资。本人验收的 1 FPC 矿洞已结束，站内确认领取一次，发放成功一次，无待核对记录。本人订单和早期支付验收单不能转成群测红包。

1. 登录后[创建矿洞](https://hb.sn0w.icu/new)，选择「矿洞夺宝」，填入奖池金额和标题。保存后核对鱼排收银台金额再确认。会扣除真实积分，未领取的余额暂不自动退回。
2. 从收银台回到红包，等待支付通知。显示可开放后点「开放矿洞」，再把链接发给参与者。如已支付，请勿重复下单。
3. 参与者用鱼排账号打开链接，允许游戏使用身份后免费挖矿。点「见好就收」领取，耗尽奖池时自动提交。最终到账以发分回执和[鱼排个人账单](https://credit.yuis.cc/trade/)为准。
4. 发起人可在红包页查看已发和剩余金额。待核对时保留红包链接、订单号和时间，按活动 ID 查询 points_payments 的 out_trade_no、trade_no、recipient_username、amount_minor 和 status。回执不符、连接中断、响应超时和发送租约到期均不重发，先核对原单。

新群测红包默认 500 FPC，选用「钻石 2 倍」，每颗绿宝石 1 FPC、钻石 2 FPC，每人初始 15 次，双铁镐仍可增加 3 次。奖池和初始次数可在付款前调整。「自己定价」和「按奖池分」保留旧版 5 倍钻石规则。所有模式均按整数 FPC 结算。已创建的旧红包不追溯更改。

封面按创建时随机生成的 UUID v4 最低位选定，虎头帽和牛奶蛙各占一半概率。已有红包沿用相同规则，刷新和换账号不改变封面。创建前展示示意图。

### 群测配置

- 服务器 /etc/hb-fpc/limits 设置 FISHPI_MINE_SCOPE=group、FISHPI_CHECKOUT_MAX_FPC=500。切换模式前确认旧矿洞已结清，无未完成支付、在途或待核对发分。重启 hb-fpc 后另建矿洞，已有订单的 mine_scope 不可更改。
- 群测仍由管理员出资，其他已登录的鱼排账号凭链接免费挖矿，每个红包每人一次，管理员不能自领。内测矿洞不进入广场。链接可以转发，未按群成员名单鉴权。
- 不要启用外部判定器或任意附带网页。只用本站随包构建的 /v3/、独立游戏密钥和固定精选判定器。游戏与红包站同源，网关不向游戏 Worker 转发站点 Cookie。身份与凭证均核对红包和账号，凭证还绑定开放时间及金额。游戏身份仅支持最多 15 位的鱼排数字 ID。
- 清空金额上限可阻止新下单，已有支付链接和在途通知仍需核对。清空矿洞模式同时清空上限可暂停新入局和发分。收到有效退款通知后冻结该单的新领取和发分，已发出请求需人工核对。

### 自动验证

在相邻游戏仓库的 page/frontend 用现有 Node 运行 `node node_modules/vite/bin/vite.js build --config vite.v3.config.ts --mode site`。再按下方单机说明构建本站。以下测试依赖本机 OpenSSL 和浏览器，使用临时证书、独立数据库、临时密钥与拦截的商户响应，不读取真实凭据。

```powershell
node e2e/full-app/mine-checkout.mjs self
node e2e/full-app/mine-checkout.mjs self uncertain
node e2e/full-app/mine-checkout.mjs self refund
node e2e/full-app/mine-checkout.mjs group
```

## 2026-12-16 早期收银台联调记录

鱼排红包已上架，发分权限已开启。早期联调仅接[商户下单、收银台和支付通知](https://credit.yuis.cc/docs/merchant/)。当时付款后红包仍为草稿。原有本地模拟支付继续使用独立数据库和模拟密钥。

### 真实支付验收记录

2026-12-16 14:54:58（北京时间），一笔 1 FPC 的本人支付通过验收。商户后台与站内的商户单号、平台单号和金额一致。鱼排订单显示已完成、已通知，通知日志显示 HTTP 200，响应正文为 `ok`。从收银台点击返回后，浏览器回到原草稿并显示已支付。

| 核对项 | 实测结果 |
| --- | --- |
| 积分去向 | 当前应用分成 0%，订单明细中系统 1 FPC、奖励 0 FPC。通知入账额为 0。 |
| 站内订单 | 仅一笔，状态 `paid`。可分配、已发、已退均为 0，红包未开放。 |
| 验收后 | 已清空单笔限额，服务重启后状态保留。无签名通知返回 400，未登录时带成功参数的返回请求仍只跳转到个人页。 |

### 独立发分验收记录

2026-12-16 15:56（北京时间），商户后台显示发分已开启、付款限本人、分成 0%。在联调站之外向开发者本人的鱼排账号发放一次 1 FPC。发送前单独保存商户单号，未重发。

- `POST /api/v1/merchant/point-issues` 返回 HTTP 201、`code=0`、`status=success`、`settlement_status=completed`，金额为字符串 `1.00`，收款用户名匹配。响应提供平台单号，未回传商户单号或扣款方。[离线回归测试](../apps/api/test/fishpi.test.ts)使用虚构数据复现此格式。
- [个人账单](https://credit.yuis.cc/trade/)的发放单号与回执一致，显示应用积分收入 +1 FPC。余额回到此前支付前的数值。未见同步扣减开发者个人积分的流水。[商户后台](https://credit.yuis.cc/merchant/)仍显示收入 0、原支付单系统留存 1 FPC。
- 发放与付款为两笔独立交易。没有操作退款，原单仍为 `paid`，站内可分配额、领取数和发奖任务数均为 0。这笔 1 FPC 已在站外单独发回，不能再用来开红包。后续启用真实领取时只接纳明确用于发奖的新订单，禁止批量激活历史 `paid` 订单。

### 系统收款与红包限额

据项目方转述，当前所有应用的付款统一进入鱼排系统，本应用免税，维持 0% 开发者分成。实测通知中 `fee_amount` 和 `payee_amount` 均为零，付款总额看 `amount`。发分回执没有提供原支付单的剩余额度，不能假设平台会替应用逐单限制发放。

真实矿洞按以下规则控制额度。

- 仅对明确启用发奖的新订单，校验签名、应用、双单号、付款人绑定和实付金额，确认免税且零分成后以实付金额为发放上限。回调重放不追加额度。出现分成或税费变化时先核对。
- 逐个红包保证已发、在途及结果未明的发放、待结算占用、已退和退款中金额合计不超过实付，且各项不能重复计算。收到退款通知先冻结新发放。出现未决账目时保留占用，核准后再结算。
- 例如发起人支付 500 FPC，玩家收到 7 和 13 FPC，剩余上限为 480 FPC。若第二笔超时，仍占用 13 FPC，不能换单重发。未领余款的退还方式和退款后如何防止重复支付需另行确认。

### 准备独立环境

1. 在仓库根目录执行 `pwsh -File scripts/fishpi-credentials.ps1` 检查本机凭据格式。已被 Git 忽略的 `fdcKey.json` 是两行文本，依次为 App ID 和完整 App Secret。商户后台在「应用密钥 → 查看」中要求先验证安全码。第二行应填写验证后显示的应用密钥。脚本只检查格式，不验证平台是否接受密钥。在独立 PowerShell 会话内执行 `& ./scripts/fishpi-credentials.ps1 -Load` 可将两项载入当前进程环境。仅向鱼排 API Worker 的私密绑定传入这两项。脚本不会发布、写入全局环境或改变支付开关，不在这个会话中运行本地沙箱。
2. 使用鱼排专用数据库和服务绑定，执行至 [0081](../apps/api/migrations/0081_fishpi_mine.sql) 的所有迁移，在该独立库执行一次 [checkout.sql](../deploy/fishpi/checkout.sql) 初始化 FPC。该脚本会开启三方积分总开关，不能对原站数据库执行。不要加载模拟账号、测试判定器或模拟上游。
3. API Worker 配置如下。保留独立的会话加密和口令密钥。鱼排商户后台开启限本人付款，核对下文登记地址。Web Worker 和 API 用同一域名，`/api/*` 与 `/fishpi/return` 都要到达 Worker。通知含签名，网关日志不要记录完整查询串。

| 变量 | 联调值 |
| --- | --- |
| AUTH_PROVIDER | `fishpi` |
| APP_ORIGIN | `https://hb.sn0w.icu` |
| LDC_NETWORK_MODE | `disabled` |
| ADMIN_FISHPI_IDS | 单个鱼排管理员数字 OID，开启矿洞前已在本站登录过 |
| FISHPI_MINE_SCOPE | 留空只验收收银台，self 仅本人，group 允许他人领取 |
| FISHPI_APP_ID、FISHPI_APP_SECRET | 与已上架应用匹配的服务端绑定 |
| FISHPI_CREDIT_MODE | `checkout` |
| FISHPI_CHECKOUT_MAX_FPC | 初始留空，允许验签但禁止进入收银台。确认准备就绪后可设置正整数单笔上限，首次建议 `1` |

### 联调验收

- 先验证 `GET /api/fishpi/notify` 缺少签名返回 400，未登录访问 `/fishpi/return?status=success` 返回 303 到 `/me`。2026-12-16 已从登记页切换到联调站，两个探测结果符合预期。已通过真实鱼排 OpenID 登录，商户后台已上架、限本人付款。
- 管理员经鱼排 OpenID 登录，保存整数金额草稿，核对金额和扣款提示后进入收银台。服务端只向 `https://credit.yuis.cc/api/v1/merchant/orders` 发送下单请求。仅接受下单响应中与平台单号一致的 `credit.yuis.cc` 或文档示例域名 `credit.yuimeta.com` 的 HTTPS 收银台链接。有效期内重复操作复用原单。
- 返回页忽略查询参数，用短期 Cookie 和当前付款人身份定位草稿。成功通知需验签并匹配应用、双单号、付款人绑定与金额。仅新矿洞订单在零税费且零开发者分成时进入 funded，以实付金额为发奖上限。普通验收单停在 paid。
- 如需暂停，清空 `FISHPI_CHECKOUT_MAX_FPC`，保留模式和密钥以接收在途通知。已发出的链接在平台仍可能有效。超时、回执异常或链接过期时不自动重建订单，请用页面商户单号核对后台。收到明确的参数或凭据拒绝后才释放未生成平台单号的下单占用。
- 自动测试使用虚构凭据和拦截的上游响应。执行 `bun run --cwd apps/api test test/fishpi.test.ts test/fishpi-checkout.test.ts` 和 `bun run test:e2e:fishpi`，不会消耗真实积分。

### 单机联调站

- [服务入口](../deploy/fishpi/checkout-server.mjs)运行独立的 Web、API 和游戏 Worker，Miniflare 仅监听回环地址。[Caddy 站点](../deploy/fishpi/checkout.Caddyfile)只允许同源嵌入 /v3/，通过现有网桥访问受限的 HTTP 服务。
- 使用服务器独立的 Linux 依赖。KDDB_ROOT 指向游戏目录，默认为相邻的 kddb-fishpi。先构建游戏 v3，再在应用根目录运行 `node deploy/fishpi/checkout-server.mjs --build`。在 apps/web 用 vite.full-app.config.ts 构建网页，HB_FULL_APP_OUTPUT_DIR 设为应用根目录下的 .wrangler/fpc-build/client 绝对路径。服务启动时检查迁移历史和结构，只在新库初始化 FPC。
- [服务单元](../deploy/fishpi/hb-fpc.service)的 WorkingDirectory 和 ExecStart 按实际发布目录设置。商户、加密、摘要和游戏凭据由 systemd 加载。首次以 root 执行 `node deploy/fishpi/generate-mine.mjs /etc/hb-fpc/mine` 创建身份签名、领取签名及票据密钥，不覆盖已有文件。数据在 /var/lib/hb-fpc/data。敏感文件置于应用目录外，属主 root，权限 0600。
- 网关仅放行必要操作，禁止对公网暴露测试身份、上游模拟、管理接口和直接发分入口。发奖经数据库预留与队列执行。
- 改动前备份站点配置和独立数据库。回滚反代时先确认没有未完成的付款，保留数据库及密钥供核单。原[登记页](../deploy/fishpi/registration.Caddyfile)只用于展示，不能接收支付通知。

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

- [登录](../apps/api/src/fishpi/openid.ts)由 API Worker 的 `AUTH_PROVIDER=fishpi` 选择，配合 `APP_ORIGIN` 和独立的 `ADMIN_FISHPI_IDS`。未设置登录方式的旧环境沿用 Connect。正式身份接入应使用独立数据库，保持生产密钥和开发数据隔离。此节为 12 月 15 日模拟环境记录，真实验收见文首。
- [出资订单](../apps/api/src/fishpi/orders.ts)按红包 ID 唯一。下单锁定草稿，支付通知仅把 pending 推进到 paid。本地模拟器另行证明可分配额度等于面额后，才进入 funded。[0079 迁移](../apps/api/migrations/0079_fishpi_orders.sql)在开包和领取写入时检查出资与余额，每个红包独立核算。金额字段按百分之一保存。
- [支付适配](../apps/api/src/fishpi/credit.ts)的 sandbox 模式只接受回环地址，目标固定为测试域名。[模拟上游](../e2e/full-app/fishpi.mjs)实现下单和发积分的协议样例，额外的 /sandbox/pay、/sandbox/issue-query、/sandbox/refund 都是本地约定。模拟账本按单号去重，不代表真实鱼排账户有余额或代发权限。
- 退款按可分配额减已确认发放额计算。存在未决发奖时拒绝结算。退款失败停在 refunding，重试沿用同一退款单号，核对原订单和退款金额后才进入 refunded。余额为零直接 closed。
- 独立浏览器验收运行 `bun run test:e2e:fishpi`，使用 4225–4228 和临时数据库。覆盖重复付款、签名篡改、回调重放、改名重复领取、丢失发奖响应、退款失败重试、全额退及耗尽。原站另跑 `bun run test:e2e:full-app`。
- 正式开放领取前，仍需确认出资、可用额度、发奖、对账和原单退款规则，并单独验收真实授权与资金流水。矿洞夺宝已接入本地沙箱。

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

[原登记页](../deploy/fishpi/registration.Caddyfile)只展示应用介绍，已切换到上面的单机内测服务。不得反向代理到 SSH 验收沙箱。

## 正式开放前的核对项

[鱼排商户文档](https://credit.yuis.cc/docs/merchant/)把下单和发积分分开，前者有平台留存和开发者奖励，后者需要单独审核。[接口目录](https://credit.yuis.cc/docs/api/)列有订单列表，尚不能据此认定可用应用密钥按商户单号查询发奖结果。正式收款前向运营方确认以下问题。

1. 系统统一收款后，代发是否有单笔或每日限额、到账延迟？平台是否另有应用额度限制？
2. 未发金额能否按原单部分退回？已发放部分奖励后，原单是否还可能被整单退款或撤销？
3. 同一应用重复提交同一商户单号会怎样？如何通过服务端查询发放、入账、退款的最终状态？发放中途用户改名，平台如何确定收款人？

真实自动发奖仅对指定矿洞订单生效。原单退款目前只在沙箱可用，不用发积分冒充退款。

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
