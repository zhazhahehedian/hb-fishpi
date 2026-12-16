# 鱼排红包站（hb-fishpi）

面向摸鱼派（FishPi）社区的互动红包与小游戏平台，基于开源项目 [LeUKi/hb](https://github.com/LeUKi/hb) 改造，接入了 **FishPi OpenID 登录**、**FPC 积分收银台出资/发奖**，以及结合 [LeUKi/kddb](https://github.com/LeUKi/kddb) 改造的多人实时挖宝玩法 **「矿洞夺宝」**。

- 线上地址：<https://hb.sn0w.icu>
- 详细接入与运维记录：[docs/fishpi.md](docs/fishpi.md)

## 相对上游的主要改造

- **鱼排身份接入**：只申请 `profile.read`，以 `fishpi` + 数字 OID 作为联合身份，改名不重复领，不保存上游令牌（[`apps/api/src/fishpi/openid.ts`](apps/api/src/fishpi/openid.ts)、[`apps/api/src/auth/oauth.ts`](apps/api/src/auth/oauth.ts)）。
- **FPC 整数积分收银台与发奖**：接入 `credit.yuis.cc` 商户下单、异步通知验签、防重放与单向发分租约；通过数据库迁移 [`0079`](apps/api/migrations/0079_fishpi_orders.sql)–[`0082`](apps/api/migrations/0082_fishpi_mine_public.sql) 的触发器强制保证发分总额不超过实付额度、收到退款信号立即冻结新发放（[`apps/api/src/fishpi/credit.ts`](apps/api/src/fishpi/credit.ts)、[`apps/api/src/fishpi/orders.ts`](apps/api/src/fishpi/orders.ts)、[`apps/api/src/points/funding.ts`](apps/api/src/points/funding.ts)）。
- **矿洞夺宝深度适配**：
  - 使用绑定红包 ID 与开放时间的 P-256 签名 `kd4` 凭证，防止跨红包或同毫秒重放（[`deploy/fishpi/mine-judge.mjs`](deploy/fishpi/mine-judge.mjs)）。
  - **0.1 FPC 局内粒度 + 两层确定性概率取整**：在不改动整数 FPC 发分协议的前提下，局内按 `0.1 FPC` 精细记分并结合饱和有效次数公式自动校准单价（默认 500 FPC / 20 人 / 初始 99 镐 / 3 秒间隔 / 60 秒苦力怕）；局内百分比扣分（TNT、末影水晶、中毒、苦力怕、监守者）与最终整数结算尾数均使用同种子可重放的概率取整，且严格保证总签发永不超发。
  - **分级开放开关（`FISHPI_MINE_SCOPE`）**：支持 `self`（仅管理员验收）、`group`（管理员出资群测）与 `public`（全社区登录用户均可发包，含发起人在内的所有社区用户均可挖矿领取，公开矿洞进入广场）。
- **单机一体化运行**：通过 [`deploy/fishpi/checkout-server.mjs`](deploy/fishpi/checkout-server.mjs) 在单机回环地址拉起 Web、API、Game 三个 Miniflare Worker（含 D1、Durable Objects 与队列），配合 Caddy 反代与严格路由白名单提供服务，免去公网多服务编排。

## 目录结构

```text
apps/web            网页与网关 Worker（React、Vite、TanStack Router/Query、Jotai、Tailwind）
apps/api            接口 Worker、鱼排适配与 D1 迁移（apps/api/migrations）
packages/contracts  前后端共享 Zod 契约与金额工具
deploy/fishpi       单机生产/验收入口、systemd 单元、Caddy 配置与矿洞判定器/规则打包插件
kit                 附带网页与代码判定红包开发包（含独立游戏示例 kit/examples/game-service）
e2e                 Playwright 端到端与鱼排/矿洞验收测试
scripts             本地开发与运维脚本
docs                设计文档与鱼排接入记录（docs/fishpi.md）
```

## 本地开发与试玩

需要 **Bun 1.3.13**（见 `.bun-version`）和 **Node 22.20.0**（见 `.node-version`）。

```bash
bun install --frozen-lockfile
```

### 1. 鱼排本地沙箱模式（无需真实凭据）

```powershell
# Windows（自动使用仓库本地工具链）
pwsh -File scripts/dev-local.ps1
```

打开 <http://127.0.0.1:4215/__local/full-app> 选择模拟鱼排账号登录，可完整体验出资、领取、对账与退款流程。加 `-Legacy` 可切回原站 4195 端口。

### 2. 联调矿洞夺宝

将改造后的游戏仓库 `kddb-fishpi` 放在本仓库同级目录（`../kddb-fishpi`），在游戏仓库根目录与 `page/frontend` 各执行一次 `npm ci` 后运行：

```powershell
pwsh -File scripts/dev-local.ps1 -Mine
```

会同时启动 `4255` 红包站与 `8795` 游戏站。如需启用 Minecraft 1.21.4 原版贴图与音效，请按上游 `kddb` 的 `docs/MINECRAFT_ASSETS.md` 在游戏仓库运行 `npm run assets`（需 `ffmpeg`）从官方源拉取校验，本仓库不直接分发 Mojang 美术与音频素材。

## 常用测试与检查命令

| 命令 | 说明 |
| --- | --- |
| `bun run typecheck` | 全仓 TypeScript 类型检查（含 contracts 构建与 Worker 类型生成） |
| `bun run lint` / `bun run format` | Biome 代码检查 / 格式化 |
| `bun run --cwd apps/api test test/fishpi.test.ts test/fishpi-checkout.test.ts` | 鱼排登录、收银台、发分与 `public` 矿洞模式 API 单测 |
| `bun run test:e2e:fishpi` | 鱼排红包流程端到端浏览器验收 |
| `bun run test:e2e:kddb` | 矿洞夺宝双人实玩与异常路径端到端验收 |

## 欢迎共建与接入新小游戏

这个红包平台的底座原生支持「**附带网页 + 代码判定器**」架构，**矿洞夺宝**只是第一个接入的互动小游戏。非常欢迎摸鱼派的开发者查看改造方式、提 Issue / PR，或者一起接入更多新小游戏（例如扫雷、翻牌配对、接龙、抽奖转盘等）：

- 架构与开发指南：[kit/AGENTS.md](kit/AGENTS.md)、[docs/kit-game-guide-design.md](docs/kit-game-guide-design.md)、[docs/programmable-hongbao-design.md](docs/programmable-hongbao-design.md)
- 独立小游戏服务端模板：[kit/examples/game-service](kit/examples/game-service)
- 鱼排接入边界与单机部署说明：[docs/fishpi.md](docs/fishpi.md)

基本接入思路很简单：
1. 小游戏前端通过附带网页 SDK（`hb.ready` / `hb.identity` / `hb.submit`）向红包站换取签名身份；
2. 游戏服务端维护房间状态并计算玩家得分，结算时用私钥签发绑定红包 ID、开放时间、用户 ID 与整数 FPC 金额的凭证；
3. 红包站内的判定器只需验证凭证签名与归属，由平台统一走防超发账本与鱼排发分队列发放积分。

## 致谢与许可证

- **上游项目**：诚挚感谢 [LeUKi/hb](https://github.com/LeUKi/hb) 与 [LeUKi/kddb](https://github.com/LeUKi/kddb) 提供的优秀开源底座与游戏设计。
- **版权声明**：本项目与 Mojang、Microsoft 及 Minecraft 无官方关联；仓库代码不包含任何 Minecraft 原版素材文件。
- **开源协议**：沿用上游 [GNU Affero General Public License v3.0 或更高版本](LICENSE)（AGPL-3.0-or-later）。
