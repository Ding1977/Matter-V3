# @matter/mcp

## Summary

Matter 的 MCP 工具与传输适配：stdio / HTTP JSON-RPC、Worker RPC、频道读模型与认证路由，工具按角色与令牌 scope 判定。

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

工具调用形如 `{ name: "matter_issue", arguments: { action: "list" } }`；写操作需要 owner / admin / member 角色，并由 PAT scope 收窄。`matter_issue` 支持 `list / get / create / update / updateContent / status`；`list` 可按 `projectId`、`milestoneId`、`status`、`assigneeId`、`query` 或 `ids` 批量过滤；create 接受 `title / md / issueType / priority / areas / labels / projectId / kind / milestone / startDate / dueDate / assignees / status / requestId`，update 接受元数据字段和 null 清除，正文更新单独走 `updateContent`。`matter_timeline` 的 `list` 读取实体时间线；`append` 复用 Matter 的 `appendBotTimeline`，写入 `bots/step|report|state|ask|answer|wait`，以调用者成员作为 actor，并用 `requestId` 与 `sourceId` 双幂等返回 `duplicate`。

Orca 桥接 Bot 的反向创建直接复用既有工具：`matter_issue/create` 以稳定 `requestId` 幂等建工单并带 `assignees`，`matter_comment/create` 写来源键评论，`matter_channel/request` + `linkIssue` 建请求并写 `linkedIssueId`，`matter_watch/poll` 回拉状态与失败事件；不新增 Orca 专用字段或工具，跨系统引用以原生键字面量落正文/评论，流程见 [Orca 互通](../../../docs/subsystems/orca-interop.md) 与 [反向创建指南](../../../docs/cookbook/orca-matter-reverse-sync.md)。

MCP 命令行入口（OpenCode 等本地 stdio MCP 客户端）：

```sh
MATTER_DB=/path/to/matter.sqlite MATTER_WORKSPACE_ID=WS-1 MATTER_TOKEN=<pat> \
  node --import tsx packages/agent/mcp/src/cli.ts
```

DSH 会话内原生工具入口在 `@matter/tool-issue/host`（Cordis host 插件，注入 `matterDb` 和 `tools`），与 MCP 共用 `@matter/tool-issue` 的 `contract.ts` 与 `runIssueAction`；actor 取执行上下文的 `exec.agent.id`（记为 `dsh:<sessionId>`），workspace 与 role 取插件配置（role 默认 `owner`），每个动作先经共享权限表与 `decide`。

## Understand the implementation

`tools.ts` 是工具目录：每个工具声明 `actions` 与 `permission`（`action` → `AuthorizationAction`），测试要求两者键集合一致；`matter_issue` 的 schema 与权限从 `@matter/tool-issue` 投影。`handler.ts` 每次 `tools/call` / `resources/read` 先 `verifyPersonalToken` → `resolvePrincipal` → `decideRequest({ role, scopes, action })`，再分发到 `runIssueAction` 或域函数；越权与参数错都以 `isError: true` 返回；`resources/read` 先要求 `resource.view`。`serve.ts` 是行分隔 JSON 循环，坏行回 `-32700` 后继续。

资源 URI：`matter://issue/{id}` 返回 `getIssue` 结果，`matter://doc/{id}` 返回 `getDocument`，`matter://timeline/{kind}/{id}` 返回该实体的时间线。

`matter_channel` 投影频道、消息、游标、可选 Handoff、暂停/恢复、命名多窗口请求配额策略、owner dispatcher leader 健康（`dispatcherHealth`，`channel.manage` + 频道 owner，归档频道 owner仍可读）与 Webhook 订阅/死信重放动作；权限动作是 `channel.read / channel.post / channel.manage`，由领域继续校验 participant、owner、暂停状态、请求数/深度/用量预算、Webhook secret 与租约，模型调用不能伪造发送者或 sender。request 的 `replyToMessageId` 关联因果链；usage 账本只能由 Worker RPC 的结算上报；Webhook 签名 secret 只在注册结果返回一次。

`matter_watch/poll` 调 `createEventStream(db).poll({ since, limit })`，返回 `{ events, next, reset }`；`since` 默认 0 且按非负整数取整，`limit` 默认 50 并钳制在 1–200，权限 `resource.view`。同一 `since` 重试是幂等只读；游标过期返回 `reset: true` 且 `next: 0`，调用方全量重读后从 0 恢复。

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
- `matter_channel` 只含模型安全动作；`/api/v1/agent-worker` 是独立 `channel.work` scope 的受限租约与 presence RPC（含 `registerWorker` / `heartbeatWorker` 及 complete/fail 的 `sessionId/provider/workerId` 转发），只接受 Bearer PAT，拒绝浏览器 cookie 会话；匿名 `POST /api/v1/agent-register` 只做一次性注册码兑换。`GET /channels` 仍是自包含参考面板；当前 DSH 原生 React/SSE 面板由 `@matter/ui-agent-channel` 提供，支持同主机 auth-host 账号 cookie 会话（写操作要 CSRF）、配置 OIDC 后的同主机 SSO 导航按钮及手工内存 PAT 回退；`matterChannels` Remote gateway controller 同时挂在同一 `matter-server` 的 `/api/matterChannels/*`（原生面板尚不消费）；生产外部 IdP 凭据与两机验收仍需部署方配置。
- CLI 令牌来自环境变量 `MATTER_TOKEN`；HTTP 入口从每次请求的 Bearer 头读取并现验。
- `matter_session` / `matter_todo` 等资源未实现；`session_link` 仅由 Agent Channel Worker 在 complete/fail 上报 `sessionId` 时写入，经 `matterIssues/getSessions` 供工单详情读取。
- `@matter/mcp` 只负责 MCP 传输/handler/stdio CLI；原生工具注册在 `@matter/tool-issue/host`。
- 没有 MCP prompts / sampling。
- 读面按团队与私有文档授权过滤（`matter_doc` / `matter_project` / `matter_issue` / `matter_watch`）；搜索与跨实体列出暂无独立工具。
- `matter_watch` 只回拉 outbox 摘要事件（工单状态、频道/Handoff 等）；评论正文用 `matter_comment/list`、频道消息正文用 `matter_channel/read` 读取。
