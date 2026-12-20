# Agent Note: Agent 协作面与外部接口（P6）

Status: proposed

> **部分修订。** [工单详情的需求生命周期与详情块插件规划](2026-12-15-issue-lifecycle-and-detail-plugins.md) 重新评估了 D3、D4 中 P6 不启用 `dsh-timeline` 的结论：提案在“不改 Agent 行为、不重复挂主任务面、两者分区块”的前提下，只读消费它的任务树投影与进度报告。其余决定继续有效；两篇都仍是 proposed，装配可行性按新笔记的验证门禁核对，原文与当时理由保留。
>
> [Agent Channel — Agent 间消息与任务交接域](2026-12-20-agent-channel-messaging.md) 界定了 D1 的协作范围：Issue 仍是 PM 工作真相，P6 的工单协作继续使用 `session_link`、评论与时间线；P6 本身不交付独立 Agent 通信域。需要不先建工单的双向 Agent 消息与可靠任务委托时由该独立提案承接，两者只在显式关联 Issue 时相交。

## Problem

P1 只解决 Agent 上游；P5 只解决人之间的实时协作。Agent 与 Matter 的协作还没有落地：谁在哪个会话、当前 todo 是什么、交付物在哪、外部 Agent 如何接入、外部系统如何收到事件。

DSH 已有 `session-projection`、`tool-todo`、`timeline`、`agent-team` 与 `client-connection`；Matter 不应该复制 transcript，也不应该自建第二套任务面。P6 只做链接、投影、外部入口与权限。

## Decision

### D1 · Session 链接

`agent_session` 是 Matter 侧的链接与只读摘要，不是会话日志：

| 列 | 说明 |
|---|---|
| `session_id` | DSH SessionId 或外部 provider 会话 id，带 provider 前缀避免撞号 |
| `workspace_id` / `member_id` | 归属成员 |
| `provider` / `model` | `dsh` / `acp` / `mcp` / `cli` / `http`；model 供冷 resume |
| `status` | `running / idle / waiting / need_approval / stalled / ended / failed` |
| `title` / `started_at` / `ended_at` / `last_seq` / `summary` | 摘要与投影水位 |
| `todo_json` / `todo_rev` | 会话 todo 快照；只读投影 |

`session_link(session_id, entity_kind, entity_id, role)` 的 `role` 为 `primary / participant / author / reviewer / observer`。一个会话可挂多张单；一张单可有多个历史会话（交接）。

派单 = `session_link(role=primary)`；交接 = 旧会话 `ended` + 新会话 `primary`；多 Agent = 一个 assignee + 多个 participant。Agent 间不建私聊总线；协作通过同一张单的 participant 会话、评论与时间线。

### D2 · 会话事件来源

DSH 会话走 `session/event` 与官方 projection（`title` / `todos` / `turnOutline`）；外部 provider 由 ACP / CLI 适配器归一化为同一组 `session/*` 事件。Matter 只存摘要与水位，不复制 transcript。

### D3 · Todo 与任务面

P6 只接 `dsh-tool-todo`：每会话整表替换、`allowParallelInProgress` 必填、`todos` projection 可读。Matter 只存最新快照，标「执行计划」；会话结束标 stale，新会话不继承。

P0 已决定：`dsh-timeline` 保持 off，不进 P6 装配。它是实验 bundle，开启时默认替换 Todo 工具；若以后要任务树 / 定时报告，另立提案，不能与 `tool-todo` 同时当主。

装配事实：`tool-todo` 由 `standard` / `ptc` / `cordis` preset 挂载，web 顶层 `tool-todo` 是 `disabled: true`；P6 不重复挂载，只读 preset 挂载后的 `todos` projection。Projection 形状是 `{ kind: "sequenced", asOfSeq, values }`，`todos` 在首次写前为 `null`。

会话 todo 不自动变成持久待办；需要时由人或 Agent 显式 `todo.promote`（建 issue 或写正文 todo 块）。

### D4 · Matter 时间线与 DSH 任务树

Matter 的 `timeline_entry` 是 issue / document 的活动时间线（P5）；`dsh-timeline` 是 Agent 的任务树与进度报告。两者都叫 timeline，但不是同一个东西：

- Matter 时间线记录「这条记录发生过什么」，来源是 `activity` + 会话摘要。
- DSH 任务树记录「Agent 正在做什么」，来源是会话事件。
- P6 不启用 `dsh-timeline`，单详情只展示 Matter 时间线；DSH 任务树留待另立提案，展示时也必须分区块，不合并成一条流。

### D5 · MCP server

`@matter/mcp` 提供 MCP server（stdio + Streamable HTTP），工具面：

| 工具 | 动作 |
|---|---|
| `matter_issue` | list / get / create / update / status / comment / note / deliverables |
| `matter_project` | list / get / create / update / archive / members |
| `matter_doc` | tree / list / read / create / update / import / linkIssue |
| `matter_comment` | list / create / update / resolve |
| `matter_session` | list / get / link / unlink / summary / end |
| `matter_timeline` | list / follow |
| `matter_todo` | get / promote |
| `matter_watch` | poll / follow |
| `matter_auth` | request / poll / whoami / logout |

鉴权：PAT（Bearer）→ `member` + scope。MCP server 不直连数据库，只调用 controller / 域服务；工具 schema 与 RPC 同源。

资源 URI：`matter://issue/{id}`、`matter://doc/{id}`、`matter://timeline/{kind}/{id}`、`matter://session/{id}`；读取同样过权限。

MCP 连接配置归 DSH profile；Matter 不复制一份服务器清单。

### D6 · Webhook

出站 webhook：`issue.created`、`issue.changed`、`issue.status`、`comment.created`、`document.created`、`document.linked`、`session.started`、`session.ended`。payload 只带 id、摘要与链接，不带正文全文。

HMAC + 时间戳 + 幂等键；失败按 15s / 5m / 1h / 6h 重试，耗尽进死信并可见告警。入站交给 DSH `webhookRuntime` 或 provider 适配器，不另建一套。

### D7 · ACP / CLI 适配

外部 Agent runtime 通过 ACP / CLI 适配器接入：一次性配对码 → PAT；会话注册、事件回传、命令执行结果归一化为 `session/*`。适配器不读 Matter 数据库，只调用 MCP / HTTP。

### D8 · Plugin / Bundle

第三方扩展走 Cordis 插件 + `dsh.bundle`：工具注册（`ctx.tools`）、Remote、事件订阅、UI slot、Webhook 规则。插件只能通过公开服务与域交互；需要新能力时先加 domain / controller，不允许插件直接写存储。

### D9 · 门禁

| 门禁 | 判红 |
|---|---|
| 会话非真相 | 从 session 文本 / 摘要推导 issue 状态 |
| transcript | Matter 表出现完整会话正文或工具参数 |
| 任务面 | `dsh-timeline` 被挂进 P6 装配，或 `tool-todo` 被重复挂载 |
| 外部鉴权 | MCP / HTTP / ACP / Webhook 出现匿名写、自报 actor 或 owner 令牌 |
| 工具 schema | MCP 工具与 RPC 签名不一致 |
| Webhook | 无签名 / 幂等键；payload 含正文全文 |
| 资源 URI | 读取事件 / 文档绕过权限 |

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| 自建 Agent 会话日志 | 与 DSH session 重复；transcript 体积、权限、迁移都翻倍。 |
| 把会话 todo 当持久待办 | 会话结束后没有负责人；新会话不继承。 |
| 用 DSH `agent-team` 替代 Matter 单 | Team 任务板面向 subagent 树，不是产品工单；工单状态仍在 Matter。 |
| 每个域一个 MCP server | 工具碎片化，鉴权与 scope 重复；一个 server 复用同一套 controller。 |
| 旧 `matter-mcp` 兼容层长期保留 | 绿地没有旧客户端；过渡期只保留工具名，不保留旧 HTTP 代理。 |
| Webhook 直接推正文 | 泄漏面大；只推 id、摘要与链接。 |

## Consequences

正向：

- Agent 协作有统一入口：会话链接、todo、时间线、交付物，不靠聊天。
- MCP / HTTP / ACP / Webhook 四个入口共用同一套域与权限。
- Matter 时间线与 DSH 任务树分开，两个系统不争语义。
- 外部 Agent 与人类共享同一 `member` 身份与 scope。

代价与风险：

- `dsh-timeline` 是实验 bundle；P6 不启用，前端装配面保持小；未来启用要重新评估替换 Todo 的语义。
- MCP server 需要自建（DSH 没有 server 包），工具 schema 与 RPC 要同源生成。
- 外部 Agent 的 provider 会话 id 与 DSH SessionId 需要前缀隔离；否则会撞号。
- Webhook 重试与死信需要运维面；没有告警就会静默丢事件。

验证要求：

- 单详情能看到关联会话、当前 todo、Matter 时间线与 DSH 任务树（若启用）。
- 外部 Agent 用 PAT 跑 `matter_issue` / `matter_doc` / `matter_session` 各一次，越权请求被拒。
- Webhook 断网重试一次，最终进入死信并可见。
- 会话结束后 todo 标 stale；新会话不继承旧列表。
