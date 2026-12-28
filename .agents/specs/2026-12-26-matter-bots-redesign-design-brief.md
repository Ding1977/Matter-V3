# Matter Bots 重构设计任务书（Design Brief）

- 状态：评审稿（2026-12-26，**2026-12-26 老板拍板更新**：A 组八问按推荐拍板、任务模型融合为 Matter PRJ/ISS/Timeline 一套、左侧官方导航再设计为 Orca 两列）。本单据只交付设计与实施约束；不改代码、不迁移数据、不改真实 `~/.dsh/profiles`、不重启服务。
- 基线：matter-v3 本地 `main`（2026-12-26 文档基线，含目标设计草案、DSH 原生能力审定、V0 隔离报告与证据）；DSH 只读参考源码 `/Users/dylan/projects/dsh-src`、安装版 DSH `0.4.0-alpha.1`。
- 对应：Ding1977/Matter-V3#187（本任务书），覆盖 Ding1977/Matter-V3#177–#186。
- 权威来源（本文不重复其细节）：[目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md)、[审定报告](../../plugins/dsh-bots/audit-2026-12-26-dsh-native-foundation-review.md)、[V0 报告](../../plugins/dsh-bots/audit-2026-12-26-v0-report.md)、[能力对照清单](../../plugins/dsh-bots/docs/capability-comparison.md)、[DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md)。
- 交付边界：只改本文件、[bots-target-design.md](../../plugins/dsh-bots/docs/bots-target-design.md) 与[能力对照清单](../../plugins/dsh-bots/docs/capability-comparison.md) 的相关行；不改 `plugins/dsh-bots` 源码/测试/配置、不改 `docs/**`、不碰主 worktree 在途改动。
- 范围：含任务模型融合（§2.6：Matter PRJ=项目、ISS=任务、ISS Timeline=step/报告/活动/评论，Bot/Matter/Timeline 一套）与前端 UI 设计（§8：官方 `ui-sidebar` 再设计为左侧两列导航、复用 Matter ISS/PRJ 看板、ISS 详情融合、组件落点、Remote 契约、视觉规范、已拍板 UI 项与真机验收）；前端不是附属项，与后端任务同权。

## 1. 摘要与背景

**结论：Matter Bots 的下一阶段不是继续修补 S0–S8 旧实现，而是按[目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §1–§9 在 DSH 原生机制上重做 Bot 层；任务模型统一为 Matter PRJ（项目）/ ISS（任务）/ ISS Timeline（step、报告、活动与评论）一套，Bot 只保留会话层；前端为官方 `ui-sidebar` 再设计的左侧两列导航 + 复用 Matter 看板与 ISS 详情融合。本任务书把草案、审定报告与 V0 事实落成可开工、可验收的任务分解、规则基线与交付物清单。**

- 背景：老板对挂载后旧插件的评价是「写的生搬硬套，完全不可用」；原因与修订方向见[DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md) §1 与[审定报告](../../plugins/dsh-bots/audit-2026-12-26-dsh-native-foundation-review.md)（结论是按层修订：保留 Bot 编排层，改工具装配、状态驱动与底座复用）。
- 已具备：目标设计草案（Draft，§9 已按老板拍板更新）、审定报告（Revise）、能力对照清单、V0 隔离验证报告与证据（V1–V6 通过，含 V2/V3 真实模型与真实 CHN-2 写入）；任务模型融合与 UI 再设计见 §2.6、§8。
- 目标：锁定 #177–#186 的任务分工、每阶段的文档/接口/类型/迁移/代码/测试/验收、必须遵守的 DSH 规范规则、门禁命令与发布回滚开关、任务模型融合（§2.6）与前端 UI 设计基线（§8），使任一实施 worker 只看本任务书与其链接即可开工和自检。
- 非目标：不重写目标设计（权威在草案）、不复制审定证据（权威在报告与 `audit-evidence-*`）、不替代旧规格的修订（#179 负责）、不把 DSH 实验性能力写成 v1 无条件承诺（边界见草案 §7 与调研 §2.5）。
- 本次交付：本文件（含 §2.6 任务模型融合与 §8 前端 UI 设计）、草案 §9 已拍板与任务模型小节、能力对照清单相关行；无代码、无测试、无迁移、无 profile 改动。

## 2. 已有基础（不重造）

原则：DSH 已有的底座能力直接复用，Matter 已有的通信与工单真相直接使用，只有 Bot 层确实没有等价物的部分才由 `plugins/dsh-bots` 拥有；所有权边界以[审定报告](../../plugins/dsh-bots/audit-2026-12-26-dsh-native-foundation-review.md)「Bot 层应保留的所有权」为唯一出处，能力逐项对照见[能力对照清单](../../plugins/dsh-bots/docs/capability-comparison.md)。

### 2.1 DSH 0.4 原生可复用能力

| 能力域 | 原生包 / 服务 | 本次用在哪 | 详细清单 |
|---|---|---|---|
| 会话日志与投影 | `dsh-session`、`dsh-session-store`、`dsh-session-projection`、`ctx.sessions`、`ctx.sessionProjections` | Home/Worker 会话事实、WorkerRun 与 ISS 执行子状态派生、重启恢复；`todo/write` 与 `todos` 投影作为 ISS Timeline step 的 DSH 来源（§2.6） | [DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md) §2.2 |
| System Prompt / Persona / Agent Preset | `dsh-system-prompt`、`dsh-persona`、`dsh-agent-preset`、`dsh-agent-preset-registry`、`dsh-agent-instructions` | `matter-bot` / `matter-worker` preset 声明；家目录 `AGENTS.md` 原生注入；`agent.inject` 与稳定短索引 | [DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md) §2.2、§4.2 |
| Tools 注册 / 可见性 / 管线 | `dsh-tools`、`dsh-tool-registry-native`、`ctx.tools`（`defineTool` / `register` / `restrict` / `guard`） | R1 作用域工具装配、所有权 guard、工具快照测试 | [DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md) §2.2、§4.5 |
| Subagent / Agent Teams | `dsh-subagent*`、`dsh-agent-team*`、`ctx.subagents`、`ctx.agentTeams` | 会话内临时委派与跨会话 Worker 的层区分；Team 任务板按需 | [DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md) §2.2、§4.3 |
| Schedule | `dsh-schedule`、`dsh-tool-schedule`、`dsh-client-ui-schedule`、`ctx.schedule` | Automation 的时间与投递历史唯一权威；不复制任务/历史 | [DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md) §2.3、§4.5 |
| Webhook runtime | `dsh-webhook`（实验性）、`ctx.webhookRuntime` | 外部事件薄入口候选；fire-and-forget，幂等由上游/薄入口负责 | [DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md) §2.3、§4.5 |
| IM（平台群聊 / Bots 页） | `dsh-im*`（实验性） | 对外平台群聊的可选路线；不写第二套连接器 | [DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md) §2.3、§4.3 |
| Skills | `dsh-skill`、`dsh-skill-filesystem`、`dsh-tool-skill`、`ctx.skills` | Bot 家目录 `.agents/skills` 与共享 `customSkillDirs` 的原生发现与按需加载 | [DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md) §2.2、§4.2 |
| Slots / 官方 ui-sidebar | `dsh-client-ui-slots`、`dsh-client-ui-sidebar`、`sidebar.panellist`、`main`、`ui-primitives` | R6 公开槽位上的 Bots 入口与面板；一个槽位一个声明占据者 | [DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md) §2.3、§4.4 |
| Exec Host / SSH / Worktrees | `dsh-exec-host*`、`dsh-ssh`、`ctx.execHosts`、`ctx.execHostOption`、`ctx.worktrees`（实验性） | 本机隔离工作树与远程执行的显式边界；不写远程 fs/git | [DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md) §2.4、§4.5 |
| Permission / Approval / Guard | `dsh-permission-presets`、`dsh-user-approval`、`dsh-sandbox-*`、`ctx.approval`、`ctx.tools.guard()` | 权限上限、人工审批 UI、所有权 guard；不把 preset 当安全沙箱 | [DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md) §2.4、§4.5 |
| Compaction / Goal / Plan / Todo | `dsh-compaction-*`、`dsh-goal`、`dsh-plan-mode`、`dsh-tool-todo` | 会话内执行计划与目标；`todo_write`/`todos` 投影经投影适配写入 ISS Timeline step（§2.6）；不是跨会话任务实体 | [DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md) §2.2 |
| Session Query / Token Meter / Typert / Profile-Bundle | `dsh-session-query*`、`dsh-token-meter`、`dsh-typert-*`、`dsh.bundle.patch`、`dsh.client`、`dsh-official-bundles` | 检索与只读观测、Remote 生成、profile/bundle 装配（base → web-app → `@matter/dsh-bots`） | [DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md) §2.4、§2.1 |

- 实验性与硬限制速查在[DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md) §2.5；实验组（IM、webhook、exec-host、worktree、timeline、client-ui-exec-host、tool-session-query）只能在隔离 profile 显式启用并在 §7 写明降级路径。

### 2.2 V0 已实测事实

| 步骤 | 结果 | 本次作用 | 出处 |
|---|---|---|---|
| V1 新 preset 可见 | 通过 | 证明静态 `agent-preset` 声明、`agentPresets/list`、`session/create({ agentPreset })` 与顶层会话 header 路径可用 | [V0 报告](../../plugins/dsh-bots/audit-2026-12-26-v0-report.md) V1 |
| V2/V3 模型可见 `session_send_message` 双向回复 | 通过（两次短真实模型调用） | 编排语义仍需 Bot 层拥有；真实回执、发送者身份与用量已验 | [V0 报告](../../plugins/dsh-bots/audit-2026-12-26-v0-report.md) V2/V3 |
| V4 Host 内部路径 | 通过 | `resolveAgent → createUserMessage(agent-message) → followup/steer → sessions.flush` 是 BotWake 物理投递底座；idle 唤醒与 running 的 next-step/next-turn 边界已证 | [V0 报告](../../plugins/dsh-bots/audit-2026-12-26-v0-report.md) V4 |
| V5 持久化与失败边界 | 通过 | 重启会话仍在；归档目标拒发且保持归档；subagent 目标不可用；取消不撤回已接收消息；无内置回复/等待/重试/速率限制 | [V0 报告](../../plugins/dsh-bots/audit-2026-12-26-v0-report.md) V5 |
| V6 假 Matter + `@matter/ui-agent-channel` | 通过（假 Matter 全程 + 真实 CHN-2 标记写入/读回/SSE/Bot Home） | Bot 作为 participant/requester 读写消息、Handoff、审批、usage；SSE `channel/*`/`handoff/*` 经原生路径投入 Bot Home；未建第二套 request/lease 协议 | [V0 报告](../../plugins/dsh-bots/audit-2026-12-26-v0-report.md) V6 |
| 决策门建议 | thin orchestration on top of session inbox | 通信/Worker 合同以 V0 结果锁定；Bot 层保留名册、Home、WorkerRun、outbox、路由与映射（任务/项目真相归 Matter，§2.6） | [V0 报告](../../plugins/dsh-bots/audit-2026-12-26-v0-report.md)「决策门建议」 |
| 证据与复现 | 脚本 + 输出 + 截图 + profile 快照 | 后续阶段沿用同一证据格式 | [V0 证据目录](../../plugins/dsh-bots/audit-evidence-2026-12-26-v0/README.md) |

### 2.3 Matter 侧已有

- 通信权威：[Agent Channel 子系统](../../docs/subsystems/agent-channel.md)拥有频道、只追加消息、Handoff 租约/重试/死信、审批 `APR-n`、用量账本、Webhook `WHK-n` 与 SSE；包契约见 [@matter/agent-channel](../../packages/agent/agent-channel/README.md)、[@matter/agent-channel-worker](../../packages/agent/agent-channel-worker/README.md)、[@matter/agent-channel-controller](../../packages/api/agent-channel-controller/README.md)、[@matter/ui-agent-channel](../../packages/client/ui-agent-channel/README.md)。
- 已有脚本：[scripts/agent-channel/worker.ts](../../scripts/agent-channel/worker.ts)、[host.ts](../../scripts/agent-channel/host.ts)、[edge-proxy.mjs](../../scripts/agent-channel/edge-proxy.mjs)。
- 工单/项目真相：[PM 域](../../docs/subsystems/pm.md)拥有 ISS 七态、PRJ、交付物门禁、双源文档与活动；Bots 只做绑定、受控写回与门禁映射，不复制主状态。
- MCP 与 PAT：[MCP 工具面](../../docs/subsystems/mcp.md)、[@matter/mcp](../../packages/agent/mcp/README.md)、[@matter/tool-issue](../../packages/agent/tool-issue/README.md)、[@matter/tool-project](../../packages/agent/tool-project/README.md)；凭据只以 `CredentialRef` 引用，经 `ctx.credentials.resolve` 解析。
- 身份与权限：[identity.md](../../docs/subsystems/identity.md)拥有角色×动作矩阵与令牌 scope；Bot 级访问策略不复制 Matter 角色，Matter↔Orca 互通常见 [orca-interop.md](../../docs/subsystems/orca-interop.md)。

### 2.4 现有 `plugins/dsh-bots`：保留 / 收薄 / 删除

| 处置 | 对象 | 依据 |
|---|---|---|
| 保留（Bot 会话层） | `BotRegistry` 与 Home 绑定/家目录骨架、`WorkerRun`/Dispatch 队列与适配器、Bot↔Matter member 与 Channel participant 映射、Matter 受控写回与门禁映射、owner-only `dshBots` Remote、凭据引用、可选 `exec-host` 边界、`matterBotProjection` 只读投影、任务 Timeline 投影适配器（§2.6）、既有审计证据（仅作历史证据） | [审定报告](../../plugins/dsh-bots/audit-2026-12-26-dsh-native-foundation-review.md)「Bot 层应保留的所有权」；§2.6 |
| 收薄（改基到原生） | 工具装配改 preset/Agent 作用域；WorkerRun 状态由 Host-only session projection 派生；本机工作树改 `ctx.worktrees` 或标注缺口适配器；Automation 任务/历史归 `ctx.schedule`；BotWake 只留 outbox 业务意图与 digest、物理投递用原生 API；记忆/技能接原生 instructions / skill catalog / `agent.inject`；任务/项目/评论读写改走 Matter 既有 `tool-issue`/`tool-project`/MCP 工具面；Worker 结果摘要 ≤4KiB 投影为 ISS Timeline 报告与交付物 | [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §3、§6；[能力对照清单](../../plugins/dsh-bots/docs/capability-comparison.md) 「总览结论」；§2.6 |
| 删除（R1–R6 随阶段） | 插件根 `ctx.tools.register()` + 按 `'matter'` preset 名 `restrict/guard`；协调者默认 `subagent`/`subagent_fork`；`DshAdapter` 自维护 WorkerRecord/session 事件副本、自建 `WorktreeManager` git 生命周期、与 Agent Channel 重复的 Handoff 协议；**自建 Activity/Item 域（sidecar、`item_events`、七列只读看板 `getBoard`/`getActivity`）与 `activity_*` 10 个工具**；`bot_group_*` 3 个工具（改走 Agent Channel）；绑定 Matter 的 `group_messages/group_requests/group_matter_links` 权威、`automations` 的 schedule 镜像、BotWake 重复正文；默认停用官方 `ui-sidebar` 的 patch 与自绘壳/primitives/30s 轮询 | [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §7「先删/后删清单」；§2.6 |

### 2.5 Orca 可借鉴（只作参照，不照搬）

- 可借鉴的六条规律（Bot=家目录+长期会话、Item 事件溯源与乐观版本、`steer`/`queue` 投递语义、协调者与执行者分离、成员独立会话与幂等 `requestId`、权限只收窄）与源码位置见[旧规格](2026-12-24-dsh-orchestration-bot-plugin-design.md) §3。
- 只借鉴交互与领域词表；不复制 Orca 的侧栏壳、自建状态机、内建子系统实现与文件布局（旧实现逐项翻译正是「生搬硬套」的表现，见[DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md) §1）。
- 成员页 Bot 只读投影的既有契约见[成员页 Bot/Agent 设计](2026-12-24-dsh-members-page-bot-agent-design.md)：Bot 不建 Matter 表，投影由 `dshBots` 提供；共享 L3 预留见 [S8c 预留设计](2026-12-26-matter-bots-s8c-shared-l3-reservation-design.md)（不进入 v1）。

### 2.6 任务模型融合：Matter PRJ / ISS / Timeline 与 Orca 任务、DSH 执行

**老板 2026-12-26 拍板：Matter PRJ = 项目（对标 Orca 项目/项目分组）；Matter ISS = 任务（对标 Orca Tasks / Item）；ISS 下的 Timeline = 步骤（step），即 DSH 执行过程中的 todo，并包含报告、活动与评论。Bot、Matter、Timeline 融合为一套，不再并存三套。**

- 一分权威：任务/项目状态、看板、Timeline、活动与评论的真相都在 Matter；DSH 拥有会话执行原始事实（turn/step、`todo_write`/`todos` 投影、token 用量）；Bots 只保留会话层（Bot 身份、Home、WorkerRun/Dispatch、outbox、路由与映射），不再自建 Item/Activity 域与七列看板，也不再自造 `activity_*` / `worker_*` / `bot_group_*` 工具集（处置见 §2.4）。
- 既有落点（先查后引，不造新词）：项目 `@matter/project-controller`（`ProjectDto`、`matterProjects`）、任务 `@matter/issue-controller`（`IssueDto`，七态 `backlog/todo/in_progress/in_review/done/canceled/duplicate`，`matterIssues`，`setStatus`/`setAssignees` 带 `baseRev`）、评论 `@matter/comment-controller`（`matterComments/list|create`）、活动 `activity` 表（`matterIssues/getActivity`）、会话链接 `session_link`（`(handoff_id, session_id)`，由 `agent-channel` 在 Handoff complete/fail 写入）、UI `@matter/ui-matter`（`WorkspaceView`、`BoardView`、`TimelineView`、`IssueDetailView`、`issueDetailBuiltinBlocks`、`issueDetailSessionBlocks`、`registerDetailBlock`/`matterDetailBlocks`）。领域语义见 [PM 域](../../docs/subsystems/pm.md)、[Agent Channel](../../docs/subsystems/agent-channel.md) 与 [身份与权限](../../docs/subsystems/identity.md)。

| 模型 | 权威 | 对标 Orca | 数据/契约 |
|---|---|---|---|
| 项目 | Matter PRJ（`project-controller`） | 项目 / 项目分组 | `ProjectDto`、项目状态/里程碑/健康/成员、`matterProjects` |
| 任务 | Matter ISS（`issue-controller`） | Tasks / Item | `IssueDto`：status、priority(p0–p3/none)、type(feature/bug/task)、assignees(成员 id)、labels、startDate/dueDate、parentId、项目/里程碑 |
| 步骤 step | DSH Session log/`sessionProjections`（原始事实）→ Matter ISS Timeline（投影） | 子任务 / 步骤 | `todo_write` 的 `TodoItem`（`content` + `status: pending\|in_progress\|completed`，整表替换、last-wins）、`dsh-timeline` 任务树（`pending/active/paused/blocked/done/retired`，含 `history`） |
| 报告 | 会话结果摘要 + ISS 交付物 | 任务结果/摘要 | Worker result `summary`（`WORKER_SUMMARY_MAX_BYTES` 4KiB）、`dsh-timeline` report（`progress`/`uncertainties`/`userActions`）、ISS 交付物链接 |
| 活动 | Matter `activity` | 活动流 | `matterIssues/getActivity`（含 `comment/created` → `kind: "comment"`） |
| 评论 | Matter `comment`（`comment-controller`） | 评论 | `matterComments/list|create`；`ui-matter` 活动块底部已有 `ActivityCommentComposer` |
| 会话链接/评审 | DSH Session + Matter `session_link` | 关联会话 | `IssueSessionsBlock` 读 `matterIssues/getSessions`；评审经 `openSessionResource` 打开官方 changes-review |
| Bot 在任务里的角色 | Matter 成员 / `assignee` / Channel participant | Agent 成员 | `member(kind=agent)`、`IssueDto.assignees`（`setAssignees` 传成员 id）、channel participant；Bot 身份不改 Matter 角色 |

**分工与不再保留的东西**：

- Bots 保留：`BotRegistry`/Bot 身份与 Home 绑定、`WorkerRun`/Dispatch（队列、租约、重试、预算、adapter）、`outbox`/wake 业务意图、Bot↔Matter member、Worker↔Issue 的 sessionId/workerRunId 关联、受控写回与门禁映射；只读投影 `matterBotProjection`（给 ui-matter 成员页）。
- Bots 删除：Activity/Item 域与 sidecar、`item_events`、七列只读看板（`planned/in_progress/waiting/needs_you/in_review/done/archived`）、`getBoard`/`getActivity` 自建读模型、`activity_*` 工具（10 个）、`bot_group_*` 工具（3 个，改走 Agent Channel）与 `worker_*` 四工具集（跨会话派工收敛为 Bot Home 作用域内的单一 dispatch 入口，R4 定稿）。
- 任务/项目读写：Bot 协调者直接使用 Matter 既有工具面（`@matter/tool-issue`、`@matter/tool-project`、MCP `matter_issue`/`matter_project`/`matter_timeline`/`matter_comment`），Bots 不再在工具层重建任务状态机。

**DSH 执行 → Timeline step 的投影映射（R3 交付，写入方 = Bots 的投影适配器）**：

| DSH 事件/投影 | step/报告字段 | 关联与幂等键 | 写入口（#179 定稿） |
|---|---|---|---|
| `todo/write`（每次整表快照） | step 标题 = `content`；状态 `pending→pending`、`in_progress→active`、`completed→done`；`blocked` 仅来自 `dsh-timeline` 任务树或 Worker 失败摘要 | `sessionId`、`workerRunId`、`turn`、写入事件 `seq`、条目序号；`source_kind="dsh-todo"`、`source_id="{sessionId}:{writeSeq}:{index}"`；同 write 重放幂等、新 write 覆盖旧列表（last-wins） | Matter Timeline 写入口未存在于当前 controller：候选为扩 `issue-controller` 的 Timeline step 写入（写 `activity` 行或允许非 `activity` 的 `source_kind`），或经 `session_link` + `getSessionTimeline` 读时投影；#179 二选一，见 §7.3 |
| `turn/start`/`turn/end`、`step/start`/`step/end` | step 时间、耗时、轮次上下文；报告条目的时间范围 | `sessionId`、`turn`、`step` | 同上；不写 transcript |
| Worker 结束结果（`WorkerRun` 终态 `summary`） | 报告摘要 ≤4KiB；证据/PR/交付物链接分别落 ISS links/交付物与 Timeline 报告条目 | `workerRunId`、`sessionId`、`handoffId` | R3 写 Timeline 报告 + ISS 交付物/结果评论；超限按 UTF-8 截断并保留回链 |
| `dsh-timeline` 任务树/报告（可选实验 bundle） | 任务树节点（含嵌套、`history`）与 report（`progress`/`uncertainties`/`userActions`） | 树/任务/report id + `sessionId` | 可选数据源：启用时优先于 todo 投影；未启用时退回 `todos` 投影 |
| `sessionStats`、`tokenUsage`、`tokenMeter` | 不进 step；作为 Bots 详情块的 usage 只读展示（归属 Bot/ISS/WorkerRun） | `sessionId` | 不写 Matter，读原生投影/账本 |
| Matter `comment`/`activity` 写入 | 活动与评论直接落现有域，不复制进 step | `commentId`、活动 `seq` | 复用 `matterComments/create` 与 `matterIssues/getActivity` |

- 说明：DSH `todos` 投影在下一 `turn/start` 清空，历史 step 必须由 session log 的 `todo/write` 事件折叠得到；Matter `timeline_entry` 当前是「从 `activity` 重建」的投影（`rebuildTimeline` 会 `clearWorkspace` 后重放 `activity`），step/报告若写入 `timeline_entry` 必须与重建策略一致（写 `activity` 或在重建中保留非 `activity` 来源），这是 #179 必须明确的写入口。

**融合数据流（Bot、Matter、Timeline 一套）**：

```mermaid
flowchart LR
  subgraph DSH["DSH 会话层（原始执行事实）"]
    H["Bot Home 会话"]
    W["Worker 顶层会话"]
    P["session log / sessionProjections<br/>todos · turn/step · sessionStats · tokenUsage"]
    W --> P
  end
  subgraph MATTER["Matter 真相层（唯一权威）"]
    PRJ["PRJ 项目"]
    ISS["ISS 任务<br/>status · assignee · labels · due"]
    TL["ISS Timeline<br/>step · 报告"]
    ACT["活动 + 评论"]
    PRJ --> ISS
    ISS --> TL
    ISS --> ACT
  end
  B["Bots 会话层<br/>BotRegistry · Home · WorkerRun/Dispatch · outbox · 路由"]
  H --> B
  B -->|"dispatch · sessionId/workerRunId"| W
  P -->|"R3 投影适配（幂等 sourceId）"| TL
  ISS -->|"issue/project 事件 → Wake"| B
  TL --> UI["@matter/ui-matter ISS 详情<br/>属性 · 正文 · 交付物 · Timeline · 活动评论 · Sessions · Review · Bots 块"]
  ACT --> UI
  UI -->|"setStatus / setAssignees / 评论（baseRev）"| ISS
  UI --> ACT
```

**ISS 详情页信息架构（复用 ui-matter 现有 detail 块控制器；R3 融合后）**：

| 顺序 | 块 | 现有落点 | Bots/融合职责 |
|---|---|---|---|
| 10 | 属性 | `issueDetailBuiltinBlocks` id `properties`（`IssuePropertiesBlock`） | 负责人显示 Bot（Matter 成员）；状态/优先级/截止/标签等写走 Matter `baseRev` |
| 20 | 正文 | id `body`（`IssueBodyEditor`） | 原样，默认激活块 |
| 30 | 交付物与引用 | `references` 块（order 60）+ 交付物 links | 报告交付物/PR/文档链接落此处与 Timeline 报告条目 |
| 35 | Sessions | `issueDetailSessionBlocks` id `sessions`（`IssueSessionsBlock`，真实读 `matterIssues/getSessions`） | Worker 子行（WorkerRun 状态）、证据、usage 并入此块或 Bots 追加块 |
| 40 | Review | id `review`（`IssueReviewBlock`，`openSessionResource`；真实源 `getSessionReviews` 待 #179 接通） | 复用官方 changes-review 资源，不自绘 diff |
| 45 | 活动与评论 | id `activity`（`IssueActivityBlock` + `ActivityCommentComposer`） | 复用 Matter 活动流与评论框；不建第二套评论 |
| 50 | Timeline | id `timeline`（`IssueTimelineBlock`，读 `SessionTimelineDto.tasks`；真实源 `getSessionTimeline` 待 #179 接通）→ R3 升级为 ISS Timeline | 显示 step（todo）与报告；按 session 分组、状态点、报告摘要；与活动/评论并列不重复 |
| 插件 | Bots 块 | `registerDetailBlock` / `matterDetailBlocks` Cordis 服务（`detail/registry.ts`） | id 用 `dsh-bots/<name>`（如 `dsh-bots/workers`）：assignee Bot、Worker 子行、证据、usage；只读；不覆盖内置 id |

- 融合原则：Timeline 嵌入 ISS 详情成为其一个块（不做独立顶层页；ISS 列表的 `timeline` 视图类型 `TimelineView` 仍是独立时间轴视图，保留）；活动与评论保持 Matter 现有实现；Bots 不再拥有「Item 详情」页面，只追加与 ISS/PRJ 相关的只读块。
- 与 Orca 的对照（只借用交互与词表，不复制实现）：Orca 的 Tasks/Item = Matter ISS；Orca Projects = Matter PRJ；Orca 的 worker 运行/证据/usage = Bots 的 ISS 详情块与 Sessions；Orca 的双栏导航交互见 §8.2。

## 3. DSH 设计规范与本次必须遵守的规则

规则出处分两类：matter-v3 的 [docs/AGENTS.md](../../docs/AGENTS.md)（14 层、写作规则、预算）与本仓 [core-guidelines 入口](../../docs/core-guidelines/README.md)（登记编号引用）；编号规则的正文以 DSH 仓库 `docs/core-guidelines/` 的 G/B/F/P 编号为准（只读参考 `/Users/dylan/projects/dsh-src/docs/core-guidelines/`），评审引用规则 ID（例如「violates G.2」）。

| 规范出处 | 本次落地要求 | 验收怎么查 |
|---|---|---|
| `docs/AGENTS.md` 14 层与「一个事实一个家」/ 放置速查 | 新规格放 `.agents/specs/`；决策理由进 Agent Notes（`proposed/` 用于未实现提案，`implemented/` 只用现在时）；类型定义与语义进 `docs/subsystems/`；包契约进包 README；常驻命令进根 `AGENTS.md`（1–3 行 + 归属链接）；不写故事/示例/步骤进常驻层 | 评审检查有无第二份规则；`verify-doc-refs`、`verify-md-links`、`verify-subsystem-pages`、`verify-agent-note-format`、`verify-agent-note-classification`、`verify-archived-agent-notes` |
| `docs/AGENTS.md` 写作规则与反 slop 清单 | 只写当前状态；一段一行；直接点名 actor 与事实；不写实现状态标注、手写第二份目录、推理过程、强调膨胀；`implemented/` 不用规格语 | `verify-md-wrap` 与评审；`implemented/` 笔记评审 |
| 权威与投影矩阵（[目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4；任务模型融合见 §2.6） | 每类数据一个唯一权威：任务/项目/看板/Timeline/活动与评论归 Matter ISS/PRJ/Timeline/Activity/Comment；DSH Session log/projection 拥有执行原始事实（turn/step、`todo/write`/`todos`、用量）；Matter Agent Channel 拥有跨 agent 通信；Bots `storageDomain` 只存 Bot 身份/Home/WorkerRun/outbox 会话层；时间归 `ctx.schedule`、本机工作树归 `ctx.worktrees`；禁止在插件复制会话进度、Matter 主状态、自建七列看板或 Item 域、Agent Channel 消息/请求、schedule 历史 | 类型/服务评审 + §6.3 不变量测试 + 存储表清单核对；任务模型 §2.6 的权威矩阵逐行核对 |
| G.3（每条新规则配可脚本检查的 gate） | 新增的、脚本可判定的规则同步加 `scripts/verify-*.ts`，注册到 [scripts/run-gates.ts](../../scripts/run-gates.ts)，并按 [gate-runner](../../docs/subsystems/gate-runner.md) 的 `needs`/`after` 依赖组合；需要判断的规则在 Enforcement 注明 review-only；不往既有 gate 的违规清单加条目 | `pnpm run check:docs`、`pnpm run doc-sync`、`pnpm run test:gates` 覆盖新 gate；PR 描述引用 gate 名 |
| G.4（只存状态，派生值用函数） | Bots 表只存会话层自己拥有的状态；`needsYou` 等计数、WorkerRun 进度、usage 汇总、ISS 执行子状态由函数/投影计算，不落库镜像；任务看板列与分组复用 Matter 既有分组函数（§8.2），Bots 不落库看板列；不要求模型每回合调用工具同步状态 | 评审 + 单测对派生函数做状态序列断言；契约中禁止「模型镜像状态」条款 |
| G.6（不在 infra 里实现具体业务） | DSH 包、schema、storage、UI 原语等基础设施不写 Matter/Bots 分支；Bot 业务只在 `plugins/dsh-bots` 与其 README 声明的范围内；新增/移动包或改依赖前先跑 `node default-workspace/dsh-deps.mjs impact <group/dir>` 查 1-hop | 评审 + 依赖图 1-hop 结果；`pnpm run packages` 中相关门禁 |
| G.7（外部数据在集成点转成 domain 类型） | Matter MCP/Channel/Webhook/SSE 与 Orca RPC 的字段、状态码、默认值与请求键只在适配器边界一次性映射为 Bots 域类型；域代码不解释外部状态字符串/默认值；错误按 `bots/*` 映射 | 适配器单测（fixture 进、domain 值出）；review 不放过域代码里的外部码 |
| G.8（让非法状态不可表示） | 用判别联合表达 `status × blocker`、WorkerRun 状态、Matter 绑定状态（active/trashed）、门禁结果；构造器与 parser 只产出合法变体 | 类型与 parse 单测；guard 返回判别结果；评审 |
| B.1（生命周期事件驱动，不轮询 Agent 状态） | 去掉 30s 轮询与 `whenIdle` 循环；WorkerRun/Item 派生订阅 `session/event`、session projection、`schedule/changed`、`agent/status` 等生命周期事件；清理与交付检查用 effect 持有 | 评审 + 代码检索（无轮询 timer/循环）；测试注入事件而非假时钟循环 |
| B.2（独立入口经 registry 注册） | preset 是独立 row（每个 preset 一行、`ctx.agentPresets.register()` 返回 disposer）；工具、Remote、slot、webhook 规则经各自 registry/行注册，不在单一插件 `config` 里列目录；bundle patch 只 `insert` 行，不整体重述其他 bundle 的列表 | `dsh --profile <isolated> --dump-config` 检查；评审 config schema |
| P.1（工具写进 schema description，不写 system prompt） | 单工具行为/参数/返回/失败写进 `defineTool` 的 `description` 与参数描述；系统提示只留跨工具关系与稳定短规则；工具描述与提示不重复 | 四上下文工具快照测试（Bot Home、普通 matter 会话、`matter-worker`、`standard`）；R1 首轮 prompt token 前后测量 |
| F.1（布局/动画用 CSS，不用 JS 校准） | R6 与各阶段 UI 切片用官方 slots/组件/`--dsw-*` token、容器查询与 CSS 过渡；左侧两列导航用官方 `ui-sidebar` 槽位与 token 实现（§8.2）；不写 `getBoundingClientRect`/`offsetHeight` 循环或逐帧 `requestAnimationFrame` 布局 | 评审 + 真实已认证页面亮暗/窄屏证据；`verify-client-ui-i18n`（动到 UI 文案时） |
| 一段一行（`docs/AGENTS.md` 写作规则） | `docs/**`、Agent Notes、skills 及新规格的中文段落每段物理一行；表格、列表、代码块保持原格式 | `pnpm run verify-md-wrap` |
| 链接与引用（`docs/AGENTS.md` 仓库引用；本仓另设 `verify-doc-refs`、`verify-repository-references`、`verify-public-repository-links`、`verify-concrete-terms`） | 只用相对路径链接且目标存在；不写裸 commit id（改引 tag/PR/issue）；不链 `docs/` 或 `.agents/` 中不存在的 `.md`；不使用被禁词 | `pnpm run verify-md-links`、`pnpm run doc-sync`、`pnpm run check:docs` |
| 字数预算（`docs/AGENTS.md`；清单 [scripts/doc-budgets.manifest.json](../../scripts/doc-budgets.manifest.json)） | 新增常驻文档先登记上限再写；超限按 relocate → condense → raise；`.agents/specs/` 不入 manifest，但篇幅按同目录新规格量级控制 | `pnpm run verify-doc-budgets`、`pnpm run verify-doc-budgets --list` |
| `ts` 围栏编译（`doc-typecheck`，属 `doc-sync` 聚合） | `docs/subsystems/` 与 Agent Notes 的 `ts` 围栏必须编译；粘贴类型用 `ts type-equiv`、剥离方法体的类用 `ts public-api` 并登记 manifest；`.agents/specs/` 不放未经编译检查的可编译 `ts`，类型定义落 subsystems | `pnpm run doc-sync`（含 `verify-doc-typecheck`） |
| 测试与隔离实测证据（[审定报告](../../plugins/dsh-bots/audit-2026-12-26-dsh-native-foundation-review.md)「修正后的第一优先级验收」；[V0 证据目录](../../plugins/dsh-bots/audit-evidence-2026-12-26-v0/README.md) 格式） | 每阶段用临时 `HOME`/`DSH_HOME`/隔离 Web profile/临时工作目录与 loopback fake；不触碰真实 `~/.dsh/profiles`；每 PR 产出证据目录与报告；真实模型/真实 Matter 只在老板批准后按操作手册执行 | 报告存在且判据逐项 PASS/FAIL；复现命令可跑；运行前后真实 profile 哈希一致 |
| 凭据引用与脱敏（`ctx.credentials` / `CredentialRef`；[identity.md](../../docs/subsystems/identity.md)） | Config 只存 `credentialRef`，MCP 行用 `${credential:REF}` 模板；日志/metrics/事件只带 ids/code/duration；owner-only Remote 默认拒绝；不在证据/日志/错误消息里出现令牌或正文 | 单测断言敏感字样不进日志/事件/outbox；`pnpm run hygiene` 内 `verify-no-secrets`；评审 Remote `requireOwner` |

## 4. 设计任务与交付物

以下按 Ding1977/Matter-V3#177–#186 拆解。通用格式：计划/规格落 `.agents/specs/`；包契约落包 README；类型/语义落 `docs/subsystems/`（新建页同时登记 [subsystems 索引](../../docs/subsystems/README.md)，页头按 [子系统页模板](../../docs/subsystems/README.md)）；决策理由落 Agent Notes；持久化类型变更记录落 [persistence-changes](../../docs/persistence-changes/README.md)；每 PR 附隔离证据目录与报告；数据迁移先 dry-run 报告再显式 `--apply`；草案 §7 已列的删除项随对应阶段在同一 PR 删除并同步测试与 README。

| Issue | 任务 | 必须产出的交付物（文档 / 接口·类型 / 迁移 / 代码 / 测试） | 落点 / 格式 | 依赖 | 验收 |
|---|---|---|---|---|---|
| #177 | V0 收尾 | 文档：在 [V0 报告](../../plugins/dsh-bots/audit-2026-12-26-v0-report.md) 补 V2/V3 真实模型结果与真实 CHN-2 写入/清理结论、`matterChannels`/auth 挂载缺口与 `@matter/ui-agent-channel` 0.4 engines 结论。测试：执行既有 `run-v2-v3-real-model.mjs`（需 `V0_V2V3_APPROVED=1`）；真实 CHN-2 发消息+Handoff、读回 reply/result/usage/审批、SSE 唤醒 Bot Home、写入后清理。无新表/新协议/新代码路径。 | 证据落 `audit-evidence-2026-12-26-v0/`（`v2-v3-real-model.json`、`v6-real.json`、清理记录、README 索引）；报告格式同现有 V0 报告（结论摘要表→判据→遗留→改动范围）。 | 老板批准额度、凭据引用与测试频道/assignee；#178 可并行 | 脚本断言逐项 PASS（回执、senderSessionId、对方会话日志、用量）；清理无残留；真实 profile 哈希未变；根文档门禁通过 |
| #178 | 决策拍板（已拍板） | 文档：§7.1 A 组八问按推荐拍板并记录老板 2026-12-26 意见（Worker 独立顶层会话不进名册；Agent Channel 默认权威本地仅显式降级；群聊复用 Agent Channel 频道/原生面板/读模型；本机 `ctx.worktrees`、远程 P1；connectors 等只列 P1/P2；协调者默认移除 `subagent`/`subagent_fork`；群聊与远程执行排在核心闭环后；Timeline 实验 bundle 不默认）。**任务模型融合按 §2.6：Matter PRJ=项目、ISS=任务、ISS Timeline=step/报告/活动/评论，Bot/Matter/Timeline 一套；Bots 自建 Item/Activity 与七列看板删除。** 把[目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §9 更新为已拍板结论并补任务模型小节；决策理由写入 Agent Notes `proposed/architecture/`（按 `yyyy-mm-dd-topic.md` 命名）。无代码改动。 | 草案 §9 已拍板结论表 + 任务模型小节 + Agent Note（Problem/Decision/Alternatives/Consequences）；理由不进包 README 正文。 | 可与 #177 并行；#179 前完成 | 无未决项阻塞 R1；规格与草案一致；`verify-agent-note-format`/`verify-md-links` 通过 |
| #179 | v1 规格补全 | 文档：表级迁移矩阵（旧 20 表逐表列出 R1–R6 处置、迁移脚本范围、旧 Home 会话 preset 锁定处理，含旧 Activity/Item sidecar 与 `item_events` 的退役/只读保留）；UI 切片清单（恢复官方 `ui-sidebar` 后各面板新写/改造项，含左侧两列导航再设计与 Matter 看板复用）；**任务模型规格：ISS Timeline 的写入口二选一（扩 `issue-controller` Timeline step 写入 vs `session_link` + `getSessionTimeline` 读时投影）、`source_kind/source_id` 幂等键、`timeline_entry` 重建保留策略；核实 `@matter/ui-matter` 的 `BoardView`/`groupIssuesBy` 是否从 `/client` 导出（当前 `/client` 导出 `WorkspaceView`，`BoardView`/`groupIssuesBy` 仅在源码内部，未导出则走「Bots 只提供容器/入口，由 ui-matter 呈现」退路）**；R1–R6 人日粗估与依赖；旧规格降级规则（§2.2/§4.3/§6.3/§15/§16/§17/§18 修订项与「superseded」注记）；失败/回滚策略（保留 `DSH_BOTS_SIDEBAR_SHELL=official`）；实验性能力降级（worktrees/schedule/webhook/IM/exec-host）。接口/类型：只出契约草约，类型定义归 subsystems 页。迁移：脚本规格（dry-run 默认）。 | v1 规格落 `plugins/dsh-bots/docs/`（更新草案或新增 v1 spec 并以链接互指）；旧规格顶部注记；Agent Note `proposed/architecture/`；插件 README 顶部状态段更新。 | #177 V0 结果 + #178 结论 | v1 规格 PR 评审通过；表级迁移与工作量有数字；旧文档关系写明；`verify-md-links`/`verify-md-wrap`/`verify-doc-budgets` 通过 |
| #180 | R1 工具面与预设收敛 | 代码：删除插件根全局注册 + 非 matter mask + `'matter'` 字符串 guard；Bot 域工具经 preset 插件行作用域注册，仅 Bot Home 动作在 `agent/created` 的 `agent.ctx.tools.register()`（双 effect 释放）；`ctx.tools.guard()` 只校验真实所有权；协调者默认移除 `subagent`/`subagent_fork`（或降为单独 scratch 开关，按 #178）。类型：工具输入/输出 schema 与错误码。文档：README 工具面节、Agent Note（决策）。测试：四上下文最终工具快照、guard 拒绝、错误边界；工具描述与系统提示去重；首轮 prompt token 前后测量记录。 | 代码 `plugins/dsh-bots/src/host/*tools*`、preset 行在 `cordis.patch.yml`；测量记录进当阶段报告；证据目录 `audit-evidence-2026-12-26-r1/` 与报告 `audit-2026-12-26-r1-report.md`（或复用阶段序命名）。 | #179 | 只有一套跨会话派工入口；普通会话看不到 Bot 工具；无 `'matter'` 权限字符串；快照与 token 测量留档；`cd plugins/dsh-bots && npm run check` 全绿 |
| #181 | R2 Bot & Home / Access / Context | 代码：保留 `BotRegistry`/Home；`home-dir`/`home-session` 收薄为原生 `agent-instructions`（`projectRootMarkers`）+ `skill-filesystem`/`tool-skill` + 只读 `MEMORY.md` 的 `systemPrompt.context`/`agent.inject`；whoCanAsk/成员/分享最小策略接外部入口；Home 权限/模型/preset 与暂停/归档/恢复；Bot↔Agent Channel member 绑定（按 V0）。类型：`BotRecord`、访问策略、投影 DTO 更新到 subsystems 页。迁移：#179 矩阵中的 Bot 记录/家目录转换到本阶段执行范围（不覆盖已有新文件）。文档：README、包内契约、Agent Note。测试：真实 profile 创建/修复 Home、技能发现、MEMORY 不再全文进前缀、未授权外部求助拒绝。 | 代码 `src/host/home-*.ts`、`registry.ts`、`remote.ts`/`shared` DTO；类型落 `docs/subsystems/`（新建页并登记索引）；证据目录与报告。 | #180 | 真实 profile 创建/修复 Home；技能可发现；whoCanAsk 拒绝未授权求助；隔离证据齐全；`npm run check` 绿 |
| #182 | R3 任务融合与 Matter（ISS/Timeline/看板复用） | 代码：**不再自建 Activity/Item 域与七列看板**；任务/项目状态、看板、Timeline、活动与评论真相归 Matter（`issue-controller`/`project-controller`/`comment-controller`），Bots 只做绑定、受控写回与门禁映射；项目/任务 promote/adopt、状态/评论/证据走 Matter `setStatus`/`setAssignees`（`baseRev` 乐观锁、冲突不覆盖）、`matterComments/create`、`matterIssues/getActivity`；**ISS Timeline 投影适配器：`todo/write`（`TodoItem.content/status`）与 turn/step 事件 → step，Worker 终态 `summary` ≤4KiB → 报告，按 §2.6 的 `sourceId` 幂等写入/或读时投影（#179 定稿）；活动与评论复用现有域**；Bot 身份映射为 Matter 成员/assignee/participant；WorkerRun 与 ISS 执行子状态由 DSH 投影派生；看板直接复用 Matter ISS 看板（`ui-matter` 的 `BoardView`/`groupIssuesBy`）与 PRJ 看板并细化（§8.2）。类型：绑定状态、意图与错误码、投影 DTO；持久化类型变更记入 persistence-changes；删除旧 `activity_sidecar`/`item_events` 读写与 `activity_*` 工具（保留只读导出到清理）。测试：真实 Matter 一条 ISS→Worker→step/报告→证据→done→回流；评论与活动复用；冲突不覆盖；Timeline step 幂等。 | 代码 `src/host/task-projection.ts`（新）、`matter*.ts`、`registrar.ts`（收薄）；subsystems 更新；证据目录与报告；README 更新。 | #181 | 真实 Matter 闭环完成；ISS Timeline 显示 DSH todo step 与报告；活动/评论为 Matter 既有实现；看板与真相同步；`npm run check` 绿 |
| #183 | R4 Worker / Dispatch | 代码：Worker 维持独立顶层 DSH 会话；Host-only session projection/`sessionController` 观察派生 WorkerRun 状态与重启恢复；队列/租约/重试/预算保留 Worker 域；删除自维护 WorkerRecord/session 事件副本与自建 `WorktreeManager` 主路径；本机工作树用 `ctx.worktrees`（按 #178）或标注缺口 adapter，远程走 `exec-host`；外部 Worker 走 Agent Channel Handoff/原生 provider；`worker_*` 只在 Bot Home 作用域并收敛为单一 dispatch 入口（或改走任务工具 + Bots dispatch；R1 定稿）；**Worker 会话的 `todo/write`/turn/step 与终态 summary（≤4KiB）经 R3 投影适配器写回 ISS Timeline step/报告与交付物，usage 读 DSH 投影/Token 账本不进 Timeline**。类型：WorkerRun/Adapter 契约与暂停/终态映射；迁移：`worker_runs`/`worktrees` 的保留/导出按 #179。测试：真实模型回合完整闭环（Matter 事件→Bot Wake→dispatch 独立 Worker→worktree→结果/证据/usage→ISS Timeline step/报告→Matter 交付物）；取消/重启/容量/预算；无自写 session 状态机与第二套 Handoff lease。 | 代码 `src/host/worker*.ts`、`worktree.ts`（收薄/删除）、preset 行；类型与语义落 subsystems；证据目录与报告；README/Agent Note。 | #182 + V0 结果 | 真实模型回合闭环成立；ISS Timeline 有 step 与报告；取消/重启/容量/预算通过；无第二套状态机/租约；`npm run check` 绿 |
| #184 | R5 通信/协作与 Automation/Wake 收薄 | 代码：绑定 Matter 的 Bot/房间全面改走 Agent Channel，只保留映射、房间策略与读模型，移除 `group_messages/group_requests/group_matter_links` 权威副本；群聊 UI 复用/包装 `@matter/ui-agent-channel`；Automation 只保留规则/关联，任务与历史归 `ctx.schedule`；事件/Webhook 薄入口（验签、限长、202、幂等游标，不写 `auth:'anonymous'` 自造 Bearer）；BotWake 只留 outbox 业务意图与 digest，物理投递用原生 API。类型：channel↔Bot↔Item 映射、Automation 规则 DTO。迁移：执行 #179 矩阵的 group/automations/matter_intents/mail_outbox 处置与 dry-run 报告。测试：Bot 作为 participant 真实 request/reply/handoff；一条消息一处权威；schedule 账本一份；定时/事件/失败恢复。 | 代码 `groups.ts`（收薄）、`automations.ts`、`wake.ts`、`matter*.ts`；subsystems agent-channel 更新（如有新映射类型）；证据目录与报告；README。 | #183 | 真实 request/reply/handoff；一条消息一处权威；schedule 账本一份；失败恢复通过；`npm run check` 绿 |
| #185 | R6 UI / Obs / 可选范围 | 代码：恢复官方 `ui-sidebar` 为默认并**再设计为左侧两列导航（Orca 风格，固件槽位内实现或上游提案 + profile 覆盖，§8.2）**；删除自绘壳/primitives/30s 轮询；Bots 入口/Home/看板/详情/设置全部经公开 slots + 官方组件模式；**看板复用 Matter ISS/PRJ 看板（`BoardView` + `groupIssuesBy`，#179 核实导出后；退路由 ui-matter 容器呈现），ISS 详情经 ui-matter `registerDetailBlock` 追加 Bots 只读块**；删除自绘七列看板与 Item 详情；通知/用量/审计/清理保留期；依次决定并验证 P1/P2（Look around、Memory tidy-up、远程 SSH/pair、connectors、shares L3）。类型：Client DTO/槽位注册项。迁移：按 #179 执行 UI 旧入口退役（旧 `dsh-bots-groups` 入口移除）。测试：两列导航下 Bots 页面、复用看板与 ISS 详情融合、亮暗/窄屏、已认证页面截图。 | 代码 `src/client/**`（收薄）、`cordis.patch.yml`；真实页面证据（截图+outputs）；报告；README/Agent Note。 | #184；R1–R5 的 UI 切片按阶段推进 | 默认 profile 无缝使用官方两列导航；Bots 页面真实已认证通过；ISS/PRJ 看板与详情融合无重复看板；审计/用量/清理可追溯；未纳入项有清晰降级；`npm run check` 绿 |
| #186 | 旧实现删除与文档同步 | 代码/测试：按草案 §7「先删/后删清单」逐项删除旧模块、旧测试与依赖旧行为的 fixture；文档：旧规格 §2.2/§4.3/§6.3/§15/§16/§17/§18 修订、旧规格与旧文档标 superseded、README 重写为薄插件说明、`plugins/dsh-bots/docs/` 保留组成图/内部图/能力清单/设计、Agent Note `implemented/architecture/` 记录最终决策与放弃项；每阶段 PR 附真实 profile 验收证据。 | 删除后的源码/测试；README；Agent Note；收尾报告；`git diff --check` 与链接检查。 | 随 #180–#185 推进；收尾集中完成 | 旧文档与 README 不再与新设计冲突；删除清单逐项完成；无旧 sidebar/primitive/旧表模块被加载；证据齐全 |

## 5. 阶段与顺序

```mermaid
flowchart LR
  V0["#177 V0 收尾"] --> GATE{"V0 决策门"}
  D["#178 决策拍板（已拍板）"] --> SPEC["#179 v1 规格"]
  GATE --> SPEC
  SPEC --> R1["#180 R1 工具面"]
  R1 --> R2["#181 R2 Bot/Home"]
  R2 --> R3["#182 R3 任务融合与 Matter"]
  R3 --> R4["#183 R4 Worker"]
  R4 --> R5["#184 R5 通信与 Automation"]
  R5 --> R6["#185 R6 UI/Obs（两列导航 + 复用看板）"]
  R6 --> CLEAN["#186 清理与文档同步"]
  GATE -. "失败：先修地基，不进入 R1" .-> FIX["修地基"]
```

- 任务模型融合（§2.6）跨越 #178（拍板结论）、#179（Timeline 写入口与导出核实）、#182（投影适配器与 Matter 绑定）、#183（Worker 结果写回 step/报告）、#185（ISS/PRJ 看板复用、ISS 详情融合、两列导航）；R3 不再产出 Bots 自建 Item/Activity 与七列看板。
- 阶段顺序不变：R1 工具面 → R2 Bot/Home → R3 任务融合与 Matter → R4 Worker → R5 通信与 Automation → R6 UI/Obs → #186 清理；每阶段仍独立分支与 PR。

- 决策门：V0 通过（含 V2/V3 真实模型调用与真实 CHN-2 写入，或老板明确接受相应降级）才锁定通信/Worker 合同；#179 规格据此定稿后才进入 R1；V0 失败先修预设装配/会话创建/通信配置，不进入 Bot 状态机与 UI 实现（[审定报告](../../plugins/dsh-bots/audit-2026-12-26-dsh-native-foundation-review.md) V0 决策门）。
- 并行：#177 V0 收尾与 #178 决策可并行；#178 结论与 V0 结果一起进入 #179；#186 的删除与文档同步随 #180–#185 逐阶段推进，收尾集中完成（issue 注释）。
- 串行：#179 规格评审通过后按 R1 → R2 → R3 → R4 → R5 → R6 顺序；每阶段独立分支与 PR，评审通过才进下一阶段。
- 回滚与开关：R6 完成前保留 `DSH_BOTS_SIDEBAR_SHELL=official` 作为官方侧栏回退开关（S7a 既有开关）；旧表冻结导出、不自动删除；旧 schedule 任务不静默改挂新 Home 会话；每阶段以 PR 回滚，迁移只 dry-run 报告 + 备份 + 显式 `--apply`。
- 人日与阶段范围数字由 #179 统一给出，本任务书不写第二份估算。

## 6. 验收与门禁清单

### 6.1 每次 PR 必跑门禁

| 命令 | 作用 | 适用范围 |
|---|---|---|
| `cd plugins/dsh-bots && npm run check` | `npm run build && npm run typecheck && npm test`（build + tsc + node:test 全部单测） | 动到 `plugins/dsh-bots/**` 的每个 PR |
| `pnpm run check:docs` | 11 个免构建文档门禁（md-wrap、md-links、doc-budgets、doc-refs、concrete-terms、doc-reachability、subsystem-pages、archived-agent-notes、agent-note-format、agent-note-classification、skill-invocation-metadata） | 动到 `docs/**`、`AGENTS.md`、`.agents/**`、`scripts/**` |
| `pnpm run verify-md-wrap` / `pnpm run verify-md-links` / `pnpm run verify-doc-budgets` | 单跑门禁定位问题；`verify-doc-budgets --list` 看用量 | 任一文档 PR |
| `pnpm run doc-sync` | `check:docs` + mermaid / doc-typecheck / translation-pairing / public-repository-links / repository-references / type-equiv / doc-standard 自测 | 文档收尾与 CI 必需检查 |
| `pnpm run test:gates` | 门禁自测（正例+负例）；新增 gate 必须补正负 fixture | 改动 `scripts/verify-*.ts` 或 `run-gates.ts` |
| `pnpm run hygiene` / `pnpm run packages` | 类型检查 + 代码卫生（含 `verify-no-secrets`）/ 包与架构门禁；动 `packages/**` 时另按根 `AGENTS.md` 跑 `typecheck:llm`/`test:llm` | 相应代码域 |
| `git diff --check` | 空白与冲突标记 | 每个 PR |

- 根 `verify-md-links` 的扫描模式覆盖 `README.md`、`AGENTS.md`、`docs/**/*.md`、`.agents/**/*.md` 与 `plugins/dsh-mail/**`，不含 `plugins/dsh-bots/README.md` 与 `plugins/dsh-bots/docs/**`；这两处链接由 PR 评审与阶段脚本自检（可用 `verify-md-links` 同逻辑脚本或人工核对）。
- 新增脚本可判定的规则必须同 PR 加 gate 并注册 [scripts/run-gates.ts](../../scripts/run-gates.ts)（G.3）；新建 gate 需在 `test:gates` 补正负例。

### 6.2 每 PR 隔离实测证据格式

- 证据目录：`plugins/dsh-bots/audit-evidence-2026-12-26-<阶段>/`（`README.md` 为文件索引；`outputs.txt` 逐项 PASS/FAIL；Zod/JSON 原始输出；按需 ≤8 张关键截图；`scripts/` 可复现入口）。
- 阶段报告：`plugins/dsh-bots/audit-2026-12-26-<阶段>-report.md`，结构同 [V0 报告](../../plugins/dsh-bots/audit-2026-12-26-v0-report.md)：结论摘要表（步骤｜状态｜说明）→ 判据逐项 → 遗留/未验证 → 改动范围。
- 隔离要求：临时 `HOME`、临时 `DSH_HOME`、隔离 Web profile、临时工作目录与 loopback fake；不触碰真实 `~/.dsh/profiles` 与生产 Matter；运行前后对真实 profile 的 `package.json`/`cordis.patch.yml` 做哈希校验；登录 token 脱敏为 `token=<redacted>`；结束后清理临时目录。
- 真实模型/真实 Matter 验收只在老板批准额度、凭据引用与测试通道后执行，并写明用量与清理记录；未批准项在报告「遗留」单列。

### 6.3 不变量（每阶段回归）

- 无第二套状态：权威矩阵（[目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4）逐条成立；会话、工单、消息/Handoff、schedule、worktree 均不在插件里存第二份真相。
- 无根工具 + preset 名安全判定：插件根不再全局注册 Bot 工具，不再以 `'matter'` 字符串做 guard/mask；所有权 guard 只校验 Bot Home 与资源归属。
- 无未捕获/静默降级：失败按错误码返回（`bots/not-ready`、`bots/locked`、`bots/conflict`、`bots/forbidden` 等），不抛未捕获、不静默回落本地或伪造成功。
- owner-only Remote 默认拒绝：`dshBots` 每个方法首行 `requireOwner()`，非 owner `bots/forbidden`；共享/非 owner 能力不进入 v1（S8c 预留除外）。
- 凭据只引用：Config/storage/日志/证据/错误消息不含令牌值；MCP 行用 `${credential:REF}`；日志只带 ids/code/durationMs。
- 不自建 Agent loop/会话存储/Agent Channel 协议；不把 subagent 当 Worker；不默认停用官方 `ui-sidebar`。
- 无静默迁移：旧数据不自动删除，旧 schedule 任务不自动重挂，完整迁移先 dry-run 报告再人工确认。

### 6.4 观察与成本

- 工具面：R1 测量首轮 prompt token 前后变化并留档；工具数量不是指标，工具与系统提示不重复规则（P.1）。
- Matter Agent Channel：超额/限流/审批失败/重连可观测（频道策略、`APR-n`、`WHK-n` 投递状态、SSE 游标），Bots 侧只做只读投影与对账，不建第二本账。
- 日志与 metrics：前缀按域（`dsh-bots wake`/`dsh-bots scheduler`/`dsh-bots matter`/`dsh-bots groups` 等），字段仅 ids/code/durationMs；不含消息正文、prompt、payload、密钥。
- 只读观测：用量归属优先读 DSH token/会话投影与 Agent Channel usage 账本；缺失指标保持未知，不估造、不做跨币种统一账本（草案 §4）。

## 7. 决策与风险

### 7.1 已拍板项（#178，2026-12-26 老板拍板）

下表汇总[目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §9 五问与[审定报告](../../plugins/dsh-bots/audit-2026-12-26-dsh-native-foundation-review.md)「需要拍板的决策」；**老板 2026-12-26 已按推荐拍板 A 组八问（「a，只有看板用 matter 的 iss，timeline 嵌入 iss」→ A 组八问全按推荐；看板与 UI 按新意见调整，见末两列与 §8）**，正式结论已回写草案 §9。

| # | 决策问题 | 建议（采纳） | 对 v1 的影响 | 状态 | 老板拍板注记（2026-12-26） |
|---|---|---|---|---|---|
| 1 | Worker 身份：Bot 名册成员还是 `worker_runs`/Agent Channel 执行者 | 独立顶层 DSH Worker 会话，不进 Bot 名册（审定报告决策 1） | 决定 Worker 是否带记忆/家目录与可见性；影响 R4 类型 | 已拍板（按推荐） | Worker 不进名册；任务角色映射为 ISS assignee/participant，不新建 Bot 类型 |
| 2 | Matter Agent Channel 是否 v1 必需依赖；本地无 Matter 模式 | Matter 为默认权威；本地仅显式降级，同接口最小本地 backend 不另造协议 | 决定 R4/R5 通信合同与无凭据验收 | 已拍板（按推荐） | — |
| 3 | 群聊 Room 是否直接以 Agent Channel 频道为后端、是否自建房间面板 | 复用 Agent Channel 频道、原生面板与读模型；Bots 只做映射、房间策略与读模型（审定报告「现有通信系统盘点」） | 决定 R5 删表范围与 UI 归属 | 已拍板（按推荐；与 §8.7 B1=A 一致） | 「只有看板用 matter 的 iss」不推翻群聊复用；群聊仍只留映射与跳转 |
| 4 | 是否接受实验性 `ctx.worktrees`（仅本机）为 v1 依赖；远程 Worker/SSH 是否进 v1 | 本机用原生 worktree，远程列 P1 并单独验收 exec-host/SSH 边界 | 决定 R4 缺口适配器与风险登记 | 已拍板（按推荐） | — |
| 5 | connectors / paired computers / shares L3 / Look around / Memory tidy-up 优先级 | 只列 P1/P2，不阻塞 v1 主闭环 | 决定 R6 可选范围与后续立项 | 已拍板（按推荐） | — |
| 6 | 会话内 subagent 在协调者 preset 的地位 | 协调者默认移除 `subagent`/`subagent_fork`；如需保留，单独 scratch 开关（审定报告决策 2） | 决定 R1 preset 工具面与「一套派工入口」验收 | 已拍板（按推荐） | — |
| 7 | 群聊与远程执行是否进 v1 | 排在核心 Bot/Item/Worker 闭环之后（审定报告决策 3） | 决定 R4/R5 验收项是否含真机远程 | 已拍板（按推荐） | 核心闭环按任务模型融合重写为 Bot/ISS/Worker 闭环 |
| 8 | 是否接受 Timeline 实验 bundle 作为可选依赖 | 不默认；作为可选看板另立评估（审定报告决策 4） | 决定 R6 是否允许 timeline 依赖 | 已拍板（按推荐，语义调整） | **Timeline 语义已拍板为 ISS 下的 step（DSH todo）+ 报告 + 活动 + 评论（§2.6）**；`dsh-timeline` 实验 bundle 仍不默认，只作可选数据源，不把「看板」交给实验 bundle |

- 任务模型拍板（§2.6，老板原话）：「要把任务部分明确了，我的想法是用 matter 的 iss/prj 对标 orca 的任务。timeline 是 iss 下一个层级，step」「1 可以（PRJ=项目、ISS=任务确认）；2 就是 dsh 在执行过程中的 todo。还有报告，timeline 还有活动和评论。bot、matter，timeline 要融合设计，不要搞成三套。」→ 结论：Matter PRJ=项目、ISS=任务、ISS Timeline=step（DSH todo）+ 报告 + 活动 + 评论；Bots 自建 Activity/Item 与七列看板删除。
- UI 拍板（§8.7）：「a，只有看板用 matter 的 iss，timeline 嵌入 iss」「matter 自绘壳是什么，要对官方的左侧导航栏进行再设计。参考 orca，两列设计」「matter iss 和 prj 都有看板组件 要再细化功能」→ 看板复用 Matter ISS/PRJ 看板组件并细化；左侧官方导航两列再设计；Timeline 嵌入 ISS 详情。
- 另两个待批准项不属 #178 决策且已随 V0 收尾完成：V2/V3 两次真实模型调用已执行并记录；真实 CHN-2 标记写入/读回/SSE/清理已完成（见 [V0 报告](../../plugins/dsh-bots/audit-2026-12-26-v0-report.md)）。

### 7.2 风险

| 风险 | 影响 | 缓解 / 触发 |
|---|---|---|
| DSH 0.4 仍 pre-stable，实验性能力（IM/webhook/exec-host/worktree/timeline）可能变更或撤回 | 升级回归、能力不可用 | 固定版本并只把非实验性能力当 P0 地基；实验项显式启用、隔离 profile 冒烟、§7/规格写明降级路径（调研 §2.5） |
| Agent Channel 依赖与版本/engines（`@matter/ui-agent-channel` 的 `engines.dsh` 仍停在 0.3 语义；`matterChannels` 需 storage/auth/controller 行） | profile 挂载被禁或 Remote 不可用 | #177 更新 engines 声明并验证 storage+auth+controller 挂载；真实 CHN-2 写入验收补证 |
| Matter 写入边界（baseRev 冲突、交付物门禁、PAT scope） | 冲突覆盖、权限越界、数据污染 | 幂等意图先落再写、baseRev 冲突不自动覆盖；PAT 最小 scope（`resource.view`/`issue.write`/`channel.read`/`channel.post`）；真实写入仅在测试频道并清理 |
| 自绘 UI 切回官方壳（slot 占据、主题/窄屏） | 页面损坏、与 DSH 升级强耦合 | 一个槽位一个占据者、只用公开 slots + 官方组件/token；R6 前保留 `DSH_BOTS_SIDEBAR_SHELL=official` 回滚；隔离 profile 亮暗/窄屏验证 |
| 迁移与旧 Home 会话（首轮后 preset 锁定） | 旧会话工具失效、数据丢失 | 默认新建 `matter-bot` Home 会话、旧会话只读保留；旧表冻结导出不自动删；按 #179 表级矩阵 dry-run + 备份 + 显式 apply |
| 测试隔离与真实 profile/凭据 | 污染真实环境或泄露令牌 | 临时 `HOME`/`DSH_HOME`/profile + loopback fake + 哈希校验；证据脱敏；`verify-no-secrets` |
| 工具/MCP 上下文成本 | token 膨胀、模型误选层 | MCP `toolLoading: on-demand`、四上下文工具快照、R1 首轮 token 测量；工具与提示不重复 |
| 外部 webhook 订阅与旧 automation URL 退役 | 外部调用方中断 | #179 列出旧订阅与 URL 清单并通知重注册；默认直接移除，兼容窗口需老板同意；不静默重放旧事件 |
| 旧 outbox/worker/intent 未消费项迁移 | 遗留状态不一致 | 不自动重放；导出归档报告，由新架构重新读 Matter/会话后决策 |

### 7.3 未决与依赖

- 已拍板：§7.1 A 组八问与 §2.6 任务模型、§8.7 UI 项（老板 2026-12-26）；不再阻塞 #179 与 R1。
- 待 #179 核实（不阻塞拍板）：① ISS Timeline 的写入口二选一（扩 `issue-controller` Timeline 写入 vs `session_link` + `getSessionTimeline` 读时投影）与 `timeline_entry` 重建保留策略；② `@matter/ui-matter` `/client` 是否导出 `BoardView`/`groupIssuesBy`（当前仅 `WorkspaceView` 等导出，未导出则 Bots 只提供容器/入口、由 ui-matter 呈现，或向上游 propose 导出）；③ 真实源 `getSessionReviews`/`getSessionTimeline` 尚未接通（现仅样例源）；④ 官方 `ui-sidebar` 两列再设计的实现路径（槽位内组合 vs 上游 propose）。
- 其余待核：Matter MCP 暴露的工具清单与是否已有 webhook；`SOUL.md` 文件名是否保留（还是统一 `AGENTS.md`）；远程执行是否进 P1（见[DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md) §8「未决」）。

## 8. 前端 UI 设计

**结论（2026-12-26 老板拍板更新）：前端不再由 Bots 自建七列看板/Item 详情，也不再并存自绘壳与官方壳两套导航。左侧把官方 `ui-sidebar` 再设计为 Orca 风格两列（rail 56px 图标列 + 右列 224px 列表列），官方既有入口全部收进这两列；任务看板直接复用 Matter ISS 看板（`ui-matter` 的 `BoardView`/`groupIssuesBy`）与 PRJ 看板并细化；Timeline 嵌入 ISS 详情，与活动、评论、Sessions、Review、交付物、Bots 只读块融合为一页；Bots 只新增 Bot 列表/详情、Bots 块、needs-you 角标与 Worker 子行，删除自绘壳/primitives/七列看板/Item 详情与 30s 轮询。**

### 8.1 设计原则与依据

| 依据 | 内容 | 本次落地 |
|---|---|---|
| DSH `/Users/dylan/projects/dsh-src/docs/subsystems/slots.md` | `SlotMap` 声明合并、单一占据者（One live entry owns each declaration）、`list`/`keyed`/`single`/`chain`/`hoc` 与 `root`/`session`/`session-maybe` 作用域、`ctx.slots.inject(key, cb)` 生命周期、`inject.hooks`、`usePanelInfo`/`useTheme`/`useMediaQuery`/`useMobile` 标准 prop | 只注册公开槽位；两列导航优先在官方槽位与 token 内组合实现；注册全部在 `ctx.slots.inject`/`ctx.effect` 内持有 |
| DSH `/Users/dylan/projects/dsh-src/docs/subsystems/web-client.md` 与 `packages/client/AGENTS.md` | 层级 Host → Remote → Client model → UI adapter → Conversation → Slots → React；feature 插件不 runtime import 其它 feature 插件值，只走 `import type`/Cordis 服务/slots；`PLATFORM_MODULES` 含 `ui-slots`/`ui-primitives`/`ui-dockkit`；`data-slot`/`data-plugin` 与 `verify-client-packages` | 组件不接收 Cordis `ctx`、不 import 其它插件运行时；Bots 数据只经 `dshBots` Remote 与只读投影，任务/项目/看板/评论数据经 ui-matter 的 `MatterIssueSource` 与 Matter Remote；`dsh.client.inject` 只列所需 Client 行 |
| DSH `/Users/dylan/projects/dsh-src/docs/subsystems/` 的 sidebar-right、client-resources、conversation、read-aloud、web-server、client-modules 页 | 右栏 tab 类型注册 `ctx.sidebarRightTabs` + `sidebar.right.pane.tab`、资源地址 `dsh-resource://` 与 `useResource`、Conversation Definition/View 扩展、实验 read-aloud 消息控件、HTTP 路由认证、`dsh.client` 启动图 | R6 不新增自绘右栏；ISS/Worker 详情默认在 ui-matter 详情页（右侧栏 tab 列为 P2）；业务事件如需会话内展示只走 Conversation 扩展点；本插件不注册读屏/read-aloud |
| DSH `/Users/dylan/projects/dsh-src/docs/subsystems/slots.md`、`ui-sidebar` 与 `ui-layout` README（只读参考 `/Users/dylan/projects/dsh-src/`） | 官方槽位：`sidebar.brand.mark`/`sidebar.brand.name`、`sidebar.panellist`（`id`/`order`/`label`/图标；`id` 同时对应 `main` key）、`sidebar.panellist.trailing`、`sidebar.panellist.actions`（More）、`sidebar.panel.icon`/`sidebar.panel.trailing` Factory、`sidebar.workspaces`、`sidebar.settings`、`sidebar.footer.action`、`sidebar.session.action`、`sidebar.toggle.badge`；`ui-layout` 常量 `SIDEBAR_DEFAULT=280`、`SIDEBAR_COLLAPSED=56`、`SIDEBAR_MIN=264`、`SIDEBAR_MAX=420`、`SIDEBAR_DRAWER_BREAKPOINT=768`、`SIDEBAR_AUTO_COLLAPSE=1024` | 两列再设计沿用这些槽位与常量（§8.2.1）；官方已注册入口（插件、workspace-hub、agent-channels、Automation tasks、matter-issues/projects/docs/members/teams、matter-gateway）全部收进两列，不并存两套导航 |
| DSH `/Users/dylan/projects/dsh-src/docs/` 的 web-styling、ui-radius、ui-design-review-cases 页 | 样式归属（`ui-theme` 拥有 `--dsw-*`、组件用 CSS Modules、特性样式只用 `--dsw-alias-*` 语义 token、禁字面颜色、`light-dark()`、`@media (hover: hover)`、`(pointer: coarse)` 触控、`corner-shape` 与圆角配对、菜单用 `Menu`/`MenuSurface`、`--dsw-elevation-*`、0.5px 中性描边、`focus.css` 焦点环）；整页评审基线 | 所有新样式按此执行；现有 `sidebar.css` 字面 token 用法在 R6 随自绘壳一起删除；复用 Matter 看板组件（`Branch`/`BoardView`/`groupIssuesBy` 等）保持其既有 token 与视觉 |
| DSH `/Users/dylan/projects/dsh-src/docs/core-guidelines/frontend.md` F.1 与 general 的 G.1/G.4/G.8 | 布局/动效优先 CSS 与浏览器机制（container queries、`light-dark()`、scroll-snap、transition/keyframes、`prefers-reduced-motion`）；不逐帧 rAF、不 JS 测量校准；派生值用函数（列表筛选、计数、看板列）；判别联合表达状态（空/加载/错误/陈旧/正常） | 两列折叠、看板列滚动、窄屏切换、角标计数全部 CSS/纯函数；看板分组用 Matter 既有 `groupIssuesBy`/`applyIssueView`；组件状态机用判别联合；禁止 `getBoundingClientRect`/`offsetHeight`/`ResizeObserver` 校准循环 |
| DSH `/Users/dylan/projects/dsh-src/docs/subsystems/slots.md` 与官方 `ui-primitives` README | 官方控件目录（`Button`/`IconButton`/`Input`/`Select`/`Switch`/`Checkbox`/`Chip`/`SegmentedTabs`/`Menu`/`MenuSurface`/`Tooltip`/`Toast`/`Modal`/`DisclosureRow`/`StateDot`/`TextShimmer`/`AnimatedRows`、`useModalLayer`/`focusWithoutRing`/`writeClipboard`、`icons/*`）；`Modal` 首焦点 `data-modal-autofocus`、`focusWithoutRing`、Esc/Tab 焦点管理、`--dsw-alias-toast-*` | 优先复用官方控件；插件内不再新写或保留 Menu/Tooltip/Toast/Modal/ShortcutKeys/图标等等价物；图标用官方 `Icon*OutlineRegular/Medium`（DSH 0.4 无 lucide）；看板卡片/筛选等复用 ui-matter 既有组件与 Matter token |
| 本仓 `docs/AGENTS.md` 与 §3 规则表；§2.6 任务模型融合 | 一段一行、只用相对链接；F.1/G.3/G.6/P.1；`verify-client-ui-i18n`/`verify-css-selectors`/`verify-theme-attributes`；§6 不变量；任务模型 §2.6 的权威与融合 | 见 §6.1 门禁与 §8.8 真机检查；看板与 ISS 详情不再有第二条数据/页面实现 |

- 边界：不替换 `root`、不另造第二套主题/原语/locale；两列导航必须收编官方既有导航项与工作区浏览器（§8.2.1），不是与官方并列的第三套导航；若必须在 DSH 官方 `ui-sidebar` 本身改动，按 §8.2.1「上游 propose 与本地覆盖」写明变更点、profile 覆盖与回退开关；不污染全局样式（不写 `:root`、不写 `html`/`body`/`*` 选择器、不定义全局自定义属性）；不修改其它插件 DOM；组件内不使用 iframe（除非引用官方组件自身实现）；不引入 Tailwind、组件库或状态管理库；不读/写 `body[data-ds-dark-theme]`、`html[data-ds-theme-source]` 或 `data-theme`（shell 专有）。
- 样式只用 CSS Modules 与主题 token；组件不写 `style=` 视觉声明（仅可传递组件局部自定义属性值）；hover 样式放 `@media (hover: hover)`；可点击目标在 `(pointer: coarse)` 下最小 44px；`prefers-reduced-motion: reduce` 关闭过渡与动画；暗/亮差异用 `light-dark()` 或 `useTheme` 的 `active.colorScheme`（不按 `preference` 或主题 id 分支）。
- 交互状态与可访问性：原生语义元素（`button`/`a`/`table`/标题层级），`aria-current`/选中态由官方槽位或按钮 `aria-pressed` 表达；`role="status"`（`aria-live="polite"`）承载加载/空/陈旧，`role="alert"` 承载错误；焦点可见环由主题 `focus.css`（`--dsw-focus-ring-color`/`--dsw-focus-ring-width`）提供，组件不自造 outline；Dialog 的 Esc/Tab 焦点陷阱与关闭后回焦由官方 `Modal`/`useModalLayer` 承担，初始焦点用 `data-modal-autofocus`，禁用 React `autoFocus`；折叠按钮带 `aria-expanded`。
- 键盘可达：Tab 顺序按 DOM（rail → 右列列表 → 主面板/ISS 详情内容）；列表行是按钮，Enter/Space 打开；详情/对话框 Esc 返回上一级并回焦来源；看板列容器可键盘横向滚动（原生 scroll container + `tabindex=0` 或列内按钮可达，不自定义快捷键）；不占用官方既有快捷键，不为 Bots 单设全局快捷键（新增快捷键须走 `@deepseek-ai/dsh-client-shortcuts` 并在 README 声明）。
- i18n：文案只经 `ctx.locale.register(NS, banks)`，至少 `zh` 与 `en`（跟随 DSH 的 8 语言回退）；JSX 不写可见字面文本，`title`/`placeholder`/`aria-label`/`alt` 用 `t()`；英文用 sentence case；ID/`ISS-n`/`PRJ-n`/`CHN-n` 等原样拼接不翻译。`verify-client-ui-i18n` 对 `plugins/dsh-bots/src/client` 当前零违规，R2–R6 保持。

### 8.2 左侧两列再设计与 Bots UI 信息架构

总布局：左侧官方 `ui-sidebar` 再设计为**两列**（rail 56px + 右列 224px，总宽 280px 与官方 `SIDEBAR_DEFAULT=280` 一致；拖拽范围仍按官方 264–420px，等效右列 208–364px）→ 右侧 `main`（官方 `main` keyed 槽位：`matter-issues`/`matter-projects`/`dsh-bots`/官方页面）与 ui-matter 的 ISS/PRJ 详情；不再单独设「Bots 看板」自建页面。

#### 8.2.1 左侧导航两列（参考 Orca，官方 `ui-sidebar` 槽位内再设计）

- 设计目标（老板 2026-12-26）：「要对官方的左侧导航栏进行再设计。参考 orca，两列设计」「左侧是现在菜单。右侧是参考 orca」「用 dsh 规范设计。官方的要收」。左列 rail 是顶层入口图标列（对话/Bots/看板/项目/更多…），右列是当前入口的列表列（Bot 列表 / 项目列表 / 会话列表 / 看板列表…）；官方既有入口与工作区浏览器全部收进这两列，不再保留官方一列式导航与 rail 并存的形态。
- 槽位与组件的做法（不替换 `root`、不另造第二套主题/原语）：
  - 能沿用官方槽位：`sidebar.brand.mark`/`sidebar.brand.name`（品牌行收进右列顶部）、`sidebar.panellist` list（每条 `id`/`order`/`label`/图标；`id` 仍是 `main` key）、`sidebar.panellist.trailing`（角标，展开时在右列行尾，rail 时落在图标右上角）、`sidebar.panellist.actions`（More 菜单，官方 `ui-entry-customization` 注册，保留）、`sidebar.workspaces`（工作区浏览器放右列，按 `wide` 与 `useSectionScroller` 绑定滚动）、`sidebar.settings` 与 `sidebar.footer.action`（底部设置档）、`sidebar.toggle.badge`、`sidebar.session.action`。Bots **不重声明** `sidebar.panel.icon`/`sidebar.panel.trailing` Factory，不建 `sidebar` 子槽的第二套声明。
  - 缺口与 propose：官方 `ui-sidebar` 的 `sidebar.panellist` 只把一个列表渲染成一列行，官方 `ui-workspace` 的会话树也没有「按 rail 入口切换右列内容」的入口，单靠现有公开槽位无法得到「rail 图标 + 右列按选中项变化的二级列表」。**方案（R6 落地，#179 定稿）**：优先向 DSH `ui-sidebar` 上游 propose 两列模式（例如新增可选槽位 `sidebar.rail` 或为 `sidebar.panellist` 增加 `split: 'rail' | 'list'` 模式，让 rail 与右列列表同时渲染并共用 `selectPanel`/`usePanelInfo`）；上游合入前用**本地 profile 覆盖**（隔离 profile 的 bundle patch 或本地 `ui-sidebar` 行 fork）启用，开关 `DSH_BOTS_SIDEBAR_SHELL=two-column|official`，R6 前保留 `official` 回退（§8.6 R6）。若 #179 核实上游不接受，退化为最小偏离：在官方 `sidebar` 容器内用 `sidebar.panellist` 的 `order` 分组 + 只消费官方 token 的 rail 列，并在 README 记录与官方壳的差异与升级风险。
  - 官方入口收编表（官方既有导航项如何收进两列，不再并存）：
    | 官方入口/槽位 | 收进哪一列 | 处理 |
    |---|---|---|
    | 品牌 `sidebar.brand.mark`/`name` | 右列顶部 | 保留原槽位与原 fallback；不新造品牌 |
    | 新会话 `sidebar.session.action` | 右列顶部（rail 底部快捷 + 图标） | 保留官方 HOC 与 `session/create` 权限门控 |
    | `sidebar.panellist` 官方项：`plugins`(0)、`workspace-hub`(5)、`agent-channels`(6)、`Automation tasks`(10) | rail 图标（对话/Bots/看板/项目/更多… 与 More 菜单） | 官方项按语义归组进 rail；超出首屏的进官方 `sidebar.panellist.actions` More 菜单（不丢入口） |
    | `sidebar.panellist` Matter 项：`matter-issues`(15)、`matter-projects`(16)、`matter-docs`(17)、`matter-members`(18)、`matter-teams`(19)、`matter-gateway`(20) | rail（看板/项目）或 More | 「看板」对应 `matter-issues`（ISS 看板）与 `matter-projects`（PRJ 看板）；文档/成员/团队/网关保留但不占首屏，进 More；不删除官方项 |
    | `sidebar.panellist.actions`（More） | rail 末尾「更多」 | 保留官方菜单与 unpin/pin 行为 |
    | `sidebar.workspaces`（官方 `ui-workspace` 工作区浏览器） | 右列（在对应入口下：对话 → 工作区/会话树；Bots → Bot 列表） | 保留同一实例，不重写 WorkspaceBrowser；rail 切换入口时右列内容切换，工作区浏览器状态不因切换被卸载重置 |
    | `sidebar.settings`、`sidebar.footer.action`、`sidebar.toggle.badge` | 右列底部 / rail 底部 | 保留官方触发与设置对话框；不造账户菜单 |
    | 折叠/展开（`layout.toggleSidebar`、`DSH_BOTS_SIDEBAR_SHELL=official`） | — | 折叠态收成 56px rail（右列隐藏，只留图标与角标）；展开态 rail + 224px 右列；R6 完成前 `official` 保留一列官方回退 |

- 两列线框（ASCII，1440×900 暗色/亮色同构）：

```text
┌──── rail 56px ────┬─────────── 右列 224px ──────────┬──────────────── main（官方 main 槽位）─────────────────────────┐
│ [品牌标识/切换]    │ 新建会话  ⌘N                  │ 工单看板（matter-issues）            [列表] [看板] [时间轴] [视图] │
│ ────────────────  │ ┌ 搜索（Bot / 工单 / 项目）──┐ │ ┌ 列：待办 ──  进行中 ──  评审中 ──  完成 ──┐                     │
│ 💬 对话    (选中)  │ │ ● alpha  Bot     3  2m     │ │ │ ISS-12 标题…  @bot-1  P1  …  step 3/5 │                     │
│ 🏠 Bots     ②     │ │ ● vela   Bot     1  1h     │ │ │ ISS-18 标题…  @me   P2   …  step 2/3 │                     │
│ 📋 看板           │ │ + 新建 Bot                  │ │ └──────────────────────────────────────┘                     │
│ 📁 项目           │ │ ── 频道与群聊（只读映射）── │ │  卡片字段：ISS-n · 标题 · assignee(Bot/成员) · labels · priority │
│ … 更多            │ │ ── 工作区 / 会话（官方）──   │ │            due · PR/链接 · Bot 状态 · needs-you · step 进度      │
│                   │ └────────────────────────────┘ │                                                                  │
│ ────────────────  │                                │  ISS 详情（ui-matter IssueDetailView，内联整页）                 │
│ ⚙ 设置（官方）     │                                │  [属性][正文][交付物/引用][Sessions][Review][活动/评论][Timeline][Bots] │
└───────────────────┴────────────────────────────────┴──────────────────────────────────────────────────────────────────┘
折叠：56px rail（右列隐藏）；<768px：官方抽屉（宽度沿用官方，内部同样两列，rail 可收）；<1024px：按官方自动折叠或抽屉
```

- 尺寸与响应（数值表）：

| 项 | 值 | 说明 |
|---|---|---|
| rail 宽 | 56px（`SIDEBAR_COLLAPSED`） | 图标 18–20px 居中，命中区 36×36px（coarse ≥44px），图标间距 12px |
| 右列宽 | 224px（默认）；侧栏拖拽总宽 264–420px → 右列 208–364px | 沿用 `ui-layout` 的 `SIDEBAR_MIN/MAX/DEFAULT`；不另设拖拽机制 |
| 列间距/描边 | 右列左缘 0.5px `--dsw-alias-border-l2`，rail↔右列间距 0 | 不写阴影分隔 |
| 入口行 | 展开行 32px 高；rail 行 36px 高（官方几何） | 行内边距 12px，图标↔文字 6px（官方 `--dsh-sidebar-*` 变量） |
| 折叠 | `layout.toggleSidebar` 官方命令；折叠态只留 rail；≤1024px 自动折叠；<768px 官方抽屉 | 过渡时长跟官方 `--ds-transition-duration-slow`，`prefers-reduced-motion` 关闭 |
| 窄屏 390 | 抽屉打开时占满左列（宽度 320px 或视口 80% 取小）；rail 仍 56px，右列在抽屉内 224px；`main` 单列 | `scrollWidth === innerWidth`，无横向溢出 |
| 亮/暗 | 全用 `--dsw-alias-*` / `--dsw-*` token，`light-dark()`；选中态用 `--dsw-alias-interactive-bg-active` 圆角胶囊 | 不写 hex/rgb/hsl/white/black |
| i18n | rail 可见文字收缩时只留 `aria-label`/tooltip；`label()` 随 locale 更新；右列列表标题与空态 `t()` | zh/en 成对，官方 locale 回退 |
| 键盘/aria | rail 是 `nav` + 按钮 `aria-current`；右列列表用 `role="list"`/按钮；Tab 顺序 rail → 右列 → main；Esc 关抽屉回焦 opener；右上角 needs-you 角标 `aria-hidden` 装饰 + 行按钮 accessible description | 官方 `usePanelInfo` 选中态；不自定义全局快捷键 |

- rail 图标 / 右列 / 选中态 / needs-you 角标顺序表（rail 顺序 = 官方 `order` 语义收编，非官方项不改官方 order）：

| 入口 | rail 图标 | 右列内容 | 选中态 | needs-you 角标 |
|---|---|---|---|---|
| 对话（Home/会话） | 层叠图标（对话） | 官方 `sidebar.workspaces` 工作区/会话树 | `activePanelId === null`（`selectPanel(null)`） | 会话状态点/未读由官方提供 |
| Bots | `IconAgentsOutlineRegular` | Bots 列表（Bot 名/头像/Home 会话入口/Worker 子行）+ 新建 Bot + 频道映射摘要 | `main[key=dsh-bots]`；`sidebar.panellist` `id: dsh-bots`，`order: 12` | `sidebar.panellist.trailing`：needs-you + 等待审批/回答计数（派生，0 不显示）；Bots 行右列行尾同源 |
| 看板（ISS） | `IconChecklistOutlineRegular` | ISS 看板/列表/时间轴视图的选择与保存视图（复用 ui-matter `ListToolbar`/`WorkspaceView`） | `main[key=matter-issues]`（官方 Matter 项，`order: 15`） | 无专属角标；列头计数由 ui-matter 给出 |
| 项目（PRJ） | 项目图标（官方 `ProjectsGlyph`） | PRJ 列表 + 项目看板/详情入口 | `main[key=matter-projects]`（`order: 16`） | 无 |
| 频道（Agent Channel，可选） | 频道图标（官方 `agent-channels`） | 频道列表/读模型（`@matter/ui-agent-channel`） | `main[key=agent-channels]`（`order: 6`） | 官方提供 |
| 更多 | `…`（官方 More） | 官方 `sidebar.panellist.actions` 菜单（插件/自动化任务/文档/成员/团队/网关/workspace-hub 等） | 选中项在 More 菜单内高亮 | 无 |
| 底部设置 | 官方 `sidebar.settings` | 官方设置对话框 | 打开对话框 | 无 |

- 保留官方壳回退：R6 完成前 `DSH_BOTS_SIDEBAR_SHELL=official`（S7a 既有开关）切回官方一列侧栏；R6 完成后删除自绘壳与 `sidebar.css` 字面 token，只保留两列再设计与官方回退开关（如需）。
- 与 Bots 面板的关系：`main[key=dsh-bots]` 不再有 `Items`/`ItemDetail` 自建页；Bots 面板只含 Bot 列表/详情、Bot Home 入口、频道映射与设置；任务看板与 ISS 详情由 ui-matter 的 `main[key=matter-issues]`/`matter-projects` 承担（§8.2.2–§8.2.3）。

#### 8.2.2 任务看板：复用 Matter ISS/PRJ 看板并细化（参考 Linear）

- 不再自建七列看板：v1 看板直接复用 Matter ISS 的看板组件（[`ui-matter`](../../packages/client/ui-matter/README.md) 的 `BoardView`，被 `WorkspaceView`、`ProjectIssueTabs`、`ProjectsSection` 使用）与 PRJ 看板组件（`ProjectDetailView` 的「工单」页签与 `ProjectsSection` 项目看板）；Bots 只提供入口/容器与必要的只读增强，不维护第二套看板数据与列推导。
- 复用方式：#179 核实 `@matter/ui-matter` 的 `/client` 入口当前导出 `WorkspaceView` 等而不含 `BoardView`/`groupIssuesBy`（仅源码内部 `views/BoardView.tsx` 与 `domain/index.ts` 导出）；若 #179 确认未导出，则 Bots **不 runtime import 内部文件**，退路为：Bots 仅注册侧栏入口/容器（`selectPanel('matter-issues')` 或嵌入 `WorkspaceView` 的容器）由 ui-matter 呈现看板，或向上游 propose ui-matter 导出 `BoardView`/`groupIssuesBy`（属于跨包接口变更，单独评审）；同时核实 `matterIssueSource` 的共享入口（ui-matter 的 `MatterIssueSource` 数据面）。
- 看板细化功能（参考 Linear；ISS 七态 `backlog/todo/in_progress/in_review/done/canceled/duplicate` 为默认列；PRJ 看板按项目状态/健康/负责人分组）：
  | 项 | 细化 |
  |---|---|
  | 列/分组 | ISS：默认按 status 七态（取消/重复合并收起可选）；可按 priority（p0–p3/none）、type（feature/bug/task）、assignee 分组；PRJ：按项目状态（planned/active/paused/completed/canceled）或健康/负责人分组；空列可折叠，done 列默认折叠（沿用 `groupIssuesBy` 的词汇顺序与 `showEmptyGroups`） |
  | 卡片字段 | `ISS-n` 编号、标题（单行省略 + 完整 tooltip）、assignee（Bot/成员头像胶囊 `PersonAvatar`）、labels（标签色点/胶囊）、priority（P0–P3 图标）、due（`M/D` + 逾期 tone）、PR/链接图标、Bot/Worker 状态（可选，只读）、needs-you/blocker 徽标、**step 进度条**（Timeline step 完成数/总数，如 `3/5`；无 step 不显示，不伪造 0%）；PRJ 卡片：项目 Key、icon/color、标题、里程碑、健康/进度、负责人/成员 |
  | 筛选/搜索 | 复用 ui-matter 的 `ListToolbar` + `FilterPanel`/`ProjectFilterPanel`：条件行（状态/优先级/类型/标签/标题/里程碑；PRJ 加健康/归档），全部/任一；文本搜索按编号/标题/标签（`searchIssues`）；保存视图沿用 ui-matter 既有 localStorage 视图（`matter.ui-matter.views.v1`、`matter.projects.views.v1`），不新增库表/Remote |
  | 排序/分页 | 排序沿用 `sortIssues`（priority/created/updated/due/title，方向）；分页遵循 ui-matter 现有列表（当前列表未分页，见 [PM 域](../../docs/subsystems/pm.md) 已知限制），v1 不造第二套分页；大数据量以筛选/视图收窄 |
  | 状态与 390 | 空：列内空占位「暂无工单」+ 说明；加载：骨架列；错误：`role="alert"` + 重试；陈旧：`role="status"` 横幅；390：列容器 `overflow-x: auto` 内部横向滚动、整页不横向溢出（`scrollWidth === innerWidth`） |
  | 拖拽改状态 | v1 只读列 + 详情/属性改状态（走 Matter `setStatus` + `baseRev` 乐观锁、关单门禁 `noDeliverableReason`）；拖拽到列改状态列 P2（需 `baseRev` 冲突、门禁、键盘替代；按 §8.7 B2 默认） |
  | 看板入口 | 左列 rail「看板」→ 右列视图选择（列表/看板/时间轴）→ `main[key=matter-issues]`；PRJ 看板在 `main[key=matter-projects]` 对应项目详情「工单」页签；Bots 面板不再有 `Items` tab |
  | 与 Bot 的关联 | 筛选按 assignee=Bot（Matter 成员）；卡片与详情显示 Bot 徽标（`member.kind=agent`）、Worker 子行（只读，来自 `dshBots` Remote/投影）、needs-you 派生计数；Bot 改派经 Matter `setAssignees`（成员 id），不新建任务模型 |
- 复用即保留 ui-matter 既有交互：列表行 Linear 风格（优先级 → 编号 → 状态 → 标题）、状态/优先级 v2 图标、胶囊几何、右键菜单、详情宽度档、保存视图与显示面板；Bots 只加上述只读增强（step 进度、Bot/Worker 徽标、Worker 子行、needs-you），不改 Matter 看板数据面。

#### 8.2.3 ISS 详情融合：Timeline（todo step + 报告）/ 活动 / 评论 / Sessions / Review / 交付物 / Bots

- 详情页直接复用 `ui-matter` 的 `IssueDetailView` + `DetailDisplayController` + `issueDetailBuiltinBlocks` + `issueDetailSessionBlocks`（`detail/issue-blocks.tsx`、`detail/session-blocks.tsx`），由 `registerDetailBlock`/`matterDetailBlocks`（Cordis 服务 `detail/registry.ts`）追加 Bots 只读块；不再有 Bots 自建 `ItemDetail`。
- 块顺序与融合（参考 Linear issue 详情节奏；可折叠、可经「显示」面板排序/隐藏，沿用 `DetailDisplayController`）：
  | 顺序 | 块 id | 现实现 | 融合后职责 |
  |---|---|---|---|
  | 10 | `properties` | `IssuePropertiesBlock` | Matter 属性（状态/优先级/类型/负责人含 Bot/项目/里程碑/标签/自定义属性）；写走 `baseRev` |
  | 20 | `body` | `IssueBodyEditor`（默认激活） | 标题 + 正文；Bots 不重复渲染正文 |
  | 35 | `sessions` | `issueDetailSessionBlocks` id `sessions`（`IssueSessionsBlock`，真实读 `matterIssues/getSessions`） | Worker 上报会话（sessionId/provider/workerId/handoffId/createdAt）；Bots 在此块内或追加 `dsh-bots/workers` 显示 Worker 子行、状态、证据与 usage |
  | 40 | `review` | id `review`（`IssueReviewBlock`，`openSessionResource` 打开官方 changes-review；真实源 `getSessionReviews` 待 #179 接通） | 复用官方评审，不自绘 diff |
  | 45 | `activity` | id `activity`（`IssueActivityBlock` + 底部 `ActivityCommentComposer`；`matterComments/create`） | 活动流 + 评论直接复用 Matter 现有实现（含评论框、Enter/Shift+Enter、`requestId` 重试） |
  | 50 | `timeline` | id `timeline`（`IssueTimelineBlock`，读 `SessionTimelineDto.tasks`；真实源 `getSessionTimeline` 待 #179 接通） | **ISS Timeline：DSH todo step + 报告 + 活动/评论入口（§2.6）**；按 session 分组显示 step 状态点（`pending/active/done/blocked`，映射到 `SessionTimelineTaskDto.status`）、嵌套缩进、note；报告条目显示 Worker 终态摘要 ≤4KiB 与证据/PR 链接；与活动/评论不重复正文 |
  | 60 | `references` | id `references`（`IssueReferencesBlock`） | 交付物/PR/文档引用；报告交付物同处 |
  | 插件 | `dsh-bots/workers` 等 | `registerDetailBlock`（id 以 `dsh-bots/` 命名，不覆盖内置 id） | 只读：Bot assignee、Worker 子行（`listWorkerRuns`、状态芯片、attempt、耗时、summary 截断、证据链接、打开 Worker 会话）、usage 归属（读 DSH 投影/Token 账本）；空/加载/错误按 `role="status"`/`role="alert"`；外部 Handoff 无会话时只显示状态与证据 |
- Timeline 嵌入 ISS 详情为块，不做独立顶层页；ISS 列表的 `timeline` 视图类型（`TimelineView`）作为已有时间轴视图保留；活动与评论仍由 Matter 现实现承载；Bots 的 Worker 子行/证据/usage 作为 `sessions` 块内容或 `dsh-bots/*` 插件块接入；管道与消息流不在详情页另起一套。
- 详情页状态：加载骨架、空（无 step/无报告显示既有空文案 `timelineEmpty`，不伪造）、错误 `role="alert"` + 重试、陈旧 `role="status"`；未接通真实源时对应会话块自动隐藏（现行为），#179 接通后显示真实数据。

#### 8.2.4 细化程度参考 Linear / Trae（密度、字号、圆角、动效）

- 密度与字号（沿用 §8.5 并给出看板/列表/详情的细化值）：

| 元素 | 字号/行高 | 间距/圆角 | 动效/交互 |
|---|---|---|---|
| 面板标题 | 20/28（`--dsh-content-font-size` 体系） | 顶 padding 28px，行距 16px | 无入场动画 |
| 区标题/列头 | 13/18 或 12/16（600 字重） | 列头下 8px，列间 12px | 列折叠 150ms `opacity/transform` |
| 卡片标题 | 13/18，单行省略 + tooltip | 卡片内边距 10–12px，卡片间 8px，圆角 `--dsw-radius-md`(12) | hover 只改填充 `--dsw-alias-card-fill-hover`（`@media (hover: hover)`） |
| 卡片元信息 | 12/16，`--dsw-alias-label-secondary/tertiary` | 行距 4px | 无 |
| 列表/看板行高 | 列表行 ≥32px（coarse ≥44px）；看板列宽 260–280px | 行内 pad 8–12px，圆角 `--dsw-radius-sm`(8) 胶囊 | 选中 `--dsw-alias-interactive-bg-active` |
| 状态点/图标 | 12–16px，状态色 token（`--dsw-alias-state-*`） | 点与文字 6px | 状态切换 `Transition` 150ms |
| 详情正文/评论 | 13–14/20–22；辅助 12/16 | 块间距 16–24px；卡片圆角 `--dsw-radius-md`(12) | 块折叠 `DisclosureRow`/150ms |
| 键盘 | Tab/Enter/Space 打开行，Esc 返回；看板列 `tabindex=0` 可横向滚动 | 焦点环主题 `focus.css`（2px `--dsw-focus-ring-color`） | 不新增全局快捷键 |

- 快捷操作：状态/优先级/负责人在卡片与详情均点开官方 `Menu`/`SelectMenu`（复用 ui-matter 既有 `SelectMenu`/`DatePicker`），不做自定义拖拽快捷；`Esc` 关闭弹层回焦；`/` 等快捷键不新增，沿用官方。
- 空态/错误/加载/陈旧/动效统一：空态一句状态 + 一个主操作；空/加载 `role="status"`，错误 `role="alert"`；`prefers-reduced-motion: reduce` 关闭过渡；全用官方/`ui-matter` 组件与 token，不引入外部组件库。

#### 8.2.5 区域与槽位对照（更新）

| 区域 | 槽位 / 键 | 选中与路由 | 空/加载/错误/降级 | 键盘与 aria | 亮暗与 390 窄屏 | i18n |
|---|---|---|---|---|---|---|
| 左侧 rail | 官方 `ui-sidebar` 内的 rail 区（§8.2.1；`sidebar.panellist` 项收编） | `ctx.layout.selectPanel(id)`；选中态由 `usePanelInfo`；折叠 = 官方 `toggleSidebar` | 无注册项时不渲染；`main` key 缺失时 `selectPanel` 抛错且不改选中 | rail 是 `nav`，按钮 `aria-current`，tooltip 用 `label()` | 生效于官方暗/亮 token；<768px 官方抽屉；390 无横向溢出 | `label()` 随 locale 更新 |
| 左侧右列（列表列） | 224px 列表列（官方槽位组合或 propose，见 §8.2.1） | 内容随 rail 选中项切换：对话→工作区浏览器；Bots→Bot 列表；看板/项目→视图选择；更多→官方 More 菜单 | 按各入口空/加载/错状态；不伪造入口 | 右列 `role="list"`/按钮；Tab rail → 右列 → main；Esc 关抽屉回焦 | 拖拽总宽 264–420（右列 208–364）；折叠隐藏右列 | 列表标题/空态 `t()` |
| needs-you 角标 | `sidebar.panellist.trailing`（`id: dsh-bots`，`wide`/`active`） | 派生计数（needs-you + 等待审批/回答），纯函数 `countsOf`，不落库 | 0 或未加载/出错不渲染（不显示假 0）；无交互元素 | 文本自动成为按钮描述；装饰 `aria-hidden` | 展开在右列行尾，rail 在图标右上角 | 数字 + 本地化短单位 |
| Bots 面板 | `main[key=dsh-bots]` → `BotsWorkspace`（只含 Bot 列表/详情/Home/设置/频道映射） | 内部不再有 `Items`/`ItemDetail` tab；Bot 列表选中 → `BotDetail` 内联；打开 Home 走 `openSession` | 未知视图回退 Bot 列表；Remote 不可用顶部只读横幅 + 重试，不清空缓存 | 行 `button`；`Esc` 返回；官方 `Modal` 新建 | 宽屏左列列表 + 右列详情；窄屏单列 | 文案全部 `t()` |
| Bot 详情 / 设置 | 面板内视图（`selectedBotId`） | 返回；「打开主聊天」`openSession(bot.homeSessionId)`；暂停/归档/保存走 `dshBots.*`（`expectedRev`）；新建 `createBot` | `bots/conflict` 保留草稿重读；`bots/not-found` 回列表；Home 缺失 `ensureHomeSession`；归档只读 | 官方 `Modal`/`data-modal-autofocus`/Esc 回焦；`Switch` | 预设只读；folder 只读；窄屏单列纵向 | zh/en 成对 |
| 任务看板（ISS/PRJ） | `main[key=matter-issues]` / `main[key=matter-projects]`，ui-matter `WorkspaceView`/`ProjectIssueTabs`/`ProjectsSection` 复用 `BoardView` | 视图切换/筛选/保存视图沿用 ui-matter；卡片打开 `IssueDetailView`/`ProjectDetailView` | 空列占位/骨架/`role="alert"`/陈旧横幅；`bots/not-ready` 只读横幅 | 列为 `region`+`aria-label`；卡片 `button`；列容器 `overflow-x:auto` 可 Tab | 列宽 260–280px；390 内部横向滚动不溢出；只用 token | 列名/计数/状态词来自 Matter locale 或 `t()` |
| ISS 详情融合 | `IssueDetailView` 内 `DetailDisplayController` 块（§8.2.3） | 属性/正文/交付物/Sessions/Review/活动评论/Timeline/`dsh-bots/*` 块；写走 Matter `baseRev` | 会话块无数据自动隐藏/空文案；Bots 块 `role="status"`/`role="alert"` | 块头可折叠 `aria-expanded`；评论框 Enter/Shift+Enter；`Esc` 返回 | 详情宽度档 480/720/960（现有）；390 单列 | 块标题与空/错文案 zh/en |
| Worker 子行 / Bots 块 | `sessions` 块内或 `registerDetailBlock` id `dsh-bots/workers` | 只读（`listWorkerRuns`）；有 `sessionId` 给「打开 Worker 会话」；证据链接；停止/重试仅 R4 owner Remote 后出现 | 空「暂无 Worker」；外部 Handoff 无 live 会话只显示状态/证据；加载/错误按块 | 行按钮/链接；`DisclosureRow` 折叠；状态芯片 `aria-label` | 块内嵌详情，窄屏纵向堆叠 | 状态词 zh/en |
| 频道 / Room | 右列「频道」rail 项 → `main[key=agent-channels]`（`@matter/ui-agent-channel`）；Bots 面板只留只读映射 | `selectPanel('agent-channels')`；未安装时只读映射 + 说明 | 无映射「暂无频道绑定」；未配置 Matter 显式降级说明 | 映射表语义 table；跳转普通 button | 窄屏映射表成卡片列表 | 频道/成员/跳转文案 |
| 通知/审批/问题/定时/设置 | 官方 `ui-approval`、`ui-action-cards`、`ui-schedule`、`ui-settings` | 官方页面与入口；Bots 只做 needs-you 角标与只读块 | 官方行为 | 官方组件 | 官方行为 | 官方 locale |

- 路由与选中：`main` 是 keyed 槽位，`ctx.layout.selectPanel(id)` 只按 key 选中；右列当前内容、选中 Bot、视图/筛选、对话框状态放 `src/client/ui-store.ts` 一份内存状态（不落 localStorage，不做 URL 路由）；Bots 列表详情内联并 `Esc`/返回回列表。

### 8.3 组件清单与文件落点

| 逻辑模块 / 文件（`plugins/dsh-bots/src/client/`） | 责任 | 动作（R2–R6） |
|---|---|---|
| `index.tsx` | Client apply：只注册 `sidebar.panellist`（`id: dsh-bots`，`order: 12`）、`sidebar.panellist.trailing`（同 id）、`main`（`key: dsh-bots`）、locale 字典、Bots 详情插件块（`registerDetailBlock` 或 `matterDetailBlocks` 服务，§8.2.3）；inject 只列 `slots`、`locale`、`layout`、`uiWorkspace`（按需加 `theme`/`uiResponsive`/`matterDetailBlocks`）；Remote 挂载与刷新生命周期归 `ctx.effect` | 重写：删除 `sidebar` 槽位声明、`SIDEBAR_CHILDREN` 契约、`shell.leading`、`dsh-bots-groups` 入口与 `sidebarShell` 分支；不注册 `live` 自建看板/Item 详情 |
| `panel.ts` | 面板 id/顺序常量（`BOTS_PANEL_ID = 'dsh-bots'`、`BOTS_PANEL_ORDER = 12`） | 删除 `GROUPS_PANEL_ID`（R5 后）；两列 rail 入口表放这里或 `rail.ts`（官方项不改官方 order） |
| `ui-store.ts`（新增） | 面板内与两列状态：`railEntry`、`selectedBotId`、`botFilter`、视图/筛选、对话框开关；用纯函数选择器派生可见列表 | 新增（G.4：只存原始选择，派生值用函数）；看板/ISS 详情状态归 ui-matter 既有 store |
| `bots-store.ts` | `getBotsSnapshot`/`getBot`、`createBot`/`updateBot`/`archiveBot`/`restoreBot`/`ensureHomeSession`；`dshBots/subscribeChanges` 流 + `focus`/`visibilitychange`/`online` 重取 | 收薄：删除 30s `setInterval`（`BOTS_POLL_MS`）与 30s 轮询兜底（B.1），改为流 + 事件驱动 |
| `workspace-store.ts`（原 `board-store.ts`） | 原 `getBoard` 的 cursor/limit/filter/stale/error 状态机 | **删除**（R3 起看板复用 Matter，Bots 不再有本地看板数据）；若 R4 前仍需 worker 读模型则改 `workers-store.ts` |
| `groups-store.ts` | 房间列表/消息/请求/设置 | R5 收薄为只读映射（或删除，按 §8.7-1=A） |
| `rail/`（新增，R6） | 两列左侧：rail 图标列（56px）与右列列表（224px）的容器/登记（§8.2.1）；只消费官方槽位/token；两列模式依赖上游 propose 或本地 profile 覆盖，带 `DSH_BOTS_SIDEBAR_SHELL=two-column|official` 回退 | 新增（R6）；删除 `shell/*` 自绘壳后由这套替换官方壳一列布局 |
| `workspace/BotsPanel.tsx`（新增） | Bots 主面板外壳：Bot 列表/详情/设置/频道映射；不含 Items tab；双栏/单栏布局、顶部横幅 | 新增（R2）；R3 后不再含看板 |
| `workspace/BotsList.tsx`（新增） | Bot 列表、搜索、needs-you 行内提示、新建入口、打开 Home 会话 | 新增（R2）；同时是右列「Bots」入口的列表内容 |
| `workspace/BotDetail.tsx` | Bot 详情/设置（名称、folder、Home 会话链接、预设只读、模型/权限、暂停/归档/恢复、whoCanAsk 只读或最小编辑、保存冲突/Toast） | 收薄改造：改用官方 primitives；删除自绘输入/开关/对话框 |
| `workspace/CreateBotDialog.tsx` | 新建 Bot（名称 + folder 校验 + `requestId` 幂等 + 错误码） | 从 `shell/` 移入，改用官方 `Modal` |
| ~~`workspace/BoardView.tsx`~~（原 `BoardPanel.tsx`） | 原 Items 七列看板 | **删除**（R3）：看板复用 `@matter/ui-matter` 的 `BoardView`/`groupIssuesBy`（或 ui-matter `WorkspaceView`/`ProjectIssueTabs`/`ProjectsSection`，§8.2.2） |
| ~~`workspace/ItemDetail.tsx`~~（原 `ActivityDetail.tsx`） | 原 Item 详情/blocker 回答/改派 | **删除**（R3）：详情统一为 ui-matter `IssueDetailView`（§8.2.3），Bots 只经 `registerDetailBlock` 追加只读块 |
| `workspace/BotsDetailBlocks.tsx`（新增，R3/R4） | `dsh-bots/workers` 等只读块：Bot assignee、Worker 子行、状态、证据、usage；经 `registerDetailBlock` 挂到 ISS 详情 | 新增（R3/R4） |
| `workspace/WorkerList.tsx` / `WorkerRow.tsx`（新增） | Worker 子行/区块：状态芯片、attempt、summary（≤1KiB 截断）、会话链接、证据链接 | 新增（R4） |
| `workspace/NotificationsTrailing.tsx`（新增） | `sidebar.panellist.trailing` 的 needs-you 计数（纯函数派生，无交互） | 新增（R2） |
| `workspace/ChannelLinkTab.tsx`（新增，R5） | 频道映射只读表 + 跳转 `agent-channels` | 新增（R5）；不再叫 Groups tab |
| `groups/GroupChatPanel.tsx`、`RoomChat.tsx`、`RoomRequests.tsx`、`RoomSettings.tsx`、`CreateRoomDialog.tsx`、`MemberAvatar.tsx` | 自绘房间聊天/请求/设置/建房对话框 | R5 删除；群聊改用 `@matter/ui-agent-channel` 面板 |
| `shell/*`（`SidebarRoot.tsx`、`BotsGroup.tsx`、`ConversationsGroup.tsx`、`ProjectsGroup.tsx`、`GroupsGroup.tsx`、`HeaderLeading.tsx`、`PanelIcon.tsx`、`UnifiedSearch.tsx`、`CreateBotDialog.tsx`、`types.ts`） | 自绘侧栏壳与分组/搜索/头控件 | R6 删除；`CreateBotDialog` 迁入 `workspace/`；两列 nav 由 `rail/` 在官方壳内承担 |
| `primitives/*`（`Menu.tsx`、`Toast.tsx`、`Tooltip.tsx`、`ShortcutKeys.tsx`、`modal-layer.ts`、`scroll-handoff.ts`、`platform.ts`、`icons.tsx`、`fish-logo-data.ts`） | 自绘原语与图标等价物 | R6 删除；改导入官方 `@deepseek-ai/dsh-client-ui-primitives/client`（导入契约见 §8.7-7） |
| `sidebar.css` | 全局（`dsh-bots-` 前缀）样式表 | R6 删除；样式改为各组件旁 `*.module.css`（CSS Modules、只消费 `--dsw-*` token、顶层选择器必须是类/属性，`verify-css-selectors` 可检） |
| `locales.ts` | 唯一文案字典；保留 `bot.*`/`common.*`/`rail.*`/`workers.*` 等 Bots 键 | 收薄：删除壳专用键（brand/version/toggle/search/account/back/forward/board 等），补 `rail.*`/`panel`/`workers`/`settings`/`empty`/`error` 键，zh/en 成对；Matter 列名/状态词沿用 `matter.panel` locale |
| `scripts/build.mjs` | esbuild Client 打包 | R6（或 R2 前置）：白名单放行 `@deepseek-ai/dsh-client-ui-primitives/client`（及类型）并支持 CSS Modules 编译；否则维持「不 import 私有模块」约束（待 §8.7-7 定） |
| `test/client-*.test.tsx`、`test/client-harness.tsx` | jsdom 组件/交互/store/字典测试 | 删除壳测试（`client-shell`/`client-s7c` 等）与看板/Item 测试；新增两列 rail/右列、Bots 面板壳、Bots 详情块、空/加载/错误/陈旧态、键盘/Esc 回焦、zh/en 字典齐全、纯函数派生测试 |

- 原则：一个区域一个组件文件、一个 store 一份状态；组件只吃 `inject` 回调 + hooks（`usePanelInfo`、`useTheme`、`useMediaQuery`）与派生 props，不直接拿 `ctx`、不自己建订阅；**不引入自绘 primitives**：`Menu`/`Tooltip`/`Toast`/`Modal`/焦点管理/图标/剪贴板全部来自官方 `ui-primitives`；**不替换 root、不另造第二套主题/原语/locale、不污染全局样式、不改其它插件 DOM、不用 iframe**；`data-dsh-bots-*`/`data-board-state` 等锚点保留给测试与证据，不新增依赖官方内部 DOM 结构的选择器；任务看板与 ISS 详情不在 Bots 插件内重新实现。

### 8.4 UI 与后端 / 域服务的接口契约

| 数据 / 动作 | 唯一权威 | UI 调用（Bots 数据经 owner-only Remote `dshBots` 或原生只读投影；任务/项目/看板/评论经 Matter Remote / ui-matter `MatterIssueSource`） | 读/写 | 加载 / 错误 / 陈旧 / 降级 |
|---|---|---|---|---|
| Bot 列表与计数 | Bots `storageDomain`（`bots` 表） | `getBotsSnapshot`（`BotSummaryDto`：name/folder/paused/archived/hostId/counts/lastMessagePreview/At） | 只读 | 加载：骨架 + `role="status"`；错误：`role="alert"` + 重试；陈旧：保留旧数据并标 `stale`（`dshBots/changed` revision 落后）；`bots/forbidden`/`bots/not-ready`：空态 + 码对应文案 |
| Bot 详情 / 设置 | Bots `storageDomain` | `getBot(botId)`；`createBot`/`updateBot`/`archiveBot`/`restoreBot`/`ensureHomeSession`（`requestId` 幂等、`expectedRev` 乐观锁） | 读 + 写 | 写冲突 `bots/conflict` → `role="alert"` + 重读后保留草稿；成功后 `dshBots/changed` 触发刷新 + 官方 `Toast` |
| Home/Worker 会话运行态 | DSH Session log/`sessionProjections` | 不在 Bots Remote 复制；来自原生 `sessionController` Client model 与官方 `useSessions`；Bots 只存 `homeSessionId`、`workerRunId→sessionId` | 只读 | 冷会话显示「未运行」；`openSession` 打开官方 Conversation；不轮询 `agent/status` |
| 任务/项目列表、看板、视图、详情 | Matter ISS/PRJ（`matterIssues`/`matterProjects`，`@matter/issue-controller`、`@matter/project-controller`） | 复用 ui-matter `WorkspaceView`/`ProjectIssueTabs`/`ProjectsSection` 与 `MatterIssueSource`（`list`/`get`/`setStatus`/`setAssignees`/`updateIssue`、`listProjects`/`updateProject`、`listViews` 等）；Bots 不另建 `getBoard`/`getActivity` | 读 + 写（走 Matter `baseRev`） | 复用 ui-matter 的空/加载/错/陈旧态；写冲突 `issue/conflict` 重读；关单门禁 `issue/deliverable-required` 显示 `noDeliverableReason`；`bots/not-ready` 时只读横幅 |
| ISS Timeline（step/报告） | Matter ISS Timeline（step/报告）；原始事实来自 DSH `todo/write`、turn/step、Worker `summary` | 读：ui-matter `getSessionTimeline`（`SessionTimelineDto.tasks`）与 `getIssueSessions`（`matterIssues/getSessions`），或 #179 定稿的 ISS Timeline 读端点；写/投影：Bots R3 投影适配器（`todo/write` → step、Worker summary ≤4KiB → 报告），按 §2.6 的 `sourceId` 幂等；Bots 界面不直连 Matter HTTP | 只读（投影写入在 Host） | 无 step/报告显示空文案；真实源未接通时对应块自动隐藏；错误 `role="alert"` + 重试；不伪造进度 |
| 活动与评论 | Matter `activity` + `comment`（`matterComments/list|create`） | 复用 ui-matter `IssueActivityBlock` 与 `ActivityCommentComposer`；Bots 不建第二套评论框/消息状态 | 读 + 写 | 复用 Matter 既有四态与 `requestId` 重试；错误按 `comment/*` 映射 |
| Sessions / Review | DSH Session + Matter `session_link` + 官方 changes-review | 复用 `IssueSessionsBlock`/`IssueReviewBlock`（`openSessionResource`）；Bots 只把 WorkerRun 状态/证据/usage 并入 `sessions` 块或 `dsh-bots/workers` 块 | 只读 | 无 live 会话只显示状态/证据；`getSessionReviews` 真实源未接通时自动隐藏；不复制 diff |
| Worker 子行 / usage | WorkerRun 域（由 DSH 会话投影派生）+ DSH `tokenUsage`/`tokenMeter`/Agent Channel usage 账本 | `listWorkerRuns({ botId?, issueId? })` 只读；停止/重试仅当 R4 owner-only Remote；会话打开走 `uiWorkspace.openSession`；usage 读原生投影/账本，不写 Matter | 只读（+可选写） | 空「暂无 Worker」；外部 Handoff 无 live 会话只显示状态/证据；`summary`/错误截断由 DTO 保证（UI 不拼接正文） |
| 群聊 / 频道 / Handoff / 审批 | Matter Agent Channel（`matterChannels` Remote 与 `@matter/ui-agent-channel` 面板） | Bots 面板不直连 Matter；频道映射只读 DTO；跳转用 `ctx.layout.selectPanel('agent-channels')` | 只读 | Agent Channel 面板自带加载/错误/重连/SSE；未安装/未配置显示说明与跳转；Bots 不复制消息/请求/审批数据 |
| 定时任务与投递历史 | DSH `ctx.schedule`（官方 `ui-schedule` 面板） | Bots 面板不渲染任务列表；Automation 规则/关联只读 DTO 或跳转 `main` 的定时面板 | 只读 | 官方面板自管；`schedule` 缺失时说明「不可用」 |
| 通知 / 角标 | 派生计数 + 官方通知/审批/问题 | needs-you 角标由 `counts` 纯函数计算（数据同源）；操作结果用官方 `Toast`；人工审批用官方审批 UI；模型提问用原生 `ask_user_question` | 只读/官方 | 角标与看板/列表同源，避免两处计数不一致（G.4） |

- 只读 vs 可写：`dshBots` 每个方法首行 `requireOwner()`；Client 不因 UI 隐藏而降级鉴权（非 owner 收到 `bots/forbidden` 显示无权限态）。UI 不存令牌、不直连 Matter HTTP/MCP、不自带凭据；任务写操作由 Matter 自身授权/`baseRev`/门禁判定。
- 错误路由：按 `code`（`bots/invalid|not-found|conflict|forbidden|locked|not-ready|blocker-in-matter|upstream-unavailable` 与 Matter `issue/*`/`comment/*`/`project/*`）映射本地化文案与动作（重试/重读/取消），不展示原始英文错误或堆栈；错误文本不含正文/密钥。
- 刷新纪律：Bots 列表以 `subscribeChanges` 流（baseline revision + 增量）为主，窗口 `focus`/`visibilitychange`/`online` 重取为辅；任务/项目/看板/详情由 ui-matter 的 `subscribeChanges` 重读；组件不新增定时轮询；状态机用判别联合（`idle|loading|ready|stale|error`）表达（G.8）。

### 8.5 视觉规范

- 字体与字号：正文跟主题 `--dsh-content-font-size`（默认 14px）与 `--dsw-font-family`；面板标题 20/28，区标题 14/20，正文 13/18，辅助 12/16，等宽 ID（`#n`/`ISS-n`/`PRJ-n`/`CHN-n`/`sessionId`）用 `--ds-font-family-code`；字号与行高成对，不写死独立 px 覆盖主题缩放；看板/列表/详情细化值见 §8.2.4。
- 间距与尺寸：4/8 基准（4/8/12/16/20/24/32）；行高：导航行官方 32px（coarse ≥44px），列表行 ≥32px，输入/按钮控件高 32–40px；内容区内边距 16–24px；详情/面板双栏（≥760px）间距 16px；左侧两列 rail 56px + 右列 224px（§8.2.1）；对话框最小视口边距 24px（官方 `Modal` 提供）。
- 圆角（`--dsw-radius-*`）：面板容器 `--dsw-radius-panel`(28)、独立卡片 `--dsw-radius-xl`(20)、标准控件/单行单元格/看板卡片 `--dsw-radius-md`(12)、紧凑控件/小按钮 `--dsw-radius-sm`(8)、键帽/小标签 `--dsw-radius-xs`(4)；全圆（`50%`/胶囊）与 `corner-shape: round` 成对；复用 ui-matter 看板组件时保持其既有圆角与胶囊几何，不二次改造。
- 颜色（只写 `--dsw-alias-*` 语义 token）：背景 `--dsw-alias-bg-layer-1/2/3`，文字 `--dsw-alias-label-primary/secondary/tertiary`，描边 `--dsw-alias-border-l1…l4`（中性实线 0.5px），选中 `--dsw-alias-border-selected`/`--dsw-alias-interactive-bg-active`，卡片 `--dsw-alias-card-fill`/`card-fill-hover`，错误 `--dsw-alias-state-error-primary/secondary`，完成 `--dsw-alias-state-done-primary`，链接 `--dsw-alias-link`（500 字重、静息无下划线、hover/focus 点状下划线），悬停填充 `--dsw-alias-interactive-bg-hover` 放 `@media (hover: hover)`；不写 hex/rgb/hsl/`white`/`black`；暗/亮差异用 `light-dark()`。
- 阴影与浮层：菜单/弹层用官方 `Menu`/`MenuSurface`（不覆盖 `--dsw-menu-surface-fill`/`--dsw-menu-backdrop-filter`）；抬升表面 `border: 0` + `--dsw-elevation-panel` 或 `--dsw-elevation-prominent`（不与 `border-l*` 同用）；Modal 遮罩保留半透明深色且无 blur；不定义新的全局自定义属性。
- 动效：仅 `transform`/`opacity` 与 150–200ms `transition`、`@keyframes`；列表变化优先官方 `AnimatedRows`/`DisclosureRow`；`prefers-reduced-motion: reduce` 下禁用过渡与动画；不写 `requestAnimationFrame` 逐帧布局或滚动联动；两列折叠沿用官方 `--ds-transition-duration-slow`。
- 图标：官方 `ui-primitives` 图标（`IconAgentsOutlineRegular` 作 Bots 入口、`IconUsersOutlineRegular` 作成员/频道、`IconChecklistOutlineRegular` 作看板/ISS、`IconClockOutlineRegular` 作等待、`IconWarningOutlineRegular` 作错误、`IconCopyOutlineRegular` 作复制、`IconArchiveOutlineRegular`/`IconCloseOutlineRegular` 作归档/关闭；具体名以 `ui-primitives` 导出为准）；图标是装饰 `aria-hidden`，可访问名来自标签；DSH 0.4 无 lucide，不新增第三方图标库；复用 ui-matter 既有状态/优先级 v2 图标与 `PersonAvatar`。
- 空态与文案风格：一句状态 + 一个主操作（「暂无 Bot」+「新建 Bot」；「暂无工单」；「请先在 Agent Channel 面板创建频道」；无 step 时「暂无步骤」）；错误给原因与下一步（「版本冲突，已重新读取，请再次保存」），不写内部路径/堆栈/卖萌；标题与按钮用动宾短语；中文优先、英文 sentence case；复制的 ID 用等宽体。
- 视觉评审：按 DSH `/Users/dylan/projects/dsh-src/docs/ui-design-review-cases.md` 的整页基线检查对齐、分组、层级、状态与圆角嵌套；不逐一造新控件；按 Linear/Trae 参考的密度与节奏核对两列导航、看板与 ISS 详情。

### 8.6 UI 设计任务与交付物（对齐 R1–R6）

| 阶段 | 页面 / 组件 | 交付物（代码 / 文档 / 证据） | 验收（真实已认证页面 + 截图证据格式） |
|---|---|---|---|
| R1 #180 | 无新 UI；现有面板保持可打开，不改壳 | 代码：工具面收敛不改 `src/client` 注册；文档：README 声明「UI 属后续阶段」 | 隔离 profile 打开官方/现有页面，`[data-slot-error]`=0、console error/warning=0、pageerror=0；证据 `audit-evidence-2026-12-26-r1/outputs.txt`（无新截图可不截） |
| R2 #181 | Bots 列表、新建 Bot 对话框、Bot 详情/设置、needs-you 角标、打开 Home 原生会话；删除壳里的账户/设置/搜索 | 代码：`index.tsx`（panellist/trailing/main 三注册）、`ui-store.ts`、`BotsList`、`CreateBotDialog`、`BotDetail`、`NotificationsTrailing`、`bots-store` 改流订阅；文档：README UI 节、Agent Note（删除壳的决策）；测试：组件/store/字典/空错陈旧态/Esc 回焦 | 证据 `audit-evidence-2026-12-26-r2/`：`outputs.txt`（`slotErrors=0`、console/pageerror 0、无 dsh-bots 告警、焦点/aria 记录、亮暗 computed 值、390 无溢出）+ 截图 `01-bots-list-wide-dark-zh.png`、`02-create-bot-dialog.png`、`03-bot-settings-conflict.png`、`04-open-home-native-chat.png`、`05-light.png`、`06-narrow-390.png`、`07-en.png`（≤8 张）；报告 `audit-2026-12-26-r2-report.md` |
| R3 #182 | **任务融合**：复用 Matter ISS/PRJ 看板（`ui-matter` `BoardView`/`groupIssuesBy`，或 `WorkspaceView` 容器）并细化（卡片 step 进度、Bot 徽标、needs-you、筛选/保存视图）；ISS 详情融合（`IssueDetailView` + Timeline step/报告 + 活动/评论 + Sessions/Review + 交付物 + `dsh-bots/workers` 只读块）；删除自建七列看板与 Item 详情 | 代码：删除 `workspace/BoardView.tsx`、`workspace/ItemDetail.tsx`、`board-store.ts`；新增 `workspace/BotsDetailBlocks.tsx`（`registerDetailBlock`）；若 #179 确认 ui-matter 未导出 `BoardView`/`groupIssuesBy` 则 Bots 只注册入口/容器，由 ui-matter 呈现（不 runtime import 内部文件）；Host 侧 `task-projection.ts`（todo/worker summary → ISS Timeline step/报告，按 §2.6）；文档：README、DTO/投影字段入 subsystems；测试：看板复用/卡片增强/ISS 详情块顺序与折叠、Timeline 幂等、空错陈旧 / 冲突重读 | 证据 `audit-evidence-2026-12-26-r3/`：`01-iss-board-wide-dark-zh.png`、`02-iss-card-step-progress.png`、`03-iss-detail-timeline-blocks.png`、`04-prj-board.png`、`05-light.png`、`06-narrow-390-board.png`、`07-en.png` + `outputs.txt`（真实 Matter 闭环页面对照见 §4 #182） |
| R4 #183 | Worker 子行/Bots 块（ISS 详情的 `sessions` 块或 `dsh-bots/workers`）、Worker 会话跳转；ISS Timeline 报告条目 | 代码：`WorkerList`/`WorkerRow`、`BotsDetailBlocks` 扩展、会话链接、证据链接、usage 只读；可选停止/重试（仅 owner Remote 存在时）；文档：README；测试：状态芯片/空错态/无会话降级 | 证据 `audit-evidence-2026-12-26-r4/`：`01-worker-running.png`、`02-worker-settled-evidence.png`、`03-timeline-report.png`、`04-worker-narrow-390.png` + `outputs.txt`（真实模型回合闭环对应页） |
| R5 #184 | 频道映射收薄为只读 + 跳转，删除 `dsh-bots-groups` 入口与自绘房间 UI；群聊主界面由 `@matter/ui-agent-channel` 提供 | 代码：`ChannelLinkTab`、删除 `groups/*` 与 `groups-store`（或收薄）；文档：README 群聊 UI 归属；测试：映射表/跳转/未安装降级 | 证据 `audit-evidence-2026-12-26-r5/`：`01-agent-channel-panel-dark.png`、`02-channel-link-tab.png`、`03-channel-link-narrow-390.png`、`04-light.png` + `outputs.txt`（同 profile 安装 `@matter/ui-agent-channel`，真实频道读模型） |
| R6 #185 | **官方左侧导航两列再设计落地**（rail 56px + 右列 224px，官方入口收编，§8.2.1）与自绘壳删除；Bots 入口/面板/详情全部公开 slots + 官方组件；删除自绘 primitives/`ui-sidebar` 停用 patch/30s 轮询 | 代码：新增 `rail/`（两列 nav，官方槽位/上游 propose + 本地 profile 覆盖，带 `DSH_BOTS_SIDEBAR_SHELL=two-column|official`）；删除 `shell/*`、`primitives/*`、`sidebar.css`、`groups/*`、`cordis.patch.yml` 的 `ui-sidebar` disabled 覆盖与 `ui.sidebarShell` 旧分支、`BOTS_POLL_MS`；样式改 CSS Modules；`scripts/build.mjs` 按 §8.7-7 放行官方 primitives；文档：README 重写并记录两列与官方壳差异/升级风险、Agent Note `implemented/`；测试：两列 rail/右列、面板组件与官方槽位注册快照 | 证据 `audit-evidence-2026-12-26-r6/`：`01-two-column-nav-dark.png`、`02-bots-list-dark-zh.png`、`03-iss-board-light.png`、`04-iss-detail-timeline-narrow-390.png`、`05-reduce-motion.png`、`06-en.png` + `outputs.txt`（`slotErrors=0`、console/pageerror 0、`dsh --profile <isolated> --dump-config` 无 `ui-sidebar disabled`、无 `dsh-bots-root` 自绘壳 DOM、无 `data-slot-error`、rail/右列宽度与折叠记录、官方入口收编齐全）；报告 `audit-2026-12-26-r6-report.md` |

**UI 删除清单**（随 R3/R5/R6 与 §2.4 总删除清单一致）：

- 自建看板与 Item 详情：`workspace/BoardView.tsx`、`workspace/ItemDetail.tsx`、`workspace-store.ts`/`board-store.ts` 与 `getBoard`/`getActivity` 相关自建读模型（R3 删除）；看板复用 Matter ISS/PRJ，详情统一 ui-matter `IssueDetailView`。
- 自绘 sidebar 壳：`src/client/shell/*`（`SidebarRoot.tsx` 及 Bots/对话/项目/群聊分组、`HeaderLeading`、`UnifiedSearch`、`PanelIcon`、`types.ts`）、`src/client/index.tsx` 的 `sidebar` 单槽占据与 `SIDEBAR_CHILDREN` 声明、`shell.leading` 注册。
- 自绘 primitives：`src/client/primitives/Menu.tsx`、`Toast.tsx`、`Tooltip.tsx`、`ShortcutKeys.tsx`、`modal-layer.ts`、`scroll-handoff.ts`、`platform.ts`、`icons.tsx`、`fish-logo-data.ts`；`sidebar.css` 全局（前缀）样式表与其中字面 token 用法。
- 默认停用官方 `ui-sidebar` 的 patch：`cordis.patch.yml` 的 `- id: ui-sidebar ... disabled: !!js process.env.DSH_BOTS_SIDEBAR_SHELL !== 'official'` 行；`Config.ui.sidebarShell` 的 volatile 字段与 `sidebarShellDefault`/`sidebarShellOf` 分支（R6 前保留 `DSH_BOTS_SIDEBAR_SHELL=official` 回退；R6 以 `DSH_BOTS_SIDEBAR_SHELL=two-column|official` 取代）。
- 与官方/原生重复的面板：自绘群聊 `groups/*` 与 `dsh-bots-groups` 面板/入口（R5 删除）、自绘账户菜单/设置对话框/历史导航/统一搜索（R6 删除）、自绘问题卡片/自绘 dialog 原语（R3 起改 ISS 详情 + 官方控件）、自绘 30s 轮询刷新（R2 起改事件流）、自建七列看板/Item 详情（R3 删除）。
- 不新增也不保留：第二套 Chat 渲染、第二套 Schedule 页面、第二套审批/提问 UI、第二套右侧栏/标签系统、第二套主题/locale 字典、第二套看板/任务详情、第二套导航（官方一列壳与两列再设计并存）。

### 8.7 UI 相关决策项（已拍板，2026-12-26 老板）

| # | 决策问题 | 选项 | 结论 | 老板拍板 / 依据 |
|---|---|---|---|---|
| B1 | 群聊/房间 UI 是否直接复用 `@matter/ui-agent-channel` 面板 | A. 直接复用（Bots 只留映射与跳转）；B. 在 Bots 面板内嵌通道读模型；C. Bots 不保留任何群聊 UI，只依赖 Agent Channel | **A（已定）** | 老板「a，只有看板用 matter 的 iss」与 A 组八问按推荐；与 R5 删表一致 |
| B2 | 看板先只读还是支持拖拽改状态 | A. v1 只读列 + 详情内变更；B. v1 支持拖拽到列改状态（需 `expectedRev`/门禁）；C. 拖拽 P2 | **A（按推荐，默认）**；拖拽 P2 | 推荐 A（只读列走 ui-matter 既有分组/门禁；拖拽要处理 blocker/门禁/baseRev，风险高）；老板未单独推翻 |
| B3 | 看板列与筛选范围 | 列：沿用 Matter ISS 七态默认列（`backlog/todo/in_progress/in_review/done/canceled/duplicate`，可按 priority/type/assignee 分组）或精简；筛选：复用 ui-matter `ListToolbar`/`FilterPanel` + 搜索/保存视图 | **复用 Matter 看板组件并按 §8.2.2 细化**（v1 七态默认列 + 分组/筛选/保存视图/卡片字段/step 进度） | 老板「matter iss 和 prj 都有看板组件 要再细化功能」；不再用 Bots 自建七列 `planned/…/archived` |
| B4 | 是否保留任何 Matter 自绘壳作可选主题 | A. 不保留，R6 删除所有自绘壳；B. 保留为可选视觉主题；C. 只在成员页内嵌 Bots 面板 | **A，并升级为：官方左侧导航再设计成 Orca 两列，官方要收**（R6 落地，§8.2.1） | 老板「matter 自绘壳是什么，要对官方的左侧导航栏进行再设计。参考 orca，两列设计」「左侧是现在菜单。右侧是参考 orca。用 dsh 规范设计。官方的要收」；不保留自绘壳主题，两列在官方槽位/上游 propose 内实现 |
| B5 | Bots 入口放 `sidebar.panellist` 还是专用 rail 区 | A. `sidebar.panellist`（官方收起即变 rail）；B. 在 rail 增加固定图标与独立分组 | **A，且与两列再设计一致**：Bots 仍是 `sidebar.panellist` `id: dsh-bots`（`order: 12`），在两列中落在 rail 图标 + 右列 Bot 列表 | 老板两列设计；官方槽位即公开入口，rail 行为由两列实现提供 |
| B6 | ISS 详情/Worker 详情的呈现位置 | A. v1 主面板内联/整页详情（ui-matter `IssueDetailView`）；B. 官方右侧栏 tab（`ctx.sidebarRightTabs`）；C. 独立窗口 | **A（保留推荐）**；B 列 P2 | 与 B1/A 组一致；Timeline 嵌入 ISS 详情（老板「timeline 嵌入 iss」） |
| B7 | 官方 `ui-primitives` 导入路径 | A. 按平台模块外部解析 `@deepseek-ai/dsh-client-ui-primitives/client`（需 #179 核实并放行 `scripts/build.mjs`）；B. 插件内保留最小自绘图标/控件 | **A（保留推荐）**；若契约不允许退 B 并登记缺口 | 官方组件是跨 feature 包通道；复用 ui-matter 看板需同步核实其导出范围（§8.2.2） |
| B8 | Bot 设置里 whoCanAsk/成员/分享的 UI 权限 | A. R2 只读展示 + owner 只读列表；编辑 P1；B. R2 就提供最小编辑 | **A（保留推荐）** | 访问策略先由 Remote 与文档验证，编辑 UI 后置 |

- 已拍板项不再阻塞 R1；R3 起按「复用 Matter 看板 + ISS 详情融合」执行；R6 按「官方左侧导航两列再设计 + 自绘壳删除」执行。原 A 组八问见 §7.1。

### 8.8 验收与隔离真机测试要求

- 环境：临时 `HOME` + 临时 `DSH_HOME` + 隔离 Web profile（`dsh --profile <name> --from-default-profile web`，bundles 为 `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`@matter/dsh-bots`（R5 起另加 `@matter/ui-agent-channel`），`node_modules/@matter/dsh-bots` 链接到 worktree）；不触碰真实 `~/.dsh/profiles`、不调用真实模型/付费服务、不使用真实凭据；运行前后对真实 profile 文件做哈希校验；结束后停进程并删除临时目录。
- 浏览器与视口：本机 Chrome（headless，`playwright-core` 驱动，独立 `user-data-dir`）；视口 `1440x900`（暗色 + 亮色各一次）与 `390x844` 窄屏；locale `zh-CN` 与 `en-US`；另加 `prefers-reduced-motion: reduce` 一次。
- 加载与运行检查（每页/每轮）：`[data-slot-error]` 数量 = 0；无 `slot entry crashed`；`console` error/warning = 0；`pageerror` = 0；DSH server 日志无 `dsh-bots` warning/error；无自绘壳 DOM（`dsh-bots-root` 等）残留（R6）；`selectPanel` 切换后 `main` 仅一个活动面板；`data-panel-id`/`aria-current` 与选中态一致。R6 起记录两列导航 rail 宽 = 56px、右列宽 = 224px（拖拽总宽 264–420px）、折叠时右列隐藏、官方既有入口（插件/workspace-hub/agent-channels/Automation tasks/matter-*）全部仍可经 rail 或 More 到达、无第二套导航 DOM。
- 交互与可访问性检查：Tab 可达所有操作，Enter/Space 打开行，`Esc` 关闭详情/对话框并把焦点还给来源（`document.activeElement` 记录）；`focus-visible` 命中主题焦点环（记录 `--dsw-focus-ring-color`/宽度）；Dialog 存在 `data-modal-autofocus` 与首次焦点；加载/空/陈旧带 `role="status"`、错误带 `role="alert"`；暗/亮 computed 颜色来自 token（记录 `backgroundColor`/`color` 值，无字面 hex）；390 宽 `document.documentElement.scrollWidth === innerWidth`，看板列容器允许内部横向滚动；coarse 指针下按钮/输入最小 44px；`reduce-motion` 下无正在运行的 transition/animation。R3 起核对 ISS 看板复用 ui-matter `BoardView` 且卡片含 step 进度、Bot 徽标、needs-you、Worker 子行，ISS 详情块顺序为 属性→正文→Sessions→Review→活动/评论→Timeline→引用→`dsh-bots/*`，Timeline 显示 todo step 与报告且与活动/评论不重复；PRJ 看板可切换；无 Bots 自建看板/Item 详情 DOM。
- 截图与证据格式（沿用既有约定，见 [S7b 报告](../../plugins/dsh-bots/audit-2026-12-26-s7b-report.md)、[S7c 报告](../../plugins/dsh-bots/audit-2026-12-26-s7c-report.md)、[S6 UI 报告](../../plugins/dsh-bots/audit-2026-12-26-s6-ui-report.md) 与 [S7b 输出](../../plugins/dsh-bots/audit-evidence-2026-12-26-s7b/outputs.txt)）：每阶段目录 `plugins/dsh-bots/audit-evidence-2026-12-26-<阶段>/`，含 `outputs.txt`（逐项 PASS/FAIL + 槽位/焦点/计算值原始记录）、≤8 张关键截图（命名 `NN-区域-主题-语言.png`，如 `01-board-wide-dark-zh.png`、`06-light-board.png`、`07-narrow-390.png`、`08-board-english.png`）、按需 `scripts/` 复现入口；阶段报告 `plugins/dsh-bots/audit-2026-12-26-<阶段>-report.md` 结构同 V0 报告（结论摘要表→判据→遗留→改动范围）。
- 单测与门禁：`cd plugins/dsh-bots && npm run check`（build + typecheck + node:test，含 jsdom 组件/交互/store/zh-en 字典齐全/无硬编码文案/Esc 回焦/空错陈旧态）；根 `pnpm run verify-md-wrap`、`pnpm run verify-md-links`、`pnpm run verify-doc-budgets`；UI 相关本地门禁用 `PACKAGES_ROOT=plugins pnpm exec tsx scripts/verify-client-ui-i18n.ts`、`scripts/verify-css-selectors.ts`、`scripts/verify-theme-attributes.ts`（默认语料是 `packages/`；对 `plugins/dsh-bots` 保持零违规，并列入 R6 前的评审清单）；`git diff --check`。
- 真实 Matter/真实模型相关 UI 证据（R3–R5）只在已批准的隔离 fixture 或测试工作区执行，截图不含真实工单正文/令牌/邮箱；其余用本地 fake/种子读模型并标注。Issues/Projects/Timeline 证据以 ui-matter 的既有读面（`matterIssues`/`matterProjects`）为准，Bots 只追加只读块。

## 9. 参考索引

- 项目规范：[AGENTS.md](../../AGENTS.md)、[docs/AGENTS.md](../../docs/AGENTS.md)、[14 层文档架构](../../docs/dsh-14-tier-doc-architecture.md)、[code guidelines 入口](../../docs/core-guidelines/README.md)、[defensive patterns](../../docs/defensive-patterns/README.md)、[Agent Notes](../../.agents/notes/README.md)、[skills 说明](../skills/README.md)、[dsh-doc-writing](../skills/dsh-doc-writing/SKILL.md)、[dsh-prose-standard](../skills/dsh-prose-standard/SKILL.md)、[开发手册](../../docs/development.md)、[工作树指南](../../docs/cookbook/worktree-workflow.md)、[gate-runner](../../docs/subsystems/gate-runner.md)、[DSH 门禁 ID 映射](../../docs/dsh-gate-parity.md)、[doc 字数清单](../../scripts/doc-budgets.manifest.json)。
- 目标设计、审定与 V0：[目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md)、[能力对照清单](../../plugins/dsh-bots/docs/capability-comparison.md)、[组成图](../../plugins/dsh-bots/docs/bots-composition.png)、[内部结构图](../../plugins/dsh-bots/docs/bots-internals.png)、[审定报告](../../plugins/dsh-bots/audit-2026-12-26-dsh-native-foundation-review.md)、[V0 报告](../../plugins/dsh-bots/audit-2026-12-26-v0-report.md)、[V0 证据目录](../../plugins/dsh-bots/audit-evidence-2026-12-26-v0/README.md)、[V2/V3 真实模型脚本](../../plugins/dsh-bots/audit-evidence-2026-12-26-v0/scripts/run-v2-v3-real-model.mjs)、[真实挂载验收报告](../../plugins/dsh-bots/audit-2026-12-26-real-mount-web-report.md)。
- 既有规格与插件：[DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md)、[旧 Matter Bots 规格](2026-12-24-dsh-orchestration-bot-plugin-design.md)、[成员页 Bot/Agent 设计](2026-12-24-dsh-members-page-bot-agent-design.md)、[S8c 预留设计](2026-12-26-matter-bots-s8c-shared-l3-reservation-design.md)、[插件 README](../../plugins/dsh-bots/README.md)、[S8b 报告](../../plugins/dsh-bots/audit-2026-12-26-s8b-report.md)、[S7a 报告](../../plugins/dsh-bots/audit-2026-12-26-s7a-report.md)、[S7b 报告](../../plugins/dsh-bots/audit-2026-12-26-s7b-report.md)、[S7c 报告](../../plugins/dsh-bots/audit-2026-12-26-s7c-report.md)、[S6 UI 报告](../../plugins/dsh-bots/audit-2026-12-26-s6-ui-report.md)、[S7b 输出](../../plugins/dsh-bots/audit-evidence-2026-12-26-s7b/outputs.txt)。
- Matter 子系统与包：[Agent Channel](../../docs/subsystems/agent-channel.md)、[PM 域](../../docs/subsystems/pm.md)、[身份与权限](../../docs/subsystems/identity.md)、[MCP 工具面](../../docs/subsystems/mcp.md)、[Orca 互通](../../docs/subsystems/orca-interop.md)、[团队](../../docs/subsystems/teams.md)、[realtime](../../docs/subsystems/realtime.md)、[@matter/agent-channel](../../packages/agent/agent-channel/README.md)、[@matter/agent-channel-worker](../../packages/agent/agent-channel-worker/README.md)、[@matter/agent-channel-controller](../../packages/api/agent-channel-controller/README.md)、[@matter/ui-agent-channel](../../packages/client/ui-agent-channel/README.md)、[@matter/mcp](../../packages/agent/mcp/README.md)、[@matter/tool-issue](../../packages/agent/tool-issue/README.md)、[@matter/tool-project](../../packages/agent/tool-project/README.md)、[scripts/agent-channel/worker.ts](../../scripts/agent-channel/worker.ts)、[scripts/agent-channel/host.ts](../../scripts/agent-channel/host.ts)、[scripts/agent-channel/edge-proxy.mjs](../../scripts/agent-channel/edge-proxy.mjs)。
- 任务模型与 UI 复用落点（§2.6、§8.2）：[@matter/issue-controller](../../packages/api/issue-controller/README.md)、[@matter/project-controller](../../packages/api/project-controller/README.md)、[@matter/comment-controller](../../packages/api/comment-controller/README.md)、[@matter/ui-matter](../../packages/client/ui-matter/README.md)、[@matter/ui-workspace-hub](../../packages/client/ui-workspace-hub/README.md)、[@matter/ui-gateway](../../packages/client/ui-gateway/README.md)。
- DSH 上游只读参考（不在本仓，仅路径）：`/Users/dylan/projects/dsh-src/` 下的 `docs/AGENTS.md`、`core-guidelines/README.md` 与 `general`/`backend`/`frontend`/`data-exchange`/`prompt`、`subsystems/README.md`、`architecture`、`subsystems/slots`、`subsystems/sidebar-right`、`subsystems/web-client`、`subsystems/client-modules`、`subsystems/web-server`、`subsystems/client-resources`、`subsystems/conversation`、`subsystems/read-aloud`、`web-styling`、`ui-radius`、`ui-design-review-cases`（各 `.md`）、`packages/client/AGENTS.md`、`packages/client/ui-primitives/README.md`、`packages/client/ui-sidebar/README.md`、`packages/client/ui-theme/README.md`、`packages/client/ui-responsive/README.md`、`packages/client/ui-layout/README.md`、`packages/client/ui-session-panel/README.md`、`packages/client/AGENTS.md`、`.agents/skills/dsh-doc-writing/SKILL.md`、`.agents/skills/dsh-prose-standard/SKILL.md`、`.agents/skills/dsh-client-ui-ux/SKILL.md`。
- GitHub 事项（文字引用，不写外链）：Ding1977/Matter-V3#177、#178、#179、#180、#181、#182、#183、#184、#185、#186、#187。
