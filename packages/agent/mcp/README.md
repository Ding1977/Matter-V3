# @matter/mcp

## Summary

Matter 的 MCP 传输/协议适配：七个 MCP 工具（issue / project / doc / comment / timeline / channel / watch）的 stdio JSON-RPC 服务、OpenCode 可用的 CLI 入口；`matter_issue` 的共享契约与操作由 `@matter/tool-issue` 拥有，`matter_channel` 调 `@matter/agent-channel` 领域。`@matter/mcp/http` 提供每请求 PAT 鉴权的 `/mcp` JSON 模式与仅限 `channel.work` scope 的 `/api/v1/agent-worker` 受限租约 RPC，并复用 `@matter/auth-host` `/matter/auth/*` 同源 Matter 登录会话：`matter_session` HttpOnly cookie 可认证读模型/SSE 与带 `x-matter-csrf` 的 `/mcp` 写操作，Worker RPC 仍拒 cookie 会话。可配置 `allowedOrigins` 做 CORS 预检/响应头（精确 origin 支持 credentials，`*` 不支持）；可选 `oidc` 配置启用同源 `/matter/auth/oidc/*` authorization-code+PKCE SSO 路由（未配置不注册，未知外部身份拒绝，不向 Worker RPC 发 cookie session）；`GET /api/v1/agent-channels...` 提供频道读模型（列表、参与者、`pausedAt`/Handoff 状态与根/深度、`usage` 显式账本、不含 secret 的 `webhooks` 与 `webhookDeliveries` 投递状态列表、游标、消息分页），认证 `GET /api/v1/agent-channels/events` 接受 Bearer PAT（非空 scopes 需 `channel.read`）或已验证的 Matter session cookie，并按 participant 过滤推送频道事件流；`GET /channels` 是旧的自包含参考浏览器面板。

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

DSH 会话内原生工具入口在 `@matter/tool-issue/host`（Cordis host 插件，注入 `matterDb` 和 `tools`），与 MCP 共用 `@matter/tool-issue` 的 `contract.ts` 与 `runIssueAction`；actor 取执行上下文的 `exec.agent.id`（记为 `dsh:<sessionId>`），workspace 与 role 取插件配置（role 默认 `owner`），每个动作先经共享权限表与 `decide`。

## Understand the implementation

`tools.ts` 是工具目录：每个工具声明 `actions` 与 `permission`（`action` → `AuthorizationAction`），测试要求两者键集合一致；`matter_issue` 的 schema 与权限从 `@matter/tool-issue` 投影。`handler.ts` 每次 `tools/call` / `resources/read` 先 `verifyPersonalToken` → `resolvePrincipal` → `decide`，再分发到 `runIssueAction` 或域函数；越权与参数错都以 `isError: true` 返回。`serve.ts` 是行分隔 JSON 循环，坏行回 `-32700` 后继续。

资源 URI：`matter://issue/{id}` 返回 `getIssue` 结果，`matter://doc/{id}` 返回 `getDocument`，`matter://timeline/{kind}/{id}` 返回该实体的时间线。

`matter_channel` 投影频道、消息、游标、可选 Handoff、暂停/恢复、命名多窗口请求配额策略、owner dispatcher leader 健康（`dispatcherHealth`，`channel.manage` + 频道 owner，归档频道 owner仍可读）与 Webhook 订阅/死信重放动作；权限动作是 `channel.read / channel.post / channel.manage`，由领域继续校验 participant、owner、暂停状态、请求数/深度/用量预算、Webhook secret 与租约，模型调用不能伪造发送者或 sender。request 的 `replyToMessageId` 关联因果链；usage 账本只能由 Worker RPC 的结算上报；Webhook 签名 secret 只在注册结果返回一次。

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

- HTTP `/mcp` 是 Streamable HTTP 的 JSON 响应模式（单 POST 单 JSON-RPC），尚无 SSE 推送/GET 流/会话恢复；`createMatterHttpServer` 为明文未绑定 server，`createMatterHttpsServer({key,cert})` 可由部署方传入 PEM 直接终止 TLS，证书签发/轮换/保密和绑定由部署层负责。
- `matter_channel` 只含模型安全动作；`/api/v1/agent-worker` 是独立 `channel.work` scope 的受限租约 RPC，只接受 Bearer PAT，拒绝浏览器 cookie 会话。`GET /channels` 仍是自包含参考面板；当前 DSH 原生 React/SSE 面板由 `@matter/ui-agent-channel` 提供，支持同主机 auth-host 账号 cookie 会话（写操作要 CSRF）、配置 OIDC 后的同主机 SSO 导航按钮及手工内存 PAT 回退；已另行交付隔离验收的 Matter Remote gateway controller（原生面板尚不消费）或生产外部 IdP 配置。
- CLI 令牌来自环境变量 `MATTER_TOKEN`，没有 HTTP header 入口；每次请求仍要有效 PAT。
- `matter_session` / `matter_todo` 等资源未实现；来源会话尚未落 `session_link`。
- `@matter/mcp` 只负责 MCP 传输/handler/stdio CLI；原生工具注册在 `@matter/tool-issue/host`。
- 没有 MCP prompts / sampling。
- 资源读取走同一套角色矩阵，但没有列表过滤（单条读取按 id）。
