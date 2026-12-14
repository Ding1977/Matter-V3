# Agent Note: Matter V3 基础决策

Status: proposed

## Problem

Matter V3 要在本仓绿地重建。当前仓库是 LLM 域工作区，只有 `packages/llm/*`、`packages/api/llm-*`、`packages/client/ui-*` 与一个裸 Vite demo；没有 PM 域、文档域、存储事务层、身份域，也没有可启动的 Matter host。

重建必须先回答四个无法由代码表达的问题：服务端真相放在哪、哪些能力复用 DSH、身份与权限归谁、正文与文档域以什么为契约。这四个答案决定后续每个子规划的边界；答错会制造第二套真相或第二套身份。

## Decision

### D1 · 绿地与服务端真相

Matter V3 在本仓重建，不迁回 `dsh-forge`。服务端是唯一写者：业务数据、正文、活动流、outbox、权限与审计都在服务端；客户端只做渲染、交互、缓存与乐观更新。

数据真相落在服务端 SQLite。DSH 的 `dsh-storage-sqlite` 是 document-per-row 的 KV backend，`dsh-storage-domain` 绑定在 `KvFacet` 上，两者均不提供关系表跨表查询、跨域事务与迁移。因此 Matter 基于 Node 24 原生 `node:sqlite` 自建 `@matter/storage` 的 `DbFacet`（纯同步可重入 `transaction` / `query` / `migrate` / `backup`）与 `@matter/storage-sqlite` 独占 PM 业务真相，用 `zod` 做边界校验、Cordis 事件发 `matter/outbox-committed`；DSH 的 `dsh-storage-domain` 只留给 DSH 原生设施使用，杜绝双份真相。

```mermaid
flowchart TB
  subgraph C["客户端"]
    WEB["Web SPA"]
    DESK["桌面壳（可选）"]
    EXT["外部 Agent / CLI / IDE"]
  end

  subgraph S["Matter 服务端（单进程 DSH host 树）"]
    GW["API Gateway<br/>Remote RPC + HTTP"]
    AUTH["身份与鉴权<br/>成员 / 角色 / PAT"]
    CTL["域 Controller"]
    DOM["业务域<br/>issue · project · document · comment"]
    AG["Agent 协作<br/>session 链接 · timeline · todo"]
    ST["存储<br/>自建事务层 + DSH storage-domain"]
    RT["实时<br/>outbox → 事件流"]
  end

  subgraph D["DSH 0.3 运行时"]
    LLM["ctx.llm"]
    SES["session / session-projection"]
    TOOL["ctx.tools / tool-todo / timeline / agent-team"]
    STORE["storage / credentials / settings"]
  end

  DB[("SQLite<br/>业务表 + activity + outbox + FTS5")]
  OBJ[("对象存储")]

  WEB --> GW
  DESK --> GW
  EXT --> GW
  GW --> AUTH
  GW --> CTL
  CTL --> DOM
  CTL --> AG
  DOM --> ST
  AG --> ST
  ST --> DB
  ST --> OBJ
  DOM --> STORE
  AG --> SES
  AG --> TOOL
  CTL --> LLM
```

### D2 · 运行时与版本

运行时取 DSH `0.3.0-rc.1` 整列，`cordis` 锁 `4.2.0`，Node 需要 `^24.22.3 || >=26.13.1`（P0 实测 Node `24.20.0` 只报 `EBADENGINE` 仍可启动，但发布前必须满足声明）。版本精确锁定，不用 `^`；按月跟随官方升级，每次升级固定重验 Typert 生成、client modules boot、remote-access 非 owner 策略、session projection、storage-domain。

本地 `~/Projects/dsh-src` 是 `0.2.3-alpha.4`，没有 0.3 tag，也没有 storage / session / todo / team 源码；`default-workspace` 的依赖图是 0.2.3 口径。0.3 的真实契约只能从 npm 包读 README 与类型。因此交付计划把「取得 0.3 契约」作为 P0，任何实现不得早于 P0 的差异表；核对清单与已核实事实见 [`2026-12-12-dsh-03-contract-baseline.md`](2026-12-12-dsh-03-contract-baseline.md)。

### D3 · 复用 DSH 设施

能复用的不重造：

| 能力 | 复用 |
|---|---|
| RPC 与鉴权传输 | `dsh-api-gateway`、`dsh-client-connection`、`dsh-host-authentication-token`、`dsh-api-remote-access` |
| 客户端装配 | `dsh-client-modules`、`dsh-host-webserver` |
| 存储形态 | `dsh-storage`、`dsh-storage-domain` |
| 会话与投影 | `dsh-session`、`dsh-session-projection`、`dsh-session-query-sqlite` |
| todo | `dsh-tool-todo`（`dsh-timeline` 是实验 bundle，P6 不启用） |
| 多 Agent | `dsh-agent-team`、`dsh-subagent-*` |
| 模型 seam | `dsh-llm`、`dsh-llm-retry`、`dsh-token-meter` |
| 凭据与设置 | `dsh-credentials`、`dsh-settings` |

Matter 只自建 DSH 没有的能力：身份与成员角色、issue / project / document / comment 域、md ↔ blocks、文档树与交付物链接、实时 outbox 与 ACL 过滤、MCP server、webhook，以及 Agent 上游适配。

### D4 · 身份：成员与角色，Agent 与 Human 同等

服务端自建身份。`owner` 是部署所有者与破窗账号；日常账号统一为 `member`，带 `memberKind: human | agent`。`memberKind` 只用于显示与审计，不参与授权。

权限只看角色、资源与令牌 scope。Agent 被邀请为 `member` 就拥有 `member` 的全部权限；被授予 `admin` 就拥有 `admin` 的全部权限。需要收窄时用令牌 scope，scope 对人也同样适用。实施者不得关闭自己实施的单，这条四眼原则按关系执行，不按物种。

### D5 · 正文与文档域

正文契约取 md，块是真相。记录保存 `blocks`（正文真相）与 `md`（物化投影）；对外 RPC、HTTP、Agent 工具只读写 `md`，富编辑器走 blocks 通道。md 写必须解析成功才落盘，不支持的结构显式拒绝；规范 md 由 blocks 重算。

文档域有层级：`folder` / `doc`，`parent_id`、`path`、`sort`。单的文档型产出物落到文档树，单只放链接、摘要与验收引用；`document_link` 的 `role` 区分 `spec / plan / report / reference / deliverable / review`。单关单必须有 `deliverable` 链接或显式「无交付物」理由。

细节归 [`2026-12-12-matter-document-model.md`](2026-12-12-matter-document-model.md)。

### D6 · 评审

Matter 不建自有评审域。没有 `REV` 实体、`ReviewRun` 表、verdict 字段或分级 flag；代码评审由 DSH `dsh-code-review` 技能在代码变更上执行，评审报告作为文档进文档树并链接到单。

### D7 · 包 scope

Matter 自有包统一 `@matter/*`。现有 16 个 `@matter/*` 包在 LLM 迁移同一批改名；改名同步 `package.json`、`src` / `tests` 引用、`scripts`、`docs` 生成物、`.github` 与 `tsconfig.host.json` 的 `paths`，然后重跑生成物门禁。门禁本身不绑 scope。

### D8 · 非目标

本版不做多租户 SaaS、跨地域多活、离线优先双向同步、SSO / SCIM、自建计费席位，也不自建 Agent runtime 或会话日志。「不做全量 CRDT」指不把整篇正文的 CRDT 副本当作真相；块内联内容的字符级合并不在禁止范围内，其边界归 [`2026-12-12-matter-document-model.md`](2026-12-12-matter-document-model.md) 的 D1。

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| 迁回 `dsh-forge` 继续改 | 旧树 31 包与旧数据是包袱；绿地才能按 0.3 契约一次成型。 |
| 保留本仓现有 `@matter/*` scope | 与官方 `@deepseek-ai/dsh-*` 混淆；官方已有同能力的 `dsh-client-ui-settings-models`，重名会让包门禁与读者都难分辨。 |
| 每成员独立 DSH home | 隔离更强，但成员、会话、凭据、工作目录都要复制一套，成本与升级面成倍。 |
| 现在就做多租户 | 权限、备份、计费、运维全部翻倍；当前只需要单部署多成员。 |
| 自建 Agent runtime | Agent 本体是 DSH；自建等于重写引擎，还要维护会话日志与工具管线。 |
| 保留自有评审域 | 评审是流程，不是 Matter 的产品能力；DSH 已有官方评审技能，重复建域只会制造第二套 verdict。 |
| 正文以 md 为唯一真相 | md 无法无损表达 `view` / `syncedBlock` / 多栏等块；把 md 当真相会丢结构。 |
| 正文以 blocks 为唯一契约 | Agent 与外部系统只方便写 md；不提供 md 契约会逼每个接入方理解 28 种块。 |

## Consequences

正向：

- 服务端真相、DSH 复用、自建身份、md 契约四条边界一次定死，后续子规划只在本文件划定的范围内深化。
- 0.3 整列锁定后，Typert、client modules、remote-access、session projection 的版本漂移有统一处理点。
- Agent 与 Human 同角色同权限，避免按物种写两套授权分支。
- md 契约让 Agent / 外部系统不必理解块树；blocks 真相保住富内容与引用。

代价与风险：

- 自建 SQLite 事务层与 md ↔ blocks 解析器是本版最大工作量，DSH 没有可直接复用的实现。
- 0.3 是 rc 线，升级节奏由官方决定；P0 的差异表与月度重验是必要成本。
- 单 DSH home + 服务端身份跑 Agent，成员隔离完全依赖 Matter 策略；同 host 上多成员的 session / 工作目录 / 凭据是否互相可见，必须在 P4 实测。
- 现有 16 个 `@matter/*` 包改名会牵动生成物与路径配置，必须与 LLM 迁移同批完成，避免二次返工。
- 仓库里 `default-workspace/matter-v3-architecture-2026-12-10.md` 是放错层的旧稿，由本笔记与交付计划取代，实现前删除。

验证要求：

- P0 产出「0.3 实际契约 vs 假设」差异表，逐项核对本文件 D2 / D3 列出的包。
- P3 用 md ↔ blocks 往返测试证明 D5；P4 用两个非 owner principal 的权限矩阵证明 D4。
- 交付顺序与阶段门禁归 [`2026-12-12-matter-v3-delivery-plan.md`](2026-12-12-matter-v3-delivery-plan.md)。
