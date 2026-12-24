# 实时协作

## 职责

把「发生了什么」变成可订阅的事件流，并把活动记录投影成时间线。这一页只写当前契约；评论、关注、通知与传输层在后续切片。

## 类型定义

事件类型与实体种类目前是字符串：客户端对未知 `type` / `kind` 必须忽略，服务端先发版不能让旧客户端白屏，所以出站口不做白名单。等传输层落地时它们进 `@matter/vocab` 的封闭联合，客户端据此收窄。

`@matter/realtime-controller` 把事件流暴露成三条通道，共用 `RealtimeService.follow` 的同一个游标循环（「读 outbox → 产出 → 睡 → 再读」，没有订阅表，断开即停止轮询）：

- Remote stream：`matterEvents/follow(request: { since }, signal): AsyncIterable<EventFrameDto>`；每次事件判定都重读 `ctx.invocation` 的 principal（角色与 token scopes），撤权、改角色或 scope 收窄在下一条事件生效。本地宿主通过 `@matter/realtime-controller/visibility` 的 `eventVisible` 叠加团队与私有文档过滤；远程模式由独立服务 SSE 过滤。
- `@matter/ui-matter` 的 remote source 挂载 `matterEvents/follow`，把帧交给缓存 `dispatch`；断线后从缓存 cursor 重连，`reset` 时 `dispatchReset`，卸载时 abort signal。
- SSE：`GET /api/v1/events?since=N`（`SSE_PATH`），`text/event-stream`，每帧 `id: <seq>` / `event: <type>` / `data: <EventFrameDto JSON>`。`sse.ts` 导出 `createSseHandler` / `registerSseRoute` / `sseFrame`；鉴权接受 `Authorization: Bearer <PAT>` 或 `matter_session` Cookie（`@matter/auth-host` 写入的那一个），未认证 401 且不回 `reset`，已认证但角色或 token scopes 不允许 `resource.view` 返回 403 `forbidden`；每条事件前重新解析角色与 scope，撤权后不再投递，并按团队与私有文档授权过滤（`eventVisible`，撤销授权后下一条事件即不可见）。`host.ts` 在 `webServer` 存在时以 `auth: "anonymous"` 注册该 exact 路由，无 webserver 时只发布 Remote stream。独立数据服务复用同一 `createSseHandler`；DSH 远程模式下 `host.ts` 用 `createRemoteSseProxy` 原样转发调用方 Authorization/Cookie，`matterEvents/follow` 由 `RealtimeRemoteBackend` 读取上游 SSE 帧。
- MCP：`@matter/mcp` 的 `matter_watch` 工具（`poll`）按 `since` 拉取 `{ events, next, reset }` 批次，并使用与 SSE / Remote 相同的团队与私有文档可见性过滤。

SSE 与 Remote 的帧形状相同：`seq` / `type` / `entityKind` / `entityId` / `rev?` / `actorId?` / `at` / `fieldsJson?` / `ids?` / `invalidate?`，reset 帧是 `seq: 0`、`type: "reset"`、`reset: true`。

`@matter/presence` 提供内存态：`enter` / `leave` / `heartbeat` / `viewers` / `blockLock` / `sweep`，以及 `PRESENCE_TTL_MS`（60 秒）。它不依赖存储包，`verify-matter-presence-memory` 会在 presence 源码 import 存储或提到 `activity` 时判红。

`@matter/comment` 提供评论、关注与通知：`createComment`（一层回复、mention 提取、自动关注、事务内写通知、评论活动与 outbox）、`listComments`、`deleteComment`（仅作者）、`watch` / `unwatch` / `listWatches`、`listNotifications` / `markRead` / `unreadCount`。迁移 v7 建三张表：`comment` / `watch` / `notification`。

`@matter/events` 提供三个面：

| 导出 | 契约 |
|---|---|
| `eventOf(row)` | 把 outbox 行转成 `MatterEvent`，并校验 `payload` |
| `createEventStream(db).poll({ since, limit })` | 返回 `{ events, next, reset }` |
| `rebuildTimeline(db, workspaceId)` / `listTimeline(db, subject)` | 投影与读取 |

`MatterEvent` 的 `patch` 只允许三个键：`fields`（`from` / `to` 成对）、`ids`（同事务批量）、`invalidate`（只需失效的缓存键）。处理方给的是普通字段映射时，`eventOf` 会把它包成 `fields`，不会丢。

## 语义

**游标是订阅者自己的。** 流不持有状态，位置就是调用方传的 `since`；两个订阅者各推进各的，互不影响。

**保留期丢事件要报 `reset`，不能沉默。** outbox 裁剪后，游标落到保留下界之下的订阅者拿到 `{ reset: true, next: 0, events: [] }`，客户端据此全量刷新后从 0（保留下界）恢复，不要继续携带旧游标；返回空数组会被误读成「什么都没发生」。

**payload 是摘要，不是记录。** `eventOf` 在出站口拒绝 `md` / `blocks` / `blocksJson` / `transcript` / 工具参数 / 凭据字段，任何深度都查；单条上限 16 KiB。域代码常见的错误是「顺手把整条记录塞进 payload」，这里让它在写事件时就失败。

**过滤掉的事件仍然推进游标。** `poll({ since, visible })` 逐事件过滤，`next` 越过所有读到的行——包括被隐藏的。让 `next` 停在隐藏事件之前会让每次轮询重读同一批行、永远到不了更新的内容。订阅者因此「已消费但不可见」，这正确：可见性不是投递进度。

**时间线是投影，可重建。** `timeline_entry` 以 `(source_kind, source_id)` 唯一，重建先清空该工作区再回放 `activity`，连跑两次结果一致；条目缺 `source_kind` / `source_id` 无法成立。投影只带事件骨架（谁、何时、对什么、什么动作），富摘要（`from` / `to`、标题、计数）要等写入路径补，重建无法凭空造出。

**批量只发一条事件。** 一次事务写一行 outbox，被改动的实体放 `patch.ids`，分发器按订阅者展开成多帧。逐实体发事件会把一次结转放大成几十条通知。

**评论一次性写四样。** `createComment` 在一个事务里写 `comment`、给作者与被提及者加 `watch`、给关注者与父评论作者写 `notification`，并追加以 `comment/created:<commentId>` 为 uid 的 `activity`（payload `{commentId, md}`，供时间线评论卡显示正文）与同事务 `outbox` 事件（type `comment/created`，payload 只放 `{commentId}`）。outbox payload 不能带 `md`：`eventOf` 在出站口按任意深度拒绝 `md` / `blocks` / `blocksJson` 等键；正文只留在活动行里。分成多次调用会出现「有评论没通知/没活动」或「通知两次」的窗口；通知以 `(member_id, kind, source_id)` 唯一去重，重试写不出第二行。作者不会收到自己的通知；同时被提及又在关注的人只收一条 `comment.mention`；删除评论暂不写活动或 outbox。

**回复只有一层。** 回复的父必须是同一实体的根评论；回复的回复被拒（`replies are one level deep`），不静默改挂。跨实体的父评论同样被拒。

**已读按成员隔离。** `markRead` 的 SQL 带 `member_id` 条件，一个人的已读状态改不到另一个人的行。

## 已知限制

- 过滤谓词由调用方提供：`@matter/events` 不读 principal，也不认识角色；传输层共用 `@matter/authorize` 的判定与 `@matter/team` / `hasResourceGrant` 的可见性谓词。
- 为什么不用 `remoteAccess.allows()`：它判定的是「当前 endpoint action 在该资源上是否允许」，Matter 的策略只给 `global` 一条 binding，于是 `allows({kind:"global"})` 对四个角色恒真、`allows({kind:"issue", id})` 恒假。它是开关而不是过滤器。
- 传输层是轮询式的（默认 500ms，SSE 每 15s 一条 `: ping` 心跳），没有服务端推送 hub。
- SSE 只读；没有 SSE 客户端断线重连封装。
- MCP `matter_watch` 只有 `poll`（同步 JSON-RPC）；没有 MCP 流式 `follow`。
- 通知只写不推：没有实时推送、没有未读的 UI 订阅；偏好（站内开关）未做。
- presence 没有传输层：heartbeat 与超时是纯内存逻辑，没有 WebSocket / stream 驱动。
- 移除指派不会取消关注：取消订阅由成员自己决定。
- 时间线条目的 `payload` 目前为空，摘要随 P5b 的写入路径补。
