# @matter/presence

## Summary

内存态的存在感：谁在看哪条记录、谁正在编辑哪个块、超时自动失效。不 import 存储包，重启即清空——它是提示而不是事实。

## Use this package

```ts
import { createPresenceStore } from "@matter/presence"

const presence = createPresenceStore()
presence.enter({ workspaceId: "WS-1", memberId: "USR-1", entityKind: "document", entityId: "DOC-1", blockId: "b1", at: now })
presence.viewers({ entityKind: "document", entityId: "DOC-1", now })
presence.blockLock({ entityKind: "document", entityId: "DOC-1", blockId: "b1", now, exceptMemberId: "USR-2" })
presence.heartbeat({ workspaceId: "WS-1", memberId: "USR-1", at: now })
presence.sweep(now)
```

## Understand the implementation

一个成员同一时刻只在一个位置：`workspace + member` 是整张 map 的键，`enter` 覆盖而不是堆叠。

过期由读者负责：每次读取都传 `now`，超过 `PRESENCE_TTL_MS`（60 秒）的条目直接忽略——关掉的标签页不会发 `leave`。`sweep` 只回收内存，不参与正确性。

`blockLock` 带 `exceptMemberId`：编辑者问「有没有别人在改这块」时把自己排除，第二人则拿到第一个编辑者。

## Model Experience

#### What the model sees

无。本包不产生提示词内容。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 没有传输层：heartbeat 与过期是纯函数，没有定时器或连接驱动。
- 没有 UI 消费方；块级软锁的提示样式未定。
- 一个成员只有一个位置；同一人开多个标签页看不同实体时只保留最后一次 `enter`。
- 没有权限过滤：谁都能读到在线列表（等 P4c 的 principal）。
