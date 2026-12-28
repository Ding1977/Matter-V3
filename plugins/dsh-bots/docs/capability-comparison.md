# Bots 能力对照清单

- 日期：2026-12-26（2026-12-26 老板拍板更新：「Item / Activity」被 Matter ISS/PRJ/Timeline 融合模型取代，见下文 §3）
- 基准：安装版 DSH `0.4.0-alpha.1`；Matter 仓库现状（Agent Channel / ISS / PRJ）；`plugins/dsh-bots` 上一版 `main` `bb389ae0` 与现有 S0–S8b 原型
- 图例：`【原生】` 已有且可直接用；`【部分】` 只有部分或需适配；`【无】` 没有。上一版列：`【有】` 已实现并有单测/隔离测试；`【部分】` 只有部分；`【原型】` 已实现但主要靠 fake/隔离验证，真模型/Matter 真链未验；`【无】` 未实现
- 说明：「上一版」包含尚未真实验收的代码与测试，不等于已生产可用；Matter Agent Channel 的完整性与生产验收见 [Agent Channel 子系统文档](../../../docs/subsystems/agent-channel.md)

## 1. Bot 身份、Home 与上下文

| 应该有的能力 | DSH / Matter 具备 | 补充什么能力（Bots 层） | 上一版中有什么 |
|---|---|---|---|
| 持久 Bot 身份与名册 | 【部分】DSH 有 Session、Agent preset、session 持久化；Matter 有频道 participant/member id；无跨会话 BotRecord/名册 | BotRecord（id/name/host/folder/agent/model/permission/paused/notifications/order）、Bot 名册、Home 会话引用、Bot↔Matter member 映射 | 【有】BotRegistry/BotRecord/bot_events；create/update/pause/archive/restore；DTO 与成员投影 |
| Bot 家目录与文件约定（SOUL.md、MEMORY.md、memory/、skills/） | 【部分】DSH 有 instructions、skills、systemPrompt、storageDomain；没有 Bot 家目录约定。Matter 无 | 根目录内安全分配 folder；创建/读取/投影 SOUL、MEMORY、skills；本地与执行主机路径隔离 | 【有】home-dir + exec-host 家目录：0700、只缺失时创建、SOUL/MEMORY/skills 投影；S8b 远程家目录 fake/隔离测试 |
| Home Chat：长期顶层会话与默认装配 | 【原生】DSH sessionController.create/resolveAgent、agentPresets、selectModel、permissionPresets、sessions.flush、会话恢复 | 创建并绑定 Bot Home 会话；应用 preset/model/permission；归档/重启/缺失时修复；回写 homeSessionId 与状态 | 【有】ensureHomeSession、createHomeSession、首轮/恢复修复、Home 权限和模型应用 |
| 记忆按需加载与 Bot 技能发现 | 【原生】DSH systemPrompt.section、agent.inject、skill-filesystem、tool-skill、skill catalog、agent-instructions | Bot 文件索引化；稳定短规则进系统提示；详情按需读取或 agent.inject；Bot skills/ 接入原生 skill 发现；技能 DTO 与模型能力一致 | 【部分】SOUL/MEMORY 全文经动态 systemPrompt.section 注入；skills 只见 DTO；未用 agent.inject，未接入原生 skill catalog |
| Look around 与 Memory tidy-up | 【部分】DSH 有 schedule、agent 会话、辅助模型、工具调用；无 Bot 专属的只读巡检与记忆整理产品流程 | 设计可配置的后台巡检（只读、给建议、不写）与记忆整理（无写工具、可审核/可回滚/可 Undo）；纳入调度与用量 | 【无】未实现 |
| Bot 暂停、归档、恢复、清理与通知设置 | 【部分】DSH Workspace/Session 可归档与删除；Matter 无 Bot 生命周期 | Bot 级 pause/archive/restore；归档时取消 outbox/排队 job/worker；恢复；清理历史；通知与侧栏排序 | 【有】pause、archiveBot/restoreBot、归档钩子取消 pending、清理任务；Home 修复 |

## 2. 会话、通信与协作

| 应该有的能力 | DSH / Matter 具备 | 补充什么能力（Bots 层） | 上一版中有什么 |
|---|---|---|---|
| 多类型会话与 Bot 会话索引 | 【部分】DSH 有 sessionController、sessions、session log、summary、session-reference；Matter Agent Channel 有频道/消息/线程；无「每个 Bot 的会话集合」统一索引 | Conversation 记录：Home、任务/线程、Worker、外部频道、Automation、群成员席位；关联 Bot/Item/Worker/Room；摘要与引用在 DSH | 【部分】Home 会话、Worker 码会话、群房间；Activity 关联 timeline 根；无统一 Conversation 实体 |
| 本地会话投递/唤醒（inbox） | 【原生】DSH resolveAgent + createUserMessage(agent-message) + followup/steer + sessions.flush + 会话日志；无业务事件路由 | 薄投递适配器：把 Bot 层事件转成有界 digest 与可追踪 wake；物理回执用原生 flush/会话日志；业务幂等留在 outbox | 【有】BotWake 经 resolveAgent/followup/flush，source dsh-bots-wake，mail/digest/重试 |
| 模型可见的临时跨会话消息 | 【部分】DSH session_send_message（Web 默认关闭、单向文本、仅用户显式要求、只回执不等待回复）；Matter Agent Channel 可持久通信 | 决定是否向模型暴露 ad hoc 消息；Bot/Worker 持久通信优先走 Agent Channel；本地唤醒不暴露通用 session_send_message 给所有 Agent | 【部分】无原生 session_send_message 集成；有 bot_group_* 群工具和内部 followup |
| 跨 agent/跨主机持久消息、频道、请求-回复 | 【原生】Matter Agent Channel：频道、participants、seq、message/request/reply/result、read/ack、matter_channel MCP、matterChannels Remote、@matter/ui-agent-channel | Bot↔channel participant/member 映射；Bot 会话↔频道/线程映射；Item↔消息/handoff 引用；绑定 Matter 后以 Agent Channel 为唯一权威 | 【原型/重叠】BotGroups 自建 group_rooms/messages/requests 并在绑定 CHN 时镜像；MatterChannelClient requester；真实 Matter 链未验；双份真相风险 |
| 可靠 Handoff（租约、重试、死信、审批、用量） | 【原生】Matter Agent Channel 完整 Handoff 生命周期、lease/heartbeat、retry/dead、预算/限流/链深度、审批、usage/Webhook；@matter/agent-channel-worker 支持 DSH/OpenCode worker | WorkerRun/派工与 Agent Channel Handoff 映射；Bot 作 requester；审批、失败、用量回看板/Item；不重造 request/lease 协议 | 【原型】MatterChannelAdapter/MatterChannelClient 只做 requester；另有自建 WorkerRuns 租约/重试；OrcaAdapter；真实 Orca/Matter 链未验 |
| 多 Bot Group/Room 协作（mention、回复顺序、quiet、远端） | 【部分】Matter Agent Channel 有频道/消息/参与者/请求/HANDOFF/远端可达；DSH 仅有 subagent 树内 send_message、普通会话消息与通用 ctx.im；缺多 Bot 房间回合语义 | 在 Agent Channel 上定义房间策略：@mention、replyMode、quiet/NO_REPLY、成员回合与回复顺序、远端成员、group-origin Item/Automation；IM/频道只作 transport | 【原型】BotGroups 房间/消息/请求状态机、mention/quiet、chain 预算、群聊工具与 UI；fake 验证；真实模型回合、Matter post/read、steer 未验；且自建协议重复 Agent Channel |
| 外部通道/连接器入站 | 【部分】DSH Host 有 IM/connector 能力与 webhookRuntime；Matter Agent Channel 有 Webhook/SSE/MCP 与原生面板；Slack/GitHub/Linear 等 Orca 式连接器未在 Bots 上落地 | Connector Gateway：外部身份/会话→Bot/房间映射；入站事件鉴权、去重、wake/route；v1 明确支持哪些 connectors | 【部分】Matter SSE/event consumer、Matter Channel poll/read、自有 webhook 路由；无 Slack/GitHub/Linear connector |

## 3. 任务模型融合：Matter ISS / PRJ / Timeline 与 DSH 执行（原 Item / Activity 被取代）

| 应该有的能力 | DSH / Matter 具备 | 补充什么能力（Bots 层） | 上一版中有什么 |
|---|---|---|---|
| 项目 = Matter PRJ，任务 = Matter ISS（对标 Orca 项目/Tasks） | 【原生】Matter PRJ（`project-controller`：状态/里程碑/健康/成员）与 ISS（`issue-controller`：七态 backlog/todo/in_progress/in_review/done/canceled/duplicate、priority、type、assignee、labels、due、parentId、项目上下文）；DSH 只有单会话 Todo/Timeline | **不再新增跨会话 Item 实体**：PRJ=项目、ISS=任务，真相与状态机归 Matter；Bots 只做绑定/受控写回/门禁映射与 Bot 成员/assignee/participant 映射（旧 Activity/Item sidecar+`item_events` 被取代删除） | 【旧】BotActivity sidecar（七列 planned/…/archived）、`item_events`、`getBoard`/`getActivity` 自建读模型：**删除**（R3） |
| ISS Timeline = step（DSH todo）+ 报告 + 活动 + 评论（Timeline 嵌入 ISS） | 【原生】Matter `activity`/`comment`/`session_link`（`matterIssues/getSessions`、`matterComments/list|create`）；DSH `todo_write`/`todos` 投影、`dsh-timeline` 任务树与 report、Worker summary ≤4KiB；`ui-matter` `issueDetailSessionBlocks`（sessions/review/timeline）与 `IssueActivityBlock` + 评论框（真实源 `getSessionReviews`/`getSessionTimeline` 待接通） | Bots 投影适配器：`todo/write` + turn/step → ISS Timeline step，Worker 终态 summary → 报告与 ISS 交付物，幂等 `source_kind/source_id`；活动/评论复用 Matter 现有域；看板复用 `ui-matter` `BoardView`/`groupIssuesBy`（#179 核实导出）；Worker 子行/证据/usage 作 Bots 只读块经 `registerDetailBlock` 接入 | 【旧】自建 Timeline 读取与七列看板：**删除**；Bots 不再造第二套 Timeline/活动/评论 |
| 任务分配给 owner/其他 Bot（assignee/reassign）与 Bot 在任务里的角色 | 【原生】Matter `IssueDto.assignees` + `setAssignees`（成员 id、`baseRev`）、`member(kind=agent)`、Channel participant；`matterIdentity/registerAgent` | Bot 映射为 Matter 成员/assignee/participant；改派写 Matter `setAssignees` 并唤醒目标 Bot；不改 Matter 角色/授权 | 【旧】Activity 固定按 botId 无 assignee/reassign：**删除**；改用 Matter assignee |
| Matter ISS/PRJ 绑定、受控写回、评论、事件回流 | 【原生】Matter ISS/PRJ 领域 API/MCP（`matter_issue`/`matter_project`/`matter_timeline`/`matter_comment`）、项目上下文、评论、状态、交付物、rev、事件流、`agent-channel` 写 `session_link` | Bot↔member、受控写回与门禁映射；baseRev 冲突不覆盖、幂等意图；SSE 事件→wake；任务/项目工具直接走 Matter 既有工具面 | 【旧】BotMatter promote/adopt/status/comment 原型改走 Matter 既有控制器；fake 测试保留为适配器测试 |
| 执行子状态、step 进度、needs-you 自动派生（Worker/Timeline/自动化） | 【原生】DSH session/agent 状态、`todos`、turn/step、`sessionStats`/`tokenMeter`、`timeline` 投影；Matter Handoff 状态/用量 | Host-only projection + 域服务汇总：step 进度、WorkerRun 状态、运行中/等待/失败、needs-you 计数由函数/投影计算；看板列/分组复用 Matter `groupIssuesBy`；模型无需镜像事实 | 【部分】TimelineExecutionReader、usage projection 保留为只读观测；自建看板列推导被 Matter 取代 |
| 完成门禁、交付物、阻塞、活跃 Automation/Worker/PR 守卫、force 审计 | 【部分】DSH 有 approval/permission/ask/userQuestions；Matter 有 issue 状态/交付物门禁（`noDeliverableReason`）/`baseRev`；无 Bots 专属跨系统关闭门禁 | 门禁映射与受控写回：证据/交付物、活跃 automation/worker/open PR 检查、forceReason 审计；工具与 Remote 共用；不建本地状态机 | 【有/部分】BotTransition 门禁映射保留（收薄）；`activity_transition` 等 `activity_*` 工具删除，改走 Matter `setStatus` 与门禁映射 |

## 4. Worker / Dispatch 与工作树

| 应该有的能力 | DSH / Matter 具备 | 补充什么能力（Bots 层） | 上一版中有什么 |
|---|---|---|---|
| 独立顶层 Worker 会话与派工 | 【原生】DSH sessionController 能创建/恢复顶层会话（preset/cwd）；子代理 subagent 仅会话内，不等价；Matter Handoff 可派外部 Worker（写 `session_link`） | Worker/Dispatch 实体：属于 Bot、可独立运行/恢复/取消/重试的顶层 DSH 会话；关联 ISS 与 `sessionId`/`workerRunId`；明确不是 subagent；任务为 Matter ISS，Worker 在任务里的角色映射为 assignee/participant | 【原型】WorkerRuns.startRun + DshAdapter 创建独立顶层 worker 会话；真实模型链未验；`worker_*` 收敛为 Bot Home 作用域内单一 dispatch 入口 |
| WorkerRun 生命周期、结果、证据、用量回传 | 【原生】DSH session 事件/projection、`todo/write`、turn/end、`tokenMeter`、assistant result；Matter Handoff 状态/result/usage | WorkerRun 状态机（queued/starting/running/succeeded/failed/canceled/dead）；结果摘要 ≤4KiB → ISS Timeline 报告与交付物，证据/PR 链接；总用量归属到 ISS/Worker/Bot 但**不进 Timeline**；终态 wake Bot | 【原型】WorkerRuns、DshAdapter 订阅 session/event turn/end、结果归一化、usage 采集；fake 测试；终态投影到 ISS Timeline 为 R3 新增 |
| Worker 并发、队列、租约、重试、超时、预算、重启恢复 | 【无】DSH schedule 只负责定时投递，subagent capacity 只管同树；无跨会话工作队列 | Bot 层 dispatch 队列：Host/Bot 并发上限、优先级、依赖、lease/heartbeat、重试/退避、死信、预算、重启对账 | 【原型】BotScheduler + WorkerRuns：lease/heartbeat/attempt/budget/dead/reconcile；fake 时钟与假适配器，真实压力未验 |
| Worker 模型工具面（start/status/stop/send） | 【无等价物】DSH subagent 工具属于会话内委派；schedule 不是 worker；需 Bot 层自己的跨会话派工工具 | 明确命名与语义的 Bot 层派工入口，仅 Bot Home 可见；按真实所有权 guard；与 subagent 的区别写清；不再是全局注册后按 preset 名 mask | 【有/需改】4 个 `worker_*` 工具全局注册后按 preset 名 mask+guard：收敛为 Bot Home 作用域单一 dispatch 入口（R1/R4 定稿）；`activity_*` 10 个工具删除、任务走 Matter 工具；`bot_group_*` 3 个删除、改走 Agent Channel |
| 本机/远程工作树与执行主机 | 【部分】DSH ctx.worktrees（实验、仅本机、execution host 拒绝），execHost 可做远程；Matter/外部 worker 自管环境 | 本机 worker 优先接原生 worktrees；远程主机选择、工作树/分支/PR 证据、清理策略；跨主机缺口显式建模或上游 | 【原型/重复】自建 WorktreeManager（本地+远程 git/lock/table，1260 行）；S8b execHost fake/隔离；真实 SSH 未验，本机重复原生 |（老板拍板：本机用原生 `ctx.worktrees`，远程列 P1）
| 外部 Worker 适配与运行时审批 | 【原生】Matter Agent Channel worker runtime + DSH/OpenCode ACP；Orca orcad/RPC 生态脚本；DSH subagent 外部后端与 approval 桥 | 外部 Worker provider 接口：注册/启动/查询/取消/结果/usage/审批映射；优先复用 Agent Channel Handoff；审批与 needs-you/Item 对齐 | 【原型】DshAdapter、opencode2/claude-acp/codex-acp 外部适配、MatterAdapter、OrcaAdapter、权限快照；fake/隔离；真实 Orca/Matter 未验；审批未映射成 Item blocker |

## 5. Automations、投递与调度

| 应该有的能力 | DSH / Matter 具备 | 补充什么能力（Bots 层） | 上一版中有什么 |
|---|---|---|---|
| 定时 Automation | 【原生】DSH ctx.schedule：持久任务、cron/rrule/at/every 等、目标会话、暂停/恢复、投递历史、模型工具/Remote；Matter Agent Channel Webhook 另算 | Bot/Item/Group 关联、启用/暂停、目标与运行映射；时间与投递历史以 schedule 为唯一权威，不镜像 schedule 任务/历史 | 【原型/重复】BotAutomations 表、recentRuns，另调 schedule.create/edit/delete/run；与 schedule 双份任务/历史；真实定时模型回合未验 |
| 事件/Webhook Automation | 【部分】DSH webhookRuntime 有 register/dispatch；Matter Agent Channel 有完整 Webhook 订阅/HMAC/重试/死信；无现成 Orca 式 connector event 体系 | 入站事件鉴权、过滤、订阅与幂等；事件→Bot/Item/房间路由；调用 schedule.submit/原生投递；不复制任务账本 | 【原型】自建 POST webhook 路由（Bearer）、`<subId>:<eventSeq>` 幂等、触发 wake；测试 fake；无真实外部 webhook 验收 |
| Automation 绑定 Bot/Group/Item、运行历史与完成门禁 | 【需插件】DSH schedule 只认会话目标；Matter Agent Channel 不拥有 Bot Item 语义 | Automation 规则记录（Bot/Group/Item）、运行状态、activity link、活跃 automation 阻止 Item done 与 forceReason 审计；UI 面板 | 【原型】automations 表、activity_links automation、settle 门禁、force/forceReason、recentRuns 同步 schedule history；重复历史 |
| 跨会话 Mail/Wake、outbox、digest、重试、死信、幂等 | 【部分】DSH 有 session inbox/followup/steer/flush/session log；无业务事件→跨会话 Bot 路由；Matter Agent Channel 事件/消息可作来源 | Bots 层 outbox/投递意图：结构化 digest、幂等键、按 Bot 单飞、重试/死信、人工重放；物理投递用原生 flush/会话日志，关联 Agent Channel 事件/消息 ID | 【有】mail_outbox/delivery_slots/digest/retryOutbox/BotWake；fake 测试覆盖 flush 失败、租约过期、重放；本地可用底座 |
| 静默、跳数、链预算、速率与防循环护栏 | 【原生/部分】DSH repeat-tool-reminder；Matter Agent Channel 有请求/链深度/用量/成本/限流；DSH 无 Bot 房间级语义 | 统一 Bots 策略：NO_REPLY、bot-to-bot hop、房间回复模式、链预算、请求速率；能与 Agent Channel 原生预算对接的不要双写 | 【部分】guardrails 常量、NO_REPLY、BotGroups maxRequestDepth/chainBudgets/retry 上限；部分靠假测试；BOT_TO_BOT_HOP_LIMIT 只是常量函数，未统一执行 |

## 6. 访问、界面、观测与运维

| 应该有的能力 | DSH / Matter 具备 | 补充什么能力（Bots 层） | 上一版中有什么 |
|---|---|---|---|
| Owner-only 管理面与凭据引用 | 【原生】DSH Typert Remote、owner 判定、credentials 引用；Matter 有角色/PAT scope | Bot 管理 Remote（create/update/archive/answer 等）owner 校验、凭据只用引用、actor 归属、requestId 幂等 | 【有】BotAdminService `dshBots`、requireOwner、credentials；fake 测试；真实多用户/权限边界未验 |
| whoCanAsk、成员、共享、求助者身份 | 【部分】DSH identity/principal/workspace 角色；Matter 账号成员/频道 participant 角色；无 Bot 级「谁可以问它」与分享策略 | owner/whoCanAsk/members/shares；外部 connector 身份到 Bot 授权；访问申请/授权；跨 Bot 转发权限 | 【部分】BotRecord.whoCanAsk 存/展示/校验字段；没有外部求助入口的执行；shares/S8c 仅设计；成员页只读 |
| Bots UI：左侧两列导航（官方 `ui-sidebar` 再设计）、Bot 面板、ISS/PRJ 看板复用与 ISS 详情融合 | 【原生】DSH layout/slots、官方 `ui-sidebar` 槽位（`sidebar.brand.*`/`sidebar.panellist`/`sidebar.panellist.trailing`/`sidebar.panellist.actions`/`sidebar.workspaces`/`sidebar.settings`/`sidebar.footer.action`）、官方 `ui-primitives`、主题/locale；`@matter/ui-matter` `BoardView`/`groupIssuesBy`/`IssueDetailView`/`registerDetailBlock`/`matterDetailBlocks`、`@matter/ui-agent-channel` 面板 | Bots 只新增 Bots 列表/详情、needs-you 角标、`dsh-bots/*` 只读详情块与频道映射；左侧官方导航再设计为 Orca 两列（rail 56px + 右列 224px，官方入口收编）；看板复用 Matter ISS/PRJ 并细化；Timeline 嵌入 ISS 详情 | 【原型/需改】S7a–S7c 自定义 Bots 侧栏/七列看板/Item 详情/Group UI/Bot 设置：**删除**（R3/R5/R6）；默认停用 ui-sidebar 的 patch 恢复并删除；R6 前保留 `DSH_BOTS_SIDEBAR_SHELL=official` 回退 |
| Needs-you 统计、通知与看板摘要 | 【底座】DSH actionCards/userQuestions/通知、session 状态；无跨会话 Bot 计数 | needsYou/waiting/inProgress/runningWorkers/lastMessage 摘要；badge/toast、看板列、筛选/搜索 | 【有】BotSummary counts、lastMessagePreview/At（usage 缓存）、UI badge/toast、看板列；真实模型状态链未验收 |
| 用量、费用、审计、指标与保留期 | 【部分】DSH tokenMeter/session projection/日志/telemetry；Matter Agent Channel usage 账本；无 Bots 跨会话统一账本 | 按 Bot/Item/Worker/chains 归属 usage（tokens/toolCalls/costMicros/cache）；item/bot 事件审计；仅 ID 的 metrics/logs；retention/cleanup | 【有】dsh-bots-usage host-only 投影、activity_usage、DshBotsUsageCollector、metrics、retention/cleanup；真实成本缺失与跨链对账未验 |
| 多主机/远程执行/配对成员 | 【原生/部分】DSH execHosts/execHostPolicy、远程会话与 remote access；Matter Agent Channel 可跨 Host Worker（HTTP/TLS）；无 Orca 式 Bots paired computers 全功能 | Bot hostId、远程家目录/Home 会话、远程 Worker/worktree、远程群成员/远程访问；跨主机身份与权限、UI 状态 | 【原型】S8b execHost SSH：远程 Bot 家目录/Home 会话/Worker/worktree；fake/隔离，真实 SSH 未验；群聊 remote/paired 未实现；S8a 未实现 |

## 总览结论

- **DSH/Matter 已有且应直接复用**：Session/Agent loop、agentPresets、sessionController/inbox/flush、session projections（含 `todo/write`/`todos`）、tokenMeter、schedule、worktrees（本机，实验）、credentials、Typert Remote；Matter 侧尤其完整的是 **Agent Channel（持久跨 agent 消息 + 可靠 Handoff + 审批/usage/UI）** 与 **ISS/PRJ/Timeline/Activity/Comment（任务/项目/步骤/报告/活动/评论真相，`ui-matter` 看板与 ISS 详情）**。
- **Bots 层必须新增、不能推给底层替代**：BotRecord/Home/记忆技能约定；Matter 绑定/受控写回与 DSH→ISS Timeline 投影适配器（step/报告）；独立顶层 Worker/Dispatch、WorkerRun 队列与预算；Bot 级 outbox/wake；房间映射与 Bot 层权限；Bots 面板与只读详情块（看板/ISS 详情复用 Matter，不重建）。
- **上一版已有但需要改基/收薄**：工具作用域装配、WorkerRun 状态派生与本地工作树、Auto 任务/历史重复、BotGroups 自建协议与 Agent Channel 重叠、自定义侧栏壳、SOUL/MEMORY 全文提示与技能未接入；**被取代/删除**：跨会话 Activity/Item 与七列看板、自建 Item 详情、自建房间 UI 与 `activity_*`/`bot_group_*` 工具集；以及缺少真实模型/Matter/Orca/SSH 验收。
