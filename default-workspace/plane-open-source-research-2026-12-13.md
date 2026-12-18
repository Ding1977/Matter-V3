# Plane 开源项目调研：架构、功能、技术栈与 Matter 差异

> 类型：调研工作稿（非决策记录）。决策理由归 Agent Notes，本文只承载外部事实与对比。
> 调研日期：2026-12-13。动态数据（Stars、Issue 数、模型清单）为该日快照。
> 结论先行：Plane 是「独立多服务 SaaS 型 PM 套件」，Matter 是「DSH 之上的 Agent 原生协作工作台」。功能表面重叠约三到四成，形态与语言栈不兼容；Plane 只能以外部系统身份通过 MCP/HTTP 接入 DSH，不能作为 DSH 插件复用。**Plane 的 Agent 与 MCP server 能力已落地，原先「Agent 一等公民」「MCP server」作为 Matter 差异化卖点的论证不成立**，真正的差异在「Agent 运行时与工作是否同源」。

## 0. 本轮修订说明

第一版报告基于 README、架构文档与仓库元数据，把 Plane 的 AI 判断为「功能点」，并据此把「Agent 一等公民」「MCP server」列为 Matter 独有。核实 `docs.plane.so/ai/*` 与 `developers.plane.so/dev-tools/mcp-server` 后，这两条**均被推翻**：

| 原判断 | 核实结果 | 影响 |
|---|---|---|
| Plane 无 MCP 客户端，Matter 反向集成需自建 | Plane AI 内置 MCP connectors，是标准 MCP 客户端 | §6.2 集成路径重写 |
| Plane 无 MCP server，属 Matter 独有 | Plane MCP server 已发布，MIT 许可，v0.3.3 含 30 工具 / 207 动作 | §7.3 差异表重写 |
| Plane 的 Agent 只是功能点 | Plane Agents 有独立身份、可被 @、可被指派、有 trigger 与 sessions | §7.1 定位差异重写 |
| 数据模型只能推断 | 已取得 `db/models/__init__.py` 全量导出，约 70 个类 | §4.4 转为已核实 |
| 编辑器只写了「ProseMirror + Yjs」一行 | 已核实为 Tiptap v3 + Yjs，五种格式表示，且 Plane 无块级文档实体 | 新增 §7.5 |

保留成立的差异：部署形态、语言栈、真相模型（双库）、许可（AGPL vs MIT）、LLM 账目域、Agent 授权哲学。

## 1. 项目定位

| 项 | 事实 |
|---|---|
| 仓库 | [makeplane/plane](https://github.com/makeplane/plane)，默认分支 `preview` |
| 自我描述 | Open-source Jira, Linear, Monday, and ClickUp alternative；管理任务、sprint、文档与 triage |
| 官网 / 文档 | [plane.so](https://plane.so) / [docs.plane.so](https://docs.plane.so) / [developers.plane.so](https://developers.plane.so) |
| 许可 | 主产品 AGPL-3.0；**MCP server 单独为 MIT** |
| 创建时间 | 2022-11-19 |
| 最近推送 | 2026-12-12 |
| Stars / Forks | 64,182 / 6,728（2026-12-13 快照） |
| Open Issues | 1,283 |
| 主语言 | TypeScript（后端为 Python） |

### 1.1 版本矩阵（关键前提）

Plane 不是「一个开源仓库」，而是共享内核的多个 edition（[自托管 101](https://developers.plane.so/self-hosting/self-hosting-101)）：

| 部署形态 | Plan | 说明 |
|---|---|---|
| Cloud | Free / Pro / Business / Enterprise | 新功能最先上线 |
| 自托管 Community | 免费，AGPL-3.0，无席位限制 | **独立代码库与发布节奏**，功能最后到达 |
| 自托管 Commercial | 按席位 + 按需 | 需要许可校验（Prime portal） |
| 自托管 Airgapped | 按席位 | 完全离线，无许可服务器依赖 |

功能新鲜度排序为 **Cloud → Commercial → Community**。这意味着 GitHub 上的 Community 版**不等于产品全貌**：Plane AI 的多数能力（AI agents、页面 AI 输入、AI blocks）标注为 Pro / Business，且 AI agents 明确写着「If you don't see the toggle, native agents are not yet available on your plan or instance」。

对标结论：**若要「对标 Plane」，对标对象应是 Commercial，而不是 AGPL 仓库。**

## 2. 功能拆解

### 2.1 核心 PM 功能（README 明示）

| 模块 | 说明 |
|---|---|
| Work Items | 工单：富文本、附件、子属性、关联工单、子工单 |
| Cycles | 迭代 / Sprint，含 burn-down |
| Modules | 把复杂项目拆成更小单元 |
| Views | 保存过滤器并共享 |
| Pages | 富文本文档（Wiki 与项目页） |
| Analytics | 跨工作区数据的洞察与趋势 |

### 2.2 AI 能力（已核实，远超初版判断）

Plane AI 是内嵌的一层，不是侧边聊天框（[Plane AI 文档](https://docs.plane.so/ai/plane-ai)）：

| 能力 | 说明 |
|---|---|
| 三种自主模式 | **Ask**（只读问答）、**Build**（先出 action card 再确认执行）、**Autopilot**（跳过确认直接执行） |
| 工作区检索 | 检索工单及其全部属性、项目、cycle、module、view、teamspace、initiative、page 全文、成员与角色 |
| 写操作 | 建改工单、指派、标签、归档、评论、记工时、建关联、建子工单；建 cycle / module / page / label / state / estimate；管理 intake、stickies、initiative、teamspace |
| 图表 | 柱状、饼图、折线、堆叠柱，可追问重新出图 |
| Cycle 指标 | 完成度、范围变更、按状态 / 人 / 优先级拆分、burndown |
| 页面内 AI | 流式写入编辑器、**逐块 accept / reject 提案**、AI blocks、页面摘要、选中文本改写（paraphrase / simplify / elaborate / summarize / get title） |
| 工单编辑器 AI | 生成描述 |
| 重复检测 | **向量检索**判相似，创建时自动触发，最多 5 条候选，可标记 duplicate |
| 标签预测 | 输入停顿约 1.5 秒后出建议，可一键全应用 |
| 语义检索 | 独立 embedding 模型，按语义而非关键词召回 |
| 意图澄清 | 歧义时给出候选解释让用户选，而非猜测 |
| 记忆 | 跨会话记住工作区、项目与个人聊天上下文 |
| 模型选择 | OpenAI / Anthropic / xAI / Meta + Baseten 托管的开源模型（含 GLM、Kimi、DeepSeek），会话中可切换 |
| 联网搜索 | 随模型能力而定；开源模型与自托管模型无此能力 |
| MCP connectors | 连 GitHub、PostHog、Granola 等外部工具，**仅在 Build / Autopilot 模式可用** |
| 语音输入 | 需浏览器麦克风权限与服务端 Groq key |

### 2.3 Plane Agents（本次核实的关键修正）

Plane Agents 不是「AI 功能」，是**有身份的成员**（[Agents 概览](https://docs.plane.so/ai/agents/overview)）：

| 维度 | 事实 |
|---|---|
| 身份 | 每个 agent 在工作区有独立身份，列在成员的「Agents and apps」下 |
| 归属 | 评论归属到 agent 自身；点头像打开 agent 页而非成员资料页 |
| 可 @ | 有 `@handle`（全局唯一，跨工作区也不重复） |
| 可指派 | 出现在 assignee 下拉，指派规则与指派人相同 |
| 限制 | 不出现在 lead 类选择器（项目 / module / initiative / release / teamspace lead） |
| 构成五要素 | Instructions、Triggers、Scope and access、Skills（可共享的保存指令）、Advanced（连接器凭据与月度 credits） |
| 触发方式 | 被 @、被指派、事件、定时 |
| 运行面 | 有 Sessions tab、记忆、Chat；Agent 页含用量统计 |
| 权限 | 仅 owner / admin 可创建、编辑、启停；member 可 @ 与指派；guest 受限 |
| 模板 | Triage Bot、Standup Summarizer、Spec Writer |
| 停用语义 | 停用即停 trigger、暂停在途任务、撤销其在所属项目的 bot 用户；已有会话仍可读 |

原文措辞：「You can call on an agent the same way you would a teammate.」这与 Matter 的 `member` + `memberKind: human | agent` 在设计意图上**高度重合**。

### 2.4 集成与查询

| 能力 | 说明 |
|---|---|
| Plane MCP server | 让外部 AI 工具驱动 Plane，MIT 许可，30 工具 / 207 动作 |
| MCP connectors | Plane AI 反向消费外部 MCP server |
| PQL | Plane Query Language，用于工单过滤（`stateGroup = "started"`、`assignee = currentUser()`） |
| Webhook | 事件推送，有 `Webhook` / `WebhookLog` 模型 |
| Silo | GitHub / GitLab / Slack 官方集成 |
| Intake | 邮件转工单 |
| 公开分享（Space） | 未登录者可浏览已发布的项目 / 视图 / 页面 |

## 3. 技术栈

### 3.1 前端

| 层 | 选型 |
|---|---|
| 框架 | React 18.3.1 + React Router 7.12.0（Framework Mode） |
| 构建 | Vite + turbo |
| 状态 | MobX（各 app 内 `store/`，跨 app 共享放 `packages/shared-state`） |
| 编辑器 | `@plane/editor`（ProseMirror 系） |
| 拖拽 | `@atlaskit/pragmatic-drag-and-drop` |
| 虚拟列表 | `@tanstack/react-virtual` |
| 国际化 | `@plane/i18n` |
| 包管理 | pnpm workspace + catalog 协议 |

Plane 1.2.0 把全部 Web 应用从 Next.js 迁到 React Router + Vite，涉及三个仓库、1200+ 文件、20000+ 行新增代码，原因是走 client-first、无 SSR 路线，同时修掉 Next.js / React 的严重漏洞（[heise 报道](https://www.heise.de/en/news/Jira-Alternative-Plane-1-2-0-Migrates-from-Next-js-to-React-Router-and-Vite-11113903.html)）。

### 3.2 后端

| 层 | 选型 |
|---|---|
| 语言 / 框架 | Python + Django + Django REST Framework |
| 依赖管理 | uv（`pyproject.toml` + `uv.lock`，dev / test / production 三组） |
| 生产运行时 | gunicorn + 源码编译 psycopg-c |
| 静态检查 | ruff；测试 pytest |
| 迁移 | Django migrations + `migrations_lockfile.txt` 锁顺序 |
| 异步任务 | Celery Worker + Beat（RabbitMQ） |
| OpenAPI | drf-spectacular（`api/schema/`、swagger-ui、redoc，受 `ENABLE_DRF_SPECTACULAR` 控制） |

### 3.3 实时服务

| 层 | 选型 |
|---|---|
| 运行时 | Node.js + Express |
| 协同引擎 | Hocuspocus 2.15.2 + Yjs（CRDT） |
| 编辑器绑定 | `y-prosemirror` + `y-protocols` |
| 错误/并发 | `@effect/platform`、`@effect/platform-node` |
| 配置校验 | zod |

### 3.4 基础设施

| 组件 | 用途 | 必要性 |
|---|---|---|
| PostgreSQL 15.7+ / 16.x | 主关系库 | 必需 |
| Redis / Valkey | 缓存、会话、协同状态、MCP OAuth token | 必需 |
| RabbitMQ | 异步任务队列 | 必需 |
| MinIO / S3 | 附件与导出物 | 必需 |
| OpenSearch | 增强搜索 | 可选 |
| Caddy | 反代与自动 SSL | Docker 默认 |

## 4. 架构拆解

### 4.1 服务拓扑

```mermaid
flowchart TB
  subgraph FE["前端服务"]
    WEB["Web :3000"]
    ADMIN["Admin :3001"]
    SPACE["Space :3002"]
  end

  subgraph API["API 服务（Django）"]
    REST["API :8000"]
    WORKER["Worker"]
    BEAT["Beat"]
    MIG["Migrator"]
  end

  subgraph SUP["支撑服务"]
    PROXY["Proxy / Caddy"]
    LIVE["Live :3100<br/>WebSocket"]
    MON["Monitor<br/>许可校验"]
    SILO["Silo<br/>GitHub/GitLab/Slack"]
    INTAKE["Intake<br/>邮件转工单"]
    AISVC["Plane AI 服务<br/>模型 / 向量 / Agent runner"]
    MCP["MCP server<br/>mcp.plane.so"]
  end

  PG[("PostgreSQL")]
  RD[("Redis/Valkey")]
  MQ[("RabbitMQ")]
  S3[("MinIO/S3")]
  OS[("OpenSearch<br/>可选")]

  WEB --> PROXY --> REST
  ADMIN --> PROXY
  SPACE --> PROXY
  REST --> PG
  REST --> RD
  REST --> MQ
  REST --> S3
  MQ --> WORKER
  BEAT --> MQ
  LIVE --> RD
  LIVE --> REST
  SILO --> REST
  INTAKE --> REST
  MON --> REST
  AISVC --> REST
  AISVC --> RD
  MCP --> REST
```

来源：[Plane 自托管架构](https://developers.plane.so/self-hosting/plane-architecture)、[MCP server](https://developers.plane.so/dev-tools/mcp-server)。

### 4.2 应用划分

| 应用 | 类型 | 技术 | 端口 | 职责 |
|---|---|---|---|---|
| `apps/web` | SPA | React + React Router | 3000 | 主工作区 |
| `apps/admin` | SPA | React + React Router | 3001 | 实例管理 |
| `apps/space` | SPA | React + React Router | 3002 | 公开分享 |
| `apps/live` | 服务 | Node + Express + Hocuspocus | 3100 | 实时协同 |
| `apps/api` | 服务 | Django + DRF | 8000 | REST 与业务逻辑 |

来源：[DeepWiki](https://deepwiki.com/makeplane/plane/1.2-core-features-overview)（第三方生成，用于交叉验证）。

### 4.3 分层与通信

- **前后端唯一通道是 REST**，无 GraphQL、无 tRPC。
- **实时是旁路**：`apps/live` 独立进程，WebSocket + Yjs，状态存 Redis，鉴权回调 API。
- **异步靠队列**：导入、导出、通知、文件处理进 RabbitMQ。
- **迁移与启动解耦**：Migrator 部署时跑完即退出。
- **集成与邮件独立成进程**：Silo、Intake 各自持有 OAuth / SMTP 逻辑。

取向是**按部署单元拆分、按故障域隔离**，代价是运维面宽。

### 4.4 数据模型（已核实）

从 `apps/api/plane/db/models/__init__.py` 取得全量导出，约 70 个类，分布在 31 个模型文件：

| 域 | 模型 |
|---|---|
| 工作区 | `Workspace`、`WorkspaceMember`、`WorkspaceMemberInvite`、`WorkspaceTheme`、`WorkspaceUserProperties`、`WorkspaceUserLink`、`WorkspaceHomePreference`、`WorkspaceUserPreference` |
| 项目 | `Project`、`ProjectIdentifier`、`ProjectMember`、`ProjectMemberInvite`、`ProjectNetwork`、`ProjectPublicMember`、`ProjectUserProperty` |
| 工单 | `Issue`、`IssueAssignee`、`IssueLabel`、`IssueComment`、`IssueActivity`、`IssueLink`、`IssueRelation`、`IssueBlocker`、`IssueMention`、`IssueSubscriber`、`IssueReaction`、`IssueVote`、`IssueSequence`、`IssueVersion`、`IssueDescriptionVersion`、`CommentReaction` |
| 草稿 | `DraftIssue`、`DraftIssueAssignee`、`DraftIssueLabel`、`DraftIssueModule`、`DraftIssueCycle` |
| 迭代 / 模块 | `Cycle`、`CycleIssue`、`CycleUserProperties`；`Module`、`ModuleIssue`、`ModuleLink`、`ModuleMember`、`ModuleUserProperties` |
| 文档 | `Page`、`PageLabel`、`PageLog`、`ProjectPage`、`PageVersion` |
| 视图 | `IssueView`、`AnalyticView` |
| 估算 / 分类 | `Estimate`、`EstimatePoint`；`State`、`StateGroup`、`DEFAULT_STATES`；`Label`；`IssueType` |
| 收件 | `Intake`、`IntakeIssue` |
| 通知 | `Notification`、`EmailNotificationLog`、`UserNotificationPreference` |
| 集成 | `Integration`、`WorkspaceIntegration`、`GithubRepository`、`GithubRepositorySync`、`GithubIssueSync`、`GithubCommentSync`、`SlackProjectSync` |
| 外部接口 | `Webhook`、`WebhookLog`；`APIToken`、`APIActivityLog` |
| 资产 | `FileAsset` |
| 身份 | `User`、`Profile`、`Account`、`BotTypeEnum`、`Session`、`SocialLoginConnection`、`Device`、`DeviceSession` |
| 其他 | `Sticky`、`UserFavorite`、`UserRecentVisit`、`DeployBoard`、`ExporterHistory`、`Importer`、`Description`、`DescriptionVersion` |

关于 bot 的精确结论：`User` 有 `is_bot` 布尔与 `bot_type` 字段，但 `BotTypeEnum` **只有一个值 `WORKSPACE_SEED`**。也就是说数据模型层的 bot 是播种用的系统账号，AI agent 的身份实现不在这个枚举里（agent 的 bot user 由 Plane AI 服务侧管理，见 [Runner 博客](https://plane.so/blog/plane-agents-and-runner-in-air-gap) 所述「separate bot identities for native agents and Runner, each with a different authorization model」）。

对 Matter 的启示：Plane 把「人的成员体系」与「agent/runner 的 bot 身份体系」**分成两套授权模型**；Matter 的决策是把两者统一为 `member`（`memberKind` 只用于显示与审计，不参与授权）。这是**真正的架构分歧点**，比功能清单更值得讨论。

### 4.5 扩展机制（已核实）

`apps/api/plane/urls.py` 显示 API 分四套面：

| 路径 | 用途 | 版本策略 |
|---|---|---|
| `api/` | 三个自研 SPA 调用的内部 API | 不版本化，随前端同批发布 |
| `api/v1/` | 对外公开 API | 版本化 |
| `api/public/` | Space 公开分享面 | 不版本化 |
| `api/instances/` | 实例与许可 | 不版本化 |
| `auth/` | 认证 | — |
| `api/schema/` | OpenAPI（drf-spectacular，可选开启） | — |

因此 Plane 的扩展面有五个：REST v1、Webhook、MCP server、Silo 集成、Intake 邮件。**仍然没有进程内插件运行时**——第三方扩展只能通过上述外部接口。

### 4.6 MCP server 细节（对 DSH 最相关）

来源：[MCP server 开发文档](https://developers.plane.so/dev-tools/mcp-server)。

| 项 | 事实 |
|---|---|
| 许可 | **MIT**（主产品是 AGPL） |
| 版本 | 0.3.3，30 个资源工具、207 个动作，用 `action` 参数选择操作 |
| 0.2.x → 0.3.0 | 177 个按操作拆的工具合并为 28 个资源工具，169 个旧名保留为隐藏别名 |
| 工具标注 | 带 MCP `readOnlyHint` / `destructiveHint` |
| 传输 | Streamable HTTP（OAuth）、HTTP + PAT（`Authorization: Bearer` + `x-workspace-slug`）、stdio（`uvx plane-mcp-server stdio`）、SSE（已废弃） |
| 鉴权语义 | 以登录用户身份行事，Plane 照常执行工作区与项目角色 |
| 查询语言 | PQL，`get_pql_reference` 取参考 |
| 是否计费 | **不消耗 Plane AI credits**，模型属于 MCP 客户端 |
| Community 版限制 | OAuth 传输需 Cloud / Commercial；**Community 只能用 stdio** |
| 官方客户端 | Claude、ChatGPT、Codex、Cursor、VS Code、Windsurf、Zed、Antigravity |

## 5. 部署与运维成本

| 方式 | 适用规模 | 说明 |
|---|---|---|
| Plane Cloud | 任意 | 官方托管 |
| Docker Compose | ≤ ~100 用户 | 单机多容器 |
| Kubernetes | 企业 | Helm / 清单 |
| All-in-one Docker | 试用 / 小团队 | `deployments/aio/community` |

最小自托管栈：API、Worker、Beat、Migrator、Live、Web、Admin、Space、Proxy、PostgreSQL、Redis、RabbitMQ、MinIO —— **十三个以上进程/容器**，开 AI 还需额外的模型与向量服务。

## 6. 与 DSH 的兼容性

DSH 侧事实来源：已安装 `@deepseek-ai/dsh@0.3.0-rc.1`（MIT，`@deepseek-ai/cordis ~4.2.0`，Node `^24.22.3 || >=26.13.1`），含 `dsh-mcp-client`、`dsh-mcp-resources`、`dsh-session-projection`、`dsh-tool-todo`、`dsh-timeline`、`dsh-agent-team`、`dsh-llm`、`dsh-web-app`、`dsh-webhook` 等包。

### 6.1 形态层：不兼容

| 维度 | Plane | DSH |
|---|---|---|
| 运行形态 | 多进程 Web 服务集群 | 单进程 Cordis 插件树（桌面 / Web 壳） |
| 扩展单位 | 外部接口（REST / Webhook / MCP） | Cordis 插件 `apply(ctx)`、Service、Provider、Event |
| 生命周期 | 容器编排 | Cordis 依赖注入与 HMR |
| 数据真相 | PostgreSQL | 会话 + storage 插件 |

Plane 无法作为 DSH 插件挂载：它不是 Node 包，没有 `apply(ctx)`，也不进 Cordis 生命周期。

### 6.2 集成路径：MCP 双向都已可用

| 路径 | 可行性 | 状态 |
|---|---|---|
| **DSH → Plane（MCP client）** | 高 | Plane 侧已提供 stdio 模式，Community 版可直接用；DSH 侧用 `dsh-mcp-client` 配置接入 |
| **Plane AI → DSH（MCP connectors）** | 高 | Plane AI 是标准 MCP 客户端，可挂外部 MCP server；但 connectors 仅在 Build / Autopilot 模式生效 |
| Webhook 入站 | 高 | Plane 事件经 `dsh-webhook` 触发会话或任务 |
| Skill 封装 | 高 | 把 MCP 调用序列固化为 skill |
| 嵌入 Web 视图 | 中 | DSH 客户端有 slot 可挂 iframe，跨源 Cookie 与鉴权需额外设计 |
| 进程内复用 | 无 | 语言栈与生命周期均不匹配 |

**最短验证路径**（自托管 Community，无需 OAuth、无需改 DSH 代码）：Plane 侧创建一个 PAT 与工作区 slug，DSH 侧把 MCP server 配成 stdio 启动，环境变量为：

| 变量 | 必填 | 说明 |
|---|---|---|
| `PLANE_API_KEY` | 是 | 个人或工作区 access token |
| `PLANE_WORKSPACE_SLUG` | 是 | 工作区 slug |
| `PLANE_BASE_URL` | 否 | 默认 `https://api.plane.so`，自托管时指向自己实例 |

启动命令为 `uvx plane-mcp-server stdio`。DSH 侧 `dsh-mcp-client` 的具体配置形状以其文档为准，本轮未逐项核对。

这条路径意味着：**「在 DSH 里操作 Plane」今天就能验证，不需要等 Matter 的 P6。**

### 6.3 数据模型层：只能映射，不能共享

| Plane | Matter | 映射质量 |
|---|---|---|
| `Workspace` + `WorkspaceMember` | `workspace` + `member` | 直接对应，但 Plane 另有一套 bot 身份 |
| `Project` + `ProjectMember` | `project` | 直接对应 |
| `Issue`（含 16 个关联类） | `issue` | 字段子集可映射；子属性、版本、投票、阻断关系 Matter 无对应 |
| `Page` / `PageVersion` | `document`（blocks + md） | 语义接近，正文模型完全不同 |
| `Cycle` / `CycleIssue` | 无 | Matter 无此域 |
| `Module` / `ModuleIssue` | 无 | Matter 无此域 |
| `IssueView` / `AnalyticView` | 无 | Matter 无此域 |
| `IssueComment` | `comment` | 可映射 |
| `Intake` / `IntakeIssue` | 无 | Matter 无此域 |
| `Webhook` / `APIToken` | 计划在 P6 | 可对应 |
| — | `activity` / `outbox` / `timeline_entry` | Matter 独有 |
| — | `session_link` / `agent_todo` | Matter 独有 |
| — | `member`（`memberKind`） | 设计不同：Plane 用两套身份，Matter 用一套 |

双向同步会违反 Matter 已定门禁 G1「存储唯一写」与 G7「会话非真相」。若要做，必须先定义哪一侧是权威。

### 6.4 许可层

| 组件 | 许可 | 对 Matter 的含义 |
|---|---|---|
| Plane 主产品 | AGPL-3.0 | 不能复制或派生进 MIT 的 Matter |
| Plane MCP server | **MIT** | 许可上可兼容；可参考其工具面设计 |
| 文档与博客 | 版权归 Plane | 可引用事实，不可大段搬运 |

AGPL 的关键条款是「通过网络提供服务也构成分发」，因此复制主产品代码会传染整个分发物。MCP server 是独立 MIT 包，是唯一许可友好的复用对象——但仍应「参考设计」而非「复制代码」，衍生作品边界由法务确认。

### 6.5 兼容性总评

| 维度 | 判定 |
|---|---|
| 运行时形态 | ❌ 不兼容 |
| 进程内扩展 | ❌ 不存在（Plane 无插件运行时） |
| 语言栈 | ❌ 不兼容（Python + Node vs 纯 TS） |
| 数据真相 | ⚠️ 冲突（双库双真相） |
| 集成通道 | ✅ 兼容（MCP 双向、Webhook、REST） |
| 许可 | ⚠️ 受限（AGPL 主体，MCP server 为 MIT） |
| 部署共存 | ✅ 可共存（各自独立部署） |

一句话：**Plane 可以是 DSH 的高质量外部工具，不能是 DSH 的一部分。而在「外部工具」这个定位上，Plane 已经做得比 Matter 计划中的更好。**

## 7. Plane 与 Matter 的差异

### 7.1 定位差异（已按新证据重写）

| 维度 | Plane | Matter V3 |
|---|---|---|
| 一句话 | 自托管的 Jira/Linear 替代品，AI 是内嵌层 | DSH 之上的 Agent 原生协作工作台 |
| 主要用户 | 人类团队（PM、工程、设计） | 人 + Agent 混合团队 |
| Agent 地位 | **有身份、可 @、可指派、有 trigger / sessions / 记忆 / credits** | 有身份、可 @、可指派（规划中） |
| Agent 运行时 | Plane 托管的 runner，调 Plane 自己的 API；Skill = 保存的指令 | **DSH 本体**：session、tools、subagent、workflow、terminal、MCP |
| Agent 授权 | 独立 bot 身份 + 不同授权模型；仅 admin 可创建；项目 scope；月度 credits | 同一套 `member` 角色；`memberKind` 不进授权；令牌 scope 收窄 |
| 交付形态 | 独立 SaaS / 自托管集群 | DSH host 内的产品层 + 可选桌面壳 |
| 真相归属 | PostgreSQL | 服务端 SQLite（自建 `DbFacet`） |

**核心分歧不是「有没有 Agent」，而是「Agent 的运行时与工作是否同源」。** Plane 的 agent 是平台内配置出来的助手，用平台自己的 API 干活，模型由平台统一路由并按 credits 计费；Matter 的 agent 就是 DSH 本体，工作与执行在同一系统内，可追溯到具体 session 与 todo 投影。这一条差异成立，且是架构级而非功能级。

### 7.2 技术与架构差异

| 维度 | Plane | Matter V3 |
|---|---|---|
| 后端 | Python / Django / DRF | TypeScript / Cordis 插件树 |
| 前端 | React 18 + React Router 7 + Vite + MobX | DSH client modules + slot + `@matter/ui-*` |
| 数据库 | PostgreSQL 15.7+ | SQLite（WAL + FTS5） |
| 队列 | RabbitMQ + Celery | 无独立队列（outbox + 进程内分发） |
| 缓存 | Redis / Valkey | 无 |
| 对象存储 | MinIO / S3（必需） | 可选，媒体域后置 |
| 检索 | OpenSearch（可选）+ **向量 / embedding 语义检索** | 仅 FTS5 关键词 |
| 实时 | Hocuspocus + Yjs CRDT | outbox → Remote stream / SSE；显式非目标：全量 CRDT |
| 并发 | CRDT 自动合并 | `rev` / `content_rev` 乐观并发 + 显式冲突 |
| 正文 | Tiptap / ProseMirror + Yjs，五种表示（详见 §7.5） | blocks 真相 + md 契约 |
| 查询语言 | PQL | 无（RPC 过滤参数） |
| 部署单元 | 13+ 容器 | 单进程 + 单库 |
| 许可 | AGPL-3.0（MCP server MIT） | MIT |

### 7.3 功能覆盖差异（已修正）

| 能力 | Plane | Matter | 判定 |
|---|---|---|---|
| 工单 / 项目 / 文档 / 评论 | ✅ | ✅ | 对齐 |
| 文档树与交付物链接 | 部分 | ✅ `document_link.role` | **Matter 更强** |
| Cycle / Module | ✅ | 未建，**已决对齐、排期后置** | 功能对齐目标 |
| 保存视图 Views | ✅ | ❌ | Matter 缺 |
| 多视图 Board / Gantt / Calendar | ✅ | ❌ | Matter 缺 |
| 公开分享页 | ✅ Space | ❌ | Matter 缺 |
| 邮件转工单 | ✅ Intake | ❌ | Matter 缺 |
| 第三方集成 | ✅ Silo | ❌ | Matter 缺 |
| Analytics | ✅ | 仅 LLM 账目 | 不同维度 |
| 语义检索 / 重复检测 | ✅ 向量 | ❌ 仅 FTS5 | **Plane 明显更强** |
| 实时协同编辑 | ✅ CRDT（仅 Document 编辑器） | 事件流 + 乐观并发 | Plane 体验更强，详见 §7.5 |
| AI 三档自主 + 逐块提案 | ✅ | ❌ | **Plane 明显更强** |
| MCP server | ✅ 30 工具 / 207 动作，MIT | 计划在 P6 | **Plane 领先** |
| Agent 有身份 / 可 @ / 可指派 | ✅ 已上线 | 规划中 | **Plane 领先** |
| 活动时间线可重建 | 基础 | ✅ `source_kind` | **Matter 更强** |
| Agent 会话关联 / todo 投影 | 有 sessions tab，无 DSH session 语义 | ✅ `session_link` + `agent_todo` | **Matter 更强** |
| 模型目录 / 价格 / 账目 / 余额 | credits 计费，无账目域 | ✅ LLM 域 16 包 | **Matter 独有** |
| 多上游 Agent 适配 | ❌ | ✅ `@matter/llm-agent*` | **Matter 独有** |
| 单进程轻部署 | ❌ | ✅ | **Matter 更强** |
| 许可宽松度 | AGPL | MIT | **Matter 更优** |

修正后的差异集合：Matter 真正领先的是**交付形态（轻部署）、许可（MIT）、LLM 账目域、Agent 运行时同源、时间线可重建**；Plane 领先的是**功能广度、AI 深度、检索质量、MCP 工具面成熟度**。

### 7.4 成本与风险

| 维度 | Plane | Matter V3 |
|---|---|---|
| 上手成本 | 中（需基础设施） | 低（单进程） |
| 运维成本 | 高（13+ 容器、四类中间件、AI 另需算力） | 低（单库 + 备份演练） |
| 升级风险 | Django 迁移 + 多镜像联动 | 0.3 整列精确锁定 + 月度重验 |
| 最大工作量 | 功能广度与 AI 能力 | 自建 SQLite 事务层 + md ↔ blocks 解析器 |
| 主要失败模式 | 运维复杂度、迁移事故、版本切分导致用户预期落差 | 0.3 rc 契约漂移、成员隔离未实测 |
| 被替代风险 | 低（社区与生态已成型） | **中：核心卖点正被 Plane 逐个补齐** |

### 7.5 编辑器对比

第一版只有「ProseMirror + Yjs」一行，不足以下判断。本节基于 `packages/editor` 的 manifest、入口导出与 `@plane/blocks` 的实际内容补齐。

#### 7.5.1 Plane 编辑器栈（已核实）

| 项 | 事实 |
|---|---|
| 包 | `@plane/editor` v1.5.1 |
| 许可 | **AGPL-3.0**（独立于 MIT 的 MCP server） |
| 底层 | **Tiptap v3**（ProseMirror 封装），22 个 `@tiptap/*` 包 |
| 协同 | `yjs`、`@tiptap/y-tiptap`、`@tiptap/extension-collaboration`、`y-protocols`、`@hocuspocus/provider`、**`y-indexeddb`**（离线持久化） |
| Markdown | `tiptap-markdown`、`prosemirror-markdown` |
| 编辑增强 | `prosemirror-codemark`（行内代码输入规则）、`linkifyjs`（自动链接）、`lowlight` + `highlight.js`（代码高亮）、`@floating-ui`（悬浮菜单）、emoji 支持 |
| 服务端 | `happy-dom` + `jsx-dom-cjs`：Node 环境模拟 DOM 以生成 HTML |
| peer | React 19（注意：应用侧 DeepWiki 记录为 React 18.3.1，两者版本线不完全一致） |

四个入口分工明确：

| 入口 | 内容 |
|---|---|
| `@plane/editor` | React 编辑器、helper、常量、扩展清单、类型 |
| `@plane/editor/lib` | 框架无关部分：无 props 的核心扩展、协同事件、Yjs 工具 |
| `@plane/editor/server` | **Node 入口，供 `apps/live` 使用**：`lib` 全部 + HTML/JSON/Yjs 互转 |
| `@plane/editor/styles` | 编辑器 CSS |

四类编辑器，**只有一类做实时协同**：

| 组件 | 用途 | 是否协同 |
|---|---|---|
| `RichTextEditorWithRef` | 富文本 | 否 |
| `LiteTextEditorWithRef` | **评论** | 否 |
| `DocumentEditorWithRef` | 文档 | 否 |
| `CollaborativeDocumentEditorWithRef` | 文档 | **是，走 `apps/live`** |

基础扩展清单：BulletList、OrderedList、Blockquote、Code、Gapcursor、Link、Image、Underline、TextStyle、Color、TaskList、**Markdown**、**Table**。

#### 7.5.2 格式管线：一套文档，五种表示

`packages/editor/src/server.ts` 的导出直接暴露了格式模型：

| 导出 | 含义 |
|---|---|
| `convertHTMLDocumentToAllFormats` | 从 HTML 派生全部格式 |
| `getBinaryDataFromRichTextEditorHTMLString` | HTML → Yjs 二进制 |
| `getAllDocumentFormatsFromDocumentEditorBinaryData` | Yjs 二进制 → 全部格式 |
| `convertBinaryDataToBase64String` | Yjs 二进制 ↔ base64（入库形态） |
| `extractTextFromHTML` | 提取纯文本（搜索、预览） |
| `generateTitleProsemirrorJson` | 从文档生成标题的 ProseMirror JSON |
| `applyUpdates` | 应用 Yjs 更新 |

所以 Plane 同时维护 **HTML、ProseMirror JSON、Yjs 二进制（base64）、Markdown、纯文本** 五种表示，其中 Yjs 二进制是协同主通道、HTML 是跨端契约、纯文本供检索。

#### 7.5.3 关键发现：`@plane/blocks` 不是文档块模型

| 项 | 事实 |
|---|---|
| 自述 | Composite components and Plane-specific building blocks, built on top of `@makeplane/propel` primitives |
| 导出 | `activity`、`card`、`charts/*`、`comment-box`、`context-menu`、`dialog`、`emoji-*`、`entity-detail`、`layout`、`progress`、`property-select`、`select`、`skeleton`、`toast`、`virtual-list`、`work-item-properties` 等 |
| 实质 | **UI 组件库**，与文档结构无关 |

结论：Plane **没有块级文档实体**。它的「块」是界面构件，不是数据模型里带 id 与 rev 的内容单元。版本化粒度是文档级：`PageVersion`、`PageLog`、`IssueDescriptionVersion`、`Description` / `DescriptionVersion`。

#### 7.5.4 两边模型的对照

| 维度 | Plane | Matter V3 |
|---|---|---|
| 编辑器 | Tiptap v3 / ProseMirror | 自有 blocks 适配器（P3 待建） |
| 结构单元 | 整篇 document | **块**（28 种 schema，带 `id` + `rev`） |
| 真相 | HTML / Yjs 二进制 | `blocks` |
| 对外契约 | HTML（另有 JSON、MD、纯文本派生） | `md`（blocks 重算的规范化投影） |
| 协同 | Yjs CRDT 真协同，`y-indexeddb` 支持离线合并 | outbox 事件 + `rev` 乐观并发，**显式冲突返回** |
| 协同范围 | 仅 Document 编辑器 | 所有正文写入路径 |
| 并发粒度 | 字符 / 操作级自动合并 | 块级；同块并发即冲突 |
| 版本粒度 | 文档级快照 | 块级 `rev` + 正文 `content_rev` |
| 外部写入 | HTML 或 ProseMirror JSON | `md`（服务端解析成功才落盘） |
| AI 逐块提案 | 编辑器内 decoration，UI 层行为 | 可做成 `blockId + baseBlockRev` 的数据层操作 |
| 换编辑器成本 | 高（HTML 语义弱，schema 强绑定） | 中（blocks 自有，只需重写 blocks↔editor 适配） |

#### 7.5.5 四点分析

**协同强度：Plane 明显更好，但不是免费的。** Yjs CRDT 让两人在同一段落同时打字也不会冲突，`y-indexeddb` 还支持离线编辑后合并。代价是服务端拿到的是「已合并的最终态」，无法判断某次改动是谁在什么意图下做的；要做审计就得额外记录。Matter 的 `rev` 模型在体验上退一档（同块并发直接返回 `conflict`），但每一次成功写入都可归因、可重放。

**契约无损性：两边都在做取舍，取舍点不同。** Plane 用 HTML 做跨端契约，HTML 是渲染导向的——它难以区分「引用块」与「缩进段落」，也难以表达自定义结构。Matter 用 `md` 做契约而 `blocks` 做真相，等于承认「对外只承诺标准 Markdown 能表达的部分」，超出的结构（`view`、`syncedBlock`、多栏）必须走编辑器通道。Matter 的方案在**可校验性**上更强（md 解析失败即拒绝落盘），Plane 的方案在**保真度**上更强（HTML 能承载任意富内容）。

**Agent 可写性：这是最实质的差异。** Plane 的 AI 逐块 accept/reject 是**编辑器内的提案装饰**（靠 ProseMirror decoration 与快捷键实现），提案脱离编辑器就不存在，也没有 API 能让外部 Agent 逐块提交提案。Matter 的 `applyBlockOps` 带 `blockId + baseBlockRev`，天然支持「Agent 提议某一块、用户逐块确认」作为**数据层能力**。如果 Matter 把「逐块提案」实现为独立实体（而非 UI 状态），这就是相对 Plane 的真实差异化——而且是对 Agent 协作场景最有价值的那一类。

**AI 产出必须过结构校验。** Plane 的 AI 直接向编辑器流式写入事务，内容合法性由编辑器 schema 保证。Matter 规定 Agent 只能写 `md` 且解析成功才落盘，好处是脏数据进不来，坏处是 AI 的表达力被 Markdown 约束——生成表格、嵌套列表没问题，生成自定义块就必须走专用工具。

#### 7.5.6 对 Matter 的建议

1. **维持「不做全量 CRDT」的判断**，但要承认代价：同段并发编辑体验弱于 Plane。若未来要补体验，优先考虑「块级编辑意图提示 + 软锁」，而不是引入 CRDT——后者会破坏 G1 / G3 门禁赖以成立的服务端单一真相。
2. **把「逐块提案」做成数据层能力**，例如 pending 的块操作集，带 `blockId + baseBlockRev` 与过期时间。这是 Plane 结构上做不到的，也是 Agent 协作场景的真实痛点。
3. **借鉴 `./server` 入口的切分方式**：Plane 把「格式互转」放进独立 Node 入口供协同服务复用，并显式处理了「Tiptap 的 HTML codec 需要 `window`」这个坑（换 `happy-dom` codec）。Matter 的 blocks ↔ md 转换同样要能在无 DOM 的服务端跑，应作为独立包的纯函数暴露，不要绑进客户端 bundle。
4. **不要把「blocks 双契约」当作天然优势**。Plane 的 HTML + 五格式派生说明多表示共存本身是常规做法；Matter 的差异化在「块级 id + rev 使逐块并发与逐块提案成为可能」，这一点必须靠实现兑现，而不是靠文档宣称。

### 7.6 属性系统实现

Plane 的「属性」不是一套机制，而是**五层**，每层的存储方式不同。混为一谈会导致照搬错层。

#### 7.6.1 五层结构

| 层 | 内容 | 存储方式 |
|---|---|---|
| L1 内置属性 | 优先级、起止日期、序号、完成时间、父子关系、状态、指派人、标签、估点、类型 | 真实列 / FK / M2M |
| L2 枚举即数据 | State、StateGroup、Label、Estimate、EstimatePoint、IssueType | 独立表 + 项目挂载表 |
| L3 自定义属性（Pro） | 用户自定义字段 | 定义表 + 类型挂载 + 值 |
| L4 用户显示配置 | 每个成员在每种上下文里的显示偏好 | `*UserProperties` / `*Preference` 表 |
| L5 查询 | PQL、保存的过滤器 | `IssueView` |

#### 7.6.2 L1：内置属性是真列

高频、必筛选的字段全部落成数据库列或关联，不走 JSON：

| 属性 | 实现 |
|---|---|
| 状态 | FK → `State` |
| 指派人 | M2M → `IssueAssignee` |
| 标签 | M2M → `IssueLabel` |
| 估点 | FK → `EstimatePoint` |
| 类型 | FK → `IssueType` |
| 父子 | 自引用 FK `parent` |
| 优先级、起止日期、序号、完成时间 | `Issue` 自身列 |

未逐一核对 `Issue` 的完整列清单（`issue.py` 约 30 KB，本轮未取），但 `Issue` 的关联类（`IssueAssignee`、`IssueLabel`、`IssueSequence`、`IssueRelation`、`IssueBlocker`、`IssueVote`、`IssueSubscriber`、`IssueMention`）证明关系型属性都是独立表而非 JSON 数组。

#### 7.6.3 L2：枚举即数据

Plane 不把状态写成 Django `choices`，而是建成可编辑的行：

| 实体 | 作用 |
|---|---|
| `StateGroup` | 决定聚合语义（未开始 / 进行中 / 已完成） |
| `State` | 项目内的具体状态，可自定义名称、颜色、顺序 |
| `Label` | 项目级标签 |
| `Estimate` + `EstimatePoint` | 估算刻度本身是数据，story points 与 t-shirt size 只是不同刻度 |
| `IssueType` | **工作区级**类型定义（`name`、`description`、`logo_props` JSON、`is_epic`、`is_default`、`is_active`、`level`、`external_source`、`external_id`） |
| `ProjectIssueType` | 项目级挂载（`issue_type` FK、`level`、`is_default`） |

统一模式是「定义表 + 项目挂载表」。挂载表的唯一约束带软删条件：

```python
UniqueConstraint(
    fields=["project", "issue_type"],
    condition=Q(deleted_at__isnull=True),
    name="project_issue_type_unique_project_issue_type_when_deleted_at_null",
)
```

即删除后同名可重建，历史行保留。这条模式适用于所有「可删可重建」的关联。

#### 7.6.4 L3：自定义属性的三段式（商业版 v2）

**这是与社区版代码对不上的部分**：`docs.plane.so` 的 v2 属性 API 是 Pro 功能，而 `preview` 分支的 `urls.py` 只有 `api/`、`api/public/`、`api/instances/`、`api/v1/`、`auth/`，没有 `api/v2/`；`db/models/__init__.py` 也没有任何属性模型。结论：**自定义属性在 Commercial / Cloud 生效，Community 版没有。**

三段式结构：

| 段 | 实体 | 关键字段 |
|---|---|---|
| 定义 | `WorkItemProperty` | `display_name`（写）、`name`（只读 slug，系统派生）、`property_type`、`relation_type`、`is_multi`、`is_required`、`is_active`、`default_value`（字符串数组）、`options`、`settings`（自由 JSON）、`validation_rules`（自由 JSON）、`logo_props`、`external_id` / `external_source` |
| 挂载 | Type Property | 属性 ↔ 工单类型，多对多 |
| 值 | 随工单 | 统一字符串数组，按 `property_type` 解释 |

**属性类型（9 种）与值形状**：

| 类型 | 含义 | 值形状 |
|---|---|---|
| `TEXT` | 自由文本 | `["Needs a repro"]` |
| `DATETIME` | 时间点 | ISO 8601 字符串 |
| `DECIMAL` | 数字 | **以字符串承载**，`["3"]`、`["12.5"]` |
| `BOOLEAN` | 是/否 | `["true"]` |
| `OPTION` | 固定选项 | 选项引用；`is_multi` 时多个 |
| `RELATION` | 引用记录 | 由 `relation_type` 决定：`ISSUE` / `USER` / `RELEASE` / `RICH_TEXT` |
| `URL` | 链接 | URL 字符串 |
| `FILE` | 上传文件 | 文件引用 |
| `FORMULA` | 计算值 | Plane 计算，不可人工填写 |

文档类型表中还列了 `EMAIL`，但创建接口的枚举未列，属文档不一致。

**选项（`PropertyOption`）**：`name`、`description`、`parent_id`（支持层级）、`is_default`、`is_active`、`sort_order`、`logo_props`、`external_id` / `external_source`。`sort_order` 用 15000 / 25000 / 35000 这种大间隔整数，插入无需重排。

**几条值得直接抄的语义**：

| 语义 | 说明 |
|---|---|
| 定义 ≠ 生效 | 创建属性不落到任何工单，必须挂到工单类型才渲染；同一属性可挂多个类型，所以两步分离 |
| `display_name` 写、`name` 读 | 标签可改，稳定键不可改；外部系统用 `name` 做 key |
| `default_value` 恒为数组 | 单值与多值共用一条代码路径 |
| `is_required` 不回溯 | 打开必填只影响之后的编辑，不回填历史工单 |
| `is_active: false` 优于删除 | 停用保留定义与历史值，删除则永久移除定义与选项 |
| `settings` / `validation_rules` 自由 JSON | 类型特有配置不建列，读写都当整体处理 |
| `external_id` / `external_source` | 为 Jira / Linear 导入留的映射键 |
| 402 `payment_required` | 明确的付费功能边界 |
| 409 `work_item_types_managed_at_workspace` | 管理模式冲突返回 409 而非 403，避免误判为权限问题 |

#### 7.6.5 L4：`*UserProperties` 不是业务属性

模型名容易误导。以下都不是属性定义，而是**每个用户在每个上下文的显示/偏好配置**：

`ProjectUserProperty`、`WorkspaceUserProperties`、`WorkspaceUserPreference`、`WorkspaceHomePreference`、`ModuleUserProperties`、`CycleUserProperties`、`ProjectUserProperty`

同名概念在 UI 上也重叠（都叫 Properties），实现上必须分开：一个是业务数据（要鉴权、要审计、要同步），一个是个人偏好（可丢失、可重置）。

#### 7.6.6 L5：查询决定存储

| 机制 | 作用 |
|---|---|
| PQL | `Field Operator Value`，跨内置字段与自定义属性，支持函数、排序、limit |
| `IssueView` | 保存的过滤器（过滤 + 排序 + 分组） |
| `AnalyticView` | 分析视图 |

这条约束很关键：**属性值必须可被查询**，所以不能只成一个不透明 JSON blob。Plane 的取舍是「高频属性真列 + 低频属性 EAV」，而不是「全部塞 JSON」。

#### 7.6.7 对 Matter 的判断

**现有决策被验证。** `2026-12-12-pm-core.md` 的 D2 已写明「`props_json` 只放不适合建列的字段；筛选、排序、权限、关联字段建显式列」。Plane 的实现是这条原则的实证：它连自定义属性都没塞进工单的 JSON 列，而是定义/值分离。

**若要实现自定义属性，建议照三段式，而不是扩 `props_json`**：

| 建议 | 理由 |
|---|---|
| `property` 定义表 + `type_property` 挂载表 + `property_value` 值表 | 与 Plane 同构，避免 JSON 无法索引 |
| 值表用类型化列 `value_text` / `value_number` / `value_datetime` / `value_option_id`，而非单一 `value_string` | SQLite 上范围查询与排序不用 `CAST`；Plane 把 `DECIMAL` 当字符串承载，是它的历史包袱，不必照搬 |
| `(entity_kind, entity_id, property_id)` 复合索引 + `property_id` 单列索引 | EAV 的 join 是主要开销点 |
| 抄「定义 ≠ 生效」「`is_required` 不回溯」「`is_active` 软停用」三条语义 | 都是踩过坑才有的细节 |
| 抄 `display_name` 写 / `name` 只读 slug | Agent 与外部系统需要稳定键 |
| **在 P3 就定死属性定义的层级**（工作区级 or 项目级二选一，不要两边都可写） | Plane 的 402/409 双模式说明这个决策会反复咬人；Matter 单工作区场景建议直接定项目级 |

**不要照搬的**：`DECIMAL` 以字符串承载、`default_value` 恒为数组（Matter 可用 SQLite 的类型亲和直接存数字）、以及 v2 的项目/工作区双写表面。

**一个前置问题**：Plane 的自定义属性是 Pro 功能，社区版没有。如果 Matter 的目标只是「对齐 Community」，自定义属性可以不做；如果要「对齐 Commercial」，就必须做，且要连 PQL 一起做——否则属性只能填不能筛，价值减半。

### 7.7 属性与正文 / md 的关系

**结论：Plane 里属性与 markdown 零关联，而且 markdown 根本不是持久化格式。**

#### 7.7.1 Plane 的正文存储：四个列，没有 md

`apps/api/plane/db/models/description.py` 的 `Description` 表：

| 列 | 类型 | 用途 |
|---|---|---|
| `description_json` | JSONField | ProseMirror JSON |
| `description_html` | TextField（默认 `<p></p>`） | HTML |
| `description_binary` | **BinaryField** | **Yjs 二进制**（协同快照） |
| `description_stripped` | TextField | `strip_tags(html)`，写入时算 |

`DescriptionVersion` 是同样的四列加一个 `description` FK，用于历史版本。

**没有任何 `description_md` 列。** markdown 只以编辑器扩展（`tiptap-markdown`）的形式存在，用于输入与导出，既不落库，也不是对外契约。

#### 7.7.2 属性与正文在 Plane 里完全隔离

| 层 | 与正文的关系 |
|---|---|
| 内置属性（state / assignee / label / estimate / dates） | 独立列或关联表，正文列里不含任何属性 |
| 自定义属性（v2） | 定义表 + 类型挂载 + 值，值与工单绑定，与正文无关 |
| 用户显示配置（`*UserProperties`） | 偏好，与正文无关 |

唯一「属性指向内容」的构造是 `RELATION` 属性的 `relation_type = RICH_TEXT`，但它指向**独立的富文本记录**，不是把属性写进正文。`FORMULA` 属性可引用其他字段，也不涉及正文。

#### 7.7.3 一个可对照的细节

`Description.save()` 在写路径里用 `strip_tags(description_html)` 重算 `description_stripped`——**写入时重算投影**。这与 Matter 的 `rebuild-md` 是同一形状，只是投影目标不同：

| | 真相 | 投影 | 投影用途 |
|---|---|---|---|
| Plane | `description_html` | `description_stripped`（纯文本） | 搜索 |
| Matter | `blocks` | `md` | 契约 + 搜索 + 导出 |

两边都接受「投影与真相不同构」，但 Matter 把投影升级成了**对外契约**，这是比 Plane 更强的承诺，代价是解析器、拒绝清单与往返测试（对应 `2026-12-12-matter-document-model.md` 的 D2 / D3）。

#### 7.7.4 对 Matter 的含义

Matter 的记录形状是 `{ props, blocks, md }`，`props` 与 `blocks` / `md` **并列**，属性不进 md。就「属性与正文分离」这一点，两边选择一致，且理由不同：

| | 为什么分离 |
|---|---|
| Plane | 属性要能查询、排序、鉴权、审计，必须结构化；正文结构交给编辑器 schema |
| Matter | `props` 与 `blocks` 有不同并发键（`rev` vs `content_rev`），混在一起会让改标题与改正文互相阻塞 |

由此产生一个必须显式处理的缺口：契约规定 Agent 只读写 `md`，而属性走 `issue.get` / `issue.field` / `issue.update`。**Agent 建一张带属性的单并写正文，需要两次调用，可能半成功。**

不建议的解法是把属性写成 md 的 YAML frontmatter：`md` 的定义是「由 blocks 派生的规范投影」，frontmatter 无法由 blocks 派生，会让 `rebuild-md` 覆盖属性或让 frontmatter 变成第二真相，直接违反「投影可重建」与「md 不是第二真相」两条门禁。

可行的解法是**复合写**：让 `issue.create` / `issue.update` 接受 `{ fields, md }`，在同一个事务里写业务表、`activity` 与 `outbox`，返回 `rev` + `content_rev`。这与 `2026-12-12-pm-core.md` D3「一次业务写必须在一个事务里完成」一致，也是让 Agent 一次调用完成「建单 + 属性 + 正文」的唯一干净路径。

该契约变更属于文档模型与 PM 核心两份 Agent Note 的范围，本文只记录事实与约束。

### 7.8 文本内核的取舍判定

「文本内核」指正文以什么为权威表示。判据不是「谁更现代」，而是**内核的能力上限**：内核决定产品能长出什么能力。

先修正一个常见误读：**Plane 不是「没有结构」**。它存了 `description_json`（ProseMirror 文档）。它缺的是三件事：

| 缺什么 | 后果 |
|---|---|
| 权威不明 | 四列并列，谁是真相无判据 |
| 节点无身份 | 落库后没有持久 `id`，不可寻址 |
| 结构非契约 | 对外给 HTML，语义弱 |

所以差距不是「HTML vs blocks」，而是「有没有把结构当权威」。

#### 7.8.1 逐项判定

| 维度 | Plane（HTML + Yjs 四列） | Matter（blocks 真相 + md 投影） | 胜 |
|---|---|---|---|
| 结构可校验 | 弱，任意 HTML 都「合法」 | 强，判别联合 schema | Matter |
| 节点可寻址 | 无持久 `id` | 每块 `id` + `rev` | Matter |
| 权威明确 | 四列并列 | `blocks` 唯一真相 | Matter |
| 投影可重建 | 部分（`stripped` 由 html 算） | 是（`md` 由 blocks 算） | Matter |
| 对外契约稳定 | 弱 | 强（md 语法 + 拒绝清单） | Matter |
| Agent 可写 | 要产出 HTML / JSON | 写 md，服务端校验 | Matter |
| 逐块提案 / 评论锚定 | 编辑器内装饰，非数据能力 | 数据层可做 | Matter |
| 块级引用 / 反查 | 无节点身份，做不到 | edges 由 blocks 派生 | Matter |
| 换编辑器成本 | 高（schema 强绑定 HTML 契约） | 中（自有 schema） | Matter |
| 检索质量 | 纯文本 `stripped` | md + 块级 chunk | Matter |
| **块内并发体验** | **字符级自动合并，无冲突** | 块级，同块即冲突 | **Plane** |
| **富结构无损** | **HTML 可承载任意结构** | 受 28 种块 + md 子集约束 | **Plane** |
| **实现成本** | **Tiptap 生态现成** | 解析器、序列化、编辑器自建 | **Plane** |

Matter 占 10 项，Plane 占 3 项。

#### 7.8.2 判定

**作为文本内核，blocks + md 投影更优**，因为它补齐了权威、身份、投影三件事。Plane 胜出的三项是**买来的**：用成熟编辑器生态换来把结构降格成缓存。对以人类编辑为主的产品这是划算交易；对 Agent 优先的产品，这是把内核的能力上限提前封死。

一个直接证据：Plane 的「AI 逐块 accept / reject」靠编辑器运行时的 decoration 实现，因此**该能力出不了编辑器**，外部 Agent 用不到。这是内核选择的下游后果，不是产品团队没想到。

#### 7.8.3 但更优解不是「纯 blocks」

真正的更优解是**块间事务 + 块内字符级合并**的混合：块边界以上走 `rev` 显式冲突，边界以内允许自动合并。Plane 的 Yjs 本就在字符级操作文档，把作用域收窄到单块内联内容即可复用同一套机制。

代价是有两套并发模型，边界必须写死。若边界不清，会出现「块内合并改变块结构」的漏洞——这是该方案唯一的致命失败模式。

对应决策已写入两份 Agent Note：[基础决策](.agents/notes/proposed/architecture/2026-12-12-matter-v3-foundations.md) 的 D8 限定「全量 CRDT」的语义范围；[正文契约](.agents/notes/proposed/architecture/2026-12-12-matter-document-model.md) 的 D1 写死并发边界与 `inline: RichText` 接缝、D3 规定新块准入、D8 补两条门禁。本文只保留判定与判据，不重复决策文本。

### 7.9 Cycle / Module 模型与「进出迭代」的事件语义

Cycle 与 Module 在 Plane 里表结构相似，但**对「状态」的处理相反**，这决定了它们产生的事件不同。

#### 7.9.1 两个模型（已核实）

| 项 | `Cycle` | `Module` |
|---|---|---|
| 时间字段 | `start_date` / `end_date`（DateTime） | `start_date` / `target_date`（**Date**） |
| 状态 | **无 status 字段** | `status` 枚举：backlog / planned / in-progress / paused / completed / cancelled，默认 planned |
| 归档 | `archived_at` | `archived_at`（与 status 并存） |
| 负责人 | `owned_by`（FK User） | `lead`（FK User，SET_NULL）+ `members` M2M through `ModuleMember` |
| 进度 | **`progress_snapshot`（JSON）** | 无 |
| 视图配置 | `view_props`（JSON） | `view_props`（JSON） |
| 排序 | `sort_order`（Float，默认 65535，新建取「最小 − 10000」） | 同 |
| 外部同步 | `external_source` / `external_id` | 同 |
| 唯一约束 | 无名称唯一 | **`name + project`（软删条件下唯一）** |
| 正文 | `description`（Text） | `description`（Text）+ `description_text`（JSON）+ `description_html`（JSON） |
| 关联工单 | `CycleIssue(issue, cycle)` | `ModuleIssue(module, issue)` |
| 其他 | `timezone`、`version`、`logo_props` | `ModuleLink`（url + metadata JSON）、`logo_props` |

两个值得注意的细节：

- `Module.description_text` 与 `description_html` 声明为 **JSONField**，字段名却暗示文本，属历史遗留的不一致。
- `Module` 同时有 `status = completed` 与 `archived_at`，两套「结束」语义并存；`Cycle` 只有 `archived_at`。

#### 7.9.2 关键结构差异：Cycle 没有状态机

| | 状态从哪来 | 是否产生「状态变更」事件 |
|---|---|---|
| Cycle | 由 `start_date` / `end_date` 与当前时间**推导** | **否**，状态是计算出来的 |
| Module | 存储的 `status` 枚举 | **是** |

Cycle 这种设计意味着「迭代到期」不需要任何写操作，也就没有事件、没有定时任务；代价是无法表达「提前结束」，只能改 `end_date` 或归档。Module 则必须维护状态机与状态变更事件。

对 Matter 的含义：这两个概念**不能统一建模**。若统一按状态机做，Cycle 会多出一堆永远不会被写的状态迁移；若统一按时间推导，Module 的 paused / cancelled 无法表达。

#### 7.9.3 「进出迭代」在 Plane 里是关系表操作

| 事实 | 依据 |
|---|---|
| `Issue` 上**没有** `cycle_id` / `module_id` 列 | `cycle.py` / `module.py` 的关联均为独立模型 |
| 归属是**多对多**关系 | `CycleIssue`、`ModuleIssue` 各带软删条件下的唯一约束 |
| 移出 = **软删关系行**（`deleted_at`） | 唯一约束带 `Q(deleted_at__isnull=True)` |
| 关系行**无业务字段** | 只有 `issue` / `cycle`（或 `module`）两个 FK，无 `added_by`、`is_initial` |

由此推出一个对事件设计很关键的事实：**改归属不会触碰 issue 行，因此不会 bump issue 的版本**。Plane 只能把这类变更记在独立的活动记录上（`IssueActivity` 的存在与此一致；本轮未逐字段核对其 event 取值）。

#### 7.9.4 对 Matter 事件形状的六条约束

Matter 当前的事件契约（`2026-12-12-realtime-collaboration.md` D2）是封闭联合，`type` 与 `entity.kind` 都没有 cycle / module。要让后置的 Cycle / Module 不引发返工，P3 必须现在处理六件事：

| # | 约束 | 现状与后果 |
|---|---|---|
| 1 | `entity.kind` 与 `type` 需预留 `cycle` / `module` | 三处封闭联合：`MatterEvent.type`、`entity.kind`、`timeline_entry.subject_kind`。不预留则加功能时要改客户端全部 switch |
| 2 | `patch` 必须约定形状 | 现为 `Record<string, unknown>`，实现者会各自发明。需带 `from` / `to` 才能区分加入与移出 |
| 3 | **批量操作必须合并事件** | 迭代结转会把 N 个工单移入新迭代。逐条发则 50 单产生 50 事件 + 50 通知 + 50 时间线条目 |
| 4 | outbox 表要能承载批量 | 现为单实体 `(seq, type, entity_kind, entity_id, rev, ...)`，批量成员无处安放 |
| 5 | 派生态不得产生事件 | 迭代进度 / 计数是投影，由 outbox 异步更新，若再发事件会成环 |
| 6 | ACL 按主实体判，不做交集 | 私有迭代里的公开工单若做交集过滤，会从工单流里消失，用户会以为数据丢了 |

约束 2、3、4 的具体写法已写入事件契约笔记；本文只记录推导过程。

#### 7.9.5 建模建议（实现时再定）

两条路线对事件契约的影响不同：

| 路线 | 归属表示 | 改归属是否 bump issue.rev | 事件 |
|---|---|---|---|
| A 列 | `issue.cycle_id`（可空，单选） | 是 | 复用 `issue/changed`，`patch.fields.cycleId = {from, to}` |
| B 表 | `cycle_issue` 关系表（多对多） | 否 | 必须新增「关系变更」语义，或引入 `related` 字段 |

按语义分别推荐：

- **Cycle 用 A（列 + 单选）**。迭代是时间盒，一个工单同一时刻只应属于一个迭代；Agent 也需要「这单在哪个迭代」的确定答案。归属变更历史记在 `activity`，不建关系历史表。
- **Module 用 B（关系表 + 多选）**。Module 是分组，一个工单同时属于「登录重构」和「性能优化」是合理的。但代价是 Module 归属变更不能复用 `issue/changed`，需要独立的 `module/membership` 事件。

若两个都用 B，会失去「改归属即改字段」的简单性；若两个都用 A，Module 的表达力会被人为限制。这个不对称是语义决定的，不是实现偷懒。

## 8. 对 Matter 的启示（已按新证据重写）

### 8.1 必须修正的战略判断

1. **不要把「Agent 一等公民」当作对外卖点。** Plane Agents 已在做，而且做得更完整（trigger、skills、credits、sessions、模板）。Matter 若以此作为差异化叙事，会在对比中立刻失分。
2. **不要把「MCP server」当作差异化。** Plane 有 MIT 的 30 工具 / 207 动作实现，DSH 今天就能接。Matter 的 P6 MCP server 应从「补齐能力」而非「创新」来定位。
3. **真正的差异要落在「同源」二字上**：Agent 的对话、工具调用、todo、时间线与工单在同一条数据链上，而不是两套系统用 MCP 缝起来。这是 Plane 结构上做不到的（它的 agent runner 与 DSH 的 session 是两回事）。

### 8.2 应当立即做（低成本高价值）

1. **用 Plane MCP server 验证 DSH 的 MCP 接入体验。** 这是零成本的实测：起一个 Community 实例、建 PAT、DSH 配 stdio。它能同时验证三件事——`dsh-mcp-client` 的可用性、Matter P6 MCP server 的工具面设计、以及「DSH 里操作项目管理工具」的真实体验。
2. **参考 Plane MCP server 的工具面设计**（MIT，许可友好）：资源 + 动作二段式（30 工具承载 207 动作，避免工具爆炸）、`readOnlyHint` / `destructiveHint` 标注、分页 `next_cursor`、以及自带查询语言参考工具。Matter 的 `matter_issue` 等九个工具应重新对照这套设计。
3. **补 Views**。一张「过滤器 + 排序 + 分组」表即可，投入产出比最高。

### 8.3 应当评估

| 问题 | 现状 | 建议 |
|---|---|---|
| 是否引入语义检索 | 仅 FTS5 | Plane 用向量做重复检测与语义召回，效果显著。SQLite 可接 sqlite-vec；但会引入 embedding 成本与模型依赖，需与「单进程轻部署」权衡 |
| Agent 授权是否保持统一 | 统一为 `member` | Plane 用两套 bot 身份。Matter 的统一模型更简洁，但要补「agent 创建权限仅 admin」这类治理，否则任何成员都能造出高权限 agent |
| 公开只读分享 | 未在 P7 范围 | 若对外协作是真实需求，应在 P4 权限模型预留 `anonymous` principal |
| 是否做 Cycle / Module | 无 | **已决：做，功能对齐，排期后置**。实现时按 §7.6 的属性分层复用 State / Estimate 的「枚举即数据」模式，不要另造 sprint 语义 |

### 8.4 明确不跟

1. **不做全量 CRDT**。会把正文真相从服务端可校验的 blocks 变成客户端任意合并的副本，与 G1 / G3 冲突。
2. **不做多视图（Board / Gantt / Calendar）与公开分享的第一版**。这两项推迟的理由是成本，不是方向：视图要等 Views 实体落地，公开分享要等 P4 的 `anonymous` principal 落地。
3. **不引入 Python 后端**。会切断 Cordis 生命周期、`ctx.*` 服务、client modules 的全部复用。
4. **不复制 AGPL 主体代码**。MCP server 是 MIT，可参考设计。

## 9. 证据状态

### 9.1 本轮已核实（第一版列为未验证）

| 项 | 结论 | 来源 |
|---|---|---|
| Django 精确模型 | 约 70 类 / 31 文件，清单见 §4.4 | `db/models/__init__.py` |
| bot 与 agent 身份 | `BotTypeEnum` 仅 `WORKSPACE_SEED`；agent bot 由 AI 服务侧管理 | `db/models/user.py`、Runner 博客 |
| API 版本策略 | 内部 `api/` 不版本化；对外 `api/v1/` 版本化；另有 public / instances；drf-spectacular 可选 | `apps/api/plane/urls.py` |
| AI 能力边界 | 三档自主模式、逐块提案、向量重复检测、语义检索、MCP connectors、记忆、模型切换 | `docs.plane.so/ai/plane-ai` |
| Agent 身份模型 | 独立身份、可 @、可指派、不出现在 lead 选择器、admin 门控 | `docs.plane.so/ai/agents/overview` |
| MCP server | MIT、30 工具 / 207 动作、四种传输、不计 AI credits、Community 需 stdio | `developers.plane.so/dev-tools/mcp-server` |
| 版本切分 | Cloud / Community / Commercial / Airgapped，功能新鲜度 Cloud → Commercial → Community | `developers.plane.so/self-hosting/self-hosting-101` |
| 编辑器实现 | Tiptap v3 + Yjs；五个入口；HTML/JSON/Yjs/MD/纯文本五格式互转；`@plane/blocks` 是 UI 组件库而非文档块模型 | `packages/editor/package.json`、`src/server.ts`、`packages/blocks/package.json` |
| 属性系统分层 | 五层：内置真列 / 枚举即数据 / 自定义属性三段式 / 用户显示配置 / 查询层 | §7.6；`db/models/issue_type.py`、`base.py`、v2 属性 API 文档 |
| 自定义属性的版本归属 | Pro 功能；社区版 `preview` 无 `api/v2/`、无属性模型 | `urls.py`、`db/models/__init__.py`、v2 文档的 402 错误码 |
| Cycle / Module 模型 | Cycle 无 status（由日期推导），Module 有 status 枚举；归属均为软删关系表，Issue 上无对应列 | §7.9；`db/models/cycle.py`、`db/models/module.py` |

### 9.2 仍未核实

1. Community 与 Commercial 的**逐项**功能差异表（官方只在文档里零散标注 Pro / Business）。
2. Community 版的具体版本号与发布节奏（第三方博客提到 1.4.3，未从官方 changelog 确认）。
3. Plane 在万级工单下的实测性能。
4. DSH 侧 `dsh-mcp-client` 接入 stdio MCP server 的精确配置形状。
5. MCP server 文档内部有轻微不一致：简介写「30 工具」，升级说明写「28 个资源工具」，未逐一比对。
6. `Issue` 的完整列清单（`issue.py` 约 30 KB 未取），L1 内置属性的逐字段确认依赖关联类推断。
7. 自定义属性「值」的物理存储（独立值表 or 工单上的 JSON）未核实，只能从「值随工单」「数组字符串」推断为 EAV 式。
8. 属性类型枚举在文档内不一致：创建接口列 9 种，类型参考表另含 `EMAIL`。
9. `IssueActivity` 的 `event` 取值未逐字段核对；§7.9.3 关于归属变更落在活动记录的判断由模型结构推断。
10. Cycle 的状态推导规则（未开始 / 进行中 / 已完成）由字段推断，未核对前端的判定实现。

## 10. 来源

**Plane 官方**
- [仓库元数据（GitHub API）](https://api.github.com/repos/makeplane/plane)
- [README](https://github.com/makeplane/plane/blob/preview/README.md)
- [自托管架构](https://developers.plane.so/self-hosting/plane-architecture)
- [自托管 101 与版本矩阵](https://developers.plane.so/self-hosting/self-hosting-101)
- [Plane AI](https://docs.plane.so/ai/plane-ai)
- [Plane Agents 概览](https://docs.plane.so/ai/agents/overview)
- [创建 Agent](https://docs.plane.so/ai/agents/agents-create)
- [MCP server](https://developers.plane.so/dev-tools/mcp-server)
- [Agents 与 Runner 的私有化部署](https://plane.so/blog/plane-agents-and-runner-in-air-gap)
- 源码：`apps/api/plane/db/models/__init__.py`、`db/models/user.py`、`apps/api/plane/urls.py`

**第三方**
- [DeepWiki：核心应用与服务](https://deepwiki.com/makeplane/plane/1.2-core-features-overview)
- [Plane 1.2.0 前端迁移报道（heise）](https://www.heise.de/en/news/Jira-Alternative-Plane-1-2-0-Migrates-from-Next-js-to-React-Router-and-Vite-11113903.html)
- 编辑器源码：`packages/editor/package.json`、`packages/editor/src/server.ts`、`packages/editor/Readme.md`、`packages/blocks/package.json`

**本仓 Matter 决策**
- [基础决策](.agents/notes/proposed/architecture/2026-12-12-matter-v3-foundations.md)
- [交付计划](.agents/notes/proposed/architecture/2026-12-12-matter-v3-delivery-plan.md)
- [PM 核心](.agents/notes/proposed/architecture/2026-12-12-pm-core.md)
- [身份与权限](.agents/notes/proposed/architecture/2026-12-12-identity-permissions.md)
- [实时协作](.agents/notes/proposed/architecture/2026-12-12-realtime-collaboration.md)
- [Agent 协作与外部接口](.agents/notes/proposed/architecture/2026-12-12-agent-collaboration-external.md)
- [前端形态](.agents/notes/proposed/architecture/2026-12-12-frontend-shell.md)
- DSH 运行时：已安装 `@deepseek-ai/dsh@0.3.0-rc.1` 的 `package.json`
