# MCP 工具面

## 职责

给外部 Agent runtime 一个调用 Matter 的协议入口：MCP server 的 JSON-RPC 层。传输提供 stdio（`serveStdio`）与 Streamable HTTP 的 JSON 响应路径（`createMcpHttpHandler`，`POST /mcp`，由 `@matter/matter-server` 挂载）；ACP 适配在后续切片。

Orca 不是本协议面的直连客户端：其 Matter v3 启动器插件只启动本机 DSH Web 并用内置浏览器打开 Matter 面板，插件不持有业务 PAT、不调用 `/mcp`；Orca→Matter 的反向创建入口由桥接 Bot 的 MCP 工具承担（一句话建工单 / 发频道 request），不做独立命令或技能，状态巡检保持人工。边界见 [Orca 客户端接入 Agent Note](../../.agents/notes/implemented/architecture/2026-12-23-orca-client-integration.md)；关联键、字段归属、状态映射、幂等与审批分工见 [Orca 互通](orca-interop.md)。

## 类型定义

`@matter/mcp` 三个面（Agent Channel 的领域类型与语义见 [`agent-channel.md`](agent-channel.md)）：

| 导出 | 契约 |
|---|---|
| `tools()` | 七个工具：`matter_issue` / `matter_project` / `matter_doc` / `matter_comment` / `matter_timeline` / `matter_channel` / `matter_watch`，各带 `inputSchema`、封闭 `actions` 与 `permission` 表；`matter_issue` 含 `list / get / create / update / updateContent / status`，支持完整需求的元数据、正文与状态；`matter_channel` 含频道、消息、游标、暂停/恢复、Handoff 与可选 Issue/Document 引用/promote 动作，要求 `channel.read / channel.post / channel.manage` 并由领域校验 participant 与租约 |
| `createMcpHandler({ db, workspaceId, resolveToken, now? })` | 处理 `initialize` / `tools/list` / `tools/call` / `resources/list` / `resources/read`，返回 JSON-RPC 响应 |
| `serveStdio(options, streams?)` | 行分隔 JSON 的 stdin/stdout 循环；`cli.ts` 在环境变量 `MATTER_DB` / `MATTER_WORKSPACE_ID` / `MATTER_TOKEN` 下提供可运行入口 |
| `@matter/mcp/http` | `createMatterHttpHandler/createMatterHttpServer/createMatterHttpsServer` 是 `matter-server` 与通道/认证共用的 HTTP 组合：`POST /mcp` 每请求 PAT 或 Matter Cookie 的 MCP JSON-RPC（JSON 响应模式，写需 CSRF）；`/matter/auth/*` 委托 `@matter/auth-host/routes`（密码/邀请/会话/Cookie、可选 OIDC、限流）；`POST /api/v1/agent-worker` 只接受带 `channel.work` 的 Bearer PAT，暴露 Worker 宿主的 registerWorker/heartbeatWorker/inbox/readMessages/accept/heartbeat/complete/fail/审批 RPC（complete/fail 可带 `usage.tokenUnits/toolCalls/costMicros/source` 与 `sessionId/provider/workerId`），不暴露模型工具面；匿名 `POST /api/v1/agent-register` 以一次性注册码原子兑换成员、最小 PAT、频道参与者与可选 Worker 注册；`GET /api/v1/agent-channels` 返回当前成员频道、`GET .../{channelId}` 返回参与者/Handoff/`usage` 账本/游标/含在线状态的 `workers`、`GET .../{channelId}/messages?since&limit` 返回分页并更新读游标、`GET .../events` 订阅 SSE（非空 PAT 需 `channel.read`，领域校验 participant）；`GET /channels` 返回自包含参考面板 HTML（无数据、PAT 存 sessionStorage、经上述读模型与 MCP 人工动作工作）；CORS 只对显式 `allowedOrigins`（精确来源或 `*`）放行，作用于 `/mcp`、`/channels`、`/matter/auth/*`、Agent 读模型/事件流与 `OPTIONS`；`/api/*` 不发送 CORS 头 |
| `@matter/tool-issue/host` | DSH 会话内原生 `matter_issue` 工具插件（由 `@matter/tool-issue` 提供）：注入 `matterDb` 与 `tools`，actor 取 `exec.agent.id`（`dsh:<sessionId>`），用配置 workspace/role；动作按共享权限表先过 `decide`。`@matter/mcp` 仅保留 MCP 传输/handler 与 stdio CLI |

工具是二段式：`{ action, ...参数 }`。资源 URI 模板：`matter://issue/{id}`、`matter://doc/{id}`、`matter://timeline/{kind}/{id}`。

## 语义

**每个 `tools/call` 先判权再落库。** 工具表里每个 `action` 映射到一个 `AuthorizationAction`；处理方用 `decideRequest({ role, scopes, action })` 判定：工作区角色矩阵先限定上限，非空 PAT scope 再收窄可调动作（拒绝文本为 `token scope does not grant …`）。拒绝发生在任何域函数之前。viewer 可读不可写，且越权不会产生任何行；`resources/read` 同样先要求 `resource.view` 通过角色与 scope 判定。

**每请求重新校验令牌。** `resolveToken()` 每次调用都读一次并 `verifyPersonalToken` + `resolvePrincipal`；撤销后下一次调用立即 `unauthorized`，与 MCP 连接的存活无关。无令牌也是 `unauthorized`。令牌的非空 scopes 带入每次工具与资源读取判定。

**最小权限 PAT 分面。** `/mcp` 与工具、资源读取只接受业务 PAT 或同源 Matter Cookie；业务 PAT 的空 scope 继承角色全权，非空 scope 是 `AUTHORIZATION_ACTIONS` 子集并只收窄可调动作（拒绝为工具错误 `token scope does not grant …` 或 HTTP 403/`remote-access/denied` 的 `reason: scope`）。`channel.work` 是 Worker 控制面能力 scope，只用于 `/api/v1/agent-worker`，不进入工具动作矩阵，也不能调用 `/mcp`、业务读模型或业务 HTTP 端点；调用方必须另持带业务 scope 的令牌。词表与动作矩阵见[身份与权限](identity.md)，独立服务挂载见[独立数据服务](standalone-server.md)。

**CORS 只放行显式来源且不替代认证。** `allowedOrigins` 来自 `MATTER_ALLOWED_ORIGINS`（精确来源列表或显式 `*`），只由 `@matter/mcp/http` 对 `/mcp`、`/channels`、`/matter/auth/*`、Agent 读模型/事件流与 `OPTIONS` 应用：列入的来源获得 `access-control-allow-origin`（精确来源另带 `access-control-allow-credentials`），预检返回 204；未列入来源的预检返回 403 `cors/forbidden` 且不带允许头。`/api/*` 业务 JSON 路由由 `matter-server` 自身处理，不发送 CORS 头。每个请求仍验 Bearer PAT 或同源 Matter Cookie，写请求仍要 CSRF；未配置 `allowedOrigins` 时没有跨域来源被放行。

**读面按可见性过滤。** `matter_issue` / `matter_project` / `matter_doc` 的 `list` / `tree` / `read` 与 `get` 按 `teamScopeVisible` 或 `entityTeamVisible` 过滤团队资源；私有文档还要求角色矩阵或 `resource_grant` 中的 `document.viewPrivate` 授权，未授权读取按不存在处理且不返回正文。

**被拒绝的调用是工具错误而不是传输错误。** `tools/call` 返回 `{ content, isError: true }`，模型能读到 reason 并换策略；只有协议层问题（未知方法、未知资源 URI）才走 JSON-RPC `error`。

**坏行不死连接。** 解析失败回 `-32700` 并继续读后续行——客户端会连续发多条请求。

**`matter_channel` 调用 `@matter/agent-channel` 的同步事务服务：消息先落库再写摘要 outbox，Handoff 的租约/重试/结果引用与正文分离；越权、旧 leaseVersion 与过期租约以工具错误返回。Worker 在 complete/fail 携带 `sessionId` / `provider` / `workerId` 时，若 Handoff 已 `linkIssue`，领域在同一事务写 `session_link`，工单详情经 `matterIssues/getSessions` 读取。

**`matter_watch` 复用事件流游标。** `action: "poll"` 调 `createEventStream(db).poll({ since, limit, visible })` 返回 `{ events, next, reset }`；`since` 默认 0 且按非负整数取整，`limit` 默认 50 并钳制在 1–200；权限是 `resource.view`，viewer 可拉取。`visible` 与 SSE / DSH Remote 流一致：按频道参与关系、团队作用域与私有文档授权 / 角色判定过滤事件；被过滤事件仍推进 `next`。同一 `since` 重试是幂等只读；请求失败时调用方不推进游标。游标过期按 `reset: true` 且 `next: 0` 返回，调用方全量刷新后从 0（保留下界）恢复。

**反向创建复用既有工具。** Orca 桥接 Bot 用 `matter_issue/create`（稳定 `requestId` 幂等，`assignees` 指派）、`matter_comment/create`（来源键评论）、`matter_channel/request` + `linkIssue`（`DSP-<n>` 与 `linkedIssueId`）与 `matter_watch/poll` 回拉；`matter_timeline/append` 复用 Matter 的 `appendBotTimeline`，写入六类 `bots/*` 事件并保留 actor、双幂等与二级状态。Matter 不新增 Orca 专用字段或专用工具，跨系统引用以原生键字面量写在正文/评论或结构化引用中，契约与执行步骤见 [Orca 互通](orca-interop.md) 与 [反向创建操作指南](../cookbook/orca-matter-reverse-sync.md)。

**`matter_issue` 是本地优先工具面。** `@matter/tool-issue` 拥有参数/权限契约与 `runIssueAction`：统一处理参数校验、本地 `createIssue` / `updateIssue` / `updateIssueContent` / `setIssueStatus`、outbox 与模型摘要；MCP handler 只做 PAT 鉴权与权限判定，DSH native host 只做 `ToolRunContext` 身份、schema 与工具注册。两端不直写数据库、不等待 GitHub。

**原生工具的失败带稳定身份。** 手工参数校验用 `ToolArgsError`（`INVALID_ARGS`），未知动作与越权用 `ToolIssueError`（`TOOL_ISSUE_UNKNOWN_ACTION` / `TOOL_ISSUE_PERMISSION_DENIED`），取消用 `AbortError`（`ABORTED`）；跨 `dsh-error` 实例的域失败在 native host 边界归一化，保留原 `name`、`code` 与 `cause` 进入 `tool/result.error.info`。

## 已知限制

- MCP HTTP 只实现单条 JSON-RPC 请求的 JSON 响应路径：不支持批量请求、服务端推送与 session 恢复；`GET /mcp` 返回 405。
- stdio 入口的令牌仍由调用方传入的 `resolveToken()` 每次调用读取；HTTP 入口从每次请求的 Bearer 头读取并现验；CLI 令牌只在进程启动时从 `MATTER_TOKEN` 读取。
- 工具面覆盖 6 个资源的 18 个动作；`matter_session` 与 `matter_todo` 等 P6 后续资源未实现；`session_link` 仅由 Agent Channel Worker 上报写入，尚无独立会话资源工具。
- 原生 DSH 工具暂以 `service / dsh:<sessionId>` 写入配置 workspace，尚未映射到 Matter member；动作已按共享权限表经 `decide` 鉴权，role 来自插件配置（默认 owner）。
- `matter_watch` 只有同步 `poll`，没有流式 `follow`；它只回拉 outbox 摘要事件（工单状态、频道/Handoff 等），评论正文用 `matter_comment/list`、频道消息正文用 `matter_channel/read` 读取。
- 没有 MCP 的 prompts 与 sampling 能力。
- `/api/*` 不发送 CORS 头；桌面/原生客户端不受浏览器 CORS 约束，Orca 插件不直连本协议面。
