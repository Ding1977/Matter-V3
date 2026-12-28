# Matter Bots 计划的 DSH 原生能力审定（修订版）

- 修订日期：2026-12-26
- 审定对象：[Matter Bots 规格与计划](../../.agents/specs/2026-12-24-dsh-orchestration-bot-plugin-design.md) 与 `plugins/dsh-bots` 当前实现（`main` `bb389ae0`，插件工作树干净）
- 运行基线：安装版 DSH `0.4.0-alpha.1`（Desktop，`cordis_inspect` 实时服务契约 + 安装版包 README）
- 审定方式：只读源码、规格、安装版文档与运行时服务清单；未修改原计划、未改 profile、未调用付费模型、未连接生产 Matter
- 本版取代上一版结论：上一版把 Bot 层误当成 DSH 会话层内的重复设施，撤回「用 subagent 替代 worker」「用 Timeline/Todo/Goal 替代 Activity/Item」等判断

## 定位前提

Bot 不是 subagent 的别名。DSH 的会话内委派（`ctx.subagents`、`subagent`、`subagent_fork`、`send_message`）活在同一个会话与工作目录里；Matter Bots 要在其之上建立一层**跨会话、跨 agent 的编排与调度**：

- **Bot**：长期身份 + 家目录/记忆/预设 + 一个独立顶层 DSH Home 会话。
- **Activity/Item**：跨会话的工作项，对应 Orca Item；绑定后由 Matter ISS/PRJ 承载主状态、交付物与治理字段。
- **WorkerRun/Dispatch**：把一项工作交给另一个独立会话/agent 执行的持久记录，可跨工作目录、主机与外部执行面；不是会话内子任务。
- **Wake/Outbox 与调度**：把外部事实与执行结果送到正确的 Bot 会话，并按时间、并发、重试和依赖推进 Item。
- **Group/Room 与 Board UI**：多 Bot 协作和主人看板，是这一层的产品面。

计划 §2.2 已明确指出原始缺口：DSH 没有开箱即用的「跨多个独立顶层会话」的调度 Bot。这个判断成立。Bot 层重的就是这一块，不能用会话内原语替代；真正的审定对象应是**这一层是否把 DSH 已经拥有的会话底座也重写了一遍，以及模型工具是否清楚表达层语义**。

## 审定结论

**方向成立，结论为按层修订（Revise），不是推倒重来，也不是照现状放行。**

保留 Bot 编排层：`BotRegistry`、Home 会话、Activity/Item、Matter ISS/PRJ 绑定、WorkerRun/Dispatch、跨会话 outbox/队列、群聊房间、Board/加问题 UI 都属于会话之上才存在的产品实体，DSH 原生没有等价物，不能删。`ctx.subagents` 只解决 Bot 自己某个会话内的临时委派，不能用它替换 Bot 或 Worker。

需要修订的是三件事：

1. **工具装配与路由**：17 个 Bot 层工具不该在插件根全局注册、再按 `matter` preset 名摘除；`matter` 协调者 preset 同时出现原生 `tool-subagent` 与插件 `worker_*` 时，模型没有明确的层选择规则。
2. **工具驱动模式**：WorkerRun 生命周期、Item 执行子状态等由实际 DSH 会话事件与领域操作产生的事实，应由框架和域服务自动记录；不要让模型在每个回合为了「同步」而调用 `worker_status`、`activity_transition`。模型工具只承担真正需要决策的域动作。
3. **底座复用**：Bot 层下面仍大量重写了 DSH 底座——本机工作树、定时任务与投递历史、侧栏壳、系统提示与技能加载。这些不是 Bot 层的存在理由，应改用原生服务或明确标注为跨主机缺口的最小适配器。

## 上一版的撤回与保留

| 上一版判断 | 本版处理 |
|---|---|
| `worker_*`、`WorkerRuns`、`DshAdapter`、worker 队列是 `ctx.subagents` 的重复，应删除并由 subagent 替代 | **撤回**。Worker 是独立顶层会话/agent，subagent 是会话内委派；二者不同层、不同生命周期、不同可见性。WorkerRun/跨会话队列保留，`ctx.subagents` 不充当 Bot/Worker 模型 |
| Activity/Item 是 DSH Timeline/Todo/Goal 的镜像，应由原生任务状态取代 | **撤回**。Item 跨会话存活并映射 Matter ISS/PRJ（Orca Item）；Timeline/Todo/Goal 是单个会话内的执行计划与目标，不能承载跨会话工作项。保留 Item 主状态与绑定；只把每个会话内的执行子状态从原生投影派生 |
| BotRegistry、Home 会话、mail_outbox、BotScheduler 是「与 DSH 并列的 mini-harness」，整体否定 | **撤回整体否定**。这是原始缺口的合法控制面。保留控制面，仅要求其底层传输、时间、会话生命周期尽量复用 DSH 原语，并去掉控制面内部重复的存储副本 |
| 工具在插件根全局注册、再按 preset 名 mask 与 guard；普通 `matter` 会话也看得到 Bot 工具 | **保留**。这是实际装配错误，与 Bot 层是否合法无关，见下文 |
| 同一 `matter` preset 同时给原生 `subagent`/`subagent_fork` 与插件 `worker_*` | **保留但改判**。不是实现重复，而是层语义没有在模型面上区分；需要明确路由或移出协调者 preset |
| 每个回合必须落到 `activity_transition`/`settle`/`ask`/`wait`，但框架没有校验 | **保留**。不是要删 Activity 工具，而是要把可由事实派生的状态自动记录，工具只承载模型决策 |
| 本机工作树、automations 任务账本/历史、侧栏整壳替换、SOUL/MEMORY 全文系统提示与技能未接入原生目录 | **保留**。这些是底座层重复或上下文风险，逐项见下 |

## Bot 层应保留的所有权

| 关注点 | 所有权 | 为什么不是 DSH 原语的重复 |
|---|---|---|
| Bot 身份、名册、家目录、记忆/规则文件、权限/模型默认、Home 会话绑定与修复 | 插件 `storageDomain` + DSH 会话/preset 引用 | DSH 有 Session、preset、Workspace，但没有跨会话的 Bot 名册、身份、家目录约定与 Bots 产品入口 |
| Activity/Item 主状态、阻塞（human/external）、链接、别名（`activityId`/`#n`/`ISS-n`）、Matter 绑定与意图 | 插件域；绑定后 Matter ISS/PRJ 为主状态与交付真相 | 跨会话工作项要活过多个 worker 会话与重启；DSH Timeline/Todo/Goal 属于单会话，且不带 ISS/PRJ 承诺、交付门禁与评论回流 |
| WorkerRun/Dispatch 记录、跨会话并发/租约/重试/预算、跨主机与外部执行面 | 插件编排域 | `ctx.subagents` 只在同一会话树与继承的工作目录内；`ctx.schedule` 只管何时投递；DSH 没有跨独立顶层会话的工作执行账本 |
| 唤醒路由、去重、digest 与投递意图（`mail_outbox`） | 插件编排域；物理投递走 DSH 会话 inbox | DSH 有 `agent.followup`/`sessions.flush` 与会话日志，但没有「哪个外部事件应唤醒哪个 Bot、对应哪个 Item、重试到何时」的跨会话策略与业务回执 |
| 群聊房间、成员、历史、请求语义、Matter Channel 映射与群聊 UI | 插件产品域（是否进 v1 另议） | 原生 `send_message` / `session_send_message` / `ctx.im` 是消息传输；多 Bot 房间成员、历史与请求完成语义不是原生等价物 |
| Bots/Activity 看板、问题卡片、主人通知、Bot 设置 | 插件 UI，通过 DSH slots 与官方组件模式实现 | DSH 没有跨会话 Item 看板与 Matter 问答呈现；但不应以替换官方侧栏壳为代价 |
| Matter ISS/PRJ 的受控写回、幂等意图、事件回流、凭据引用 | 插件集成域；Matter 是工单/项目真相 | DSH 没有 Matter 域模型；这里需要 Host 侧受控写回与主人授权，不能只交给模型直接改工单 |

**判断工具是否合理，不看数量，看它是否表达一个 Bot 层动作。** 17 个工具如果分别对应「读 Item、绑定 Matter、派发 Worker、查询/停止/发送 Worker、设置阻塞、问主人、群内通信」等跨会话动作，就有存在理由；只有当两个工具做同一件层语义的事，或工具描述让模型分不清用哪个层时，才需要合并或删除。

## 仍然成立的问题与修正

| # | 问题 | 证据 | 修正 |
|---|---|---|---|
| 1 | 插件根全局注册 17 个工具，再按 `matter` preset 名对非 matter Agent 做 `restrict({deny})` 与 `guard` | [tools.ts](src/host/tools.ts#L661) 在插件根注册；[tools.ts](src/host/tools.ts#L692) 按 `isMatterPresetAgent` 给非 matter Agent 加掩码；[tools.ts](src/host/tools.ts#L742) guard 以 preset 名放行 | Bot 层工具按组合/Agent 作用域装配：通用 Bot 域工具放进 `matter` preset 的插件行；仅 Bot Home 可用的动作在 `agent/created` 的 `agent.ctx.tools.register()` 注册并双 effect 释放；`guard` 只校验真实 Bot/Home 身份与资源所有权，不把 `'matter'` 字符串当安全边界 |
| 2 | 协调者模型同时看到会话内 `subagent`/`subagent_fork` 与跨会话 `worker_*`；[cordis.patch.yml](cordis.patch.yml#L52) 的 `matter` preset 两者都给了 | 层语义未在工具面出现；没有规则说明临时子任务何时该留痕为 Item、何时该走 Worker 会话 | 在协调者 preset 默认只保留 Bot 层跨会话编排工具，移除 `tool-subagent`/`tool-subagent-fork`（或明确降为「不带 Item 留痕、不跨会话」的 scratch 能力并单独开关）；`matter-worker` 需要时可保留会话内 subagent。工具名/描述统一使用 Bot 层词汇：Item（Activity）、Worker（独立执行会话）、Dispatch；`worker_start` 明确写「创建独立顶层 worker 会话并记录 WorkerRun」，不要与 `subagent` 用同义描述 |
| 3 | 工具驱动依赖模型记账：要求每回合必须调用 `activity_transition`/`settle`/`ask`/`wait`；WorkerRun 与 Item 执行子状态需要模型用 `worker_status` 或状态工具同步；但实现没有在 `turn/end` 校验 | §6.2 的约束是提示纪律；[worker-dsh.ts](src/host/worker-dsh.ts#L290) 各适配器自行订阅 `session/event` 的 `turn/end` 并做重启对账；README 的 Model Experience 要求 Bot 处理 digest 后按工具更新状态 | 保留域写口与守卫，但把**可由事实派生的状态改为自动记录**：`worker_start` 成功即写 WorkerRun + Item 执行 active；独立 worker 会话的 `turn/end`、取消、失败、容量与重启状态由 Host-only session projection/域服务统一派生，不要求模型轮询；终态时由 outbox 唤醒 Bot 决策。`activity_transition`/`settle`/`ask` 留给需要模型意图的业务跃迁（阻塞、交付证据、完成/取消） |
| 4 | 每个适配器各自订阅会话事件并维护 WorkerRecord，退出/崩溃路径靠 `reconcile()` 重建；会话日志是 DSH 的唯一真源，但 WorkerRun 事实分散在适配器内存、worker_runs 表和事件监听里 | `worker-dsh.ts` 的 `records` Map、`session/event` 订阅与 reconcile；`worker.ts` 的 lease/heartbeat/重启对账 | 用一个 Host-only `sessionProjections` 折叠每个 worker 会话的活跃/终态/用量，再由 WorkerRuns 域服务订阅投影变化或读 `stateOf()` 落必要账；重启时从会话日志/投影恢复，不另造一套「会话状态机」。租约、重试、预算策略仍归 WorkerRuns，因为它们是编排策略而不是会话事实 |
| 5 | automations 既有插件 `automations` 表、`recentRuns`，又镜像 `ctx.schedule` 任务；任务与投递历史实际由两边保存 | [automations.ts](src/host/automations.ts#L843) 调 `schedule.create`；[automations.ts](src/host/automations.ts#L1343) 手动运行与 run 记录；`ctx.schedule` 已拥有任务、暂停/恢复、投递回执与保留期，`submit(id, candidate)` 可向既有任务追发观察 | 定时/投递历史以 `ctx.schedule` 为唯一时间事实；插件 Automation 只保存「Bot/Item 关联 + 触发规则/订阅标识 + 对 scheduleId 的引用」。不要复制 schedule 的 run history；webhook 事件经薄入口调用 `schedule.submit` 或 `agent.followup`，任务生成仍由 schedule 负责。跨会话 worker 队列不属于此行，它保留在 Bot 编排域 |
| 6 | 自建本机 `WorktreeManager` 的 `git worktree add/remove`、锁与 `worktrees` 表 | [worktree.ts](src/host/worktree.ts)；DSH `ctx.worktrees` 拥有本机创建/恢复/进入/退出、会话日志、projection、归档清理与沙箱授权；但它是实验 bundle、默认关闭、只支持本机，execution host 会拒绝 | 本机 Worker 会话的工作树由 `ctx.worktrees` 创建/恢复（Worker 仍是独立顶层会话，不是 subagent；会话的 cwd 由 `sessionController.create({ cwd })` 指向该工作树）。插件只保留跨主机/SSH 适配或上游缺失的补丁，并在计划中显式标为缺口；不要为本机再维护第二套 Git 生命周期 |
| 7 | 默认停用官方 `ui-sidebar`，插件占据 `sidebar` single slot 并复刻整套壳与自绘原语；env/profile 回退开关只是缓解 | [cordis.patch.yml](cordis.patch.yml#L1)、[index.tsx](src/client/index.tsx#L548)；规格 §17.4 自承非官方背书路径 | Bot 看板/入口/详情是合法产品 UI，但应通过官方侧栏公开 slots 注入：`sidebar.panellist`、工作区/设置/面板入口等；不要默认停用 `ui-sidebar` 或自绘整壳。评审与真机验证以官方壳在场为前提 |
| 8 | Bot 的 `SOUL.md` + `MEMORY.md` 全文经 `systemPrompt.section` 动态渲染；`skills/` 只出现在 DTO；未见 `agent.inject()` 或 Bot 技能目录进入原生 skill catalog | [home-dir.ts](src/host/home-dir.ts#L490) 每次同步读全文；[home-session.ts](src/host/home-session.ts#L411) 注册动态 section；规格 §6.1 却要求只注入稳定索引与要点 | 文件与索引仍归插件；常驻系统提示只放稳定短规则/索引；随记忆变化的详情用 `agent.inject()` 或按需读取，避免 KV 前缀漂移。Bot 的 `skills/` 进入 DSH `skill-filesystem`/skill catalog 的每 Agent 发现路径，模型可按 skill 渐进加载 |
| 9 | 真实跨会话驱动链没有验收证据：S6 报告承认未实现回合结束后自动回群；多份审计报告注明未跑真实模型回合/真实 Matter/真实 Worker | [s6-report](audit-2026-12-26-s6-report.md) 的未验证项；257 项测试主要是假时钟/假适配器/组件桩 | 修正后的第一优先级验收应是真实模型回合的跨会话闭环（见下），不是继续增加子计划或更多状态表。既要证明 Bot 是独立顶层会话，也要证明 Worker 是另一个独立会话且被 Item 追踪 |

## 工具驱动模式的正确形态

### 1. 模型工具分属三层，不能混着命名

| 模型要完成的事 | 用哪层工具 | 产生的事实与归属 |
|---|---|---|
| 在当前会话内做一次临时分析、检索或小探索，不跨会话、不进入看板 | 原生 `subagent`、`subagent_fork`、`send_message`、`wait_agent`（若协调者 preset 保留） | 会话内子任务；结果回到当前会话；不创建 Bot、WorkerRun 或 Activity/Item（除非模型显式 promote 成一个 Item） |
| 把一个工作项交给另一个独立会话/agent 执行，要跨会话可见、可恢复、可计入看板 | Bot 层 `worker_start`（建议语义名 `dispatch`）与 `activity_*`/Item 绑定 | 创建或关联 Activity/Item；创建独立顶层 Worker 会话与 WorkerRun；由调度域推进、记录、唤醒；**不是** `ctx.subagents.startActivation` |
| 在当前会话内问用户一个当场可答的问题 | 原生 `ask_user_question` | 工具调用等待回答；不落跨会话 blocker |
| 让一个 Item 停在「等主人决策」或「等外部条件」，跨回合/跨会话 | Bot 层 `activity_ask`/`activity_wait`（底层可接 `userQuestions`/actionCards/Goal blocked，但语义归 Item） | Activity.blocker(human/external) + 完成门禁；Matter 绑定后同步评论 |
| 当前会话内的步骤计划与进度 | 原生 Timeline/Todo/Plan Mode/Goal 工具 | 会话内执行树/目标；可被 Item 的 execution 子状态只读引用 |
| 跨会话的时间/事件规则（Automation） | 原生 `schedule_*` 定义时间与投递；Bot 层 Automation/Trigger 记录归属 Bot/Item | schedule 存任务与投递历史；插件只存 Automation↔Bot/Item 规则，不再另存 run history |
| 多 Bot 房间消息与 handoff | `bot_group_*`（如果 v1 保留群聊）；底层投递用 `ctx.sessionController` inbox/`followup` 或会话内消息原语 | 房间/请求是 Bot 层业务域；transport 回执来自 DSH 会话日志，不再另造消息传输层 |

**默认建议**：`matter` 协调者 preset 不再同时给 `subagent` 与 `worker_*` 两套编排入口，以 Bot 层 Worker 作为唯一跨会话派工通道；会话内 `subagent` 如果确实需要，作为单独的 scratch preset/配置开关，而不是协调者默认工具面。这样模型看到的是「Item—Worker—Bot—Matter」，不是「subagent 也能干、worker 也能干」。`matter-worker` 可保留/开启会话内 subagent 用于它自己范围内的快速子任务，但不应借此绕过 Item 记录。

### 2. 装配权交回作用域，不是按 preset 名打补丁

- 删除插件根 `ctx.tools.register()` 后再给别的 Agent 加 deny 掩码的模式。
- 通用 Bot 域工具（受控 Matter 写回、Item 查询、跨会话派工等）通过一个小的 preset 插件行注册，天然只属于目标 preset 作用域；仅 Bot Home 才可用的动作在 `agent/created` 的 `agent.ctx.tools.register()` 注册，按规格同时保存插件 effect 与 `agent.ctx.effect()` 的 disposer。
- `ctx.tools.restrict()` 只在单个 Agent 场景需要少一个原生工具时使用；`ctx.tools.guard()` 只校验真实所有权与资源归属（是否为 Bot Home、是否拥有该 Item/房间/Worker），不再用 `'matter'` 字符串判定权限。
- 测试断言最终模型可见工具快照：Bot Home、普通 `matter` 会话、`matter-worker`、`standard` 四种上下文。模型工具路由的正确性不能只靠工具描述文案，应该由 preset 组合、作用域与 guard 三者保证。

### 3. 状态由事实派生，工具用于决策

- **模型负责意图与业务决策，框架/域服务负责事实记录。** `worker_start` 是模型意图，它创建 WorkerRun 和独立 Worker 会话后，running/failed/succeeded、会话 ID、worktree、用量、重启恢复等事实来自 DSH 会话投影/日志与适配器状态，不需要模型调用 `worker_status` 来「同步」；`worker_status` 只作为按需查看读工具。
- **Item 主状态与执行子状态分开。** 绑定后主状态与交付证据由 Matter ISS/PRJ + 插件门禁决定，需要模型显式调用受控状态/结算工具；但「该 Item 当前有 1 个 Worker 运行中」「Worker 已失败可重试」「执行进度 60%」这类由 WorkerRun/会话投影派生的事实由插件自动写/投影，不要求模型每回合调用 `activity_transition` 去镜像。
- **不再把「每个回合必须落一个状态工具」作为正确性规则。** 一次普通对话或澄清如果没有改变业务承诺，不必伪造状态跃迁；有真实操作就通过域方法自动记审计，有业务跃迁就用显式工具过门禁。Completion with evidence、blocker-before-done、active automation 阻止关闭这些不变量放在唯一域方法和 `ctx.tools.guard()` 里，不用提示词「请记得」。
- **唤醒消息只带事实与下一步。** 继续用原生 `agent.followup` 投递有界摘要；不把「必须回复 NO_REPLY 或调用某工具」当成唯一正确性条件。若需要跨回合事件唤醒，继续保留 Bot 层 outbox，因为 DSH 没有「业务事件→跨会话 Item/Bot 路由」；但每条 owed 记录应关联 Item/WorkerRun 这一层的事实，物理投递成功仍以 `sessions.flush()`/会话日志为准，避免自有 outbox 与原生 inbox 各说各话。
- **术语统一**：模型可见与 UI 统一使用一套词——Bot、Item（Activity）、Worker、Dispatch、Blocker、Matter issue/project；避免 Activity/Item/ISS/Task/WorkerRun 在工具描述中混用，导致模型误判层级。

## 保留能力与底座复用清单

| 层 | 保留/复用 | 不再由插件自建 |
|---|---|---|
| Bot 编排层（必须保留） | Bot 身份/名册/Home 会话、Activity/Item、Matter ISS/PRJ 绑定与门禁、WorkerRun/Dispatch 与跨会话调度、outbox、群聊房间（按范围）、Bots/Item UI | 不能把这些交给 `ctx.subagents`、Timeline/Todo/Goal、`ctx.schedule` 单独替代；它们不是等价物 |
| DSH 会话底座（直接复用） | `sessionController.create/resolveAgent/prompt`、`agents`、`agentPreset`、agent loop、`agent.followup`、`sessions.flush`、`sessions`/`sessionProjections`、`storageDomain`、Typert Remote、`credentials` | 不在插件内另造 agent loop、工具分发、会话状态折叠、凭证存储、Remote 传输 |
| DSH 执行原语（用于 worker 内部或本机） | 本机工作树用 `ctx.worktrees`；worker 内部子任务用 `ctx.subagents`（仅会话内）；时间/投递历史用 `ctx.schedule`；跨会话消息传输用会话 inbox；Bot 技能用 `ctx.skills`/`skill-filesystem`；不满足的跨主机/远程缺口留下最小适配器并写清原因 | 不再为「本机 worker 工作树」再造 Git 生命周期；不再复制 schedule 任务历史；不再把 subagent 当 Worker；不再自绘侧栏壳 |

`ctx.execHosts`/`execHostOption` 与远程 Home 会话是 S8b 的底座，保留为可选服务并明确「本机可直接用原生 worktree；远程执行需要上游或插件薄适配器」两条路径。远程/跨主机是原生真实缺口，不应像本机那样被当作重复代码删除；但要把缺口与适配范围写进计划，而不是让它扩散成本机也自建。

## 现有通信系统盘点

回答「DSH 和 Matter 插件组现在有没有通信系统」要先分清三层：它们不是同一套东西，而且 Matter 侧已经有一套较成熟的跨 agent 通信系统。

| 系统 | 现有实现与入口 | 当前状态 | 适合承担的职责 |
|---|---|---|---|
| DSH 本地会话消息 | `session_send_message`（`@deepseek-ai/dsh-tool-session-control`，Web 默认关闭）；Host 内部 `ctx.sessionController.resolveAgent` + `createUserMessage(agent-message)` + `agent.followup/steer` + `sessions.flush`；`send_message` 仅在 subagent 树内；`ctx.schedule` 只负责定时投递 | 原生已安装。模型工具有单向、仅用户显式要求、无回复等待/自动重试等限制；Host 内部路径已是 `BotWake` 的底座 | 把消息送进某个 Bot 的会话 inbox、唤醒/恢复本地会话；不是跨 agent 的任务账本或可靠 handoff |
| Matter Agent Channel | `packages/agent/agent-channel` 领域 + `packages/api/agent-channel-controller`（`matterChannels` 34 个 Remote 方法）+ `packages/agent/agent-channel-worker`（DSH ACP/OpenCode worker 循环）+ `packages/agent/mcp` 的 `matter_channel` + `packages/client/ui-agent-channel`（DSH 原生面板 bundle，插件源稳定副本可挂到 profile）+ HTTP `/api/v1/agent-worker` 与频道读模型/SSE | 已有完整通信系统；[子系统文档](../../docs/subsystems/agent-channel.md)记录频道/参与者/持久消息与 reply、Handoff `queued/leased/retry_wait/completed/failed/dead/canceled`、租约心跳、重试/死信、用量/预算/限流、审批、Webhook 与原生面板；文档记录了真实 DSH/OpenCode Worker 与跨机生产验收 | **跨 agent、跨会话、跨运行时/主机的持久通信与可靠任务交接**：Bot 作为频道参与者/requester，Worker 作为 assignee 接单，结果与 usage 回到 Handoff/频道；是 Bot 之间通信、派工、审批、回执的现成权威系统 |
| `dsh-bots` 自带通信面 | `BotGroups` 的 `group_rooms/group_messages/group_requests/group_matter_links`、`bot_group_send/ask/handoff` 工具、`BotWake` digest 投递、`MatterChannelAdapter`/`MatterChannelClient` 与 `automations` webhook | 原型实现：单测/假 Matter 覆盖，S6 报告明确真实 Matter `post/read`/SSE、真实模型回合、真实 steer 与 Orca 真链未验证 | 只应保留 Bot/Item 的映射、群聊 UI、主人权限与 Item/WorkerRun 关联；绑定 Matter 后房间消息/请求/HANDOFF 应以 Agent Channel 为准，不能同时维护第二份 `group_messages/group_requests` 真相 |

结论：**有通信系统，但不是一个统一的系统。** Matter 侧 Agent Channel 已经承担「跨 agent 持久通信 + 可靠 Handoff」；DSH 提供会话 inbox/唤醒的底座；两者之间缺的是 DSH Bot 身份（`BotRecord`/Home 会话/频道 member）与频道成员、WorkerRun/Activity 与 Handoff 的明确映射和真实验收。`dsh-bots` 现在又自建了一套 `BotGroups` 协议并在绑定 `CHN-n` 时镜像到 Matter，这部分与已有 Agent Channel 重叠，不能当成第三套权威。

因此计划应改为：

1. **跨 Bot/跨 Worker/跨主机通信以 Matter Agent Channel 为唯一权威**：发消息、request/reply、Handoff 租约/重试/死信、usage/预算、审批、Webhook、频道读模型和原生面板复用 `@matter/agent-channel*`、`matter_channel`、`matterChannels` 与 `@matter/ui-agent-channel`。`dsh-bots` 只做 BotIdentity↔member/channel、Activity/Item↔issue/handoff、WorkerRun↔Handoff 的映射与 UI 读模型，不再另写一套房间/请求状态机。
2. **DSH 会话 inbox 只承担本地投递**：Agent Channel 的 `channel/message`/`handoff/*` 事件或本地会话的唤醒，由 `BotWake` 经原生 `resolveAgent`+`followup`+`sessions.flush` 投入 Bot Home；投递回执引用原生消息 id/消息日志，不再把同一条业务消息在 `group_messages` 与 `mail_outbox` 各存两份。
3. **本地无 Matter 模式作为明确的降级适配器**：如果产品必须支持未配置 Matter 的本地群聊/派工，可以保留一个最小本地 backend 实现同一 Bot 通信接口；但它必须在计划中标为降级，不新增第二套与 Agent Channel 并行的协议、表或外部行为。优先做法仍是本地只保留会话必要通信（单 Bot Home 的 wake/turn），群聊/跨 agent handoff 依赖 Matter。
4. **待真实验收的是接入而非通信本体**：Agent Channel 已有生产证据，不需要再验证「频道消息能否持久化」；需要验证的是 DSH Bot 作为频道参与者/requester 的认证与 scope、`BotRecord.matter.memberId/channelIds` 映射、`@matter/ui-agent-channel` 在目标 DSH profile 的实际可见性与 Bot 身份显示、Activity/Item 与 Handoff 的双向关联、以及本地 `BotWake` 收到 `channel/*`/`handoff/completed` 等事件后的真实唤醒链。

## 首个验证（V0）：新预设与会话间通信

这是进入 Bot 层实现之前的**前置实验**，不是先交一个 Bot 功能切片。目的有三个：证明 DSH 能声明并创建一个新的 Agent preset 模式；证明两个独立顶层 DSH 会话之间已有可用的本地投递底座，并测清它的真实边界；确认真实 Matter Agent Channel 作为跨 agent 通信权威可从 DSH 插件/Bot 身份接入，而不是另建通信协议。

所有步骤在临时 `DSH_HOME`、临时 Web profile、临时工作目录中执行；不修改当前 Desktop profile，不连接生产 Matter；模型可见路径需要两次短的真实模型调用，执行前单独向主人确认额度。

### V0 环境与最小配置

1. 在隔离的 Web profile 里启用已有的会话通信工具（这是安装版文档给出的开关，不是新写插件）：

```yaml
- id: tool-session-control
  disabled: false
```

2. 在同一隔离 profile 的 `cordis.patch.yml` 中插入一个新的最小静态 preset，例如 `id: probe-bot`、显示名 `Probe Bot`。preset 只声明 `@deepseek-ai/dsh-persona` 与必要的原生工具行，不挂 `dsh-bots` 的任何工具、不挂 `tool-subagent`。通信工具由上面启用的全局 `tool-session-control` 行提供，不需要为验证另写插件；若要同时验证「工具按 preset 作用域装配」，再把 `@deepseek-ai/dsh-tool-session-control` 作为官方工具行放进新 preset，观察它是否只在 `probe-bot` 可见。创建两个**独立顶层会话**：会话 A 使用新 preset `probe-bot`，会话 B 使用已有的 `standard`，并放在不同工作目录（验证不依赖同一 Workspace/cwd）。

### V0 验证步骤与判据

| 步骤 | 操作 | 通过判据 / 要记录的事实 |
|---|---|---|
| V1 新 preset 可见 | 启动隔离 Web 实例，查看 presets 列表与新任务选择器 | `probe-bot` 出现在列表并能创建会话；会话 header 记录 `agentPreset: probe-bot`；它是普通顶层会话，不是 subagent 子会话 |
| V2 现有模型可见通信 | 主人在会话 A 的输入里明确给出 B 的 session id，要求 A 调用 `session_send_message` 发送一条短消息 | A 收到 `{ message_id }` 回执；B 的会话日志出现一条带 `Session A-id sent a message:` 前缀、`source.kind: agent-message`、发送者 A 的 `user/message`；B 空闲时开始一轮、运行中按下一输入边界读取、冷会话恢复后接收 |
| V3 双向回复 | 主人在会话 B 的输入里明确要求 B 用 A 的 session id 回复 A | B 的 `session_send_message` 回执成功，A 收到带 B 身份前缀的消息；如不显式要求，B 不应因 peer 消息自动调用该工具（记录为原生策略限制，不是传输失败） |
| V4 Host 内部路径 | 用临时 probe Host 插件或最小脚本调用 `ctx.sessionController.resolveAgent(B)` → `createUserMessage(source: agent-message)` → `agent.followup/steer` → `sessions.flush(B)`；不启用 `tool-session-control` | 不依赖模型工具行也能把消息送入 B 的 inbox；`flush` 成功与会话日志持久化；能观察到 idle 唤醒与 running 下次输入边界的差异。此路径就是 BotWake 使用的底座 |
| V5 持久化与失败边界 | 重启隔离 Host 后重读 A/B；另测 B 归档、目标为 subagent、取消发生在接收前后 | 重启后会话与消息仍在；归档目标被拒绝且保持归档；subagent 目标不可用；取消后无法撤回已接收消息；确认没有内置回复、等待完成、自动重试或速率/跳数限制 |
| V6 Matter Agent Channel 接入 | 在隔离 profile 启用已有 `matter_channel`/`matterChannels` 或 `@matter/ui-agent-channel` bundle，对现有 test 频道以 Bot 身份作为参与者/requester 发一条消息与一个 Handoff，读取 reply/result 与 read model；再让 Bot Home 接收对应 `channel/*`/`handoff/*` 事件 | 证明 DSH 插件能直接以 Bot 身份参与已有 Agent Channel；消息、Handoff 状态/结果、usage 与审批读模型来自 Matter 权威；BotWake 能基于真实频道事件唤醒 Bot。不得为此新建 `group_messages`/`group_requests` 或另一套 requestId/租约协议 |

### V0 预期结论与后续决策

安装版文档已经给出一些明确边界：`session_send_message` 是**单向文本投递**，回执只表示目标 inbox 已接收，不等待回复或完成；模型被要求只在用户显式要求时使用；不施加 Workspace 限制与消息速率/跳数限制；不自动重试。因此 V0 很可能证明的是「原生连接可用」，而不是「原生已具备 Bot 编排语义」。验证结果应按下面分工进入计划：

- **原生已经证明的**：新 preset 可声明并被会话选中；两个独立顶层会话可互相投递带发送者身份的文本；会话日志保存消息；会话控制器负责冷恢复、idle 唤醒与 running 输入边界。
- **Bot 层仍需自己拥有的**：Bot 名册/寻址与权限、谁可以给谁发、跨会话请求与回复的关联、Item/WorkerRun 状态、未回复与超时的可见性、重试/幂等、群聊房间和看板。这些是在原生传输之上必须新增的编排语义，不是重造传输。
- **决策门**：V0 通过后，Bot 层只做「thin orchestration on top of session inbox」还是需要更强的跨会话协议，应以证据决定；若 V1/V2 失败，先修预设装配/会话创建/通信配置，不得进入 Bot 状态机和 UI 的实现。
- **证据产物**：隔离 profile 配置与版本、两个 session id 与 preset/header、preset 列表输出、两段会话日志的关键事件片段、两次工具回执、重启与失败用例结果。现有 `test/presets.test.ts` 只解析 YAML 形状，不能替代 V0 的真实会话验证。

## 修订路线与验收

### R0 先定层契约（不改架构）

先执行并记录 V0；V0 通过后再定三个实体与两套能力面的关系：Bot 是长期顶层会话；Worker 是一次 Item 的独立执行会话/agent；subagent 只属于当前会话。决定 Worker 是否进入 Bot 名册（见下节决策）、协调者 preset 是否保留会话内 subagent、群聊/远程是否进 v1。产出模型可见工具清单与 DSH 原生能力映射，作为后续评审基线。

### R1 工具面收敛（第一个 PR）

删除插件根注册 + preset 名掩码；按 preset/agent 作用域装配 Bot 域工具；协调者 `matter` preset 默认只保留 Bot 层跨会话工具（把 `tool-subagent`/`subagent_fork` 移出或单独列为 scratch）；保留并按领域动作审查 `activity_*`/`worker_*`/`bot_group_*`，不以数量为目标；全部工具按真实 Bot/Item 所有权 guard。验收：四种上下文真实工具快照符合预期；普通 `matter` 会话看不到 Bot 专属工具；无 `'matter'` 字符串参与安全判断；首轮 prompt token 有前后对比。

### R2 状态派生与 Worker 生命周期（核心价值验证）

Worker 独立顶层会话保持；用 Host-only session projection 或 `sessionController` 原生观察统一产出 WorkerRun 状态、会话 ID、重启事实，删除适配器各自的 `session/event` 状态副本与手工 reconcile 主路径（保留必要的策略层重试/租约）；`worker_start`/Item 操作自动写执行子状态；终态经 outbox 唤醒 Bot，模型只需按需读或用业务工具决策。验收：真实模型回合里，Bot Home 通过 `worker_start` 创建另一个独立顶层 worker 会话（断言其不是 subagent、不是同一会话树）；worker 在独立工作树完成并结束回合后 WorkerRun/Item 自动更新；Bot 收到有界通知，用受控工具带证据结算 Item，Matter ISS/PRJ 状态正确；全程不要求模型轮询 `worker_status` 或用 `activity_transition` 镜像「运行中」。

### R3 底座复用

本机 Worker 工作树改走 `ctx.worktrees`；Automation 只保留 Bot/Item 关联规则，任务、时间、投递历史归 `ctx.schedule`；Webhook 薄入口调用 `schedule.submit`/原生投递；Bot 技能接入原生 skill catalog，记忆改稳定索引 + 按需读取/`agent.inject`。验收：本机不再出现第二套 git worktree 生命周期；schedule 任务/历史只有一份；修改 `MEMORY.md` 不会让系统提示全文每次漂移；Bot 技能可被模型发现和加载。

### R4 UI 与可选范围

官方 `ui-sidebar` 恢复默认，Bots 入口/看板/详情通过公开 slots 注入；不再自绘整壳与原语。群聊若保留，保留房间域但底层投递走会话 inbox，并把回群动作改为 Bot 框架回合结果/受控工具，而不是只用提示词要求显式调用；远程 SSH 作为独立跨主机缺口验证。验收：官方侧栏在场且 Bots 面板可用；群聊回合能自动形成回包/可测试的 handoff 结果；远程路径有单独真机验收与升级风险说明。

## 需要拍板的决策

1. **Worker 的身份**：一次 Item 的 Worker 是独立顶层 DSH 会话，但它是 Bot 名册里的长期 Bot，还是只存在于 `worker_runs` 的一次执行者？建议区分：Bot 是长期身份与 Home 会话；Worker 是一次执行会话，不进 Bot 名册，避免把每个临时执行者都变成需要记忆/家目录的 Bot。若产品要求 Worker 也是 Bot，需要在 Item/WorkerRun 模型中明确 `workerBotId` 与可见性。
2. **会话内 subagent 在协调者的地位**：建议 `matter` 协调者默认移除 `subagent`/`subagent_fork`，全部留痕工作走 Item+Worker；若保留，必须在 preset 层明确它只能做「不进看板、不跨会话、不持久」的临时分析，不能与 worker 混用。
3. **群聊与远程执行是否进 v1**：它们不是重复实现，而是原生真实缺口；可以保留，但应分别排在核心 Bot/Item/Worker 闭环与工具面收敛之后，并在真机验收中单列风险。
4. **实验底座依赖**：是否接受启用 `dsh-experimental-worktree`（以及 Timeline 实验 bundle）作为本机 v1 依赖；若接受，计划要写清 profile 启用方式与缺失时降级；若不接受，就只能保留一个明确标注的适配器，而不能假设原生可用。

## 验证边界与最优先验收

- **保留并继续使用**：BotRegistry/家目录/成员投影、Activity/Item 与 Matter ISS/PRJ 绑定、受控写回与意图幂等、Matter 事件回流、owner-only Remote、凭据引用、exec-host 可选边界、既有审计证据。
- **本次未验证**：没有改代码、未跑插件测试或真实模型回合；未连接生产 Matter/Orca/SSH；未在真实 profile 启用实验 worktree/timeline 验证工具面。上一版把静态 schema/单测当作层正确的证据，本版不再这样判断。
- **最优先的一条真实验收**：在隔离 DSH profile 中跑完整跨会话链——Matter ISS/PRJ 事件唤醒 Bot Home → Bot 通过 Bot 层工具创建 Item/WorkerRun 并派发到一个独立顶层 DSH Worker 会话（独立 worktree）→ Worker 回合结束由会话投影自动更新 WorkerRun 与 Item 执行状态 → outbox 唤醒 Bot → Bot 用受控门禁工具带证据结算 Item → Matter 状态/评论回流 → Board 与原生会话投影同时正确。此链路跑通前，不应继续增加新的状态表或新的执行面。
