# @matter/dsh-bots

DeepSeek Harness（DSH）的 **Bot 会话层薄插件**：`BotRegistry`/Home 会话绑定、WorkerRun/Dispatch（独立顶层 DSH Worker 会话）、BotWake outbox、Bot↔Matter 成员/频道映射与 `dshBots` owner-only Remote。任务、项目、看板、Timeline、活动与评论的真相归 Matter（ISS/PRJ/Timeline/Activity/Comment）；会话执行原始事实归 DSH 会话日志与投影；群聊/Handoff/审批/用量归 Matter Agent Channel；定时归 `ctx.schedule`。

- 现行权威设计：[目标设计草案](docs/bots-target-design.md)、[设计任务书](../../.agents/specs/2026-12-26-matter-bots-redesign-design-brief.md)、[v1 规格补全](../../.agents/specs/2026-12-26-matter-bots-v1-spec.md)；类型与语义见 [Bots 子系统页](../../docs/subsystems/bots.md)。
- 历史记录：旧规格 [2026-12-24-dsh-orchestration-bot-plugin-design.md](../../.agents/specs/2026-12-24-dsh-orchestration-bot-plugin-design.md) 已标 superseded（仅存档）；实现过程与证据在各阶段报告与 `audit-evidence-*`（见 [历史证据](#历史证据)），决策理由在 `.agents/notes/implemented/architecture/2026-12-2{6,7,8}-matter-bots-*.md`。

## 1. 配置（`src/host/config.ts`）

Config 由 schemastery 声明，凭据只以 `credentialRef` 引用（`ctx.credentials.resolve(ref)`），值不入 Config/日志/存储。

| 字段 | 默认值 | 说明 |
|---|---|---|
| `enabled` | `true` | 总开关；`false` 时 `apply` 直接退出。 |
| `botsRoot` | `~/.dsh/bots` | Bot 家目录根（`SOUL.md`/`MEMORY.md`/`skills/`/`AGENTS.md`）。 |
| `agentPreset` / `workerPreset` | `matter-bot` / `matter-worker` | Home 与 Worker 会话的 preset id。 |
| `workers.{defaultAdapter,commands,timeoutMs,outputMaxBytes}` | `dsh-session` / `{}` / `600000` / `65536` | Worker 适配器（`dsh-session`、`opencode2`、`claude-acp`、`codex-acp`、`orca-orcad`、`matter-channel`）与超时/输出上限。 |
| `defaultPermissionMode` / `defaultLaunch{model,options}` | 省略 / `{options:{}}` | 新 Bot 的默认权限与模型。 |
| `wake.{pollMs,maxAttempts,digestMaxItems,digestMaxBytes}` | `500` / `6` / `20` / `4096` | BotWake outbox 投递、重试与 digest 上限。 |
| `scheduler.{pollMs,maxConcurrentWorkersPerHost,maxConcurrentWorkersPerBot,leaseMs,heartbeatMs,maxAttempts}` | `500` / `4` / `2` / `30000` / `10000` / `6` | Worker 队列、租约、并发与重试。 |
| `matter.{baseUrl,credentialRef,workspaceId,eventsPath,pollFallbackMs,channelId,assigneeId,channelPollMs}` | `''` / `MATTER_BOT_PAT` / `''` / `/api/v1/events` / `30000` / `''` / `''` / `2000` | `baseUrl` 为空禁用 Matter 绑定（本地模式）；`credentialRef` 只存引用名。 |
| `orca.{mode,orcadUrl,credentialRef,channelId,assigneeId,...}` | `mode: 'disabled'`，`orcadUrl: 'http://127.0.0.1:6768'`，`credentialRef: 'ORCA_ORCAD_TOKEN'` | 可选 Orca 桥（`disabled`/`matter-handoff`/`orcad`）。 |
| `worktree.{enabled,basePath,branchPrefix,keepRemovedNames,lockTtlMs}` | `true` / `~/.dsh/bots/worktrees` / `bot/` / `true` / `300000` | `WorktreeManager` 缺口适配器的参数（本机优先用原生 `ctx.worktrees`）。 |
| `execHost.{enabled,aliases}` | `false` / `[]` | 可选 SSH 执行主机（P1，默认禁用）。 |
| `groups.{replyMode,maxRequestDepth,chainBudgets}` | `mentions` / `4` / 空 | 房间策略默认值（写入 `group_rooms.settings`）。 |
| `retention.{eventsDays,workerRunsDays,outboxSentDays,outboxDeadDays,idempotencyDays}` | `90` / `90` / `7` / `30` / `7` | `BotAutomations.runCleanup` 的清理窗口。 |
| `ui.sidebarShell`（volatile） | `two-column` | 侧栏模式；`DSH_BOTS_SIDEBAR_SHELL=official` 时默认 `official`（见 §7）。 |

**侧栏开关**：`DSH_BOTS_SIDEBAR_SHELL=two-column|official`（默认 `two-column`）；`sidebarShellDefault(env)` 与 `Config.ui.sidebarShell` 同步，`cordis.patch.yml` 的 `ui-sidebar` 与 `ui-layout` 两组 patch 决定加载官方行（`official`）还是本地 fork 行（默认）。浏览器同步的 Client `Config.ui.sidebarShell` 只是模式镜像，不能反向 load/unload 官方行。

## 2. 目录与文件布局

```text
plugins/dsh-bots/
├─ package.json / package-lock.json    # @matter/dsh-bots；dsh.bundle.patch / dsh.client / exports
├─ cordis.patch.yml                    # ui-sidebar 两行 patch + dsh-bots 行 + matter-bot/matter-worker preset 行 + repeat-tool-reminder 基线
├─ locale/{zh,en}.json                 # meta.title / meta.description
├─ icon.svg
├─ docs/                               # bots-composition.{png,svg}、bots-internals.{png,svg}、capability-comparison.md、bots-target-design.md、upstream-propose-two-column-sidebar.md
├─ fork/ui-sidebar/                    # R6 两列侧栏 fork（@matter/ui-sidebar-two-column：package.json、src/、scripts/build.mjs；lib/ 为构建产物）
├─ fork/ui-layout/                     # rail-only 布局 fork（包名/模块 id @deepseek-ai/dsh-client-ui-layout：src/、scripts/build.mjs；lib/ 为构建产物）
├─ scripts/
│  ├─ build.mjs                        # Typert 生成 + tsc host + esbuild client + fork 构建（允许 @deepseek-ai/dsh-client-ui-primitives/client 与 CSS Modules）
│  ├─ generate-typert.mjs              # 隔离临时 workspace 跑 Typert generator
│  ├─ typert-protocol-shim.d.ts        # 仅生成期使用的 declare module shim
│  └─ migrate-v1.mjs                   # v1→v2+ 只读 dry-run / 备份后 --apply 迁移与冻结导出（另有 .d.mts）
├─ src/shared/                         # constants.ts、error-codes.ts、host-identity.ts、remote-types.ts
├─ src/host/
│  ├─ index.ts                         # Host plugin 入口（name、inject、Config、apply、exports）
│  ├─ config.ts / services.ts / domain.ts / store.ts / queue.ts / metrics.ts / retry.ts / text.ts
│  ├─ registry.ts / home-dir.ts / home-session.ts / access.ts / credentials.ts / gates.ts
│  ├─ remote.ts                        # dshBots owner-only Remote facade
│  ├─ wake.ts / scheduler.ts / automations.ts / groups.ts / preset-tools.ts / toolkit.ts
│  ├─ matter.ts / matter-client.ts / matter-events.ts / task-projection.ts
│  ├─ worker.ts / worker-dsh.ts / worker-cli.ts / worker-projection.ts / worker-tools.ts / worker-types.ts
│  ├─ matter-channel-client.ts / matter-channel-adapter.ts / orca-adapter.ts / orcad-rpc.ts
│  ├─ worktree.ts / exec-host.ts / guardrails.ts / usage.ts / tool-types.ts
├─ src/client/
│  ├─ index.tsx                        # 公开槽位注册（sidebar.panellist、sidebar.panellist.trailing、main、sidebar.rail.list、locale、matterDetailBlocks）
│  ├─ bots-store.ts / ui-store.ts / model.ts / panel.ts / locales.ts / client-types.ts / css-modules.d.ts
│  └─ workspace/                       # BotsPanel、BotsList、BotsRailList、BotDetail、CreateBotDialog、ChannelLinkTab、BotsDetailBlocks、NotificationsTrailing、BotsWorkspace.module.css
└─ test/                               # node:test 单测与 jsdom 组件测试（npm test）
```

- `lib/` 不提交，由 `npm run build` 生成；`package.json` `files` 覆盖 `lib/host`、`lib/shared`、`lib/client.js`、Typert 产物、`fork/ui-sidebar/lib`、`cordis.patch.yml`、locale、icon 与 README。
- `cordis.patch.yml` 插入 `dsh-bots` 行与两行 `@deepseek-ai/dsh-agent-preset`：`matter-bot`（协调者；含 `preset-tools` 行）与 `matter-worker`（执行角色），二者显式声明名称归入 Custom 组、不改部署默认 preset；并固定 `repeat-tool-reminder` 阈值基线（3/5/8）。
- 依赖对齐 DSH `0.4.0-rc.1`（`@deepseek-ai/*` 固定 `0.4.0-rc.1`、`@deepseek-ai/schemastery 3.21.0`、`zod 4.6.6`、`cordis 4.3.0`、devDeps `@deepseek-ai/dsh-client-ui-primitives 0.4.0-rc.1` + `clsx 2.1.1`；`.npmrc` `legacy-peer-deps=true`）。
- **扩展点**：模型工具经 `matter-bot` preset 的 `preset-tools` 行按 Bot Home 作用域装配（`src/host/preset-tools.ts`）；Host 服务经 `ctx.provide` 暴露；Client 只注册公开槽位（§7）；`dshBots` Remote 经 Typert 生成物发布；迁移与冻结导出在 `scripts/migrate-v1.mjs`；`src/shared/host-identity.ts` 提供 host-qualified 身份（`botHostKey`/`worktreeIdentityKey`，`wt2:<hostId>:<instanceId>`）。
- Host 内部服务键（`src/shared/constants.ts`）：`matterBotsToolkit`、`matterBotsStore`、`matterBotsWake`、`matterBotsScheduler`、`matterBotsMetrics`、`matterBotsProjection`、`matterBotsMatter`、`matterBotsWorkers`、`matterBotsWorktree`、`matterBotsAutomations`、`matterBotsGroups` 与对 ui-matter 成员页只读的 `matterBotProjection`；变更流 `dshBots/changed`（`BotsChangedEvent{revision, scope:'bot'|'worker'|'group'|'link', botId?, issueId?, workerRunId?, linkId?}`，不含正文/摘要/密钥）。

## 3. Preset 与工具面

- `matter-bot`（协调者）：persona、`preset-tools` 行、进度/指令/时间、`tool-subagent-control`（`interrupt: false`，无 `tool-subagent`/`tool-subagent-fork`）、ask-user、schedule、todo（`allowParallelInProgress: true`）、skills、压缩组；不含 bash/pwsh/fs。
- `matter-worker`（执行角色）：bash/pwsh（按平台）、fs/fs-search、jobs、todo、skills、压缩组；不注册 Bot 层工具。
- **工具白名单**：两个 preset 都挂载自己的 `tool-registry-native` 行并配置 `allow`，只向模型暴露该 preset 的工具；profile 根部的 mail、terminal、timeline、CUA、browser 等全局工具不会进入 Bot Home / Worker 的工具面。名单以 `cordis.patch.yml` 的两个 `tool-registry-native` 行为唯一出处。
- **Bot 域工具都在 Bot Home 作用域**：`dispatch_worker`（`src/host/worker-tools.ts`；输入 `issueId?, goal, instructions?, acceptance?, adapter?, repo?, worktree?, model?, permissionMode?, budgets?, requestId?`；输出 `{workerRunId, sessionId?, issueId?, status}`）与次级状态/拍板工具（`src/host/ask-tools.ts`）：`ask_owner({issueId, askId, question≤140, options≤4 个 {key≤32,label≤20}, recommendedKey?, multi?, askFreeText?})` 写 `bots/state(needs_you)` + `bots/ask` 并返回 `{askId, issueId, state:'needs_you'}`；`set_state({issueId, state ∈ working|waiting|reviewing})` 写 `bots/state`（`needs_you` 只由 `ask_owner` 写）并返回 `{issueId, state}`；`read_answer({issueId, askId})` 经 Matter `getActivity` 取最新 `bots/ask` 之后最早一条 `bots/answer`（`payload.askId` 匹配，最多回溯最新 10 页 × 100 行）返回 `{answered, choices?, text?, at?}`。三工具都先 `botOwnsIssue` 校验归属（未绑定 `bots/forbidden {reason:'issue-not-bound'}`），写 Matter 用 `appendBotTimeline`（`actorId=dsh:<sessionId>`；`requestId`/`sourceId` 带本次调用 `at` + `seq`，复用 `askId` 回答后再问会写新行，未答时重复调用也会再写一行而非幂等重放），Matter 未配置抛 `bots/not-ready {reason:'matter-not-configured'}`。`ctx.tools.guard()` 只校验真实所有权（Bot Home 会话与 botId/issueId/workerRunId 归属），不读 preset id；插件根不注册任何工具。
- **四上下文快照结论**（`test/preset-tools.test.ts`，经真实 `ToolsService`/preset scope）：Bot Home 只看到 Bot 域工具（`dispatch_worker` + `ask_owner`/`set_state`/`read_answer`）；普通 `matter-bot` 会话、`matter-worker`、`standard` 均 0 个 Bot 工具；不相关工具（如 `read_file`）不受 guard 影响。R1 的首轮 prompt token 前后测量记录见 [R1 报告](audit-2026-12-26-r1-report.md)（Bot Home −3 工具 / −1157 总 token；普通会话 −20 工具 / −4633）。

## 4. Host 运行行为与观察

- **入口**：`src/host/index.ts` 导出 `name = 'dsh-bots'`、`inject`、`Config`、`apply(ctx, config)`；`apply` 打开 `dsh_bots` 域（`ctx.effect` 持有清理），构造 `BotsStore`、`BotWake`、`BotScheduler`、`BotMatter`、`TaskProjection`、`WorkerRuns`、`WorktreeManager`、Worker 适配器（`DshAdapter` + 外部 CLI + `MatterChannelAdapter`/`OrcaAdapter`）、`BotRegistry`、`BotAutomations`、`BotGroups`、`BotToolkit` 与 `BotAdminService`。必需服务：`storageDomain`、`tools`、`systemPrompt`、`agents`、`sessions`、`sessionProjections`、`agentPresets`；可选服务（缺失时显式降级、不阻止激活）：`sessionController`、`workspaceRegistry`、`credentials`、`subagents`、`remoteAccess`、`schedule`、`tokenMeter`、`webServer`、`execHosts`/`execHostPolicy`/`execHostOption`。
- **Bot 生命周期**：`createBot` 校验名称/folder/幂等 `requestId`，家目录初始化不含覆盖；`ensureHomeSession` 只创建/修复 `matter-bot` Home（旧会话留 `legacyHomeSessionId` 只读）；`archiveBot` 钩子取消 pending outbox、拒派发并释放 `delivery_slots` 租约；`paused` 暂停自动唤醒与 Worker 领取。
- **Home 会话的 Workspace 归属**：每个本地 Bot Home 会话都 attach 到共享的 DSH Workspace「Bots」（默认主目录 = `Config.botsRoot`，如 `~/.dsh/bots`；`resolveByPath` 找不到时 `create(botsRoot, 'Bots')`），官方 `ui-conversation` 据此渲染工作区 chip 并解锁输入框。新建/修复 Home 时 attach；启动时（`apply` 注入 `workspaceRegistry` 后）与 `ensureHomeSession` 对已有 Bot 做幂等 reconcile；已归属其他 Workspace 的会话不抢（保留原归属并记 warning），旧 `legacyHomeSessionId` 与远程 host 跳过；`workspaceRegistry` 缺失时静默降级。Bot DTO 带 `workspaceId`（当前归属）供调试；客户端 `openBotChat` 对无归属会话先 `ensureHomeSession` 再打开。设计仍是「Home = 普通 Session、cwd = bot homeDir、agentPreset = matter-bot」。
- **投递与队列**：BotWake 以 `mail_outbox` 业务意图 + 有界 digest（≤`wake.digestMaxBytes`）经 `createUserMessage` + `agent.followup`/`steer` + `sessions.flush` 物理投递；`delivery_slots` 每 Bot 单飞租约；`retryOutbox` 人工重放 sent/dead 行。`scheduler_jobs` 持有 Worker 队列、租约、重试、预算与死信，重启经 `WorkerRuns.reconcile()` 重新入队或标 failed/dead。
- **Matter 绑定与受控写桥**：`baseUrl` 非空时 `BotMatter` 消费 Matter SSE（`issue/*`、`comment/created`、`reset`，游标落 `global.matterEventsCursor`）；`assignIssue` 用 `matterMemberId` 或显式 `memberIds` 调 Matter `setAssignees`（改派另一 Bot 写 `bot_links` 并唤醒）；`setIssueStatus` 先过 `evaluateTransitionGate` 再以 `baseRev` 调 Matter `setStatus`；`addIssueComment` 调 Matter `comments/create`；意图先落 `matter_intents` 再写并退避重试。
- **Automation 与事件薄入口**：`automations` 只存规则/关联与引用（`scheduleId`、`webhookSubscriptionId`、`channelId`、`issueId`），任务与投递历史归 `ctx.schedule`（最小间隔 60s）；外部事件两条薄入口：实验性 `ctx.webhookRuntime` 规则（provider kind `dsh-bots-automation`）与 Matter Agent Channel `channel/*` SSE 帧（游标落 `event_cursors` `automation-channel-<CHN-n>`），重复事件由 outbox 幂等键去重；旧 `POST /api/dsh-bots/automations/events` 路由已移除。
- **群聊**：`group_rooms` 只存房间↔Agent Channel 频道映射与房间策略（`createRoom`/`updateRoom`/`listChannelLinks`）；消息/请求/审批/用量真相在 Agent Channel，群聊界面由 `@matter/ui-agent-channel` 提供。
- **Worker**：独立顶层 DSH 会话（`sessionController.create({ cwd, agentPreset: workerPreset })`），`dsh-bots-worker` 宿主投影（`turn/start`/`step`/`turn/end`/`todo/write`）是 running/terminal 状态的派生来源；`worker_runs` 记录 `status`/`summary`（≤4096 UTF-8 字节）/`prUrl`/`worktreeAdapter`；`dispatch_worker` 是唯一模型入口，状态由 `listWorkerRuns` 与投影读取。
- **任务投影（A1）**：`todo/write` → ISS Timeline `bots/step`（`sourceId={sessionId}:{writeSeq}:{index}`）、Worker 终态 → `bots/report`（`sourceId={workerRunId}:{terminalSeq}`），经 Matter `matterIssues/appendBotTimeline` 写 `activity` 行；`matter_intents` 记录幂等与退避重试（`timeline_payload_<intentId>`），失败不阻塞 Worker 结算与 BotWake；读侧复用 `matterIssues/getActivity` 与 `timeline_entry` 重建。
- **观察与清理**：`dsh-bots-usage` 与 `dsh-bots-worker` 为 host-only 会话投影（无 wire）；`BotAutomations.runCleanup` 按 `Config.retention` 清理过期 `idempotency_keys`、`sent`/`dead` `mail_outbox`、终态 `worker_runs` 与 `bot_events`，不清理规则行、活跃 Worker、`ctx.schedule` 历史与冻结旧目录；`dshBots/changed` 只发 ids/scope/revision。

## 5. Remote 契约

`dshBots` 为 owner-only Typert Remote（每个方法首行 `requireOwner()`，非 owner 返回 `bots/forbidden`），方法表与 DTO 以 [v1 规格 §3.1](../../.agents/specs/2026-12-26-matter-bots-v1-spec.md) 和 `src/shared/remote-types.ts` 为准；本 README 不复制第二份目录。当前方法集：`subscribeChanges`（流）、`getBotsSnapshot`、`getBot`、`createBot`、`updateBot`、`ensureHomeSession`、`archiveBot`、`restoreBot`、`listWorkerRuns`、`assignIssue`、`setIssueStatus`、`addIssueComment`、`listIssueIntents`、`listIssueStates`、`answerAsk`、`retryOutbox`、`listAutomations`、`getAutomation`、`createAutomation`、`updateAutomation`、`deleteAutomation`、`runAutomation`、`listChannelLinks`。`listIssueStates` 读 Matter `listBotStates`（limit 100，保持 Matter 顺序；Matter 未配置返回空数组）并组装 `IssueSecondaryStateDto`：`botId/botName` 回退顺序固定为「① `actorId` 形如 `dsh:<sessionId>` 时按 `bots.homeSessionId`/`legacyHomeSessionId` 匹配 Bot → ② 该 issue 最近一条 `worker_runs` 的 `botId` → ③ `ask.askedBy` 匹配 Bot id 或 name → ④ 都找不到时均为空串」；`worker` 只取该 issue 最近一条**非终态** `worker_runs`（`queued|starting|running|waiting` → `{workerRunId, status, startedAt?, prUrl?, issueId}`），终态（`succeeded|failed|canceled|dead`）不带该字段；`since` 取 Matter 的 `since ?? ask?.askedAt ?? 0`；`answerAsk` 调 Matter `answerAsk` 并在成功回答后 `wake.enqueue({kind:'question-answered', idempotencyKey:'answer:<issueId>:<askId>:<answeredAt>'})`（`answeredAt` 缺失时回退本轮 `ask.askedAt`，再缺省回退 `answer:<issueId>:<askId>`；同一 `requestId` 重放与 `ask-already-answered` 键不变，复用 `askId` 后的第二次回答得到新键与新唤醒）唤醒该 Bot（唤醒失败只记日志，不阻塞返回；Matter 未配置返回 `{ok:false, code:'matter-unavailable'}`，无 `issueId` 等为 `bots/invalid`）。写方法带 `requestId` 幂等（结果缓存 `idempotency_keys`）与 `expectedRev`/`baseRev` 乐观锁；错误码 `bots/*` 见 `src/shared/error-codes.ts`（`bots/blocker-in-matter` 与 `bots/removed` 为保留未用的历史错误码）。客户端按 `code` 路由错误、不解析 `message`；刷新以 `subscribeChanges` 流为主、`focus`/`visibilitychange`/`online` 为辅，无定时轮询。生成物 `lib/typert.host.*` / `lib/typert.remote-client.*` 由 `scripts/generate-typert.mjs` 产出，不手改。

## 6. 存储与迁移

- `dsh_bots` 域：`version: 5`、`compatibleVersions: [1, 2, 3, 4]`、`layout: 'per-record'`；声明 13 张现役表（`bots`、`bot_events`、`bot_links`、`event_cursors`、`mail_outbox`、`delivery_slots`、`scheduler_jobs`、`worker_runs`、`group_rooms`、`automations`、`matter_intents`、`idempotency_keys`、`bot_shares` 预留未启用）。迁移矩阵见 [v1 规格 §2](../../.agents/specs/2026-12-26-matter-bots-v1-spec.md)，变更记录见 [持久化历史](../../docs/persistence-changes/README.md)。
- 旧表（`activity_*`、`group_messages`、`group_requests`、`group_matter_links`、`counters`、`worktrees`）声明已删除；旧目录原样保留在 `<storages>/dsh_bots/<table>/` 作冻结归档，域打开不读不删。
- `scripts/migrate-v1.mjs --source <dsh_bots-dir> [--target <dir>] [--report <dir>] [--backup <dir>] [--apply --yes] [--json] [--create-home-sessions]`：默认只读 dry-run（逐表计数、坏行、Bot/旧 Home 清单、未消费 outbox/worker/intent、可生成 `bot_links`、旧 webhook/schedule 目标、worktrees 清单）；`--apply --yes` 先备份、只写目标表、已有 v2 文件跳过（幂等）、不删旧目录、不重放未消费项、不原地改旧 Home。冻结导出文件：`activity-export.jsonl`、`groups-export.jsonl`、`automations-export.jsonl`（`webhookSecretHash` 脱敏）、`outbox-export.jsonl`、`worktrees-export.json`、`migration-report.{json,md}`。

## 7. UI 与官方 `ui-sidebar` 两列

- 默认 `DSH_BOTS_SIDEBAR_SHELL` 非 `official` 时：`cordis.patch.yml` 定点停用官方 `ui-sidebar` 与 `ui-layout` 两行，并 `insert` 本地 fork 行 `ui-sidebar-two-column`（`fork/ui-sidebar/`，包 `@matter/ui-sidebar-two-column`）与 `ui-layout-two-column`（`fork/ui-layout/`，包名与 client 模块 id 保持官方 `@deepseek-ai/dsh-client-ui-layout`，所有 `dsh.client.inject` 消费者、boot graph 行与 `ctx.layout` 无需改动）。两列壳渲染 56px rail 图标列 + 右列（默认 224px；拖拽 264–420；折叠只留 rail；<768 抽屉内两列；`prefers-reduced-motion` 关闭过渡），并沿用官方 `sidebar.*` 子槽位与 `sidebar`/`shell.leading` 占据契约，另声明 fork 专属 keyed 子槽 `sidebar.rail.list`。
- **无二级列表 → rail-only 56px（像 Orca）**：`hasRailList` 由运行时 slots 决定（`activePanelId === null` 对话，或 `ctx.slots.entries('sidebar.rail.list')` 存在 `options.key === activePanelId` 的 keyed 条目，不写死白名单）。`railOnly = sidebarOccupied && !sidebarCollapsed && !drawer && !hasRailList`：命中时 layout 把第一列直接设为 56px（`computeColumns(…, railOnly)` 跳过 264–420 clamp）、不渲染拖拽 handle，sidebar fork 渲染仅 rail（`data-two-column-root` + `data-two-column-rail-only="true"`、`data-two-column-wide="false"`，不渲染 `[data-two-column-list]` 与空态）、主区左缘 = rail 右缘（x=56）。有二级但数据为空（如工单 0 条）仍是两列（列表自带加载/空/错态）。切换入口走官方 grid track 过渡；`layoutInfo.sidebar` 与 `localStorage['dsh.layout.widths']` 的偏好不被 rail-only 改写，切回有二级面板时恢复。rail-only 只对常显展开侧栏生效：窄屏自动折叠（<1024）与 drawer（<768）保持官方行为。
- **rail 底部账户入口 + 「…」贴住最后一级图标**：折叠 / rail-only / 展开两列三态都在 rail 底部渲染 `railFoot`（`data-rail-foot`）：`sidebar.footer.action`（`wide:false`）+ `sidebar.settings`（`wide:false`，官方 `AccountMenu` 折叠形态：36×36 按钮 + 24px 头像，点击弹账户菜单，姓名在菜单/可访问名称里）；展开两列时第二列底部不再渲染账户/设置区（`footArea` 已删，列表滚动区自然延伸到底，同一时刻 `sidebar.settings` 只在 rail 渲染一次）。「…」更多菜单（`data-rail-more`）紧随最后一个一级 rail 图标（沿用 rail 12px gap），其后才是 `railSpacer`（`min-height:8px`）与 `railFoot`；rail-only / 折叠态的 `railNewSession` 放在「…」之后，不夹在最后一级图标与 More 之间；Tab 顺序随 DOM：一级图标 → More →（新会话）→ 底部账户。rail 几何（56px 宽、10px 左右 padding、36×36 按钮、12px gap）不变。
- Bots 客户端只注册公开槽位：`sidebar.panellist`（`dsh-bots`，order 12）、`sidebar.panellist.trailing`（同 id，needs-you）、`main[key=dsh-bots]`（Bots 面板：列表/内联详情/新建/频道映射 tab）、`sidebar.rail.list[key=dsh-bots]`（右列 Bots 列表）、locale 与 ui-matter 的 `matterDetailBlocks` 只读块 `dsh-bots/workers`。看板复用 `matter-issues`/`matter-projects` 面板，群聊复用 `agent-channels` 面板。
- **官方回退**：`DSH_BOTS_SIDEBAR_SHELL=official` 恢复官方一列侧栏（fork 行停用）；回退不恢复自绘壳（R6 已删除 `shell/*`、`primitives/*`、`sidebar.css`、`sidebar-model.ts` 与旧 `ui-sidebar disabled` patch）。隔离验证见 [R6 报告](audit-2026-12-28-r6-report.md)。
- **Bots 面板行为（item 164 ② 目标形态）**：`main[key=dsh-bots]` 默认是选中 Bot 的 Home 对话——44px 顶栏（头像、Bot 名、已暂停/在跑 N/待你拍板 N、⋯）+ 内嵌 `conversation.content`（`variant:'embedded'`，`hero:false`，经 item 161 已合入的 `BotChatView.tsx` / `BotHomeChat.tsx`：`dsh-bots.chat` session 子槽 + `sessions.retain(sessionId,{source:'botsPanelChat'})` + `SessionProvider`；`BotsPanel.tsx` 在 `view='chat'` 时挂载并传入自己的 44px header（`header` prop，null 时组件用自带标题栏），不出现「选择一个工作区开始」）。主区另有两个整页面板：**等我拍板**（`NeedsYouPanel.tsx`，`data-bots-needs-you-panel`：问题、选项 `aria-pressed` + 推荐标 + 多选、自由文本、`data-ask-submit`、已等时间、跳工单）与 **在跑**（`RunningPanel.tsx`，`data-bots-running-panel`：状态 chip、worker 中文状态、相对开始时间、PR 外链、查看工单）；面板显示时对话保持挂载（CSS 隐藏），Back / Esc 回到对话。没有 Bot 时主区是「还没有 Bot」空态 + `data-bots-empty-create`。设置从 ⋯ / 行菜单打开 **右侧 420px 抽屉**（`BotDetail.tsx`，`role="dialog" aria-modal`，Esc/遮罩/关闭按钮，焦点陷阱并还原到 ⋯；**根页 + 子页**：根页按 Orca 顺序为顶部卡片（头像、行内改名、分享占位）+ 智能体 / 项目 / 计划 / 灵魂与记忆 / 访问权限 / 分享 / 通知 / 危险区 的 inset 分组卡片，`data-settings-screen="root|agent|permissions|computer|soul|memory|who-can-ask|skills"`，子页 Esc 先回根页并还原触发行焦点与根页滚动位置；开关 / 行内改名 / 模型 / 归档均为 `updateBot` 即时保存（`expectedRev` + `requestId`，冲突重读并提示「版本冲突，已重新读取」，失败回滚 + 行内错误/toast），无整页保存按钮；后端缺口行统一 `data-settings-gap` 禁用占位：`share`、`project`、`tidyUp`、`itemsStale`、`connectors`、`tools`、`sharing`、`notifications`×4、`delete`，子页 `permissionMode`、`soulEdit`、`memoryFiles`、`whoCanAskEdit`、`skillsEdit`；行组件见 `BotSettingsRows.tsx`）；频道映射是 ⋯ 菜单打开的覆盖层（`ChannelLinkTab.tsx`，覆盖层模式走官方 `useModalLayer`：`role=dialog aria-modal` + Tab 焦点陷阱 + Escape + 焦点还原到 ⋯；非覆盖层嵌入时不标 dialog）。右列 `BotsRailList.tsx`：整行点击=打开对话（`aria-current`，无 → 按钮），行内只留一个 28×28 「⋯」（`BotRowMenu.tsx`：设置… / 频道映射 / 归档 Bot + 二次确认，可上下键 + Esc）；摘要条 `data-bots-summary`（在跑 N / 等我拍板 N，>0 才显示，点击切面板）；搜索无结果「没有匹配的 Bot」；记住上次选中 Bot（`localStorage['matter.bots.lastSelected.v1']`）；列表只从 store 读，加载/错误/空态沿用 `role="status"`/`role="alert"`。ISS 详情只读块 `dsh-bots/workers` 经 `matterDetailBlocks` 注册（`listWorkerRuns({issueId})`：状态、attempt、summary ≤1024 字符、证据链接、打开 Worker 会话，五态）。
- **契约新读模型（v1.1）**：`BotsRemoteApi` 可选 `listIssueStates?()`（`IssueSecondaryStateDto[]`）与 `answerAsk?(request)`（`AnswerAskResultDto`）；`BotsStoreState` 增加 `issueStates / issueStatesStatus / issueStatesError / issueStatesUpdatedAt / fixtureActive`，`BotsStore.refreshIssueStates()` / `answerAsk()` 在 Remote 缺方法时不报错、保持空列表。摘要条由 `IssueSecondaryStateDto` 派生（`working` 或 worker 非终态 `queued|starting|running|waiting` 计入「在跑」；`needs_you` 且有未答 ask 计入「等我拍板」）。
- **样例层（单点可删，契约 §4）**：仅 `src/client/ui-fixture.ts` 读 `localStorage['matter.bots.uiFixture.v1'] === '1'` 并带样例内容；激活需同时满足「开关为 `'1'`」且「Remote 无 `listIssueStates`/`answerAsk`」。激活时 `BotsStore` 用样例快照（vela/linmo/验收 Bot）与 4 条 `IssueSecondaryStateDto`（ISS-201 needs_you + ask `a-1`、ISS-202 working + running + PR、ISS-203 waiting + worker waiting、ISS-204 reviewing），`answerAsk` 改内存 + `sessionStorage['matter.bots.uiFixture.answered.v1']`（重复返回 `ask-already-answered`）；右列顶部显示「样例数据 · 未接后端」小标签（`data-bots-fixture-badge`，仅 `fixtureActive` 时渲染）。`?fixtureAged=1` 让第 1 条 `askedAt` 为 3 天前（`BotsStore` 的样例分支也传 `aged`，真机带参数即可看「已等 3 天」）。接线时删除 `ui-fixture.ts`、`fixtureActive` 字段与标签、相关测试，并把 `bots-store.ts` 的两处调用换成真实 Remote。
- **与官方壳的差异**：左列 rail 固定 7 项（「对话」→ 同一 `sidebar.workspaces` 实例；`dsh-bots`/`matter-issues`/`matter-projects`/`agent-channels`/`dsh-mail`/`dsh-calendar` 为固定一级入口，另加用户 pin 的面板，按 pin 顺序；More 菜单收 `sidebar.panellist.actions`，只列未 pin 的面板），右列只做当前入口的二级列表：`sidebar.rail.list` 的 keyed 条目（`dsh-bots` 为 Bots 列表；`matter-issues`/`matter-projects` 由 `@matter/ui-matter` 注册；`dsh-mail` 由 `@matter/dsh-mail` 注册；`dsh-calendar` 由 `@matter/dsh-calendar` 注册）；未注册的入口（如 `agent-channels`、More 里的插件/模型网关/文档/成员/团队/自动化/浏览器等）不渲染二级列，只留 56px rail；用 pin 的面板行带 unpin 按钮（`panels.unpin`），pin 状态存 fork 自己的 `matter.ui-sidebar-two-column.pinnedPanels.v1`（JSON 字符串数组、按 pin 顺序，不读写官方旧 pin key），`main` keyed 面板与官方 `usePanelInfo`/`selectPanel` 语义不变。
- **macOS 玻璃侧栏**：`html[data-platform='darwin']` 下，外层 `ui-layout` 的 `AppFrame` 侧栏列绘制 `--dsw-specific-sidebar-tint` + wash 渐变（官方 `AppFrame.module.css`）；fork 跟随官方 rc.1：`.root` 与 `.rail` 透明（非 darwin 仍为 `--dsw-specific-sidebar-fill` 实色，`.rail` 保留 `border-right`），`.newSession` 用 `--dsw-specific-sidebar-glass-fill` / `-glass-hover`（折叠态 `-glass-collapsed-fill` / `-glass-collapsed-hover`；非 darwin 仍为 `--dsw-alias-button-elevated-fill` / `-floating-hover`），`.scrollFade` 在 `darwin:not([data-fullscreen])` 下 `opacity: 0`。
- **升级风险**：两个 fork 复制自 DSH `0.4.0-rc.1`：`ui-sidebar`（`SidebarRoot.tsx`、`SidebarRoot.module.css`、`HeaderLeadingControls`、`PanelIcon`、`scroll-handoff`、`panel-pins`、`locales`）与 `ui-layout`（`AppFrame.tsx`、`AppFrame.module.css`、`columns.ts`、`stores.ts`、`service.ts`、`index.ts`、`DocumentTitle.tsx`、`theme-presenter.ts`、`shortcut-locales.ts`；rail-only 改动在 `columns.ts`、`rail-only.ts`、`AppFrame.tsx`、`index.ts`）。DSH 升级时需重对两处 `fork/*/src/client/` diff（`sidebar.*` 子槽、`SidebarSectionOwnerProps`、`SidebarOwnerProps.railOnly`、`AppFrameInjected.hooks.hasRailList`、`ui-layout` 宽度常量与 `@deepseek-ai/dsh-client-store` 静态模块形状）；`fork/ui-layout` 的 bundle 必须保持 `require("@deepseek-ai/dsh-client-store")` 外部化（`scripts/build.mjs` 断言）。上游提案见 [upstream-propose-two-column-sidebar.md](docs/upstream-propose-two-column-sidebar.md)；合入后删除两个 fork 与两组 patch。样式为 CSS Modules + `--dsw-*`/`--dsh-*` token，官方组件来自 `@deepseek-ai/dsh-client-ui-primitives/client`（`scripts/build.mjs` 仅放行该官方 client 包）。
- **已知限制**：真实桌面壳（macOS hiddenInset / Windows caption）只做静态代码对齐，隔离验收为 Web 模式；`sidebar.rail.list` 是 fork 专属槽位，官方一列回退下 Bots 右列列表不出现（Bots 面板/入口仍在）。

## 8. Model Experience / Token effect / KV Cache effect

- **What the model sees**：Bot Home 会话看到原生 `AGENTS.md` 指令与按 Bot 家目录发现的 `skills/`（`ctx.skills.registerProvider` provider `dsh-bots-home`）；`SOUL.md` 与 `MEMORY.md` 只经 `systemPrompt.context` + 一次 `agent.inject()` 提供有界摘要（SOUL 首段 ≤300 字符、MEMORY 索引 ≤1200 字符/24 条、总 ≤2048 字节），全文不入系统提示。Bot 域工具：`dispatch_worker` 与 `ask_owner`/`set_state`/`read_answer`。
- **Token effect**：R1 测量记录见 [R1 报告](audit-2026-12-26-r1-report.md)；Bot Home 会话比旧 17 工具方案少约 1000 tools tokens，普通会话少约 4400（在 R1 单工具快照上再增 `ask_owner`/`set_state`/`read_answer` 3 个工具）；`<bot-context>` 有界摘要替代 SOUL/MEMORY 全文，首轮 token 不随记忆增长（[R2 报告](audit-2026-12-26-r2-report.md)）。任务面板与 ISS 详情由 ui-matter 呈现，不向 Bots 会话注入额外提示。
- **KV Cache effect**：系统提示前缀稳定（`<bot-context>` 仅在需要时一次性注入，不随每回合变化）；本插件不修改其它会话的提示词前缀。

## 9. Known Limitations

- **实验性能力降级**：本机 Worker 工作树优先 `ctx.worktrees`（`@deepseek-ai/dsh-experimental-worktree`，仅本机；缺失/被拒时 `WorktreeManager` 缺口适配器，标 `worktree-adapter`，不写表）；`ctx.webhookRuntime`（`@deepseek-ai/dsh-webhook`）未随 rc.1 打包，未挂载时 Automation 事件薄入口退化为 Matter Channel 事件源（`webhook-runtime-unavailable`）；`dsh-timeline` 不默认，Timeline step 来自 `todo/write`+`todos` 投影。
- **`ctx.schedule` 边界**：Host 必须运行、投递无重试队列、最小投递间隔 60 秒、委派子代理不能调用 `schedule_*`；缺失时 schedule 规则只读不可改/删/运行（`bots/not-ready`，`schedule-unavailable`）。
- **远程 / SSH（P1）**：`execHost` 默认禁用，远程 Worker/工作树只经 `WorktreeManager` + exec-host，不在 v1 验收；`paired computers` 为 P2。
- **P1/P2 未纳入项**（决策见 [R6 报告](audit-2026-12-28-r6-report.md) §「P1/P2 候选决策表」）：Look around、Memory tidy-up、connectors（Slack/GitHub/Linear 等）、shares L3（`bot_shares` 声明保留未启用）、完整房间回合、Automation 高级面板、worktree 高级能力、拖拽改状态（P2）、`getSessionReviews`/`getSessionTimeline` 真实源。
- **真实 CHN-2 worker 凭据遗留**：`channel.work` 只发给 worker 身份，requester 不能同时是 assignee，真实 `accept/complete` 需测试频道与凭据配置；R5 用隔离 loopback Matter/fake 频道验证，真实链路未验收。
- **Bots 计数**：`BotCountsDto` 只由 `worker_runs` 派生 `runningWorkers`，`needsYou/waiting/inProgress/total` 固定 0（任务/活动真相在 Matter）；`Matter` 不可达时 ISS 详情块与面板显示只读错误态并重试，不伪造数据。
- **迁移**：`--create-home-sessions` 暂不自动创建 Home 会话（首次打开/`ensureHomeSession` 触发）；`matter_intents` 旧 `pending` 行（无 `issueId`/`requestId`）不重放。
- **真实模型 / 真实 Matter 验收**：各阶段用隔离 profile、loopback fake 与 fixture 适配器验证；R4 真实模型回合与 R3/R5 真实 Matter 闭环仅在批准过的隔离 fixture 中执行，本次 #186 收尾未运行真实模型、未触碰真实 `~/.dsh/profiles` 或生产 Matter。

## 10. 构建、测试与门禁

```sh
npm ci                                    # 全新环境安装（.npmrc 已启用 legacy-peer-deps；rc.1 依赖）
npm run check                             # build && typecheck && test
npm run build                             # Typert 生成 + tsc host + esbuild client + fork
npm run generate:typert
npm run typecheck                         # tsc --noEmit -p tsconfig.test.json（含 src/client TSX）
npm test                                  # node --import tsx --import ./test/client-hooks.mjs --test test/*.test.ts test/*.test.tsx
```

- 测试文件位于 `test/`（当前 296 个 `node:test` 用例：host 服务、Worker/Dispatch、Matter 桥与 Timeline 投影、Automation/清理、迁移脚本、domain 兼容、客户端 store/model/jsdom 组件/两列槽位/pin 持久化/构建产物）。
- UI 门禁：`PACKAGES_ROOT=plugins pnpm exec tsx scripts/verify-client-ui-i18n.ts`、`scripts/verify-css-selectors.ts`、`scripts/verify-theme-attributes.ts`（对 `plugins/dsh-bots` 保持零违规）。
- 文档门禁：`pnpm run check:docs`（`verify-md-wrap`/`verify-md-links`/`verify-doc-budgets`/`verify-doc-refs` 等）；`git diff --check`。
- 隔离真实环境验收（隔离 `HOME`/`DSH_HOME`/profile/loopback fake + headless Chrome）的复现入口在各证据目录 `audit-evidence-*/scripts/`；#186 的 domain 旧目录与迁移 dry-run 复现见 `audit-evidence-2026-12-28-186/scripts/verify-domain-legacy-dirs.mjs`。
- 依赖安装注意：本包走 npm（自带 `package-lock.json`，不在根 pnpm workspace 内）；rc.1 依赖请使用 `npm ci --registry https://registry.npmjs.org --prefer-online`。本仓根 `pnpm install` 提供根层 `@types/jsdom`（测试 typecheck 依赖根 `node_modules`）。
- 已知既有失败（非本包引入）：根 `pnpm run check:docs` 的 `verify-doc-refs` 报告 `.agents/specs/2026-12-26-matter-bots-native-redesign.md` 中 34 条指向外部 DSH 文档的断链，属基线既有、与 `plugins/dsh-bots` 无关；其余 doc-quick 门禁与 `PACKAGES_ROOT=plugins` 的 UI 门禁基线 26 条 i18n（dsh-code-explainer/dsh-mail）对 `dsh-bots` 均零新增。

## 历史证据

旧 S0–S8 实现叙事已从本 README 删除，历史记录保留在：

- [旧规格（superseded，存档）](../../.agents/specs/2026-12-24-dsh-orchestration-bot-plugin-design.md)、[原生重构调研](../../.agents/specs/2026-12-26-matter-bots-native-redesign.md)。
- 阶段报告：V0（[报告](audit-2026-12-26-v0-report.md)）、R1（[报告](audit-2026-12-26-r1-report.md)）、R2（[报告](audit-2026-12-26-r2-report.md)）、R3（[报告](audit-2026-12-27-r3-report.md)）、R4（[报告](audit-2026-12-28-r4-report.md)）、R5（[报告](audit-2026-12-28-r5-report.md)）、R6（[报告](audit-2026-12-28-r6-report.md)）、合流 PR #195（[报告](audit-2026-12-28-converge-pr195-report.md)）、#186 收尾（[报告](audit-2026-12-28-186-closeout-report.md)）与旧 S0–S8b 各报告（`audit-2026-12-26-s*.md`、`audit-2026-12-26-real-*.md`、`audit-2026-12-27-convergence-*.md`、`audit-2026-12-27-dsh-0.4.0-rc.1*.md`、`audit-2026-12-26-dsh-native-foundation-review.md`）。
- 证据目录：`audit-evidence-2026-12-26-v0/`、`audit-evidence-2026-12-26-r1/`、`…-r2/`、`…-r3/`、`…-r4/`、`…-r5/`、`…-r6/`、`audit-evidence-2026-12-27-convergence-*/`、`audit-evidence-2026-12-27-dsh-0.4.0-rc.1*/`、`audit-evidence-2026-12-28-converge-pr195/`、`audit-evidence-2026-12-28-186/` 与旧 S0–S8b 证据目录。
- 决策理由：[R1](../../.agents/notes/implemented/architecture/2026-12-27-matter-bots-r1-scoped-tools.md)、[R2](../../.agents/notes/implemented/architecture/2026-12-27-matter-bots-r2-home-access.md)、[R3](../../.agents/notes/implemented/architecture/2026-12-27-matter-bots-r3-task-fusion.md)、[R4](../../.agents/notes/implemented/architecture/2026-12-28-matter-bots-r4-worker-dispatch.md)、[R5](../../.agents/notes/implemented/architecture/2026-12-28-matter-bots-r5-agent-channel-schedule.md)、[R6](../../.agents/notes/implemented/architecture/2026-12-28-matter-bots-r6-two-column-sidebar.md)、[任务模型与两列导航](../../.agents/notes/implemented/architecture/2026-12-26-matter-bots-task-model-and-two-column-nav.md)、[#186 收尾](../../.agents/notes/implemented/architecture/2026-12-28-matter-bots-186-closeout.md)。
- 设计图与对照：[组成图](docs/bots-composition.png)（[svg](docs/bots-composition.svg)）、[内部结构图](docs/bots-internals.png)（[svg](docs/bots-internals.svg)）、[能力对照清单](docs/capability-comparison.md)。
