# Agent Note: LLM 模型管理域 —— pi-ai 目录作为单一上游事实

Status: proposed

## Problem

第一个项目要从零建 LLM 域。建之前先用依赖图确认上游事实，而不是凭目录名猜分层。

查询结果（`default-workspace/dsh-deps.mjs`，图为 fresh）：

| 包 | 角色 | 关键读数 |
|---|---|---|
| `llm/llm` | LLM 服务定义与适配器注册表 | peer dependents **110**，runtime dependents 12，bundle roots `bundle/base`、`bundle/sdk-minimal` |
| `llm/llm-pi-ai` | pi-ai 适配器 | peer 依赖 `llm/llm` 与 credentials/fs/timeout；bundle root 只有 `bundle/base` |
| `llm/llm-deepseek` | 直连 DeepSeek 适配器 | 无 bundle root，由 profile 激活 |
| `llm/llm-retry`、`llm/token-meter` | 重试与计量 | 两个 bundle root；peer 依赖 `llm/llm` |
| `client/ui-model-selection` | 模型选择器 | bundle root `bundle/web-app` |
| `client/ui-settings-models` | 模型设置页 | bundle root `bundle/web-app` |

三条结构结论：

1. **`llm/llm` 是契约扇入中心**。任何模型管理设计都不能把状态塞进它；它只该暴露最小服务面。
2. **pi-ai 适配器只在 `bundle/base`**，而选择器与设置页在 `bundle/web-app`。管理面可以独立于执行面存在。
3. **选择器与设置页是两个包**，不是 forge 那样的单个 `ui-model`。新树应照上游拆成两个 client 半。

上游 pi-ai 已装的是 `@earendil-works/pi-ai@1.8.0`。它的公开生成目录给出：

- `builtinProviders()`、`getBuiltinModels(provider)`、`getBuiltinModelDataGeneratedAt()`；
- 每模型字段：`id/name/api/baseUrl/provider/input/cost/contextWindow/maxTokens/reasoning/thinkingLevelMap/compat/inputLimits`；
- `dist/providers/data/.manifest.json` 的 `generatedAt`、`structureHash`、逐文件 sha256。

这已经是完整的上游事实，且零网络。问题不在“缺数据”，在**同一份事实被多处重新表达**：

| 入口 | 回答的问题 | 今天的问题 |
|---|---|---|
| pi-ai 生成目录 | 上游有什么 | 只在 `llm-pi-ai` 内部可见；未配置的 provider 无法被管理面列出 |
| `ctx.llm.listModels()` | 适配器此刻广告什么 | 是适配器实现，不是上游目录；不能当“模型存在”的判据 |
| `ctx.llm.discoverModels()` | 端点 `/models` 返回什么 | 只用于配置草稿；不落库，不该承担目录职责 |
| `models.dev` | 第三方参数补全 | 会覆盖上游权威字段，制造第二套 context/cost |
| profile `models` | 这条路由服务什么 | 隐藏一个模型要重写一份成员表；目录升级后容易漂移 |

三个语义被折成一个布尔：**上游有**、**引擎能调**、**用户能选**。本设计把它们拆开命名，并让 pi-ai 目录成为唯一上游事实。

## Decision

### D1 · 单一上游事实

对 pi-ai 目录里的 provider，模型成员与静态字段只认已装 pi-ai 目录。`models.dev` 不再覆盖 `contextWindow/maxTokens/input/cost/reasoning/compat`；最多为**非 pi-ai 路由**补 `description` 等展示字段，且只在字段缺席时填。

目录快照**不复制整份 compat**。落库只存归一后的最小字段、`factsHash` 和版本游标；需要完整 compat 时由适配器从已装目录现读。

### D2 · 三个集合分开命名

| 集合 | 问题 | 来源 | 消费方 |
|---|---|---|---|
| **catalog** | 上游到底有什么 | pi-ai（+ registry / live / manual 支线） | 管理面、升级检测 |
| **served** | 引擎此刻能调用什么 | 目录 ∩ 服务模式 − blocked | 适配器、请求校验 |
| **selectable** | 用户此刻能选什么 | served − hidden − 非 known − provider 关闭 | 选择器 |

判据只写一处：

```ts ignore-check
export function inCatalogOf(row: ModelRow): boolean {
  return row.inCatalog && row.status !== "gone"
}

export function servedOf(row: ModelRow): boolean {
  return inCatalogOf(row) && row.served && !row.blocked
}

export function selectableOf(row: ModelRow): boolean {
  return servedOf(row) && !row.hidden && row.providerEnabled
}
```

`hidden` 只影响选择器；`blocked`（或 provider 软停用）才影响执行。这样“不想让用户误选”与“不允许调用”不再共用一条写路径。

DSH 的 `ctx.llm` 本来就允许请求未列出的模型 id（证据：`LlmAdapter.listModels()` 的契约写明 core routing 接受 unlisted ids）。因此**隐藏模型不需要重写 profile**，也不需要把成员表抄第二份。

### D3 · 目录接缝：catalog → pi-ai

“新目录接入 pi-ai”的正确形态是**投影模型描述，不复制字段**。总线向适配器暴露一个只读目录：

```ts ignore-check
export interface LlmModelDirectory {
  /** 这一家上游是否存在；未配置也能回答。 */
  providerFacts(provider: string): CatalogProviderFacts | undefined
  /** 归一后的上游事实；按 id 索引由调用方决定。 */
  catalog(provider: string): readonly CatalogModel[]
  /** `"all"` = 服务整份目录；数组 = 显式 allowlist。 */
  served(provider: string): readonly string[] | "all"
  /** 不允许执行的 id（模型级硬停用）。 */
  blocked(provider: string): readonly string[]
  /** 人工纠正；只含被点名的字段。 */
  overrides(provider: string): Readonly<Record<string, CatalogModelPatch>>
  /** 选择器唯一投影。 */
  selectable(provider: string): readonly string[]
}
```

`llm-pi-ai` 解析一条路由时：

```ts ignore-check
const base = piAiCatalog(provider)                 // getBuiltinModels，零网络
const ids = directory?.served(provider) ?? "all"
const blocked = new Set(directory?.blocked(provider) ?? [])
const overrides = directory?.overrides(provider) ?? {}

const models = (ids === "all" ? base.map(m => m.id) : ids)
  .filter(id => !blocked.has(id))
  .map(id => ({ ...baseModelOf(id), ...overrides[id] }))
```

硬规则：

- profile 只承载**路由意图**：`apiKeyEnv`、`baseURL`、`api`、`headers`、`displayName`、`compat`、`modelOverrides`。
- profile **不得**承载 `contextWindow/maxTokens/input/cost/reasoning/thinkingLevelMap` 的目录副本。
- 目录升级后，适配器收到 `llm/catalog-changed` 就重新 materialize；不写配置、不重启。
- `modelOverrides` 与目录 `overrides` 都允许，但来源不同：前者是路由局部纠正，后者是全局人工纠正；合并顺序为 **已装目录 < 目录 overrides < profile modelOverrides**，并在诊断里标明最终来源。

### D4 · 源是可插拔支线

```ts ignore-check
export interface CatalogSource {
  readonly id: "pi-ai" | "registry" | "live" | "manual"
  /** 这家是否由本路描述；false = 不适用，不是失败。 */
  supports(provider: string): boolean
  /** 一次观测；实现自己吞异常并返回结构化结果。 */
  snapshot(provider: string, options?: { signal?: AbortSignal }): Promise<CatalogSourceResult>
  /** 目录面：本路能供给的 provider；不建状态行。 */
  listProviders?(): readonly CatalogProviderFacts[]
}
```

第一项目必须落地的是 `llm-source-pi-ai`；`registry`、`live`、`manual` 按需加入。总线不 import 任何具体源，只认 `CatalogSource`。

合并策略：

1. 成员取并集。
2. 字段优先级：`manual > pi-ai > registry > live`；`models.dev` 只在 pi-ai 不适用时兜底。
3. provider 事实：`manual > pi-ai > registry`；`provider_state.alias/logo` 仍覆盖显示名/图标。
4. 生命周期：所有适用源都成功且都未观测到，才允许 `gone`；任一路失败则本轮 `allowGone = false`。

### D5 · 四张表

```ts ignore-check
export interface ProviderState {
  provider: string
  enabled: boolean
  alias?: string
  inCatalog: boolean
  catalogVersion?: string
  lastSyncedAt?: string
  lastError?: string
}

export interface ModelState {
  provider: string
  model: string
  status: "new" | "known" | "gone"
  source: CatalogSourceId
  firstSeenAt: string
  lastSeenAt: string
  factsHash: string
  inCatalog: boolean
  served: boolean
  appliedVersion?: string
}

export interface CatalogOverlay {
  provider: string
  model: string
  hidden: boolean
  blocked: boolean
  alias?: string
  pinned?: boolean
  note?: string
  patch?: CatalogModelPatch
}

export interface SourceState {
  provider: string
  source: CatalogSourceId
  version: string
  observedAt: string
  lastError?: string
}
```

`CatalogModelPatch` 只允许能力纠正：

```ts ignore-check
export interface CatalogModelPatch {
  displayName?: string
  input?: readonly ModelModality[]
  contextWindow?: number
  maxTokens?: number
  reasoningEfforts?: readonly { id: string; name: string; wire?: string | null }[]
  compat?: Readonly<Record<string, unknown>>
}
```

表角色：

| 表 | 角色 | 刷新可覆盖 | 人工可编辑 |
|---|---|---|---|
| `provider_state` | 开不开、别名、目录存在性 | 镜像字段可 | 是 |
| `model_state` | 上游事实快照 + 生命周期 + served 回填 | 是 | 否 |
| `catalog_overlay` | 隐藏 / 硬停用 / 别名 / 置顶 / 能力纠正 | 否 | 是 |
| `source_state` | 源绑定 + 版本 + 游标 | 是 | 否 |

### D6 · 新树布局

```
packages/
  llm/
    llm/                      # ctx.llm：适配器注册表 + 路由（第一项目先复用上游服务定义）
    llm-catalog-kit/          # 纯契约 + 纯函数：类型 / 归一 / merge / diff / display
    llm-catalog/              # ctx.llmCatalog：源注册、状态、覆盖、查询、目录接缝
    llm-source-pi-ai/         # pi-ai 生成目录支线（零网络）
    llm-source-registry/      # 可选：适配器广告目录
    llm-source-live/          # 可选：端点 /models
    llm-serving/              # 服务计划：served / blocked / selectable；不写 profile 字段副本
    llm-pi-ai/                # 适配器：目录 → pi-ai Model；请求执行委托 pi-ai
    llm-retry/                # 原有重试
    token-meter/              # 原有计量
    llm-pricing/              # 价格册 + 峰谷/活动解析（纯函数 + 只读服务）
    llm-ledger/               # 使用账目（按 provider/model/day 聚合）
    llm-balance/              # 上游余额（按 provider/window 拉取）
  api/
    llm-controller/           # @Remote 读面
    llm-accounting-controller/ # @Remote 写面 + 账目/用量
  client/
    ui-model-selection/       # 选择器（bundle/web-app）
    ui-settings-models/       # 模型与供应商设置（bundle/web-app）
    ui-accounting/            # 账目、使用统计、峰谷/活动时间线（bundle/web-app）
  bundle/
    llm/                      # 装配顺序：catalog → sources → serving → adapter → surfaces
```

账目、峰谷价格与使用统计的完整契约见 [`2026-12-10-llm-accounting-pricing-usage.md`](2026-12-10-llm-accounting-pricing-usage.md)。本笔记只定义目录接缝与包边界。

依赖方向：

| 包 | 值依赖 | 类型/peer | ctx 服务 |
|---|---|---|---|
| `llm-catalog-kit` | 无 | `dsh-llm`（仅类型） | 否 |
| `llm-source-pi-ai` | `llm-catalog-kit`、`@earendil-works/pi-ai/providers/all` | `llm-catalog` | 注册到 `llmCatalog` |
| `llm-catalog` | `llm-catalog-kit`、storage | `dsh-llm`、settings | `ctx.llmCatalog` |
| `llm-serving` | `llm-catalog-kit` | `llm-catalog` | 订阅 `llm/catalog-changed` |
| `llm-pi-ai` | `@earendil-works/pi-ai` | `dsh-llm`、`llm-catalog-kit`；可选注入 `llmCatalog` | 注册适配器到 `ctx.llm` |
| `llm-controller` | — | `llm-catalog` | `ctx.llmAdmin` |
| `llm-accounting-controller` | — | `llm-catalog` | `ctx.llmAccount` |
| `ui-model-selection` | — | controller remote 类型 | 不碰后端 |
| `ui-settings-models` | — | controller remote 类型 | 不碰后端 |

硬规则：

- `llm-catalog` 不 import 任何 `llm-source-*` / `llm-serving` / `llm-pi-ai` 的值。
- `llm-pi-ai` 只通过 `ctx.llmCatalog`（可选）与 `llm-catalog-kit` 类型读取目录；没有目录时回退到已装 pi-ai 目录。
- 前端只读后端投影；不拼 provider 名、不去重、不过滤 gone。
- 功能插件之间不互相 import 值；跨包只通过 ctx 服务与事件。

### D7 · 升级与失败

`version = generatedAt + structureHash + providerFileSha`，内容摘要而不是时间戳。升级时：

1. 版本变化触发该 provider 的 `sync`。
2. 新模型 → `status: "new"`；消失模型 → 两轮确认后 `gone`；字段变化 → 更新 `factsHash`，不改 `catalog_overlay`。
3. `served = "all"`：新模型自动进入服务集与选择器，不写盘。
4. `served = 数组`：`新目录 id ∪ 已服务 id − blocked` 重算一次，避免新模型被 allowlist 永久冻结。
5. 发 `llm/catalog-upgraded { provider, from, to, created, updated, gone }`。

失败处理：

- 任一适用源失败 ⇒ 本轮不允许 `gone`。
- 空目录不是“全部下架” ⇒ 不写 gone，返回 warning。
- 目录升级不删除人工字段；`catalog_overlay` 永远人工优先。

### D8 · 服务面

读面 `llmAdmin`：

```ts ignore-check
interface LlmAdmin {
  listCatalogProviders(): CatalogProviderRow[]
  listProviders(): ProviderRow[]
  listModels(provider?: string): ModelRow[]
  selectableOverview(options?: { provider?: string }): SelectableOverview
  listModelSources(provider: string): SourceStatus[]
}
```

写面 `llmAccount`：

```ts ignore-check
interface LlmAccount {
  setProviderEnabled(provider: string, enabled: boolean): Promise<void>
  patchOverlay(provider: string, model: string, patch: CatalogOverlayPatch): Promise<void>
  setServingMode(provider: string, mode: "all" | "subset"): Promise<void>
  applyServing(provider?: string): Promise<{ applied: number; skipped: number; errors: string[] }>
}
```

前端：

- `ui-model-selection` 只渲染 `selectable` 行；`hidden/blocked/providerEnabled` 全部读后端。
- `ui-settings-models` 展示 catalog/served/selectable 三列与来源/版本；不新增业务判据。
- `ui-settings-models` 的供应商卡片同时展示账目摘要（计费形态、币种、余额窗口、本月用量、当前峰谷/活动价格），全部由后端 `llmAdmin` / `llmAccount` 投影；契约见账目笔记。
- “添加供应商”读 `listCatalogProviders()`；选择后只写最小路由意图（凭据、baseURL），不写模型成员表。

### 数据流

```mermaid
flowchart TB
  subgraph UP["上游事实 · 只读"]
    PIAI["@earendil-works/pi-ai<br/>generated catalog"]
    REG["ctx.llm 适配器注册表"]
    LIVE["端点 /models"]
  end

  subgraph SRC["支线"]
    S1["llm-source-pi-ai"]
    S2["llm-source-registry"]
    S3["llm-source-live"]
  end

  subgraph BUS["总线 · ctx.llmCatalog"]
    N["归一 / 合并 / diff"]
    ST["provider_state · model_state<br/>catalog_overlay · source_state"]
    DIR["LlmModelDirectory<br/>catalog · served · blocked · overrides"]
  end

  subgraph EXEC["执行"]
    A["llm-pi-ai<br/>materialize → pi-ai"]
  end

  subgraph FACE["消费面"]
    R["llm-controller"]
    W["llm-accounting-controller"]
    U1["ui-model-selection"]
    U2["ui-settings-models"]
  end

  PIAI --> S1
  REG --> S2
  LIVE --> S3
  S1 --> N
  S2 --> N
  S3 --> N
  N --> ST
  ST --> DIR
  DIR --> A
  A -->|pi-ai stream| PIAI
  ST --> R
  ST --> W
  R --> U1
  R --> U2
  W --> U1
  W --> U2
```

### 不变量

1. 每个 pi-ai 目录模型都能在 `catalog` 里找到；反向只允许 `gone`。
2. `catalog_overlay` 的人工字段不会被 `sync` 覆盖。
3. `selectable ⊆ served ⊆ catalog`（目录型 provider）。
4. profile 条目只允许 `{ id }` 与路由意图；不得出现 `contextWindow/maxTokens/input/cost/compat`。
5. `models: []` 永不写盘。
6. `served = "all"` 时，新目录模型无需写配置即可进入选择器（除非 hidden/blocked）。
7. `served = 数组` 时，目录升级后的服务集包含所有“新增且未 blocked”的 id。
8. 任一适用源失败 ⇒ 本轮 `gone` 不增加。
9. `llm-source-pi-ai.snapshot()` 零网络；注入会抛的 `fetch` 断言从未调用。
10. 前端源码不出现 provider 名拼接、去重、gone 过滤、档位信号映射。
11. `hidden` 不改变 `served`；`blocked` 与 provider 软停用才改变 `served`。
12. 适配器 materialize 模型的字段只来自已装目录 + 显式 patch，不来自第二份落库副本。

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| **profile 投影（forge 现状）**：把 `目录 − hidden` 写成 `models: [{ id }]` | 能在不拥有上游适配器时工作，但把成员表写了第二份；目录升级必须并集重算；`models: []` 语义是“落回整份目录”，容易误用。保留为迁移桥，不作为目标态。 |
| **models.dev 作为主目录** | 需要网络；没有 `compat/baseUrl/inputLimits`；会覆盖 pi-ai 权威字段。 |
| **继续用 `ctx.llm.listModels()` 当目录** | 它是适配器广告，不是上游事实；未配置 provider 无法出现在“添加供应商”。 |
| **一个大包** | 违反新树“功能插件不互相 import 值”；新增上游必须改总线。 |
| **每个 provider 一个包** | provider 是数据，不是能力；40+ provider 会爆炸。 |
| **把 pi-ai 目录整份复制进 git/DB** | 第二份事实；pi-ai 升级必然漂移。 |
| **用 `models: []` 表达“零服务”** | 在 `resolveRouteModels` 里等于落回整份目录，不是停用。只能靠 provider 软停用或模型级 blocked。 |

## Consequences

正向：

- 上游事实只有一份；字段不再逐层补、逐层丢。
- 隐藏/显示不改 profile，也不触发配置热重载。
- 新增 provider = 新增路由意图；目录升级新增模型自动可见。
- 管理面能列出未配置的 provider，因为它读目录面而不是适配器注册表。

代价与风险：

- 目标态要求拥有 `llm-pi-ai` 的模型解析层；若第一项目先复用上游适配器，需要 profile 投影桥（见下）。
- `hidden` 与 `blocked` 分开后，产品文案与 UI 必须说清“看不见”不等于“调不了”。
- 多四张表与版本游标；需要 GC 策略处理 `gone` 行的长期留存。
- `modelOverrides` 与目录 `overrides` 并存时，最终来源必须可诊断，否则用户不知道哪个值生效。

### 落地顺序

交付顺序不在本笔记维护。目录与账目统一按 [`2026-12-10-llm-domain-delivery-plan.md`](2026-12-10-llm-domain-delivery-plan.md) 执行；本笔记只保留目录侧验收点。

若适配器接缝暂不具备条件，可在目录阶段用 profile 投影桥过渡：只写 `{ id }`，目录升级并集重算，接缝完成后删除桥。桥的存废与阶段切换由统一交付计划决定。

### 待拍板

1. **适配器所有权**：第一项目直接拥有 `llm-pi-ai` 的模型解析，还是先复用上游适配器 + profile 投影桥？
   - 建议：先 P0–P2 用投影桥验证目录，P3 再接管解析；两条路都保留测试。
2. **`hidden` 的语义**：只隐藏选择器，还是也拒绝显式请求？
   - 建议：只隐藏选择器；要拒绝就设 `blocked`。两者分开。
3. **scope 名**：本仓包用 `@matter/` 还是 `@deepseek-ai/dsh-*`？
   - 建议：本仓统一 scope，避免与上游已发布包同名；确定后写进根 `AGENTS.md` 的包规则。
4. **`models.dev` 保留范围**：pi-ai 路由完全停用，还是只补 `description`？
   - 建议：只补展示字段，不覆盖 `context/cost/reasoning`。
