# 架构地图

> 定位：本项目的**有序地图**。读它了解组成、核心包、主循环、seam 与扩展点；改代码前先读。 不写：类型定义（→ `subsystems/`）、单包细节（→ 包 README）、决策理由（→ Agent Notes）。

## 1. 组成

| 目录 | 作用 |
|---|---|
| `packages/llm/` | LLM 域的契约、目录、价格、账目与适配器 |
| `packages/api/` | 设置面 facade、Matter 控制器与独立数据服务 |
| `packages/client/` | 设置页与账目页的纯视图模型 |
| `apps/web/` | 演示页：供应商卡、模型行、用量热力图 |
| `contracts/`、`compat/` | 既有 provider 契约与兼容快照 |
| `packages/storage/` | 词表、块引擎、存储端口与唯一 SQLite provider |
| `packages/pm/`、`packages/kb/` | 项目、工单与双源文档树 |
| `packages/agent/` | MCP 工具、Agent Channel 与 Worker 适配器 |
| `default-workspace/` | DSH 上游依赖图查询入口，不是运行时 |

## 2. 核心包

按依赖方向：

1. `@matter/llm-catalog-kit`：类型、键归一、显示名、事实指纹、事件总线。
2. `@matter/llm-pricing`：价格册、峰谷/活动解析、CNY/FX、价格册警告。
3. `@matter/llm-catalog`：目录总线、状态存储、merge/diff、目录接缝。
4. `@matter/llm-serving`：catalog → served → selectable 的纯投影。
5. `@matter/llm-agent`：Agent 上游契约、`AgentAdapter`、注册预检与 `ctx.llmAgent` 额度旁路。
6. `@matter/llm-ledger`：小时账目、日 rollup、GC、余额/套餐、dashboard。
7. `@matter/llm-balance`：五家上游余额适配器与两档刷新。
8. `@matter/llm-price-upstream`、`@matter/llm-price-modelsdev`：价格来源。
9. `@matter/llm-accounting`：账户、价格册、FX、使用写入、余额刷新。
10. `@matter/llm-controller`、`@matter/llm-accounting-controller`：读/写 facade。
11. `@matter/ui-llm`：Models 设置产品扩展区与用量/价格视图模型；数据/写入经 `ModelsSectionSource`。

每个包的配置、语义与限制见其 README。

## 3. 主循环

**目录链**：`CatalogSource.snapshot()` → `LlmCatalogBus.sync()` → merge/diff → `CatalogStore` → `listModels()` / `directory()`。Agent 路由由 `AgentCatalogSource` 提供 `registry` 目录源，适配器由 `@matter/llm-agent` 注册到 `ctx.llm`；未管理的官方路由由 `RuntimeCatalogSource` 提供 `live` 源。

**账目链**：`PriceSource.fetch()` → `LlmAccounting.refreshPrices()` → `PriceBook` → `LlmAccounting.getQuote()` → `recordUsage()` 固化 `cost/pricingRef` → `LedgerRepository` → `LlmController` → 视图模型。`LlmAccountingController.watchCatalogPrices()` 提供目录升级后重拉价格的接线点，当前 host 尚未接线。

两条链共享 `providerKeyOf/modelKeyOf` 与 `LlmEventBus`；目录变更与价格变更分别触发 `llm/catalog-*` 与 `llm/price-changed`。

**Agent 通道**：Channel 事务写消息/Handoff + outbox 摘要；HTTP/MCP 与 Worker RPC 共享领域，Worker 适配器仅经认证接口运行；见 [`agent-channel.md`](subsystems/agent-channel.md)。

## 4. Seam

| 能力 | Service Definition | Provider | Consumer |
|---|---|---|---|
| 上游目录 | `CatalogSource` | `AgentCatalogSource`、`RuntimeCatalogSource` | `LlmCatalogBus` |
| Agent 上游 | `AgentUpstream` | 厂商 adapter 包 | `AgentAdapter` / `AgentRegistry` |
| Agent 额度 | `ctx.llmAgent.quota` | `@matter/llm-agent` | 设置面 |
| 价格来源 | `PriceSource` | `llm-price-upstream`、`llm-price-modelsdev` | `LlmAccounting` |
| 目录存储 | `CatalogStore` | `MemoryCatalogStore` | `LlmCatalogBus` |
| 账目存储 | `AccountingStore` + `LedgerRepository` | 内存实现 | `LlmAccounting` |
| 余额 | `BalanceAdapter` | 五家适配器 | `LlmAccounting` |
| 服务装配 | `apply(ctx, options)` | 各包 `plugin.ts` | 真实 Cordis `Context.provide` |

## 4.1 PM 域主循环

`MatterDb.transaction(fn)` → 项目 / 工单 / 文档域（`@matter/project`、`@matter/issue`、`@matter/document`）→ 同一事务写业务表、`activity`、单行 `outbox` 与搜索索引 → 三个 `@Remote` 控制器（`matterProjects` / `matterIssues` / `matterDocuments`）→ 客户端。正文真相与投影规则见 [`subsystems/pm.md`](subsystems/pm.md)。

## 5. 扩展点

- 新增上游目录：实现 `CatalogSource`，注册到 `LlmCatalogBus`。
- 新增订阅型 provider：实现 `ProviderDescriptor`（route/source/account/balance/凭据策略）并加入 `providers.ts` registry，host 只遍历 registry。
- 新增 Agent 上游：实现 `AgentUpstream` 并配置 `AgentRouteDescriptor`；流、失败、重试、档位、目录与账号池复用 `@matter/llm-agent`。
- 新增价格源：实现 `PriceSource` 或 `UpstreamPriceAdapter`。
- 新增余额来源：实现 `BalanceAdapter`，加入刷新计划。
- 新增设置面：读 `LlmController`，写 `LlmAccountingController`，不要自己算价。
- 新增账目报表：扩展 `LedgerRepository` 的聚合读模型。
- 新增业务域：在 `@matter/storage` 加端口、在 `@matter/storage-sqlite` 加迁移与仓储、再写域包与控制器；SQL 与驱动只在 provider。

## 6. 包地图

包清单与 1-hop 依赖用 `node default-workspace/dsh-deps.mjs impact <group/dir>` 查询；本仓新包尚未进入 DSH 上游图，不要手写第二份清单。生成物：[依赖目录](dependency-catalog.md)、[模块图](module-graph.md)。

## 维护规则

- 改 `packages/` 前先读本页与目标包 README。
- 类型进 `docs/subsystems/` 对应页（LLM → `llm.md`，业务域 → `pm.md`），理由进 Agent Notes。
- 不写实现状态标注；仓库布局与包 manifest 是权威。
