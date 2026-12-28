# dsh_bots v4 → v5 持久化变更（2026-12-28）

## 元信息

1. 日期与来源版本：2026-12-28，`@matter/dsh-bots` R4 基线（`dsh_bots` 域 `version: 4`，`compatibleVersions: [1, 2, 3]`）→ R5。
2. 涉及的持久化根：`$DSH_HOME/storages/dsh_bots`（per-record 布局：`<root>/<table>/<key>.json` 与 `<root>/global.json`）。
3. 前置类型与变更后类型：见下节。
4. 迁移与兼容结论：`version: 5` 且声明 `compatibleVersions: [1, 2, 3, 4]`；v1–v4 记录按 loose schema 兼容读取（`automations` 旧 `title`/`prompt`/`recentRuns`/`webhookSecretHash` 等字段读出不丢，写路径只落 R5 规则字段）；`group_messages`/`group_requests`/`group_matter_links`/`counters` 停写并冻结，旧目录与旧行保留在磁盘，只在 `scripts/migrate-v1.mjs` 的冻结导出中只读导出，声明删除归 #186；无自动迁移脚本。
5. 验证方式：`plugins/dsh-bots/test/domain.test.ts`（v5 表集、`compatibleVersions: [1, 2, 3, 4]`、改薄后的 `group_rooms`/`automations` 规则与 `mail_outbox.channelId` 样例）、`test/channel-links.test.ts`（映射服务只写 `group_rooms`，冻结表零写入）、`test/automations.test.ts`（`automations` 行无 `recentRuns`/`prompt`/`webhookSecretHash`，`event_cursors` 游标）、`test/migrate-v1.test.ts`（`automations-export.jsonl` 与旧 `webhookSubscriptionId` 清单）。

## 变更前类型（v4）

- 表集（18 张）：`bots`、`bot_events`、`counters`、`mail_outbox`、`delivery_slots`、`scheduler_jobs`、`worker_runs`、`group_rooms`、`group_messages`、`group_requests`、`group_matter_links`、`automations`、`matter_intents`、`idempotency_keys`、`worktrees`、`bot_links`、`event_cursors`、`bot_shares`。
- `group_rooms`（loose）：`{roomId, name, memberBotIds?, channelId?, settings?: {replyMode, maxRequestDepth, chainBudgets?}, createdBy?, createdAt, updatedAt, rev?}`；服务同时读写 `group_messages`、`group_requests`、`group_matter_links`，用 `counters` 维护 `room:<roomId>` 序号。
- `automations`（loose）：`{automationId, botId?, name?, title?, prompt?, enabled, trigger?: {kind:'schedule'|'webhook', timing?, events?}, scheduleId?, targetSessionId?, activityId?, webhookSubscriptionId?, webhookSecretHash?, recentRuns?, rev?, createdAt, updatedAt}`；`recentRuns` 镜像 `ctx.schedule.history` 与手动运行历史，`counters` 维护 `WHK-n`。
- `mail_outbox`（loose）：`{outboxId, botId, activityId?, issueId?, workerRunId?, channelId?, kind?, idempotencyKey?, digestItem?: {activityId?, displayId?, kind, fact, requiredAction, idempotencyKey, completedSteps?, groupContext?}, followUps?, sourceEventId?, state, attempts, nextAttemptAt?, claimedBy?, leaseUntil?, messageId?, sentAt?, lastError?, replayCount?, rev?, createdAt, updatedAt}`。

## 变更后类型（v5）

- 表集（18 张，不变；#186 从 `defineDomain` 删除冻结表声明）：`bots`、`bot_events`、`counters`、`mail_outbox`、`delivery_slots`、`scheduler_jobs`、`worker_runs`、`group_rooms`、`group_messages`、`group_requests`、`group_matter_links`、`automations`、`matter_intents`、`idempotency_keys`、`worktrees`、`bot_links`、`event_cursors`、`bot_shares`。
- `group_rooms`（收薄，保留）：`{roomId, name, channelId?, memberBotIds?, settings{replyMode, maxRequestDepth, chainBudgets?}, createdBy?, createdAt, updatedAt, rev}`。唯一职责是房间 ↔ Agent Channel 频道的映射与 Bots 侧房间策略；消息、请求、审批与用量真相归 Agent Channel（`matterChannels` / `@matter/ui-agent-channel`），Bots 不再复制。
- `group_messages` / `group_requests` / `group_matter_links`（冻结）：R5 停止读写；旧行留在磁盘只在 `scripts/migrate-v1.mjs` 的 `groups-export.jsonl` 只读导出；#186 删除声明。
- `counters`（冻结）：R5 停止写 `room:*` 与 `WHK-n`；旧值只在 `activity-export.jsonl` 只读导出；#186 删除声明。
- `automations`（收薄）：`{automationId, botId?, issueId?, channelId?, name?, enabled, trigger{kind:'schedule'|'webhook', timing?, events?}, scheduleId?, targetSessionId?, webhookSubscriptionId?, rev, createdAt, updatedAt}`。定时任务与投递历史唯一权威是 `ctx.schedule`，`scheduleId` 只是引用；`webhookSubscriptionId` 是 Matter Agent Channel Webhook 订阅（`WHK-n`）的引用。删除 `recentRuns` 镜像与 `webhookSecretHash`（不迁移，冻结导出保留并脱敏）；`prompt`/`title` 不再写入行，读取时按 `ctx.schedule.view(scheduleId)` 透读（webhook 规则可无 prompt）。
- `mail_outbox`（收薄）：`{outboxId, botId, issueId?, workerRunId?, channelId?, kind?, idempotencyKey?, digestItem?: {displayId?, kind, fact, requiredAction, idempotencyKey, completedSteps?}, followUps?, sourceEventId?, state, attempts, nextAttemptAt?, claimedBy?, leaseUntil?, messageId?, sentAt?, lastError?, replayCount?, rev?, createdAt, updatedAt}`。删除 `activityId?` 与 digest 的 `groupContext`（群聊摘录随 `bot_group_*` 删除）；`channelId?` 记录 Agent Channel 事件来源；`group-mention` 只作为旧行只读兼容 kind。
- `delivery_slots` / `worker_runs` / `scheduler_jobs` / `matter_intents` / `idempotency_keys` / `bot_links` / `event_cursors` / `bots` / `bot_events` / `bot_shares` / `worktrees`：不变。`event_cursors` 在 R5 首次有写入方：`automation-channel-<CHN-n>` 记录 Agent Channel 事件薄入口每频道已观察到的 last seq；`worktrees` 仍冻结。
- `global`：不变（`revision`, `matterEventsCursor`, `lastCleanupAt`, `lastMigrationAt?`）。

## 迁移与兼容结论（观察到的事实）

- `dsh-storage-json` per-record 打开只读取域声明的表目录；`compatibleVersions: [1, 2, 3, 4]` 让 v1–v4 盖章文档以 loose schema 读出（未知/旧字段保留）。
- 旧 `automations` 行带 `recentRuns`/`webhookSecretHash`/`prompt`/`title` 时，`recordFromRow` 读 `name ?? title` 作为名称并忽略镜像字段；写路径 `rowFromRecord` 不再写这些字段（下一次 update 即清除镜像）。旧 `webhookSubscriptionId` 保留为规则引用，仅在 `scripts/migrate-v1.mjs` 的 `migration-report.json` `oldWebhookSubscriptions`/`oldWebhookSubscriptionIds` 与 `automations-export.jsonl` 中列出，供通知改注册（W1）。
- 旧 `group_messages`/`group_requests`/`group_matter_links`/`counters` 目录不读不删；映射服务与 Agent Channel 事件路径零写入（`test/channel-links.test.ts`、`test/automations.test.ts`）。
- 旧 `mail_outbox` 行带 `groupContext`/`activityId` 时 loose 读出保留；新写入只落 R5 字段。
- 冻结导出口径：`scripts/migrate-v1.mjs` 默认 dry-run，新增 `automations-export.jsonl`（含脱敏的 `recentRuns`/`webhookSecretHash` 旧字段）；`groups-export.jsonl`/`activity-export.jsonl`/`outbox-export.jsonl`/`worktrees-export.json` 照常输出；不删除旧表目录、不重放未消费项。
- 旧 automation webhook 入口 `POST /api/dsh-bots/automations/events`（`Config.automations.webhookPath`/`webhookCredentialRef`）已按 W1 移除，`Config.automations` 字段不再存在；外部调用方需改注册到薄入口（`ctx.webhookRuntime` 规则 `dsh-bots-automations` 或 Agent Channel 频道事件/Webhook）。

## 验证方式

- `test/domain.test.ts`：`version: 5`、`compatibleVersions: [1, 2, 3, 4]`、`automations` R5 规则样例、`mail_outbox.channelId` 样例、v1 文档兼容读取。
- `test/channel-links.test.ts`：映射服务只写 `group_rooms`，`group_messages`/`group_requests`/`group_matter_links`/`counters` 零写入。
- `test/automations.test.ts`：`automations` 行无 `recentRuns`/`prompt`/`webhookSecretHash`，`event_cursors` 游标落库，冻结 `group_messages` 行不被清理。
- `test/migrate-v1.test.ts`：`automations-export.jsonl` 保留旧字段且 `webhookSecretHash` 脱敏，`oldWebhookSubscriptionIds` 列出 `SUB-1`。
- 隔离证据：`plugins/dsh-bots/audit-evidence-2026-12-28-r5/report.json`、`probe-out.json`。
