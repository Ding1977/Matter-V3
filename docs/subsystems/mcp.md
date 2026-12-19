# MCP 工具面

## 职责

给外部 Agent runtime 一个调用 Matter 的协议入口：MCP server 的 JSON-RPC 层。传输提供 stdio（`serveStdio`）与 Streamable HTTP 的 JSON 响应路径（`createMcpHttpHandler`，`POST /mcp`，由 `@matter/matter-server` 挂载）；ACP 适配在后续切片。

## 类型定义

`@matter/mcp` 三个面：

| 导出 | 契约 |
|---|---|
| `tools()` | 六个工具：`matter_issue` / `matter_project` / `matter_doc` / `matter_comment` / `matter_timeline` / `matter_watch`，各带 `inputSchema`、封闭 `actions` 与 `permission` 表 |
| `createMcpHandler({ db, workspaceId, resolveToken, now? })` | 处理 `initialize` / `tools/list` / `tools/call` / `resources/list` / `resources/read`，返回 JSON-RPC 响应 |
| `serveStdio(options, streams?)` | 行分隔 JSON 的 stdin/stdout 循环 |

工具是二段式：`{ action, ...参数 }`。资源 URI 模板：`matter://issue/{id}`、`matter://doc/{id}`、`matter://timeline/{kind}/{id}`。

## 语义

**每个 `tools/call` 先判权再落库。** 工具表里每个 `action` 映射到一个 `AuthorizationAction`；处理方用 `decide({ role, action })` 判定，拒绝发生在任何域函数之前。viewer 可读不可写，且越权不会产生任何行。

**每请求重新校验令牌。** `resolveToken()` 每次调用都读一次并 `verifyPersonalToken` + `resolvePrincipal`；撤销后下一次调用立即 `unauthorized`，与 MCP 连接的存活无关。无令牌也是 `unauthorized`。

**被拒绝的调用是工具错误而不是传输错误。** `tools/call` 返回 `{ content, isError: true }`，模型能读到 reason 并换策略；只有协议层问题（未知方法、未知资源 URI）才走 JSON-RPC `error`。

**坏行不死连接。** 解析失败回 `-32700` 并继续读后续行——客户端会连续发多条请求。

**`matter_watch` 复用事件流游标。** `action: "poll"` 调 `createEventStream(db).poll({ since, limit })` 返回 `{ events, next, reset }`；`since` 默认 0、`limit` 默认 50；权限是 `resource.view`，viewer 可拉取。游标过期按 `reset: true` 返回，调用方全量刷新。

## 已知限制

- MCP HTTP 只实现单条 JSON-RPC 请求的 JSON 响应路径：不支持批量请求、服务端推送与 session 恢复；`GET /mcp` 返回 405。
- stdio 入口的令牌仍由调用方传入的 `resolveToken()` 每次调用读取；HTTP 入口从每次请求的 Bearer 头读取并现验。
- 工具面覆盖 6 个资源的 14 个动作；`matter_session` 与 `matter_todo` 等 P6 后续资源未实现。
- `matter_watch` 只有同步 `poll`，没有流式 `follow`。
- 没有 MCP 的 prompts 与 sampling 能力。
