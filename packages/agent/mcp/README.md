# @matter/mcp

## Summary

Matter 的 MCP server 协议层：六个工具（issue / project / doc / comment / timeline / watch）的二段式工具面、资源 URI 读取，以及按请求校验 PAT 的 JSON-RPC 处理。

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

工具调用形如 `{ name: "matter_issue", arguments: { action: "list" } }`；写操作需要 owner / admin / member 角色。

## Understand the implementation

`tools.ts` 是工具目录：每个工具声明 `actions` 与 `permission`（`action` → `AuthorizationAction`），测试要求两者键集合一致。`handler.ts` 每次 `tools/call` / `resources/read` 先 `verifyPersonalToken` → `resolvePrincipal` → `decide`，再分发到域函数；越权与参数错都以 `isError: true` 返回。`serve.ts` 是行分隔 JSON 循环，坏行回 `-32700` 后继续。

资源 URI：`matter://issue/{id}` 返回 `getIssue` 结果，`matter://doc/{id}` 返回 `getDocument`，`matter://timeline/{kind}/{id}` 返回该实体的时间线。

`matter_watch/poll` 调 `createEventStream(db).poll({ since, limit })`，返回 `{ events, next, reset }`；`since` 默认 0、`limit` 默认 50，权限 `resource.view`。

## Model Experience

#### What the model sees

工具名、描述与 JSON Schema 来自 `tools.ts`；错误文本含角色与动作（`forbidden: role viewer may not call matter_issue/create`）。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 只有 stdio 传输，Streamable HTTP 未做。
- 令牌来自 `resolveToken()`（进程环境），没有 HTTP header 入口。
- `matter_session` / `matter_todo` 等资源未实现。
- 没有 MCP prompts / sampling。
- 资源读取走同一套角色矩阵，但没有列表过滤（单条读取按 id）。
