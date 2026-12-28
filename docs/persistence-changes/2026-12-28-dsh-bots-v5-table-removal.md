# dsh_bots v5 表集收尾（#186 删除冻结表声明，不 bump 版本，2026-12-28）

## 元信息

1. 日期与来源版本：2026-12-28，`@matter/dsh-bots` R6 基线（`dsh_bots` 域 `version: 5`，`compatibleVersions: [1, 2, 3, 4]`，声明 18 张表）→ #186 收尾（仍 `version: 5`，`compatibleVersions: [1, 2, 3, 4]`，声明 13 张表）。
2. 涉及的持久化根：`$DSH_HOME/storages/dsh_bots`（per-record 布局：`<root>/<table>/<key>.json` 与 `<root>/global.json`）。
3. 前置类型与变更后类型：见下节。
4. 迁移与兼容结论：无 bump、无自动迁移；`group_messages`、`group_requests`、`group_matter_links`、`counters`、`worktrees` 五张冻结表的声明从 `defineDomain` 删除，旧目录与旧文档原样保留在磁盘作冻结归档，域打开不读不删；`dsh-storage-json` per-record 只加载已声明表目录，打开带旧目录的 v5 域成功；`scripts/migrate-v1.mjs` 与 `exportLegacyWorktreeRows(domainDir)` 直接读目录做只读冻结导出。
5. 验证方式：`plugins/dsh-bots/test/domain.test.ts`（13 张声明表、旧表 `domain.table` 抛 `declares no table`、带旧表目录的 v5 域打开且旧文档字节不变）、`plugins/dsh-bots/test/worktree.test.ts`（`exportLegacyWorktreeRows` 读目录）、`plugins/dsh-bots/audit-evidence-2026-12-28-186/scripts/verify-domain-legacy-dirs.mjs`（构建产物打开旧目录树 + `migrate-v1.mjs` dry-run 与冻结导出）。

## 变更前类型（v5，R5/R6）

- 声明表集（18 张）：`bots`、`bot_events`、`counters`、`mail_outbox`、`delivery_slots`、`scheduler_jobs`、`worker_runs`、`group_rooms`、`group_messages`、`group_requests`、`group_matter_links`、`automations`、`matter_intents`、`idempotency_keys`、`worktrees`、`bot_links`、`event_cursors`、`bot_shares`。
- 冻结表（不再读写，仅声明保留）：`group_messages`、`group_requests`、`group_matter_links`、`counters`、`worktrees`；`activity_sidecar`/`activity_events`/`activity_links`/`activity_usage` 已于 R3 删除声明。
- `group_rooms`（loose）：`{roomId, name, channelId?, memberBotIds?, settings{replyMode, maxRequestDepth, chainBudgets?}, createdBy?, createdAt, updatedAt, rev?}`。

## 变更后类型（#186，仍 v5）

- 声明表集（13 张）：`bots`、`bot_events`、`bot_links`、`event_cursors`、`mail_outbox`、`delivery_slots`、`scheduler_jobs`、`worker_runs`、`group_rooms`、`automations`、`matter_intents`、`idempotency_keys`、`bot_shares`（预留，无读写）。
- 已删除声明（旧目录冻结保留）：`counters`、`group_messages`、`group_requests`、`group_matter_links`、`worktrees`；此前已删除声明的 `activity_sidecar`/`activity_events`/`activity_links`/`activity_usage` 保持不变。
- 其余现役表 schema、`global` 单例（`revision`/`matterEventsCursor`/`lastCleanupAt`/`lastMigrationAt?`）与 `compatibleVersions` 不变；无新字段、无字段改名。
- `exportLegacyWorktreeRows(domain: DshBotsDomain)` 改为 `exportLegacyWorktreeRows(domainDir: string)`（只读 `<dsh_bots-dir>/worktrees/*.json`，不再经 domain 表句柄）。

## 迁移与兼容结论（观察到的事实）

- 带旧表目录（`group_messages/`、`group_requests/`、`group_matter_links/`、`counters/`、`worktrees/`、`activity_sidecar/`）的 v5 域可正常打开（`revision` 与 `bots` 记录读出），对已声明表写入并关闭后旧目录文档 SHA-256 不变；`domain.table('<removed>')` 抛 `domain 'dsh_bots' declares no table '<name>'`。
- `dsh-storage-json` per-record 的 `loadPerRecordState` 只遍历 `descriptor.tables` 中的目录名，未声明目录被忽略且不删除；`tableDir` 只允许已声明表，旧表零写入。
- `scripts/migrate-v1.mjs` 不依赖 domain 声明：`readPerRecordTree` 直接扫描目录，dry-run 计数与 `activity-export.jsonl`/`groups-export.jsonl`/`worktrees-export.json` 仍包含旧表行；`--apply` 仍只写目标表、不删旧目录。
- 不删除任何旧数据；回滚代码版本即可恢复旧表声明读取（旧目录未变）。

## 验证方式

- `plugins/dsh-bots/test/domain.test.ts`：`EXPECTED_TABLES` 13 张；`REMOVED_LEGACY_TABLES` 声明为 `undefined`；新用例打开含 6 个旧表目录的 v5 域并比对旧文档字节。
- `plugins/dsh-bots/test/worktree.test.ts`：`exportLegacyWorktreeRows` 读目录（含坏 JSON 跳过、缺目录返回空）。
- `plugins/dsh-bots/test/channel-links.test.ts`、`test/automations.test.ts`：映射服务与清理对旧目录零写入、不触碰。
- 证据：`plugins/dsh-bots/audit-evidence-2026-12-28-186/domain-legacy-dirs.txt`、`deletion-greps.txt`。
