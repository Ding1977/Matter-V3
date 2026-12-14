# Agent Note: 实时协作（P5）

Status: proposed

## Problem

多成员同时工作时，页面需要知道别人改了什么、谁在看、谁被 @、哪些单需要处理。P3 只保证写事务与 outbox 落盘；P5 要把 outbox 变成可订阅、可续传、按权限过滤的事件流，并建立评论、关注、通知、presence 与 Matter 活动时间线。

这里的 timeline 是 Matter 的活动时间线，不是 DSH 的 `dsh-timeline`。后者是 Agent 的任务树与进度报告，归 P6。

## Decision

### D1 · outbox

业务写在同一个事务里写 `outbox`，字段：`seq`、`type`、`entity_kind`、`entity_id`、`rev`、`actor_id`、`at`、`payload_json`。提交后由分发器读取；分发失败可重放，因为 outbox 已落盘。

分发器按 `seq` 单调推进；每个订阅者保存自己的游标。事件不因订阅者断线而删除；保留期与 `activity` 一致。

### D2 · 事件形状

```text
type MatterEvent = {
  seq: number
  type: "issue/changed" | "issue/created" | "document/changed" |
        "comment/created" | "notification/created" | "presence/changed" |
        "session/started" | "session/ended" | "session/todo" | "timeline/created"
  entity: { kind: "issue" | "document" | "project" | "comment" | "session"; id: string }
  rev?: number
  actorId?: string
  at: number
  patch?: Record<string, unknown>
}
```

`patch` 只带客户端需要的字段与失效键；不传完整记录、不传 transcript、不传工具参数。

`patch` 的形状固定为三种键，实现者不自创：

| 键 | 形状 | 用途 |
|---|---|---|
| `fields` | `Record<string, { from: unknown; to: unknown }>` | 字段级变更；带 `from` / `to` 才能让客户端区分「加入」与「移出」而不回查 |
| `ids` | `string[]` | 一次事务内批量变更的实体列表 |
| `invalidate` | `string[]` | 只需让缓存失效的键，不含值 |

`type` 与 `entity.kind` 是面向客户端的封闭联合，新增实体种类（如后置的 `cycle` / `module`）时必须同步扩展三处：`MatterEvent.type`、`entity.kind`、`timeline_entry.subject_kind`。客户端对未知 `type` / `kind` 必须忽略而非报错，否则服务端先发版会让旧客户端白屏。

批量操作合并为一条事件：一次事务只写一条 outbox，`entity` 取被改动的主实体，批量成员放 `patch.ids`。分发器按订阅者展开为多条帧，但 outbox 与 `activity` 各只有一行。禁止逐实体发事件（例如迭代结转 50 单不得产生 50 条 outbox / 通知 / 时间线条目）。

派生态不产生事件。迭代进度、计数、聚合视图由 outbox 异步更新，它们是被投影出来的结果；若再为它们发事件会成环。

### D3 · 传输

| 客户端 | 通道 |
|---|---|
| 本仓 Cordis client | DSH Remote stream（`@Remote({ mode: "stream" })`，走 `/api/remote.mux`） |
| 外部 HTTP 客户端 | `/api/v1/events` SSE |
| 外部 Agent / CLI | MCP 的 `matter_watch` 增量拉取 |

客户端订阅带 `since`；服务端从 outbox / activity 续传；游标过期返回 `reset`，客户端全量刷新。传输层不承担业务语义，只负责帧与重连。

### D4 · 权限过滤

每个事件在发送前按订阅者的资源权限过滤：`ctx.remoteAccess.allows({ kind, id })`。禁止「先广播到工作区，再让前端隐藏」。

撤权时调用 `invalidate(principal)`；长连接在下一次事件上重新检查。资源被删除或转为私有，订阅者下一次事件即不可见。

### D5 · 评论、关注、通知

| 能力 | 设计 |
|---|---|
| 评论 | `comment` 表；锚定 `(entity_kind, entity_id, block_id?)`；支持一层回复 |
| 提及 | 正文中的成员引用解析为 `member_id`；被提及者自动关注 |
| 关注 | `watch` 表；创建、被指派、评论、@ 时自动关注；可取消 |
| 通知 | 事务内写 `notification`；实时推送 + 未读计数；已读按成员 |
| 会话提醒 | `session/needs-approval`、`session/failed`、交接完成进通知 |
| 偏好 | 第一版只有站内开 / 关；邮件 / Webhook 后置 |

活动流回答「这条记录发生过什么」；通知回答「我需要处理什么」。两者不合并。

### D6 · Matter 时间线

`timeline_entry` 是投影，不是第二真相：

| 列 | 说明 |
|---|---|
| `seq` | 工作区级递增游标 |
| `subject_kind / subject_id` | `issue` / `document` / `project` |
| `kind` | `issue/*`、`document/*`、`comment/created`、`note/created`、`link/created`、`session/*` |
| `actor_id` | 人或 Agent 成员 |
| `session_id` | 会话来源；域事件为空 |
| `at` | 发生时刻 |
| `payload_json` | 最小摘要：from/to、标题、链接、未完成数 |
| `visibility` | `workspace / project / private`，默认继承 subject |
| `source_kind / source_id` | `activity` / `session` / `external` 与来源 id |

从 `activity` + 会话摘要 + 链接关系重建；坏了可重建。不写 transcript、工具参数、模型思考。`timeline.list(subject, since)` 返回可见条目；`timeline.follow` 走实时流。

### D7 · presence 与块级软锁

presence 是短暂状态，不落库：谁在线、谁在看哪个实体、谁正在编辑哪个 `blockId`（块级软锁）、最后心跳。同块第二人看到锁提示，连接断开或锁超时即自动释放；不写入 activity，不进入通知（与 [`2026-12-13-block-inline-collaboration.md`](2026-12-13-block-inline-collaboration.md) 的 D5 对齐）。

### D8 · 门禁

| 门禁 | 判红 |
|---|---|
| 事件过滤 | 事件发送前未按订阅者资源检查 |
| 越权 | 撤权后仍收到实体事件 |
| 续传 | 断线重连丢事件，或游标过期不返回 `reset` |
| 事件内容 | payload 含完整记录、transcript 或工具参数 |
| 时间线 | 条目缺 `source_kind / source_id`，或不可重建 |
| 评论 / 通知 | 同一评论产生重复通知；已读状态串成员 |
| presence | presence 写入 activity 或被持久化 |

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| 前端轮询 | 多人协作下延迟高、请求量大；事件流一次连接可复用。 |
| 广播到工作区，前端过滤 | 会泄漏未授权数据；权限必须在服务端执行。 |
| 把 transcript 推进时间线 | 时间线会变成第二份会话日志；体积与权限都失控。 |
| 评论与通知共用一张表 | 「发生过什么」与「需要处理什么」语义不同，查询与已读逻辑会纠缠。 |
| 用 `dsh-timeline` 当 Matter 时间线 | 它是 Agent 任务树，不是 issue / document 的活动流；P6 单独接。 |
| presence 落库 | 心跳高频、无长期价值；落库会制造无用的写放大。 |

## Consequences

正向：

- outbox 与写事务同源，事件不会丢；断线可续传。
- 权限过滤在服务端，实时面不成为泄漏通道。
- 评论、关注、通知、时间线各有清晰语义，不互相污染。
- Matter 时间线与 DSH 任务树分离，两个系统不争「时间线」这个名字。

代价与风险：

- 每个事件都要做权限判定；资源种类与策略必须稳定，否则过滤会漏。
- 单节点分发器是热点；未来多实例要换 Redis / NATS，接口不变。
- 通知去重、已读状态、@ 解析都需要边界测试。
- 时间线重建要能处理外部来源与会话摘要，重建逻辑不能只覆盖域事件。

验证要求：

- 两个成员、一个撤权场景：撤权后下一次事件不可见。
- 断网重连：从 `since` 续传不丢；游标过期收到 `reset`。
- 评论 → 通知 → 已读全链路；同一评论不重复通知。
- 时间线重建后与重建前逐条一致（除 `seq` 重新分配）。
