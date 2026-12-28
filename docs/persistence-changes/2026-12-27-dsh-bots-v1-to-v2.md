# dsh_bots v1 → v2 持久化变更（2026-12-27）

## 元信息

1. 日期与来源版本：2026-12-27，`@matter/dsh-bots` 本地 `main` R1 基线（`dsh_bots` 域 `version: 1`）→ R2。
2. 涉及的持久化根：`$DSH_HOME/storages/dsh_bots`（per-record 布局：`<root>/<table>/<key>.json` 与 `<root>/global.json`）。
3. 前置类型与变更后类型：见下节。
4. 迁移与兼容结论：`version: 2` 且声明 `compatibleVersions: [1]`；v1 记录按可选字段兼容读取（未声明表目录在磁盘保留、不读取不删除）；`scripts/migrate-v1.mjs` 默认 dry-run，`--apply` 先备份且幂等；不重放未消费项、不原地改旧 Home。
5. 验证方式：`plugins/dsh-bots/test/domain.test.ts`（v2 表集、v1 文档兼容读取）、`test/migrate-v1.test.ts`（dry-run/apply/幂等/备份/旧目录保留/冻结导出）、`test/registry.test.ts`（旧 Home 只读 + 新建 Home）。

## 变更前类型（v1）

- `global`：`{revision, matterEventsCursor, lastCleanupAt}`（strict）。
- `bots`：含 `agentPreset`（可能为 `matter`）、`homeSessionId`、`importedFrom{kind:'orca',path,at}?`、`matters{memberId?,channelIds?}?`；无 `legacyHomeSessionId`、`matterMemberId`。
- 表集（20 张）：`bots`、`bot_events`、`counters`、`activity_sidecar`、`activity_events`、`activity_links`、`activity_usage`、`mail_outbox`、`delivery_slots`、`scheduler_jobs`、`worker_runs`、`group_rooms`、`group_messages`、`group_requests`、`group_matter_links`、`automations`、`matter_intents`、`idempotency_keys`、`worktrees`、`bot_shares`。
- `mail_outbox`：无 `issueId`/`workerRunId`/`channelId`。

## 变更后类型（v2）

- `global`：新增可选 `lastMigrationAt?: number`（epoch ms，首次迁移写入）。
- `bots`：新增可选 `legacyHomeSessionId?: string`、`matterMemberId?: string`；移除 `importedFrom` 字段（v1 值由 loose schema 忽略，迁移导出保留）。
- `mail_outbox`：新增可选 `issueId?: string`、`workerRunId?: string`、`channelId?: string`；`activityId` 保留但新架构停写。
- 新增表：
  - `bot_links`（`linkId, botId, issueId?, workerRunId?, sessionId?, channelId?, roomId?, kind, value, createdAt`；唯一 `(botId, kind, value)`）。
  - `event_cursors`（`cursorKey, cursor, updatedAt`；可选预留，R2 无写入方）。
- 其余表声明保持 v1 形态（`activity_*`、`counters`、`group_*` 等删除归 R3/R5/#186；旧目录在磁盘保留）。

## 迁移与兼容结论（观察到的事实）

- `dsh-storage-json` per-record 打开只读取域声明的表目录；未声明的旧目录留在磁盘上，不会被读取或删除；`compatibleVersions: [1]` 让 v1 盖章文档以 v1 语义读出（loose schema 保留未知字段）。
- 迁移 `--apply` 只写 `bots`、`bot_events`、`delivery_slots`、`group_rooms`（**仅有 `channelId` 的**）、`automations`（规则字段，去 `recentRuns`/`webhookSecretHash`）、`matter_intents`（非 `pending`）、`bot_links` 与 `global.lastMigrationAt`：
  - `bots.agentPreset: 'matter'` → `'matter-bot'`；旧 `homeSessionId` 保留并复制到 `legacyHomeSessionId`（`homeSessionState: 'pending'` 表示需新建 Home）；`matters.memberId` 提升到 `matterMemberId`。
  - `delivery_slots` 只迁已有 Bot 的行并清空 `claimedBy`/`leaseUntil`/`outboxId`。
  - `activity_sidecar`（有 `issueId`）与 `activity_links`（所属 sidecar 有 `issueId`）、`group_rooms`（有 `channelId`）可生成 `bot_links`。
- 冻结导出（仅报告与文件，不导入）：`activity-export.jsonl`、`groups-export.jsonl`、`outbox-export.jsonl`、`worktrees-export.json`；未消费 `mail_outbox`（`owed/inflight`）、`scheduler_jobs`（`queued/leased/running/waiting`）、`matter_intents`（`pending`）只列清单，不重放。
- 源目录与旧表目录不删除、不原地改写（`--target` 与源不同时源树保持 v1）；重复 `--apply` 遇已有 v2 文件跳过（只补缺不覆盖）。

## 验证方式

- `test/domain.test.ts`：v2 表集冻结、`compatibleVersions: [1]`、v1 per-record 文档在 v2 域下读出旧字段且 `bot_links` 为空。
- `test/migrate-v1.test.ts`：dry-run 报告字段、`--apply` 备份与幂等、旧目录保留、分离 target 不改源、CLI 用法错误。
- `test/registry.test.ts`：旧 `matter` Home 记录读取为 `matter-bot` 展示、`ensureHomeSession` 新建 Home 并保留 `legacyHomeSessionId`、`importedFrom` 创建被拒。
