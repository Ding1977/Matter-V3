# @matter/ui-gateway

## Summary

模型网关管理面板与同源管理代理：Host 半边把 DSH webserver 的 `/matter/gateway/*` 转发到回环 `@matter/llm-gateway` 的 `/admin/*`，Client 半边在 Matter 中央面板与侧栏注册「模型网关」页，展示供应商、模型目录、虚拟 Key、用量与余额并支持启停、模型 overlay、签发/吊销 Key 与目录刷新。

## Use this package

构建并安装到 DSH profile：

1. 运行 `pnpm --filter @matter/ui-gateway build`，生成 `lib/index.js`、`lib/client.js` 与声明文件。
2. 在目标 profile 的 `package.json` 或 `node_modules/@matter/ui-gateway` 建立指向本包目录的链接（与 `@matter/ui-matter` 相同做法的 symlink）。
3. 在 profile 的 `~/.dsh/profiles/<profile>/cordis.patch.yml` 追加一个无配置的插入行：

   ```yaml
   - insert:
       - id: ui-gateway
         name: '@matter/ui-gateway'
   ```

4. 重启对应 DSH profile（或 `dsh web` 进程）。Host 半边在存在 `webServer` 时注册 `/matter/gateway` 前缀路由；没有 DSH webserver 的组合（例如单独启动的 `matter-server`）不会注册也不报错。

Host 配置项均在插件行 `config` 下，全部可省略：

| 选项 | 默认值 | 含义 |
|---|---|---|
| `gatewayUrl` | `http://127.0.0.1:4320` | 网关管理接口的回环源；只接受 `http`/`https` 且主机为 `127.0.0.1`、`localhost`、`::1` 的无凭据源，其他值回退默认值。 |
| `adminKeyEnv` | `MATTER_GATEWAY_ADMIN_KEY` | 保存网关管理员密钥的环境变量名；请求时读取，非空才向网关追加 `Authorization: Bearer <value>`。仓库与 profile 不写密钥值。 |
| `timeoutMs` | `30000` | 单次代理请求上限（100–120000 ms）；超时返回 504 `gateway_timeout`。 |

Client 通过同源相对路径 `/matter/gateway/*` 访问代理，携带当前页面的 DSH Cookie（`credentials: "include"`）；浏览器从不直连 `127.0.0.1:4320`，也不持有网关管理员密钥。签发虚拟 Key 得到的明文只保存在面板组件的 React state 中，关闭弹窗即丢弃；不写入 `localStorage`、`sessionStorage`、URL、配置或日志。

## Understand the implementation

### 代理契约与白名单

Host 入口 `src/index.ts` 的 `apply(ctx, config)` 用 `ctx.inject(["webServer"], ...)` 注册 `kind: "prefix"`、`path: "/matter/gateway"`、`auth: "required"` 的路由；`src/proxy.ts` 的 `resolveAdminRequest` 只接受下表白名单，其余路径（包括 `/v1/*` 与未知 `/admin/*`）返回 404，方法不匹配返回 405，路径穿越/非法 id/非法 `days` 返回 400：

| 浏览器路径（`/matter/gateway` 后） | 方法 | 网关目标 | 允许的查询参数 |
|---|---|---|---|
| `/overview` | GET | `/admin/overview` | `days` |
| `/usage` | GET | `/admin/usage` | `days` |
| `/balance` | GET | `/admin/balance` | — |
| `/providers` | GET, POST, PATCH | `/admin/providers` | — |
| `/models` | GET, POST, PATCH | `/admin/models` | `provider` |
| `/keys` | GET, POST | `/admin/keys` | — |
| `/keys/<id>` | DELETE | `/admin/keys/<id>` | — |
| `/catalog/refresh` | POST | `/admin/catalog/refresh` | — |

代理不转发浏览器的 `Origin`、`Cookie`、`Authorization`，只向网关发送 `accept: application/json`、可选 `content-type: application/json`、可选管理员 Bearer；请求体上限 256 KiB（超限 413），响应上限 8 MiB。网关不可达映射为 502 `gateway_unreachable`，超时映射为 504 `gateway_timeout`；上游非 2xx 保留状态码与 JSON 错误体，但响应文本中出现的管理员密钥会被替换为 `[redacted]`。所有响应都带 `Cache-Control: no-store`。

### 面板与数据来源

`src/client/index.ts` 注册 `main` key `matter-gateway`、`sidebar.panellist` id `matter-gateway`（order 20，图标复用 DSH `IconApiOutlineRegular`）与 `matterGateway` 双语字典；`GatewayPanel.tsx` 初始并行读取 `/overview?days=1`、`/usage?days=1`、`/balance`，每次变更操作成功后重新读取这三项（因此 `overview` 始终是刷新后的权威视图）。四个标签页：

- **概览 / 供应商**：标题下提供「已启用/已停用/全部」筛选分组（默认选中「已启用」）（各组显示供应商数量，选中组高亮，组内为空时显示对应空态文案）；12 家供应商的 `displayName`、以状态点加文字表示的启用开关（`role="switch"`，`PATCH /providers {provider, enabled}`，启用为绿色状态点加「已启用」、停用为灰色状态点加「已停用」）、凭据缺失警告（ready 不显示徽章，missing 显示「凭据缺失」）、`modelCount`/`availableCount`、`stale`/`lastError`/`lastSyncedAt`、`baseURL` 与 `apiKeyEnv` 变量名（不显示值）、余额窗口列表（列出返回的全部 `windows` 与重置时间，有总额时显示进度条与已用/总额，无总额时显示剩余/已用绝对值；卡片存在窗口时不再重复显示行级重置与「该供应商不提供总额」，该提示只在无窗口且无总额时出现；`windows` 为空但可用时退回汇总，不可用时显示原因而不显示 0），以及页头唯一的「刷新」按钮（`POST /catalog/refresh` 刷新全部目录后重读概览/用量/余额/模型），卡片上不放刷新按钮。余额块标题旁显示 `billingMode` 徽章（`plan` →「套餐」，`payg` →「API 按量」）；用量图表的 viewBox 宽度与最大显示宽度一致，时间/日期坐标标签不随容器放大。点击卡片打开供应商详情弹窗（`Modal` headless，单标题头：供应商名 + 供应商 id 徽章 + 只读状态点文字；不再重复 ID/启用状态行，凭据状态与来源/原因合并成一行；正文用 DSH 键值行（`dl/dt/dd`：标签左、值右、细分隔线）分三组：基本信息（计费类型、凭据、类型、上游地址、凭据变量名）、套餐信息（仅 plan 类型；无套餐数据时只显示一行「上游未提供套餐与订阅信息」，有数据时显示套餐/套餐金额/订阅日期/下次续订/订阅状态）、模型目录（可用模型、最近同步、目录状态、最近错误）；底部操作栏提供「刷新目录」与停用/启用，顶部「关闭」为唯一其它交互，所有键值行只读。不再设「余额」「目录」标签页：余额已在供应商卡片的余额窗口里完整展示，原来目录页的数据并入概览。
- **模型目录**：按 provider 分组、按 ID/名称/别名搜索与 provider 筛选；每行只显示模型名称与弱化 ID，隐藏/阻断合并为一个无文字的 DSH `Switch` 胶囊开关（`role="switch"`，aria-label 与 tooltip 保留），开关与分组头同极性，开=显示、关=隐藏：关闭时 `PATCH /models {provider, model, hidden:true}`（从网关模型列表移除，调用仍可用），开启时写 `{hidden:false, blocked:false}`；有效隐藏状态为 `hidden || blocked`，兼容历史 blocked 数据。悬停或键盘聚焦模型行时由 DSH `Tooltip`（portal）显示 `hidden`/`blocked`/`served`/`selectable`/上下文/最大输出摘要，点击名称打开 DSH `Modal` 详情弹窗（一个隐藏开关与一句说明、`alias` 输入与保存、只读参数）；分组头开关只控制该组是否出现在网关模型列表：checked 为该组全部可见，关闭时对每个模型 `PATCH /models {hidden:true}`，恢复时写 `{hidden:false, blocked:false}`；不写 `blocked:true`，不拒绝调用，也不调用 `PATCH /providers`。供应商启用/停用总控只保留在「概览 / 供应商」页。
- **虚拟 Key**：列表显示 `id`/`agent`/`label`/`allow`/`keyHint`/`createdAt`/`revokedAt`；签发表单解析 `allow`（逗号/空白分隔，仅允许末尾 `*` 或精确模型 ID，留空为 `[]` 全部禁止）后 `POST /keys`，明文只在只读弹窗中显示一次；活跃 Key 可 `DELETE /keys/<id>` 吊销。
- **用量与费用**：`/admin/usage?days=N` 的 `totals`、`firstByte`、按结果码统计的 `byCode`（只显示失败原因：过滤 `ok`，已知失败码用中英标签加次数、未知码保留原文，全成功时不显示该行）、按供应商/模型/Agent 分桶表，以及与统计窗口联动的 SVG 柱状图（今日用 `byHour` 按小时、每 6 小时抽样标注；7/30/90 天用 `byDay` 按天、超过 10 天只标首尾，标题/aria-label/tooltip/锚点随粒度切换）；输入/输出 Token 在统计卡与表格列中统一用紧凑 K/M/B 单位（原数字放在 `title`）；`/admin/balance` 每家余额的 `available`/`reason`/`windows`；费用以整数 micros 精确格式化，缺价保持 `unpriced`，不按 0 计。

`src/client/view-model.ts` 拥有全部纯投影与格式化：overview 归一化、模型分组/过滤与有效隐藏状态/分组隐藏汇总、allow 解析、micros/时长/UTC 时间/额度值格式化、错误脱敏、按小时/按天柱状图比例、失败原因本地化与 token 计数 K/M/B 紧凑格式化；不发请求、不读存储。`GatewayPanel.tsx` 使用 `@deepseek-ai/dsh-client-ui-primitives/client` 的 `Switch`/`Tooltip`/`Button`/`Modal`/`RiskConfirmation`/`SegmentedTabs`/`Toast`：标签页走 `SegmentedTabs`，吊销 Key 先经 `RiskConfirmation` 确认，成功反馈用 `Toast`。首次读取显示骨架屏；读取失败且无数据时显示错误与就地重试按钮。所有可见文案来自 `src/client/locale.ts` 的 `zh`/`en` 字典；`locale/*.json` 只放包元数据。

### 权限与安全边界

- DSH 路由使用 `auth: "required"`，未认证的浏览器请求由 DSH webserver 拒绝；Desktop 经 `dsh-app://app` 协议转发并附带私有 Host Cookie，Web 经同源 Cookie。
- 网关自身的 `/admin/*` 仍只接受回环请求与同源 Origin；代理在服务端发请求时不带 `Origin`，并在配置了 `adminKeyEnv` 时附管理员 Bearer，从而满足网关的回环+Origin 约束。
- 代理不暴露 `/v1/*`、不透传任意管理路径、不使用浏览器传入的 `Origin`/`Cookie`/`Authorization`；错误消息在代理端与面板端都会脱敏 `vk-*`/Bearer/Authorization 片段。
- 管理员密钥只存在于 Host 进程环境变量；虚拟 Key 明文只存在于签发响应与面板弹窗 state，不在任何存储、日志或仓库配置中。

## Model Experience

#### What the model sees

无。本包只提供人工操作的网关管理界面与 Host 代理，不向模型注入提示词、工具或上下文。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 面板只覆盖网关已有 JSON 管理接口；模型 `pinned`/`note` overlay 字段不在表单中（仍可通过 `PATCH /admin/models` 经代理提交），没有批量编辑、分页或虚拟滚动，目录内全部模型以分组列表一次性渲染。
- 用量、余额与费用统一看「模型网关」页；面板不替代 DSH 官方设置页的模型开关与凭据管理。
- 代理依赖 DSH webserver 的 `auth: "required"` 与浏览器同源 Cookie；脱离 DSH 的静态前端无法直接使用该路由。没有 admin key 时仅依赖网关自身的回环+Origin 校验；管理员密钥不轮换、面板不保存。
- 用量窗口选项固定为 1/7/30/90 天；`byModel` 只展示网关返回的前 50 个分桶；余额结果沿用网关 60 秒缓存，刷新按钮不绕过缓存。
