# Agent Note: LLM 域第一项目交付计划 —— 目录与账目统一执行

Status: proposed

## Problem

目录与账目是两份设计，但不是两条可以各自收尾的线：

- 账目的 `provider/model` 键必须来自目录的 `providerKeyOf` / `modelKeyOf`；账目先上线就会自造一套 id。
- 目录的供应商卡片要回答“这家怎么计费、余额多少、现在什么价”；目录先上线就没有这些字段。
- 价格册按模型建，模型成员由目录决定；目录升级新增模型时，价格册与使用统计必须一起重算。
- 设置页是同一个页面：模型列、账目列、用量列共享一次读取；拆成两次交付会出现两套查询与两套口径。
- 账目使用行要保存 `pricingRef`，而 `pricingRef` 来自价格册；价格册又依赖目录的模型 id。三者顺序固定。

所以需要一条统一交付序列：共享契约先冻结，两条工作流在阶段内并行，阶段间有明确 go/no-go。

设计契约分别归：

- 目录与包边界：[`2026-12-10-llm-model-domain-pi-ai-catalog.md`](2026-12-10-llm-model-domain-pi-ai-catalog.md)
- 账目、峰谷价格、使用统计：[`2026-12-10-llm-accounting-pricing-usage.md`](2026-12-10-llm-accounting-pricing-usage.md)

本笔记只拥有**执行顺序、并行边界、共享契约与阶段门禁**。

## Decision

### D1 · 一条序列，两条工作流

| 工作流 | 范围 | 主要包 |
|---|---|---|
| **C · 目录** | 上游事实、目录状态、served/selectable、适配器接缝 | `llm-catalog-kit`、`llm-catalog`、`llm-source-*`、`llm-serving`、`llm-pi-ai` |
| **A · 账目** | 价格册、汇率、小时账目、余额/套餐、用量统计 | `llm-pricing`、`llm-ledger`、`llm-balance` |
| **S · 共享** | 键归一、存储边界、事件、读面 | `llm-catalog-kit`、`llm-controller`、`llm-accounting-controller` |

C 与 A 在阶段内可以并行，但都依赖 S 的键与事件。任何一个阶段不做“先上一条线、另一条线以后补”的拆分。

### D2 · 共享契约先冻结

**键**

- `providerKeyOf` / `modelKeyOf` 只在 `llm-catalog-kit` 实现一次。
- 目录、价格册、使用行、余额行、控制器都用这一套键；禁止各自拼 `<provider>/<model>`。
- 规范 id 与路由别名分离：`opencode-go` 等别名归一到规范 id，别名只出现在路由层。

**连接形状**

- `CatalogModel` 是目录、价格册、使用统计共同的连接形状；价格册与使用行只引用 `provider/model`，不复制 `contextWindow/cost/compat`。
- `PriceBook` 与 `UsageRow` 的 `pricingRef` 必须能反查到价格册版本。
- `provider_account` 一 provider 一行；`pricing_book` 一 provider/model/version 一行；`ledger_usage` 一 provider/model/hour/pricingRef/unit 一行。

**存储边界**

| 存储 | 表 | 理由 |
|---|---|---|
| 域存储（严格 schema） | `provider_state`、`model_state`、`catalog_overlay`、`source_state`、`provider_account`、`pricing_book`、`price_source_state`、`fx_rate` | 配置/状态，小、版本化、需要严格校验 |
| SQLite 账本 | `ledger_usage`、`usage_rollup_daily`、`ledger_plan`、`ledger_balance`、`ledger_balance_history`、`ledger_audit` | 聚合重、索引与事务优先 |

- 两张存储共享同一套键；跨存储 join 只在 `llm-controller` / `llm-accounting-controller` 的读面发生。
- 任何包不得直接读另一张存储的表；需要跨域字段时走服务方法。

**事件**

| 事件 | 触发 | 消费者 |
|---|---|---|
| `llm/catalog-changed` | 一次 sync 落表 | serving、pricing（新模型补价格）、UI |
| `llm/catalog-upgraded` | 目录版本变化 | serving 并集重算、usage 模型映射、UI |
| `llm/price-changed` | 价格册或汇率变化 | quote 缓存失效、UI |
| `llm/account-changed` | 账户/套餐变化 | balance 刷新、UI |
| `llm/usage-recorded` | 一条使用行写入 | dashboard、UI |
| `llm/balance-changed` | 余额刷新成功/失败 | UI 告警 |

### D3 · 阶段与并行

```mermaid
flowchart LR
  P0["Phase 0<br/>共享契约"] --> P1["Phase 1<br/>上游事实"]
  P1 --> P2["Phase 2<br/>控制面"]
  P2 --> P3["Phase 3<br/>执行 + 账目"]
  P3 --> P4["Phase 4<br/>设置面"]
  P4 --> P5["Phase 5<br/>活动与加固"]

  subgraph C["C · 目录"]
    C1["pi-ai source"]
    C2["catalog state + serving"]
    C3["adapter 接缝"]
  end
  subgraph A["A · 账目"]
    A1["五家价格源 + 汇率"]
    A2["账户 + 价格册"]
    A3["小时账目 + 余额"]
  end

  P1 --- C1
  P1 --- A1
  P2 --- C2
  P2 --- A2
  P3 --- C3
  P3 --- A3
```

| 阶段 | C · 目录 | A · 账目 | S · 共享 | go/no-go |
|---|---|---|---|---|
| **0 契约** | `llm-catalog-kit` 类型、键、`CatalogSource` | `llm-pricing` 纯类型、`quotePrice` 骨架、`PlanRecord` | 键归一、存储边界、事件名、scope | 键只有一份；无重复 normalizer；typecheck 绿 |
| **1 上游事实** | `llm-source-pi-ai` 快照；`ctx.llmCatalog` 最小注册/同步 | 五家上游价格源 + `models.dev` 兜底 + 手工 CNY/FX | fixture harness；零网络测试；价格快照 | pi-ai 目录成员一致；五家 fixture 稳定；`fx-stale/fx-missing` 可复现 |
| **2 控制面** | 四张目录表 + 升级 diff；`llm-serving` 三集合；账户/价格册读写 | `provider_account`、`pricing_book`、`price_source_state`、`fx_rate`；价格变更事件 | 同一域存储；读面雏形 | hidden/blocked/disabled 三条路径可分；升级新模型自动可见；改价使 quote 失效 |
| **3 执行 + 账目** | `llm-pi-ai` 消费目录；profile 只留路由意图 | 小时 `ledger_usage` + 日 rollup + 90 天 GC；五家余额 + 两档刷新 | 使用采集、余额刷新、诊断 | profile 无目录字段；峰谷拆小时行；重放不双计；余额失败保留旧值 |
| **4 设置面** | `ui-settings-models` 目录列 + 供应商卡目录状态 | `ui-accounting` 用量页；供应商卡账目/余额/价格；模型行参考价 vs 有效价 | `llm-controller` 一次 join；`llm-accounting-controller` 写面 | 前端零计算；CNY/原币可分；混合币种标红；三集合与后端一致 |
| **5 活动与加固** | 目录升级模拟、gone GC、适配器诊断 | 活动编辑 + 报价预览 + 冲突警告；保留/对账报告 | E2E fixture、文档、升级指南 | 改价不回写历史；GC 只删已 rollup；活动/窗口冲突可解释 |

### D4 · 并行与硬依赖

可以并行：

- Phase 1：`llm-source-pi-ai` 与五家价格适配器互不依赖，只共享 `llm-catalog-kit`。
- Phase 2：目录三集合与账户/价格册状态互不依赖；都只依赖 Phase 1 的快照。
- Phase 3：适配器接缝与账目/余额可以并行；账目只依赖 Phase 2 的 `pricingRef` 与模型 id。
- Phase 4：`ui-settings-models` 的目录列可以先于 `ui-accounting` 用量页。

硬依赖：

- `providerKeyOf/modelKeyOf` 冻结前，任何源/账目/UI 不开工。
- `CatalogModel` 冻结前，价格册与使用行不落库。
- `ctx.llmCatalog` 的最小读面冻结前，`llm-serving` 与价格册不落库。
- `LlmModelDirectory` 冻结前，适配器不改模型解析；先用 profile 投影桥。
- `pricingRef` 结构冻结前，`ledger_usage` 不写入。

### D5 · 回退与开关

| 阶段 | 开关 | 回退 |
|---|---|---|
| 1 | `llmCatalog.mode = shadow` | 只写影子表，不影响选择器 |
| 2 | `llmCatalog.servingMode = legacy \| next` | 关回 legacy，保留状态表 |
| 2–3 | `llmServing.projection = profile \| directory` | 目录接缝失败时回 profile 投影桥 |
| 3 | `llmAccounting.ledger = shadow \| live` | 影子只记录不展示；关回旧账目 |
| 4 | `ui.accounting = off \| preview \| on` | 关掉账目页，保留模型页 |
| 5 | `llmPricing.promotions = off \| on` | 关活动，只留 base/峰谷 |

每个开关只影响读/写的一侧，不删除已写入的数据；删除由后续清理单独立处理。

### D6 · 验收与门禁

| 门禁 | 证明 | 判红 |
|---|---|---|
| G0 键唯一 | `grep` 只有 `llm-catalog-kit` 实现 `modelKeyOf` | 第二个拼接点 |
| G1 零网络目录 | 注入会抛的 `fetch` 跑 pi-ai snapshot | 任一调用 |
| G2 三集合分离 | `selectable ⊆ served ⊆ catalog` 属性测试 | hidden 改变 served |
| G3 profile 最小 | profile 条目只含 `{ id }` + 路由意图 | 出现 context/cost/compat |
| G4 历史不重算 | 改价后旧使用行 `pricingRef/cost` 不变 | 旧行被改写 |
| G5 小时可复现 | 固定时钟 + 峰谷边界，行数与金额稳定 | 边界漂移 |
| G6 汇率显式 | `fx-stale` 仍换算并告警；`fx-missing` 回退原币 | 1:1 猜或静默用旧汇率 |
| G7 前端零计算 | 前端无价格/汇率/命中率公式 | 命中即红 |
| G8 GC 安全 | rollup 失败不删小时行 | 先删后 rollup |
| G9 余额失败 | 旧值保留 + `stale` | 写 0 或清空 |

### D7 · 第一版范围

- 上游价格源：`deepseek`、`opencode`、`commandcode`、`zai`、`minimax`；其余 `models.dev` 兜底并标 `unverified`。
- 汇率：手工维护，`asOf` 必填；7 天 `fx-stale`，30 天 `fx-missing`。
- 活动：`exclusive`；`stackPolicy: "stack"` 在配置校验阶段拒绝。
- 使用行：小时桶；90 天；日 rollup 24 个月。
- 余额刷新：10 分钟快档 / 1 小时慢档 + provider 覆盖。
- 目录：pi-ai 路由一条 `llm-source-pi-ai`；registry/live/manual 支线可后加。

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| 目录与账目各自排期、各自上线 | 会出现两套 provider/model 键与两套设置页查询；账目上线后还要回填模型 id。 |
| 先把目录完整做完，再做账目 | 设置页会先上一次“没有账目”的版本，随后重做供应商卡片与模型行；返工大于并行成本。 |
| 先做账目，再补目录 | 账目自造模型 id，目录升级后账目对不上；价格册也无法按目录成员建。 |
| 大爆炸式一次交付 | 失败时无法判断是目录、价格还是账目错；没有影子模式与回退开关。 |
| 把账目塞进 `llm-catalog` 一个包 | 违反新树功能插件边界；账本是聚合型 SQLite，与目录的严格 schema 存储生命周期不同。 |
| 两套存储各写一套 join | 键会漂移；读面会出现两个“当前价/当前用量”。 |

## Consequences

正向：

- 键、连接形状、事件、存储边界一次冻结，两条工作流可以并行而不打架。
- 设置页一次成型：目录列、账目列、用量列共享同一次读取。
- 每个阶段都有影子/回退开关，失败不拖垮已上线的目录或账目。
- 价格/账目的历史可复现，目录升级不会让历史成本漂移。

代价与风险：

- Phase 0 的契约冻结必须先于任何实现；急着写源/账本会制造第二套键。
- 两套存储需要一个读面 join；控制器会成为热点，必须只做投影、不做业务计算。
- 五家上游价格源是外部依赖；页面改版会坏，必须有 fixture 与 `stale` 诊断。
- 适配器接缝若暂不拥有，profile 投影桥需要额外阶段门禁，不能让桥悄悄变成目标态。

### 已定口径

| 项 | 决定 |
|---|---|
| 第一版价格源 | `deepseek`、`opencode`、`commandcode`、`zai`、`minimax` |
| 汇率 | 手工维护；7 天 stale，30 天 missing |
| 活动 | v1 只 exclusive；stack 显式拒绝 |
| 使用粒度 | 小时桶；90 天保留；日 rollup 24 个月 |
| 余额刷新 | 10 分钟/1 小时两档 + provider 覆盖 |
| 适配器 | 接缝为目标态；未具备时用 profile 投影桥，Phase 3 后删除 |
