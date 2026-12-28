# dsh_bots v3 → v4 持久化变更（2026-12-28）

## 元信息

1. 日期与来源版本：2026-12-28，`@matter/dsh-bots` R3 基线（`dsh_bots` 域 `version: 3`，`compatibleVersions: [1, 2]`）→ R4。
2. 涉及的持久化根：`$DSH_HOME/storages/dsh_bots`（per-record 布局：`<root>/<table>/<key>.json` 与 `<root>/global.json`）。
3. 前置类型与变更后类型：见下节。
4. 迁移与兼容结论：`version: 4` 且声明 `compatibleVersions: [1, 2, 3]`；v1/v2/v3 记录按 loose schema 兼容读取（`worker_runs`/`scheduler_jobs` 新字段均为可选，旧行不丢字段）；`worktrees` 表本轮停写并冻结，旧行只在 `scripts/migrate-v1.mjs` 的 `worktrees-export.json` 中只读导出，声明删除归 #186；`mail_outbox` 保留不动（R5 收薄）；无自动迁移脚本。
5. 验证方式：`plugins/dsh-bots/test/domain.test.ts`（v4 表集 18 张、`compatibleVersions: [1, 2, 3]`、`worker_runs` v4 字段样例、`scheduler_jobs.issueId` 样例）、`test/worker-projection.test.ts`（宿主投影单元注册与折叠）、`test/worker-runs.test.ts`（`worker_runs` 行 `status`/`summary`/`prUrl`/`worktreeAdapter` 字段）、`test/worktree.test.ts` 与 `test/exec-host.test.ts`（旧 `worktrees` 表零写入）。

## 变更前类型（v3）

- 表集（18 张）：`bots`、`bot_events`、`counters`、`mail_outbox`、`delivery_slots`、`scheduler_jobs`、`worker_runs`、`group_rooms`、`group_messages`、`group_requests`、`group_matter_links`、`automations`、`matter_intents`、`idempotency_keys`、`worktrees`、`bot_links`、`event_cursors`、`bot_shares`。
- `worker_runs`（loose）：`{workerRunId, issueId?, botId, adapter, status?, state?, attempt, createdAt, updatedAt}`；运行时行另有 `hostId/adapter/state/attempt/maxAttempts/spec/handle?/result?/error?/permissionSnapshot?/leaseOwner?/leaseUntil?/heartbeatAt?/startedAt?/finishedAt?/rev/sessionId?/worktree?/worktreeId?/jobId?/requestId?/replayCount?`。
- `scheduler_jobs`（loose）：`{jobId, kind, botId?, activityId?, workerRunId?, idempotencyKey?, priority?, state, runAt?, dependsOn?, attempts, maxAttempts?, leaseOwner?, leaseUntil?, lastError?, payload?, replayCount?, rev?, createdAt, updatedAt}`（R3 运行期已按 `issueId` 读写，但声明与文档仍写 `activityId?`）。
- `worktrees`（loose）：`{worktreeId, repoId, path, state?, createdAt, updatedAt}`；`WorktreeManager` 自管工作树元数据写入此表（含 `hostId`、`ownerBotId`、`ownerIssueId`、`workerRunId`、`branch`、`baseBranch`、`baseOid`、`removedAt`、`preservedRef` 等 loose 字段）。

## 变更后类型（v4）

- 表集（18 张，不变）：`bots`、`bot_events`、`counters`、`mail_outbox`、`delivery_slots`、`scheduler_jobs`、`worker_runs`、`group_rooms`、`group_messages`、`group_requests`、`group_matter_links`、`automations`、`matter_intents`、`idempotency_keys`、`worktrees`、`bot_links`、`event_cursors`、`bot_shares`。
- `worker_runs`（§2.2 核对/补齐）：声明为 `{workerRunId, issueId?, botId, hostId?, adapter, status?, state?, sessionId?, worktree?, worktreeAdapter?: 'dsh-worktrees'|'worktree-adapter', worktreeId?, prUrl?, attempt, maxAttempts?, startedAt?, finishedAt?, summary?, error?{code,message,retryable}, rev?, createdAt, updatedAt}`。运行时每行同时写 `state` 与 `status`（同值；`status` 为 §2.2 镜像，语义由 Host-only `dsh-bots-worker` projection 观察派生）；终态结算写 `summary`（≤ `WORKER_SUMMARY_MAX_BYTES` 4096）与 `prUrl`（首个 `kind:'pr'` link）。
- `scheduler_jobs`：声明补上 `issueId?`（§2.2：`jobId, kind, botId?, issueId?, workerRunId?, idempotencyKey?, priority?, state, runAt?, dependsOn?, attempts, maxAttempts?, leaseOwner?, leaseUntil?, lastError?, payload?, replayCount, rev, createdAt, updatedAt`）；队列/租约/重试/预算留在 Worker 域。
- `worktrees`：**冻结（停写）**。本机工作树改由 DSH 原生 `ctx.worktrees`（`dsh-experimental-worktree`）在 Worker 会话上创建；缺失/被拒时用 `WorktreeManager` 缺口适配器（`worktree-adapter`），只以 git `worktree list --porcelain` 为唯一事实、不写表。表声明保留到 #186 删除；旧行导出径沿用 `scripts/migrate-v1.mjs` 的 `worktrees-export.json`（`exportLegacyWorktreeRows` 可供进程内只读导出）。
- `mail_outbox`：R4 未改（`issueId?`/`workerRunId?` 已在 R3 写入；R5 收薄正文与重放）。
- `global`：不变（`revision`, `matterEventsCursor`, `lastCleanupAt`, `lastMigrationAt?`）。

## 迁移与兼容结论（观察到的事实）

- `dsh-storage-json` per-record 打开只读取域声明的表目录；`compatibleVersions: [1, 2, 3]` 让 v1/v2/v3 盖章文档以 loose schema 读出（未知/旧字段保留）。
- 旧 `worker_runs` 行不带 `status`/`summary`/`prUrl`/`worktreeAdapter` 时，读路径回落 `state`（`workerRunDto` 返回 `run.status ?? run.state`）；`WorktreeManager` 不再读写 `worktrees` 表，旧行留在磁盘不读不删。
- `scheduler_jobs` 旧行若带 `activityId`，loose schema 保留读出不报错；新代码只读 `issueId`。
- 冻结导出口径不变：`scripts/migrate-v1.mjs` 仍默认 dry-run，`worktrees-export.json` 照常输出旧工作树清单；本轮不删除旧表目录、不重放未消费项。

## 验证方式

- `test/domain.test.ts`：`version: 4`、`compatibleVersions: [1, 2, 3]`、`worker_runs` v4 字段样例（`status/sessionId/worktree/worktreeAdapter/prUrl/summary/maxAttempts/startedAt/finishedAt/rev`）与非法 adapter 拒绝、`scheduler_jobs.issueId` 样例、v1 文档兼容读取。
- `test/worktree.test.ts`、`test/exec-host.test.ts`：`WorktreeManager`（缺口适配器）创建/列表/移除不写 `worktrees` 表，旧表行数为 0。
- `test/worker-runs.test.ts`：结算写 `status`/`summary`/`prUrl`、`maxAttempts`/`startedAt`/`finishedAt`/`rev`。
- 隔离证据：`plugins/dsh-bots/audit-evidence-2026-12-28-r4/report.json`（`workerRunsFields`/`listWorkerRunsFields`）。
