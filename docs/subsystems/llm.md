# LLM 域

## 职责

LLM 域负责“模型有什么、服务哪些、用户能选哪些、用了多少、现在什么价”。它不负责请求协议与流式转换：那部分由 `llm-pi-ai` 的适配器边界和外部 pi-ai 运行时承担。

## 类型定义

公开类型各有唯一出处，不在这里抄第二份：

| 类型 | 出处 |
|---|---|
| `CatalogModel`、`CatalogSource`、`LlmModelDirectory`、`providerKeyOf`、`modelKeyOf` | `@dsh/llm-catalog-kit` |
| `PriceBook`、`PriceWindow`、`Promotion`、`PriceQuote`、`quotePrice`、`priceBookWarnings` | `@dsh/llm-pricing` |
| `ProviderState`、`ModelState`、`CatalogOverlay`、`ModelRow`、`ProviderView` | `@dsh/llm-catalog` |
| `UsageRow`、`UsagePoint`、`BalanceRow`、`PlanRow`、`LedgerDashboard` | `@dsh/llm-ledger` |
| `BalanceAdapter`、`BalanceWindow`、`BalanceFetchResult` | `@dsh/llm-balance` |
| `ProviderAccount`、`UsageInput`、`AccountingStore` | `@dsh/llm-accounting` |
| `ProviderCard`、`ModelCard`、`LlmDashboard` | `@dsh/llm-controller` |

键：`providerKeyOf(provider)` 与 `modelKeyOf(provider, model)` 是唯一拼接点；账目、价格册、余额、控制器都复用它们。

## 语义

- **三集合**：`catalog` 是上游成员；`served` 是引擎可执行；`selectable` 是选择器可见。`hidden` 只影响 `selectable`，`blocked` 与 provider 软停用影响 `served`。
- **目录升级**：模型缺席连续两轮成功观测才进入 `gone`；任一适用源失败则本轮不允许 `gone`；空目录不触发 `gone`。
- **价格**：`quotePrice` 应用至多一个峰谷窗口与一个活动；CNY 记账，上游币种保留在 `original`；缺汇率显式标记 `fx-missing`。`refreshPrices` 按调用方顺序取每模型第一份书；目录升级由 `watchCatalogPrices` 触发重拉。
- **使用**：小时桶按 `provider + model + hour + pricingRef + unit` 聚合；写入时固化成本；`(sessionId, seq)` 去重；GC 只删除已 rollup 的小时行。
- **余额**：失败保留上次好数据并标 `stale`；`money` 行必须带币种；同 provider 同时只允许一个 in-flight 刷新。
- **设置面**：读 `LlmController`、写 `LlmAccountingController`；前端只格式化，不计算价格、汇率、命中率或去重。

## 生成的 Cordis API

`llm-catalog`、`llm-accounting`、读/写 controller、pi-ai route 都提供 `apply(ctx, options)`；真实 Cordis `Context` 的 `provide` 已验证发布 `llmCatalog`、`llmAccounting`、`llmAdmin`、`llmAccount`、`llmPiAiRoute`。

`@dsh/llm-controller` 的 Models 设置面是 Typert Remote 服务 `llmModelsAdmin`：`src/remote.ts` 用 `@Remote` 声明 `snapshot`、`setProviderEnabled`、`setModelsEnabled`、`patchOverlay`、`applyServing`、`refreshBalances`，生成器产出 `lib/typert.host.*` 与 `lib/typert.remote-client.*`。Host 入口 `@dsh/llm-controller/host` 以 OpenCode Go 上游 `GET /inference/go/openai/v1/models` 的 `type: "chat"` 条目建立目录，并持久化到 `$DSH_HOME/llm-catalog.json`。启用集合镜像到 `llm-pi-ai` provider 配置：路由固定 `api: openai-completions`、`baseURL: https://opencode.ai/inference/go/openai/v1`，关闭的模型不写入 `models`；全部关闭时移除该 provider 路由，选择器不再显示它；重新开启时从 `$DSH_HOME/llm-provider-profile.json` 恢复原 profile。每次写入后发出 `llm/adapters-updated` 让选择器重载。信息架构为两个标签：`模型` 一页三列展示模型、价格与活动、启用开关，价格与活动同列双行，价格和峰谷标签来自上游 `cost`；`账户与用量` 读取 `https://opencode.ai/zen/go/v1/usage` 的 5 小时、周、月窗口，用柱状图显示已用比例与重置时间；热力图来自本机每 15 分钟记录的用量采样，因为上游只提供当前窗口、没有历史接口。

客户端 `@dsh/ui-settings-models/client` 的 `apply` 注册 `settings.section#models`（order 10），先 `ctx.remote.$mount` 生成的 `llmModelsAdmin` contribution，再通过 `ModelsSectionSource` 读取 provider/model/dashboard 并执行启用、隐藏、阻断、服务重算与余额刷新。桌面构建产物是 `lib/client.js` 的 `__ModuleLoader__` 模块；HTTP source 只在显式传入 `baseUrl` 时作为本地测试桥。供应商是手风琴项：点击标题展开该供应商的模型列表，模型搜索下方的左侧图标按钮重算服务范围；组件只做展示与本地搜索，不计算价格或汇率。

## 已知限制

- 目录、账户与账本提供内存与 JSON 快照两种实现；JSON 实现每次变更重写整份快照，适合小状态，不是高写入存储。
- 五家价格/余额适配器的默认端点可配置，供应商页面改版会使其失效；`pnpm run smoke:live-price` 用 models.dev 真实端点验证价格链路。
- 活动编辑只支持整本价格册替换；没有独立的活动 CRUD。
- 小时账目保留 90 天、日 rollup 24 个月，GC 需要调用方按日触发。
- `llm-pi-ai` 的 `createPiAiRouteAdapter` 包装已安装的 `@earendil-works/pi-ai@1.8.0` 并委托 `stream`；`loadPiAiExecutionModule()` 已由真实模块测试覆盖。OpenCode Go 需要 `sessionId` 选项（`x-opencode-session`）。
- `pnpm run smoke:live-opencode` 用本机 OpenCode Go 凭据验证余额成功路径与真实 DeepSeek 流式调用。
