# dsh_bots v2 → v3 持久化变更（2026-12-27）

## 元信息

1. 日期与来源版本：2026-12-27，`@matter/dsh-bots` R2 基线（`dsh_bots` 域 `version: 2`，`compatibleVersions: [1]`）→ R3。
2. 涉及的持久化根：`$DSH_HOME/storages/dsh_bots`（per-record 布局：`<root>/<table>/<key>.json` 与 `<root>/global.json`）。
3. 前置类型与变更后类型：见下节。
4. 迁移与兼容结论：`version: 3` 且声明 `compatibleVersions: [1, 2]`；v1/v2 记录按 loose schema 兼容读取（未声明表目录在磁盘保留、不读取不删除）；无自动迁移脚本（R3 删除的表是停读写冻结导出口径：`scripts/migrate-v1.mjs` 仍只读旧目录并输出冻结导出，不导入、不重放、不删除）。
5. 验证方式：`plugins/dsh-bots/test/domain.test.ts`（v3 表集 18 张、v1/v2 兼容读取、`matter_intents` 与 `worker_runs` 新形态）、`test/usage.test.ts`（`activity_usage` 表已不存在）、`test/migrate-v1.test.ts`（旧 `activity_*` 目录保留、未消费 `matter_intents` 只报告）。

## 变更前类型（v2）

- 表集（22 张）：`bots`、`bot_events`、`counters`、`activity_sidecar`、`activity_events`、`activity_links`、`activity_usage`、`mail_outbox`、`delivery_slots`、`scheduler_jobs`、`worker_runs`、`group_rooms`、`group_messages`、`group_requests`、`group_matter_links`、`automations`、`matter_intents`、`idempotency_keys`、`worktrees`、`bot_links`、`event_cursors`、`bot_shares`。
- `activity_sidecar`：`{activityId, ownerSessionId, treeId?, rootTaskId?, number?, botId, title, description?, priority?, source, status, issueId?, matterRev?, statusConfirmedAt?, matterStale?, matterBindingState?, questionCommentId?, questionCommentAuthorId?, matterSupersededAt?, blocker, snoozeUntil?, budget?, createdAt, updatedAt, rev}`。
- `activity_events`：`{eventId, seq?, activityId?, botId, at, kind, actor, requestId?, baseRev?, rev?, summary, mail, mailAttempts?}`（20+ 种 `activity/*` 与 `worker/*` 事件）。
- `activity_links`：`{linkId, seq?, activityId, kind, value, label?, createdAt, createdBy}`。
- `activity_usage`：`{usageId, activityId?, botId, sessionId?, workerRunId?, turnId?, chainId?, roomId?, at, input, output, reasoning?, cacheRead, cacheWrite, toolCalls, costMicros?, currency?}`。
- `matter_intents`：`{intentId, kind:'promote'|'set-status'|'comment', state, attempts, activityId?, issueId?, requestId?, baseRev?, askEventId?, commentId?, payloadSummary?, resultSummary?, errorCode?, errorSummary?, createdAt, updatedAt}`。
- `worker_runs`：`{workerRunId, activityId, botId, hostId, adapter, state, attempt, maxAttempts, spec, handle?, result?, error?, permissionSnapshot?, leaseOwner?, leaseUntil?, heartbeatAt?, createdAt, startedAt?, finishedAt?, updatedAt, rev, sessionId?, worktree?, worktreeId?, jobId?, requestId?, replayCount?}`。
- `automations`：含可选 `activityId?` 与 `activity_links(kind='automation')` 关联。
- `scheduler_jobs`：含可选 `activityId?`。

## 变更后类型（v3）

- 表集（18 张）：删除 `activity_sidecar`、`activity_events`、`activity_links`、`activity_usage`；`counters` 表声明保留（仅群聊 `room:<roomId>`/`automation-webhook` 仍使用 `cnt_<base64url>` 物理 key；`activity` 计数停写）。
- `matter_intents`：`issueId` 成为唯一任务外键；新增 `sourceId?`（稳定投影源 id）、`nextAttemptAt?`（退避重试时间）；移除 `activityId?`/`askEventId?`；`kind` 见 [`bots.md`](../subsystems/bots.md)（`assign`/`set-status`/`comment`/`timeline-step`/`timeline-report`）；`baseRev?`/`commentId?` 保留。
- `worker_runs`：`activityId` → `issueId?`；`spec` 收敛为 `{issueId?, goal, ...}`；行仍保留 `handle?`/`result?`/`error?`/`permissionSnapshot?`/`sessionId?` 等便于 R4 收薄；新增 `WorkerRunDto` 读取用字段不改变存储行。
- `bot_links`：R2 声明不变，R3 作为 Bot↔`issueId`/`workerRunId`/`sessionId` 归属与投影前校验权威；`task-projection.ts`/`matter.ts`/`worker.ts` 按稳定 `linkId=bl_<sha1(botId\0kind\0value)[0..20]>` 幂等写入。
- `automations`：可选 `activityId?` → `issueId?`；`activity_links(kind='automation')` 不再读写，完成守卫改查 `automations.issueId` 与 `enabled`。
- `scheduler_jobs`：可选 `activityId?` → `issueId?`。
- `mail_outbox`：`digestItem` 去掉 `activityId`/`displayId`，改用 `issueId?`/`workerRunId?`；`sourceEventId?`/`wakeEventId?` 字段保留但 R3 停写。
- `idempotency_keys`：表结构不变；R3 新增 `scope='timeline_payload'` 的行（`requestId=intentId`，`result` 为待重试投影 payload，终态确认/失败后删除；不复用为业务幂等结果）。
- `global`：不变（`revision`、`matterEventsCursor`、`lastCleanupAt`、`lastMigrationAt?`）。

## 迁移与兼容结论（观察到的事实）

- `dsh-storage-json` per-record 打开只读取域声明的表目录；`activity_sidecar`/`activity_events`/`activity_links`/`activity_usage` 目录留在磁盘上，不读取、不删除；`compatibleVersions: [1, 2]` 让 v1/v2 盖章文档以 loose schema 读出（未知字段保留）。
- 旧 `activity_*` 记录的冻结导出口径沿用 `scripts/migrate-v1.mjs`（只读 dry-run，输出 `activity-export.jsonl` 等冻结导出）；旧 `matter_intents` 中 `pending` 只列清单，**不重放**（R3 `retryPendingIntents` 只处理带 `issueId`/`requestId` 的 `assign`/`set-status`/`comment` 与新投影 `timeline-*` 行）。
- `counters` 的 `activity` 计数不再递增；`#n` 编号不再分配。
- 旧 `worker_runs` 行可能仍带 `activityId` 字段：loose schema 保留读出不报错，新代码只读 `issueId`。

## 验证方式

- `test/domain.test.ts`：v3 `EXPECTED_TABLES`（18 张）、无 `activity_*` 表、`compatibleVersions:[1,2]`、`matter_intents` 样例（`sourceId`）与 `worker_runs` 样例（`issueId`）。
- `test/usage.test.ts`：`assert.throws(() => domain.table('activity_usage' as never))`。
- `test/migrate-v1.test.ts`：旧目录保留、冻结导出、`pending` intent 不重放。
- `test/task-projection.test.ts`：投影 intent 幂等/退避/重放载荷持久化与终态清理。
