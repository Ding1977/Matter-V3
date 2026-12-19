# @matter/mcp

## Summary

Matter 的 agent 工具面：六个 MCP 工具（issue / project / doc / comment / timeline / watch）的 stdio JSON-RPC 服务、OpenCode 可用的 CLI 入口，以及 DSH 会话内原生 `matter_issue` 工具的 host 适配器。

## Use this package

```ts
import { createMcpHandler, serveStdio } from "@matter/mcp"

const handler = createMcpHandler({
  db,
  workspaceId: "WS-1",
  resolveToken: () => process.env.MATTER_TOKEN,
})
handler({ jsonrpc: "2.0", id: 1, method: "initialize" })
serveStdio({ db, workspaceId: "WS-1", resolveToken: () => process.env.MATTER_TOKEN })
```

工具调用形如 `{ name: "matter_issue", arguments: { action: "list" } }`；写操作需要 owner / admin / member 角色。`matter_issue` 支持 `list / get / create / update / updateContent / status`；create 接受 `title / md / issueType / priority / areas / labels / projectId / kind / milestone / startDate / dueDate / assignees / status / requestId`，update 接受元数据字段和 null 清除，正文更新单独走 `updateContent`。

MCP 命令行入口（OpenCode 等本地 stdio MCP 客户端）：

```sh
MATTER_DB=/path/to/matter.sqlite MATTER_WORKSPACE_ID=WS-1 MATTER_TOKEN=<pat> \
  node --import tsx packages/agent/mcp/src/cli.ts
```

DSH 会话内原生工具入口在 `@matter/mcp/host`（Cordis host 插件，注入 `matterDb` 和 `tools`），与 MCP 走同一套 `runIssueAction` 操作和 `issue-tool-contract.ts` 单一契约；actor 取执行上下文的 `exec.agent.id`（记为 `dsh:<sessionId>`），workspace 与 role 取插件配置（role 默认 `owner`）；每个动作先经共享权限表与 `decide`，viewer 写入被拒。

## Understand the implementation

`tools.ts` 是工具目录：每个工具声明 `actions` 与 `permission`（`action` → `AuthorizationAction`），测试要求两者键集合一致。`handler.ts` 每次 `tools/call` / `resources/read` 先 `verifyPersonalToken` → `resolvePrincipal` → `decide`，再分发到 `runIssueAction` 或域函数；越权与参数错都以 `isError: true` 返回。`serve.ts` 是行分隔 JSON 循环，坏行回 `-32700` 后继续。`issue-operations.ts` 是 MCP 与原生工具共享的工单操作：字段校验、本地先写、摘要投影与 outbox 由它统一负责；`host.ts` 只负责 DSH 工具 schema、actor 与注册。

资源 URI：`matter://issue/{id}` 返回 `getIssue` 结果，`matter://doc/{id}` 返回 `getDocument`，`matter://timeline/{kind}/{id}` 返回该实体的时间线。

`matter_watch/poll` 调 `createEventStream(db).poll({ since, limit })`，返回 `{ events, next, reset }`；`since` 默认 0、`limit` 默认 50，权限 `resource.view`。

`cli.ts` 从环境变量读数据库、工作区与 PAT，启动 stdio 循环；诊断只写 stderr。

## Model Experience

#### What the model sees

工具名、描述与 JSON Schema 来自 `tools.ts` 与 `host.ts`；MCP 错误文本含角色与动作（`forbidden: role viewer may not call matter_issue/create`），工单工具只返回摘要/详情，不返回内部存储行。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- MCP 只有 stdio 传输；Streamable HTTP 未做。
- CLI 令牌来自环境变量 `MATTER_TOKEN`，没有 HTTP header 入口；每次请求仍要有效 PAT。
- `matter_session` / `matter_todo` 等资源未实现；来源会话尚未落 `session_link`。
- 原生 DSH 工具的 actor 仍是 `service / dsh:<sessionId>`，尚未映射到 Matter member；动作鉴权已通过共享权限表 `decide`（role 来自插件配置，默认 owner）。
- 没有 MCP prompts / sampling。
- 资源读取走同一套角色矩阵，但没有列表过滤（单条读取按 id）。
