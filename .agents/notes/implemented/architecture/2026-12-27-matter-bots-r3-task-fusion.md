# Agent Note: Matter Bots R3 — Matter ISS/Timeline as task authority, A1 write entry, and Timeline projection adapter

Status: implemented

## Problem

R2 之后 `@matter/dsh-bots` 仍自建任务域：`activity_sidecar`/`activity_events`/`activity_links`/`activity_usage`/`counters` 五张表、`BotActivity`/`BotTransition`/`BotExecutionReader`/`ActivityRegistrar`、10 个 `activity_*` 工具与七列 Bots/Activity 看板构成第二套任务状态与 UI；Matter 才是工单/项目/看板/Timeline/活动与评论的权威。老板已拍板 ISS Timeline 写入口走 A1（Matter `activity` 行，事件名 `bots/step`/`bots/report`，复用 `getActivity` 与 `timeline_entry` 重建），但 Matter 侧没有受权的 step/report 写接口，`@matter/events` 也未导出 payload 校验；Bots 没有把 DSH `todo/write` 与 Worker 终态投影到 Matter 的适配器；Bot↔负责人映射缺受控写与门禁映射。

## Decision

- **Matter A1 写入口（跨包最小扩展）**：`@matter/issue` 新增 `appendBotTimeline(db, actor, input)`，校验 `issueId` 存在、`sourceKind`/`event` 配对、`sourceId` 长度、`payload` ≤16 KiB 与禁键（复用 `@matter/events` 新导出的 `assertEventPayload`），写 `activity` + `outbox` 行；`uid = bots:step:{sourceId}` / `bots:report:{sourceId}` 用新 `ActivityStore.findByUid` 幂等（重复返回 `{row, duplicate:true}`，不抛唯一约束），`requestId` 走既有 `idempotency` 表；`IssueError`（`issue/invalid`/`issue/forbidden`）经 `issueFailureOf` 映射，`matter-server` 补 HTTP schema/route 与 `authorize` `ENDPOINT_ACTIONS`（`issue.write`），Typert 产物重生成。`rebuildTimeline` 不变（回放 `activity` 天然保留 payload），补重建保留回归测试。读面复用 `getActivity`；`ui-matter` 只新增 `bots/step`/`bots/report` 活动描述符与 zh/en 文案，不改 `/client` 导出面（§8.2 R1）。
- **Bots Host Timeline 投影**：新增 `src/host/task-projection.ts` 的 `TaskProjection`：`observeTodoWrite` 把 DSH `todo/write` 整表快照按 `writeSeq` 批次写 `bots/step`（状态映射 `pending/active/done`，`blocked` 仅来自失败摘要，payload 含 `content≤1024`/`progress{done,total}`/`seq/index`，`sourceId={sessionId}:{writeSeq}:{index}`），`observeWorkerTerminal` 把终态 summary（≤4096 UTF-8 字节）与 evidence/links 写 `bots/report`（`sourceId={workerRunId}:{terminalSeq}`）。写入前用 `bot_links`/`worker_runs` 验 `botId↔issueId` 归属（不匹配跳过 `issue-not-bound`）；只在 `matter_intents` 记 `timeline-step`/`timeline-report` 意图与 `timeline_payload_<intentId>` 重放载荷，不建第二份 step 表；失败不阻塞 Worker 结算与 BotWake，指数退避重试（2s 起/上限 300s/6 次），终态清理载荷；仅挂接 `worker-dsh.ts` 的 `todo/write` 事件与 `worker.ts` 结算路径，不改 Worker 状态机。
- **删除自建任务域**：删除 `activity_sidecar`/`activity_events`/`activity_links`/`activity_usage` 声明（`counters` 声明保留给群聊/自动化，`activity` 计数停写），`matter_intents` 收敛为 `issueId` 唯一任务外键 + `sourceId?`/`nextAttemptAt?`，`worker_runs`/`automations`/`scheduler_jobs`/`mail_outbox` 的 `activityId` 改 `issueId?`；删除 `activity.ts`/`transition.ts`/`execution.ts`/`registrar.ts`/`tools.ts` 与 10 个 `activity_*` 工具；`BotWake`/`BotScheduler`/`BotGroups`/`BotAutomations`/`usage`/适配器/`registry` 去掉活动读写与计数；`remote.ts` 删 `getBoard`/`getActivity`/`answerBlocker`（保留 `listWorkerRuns` 并支持 `issueId`）；客户端删 `BoardPanel.tsx`/`ActivityDetail.tsx`/`workspace-store.ts` 与 board 状态，打开看板改为 `selectPanel('matter-issues')`，新增 `workspace/BotsDetailBlocks.tsx` 经 `matterDetailBlocks` Cordis 服务注册只读 `dsh-bots/workers` 块；新增薄 `BotsStore`（`idempotency_keys` 幂等、`touchRevision`/`emitChanged`、串行写域）。
- **Bot 身份映射与门禁**：`BotMatter` 用 `matterMemberId` 与 `setAssignees`/`comments/create`/`setStatus` 做受控写；`expectedRev`/`baseRev` 乐观锁冲突不覆盖并重读；改派另一 Bot 写 `bot_links` 并入队唤醒；`gates.ts` 的 `evaluateTransitionGate` 把关单门禁映射为 Matter `issue/deliverable-required` → `bots/locked {reason:'matter-deliverable-required'}`、活跃 Worker、活跃自动化与 `force+forceReason`，`blocker`/`pr-link` 明确降级为 Matter 评论/引用（`GATE_DEGRADATIONS`）。
- **持久化与迁移**：`dsh_bots` `version: 3`、`compatibleVersions: [1, 2]`；旧 `activity_*` 目录留在磁盘不读不删，`scripts/migrate-v1.mjs` 冻结导出口径不变，旧 `pending` intent 只报告不重放；新增 `docs/persistence-changes/2026-12-27-dsh-bots-v2-to-v3.md`。

## Alternatives considered

- **B 方案（`session_link` + `getSessionTimeline` 读时投影，不扩 Matter API）**：被否决。`getSessionTimeline`/`getSessionReviews` 在真实 ui-matter source 未接通、DSH 无跨会话读取 API，且 step/report 留在 Bots 快照表违反「Matter 是 Timeline 权威」与一个事实一个家；A1 只改既有 `activity` 路径并复用读面。
- **A2（写 `timeline_entry` 非 `activity` 来源）**：被否决。需要改 `rebuildTimeline` 的 `clearWorkspace` 保留策略并新增 `listTimeline` 读面与专用 UI 块；A1 让 `getActivity`/`IssueActivityBlock` 直接可见，ui-matter 只加两个描述符。
- **在 Bots 新建 `bot_timeline_steps` 表或保留 `activity_*` 作投影缓存**：被否决。形成第二份可变状态与自建表；`matter_intents` 只存幂等键/退避状态，失败重试从 `idempotency_keys` 的 `timeline_payload_<intentId>` 取回原 payload。
- **重新实现一套 `issue.editor`/看板 UI**：被否决。看板/工单视图归 ui-matter，Bots 只 `selectPanel('matter-issues')` 并通过 `matterDetailBlocks` 服务追加只读块；R3 不再扩展 `/client` 导出面。
- **把 `task-projection` 失败直接抛回 Worker 结算**：被否决。Matter 不可达时不得阻塞 Worker 终态与 BotWake；失败留 pending 意图退避重试/最终 failed，DSH 会话日志仍是原始事实源。

## Consequences

- Matter 成为 step/report 的唯一持久读面：`matterIssues/appendBotTimeline`（`issue.write`）写 `activity` 行，ISS 详情活动块以 `bots/step`/`bots/report` 描述符呈现，`rebuildTimeline` 后仍保留；`timeline_entry` 仍由回放产生（`payload` 随 `activity` 行复制）。
- Bots 不再自建任务状态与七列看板：`dsh_bots` 域 18 张表；`BotCountsDto` 只派生 `runningWorkers`（其余计数固定 0）；阻塞回答改走 Matter 评论；`bots/blocker-in-matter` 常量仅保留兼容；`answerBlocker`/`getBoard`/`getActivity` 已删除。
- 已知降级与遗留：`blocker`/`pr-link` 门禁降级为 Matter 评论/引用；`TaskProjection` 的 pending 重试依赖 `idempotency_keys` 重放载荷（TTL 30 天，终态删除），若载荷行被清理则 intent 记 `failed matter/payload-missing`；旧 `pending` intent（无 `issueId`/`requestId`）不重放；`checkBudgets` 预检只读 `usageProjection.peek(sessionId)` 的 token、cost 恒 0；`matterIssues/listTimeline`/`linkSession` 未做（R4）；`worker_*` 4 工具、`bot_group_*` 3 工具、群聊/自动化表与自绘壳留待 R4/R5/R6。
- 验证：`plugins/dsh-bots` `npm run check`（build/typecheck/test）；根 `pnpm run typecheck` 与目标包 vitest（`issue-controller`/`events`/`matter-server`/`authorize`/`pm/issue`/`ui-matter`）；隔离 profile 真机证据见 `plugins/dsh-bots/audit-evidence-2026-12-26-r3/` 与报告 `plugins/dsh-bots/audit-2026-12-27-r3-report.md`。
