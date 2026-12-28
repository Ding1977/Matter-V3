# Matter Bots 目标设计（草案）

- 状态：Draft（2026-12-26 老板拍板更新：§9 五问已拍板、任务模型融合为 Matter PRJ/ISS/Timeline 一套、UI 左侧官方导航两列再设计与 ISS/PRJ 看板复用），基于 2026-12-26 的定位澄清、[Bots 组成图](bots-composition.png)、[Bot 内部结构图](bots-internals.png)、[能力对照清单](capability-comparison.md) 与[审定报告](../audit-2026-12-26-dsh-native-foundation-review.md)
- 前置：V0「新预设 + DSH 会话投递 + Matter Agent Channel 接入」尚未实测；本草案可在 V0 前评审，但通信/Worker 的最终合同在 V0 后锁定
- 不替代：原规格 `.agents/specs/2026-12-24-dsh-orchestration-bot-plugin-design.md` 仍待按本草案修订；当前文档只给目标架构、功能范围与实现计划
- 设计任务书：[Matter Bots 重构设计任务书](../../../.agents/specs/2026-12-26-matter-bots-redesign-design-brief.md)（#177–#186 任务分解、DSH 规范规则与门禁清单）
- v1 规格补全：[Matter Bots 重构 v1 规格补全](../../../.agents/specs/2026-12-26-matter-bots-v1-spec.md)（Ding1977/Matter-V3#179：表级迁移、接口草约、Timeline 写入口、导出核实与两列导航、人日粗估）

## 1. 设计前提

1. **Bot 层在 DSH 会话之上。** DSH 负责会话、Agent loop、preset、工具装配、session log/projection、模型与权限；Bot 是长期身份、Home 会话和跨会话编排层，不是 subagent。Worker 是另一个独立顶层 DSH 会话/agent，也不是会话内 subagent。
2. **通信有现成权威。** 跨 agent、跨会话、跨主机、需要回复/回执/审批/用量的通信和 Handoff，使用 Matter Agent Channel；DSH 会话 inbox/followup/flush 只做本地投递。Bots 不新增第三套消息协议、租约或房间账本。
3. **Matter 是任务/项目真相（老板 2026-12-26 拍板）。** 任务与项目模型只有一套：**Matter PRJ = 项目（对标 Orca 项目/项目分组），Matter ISS = 任务（对标 Orca Tasks / Item），ISS 下的 Timeline = 步骤 step（即 DSH 执行过程 todo）+ 报告 + 活动 + 评论**；看板、状态、交付物、评论与 Timeline 都归 Matter ISS/PRJ/Timeline/Activity/Comment；Bots 只做会话层（Bot 身份/Home/WorkerRun/Dispatch/outbox/路由与映射），不再自建 Activity/Item 或七列看板，不复制 Matter 主状态。
4. **DSH 是会话执行真相。** Worker/会话的运行、结束、恢复、用量来自 DSH 会话日志与 projection（`todo/write`、turn/step、`sessionStats`/`tokenUsage`/`tokenMeter`）；Bots 只持久化自己拥有的调度策略、WorkerRun 关联和投递意图，并经投影适配器把执行步骤与结果摘要投影进 ISS Timeline（§2.2）。
5. **模型工具用于领域意图，框架负责事实记录。** 派工、阻塞、向主人提问、带证据结算、绑定 Matter 等需要模型判断的动作才做模型工具；运行中/已完成、Worker 状态、Item 执行子状态由会话投影与域事件自动派生，不要求模型逐回合镜像。
6. **一个实体一个权威家。** 详见 §4；任何地方出现第二份主状态或第二套协议都不是实现细节，而是设计错误。

## 2. 目标架构

外层已由两张图覆盖：Bots 层组成（`bots-composition.png`）与单个 Bot 内部/平台共享（`bots-internals.png`）。实现上分为六个逻辑面：

| 逻辑面 | 拥有的组件 | 负责 | 不负责 |
|---|---|---|---|
| Bot 身份与 Home | BotRegistry、BotRecord、Home 会话绑定、家目录、Home 设置、记忆/技能接入 | Bot 名册、Home Chat、SOUL/MEMORY/skills、Home 生命周期与恢复、Bot↔Matter member 映射 | 不实现 Agent loop；不重新定义会话/工具/模型 |
| 任务融合与 Matter | Matter binding/intents、受控写回与门禁映射、ISS Timeline 投影适配器（todo/报告）、Bot↔Matter 成员/assignee/participant 映射 | 任务/项目状态、看板、Timeline、活动与评论由 Matter ISS/PRJ/Timeline/Activity/Comment 独占；Bots 把 DSH 执行（`todo/write`、turn/step、Worker 终态 summary）投影为 ISS Timeline 的 step 与报告 | 不复制 Matter 工单正文/状态；不再自建 Activity/Item 域、`item_events` 或七列看板 |
| Worker / Dispatch | WorkerRuns、派工策略、会话投影派生、Worker 工具、执行适配器 | 创建独立顶层 Worker 会话、派工队列/租约/重试/预算、结果/证据/用量回传、工作树与恢复 | 不把 subagent 当 Worker；不重造 Agent Channel Handoff 协议；不重写 DSH Agent 状态机 |
| 通信与协作 | Agent Channel binding、Bot/Worker↔channel participant 映射、Group/Room 读模型与策略、BotWake | Bot↔Bot/Worker 消息与 Handoff 归属、群聊房间语义、外部事件入站；本地会话唤醒 | Matter 绑定后不维护独立的 `group_messages/group_requests` 消息协议；不重写传输 |
| Automation / Delivery | Automation 规则映射、Schedule adapter、事件入口、Mail/outbox、投递队列 | 定时/事件触发的 Bot/Item 关联、运行映射、outbox/digest/幂等/重试/死信、预算与防循环 | 不复制 `ctx.schedule` 的任务与投递历史；不把 schedule 当 worker 队列 |
| Access / Usage / UI | owner/whoCanAsk/members、审批映射、usage/audit、Bots UI slots 与左侧两列导航再设计落点 | 授权、外部求助身份、可见性与操作权限；用量归属；官方壳上的 Bots 界面与 ISS/PRJ 看板复用 | 不默认替换 `ui-sidebar`；不在插件内重造主题/locale/基础原语；不另造第二套看板/任务详情/导航 |

### 2.1 目标逻辑模块

```text
plugins/dsh-bots/src/
├─ host/
│  ├─ bot/          BotRegistry · BotRecord · HomeBinding · AccessPolicy · HomeSkills/Memory
│  ├─ task/         MatterBinding/Intents · Gates（Matter 绑定、受控写回、门禁映射）· TimelineProjection（todo/报告 → ISS Timeline）· Assignee 映射
│  ├─ worker/       WorkerRuns · DispatchPolicy · WorkerProjection · Worktree/Exec adapter
│  ├─ comms/        AgentChannelBinding · RoomPolicy/ReadModel · Wake/Delivery
│  ├─ automation/   ScheduleAdapter · EventIngress · AutomationLink
│  └─ observe/      UsageAttribution · Audit/Metrics · Cleanup/Retention
├─ client/          Bots UI（官方 sidebar slots 两列再设计 + Bot 面板 + ISS 详情只读块；看板复用 Matter）
└─ shared/          DTO / Remote 契约 / 错误码 / 常量
```

目录名是逻辑边界，不要求第一阶段整体搬家；先保证模块只通过定义的域服务调用，避免跨模块直接读写别人的存储表。

### 2.2 任务模型融合：PRJ = 项目、ISS = 任务、ISS Timeline = step / 报告 / 活动 / 评论

**老板 2026-12-26 拍板：Matter PRJ = 项目（对标 Orca 项目/项目分组）；Matter ISS = 任务（对标 Orca Tasks / Item）；Timeline 是 ISS 下一个层级（step），即 DSH 执行过程中的 todo，并且 Timeline 还有报告、活动和评论。Bot、Matter、Timeline 融合为一套，不搞成三套。** 与[设计任务书](../../../.agents/specs/2026-12-26-matter-bots-redesign-design-brief.md) §2.6 一致，本文只写目标模型。

| 模型 | 权威 | 对标 Orca | 契约/落点 |
|---|---|---|---|
| 项目 | Matter PRJ（`@matter/project-controller`） | 项目/项目分组 | `ProjectDto`、`matterProjects` |
| 任务 | Matter ISS（`@matter/issue-controller`） | Tasks / Item | `IssueDto` 七态 `backlog/todo/in_progress/in_review/done/canceled/duplicate`、`setStatus`/`setAssignees`（`baseRev`） |
| step | DSH Session log（`todo/write`、`dsh-timeline` 任务树）→ ISS Timeline（投影） | 子任务/步骤 | `TodoItem`（`content`+`status`：`pending/in_progress/completed`，整表替换 last-wins）/`SessionTimelineTaskDto` |
| 报告 | Worker 终态 summary（≤4KiB）+ ISS 交付物 | 结果摘要 | `WorkerRun.result.summary`、`dsh-timeline` report、交付物链接 |
| 活动/评论 | Matter `activity` / `comment` | 活动流/评论 | `matterIssues/getActivity`、`matterComments/list|create` |
| 会话/评审 | DSH Session + Matter `session_link` | 关联会话 | `matterIssues/getSessions`、`openSessionResource` |

- 一分权威：任务/项目状态、看板、Timeline、活动与评论归 Matter（ISS/PRJ/Timeline/Activity/Comment）；DSH 拥有执行原始事实（turn/step、`todo/write`/`todos` 投影、用量）。Bots 只保留 Bot 身份/Home/WorkerRun/Dispatch/outbox/路由与映射，把 Bot 在任务里的角色映射为 Matter 成员/`assignee`/Channel participant；不再自建 Activity/Item 域、`item_events`、七列看板与 `activity_*`/`worker_*`/`bot_group_*` 工具集。
- DSH → step 的投影：`todo/write`（每次整表快照）→ step 标题/状态（`pending/in_progress/completed` → `pending/active/done`），turn/step 事件 → step 时间与归属；Worker 终态 `summary`（≤4KiB）→ 报告条目与 ISS 交付物；`blocked` 来自 `dsh-timeline` 任务树或 Worker 失败摘要；`sessionStats`/`tokenUsage`/`tokenMeter` 不进 Timeline，只作 Bots 只读块的 usage。幂等键 `sessionId` + `workerRunId` + `turn`/写入 `seq` + 条目序号（`source_kind="dsh-todo"`、`source_id="{sessionId}:{writeSeq}:{index}"`）；Matter `timeline_entry` 目前由 `activity` 重建（`rebuildTimeline` 会先 `clearWorkspace`），写入/保留策略与 `issue-controller` 写入口二选一由 #179 定稿。
- 融合数据流：`Bot Home/Worker DSH 会话 → session log/sessionProjections →（R3 投影适配）→ ISS Timeline step/报告`；`Matter ISS/PRJ 事件 → Wake → Bots dispatch → Worker 会话`；`ui-matter ISS 详情（属性/正文/交付物/Sessions/Review/活动评论/Timeline/`dsh-bots/*` 块）` 读写 Matter，Bots 只经 `registerDetailBlock` 追加只读块。Timeline 嵌入 ISS 详情（不做独立顶层页；ISS 列表 `timeline` 视图保留）。
- 看板复用：任务看板不再由 Bots 自建七列；v1 直接复用 `ui-matter` 的 ISS 看板（`BoardView`/`groupIssuesBy`，被 `WorkspaceView`/`ProjectIssueTabs`/`ProjectsSection` 使用）与 PRJ 看板，并按 Linear 细化（列/分组、卡片字段、step 进度条、Bot 徽标、needs-you、筛选/搜索/保存视图；拖拽改状态 P2，v1 只读列 + 详情改）。`@matter/ui-matter` 的 `/client` 当前导出 `WorkspaceView` 等而未导出 `BoardView`/`groupIssuesBy`，#179 核实；未导出则退路为 Bots 只提供容器/入口、由 ui-matter 呈现。
- UI 再设计：「matter 自绘壳是什么，要对官方的左侧导航栏进行再设计。参考 orca，两列设计」「左侧是现在菜单。右侧是参考 orca。用 dsh 规范设计。官方的要收」→ 左侧把官方 `ui-sidebar` 再设计为 Orca 风格两列（rail 56px 图标列 + 右列 224px 列表列，总宽 280px 沿用 `SIDEBAR_DEFAULT`），官方既有入口（`sidebar.panellist` 项、`sidebar.workspaces` 工作区浏览器、`sidebar.settings`/`footer.action`、More）全部收编进两列，不并存两套导航；右列列表参考 Linear/Trae（密度、状态图标、空态、键盘）；实现路径为 DSH 槽位内组合或向 `ui-sidebar` 上游 propose 两列模式 + 本地 profile 覆盖，R6 前保留 `DSH_BOTS_SIDEBAR_SHELL=official` 回退。详细数值/槽位表见[设计任务书](../../../.agents/specs/2026-12-26-matter-bots-redesign-design-brief.md) §8.2。

## 3. 关键服务与接口边界

| 域服务 | 主要入口（示例） | 消费者 | 输出的单源事实 |
|---|---|---|---|
| `BotRegistry` | create/update/pause/archive/restore/ensureHomeSession | Bots UI、Matter 成员投影、工具/Worker 路由 | BotRecord、Home session id、Bot↔Matter member、Home 状态 |
| `TaskProjectionService` | Matter 绑定/受控写回（promote/adopt/status/comment）、Timeline 投影（`todo/write`/turn/step/Worker summary → ISS Timeline step/报告）、assignee 映射（Matter 成员/participant） | 模型工具（Matter 既有 `tool-issue`/`tool-project`/MCP）、Remote、Worker 终态 | Bots 只拥有绑定/意图/投影幂等键与门禁映射；任务/项目/Timeline/活动/评论真相归 Matter ISS/PRJ/Timeline/Activity/Comment |
| `WorkerService` | dispatch/status/stop/send、retry/cancel、provider 注册 | 模型工具、BotWake、Automation、UI、Agent Channel | WorkerRun 调度记录、attempt、policy、Item 关联；会话事实引用 |
| `CommsService` | bindChannel/ensureParticipant、group room read model、send/ask/handoff 路由 | Matter Agent Channel、UI（`@matter/ui-agent-channel`） | Bot/Worker↔Agent Channel 映射、房间配置、原生消息/Handoff 引用；群聊不建第二套房间/消息协议 |
| `AutomationService` | 创建/暂停/运行规则、关联 Item/Group | Remote/owner 操作、schedule/changed、event ingress | Automation 规则与 Item/Group 映射；任务/投递历史直接读 DSH schedule |
| `DeliveryService` | enqueue/wake/digest、重试/人工重放 | 事件入口、Worker 终态、Automation、UI | Bot 级 outbox/digest、投递意图、幂等键、重试/死信 |
| `AccessService` | owner/whoCanAsk/members/shares、审批映射 | Bots UI、connector ingress、Agent Channel | Bot 级访问策略、外部身份绑定、授权决策 |
| `ObserveService` | usage 归属、audit、retention、needs-you 计数（看板列/分组由 Matter `groupIssuesBy` 计算） | UI、Matter 成员投影、运营 | 只读聚合与审计，不持第二份主状态；不自建看板读模型 |

接口原则：

- 模型工具与 owner Remote 调用同一个域方法；模型没有直接改底层会话/存储的旁路。owner Remote 保持默认拒绝。
- 所有 mutating 请求支持 `requestId` 幂等；跨系统写回（Matter/Agent Channel）保留稳定请求键与冲突码，不用 message 文本做控制流。
- 跨会话的业务事件与物理投递分离：域事件先形成业务意图/outbox，再由 DSH `followup`/`steer`/`sessions.flush` 或 Agent Channel 原生接口送达；物理回执引用原生 message id。
- 消息/Handoff 状态与统计在本插件不另建副本；若需展示，读 Agent Channel API/Remote 或长期只读快照。

## 4. 权威与投影矩阵

| 数据 | 唯一权威 | Bots 只保存/做什么 | 明确不做什么 |
|---|---|---|---|
| Bot 身份、Home 绑定、访问策略、Bot 设置 | Bots `storageDomain` | `BotRecord`、`bot_events`、Home 关联、whoCanAsk、Bot↔member | 不把 Bot 身份混进 DSH Session header 之外的第二份会话状态 |
| 会话、消息日志、Agent 状态、执行原始事实（turn/step、todo、用量） | DSH Session log / `sessionProjections` | 按 id 读取/投影、生成有界摘要与 Timeline step/报告投影来源；不复制完整 transcript | 不自建 Agent loop、不订阅全量事件重放会话 |
| 任务主状态（未绑定） | 不再有 Bots 本地 Item 域（旧 Activity/Item 被取代删除） | 任务/项目状态、看板、Timeline、活动与评论统一归 Matter；Bots 只做绑定与投影 | 不建 sidecar、`item_events`、七列看板或本地状态机 |
| 任务/项目主状态、看板、Timeline、活动与评论 | Matter ISS/PRJ/Timeline/Activity/Comment（`issue-controller`/`project-controller`/`comment-controller`） | `issueId`/别名、baseRev 缓存、意图与同步状态、门禁映射、Timeline 投影幂等键、UI 只读块 | 不把 Matter 状态当本地 status 可独立改写；冲突不自动覆盖；不自建第二套看板/活动/评论 |
| 执行步骤 step 与报告 | DSH Session log/projection（`todo/write`、turn/step、`sessionStats`/`tokenUsage`）→ ISS Timeline（投影） | 投影适配器按幂等键写 step/报告（≤4KiB）；WorkerRun 关联 `sessionId`/`workerRunId`；只读汇总运行中/等待/失败 | 不要求模型手动镜像状态；不写第二份会话进度/transcript；Matter 与 DSH 各守其原始事实 |
| WorkerRun 调度与 attempt 策略 | Bots Worker 域 | 队列、租约、重试、预算、WorkerRun 记录、Item 关联 | 不重造 DSH session turn/end 状态机（由 projection 派生）；不重写 Agent Channel Handoff |
| Worker 会话事实 / 外部 Handoff | DSH Session log / Matter Agent Channel | 引用 sessionId/handoffId；读取状态、result、usage、approval 并映射 | 不把本插件 lease 与 Agent Channel lease 并列成两份源；外部 Worker 优先直接用 Agent Channel |
| 跨 agent 消息、请求/回复、Handoff | Matter Agent Channel | Bot/Worker participant 映射、符合业务的房间策略/读模型、原生 UI 复用 | 不创建平行 `group_messages/group_requests`（绑定 Matter 时）；不另造 request/reply 协议 |
| 本地唤醒/投递 | Bot outbox 意图 + DSH 会话 inbox | `mail_outbox` 业务意图、digest、幂等、重试/死信；投递用原生 `followup`/`steer`/`flush` | 不把业务 digest 与 DSH 会话日志各存一份正文；不以自建 timer 重发已完成的 DSH 投递 |
| 定时任务、投递历史 | DSH `ctx.schedule` | Automation 规则、Bot/Item/Group 关联、运行映射/展示 | 不复制 schedule 的 task 记录和完整 `recentRuns` |
| 本机工作树 | DSH `ctx.worktrees`（实验、本机） | 选择/创建/恢复的调用与 Item/Worker 关联 | 本机不另起 git worktree 生命周期；远程缺口单独适配 |
| 用量/费用 | DSH usage/token 投影 + Agent Channel usage 账本 | 归属汇总（Bot/ISS/WorkerRun/chain）、Bots 详情只读块/审计；不进 Timeline | 不估算缺失费用、不做跨币种统一账本 |
| whoCanAsk/members/shares、外部身份 | Bots Access + Matter/DSH identity | Bot 级策略、身份绑定、决策与审计 | 不把 Matter 角色/DSH principal 复制成可独立漂移的第二权威 |

## 5. v1 功能范围

### P0 必须交付

| 功能块 | v1 范围 | 验收要点 |
|---|---|---|
| Bot & Home | BotRecord、名册、Home Chat、预设/模型/权限、家目录 SOUL/MEMORY/skills、暂停/归档/恢复、Home 修复；记忆/技能接入 DSH 原生发现 | 真实 profile 创建 Bot，Home 会话可对话；技能对模型可见；修改 MEMORY 不把无界全文塞入系统前缀；归档/恢复正确 |
| 任务融合（PRJ/ISS/Timeline） | Matter PRJ=项目、ISS=任务、ISS Timeline=step（DSH todo）+ 报告 + 活动 + 评论；Matter promote/adopt/status/comment/回流、真实 assignee/reassign（Bot 为 Matter 成员）与 handoff wake；看板复用 Matter ISS/PRJ 看板并细化；Timeline 嵌入 ISS 详情；Bots 追加 Worker/证据/usage 只读块 | 真实 Matter ISS/PRJ 闭环；baseRev 冲突不覆盖；改派后目标 Bot 被唤醒；ISS Timeline 显示 DSH todo step 与报告；活动/评论为 Matter 既有实现；看板与真相同步 |
| Worker / Dispatch | 独立顶层 Worker 会话、WorkerRun 状态/结果/证据/usage、队列/租约/重试/预算/超时/恢复；本机工作树走原生或薄适配；外部 Worker 走 Agent Channel Handoff/原生 provider | 真实模型从 Bot Home 派发到独立顶层 worker（非 subagent），worker 结束自动更新状态与唤醒 Bot；取消/重启恢复 |
| 通信与协作 | Bot↔Agent Channel participant/member 映射；跨 Bot/Worker 的消息/Handoff/审批/usage；群聊房间的成员/mention/回复策略作为 Agent Channel 之上的产品语义；本地自动 wake 复用 DSH inbox | Bot 作为 participant 真实收发、请求/回复/HANDOFF 成功；绑定 Matter 的房间不写第二份消息/请求记录；静默/跳数/链预算有执行点 |
| Automation & Wake | `ctx.schedule` 作为时间权威；规则↔Bot/Item/Group 映射；事件/Webhook 入站映射；outbox/digest/幂等/重试/死信/人工重放 | 定时/事件触发真实唤醒并关联 Item/Group；投递历史来自 DSH schedule；重复/失败事件不重复触发 |
| Access & UI | owner-only Remote/凭据、Bot 级 whoCanAsk/成员/分享的最小模型、审批与问题映射；官方 `ui-sidebar` 再设计的左侧两列导航（rail 56px + 右列 224px，官方入口收编）；Bots 入口/面板与 ISS 详情只读块；看板复用 Matter；群聊走 `@matter/ui-agent-channel` | 非 owner 无法管理；外部求助经过授权；默认 profile 为官方导航两列再设计且无自建壳/重复原语/第二套看板；亮暗/390 窄屏可用 |
| Observe | needs-you/worker 计数、用量归属、审计、保留期清理、health 摘要 | 计数与实际 Worker/ISS/审批一致；usage 可追溯到 ISS/Worker/chain；清理不删业务真相 |

### P1/P2（v1 后按价值排序）

- **P1**：完整房间回合/远端成员、Automation 面板高级操作、Look around（定期只读巡检）、Memory tidy-up（可审阅/Undo）、Worktree/执行主机远程、Matter/Orca 外部执行适配完善。
- **P2**：Slack/GitHub/Linear/Discord 等 Orca 式 connectors、paired computers、多用户 shares/共享 L3、DAU 级配额/计费治理。
- **不做/不替代**：自建 Agent loop/会话存储、自建 Agent Channel 协议、把 subagent 当 Worker、在默认 profile 停用官方 ui-sidebar、自建 Activity/Item 与七列看板、自建第二套任务详情/导航。

## 6. 工具驱动与预设设计

### 6.1 预设分工

| 预设/角色 | 模型可见能力 | 禁止/不默认 |
|---|---|---|
| Matter Bot 协调者（现 `matter`） | 任务/项目工具走 Matter 既有 `tool-issue`/`tool-project`/MCP（ISS/PRJ/Timeline/活动/评论）；Bots 仅 Dispatch/Worker 派工与 Bot 身份/绑定；群聊走 Agent Channel；原生 `ask_user_question`、`schedule_*`；不默认给会话内 `subagent`/`subagent_fork`；不再暴露 `activity_*`/`bot_group_*` 工具集 | 不给 bash/fs 执行工具；不把会话内 subagent 作为跨会话派工；不做全局插件根注册后按名 mask；不建第二套任务状态机 |
| Matter Worker（现 `matter-worker`） | 执行工具（bash/pwsh/fs/search/jobs/skills/todo/压缩），可按需保留会话内 subagent 做 worker 内部临时子任务 | 不给 Bot 层 Item/Worker/Group 编排工具；不读写其他 Bot 的 Home 数据 |
| 可选 scratch 预设 | 会话内 subagent/fork，仅作不留痕、不跨会话的临时分析 | 不创建 Item/Worker，不进入 Bots 名册 |
| 普通 `standard`/其他 | 原能力不变 | 不向它们暴露 Bot 专属工具；默认工具面不增加插件根工具 |

### 6.2 工具注册与作用域

- 通用 Bot 域工具通过一个 preset 插件行注册，天然只属于目标 preset 作用域；仅 Bot Home 可用的动作在 `agent/created` 的 `agent.ctx.tools.register()` 注册，并同时由插件 effect 与 `agent.ctx.effect()` 持有释放。
- 不再使用插件根 `ctx.tools.register()` + 对非 `matter` Agent `restrict({deny})` + 按 `'matter'` 字符串 guard 的模式。`ctx.tools.guard()` 只校验真实所有权（是否 Bot Home、是否拥有该 Item/Worker/房间/WorkerRun），不校验 preset id。
- 工具测试必须断言最终模型可见工具快照：Bot Home、普通 `matter` 会话、`matter-worker`、`standard` 四种上下文；不能只测内部函数。
- 工具数量不是指标。一个 Bot 层动作一个工具；合并只对同层同语义动作做。工具描述与系统提示不重复规则；改前后测首轮 prompt token。

### 6.3 状态驱动

- 模型调用领域动作后，域服务立即记录**它决定的事实**：`dispatch` 创建 WorkerRun/Item 关联、`assign` 改负责人、`settle` 记录交付证据与终态、`bind` 记 Matter 意图。
- 其余状态自动派生：Worker 会话 running/failed/succeeded、worker 可用容量、ISS 执行子状态、step 进度、needs-you 计数、用量等从 Host-only projection/会话日志/WorkerRun/Agent Channel 读模型与 Matter 权威计算；看板分组与列来自 Matter `groupIssuesBy`/状态字段；模型不为「保持状态一致」每回合调用状态同步工具。
- 业务门禁（证据、交付物 `noDeliverableReason`、活跃 worker/automation/PR、Matter `baseRev`、forceReason）放在唯一域方法与 Matter 控制器以及 `ctx.tools.guard()`；不依赖提示词「请记得」。
- Bot 唤醒消息只给事实与下一步（activityId/itemId、变化、需要的动作、幂等键），投递用原生 `agent.followup`，回执用 `sessions.flush`/会话日志；模型无需对消息本身作确认工具调用。
- 任务状态与 `NO_REPLY`/quiet 等是 Bot 层行为约定，不是「必须调用某个工具」的替代品；重复消息用 idempotencyKey/原生 message id 去重。

## 7. 实现计划

### V0（先于任何实现）原生地基验证

按审定报告 V0：隔离 Web profile 声明新 preset（如 `probe-bot`）→ 创建两个独立顶层会话 → 验证 `session_send_message` 与 Host `followup/steer/flush` 两种本地投递 → 以 Bot 身份接入真实 Matter Agent Channel（消息/Handoff/回复/usage/审批/事件唤醒）→ 记录边界与证据。**V0 失败先修地基，不进入 R1；V0 通过才锁定通信/Worker 方案。**

### R1 工具面与预设收敛（最先落地的小 PR）

删除插件根全局注册与按 preset 名 mask；把 Bot 域工具按作用域装配；协调者默认移出 `subagent`/`subagent_fork`，与 Worker 派工区分；加入四种上下文工具快照、所有权 guard、错误边界测试。验收：只有一套跨会话派工入口；普通会话看不到 Bot 工具；无 `'matter'` 权限字符串；首轮 prompt token 测量。

### R2 Bot & Home / Access / Context

保留 BotRegistry/Home；把记忆/技能改为原生 instructions/skill catalog/`agent.inject`；实现 Bot 级 whoCanAsk/成员/分享最小策略并接入外部入口；Home 权限/模型/preset 与暂停/归档/恢复真实验证；补齐 Bot↔Agent Channel member 绑定（V0 结果）。验收：真实 profile 创建/修复 Home；技能可发现；whoCanAsk 拒绝未授权外部求助；MEMORY 不再全文动态进系统提示。

### R3 任务融合与 Matter（ISS/Timeline/看板复用）

不再自建 Activity/Item 域与七列看板；任务/项目状态、看板、Timeline、活动与评论真相归 Matter ISS/PRJ（`issue-controller`/`project-controller`/`comment-controller`）；Bots 只做绑定、受控写回与门禁映射；ISS Timeline 投影适配器（`todo/write` + turn/step → step，Worker 终态 summary ≤4KiB → 报告，幂等 `sourceId`）；Bot 角色映射为 Matter 成员/assignee/participant；iss/PRJ 看板复用 ui-matter `BoardView`/`groupIssuesBy` 并细化（卡片 step 进度、Bot 徽标、needs-you）；ISS 详情复用 `IssueDetailView` 并融合 Timeline/活动/评论/Sessions/Review/交付物/`dsh-bots/*` 只读块。验收：真实 Matter 上完成一条 ISS→Worker→step/报告→证据→done→回流；reassign 到另一 Bot 自动唤醒；ISS Timeline 有 step 与报告；看板与真相同步；无 Bots 自建看板/Item 详情。

### R4 Worker / Dispatch

Worker 坚持独立顶层 DSH 会话；用 Host-only session projection/sessionController 原生观察派生 WorkerRun 状态与重启恢复；队列/租约/重试/预算保留在 Worker 域；本机工作树优先 `ctx.worktrees` 或明确 adapter，远程走 exec-host；外部 Worker 以 Agent Channel Handoff/原生 provider 对接，删除自建重复协议；`worker_*` 工具只在 Bot Home 作用域。验收：真实模型回合完整闭环（Matter 事件→Bot Wake→dispatch 独立 Worker→Worktree→结果/证据/usage→Item/Matter→看板）；取消/重启/容量/预算通过；无自写 session 状态机与第二套 Handoff lease。

### R5 通信/协作与 Automation/Wake 收薄

绑定 Matter 的 Bot/房间全面改走 Agent Channel：只保留映射、房间策略与读模型，移除 `group_messages/group_requests/group_matter_links` 的权威副本（迁移策略另定）；群聊 UI 复用/包装 `@matter/ui-agent-channel`；Automation 只保留规则/关联，任务与历史归 `ctx.schedule`；事件/Webhook 入站做薄入口；BotWake 只保留 outbox 业务意图与 digest，物理投递用原生 API。验收：Bot 作为 participant 完成真实 request/reply/handoff；一条消息只在一处权威；schedule 账本一份；定时/事件/失败恢复真实通过。

### R6 UI / Obs / 可选范围

恢复官方 `ui-sidebar` 为默认并**再设计为左侧两列导航**（rail 56px 图标列 + 右列 224px 列表列，官方既有入口全部收编；槽位内组合或向 `ui-sidebar` 上游 propose 两列模式 + 本地 profile 覆盖，R6 前保留 `DSH_BOTS_SIDEBAR_SHELL=official` 回退）；Bots 入口/Home/Settings/频道映射经公开 slots + 官方组件；看板复用 Matter ISS/PRJ，ISS 详情复用 ui-matter；删除自绘壳/原语/自建看板/Item 详情/30s 轮询；完善通知/用量/审计；依次决定并验证 P1/P2（Look around、Memory tidy-up、远程 SSH/pair、connectors、shares L3）。验收：默认 profile 无缝使用两列导航且官方入口无丢失；Bots 与 ISS/PRJ 页面真实已认证通过；审计/用量/清理可追溯；未纳入 v1 的能力有清晰降级。

### 先删/后删清单（R1–R5 随对应阶段）

- R1：插件根工具注册 + 非 matter mask/guard-by-preset、协调者默认 `tool-subagent`/`subagent-fork`。
- R4：DshAdapter 自维护 WorkerRecord/turn 状态主路径、`session/event` 自订阅副本；本机 `WorktreeManager` git 生命周期；worker/worker-cli 中与 Agent Channel/原生 worker provider 重复的协议。
- R5：绑定 Matter 的 `group_messages/group_requests/group_matter_links` 权威、自建同义房间状态机/链预算双写；`automations` 的 schedule 任务/历史镜像；BotWake 对原生 inbox/flush 的重复正文/账本。
- R3：自建 Activity/Item 域（sidecar、`item_events`）、七列看板（`getBoard`/`getActivity` 自建读模型）、`workspace/BoardView.tsx`、`workspace/ItemDetail.tsx`、`board-store` 与 `activity_*` 工具集；任务/项目/评论改走 Matter。
- R5：自建 `bot_group_*` 群工具与自绘房间 UI（改走 Agent Channel 与 `@matter/ui-agent-channel`）。
- R6：默认停用官方 `ui-sidebar` 的 patch；自绘 Sidebar 壳/基础原语；Bot/Matter 私有 UI 里与官方能力重复的面板；第二套导航（官方一列壳与两列再设计并存）。

## 8. 验收计划

### 8.1 必跑端到端场景

1. **Bot & Home**：真实 profile 选择新 Bot 预设创建会话；Home 创建/重启恢复/归档恢复；记忆修改、技能加载与工具可见性。
2. **跨会话本地投递**：Bot A 经原生 `session_send_message`/内部 BotWake 向 Bot B 投递；空闲、运行中、冷恢复、归档拒绝、重复投递幂等。
3. **Matter Agent Channel**：Bot 作为 participant/requester 在真实/隔离 Matter 频道发消息、请求 HANDOFF、收 reply/result/usage/审批；确认不写第二份本地房间权威。
4. **ISS→Worker→Matter 完整闭环**：Matter issue/project 事件唤醒 Bot Home → dispatch 独立顶层 Worker → worktree 执行（`todo/write`/turn/step 与终态 summary ≤4KiB）→ Timeline 投影为 ISS Timeline step/报告 → Worker 结束投影自动更新 → BotWake → 受控 settle 带证据/交付物 → Matter status/comment 回流 → ISS/PRJ 看板与 ISS 详情 Timeline 更新。
5. **Assignment**：ISS 改派给 owner 或其他 Bot（Matter 成员/assignee，`setAssignees` + `baseRev`），目标 Bot 被唤醒并保留链接/评论；未授权改派拒绝。
6. **Automation/Delivery**：schedule 定时、事件/Webhook 触发、失败重试/死信/人工重放；任务/历史只有 `ctx.schedule` 一份。
7. **权限/审批**：owner-only Remote、whoCanAsk、Agent Channel 身份/角色、Worker runtime approval/needs-you 进入 ISS/看板/详情块。
8. **重启与恢复**：Host 重启后 Bot Home、WorkerRun/worker 会话、outbox、schedule、Agent Channel 映射恢复一致。
9. **UI**：官方左侧导航两列再设计（rail 56px + 右列 224px，官方入口收编）在场；Bots 入口/Home/Settings、ISS/PRJ 看板复用与 ISS 详情融合、频道只读映射真实页面；亮暗/窄屏可用。

### 8.2 非功能与门禁

- 不变量：无自建 Agent loop/会话存储；无插件根全局工具+preset 名安全判定；绑定 Matter 后无第二份消息/HANDOFF/计划状态；无未捕获/静默降级；错误按 code 路由。
- 默认诊断：metrics/log 只带 ids/code/duration，不打印正文/密钥；owner-only Remote 默认拒绝；凭据仅引用解析。
- 观察与成本：工具 schema token 前后测量；Matter Agent Channel 超额/限流/审批失败可观测；Bots 的 Item/Worker/chain 用量可对账到原生记录。
- 文档：原规格 §2.2/§4.3/§6.3/§15/§16/§17/§18 按本设计修订；在 `plugins/dsh-bots/docs/` 保留汇总图、能力清单、本设计；任务模型融合与两列 UI 见[设计任务书](../../../.agents/specs/2026-12-26-matter-bots-redesign-design-brief.md) §2.6/§8；实现完成后更新包 README 与 Agent Notes。运行 `git diff --check` 与相关链接检查；每阶段 PR 用真实 profile 结果作为验收证据。

## 9. 已拍板项（#178，2026-12-26 老板拍板）

下表对应[设计任务书](../../../.agents/specs/2026-12-26-matter-bots-redesign-design-brief.md) §7.1：老板 2026-12-26 按推荐拍板 A 组八问（「a，只有看板用 matter 的 iss，timeline 嵌入 iss」→ 全按推荐；看板与 UI 按新意见调整），五问结论如下：

| # | 问题 | 拍板结论 |
|---|---|---|
| 1 | Worker 是否作为 Bot 名册中的长期 Bot，还是只存在于 `worker_runs`/Agent Channel 执行者 | **独立顶层 DSH Worker 会话，不进 Bot 名册**；Bot 在任务里的角色映射为 Matter 成员/ISS `assignee`/Channel participant |
| 2 | 是否把 Matter Agent Channel 作为 v1 必需依赖；本地无 Matter 模式 | **Matter Agent Channel 为 v1 默认权威；本地仅显式降级，同接口最小本地 backend，不维护第二套协议** |
| 3 | 群聊 Room 是否直接以 Agent Channel 频道为后端、是否自建房间面板 | **复用 Agent Channel 频道、原生面板（`@matter/ui-agent-channel`）与读模型**；Bots 只做映射、房间策略与读模型（与设计任务书 §8.7 B1=A 一致） |
| 4 | 是否接受实验 `ctx.worktrees`（仅本机）为 v1 依赖；远程 Worker/SSH 是否进 v1 | **本机用原生 `ctx.worktrees`；远程列 P1 并单独验收 exec-host/SSH 边界** |
| 5 | 外部 connectors / paired computers / shares L3 / Look around / Memory tidy-up 的优先级 | **只列 P1/P2，不阻塞 v1 主闭环** |

- 其余已拍板（设计任务书 §7.1）：协调者默认移除 `subagent`/`subagent_fork`（需保留则单独 scratch 开关）；群聊与远程执行排在核心 Bot/ISS/Worker 闭环之后；`dsh-timeline` 实验 bundle 不默认（Timeline 语义已改为 ISS 下 step/报告/活动/评论，不把看板交给实验 bundle）。
- 任务模型拍板：Matter PRJ=项目、ISS=任务、ISS Timeline=step（DSH todo）+报告+活动+评论；Bot/Matter/Timeline 一套；Bots 自建 Activity/Item 与七列看板删除（§2.2）。
- UI 拍板：看板复用 Matter ISS/PRJ 看板组件并细化；Timeline 嵌入 ISS 详情；左侧官方导航再设计为 Orca 风格两列（官方入口收编），自绘壳删除（设计任务书 §8.2、§8.7）。
