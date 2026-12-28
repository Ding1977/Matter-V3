# Agent Note: Matter Bots R4 — top-level Worker session, host-only `dsh-bots-worker` projection, native `ctx.worktrees` with a gap adapter, and a single `dispatch_worker`

Status: implemented

## Problem

R3 之后 Worker 仍沿用 S5a 的形状：`DshAdapter` 在 `worker-dsh.ts` 里自维护 `WorkerRecord` map（`state`/`detail`/`result`/`error`/`waiters`/`promise`）与 `session/event` 的 `turn/end` 手工结算路径，`worker_runs.state` 由这条自写状态机写入——这是第二套会话状态机，重启后只能靠 `agent.status` 与 usage 猜测。本机工作树由自管 `WorktreeManager` 切 git 并写 `worktrees` 表（另一份非权威状态）；DSH 0.4.0 已提供 Host-only `ctx.sessionProjections.register(definition)`（`stateOf(session)` 折叠会话 log）与实验性 `ctx.worktrees`（`@deepseek-ai/dsh-experimental-worktree`，默认池 `<repo>/.agents/worktrees/<name>`）。工具面仍有 4 个 `worker_*`（start/status/stop/send），但规格 §3.2 要求 Bot Home 只暴露单一 `dispatch_worker`（状态由投影与 `listWorkerRuns` 读）。`worker_runs` 行缺少 §2.2 的 `status`/`summary`/`prUrl`/`maxAttempts`/`startedAt`/`finishedAt`/`rev` 声明，`scheduler_jobs` 声明仍写 `activityId?`。

## Decision

- **Host-only 投影派生 Worker 状态**：新增 `src/host/worker-projection.ts` 的 `dsh-bots-worker` 单元（`key`、`stateVersion: 1`、`stateSchema`、`init`/`apply`，无 `wire`）。`apply` 纯同步折叠 `turn/start`（`phase:'running'`、`turns+1`）、`step/start`/`step/end`（`lastStepAt`，同时间戳保持引用）、`turn/end`（`phase:'terminal'`、`lastTurnKind` 与 `error`/`aborted` 的原始 code/message/cause）、`todo/write`（`lastTodoSeq`）；无关事件返回同一引用。入口 `index.ts` 经 `registerDshBotsWorkerProjection(ctx)` 注册；`DshAdapterDeps.workerProjection` 可注入共享 handle（测试可注私有时自注册并在 `dispose` 释放）。
- **`DshAdapter` 收薄**：删除 `WorkerRecord`、`createRecord`/`finish`/`statusOfRecord`、`finalizeTurn` 手工结算与 `onSessionEvent` 的宿主结算分支；`wait()` 只在 `turn/end` 通知到来时经 `handle.stateOf(session)` 读出投影状态，再由 `statusFromState`/`statusFromTurnEnd` 把投影状态翻译为 `WorkerStatus`（summary/links 来自 DSH usage 投影与 `git diff --stat`，`max-tokens`/`error`/`interrupted`/`aborted` 的 retryable 分类保持）。`status()` 对 `sessionController.resolveAgent` 找到的会话读投影；`sessionProjections` 缺失时回退为 adapter 自己记录的最后一个 `turn/end` 原因（`detect()` 报 `projection:degraded`，不静默挂）。`stop()` 以 `agent.cancel({kind:'hook', reason})` 取消并登记 stopOutcome；重启 reconcile 仍由 `WorkerRuns.reconcile()` 用 `attach`/`status` 重入队或标 failed/dead。
- **`worker_runs` 行由 Worker 域结算**：`WorkerRunRecord` 增加 `status?`（与 `state` 同值的 §2.2 镜像）、`summary?`（≤4096）、`prUrl?`（首个 `kind:'pr'` link）、`worktreeAdapter?`；`settleTerminal` 写 `status`/`summary`/`prUrl`；`workerRunDto` 输出 `status`、`prUrl`、`worktreeAdapter`。队列/租约/重试/预算/门禁仍在 `scheduler_jobs`/`worker_runs`（Worker 域），不复制到别处，不重造 Agent Channel Handoff lease。
- **`ctx.worktrees` 本机优先 + 缺口 adapter**：`WorkerRuns.executeJob` 在本地 `dsh-session` + `spec.repo` + `ctx.worktrees.create` 可用时选 `worktreeStrategy: 'dsh-worktrees'`，会话以源仓为 cwd 创建后由 `DshAdapter` 调 `ctx.worktrees.create(agent, { name: spec.worktree?.branch ?? 'worker-<runId前8位>', from: spec.worktree?.base })` 得 `<repo>/.agents/worktrees/<name>` 并记 `worktreeAdapter: 'dsh-worktrees'`；`ctx.worktrees.create` 失败或缺失映射为 `worktree_native_rejected`/`worktree_native_unavailable`（含 `WORKTREE_HOST_UNSUPPORTED`），orchestrator 记 `worktree-native-fallback` 并只回退一次到 `WorktreeManager`（`worktree-adapter`，`Config.worktree.basePath`）。`WorktreeManager` 降为缺口适配器：删除对 `worktrees` 表的读写（进程内非权威索引只记本进程创建项），git `worktree list --porcelain` 为唯一事实，`exportLegacyWorktreeRows` 供 #186 前的只读导出；远程执行主机仍经它走 exec-host（P1）。
- **单一 `dispatch_worker` 工具**：`worker-tools.ts` 把 4 个工具收敛为一个 `dispatch_worker`（参数与 `worker_start` 一致，输出 `{workerRunId, sessionId?, issueId?, status}`，`requestId` 走 `store.runIdempotent('tool:dispatch_worker', …)`）；`WORKER_TOOL_NAMES = ['dispatch_worker']`。`preset-tools.ts` 的 `agent/created` 注册路径与 `toolkit.ts` 的 `botId`/`issueId`/`workerRunId` 归属 guard 不变。
- **持久化 v4**：`BOTS_STORAGE_VERSION=4`、`compatibleVersions: [1, 2, 3]`；`worker_runs` 声明补齐 §2.2 字段；`scheduler_jobs` 补 `issueId?`；`worktrees` 声明冻结（停写，旧行只读导出，#186 删）；`mail_outbox` 不动（R5）。记录见 [v3→v4](../../../../docs/persistence-changes/2026-12-28-dsh-bots-v3-to-v4.md)。
- **客户端与证据**：`dsh-bots/workers` 块增加 `prUrl` 证据链接、`links` 锚点、终态 `error` 行、`worktree`/`worktreeAdapter` 标签与样式，zh/en 成对；隔离证据 `plugins/dsh-bots/audit-evidence-2026-12-28-r4/`。

## Alternatives considered

- **保留 `DshAdapter` 自维护 `WorkerRecord`，只用投影做「辅助」**：被否决。两套状态来源会漂移，重启 reconcile 仍拿不到 turn 级别的事实；投影是 DSH 原生折叠模型，删除自写状态机才符合「一个事实一个家」。
- **`ctx.worktrees.request`/`holdTurn`/`enter/exit` 模型接 Worker**：被否决为「API 不匹配」——`ctx.worktrees` 的请求/进入是「Session 首次 step 前请求 worktree，由 `holdTurn` 或 step proposal 创建并自动 `enter`」的交互式模型，而 Worker 场景要求派发前就拿到 cwd 并以 worker 会话作为 `agent` 传给 `create`；实测 rc.1 的 `create(agent, {name, from})` 可直接在 worker 顶层会话上创建并进入（隔离证据 `nativeWorktreeUsed`），`request`/`holdTurn` 不需要；实验性 API 的 `enter/exit`/`restore/cleanupOf` 语义保留给 DSH 自身的 worktree surfaces。
- **本地工作树继续用 `WorktreeManager` 主路径**：被否决。自管 git 生命周期 + `worktrees` 表是非原生状态；只有原生服务缺失/被拒/远程时才用缺口 adapter（标注 `worktree-adapter`，不写第二份 worktree 事件）。
- **`dispatch_worker` 做成 `action: 'start'|'status'|'stop'|'send'` 两段式**：被否决。规格 §3.2 明确「仅派工入口，不提供 status/stop/send」；状态由投影与 `listWorkerRuns` 读取，模型不需要再暴露状态查询/停止/发消息工具。
- **让 `WorkerRuns` 读投影而不是 adapter 读**：被拒绝在 adapter 层读是更自然的归属（`stateOf` 需要会话对象，adapter 负责 `resolveAgent`）；`WorkerRuns` 只消费 `WorkerStatus`，保持 adapter 契约不变。

## Consequences

- Worker 会话状态没有第二套自写状态机：`DshAdapter` 只保留 `wait`/`stop` 的 waiter 与 stopOutcome（进程内瞬时协调），`worker_runs` 行由 Worker 域结算并写 §2.2 的 `status`/`summary`/`prUrl`；重启 reconcile 经 `resolveAgent` + 投影 `stateOf` 判定终态，重入队/标 failed/dead 语义不变（`test/worker-runs.test.ts` 补测）。
- 本机工作树主路径实测走 `ctx.worktrees`（隔离证据：`<repo>/.agents/worktrees/worker-<id>`，`worktreeAdapter:'dsh-worktrees'`），原生被拒（`WORKTREE_HOST_UNSUPPORTED` 等）回退到 `WorktreeManager` 缺口适配器一次（`worktree-adapter`），`worktrees` 表零写入、旧行可经 `exportLegacyWorktreeRows`/`scripts/migrate-v1.mjs` 只读导出。
- 工具面收敛：Bot Home 现在是 `dispatch_worker` + 3 个 `bot_group_*`（共 4 个）；`WORKER_TOOL_NAMES` 单元素；外部 Worker 适配器（`opencode2`/`claude-acp`/`codex-acp`/`orca-orcad`/`matter-channel`）保留，Agent Channel Handoff 原生 provider 收薄留 R5。
- 已知降级/遗留：`ctx.worktrees` 是实验性（仅本机），缺少该服务时 `DshAdapter.detect()` 报 `projection:degraded` 并回退 `turn/end` 观察；远程 SSH Worker 是 P1，不验收；`dsh-bots-workers-more`/bot detail 旧样式与 `worktrees` 表声明删除归 #186；status/reports 写回仍依赖 R3 `TaskProjection`（`todo/write` 事件监听 + 结算 `observeWorkerTerminal`），`dsh-timeline` 实验 bundle 不默认。
- 验证：`plugins/dsh-bots` `npm run check`（build/typecheck/288 tests）；`test/worker-projection.test.ts`、`test/worker-dsh.test.ts`、`test/worker-runs.test.ts`、`test/worktree.test.ts`、`test/client-workers-block.test.tsx` 等；隔离证据见 `plugins/dsh-bots/audit-evidence-2026-12-28-r4/` 与报告 `plugins/dsh-bots/audit-2026-12-28-r4-report.md`。
