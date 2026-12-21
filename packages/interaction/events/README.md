# @matter/events

## Summary

事件流的读侧：把 outbox 行转成线上形状并校验 `payload`、按订阅者游标读出批次（保留期丢事件时报 `reset`），以及把 `activity` 投影成可重建的时间线。零状态：游标由调用方持有。

## Use this package

```ts
import { createEventStream, rebuildTimeline, listTimeline } from "@matter/events"

const stream = createEventStream(db)
const batch = stream.poll({ since: 42 })
if (batch.reset) reloadEverything()
else apply(batch.events) // 下次传 batch.next

rebuildTimeline(db, "WS-1")
const history = listTimeline(db, { subjectKind: "issue", subjectId: "ISS-1" })
```

## Understand the implementation

`eventOf` 是唯一的出站口（`type` 保持字符串，旧客户端遇到未知类型应忽略而不是报错）：`payload` 里出现 `md` / `blocks` / `blocksJson` / `transcript` / 工具参数 / 凭据字段就抛 `event/payload-forbidden-key`，单条上限 16 KiB。它把普通字段映射包成 `patch.fields`，把同事务批量并入 `patch.ids`。

`poll({ since, visible })` 的 `visible` 谓词逐事件过滤；`next` 越过所有读到的行，包括被隐藏的那些——否则每次轮询都会重读同一批隐藏事件，永远到不了更新的内容。

`poll` 先读 outbox 的保留下界：`since` 落在下界之下说明有事件已被裁剪，返回 `{ reset: true }` 而不是空批次——空批次会被读成「什么都没发生」。

`timeline_entry` 以 `(source_kind, source_id)` 唯一，`rebuildTimeline` 先清空工作区再回放 `activity`，因此重建幂等、可修复脏投影。投影只带事件骨架，富摘要来自写入路径。

## Model Experience

#### What the model sees

无。本包不产生提示词内容。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 过滤谓词由调用方提供；本包不读 principal，角色与频道参与者过滤由 `@matter/realtime-controller` 和 MCP `matter_watch` 组装。
- 评论、关注、通知与 presence 由 `@matter/comment` 与 `@matter/presence` 拥有，不在本包。
- 时间线条目的 `payload` 暂时为空，摘要随写入路径补。
- 分发器按 seq 推进、不做推送；Remote stream、SSE 与 MCP `matter_watch` 消费本包的 `poll`。
