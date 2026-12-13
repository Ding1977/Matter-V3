# Agent Note: LLM 域迁移与 scope 改名（P2）

Status: proposed

## Problem

本仓现有 LLM 域是 16 个 `@matter/*` 包，覆盖目录、价格、账目、余额、模型设置页与两个控制器。DSH 0.3 已经提供模型 seam、设置、凭据、pi-ai 适配、token 计量与官方模型设置页；但官方没有本仓独有的价格册、小时账目、五家余额、目录 merge/diff 与账目 UI。

P2 要同时解决两件事：把重叠能力迁到官方、把独有能力保留为 Matter 产品层；并把 16 个 `@matter/*` 包改成 `@matter/*`，避免与官方包重名。

## Decision

### D1 · 能力映射

| 本仓现有 | 处置 | 理由 |
|---|---|---|
| `llm-pi-ai`、`llm-source-pi-ai` | 迁到官方 `dsh-llm-pi-ai`，本仓包退场 | 官方已有 pi-ai 适配与路由意图 |
| `ui-settings-models` | 迁到官方 `dsh-client-ui-settings-models`，本仓包退场 | 官方已有模型设置页；本仓同名包与官方重名 |
| token 计量相关 | 迁到 `dsh-token-meter`、`dsh-session-log-deepseek` | 官方已有 replay-aware 计量 |
| 凭据与设置 | 消费 `dsh-credentials`、`dsh-settings` | 官方已有 seam；本仓不再自建第二套 |
| `llm-catalog-kit`、`llm-catalog`、`llm-serving` | 保留为产品层，改名 `@matter/*` | 目录 merge/diff、served/selectable、来源注册是产品能力 |
| `llm-pricing`、`llm-ledger`、`llm-balance`、`llm-accounting` | 保留为产品层，改名 | 价格册、小时账目、余额、活动与账目是官方没有的产品能力 |
| `llm-controller`、`llm-accounting-controller` | 保留并改名 | 设置面与账目面的读 / 写 facade |
| `ui-accounting` | 并入 `ui-llm` | 与设置面共享一次读取，避免两套查询 |
| `llm-e2e` | 保留并改名 | 产品层端到端夹具 |

官方没有 `llm-catalog` / `llm-pricing` / `llm-ledger` / `llm-balance` / `llm-accounting` / `llm-serving`；删掉这些包等于丢功能。功能完整性由 parity 测试与双跑保障，不靠「看起来像」。

设置页实施决定（2026-12-14）：官方 `dsh-client-ui-settings-models` 只列 configurable providers，不显示 `qoder-agent` / `trae-agent` / `workbuddy-agent` 三个 Agent 路由，也没有价格、账目、余额、用量列。用户确认保留产品页，并合并为 `@matter/ui-llm`；官方 base 设置页不重复挂载。

### D2 · 迁移顺序

```text
1. 读 0.3 契约（P0）
2. 产品层改为消费官方 seam（不删能力）
3. 重叠包切到官方实现，parity 双跑
4. 退场本仓重叠包
5. scope 改名 @matter/*
6. 重跑生成物与门禁
```

P2 不先删包。先让产品层消费 `ctx.llm` / `ctx.settings` / `ctx.credentials` / `ctx.tokenMeter`，再把官方实现接上；双跑期间新旧两侧同时读同一份 fixture，输出不一致就不切。

### D3 · parity 测试

| 能力 | fixture | 判据 |
|---|---|---|
| 模型目录 | 固定 provider / model 快照 | `providerKeyOf` / `modelKeyOf`、模型成员、served/selectable 三集合一致 |
| 价格册 | 固定价格源与汇率快照 | 峰谷、活动、CNY / 原币、`pricingRef` 一致 |
| 账目 | 固定使用行与小时边界 | 行数、金额、rollup、GC 结果一致 |
| 余额 | 五家响应夹具 | 成功 / stale / 失败三态一致 |
| 设置面 | 同一份目录 + 账目读面 | 模型列、账目列、用量列字段一致 |
| token 计量 | 固定流与 usage | 输入 / 输出 / cache / reasoning 计数一致 |

账目 usage 实施决定（2026-12-14）：Host 监听官方 `session/event` 的 `assistant/message` usage，按 `session.requestHeader().config` 归属 provider/model；`tapStreamUsage` 已删除。价格、小时账目、余额没有官方 seam，继续由产品 golden snapshot 覆盖。

parity 测试不依赖网络；所有上游响应走夹具。双跑周期至少一个发布周期，期间用开关切换读源，写源只留一个。

### D4 · scope 改名

改名顺序固定：

1. `packages/*/*/package.json` 的 `name`、`dependencies`、`peerDependencies`。
2. `src` / `tests` 的 import 与类型引用。
3. `tsconfig.host.json` 的 `paths`、`tsconfig.json` 的 references。
4. `packages/product-classification.json`。
5. `scripts` 中的包名与生成器输入。
6. `docs/{architecture,dependency-catalog,module-graph,subsystems/llm}.md`。
7. `.github/workflows/ci.yml`、`.agents/notes/*`、`.dsh-pr/*`。

改完重跑 `catalogs`、`packages`、`doc-sync` 与 `typecheck:llm`。门禁不绑 scope，但生成物会引用包名，必须一起更新。

### D5 · 路由与默认模型

官方 `dsh-llm-pi-ai` 接管 pi-ai 路由后，路由 id 保持不变；默认模型、profile 中的 provider 名、账目历史里的 `provider/model` 键不因迁移改变。

本仓产品层的路由 id 与官方路由 id 不得相撞；相撞时以官方为准，产品层改自己的后缀。注册仍是全有全无，撞一条即整批不提交。

### D6 · 依赖方向

```text
@matter/llm-controller → @matter/llm-* → DSH ctx.llm / ctx.settings / ctx.credentials
```

官方包不得 import 任何 `@matter/*`；产品层可以 import 官方 seam，但不把官方实现类型复制进自己的公共面。控制器只做投影与编排，不写厂商协议。

### D7 · 门禁

| 门禁 | 判红 |
|---|---|
| parity | 任一能力双跑输出不一致 |
| 删除保护 | 官方没有对应能力的包被删除 |
| scope | 非官方包仍使用 `@matter/*` |
| 生成物 | 改名后 `catalogs` / `packages` / `doc-sync` 未重跑或仍引用旧名 |
| 依赖方向 | 官方包 import `@matter/*` |
| 路由冲突 | 产品层与官方路由 id 相撞 |
| 默认模型 | 迁移后默认模型解析失败或指向已退场包 |

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| 全部迁到官方，删掉产品层独有包 | 价格册、账目、余额、目录 merge 官方没有；删掉等于丢功能。 |
| 全部保留 `@matter/*` | 与官方包重名，读者与门禁都难分辨；官方已有同能力包。 |
| 先改名再迁移 | 改名会牵动生成物与路径，迁移又会改依赖；两批改动叠在一起无法判断回归来源。 |
| 先迁移 UI，再迁移模型 seam | UI 依赖控制器读面；读面未切官方前迁 UI 会出现两套数据。 |
| 双跑无限期保留两套实现 | 两套真相会漂移；双跑必须有退出日期与删除单。 |

## Consequences

正向：

- 重叠能力由官方维护，本仓只保留产品差异化部分。
- 16 包改名后，`@matter/*` 与官方 `@deepseek-ai/dsh-*` 一眼可分。
- parity 测试把「功能完整」变成可复现的判据，而不是口头承诺。
- 路由 id 与历史账目键保持稳定，迁移不破坏默认模型与历史成本。

代价与风险：

- 双跑期要维护两套读源，开关与夹具成本不低。
- 官方 `dsh-llm-pi-ai` 的模型目录与凭证策略可能与本仓假设不同；P0 差异表必须先给出结论。
- 16 包改名会牵动生成物、CI 与文档；漏一处就出现旧名悬空引用。
- 官方 `ui-settings-models` 的能力面未必覆盖本仓现有设置页；缺失项要么补到官方包，要么保留薄扩展。

验证要求：

- 每个能力至少一个 fixture 的 parity 测试；双跑不一致时禁止切读源。
- 改名后用 `rg '@matter/'` 检查非官方包零命中；官方包只以 `@deepseek-ai/dsh-*` 出现。
- P2 完成后，P1 的 adapter 目录源与 P3 的账目读面都从官方 seam 取数，不再读本仓旧实现。
