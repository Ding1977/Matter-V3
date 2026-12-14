# Agent Note: Matter V3 交付计划

Status: proposed

## Problem

基础决策已定，但实施顺序、并行边界、目录落点与阶段门禁还没有一份可执行的口径。没有这份口径，第一个子规划会按自己的假设先落地，后续域再按另一套假设补，最后在服务端真相、包边界与版本策略上打架。

本笔记只拥有执行顺序、并行边界、目录规划、共享契约与阶段门禁。为什么这样定见 [`2026-12-12-matter-v3-foundations.md`](2026-12-12-matter-v3-foundations.md)；第一个子规划的详细设计见 [`2026-12-12-agent-upstream-unified-interface.md`](2026-12-12-agent-upstream-unified-interface.md)；正文与文档域见 [`2026-12-12-matter-document-model.md`](2026-12-12-matter-document-model.md)。

## Decision

### D1 · 八段序列

```mermaid
flowchart LR
  P0["P0<br/>基线与 0.3 契约"] --> P1["P1<br/>Agent 上游"]
  P0 --> P3["P3<br/>PM 核心"]
  P1 --> P2["P2<br/>LLM 迁移 + scope"]
  P3 --> P4["P4<br/>身份与权限"]
  P3 --> P5["P5<br/>实时协作"]
  P4 --> P5
  P1 --> P6["P6<br/>Agent 协作面 + 外部接口"]
  P5 --> P6
  P3 --> P7["P7<br/>独立前端"]
  P4 --> P7
  P5 --> P7
  P6 --> P7
  P2 --> P8["P8<br/>收口"]
  P7 --> P8
```

| 阶段 | 范围 | 依赖 | 出口判据 |
|---|---|---|---|
| **P0** | 装 `0.3.0-rc.2` 整列；读 `ctx.llm`、`LlmAdapter`、`storage-domain`、`storage-sqlite`、`remote-access`、`client-connection`、`session-projection`、`tool-todo`、`dsh-timeline`、`agent-team` 的 README 与类型；产出差异表；清点现有门禁与目录（细节见 [`2026-12-12-dsh-03-contract-baseline.md`](2026-12-12-dsh-03-contract-baseline.md)） | — | 差异表逐项有结论；本仓 `check:docs` 基线绿；0.3 包可在隔离目录启动 |
| **P1** | Agent 上游统一接入：`@matter/llm-agent` 契约与骨架、三家 adapter、注册插件、额度接缝 | P0 | M0 契约测试对 fake upstream 全绿；M1 一家全链路（设置面可见模型与积分窗口、带工具流式对话、额度耗尽不可重试、限流可重试、无凭据不注册）；M2/M3 其余两家；M4 账号池；M5 反代可选 |
| **P2** | LLM 域迁移：模型 seam / 设置 / 凭据 / 模型设置页 / token 计量迁官方；价格册、账目、余额、目录 merge、账目 UI 保留为产品层并消费 DSH seam；16 包改名 `@matter/*`（见 [`2026-12-12-llm-domain-migration.md`](2026-12-12-llm-domain-migration.md)） | P1 | 重叠能力 parity 测试绿；独有产品层消费 `ctx.llm` / `ctx.settings` / `ctx.credentials` / `ctx.tokenMeter`；改名后生成物重跑、门禁全绿 |
| **P3** | PM 核心 + 前端首屏：自建 `node:sqlite` 纯同步可重入事务层（脱离 `dsh-storage-domain` KV）、blocks + md ↔ blocks、`inline` 内联结构与原子拆并块、对齐 GitHub 的 `issue`（含复合写 `{ fields, md }`）/ `issue_assignee` / `project`、双源文档树（`matter \| repo`）、10 种交付物链接、`external_link` 与 `comment` 表占位、`rev` / `content_rev`、单行批量 outbox、G1–G3 门禁，并同步落地最小 `apps/host`、`@matter/client-data` 与 `@matter/ui-matter` V1 客户端插件（见 [`2026-12-12-pm-core.md`](2026-12-12-pm-core.md)、[`2026-12-13-block-inline-collaboration.md`](2026-12-13-block-inline-collaboration.md)、[`2026-12-14-client-ui-master-plan.md`](2026-12-14-client-ui-master-plan.md)） | P0 | md ↔ blocks 高频 10 类往返稳定；建单 → 多成员指派 → 改正文 → 原子拆并块（同 `requestId` 重放只建一块）→ 建双源文档树 → 挂交付物 → 关单门禁全通；并发冲突与幂等可复现；`VACUUM INTO` 备份恢复一次；G1–G3 负例可判红；浏览器可真实操作项目、工单与双源文档树，且客户端 bundle 零 `node:` / SQL |
| **P4** | 身份与权限 + `ui-identity`：accounts、workspaces、authorize、登录 / 邀请 / PAT、可选外部账号映射 `external_identity`、remote-access policy，并同步插入 `@matter/ui-identity` 插件（登录、邀请、人 + Agent 成员管理）（见 [`2026-12-12-identity-permissions.md`](2026-12-12-identity-permissions.md)） | P0、P3 | 两个非 owner principal 跑权限矩阵；同一角色的人与 Agent 结果一致；撤权立即生效；越权请求全部拒绝；未登录拦截与成员管理页面可用 |
| **P5** | 实时协作 + `ui-notifications`：outbox 分发、事件流、评论（`packages/interaction/comment`） / @ / 关注 / 通知、timeline 投影、presence（含块级软锁），并同步打通 `client-data` 事件流与 `@matter/ui-notifications`、评论区、活动时间线视图（见 [`2026-12-12-realtime-collaboration.md`](2026-12-12-realtime-collaboration.md)） | P3、P4 | 事件按订阅者过滤；断线续传；同块第二人看到锁提示；timeline 可重建且不含 transcript；双浏览器实测状态实时同步与通知收件箱可用 |
| **P6** | Agent 协作面、外部集成 + `ui-agent`：session 链接、`tool-todo` 投影、MCP server（资源+动作二段式）、webhook、仓库文档索引（`@matter/repo-docs`）与 GitHub 主权同步（`@matter/sync-github`），并同步插入 `@matter/ui-agent` 插件（会话卡、Todo、仓库 14 层文档树视图、GitHub PR/CI 与审批分卡片）（见 [`2026-12-12-agent-collaboration-external.md`](2026-12-12-agent-collaboration-external.md) 与 [`2026-12-14-dsh-workflow-and-github-sync.md`](2026-12-14-dsh-workflow-and-github-sync.md)） | P1、P5 | 单详情页实时可见关联会话、当前 todo、时间线、仓库 Note 与 PR/CI 卡片；MCP 工具按 member + scope 鉴权；GitHub 同步防环与 `assignees` 双通道投射通过；webhook 签名与重试可用 |
| **P7** | 前端整合与收口：整合已交付的 `@matter/ui-llm` 与外观主题、视觉与响应式打磨、桌面壳团队 / 本地双模式切换、跨机双浏览器与客户端契约总验收（见 [`2026-12-14-client-ui-master-plan.md`](2026-12-14-client-ui-master-plan.md)） | P2–P6 | 两台机器浏览器直连服务端；全部 UI 插件齐备且客户端 bundle 无 `node:` / SQL / 服务端实现；桌面壳可切换模式 |
| **P8** | 收口：8 条门禁能判红、文档按 14 层归位、升级指南与持久化变更、月度升级流程跑通一次（见 [`2026-12-12-closeout.md`](2026-12-12-closeout.md)） | 全部 | 门禁负例可复现；文档无放错层；0.3 升级演练通过 |

八段不含 Cycle / Module（以及后置可选的块内瞬态 Y.Doc 协同会话）：功能对齐已定，排期在其后。接入时按[事件契约笔记](2026-12-12-realtime-collaboration.md)的预留规则扩展 `type` / `entity.kind` / `timeline_entry.subject_kind` 三处联合，不改动本计划的阶段判据。

### D2 · 并行与硬依赖

可并行：

- P3 与 P1 / P2 无依赖，可在 P0 之后同时开工。
- P1 内部三家 adapter 在 M1 契约冻结后互不依赖；共享骨架先于厂商实现。
- P3 内部 blocks 转换与存储事务层可并行，但都必须在 issue 域落库前完成。
- P5 的评论 / 通知与 timeline 投影可并行，但都依赖 P3 的 `activity` 与 outbox。

硬依赖：

- P0 的 0.3 差异表冻结前，P1 不写 adapter 契约；若 `LlmAdapter` 与 0.2.3 不同，以 0.3 为准。
- P1 的 `registry` 目录源与额度接缝冻结前，P2 不改 LLM 目录与账目。
- P3 的 `content_rev`、`rev`、`blockRev` 与 `inline` 语义冻结前，P4 / P5 不写并发与实时事件；块操作幂等键未冻结前，P5 不做事件重放。
- P4 的 `member` principal 与资源种类冻结前，P5 / P6 不写 ACL 过滤。
- P5 的 timeline 事件形状冻结前，P6 不做 MCP timeline 资源。

### D3 · 目录规划

```text
packages/
├── llm/
│   ├── llm-agent/              @matter/llm-agent
│   ├── llm-agent-qoder/        @matter/llm-agent-qoder
│   ├── llm-agent-trae/         @matter/llm-agent-trae
│   ├── llm-agent-workbuddy/    @matter/llm-agent-workbuddy
│   ├── llm-catalog-kit/        @matter/llm-catalog-kit
│   ├── llm-catalog/            @matter/llm-catalog
│   ├── llm-pricing/            @matter/llm-pricing
│   ├── llm-ledger/             @matter/llm-ledger
│   ├── llm-balance/            @matter/llm-balance
│   ├── llm-accounting/         @matter/llm-accounting
│   ├── llm-serving/            @matter/llm-serving
│   └── llm-source-pi-ai/       @matter/llm-source-pi-ai
├── storage/
│   ├── storage/                @matter/storage
│   ├── storage-sqlite/         @matter/storage-sqlite
│   ├── blocks/                 @matter/blocks
│   └── vocab/                  @matter/vocab
├── pm/
│   ├── issue/                  @matter/issue
│   └── project/                @matter/project
├── kb/
│   └── document/               @matter/document
├── interaction/
│   ├── comment/                @matter/comment
│   ├── subscription/           @matter/subscription
│   ├── notification/           @matter/notification
│   └── presence/               @matter/presence
├── agent/
│   ├── session-link/           @matter/session-link
│   ├── timeline/               @matter/timeline
│   ├── todo/                   @matter/agent-todo
│   ├── tool-session/           @matter/tool-session
│   ├── tool-timeline/          @matter/tool-timeline
│   ├── tool-todo/              @matter/tool-todo
│   └── mcp/                    @matter/mcp
├── integration/
│   ├── repo-docs/              @matter/repo-docs
│   └── sync-github/            @matter/sync-github
├── identity/
│   ├── accounts/               @matter/accounts
│   ├── workspaces/             @matter/workspaces
│   └── authorize/              @matter/authorize
├── api/
│   ├── gateway/                @matter/gateway
│   ├── remotes/                @matter/remotes
│   ├── issue-controller/       @matter/issue-controller
│   ├── project-controller/     @matter/project-controller
│   ├── document-controller/    @matter/document-controller
│   ├── comment-controller/     @matter/comment-controller
│   ├── identity-controller/    @matter/identity-controller
│   ├── notification-controller/@matter/notification-controller
│   ├── session-controller/     @matter/session-controller
│   ├── timeline-controller/    @matter/timeline-controller
│   ├── llm-controller/         @matter/llm-controller
│   ├── llm-accounting-controller/ @matter/llm-accounting-controller
│   └── realtime-controller/    @matter/realtime-controller
├── client/
│   ├── shared/                 @matter/client-shared
│   ├── data/                   @matter/client-data
│   ├── ui-matter/              @matter/ui-matter
│   ├── ui-agent/               @matter/ui-agent
│   ├── ui-identity/            @matter/ui-identity
│   ├── ui-notifications/       @matter/ui-notifications
│   └── ui-llm/                 @matter/ui-llm
└── test-support/
    └── llm-e2e/                @matter/llm-e2e

apps/
├── host/                       DSH host 装配 + 启动 + 配置
└── web/                        独立客户端构建与入口
```

现有 16 个 `@matter/*` 包的处置：

| 现包 | 处置 |
|---|---|
| `llm-pi-ai`、`llm-source-pi-ai` | P2 迁到官方 `dsh-llm-pi-ai` 后退场 |
| `ui-settings-models` | P2 迁到官方 `dsh-client-ui-settings-models` 后退场 |
| `llm-catalog-kit`、`llm-catalog`、`llm-pricing`、`llm-ledger`、`llm-balance`、`llm-accounting`、`llm-serving` | 保留为产品层，改名 `@matter/*`，改为消费 DSH seam |
| `llm-controller`、`llm-accounting-controller`、`ui-accounting`、`llm-e2e` | 保留并改名；`ui-accounting` 与设置面合并进 `ui-llm` |

改名要同步 `package.json`、`src` / `tests` 引用、`scripts`、`docs/{architecture,dependency-catalog,module-graph,subsystems/llm}.md`、`.github/workflows/ci.yml`、`.agents/notes/*`、`tsconfig.host.json` 的 `paths`、`packages/product-classification.json`，然后重跑生成物门禁。

### D4 · 共享契约

| 契约 | 冻结内容 | 消费者 |
|---|---|---|
| Principal | `owner` 破窗；`member` 带 `memberKind: human \| agent`；授权只看角色 / 资源 / scope | 所有 controller、实时过滤、MCP |
| 正文 | `blocks` 真相（托管文档）与 Git 原始 `md`（仓库文档）；`md` 投影；`content_rev`；`inline` 形状、mention 身份与块操作幂等键见 [`2026-12-13-block-inline-collaboration.md`](2026-12-13-block-inline-collaboration.md) | issue、document、Agent 工具、搜索、导出 |
| 并发 | 元数据 `rev`；正文 `content_rev`；块 `id + rev`；冲突显式返回 | issue、document、前端 |
| 活动与 outbox | 同事务写 `activity` + `outbox`；派生投影由 outbox 异步更新 | 实时、timeline、通知、FTS |
| Timeline | `seq`、subject、kind、actor、session、payload 摘要、visibility、source | 单详情、文档详情、MCP、webhook |
| 外部入口 | 全部映射到 `member` + scope；MCP、HTTP、ACP、Webhook、Plugin 五个入口 | 外部 Agent、CLI、集成 |

### D5 · 阶段门禁

| 门禁 | 判红条件 |
|---|---|
| G1 存储唯一写 | 业务包出现第二条写库路径，或绕过 `DbFacet` |
| G2 SQL 只在 provider | `storage-sqlite` 之外出现 SQL 字符串或 `db.prepare` |
| G3 正文契约 | Agent 工具 / 外部 HTTP / `document.get` 出现 `blocks` 字段（编辑器通道除外） |
| G4 鉴权必经 | controller 写方法未调用策略；授权路径出现 `memberKind` 分支 |
| G5 timeline 可重建 | 条目缺 `source_kind` / `source_id`，或 payload 含完整 transcript / 工具参数 |
| G6 外部入口 | MCP / HTTP / ACP / Webhook 出现匿名写、自报 actor 或 owner 令牌 |
| G7 会话非真相 | 从 session 文本 / 摘要推导 issue 状态，或把 transcript 写入 Matter 表 |
| G8 版本锁 | `0.3.0-rc.2` 整列或 `cordis 4.2.0` 被 `^` 放宽；生成物过期 |

G3 与 G5 的判定细节分别归[正文契约笔记](2026-12-12-matter-document-model.md)的 D8 与[实时协作笔记](2026-12-12-realtime-collaboration.md)的 D8；本表只列跨阶段判据。扩张判据时先改归属笔记，再回来对齐本表。

### D6 · 版本与升级

版本精确锁定，不用 `^`；Node 按 DSH 声明取 `^24.22.3 || >=26.13.1`。月度升级固定重验五项：Typert 生成、client modules boot、remote-access 非 owner 策略、session projection、storage-domain。升级失败回退到上一组精确版本，不做部分升级。

### D7 · 回退开关

| 阶段 | 开关 | 回退 |
|---|---|---|
| P1 | `llmAgent.mode = shadow \| live` | shadow 只读目录与额度，不注册 adapter |
| P2 | `llm.route = official \| product` | 回退到产品层现有路由 |
| P3 | `storage.backend = sqlite \| memory` | 回退到内存 SQLite（`:memory:`），仅测试与开发用 |
| P4 | `identity.mode = single-owner \| members` | 回退到 owner 破窗，保留成员表 |
| P5 | `realtime.mode = off \| preview \| on` | 关事件流，页面退回轮询 |
| P6 | `mcp.enabled = false` | 关外部入口，不影响域 |

回退只影响读 / 写的一侧，不删除已写入数据；删除由后续清理单独立处理。

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| 大爆炸一次交付 | 失败时无法判断是版本、存储、身份还是正文；没有阶段门禁与回退开关。 |
| 先做 PM 核心，再做 Agent 上游 | P1 决定 LLM 域的 `registry` 目录源与额度接缝；顺序反过来会让 P2 先按 pi-ai 假设落一版，再返工。 |
| 先做身份，再做域 | 身份需要域的资源种类声明；先做身份会先造一套没有资源的策略。 |
| P3 与 P4 合并 | 域与权限的验收面不同；合并会让 P3 的正文 / 存储问题被权限问题掩盖。 |
| 立即做多租户 | 当前只需要单部署多成员；多租户会把权限、备份、计费、运维全部翻倍。 |
| 把计划写成 docs 里的 reference | docs 只写当前状态；计划与决策归 Agent Notes。 |

## Consequences

正向：

- 八段序列与并行边界让 P3 可以在 P1 / P2 期间独立推进，不被 LLM 迁移阻塞。
- 共享契约先冻结，P4 / P5 / P6 不会各自造 principal、正文或 timeline 形状。
- 每段有回退开关，失败不拖垮已上线部分。
- 目录规划一次给出包名与 scope，后续新增包不再讨论命名。

代价与风险：

- P0 的 0.3 差异表是硬前置；跳过它会让 P1 契约按 0.2.3 写错。
- 自建 SQLite 事务层与 md ↔ blocks 解析器是最大工作量，P3 的排期必须留出返工余量。
- 单 DSH home 的成员隔离需要实测；P4 的退出判据必须包含 session / 工作目录 / 凭据的可见性检查。
- 16 包改名会牵动生成物与路径配置，必须与 P2 同批完成。
- 门禁先落 8 条；新增判据要能判红，不接受只写文档的规则。

验证要求：

- 每个阶段按 D5 的门禁逐条跑负例；负例不可复现即视为门禁未落地。
- P8 必须用一次真实月度升级演练证明 D6，不接受只写版本号。
- 本笔记与基础决策冲突时，以基础决策为准；实现中发现新事实，先更新基础决策，再改本计划。
