# Agent Note: LLM 账目、峰谷价格与使用统计

Status: proposed

## Problem

设置页现在只有模型与路由配置，回答不了四个运营问题：

1. 这家供应商按什么计费，余额/套餐还剩多少？
2. 这个模型现在是什么价，峰谷和活动价怎么算？
3. 今天/本月用了多少 token、多少钱、命中多少缓存？
4. 这些数字从哪来，改价后历史账目会不会被重算？

`@earendil-works/pi-ai` 的 `cost` 只是 models.dev 的**参考价**（USD / 百万 token，`input/output/cacheRead/cacheWrite`），它表达不了：

- 峰谷时段（同一模型一天内两个价）；
- 活动/促销（限时折扣、免费额度、套餐内价）；
- 订阅/套餐/credit/percent 等非 token 计费；
- 上游余额与配额窗口；
- 使用量与成本的日/模型/供应商聚合。

forge 已有可复用的账目资产：`@matter/llm-ledger`（六张 SQLite 表，`unit = token/credit/request/percent/money`）、`@matter/llm-balance`（八个上游余额适配器，四类错误）、`@matter/llm-accounting-controller`（12 个 `@Remote` 方法，dashboard/usageSeries）。本笔记把它们归位到新树，并补上**价格解析**这一层。

opencode 的供应商/模型字段可作为配置面的对齐参考：provider 的 `name/env/package/canonical/compatibility/settings/headers/body/models`，model 的 `modelID/name/family/type/releaseDate/capabilities/compatibility/variants/cost/limit/disabled`。本笔记只借用**字段语义**，不复制 opencode 的运行时包名。

## Decision

### D1 · 账户按 provider，计费形态显式

一个 provider 一个账户，模型共享账户。计费形态不是布尔：

| `billingMode` | 含义 | 主计量单位 | 典型 |
|---|---|---|---|
| `payg` | 按量计费 | `token` / `request` / `money` | DeepSeek、OpenRouter |
| `plan` | 订阅/套餐 | `credit` / `percent` | 智谱 Coding Plan、Qwen Token Plan |
| `credits` | 预充值 | `credit` / `money` | OpenCode Go |
| `free` | 免费额度 | 无 | 免费模型 |
| `hybrid` | 套餐 + 超额按量 | `credit` + `money` | 部分 coding plan |

```ts ignore-check
export interface ProviderAccount {
  provider: string
  billingMode: "payg" | "plan" | "credits" | "free" | "hybrid"
  /** 记账币种，固定 CNY；上游原币在价格册/余额行的 original 里保留。 */
  currency: "CNY"
  /** 主计量单位；一个账户可以同时有 token 与 credit 行。 */
  unit: "token" | "credit" | "request" | "percent" | "money"
  planId?: string
  /** 余额适配器 id；缺省 = 该 provider 无余额接口。 */
  balanceSource?: string
  /** 套餐窗口：5h / week / month / custom。 */
  quotaWindows?: readonly QuotaWindow[]
  enabled: boolean
  note?: string
}

export interface QuotaWindow {
  id: string
  label: string
  /** 窗口长度；套餐通常按 5 小时 / 周 / 月。 */
  period: "5h" | "day" | "week" | "month" | "custom"
  /** 自定义周期的毫秒数；`period = custom` 时必填。 */
  periodMs?: number
  resetAnchor?: string
}
```

硬规则：**一个 provider 只允许一个启用的账户**；同一 provider 的多张卡/多把 key 是路由问题，不是账目问题。

### D2 · 价格册：上游获取，CNY 记账，base + window + promotion

价格是**版本化价格册**，不是 `catalog_model.cost` 的副本。价格**从上游供应商获取**：供应商价目页/账单页/公开价格接口各一个 `PriceSource` 适配器；`models.dev` 只做非 pi-ai 路由的兜底；手工只做纠正，不做主来源。`catalog_model.cost` 保留为上游参考价；价格册保存**实际生效价**。

```ts ignore-check
export interface PriceBook {
  provider: string
  model: string
  /** 上游币种；报价输出 CNY。 */
  currency: string
  /** 计价单位；默认 per_million_tokens。 */
  unit: "per_million_tokens" | "per_request" | "per_credit"
  base: TokenRates
  windows: readonly PriceWindow[]
  promotions: readonly Promotion[]
  /** 活动叠加策略；缺省 exclusive。 */
  stackPolicy?: "exclusive" | "stack"
  /** 主来源；`upstream` 优先，`models.dev` 兜底，`manual` 只纠正。 */
  source: "upstream" | "models.dev" | "manual"
  /** 具体适配器 id，例如 `deepseek-pricing`。 */
  sourceId?: string
  fetchedAt?: string
  verifiedAt: string
  version: string
}

export interface TokenRates {
  input: number
  output: number
  cacheRead?: number
  cacheWrite?: number
}

export interface PriceWindow {
  id: string
  label: string
  /** IANA 时区；峰谷按供应商声明的时区解释，不按浏览器时区。 */
  timezone: string
  /** 1 = 周一 … 7 = 周日；缺省 = 每天。 */
  daysOfWeek?: readonly number[]
  /** 本地墙钟分钟，0–1439；end 可小于 start，表示跨午夜。 */
  startMinute: number
  endMinute: number
  /** 绝对价或倍率二选一；同时设置时绝对价优先。 */
  rates?: TokenRates
  multiplier?: number
}

export interface Promotion {
  id: string
  label: string
  startsAt: string
  endsAt: string
  /** 缺省 = 全部模型；model 级优先于 provider 级。 */
  appliesTo?: { provider?: string; models?: readonly string[] }
  effect:
    | { kind: "multiplier"; value: number }
    | { kind: "rates"; rates: TokenRates }
    | { kind: "free" }
  /** 冲突时的确定性排序键；大者优先。 */
  priority: number
  source: "upstream" | "models.dev" | "manual"
  verifiedAt: string
}
```

**PriceSource 支线**：

```ts ignore-check
export interface PriceSource {
  readonly id: string
  supports(provider: string): boolean
  fetch(provider: string, options?: { signal?: AbortSignal }): Promise<PriceSourceResult>
}

export type PriceSourceResult =
  | {
      ok: true
      applicable: true
      books: readonly PriceBook[]
      /** 套餐型供应商同一轮返回计划价与额度；token 型可缺省。 */
      plans?: readonly PlanRecord[]
      version: string
      observedAt: string
    }
  | { ok: false; applicable: boolean; error: string }

export interface PlanRecord {
  provider: string
  planId: string
  name: string
  price: { amount: number; currency: string; period: "month" | "year" | "one-off" }
  credits?: number
  limits?: readonly QuotaWindow[]
  source: "upstream" | "models.dev" | "manual"
  verifiedAt: string
}
```

第一版必须接真实上游的五家：

| provider | 计费形态 | 上游价格源 | 主要取什么 | 记账币种 | 峰谷 |
|---|---|---|---|---|---|
| `deepseek` | `payg` | 官方定价页 / 账单 | token rates、off-peak 窗口 | CNY | 有 |
| `opencode` | `plan` / `credits` | OpenCode Console / Go plan | 计划价、credits、配额窗口 | USD/credits → CNY | 无 |
| `commandcode` | `plan` / `credits` | CommandCode 订阅/账单页 | 计划价、credits、配额 | USD → CNY | 无 |
| `zai` | `plan` + `payg` | Z.ai / 智谱定价页 | 计划档位、5h/week/month 窗口、token rates | CNY | 按套餐 |
| `minimax` | `plan` / `credits` | MiniMax 开放平台 / Token Plan | 计划价、credits、窗口 | CNY | 无 |

> provider id 按实际路由映射：`opencode-go`、`zai-coding-cn`、`minimax-cn` 等视为同一家的别名，账目归一到规范 id。
>
> 套餐型供应商可以没有 token 价：`PriceBook.unit = "per_credit"` 或只返回 `plans`；使用行记 `unit = credit/percent`，成本来自 `PlanRecord` 与 `BalanceRow`，不强行套 token rates。`deepseek` 与 `zai` 的 payg 部分仍走 token 报价。

- `llm-price-upstream`：逐家适配器（`deepseek-pricing`、`opencode-pricing`、`commandcode-pricing`、`zai-pricing`、`minimax-pricing`）。这是主来源；新增供应商 = 新增一个适配器。上游只给 provider 级时段时，适配器把默认展开到每个 model；model 级覆盖优先。
- `llm-price-modelsdev`：`https://models.dev/api.json` 的 USD 参考价，只做非 pi-ai 路由兜底与展示字段。
- `llm-price-manual`：人工纠正；只覆盖被点名字段，标 `manual`，不覆盖上游未点名字段。
- Fetch 失败保留上次好价格并标 `stale/lastError`；不把价格清零。默认 TTL 6 小时，支持 ETag / Last-Modified 短路。

**CNY 记账**：

- 账目与报价统一用 `CNY`。价格册保存**上游币种**的 base/windows/promotions；`quotePrice` 在报价时换算成 CNY，并把上游原价放进 `original`。
- 第一版 `fx_rate` **只支持手工维护**：`{ from: "USD", to: "CNY", rate, asOf, source: "manual", updatedBy? }`。不做 ECB 或供应商账单自动拉取。
- 手工汇率必须带 `asOf`。超过 7 天标 `fx-stale`，报价仍用该汇率但设置页告警；超过 30 天按 `fx-missing` 处理，回退原币。两个阈值可配置。
- 余额同理：上游美元余额保留 `original`，展示与告警用 CNY。

**峰谷粒度**：

- 供应商提供 provider 级默认时段，模型可覆盖。上游只给 provider 级时，模型覆盖留空，不凭空拆分。
- 窗口用 IANA 时区 + 本地墙钟分钟，支持跨午夜。
- 使用归因按**请求开始时间**落在哪个小时桶与价格窗口；供应商按结束时间计费时，在适配器里声明 `attribution: "start" | "end"`。

**活动叠加**：

- 第一版只实现 `exclusive`：同一时刻最多一个 window + 一个 promotion。
- `stackPolicy` 字段保留，但 v1 只接受 `"exclusive"`；传 `"stack"` 在配置校验阶段报 `STACK_POLICY_NOT_IMPLEMENTED`，不静默降级。
- 以后开叠加只改策略与解析器，不改账目表；`applied[]` 已经能记录顺序。

**唯一解析器**：

```ts ignore-check
export interface PriceQuote {
  provider: string
  model: string
  /** 正常为 CNY；`fxMissing` 时为上游原币。 */
  currency: string
  unit: PriceBook["unit"]
  rates: TokenRates
  /** 上游原币价；CNY 由 fx 换算时保留。 */
  original?: { currency: string; rates: TokenRates }
  fx?: { rate: number; asOf: string; source: string }
  /** 缺汇率；此时 `currency` 为原币，报表标 mixedCurrency。 */
  fxMissing?: boolean
  /** 依次应用的窗口/活动，便于 UI 显示“为什么是这个价”。 */
  applied: readonly { kind: "window" | "promotion"; id: string; label: string }[]
  /** 下一次价格变化的时间；没有则 undefined。 */
  nextChangeAt?: string
  /** 价格册版本；使用行保存它，历史账目不重算。 */
  pricingRef: string
}

export function quotePrice(
  book: PriceBook,
  at: Date,
): PriceQuote
```

解析顺序：

1. `base` 作为起点。
2. 找到匹配 `at` 的 `PriceWindow`（按 provider/model 时区、星期、分钟）；`rates` 替换，`multiplier` 乘到当前 rates。
3. 找到活跃 `Promotion`：`exclusive` 时按 `priority` 降序、scope 具体度（model > provider > all）、`startsAt` 降序取第一条；`stack` 时按同一顺序依次应用。
4. 换算 CNY：有 `fx_rate` 就乘；没有则保留原币并标 `fx-missing`。
5. 计算 `nextChangeAt`：最近的窗口边界、活动 start/end 或汇率 asOf。

价格册的版本 `version = sha256(base + windows + promotions + currency + unit + fxAsOf)`。同一 provider/model 允许多个历史版本；`quotePrice` 只读当前版本。

### D3 · 使用行在写入时固化报价

`ledger_usage` 的键是 `provider + model + hour + pricingRef + unit`。小时桶按账目时区（默认 `Asia/Shanghai`）切分；峰谷按请求开始时间落桶；统计时求和，**不按天或按小时重算价格**。

```ts ignore-check
export interface UsageRow {
  provider: string
  model: string
  /** YYYY-MM-DDTHH，按账目时区。 */
  hour: string
  /** 小时桶的归因方式；适配器声明，缺省 start。 */
  attribution: "start" | "end"
  unit: "token" | "credit" | "request" | "percent" | "money"
  /** 上游计量：与报价无关的原始用量。 */
  metered: {
    input?: number
    output?: number
    cacheRead?: number
    cacheWrite?: number
    requests?: number
  }
  /** CNY 计费金额；上游原币保留在 original。 */
  cost?: {
    amount: number
    /** 正常为 CNY；`fxMissing` 时为原币。 */
    currency: string
    precision: "exact" | "estimated" | "mixed"
    original?: { amount: number; currency: string }
    fx?: { rate: number; asOf: string; source: string }
    fxMissing?: boolean
  }
  /** 写入时应用的报价；历史行不再重算。 */
  pricingRef?: string
  windowId?: string
  promotionId?: string
  /** 计量来源；用于诊断与回填。 */
  source: "token-meter" | "backfill" | "manual"
}
```

硬规则：

- 小时是写入粒度；日/月/热力图由 `usage_rollup_daily` 聚合，聚合不重算价格。
- 使用行一旦写入，`cost/pricingRef` 不可被改价回写；改价只影响之后的行。
- 去重用 `(sessionId, seq)` 水位，与 forge 的 `journalUsage` 事务一致；重放不双计。
- `unit = request/credit/percent` 的行不进入 token 总量； token 统计只读 `unit = token`。
- 账目统一 CNY；只有 `fx-missing` 时才保留原币并标 `mixedCurrency`，不静默相加。

### D4 · 余额与套餐

余额是上游事实，不是本地推算：

```ts ignore-check
export interface BalanceRow {
  provider: string
  scope: "account" | "window"
  windowId?: string               // 5h / week / month / custom
  unit: "token" | "credit" | "request" | "percent" | "money"
  quotaTotal?: number
  quotaUsed?: number
  quotaRemaining?: number
  resetAt?: string
  /** 正常为 CNY；`fxMissing` 时为上游原币。 */
  currency?: string
  fxMissing?: boolean
  fetchedAt: string
  stale: boolean
  errorKind?: "auth" | "quota" | "upstream-changed" | "network"
  raw?: unknown
}
```

- 刷新失败保留上一次好数据，只标 `stale` 与 `errorKind`，绝不把余额写成 0。
- 刷新节奏：全局快慢两档 —— 快档 10 分钟、慢档 1 小时；provider 可覆盖。快档用于近期活跃/高价值供应商，慢档覆盖其余。
- 同一 provider 同时只允许一个 in-flight 刷新；失败按所属档位重试，不退避到停止；手动刷新与定时刷新共用同一路径。
- `money` 行必须带 `currency`；缺币种判 `upstream-changed`，不落裸数字。
- 套餐/计划单独存 `ledger_plan`（provider、planId、tiers、credits、limits、price），余额窗口引用它。
- 余额与使用量不自动对账；对账是报表能力，不是写入路径。

### D5 · 使用统计

读模型只做聚合，不在前端算：

```ts ignore-check
export interface UsagePoint {
  /** 小时桶 `YYYY-MM-DDTHH` 或日桶 `YYYY-MM-DD`；由 `bucket` 决定。 */
  bucket: string
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  requests: number
  cost?: number
  /** 账目币种，正常为 CNY；无汇率时为原币。 */
  currency: string
  originalCurrency?: string
}

export interface UsageSummary {
  from: string
  to: string
  provider?: string
  model?: string
  bucket: "hour" | "day"
  points: readonly UsagePoint[]
  totals: UsagePoint
  cacheHitRate?: number
  mixedCurrency: boolean
}

export interface Dashboard {
  /** 本月按日聚合。 */
  month: UsagePoint
  balances: readonly BalanceRow[]
  /** 364 天，一天一格；缺日补零。 */
  heatmap: readonly UsagePoint[]
  providers: readonly ProviderCard[]
  priceStates: readonly PriceState[]
}
```

- `usageSeries({ from, to, provider?, model?, bucket })` 是图表的唯一数据源；小时桶默认，日/月/热力图读 `usage_rollup_daily`。
- `dashboard` 一次返回首屏：本月统计、余额告警、364 天热力图、供应商卡片、当前价格状态。
- 缓存命中率口径固定：`cacheRead / (input + cacheRead)`；供应商若给的是“缓存节省比例”，在适配器里换算，不在前端换算。
- 统计拆到 provider/model/小时桶/报价桶；跨币种只展示分币种小计。
- 保留策略：小时行保留 90 天，日 rollup 保留 24 个月。GC 每天一次：先完成当日 rollup，再删 90 天前的小时行；rollup 失败则不删。

### D6 · 设置页信息架构

设置页四个区，全部只读后端投影：

| 区 | 内容 | 数据源 |
|---|---|---|
| **供应商** | 名称、状态、认证引用、baseURL、目录来源、账户形态、套餐、记账币种（CNY）/原币、余额窗口、今日/本月用量、当前价格状态、下次变化、错误 | `listProviders` + `listBalances` + `overview` |
| **模型** | 名称/id、来源、状态（new/known/gone）、served/selectable、context/input/output、模态、工具、推理、参考价、当前报价、峰谷/活动标签、releaseDate | `listModels` + `quotePrice` |
| **用量** | 本月 token/成本/请求/缓存命中、小时/日序列、364 天热力图、按 provider/model 表、导出 | `dashboard` + `usageSeries` |
| **价格与活动** | 上游价格同步状态、价格册编辑、峰谷时段（时区/星期/起止）、活动（起止/作用域/效果）、汇率、报价预览、冲突警告、下次变化倒计时 | `listPriceSources` + `listPriceBooks` + `previewQuote` |

呈现规则：

- 模型行同时显示 **参考价** 与 **当前有效价**；两者不同时标出原因（峰谷/活动）。
- 金额、币种、单位、精度全部由后端给；前端只做格式化。
- 峰谷标签必须带供应商时区与本地时间，避免用户按浏览器时区误读。
- 活动显示“进行中 / 即将开始 / 已结束”，并给出 `nextChangeAt`。
- 余额告警（stale / failed / exhausted）放在供应商卡片与全局头部，不藏在二级页。

### D7 · opencode 字段对齐

opencode 的 provider/model 字段是配置面的事实标准；本设计把它们归一进 `CatalogModel` / `CatalogProviderFacts`，**不新增第二套 wire**。

供应商：

| opencode | 本设计 | 说明 |
|---|---|---|
| `name` | `displayName` | 展示名 |
| `env` | `authEnv` | 有序凭据引用 |
| `package` | `runtimePackage` | 运行时实现；本仓映射到 `api` + adapter |
| `canonical` | `catalogBase` | 继承哪份目录默认值 |
| `compatibility` | `compat` | 请求/响应怪癖 |
| `settings.baseURL` | `baseURL` | 供应商端点 |
| `settings.apiKey` | `credentialRef` | 只存引用，不存明文 |
| `headers` / `body` | `headers` / `body` | 请求附加字段 |
| `models` | `modelOverrides` | 按模型 id 覆盖 |

模型：

| opencode | 本设计 | 说明 |
|---|---|---|
| `modelID` | `upstreamId` | 发给供应商的 id；目录 id 可别名 |
| `name` | `name` / `displayName` | 原名与短名 |
| `family` | `family` | 分组 |
| `type` | `type` | `chat` / `image` / `classifier` … |
| `releaseDate` | `releaseDate` | `YYYY-MM` 或 `YYYY-MM-DD` |
| `capabilities.tools` | `toolCall` | 是否支持工具 |
| `capabilities.input/output` | `inputModalities` / `outputModalities` | 模态 |
| `capabilities.freeform` | `freeformInput` | 自由格式工具输入 |
| `capabilities.reasoning` | `reasoning` | `supported/toggle/effort/budget` |
| `compatibility` | `compat` | 模型级覆盖 |
| `cost.input/output/cache` | `cost` | **USD 参考价**；有效价由价格册换算成 CNY |
| `limit.context/input/output` | `contextWindow` / `inputLimit` / `maxTokens` | 上限 |
| `variants` | `variants` | 具名变体；不进入目录成员 |
| `disabled` | `hidden`（默认）/ `blocked`（执行拒绝） | opencode 的 `disabled` 只隐藏选择；本设计拆开 |

端点：

- 目录来源：`@earendil-works/pi-ai/providers/all`（pi-ai 路由，权威）；`https://models.dev/api.json`（非 pi-ai 路由的兜底与展示字段）。
- 供应商端点：`baseURL`；协议：`api`；凭据：`apiKeyEnv` / `credentialRef`。
- 模型端点：`upstreamId` 决定请求 id；目录 id 只做选择与账目键。
- 不复制 opencode 的 `package` 值；本仓用 `api` + adapter 解析。

## 数据模型

在目录四张表之外新增：

| 表 | 键 | 用途 |
|---|---|---|
| `provider_account` | provider | 计费形态、记账币种（CNY）、单位、套餐、余额源、配额窗口 |
| `pricing_book` | provider + model + version | base/windows/promotions/上游币种/unit/source |
| `price_source_state` | provider + source | 上游价格源版本、ETag、fetchedAt、lastError |
| `fx_rate` | from + to | USD→CNY 汇率、asOf、source |
| `ledger_usage` | provider + model + hour + pricingRef + unit | 小时用量与写入时固化的 CNY 成本 |
| `usage_rollup_daily` | provider + model + date + unit | 日聚合，供热力图/月报 |
| `ledger_plan` | provider + planId | 套餐与档位 |
| `ledger_balance` | provider + scope + window + unit | 当前余额 |
| `ledger_balance_history` | 追加 | 余额历史 |
| `ledger_audit` | 追加 | 刷新/种子/迁移审计 |

`catalog_model.cost` 与 `pricing_book.base` 的关系：

- `catalog_model.cost` = 上游参考价（pi-ai/models.dev，**USD/百万 token**）；
- `pricing_book.base` = 本部署实际基础价（**CNY**，可由上游 CNY 价目直接给出，或由 USD 参考价 × `fx_rate` 得到）；
- `pricing_book.original` 保留上游原币，二者不同不报错，UI 同时展示并标来源。

## 不变量

1. 成本只有一个解析器 `quotePrice`；前端与 ledger 都不再写第二套公式。
2. 使用行保存写入时的 `pricingRef/windowId/promotionId`；改价不回写历史。
3. 小时桶是写入粒度；同一 `provider/model/hour` 可因峰谷/报价拆多行；日/月由 `usage_rollup_daily` 聚合，不重算。
4. 账目统一 `CNY`；上游原币保留在 `original`；`fx-stale` 仍用汇率但告警，`fx-missing` 才回退原币并标 `mixedCurrency`。
5. 峰谷按价格册的 IANA 时区解释；跨午夜窗口与 DST 都有测试。
6. 活动与窗口的优先级确定性排序：`priority` → scope 具体度 → `startsAt` → id。
7. v1 只接受 `stackPolicy = "exclusive"`；`"stack"` 在配置校验阶段报 `STACK_POLICY_NOT_IMPLEMENTED`，不静默降级。
8. 余额刷新失败保留上次好数据并标 `stale`；不写 0。
9. `money` 余额/成本必须带币种；账目币种为 `CNY`；缺汇率不按 1:1 猜。
10. token 统计只读 `unit = token`；`request/credit/percent` 单独成列。
11. ledger 去重按 `(sessionId, seq)` 水位；重放不双计。
12. 设置页不计算价格、不换算币种、不推导缓存命中率；全部读后端。
13. opencode 字段只经一次归一进入 `CatalogModel`；不在消费方二次映射。
14. `disabled` 映射为 `hidden`；执行拒绝必须显式 `blocked`。
15. 价格册主来源是上游 `PriceSource`；`models.dev` 只兜底；`manual` 只纠正被点名字段。
16. 上游价格拉取失败保留上次好价格；不写 0、不删已有时段或活动。
17. 手工汇率 7 天标 `fx-stale`，30 天按 `fx-missing`；不静默沿用过期汇率。
18. GC 只删已成功 rollup 的 90 天前小时行；rollup 失败不删。

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| 只用一个 `cost` 字段 + 时段乘数 | 表达不了绝对峰谷价、活动免费、套餐内价；乘数顺序会变成隐式规则。 |
| 在设置页/前端算成本 | 必然出现列表与账目两套值；改价后无法解释历史。 |
| 把有效价写回 `catalog_model` | 价格与目录生命周期不同；目录升级会覆盖价格，或价格刷新会伪造目录变化。 |
| 只手工维护价格 | 供应商调价/峰谷/活动变化频繁；手工维护必然滞后，且无法解释“上游就是这个价”。 |
| 用 models.dev 作为唯一价格源 | 没有峰谷、没有活动、没有余额/套餐；且只覆盖目录 provider。 |
| 直接用 models.dev 的 USD 价格入账 | 账目币种与供应商实际结算币种不一致；人民币账目需要 CNY 价与汇率证据。 |
| 按 1:1 或过期汇率换算 | 成本会系统性偏差；缺汇率必须显式标记，不能猜。 |
| 活动默认叠加 | 冲突顺序无法稳定解释；先 `exclusive`，需要时用显式 `stackPolicy`。 |
| 每天一行成本 | 峰谷/活动在同一天切换时无法表达；本设计按小时桶 + 日报价桶拆行。 |

## Consequences

正向：

- 设置页能同时回答“这家怎么计费、现在什么价、用了多少、还剩多少”。
- 峰谷/活动价成为可配置数据，不再是硬编码；历史账目可复现。
- 供应商/模型字段与 opencode 对齐，导入现有配置的成本低。
- 余额失败、混合币种、缓存命中率都有明确口径。

代价与风险：

- 上游价格源要逐家实现；供应商改版时适配器会坏，必须有 `stale` 与诊断。
- 价格册多一层数据与编辑面；需要校验窗口重叠、活动重叠、币种/汇率缺失。
- 小时行会增加行数；需要日 rollup 与保留策略。
- 余额适配器仍需逐家实现；新 provider 要一个 fetcher。
- 峰谷时区、DST、汇率时点是高风险测试面，必须用固定时钟覆盖。

### 落地顺序

交付顺序不在本笔记维护。账目与目录统一按 [`2026-12-10-llm-domain-delivery-plan.md`](2026-12-10-llm-domain-delivery-plan.md) 执行；本笔记只保留账目侧验收点。

### 已定口径

| 项 | 决定 |
|---|---|
| 上游价格源 | `deepseek`、`opencode`、`commandcode`、`zai`、`minimax` 接真实上游；其余用 `models.dev` 兜底并标 `unverified` |
| 汇率 | 第一版只手工维护；必须带 `asOf`；7 天标 `fx-stale`，30 天按 `fx-missing` |
| 活动叠加 | v1 只 `exclusive`；`stackPolicy` 保留，传 `"stack"` 报 `STACK_POLICY_NOT_IMPLEMENTED` |
| 小时保留 | 90 天；日 rollup 24 个月；每天先 rollup 再 GC |
| 余额刷新 | 10 分钟快档 / 1 小时慢档 + provider 覆盖；同 provider 单 in-flight |

后续可开，不阻塞第一版：ECB/供应商账单汇率、`stackPolicy: "stack"`、更长小时保留、更多上游价格源。
