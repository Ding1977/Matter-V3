# Matter Bots：DSH 多会话多 Agent 调度 Bot 插件与 Activity 统一状态设计 · 规格说明（Spec）

> **已被取代（superseded）**：本文为历史设计存档，不再维护；现行权威为 [Matter Bots 目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md)、[Matter Bots 重构设计任务书](2026-12-26-matter-bots-redesign-design-brief.md) 与 [v1 规格补全](2026-12-26-matter-bots-v1-spec.md)。R1–R6（#180–#185）已按上述设计落地并删除旧实现，收尾与删除清单完成结果见 [#186 收尾报告](../../plugins/dsh-bots/audit-2026-12-28-186-closeout-report.md)。§2.2/§4.3/§6.3/§15/§16/§17/§18 的契约与清单被上述文档取代，各章顶部的修订注记给出指向（v1 规格 §7 为修订规则）。

> 状态：待评审，2026-12-24（2026-12-25 更名为 **Matter Bots**；预设模式名为 **Matter 模式**）。本文汇总「参考 Orca/Arca bots 源码，把多会话多 Agent 调度 Bot 做成符合 DSH 规范的插件」的全部讨论结论，供评审与后续分期落地使用；不涉及第三方/社区市场插件。
> 关联权威文档：Matter 与 Orca 的边界与幂等约定见 [orca-interop.md](../../docs/subsystems/orca-interop.md)，Agent Channel 见 [agent-channel.md](../../docs/subsystems/agent-channel.md)，工单与状态机见 [pm.md](../../docs/subsystems/pm.md)，身份与权限见 [identity.md](../../docs/subsystems/identity.md)。本文只记录本插件自身的架构决策，不重复上述契约。

## 1. 一句话

**Matter Bots**（计划/产品名；包标识保留 `@matter/dsh-bots`，位于 `plugins/dsh-bots/`）交付一个 DSH 标准插件（Host 服务 + 可选 Web Client + `cordis.patch.yml` bundle），以 **Activity** 为唯一实体承接多会话、多 Agent 调度：**Matter ISS 七态作唯一主状态**，Orca 的 `waiting` / `needs_you` 降为**阻塞子状态**，DSH Timeline 作为**执行子状态**（只读投影）；一套编号别名表把 `activityId`、`#n`、`ISS-n` 关联起来，绑定 Matter 只是把状态与正文的存放位置从本机移到 Matter，不产生第二条状态线。

范围约定：Matter 工单「开始 →」发给 Matter 自己 Agent 会话（A 计划，见 [2026-12-25-matter-issue-start-agent-session.md](2026-12-25-matter-issue-start-agent-session.md)）在 Matter Bots（B）完成后再实施，不在本插件路线之前或并行做。

## 2. 调研结论

### 2.1 外部 Bot 的共性设计

- [OpenClaw Gateway](https://docs.openclaw.ai/concepts/architecture)：每主机一个常驻 Gateway 统一持有渠道连接与 agent runtime；`send`/`agent` 带幂等键；设备配对与签名挑战。
- [Hermes Messaging Gateway](https://hermes-agent.nousresearch.com/docs/user-guide/messaging)：薄适配器 + 每聊天独立会话 + 持久投递账本（崩溃后重投，at-least-once）、熔断器、机器人互聊跳数上限、静默标记。
- 平台通道约束：[飞书长连接](https://open.feishu.cn/document/server-docs/event-subscription-guide/overview) 3 秒内处理否则重推；[Slack Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode/) 动态 WebSocket URL；Telegram `update_id` 去重。
- 多 Agent 编排模式：[OpenAI Agents SDK](https://openai.github.io/openai-agents-python/zh/agents/) 的 Manager（agents as tools）与 Handoff；[LangGraph](https://docs.langchain.com/oss/python/migrate/langgraph-supervisor) 推荐 subagents pattern；[Google ADK 多 Agent 模式](https://developers.googleblog.com/developers-guide-to-multi-agent-patterns-in-adk/) 确定性 workflow agents（Sequential/Parallel/Loop）与 LLM 驱动并存；[Anthropic Orchestrator 模式](https://platform.claude.com/cookbook/managed-agents-cma-plan-big-execute-small) 强模型规划、廉价 worker 并行。

共性构件：控制面/调度器、会话与成员注册表、任务台账、队列与并发/租约/重试/死信、会话间通信、审批与人工门、隔离（独立上下文/worktree/权限收窄）、持久化与观测。

### 2.2 DSH 0.4.0-alpha.1 原生编排能力（安装版实测核对）

> **修订注记（#186）**：本表为 2026-12-24 的历史核对；现行能力清单以 [DSH 原生重做调研](2026-12-26-matter-bots-native-redesign.md) §2 与 [审定报告](../../plugins/dsh-bots/audit-2026-12-26-dsh-native-foundation-review.md) 为准。旧表「用会话内 `subagent` 替代 Worker」的读法已被 R4 取代：Worker 是独立顶层 DSH 会话（`sessionController.create({ cwd, agentPreset })`），不是 subagent（见 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §3.2 与 [R4 报告](../../plugins/dsh-bots/audit-2026-12-28-r4-report.md)）。`dsh-timeline`、`dsh-webhook`、`dsh-im`、`ctx.worktrees` 与 `exec-host` 均为实验性能力，只按 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §3.4 显式启用并走降级路径，不写成 v1 无条件依赖。

| 能力 | 包 / 工具 | 边界 |
|---|---|---|
| Subagent 委派 | `dsh-subagent`、`dsh-subagent-spawn-in-process`、`dsh-subagent-fork-in-process`、`dsh-tool-subagent`、`dsh-tool-subagent-control` | `subagent` / `subagent_fork`、`send_message`、`list_agents`、`wait_agent`、`interrupt_agent`；默认 `maxDepth=1`、每树 `maxActiveSubagents=8`；与父级同工作目录，工具不接受目录参数；`interrupt_agent` 在 base 中默认关闭 |
| Agent Teams | `dsh-agent-team`、`dsh-tool-agent-team` | 单棵 subagent 树共享持久任务板：`team_task_create/list/get/update`，依赖、CAS `expectedRevision`、写入范围仅作**提示**；新根会话默认**关闭**；不创建隔离目录、不跨进程 |
| Timeline | `dsh-timeline` | 会话投影内的任务树：叶子状态 `pending / active / paused / blocked / done / retired`，父任务状态由子叶子推导，进度按权重与 `done:[completed,total]` 计算；无「working」态；定时报告与讨论 |
| Goal | `dsh-goal`、`dsh-goal-round-driver`、`dsh-tool-goal` | 同会话持久目标与自动续行；只在同一会话执行；只有 Round 上限，不是费用预算 |
| Schedule | `dsh-schedule`、`dsh-tool-schedule` | Host 级持久定时任务（cron/rrule），投递到现有会话 / `new_once` / `new`；只解决何时投递 |
| 跨会话消息 | `dsh-tool-session-control`（`session_send_message`） | 向任意普通会话发 steer；**Web 组合默认禁用**，需 profile patch 打开；只回执入队、不等待回复、不施加 Workspace 限制 |
| 会话查询与恢复 | `dsh-session-query-sqlite`、`dsh-tool-session-query`、`dsh-session-reference`、`dsh-session-auto-resume` | 读历史、只读快照引用；重启恢复被中断的普通会话 |
| 存储与工具 | `dsh-storage`、`dsh-storage-domain`、`dsh-tools`、`dsh-system-prompt` | 领域 KV：`defineDomain` + `domainTable(zod schema)` → `ctx.storageDomain.open(spec)`；`defineTool` 注册模型工具；`ctx.systemPrompt.section()` 注册提示段 |
| 进程外驱动 | `dsh-sdk-jsonrpc-server`、`dsh-acp` | 外部进程经 JSON-RPC / ACP 驱动 DSH（`dsh-acp` 是 DSH 作为 ACP **server**，不是 DSH 驱动外部 agent） |
| 外部 Agent 子代理（官方按需 bundle） | `dsh-subagent-claude-code`、`dsh-subagent-codex`（`@deepseek-ai/dsh-official-bundles` 的 `ON_DEMAND_BUNDLES`）；另有通用 ACP 后端 `dsh-subagent-acp`（未随 0.4.0-alpha.1 安装版预装） | `ctx.subagents` 的一次性外部执行：Claude Code / Codex 走各自原生非交互进程（**不是 ACP 协议**），不支持续聊 / `agentPreset` / `agentOptions`；官方按需安装，不随安装版预装（详见 §16.8） |

**原生缺口**：Agent Teams 只覆盖同一棵 subagent 树、同一目录；`session_send_message` 无任务状态机；Schedule 不管派给谁/并发/依赖/失败；Goal 只管单会话；没有开箱即用的「跨多个独立顶层会话」的调度 Bot。

### 2.3 参考对象：Orca / Arca bots 官方源码

- 官方仓库 stablyai/orca（本地只读对照 `/Users/dylan/projects/orca`，`package.json` 1.4.214）：`src/main/bots` 约 592 个条目、`src/shared/bots` 332 个、`src/cli/bots` 41 个；文档 `docs/site/content/docs/bots/{index,connectors,security,use-cases,import}.mdx`。用户提到的「Arca」在本机与 GitHub 核实为 Orca 的派生/同源仓库 `kelly-create/Arca`（`package.json` 仍为 `orca` 1.4.218），不是独立包；另核实 `automagik-si/arca` 只有 Rust 运行时与 JS 的 `packages/arca-dsh`（Arca Doctor MCP 工具），与 bots 无直接关系。
- 无头能力清单见 [orca-headless-capability-inventory.md](file:///Users/dylan/.orca/bots/linmo/memory/orca-headless-capability-inventory.md)：`orcad` 无头 runtime 已把 `bots`(194)、`orchestration`(65)、`agentSession`(69)、`automation`(8)、`webhooks`(11) 等 RPC 化；CLI 含 `matter` 27、`orchestration` 30 命令；默认端口 6768，`orcad.lock` 单实例锁；orcad.js 校验 Node 24.16+/26.1+，本机 node 24.13.1 被拒，需用 `orca serve` 的 bun-aot 运行时。
- 调研约束：**不再调研或推荐任何 DSH 社区/市场插件**（用户明确：插件市场的项目大多不可信）。

## 3. 从 Orca bots 提炼的可迁移规律

| 概念 | Orca 源码 | 核心逻辑 |
|---|---|---|
| Bot | `src/shared/bots/bot-record-schemas.ts`、`src/main/bots/bot-home.ts` | 一个 Bot = 长期会话 + 家目录 `~/.orca/bots/<folder>`；`SOUL.md` / `MEMORY.md` / `memory/` / `skills/` 是纯文本笔记，先读后改、CAS 替换；名称禁控制字符、folder 正则防路径穿越 |
| Item（工作台账） | `src/main/bots/bot-items-schema.ts`、`src/shared/bots/bot-items.ts` | SQLite 三表：`items`（六态 `planned/working/waiting/needs_you/done/canceled`、`done_means`、`version` CAS、`snoozed_until`、`wait_event`）+ `item_links`（`dispatch/pr/url/file/automation`）+ 追加式 `item_events`（带 `mail: owed/sent` 投递标记）；关闭前检查 open PR / 活跃 worker / 活跃 wait（否则只能 `--force --reason`） |
| Group（多 Bot 群聊） | `src/main/bots/bot-group-runtime.ts`、`src/shared/bots/bot-group-schema.ts` | 每个成员是独立 native session（`bot-group-member-` 前缀）；消息有 room 内 `sequence`、`author(owner|bot)`、`followUps: steer|queue`、`threadId`；@mention 触发 handoff / peer request，远端请求带 `requestId` 与 `sending/sent/failed/unknown` |
| Worker 派工 | `src/main/bots/bot-work-types.ts`、`src/main/bots/bot-preamble.ts` | Bot 是协调者，代码工作交给独立 git worktree 的 worker（`orca orchestration worker-start --worktree new-child --repo ... --agent ... --spec ...`），PR 与 dispatch 链回 Item |
| 回合生命周期 | `src/main/bots/bot-turn-ended.ts` | turn 结束 → 结算 request、关闭 task chat、回填群聊回复并标未读；mail 经 `owed → sent` 保证不丢 |
| Automations | `安装版 bots 文档 (index.mdx)` | 定时/事件触发，带 run history；另有只读巡检（Look around）与无工具记忆整理（Memory tidy-up） |

六条值得原样继承的定律：

1. Bot = 家目录（SOUL/MEMORY/skills）+ 长期会话，记忆是文件不是状态库。
2. 台账事件溯源 + 乐观版本；一切 worker / PR / automation 挂在同一条工作上。
3. 投递语义分 `steer` / `queue`，系统消息走可追踪的 mail outbox（`owed → sent`）。
4. 协调者与执行者分离：Bot 只调度，重活交给独立 worktree 的 worker。
5. 成员各自独立会话，消息有序号，跨成员 handoff 用 `requestId` 幂等。
6. 权限只收窄不扩大；外部内容视为信息而非指令；Secrets 不进记忆与日志。

## 4. DSH 插件形态

### 4.1 包结构（对齐 `plugins/dsh-calendar`，DSH ≥ 0.4.0-alpha.1）

```text
plugins/dsh-bots/
├─ package.json            # name: @matter/dsh-bots, engines: { node: ">=24", dsh: ">=0.4.0-alpha.1" }
│                          # dsh.bundle.patch: ./cordis.patch.yml
├─ cordis.patch.yml        # - insert: [{ id: dsh-bots, name: '@matter/dsh-bots', config }]
├─ icon.svg  README.md  locale/{zh,en}.json
└─ src/
   ├─ shared/              # Activity 类型、状态词汇、错误码、常量（前后端共用）
   ├─ host/
   │  ├─ index.ts          # export name / inject / Config / apply
   │  ├─ registry.ts       # BotRecord、家目录分配、Home 会话绑定
   │  ├─ activity.ts       # activity_sidecar / activity_events / activity_links 域、CAS、mail outbox
   │  ├─ transition.ts     # 统一状态命令 activity_transition / activity_settle 与守卫
   │  ├─ delivery.ts       # outbox 唤醒投递循环（§16.3）
   │  ├─ remote.ts         # Bot Remote API 服务 dshBots（§16.1）
   │  ├─ groups.ts         # 房间 / 线程 / 消息 / handoff / peer ask
   │  ├─ scheduler.ts      # 并发队列、租约、重试退避、死信、预算
   │  ├─ workers.ts        # WorkerRun / Dispatch 生命周期、worktree、PR 关联
   │  ├─ adapters/{dsh-session,opencode2,claude-acp,codex-acp}.ts # M4 首期 Worker（DSH 内部会话优先 + 外部 agent 备选）
   │  ├─ adapters/{orca-orcad,matter-channel}.ts # 后置可选（S5b）
   │  ├─ tools.ts          # 模型工具注册（ctx.tools）
   │  └─ projection.ts     # 会话投影与 UI 聚合视图
   └─ client/
      ├─ shell/           # M5：替换 ui-sidebar 的 sidebar 壳（§4.6）
      ├─ bots/            # Bots 分组 / Bot 详情 / 设置 / 问题卡片
      └─ index.tsx        # Slots：sidebar（占据者，M5）/ main / settings（§4.6、§4.7）
```

### 4.2 Cordis 入口约定

- Host 只导出 `name`、`inject`、`Config`（schemastery）与 `apply(ctx, config)` 之一的形式，所有注册放在 `apply` 内并用 `ctx.effect`/`ctx.on` 持有清理。
- `storageDomain` 打开方式遵循官方写法：`const domain = await ctx.storageDomain.open(spec)`，并在 effect 清理中 `domain.close()`（参考 `dsh-workspace`、`dsh-schedule`）。领域名与表名必须匹配 `^[a-z][a-z0-9_]*$`，记录 schema 用 zod。
- 模型工具用 `defineTool({ name, description, parameters, output: { schema, render }, execute })`，经 `ctx.tools.register()` 注册并持有 disposer。
- 不在会话日志里追加自定义 `type` 事件；不 `import` DSH 私有 Client 模块；颜色与圆角只用 `--dsw-alias-*` token。

### 4.3 Host 服务与依赖

> **修订注记（#186）**：现行域服务以 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §3 为准：`BotRegistry`、`TaskProjectionService`、`WorkerService`、`CommsService`、`AutomationService`、`DeliveryService`、`AccessService`、`ObserveService`。旧表的 `BotActivity`/`BotTransition` 已删除（R3）；`BotScheduler` 收薄为 Worker 队列（`scheduler_jobs`，R4）；`BotGroups` 收薄为房间↔Agent Channel 映射（`group_rooms`，R5）；`WorkerAdapters` 改为 DSH 原生会话投影观察（`dsh-bots-worker`，R4）。旧表只保留作历史对照，不再作为服务清单权威。

| 服务 | 职责 | 依赖的 DSH 原生服务 |
|---|---|---|
| `BotRegistry` | Bot 记录、家目录、Home 会话绑定、权限/模型设置 | `agents`、`credentials`、`workspaceRegistry` |
| `BotActivity` | Activity sidecar 行、只追加事件、乐观锁、链接、mail outbox | `storageDomain` |
| `BotTransition` | 统一状态命令、守卫、绑定后写 Matter、outbox 消费 | `storageDomain`、Matter 客户端 |
| `BotGroups` | 房间/线程、成员会话引用、消息序号、mention handoff | `sessions` |
| `BotScheduler` | 队列、并发上限、依赖、租约心跳、重试退避、死信 | `schedule`、`tokenMeter` |
| `WorkerAdapters` | 执行面抽象：start / send / stop / status / attach；M4 首期优先 DSH 内部会话（DshAdapter，默认）并接外部 agent 备选（`opencode2` / `claude-acp` / `codex-acp`），后置 Orca / Matter | DSH `agents` / `sessionController` / `agentPresets`（内部会话）；外部 CLI / ACP 探测 |
| `Tools + Projection` | 工具面与 Home 聚合视图 | `tools`、`systemPrompt`、`sessionProjections` |

### 4.4 三条实现路径对比（调研阶段结论，保留供评审）

| 路径 | 适用 | 成本 | 限制 |
|---|---|---|---|
| A 原生 Team | 单仓库单团队快速验证 | 最低，零代码 | 同目录、单树、无跨会话调度；Team 默认关闭 |
| B Host 插件（本文选择） | DSH 内多会话、多模型、可视化、与 Matter 融合 | 中，需写插件 | 需自建幂等、并发、恢复 |
| C 外部进程做编排器 | 已有外部调度设施、需跨机器或跨运行时 | 高 | 会话状态与 UI 不在 DSH 内 |

默认选择「路径 B」；Worker 执行面首期**优先 DSH 内部会话**（`DshAdapter`，adapter 名 `dsh-session`：以 `matter-worker` preset 建独立顶层 worker 会话并复用 `WorktreeManager`，不依赖外部 CLI 进程，见 §16.8）；**外部 agent 作为外部执行面备选**，首期只列 **OpenCode CLI（`opencode2`）** 与 **DSH 自带的 Claude Code / Codex（`claude-acp` / `codex-acp`）**——DSH 0.4.0-alpha.1 实测对应的官方能力是按需安装的 subagent bundle（`@deepseek-ai/dsh-subagent-claude-code` / `@deepseek-ai/dsh-subagent-codex`，原生非交互，非 ACP；通用 ACP 后端为 `dsh-subagent-acp`，未随安装版预装），接入与权限核实见 §16.8、§17.4；之后按需扩展 `OrcaAdapter → MatterAdapter`；其中 Orca 适配复用本仓库 [orca-bridge-worker.mjs](../../scripts/orca-bridge-worker.mjs) 已验证的 Pull inbox + SSE 唤醒 + 轮询兜底、半租约心跳、单实例锁、0600 令牌文件、`<workerId>:<handoffId>:<leaseVersion>:<phase>` 幂等结算。

### 4.5 方案 A（低风险备选）：新建 Bots 主面板，不改造工作区

参考 Orca 左侧栏（「Bots」分组在上、「项目」分组在下）评估 DSH 侧栏的 Bots 视图。**方向已定：采用 §4.6 方案 C（替换 `sidebar` 壳，重建左侧导航栏，信息架构按 §4.7 的 Orca 参考截图对齐）；本节的方案 A 作为低风险备选保留，M5 之前不生效；方案 B（改造工作区）不采用。**

DSH 0.4.0-alpha.1 实测约束（安装版 `app.asar` 与 `dsh-client-ui-sidebar` / `dsh-client-ui-workspace` 包契约）：

| 槽位 / 机制 | 形态 | 能做什么、不能做什么 |
|---|---|---|
| `sidebar.workspaces` | `single` | 官方 `ui-workspace` 的 `WorkspaceBrowser` 独占整块区域（标题、搜索、分组列表、对话框）；`single` 只允许一个占据者，第二个注册即冲突 |
| 工作区分组模式 | 固定三选 | Group by 只有 `WorkSpace` / `Workspace Tree` / `In one list`，没有插件扩展分组的口子 |
| `sidebar.workspaces.header.action` | `list` | 工作区标题栏「添加工作区」后的图标按钮列表；官方语义是给「添加工作区」提供另一种方式 |
| `sidebar.workspaces.session.row.action`、`sidebar.workspaces.session.menu.item`、`sidebar.session.row.leading`/`trailing`/`hover` | `list` | 单个会话行的按钮/菜单项/装饰，只能挂在已有 Session 行上，不能新建分组或跨会话父子树 |
| `sidebar.panellist` | `list` | 全局面板入口行（现用：主页 5、Matter 15–19、模型网关 20、日历/邮件 40），点击切到同名 `main` 面板 |
| `sidebar.session.action` | `hoc` | 包裹 New Session 按钮所在行，不适合承载列表 |

方案 A 与方案 B（改造工作区）对比，方案 C 见 §4.6：

| 维度 | 方案 A：新建 Bots 主面板（低风险备选，M5 前不生效） | 方案 B：改造/接管工作区（不采用） |
|---|---|---|
| 做法 | `sidebar.panellist` 注册 `dsh-bots` 入口（建议 order 10，紧邻「主页」），点击在 `main` 的 `dsh-bots` 面板展示 Orca 风格 Bots 列表 | 替换 `sidebar.workspaces` 占据者实现「Bots 组 + 工作区组」，禁用官方 `ui-workspace`，并自行提供 `uiWorkspace` 服务（`startSession` 等，`ui-sidebar` 依赖）与 `workspaces` hooks、`workspace.picker` 工厂 |
| 视觉 | Bots 列表在中央面板，侧栏只有与其它面板一致的图标入口，不是 Orca 的侧栏内嵌分组 | 可复刻 Orca 侧栏分组 |
| 成本 | 低：一个 `main` 面板 + 一个 `sidebar.panellist` 注册 | 极高：重写官方 `WorkspaceBrowser` 全量能力（搜索、分组/树、拖拽排序、折叠水位、置顶、归档（含停止运行中任务）、重命名、fork、删除、右键菜单、待处理交互、内容搜索、视图选项、快捷键、目录选择器）；项目约定 Client 插件不能 import 其它 Client 包，只能自研 |
| DSH 升级 | 只依赖公开 slot | 与官方工作区迭代强耦合；禁用官方包会影响其它复用其服务的入口 |
| 现有功能 | 零影响 | 接管失败会破坏侧栏新建会话与工作区 CRUD |

不采用的轻量变体：把每个 Bot 的 `homeDir` 注册成普通 Workspace，借官方 WorkSpace 分组列出主聊天。它没有独立「Bots」分组（会混进项目/工作区列表），worker 在 worktree 时归属另一个 workspace，subagent/side 来源会话又被官方隐藏，达不到参考图；只在需要时用会话行槽位给 Bot 会话加徽标。

Bots 列表内容（方案 A 主面板与方案 C 侧栏分组共用，复用 Activity 投影，不另存状态源）：

- 顶部：搜索、新建 Bot。
- 每个 Bot 一行（对齐 Orca 截图）：头像、Bot 名、相对时间、最后消息摘要（取该 Bot Home 会话最后一条 assistant 文本并截断）。
- 展开：主聊天（Home 会话 + 时间）与 Worker 列表（状态点、类型图标、worker 名），超出显示「再显示 N 个工作者」。
- 点击主聊天/Worker 打开对应会话；Bot 行进入 Bot 详情（设置、SOUL/MEMORY 摘要、Activity 看板入口）。
- 无 `BotRegistry` 时显示空态与「去 DSH 创建 Bot」引导（与 Matter 成员页 Bot 分段的只读投影约定一致）。
- 可选补充入口：`sidebar.workspaces.header.action` 按钮可跳转 Bots 面板，但其官方语义是「添加工作区」的替代方式，评审决定是否借用。

### 4.6 方案 C（已选方向）：替换 `sidebar` 壳，重建左侧导航栏

> **本组设计已废弃（#186）**：R6 两列侧栏走 [设计任务书](2026-12-26-matter-bots-redesign-design-brief.md) §8.2.1 与 [R6 报告](../../plugins/dsh-bots/audit-2026-12-28-r6-report.md) 的官方 `ui-sidebar` 两列 fork（rail 56px + 右列 224px），自绘壳 `shell/*`/`primitives/*`/`sidebar.css` 已删除；本节的替换 `sidebar` 壳与本节以下的旧自绘方案只作历史记录。

方向已定：在侧栏里内嵌 Orca 式「Bots 分组 + 项目分组 + 对话分组」，采用**替换侧栏壳**——保留官方工作区浏览器，只换包住它的外壳。侧栏的信息架构与验收要点按 §4.7 的 Orca 参考截图对齐（方向已定）；精确间距/字号、与官方工作区的合并方式、亮色主题、窄屏、回退开关等剩余细节仍待评审（§4.7），未定细节定稿前不进入 M5 实现。

- **替换点**：`sidebar` 是 `ui-layout`（`AppFrame`）声明的 `single` 槽位，`AppFrame` 只做 `renderSlot('sidebar', { collapsed, width, drawer, animating })`，并以 `ctx.slots.entries('sidebar').length > 0` 判断侧栏是否占用；官方 `ui-sidebar` 只是当前占据者（bundle 行 id `ui-sidebar`）。`ui-workspace` 的 `WorkspaceBrowser` 挂在子槽位 `sidebar.workspaces` 上，不直接属于壳。
- **做法**：profile `cordis.patch.yml` 中 `- id: ui-sidebar` + `disabled: true` 停用官方壳；`dsh-bots` Client 注册自己的 `sidebar` 占据者，并声明与原壳一致的子槽位与 Factory：
  - children：`sidebar.brand.mark`、`sidebar.brand.name`、`sidebar.toggle.badge`、`sidebar.panellist.actions`、`sidebar.workspaces`（`single`，注入 `sectionScroller` hook）、`sidebar.settings`、`sidebar.footer.action`、`sidebar.session.action`（`hoc`）
  - factories：`sidebar.panel.icon`（child `sidebar.panellist` list）、`sidebar.panel.trailing`（child `sidebar.panellist.trailing` list）
  - 同时仍注册 `shell.leading`（macOS 桌面折叠时窗口左上角的打开侧栏 / 新建会话按钮）
- **复用的现有内容**：新壳自己渲染 Bots 分组，再通过 slot 渲染现有全部内容——`sidebar.workspaces` 仍是官方 `ui-workspace`（工作区浏览器、搜索、分组树、拖拽、归档、fork、重命名等全不动），`sidebar.settings` 仍是 `ui-settings`，`sidebar.panellist` 仍是主页 / Matter / 模型网关 / 日历 / 邮件入口。不需要重写 1488 行的 `WorkspaceBrowser`。
- **需要移植的壳能力**（DSH 0.4 源码约 1400 行 + CSS）：宽度/折叠/rail（56px）/drawer/动画回落（150ms 后卸载宽内容）、`sidebar.left.toggle` 与 `session.new` 快捷键显示、品牌行与版本徽标、新建会话（走 `ctx.uiWorkspace.startSession`）、面板入口行（选中态、pin/unpin、More 菜单、icon/trailing 工厂）、滚动交接与滚动条策略、macOS hiddenInset 红绿灯避让与 drag 区域、Windows titlebar caption 与 `--dsh-windows-menu-start`、<768px drawer 焦点陷阱/mask/Esc、`useModalLayer`。
- **自绘 primitives**：DSH 明确规定不得 `require('@deepseek-ai/dsh-client-ui-primitives')` 或加载任何其它 Harness Client 包；Tooltip、Menu、ShortcutKeys、Toast、FishLogo、focusWithoutRing、writeClipboard、isDarwinDesktop、isBehindModal 等按官方源码复制结构/CSS，类名加本插件前缀（与 `ui-workspace-hub` 复制 StateDot 同一先例）。
- **信息架构（已定，§4.7）**：最左为窄 icon rail（承载全局面板入口与「更多」、底部用户），右侧为主侧栏（顶部窗口控制/品牌/搜索、Bots 分组、项目/工作区分组、对话分组）；具体分组内容与验收要点见 §4.7，精确几何与合并细节仍待评审。
- **集成面**：`dsh-calendar`、`dsh-mail` 的 `dsh.client.inject` 含 `@deepseek-ai/dsh-client-ui-sidebar`，停用官方壳时同步改为新包名或移除；新壳 inject 需含 `slots`、`layout`、`uiWorkspace`、`locale`、`shortcuts` 等。
- **风险与维护**：DSH 升级时官方 sidebar 壳的槽位/行为/桌面平台适配变化要跟；需回归 macOS/Windows/窄屏抽屉。相较方案 B 只换壳、不换工作区；相较方案 A 多得到侧栏内嵌分组。

方案结论：方案 C 已选定（信息架构按 §4.7 的 Orca 参考截图对齐）；方案 A（`sidebar.panellist` 入口 + `main` Bots 面板）保留为低风险备选、M5 之前不生效；方案 B（接管工作区浏览器）不采用。

### 4.7 Sidebar 深化设计（信息架构已定，剩余细节待评审）

> **本组设计已废弃（#186）**：R6 两列官方侧栏已落地（[R6 报告](../../plugins/dsh-bots/audit-2026-12-28-r6-report.md)），本节的 Orca 参考分组与待评审细节被 [设计任务书](2026-12-26-matter-bots-redesign-design-brief.md) §8.2.1 的两列槽位映射取代。

**方向与参考（2026-12-25 老板拍板：侧边栏先参考 Orca 的）**：方案 C 仍是方向（替换 `sidebar` 壳，保留官方壳回退）；信息架构按 Orca 参考截图对齐。参考截图路径：`/Users/dylan/Library/Application Support/orca/agent-session-attachments/810a25d8-8013-4c1e-bf8b-d19b9a01a75e/截屏2026-12-25 20.38.32.png`（本机附件路径，不入仓；以下文字描述与验收要点为准）。

**已定信息架构（采用 Orca 截图）**：

- **顶部栏**：窗口三色点 + Orca 标识 + 侧栏切换按钮 + 前进/后退；下一行是搜索框（放大镜 + 「搜索」占位）。
- **左侧窄 icon rail**：层叠图标（当前选中，灰底圆角）、通知铃铛、列表/工作项、日历、「…」更多；底部圆形按钮 + 用户头像（字母 D）。全局面板入口（主页 / Matter / 模型网关 / 日历 / 邮件等）由 rail 承载，放不下的进「…」更多；保留 `sidebar.panellist` 子槽位兼容。
- **「Bots」分组**（标题右侧放大镜 + 加号）：每个 Bot 一行 —— 头像 + 名字 + 右对齐相对时间（如「4分钟」「21小时」）；第二行是最后消息摘要（消息图标 + 截断文本，如「我读完了这份 1374 行…」）；展开后显示子行「主聊天」（房屋图标 + 高亮胶囊选中态 + 右对齐「现在」）、worker 子行（文档式小图标 + 标题截断 + 右对齐时间，如「Matter 工单「开… 21分钟」「Matter 工单「开始… 1小时」）、以及「再显示 N 个工作者」（如「再显示 7 个工作者」）；下一个 Bot（vela）结构相同（无 worker 时只显示主聊天）。
- **「项目」分组**（标题右侧 +）：Home、My Workspace（右对齐「2天」，下有两个小方块图标）、matter-v3、main（右对齐「3小时」）等；与官方 `sidebar.workspaces`（工作区浏览器）合并承载——合并方式待评审（见下）。
- **「对话」分组**（标题右侧编辑图标 / 折叠箭头 / 筛选图标）：历史会话行（如「查看 Mac mini 上的… 2天 / My Workspace」「在 orca 接入 dsh 供… 2天 / main」「新对话 2天 / My Workspace」）+ 底部「已完成 0」。
- **底部用户**：即左侧 rail 底部的圆形按钮 + 用户头像（字母 D）；设置入口的具体归属待评审。
- **视觉基调**：深色主题；分组标题为次要灰色小字；行高紧凑；选中行用浅色圆角胶囊底；时间右对齐灰色小字；头像为方形圆角照片；只使用 `--dsw-alias-*` token，亮色主题待评审（见下）。

**参考验收要点（对齐 Orca 截图，M5 逐条验收）**：

| # | 验收点 |
|---|---|
| 1 | 顶部有窗口三色点 + 标识 + 侧栏切换 + 前进/后退，下一行搜索框（放大镜 + 「搜索」占位） |
| 2 | 左侧窄 icon rail：层叠（选中灰底圆角）、通知、列表/工作项、日历、「…」更多；底部圆形按钮 + 用户头像（字母 D） |
| 3 | Bots 分组标题右侧有放大镜 + 加号；Bot 行含头像、名字、右对齐相对时间；第二行消息图标 + 截断的最后消息摘要 |
| 4 | Bot 展开有「主聊天」（房屋图标 + 高亮胶囊选中态 + 右对齐「现在」）、worker 子行（文档式小图标 + 截断标题 + 右对齐时间）、「再显示 N 个工作者」；无 worker 的 Bot 只显示主聊天 |
| 5 | 「项目」分组标题右侧 +；列出 Home、My Workspace（右对齐时间 + 下挂两个小方块图标）、matter-v3、main 等 |
| 6 | 「对话」分组标题右侧编辑 / 折叠 / 筛选图标；历史会话行含截断标题 + 相对时间 + 所属项目/工作区；底部「已完成 0」 |
| 7 | 视觉：深色主题、分组标题次要灰色小字、行高紧凑、选中行浅色圆角胶囊底、时间右对齐灰色小字、头像方形圆角照片；颜色只用 `--dsw-alias-*` token |

**仍待评审的细节（已定信息架构之外）**：

| 维度 | 待定问题 |
|---|---|
| 壳外形与几何 | 默认宽度、最小/最大、拖拽手柄、折叠 rail 宽度（沿用官方 56px？）、折叠动画与内容卸载时机；macOS 桌面折叠隐藏 vs 保留 rail |
| 视觉规范细节 | 精确间距/字号/圆角/色值、头像尺寸、图标库与 hover/选中态细节、状态点颜色语义；亮色主题与暗色一致性 |
| 与官方工作区的合并 | 「项目」分组是直接渲染官方 `sidebar.workspaces`、还是与工作区条目合并显示/排序；Bots 组与工作区组的两区滚动交接（共用侧栏滚动条还是各自滚动）；工作区折叠/展开水位不受影响；搜索是否统一（一次搜 Bots + 会话 + 工作区）或分别入口 |
| 全局面板入口承载 | rail 中哪些入口常驻、哪些进「…」更多；`sidebar.panellist` 的 pin/unpin、More 菜单与 `sidebar.panellist.trailing` 是否保留；入口选中态 |
| Bots 分组细节 | 头像来源（Bot 家目录图片/首字母）、状态点语义、相对时间刷新粒度、摘要来源与截断规则；展开层次与键盘导航；无 `BotRegistry` 时的空态与引导 |
| 数据与状态 | 侧栏 Bots 分组复用 Activity 投影与首页聚合，不另存状态源；刷新/重连/未初始化/Remote 缺失时的降级显示；Bots 与工作区同时空态的显示 |
| 交互与键盘 | 保留 `sidebar.left.toggle`、`session.new` 等现有快捷键与 tooltip；Bots 组内键盘导航与展开/折叠；全局面板与工作区的既有快捷键不被破坏 |
| 平台与响应式 | macOS hiddenInset 红绿灯避让 + 窗口拖动区、Windows titlebar caption 与 `--dsh-windows-menu-start`、窄屏 `<768px` 抽屉（焦点陷阱/mask/Esc）；与 `shell.leading` 折叠态头部按钮的衔接 |
| 实施与回退 | 先复刻官方 `ui-sidebar` 壳恢复全部现有行为（可配置回退开关 `Config.ui.sidebarShell = 'official'` 切回官方壳；M5 前不生效），再加 Bots 分组；回归 macOS / Windows / 窄屏 / 亮暗主题；单测与交互测试清单（对齐 `dsh-calendar` 的 layout 测试） |

方案 A（`sidebar.panellist` + `main` Bots 面板）仍是低风险备选，M5 之前不生效；方案 B 不采用。问题卡片与回答流程、Activity 看板、Bot 设置面的视觉与交互归属（§16.18）与上表未定细节同批纳入 M5 评审。

## 5. Bot 设置与 preset 装配

一句话：**preset 只装配「模型可见的能力面」**；Bot 的其他设置按各自归属层进入，不塞进 preset。以下链路按安装版 DSH 0.4.0-alpha.1 的 `@deepseek-ai/dsh-agent-preset`、`@deepseek-ai/dsh-agent-preset-registry`、`@deepseek-ai/dsh-api-session-controller` 与 `dsh-web-app/presets/*.patch.yml` 核对。

### 5.1 DSH preset 装配链路

1. **声明**：`@deepseek-ai/dsh-agent-preset` 行的 `config` 为 `{ id, name?, description?, order?, plugins: [...] }`，`plugins` 是普通 Cordis 子插件行列表。内置 `standard` 预设包含 `persona`、`progress-updates`、`agent-instructions`（`maxBytes: 65536`）、`time-context`、`tool-bash` / `tool-pwsh`、`tool-fs`、`tool-fs-search`、`tool-jobs`、`tool-schedule`、`skill-filesystem`、`tool-skill`、`command-goal` / `tool-goal`、`plan-mode`、`compaction` 组（`compaction-basic` + `command-compact` + `tool-result-pruner`）、`tool-subagent-control`（`interrupt: false`）、`tool-subagent`（`provider: spawn`、`modelSelection: true`、`modelDiscovery: true`）、`tool-subagent-fork`、`tool-ask-user`、`tool-todo`、`tool-web`、`tool-cordis`、`present`、`tool-document` 等。
2. **注册**：插件 init 调 `ctx.agentPresets.register(definition)`；注册表为每个定义创建独立 scope 与内存 Loader 树，重复 id 抛错，返回注销 disposer。修改定义只影响之后创建的 Agent，已有 Agent 保留旧代际直到最后一个引用释放。
3. **会话创建**：`sessionController.createSession({ cwd, agentPreset, reusable })` → `composeAgent(presetId)`：先 `presets.resolve(presetId)`，setup 依次执行 `installModelSelection(agentCtx)` 与 `presets.mount(agentCtx, resolvedId)`——模型选择先装、preset 后挂，两者并列。
4. **落账与锁定**：preset id 写入会话 header，切换记录为 `agent-preset/selected`；一旦在某个 preset 下开始过 turn 即 `agent-preset/locked`，不能热换；`presetForSession(session)` 读当前值。换 preset 会替换系统提示与工具 schema，下一次请求不共享 KV 前缀。
5. **子 Agent**：`dsh-tool-subagent` 配置 `allowedAgentPresets`，调用参数 `agent_preset`；子 Agent 启动时按所选 preset 装配，worker 可与 Bot 使用不同 preset。

### 5.2 Bot 设置 → 装配层映射

| Bot 设置（BotRecord 字段） | 装配层 | 进入方式 | 生效与修改 |
|---|---|---|---|
| `agentPreset`（工具、persona 前缀、技能目录、压缩、schedule/goal 等行） | **preset** | 创建 Home Chat 时显式传 `createSession({ agentPreset })` | 首个 turn 后锁定；修改只对之后新建的会话 / Bot 生效 |
| `launch: { model, options }`（模型、reasoning effort、fast mode 等） | 会话模型选择（`installModelSelection` / `sessionController.selectModel`） | 每个 Bot 新会话创建后按 `BotRecord.launch` 设一次；`dsh-agent-default-model` 只是缺省 | 会话级；改 Bot 默认只影响之后的新会话 |
| `permissionMode`（沙箱 + 审批捆绑） | `dsh-permission-presets`（预设 → `{ sandbox, approval }`） | 创建时取 `permission.defaultPreset` 或按 Bot 绑定写入会话沙箱 / 审批旋钮 | 会话创建时固定；**不在 preset 内**；后续改设置不影响已有会话 |
| `homeDir`、工作目录 | 会话 cwd | `createSession({ cwd: homeDir })` | 随会话 |
| `SOUL.md` / `MEMORY.md` / Bot 规则 / `bot_*` 工具 | Bot 插件按 Agent 注入 | `agent/created` 监听里在 `agent.ctx` 上 `systemPrompt.section()` / `agent.inject()`、`ctx.tools.register()`，用 `agent.ctx.effect` 持有清理 | 每次 Agent 创建时注入；不属于 preset；改文件下次生效 |
| `skills/` | 两处可选 | 共享技能走 preset 行的 `skill-filesystem.customSkillDirs`；Bot 专属技能由插件在 `agent.ctx` 注册 | 前者随 preset 冻结，后者随 Bot 注入 |

### 5.3 三种装配方式

- **A. 选现有 preset（默认，零 YAML）**：`BotRecord.agentPreset` 存 `standard` / `ptc` / `chat` / `minimal` 或用户自建 preset 的 id；Bot 新建会话时必须显式传该 id，否则会落到部署默认或用户 `selectedDefault`——那是「人的默认」，不是 Bot 的默认。
- **B. 运行期注册 Bot 专属 preset**：插件 `inject: ['agentPresets']`，在 `apply` 里调 `ctx.agentPresets.register({ id, name, description, plugins: [...] })`。定义只在运行期存在，重启后必须重新注册；返回的 disposer 放进 `ctx.effect` 清理；重复 id 抛错。
- **C. 混合（推荐落地）**：bundle patch 提供静态 preset 作能力基线——`matter`（显示名「Matter 模式」；只给委派、调度、活动、审批类工具 + 固定 persona + 技能目录）与 `matter-worker`（显示名「Matter Worker」；读写、命令等执行工具）；Bot 设置只负责选哪个 preset + 模型 / 权限 / 目录 + 身份记忆注入；更细的工具收窄用 `agent.ctx` 上的 `ctx.tools.restrict()`。

### 5.4 Bot Home Chat 创建时序

```text
BotRecord { agentPreset, launch, permissionMode, homeDir, soul/memory }
   │
   ├─ createSession({ cwd: homeDir, agentPreset: bot.agentPreset })
   │     └─ composeAgent: resolve → installModelSelection → mount(agentCtx, preset)
   │
   ├─ 应用 launch：按 model/options 设该会话模型（selectModel 或等价 seed）
   ├─ 应用 permissionMode：会话沙箱 + 审批策略（permission-presets 捆绑）
   └─ agent/created 钩子（agent.ctx.effect 持有）
         ├─ systemPrompt.section / agent.inject：SOUL、MEMORY、Bot 规则
         ├─ ctx.tools.register：activity_* / bot_* 工具
         └─ 订阅 turn/end、tools/result：写 activity_events、outbox
```

### 5.5 约束

- **preset 不是安全沙箱**：YAML 与插件可执行 Host 代码；工具收窄只是「模型看得到什么」，真正的边界是 `dsh-permission-presets` 的 sandbox + approval 与 `ctx.tools.guard()`。
- **锁定语义**：Bot 的 Home Chat 在首个 turn 后不能换 preset；「Bot 设置页改 preset」只作用于之后新建的会话或新 Bot，不对运行中会话热切换。
- **不要给每个 Bot 生成一份完整 preset 承载全部设置**：模型、权限、目录、记忆都不在 preset 内，否则会出现「preset 写了 persona，模型和权限仍是全局默认」的假象。
- **persona 与 Bot 身份分处注入**：`dsh-persona` 前缀属 preset 级；SOUL / MEMORY 属 per-agent 上下文，用 `agent.ctx` 注入，两者不混在一处。

### 5.6 Matter 模式预设与已有方案对比

「Matter 模式」有六种可选实现，代号与一句话定义如下。

| 代号 | 方案 | 一句话 |
|---|---|---|
| A | 原生 Agent Teams + Subagent | 零插件，在会话内打开「使用智能体团队」，用 `subagent` / `team_task_*` 协作 |
| B | 宿主插件 + 全局工具注册 | 插件注册 `activity_*` / `bot_*` 工具，普通 preset 下靠 `ctx.tools.restrict()` 事后收窄 |
| C | Matter 模式 = 声明式预设（本文选择） | bundle 声明 `matter` 与 `matter-worker` 两个 `@deepseek-ai/dsh-agent-preset`，用户在新任务页直接选「Matter 模式」 |
| D | 运行期为每个 Bot 生成专属预设 | 插件 `agentPresets.register({ id: 'bot:<id>' })`，一 Bot 一预设 |
| E | 外部编排器 | Orca `orcad` 或 Matter Channel worker 做调度，DSH 只作执行引擎 |
| F | Orca 自身做法（参考） | 不是 DSH 预设：Bot = 固定 agent + Home folder + `bot-preamble` 注入规则 |

逐维度对比：

| 维度 | A 原生 Team | B 插件 + 全局工具 | C Matter 模式预设 | D 一 Bot 一预设 | E 外部编排器 | F Orca |
|---|---|---|---|---|---|---|
| 能力装配单位 | 宿主组合 | 插件注册 + per-agent restrict | 声明式插件树，进原生 preset 列表 | 运行期注册的插件树 | 外部进程 | 固定 agent + 注入 preamble |
| 用户入口 | 会话内开关 | 只能用普通 preset，能力藏在插件里 | 新任务页 / 设置页可直接选，带名称与说明 | 只有 Bots 面板内部使用 | Orca / Matter 界面 | Orca 侧栏 Bots |
| 工具面收窄 | Team 工具集 | `restrict()` 运行时收窄 | `tool-registry-native.allow` 白名单 + `allowedAgentPresets` | 同 C | 外部决定 | preamble 规则，非硬限制 |
| 压缩 / 指令 / 技能预算 | 宿主标准栈 | 取决于所选 preset | 预设内显式声明 | 可声明，但每 Bot 一份 | 外部 runtime | 宿主默认 |
| 对子 Agent 的控制 | `team_task_*`，默认 `maxDepth=1` | 插件调 subagent | `allowedAgentPresets: [matter-worker]` 限定子 Bot 能力面 | 同 C | 外部 | Worker 独立 worktree |
| 身份 / 记忆 / 活动状态 | 无 | 插件注入 + sidecar | 插件注入 + sidecar（preset 不管） | 插件注入 | 外部 | Home 文件夹 + `SOUL` / `MEMORY` |
| 修改与锁定 | 随时关开关 | 插件更新即时生效 | 首轮后锁定；改预设只影响新会话 | 每 Bot 可单独改，需重注册 | 外部决定 | 改文件下次生效 |
| 与 DSH 升级的耦合 | 零 | 中，依赖私有 API 风险 | 只依赖公开 preset 契约，升级最稳 | 中，依赖 `register` 生命周期 | 低，走 ACP / SDK | 不适用 |
| 实现成本 | 0 | 中 | 低，一份 YAML + 默认值 | 中高，管理代际与注销 | 高 | — |
| 主要限制 | 同目录、单树、Team 默认关闭 | 普通会话也看得到工具，靠运行时收窄 | 仍在「自定义」组，无内置指南按钮 | 重启需重注册，重复 id 抛错 | DSH 内不可见状态 | 不适用于 DSH |

关键差异：

- **C 相比 A**：A 是「会话内的团队开关」，只能组织同一棵树、同一目录的 subagent；C 把调度者变成正式模式，能跨独立会话、多个 Bot、绑定 Matter 工单，并用 worker 预设隔离执行面。A 适合单仓库小任务，C 适合多会话多 Agent 调度。
- **C 相比 B**：B 把所有能力塞进插件，普通会话也会装配到这些工具，再靠 `ctx.tools.restrict()` 事后收窄，且用户在新任务页看不到「Matter 模式」；C 用声明式预设，`allow` 白名单在装配期生效，并自动获得选择器、标题栏标签与默认值设置。
- **C 相比 D**：D 让每个 Bot 拥有独立预设，但定义只在运行期存在，重启要重新注册并管理代际与注销；而 Bot 之间的差异是模型 / 权限 / 目录 / 记忆，这些都不在 preset 内，一 Bot 一预设收益很小。C 用两个静态预设覆盖所有 Bot，差异交给 `BotRecord`。
- **C 相比 E**：E 适合已有外部调度设施或跨机器场景，但 Bot 状态、活动与 UI 都在 DSH 之外；本仓库已用 Orca 适配器承接执行面，DSH 内仍需一个入口，C 就是那个入口。
- **C 相比 F**：Orca 没有 preset 机制，用固定 agent 加 `bot-preamble` 注入规则实现「Bot 是协调者」；DSH 的 preset 是更结构化的等价物，能硬限制工具面，比 preamble 更可靠。

「Matter 模式预设」与「Bots 主面板」不是二选一，而是两层：

| | Matter 模式预设 | Bots 主面板（插件 `main`） |
|---|---|---|
| 解决 | 一个会话以什么能力面运行（调度者 / worker） | 管理多个 Bot、看 Activity 看板、群聊、设置 |
| 入口 | 新任务页、设置页预设列表、会话标题栏 | 侧栏 Bots 入口 |
| 谁拥有 | DSH 原生 preset 机制 + 插件声明 | 插件自己的 Client |

因此推荐组合是：C 提供会话能力面，插件提供 Bot 实体、状态、记忆与看板；A 保留给单会话小任务，B 不单独采用，D 不做，E 作为外部执行面适配器保留。落地时守三条边界：

1. `matter` 只进「自定义」组，不设为新任务默认，避免普通用户误入调度模式。
2. `matter-worker` 是否对用户可见可选由评审决定（默认可见）。
3. 用户可见的 Bot 不通过「选 Matter 模式（`matter`）预设」创建，而是通过 Bots 面板创建 `BotRecord`，再由插件用 `agentPreset: 'matter'` 建它的 Home 会话——预设是能力面，Bot 是实体，两者分开。

## 6. 上下文膨胀与注意力漂移防护

调度 Bot 的两种失效模式：**上下文膨胀**（Home 会话塞进 worker 日志、群聊记录、工单正文，触发压缩后丢失关键约束）与**注意力漂移**（长会话里被旧目标、无关事件、重复唤醒带偏，重复已完成的工作或空转）。原则：**主会话只保留决策所需的最小状态，其余外置并按需读取；每次唤醒只给一条结构化事实与一个明确动作。**

### 6.1 上下文膨胀：五道闸

1. **隔离执行，只回摘要**：重活派给 subagent（`subagent` 全新上下文；`subagent_fork` 仅在需要父历史时用）或独立 worker 会话 / worktree。worker 返回结构化结果 `{ status, summary, evidence, artifacts, links }`，摘要设上限（如 4 KiB / 2000 字符），完整报告存 sidecar 或文件，以 id / 路径引用。Home 会话不接收 worker transcript、工具参数或原始日志。沿用原生默认 `maxDepth=1`、每树 `maxActiveSubagents=8`。
2. **状态外置到 Activity / Timeline**：主状态、blocker、编号、links 在 sidecar，执行计划在 Timeline 投影，治理字段在 Matter。Bot 每回合用工具读取当前状态（`timeline_pull`、`activity_get`），而不是从对话历史回忆。唤醒消息是结构化事实（`activityId`、变化类型、需要什么、幂等键），不是事件流原文。
3. **分层提示词预算**：preset 静态行（persona、工具、压缩）+ 插件每 Agent 注入的 Bot 规则（固定短文本，稳定以复用 KV 前缀）+ SOUL / MEMORY（**只注入索引与要点，按 Orca 的 `quotedBotMemory` 上限截断**；详细记忆按需检索）+ skills 走 `skill-filesystem` + `tool-skill` 渐进披露（目录常驻、正文按需加载）+ `agent-instructions` 每链 65,536 字节预算 + 小的 time / working-directory 上下文。插件不得向 `systemPrompt.section` 注入随数据增长的内容。
4. **复用 DSH 压缩栈**：Bot 的协调者与 worker preset 都包含 `dsh-compaction-basic` + `dsh-command-compact` + `dsh-compaction-tool-result-pruner`（压力估算来自 `dsh-token-meter`）。默认触发阈值 `floor(min(W × 0.8, W − O − 65,536))`，检查点引用近期对话 ≤ `min(32,768, floor(W × 0.16))` tokens；超限工具文本默认 8,192 字符修剪为前 4,096 + 标记 + 后 1,024（完整原文仍在会话日志）。小上下文模型在 `modelPolicies` 里单独设阈值与 `headroomTokens`；`/compact` 留给用户手动触发。压缩无法缩减系统提示、工具 schema 与未回答输入，所以静态部分必须一开始就小。
5. **事件与投递有界、可合并**：`activity_events` payload 只放摘要（≤ 4 KiB，禁正文 / transcript / toolargs）；mail outbox 把同一回合的多个事件合并为一条 digest（最多 N 条，其余写「另有 k 条见活动面板」）；群聊只把 @ 到本 Bot 的消息与有界摘录（对齐 Orca `handoffGroupMentions` 的前后 1,000 / 3,000 字符）交给成员会话；引用其他会话用 `dsh-session-reference`（每条消息最多 3 个来源、按上下文比例给预算、带不可信警告，可选 spill 存全文）；历史检索用 `dsh-session-query` 而不是回放长日志；记忆定期由无工具的后台整理（Orca 的 Memory tidy-up，可审阅可撤销），不把过期记忆每轮重注。

### 6.2 注意力漂移：六个约束

1. **角色分离由 preset 强制**：`matter` 只拿委派 / 调度 / 活动 / 审批类工具，不拿写文件与 shell；`matter-worker` 拿执行工具。`allowedAgentPresets` 限定协调者能派生的 preset，`ctx.tools.restrict()` 做 per-agent 收窄。协调者看不到实现细节，自然不会陷进细节。
2. **一次只推进一条 Activity**：一个 Bot Home 回合处理一批唤醒，但每个 Activity 只做下一步；`in_progress` 的 Activity 由 Timeline 根任务与步骤外置，回合开始先读状态与 blocker，结束必须落到 `activity_transition` / `activity_settle` / `activity_ask` / `activity_wait` 之一，不允许「只聊天不改状态」。`doneMeans` 写在活动描述里，完成必须带证据过守卫。
3. **唤醒是结构化指令**：`{ activityId, kind, fact, requiredAction, idempotencyKey }`，附带「已完成步骤勿重做」；重复投递（同一 `requestId` / `<subscriptionId>:<eventSeq>` / `<itemId>:<runId>:<phase>`）被去重，不唤醒第二轮。
4. **循环与空转护栏**：`dsh-repeat-tool-reminder`（base 默认阈值 3 / 5 / 8，排除 `todo_write` / `team_task_update` / `update_goal`，`wait_agent` / `job_output` / `ask_user_question` 后重置计数）；bot-to-bot 跳数上限（Hermes `bot_loop_guard` 默认 4；Matter Channel `maxRequestDepth` / `maxTokensPerChain` / `maxToolCallsPerChain`）；群聊 `replyMode` 默认 `mentions`；静默标记（Orca 的 `NO_REPLY` / quiet result）让无事可报的回合不发言；`interrupt_agent` 可停跑偏的后代（base 默认关闭，按需打开）。
5. **该问人就问人，该等就挂起**：需要决策写 `blocker(human)` 并结束回合，不猜；等外部事件写 `blocker(external)` 带 `wakeRef`，不轮询；运行时工具审批仍走宿主审批界面。注意力集中在可推进的工作上，不被悬而未决的问题反复拉扯。
6. **进度与观测外置**：`dsh-progress-updates` 要求 1–2 句阶段汇报；Timeline 进度条与报告是外部视图，Bot 不把进度写进记忆；每个 Activity 记 token / 工具调用 / 费用（对应 Matter `ChannelUsageRecord`），超预算熔断；可观测指标包括重复工具调用次数、无状态变化的回合数、卡在 `in_progress` 的时长、压缩触发次数。

### 6.3 机制归属表

> **修订注记（#186）**：机制归属以 [设计任务书](2026-12-26-matter-bots-redesign-design-brief.md) §2.6 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 的权威/投影矩阵为准。Timeline 是 ISS 下的 step（DSH `todo/write`/`todos` 投影）+ 报告 + 活动 + 评论，不再由插件自建 `dsh-timeline` locator 或把完整报告存入 sidecar；旧表「计划外置」「完整报告存 sidecar」等归属已删，只保留作历史对照。

| 机制 | DSH 原生 | 插件职责 |
|---|---|---|
| 子代理隔离与摘要回收 | `dsh-subagent*`、`dsh-tool-subagent` | 定义 worker 结果契约与摘要上限；完整报告存 sidecar |
| 自动 / 手动压缩与工具输出修剪 | `dsh-compaction-basic`、`dsh-command-compact`、`dsh-compaction-tool-result-pruner`、`dsh-token-meter` | 确保 Bot 的 coordinator / worker preset 都挂载；按模型配 `modelPolicies` |
| 指令与技能预算 | `dsh-agent-instructions`、`dsh-skill-filesystem`、`dsh-tool-skill` | Bot 专属技能目录按需注册 |
| 跨会话引用与历史检索 | `dsh-session-reference`、`dsh-session-query-sqlite`、`dsh-tool-session-query` | 唤醒与 handoff 只带引用键，不带全文 |
| 重复调用与进度提示 | `dsh-repeat-tool-reminder`、`dsh-progress-updates` | 把活动工具加入排除 / 重置名单；在规则中要求先读状态 |
| 计划外置 | `dsh-timeline` | Activity locator 指向根任务，只读投影 |
| 唤醒合并与去重 | —（`dsh-schedule` 只负责投递） | outbox 批量 digest、幂等键、hop 上限、quiet 标记 |
| 记忆整理 | — | 只注入索引；后台无工具整理（对齐 Orca Memory tidy-up），可审阅撤销 |

### 6.4 验收口径

- **膨胀**：一个 Bot 处理 100 条 Activity、每份 worker 报告 50 KiB 后，Home 会话仍低于压缩阈值；唤醒 digest 单条不超过设定上限；摘要之外的原文只能通过 id 取回。
- **漂移**：场景回放（忙碌时新请求、重复唤醒、状态被外部改动、循环失败）中 Bot 不重复已完成步骤、不凭记忆改状态、必落到统一状态命令；重复工具调用触发提醒；超 hop / 深度上限被拒绝。
- **预算**：每个 Activity 的 token / 费用可见，超限熔断；压缩触发次数与释放 token 可观测。

## 7. Activity：取代 Item 的唯一实体

讨论中曾把 Item、Timeline 任务、ISS 视为三个对象再以 `timelineRef` / `issueRef` 互链；因为活动是同一条，改为**只有一条 Activity**，Item、Timeline 根任务、ISS 都是它的视图，按字段分权而非按对象分权。

| 字段组 | 内容 | 唯一所有者 |
|---|---|---|
| 执行字段 | 步骤/依赖、根任务状态、进度、阻塞说明、结果、子任务与 worker 引用 | **DSH 主会话的 Timeline**（根任务） |
| 调度字段 | activityId、人读编号、所属 Bot、优先级、来源、并发位/预算、阻塞标注、snooze、唤醒 outbox、PR/dispatch 外链 | **插件 Host 侧车域** |
| 治理字段 | 对外标题正文、指派、验收与交付物、评论、工单状态 | **Matter**（仅绑定后生效） |

- Item 不再是独立实体或独立表：它就是「主状态 + 阻塞标注」这张卡，Bot Home 按状态列分组展示，不另存 status 或计划树。
- ISS 不是副本：绑定后本地只存 `issueId` 绑定与带 `rev` 的只读投影缓存，工单正文、指派、评论一律实时从 Matter 读取。

## 8. 三个状态机分析与统一模型

### 8.1 三套状态机的真实定义与守卫

| | Matter ISS | Orca Item | DSH Timeline |
|---|---|---|---|
| 取值 | `backlog / todo / in_progress / in_review / done / canceled / duplicate`（[vocab](../../packages/storage/vocab/src/index.ts)） | `planned / working / waiting / needs_you / done / canceled`（`src/shared/bots/bot-items.ts`） | 叶子 `pending / active / paused / blocked / done / retired`（安装版 `dsh-timeline/lib/index.js`） |
| 描述 | 组织对一项工作的承诺与生命周期 | Bot 执行一项交付物的进度与注意力 | 会话内执行计划的步骤状态 |
| 守卫 | `done` 须有 `deliverable` 文档链接或 `noDeliverableReason`（[issue/index.ts](../../packages/pm/issue/src/index.ts)）；`rev` 乐观锁；其余跃迁不限制 | `waiting` 须带 waitEvent/自动化；`needs_you` 须有未答 ask；关闭前检查 open PR / 活跃 worker / 活跃 wait，否则只能 `--force --reason`；`version` 乐观锁 | 改状态必须带 note；父任务状态由子叶子推导：全 done→done，否则有 active→active，有 blocked→blocked，有 paused→paused，否则 pending |
| 粒度 | 一个可追踪工作项 | 一个交付物/决策 | 一项工作内部的多个步骤与依赖 |
| 编号 | `ISS-n`，workspace 级 | `#n`，host/profile 级 | `treeId / taskId`，会话内 |

两个关键事实：Orca 的 `waiting` / `needs_you` 本质是**阻塞原因**（工作仍是打开态，只是被外部事件或主人决策卡住），且带结构化载荷（waitRef、问题选项）；Timeline 的 `paused` / `retired`、`blocked` 只对计划步骤有意义，不能直接翻译成工单状态。

### 8.2 为什么不能拍平

- `waiting` / `needs_you` 硬塞进 `in_review` 会把「尚未完成、等决策」误报为「已提交评审」，丢弃则丢失阻塞原因与唤醒引用。
- ISS 的 `backlog`、`in_review`、`duplicate` 在 Orca 无对应；Timeline 的 `paused`、`retired` 在 ISS 无对应。
- Timeline 是树，一条 Activity 内部可同时有 done、active、blocked 的步骤，无法用单一主状态表示。

### 8.3 合并模型：ISS 七态主状态 + 阻塞子状态 + 执行子状态

```jsonc
{
  "rev": 12,
  // 主状态：唯一持久状态，全量采用 ISS 七态
  "status": "in_progress",
  // 子状态 A：等谁（吸收 Orca waiting / needs_you，Host 侧车持有；不写 ISS 字段）
  "blocker": { "kind": "human", "question": "A 还是 B？", "options": ["A", "B"], "askEventId": "e_42", "since": 1798000000000 },
  // 子状态 B：执行到哪（由 Timeline 投影只读派生，不落状态表）
  "execution": { "kind": "plan", "sessionId": "s_1", "treeId": "t_1", "rootTaskId": "task_1" }
}
```

| 层 | 取值 | 权威所有者 | 存储 |
|---|---|---|---|
| 主状态 `status` | ISS 七态 | 绑定后 Matter；未绑定 Host 域用同一套词汇与守卫 | Matter `issue.status` / 本地 sidecar 行，只有这一份 |
| 阻塞子状态 `blocker` | `none` / `external`（等 CI、PR、外部回复）/ `human`（等主人决策/授权） | Host 插件（Bot 经统一命令写） | 本地 sidecar；绑定后作为评论/活动投影到 Matter，不写 ISS 字段 |
| 执行子状态 `execution` | `none` 或 `plan`（根任务 rollup 为 `pending/active/paused/blocked/done/retired` + 加权进度 + 计数） | DSH Timeline 会话投影 | 不另存；按 `(sessionId, treeId, rootTaskId)` 实时读投影 |

### 8.4 两个来源如何融入主状态

> **本组设计已废弃（#186）**：R6 两列官方侧栏 + R3 看板复用 Matter；Activity 执行子状态与七列看板在 R3 删除，任务/项目/Timeline/活动/评论真相归 Matter ISS/PRJ/Timeline/Activity/Comment（[设计任务书](2026-12-26-matter-bots-redesign-design-brief.md) §2.6、[R3 报告](../../plugins/dsh-bots/audit-2026-12-27-r3-report.md)）。

Orca Item → 合并态（`planned`/`working`/`done`/`canceled` 被 ISS 吸收，只有两个变子状态）：

| Orca | 合并后 |
|---|---|
| `planned` | `status=todo, blocker=none` |
| `working` | `status=in_progress, blocker=none` |
| `waiting` | 保持当前主状态（`todo`/`in_progress`/`in_review`），`blocker={kind:'external', reason, wakeRef?}` |
| `needs_you` | 保持当前主状态，`blocker={kind:'human', question, options?, askEventId}` |
| `done` | `status=done`（须通过统一完成守卫） |
| `canceled` | `status=canceled` + 原因 |

合并态 → Orca 旧视图为纯派生函数（不存储），避免第二条状态线：`blocker=human → needs_you`；`blocker=external → waiting`；否则 `backlog/todo → planned`、`in_progress/in_review → working`、`done → done`、`canceled/duplicate → canceled`。

Bot Home 分组列同样由状态加标注推导，不落库：`backlog/todo → Planned`；`in_progress` 无标注 → `In progress`；`blocker.external` → `Waiting`；`blocker.human` → `Needs you`；`in_review → In review`；`done → Done`；`canceled/duplicate → Archived`。

DSH Timeline → `execution` 子状态：

- 叶子状态全部留在 Timeline，Activity 只读根任务 rollup 与加权进度，不 flatten 步骤。
- `pending → active → paused/blocked → done` 与 `retired` 只改变执行子状态，**不改变主状态**。
- 主状态变化时由 Bot 在同一回合内调整根任务：开始执行置 `active`；提交评审/完成前收尾；取消时 `retired`。插件不直接写 Timeline 树，只消费投影。
- Timeline 根任务 `done` 不自动使 ISS `done`，必须再走完成动作并带证据；人把 ISS 置 `done` 而执行子状态仍为 `active` 时，显示不一致并唤醒 Bot 收尾。

### 8.5 统一状态的守卫与合法组合

> **本组设计已废弃（#186）**：R6 两列官方侧栏 + R3 看板复用 Matter；Activity 状态机与 13 组合守卫随 R3 删除，现行门禁为 `evaluateTransitionGate` 映射到 Matter `setStatus`/交付物门禁（[Bots 子系统页](../../docs/subsystems/bots.md)）。

1. `backlog` ⇒ `blocker=none` 且 `execution=none`。
2. `blocker ≠ none` ⇒ `status ∈ {todo, in_progress, in_review}`；终态必须清空 blocker。
3. 终态 `done / canceled / duplicate` ⇒ `blocker=none`，且 `execution ∉ {active, paused, blocked}`；`done` 时 `execution ∈ {none, done}`。
4. 完成守卫 = Matter 门禁（有交付物文档链接或 `noDeliverableReason`）+ Orca 门禁（无 open/draft PR、无活跃 worker、无活跃 automation wait；否则只能 `force+reason` 并记事件）+ blocker 已清空。
5. `in_review` 只表示「交付物已提交评审」；等评审意见是 `in_review + blocker=external`，等人拍板是 `blocker=human`。
6. `snoozed_until`、未读、优先级、进度百分比不进入状态机：snooze 是 UI 属性，百分比是 Timeline 派生值。

按此约束，主状态 × 阻塞子状态的合法组合只有 13 种（backlog 1 + todo 3 + in_progress 3 + in_review 3 + 三个终态各 1）。

### 8.6 唯一写入口与事件流

统一命令只有两个：`activity_transition({ activityId, expectedRev, status?, blocker? })` 与 `activity_settle({ activityId, expectedRev, outcome, evidence? })`。

- 仅改 blocker：只写本地 sidecar 并发唤醒邮件；已绑定时把问题作为 Matter 评论/活动投影（稳定 `requestId`），主状态不动，`issue/status` 不产生事件。人回答评论后 outbox 唤醒 Bot，Bot 清 blocker。
- 改主状态且已绑定：先记本地意图（requestId、目标状态、baseRev）→ 调 Matter `setStatus(baseRev)` → 成功后写 `confirmed` 并刷新缓存 → 冲突返回 stale，Bot 重读再决定，不自动覆盖。完成时先满足交付门禁（挂交付物或填原因）再关。
- 改主状态且未绑定：本地域按同一 ISS 词汇与守卫执行；promote 时带入当前主状态与 blocker 投影。
- 人在 Matter 直接改：消费 `issue/status` outbox → 刷新缓存 → 唤醒 Bot；人的主状态权威优先，插件只标注「执行未收尾 / 有 blocker 未清」，由 Bot 停 worker、退计划、补收尾，不自动改回。
- Orca 旧命令兼容：`orca bot item set --status needs-you/waiting` 只转成 blocker 变化；`planned/working/done/canceled` 走统一主状态跃迁并过完成守卫；旧视图按 §8.4 派生输出。
- Timeline 变化：Bot 主会话自己写，插件只读投影；worker 自己的 Timeline 只是私有执行草稿，不进入 Activity。

## 9. 编号关联：一张别名表，一个主键、两个别名

| 别名 | 格式 | 生成者 | 作用域 | 何时存在 |
|---|---|---|---|---|
| `activityId` | `act_<uuid>` | 插件 | 全局唯一，**主键** | 始终存在 |
| 本机号 | `#n` | 本机域计数器 | 单 host/profile | 先在本机诞生的活动 |
| 工单号 | `ISS-n` | Matter `tx.sequences.next("issue")` | 单 workspace | promote / 被绑定后 |

- 展示规则：`display = issueId ?? '#' + number`；一张卡同一时刻只显示一个编号，绑定成功后由 `#3` 切换为 `ISS-12`，`#3` 只在活动事件与 Matter 溯源评论中留档一次。
- 活动在 Bot 主会话 Timeline 中创建根任务时诞生，规范坐标为 `(ownerSessionId, treeId, rootTaskId)`，`activityId` 是登记在 sidecar 行上的稳定别名。
- promote：`activity_promote` → `matter_issue/create`（`requestId = activity:<id>:promote`，正文带 `act_…` 溯源，状态取当前主状态）→ 得到 `ISS-n` → 写本地 `issueId`；创建成功但本地未保存时用同一 requestId 重试得到同一张工单。
- 反向（工单先存在）：`activity_adopt(issueId)` 直接建立带 `issueId` 的活动，不分配 `#n`。
- 唯一约束：未终结活动里一个 `issueId` 只对应一个活动、一个活动只绑一个 ISS；工单重开或改派须等旧活动进入终态后再绑定新活动，旧活动保留 `issueId` 作审计。
- 跨系统引用只写原生键：Orca dispatch/link、Matter 评论里引用 `ISS-n` 与 `act_…`，`#n` 不跨 host。

一条活动的典型流转：

```text
本机创建     #3 · todo                                · Planned
开始执行     #3 · in_progress                          · In progress
问主人       #3 · in_progress + blocker(human)         · Needs you
升级         ISS-12 · in_progress + blocker(human)     （显示切到 ISS-12）
主人回答     ISS-12 · in_progress（清标注）
提交复核     ISS-12 · in_review
验收交付     ISS-12 · done（先挂交付物/填 noDeliverableReason，再 setStatus）
```

## 10. 存储模型（取代早期 `items` 表设计）

| 早期设计（废弃） | 修正后（Activity sidecar） |
|---|---|
| `items`：status、计划进度、问题正文、工单状态镜像 | **不建**。status 由 Timeline 投影 + sidecar 原因推导；问题正文是唤醒消息；工单状态实时读 Matter |
| `item_events` | `activity_events`（只追加，带 `owed/sent` mail 标记、`actor`、`requestId`、`baseRev`） |
| `item_links` | `activity_links`（`dispatch / pr / dsp / apr / url / file / automation`） |
| — | `activity_sidecar`：`activityId`、locator（ownerSessionId/treeId/rootTaskId）、number、所属 Bot、优先级、来源、blocker、snooze、issueId、主状态投影缓存与 rev |
| 自建任务工具 `bot_item_*` | **不复刻** Timeline 工具；计划操作直接用官方 `timeline_tree` / `timeline_tasks` / `timeline_pull`；插件只补 `activity_promote / activity_bind / activity_transition / activity_settle / activity_wait / activity_ask` 等 Timeline 没有的调度与治理动作 |

存储全部落在 `storageDomain` 单一领域 `dsh_bots`（完整表清单、layout 与 global 见 §16.6），表名与域名为小写下划线；领域打开由 `ctx.effect` 持有并 `close()`。Host 重启后 sidecar 与 outbox 从域恢复，Timeline 随会话 projection 恢复，两边按 activityId 对上，不需要对账任务。

## 11. 与 Orca / Matter 的契约映射

| Orca/Arca 概念 | 本插件实体 | DSH 原生承载 | Matter 映射 |
|---|---|---|---|
| Bot + 家目录 | `BotRecord` + Home 会话 | agent session + preset + workspace | 频道参与者 / agent 成员（可选） |
| Item | Activity 视图 | Timeline 根任务 + sidecar | 绑定后显示为 `ISS-n` |
| `needs_you` / `waiting` | `blocker.kind = human / external` | —（sidecar；问题经 `userQuestions` / 卡片） | 评论/活动投影；运行时工具审批仍是 `APR-n`，两者不混用 |
| Group room / thread | `BotGroups` | 独立成员会话 | Channel `CHN-n` + 消息 `seq` |
| Worker / Dispatch | `WorkerRun` | `subagents` 或 worktree 会话 | Handoff `DSP-n` 租约 + attempt + heartbeat |
| Automation | `AutomationRecord` | `ctx.schedule` / `dsh-webhook` | `WHK-n` 订阅与 `<subId>:<eventSeq>` 幂等投递 |

Matter 契约以 [agent-channel.md](../../docs/subsystems/agent-channel.md) 与 [orca-interop.md](../../docs/subsystems/orca-interop.md) 为准：不镜像状态、跨系统只写原生键字面量、`requestId` 幂等、同一事项只问一处。Orca 开源侧作为执行面时优先复用 `orcad` 的 `bots.*` / `orchestration.*` / `agentSession.*`，工作树、远程主机、PR 追踪不重造。

## 12. 安全、权限与可观测

- Who can ask 白名单（默认仅 owner）；Bot 不能扩大权限；Bot 创建权限收紧；子 Bot 权限取创建者、当前会话、群聊的最小值。
- Worker 隔离：每个代码 worker 独立 worktree/目录，权限 preset 只继承收窄；`needs_you` 类的业务问题由提问者决定，不等于运行时工具审批。
- Secrets 只经 `ctx.credentials` 与 0600 文件，不写 `MEMORY.md`、不进日志；外部消息/文件作为「信息」注入并加边界标签，不作为指令。
- 观测：`sessionProjections` 发布活动与 worker 视图；任务板显示成员、租约、token/费用、阻塞原因；重启后保留运行报告。

## 13. 分期路线（随 Activity 方案修订）

| 期 | 交付 | 验收 |
|---|---|---|
| M0 | **骨架 + 契约落地**：`plugins/dsh-bots` 清单、`Config`、`cordis.patch.yml`（`dsh-bots` 行 + `matter`/`matter-worker` preset 行）、`dsh_bots` 域 v1 空表（§16.6）、`BotAdminService`（`dshBots` 空 snapshot）与 Typert 生成链路（§16.1）、1 个只读工具；在 DSH 0.4.0-alpha.1 上构建、类型检查与加载检查（不修改用户 profile） | Plugins 页显示、Remote 命名空间可调用（空数据）、无告警、新会话可见工具 |
| M1 | **基础实体 + Home + 投递**（§16.2–§16.4、§16.6、§16.7 基础）：BotRegistry（BotRecord/家目录/创建/更新/暂停/Home 会话绑定与修复/`matterBotProjection`）；`activity_sidecar/events/links/counters`；Activity 懒挂载（Timeline 根任务 → `#n`）；`activity_transition/activity_settle` + 守卫；`delivery.ts` outbox（owed→sent/dead，`agent.followup` + `sessions.flush`、重试/死信）；`dshBots` 读模型（snapshot/bot/board/activity） | 创建/更新/暂停幂等；建/迁移/完成 CAS；投递 durable + 重试/死信；重启恢复；状态机 13 合法组合；成员页投影可读 |
| M2 | **阻塞子状态**：`activity_ask` / `activity_wait`、问题数据与回答（未绑定走 `answerBlocker`，已绑定走 Matter 评论）、回答唤醒；Timeline 只读进度投影（execution rollup） | Timeline 变化只影响执行子状态；问题只在一处出现；回答后唤醒并按守卫清 blocker |
| M3 | **Matter 绑定**：`activity_promote` / `activity_adopt`、幂等 `requestId`、绑定后状态写 Matter（意图日志 + `baseRev`）、Matter SSE `/api/v1/events` 回流（`issue/status`、`comment/created`、`reset` 重同步）、只读差异提示、人改状态唤醒 | 同 requestId 重试不重复建单；冲突不自动覆盖；人改状态可唤醒；SSE 断线/重置可恢复 |
| M4 | **Worker + Automation + Group**：`WorkerRun`/Adapters 首期优先 **DSH 内部会话**（DshAdapter，`dsh-session`，默认）+ 外部 agent 备选（**opencode2 / claude-acp / codex-acp**，按 §16.8 核实口径）+ `WorktreeManager`（§16.20）；幂等结算、失败分类/重试/死信；后置 Orca / Matter 适配与 Automations；执行主机 L2（§16.19，`exec-host` SSH）；`BotGroups` 房间/消息/handoff（可拆 M4a/M4b）；预算熔断 | DSH 内部会话 Worker 端到端幂等结算（worker 会话创建/工作树/任务投递/结果与 usage/中断/重启对账）与外部备选契约（探测/启动/超时/中断/结果解析/续跑）；失败重试/死信；工作树创建/删除安全与互斥；群聊 seq/mention/hop 上限；预算超限熔断 |
| M5 | **UI（方案 C）+ 多设备验证**：§4.7 剩余细节评审定稿后实施——§4.6 替换 `sidebar` 壳（停用 `ui-sidebar`、注册自己的 `sidebar` 占据者与全部子槽位/Factory）+ 对齐 §4.7 Orca 参考验收要点（Bots / 项目 / 对话分组、左侧 icon rail、顶部搜索、底部用户）+ Bots 看板 / 问题卡片 / Bot 设置页 + 官方壳回退开关；验证另一设备经 DSH 远程连接（二维码/令牌配对）打开的同一 Host 看到同一 Bots 与活动 | 通过 §4.7 Orca 参考验收要点（视觉/交互对齐）；macOS/Windows/窄屏/亮暗回归；现有面板与工作区功能不回归；第二设备（配对后 owner 身份）可读写同一 Bot |

依赖：M0 以 §16.1 契约与 Typert 生成链路可用为前提；M1 依赖 §16.2/§16.3/§16.4/§16.6 已定稿（本 §16 已回填）；M3 依赖 §16.10；M4 依赖 §16.7–§16.9；M5 依赖 §4.7 剩余细节评审与 §16.11 中 profile 变更清单。群聊房间放在 M4 之后（若拆 M4b 则顺延）。**实施立项按 §18 子计划（S0–S8）；M0–M5 保留作阶段对照。**

## 14. 待确认项（已给默认值，评审时如不同意再改）

1. **`needs_you` / `waiting` 作为阻塞子状态而非主状态**（默认按此）。若希望 `needs_you` 直接占 ISS 的 `in_review` 列，会改写 `in_review` 语义，且「等评审意见」与「等主人拍板」会混在同一主状态。
2. **Activity 根任务是否固定在 Bot 主会话的 Timeline 树里**（默认是）。若希望一个 Bot 可有多个并行活动的独立树，则改为「每个活动一条根任务、可分布在多个主控会话」，身份表增加 `ownerSessionId`，其余不变。
3. **执行面主选**：已定首期**优先 DSH 内部会话**（`DshAdapter`，adapter 名 `dsh-session`，默认；§16.8）；外部 agent 备选只保留 `opencode2`（OpenCode CLI）、`claude-acp`、`codex-acp`（DSH 0.4.0-alpha.1 实测为官方按需 Claude Code / Codex 子代理 bundle，原生非交互而非 ACP；通用 ACP 后端 `dsh-subagent-acp` 未预装，接入待 S5a 核实）；WorkBuddy / MiniMax / ZCode 后置/未启用；`OrcaAdapter → MatterAdapter` 为后置/按部署需要扩展。
4. **台账真相源**：未绑定时本地 `storageDomain` 为源，绑定后主状态与治理字段归 Matter；Matter 作跨系统可靠投递（默认按此），不反转为 Matter 唯一源。
5. **Bot 家目录兼容性**：默认保持 `SOUL.md` / `MEMORY.md` / `skills/` 纯文件布局，使 Orca/Arca 与 DSH 可共享同一 Bot 资产。
6. **首个 UI 面与包名**：默认包名 `@matter/dsh-bots` 放本仓库 `plugins/` 下；UI 方向已定为 §4.6 方案 C（替换 `sidebar` 壳，M5）：信息架构按 §4.7 的 Orca 参考截图对齐（Bots / 项目 / 对话分组、左侧 icon rail、顶部搜索、底部用户；状态列由主状态与 blocker 推导），保留官方 `sidebar.workspaces`；群聊房间放在 M4 之后。
7. **Sidebar 深化设计**：方案 C 是方向，信息架构已按 §4.7 的 Orca 参考截图定稿（顶部栏 / 左侧 icon rail / Bots 分组 / 项目分组 / 对话分组 / 底部用户；含 7 条参考验收要点）；仍待评审的是精确间距/字号/色值、与官方工作区的合并方式、亮色主题、窄屏与平台响应式、回退开关、Bots 分组细节等（§4.7 待评审表），这些细节定稿前不进入 M5 实现。方案 A 仅作低风险备选、M5 之前不生效，方案 B（接管工作区浏览器）不采用。

## 15. 架构总览与完整性检查（2026-12-25）

> **修订注记（#186）**：本节架构图、职责速查与「已完成」清单均为 2026-12-25 的历史记录。现行架构与融合数据流见 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §2/§4 与 [设计任务书](2026-12-26-matter-bots-redesign-design-brief.md) §8.2；§15.3 的「已完成」是当时的回填记录，不代表现行状态，现行状态见 [Bots 子系统页](../../docs/subsystems/bots.md) 与 [#186 收尾报告](../../plugins/dsh-bots/audit-2026-12-28-186-closeout-report.md)。

### 15.1 系统架构图

```mermaid
flowchart TB
  subgraph UI["界面层"]
    SIDEBAR["DSH 左侧栏壳（M5 替换 ui-sidebar，对齐 §4.7 Orca 参考）<br/>Bots 分组 · 官方工作区 · 面板入口 · 设置"]
    PANELS["DSH 主面板 / 覆盖层<br/>Bot 详情 · Bot 设置 · Activity 看板 · 问题卡片"]
    MEMBERS["Matter 成员页（只读投影）<br/>BotSummaryDto / BotDetailDto"]
  end

  subgraph CLIENT["dsh-bots Client 半边"]
    CSHELL["sidebar slot 占据者<br/>声明子 slot/Factory · shell.leading"]
    CVIEW["Bots 列表 / 设置 / 问题卡片组件"]
    CCHILD["消费现有子 slot<br/>sidebar.workspaces→ui-workspace<br/>sidebar.panellist / settings / ..."]
  end

  RPC["Bot Remote API dshBots（§16.1）<br/>Typert Remote · BotAdminService"]
  DELIV["唤醒投递循环（§16.3）<br/>outbox → Bot Home 会话"]

  subgraph BOTHOST["dsh-bots Host 半边"]
    REG["BotRegistry<br/>BotRecord · 家目录 · Home 会话 · 权限 · 只读投影"]
    ACT["BotActivity<br/>sidecar · events · links · mail outbox"]
    TRN["BotTransition<br/>transition / settle / 守卫 / promote / adopt"]
    SCH["BotScheduler<br/>队列 · 并发 · 租约 · 重试 · 死信 · 预算"]
    GRP["BotGroups<br/>房间 · 线程 · 消息 · handoff"]
    WK["WorkerAdapters + WorkerRun<br/>DSH 内部会话（默认）+ 外部 agent 备选（§16.8）<br/>→ 后置 Orca / Matter"]
    TOL["Tools + Projection<br/>activity_* / bot_* 工具 · sessionProjections"]
  end

  subgraph NATIVE["DSH 0.4 原生服务"]
    NSESSION["sessions / agent presets / agent 钩子 / 子代理"]
    NTIMELINE["dsh-timeline（根任务 / rollup）"]
    NSTORAGE["storageDomain"]
    NSVC["tools · systemPrompt · schedule · tokenMeter · credentials<br/>session-query · session-reference"]
  end

  subgraph EXT["外部系统"]
    MATTER["Matter<br/>issue · status · comment · 工单门禁<br/>Agent Channel · Webhook · SSE"]
    ORCA["Orca orcad<br/>bots.* · orchestration.* · agentSession.*"]
  end

  subgraph DATA["持久化"]
    D1["storageDomain 表<br/>activity_sidecar/events/links · 其它域表（§16.6）"]
    D2["Bot 家目录<br/>SOUL.md · MEMORY.md · skills/"]
    D3["DSH 会话日志 + Timeline 树"]
    D4["Matter DB / Orca 状态"]
  end

  SIDEBAR --> CSHELL
  PANELS --> CVIEW
  CSHELL --> CVIEW
  CSHELL --> CCHILD
  CCHILD -.->|"官方工作区 / 设置 / 面板入口"| PANELS
  CVIEW ==> RPC
  RPC ==> BOTHOST

  REG --> NSESSION
  REG --> D2
  REG --> D1
  REG -.->|"listBots / getBot 投影"| MEMBERS
  ACT --> D1
  ACT --> NSTORAGE
  TRN --> ACT
  TRN --> NTIMELINE
  TRN --> MATTER
  TOL --> ACT
  TOL --> TRN
  TOL --> NSVC
  DELIV --> ACT
  DELIV --> NSESSION
  SCH --> NSVC
  GRP --> NSESSION
  WK --> NSESSION
  WK --> ORCA
  WK --> MATTER
  MATTER -.->|"事件回流（§16.10）"| TRN
  NATIVE --> D3
  MATTER --> D4
  ORCA --> D4
```

### 15.2 分层职责速查

| 层 | 组件 | 职责 |
|---|---|---|
| 界面 | 新左侧栏（M5） | 替换 `sidebar` 壳，自渲染 Bots 分组，通过子 slot 挂官方工作区与面板入口 |
| 界面 | 主面板 / 覆盖层 | Bot 详情、设置、Activity 看板、问题卡片（待 §4.7 深化） |
| 界面 | Matter 成员页 | 只读消费 `BotRegistry` 投影（`listBots` / `getBot`，字段对齐 `BotSummaryDto` / `BotDetailDto`） |
| 通道 | Bot Remote API（§16.1） | Client ↔ Host 的读取与命令契约、权限校验 |
| Host | BotRegistry | Bot 记录、家目录、Home 会话绑定、权限、投影 |
| Host | BotActivity / BotTransition | Activity sidecar、事件、链接、outbox；统一状态命令与守卫；Matter 绑定 |
| Host | BotScheduler / WorkerAdapters | 队列、租约、重试、死信、预算；执行面 start/send/stop/status/attach |
| Host | BotGroups / Tools / Projection | 群聊与 handoff；模型工具；sessionProjections 与 UI 聚合 |
| 原生 | DSH 0.4 服务 | sessions / presets / timeline / storageDomain / schedule / tokenMeter / credentials / session-query / session-reference / subagents |
| 外部 | Matter / Orca | 工单与频道契约；orcad 执行面与 worker 管理 |
| 数据 | 四类持久化 | storageDomain 表、Bot 家目录、DSH 会话+Timeline、Matter/Orca 存储 |

### 15.3 完整性检查结论

主干完整：实体（Bot / Activity / WorkerRun / Group / Automation）、三层状态模型与守卫、编号别名、与 Orca / Matter 的分权、M1–M5 分期与方案 C 方向都已定。缺口集中在**接口契约层与数据模型**，已按优先级全部回填：

| 级别 | 缺口 | 处置 | 状态 |
|---|---|---|---|
| P0-1 | Host↔Client 数据/命令通道 | **已回填 §16.1**：Typert Remote `dshBots`（`BotAdminService`）+ 方法/DTO/错误码/权限/事件约定 | 已完成（2026-12-25） |
| P0-2 | BotRegistry 契约与生命周期 | **已回填 §16.2** | 已完成（2026-12-25） |
| P0-3 | 唤醒投递通道 | **已回填 §16.3** | 已完成（2026-12-25） |
| P0-4 | Activity 挂载与工具面 | **已回填 §16.4** | 已完成（2026-12-25） |
| P0-5 | 分期依赖对不上 | **已回填 §16.5** | 已完成（2026-12-25） |
| P1-6 | 存储表清单不全 | **已回填 §16.6** | 已完成（2026-12-25） |
| P1-7 | BotScheduler 模型 | **已回填 §16.7** | 已完成（2026-12-25） |
| P1-8 | WorkerRun / WorkerAdapters 契约 | **已回填 §16.8** | 已完成（2026-12-25） |
| P1-9 | BotGroups 模型与工具 | **已回填 §16.9** | 已完成（2026-12-25） |
| P1-10 | Matter 事件回流 | **已回填 §16.10** | 已完成（2026-12-25） |
| P1-11 | 配置与 profile 变更清单 | **已回填 §16.11** | 已完成（2026-12-25） |
| P1-12 | 身份与权限落地 | **已回填 §16.12** | 已完成（2026-12-25） |
| P2-13 | 可观测性与投影 schema | **已回填 §16.13** | 已完成（2026-12-25） |
| P2-14 | 错误分类与幂等规范 | **已回填 §16.14** | 已完成（2026-12-25） |
| P2-15 | 数据保留/归档/级联/迁移 | **已回填 §16.15** | 已完成（2026-12-25） |
| P2-16 | 测试策略 | **已回填 §16.16** | 已完成（2026-12-25） |
| P2-17 | 范围边界（Non-goals） | **已回填 §16.17** | 已完成（2026-12-25） |
| P2-18 | UI 补充 | **已回填 §16.18** | 已完成（2026-12-25） |

全部 P0/P1/P2 缺口已回填（§16.1–§16.18）；实现按 §13 分期与各契约小节执行。

## 16. 接口契约回填（P0）

> **修订注记（#186）**：§16.1–§16.20 的每小节标题下都加了「已被取代」一行；`dshBots` 方法表以 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §3.1 与 `plugins/dsh-bots/src/host/remote.ts` 为准，表清单以 §2 为准，Worker/Group/Automation/UI/工作树以 §3.3/§6 为准；错误码命名与 Typert 生成约定仍有效（指向 §3.1）。只加注不逐节重写旧契约。

### 16.1 P0-1：Host↔Client 通道 · Bot Remote API（`dshBots`）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；现行方法表以 [v1 规格 §3.1](2026-12-26-matter-bots-v1-spec.md) 与 `plugins/dsh-bots/src/host/remote.ts` 为准（R3/R5 删除 Activity/看板/群聊/自动化历史方法，新增 `listChannelLinks`）；保留错误码命名与 Typert 约定。

**已定（2026-12-25，替代 §15.3 P0-1 的待补状态）**：

- **传输选型**：采用 DSH 原生 **Typert Remote**（`@Remote` + `TypertRemoteService`），对齐 `@matter/llm-controller` 的 `llmModelsAdmin` 与 `@matter/agent-channel-controller` 的 `matterChannels` 先例；不自建 HTTP 代理。Host 侧 `src/host/remote.ts` 导出 `BotAdminService extends TypertRemoteService`，wire 命名空间 `dshBots`；`apply` 中创建并由 `ctx.effect` 持有清理（参考 `agent-channel-controller/src/host.ts` 的 `void new AgentChannelRemoteService(...)`）。
- **生成与产物**：build 用 Typert generator 生成 `lib/typert.host.{js,d.ts}` 与 `lib/typert.remote-client.{js,d.ts}`；`package.json` 导出 `./typert`、`./remote`（对齐 `packages/api/llm-controller/package.json`）。Client 半边 `import { TYPERT_REMOTE } from '@matter/dsh-bots/remote'`，`await ctx.remote.$mount(TYPERT_REMOTE)` 后取 `ctx.get('remote.dshBots')`；namespace 缺失时显式报错（与 `ui-matter/src/client/source.ts` 的 `namespace()` 一致）。
- **版本核对**：DSH 0.4.0-alpha.1 的 `@deepseek-ai/dsh-typert-protocol` 为 `0.4.0-alpha.1`，Matter 现有 controller 的 peer/dev 依赖是 `0.3.0-rc.2`；实现前确认 generator/protocol 版本可对齐（必要时升级 generator devDependency，保持 wire 形状不变）。
- **访问控制**：走 `dsh-api-remote-access`；`dshBots` 方法默认只触达 `global` 且默认**仅 owner**（本机 desktop/web 用户）可调用；非 owner Peer 拒绝为 `bots/forbidden`。需要记录调用者的方法用 `principalOf(this.ctx.invocation)` 写入 `activity_events.actor`（owner 为 `undefined` 时按 owner 记录）。
- **错误**：统一 `RemoteError` 并扩展 `RemoteErrorDetailsMap`；稳定 code：`bots/not-found`、`bots/conflict`（`expectedRev`/`requestId` 冲突）、`bots/invalid`、`bots/forbidden`、`bots/locked`、`bots/blocker-in-matter`、`bots/not-ready`（启动中 BotRegistry / Home 会话未就绪）。
- **数据契约**：DTO 放 `src/shared/remote-types.ts`（前后端共用、纯 JSON 安全、camelCase、时间戳 epoch ms）；不暴露内部存储行、SOUL/MEMORY 全文、会话 transcript、工具参数或 Secrets；列表只给摘要（`lastMessagePreview` ≤ 200 字符截断）。`revision` 为 Host 单调递增整数，Client 只用于失效缓存。
- **实时刷新**：Host 在注册 / 活动 / 阻塞 / worker 变化时发 Cordis 事件 `dshBots/changed`（payload `{ revision, scope: 'bot' | 'activity' | 'worker', botId?, activityId? }`，不含正文）；Client 经 DSH Typert 事件转发（`TypertRemoteEventSelection` / `ctx.remote.$on`）收到后按 `scope` 重取；事件缺失时 Client 在焦点/可见性变化与低频轮询时重取，**正确性不依赖事件**。
- **薄门面**：Remote 方法只做入参校验、权限、调用 Host 域服务（`BotRegistry` / `BotActivity` / `BotTransition` / `BotScheduler` / `Projection`）与错误映射；不复制业务规则、不直接写 storageDomain、不绕过 §8.6 唯一写入口。**UI 不提供主状态写口**（不暴露 transition/settle）：主状态由 Bot 工具与 Matter 驱动，UI 唯一的状态类写操作是 `answerBlocker`。

**方法清单（`dshBots` 命名空间）**

| 类型 | 方法 | 入参 | 返回 | 用途与约束 |
|---|---|---|---|---|
| 读 | `getBotsSnapshot()` | — | `BotsSnapshotDto { revision, generatedAt, bots: BotSummaryDto[] }` | M5 侧栏 Bots 分组与 Bots 列表；`BotSummaryDto` 与 Matter 成员页投影同源 |
| 读 | `getBot(botId)` | `botId` | `BotDetailDto` | Bot 详情与设置页读模型（SOUL/MEMORY 截断预览、whoCanAsk、skills） |
| 读 | `getBoard(options?)` | `{ botId?, cursor?, limit? }` | `ActivityBoardDto` | Bots Home 看板：列由 `status` + `blocker` 推导（§8.4），不落库；分页 |
| 读 | `getActivity(activityId)` | `activityId` | `ActivityDetailDto` | 活动详情：status/blocker/execution rollup/links/issueId/workerRuns + 最近事件摘要 |
| 读 | `listWorkerRuns(options?)` | `{ botId?, activityId? }` | `WorkerRunDto[]` | Worker 列表/状态（M4 接数据前返回空数组） |
| 写 | `createBot(request)` | `{ requestId, name, folder?, avatar?, avatarColor?, agentPreset?, launch?, permissionMode? }` | `BotSummaryDto` | 分配家目录 + 创建 Home 会话（§5.4）；`requestId` 幂等；名称/folder 校验（禁控制字符、防路径穿越） |
| 写 | `updateBot(request)` | `{ requestId, botId, patch: { name?, avatar?, avatarColor?, agentPreset?, launch?, permissionMode?, paused? }, expectedRev? }` | `BotDetailDto` | 改设置；`agentPreset` 变更只影响之后新建会话（§5.2）；权限只收窄；`expectedRev` 乐观锁 |
| 写 | `answerBlocker(request)` | `{ requestId, activityId, expectedRev, askEventId, answer: { kind: 'choice' \| 'text', value: string } }` | `ActivityDetailDto` | 仅未绑定活动的 `blocker.kind='human'`；清 blocker + 写事件 + 发唤醒 mail；已绑定活动返回 `bots/blocker-in-matter` |

随 M4 之后追加（不在 M1）：群聊房间/消息、Automations、事件回放等 Remote 方法；Bot 归档/删除（`archiveBot` / `deleteBot`）待 P0-2 生命周期与 P1-15 级联策略定后补。

**DTO（草案，定稿以 `src/shared/remote-types.ts` 为准）**

```ts
// BotSummaryDto 与 Matter 成员页成员投影字段对齐（Matter 以本类型为准）
export interface BotSummaryDto {
  readonly id: string
  readonly hostId?: string             // 默认 'local'；执行主机 id（§16.19）
  readonly name: string
  readonly avatar?: string | null
  readonly avatarColor?: string
  readonly purpose?: string            // SOUL.md 第一段截断
  readonly agent?: string              // 展示名
  readonly agentPreset?: string
  readonly model?: string              // BotRecord.launch.model
  readonly permissionMode?: string
  readonly homeSessionId?: string
  readonly whoCanAskCount?: number
  readonly skillsCount?: number
  readonly lastActiveAt?: number
  readonly paused?: boolean
  // 侧栏/看板补充（Matter 投影可忽略）
  readonly lastMessagePreview?: string // Home 会话最后一条 assistant 摘要，≤ 200 字符
  readonly lastMessageAt?: number
  readonly counts?: {
    readonly needsYou: number
    readonly waiting: number
    readonly inProgress: number
    readonly total: number
    readonly runningWorkers: number
  }
}

export interface BotDetailDto extends BotSummaryDto {
  readonly soulPreview?: string
  readonly memoryTopicCount?: number
  readonly skills?: readonly { readonly name: string; readonly source: string }[]
  readonly whoCanAsk?: readonly { readonly kind: string; readonly name: string }[]
  readonly launch?: { readonly model?: string; readonly options?: Readonly<Record<string, unknown>> }
  readonly rev: number
}

export type ActivityStatus = 'backlog' | 'todo' | 'in_progress' | 'in_review' | 'done' | 'canceled' | 'duplicate'

export interface ActivityBlockerDto {
  readonly kind: 'human' | 'external'
  readonly question?: string
  readonly options?: readonly string[]
  readonly reason?: string
  readonly wakeRef?: string
  readonly askEventId?: string
  readonly since: number
}

export interface ActivityExecutionDto {
  readonly kind: 'plan'
  readonly sessionId: string
  readonly treeId: string
  readonly rootTaskId: string
  readonly rollup: 'pending' | 'active' | 'paused' | 'blocked' | 'done' | 'retired'
  readonly progress?: number
  readonly counts?: Readonly<Record<string, number>>
}

export interface ActivitySummaryDto {
  readonly activityId: string        // act_<uuid>
  readonly displayId: string         // issueId ?? `#${number}`
  readonly number?: number
  readonly issueId?: string
  readonly botId: string
  readonly hostId?: string           // 活动执行所在主机（§16.19）
  readonly title: string
  readonly status: ActivityStatus
  readonly blocker: ActivityBlockerDto | null
  readonly execution: ActivityExecutionDto | null
  readonly rev: number
  readonly updatedAt: number
  readonly linkKinds?: readonly string[] // dispatch/pr/dsp/apr/url/file/automation 摘要，不含正文
}

export interface ActivityDetailDto extends ActivitySummaryDto {
  readonly description?: string
  readonly workerRuns?: readonly WorkerRunDto[]
  readonly recentEvents?: readonly { readonly eventId: string; readonly at: number; readonly kind: string; readonly summary?: string }[]
}

export interface ActivityBoardDto {
  readonly revision: number
  readonly generatedAt: number
  readonly botId?: string
  readonly columns: readonly {
    readonly key: string            // planned/in_progress/waiting/needs_you/in_review/done/archived（由 status + blocker 推导）
    readonly status: ActivityStatus
    readonly blocker?: 'human' | 'external'
    readonly activities: readonly ActivitySummaryDto[]
  }[]
  readonly total: number
  readonly nextCursor?: string
}

export interface WorkerRunDto {
  readonly workerRunId: string
  readonly activityId: string
  readonly botId: string
  readonly hostId?: string
  readonly adapter: 'dsh-session' | 'opencode2' | 'claude-acp' | 'codex-acp' | 'orca-orcad' | 'matter-channel'
  readonly status: 'queued' | 'starting' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'canceled' | 'dead'
  readonly sessionId?: string
  readonly worktree?: string
  readonly prUrl?: string
  readonly attempt: number
  readonly startedAt?: number
  readonly finishedAt?: number
  readonly summary?: string        // ≤ 4 KiB 摘要，不含 transcript
}
```

**与 Matter 成员页投影的关系**：`BotRegistry` 同时向 Host 内进程暴露 `listBots()` / `getBot(botId)`（同一套 `BotSummaryDto` / `BotDetailDto`），由 `ctx.get('matterBotProjection')`（`MATTER_BOT_PROJECTION_SERVICE`）提供给 `ui-matter` 成员页的 `source.listBots?` / `getBot?`；该投影不走 Remote。

**默认值与待确认**：

1. 命名空间名 `dshBots`（候选 `matterBots`）；方法名以本节表为准。
2. 非 owner Peer 的读权限默认拒绝（owner-only）；将来需要只读分享时再给 `@Remote({ resources })` 配资源级 reader。
3. `answerBlocker` 仅对未绑定活动开放；已绑定活动统一去 Matter 评论回答，保持「同一事项只问一处」。
4. 事件名 `dshBots/changed` 为建议名；若 0.4 Typert 事件转发接入成本高，M1 先做焦点刷新/低频轮询，事件后补且 DTO 字段不变。

### 16.2 P0-2：BotRegistry 与 Bot 生命周期（已定）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；现行契约以 [v1 规格 §2.4/§3.1](2026-12-26-matter-bots-v1-spec.md) 与 [Bots 子系统页](../../docs/subsystems/bots.md) 为准（R2 新增 `legacyHomeSessionId`/`matterMemberId`、旧 Home 只读与新建 `matter-bot` Home；R1 重命名 `matter`→`matter-bot`）。

**BotRecord（`bots` 表，zod schema；字段名与 §16.1 DTO 映射）**：

```ts
export interface BotRecord {
  readonly id: string                    // bot_<uuid>
  readonly hostId: string                // 执行主机 id，默认 'local'；'ssh:<target>' / 'runtime:<env>'（§16.19）
  readonly name: string                  // 1..64，trim，禁控制字符（与 Orca BotNameSchema 对齐）
  readonly folder: string                // /^[a-z0-9]+(?:-[a-z0-9]+)*$/，= homeDir 目录名
  readonly homeDir: string               // 绝对路径，位于 Config.botsRoot 内；解析符号链接后仍须在 root 内
  readonly avatar?: string | null       // 家目录内图片文件名（禁止绝对路径/..）
  readonly avatarColor?: string
  readonly agentPreset: string           // 默认 'matter'（Matter 模式，协调者）；worker 默认 'matter-worker'
  readonly launch?: { readonly model?: string; readonly options?: Readonly<Record<string, unknown>> }
  readonly permissionMode?: string       // DSH permission-presets 预设名；缺省用 Host 默认
  readonly homeSessionId?: string        // Home Chat 会话；懒初始化或修复后写入
  readonly homeSessionState?: 'ready' | 'pending' | 'missing'
  readonly whoCanAsk: readonly WhoCanAskEntry[] // 默认 []（仅 owner）；定义见 §16.12
  readonly sidebarOrder?: number
  readonly paused: boolean               // 默认 false
  readonly archivedAt?: number
  readonly matters?: { readonly memberId?: string; readonly channelIds?: readonly string[] }
  readonly importedFrom?: { readonly kind: 'orca'; readonly path: string; readonly at: number }
  readonly createdAt: number
  readonly updatedAt: number
  readonly rev: number                   // 乐观锁（updateBot 的 expectedRev）
}
```

- **家目录**：默认 `Config.botsRoot = ~/.dsh/bots`（可配为与 Orca 共享的 `~/.orca/bots`）；布局沿用 Orca：`SOUL.md`、`MEMORY.md`、`memory/`、`skills/`；创建时建 `homeDir`（0700）与 `skills/`，不覆盖已有文件。`SOUL.md` 首段投影为 `purpose`（截断 200 字）；`MEMORY.md` 主题数投影为 `memoryTopicCount`。
- **`createBot`**：校验名称与 folder（未给 folder 时从 name 派生 slug，冲突加 `-2`）→ 写 `bots` 行（`homeSessionState: 'pending'`）+ `bot_events`（`bot/created`）→ **尽力** `ensureHomeSession`（§5.4：`sessionController.createSession({ cwd: homeDir, agentPreset })` → 按 `launch` 设模型/推理档 → `permissionMode` → `agent/created` 注入）→ 更新 `homeSessionId`、`homeSessionState: 'ready'`。初始化失败不回滚 Bot 记录，标 `missing`，下次打开/唤醒重试；创建/更新返回后发 `dshBots/changed`。
- **`updateBot`**：`expectedRev` 乐观锁；可改 `name / avatar / avatarColor / agentPreset / launch / permissionMode / paused / sidebarOrder / whoCanAsk`；`agentPreset` 只影响之后新建会话（首轮后会话锁定，不热换）；`paused: true` 时停止自动唤醒与领取 worker，但手动打开 Home Chat 仍可对话。
- **`ensureHomeSession(botId)`**：`homeSessionId` 缺失、会话不存在或被归档时按 §5.4 建新 Home 会话并写回；写 `bot_events`（`home-session/created|repaired`）；同一 Bot 并发调用共享同一 Promise。
- **导入 Orca Bot**：显式 `importFromOrca({ folder })` 复用 `botsRoot` 下已有目录（含 `SOUL.md`/`MEMORY.md`）建立 BotRecord 并置 `importedFrom`，不改写 Orca 记录；不做自动扫描（见 §16.17）。
- **`#n` 计数器**：`counters` 表 key `activity`，在 domain 写链内原子读增；编号只在活动首次登记（无 `issueId`）时分配，永不回退。
- **归档/删除**：`archiveBot` 写 `archivedAt`（隐藏于默认列表、取消未跑的 scheduler job 与未投递 outbox）；物理 `purgeBot({ botId, deleteHome?: false })` 仅当已归档且无活跃 activity / worker / outbox 时允许，级联规则见 §16.15；默认保留家目录与 DSH 会话日志。
- **Matter 成员页投影**：`BotRegistry` 提供 Host 进程内 `listBots()` / `getBot(botId)`（返回 §16.1 同源 DTO，按权限过滤）；由本插件向 ui-matter 暴露 `matterBotProjection` 服务（`listBots` / `getBot`，可选 `openBotCreate` / `openBotSettings`），`ui-matter` 在缺失时隐藏 Bot 分段（对齐成员页 spec §5.7）。
- **审计**：`bot_events` 只追加（`eventId` 为 key）：`bot/created`、`bot/updated`、`bot/paused`、`bot/resumed`、`bot/archived`、`home-session/created`、`home-session/repaired`、`bot/purged`；每条含 actor、摘要（≤ 1 KiB）、`requestId`、`rev`。
- **Cordis 装配（DSH 插件规范）**：
  - `inject` 区分必需与可选：必需 `storageDomain`、`tools`、`systemPrompt`、`agents`、`sessions`、`sessionProjections`、`agentPresets`、`locale`、`shortcuts`；可选 `sessionController`、`workspaceRegistry`、`credentials`、`subagents`、`remoteAccess`、`schedule`、`tokenMeter`、`webServer` 用 `ctx.inject([...], ...)` 接入，缺失时插件不抛错、相应功能降级/隐藏。
  - per-agent 行为在 `agent/created` 中用 `agent.ctx` 注册，包在一个 `agent.ctx.effect()` 内，并把 disposer 按 agent 键保存在插件自身 effect 中（插件卸载与 agent 释放两条路径都能清理）；不在插件级 `ctx` 上挂 agent 专属注册。
  - 不改 DSH 请求消息：prompt 文本用 `ctx.systemPrompt.section()`，per-agent 上下文用 `agent.inject()`（记录为 `agent/inbox/spliced`）；不监听 `system-prompt/assemble` 增删工具/文本，不监听 `agent/request` 改消息；工具收窄用 `ctx.tools.restrict()`，硬性拒绝用 `ctx.tools.guard()`（不用 waterfall）。
  - 不追加自定义 `type` 的会话事件，不使用 `appendPluginRecord()`；插件自有状态全部在 `dsh_bots` 域（storageDomain）与 Bot 家目录文件中。

### 16.3 P0-3：唤醒投递通道（已定）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；现行 BotWake 只留 `mail_outbox` 业务意图与有界 digest、物理投递走原生 `followup/steer`+`sessions.flush`（[v1 规格 §2.2/§3.3](2026-12-26-matter-bots-v1-spec.md)，R5 收薄）。

- **投递路径**：走 DSH 0.4 原生会话 API（与 `dsh-schedule` 相同），**不依赖** `session_send_message` 工具，因此无需启用 Web 默认禁用的 `tool-session-control`：
  1. 声明消息来源：`declare module '@deepseek-ai/dsh-llm' { interface MessageSourceMap { 'dsh-bots-wake': { kind: 'dsh-bots-wake' } & ContextFormed } }`。
  2. `const message = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'dsh-bots-wake' } })`。
  3. 目标解析：`ctx.sessionController.resolveAgent(homeSessionId)`（共享冷恢复、Agent 驻留）；`'error' in found` 时按错误分类处理（`session/agent-busy` = subagent 路由占用；`session/not-found`；归档检查 `ctx.workspaceRegistry.archivedSessionIds`）。
  4. `agent.followup(message)`（空闲即唤醒；运行中排到下一输入边界）；随后 `await ctx.sessions.flush(agent.session)` 确认持久化，成功才把 outbox 行置 `sent` 并记录 `messageId`。
- **表 `mail_outbox`**（key `outboxId`）：`{ outboxId, botId, activityId?, kind: 'wake'|'question-answered'|'matter-event'|'worker-settled'|'group-mention'|'human-directive', idempotencyKey (唯一), digestItem: {…}, state: 'owed'|'inflight'|'sent'|'dead', attempts, nextAttemptAt, claimedBy?, leaseUntil?, messageId?, sentAt?, lastError?, createdAt, updatedAt }`。
- **digest**：每 Bot 每个节拍（`wake.pollMs` 默认 500ms）把 owed 合并成一条消息；单条 payload ≤ `wake.digestMaxBytes`（默认 4 KiB），最多 `wake.digestMaxItems`（默认 20）条，超出写“另有 k 条见活动面板”；每条含 `{ activityId, displayId, kind, fact, requiredAction, idempotencyKey, completedSteps? }`，禁 transcript / toolargs / 正文全文；重复 `idempotencyKey` 唯一入队一次。
- **单飞与租约**：`delivery_slots` 表（key `botId`）租约 `leaseUntil = now + 30s`，同一 Bot 同时只允许一条 digest 在投；崩溃后租约过期可重发（at-least-once），Bot 凭 `idempotencyKey` 幂等跳过已处理事实。
- **重试与死信**：可重试（网络/超时/`sessions.flush` 失败/`agent-busy`/`not-ready`）按指数退避 2s→5s→15s→60s→300s→900s + jitter，`wake.maxAttempts` 默认 6，耗尽 → `dead`；永久错误（归档会话、修复后仍无 Home 会话、目标归属 subagent）直接 `dead`。每次投递追加 `activity_events`（`wake-owed` / `wake-sent` / `wake-dead`，`mail: owed/sent` 标记）；`dead` 触发 `dshBots/changed` 与 UI 提示，不自动再唤醒。
- **来源**：活动 blocker 变化、Matter 事件回流（§16.10）、worker 结算（§16.8）、群聊 @提及（§16.9）、人工指令；同一活动同回合事件合并。
- **定时/延期**：`snooze` 与 Automations 走 `ctx.schedule`（`target: { kind: 'session', sessionId: homeSessionId }`，由 dsh-schedule 自己 `followup` 投递），不重复写 `mail_outbox`。
- **状态机**：`owed → inflight → sent`；`owed/inflight → dead`；`sent/dead → owed` 仅人工重放（`retryOutbox` Remote 方法随 M4 追加）。

### 16.4 P0-4：Activity 挂载、工具面、事件与 links（已定）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；Activity 域与 `activity_*` 10 工具 R3 删除，工具面以 [v1 规格 §3.2](2026-12-26-matter-bots-v1-spec.md) 为准（Bot Home 仅 `dispatch_worker`；Matter 任务走既有工具面）。

- **懒登记（挂载）**：`ActivityRegistrar` 订阅 `ctx.sessionProjections.onEventChanged`（或等价投影变更回调），仅看 Bot Home 会话；当官方 `timeline` 投影 view 出现新的顶层树根且无 sidecar 行 → 在 domain 写链内分配 `activityId = act_<uuid>` 与 `#n`，插入 `activity_sidecar`（`status: 'todo'`、`source: 'timeline'`、locator `(ownerSessionId, treeId, rootTaskId)`），追加 `activity/registered`；唯一性由 `(ownerSessionId, treeId, rootTaskId)` 索引 + 写链保证。`activity_adopt` 建立无 root task 的 sidecar（`source: 'adopt'`），Bot 之后建树时按同 `activityId` 绑 locator。
- **`activity_sidecar` 行（key `activityId`）**：`{ activityId, ownerSessionId, treeId?, rootTaskId?, number?, botId, title, description?, priority?, source: 'timeline'|'adopt'|'promote'|'orca', status: ActivityStatus, issueId?, matterRev?, statusConfirmedAt?, blocker: ActivityBlocker | null, snoozeUntil?, budget?: { maxTokens?, maxCostMicros? }, createdAt, updatedAt, rev }`。`rev` 为本地乐观锁（每次本地写 +1）；`matterRev` 是 Matter 工单 `rev` 的缓存，仅用于写 Matter 的 `baseRev` 与冲突检测，两者独立。
- **`activity_events`（key `eventId`，只追加）**：`{ eventId, activityId?, botId, at, kind, actor: { kind: 'owner'|'bot'|'system'|'external', id? }, requestId?, baseRev?, rev?, summary (≤4 KiB，禁正文/transcript/toolargs), mail: 'none'|'owed'|'sent', mailAttempts? }`。`kind` 枚举：`activity/registered`、`activity/transition`、`activity/blocker-set`、`activity/blocker-cleared`、`activity/settled`、`activity/promoted`、`activity/adopted`、`activity/linked`、`activity/unlinked`、`activity/wake-owed`、`activity/wake-sent`、`activity/wake-dead`、`activity/note`、`activity/reconciled`、`worker/started`、`worker/settled`、`worker/failed`、`worker/dead`、`matter/status-observed`、`matter/comment-observed`。
- **一致性**：写侧先更新 `activity_sidecar`（CAS `rev`）再追加事件，均在 domain 写链内串行；打开域时校验每活动 `sidecar.rev === max(event.rev)`，不一致则追加 `activity/reconciled` 修复审计（崩溃恢复）。
- **`activity_links`（key `linkId`）**：`{ linkId, activityId, kind: 'dispatch'|'pr'|'dsp'|'apr'|'url'|'file'|'automation', value, label?, createdAt, createdBy }`；唯一约束 `(activityId, kind, value)`；`value` 只存原生键字面量（`ISS-n`、`DSP-n`、PR URL 等），不建业务多对多关联表。
- **工具清单**（模型工具；协调者 preset 白名单内；mutating 工具都可在入参带 `requestId`，缺省由 Host 生成并记录到事件）：
  | 工具 | 关键入参 | 说明 |
  |---|---|---|
  | `activity_list` | `{ status?, blockerKind?, limit? }` | 列出本 Bot 活动摘要（默认只看自己） |
  | `activity_get` | `{ activityId? \| issueId? }` | 读侧车 + 事件最近摘要 + execution rollup |
  | `activity_link` / `activity_unlink` | `{ activityId, kind, value, label? }` | 外链原生键，幂等 |
  | `activity_transition` | `{ activityId, expectedRev, status?, blocker? }` | 统一主状态/阻塞写口（§8.5 守卫） |
  | `activity_settle` | `{ activityId, expectedRev, outcome, evidence? }` | 完成/取消/重复，过完成守卫；`outcome: 'done'|'canceled'|'duplicate'` |
  | `activity_ask` | `{ activityId, expectedRev, question, options? }` | 置 `blocker(human)` + `askEventId`，发唤醒邮件投影（M2） |
  | `activity_wait` | `{ activityId, expectedRev, reason, wakeRef? }` | 置 `blocker(external)`（M2） |
  | `activity_promote` | `{ activityId, expectedRev, requestId }` | 绑定 Matter 工单（M3，幂等 §16.10） |
  | `activity_adopt` | `{ issueId, requestId? }` | 从不存在的工单建立带 `issueId` 的活动（M3） |
  | `worker_start` / `worker_status` / `worker_stop` / `worker_send` | 见 §16.8 | M4 |
- **故意不提供的工具**：`activity_create`（活动由 Timeline 根任务自动登记或 `activity_adopt` 建立）、`activity_answer`（人工回答走未绑定活动的 `answerBlocker` 或已绑定活动的 Matter 评论，不来自 Bot 工具）。工具无「直接改主状态」旁路：唯一写入口仍是 `activity_transition` / `activity_settle`。
- **工具定义规范（DSH tool definitions）**：用 `defineTool` 声明参数与 output schema，`execute` 只返回声明的 JSON 值；普通失败返回工具错误结果、不结束回合；`presentCall`/`presentResult` 可选（Web Client 通过 `tool.call.toolview` 渲染，不消费它们）。描述只写行为与返回、不写实现机制或内部标记；参数规则（默认值、范围、配对、何时设置）写在对应参数描述/schema 中；同一事实只说一次（不把参数规则重复进工具描述或 system prompt），不写模型从结果就能学到的显然约束；改动工具定义时对比首轮 prompt token 变化。

### 16.5 P0-5：分期修订（已定）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；现行阶段以 [v1 规格 §6](2026-12-26-matter-bots-v1-spec.md)（R1–R6/#180–#186，均已交付）为准。

P0-5 的修订直接落在 §13 分期表：M0 骨架 + 契约与 Typert 链路；M1 纳入 BotRegistry、Home 会话、唤醒投递、Activity 懒挂载/事件/links 与 `dshBots` 读模型；M2 阻塞子状态；M3 Matter 绑定与事件回流；M4 Worker/Automation/Group；M5 UI（方案 C，前置 §4.7 剩余细节评审；信息架构已定）。

### 16.6 P1-6：存储模型与表清单（已定）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；现行表清单以 [v1 规格 §2](2026-12-26-matter-bots-v1-spec.md) 与 `plugins/dsh-bots/src/host/domain.ts` 为准（v5，13 张声明表；#186 已删除 `activity_*`/`group_messages`/`group_requests`/`group_matter_links`/`counters`/`worktrees` 声明，旧目录保留为冻结归档）。

单一 domain `dsh_bots`（`defineDomain`，version 1，`layout: 'per-record'`，因 events/messages/runs 行数大且稀疏）；global 单例 `{ revision: number, matterEventsCursor: number, lastCleanupAt: number }`（`matterEventsCursor` 初始 0；`revision` 在每次客户端可见变更时 +1）。不声明 `invalidRecords: 'backup-and-skip'`（默认拒绝，保证权威数据完整）。

| 表 | key | 用途 | 首次写入期 |
|---|---|---|---|
| `bots` | `botId` | BotRecord（§16.2） | M1 |
| `bot_events` | `eventId` | Bot 生命周期审计（追加） | M1 |
| `counters` | name（`activity`、`room:<roomId>`） | 本机号 `#n`、群聊 seq | M1（room 在 M4） |
| `activity_sidecar` | `activityId` | Activity 侧车 + CAS rev（§16.4） | M1 |
| `activity_events` | `eventId` | 只追加事件与 mail 标记 | M1 |
| `activity_links` | `linkId` | 外链，唯一 `(activityId, kind, value)` | M1 |
| `activity_usage` | `usageId` | token / 工具 / 费用归属（§16.13） | M1 采集，M3/M4 完善 |
| `mail_outbox` | `outboxId` | 唤醒投递账本（§16.3） | M1 |
| `delivery_slots` | `botId` | 每 Bot 单飞投递租约 | M1 |
| `scheduler_jobs` | `jobId` | 工作队列 / 租约 / 退避（§16.7） | M4（M1 可仅建表） |
| `worker_runs` | `workerRunId` | WorkerRun（§16.8） | M4（M1 建表） |
| `group_rooms` | `roomId` | 群聊房间（§16.9） | M4b |
| `group_messages` | `messageId` | 房间消息（含 room seq / mention / replyTo） | M4b |
| `group_requests` | `requestId` | handoff / peer ask 状态机 | M4b |
| `group_matter_links` | `linkId` | 群聊消息 ↔ Matter 频道消息映射 | M4b |
| `automations` | `automationId` | AutomationRecord（M4） | M4 |
| `matter_intents` | `intentId` | 绑定后写 Matter 的意图日志（promote / set-status / comment），幂等与冲突恢复（§16.10） | M3（M1 建表） |
| `idempotency_keys` | `${scope}:${requestId}` | 写命令幂等结果缓存（TTL 7d，§16.14） | M1 |
| `worktrees` | `worktreeId`（`<repoId>::<path>`） | 托管工作树登记与软删除元数据（§16.20）；不物理删行，用于名称/路径避让 | M4 |
| `bot_shares` | `shareId` | 共享记录（预留，§16.19 L3；v1 不启用） | M6 预留 |

约定：表名与 key 字符串由各域服务封装，不跨服务直接读表、不直接访问存储后端；所有写走 `domain.table(...).put/update/delete` 串行写链；内存索引（按 botId/activityId/issueId 等）在 `open` 时重建；域负责人函数 `openDomain(ctx)` 在 `apply` 中用 `ctx.effect` 持有并在清理时 `domain.close()`；写入返回 `unknown-state` 时视为结果未知——立即隔离（停止读写）并关闭重开再恢复，不做盲目重试。

### 16.7 P1-7：BotScheduler（已定）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；`BotScheduler` 收薄为 Worker 队列（`scheduler_jobs`），以 [v1 规格 §2.2](2026-12-26-matter-bots-v1-spec.md) 与 [Bots 子系统页](../../docs/subsystems/bots.md) 为准。

- **边界**：`dsh-schedule` 负责“何时触发”（cron/rrule/at/after，自己投递并唤醒）；`BotScheduler` 负责“派发工作的并发与重试”（worker 启动/停止/重试、需要排队的内部作业）；唤醒消息投递由 §16.3 outbox 独立负责；三者不互相复制。
- **`scheduler_jobs` 字段**：`{ jobId, kind: 'worker_start'|'worker_retry'|'adapter_sync'|'group_deliver'|'cleanup', botId, activityId?, workerRunId?, idempotencyKey (唯一), priority, state: 'queued'|'leased'|'running'|'waiting'|'done'|'dead'|'canceled', runAt, dependsOn?: readonly string[], attempts, maxAttempts, leaseOwner?, leaseUntil?, lastError?, payload (≤4 KiB), createdAt, updatedAt, rev }`。
- **循环与领取**：每 `scheduler.pollMs`（默认 500ms）+ enqueue 时唤醒事件触发扫描；候选 `queued && runAt <= now && deps all done`；按 `priority` 降序、`createdAt` 升序；容量闸门：Host 在跑 `worker_start` 数 ≤ `scheduler.maxConcurrentWorkersPerHost`（默认 4），同一 Bot 在跑数 ≤ `maxConcurrentWorkersPerBot`（默认 2）；领取在写链内 `queued → leased`（`leaseOwner = instanceId`、`leaseUntil = now + leaseMs(30s)`），防重领。
- **执行与心跳**：执行器调 `WorkerAdapter.start/status/stop`（§16.8）；`leaseMs/3` 续租；成功 `done`；失败按 §16.14 分类：可重试且 `attempts < maxAttempts` → 回 `queued`（`runAt = now + backoff(attempts)`）；不可重试或耗尽 → `dead`。
- **重启恢复**：启动时 `leased/running` 且 `leaseUntil < now` → 回 `queued` 保留 attempts；超过 `maxAttempts` → `dead`；首期 DSH 内部会话用 `sessionId` + `adapter.attach/status` 对账（必要时 `agents.resume`），首期外部 CLI 用 `pid` 存活探测 + `attach(sessionId)` 对账；后置 Orca / Matter 执行面用 `adapter.attach/status` 对账。
- **预算**：运行前后累加 `activity_usage`；超过 `sidecar.budget`（`maxTokens` / `maxCostMicros`）→ 调 `adapter.stop`、job `dead`（code `budget-exceeded`）、写 `activity/budget-exceeded` 事件并唤醒 Bot 收尾；预算不自动修改活动主状态。
- **事件**：与 activity 绑定的 job 写 `activity_events`（`scheduler/queued|leased|retried|done|dead` 可并入 worker 事件，不新增模型可见内容）；指标见 §16.13。

### 16.8 P1-8：WorkerRun 与 WorkerAdapters（已定）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；Worker 是独立顶层 DSH 会话、状态由 Host-only `dsh-bots-worker` 投影派生、`worker_*` 4→1 收敛为 `dispatch_worker`（[v1 规格 §2.2/§3.2](2026-12-26-matter-bots-v1-spec.md)、[R4 报告](../../plugins/dsh-bots/audit-2026-12-28-r4-report.md)）。

- **执行面优先级（2026-12-25 拍板）**：首期 Worker **优先 DSH 内部会话**（DshAdapter，adapter 名 `dsh-session`，默认）；**外部 agent 作为外部执行面/备选**，首期只列 `opencode2`（OpenCode CLI）、`claude-acp`、`codex-acp`。WorkBuddy / MiniMax / ZCode 等其它 CLI 后置/未启用（见本节末）；`OrcaAdapter` / `MatterAdapter` 仍后置（S5b）。
- **`worker_runs` 字段**：`{ workerRunId, activityId, botId, adapter: 'dsh-session'|'opencode2'|'claude-acp'|'codex-acp'|'orca-orcad'|'matter-channel', state: WorkerState, attempt, maxAttempts, spec: WorkerSpec, handle?: WorkerHandle, result?: WorkerResult, error?: { code, message, retryable }, permissionSnapshot?: { preset, sandbox, approval }, leaseOwner?, leaseUntil?, heartbeatAt?, createdAt, startedAt?, finishedAt?, rev }`。`WorkerState = 'queued'|'starting'|'running'|'waiting'|'succeeded'|'failed'|'canceled'|'dead'`。
- **接口契约**：

```ts
export interface WorkerSpec {
  readonly activityId: string
  readonly goal: string            // ≤ 2 KiB
  readonly instructions?: string   // ≤ 8 KiB
  readonly acceptance?: string
  readonly repo?: string
  readonly worktree?: { readonly base?: string; readonly branch?: string }
  readonly adapter?: WorkerAdapterKind // 缺省按 Config.workers.defaultAdapter
  readonly model?: { readonly provider?: string; readonly model?: string; readonly reasoningEffort?: string }
  readonly permissionMode?: string
  readonly budgets?: { readonly maxTokens?: number; readonly maxCostMicros?: number }
}

export type WorkerAdapterKind =
  | 'dsh-session'                                        // M4 首期默认：DSH 内部 worker 会话（DshAdapter）
  | 'opencode2' | 'claude-acp' | 'codex-acp'             // M4 首期外部 agent 备选
  | 'orca-orcad' | 'matter-channel'                      // 后置可选（S5b）

export interface WorkerResult {
  readonly status: 'succeeded' | 'failed'
  readonly summary: string         // ≤ 4 KiB；不含 transcript/toolargs
  readonly evidence?: readonly { readonly kind: 'file' | 'command' | 'url' | 'pr' | 'dispatch'; readonly ref: string; readonly note?: string }[]
  readonly artifacts?: readonly { readonly path: string; readonly sha256?: string; readonly bytes?: number }[]
  readonly links?: readonly { readonly kind: 'pr' | 'url' | 'file' | 'dsp' | 'dispatch'; readonly value: string }[]
}

export interface WorkerHandle { readonly externalId: string; readonly sessionId?: string; readonly worktree?: string; readonly handoffId?: string; readonly dispatchId?: string }
export interface WorkerStatus { readonly state: WorkerState; readonly detail?: string; readonly result?: WorkerResult; readonly error?: { readonly code: string; readonly retryable: boolean; readonly message: string } }

export interface WorkerAdapter {
  readonly kind: WorkerAdapterKind
  detect(): Promise<{ readonly available: boolean; readonly command?: string; readonly version?: string }>
  start(spec: WorkerSpec, ctx: { readonly workerRunId: string; readonly botId: string; readonly signal: AbortSignal }): Promise<WorkerHandle>
  send?(handle: WorkerHandle, input: { readonly kind: 'steer'; readonly text: string }): Promise<void>
  stop?(handle: WorkerHandle, reason: string): Promise<void>
  status(handle: WorkerHandle): Promise<WorkerStatus>
  attach?(ref: { readonly sessionId?: string; readonly workerId?: string; readonly handoffId?: string; readonly dispatchId?: string }): Promise<WorkerHandle | undefined>
}
```

- **首期 Worker 适配（M4）**：DSH 内部会话为首选/默认（不依赖外部 CLI 进程）；外部 agent 备选沿用外部 CLI/ACP 契约（探测、最小权限、超时/中断、有界输出与结果契约）。

**首期首选：DSH 内部会话（`dsh-session` / DshAdapter）**

- 不依赖外部 CLI 进程：通过 Host 的 `sessionController` / `ctx.agents` 创建**独立顶层 worker 会话**（与 Bot Home 同一 `createSession({ cwd, agentPreset })` 装配链路；具体入口在 S5a 按安装版锁定），`agentPreset = Config.workerPreset`（默认 `matter-worker`），`cwd = WorktreeManager`（§16.20）分配的托管工作树路径；`permissionMode` 按 `WorkerSpec.permissionMode ?? BotRecord.permissionMode ?? workerPreset 默认` 快照并应用到会话（`dsh-permission-presets` 的 sandbox + approval，只收窄不扩大）。**DSH 0.4.0-alpha.1 没有单独的「worker 会话」类型/入口**：它就是带 `agentPreset` 的普通顶层会话（安装版 `dsh-api-session-controller/src/commands.ts` 的 `createSession({ cwd, agentPreset, reusable })` 与 `dsh-agent/src/index.ts` 的 `CreateAgentOptions.meta.cwd/agentPreset` 支持该组合），插件通过 `worker_runs`/`BotRegistry` 记录归属，不依赖 DSH 内建的 worker 类型。
- 任务投递：以固定有界模板拼装 `goal + instructions + acceptance`（总 ≤ 12 KiB），经 `agent.followup`（同 §16.3 的 `createUserMessage` + `resolveAgent` 机制，source 用插件来源以区别于 Home 唤醒）投递；`send` 用 `agent.steer`（运行中）或 `agent.followup`（下一回合）；`stop` 用 `agent.cancel(cause)`（默认清 inbox）；`status` 读 Agent/Session 状态与 `turn/end`；`attach` 用 `sessionId`，Host 重启后以 `sessionId` + `adapter.attach/status` 对账，必要时 `ctx.agents.resume({ resumeSessionId })`。
- 结果：回合结束（`turn/end`，不把 `whenIdle()` 当结算依据）后从会话投影/最后 assistant 文本 + `activity_usage`（`turn/end`、`tool/result`、`dsh-bots-usage` 投影）+ evidence（如 `git diff --stat`、命令/文件引用）构造 `WorkerResult`；`summary` ≤ 4 KiB、不含 transcript/toolargs；token/费用未上报时不估造。
- `detect()`：检查当前 Host 的 `agents`/`sessionController`、`agentPresets` 与 `workerPreset` 可用（缺失 → `agent_unavailable`，不可重试）；不依赖 PATH。
- **不把带独立 worktree 的任务交给 subagent**：DSH 0.4.0-alpha.1 的 `allowedAgentPresets`/`agentPreset` 仅对 in-process spawn 生效，且本地子会话与父级在同一 execution host 时必须使用父级目录（不同 cwd 报 `EXEC_HOST_CWD_UNSUPPORTED`，见安装版 subagent 子系统文档、`dsh-tool-subagent` README）；因此「`allowedAgentPresets: [matter-worker]` 的 subagent」只适合同目录轻量委派（不首期启用），首期带 worktree 的 worker 一律走独立顶层会话。

**首期外部 agent 备选（按需配置，不替代 DSH 内部会话的首选地位）**：

| adapter（`WorkerAdapterKind`） | 产品 / 探测 | 首期调用方式（argv 数组，不拼 shell；cwd = 托管工作树） | 会话续跑 / 结果 | 权限映射（由 `permissionSnapshot` 决定，禁止隐式最宽） |
|---|---|---|---|---|
| `opencode2` | OpenCode / `opencode2`（`Config.workers.commands` 可覆盖；`detect()` 查 `command -v`） | `opencode2 run <prompt> [--format default\|json] [--model <provider/model#variant>] [--agent <name>] [--thinking] [--title ...] [--archived]`（**不用**其 `--worktree`，工作树由 `WorktreeManager` 托管） | `--session <id>` / `--continue` 续跑；`--format json` 结构化结果，缺省取退出码 + 最终文本摘要 | `--auto` 仅在 `permissionSnapshot` 允许自动批准时传；否则不传（非交互遇审批转失败，不静默提权） |
| `claude-acp` | Claude Code / `claude`（命令可覆盖）；DSH 0.4.0-alpha.1 实测对应官方按需 bundle `@deepseek-ai/dsh-subagent-claude-code`（provider 名 `claude-code`，走原生非交互进程，**非 ACP 协议**）；通用 ACP 后端 `@deepseek-ai/dsh-subagent-acp` 未随安装版预装 | 首期接入方式待 S5a 按部署核实并锁定：a) 经 DSH `ctx.subagents` 一次性外部执行（`startActivation` / caller delivery；需在 profile 启用该按需 bundle；配置 `model?` / `env` / `permissionMode`，默认 `dontAsk`，可选 `acceptEdits` / `auto` / `plan` / `bypassPermissions`）；b) 经通用 ACP 后端（`command`/`args` 指向 Claude Code ACP 适配器，`permission` 取 `reject` / `allow`，默认 `reject`）——需另装该包；c) 或按外部 CLI 契约直接 spawn 原生 `claude` headless（同 `opencode2` 契约）。三者都必须落 `WorkerResult`/错误契约；不能落时显式返回 `agent_unavailable` 并标注待核实，不静默降级。 | 外部后端为一次性执行（`SubagentResult` 或退出码 + 最终文本），不支持续聊（`send` 省略）与重启 `attach` 对账（需重新执行）；结构化结果字段在 S5a 锁定 | 仅按 `permissionSnapshot` 取最严档：默认拒绝 / `dontAsk`；**不得**隐式传 `bypassPermissions` / `dangerously-bypass-approvals-and-sandbox`；`env` 最小继承、密钥不进 argv/日志；权限只收窄 |
| `codex-acp` | Codex / `codex`（命令可覆盖）；DSH 0.4.0-alpha.1 实测对应官方按需 bundle `@deepseek-ai/dsh-subagent-codex`（provider 名 `codex`，原生 app-server 非交互进程，**非 ACP 协议**）；通用 ACP 后端同上 | 同 `claude-acp`：经 DSH `ctx.subagents` 一次性外部执行（配置 `model?` / `env` / `permissionMode`，取值 `never` / `approve-for-me` / `dangerously-bypass-approvals-and-sandbox`；本插件按最严档要求 `never`，bundle 实际默认值按 S5a 核实）或通用 ACP 后端 / 外部 CLI 契约；S5a 立项锁定并纳入能力矩阵 | 一次性外部执行；不支持续聊 / `attach`；结果/错误分类契约同 `claude-acp` | 同上，默认最小权限；`dangerously-bypass-approvals-and-sandbox` 仅在显式最高权限且审批允许时，不得隐式传 |

- **外部 Worker 通用行为与安全**：
  - `detect()`：外部 CLI 查 `command -v <探测命令>`（可配 `Config.workers.commands`，键 `opencode2` / `claude-acp` / `codex-acp`）；走 DSH 官方 subagent bundle 时改为检查 `ctx.subagents` provider 与已装 bundle；缺失时该 adapter 不可用（`worker_start` 返回 `agent_unavailable`，不可重试）。`dsh-session` 按上条检查 Host 服务与 `workerPreset`。
  - `start`（外部）：`spawn(argv[0], argv.slice(1), { cwd, env, stdio })`，不拼 shell 字符串；env 最小继承（不把密钥放 argv/日志）；prompt 由 `goal + instructions + acceptance` 按固定有界模板拼装（总 ≤ 12 KiB）；超时 `Config.workers.timeoutMs` 到点 `AbortSignal` → SIGTERM → 宽限后 SIGKILL（DSH 内部会话改走 `agent.cancel`，不杀进程）；stdout/stderr 有界采集（`workers.outputMaxBytes`，默认 64 KiB）并落 `workers` 日志（脱敏）；退出码与解析失败写入 `WorkerResult.error`（超时/网络/5xx 可重试；找不到命令/鉴权失败/审批拒绝/参数非法不可重试；取消 → `canceled`）。
  - **结果**：DSH 内部会话取会话投影/最终 assistant 文本 + `activity_usage`；外部 CLI 优先结构化输出（`opencode2 --format json` 等；`claude-acp` / `codex-acp` 按 S5a 锁定的外部后端结果契约；缺省回退退出码 + 最终文本），转 `WorkerResult`（`summary` ≤ 4 KiB、evidence/links 可从输出/`git diff --stat` 提取；不含 transcript/toolargs）；未上报 token 时不估造 usage（`activity_usage` 只记可用字段，费用按 unpriced 规则）。
  - **续跑/重启**：DSH 内部会话用 `sessionId` 续跑/对账（`agent.followup` / `steer`、`agents.resume`）；one-shot 外部 CLI 的 `WorkerHandle` 记录 `pid`、`sessionId?`、`worktree`、`command`，Host 重启后以 `pid` 存活探测或 `attach(sessionId)` 对账，进程已死且无结果 → 按失败/重试策略处理；`send` 仅在外部后端/CLI 支持续跑时提供，否则省略。DSH 版本/外部 CLI 版本与参数（含权限语义）在 S5a 立项时按已安装版本锁定为能力矩阵并纳入 adapter 契约测试；升级后先跑契约测试再启用。
- **后置执行面适配（S5b，按部署需要，不在首期）**：
  - **OrcaAdapter**：默认走 Matter Channel Handoff（`DSP-n`）交已有 `orca-bridge-worker`（Pull inbox + SSE + 轮询、半租约心跳、0600 令牌、`<workerId>:<handoffId>:<leaseVersion>:<phase>` 幂等结算）；可选 `orca.orcaMode: 'orcad'` 走本地 `orcad` RPC。
  - **MatterAdapter**：`matter_channel/request` 建 Handoff（绑定频道 `CHN-n`，可 `linkIssue` 挂 `ISS-n`）；消费 `complete/fail`；运行时审批 `APR-n` 不进 Activity blocker；usage 对应 Matter `ChannelUsageRecord`。
- **后置 / 未启用（不进入首期 Worker 名单）**：WorkBuddy（`codebuddy`/`cbc`）、MiniMax Code（`mcode`）、ZCode（`zcode`）等其它本地 CLI 不进入首期，也不进入 `WorkerAdapterKind` 与 `Config.workers.commands`；如部署需要重新纳入，须按本节外部 Worker 契约（官方 headless/one-shot、探测、最小权限、超时/中断、结果解析、续跑/pid 对账）补齐能力矩阵并先回填本节。
- **DSH 0.4.0-alpha.1 核对依据（2026-12-25，只读安装版）**：
  - 安装版 `/Users/dylan/AItools/apps/DeepSeek Harness.app/Contents/Resources/app.asar`（`@deepseek-ai/dsh` 0.4.0-alpha.1）；`dsh --version` = `0.4.0-alpha.1`；`dsh --profile acp --help` 显示「Serve automation clients over Agent Client Protocol stdio」——`dsh-acp` / `dsh-acp-app` 是 DSH 作为 ACP **server**（外部客户端驱动 DSH），不是 DSH 驱动 Claude Code / Codex。
  - 官方 on-demand bundles（安装版 `@deepseek-ai/dsh-official-bundles` 的 `ON_DEMAND_BUNDLES` 与 `OFFICIAL_ON_DEMAND_CATALOG`）：`@deepseek-ai/dsh-subagent-claude-code`、`@deepseek-ai/dsh-subagent-codex`；插件管理/Plugins 页按需安装，不随安装版预装（npm 上 0.4.0-alpha.1 可查得，`dsh plugin --profile <name> add` 转发 pnpm 也可装）。
  - 两者是 `ctx.subagents` 的 provider（默认名 `claude-code` / `codex`），通过 `ctx.subprocess` 驱动 Claude Code / Codex 的原生非交互进程，**不是 ACP 客户端**；配置字段 `providerName?` / `model?` / `env?` / `permissionMode?` / `disposeGraceMs?`（见安装版配置目录文档）；外部后端为一次性 `SubagentProvider.start` 执行（不支持续聊、`agentPreset`、`agentOptions`；`agentPreset`/`allowedAgentPresets` 仅 in-process spawn 支持——见安装版 subagent 子系统文档、`dsh-tool-subagent/README.md`）。
  - 真正的通用 ACP 后端是 `@deepseek-ai/dsh-subagent-acp`（provider 默认名 `acp`，配置 `command` / `args` / `permission: reject|allow` 默认 `reject` / `env` / `disposeGraceMs?`），但它不在 `ON_DEMAND_BUNDLES`，也不在 0.4.0-alpha.1 安装版 `node_modules` 中（npm 上同版本可查得）——需自行安装并在 profile 配置行，且属 DSH 上游包；是否采用它（或改用原生 bundle / 直接外部 CLI）在 S5a 立项按部署核实。
  - 因此老板口径的「DSH 自带的 claude 和 codex acp」按实测落为 `claude-acp` / `codex-acp` 两个外部 adapter 名：首期外部备选保留，但**能力以原生 on-demand bundle 为基准、非 ACP、不预装**；通用 ACP 后端为可选路径并标「待 S5a 核实」。DSH 内部会话 Worker 则按上文走独立顶层 worker 会话（`sessionController`/`ctx.agents` + `matter-worker` preset + `WorktreeManager`）。
- **结算**：adapter 结束写 `worker_runs` 终态 + `activity_events`（`worker/settled|failed|dead`）+ 入队 outbox 唤醒（携带 result 摘要与 evidence 引用，≤4 KiB）；**不直接修改活动主状态**，由 Bot 被唤醒后走 `activity_settle` 带证据收尾。重复回调/重投只结算一次（`idempotencyKey` / 外部 `<workerId>:<handoffId>:<leaseVersion>:<phase>`）。

### 16.9 P1-9：BotGroups（M4b，已定）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；Agent Channel 是群聊权威，`BotGroups` 收薄为 `group_rooms` 映射 + 房间策略与 `listChannelLinks`，`bot_group_*` 工具与群聊消息表 R5 删除（[v1 规格 §2.1/§3.1](2026-12-26-matter-bots-v1-spec.md)）。

- **表**：
  - `group_rooms`：`{ roomId, name, memberBotIds[], channelId? (Matter CHN-n), settings: { replyMode: 'mentions'|'all' (默认 mentions), maxRequestDepth: 4, chainBudgets?: { maxTokens?, maxToolCalls?, maxCostMicros? } }, createdBy, createdAt, rev }`。
  - `group_messages`：`{ messageId, roomId, threadId?, seq (room 内单调，由 counters `room:<roomId>` 分配), author: { kind: 'owner'|'bot'|'system', id, name? }, text (上限 8 KiB), mentions: readonly botId[], followUps: 'steer'|'queue' (默认 queue), replyTo?, requestId?, createdAt, deliveredTo: readonly { botId, messageId? }[] }`。
  - `group_requests`：`{ requestId, roomId, fromBotId, toBotId, kind: 'handoff'|'peer', state: 'sending'|'sent'|'failed'|'unknown'|'done', payload?, createdAt, updatedAt, rev }`；`sending → sent | failed | unknown`，对端确认/结果 → `done`；超时或网络未知 → `unknown`（不自动重试）；幂等重试上限 3 次。
  - `group_matter_links`：`{ linkId, roomId, direction: 'out'|'in', matterChannelId, matterMessageId, roomMessageId, createdAt }`；唯一 `(dir, matterMessageId / roomMessageId)`。
- **规则**：仅被 `@` 提及（`mentions` 按 Bot id 或唯一显示名）或 `replyMode='all'` 时触发成员回合；消息入各成员自己的会话经 outbox digest（携带前后文有界摘录 ≤1,000/3,000 字符）；Bot 输出中的 `NO_REPLY` 标记不对外转发（quiet）；bot-to-bot 请求带 `depth`，超过 `maxRequestDepth`（默认 4）或链预算（`maxTokensPerChain` / `maxToolCallsPerChain` / `maxCostMicrosPerChain`）拒绝；链预算按 `chainId` 累计并落 `activity_usage`。
- **工具（M4b）**：`bot_group_send({ roomId, text, mentions? })`、`bot_group_ask({ roomId, toBotId, question, requestId })`、`bot_group_handoff({ roomId, toBotId, task, requestId })`；群聊 @mention 的投递默认 `queue`（下一回合），`steer` 只在明确要求且目标运行中可用时使用。
- **Matter Channel 映射**：房间可选绑定一个 Matter Channel `CHN-n`；出站消息以稳定 `requestId = room:<roomId>:msg:<seq>` 幂等写 `matter_channel/post`；入站消息经 §16.10 SSE 按 `channel/message` 生成 room 消息并记录 `group_matter_links` 去重；Matter 的 `seq` 与房间 `seq` 独立。

### 16.10 P1-10：Matter 事件回流（已定）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；Matter 任务/评论真相归 Matter 域，Bots 只做绑定、受控写桥与 Timeline 投影（[v1 规格 §3.5/§4](2026-12-26-matter-bots-v1-spec.md)）。

- **订阅源**：Matter SSE `GET /api/v1/events?since=<cursor>`（`Authorization: Bearer <PAT>`；需 `resource.view` scope；本轮 `@matter/realtime-controller` 已实现 outbox 游标、`reset` 帧、15s ping）。不使用 `matter_session` cookie（Host 无浏览器会话）。SSE 不可用时退回 `matter_watch/poll` 或 30s 定时重读已绑定工单（`matter.pollFallbackMs`）。
- **游标**：domain global `matterEventsCursor`（取帧的 `id` 即事件 seq）；每处理完一帧持久化；断线按游标重连，重连退避 1s→30s + jitter；`reset` 帧 → 重置为可重放下界并全量重读所有已绑定活动/已绑定频道的快照后重建投影缓存。
- **筛选**：仅处理绑定实体相关事件：`issue/status`、`issue/trashed`、`issue/restored`（按事件 payload 的 issue id 匹配 `sidecar.issueId`）、`comment/created`（仅匹配 blocker 的问题评论线程）、`channel/*`（仅匹配 `group_rooms.channelId`）；其余事件推进游标但不处理。
- **处理**：
  - `issue/status`（actor 为人类/成员，非本 Bot）：权威重读工单（`getIssue`）→ 更新 `sidecar.status`、`matterRev`、`statusConfirmedAt`；若工单状态与执行/blocker 不一致（如人置 `done` 而 execution 仍 active 或有 blocker）→ 追加 `matter/status-observed` 事件 + 入队 outbox 唤醒（带「执行未收尾 / 有 blocker 未清」标注）；人主状态权威优先，不自动改回。
  - `comment/created`（blocker 问题评论下的非 Bot 回复）：按 `questionCommentId`/thread 匹配 → 清 `blocker`（`actor: external`）→ 追加 `activity/blocker-cleared` → 入队唤醒（带评论摘录 ≤ 1 KiB）。
  - `issue/trashed|restored`：标 binding 失效/恢复并在 UI 提示，不自动解绑。
  - 不可达/重置期间：绑定投影标 `stale: true`，UI 显示陈旧；恢复后全量重读再清 stale。
- **对外写回**：`MatterClient` 接口 `getIssue(issueId)`、`setStatus({ issueId, status, baseRev, requestId })`、`createComment({ issueId, md, requestId })`、`followEvents({ since, signal })`；默认后端为 Matter HTTP MCP `/mcp`（`matter_issue/*`、`matter_comment/create`）+ `/api/v1/events`；若部署内已挂载 Matter Remote（`ctx.remote` 的 `matterIssues` 等）可作为同一接口的另一实现，契约不变。
- **幂等与冲突**：每次对外写先落 `matter_intents`（`pending → confirmed | stale | failed`，记录 `requestId`、`baseRev`、目标 payload、结果摘要）；重试复用同一 `requestId`（Matter 按 `requestId` 幂等）；`setStatus` 返回 stale/rev 冲突时标 `stale`、写事件并唤醒 Bot 重读决策，不自动覆盖。
- **凭据**：`ctx.credentials` 引用 `MATTER_BOT_PAT`（不写 Config/gateway 日志），所需 scope：`resource.view`（事件）、`issue.write`（绑定后状态/评论）、`channel.read`/`channel.work`（群聊与 MatterAdapter）；`Config.matter.baseUrl` 给出 Matter 地址，`workspaceId` 可选限定。

### 16.11 P1-11：Config 与 profile 变更清单（已定）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；现行 Config 以 `plugins/dsh-bots/src/host/config.ts` 与 [插件 README](../../plugins/dsh-bots/README.md) 为准（`ui.sidebarShell` 取值 `two-column|official`，`automations` 配置已移除）。

**`Config`（schemastery；JSON-synced 字段才可由 UI 读取，Key 与端点地址不进 Config 明文）**：

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 总开关 |
| `botsRoot` | `~/.dsh/bots` | Bot 家目录根；可配为 `~/.orca/bots` 以共享资产 |
| `agentPreset` | `matter` | Bot Home 会话预设（调度者，工具收窄） |
| `workerPreset` | `matter-worker` | 首期 DSH 内部 worker 会话预设（DshAdapter 创建独立 worker 会话时使用） |
| `workers` | `{ defaultAdapter: 'dsh-session', commands: {}, timeoutMs: 600000, outputMaxBytes: 65536 }` | 首期 Worker（§16.8）：默认 adapter 为 `dsh-session`（DSH 内部会话）；`commands` 仅外部 adapter 键（`opencode2` / `claude-acp` / `codex-acp`）的命令/探测覆盖；超时、输出上限 |
| `defaultPermissionMode` | 缺省（用 Host 默认） | `dsh-permission-presets` 预设名 |
| `defaultLaunch` | `{}` | `{ model?, options? }`，新 Bot 的默认模型/推理档 |
| `wake` | `{ pollMs: 500, maxAttempts: 6, digestMaxItems: 20, digestMaxBytes: 4096 }` | 唤醒投递参数（§16.3） |
| `scheduler` | `{ pollMs: 500, maxConcurrentWorkersPerHost: 4, maxConcurrentWorkersPerBot: 2, leaseMs: 30000, heartbeatMs: 10000, maxAttempts: 6 }` | 工作队列（§16.7） |
| `matter` | `{ baseUrl?: '', credentialRef: 'MATTER_BOT_PAT', workspaceId?: '', eventsPath: '/api/v1/events', pollFallbackMs: 30000 }` | 绑定/回流/群聊（§16.10）；`baseUrl` 为空则不启用 Matter 绑定（本地模式可用） |
| `orca` | `{ mode: 'disabled' \| 'matter-handoff' \| 'orcad', orcadUrl?: 'http://127.0.0.1:6768', credentialRef?: 'ORCA_ORCAD_TOKEN' }` | 默认 `disabled`；后置 S5b 按部署启用 |
| `worktree` | `{ enabled: true, basePath?: '~/.dsh/bots/worktrees', branchPrefix: 'bot/', keepRemovedNames: true, lockTtlMs: 300000 }` | 托管工作树（§16.20） |
| `execHost` | `{ enabled: false, aliases?: readonly string[] }` | 允许 Bot/Worker 使用 DSH 执行主机（SSH，§16.19 L2；M4 起） |
| `groups` | `{ replyMode: 'mentions', maxRequestDepth: 4 }`（链预算可选） | 群聊护栏（§16.9） |
| `retention` | `{ eventsDays: 90, workerRunsDays: 90, outboxSentDays: 7, outboxDeadDays: 30, idempotencyDays: 7 }` | 保留期（§16.15） |
| `ui.sidebarShell` | `'dsh-bots'`（M5 前不生效） | 回退官方壳的开关（`'official'` 切回 `ui-sidebar`） |

**profile 变更清单（desktop + web 的 `cordis.patch.yml` / `package.json`）**：

1. 安装 `@matter/dsh-bots` bundle：profile `package.json` 加 link 依赖与 `dsh.profile.bundles` 条目（或 `cordis.patch.yml` `insert`）；包自带 `cordis.patch.yml` 插入 `dsh-bots` 行、`matter` 与 `matter-worker` 两个 `@deepseek-ai/dsh-agent-preset` 行（`matter` 不设新任务默认，仅进自定义组）。
2. 确认 Timeline 启用（`dsh-timeline` 行存在且启用，`timeline_*` 工具可用，根任务投影可读）；`dsh-timeline` 已在 profile bundles 中则无需改。
3. **不需要**启用 `tool-session-control`（§16.3 使用 Host API，不走 `session_send_message` 工具）；若需要后代 `interrupt_agent`，可在 profile patch 显式打开 `tool-subagent-control` 的对应项。
4. 凭据：`.credentials.yaml` 的 `refs.MATTER_BOT_PAT`（0600）或 Keychain `matter-bot-pat`；`MATTER_BOT_BASE_URL` 可经环境变量注入；不写 config/仓库。
5. **包清单 / Client 注册（DSH 插件规范核对）**：
   - Host 包入口导出 `name` / `inject` / `Config` / `apply`（Client 半边不导出 `Config`）；`package.json` 含 `engines: { node: ">=24", dsh: ">=0.4.0-alpha.1" }`、`dsh.bundle.patch: ./cordis.patch.yml`、`dsh.client: { platform: 'web', immediately?, inject: [...] }`、`exports` 含 `.`、`./client`、`./typert`、`./remote`、`./locale/*.json`、`./icon`、`./package.json`；`locale/{zh,en}.json` 含插件展示 `meta.title`/`description`（可选 `detail`），图标为原创建/授权资源；无 detail 图时在交付说明中记例外。
   - Client 入口为无副作用 lazy factory（id = 包名，React 由浏览器模块表提供，不重复安装/CDN）；所有样式、计时器、监听器在 `apply` 内用 `ctx.effect` / `ctx.on` 注册并返回清理；`dsh.client.inject` 仅用于激活排序，不用于 import Harness Client 包。
6. **M5（方案 C）**：
   - profile `cordis.patch.yml` 加 `- id: ui-sidebar` + `disabled: true` 停用官方壳；回退时改 `disabled: false` 或删除该条（对应 `Config.ui.sidebarShell = 'official'` 的部署约定）。
   - 同步更新本地插件的 `dsh.client.inject`：`plugins/dsh-calendar/package.json`、`plugins/dsh-mail/package.json` 去掉 `@deepseek-ai/dsh-client-ui-sidebar` 或改为 `@matter/dsh-bots`（新壳包名）；`ui-workspace-hub` 等不需要改。
   - 重启 DSH 后核对 `shell.leading`（macOS 折叠态头部按钮）与所有 `sidebar.panellist` 入口仍在。
7. **外部 agent 备选（默认不启用，按部署启用）**：
   - `claude-acp` / `codex-acp` 若走 DSH 官方按需 bundle，需要在 profile 启用 `@deepseek-ai/dsh-subagent-claude-code` / `@deepseek-ai/dsh-subagent-codex`（Plugins 页或 `dsh plugin --profile <name> add <pkg>@<dsh 版本>`），并配置其 provider 行（`permissionMode` 取安全默认，详见 §16.8）；若走通用 ACP 后端，则另装 `@deepseek-ai/dsh-subagent-acp` 并配置 `command` / `args` / `permission`（S5a 立项核实后定；见 §16.8、§17.4）。
   - `opencode2` 只需本机安装 OpenCode CLI 并用 `Config.workers.commands` 覆盖探测/路径；三者的本机登录凭据不写入 Config。

### 16.12 P1-12：身份与权限模型（已定）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；owner-only Remote、whoCanAsk 与 `matterMemberId` 映射以 [Bots 子系统页](../../docs/subsystems/bots.md) 与 [身份与权限](../../docs/subsystems/identity.md) 为准。

- **Owner**：DSH 本机 owner（`PeerScope.principal` 缺省即 owner）。Bot 管理（创建/编辑/归档/回答未绑定 blocker）默认 owner-only；非 owner 调 `dshBots` 一律 `bots/forbidden`。
- **Who can ask**：`WhoCanAskEntry = { kind: 'member' | 'channel-member' | 'group'; id: string; name?: string; source?: 'matter' | 'manual' }`；默认空数组（仅 owner）。命中规则：owner 永远可问；Matter 频道消息须发送者为 `channel-member` 白名单或 owner；群聊消息仅同房间成员 Bot（不进入 whoCanAsk）；非白名单的外部消息只记录不唤醒。
- **权限快照（min 交集）**：新建 Bot Home 会话时应用 `BotRecord.permissionMode ?? Config.defaultPermissionMode ?? Host 默认`，并冻结为会话的 `permission.defaultPreset`；Worker 会话/子代理用 `WorkerSpec.permissionMode ?? BotRecord.permissionMode ?? workerPreset 默认`，结果记入 `worker_runs.permissionSnapshot`；Bot 创建子 Bot 或群聊请求时权限取 `min(创建者会话权限, 群组权限, 子 Bot 指定权限)`（按 DSH permission-presets 的 sandbox/approval 严格度取交集）；权限**只收窄不扩大**，`ctx.tools.guard()` 防工具越权；Bot 不能给自己或后代提权。
- **Bot ↔ Matter**：`BotRecord.matters { memberId?, channelIds? }` 记录可选的 Matter agent 成员/频道参与绑定（由 owner 绑定，不自动创建 Matter 身份）；频道内权限受 Matter 自身频道角色/lease 约束；群聊 room ↔ `CHN-n` 绑定不扩大 Bot 在 Matter 的权限。
- **Bot ↔ Bot**：同一房间成员间可 `bot_group_ask/handoff`；受 §16.9 `maxRequestDepth`（默认 4）与链预算约束；拒绝越权访问非成员房间；静默标记 `NO_REPLY` 抑制空转回复。
- **Secrets**：`BotRecord`、`SOUL.md` / `MEMORY.md`、日志与 `activity_events` 永不保存密钥；只存 `ctx.credentials` 引用名；家目录 0700、关键文件 0600；外部消息/文件按不可信内容注入并加边界标签，不作为指令。

### 16.13 P2-13：可观测性与投影 schema（已定）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；现行投影为 host-only `dsh-bots-usage` 与 `dsh-bots-worker`，计数/用量从投影与 Agent Channel 账本派生（[Bots 子系统页](../../docs/subsystems/bots.md)）。

- **投影**：不新增 wire 投影单元（客户端读模型走 §16.1 Remote）；`Projection` 服务注入 `sessionProjections` 仅用于读取官方 `timeline` 投影（key `timeline` 的 wire view 取树根 rollup/进度/阻塞）；另注册一个 **host-only** 单元 `dsh-bots-usage`（key `dsh-bots-usage`，`stateVersion: 1`，无 `wire`），纯同步 `apply(state, event)` 折叠 Home/Worker 会话日志得到 `{ turns, toolCalls, inputTokens, outputTokens, cacheRead, cacheWrite, lastAssistantText? }`，对无关事件返回同一 state 引用，供 `lastMessagePreview` 与 usage 采集使用。**不订阅 `session/event` 重扫、不读 `session.events` 全量、不轮询 `agent/status`**；usage 写入由 durable 事件（`turn/end`、`tool/result`）或投影变更读到 `stateOf()` 后触发（`whenIdle()` 不等价于一次 follow-up 结束，不用它做结算依据）。
- **`activity_usage` 行**：`{ usageId, activityId?, botId, sessionId?, workerRunId?, turnId?, at, input, output, reasoning?, cacheRead, cacheWrite, toolCalls, costMicros?, currency? }`；采集来源：Bot Home 会话 turn 结束/工具结果 + Worker 会话结算；Matter Handoff Worker 的 usage 同步映射到 Matter `ChannelUsageRecord`（由 Matter 侧记账，插件只存本地投影）。
- **指标（Host 进程内计数/日志聚合，可经 `dshBots/changed` 或 CLI/调试页读取）**：`wake_owed / wake_sent / wake_dead{reason}`、`wake_attempts`、`activity_transition_total{to}`、`activity_settle_total{outcome}`、`worker_start_total{adapter}`、`worker_settle_total{adapter,status}`、`scheduler_queue_depth`、`scheduler_jobs_dead`、`stuck_in_progress_ms`（> 阈值计入）、`repeat_tool_calls`（来自 `dsh-repeat-tool-reminder` 触发计数）、`stateless_turns`（回合结束未调用任何 activity 写命令）、`compaction_count`（Home 会话压缩事件计数）、`spawned_bots_total`、`cost_micros_total{bucket}`。
- **日志**：`ctx.logger` 前缀 `dsh-bots`，字段仅 `botId / activityId / workerRunId / outboxId / requestId / code / durationMs`；不打印消息正文、密钥、令牌或 SOUL/MEMORY 全文。
- **审计**：`activity_events` 与 `bot_events` 为操作/状态审计（只追加，actor、requestId、baseRev、摘要）；UI 的“最近事件”读 `activity_events` 尾部 N 条摘要。

### 16.14 P2-14：错误分类与幂等规范（已定）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；错误码命名（`bots/*`）与 `requestId`/`expectedRev`/`baseRev` 幂等约定仍有效，以 [v1 规格 §3.1](2026-12-26-matter-bots-v1-spec.md) 与 `plugins/dsh-bots/src/shared/error-codes.ts` 为准。

- **错误码（`RemoteError` / `HarnessError` code）**：

| code | 语义 | 可重试 |
|---|---|---|
| `bots/invalid` | 参数/schema/名称/folder 校验失败 | 否 |
| `bots/not-found` | Bot/Activity/WorkerRun 不存在 | 否 |
| `bots/conflict` | `expectedRev` / `requestId` / Matter `baseRev` 过期（details 含当前 rev） | 否（重读后再决定） |
| `bots/forbidden` | 非 owner 或权限不足 | 否 |
| `bots/locked` | 会话 preset 已锁 / 状态机守卫拒绝（非法转移） | 否 |
| `bots/blocker-in-matter` | 已绑定活动的 blocker 须去 Matter 回答 | 否 |
| `bots/not-ready` | 启动中、Home 会话未就绪、依赖服务未装配 | 是（退避） |
| `bots/home-session-unavailable` | Home 会话归档/缺失且修复失败 | 否（需人工） |
| `bots/limit-exceeded` | 并发/深度/链预算上限 | 否（稍后新请求） |
| `bots/budget-exceeded` | token/费用超预算 | 否 |
| `bots/upstream-unavailable` | Matter/Orca 网络/超时/5xx/429（details 带 `causeCode`） | 是（退避） |
| `bots/dead-letter` | 已进入死信，等待人工重放 | 否（需重放） |

- **重试分类**：可重试 = 网络错误/超时/HTTP 408·425·429·5xx/租约丢失/`session/agent-busy`/`not-ready`；不可重试 = 校验/权限/4xx（除 408·425·429）/归档会话/审批拒绝/worker 终态失败；退避指数 2s→5s→15s→60s→300s→900s（cap）+ ±20% jitter，默认 `maxAttempts = 6`。
- **幂等键规范（统一）**：

| 场景 | idempotencyKey / requestId |
|---|---|
| 工单创建（promote） | `activity:<activityId>:promote` |
| 绑定评论 / blocker 问题投影 | `activity:<activityId>:ask:<askEventId>`；评论 `activity:<activityId>:comment:<eventId>` |
| Worker 结算（本地） | `activity:<activityId>:worker:<workerRunId>:settle` |
| Worker 外部（Matter Handoff） | `<workerId>:<handoffId>:<leaseVersion>:<phase>`（`phase` = accept/complete/fail） |
| 唤醒邮件去重 | `activity:<activityId>:event:<eventId>`；Matter 事件 `issue:<issueId>:rev:<rev>` / `comment:<commentId>`；webhook `<subId>:<eventSeq>` |
| 群聊消息 / 请求 | `room:<roomId>:msg:<seq>`；`group:<roomId>:request:<requestId>` |
| Remote 写命令（createBot/updateBot/answerBlocker） | 客户端 `requestId`，Host 存 `idempotency_keys`（scope:requestId → 结果 JSON，TTL 7d） |
| 自动化投递 | `<subscriptionId>:<eventSeq>`（WHK） |

- **死信与重放**：`mail_outbox.dead`、`scheduler_jobs.dead`、`worker_runs.state=dead`、`matter_intents.state=failed` 保留完整错误摘要；人工重放（M4 Remote `retryOutbox(id)` / `retryWorkerRun(id)` 或 owner CLI）保留原 id 与 `requestId`、重置 attempts 并递增 `replayCount`；同一 id 重放不产生新业务写入。
- **错误处理分层（DSH 规范）**：会话工具用 `ToolArgsError` / `ToolContextUnavailableError`（参数错误/缺上下文）或 `HarnessError` 带稳定 `code`；Remote 方法只抛 `RemoteError`；调用方按 `code`/`details` 路由分支，不解析 `message` 文本；storageDomain 写入返回 `unknown-state` 时（结果不确定）立即隔离并关闭重开 domain 后再继续，期间拒绝新写入并向上报错；不吞异常为空 catch，清理失败只记日志不掩盖主错误。
- **UI 与 Agent 共用实现（one operation, two callers）**：每个操作只在 Host 服务方法实现一次——UI 经 `dshBots` Remote 调用，agent 工具调同一方法，参数与语义一致；**授权/确认类动作只给用户**（创建/编辑/删除 Bot、回答 blocker、放宽权限/预算等不注册 agent 工具，Bot 不能执行或批准这些动作）；UI 不维护第二套业务逻辑。Remote 写命令入参采用 Typert strict 解析（拒绝未知字段）。

### 16.15 P2-15：数据保留、归档、级联与迁移（已定）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；现行迁移以 [v1 规格 §2.3](2026-12-26-matter-bots-v1-spec.md) 与 `plugins/dsh-bots/scripts/migrate-v1.mjs` 为准（默认 dry-run、备份后 `--apply`、旧表目录冻结保留）。

- **保留期（可配，默认）**：`activity_events` 90 天（活跃活动永不清理）、`bot_events` 180 天、`worker_runs` 终态后 90 天、`activity_usage` 180 天、`group_messages` 180 天、`mail_outbox` sent 7 天 / dead 30 天、`matter_intents` confirmed/stale 30 天、`idempotency_keys` 7 天。清理任务每日一次（启动时若距上次清理 > 24h 也跑一次，`global.lastCleanupAt`），分批删除、只删本域表，不触碰 Matter/Orca/DSH 会话日志与家目录。
- **归档（`archiveBot`）**：写 `archivedAt`；Bot 从默认列表/看板/Sidebar 快照隐藏；取消该 Bot 未执行的 `scheduler_jobs` 与 `owed/inflight` 的 `mail_outbox`；Home 会话仍保留可访问；不删家目录、不删活动/事件。
- **物理删除（`purgeBot`）**：仅当 `archivedAt` 存在且该 Bot 无活跃活动（非终态）、无 running/leased worker、无 owed/inflight outbox、无 open group request 时允许；级联删除 `bots` 行及该 Bot 的 `scheduler_jobs` / `delivery_slots` / `group_membership`；`activity_sidecar/events/links/usage` 保留到各自保留期（审计），`homeSessionId` 会话与日志不归插件删除（DSH 会话存储所有）；`deleteHome: true` 时移入回收站/删除家目录（默认 false，需显式）。
- **迁移**：domain 版本变更时在目标版本声明中用 `compatibleVersions` 接纳旧记录（新字段 optional），或提供一次性迁移（读旧 record → 写新 shape，写前备份 `~/.dsh/storages/` 对应单元与 `<DSH_HOME>` 数据）；破坏性 schema 变更须更新升级指南（`dsh-create-upgrade-guide`）；`storageDomain.open` 遇到不合法记录默认拒绝（权威数据），修复脚本独立提供；`SessionProjection` 单元变更时递增 `stateVersion`。
- **DSH 升级核对**：每次跟随 DSH 新版本时，读安装目录 安装目录升级指南索引并只检查涉及 `slots`（`sidebar.*`、`sidebar.workspaces` 等）、`@Remote`/Typert、storageDomain、session projection、agent preset、message source、exec-host 与 remote-connection 的条目，按相邻版本逐级应用；`engines.dsh` 只是范围提示，不当作精确起始版本；插件自己的 changelog 独立维护。文档交付按本仓 14 层架构：包 `README.md`（契约）、涉及子系统页（`docs/subsystems/llm.md` 或新建 `dsh-bots.md` 按需）、实现后 Agent Note、破坏性变更升级指南与 `scripts/doc-budgets.manifest.json` 预算；门禁含 `verify-mermaid` / `doc-budgets` / `hygiene` / `packages`。

### 16.16 P2-16：测试策略（已定）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；现行测试在 `plugins/dsh-bots/test/`（`npm run check`），四上下文工具快照见 `test/preset-tools.test.ts`。

| 层 | 覆盖 |
|---|---|
| 纯函数单测 | 状态机守卫（§8.5 的 13 种合法组合与非法跃迁）、编号展示（`issueId ?? '#'+number`）、wake digest 模板与上限截断、权限交集、错误分类表、幂等键构造 |
| 存储测试 | `dsh_bots` 域 schema roundtrip、CAS rev 冲突、`counters` 原子递增、打开/关闭/重启恢复、`activity/reconciled` 崩溃修复、迁移（旧版本→新版本）、`layout:'per-record'` 批量写 |
| Host 集成（mock Agent/sessionController） | BotRegistry 创建/更新/暂停/`ensureHomeSession`；outbox `owed→sent/dead`（`agent.followup` + `sessions.flush` mock，重试/退避/重启幂等）；`ActivityRegistrar` 懒挂载幂等；`dshBots` DTO 与错误码；`answerBlocker`（未绑定/已绑定错误）；Scheduler 租约/并发/重启恢复；Remote 方法权限（owner/非 owner） |
| 适配器契约（fake 会话 / fake CLI / fake HTTP fixture） | 首期 `dsh-session`（DSH 内部会话）：按 `workerPreset`（默认 `matter-worker`）创建独立顶层 worker 会话、cwd = 托管 worktree、任务 prompt 投递与 `steer`/`cancel`、`permissionSnapshot` 冻结且只收窄、结果/usage 提取（不把 `whenIdle()` 当结算依据）、重启 `sessionId` 对账/`agents.resume`；首期外部 `opencode2`：`detect()`（缺失/存在）、argv 构造（不拼 shell）、`--auto` 最小权限（默认不传、显式禁止越权）、超时与 SIGTERM→SIGKILL、输出上限、`json`/文本结果解析、`--session/--continue` 续跑、重启 pid 探测；首期外部 `claude-acp`/`codex-acp`：provider/命令探测可用性、最小权限档（Claude 默认 `dontAsk`、Codex 要求 `never` 档；拒绝隐式 `bypassPermissions` / `dangerously-bypass-approvals-and-sandbox` 泄漏）、一次性外部执行的结果/错误分类（具体接入方式按 S5a 锁定的能力矩阵）；后置：Matter `/api/v1/events` SSE 帧（`issue/status`、`comment/created`、`reset`、断线重连）、`matter_issue/*` 幂等与 stale；Orca Matter Handoff 结算幂等、桥 worker 失败分类 |
| 端到端（隔离 DSH 0.4 profile） | 建 Bot → Home 会话 → Timeline 根任务自动登记 `#n` → `activity_transition/settle` → 唤醒投递；promote 重试同一 requestId 不重复建单；Matter 改状态/评论 → SSE 回流 → 唤醒；worker 启动→结算→Bot `activity_settle`；群聊 seq/mention/hop 上限；预算熔断 |
| UI/视觉 | Bots 列表/看板/问题卡片/设置页组件测试；M5 侧栏壳回归（macOS/Windows/窄屏抽屉/亮暗主题/官方壳回退开关）；mermaid 文档门禁 |
| 验收补充 | 投递延迟 ≤ `wake.pollMs`+1s；digest ≤ 4 KiB；重启后无重复 settle / 无丢 mail；Matter `reset` 后全量重同步；重复工具调用提醒触发；超 hop/预算被拒绝 |

### 16.17 P2-17：范围边界（Non-goals，已定）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；v1 范围与 P1/P2 清单以 [v1 规格 §1/§6](2026-12-26-matter-bots-v1-spec.md) 与 [目标设计草案 §5](../../plugins/dsh-bots/docs/bots-target-design.md) 为准。

- 多设备访问分层（§16.19）：v1 通过 DSH remote connection（二维码/令牌登录、owner cookie、配对审批）让同一 owner 的多个设备访问同一 Host；Bot 可运行在 DSH 执行主机（SSH，L2，M4）；**不做** Orca 式账号共享 / Relay / Orca Cloud 离线暂存（L3 延后，仅预留 `bot_shares` 与 `dsh-api-remote-access` policy 钩子）。
- 不建 Matter 侧 Bot 表/写口（成员页仅只读投影）；不反向驱动 Matter 成员管理。
- 不依赖任何社区/市场插件（§2.3 调研约束）。
- 不替代 DSH 原生 `subagent` / Agent Teams / Timeline / Goal / Schedule；插件只补调度、Activity 与治理层，不重写它们。
- 不做 Bot 的 IM 连接器（Slack / Telegram / Discord / Lark 等，Orca 连接器不在 v1）；外部入口仅 Matter Channel 与 DSH 本地设置/群聊。
- 不提供 ACP/JSON-RPC 外部驱动入口（后续阶段可基于 §16.1 Remote 扩展）。
- 不向会话日志追加自定义事件类型（§4.2）；不改写 DSH 会话日志、不接管 `sessionPersistence`。
- 不做多租户/跨 workspace 的 Bot 共享；v1 Bot 属 owner（多设备共享同一 owner 身份）；非 owner 共享延后（§16.19 L3）；Matter 成员页按权限过滤只读。
- M5 不重画整套视觉系统，只替换 `sidebar` 壳并沿用 `--dsw-alias-*` token（§4.7）。

### 16.18 P2-18：UI 补充（已定）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；现行 UI 以 [设计任务书 §8](2026-12-26-matter-bots-redesign-design-brief.md) 与 [R6 报告](../../plugins/dsh-bots/audit-2026-12-28-r6-report.md) 为准（官方 `ui-sidebar` 两列 fork + 公开槽位 Bots 客户端，看板复用 Matter）。

- **问题卡片与回答流程**（M2，主面板/覆盖层或 Bots 详情内）：显示 `blocker.kind='human'` 的 `question` / `options` / `since`；未绑定活动提供「回答」动作 → 调 `answerBlocker({ requestId, activityId, expectedRev, askEventId, answer })`（提交中禁用，冲突 `bots/conflict` 后重读，不乐观写）；已绑定活动不提供输入框，显示「去 Matter 回复」与 `ISS-n`（`bots/blocker-in-matter` 仅作兜底提示）。
- **Activity 看板**（M1 数据面，M5 UI）：列为 `planned / in_progress / waiting / needs_you / in_review / done / archived`（由 `status` + `blocker` 推导，只读，不做拖拽改状态以免出现第二写入口）；卡片显示 `displayId`、`title`、`execution.rollup`/进度、blocker 徽标、更新相对时间；支持按 Bot 过滤与分页（`getBoard`）。
- **Bot 设置面**（M5）：Bot 详情/设置页展示 Agent（`agentPreset`、模型/推理档、`permissionMode`）、Soul 与记忆（`soulPreview`、`memoryTopicCount`）、访问（`whoCanAsk`、`skills`）；`agentPreset` 在首个 turn 后锁定并提示「只对之后新建的会话生效」；写入走 `updateBot`；Matter 成员页保持只读投影。
- **通知与空态**：`dshBots/changed` 驱动的未读/阻塞/死信提示（toast 或侧栏角标）；`BotRegistry` 未就绪或 `dshBots` Remote 缺失时侧栏隐藏 Bots 分组与看板，不显示假数据；加载/错误/空态齐全。
- **UI 规范（DSH plugin practices / UI plugins）**：所有视图为 slot 内 React 组件（不用 Host HTML/iframe）；不在组件外写 DOM、不向 `document.body` 追加节点、不替换 app root；不 import 任何 Harness Client 包（含 `dsh-client-ui-primitives`），自绘控件按官方源码复制结构/行为并改类名前缀，保留用户依赖的行为（Modal 焦点与 Esc、`role="switch"` + `aria-checked`、Tooltip 放置）；颜色只用 `--dsw-alias-*`（字面颜色仅用于 artwork），对齐宿主间距/字号/行模式；可见文案全部走 Client locale 服务（zh/en）；长操作显示进度条（有测量值则测量，否则不确定态）；保留 reduced-motion 与 coarse-pointer 处理；不读其他插件的 DOM/样式/组件源码来估算位置（只选已分配空间的 slot）。**验收**：在已认证的宿主页面（浅色/深色）验证、确认无 `slot entry crashed`、无 primitives import、样式仅 token；交付前做一次 UI/UX 评审（可经 subagent）覆盖可发现性、主流程、反馈、视觉一致性；使用隔离临时目录并清理，不以 mock HTML 页面或截图脚本替代真实页面验证。
- 以上三项与 §4.7 的侧栏深化设计一并纳入 M5 设计评审（与 §4.7 待评审细节表同批）。

**§4.7 增补待评审项**：问题卡片/回答流程、Activity 看板、Bot 设置面的视觉与交互归属（侧栏 Bots 分组 vs 主面板切换、空态文案），与 §4.7 待评审细节表同批评审。

### 16.19 跨设备 Bot 与执行主机（参考 Orca，已定）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；跨设备/远程 SSH 为 **P1**，v1 只保留 `hostId` 字段与 `execHost` 显式启用边界（[v1 规格 §3.3/§3.4/§8.6](2026-12-26-matter-bots-v1-spec.md)）。

**Orca 的分层做法（`/Users/dylan/projects/orca` 源码核对）**：

| 层 | Orca 实现（文件） | 机制要点 |
|---|---|---|
| 身份 / 主机归属 | `src/shared/bots/bot-host-key.ts`、`bot-record-schemas.ts`、`bot-homes.ts`；`src/shared/execution-host/execution-host.ts` | 每个 Bot 有 `hostId`（`local` / `ssh:<target>` / `runtime:<environmentId>`）；`botHostKey(hostId, id)` 保证同 id 在两台主机是两个 Bot；Bot 家目录是 host 上的 folder workspace；Worktree/Bot home 都用 host-qualified identity |
| 远程执行 / 连接 | `src/shared/remote-runtime/{pairing,relay,…}`、`src/main/ssh/*` | 设备配对（device key proof）经 Orca Relay 连到 host runtime（`environmentId`）；paired server / SSH target；`hostId` 决定操作发往哪个 host 的 git / 终端 / 文件层 |
| 多设备共享（其他账号） | `src/shared/bots/bot-team-shares.ts`、`bot-share-phone.ts`、`shared-bot-hosts.ts` | `Bot.shares`（account/invite、`shareId`、`acceptedAt`、队友自己的 `homeSessionId`、按账号的 `itemsSeen`/`itemsCleared`/`itemActivityMarksBy`）；`bot-acts-for`；队友电脑替手机向 host 申请子 key（`botShare.provisionPhone`）并在云端存 share credential hash；shared host 经 Relay 链接（`SharedBotHostLink`、`hostFull`）；host 不在时消息暂存 Orca Cloud（`waiting/delivered/not_sent`；当前 `SHARED_HOSTS_HOLD_WHILE_AWAY = false` 关闭） |
| 远程编排 | `src/cli/specs/orchestration-worker-specs.ts` | `worker-start --on <server> --worktree new-child\|new-top-level --repo` 在远程主机创建 worktree；跨机嵌套在旧主机上退化为 top-level |

**DSH 0.4 的对应能力（安装版核对）与分层落地**：

| 层 | DSH 0.4 能力 | dsh-bots 约定 | 期 |
|---|---|---|---|
| **L1 同 Host 多设备（v1 默认）** | `@deepseek-ai/dsh-client-remote-connection`：owner 在设置页生成一次性二维码或带令牌的登录链接，把另一浏览器/手机签入同一 Host；二维码兑换发 owner 的 Remote 浏览器 cookie（`cookieMaxAgeDays` 默认 30、`ticketLifetimeMs` 120s）；设备配对需 owner 批准，设备管理可逐一登出；需配置可达地址 / `publicUrl` / 受信 Host / TLS（HTTP 会提示明文）；`dsh-api-remote-access` 对 owner 永远放行 | 单写源仍是原 Host：BotRegistry / Activity / Remote 全在 Host；配对设备拿到同一 owner 身份即可经 Web 看到同一侧栏 Bots / 看板并调 `dshBots`，不需要同步协议；`BotSummaryDto` / `ActivitySummaryDto` / `WorkerRunDto` 带 `hostId`（默认 `local`），客户端缓存/选择用 `botHostKey(hostId, id)` 复合键 | M1 随 Remote 自动可用（owner cookie）；M5 做第二设备验收 |
| **L2 执行主机（SSH，M4）** | `@deepseek-ai/dsh-client-ui-exec-host` bundle + `dsh-exec-host` / `dsh-exec-host-ssh-config` / `dsh-fs-exec-host` / `dsh-exec-host-policy`：从 `~/.ssh/config` 发现 alias 为执行主机；把远程文件夹加为 workspace，其会话的工具调用在远程主机执行（文件树/终端/差异本地为空） | `BotRecord.hostId` 可为 `ssh:<alias>`；家目录读写经 `dsh-fs-exec-host`，Home / Worker 会话 cwd 使用该主机的远程 workspace，工具远程执行；BotRegistry / Activity / outbox / 状态仍留 origin Host（对齐 DSH「状态与结果格式化留在发起方」）；Worker 工作树由远端 WorktreeManager（origin 经 exec-host 调远端 git）或 OrcaAdapter 提供 | M4（`execHost.enabled` 默认 false；profile 需装 `@deepseek-ai/dsh-client-ui-exec-host` bundle 并配置 SSH） |
| **L3 非 owner 共享 / 离线暂存（延后）** | 无内置 Relay/Cloud；仅有 `dsh-api-remote-access` 非 owner policy、`TypertResourceMap` 资源级鉴权与 `PeerScope.principal` | 预留 `bot_shares` 表（`shareId, botId, grantee{kind:'account'\|'invite',accountId?,email?}, role:'read'\|'chat', acceptedAt?, homeSessionId?`）与 `bot: TypertResource<BotId>` 声明 + RemoteAccess policy；`dshBots` 方法加 `{ resources: { bot: … } }`、list 用 `ctx.remoteAccess.allows` 过滤；不实现电话 Relay / 云端暂存，等 DSH 提供设施 | M6 预留 |

**约束**：

- 多设备仅限 owner 配对设备（owner cookie）；非 owner Peer 仍 `bots/forbidden`（除非将来 L3 policy 授权）。
- 远程连接部署要求：可达地址、受信 Host、HTTPS（或接受 HTTP 明文提示）；设备可在 DSH 设置页逐一登出。
- 跨设备修改走同一 `dshBots` Remote（带 `requestId` / `expectedRev`），不新增本地写缓存；冲突由 Host 权威裁决。
- `hostId` 不属于秘密；旧记录缺省补 `local`。
- L2 profile 增补：desktop/web 的 bundles 加 `@deepseek-ai/dsh-client-ui-exec-host`（shipped 默认禁用）；准备 `~/.ssh/config` 与 `known_hosts` / `ssh.hostKeys`。

### 16.20 工作树管理：Orca 调研与 dsh-bots 适配（已定）

> **已被取代**：本节已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代。已被 [v1 规格](2026-12-26-matter-bots-v1-spec.md) §2–§5 与 [目标设计草案](../../plugins/dsh-bots/docs/bots-target-design.md) §4 取代；本机工作树走实验性 `ctx.worktrees`，缺失/被拒/远程时用 `WorktreeManager` 缺口适配器（`worktree-adapter`），`worktrees` 表声明 #186 已删除、旧目录冻结保留（[v1 规格 §3.3/§3.4](2026-12-26-matter-bots-v1-spec.md)、[R4 报告](../../plugins/dsh-bots/audit-2026-12-28-r4-report.md)）。

**Orca 模块架构（源码核对；仓库 `/Users/dylan/projects/orca`）**：

```text
src/shared/worktree/                 # 共享纯模型与契约（桌面/手机/宿主共用，无 Node 依赖）
├─ types.ts / meta-types.ts / identity.ts       # Worktree 行模型、instanceId、host-qualified identity（wt2:<host>:<instance>）
├─ host-qualified-identity.ts                   # `hostId|worktreeId` 复合键（同 repo::path 跨主机两副本）
├─ naming/ (worktree-name-suggestion, marine-creatures, retired-name-registry)
├─ paths/ (configured-worktree-base-path, orca-workspace-layout)
├─ creation/ (create-preparation, create-types, launch-types, sparse-preset…)
├─ removal/ (removal, at-risk-local-files, removal-fence-error…)
├─ lineage/ (cross-store-lineage-records, workspace-lineage-graph…)
├─ base-refs/ (base-ref, local-base-branch-sync…)
├─ metadata/ (workspace-metadata-set, display-name-source, sort-order-update…)
├─ visibility/ (workspace-kinds, external-worktree-visibility, ownership…)
└─ catalog/ (runtime-worktree-contracts, scan-failure…)
src/main/git/worktrees/              # 宿主侧 Git 实现（按执行主机/平台路由）
├─ catalog/  worktree-list-reader, worktree-listing, worktree-scan-cache, prune/disk probes, git path
├─ creation/ preparation operation+lock+ownership marker, worktree-add（--no-track -b / track remote）、base-ref refresh 来源记录、CoW template、sparse-add、checkout workers、git hooks support、missing-registration recovery
├─ removal/  preflight（dirty/unpushed/submodule/at-risk ignored files）、removal、branch-removal guard、detached HEAD preservation、prunable/missing registration removal、delete limit、Windows removal、git-file links
├─ checkout/, content-paths/, movement/, sparse-checkout/
src/main/runtime/workspaces/…        # workspace 列表/归档/元数据集成
src/cli/specs/core.ts, worktree-create.ts, orchestration-worker-specs.ts  # CLI: worktree list/create/remove、worker-start --worktree new-child|new-top-level
```

**机制要点**：

- **身份与主机**：`worktree.id = <repoId>::<path>` 是可变的定位符；`instanceId` + `hostId` 组成稳定 `WorktreeIdentity`（`wt2:` 键）；不同主机上同 repo/path 是两行，破坏性操作必须携带 host-qualified target（`getWorktreeHostIdentity` / `HostWorktreeTarget`）。
- **创建流程**：`prepareWorktreeCreateCheckout` 先拿 preparation 锁与 ownership marker（TTL / 工作预算、可回收、失败清理/回滚，避免同 path/branch 并发创建与删除冲突）→ 解析起点（本地分支 / 远端跟踪 ref、base 谱系 `baseBranch` / `effectiveBaseOid`、本地 base 分支快进与 drift 提示）→ `git worktree add --no-track -b <branch> <path>`（或复用已有分支 / `--track` 远端分支、`--no-checkout`、可选 CoW 模板克隆、sparse checkout、checkout workers 并发加载、git hooks）→ 写元数据并递增扫描代次使 catalog 失效。
- **目录 / 命名**：`worktreeBasePath` 优先（相对或绝对），否则按布局推导；默认目录名从海洋生物名池取词并分 tier（`name`、`name-2`…）；**retired-name registry 永不重用被删工作树的 cwd 名**（cwd 键下可能留有 agent 对话历史）；冲突按路径 basename（跨 POSIX / Windows / SSH）判断。
- **Catalog / 列表**：`git worktree list --porcelain` 解析 + Git 能力回退（旧版无 `-z` / path-format）；fs 存在性探测 prunable、锁状态（admin 注解）；`worktree-scan-cache` 按 generation 缓存失效；WSL 路径转换与 UNC 修复。
- **删除安全**：`assertWorktreeCleanForRemoval` 拒绝脏树 / 未推送提交 / 子模块改动；`at-risk-local-files` 扫描 Git-ignored 但本地独有的文件（`.env*` 等，除非显式 force）；按 path/分支与创建互斥（`runKeyedSerializedOperation`、pending removal table）；detached HEAD 先保 ref 再删；分支只在确认已合并 / 不丢提交时删除（`forceBranchDelete` 仅用于创建失败回滚）；处理 prunable / missing registration、Windows 句柄 / 删除上限；完成后清缓存。
- **元数据 / 可见性 / 谱系**：workspace 行有 linkedIssue/PR/attachments、displayName 来源（fixed/automatic）、manualOrder/pinned/unread/archived、title/comment；visibility kind（defaultBranch / automationCreated / cliCreated / detachedHead）与隐藏开关；`lineage` 记录父工作树（sidebar 嵌套与 new-child 用）；`workspace metadata` 按 hostId/epoch/seq 增量发布。
- **Worker 集成**：`orca orchestration worker-start --worktree current|selector|new-child|new-top-level [--repo]`；`new-child` 在调用者 workspace 下嵌套新工作树（谱系），新工作树默认保持打开；`--on <server>` 在远程主机创建（旧远端退化为 top-level）。

**dsh-bots 适配：`WorktreeManager`（M4，`src/host/worktree.ts`）**——只移植 v1 所需的最小安全集：

```ts
export interface WorktreeInfo {
  readonly worktreeId: string        // <repoId>::<path>
  readonly instanceId: string
  readonly hostId: string            // 默认 'local'；执行主机（§16.19）可选
  readonly repoPath: string
  readonly path: string
  readonly branch: string
  readonly head: string
  readonly isMain: boolean
  readonly locked?: { readonly reason?: string }
  readonly prunable?: boolean
  readonly state: 'active' | 'removed'
  readonly ownerBotId?: string
  readonly ownerActivityId?: string
  readonly workerRunId?: string
  readonly parentWorktreeId?: string
  readonly createdAt: number
}

export interface WorktreeManager {
  list(repoPath: string): Promise<WorktreeInfo[]>
  create(request: {
    readonly repoPath: string
    readonly name?: string            // 默认 bot 名 + 短 id 或 activity 号
    readonly baseBranch?: string      // 默认 origin/HEAD → main → master
    readonly branch?: string          // 默认 `${config.worktree.branchPrefix}${name}`
    readonly ownerBotId?: string
    readonly ownerActivityId?: string
    readonly workerRunId?: string
    readonly hostId?: string
    readonly parentWorktreeId?: string // 谱系（对应 Orca new-child）
  }): Promise<WorktreeInfo>
  preflightRemove(worktreeId: string, options?: { readonly force?: boolean }): Promise<{
    readonly clean: boolean
    readonly atRiskLocalFiles?: { readonly count: number; readonly samplePaths: readonly string[]; readonly complete: boolean }
    readonly unpushedCommits?: boolean
    readonly reasons: readonly string[]
  }>
  remove(request: { readonly worktreeId: string; readonly force?: boolean; readonly deleteBranch?: boolean }): Promise<{ readonly removed: boolean; readonly branchDeleted?: boolean }>
}
```

- **创建**：按 `repoPath` + 目标 `path`/`branch` 加内存互斥（与删除共用队列）+ 0600 锁/ownership marker 文件（pid、时间、owner；`worktree.createLockTtlMs` 过期可回收）；`git worktree add --no-track -b <branch> <path> <base>`；`baseBranch` 解析：显式 → `origin/HEAD` → `main` → `master`（不自动 fetch / 快进本地 base，v1 离线）；路径默认 `config.worktree.basePath/<repoName>/<name>`（默认 `~/.dsh/bots/worktrees`）；名称用固定词表 + tier 后缀或 `bot-<短uuid>`；查 `worktrees` 表（含 `removed` 行）与 `git worktree list` 避免重名（保留 retired 名，理由同 Orca）；元数据写 `worktrees` 表（`ownerBotId/ownerActivityId/workerRunId/baseBranch/baseOid/parentWorktreeId`）；活动关联写 `activity_links`（`file` = worktree 路径）。
- **列表**：`git worktree list --porcelain` 解析（带能力回退）+ fs 存在性探测 prunable；合并 `worktrees` 表元数据；缓存按 repo 扫描代次失效（v1 可每次调用重读）。
- **删除**：先 `preflightRemove`：`git status --porcelain` → 脏 / 未推送提交 / 子模块改动按 `force` 规则拒绝；扫描 `.env*` 等 ignored 但本地独有文件（`git ls-files --others --ignored --exclude-standard` 与主 checkout 对比，有限量/体积上限并返回 `complete`）→ 通过后串行 `git worktree remove`（失败回退 `fs.rm` 仅限已注销/缺失注册）→ detached HEAD 先建 ref 保留 → `deleteBranch` 仅当分支已完全合并到 base（`git branch --merged` 或 merge-base 等值）否则拒绝并提示 → 成功后写 `worktrees.state='removed'` 保留行用于名称/路径避让。
- **Worker 集成**：首期 DSH 内部会话（DshAdapter）与外部 CLI Worker 都在 `WorkerAdapter.start` 之前由编排器调用 `WorktreeManager.create({ repoPath, workerRunId, ownerBotId, ownerActivityId, parentWorktreeId? })`，返回的 `path` 作为内部 worker 会话的 cwd（`sessionController`/`ctx.agents` 创建时传入）或外部 CLI 进程的 cwd（或 `--cwd`/`--worktree` 参数，按 §16.8 外部契约）；`OrcaAdapter` / `MatterAdapter` 继续把工作树创建交给 Orca（`--worktree new-child|new-top-level` 或 orca-bridge），不重复造；活动结束/归档默认保留工作树，用户可在 UI 删除（走 `preflightRemove` 报告）。
- **v1 不移植（与 Orca 的差距，后续可选）**：CoW 克隆/模板种子、sparse checkout、仓库 setup hooks / `--setup`、子模块递归深度预检、Windows 长路径/句柄专项、WSL/UNC 转换与映射盘修复、跨主机嵌套新工作树谱系（Orca 旧远端退化为 top-level）、本地 base 分支自动快进与 drift 修复、外部 worktree 收件箱与可见性过滤规则、workspace metadata 增量发布协议。
- **测试/验收**（对齐 §16.16）：真实 git 临时仓库建/删、脏树拒绝、未推送拒绝、at-risk 文件报告、分支未合并拒绝、并发互斥、detached HEAD 保留、重名与 retired 名避让、`git worktree list --porcelain` 解析（含旧 Git 回退）、重启恢复（锁过期回收）。

## 17. DSH 架构 / 代码 / 设计规范合规评估（2026-12-25）

> **修订注记（#186）**：现行规则基线以 [设计任务书](2026-12-26-matter-bots-redesign-design-brief.md) §3 规则表与 DSH `core-guidelines`（G/B/F/P 编号）为权威，客户端规则另见 DSH `packages/client/AGENTS.md`（feature 插件不 runtime import 另一插件值，只走 `import type`/Cordis 服务/slots）。旧 §17.2「不 import 任何 Harness Client 包（含 `ui-primitives`）」已被取代：R6 按平台模块基线使用官方 `@deepseek-ai/dsh-client-ui-primitives/client`（[v1 规格 §5.2](2026-12-26-matter-bots-v1-spec.md)、`plugins/dsh-bots/scripts/build.mjs` 只放行该包）。旧 §17.5 的 S0 实测记录已归档为历史证据，不再是现行合规依据。

### 17.1 依据

- DSH 0.4.0-alpha.1 安装版 `Harness plugin practices`：Principles（session log 唯一真源、注册归 context 所有、框架驱动、最弱扩展点、数据兼容、UI 是 Harness UI）、Stability、Performance、UI、Tool definitions、UI plugins 章节，以及 User actions / Upgrade across DSH releases / Verification 规则。
- 安装版包契约（README/源码核对）：`dsh-storage-domain`、`dsh-session-projection`、`dsh-tools`、`dsh-schedule`、`dsh-tool-session-control`、`dsh-typert-protocol`、`dsh-api-remote-access`、`dsh-client-remote-connection`、`dsh-exec-host*`、`dsh-client-ui-sidebar`/`ui-workspace`、`dsh-subagent*`（含安装版 subagent 子系统文档、`dsh-tool-subagent`、`dsh-official-bundles`、`dsh-config-catalog`）、`dsh-agent`、`dsh-api-session-controller`、`dsh-acp`/`dsh-acp-app`（§16.8 核对依据）。
- 本仓文档规范：`docs/AGENTS.md`（14 层、一个事实一个家、预算门禁）、`scripts/AGENTS.md`（门禁自测、空语料失败、幂等）、`docs/core-guidelines/*`、`docs/defensive-patterns/*`。

### 17.2 合规对照

| 规范要求 | 评估 | 处理 / spec 落点 |
|---|---|---|
| **Session log 是模型所见唯一真源**（fork/resume/replay 从日志重建） | 合规：模型只看 `agent.inject`（记录 `agent/inbox/spliced`）、`followup` 消息（会话日志 user 消息，source 经 `MessageSourceMap` 合并扩展）与工具结果；Activity/侧车是插件自有存储（合规的 storage service），fork 出的非 Home 会话不污染绑定 | §4.2、§16.2、§16.3、§17.3；不追加自定义 `type` 事件、不使用 `appendPluginRecord()` |
| **注册是 context 拥有的 effect** | 修正：补 per-agent 双所有权与可选服务降级 | §16.2「Cordis 装配」：`agent/created` 内 `agent.ctx` 注册 + `agent.ctx.effect()` + 插件自身 effect 按 agent 键保留 disposer；可选服务走 `ctx.inject`；timer/listener 在 effect 清理 |
| **框架驱动；插件计算**（projection/session 订阅不再自行扫描） | 修正：明确不用 `session/event` 重扫、不读 `session.events`、不轮询 `agent/status` | §16.13：Activity 走 `sessionProjections` 发布变更；`dsh-bots-usage` host-only 单元 `apply` 纯同步、无关事件同引用；usage 写入由 durable `turn/end`/`tool/result` 触发；`whenIdle()` 不作结算依据；`agent.followup` 唤醒 |
| **最弱扩展点足够**（不碰 waterfall/全局 assembly） | 合规：工具面用 preset allow 白名单 + `ctx.tools.restrict()`；硬拒绝用 `ctx.tools.guard()`；不监听 `system-prompt/assemble`/`agent/request` 增删工具或改消息 | §5.6、§16.2（Cordis 装配）、§16.4 |
| **数据兼容**（未知事件/旧读者/旧缓存） | 合规：storageDomain version/`compatibleVersions`；projection `stateVersion`；DTO 只增可选字段、不复用错误码/键；MessageSourceMap 合并扩展 | §16.14、§16.15、§16.6 |
| **UI 是 Harness UI** | 修正：补 UI 规范与验收 | §16.18「UI 规范」+ §4.7：slot 内 React、无 iframe、不在组件外写 DOM/不追加 `document.body`/不替换 app root、不 import Client 包（复制并改前缀）、保留 Modal 焦点/Esc、`role="switch"`+`aria-checked`、Tooltip 放置、token 仅 `--dsw-alias-*`、locale 服务、进度条、reduced-motion/coarse-pointer、不读其他插件 DOM 估算放置；浅/深色真实验收 + UI/UX 评审 |
| **Tool definitions**（行为而非实现；参数规则归参数；一说一次；测 prompt token） | 修正：补工具定义与描述规则 | §16.4「工具定义规范」 |
| **一个操作两个调用者 + 用户专属动作** | 合规：UI 经 `dshBots` Remote、agent 经工具调同一 Host 方法；创建/编辑/删除 Bot、回答 blocker、放宽权限/预算等授权确认动作**不注册 agent 工具**；UI 无第二套业务逻辑 | §16.4、§16.14、§16.18；Remote 写命令用 Typert strict 输入 |
| **StorageDomain 约定**（zod、串行写链、未知状态隔离） | 合规+补：`unknown-state` 立即隔离并关闭重开；不跨服务读表/不直连后端 | §16.6 约定、§16.14 |
| **Remote/Typert 约定**（`@Remote`/`TypertRemoteService`/`RemoteError`/访问控制/resources、生成产物） | 合规+补：错误用 `RemoteError` + `details` 路由；`dshBots` 方法默认 `global` 且非 owner 无 policy 即拒绝；L3 预留 `matter` 资源与 `remoteAccess.allows` 列表过滤；`./typert`、`./remote` 由 generator 产出 | §16.1、§16.14、§16.19；版本核对条目保留 |
| **包清单 / bundle / Client 注册** | 修正：补 `dsh.client`、exports、locale meta、icon、lazy factory、副作用清理、`dsh.client.inject` 仅排序 | §16.11 第 5 点、§17.3 |
| **错误码与失败处理**（按 code 路由，不解析 message，不空 catch） | 修正：补工具/Remote/domain 三层错误与隔离规则 | §16.14「错误处理分层」 |
| **升级 / 文档 / 门禁** | 修正：补读安装版 upgrade guide、14 层文档、预算 manifest 与门禁 | §16.15「DSH 升级核对」；M0/M5 明确在实现/交付前核对 |
| **验证 / UX 评审** | 修正：真实已认证页面验收 + subagent UI/UX 评审；隔离目录并清理；不以 mock 页面替代 | §16.16、§16.18 |

### 17.3 本次同步到计划的修正

1. §16.2 增补 Cordis 装配：per-agent `agent.ctx` 双所有权、可选服务 `ctx.inject` 降级、不得触发 waterfall/assembly/request 消息改写规则。
2. §16.4 增补 `defineTool` 规范与描述写作规则；保留 `activity_answer` 等用户专属动作不注册工具。
3. §16.6 / §16.14 增补 `unknown-state` 隔离、三层错误（Tool / Remote / domain）、strict Remote 输入、UI/agent 共用 Host 方法。
4. §16.11 增补 `worktree.lockTtlMs` 与包清单/Client 注册要求（`dsh.client`、exports、locale meta、icon、lazy factory）。
5. §16.13 修订投影/usage 表述：只读 projection 与 durable 事件，不扫 `session/event`，不轮询 `agent/status`。
6. §16.15 增补 DSH upgrade guide 核对与 14 层文档/预算/门禁交付。
7. §16.18 增补 UI 规范、真实验收与 UI/UX 评审要求。

### 17.4 剩余风险与需跟踪项

- **替换 `ui-sidebar` 壳**：slot 契约上可行（`sidebar` 为 `ui-layout` 声明的 single slot，`ui-sidebar` 是可停用的 bundle 行），但官方文档只承诺可替换 brand mark/name，整壳替换不属于官方背书路径——DSH 升级时 `sidebar.*` 子槽位/桌面平台行为可能变化；M5 保留官方壳回退开关与 §4.7 剩余细节评审（信息架构已定），升级前逐条核对 upgrade guide。
- **服务可用性差异**：`sessionController`、`workspaceRegistry`、`subagents`、`remoteAccess`、`schedule`、`tokenMeter` 只在部分 profile（Web/desktop 组合）挂载，已改为可选 `ctx.inject`；CLI/ACP 组合下插件需降级而非报错。
- **Typert 版本**：DSH 0.4 的 `dsh-typert-protocol` 为 `0.4.0-alpha.1`，本仓 Matter controller 目前 peer/dev 指向 `0.3.0-rc.2`；M0 前对齐 generator/protocol，不改 wire 形状。
- **配置同步**：desktop 与 web 两份 `cordis.patch.yml` 当前由 `oc-dsh-web` 桌面→Web 同步维护；M5 停用 `ui-sidebar` 与 §16.11 的 profile 变更需同步到两端（或确认同步机制覆盖），并更新 `dsh-calendar`/`dsh-mail` 的 `dsh.client.inject`。
- **首期 Worker 的风险（DSH 内部会话 + 外部 agent 备选）**：
  - DSH 内部会话（`dsh-session`）：依赖 Host 的 `sessionController`/`ctx.agents`、`agentPresets`、`sessionProjections` 与 `matter-worker` 在 Web/desktop/headless 等 profile 的可用性（仍按可选 `ctx.inject` 降级）；worker 会话是普通顶层会话，是否出现在官方工作区/会话列表、如何在侧栏 worker 子行归属与归档清理、`agentPreset` 锁定后的会话 resume、permission 快照与 `turn/end` 结算，需在 S5a 用 0.4.0-alpha.1 契约测试锁定；高并发 worker 会话/上下文资源需纳入预算与并发门限。
  - 外部 agent 备选（`opencode2`/`claude-acp`/`codex-acp`）：`opencode2` 的 headless 参数、权限开关与结构化输出随 CLI 版本变化，需本机已登录 OpenCode 账号，S5a 按当前装备版本锁定能力矩阵、显式最小权限并在契约测试断言绝不隐式提权；`claude-acp`/`codex-acp` 按 DSH 0.4.0-alpha.1 实测为官方**按需** subagent bundle（`@deepseek-ai/dsh-subagent-claude-code`/`@deepseek-ai/dsh-subagent-codex`，原生非交互进程，**非 ACP**），不随安装版预装，需在 Plugins 页/`dsh plugin` 安装并启用，为一次性外部执行（不支持续聊/`agentPreset`/按 worker 的细分权限模式）；权限由 provider 实例配置固定为最严档（Claude `dontAsk`；Codex 按本插件要求 `never`，bundle 实际默认按 S5a 核实）；且依赖本机 Claude Code/Codex 登录与配置；通用 ACP 后端 `@deepseek-ai/dsh-subagent-acp`（provider `acp`，`permission` 仅 `reject`/`allow`）不在 `ON_DEMAND_BUNDLES`、也不在安装版 `node_modules`，需自行安装并配置 `command`/`args`（npm 0.4.0-alpha.1 可查得）——若口径必须走「ACP」，需在 S5a 按部署确认包来源/版本并纳入依赖审查（**待核实**）；若这些外部入口无法满足 §16.8 的每 worker 权限/结果契约，首期只保留外部 adapter 占位并显式返回 `agent_unavailable`，不静默降级。
- **后置外部执行面（S5b）**：OrcaAdapter/MatterAdapter 依赖 `orcad`、orca-bridge-worker 与 Matter Handoff 的可用性；适配器契约已有，但需在 S5b 按当前部署版本做一次真实链路核对（orcad Node 版本、令牌、单实例锁）。
- **L3 共享**：账号共享、Relay、云端暂存在 DSH 尚无对应设施，已推迟到 M6 预留；不进入 v1 验收。

### 17.5 S0 实测落档（2026-12-25，S0 交付提交）

- Typert protocol/generator/storage 对齐 `0.4.0-alpha.1`；`@deepseek-ai/schemastery` 用 `3.20.2-alpha.3`；`@deepseek-ai/cordis` 固定 `4.2.1`（0.4 官方包 peer `~4.2.2-alpha.3` 尚未发布），因此 `plugins/dsh-bots/.npmrc` 加 `legacy-peer-deps=true`。
- DTO `launch.options` 由 `unknown` 改为递归 `BotJsonValue`（Typert generator 拒绝 unknown）；本包 `scripts/typert-protocol-shim.d.ts` 用 `declare module` 帮助 generator 识别 Remote 符号。
- 预设行 `matter` / `matter-worker` 已被 DSH 0.4 加载（`agentPresets/list` 显示「Matter 模式」「Matter Worker」，`isDefault: false`、`broken` 为空）；`tool-registry-native` allow 白名单延后到后续 S 期补；**DSH 0.4 的 `tool-todo` 必须配置 `allowParallelInProgress: true`**（写 preset 时注意）。
- 隔离 DSH 0.4.0-alpha.1 加载验收：`pluginInventory` 中 `include:dsh-bots` active、标题 Matter Bots、带中英 locale/icon；`dshBots` 空读方法（`getBotsSnapshot` → `{revision:0,generatedAt,bots:[]}`、`getBoard` 空列、`listWorkerRuns` → `[]`、`getBot/getActivity` → `bots/not-found`）可调用；宿主日志无 warning/error；最小 client 出现在 `__DSH_BOOT__`；临时 DSH_HOME 已清理。
- 依赖安装：`plugins/dsh-bots` 走 npm（自带 `package-lock.json`，不在根 pnpm workspace）；合并到主 worktree 后需在该目录 `npm ci` 再跑 `npm run check`（typecheck/build/19 tests 全部通过）。
- 仓库级 `pnpm run hygiene/typecheck` 在 S0 worktree 因既有 `packages/llm/llm-gateway` 的 TS2307/implicit-any 报错未通过（与插件无关）；`verify-md-wrap`/`verify-md-links`/`verify-doc-budgets` 通过。

## 18. 子计划拆分（2026-12-25）

> **修订注记（#186）**：S0–S8 已完成/停机，旧子计划表与依赖图保留为历史对照；现行阶段为 #179–#186（R1–R6）且已全部完成，见 [v1 规格 §6](2026-12-26-matter-bots-v1-spec.md) 与 [#186 收尾报告](../../plugins/dsh-bots/audit-2026-12-28-186-closeout-report.md)。S8c 仅设计，指向 [S8c 共享 L3 预留设计](2026-12-26-matter-bots-s8c-shared-l3-reservation-design.md)（未进入 v1，`bot_shares` 表声明保留未启用）。

### 18.1 拆分原则

- **垂直切片**：每个子计划是独立立项、独立排期、独立验收的切片（有入口、可见结果、DoD），不是纯内部模块；平台底座只做一次（S0 不单独验收业务）。
- **高风险/重资产后置**：Orca/Matter 后置执行面与 Automations、群聊、侧栏壳替换、跨设备 L2/L3 放到后面；先让核心（Bot + Activity + 唤醒 + 首期 Worker：DSH 内部会话优先 + 外部 agent 备选）可用。
- **原 M0–M5 保留为阶段对照，实施立项以 S0–S8 为准**；同一时间在做的子计划不超过 2–3 个，子计划内部再拆 task。
- 子计划之间只通过 §16 已定契约通信；跨子计划改契约先回填 §16 再实现；每个子计划结束跑对应门禁与回归。

### 18.2 子计划清单

| 编号 | 子计划 | 对应原 M | 范围（交付物） | 依赖 | 核心验收 / DoD | 规模 |
|---|---|---|---|---|---|---|
| **S0** | Matter Bots 平台底座 | M0 | 包骨架 `plugins/dsh-bots`、Config、`dsh_bots` 域 v1 空表、`BotAdminService`/`dshBots` 空实现与 Typert 生成、`matter` 与 `matter-worker` 静态 preset 行、可选服务注入降级、测试/门禁脚手架、locale/icon 元数据 | — | DSH 0.4 加载检查、Plugins 页可见、Remote 命名空间空数据可调、preset 显示为「Matter 模式 / Matter Worker」、无告警 | 小（骨架） |
| **S1** | BotRegistry 与 Matter 模式会话 | M1（Bot 部分） | `BotRecord`/家目录、`createBot`/`updateBot`/`ensureHomeSession`/暂停/归档、`getBotsSnapshot`/`getBot`、Matter 成员页 `matterBotProjection`、Home 会话创建与修复、`dshBots/changed` | S0 | 创建/更新/暂停幂等、Home 会话绑定与修复、成员页 Bot 段可读、重启恢复 | 中 |
| **S2** | Activity 状态机与阻塞 | M1（Activity 部分）+ M2 | sidecar/events/links/counters、Timeline 根任务懒挂载 `#n`、核心工具 `activity_list/get/link/unlink/transition/settle/ask/wait`、守卫与 13 合法组合、`getBoard`/`getActivity`、`answerBlocker`（未绑定）、execution rollup 只读投影、host-only `dsh-bots-usage` 投影 | S1 | 状态机/CAS/事件/恢复；看板列推导；Timeline 变化只影响执行子状态；非法跃迁拒绝 | 中大 |
| **S3** | 唤醒投递与护栏 | M1（投递部分）+ M2 唤醒 | `mail_outbox`/`delivery_slots`/digest、`createUserMessage(source 'dsh-bots-wake')` + `resolveAgent` + `agent.followup` + `sessions.flush`、重试/退避/死信/人工重放钩子、基础 `scheduler_jobs`（租约/心跳/退避/死信/预算）、循环与空转护栏、preset 工具白名单与 guard | S1、S2 | 投递 durable + 重试/死信 + 重启恢复；预算熔断字段就绪；重复工具提醒/深度上限生效 | 中 |
| **S4** | Matter 工单绑定与事件回流 | M3 | `activity_promote`/`activity_adopt`、`requestId` 幂等、`matter_intents` + `baseRev` 冲突、Matter SSE `/api/v1/events` 消费（`issue/status`、`comment/created`、`reset` 重同步）、`answerBlocker` 绑定分支转 Matter 评论、只读差异提示、人改状态唤醒 | S2、S3 | 同 requestId 重试不重复建单；冲突不覆盖；SSE 断线/重置可恢复；人改状态可唤醒 | 中大 |
| **S5a** | Worker（DSH 内部会话 + 外部 agent 备选）+ 工作树 | M4 | `WorkerRun`/`WorkerAdapter` 接口（`detect/start/stop/status/attach`）、首期默认 DSH 内部会话适配器 `dsh-session`（`matter-worker` preset、独立顶层 worker 会话、cwd=托管 worktree、任务投递/结果/usage/中断/续跑/重启对账）、外部 agent 备选 `opencode2`/`claude-acp`/`codex-acp`（探测、权限最小档、超时/中断、结果解析、续跑/pid 对账；接入方式按 §16.8 核实）、`WorktreeManager`（创建/列表/preflight/删除、锁/互斥/retired 名/分支守卫）、worker 结算/唤醒/失败分类 | S2、S3 | DSH 内部会话 Worker 端到端幂等结算（创建 worker 会话/工作树/任务投递/结果与 usage/中断/重试/死信/重启对账）；外部备选探测/启动/超时/中断/结果解析/续跑且权限不隐式提权；工作树安全、互斥、恢复；失败重试/死信 | 大（建议先独占一批） |
| **S5b** | 后置执行面（Orca / Matter）+ Automations | M4（后置） | `OrcaAdapter`（Matter Handoff / orcad）、`MatterAdapter`（Handoff + `ChannelUsageRecord`）、`Automations`（`ctx.schedule`/webhook） | S5a、S4 | Orca / Matter 跨系统幂等结算、失败重试/死信；真实部署链路核对 | 中（按部署需要再批） |
| **S6** | 群聊与协作（可选/后置） | M4 后 | `BotGroups` 房间/线程/消息/请求/映射、@mention、handoff/peer ask、hop/链预算、`bot_group_*` 工具、Matter Channel 同步 | S1、S2、S3、S4 | 房间 seq、成员独立会话、mention/hop 上限、quiet 标记、频道同步去重 | 中大（可砍出 v1） |
| **S7** | Matter 模式 UI（方案 C + 面板） | M5 | §4.7 剩余细节评审定稿后（信息架构已按 Orca 参考截图对齐）：替换 `sidebar` 壳（`sidebar` 槽位占据者 + 子槽位/Factory + `shell.leading`）、Matter Bots 侧栏分组（Bots/项目/对话分组、icon rail、搜索、底部用户）、看板/问题卡片/Bot 设置页、官方壳回退开关 | S1、S2、S4（数据面） | 通过 §4.7 Orca 参考验收要点；旧入口/工作区零回归；macOS/Windows/窄屏/亮暗；可回退官方壳；UI/UX 评审 | 大（设计前置） |
| **S8a** | 双设备 L1 验证 | M5（随 S1/S7） | 第二设备经 DSH remote connection（QR/令牌配对）访问同一 Host，验收 `dshBots` 读写与 Bots 可见性 | S1、S7 | 同一 owner 的第二设备看到同一 Bots/活动并能读写（冲突由 Host 裁决） | 小 |
| **S8b** | 执行主机 SSH（L2） | M4（可后置） | `@deepseek-ai/dsh-client-ui-exec-host` bundle 接入、`exec-host` SSH profile 配置、`BotRecord.hostId=ssh:<alias>`、远程 workspace/家目录经 `dsh-fs-exec-host`、远程 Worker 工作树 | S5a | SSH 主机上的 Bot/Worker 创建、运行、回调正常；origin Host 状态一致 | 中 |
| **S8c** | 共享 L3（预留） | M6 预留 | `bot_shares` 表结构、`bot` resource 声明与 RemoteAccess policy 草约、list `allows` 过滤；不实现 Relay/Cloud | S8b（仅设计） | 只出表结构/接口草约与测试；不进入 v1 验收 | 小（仅设计） |

### 18.3 依赖图

```mermaid
flowchart LR
  S0["S0 平台底座"] --> S1["S1 BotRegistry + Matter 模式会话"]
  S1 --> S2["S2 Activity 状态机与阻塞"]
  S2 --> S3["S3 唤醒投递与护栏"]
  S2 --> S4["S4 Matter 绑定与事件回流"]
  S3 --> S4
  S2 --> S5A["S5a Worker(DSH 内部会话 + 外部 agent 备选)+工作树"]
  S3 --> S5A
  S4 --> S5B["S5b 后置执行面(Orca/Matter)+Automations"]
  S5A --> S5B
  S1 --> S6["S6 群聊与协作（可选）"]
  S4 --> S6
  S1 --> S7["S7 Matter 模式 UI（方案 C）"]
  S2 --> S7
  S4 --> S7
  S1 --> S8A["S8a 双设备 L1 验证"]
  S7 --> S8A
  S5A --> S8B["S8b 执行主机 SSH L2"]
  S8B --> S8C["S8c 共享 L3 预留（延后）"]
```

### 18.4 推荐批准顺序与 v1 裁剪线

- **第一波（最小闭环，先批）**：**S0 + S1 + S2** —— 可创建 Bot、拥有 Home 会话、有本地 Activity 状态机/看板/问答（尚未接唤醒投递与 Matter 工单）。
- **第二波（完整价值闭环）**：**S3 + S4** —— 唤醒投递 + Matter 工单绑定与回流，达成 Matter Bots 的核心承诺。
- **第三波（多 Agent 调度）**：**S5a**（首期 Worker：DSH 内部会话 `dsh-session` 为默认 + 外部 agent 备选 `opencode2`/`claude-acp`/`codex-acp` + 工作树）；按部署需要再批 **S5b**（Orca / Matter 后置执行面与 Automations）。
- **后置**：**S6 群聊**、**S7 UI（前置 §4.7 剩余细节评审 + Orca 参考验收要点）**、**S8（S8a 随 S7、S8b 依赖 S5a、S8c 仅预留）**。
- **建议从 v1 移出/延期的清单**：群聊（S6）、Orca/Matter 后置执行面与 Automations（S5b）、侧栏壳替换的视觉部分（S7，保留计划但不在 v1）、执行主机 L2（S8b）、L3 共享、Orca 对齐的工作树高级能力（§16.20 列出的 CoW/sparse/setup hooks/跨主机谱系等）、多租户/共享。

### 18.5 立项约定

- 每个子计划单独评审、排期、分支与 PR（PR 描述遵循 `dsh-pr-description`）；DoD 包含代码、测试、文档（包 README / 契约 / 实现后的 Agent Note）、门禁（typecheck、单测、包门禁、文档与 mermaid）以及对应 §16 契约验收。
- 跨子计划契约变更先回到 §16 对应小节修订并评审，再改实现；不把未完成的契约带进后续子计划。
- 每个子计划结束产出可演示版本（CLI / Remote 或临时验证界面均可），不把 UI 验证留到最后；子计划上下文只带"上一子计划合并状态 + 本子计划对应 §16 小节"，不复制整份 spec。
