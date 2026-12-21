# MCP 工具面

## 职责

给外部 Agent runtime 一个调用 Matter 的协议入口：MCP server 的 JSON-RPC 层。传输提供 stdio（`serveStdio`）与 Streamable HTTP 的 JSON 响应路径（`@matter/mcp/mcp-http` 的 `createMcpHttpHandler`，`POST /mcp`，由 `@matter/matter-server` 挂载）；ACP 适配在后续切片。

## 类型定义

`@matter/mcp` 三个面（Agent Channel 的领域类型与语义见 [`agent-channel.md`](agent-channel.md)）：

| 导出 | 契约 |
|---|---|
| `tools()` | 七个工具：`matter_issue` / `matter_project` / `matter_doc` / `matter_comment` / `matter_timeline` / `matter_channel` / `matter_watch`，各带 `inputSchema`、封闭 `actions` 与 `permission` 表；`matter_issue` 含 `list / get / create / update / updateContent / status`，支持完整需求的元数据、正文与状态；`matter_channel` 含频道、消息、游标、暂停/恢复、Handoff 与可选 Issue/Document 引用/promote 动作，要求 `channel.read / channel.post / channel.manage` 并由领域校验 participant 与租约 |
| `createMcpHandler({ db, workspaceId, resolveToken, now?, webhookAllowedHosts? })` | 处理 `initialize` / `tools/list` / `tools/call` / `resources/list` / `resources/read`，返回 JSON-RPC 响应；`webhookAllowedHosts` 透传 Agent Channel Webhook 目标 allowlist |
| `serveStdio(options, streams?)` | 行分隔 JSON 的 stdin/stdout 循环；`cli.ts` 在环境变量 `MATTER_DB` / `MATTER_WORKSPACE_ID` / `MATTER_TOKEN` 下提供可运行入口 |
| `@matter/mcp/mcp-http` | `createMcpHttpHandler`：`POST /mcp` 每请求 Bearer PAT 的 MCP JSON-RPC（JSON 响应模式），`@matter/mcp` 根也重导出 |
| `@matter/mcp/http` | `createMatterHttpHandler/createMatterHttpServer/createMatterHttpsServer`：`POST /mcp` 每请求 Bearer PAT 的 MCP JSON-RPC（JSON 响应模式）；`POST /api/v1/agent-worker` 要求 PAT scope `channel.work`，只暴露 Worker 宿主的 inbox/读消息/accept/heartbeat/release/complete/fail/requestPermission/permissionDecision/cancelPermission（complete/fail 可带显式 `usage.tokenUnits/toolCalls/costMicros/source`），不暴露模型工具面；`MatterHttpOptions.webhookAllowedHosts` 透传 Agent Channel Webhook 目标 allowlist；同时 `GET /api/v1/agent-channels` 返回当前成员频道、`GET .../{channelId}` 返回参与者/Handoff 根与深度/`usage` 账本/游标、`GET .../{channelId}/messages?since&limit` 返回分页与更新后的读游标（非空 PAT 需 `channel.read`，领域校验 participant）；`GET /channels` 返回自包含参考面板 HTML（无数据、PAT 存 sessionStorage、经上述读模型与 MCP 人工动作工作） |
| `@matter/tool-issue/host` | DSH 会话内原生 `matter_issue` 工具插件（由 `@matter/tool-issue` 提供）：注入 `matterDb` 与 `tools`，actor 取 `exec.agent.id`（`dsh:<sessionId>`），用配置 workspace/role；动作按共享权限表先过 `decide`。`@matter/mcp` 仅保留 MCP 传输/handler 与 stdio CLI |

工具是二段式：`{ action, ...参数 }`。资源 URI 模板：`matter://issue/{id}`、`matter://doc/{id}`、`matter://timeline/{kind}/{id}`。

## 语义

**每个 `tools/call` 先判权再落库。** 工具表里每个 `action` 映射到一个 `AuthorizationAction`；处理方用 `decide({ role, action })` 判定，拒绝发生在任何域函数之前。viewer 可读不可写，且越权不会产生任何行。

**每请求重新校验令牌。** `resolveToken()` 每次调用都读一次并 `verifyPersonalToken` + `resolvePrincipal`；撤销后下一次调用立即 `unauthorized`，与 MCP 连接的存活无关。无令牌也是 `unauthorized`。

**被拒绝的调用是工具错误而不是传输错误。** `tools/call` 返回 `{ content, isError: true }`，模型能读到 reason 并换策略；只有协议层问题（未知方法、未知资源 URI）才走 JSON-RPC `error`。

**坏行不死连接。** 解析失败回 `-32700` 并继续读后续行——客户端会连续发多条请求。

**`matter_channel` 调用 `@matter/agent-channel` 的同步事务服务：消息先落库再写摘要 outbox，Handoff 的租约/重试/结果引用与正文分离；越权、旧 leaseVersion 与过期租约以工具错误返回。

`matter_watch` 复用事件流游标。** `action: "poll"` 调 `createEventStream(db).poll({ since, limit })` 返回 `{ events, next, reset }`；`since` 默认 0、`limit` 默认 50；权限是 `resource.view`，viewer 可拉取。游标过期按 `reset: true` 返回，调用方全量刷新。

**`matter_issue` 是本地优先工具面。** `@matter/tool-issue` 拥有参数/权限契约与 `runIssueAction`：统一处理参数校验、本地 `createIssue` / `updateIssue` / `updateIssueContent` / `setIssueStatus`、outbox 与模型摘要；MCP handler 只做 PAT 鉴权与权限判定，DSH native host 只做 `ToolRunContext` 身份、schema 与工具注册。两端不直写数据库、不等待 GitHub。

**原生工具的失败带稳定身份。** 手工参数校验用 `ToolArgsError`（`INVALID_ARGS`），未知动作与越权用 `ToolIssueError`（`TOOL_ISSUE_UNKNOWN_ACTION` / `TOOL_ISSUE_PERMISSION_DENIED`），取消用 `AbortError`（`ABORTED`）；跨 `dsh-error` 实例的域失败在 native host 边界归一化，保留原 `name`、`code` 与 `cause` 进入 `tool/result.error.info`。

## 已知限制

- MCP HTTP 只实现单条 JSON-RPC 请求的 JSON 响应路径：不支持批量请求、服务端推送与 session 恢复；`GET /mcp` 返回 405。
- stdio 入口的令牌仍由调用方传入的 `resolveToken()` 每次调用读取；HTTP 入口从每次请求的 Bearer 头读取并现验；CLI 令牌只在进程启动时从 `MATTER_TOKEN` 读取。
- 工具面覆盖 6 个资源的 18 个动作；`matter_session` 与 `matter_todo` 等 P6 后续资源未实现；会话溯源尚未落 `session_link`。
- 原生 DSH 工具暂以 `service / dsh:<sessionId>` 写入配置 workspace，尚未映射到 Matter member；动作已按共享权限表经 `decide` 鉴权，role 来自插件配置（默认 owner）。
- `matter_watch` 只有同步 `poll`，没有流式 `follow`。
- 没有 MCP 的 prompts 与 sampling 能力。
