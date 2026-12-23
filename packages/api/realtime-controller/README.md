# @matter/realtime-controller

## Summary

事件流的 Remote 接口与 SSE 路由：Typert stream 方法 `matterEvents/follow` 与 `GET /api/v1/events`（`text/event-stream`），都按调用者的 `since` 游标持续产出事件帧，游标落在保留期之下时先发一条 `reset` 帧。

## Use this package

```ts
import { RealtimeRemoteService, RealtimeService } from "@matter/realtime-controller"

const remote = new RealtimeRemoteService(ctx, new RealtimeService(db), resolveCaller)
for await (const frame of remote.follow({ since: 42 }, signal)) {
  if (frame.reset) reloadEverything()
  else apply(frame)
}
```

## Understand the implementation

`RealtimeService.follow` 是循环而不是注册表：每轮用 `@matter/events` 的 `poll({ since })` 读 outbox，产出新事件后睡到下一轮；断开就是停止轮询，没有需要清理的订阅表。

`RealtimeRemoteService.follow` 用 `@Remote({ mode: "stream" })` 暴露，并在**每次**事件判定时重新读 `ctx.invocation` 的 principal——撤权或改角色在下一条事件生效，不必等客户端重连。输出侧对每帧重新校验 `resource.view` 与频道可见性：本地 `RealtimeService.canSeeChannelEvent` 按当前 participant 过滤 `channel/`、`handoff/` 事件及 channel/handoff/message 实体；backend 没有 `canSeeChannelEvent` 时这些帧 fail-closed，非频道事件仍按 `resource.view` 投递。`fields` 以 JSON 文本（`fieldsJson`）过线，因为 Typert 描述符拒绝 `unknown`。

`sse.ts` 的 `createSseHandler` / `registerSseRoute` 提供 `GET /api/v1/events?since=N`：接受 `Authorization: Bearer <PAT>` 或 `matter_session` Cookie，未认证 401；已认证但角色或 token scopes 不允许 `resource.view` 返回 403 `forbidden`；每条事件前重读角色与 scope 并 `decideRequest({ role, scopes, action: "resource.view" })`，频道/Handoff 事件按当前参与者过滤，并按团队与私有文档授权过滤（`eventVisible`，撤销授权后下一条事件即不可见）。每帧 `id: <seq>` / `event: <type>` / `data: <frame JSON>`，每 15s 一条 `: ping` 注释；连接关闭即 abort 轮询。`host.ts` 在有 `webServer` 时用 `auth: "anonymous"` 注册该 exact 路由。

## Remote backend

`apply(ctx, config)` defaults to local mode (resolves `matterDb`, mounts `RealtimeService` and registers the SSE route). With `config.remote = { url, tokenEnv? }` it opens no database: `matterEvents/follow` consumes the standalone service's SSE stream through `RealtimeRemoteBackend`, and the host SSE route is a transparent proxy (`createRemoteSseProxy`) forwarding caller Authorization/Cookie headers upstream. The remote adapter provides no `canSeeChannelEvent`, so `matterEvents/follow` fails closed for channel/Handoff frames after the upstream stream returns them.

## Model Experience

#### What the model sees

无。本包不产生提示词内容。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 传输是轮询式的（默认 500ms，SSE 每 15s 一条 `: ping` 心跳），没有服务端推送 hub；SSE 只读不接写入。
- MCP 的 `matter_watch` 在 `@matter/mcp`，只有同步 `poll`。
- 没有服务端推送：轮询间隔默认 500ms，新事件最多延迟一个周期。
- 可见性过滤覆盖 `resource.view` 与频道参与者；没有项目/文档等其他资源实例级过滤。
- 没有事件补偿：`reset` 后的重放从 outbox 当前保留下界开始，客户端需自行重取快照。
