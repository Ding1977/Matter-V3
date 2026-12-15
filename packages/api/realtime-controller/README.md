# @matter/realtime-controller

## Summary

事件流的 Remote 接口：一个 Typert stream 方法 `matterEvents/follow`，按调用者的 `since` 游标持续产出事件帧，游标落在保留期之下时先发一条 `reset` 帧。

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

`RealtimeRemoteService.follow` 用 `@Remote({ mode: "stream" })` 暴露，并在**每次**事件判定时重新读 `ctx.invocation` 的 principal——撤权或改角色在下一条事件生效，不必等客户端重连。`fields` 以 JSON 文本（`fieldsJson`）过线，因为 Typert 描述符拒绝 `unknown`。

## Model Experience

#### What the model sees

无。本包不产生提示词内容。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 只有 Cordis Remote stream 一种传输；SSE 与 MCP watch 未做。
- 没有服务端推送：轮询间隔默认 500ms，新事件最多延迟一个周期。
- 可见性过滤只有「角色能否 view」这一层总开关，没有按资源实例过滤。
- 没有事件补偿：`reset` 后的重放从 outbox 当前保留下界开始，客户端需自行重取快照。
