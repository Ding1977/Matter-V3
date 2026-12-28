# Matter 工单「开始 →」发给 Matter 自己 Agent 会话 · 调研与开发计划（Spec）

> 状态注（2026-12-28）：本文件是 2026-12-25 的历史计划文档，正文未改写。文中「`@matter/dsh-bots` 插件不在本仓/未落地」系当时的调研事实；该插件现已在 `plugins/dsh-bots` 落地并完成 R1–R6（当前契约见 `docs/subsystems/bots.md` 与 `plugins/dsh-bots/README.md`），Bot / Home 会话与 Worker 派发能力以那里为准。
> 状态：待评审，2026-12-25。本文件是计划文档：只记录调研事实、推荐方案、接口/交互/权限/失败处理设计与分期，**不改任何功能代码、构建产物或部署配置**；实现按本文另立单据。
> 关联权威文档：[Agent Channel](../../docs/subsystems/agent-channel.md)、[独立数据服务](../../docs/subsystems/standalone-server.md)、[身份与权限](../../docs/subsystems/identity.md)、`packages/api/issue-controller/README.md`、`packages/client/ui-agent-channel/README.md`、`packages/client/ui-matter/README.md`。
> 已排除：Orca 工作树 / Orca CLI / Orca 本地桥不是本需求（方向已纠正，旧计划已从 main 撤回，不作为依据）。

## 1. 「Matter 自己的 Agent 会话」指什么（结论先行）

**判断：指 Matter 原生 Agent Channel 的 Agent 成员（`kind=agent` 的 Worker 成员）在频道中接单执行 Handoff 时创建的 Worker 会话。** 用户动作是：把一条工单发给某位 Agent 成员（在其可写的 Matter 频道里创建一个 `request` 消息 + `queued` Handoff，并把 Handoff 显式关联到工单 `linkedIssueId`）；Worker 领取租约、用独立 runtime 会话执行后上报 `sessionId/provider/workerId`，complete/fail 时写入 `session_link`，最终显示在工单详情「处理会话」块（`IssueSessionsBlock`）。不是 Orca 工作树、不创建 Orca worktree、不调用 Orca CLI；也不是成员页里尚未落地的 Bot / Home 会话。

依据：

1. **领域模型就是「频道 + Agent 成员 + 可靠 Handoff + Worker 租约»。** Agent Channel 负责频道、参与者（owner/worker/observer）、消息、Handoff 状态机与 Worker 租约；Worker 是外部 runtime 客户端，只通过 `channel.work` RPC 接单与上报。见 [agent-channel.md](../../docs/subsystems/agent-channel.md)「职责」「语义」「Worker 循环」、`packages/agent/agent-channel/src/index.ts:797-845`。
2. **Worker 身份是 Matter 侧 Agent 成员。** Worker 配置绑定 `member.memberId`，该成员是 `kind=agent` 的 workspace member（如 `member` 角色），同时是频道参与者（`worker`），用独立 `channel.work` PAT 接单；`registerWorker` / `heartbeatWorker` 把在线状态写入 `agent_channel_worker`（60 秒 TTL）。见 `packages/agent/agent-channel-worker/src/daemon.ts:47-112`、`packages/agent/agent-channel/src/index.ts:84`、`packages/api/identity-controller/src/service.ts:432-470`。
3. **工单侧已有承接点。** 工单详情「处理会话」块读取 `matterIssues/getSessions`，数据来自 `session_link`（`sessionId/provider/workerId/handoffId/issueId/createdAt`）；`session_link` 只在 Worker complete/fail 上报 `sessionId` 且 Handoff 已设置 `linkedIssueId` 时写入。见 `packages/client/ui-matter/src/client/detail/session-blocks.tsx:242-310`、`packages/api/issue-controller/src/service.ts:150-166`、`packages/agent/agent-channel/src/index.ts:1769-1860`。
4. **生产数据里有真实关联样本（只读观察，2026-12-25）。** `session_link` 现有 3 行都来自工单 Handoff：`ISS-54 ← DSP-3`（session `ctx_c48632…7ebf`，provider `orca`，worker `orca-bridge-worker`），`ISS-55 ← DSP-6`（`ctx_e9402b…343b`）与 `ISS-55 ← DSP-7`（`ctx_48681d…3012`）；说明「工单 → Handoff → Worker 会话 → session_link → 处理会话」链路在本项目已跑通过，只是之前由 Orca 桥 Worker 触发，没有 UI 入口。
5. **Bot / Home 会话当前不具备“发任务并执行”的现实能力。** `BotSummaryDto.homeSessionId` 只是只读投影字段；真实 `@matter/dsh-bots` / `BotRegistry` 插件不在本仓，`packages/client/ui-matter/README.md:64` 明确“当前仅有 fixture 级只读投影与交互测试，真实 BotRegistry 接线待插件落地，Matter 不建 Bot 表也不写 Bot 设置”。因此 P0 不把 Bot 当目标。

**歧义确认一句话：** 若老板说的「Matter 自己的 Agent 会话」其实是指成员页里尚未落地的 Bot / Home 会话（而不是 Agent Channel 的 Agent 成员 / Worker Handoff），请一句话纠正；未纠正时本计划按 Agent Channel 的 Agent 成员 / Worker 会话设计。

### 1.1 候选比较

| 候选 | 是什么 | 能否“发任务并执行” | 能否作为“会话”展示 | 结论 |
|---|---|---|---|---|
| **Agent Channel / Handoff / Worker** | `CHN-n` 频道、参与者、`requestHandoff` → `DSP-n`、Worker 租约执行、complete/fail 上报 session | 能；现有 `requestHandoff` / `retry` / `cancel` / `linkIssue` 已具备 | complete/fail 后写 `session_link`，工单「处理会话」现有投影 | **推荐，唯一完整闭环** |
| 工单「处理会话」块 | `IssueSessionsBlock` 读 `matterIssues/getSessions`（`session_link`） | 否；只读、无写入、无排队/处理中状态 | 仅显示已完成/失败后上报的 runtime session 引用 | 作为结果展示点，需补活跃 Handoff 状态 |
| Agent 成员 / Worker presence | 成员页 `kind=agent` 成员、频道角色、`agent_channel_worker` 心跳、`listMemberDirectory` / `listMemberChannels` | 否；只提供目标目录与在线状态 | 否；不是会话 | 作为弹窗目标选择的数据源 |
| Bot / Home 会话 | `@matter/dsh-bots` `BotRegistry` 只读投影（`homeSessionId`、`homeDir`） | 当前不能；插件未落地，无 Matter 写口 | 只读投影字段，无真实数据来源 | P0 不接入；未来插件落地后再评估 |
| DSH `session_link` 投影 | 表 `session_link` 只保存 Worker 上报的 runtime session 引用 | 否；只保存引用，不保存 transcript、不发起 session | 只显示引用信息（sessionId/provider/workerId/handoffId/createdAt） | 作为最终结果投影，不另建会话实体 |

## 2. 目标与非目标

### 2.1 目标

- 在工单列表（全局 `WorkspaceView` 与项目 `ProjectIssueTabs`）行尾、工单详情顶栏、列表右键菜单增加 **「开始 →」** 入口；点击打开 Matter 风格弹窗，选目标 Agent（Worker）→ 服务端把工单发给该 Agent 的 Matter 频道 Handoff。
- 新增**工单级薄封装**：一条原子写入同时完成 request 消息 + `queued` Handoff + `linkedIssueId` + 工单活动/outbox + 幂等键；不新增数据库表，不迁移 schema，不改 Worker 协议，不改 Orca。
- 工单详情「处理会话」块除现有 `session_link` 外，还能展示本次 Handoff 的即时状态（排队中 / 处理中 / 等待重试 / 已完成 / 失败 / 已取消）与错误提示；行尾按钮在存在进行中会话时变为「查看会话 →」。
- 权限清晰：`viewer` 不显示入口且服务端拒绝；`member` 及以上且是该频道可写参与者、对工单有 `issue.write` 时可开始；复用现有权限矩阵与 PAT scope 语义，不新增权限动作。
- 完整保留失败/超时/重试语义：映射现有 Handoff 状态机；在 `matter-server` 内补齐 `ChannelScheduler` 周期回收/放出（当前统一服务未运行它，见 §3.3）；重试沿用现有 `retry` 语义并修正其丢失工单关联的问题。

### 2.2 非目标（明确不做）

- 不创建 Orca 工作树、不调用 Orca CLI / 本地桥、不把 Orca worktree 字段（项目 / 运行于 / 创建来源 / 运行设置命令 / 上级工作区 / 检出方式）搬进 Matter；参考图只借用「行尾入口 + 弹窗 + 高级折叠」的交互骨架。
- 不新建「Agent 会话」表或概念实体；不复刻 transcript；不把频道消息正文写入工单活动、时间线或 outbox。
- 不自动修改工单状态（P0 不回写；完成也不自动改成 `done`/`in_review`）。
- 不改 Worker 协议、Worker 配置格式、Agent Channel 消息/租约/审批语义，不改 `ui-agent-channel` 原生面板的现有交互（只复用其已具备的频道/Handoff 能力）。
- 不把 Bot / Home 会话接进本流程；不新建 Bot 表；不改成员页 Bot 只读投影。
- 不新增 schema 迁移；不新增 V34。仅在存储端口增加只读查询；若未来数据量大再加索引，按 §5.11 的备份流程处理。

## 3. 现状调研（带证据）

### 3.1 生产数据快照（只读，2026-12-25 19:50 CST）

通过只读打开 `~/.dsh-matter-v3/data/matter.sqlite` 与无凭据 HTTP 探测 `http://192.168.3.153:3211/healthz`（返回 `{"ok":true}`；`/matter/auth/me` 与 `/api/v1/agent-channels` 无凭据返回 401，未使用任何凭据）：

| 事实 | 观察结果 | 对设计的影响 |
|---|---|---|
| 工作区与成员 | `default` 工作区：`USR-1 Dylan`（human，owner）、`USR-2 Air OC Viewer`（human，viewer）、`USR-3 linmo`（agent，member） | 当前只有一个 Agent 成员可作为目标 |
| 频道 | `CHN-1 协作频道`（active，owner USR-1，worker USR-3）；`CHN-2 生产验收-2026-12-23 桥 worker 端到端`（active，owner USR-1，worker USR-3） | 现有频道可直接选；没有必须自动建频道的场景，但新成员可能没有可写频道 |
| Handoff 历史 | 共 7 条 DSP：6 completed、1 dead（DSP-5 `ORCA_START_FAILED`）；assignee 全为 USR-3；`DSP-3 → ISS-54`、`DSP-5/6/7 → ISS-55` | 历史走 channel + Handoff + linkIssue 路径 |
| session_link 历史 | 3 条：`ISS-54/DSP-3`、`ISS-55/DSP-6`、`ISS-55/DSP-7`；provider 均为 `orca`、worker 均为 `orca-bridge-worker` | 证明工单关联会话可显示，但全部是历史 Orca 桥样本 |
| Worker 在线 | `agent_channel_worker` 仅 1 行：USR-3 / worker_id `orca-bridge-worker` / runtime `orca`，最后心跳 `2026-12-23 19:49:09`（距查询约 48 小时），60 秒 TTL 下为**离线**；本机 `launchctl` 无 `local.matter.agent-channel.worker.*`，`matter-agent-channel` 目录不存在 | **当前没有在线 Worker**：弹窗必须显示离线警告，开始后排队等待 Worker 上线；真机验收需要另启测试 Worker 或只验排队态 |
| 运行服务 | `com.dylan.matter-server` 进程（pid 9485）监听 `192.168.3.153:3211`，DB 路径 `~/.dsh-matter-v3/data/matter.sqlite`，schema `matter_meta.version = 33` | 部署为单服务单库；无独立 Agent Channel Host 在运行 |
| 审批历史 | 1 条 `APR-1`（CHN-1/DSP-4，approved） | 运行时权限审批在 Agent Channel 面板/领域内；工单侧 P0 只提示去频道面板处理 |
| 历史部署文档 | `docs/cookbook/agent-channel-staged-deployment.md` 记录过 `oc-air`（OpenCode ACP）与 `dsh-mini`（DSH ACP）两 Worker 配置和验收 | 当前生产 DB 已不是该状态（只剩 linmo/orca-bridge-worker）；计划不假设 dsh-mini/oc-air 在线 |

### 3.2 Matter 工单侧现状

| 位置 | 现状 | 证据 |
|---|---|---|
| 全局工单列表行 | `rowOf` 只生成 `leading/title/trailing`，没有 `row.action`；不传 `action` | `packages/client/ui-matter/src/client/views/WorkspaceView.tsx:182-257`、`:576-600` |
| 项目工单列表行 | 同样没有入口；`rowOf` 只放 priority/id/status/title/trailing | `packages/client/ui-matter/src/client/views/ProjectIssueTabs.tsx:177-202`、`:620-636`；归档项目禁止新建/关联（`:514-517`） |
| 列表右键菜单 | 仅 WorkspaceView 有：打开 / 复制链接 / 复制工单号 / 删除；ProjectIssueTabs 没有右键菜单 | `WorkspaceView.tsx:824-860` |
| 列表模板 `row.action` 结构坑 | `TemplateRow.action` 在 `RowContent` 内渲染，而 `RowContent` 被放进 `RowHit`；`RowHit` 在可点时是原生 `<button>`（`hit="button"`）。在 action 放 `<button>` 会形成嵌套 button 且点击冒泡触发整行/打开工单；列模式 `columns` 分支根本不会渲染 `row.action` | `packages/client/ui-matter/src/client/templates/list-template.tsx:271-272`、`:290-317`、`:337-365`；`.action` 样式 `list-template.module.css:168` |
| 工单详情顶栏 | 共享 `DetailTopBar` 只有 copy/favorite/refresh/menu/delete/back；没有主操作插槽；`IssueDetailTopBar` 是薄包装；项目内打开工单也用 `DetailTopBar` | `packages/client/ui-matter/src/client/views/DetailTopBar.tsx:42-77`、`IssueDetailTopBar.tsx:36-45`、`MatterCentralPage.tsx:378-395`、`:595-604` |
| 处理会话块 | 详情内置块 `sessions`（order 35，group 协作），调用 `source.getIssueSessions(issueId)`；只显示 `session_link`，空态为“暂无处理会话”；不读 Handoff 状态，不订阅 `subscribeChanges` | `packages/client/ui-matter/src/client/detail/session-blocks.tsx:242-310`、`detail/issue-blocks.tsx:12-70` |
| 数据源与 Remote 挂载 | `MatterIssueSource.getIssueSessions?` 可选；`source.ts` 挂载 `matterIssues/matterProjects/matterDocuments/matterReferences/matterIdentity/matterTeams/matterComments/matterEvents`，**没有挂载 `matterChannels`**。Air desktop/web profile 的 `typert-loader.packages` 也只列 project/issue/document/identity/team/comment | `packages/client/ui-matter/src/client/contract/index.ts:369-590`、`source.ts:1-19`、`:557-590`、`~/.dsh/profiles/desktop/cordis.patch.yml` 当前条目 |
| 显示设置 | `DisplayPanel` 的列表选项只有紧凑密度/分组颜色；显示属性只有 labels/due/type/created/updated；`SavedViewConfig.display` 固定字段；没有“显示开始入口”开关 | `packages/client/ui-matter/src/client/views/DisplayPanel.tsx:42-49`、`:172-222`；`packages/client/ui-matter/src/client/views.ts:44-50`；`packages/pm/saved-view/src/index.ts:81-91`、`:433-448` |
| 紧凑属性块 | 详情属性块已有标准/简洁切换（用户设置 `matter.ui-matter.propertiesDisplay`），与列表行/会话块互不冲突 | `packages/client/ui-matter/src/client/detail/DetailPropertiesDisplaySetting.tsx:1-60`、`property-display.tsx`；提交 `5d519a…` / `75abd…` |
| 权限矩阵 | `issue.write`、`channel.post`、`channel.manage` 对 owner/admin/member 允许、viewer 拒绝；`channel.read` 对包括 viewer 全允许；`matterIssues/getSessions` 映射 `resource.view` | `packages/identity/authorize/src/matrix.ts:57-68`、`packages/identity/authorize/src/endpoints.ts:56-71` 与 `:105-138` |
| 端点穷尽门禁 | `auth-host` 与 `matter-server` 测试读取 `@Remote` 声明，新增端点若未加入 `ENDPOINT_ACTIONS` 会失败 | `packages/identity/auth-host/tests/policy.spec.ts:27-31`、`packages/identity/authorize/src/endpoints.ts:1-13` |

### 3.3 Agent Channel / Handoff / session_link 现状与缺口

| 事实 | 证据 | 缺口/设计含义 |
|---|---|---|
| `requestHandoff` 在单事务写 `request` 消息 + `queued` Handoff，支持 `maxAttempts`、`replyToMessageId` | `packages/agent/agent-channel/src/index.ts:1226-1250`、`:931-1002` | 幂等 scope 是 `agent-channel.request:${channelId}:${actorId}`；不含工单 |
| `linkIssue` 只更新 `linkedIssueId` 并写 `handoff/reference-linked`；要求 requester 或频道 owner + `issue.write`；不要求幂等 requestId，重复调用会重复写事件 | `index.ts:1904-1918` | 不能与 `requestHandoff` 原子；若先 request 后 link，存在 Worker 抢先 accept/complete 的时间窗，且 link 失败会留下未关联 Handoff |
| 消息正文 `bodyMd` 上限 65,536 UTF-8 字节 | `index.ts:166`、`:224-230` | 服务端生成工单摘要时需按字节截断，不能让编辑内容超限报错无提示 |
| `complete` / `fail` 仅在 `input.sessionId` 非空且 Handoff 已有 `linkedIssueId` 时插入 `session_link` | `index.ts:1769-1809`（insert 1802-1805）、`:1814-1855`（insert 1847-1850）、`:862-878` | **必须先设置 `linkedIssueId` 再让 Worker 完成**；工单级封装在创建 Handoff 时就带上关联才能消除竞争 |
| `retry` 从原 request 复制 `bodyMd` 新建 Handoff，但**不复制 `linkedIssueId` / `linkedDocumentId`** | `index.ts:1880-1900`（`createHandoff` 调用未传 references） | 失败/死信重试后完成不会写 `session_link`，工单活动也不会出现；需修正或由工单级重试封装复制引用 |
| session_link 表结构 | `storage-sqlite/src/schema.ts:873-885`（V30，`PRIMARY KEY (handoff_id, session_id)`） | 只保存引用，不保存 transcript；不新增表 |
| Handoff 存储查询只有 `getByRequestMessage/listByChannel/listByAssignee/listByStatus/listActive` | `packages/storage/storage/src/channel.ts:105-114`、`storage-sqlite/src/channel.ts:210-221` | 没有按 `linkedIssueId` 查询；工单详情/列表需要新增只读 `listByLinkedIssue(workspaceId, issueId?)`（无 schema 变更） |
| `matter-server` 未运行 `ChannelScheduler` | `grep` 全仓只有 `scripts/agent-channel/host.ts:103` 启动 `createChannelScheduler`；`packages/api/matter-server/src` 无 `recoverExpired`/`releaseDue`/scheduler 调度 | unify server 下过期租约不会被回收，`retry_wait` 不会被放出；**超时状态会永远卡在 leased**，需在 P0 接入 scheduler 周期 tick（不改 schema/协议） |
| 出站事件只含摘要 | `index.ts:995`（queued 仅 messageId 等）、`docs/subsystems/agent-channel.md`「事件仅摘要」 | 新工单活动事件也不能带 `bodyMd`/结果正文 |
| 现有工单活动事件 | `issue/created`、`issue/changed`、`issue/status` 等；`ui-matter/detail/activity-events.ts:294-384` 声明本地事件文案；未知事件回退“记录了一条活动” | `issue/agent-session-started/completed/failed` 需在描述表补 zh/en，否则显示兜底文案 |
| `matterChannels` Remote 已有 34 个方法，包含 `request/linkIssue/cancel/retry/get/list/readMessages` | `packages/api/agent-channel-controller/src/remote.ts:86-269`、README | 可用但 UI 未挂载该 namespace；且缺工单级原子封装与按工单状态读模型 |
| 运行时审批 | 待审批存在 `agent_channel_approval`，owner 在 `ui-agent-channel` 面板处理； `get` 返回 `approvals`，`listAgentSessions` 若需可派生 `pendingApprovalCount` | 从工单侧开始的会话提权仍需到 Agent Channels 面板处理；P0 在工单详情提示待审批数量或文案，P2 再评估内嵌 |

### 3.4 Worker / 运行时现状

- Worker 配置格式：`member.memberId/role`、`baseUrl`、`token`（envVar 或 keychain 引用，禁止字面量）、`runtime`（DSH：`kind=dsh`、`profile=acp`、`cwd`、`permission=deny|allow-once|ask`；OpenCode：`transport=acp|cli`、`cwd`、`permission`、`sessionId` 仅 cli）、`workerId`、`heartbeatMs`、`pollMs`。见 `packages/agent/agent-channel-worker/src/daemon.ts:18-112` 与 `docs/cookbook/agent-channel-staged-deployment.md` 示例。
- 接单循环：`ChannelWorker.runOnce` 读 `inbox` → `accept` → 从 `readMessages` 找到 `requestMessageId` 对应消息 → `runtime.execute({handoff, requestMessage, leaseVersion, signal, heartbeat})` → `complete` 上报 output/usage/sessionId/provider/workerId，异常分类为 WorkerTaskError 后 `fail`。见 `packages/agent/agent-channel-worker/src/index.ts:116-191`。
- **Worker 只收到 `requestMessage.bodyMd` 作为模型提示文本**：ACP runtime 的 `session/prompt` 只发 `task.requestMessage.bodyMd`（`packages/agent/agent-channel-worker/src/acp-runtime.ts:254`）；cwd/profile/permission 固定于 Worker 配置，不在每次 Handoff 变化；Worker 不会主动读工单字段或工单链接文档，除非 prompt 里给出或在 Worker 配置中另外挂 MCP 凭据。因此「任务说明」必须把工单标题/属性/正文/期望产出写进 `bodyMd`。
- Worker 是 Matter 侧 Agent 成员：`registerWorker`/`heartbeatWorker` 以成员身份登记 `agent_channel_worker`，在线判断 `now - lastHeartbeatAt <= 60_000ms`（`index.ts:84`、`:1509-1581`）；成员页 `listMemberDirectory` / `listMemberChannels` 已投影 `worker.online/runtime/lastHeartbeatAt`（`packages/api/identity-controller/src/service.ts:644-706`）。
- 当前生产：唯一 Agent USR-3 注册为 `orca-bridge-worker` runtime `orca`，心跳过期约 48 小时；本机无 Worker 守护进程。`dsh-mini`/`oc-air` 只在历史 cookbook 与旧验收记录中出现，不能作为当前可接单能力。

### 3.5 `ui-agent-channel` 原生面板现状

- `ChannelPanel` 有频道列表、消息流、消息/执行请求切换（`post`/`request`）、Worker 下拉（`data-assignee-select`）、正文 textarea、发送按钮；请求仅发送 `{requestId, channelId, assigneeId, bodyMd}`，没有 `linkIssue`、没有工单预填、没有工单上下文；取消/重试直接调 `matter_channel` 的 `cancel`/`retry`。见 `packages/client/ui-agent-channel/src/client/ChannelPanel.tsx:80-82`、`:483-498`。
- 它是独立 DSH bundle（侧栏 `sidebar.panellist` + `main`），通过 HTTPS GET 读模型、`matter_channel` MCP 与 SSE 工作，**不消费 `matterChannels` Remote**（`packages/client/ui-agent-channel/README.md` 开头与 Known Limitations）。
- 当前 Air desktop/web profile 没有挂载 `matter-agent-channel-controller` 或 `ui-agent-channel` 插件；`ui-matter` 不能假设 `ctx.remote` 有 `matterChannels` namespace。把新方法放在 `matterIssues` 命名空间可复用现有 profile 的 `matter-issue-controller`（remote 模式可直接转发到 `matter-server`），避免额外部署依赖。

### 3.6 是否已有「从工单开始/发给 Agent」入口

- 检索源码与 docs/specs 未发现任何 `startAgentSession` / `getAgentSessions` / 工单行「开始」实现；`WorkspaceView` / `ProjectIssueTabs` 右键菜单也没有相关动作。
- 仅有历史 Orca 桥验收样本通过手动调用 Agent Channel 接口形成 `DSP-3/6/7 → ISS-54/55` 的 `session_link`；这是数据层先例，不是产品入口。
- 旧分支 `Ding1977/issue-start-plan` 的早期实现方向有误，不作为依据；main 已删除旧计划。

## 4. 方案对比与推荐

| 维度 | A：工单级封装（新 `matterIssues/startAgentSession` + `listAgentSessions`，内部复用 Agent Channel/Handoff） | B：前端直接调用现有 `matterChannels/request` + `linkIssue` | C：新建「Agent 会话」概念/表 |
|---|---|---|---|
| 是否原子 | **是**：同一事务创建 request 消息 + Handoff（带 `linkedIssueId`）+ 工单活动 + outbox | 否：request 与 linkIssue 两次事务，Worker 竞态可漏 `session_link`；link 失败留下未关联 Handoff | 可设计但需重做事务/租约/审批 |
| 幂等 | 新 scope `issue-agent-session.start:${issueId}:${actorId}`，重放返回首次结果，不重复消息/事件/活动 | request 按 `channelId+actor`；`linkIssue` 无 requestId，重复调用重复写 `reference-linked` | 需另建幂等键 |
| 工单只读状态 | 新 `listAgentSessions` 直接读 `linkedIssueId` 的 Handoff + `session_link`，能显示 queued/leased/retry_wait/dead | 现有 `matterIssues/getSessions` 只返回 `session_link`，看不到排队/处理中；需额外读 `matterChannels/get`（要求参与者） | 新表投影 |
| UI 接入成本 | 只改 `matterIssues` namespace + `ui-matter` source，不改 DSH profile 挂载；现有 `matter-issue-controller` 已加载 | `ui-matter` 需额外挂载 `matterChannels` Remote；Air desktop/web profile 当前没挂 `matter-agent-channel-controller`，要改部署；且需组合多调用与错误码 | 新 UI + 新 API + 新表全套 |
| 权限/scope | 端点映射 `issue.write`，service 再验 `channel.post`/频道参与者/可写；规则集中 | 各调用分别鉴权；scope 需同时有 `issue.write`+`channel.post`; 容易部分成功 | 需新权限动作/矩阵改动 |
| 数据库 | **无新表、无迁移**；只加存储只读查询（可选索引 deferred） | 无迁移 | 新表/迁移，成本高且与 Handoff 真相重复 |
| 协议/Orca | 不改 Worker 协议、不改 Orca | 同左但可靠性与体验差 | 同左但多余 |

**推荐 A**：在工单领域暴露工单级封装，底层仍是 Agent Channel / Handoff；不新建会话实体、不新增表、不迁移 schema，不复用 Orca 任何运行时。B 只在“临时原型”可接受，不满足幂等/原子/状态可见要求；C 成本高且制造第二份会话/状态真相，排除。

## 5. 推荐方案详细设计

### 5.1 端到端流程

```text
列表行「开始 →」/详情顶栏/右键「开始 Agent 会话…」
  └─ 打开 StartAgentSessionDialog
       ├─ 目标 Agent 列表 = 成员目录中 kind=agent 且是某可写频道非 observer 参与者的人（含在线状态）
       ├─ 频道 = 调用者可写且该 Agent 参与的非存档/非暂停频道（唯一自动带出，多个可选）
       ├─ 任务说明 = 工单摘要预览（服务端生成）+ 可选补充说明（可编辑）
       └─ 提交 startAgentSession({ requestId, issueId, channelId, assigneeId, instructions? })
            └─ 服务端单事务：
                 校验 issue.write + channel.post (+scope)、频道可写参与者、assignee 合法
                 创建 channel_message(kind=request) + agent_channel_handoff(status=queued, linkedIssueId=issueId)
                 写 issue 活动/outbox: issue/agent-session-started（仅 ID 摘要，无正文）
                 幂等缓存 scope issue-agent-session.start:${issueId}:${actorId}
  Worker（外部 runtime，channel.work PAT）
       └─ inbox → accept → ACP session 执行 bodyMd → complete/fail(上报 sessionId)
            └─ 同一事务：Handoff completed/failed/retry_wait/dead
                 linkedIssueId 已存在 ⇒ 写 session_link；写 issue/agent-session-completed|failed（无 result 正文）
  工单详情「处理会话」块 / 列表行状态
       └─ listAgentSessions 返回 Handoff 状态 + session_link；SSE issue/* 事件刷新
```

### 5.2 发给谁：目标 Agent / 频道选择

- **P0 不自动创建频道**。目标来自**调用者已可写的现有频道**（owner 或 worker 参与、频道未 archive、未 paused）+ 频道内 `role != observer` 且 `member.kind=agent` 且 `status=active` 的成员；同时排除 `assigneeId === caller.memberId`（领域也拒绝 requester=assignee）。数据可直接用现有 `matterIdentity/listMemberDirectory`（`channels` + `worker.online/runtime/lastHeartbeatAt`）与 `matterIdentity/listAgentChannels`（调用者在各频道 role/canManage）组合，无需新目标列表端点。
- 选择规则：若某 Agent 只有一个可用频道，自动选中并在弹窗中显示只读频道名；若有多个，显示「工作频道」下拉，默认优先“已有本工单 Handoff 的频道”，其次最近使用/名称排序。没有任何可用 Agent/频道时弹窗显示空态提示“还没有可接单的 Agent：请先在成员页添加 Agent 并加入可写频道，或在 Agent Channels 面板确认 Worker 在线”；提交按钮禁用，不报假成功。
- **离线 Agent 可选**：显示“离线 · 队列等待 Worker 上线”警告（推荐默认允许）；列表排序在线优先。P1 可增加“创建工单专属频道并加入 Agent”作为高级选项（需要 `channel.manage` + `addParticipant`；本版不改领域协议，仅组合现有能力；若要做需另评估幂等与频道归档）。
- 一个工单**允许并列多个 Handoff/会话**（模型天然支持）；P0 列表行在存在进行中（`queued/leased/retry_wait`）会话时主入口变“查看会话 →”，详情内仍提供“开始 →”再开一个（文案可用“再开始一个 →”）。不要求一个工单只能一个会话。

### 5.3 请求正文（任务说明）由谁生成

- **服务端生成默认正文**：新方法在 `IssueService` 侧读取 `IssueRecord`（`tx.issues.get`）与已有字段，组装 Markdown 摘要：
  - 首行 `# {issue.id} · {title}`；
  - 元信息行：工单编号、状态、类型、优先级、负责人（有名字用名字）、项目/里程碑、标签/领域、开始/截止；
  - `## 工单正文`：`issue.md`（无正文写占位；按 UTF-8 字节安全截断，给补充说明与固定模板预留空间，截断处标“正文过长已截断”）；可附带已关联文档的 ID/标题（仅 `IssueDetailDto.links`，P0 可省略或只列 ID/角色）；
  - `## 本次要求`：`instructions`（弹窗可编辑的补充说明/期望产出）；为空时使用默认句：“请阅读以上工单信息并完成它；把结论、改动/产出清单、验证结果和需要我确认的问题作为结果回传。不要修改与本工单无关的内容。”
- 请求 DTO 可选 `bodyMd` 完整覆盖（API/高级测试用；与 `instructions` 互斥；服务端仍强制 65,536 UTF-8 字节上限并 trim 非空校验）；P0 弹窗只暴露 `instructions`，不暴露任意整段覆盖，防止用户误删工单信息。
- 落库位置：`channel_message(kind=request, bodyMd)` 正常消息；`git`/outbox/工单活动只写摘要 IDs/状态，绝不写 `bodyMd` 或 result 正文；`session_link` 只保存 session 引用。`bodyMd` 不落 outbox、不写工单活动、不写 webhook（webhook 只收摘要事件）。

### 5.4 接口契约与 DTO

新增在 `matterIssues` 命名空间（不挂 `matterChannels`；DSH 远程模式经 `IssueRemoteBackend` 转发到 `matter-server`）：

```ts ignore-check
type IssueAgentSessionStatus = "queued" | "leased" | "retry_wait" | "completed" | "failed" | "dead" | "canceled"

interface StartAgentSessionRequest {
  readonly requestId: string
  readonly issueId: string
  readonly channelId: string
  readonly assigneeId: string
  /** 可选补充说明/期望产出；服务端与工单摘要拼成最终 bodyMd。 */
  readonly instructions?: string
  /** 可选完整正文覆盖（与 instructions 互斥）；仍受 65,536 UTF-8 字节上限。 */
  readonly bodyMd?: string
  /** 可选 1..20；省略使用频道 policy.maxAttempts。 */
  readonly maxAttempts?: number
}

interface StartAgentSessionResult {
  readonly issueId: string
  readonly channelId: string
  readonly handoffId: string
  readonly requestMessageId: string
  readonly assigneeId: string
  readonly requesterId: string
  readonly status: IssueAgentSessionStatus
  readonly attemptCount: number
  readonly maxAttempts: number
  readonly linkedIssueId: string
  readonly createdAt: number
}

interface IssueAgentSessionDto {
  readonly issueId: string
  readonly handoffId: string
  readonly channelId: string
  readonly requestMessageId: string
  readonly assigneeId: string
  readonly requesterId: string
  readonly status: IssueAgentSessionStatus
  readonly attemptCount: number
  readonly maxAttempts: number
  readonly linkedIssueId: string
  readonly linkedDocumentId?: string
  readonly resultMessageId?: string
  readonly errorCode?: string
  readonly errorMessage?: string
  readonly availableAt?: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly terminalAt?: number
  /** 从 session_link 汇总的 Worker 上报会话（0..n 个，通常 0/1）。 */
  readonly sessions: readonly {
    readonly sessionId: string
    readonly provider: string
    readonly workerId: string
    readonly createdAt: number
  }[]
  /** Worker presence 快照（60s TTL）；仅用于 UI 提示，不是权限。 */
  readonly workerOnline: boolean
  readonly workerRuntime?: string
  readonly pendingApprovalCount: number
}

interface ListAgentSessionsOptions {
  /** 只查这些工单；省略则查调用者可见的全部工单，按 updatedAt 倒序截断最多 200 条。 */
  readonly issueIds?: readonly string[]
}

interface RetryAgentSessionRequest { // P1
  readonly requestId: string
  readonly handoffId: string
  readonly instructions?: string
}

interface CancelAgentSessionRequest { // P1
  readonly requestId: string
  readonly handoffId: string
}
```

端点与动作：

| 端点（`@Remote`） | `ENDPOINT_ACTIONS` | 端内额外判定 | 说明 |
|---|---|---|---|
| `matterIssues/startAgentSession(request)` | `issue.write` | `channel.post`（按 role + 非空 scopes 再判 `decideRequest`）；频道可写参与者（owner/worker，频道非 archived/paused）；assignee 为频道 participant 且非 observer；assignee != caller；工单存在且可见；`issue.write` 角色判定沿用 matrix | P0 核心写入；返回 `StartAgentSessionResult`；幂等 scope `issue-agent-session.start:${issueId}:${actorId}` |
| `matterIssues/listAgentSessions(options?)` | `resource.view` | 只返回调用者可见工单（沿用 `IssueService.visibleIssue` 的团队可见规则）；只暴露工单关联 Handoff 的元数据，不含消息正文/结果正文；`pendingApprovalCount` 只计数 | P0 只读；服务端可读取 `tx.channelHandoffs.listByLinkedIssue` 与 `sessionLink` / `worker` / approvals |
| `matterIssues/retryAgentSession(request)` | `issue.write` | `channel.post` + requester/owner（复用 domain retry 规则）；仅 `failed/dead` 可重试；复制 `linkedIssueId`/`linkedDocumentId`；新 requestId 幂等 scope `issue-agent-session.retry:${handoffId}:${actorId}` | P1；UI 失败/死信重试；不复活旧 Handoff |
| `matterIssues/cancelAgentSession(request)` | `issue.write` | `channel.read` + requester/owner；仅非终态；走 domain cancel，写 `issue/agent-session-canceled` | P1；P0 可先不做取消按钮 |

领域/存储变更（无 schema）：

- `@matter/agent-channel`：新增 `requestIssueHandoff(actor, input)`（事务内完成权限、频道/assignee 校验、`createHandoff` 同时带 `linkedIssueId`、写工单活动/outbox、幂等缓存）；扩展 `complete/fail`（linkedIssueId 时写工单终态活动）、`retry`（复制引用）、`linkIssue` 保持不变；`createHandoff` 支持可选 `linkedIssueId/linkedDocumentId` 初值。`ActorContext` 由成员角色构造 `{ kind: "member", actorId, workspaceId }`。
- `@matter/storage` + `@matter/storage-sqlite`：`ChannelHandoffStore.listByLinkedIssue(workspaceId, issueId?)`（SQL 按 `workspace_id`/`linked_issue_id` 查，可选 `limit`），不改表结构；`session-links.ts` 已有 `listByIssue`；approval store 已有按频道列审批，可按 linked handoff 过滤。
- `@matter/issue-controller`：DTO、`IssueService` 新方法（调用 channel 领域方法，需新增依赖 `@matter/agent-channel`，无环：agent-channel 只依赖 `@matter/issue` 领域包）、`IssueRemoteService` 新 `@Remote`、`IssueRemoteBackend` HTTP 转发、`IssueCaller` 增加可选 `role`/`scopes`（`host.ts` 从 principal 保留 role/scopes；standalone `callerOf` 传 scopes）；`generate:typert` 重新生成 `lib/typert.*`；`errors.ts` 映射 `ChannelError` 为 `issue/agent-session-failed` 并带 `details.domainCode`（否则 DSH Remote/standalone 会变成 http/internal/未映射错误）。
- `@matter/authorize`：`endpoints.ts` 加 4 条映射（由端点穷尽测试校验）；不新增 matrix action。
- `@matter/matter-server`：`routes.ts` 加 `matterIssues/startAgentSession`、`listAgentSessions`（及 P1 retry/cancel）与 schema 校验；`errors.ts` 映射；**新增 `ChannelScheduler` 周期 tick**（例如 1000ms 或 5000ms，启动创建、关闭停止、`unref()`；依次 `recoverExpired`/`releaseDue`；错误只记录不崩溃）。`matterChannels` 现有路由不动。
- `@matter/ui-matter`：`contract/index.ts` 增加 DTO 与可选方法 `startAgentSession?` / `listAgentSessions?` / `retryAgentSession?` / `cancelAgentSession?`；`source.ts` 新增 `MatterIssuesNamespace` 方法声明、`createClientDataSource` 转发、`createMatterSource` remote 调用与 `depend(...)`/缓存/transport switch；`source.ts` 不新增 `matterChannels` 挂载。

### 5.5 权限与 PAT scope

| 调用者 | UI 入口 | 服务端行为 |
|---|---|---|
| viewer | 不显示「开始 →」/右键项（`whoami.role === "viewer"` 或 `source.startAgentSession` 缺失）；详情块可只读看关联状态（若允许 `resource.view`） | `issue.write` / `channel.post` 均拒绝（`remote-access/denied` 或 `issue/agent-session-failed`，先后端为准） |
| member/admin/owner | 显示入口（若 source 提供且不是归档项目） | `issue.write` + `channel.post` 按 role+scopes 通过后，还要求调用者是该频道可写参与者（owner/worker），assignee 是频道非 observer 参与者且与调用者不同；频道未 paused/archived |
| 非频道参与者 / observer 调用者 | 弹窗目标列表可能为空或只显示可写频道；不显示不可写频道 | 领域 `writableParticipant` / `requestHandoff` 拒绝（`channel/forbidden` / `channel/invalid-request`） |
| Agent 成员 | 同 member（成员种类不参与授权） | 同 member；Agent 不能把 Handoff 发给自己（requester != assignee） |
| PAT 非空 scopes | 按 `whoami.scopes` 可隐藏/提示；后端最终判定 | `startAgentSession` 需要 `issue.write` + `channel.post`（P1 建频道还要 `channel.manage`）；`listAgentSessions` 需要 `resource.view`；空 scopes 与 session cookie 沿用角色全权；`channel.work` 能力 PAT 不授予业务端点 |
| Worker `channel.work` PAT | 不适用 | 仍只走 `/api/v1/agent-worker`，不能调新端点 |

不新增 `AuthorizationAction` 或 matrix 列；现有 `issue.write` / `channel.post` 对 member+ 同权、viewer 拒绝，正好符合“member 及以上可开始”。端点动作映射到 `issue.write` 后，服务内显式再判 `channel.post`（含 scope），避免“只拿 issue.write scope 却绕过频道写权限”。

### 5.6 工单活动、回写与刷新

| 事件名 | 触发 | payload（仅摘要，无正文） | 可见性/渲染 |
|---|---|---|---|
| `issue/agent-session-started` | `requestIssueHandoff` 事务内创建成功 | `{ issueId, channelId, handoffId, messageId, assigneeId, requesterId, maxAttempts }` | 工单 `resource.view` 可见（因 issue 实体事件；`issue` 实体事件不受频道过滤）；`activity-events.ts` 新增 descriptor（zh：“开始会给 Agent 处理”/可带 Agent 名；en） |
| `issue/agent-session-completed` | `complete` 且 `linkedIssueId` 存在 | `{ issueId, channelId, handoffId, resultMessageId, sessionId?, provider?, workerId? }`（不含 result `bodyMd`） | 同上；描述“Agent 已完成处理，查看处理会话” |
| `issue/agent-session-failed` | `fail` 终态 `failed`/`dead` 且 `linkedIssueId` 存在；`recoverExpired` 到 `dead` 时也写；`errorCode` 只带稳定码，不带可能含路径的 `errorMessage` | `{ issueId, channelId, handoffId, status, errorCode }` | 同上；描述“Agent 处理失败” |
| `issue/agent-session-retried`（P1） | `retryAgentSession` 新 Handoff 创建 | `{ issueId, channelId, handoffId, previousHandoffId }` | 同上 |
| `issue/agent-session-canceled`（P1） | `cancelAgentSession` 取消成功 | `{ issueId, channelId, handoffId }` | 同上 |

- outbox 同时追加同类型事件（`entityKind: "issue"`, `entityId: issueId`, `actorId`, `at`, `payload`），SSE 按现有规则发给所有可见 issue 的客户端；因此列表/详情/活动块无需轮询。`issue/agent-session-started` 不改变 `issue` 的 `rev`，payload 含新的 `handoffId` 仅用于失效与活动展示。
- 现有 `handoff/queued|leased|completed|...` 事件仍由频道域发出，只对频道参与者可见（`realtime-controller/src/service.ts:44-70`），不会被非参与者看到细节；工单侧公开的只是上表摘要。
- **不回写工单状态**：开始不自动设为 `in_progress`，完成也不自动设为 `done/in_review`；`linkedIssueId` 不复制标题/状态/正文（沿用 `docs/subsystems/agent-channel.md`“只保存显式引用”）。P1 如需可加弹窗高级项“开始后设为进行中”（默认关），由服务端在同一事务/后续显式调用 `setStatus`，但不做完成自动回写。
- `IssueSessionsBlock` 刷新：扩展为消费 `listAgentSessions`（若 source 提供）并在 effect 内 `source.subscribeChanges` 监听 `issue` 匹配 `issueId` / `reset` 时重读；仍兼容只提供 `getIssueSessions` 的样例/旧源。活动块 `IssueActivityBlock` 已监听 issue 事件，会显示新活动卡。

### 5.7 幂等、失败、超时与状态映射

- **幂等**：弹窗打开时生成一次 `requestId`（沿用 `IssueCreateDialog.newRequestId` 模式），提交失败/重试复用同一 `requestId`；服务端在事务内查 `idempotency` scope `issue-agent-session.start:${issueId}:${actorId}`，命中直接返回首次 `StartAgentSessionResult`，不重复创建消息/Handoff/活动/outbox。用户换新 `requestId` 再点“开始”视为再开一个会话（符合允许多个 Handoff 的推荐）。每次 `requestRetry` 使用新 requestId，旧 Handoff 审计保留。
- **状态映射（中文/英文/提示）**：

| Handoff 状态 | 工单侧标签 zh / en | tone | 提示与操作 |
|---|---|---|---|
| `queued` | 排队中 / Queued（Worker 离线时“等待 Agent 上线 / Waiting for agent”） | neutral / warning if offline | 说明“请求已排队，Worker 上线后接单”；P1 可取消 |
| `leased` | 处理中 / Running | business | 显示当前租约/尝试；等待完成；审批 pending 时提示到 Agent Channels 面板处理（P0 只提示数量） |
| `retry_wait` | 等待重试 / Retrying soon | warning | 显示 `availableAt` 时间；自动由 scheduler 放回 queued；不手动重复点 |
| `completed` | 已完成 / Completed | success | 显示 Worker 上报的 sessionId/provider/workerId；处理会话块可见 |
| `failed` | 失败 / Failed | danger | 显示稳定 `errorCode`（不展示未清洗的 errorMessage 原文，可显示简短说明）；P1 提供“重试” |
| `dead` | 未完成 / Failed permanently | danger | 说明尝试耗尽或租约过期；P1 提供“重试（新建请求）” |
| `canceled` | 已取消 / Canceled | muted | 旧请求保留审计；P1 可重新开始 |

- **超时/租约**：`matter-server` 接入 `ChannelScheduler.tick`（§5.4）后，`recoverExpired` 在租约到期时把 `leased` 按 `maxAttempts` 转为 `retry_wait` 或 `dead`（`index.ts:1984-2007`），`releaseDue` 把到期 `retry_wait` 放回 `queued`（`:1970-1983`）；必须同时在 linkedIssueId 时写 `issue/agent-session-failed`（或重试后再次 queued 不重复 started；只在 terminal failed/dead 写 failure）。接 scheduler 前，生产 `leased` 会永久卡住，不能上线“处理中”承诺，故 Scheduler 是 P0 前置。
- **重试策略**：自动重试由 `maxAttempts` + `retry_wait` 状态机处理，不需要用户操作；手动重试（P1）走 `retryAgentSession` → 领域 `retry` 创建**新的 request 消息 + 新 Handoff**（不复活旧 Handoff，保留旧审计），并复制 `linkedIssueId/linkedDocumentId`（修正当前 `retry` 丢关联）。只允许 `failed/dead`；`canceled` 不允许 retry，应重新开始。
- **无人接单**：请求保持 `queued`，不会自动失败；弹窗/行状态提示 Worker 离线；若频道 paused/archived 或调用者非参与者，提交即返回明确错误（不创建 Handoff）。当前生产 Worker 离线，真机验收只能验证 queued 与状态展示，完整完成路径需另启测试 Worker 或使用隔离 fixture（见 §5.10）。

### 5.8 交互与弹窗（参考图 2 入口 + 参考图 1 弹窗骨架）

- **列表两处行尾入口**：
  - 先在 `ListTemplate` 修复 `row.action` 结构：把 action 移出 `RowHit`（`Row` 渲染 `<RowCheckbox/><RowHit .../><span className={css.action}>{row.action}</span>`），`RowHit` 保持 flex:1，列模式表头/行同样预留 action 槽或保持 columns 行不传 action；现有所有 `ListTemplate` 调用者没有使用 `row.action`（检索仅模板自身），回归风险低但需加嵌套按钮测试。
  - `WorkspaceView` 与 `ProjectIssueTabs` 的 `rowOf` 增加 `action`：满足条件时渲染一个真正的 `<button type="button" className={...} data-issue-start={issue.id}>`（或 active 时 `查看会话 →`）。点击不触发 `onRowClick`（因在 hit 外）；aria-label 带工单号；按钮高度 compact 24 / normal 28，触屏 36px，focus ring 用 DSH token；无权限/无 source/归档项目不渲染。按钮文案：无进行中会话 `开始 →`；存在 `queued/leased/retry_wait` 时 `处理中 · 查看会话 →` 或 `查看会话 →`（推荐保留细状态点/aria 描述，视觉简洁用 `查看会话 →`，`title`/状态点给状态）；存在完成/失败历史但无进行中时仍 `开始 →`，历史在详情看。`BoardView`/时间轴卡片 P1 再加（不阻塞 P0）。
  - 右键菜单：`WorkspaceView` 现有菜单在“打开工单”之后插入“开始 Agent 会话…”（按 `canStart` 显示；若 active 可显示“查看处理会话”）；`ProjectIssueTabs` 目前无右键菜单，P1 补同款，P0 可仅行尾按钮。
- **详情顶栏主按钮**：给 `DetailTopBar` 增加可选 `primaryAction?: { readonly id: string; readonly label: string; readonly icon?: ReactNode; readonly disabled?: boolean; readonly title?: string; readonly onClick: () => void; readonly attrs?: Record<string, string> }`，渲染在右侧图标组前（`data-matter-detail-primary-action`）；`IssueDetailTopBar` 与项目内工单详情 `DetailTopBar` 都传入“开始 →”。样式用 DSH button primary token / 与弹窗主按钮一致；窄容器 `@container matter-page (max-width:480px)` 保留按钮文字不换行，必要时 `crumbTitle` 缩短。点击打开弹窗（与列表共用 `StartAgentSessionDialog` 状态）。
- **弹窗 `StartAgentSessionDialog`**（参考图 1 的“标题 + 字段 + 高级折叠 + 底部主按钮”，但字段按 Matter 实际能力替换，**不照搬 Orca worktree 字段**）：
  - 标题：zh「开始 Agent 会话」/ en「Start agent session」；右上关闭 X；点击遮罩或 Esc（非忙碌）关闭；焦点陷阱、`role="dialog" aria-modal="true"`，使用现有 DSH modal 样式（`form-dialog.module.css` / `issue-create.module.css` 的 mask/layer-2/prominent elevation 体系）。
  - 主字段（始终显示）：
    1. **目标 Agent**：单选下拉（或选项卡片）：显示 Agent 名称 + 小 Agent 徽章 + 在线/离线点 + runtime/频道摘要；默认选中唯一在线候选或第一个候选；离线选项保留并显示警告；无候选时整块空态说明与禁用提交。
    2. **工作频道**：仅当该 Agent 有多个调用者可写频道时显示下拉；唯一时以只读字段显示频道名；无候选时与目标空态合并；不出现频道 ID 作为主标签（ID 可放 title）。
    3. **任务说明**：上方只读摘要条（工单编号 + 标题 + 状态/优先级/负责人摘要），下方 textarea「补充说明与期望产出（可选）」，placeholder“例如：先给方案再改代码；只读分析即可…”；说明“会与工单标题、属性、正文一起发给 Agent，可留空”。不把整段工单正文作为可编辑框（P0 控制风险）。
  - **高级（折叠，默认收起，参考图 1「高级」区）**：只放真实有效的选项：
    - 重试上限：可选数字 1..20，默认留空=跟随频道策略（placeholder「跟随频道策略」）；
    - 显示「请求将发往频道 #<name>，由 Agent <name> 执行；当前策略 lease/maxAttempts 取频道设置」说明；不添加 Orca 的“运行设置命令、等待设置完成、上级工作区、检出方式”等无效字段。
  - 底部：左侧可放“发送后到工单详情查看处理会话”一句提示（不设“创建更多”开关）；右侧「取消」与主按钮「开始」；主按钮快捷键 `⌘↵`（macOS）/ `Ctrl↵`（其他），textarea 内普通 Enter 换行；忙碌时按钮禁用显示“正在开始…”，Esc/遮罩不可关闭；错误显示在 footer 上方 `role="alert"`（保留用户输入，重试复用同一 requestId）。
  - 成功后：关闭弹窗；在发起页面显示短暂 `role="status"` 提示「已发给 <Agent> · <HandoffId>」；列表/详情通过 issue 活动事件刷新状态；若从列表发起且进入 active，行尾变「查看会话 →」；「查看会话」打开该工单详情（P0 不做跨插件跳转到 Agent Channels 面板，P2 评估带 channelId 的深链）。
- **详情「处理会话」块**：扩充现有 `IssueSessionsBlock`（保留 `detailTabSessions` 标题、`issueSessionsEmpty` 与现有 `data-issue-session` 锚点）：上方列出本工单全部 Handoff 状态行（`data-issue-agent-session={handoffId}`，状态 chip、Agent 名/workerId、频道名、尝试次数、时间、错误码；active 行可显示“等待 Worker 上线”/审批 pending 提示）；下方列出 `session_link` 的 runtime 会话（保留 sessionId/provider/workerId/handoffId/createdAt 现有格式，并加“查看评审/时间线”入口只在 sample source 有数据时显示，不做假按钮）。空态仅在两者都为空时显示“暂无处理会话”。如果 source 不提供 `listAgentSessions`、仅提供 `getIssueSessions`，保持原行为（兼容样例/旧测试）。
- **显示设置**：P0 入口默认显示且无开关（只要有权限且数据源支持）；P1 在 `DisplayPanel` 的“显示属性”或列表选项增加开关「显示「开始 →」入口」默认开，保存在 `IssueViewConfig` + `SavedViewConfig.display.startAction`（需同步 `saved-view` `validateDisplay` 接受该 boolean；不改 schema，只改 JSON 配置；重置显示恢复默认 true）。
- **响应式/移动端**：弹窗 `width:min(520px, 100%)`，390px 视口下 `calc(100vw - 32px)` 且 `max-height: calc(100dvh - 32px)` 内部滚动；触控目标最小 36px；列表模板 `@container matter-list (max-width:440px)` 保持 action 在标题行右侧，不隐藏、不挤掉标题；极窄时允许 trailing 换行但 action 保留首行；ctx menu 触屏长按 P1（现有 ContextMenu 仅右键/键盘，不在 P0 强行改）。

### 5.9 文案清单（zh / en 成对，全部经 `t()`）

| key（建议） | zh | en |
|---|---|---|
| `agentSessionStart` | 开始 → | Start → |
| `agentSessionView` | 查看会话 → | View sessions → |
| `agentSessionRunning` | 处理中 · 查看会话 → | Running · View sessions → |
| `agentSessionDialogTitle` | 开始 Agent 会话 | Start agent session |
| `agentSessionDialogHint` | 把工单发给 Matter Agent，由它在频道里接单执行。 | Send this issue to a Matter agent to claim and work on in its channel. |
| `agentSessionTargetLabel` | 目标 Agent | Agent |
| `agentSessionTargetPlaceholder` | 选择 Agent | Select an agent |
| `agentSessionChannelLabel` | 工作频道 | Channel |
| `agentSessionOnline` | 在线 | Online |
| `agentSessionOffline` | 离线 | Offline |
| `agentSessionOfflineWarning` | 该 Agent 当前离线；请求会排队，等 Worker 上线后接单。 | This agent is offline; the request will queue until its worker comes online. |
| `agentSessionNoTargets` | 还没有可接单的 Agent；请先在成员页添加 Agent 并加入你可写的频道。 | No agent can take work yet; add an agent and a channel you can write to first. |
| `agentSessionInstructionsLabel` | 补充说明与期望产出（可选） | Additional instructions (optional) |
| `agentSessionInstructionsPlaceholder` | 例如：先给方案再改代码；只读分析即可… | e.g. plan first, then code; read-only analysis is fine… |
| `agentSessionSummaryHint` | 会与工单标题、属性、正文一起发给 Agent，可留空。 | Sent together with the issue title, properties and body; leave blank for defaults. |
| `agentSessionAdvanced` | 高级 | Advanced |
| `agentSessionMaxAttempts` | 重试上限 | Max attempts |
| `agentSessionMaxAttemptsPlaceholder` | 跟随频道策略 | Use channel policy |
| `agentSessionSubmit` | 开始 | Start |
| `agentSessionStarting` | 正在开始… | Starting… |
| `agentSessionStartedNotice` | 已发给 {agent} · {handoff} | Sent to {agent} · {handoff} |
| `agentSessionStatusQueued` | 排队中 | Queued |
| `agentSessionStatusWaitingWorker` | 等待 Agent 上线 | Waiting for agent |
| `agentSessionStatusLeased` | 处理中 | Running |
| `agentSessionStatusRetryWait` | 等待重试 | Retrying soon |
| `agentSessionStatusCompleted` | 已完成 | Completed |
| `agentSessionStatusFailed` | 失败 | Failed |
| `agentSessionStatusDead` | 未完成 | Failed permanently |
| `agentSessionStatusCanceled` | 已取消 | Canceled |
| `activityAgentSessionStarted` | 开始交给 Agent 处理 | started an agent session |
| `activityAgentSessionCompleted` | Agent 已完成处理 | finished the agent session |
| `activityAgentSessionFailed` | Agent 处理失败 | agent session failed |
| `issueAgentSessionsEmpty` | 暂无处理会话 | No agent sessions yet |

（实现时以 `locale.ts` 的 `zh` / `en` 两处成对添加为准；不得在 JSX 硬编码中英文。）

### 5.10 分期与工作量估算

| 期 | 交付 | 估算（人日，含测试） |
|---|---|---|
| **P0 核心**（推荐先做） | 后端：`write` 领域组合方法 + `listByLinkedIssue` 只读查询 + `complete/fail/retry` 工单活动与引用保留 + `matterIssues/startAgentSession` / `matterIssues/listAgentSessions`（DTO/typert/auth/standalone）+ `matter-server` scheduler tick + 错误映射；前端：弹窗、列表两处行尾按钮、`ListTemplate` action 外移、详情顶栏主按钮、`IssueSessionsBlock` 活跃状态+session 合并、右键菜单项、locale/CSS/响应式、source 端口；测试与真机排队态验收 | 后端 2.5–3.5；前端 2.5–3.5；测试/联调/验收 1.5–2 → **合计约 7–9 人日** |
| **P1 体验完善** | 失败/死信/取消的 `retryAgentSession` / `cancelAgentSession` 端点与按钮；显示设置开关（SavedViewConfig.display）；行/详情筛选、审批 pending 数量提示/跳转说明；ProjectIssueTabs 右键菜单；`ui-agent-channel` 与工单互链（channelId 深链/或 native panel 提示）；列表看板/时间轴入口评估；审计/指标小补 | **约 3–5 人日** |
| **P2 扩展** | 工单专属频道自动创建/复用（需 `channel.manage` + addParticipant 幂等设计）；运行时审批在工单详情内嵌或跳转审批；BotRegistry 投影接入（等 `@matter/dsh-bots` 落地）后的 Bot 目标；多 Agent/技能/模型选择、通知（邮件/Slack）等产品化 | **约 5–8 人日，依赖外部插件与产品决策** |

### 5.11 测试、真机验收、部署重建重启

**自动化测试（P0 实现单据必须覆盖）**

- 领域：`requestIssueHandoff` 同事务生成 `request` 消息 + `queued` Handoff，且 `linkedIssueId` 创建即存在；幂等重放同 `requestId` 不产生第二条消息/Handoff/活动；viewer/非参与者/observer assignee/assignee=caller/paused/archived 被拒；`complete/fail` 上报 `sessionId` 后 `session_link` 出现（证明不再竞争）；`retry` 复制 `linkedIssueId`；工单活动/outbox 类型与 payload 不含正文/结果原文；`recoverExpired` 到 `failed/dead` 也写工单失败事件（且不重复写）。
- 存储：`listByLinkedIssue` 契约测试；无 schema 版本变化（仍 33）。
- 控制器/HTTP：`@Remote` 新方法出现在 `auth-host` 端点穷尽测试与 `matter-server` 端点 parity 测试；`matterIssues` 的 standalone 路由、remote-backend 转发、错误码映射（ChannelError → `issue/agent-session-failed`）；PAT scope 组合（缺 `channel.post` 拒绝、缺 `issue.write` 拒绝、viewer 拒绝）；`generate:typert` 生成物新鲜；scheduler 在 server 启动/关闭测试中执行 tick（使用可注入 now/clock 或 fake timer）。
- 前端 `ui-matter`：列表 `row.action` 在 `RowHit` 外且点击不触发 `onRowClick`（检查无 button 嵌套）；`WorkspaceView` / `ProjectIssueTabs` 有/无进行中会话两种标签；弹窗字段默认值、离线警告、无目标空态、高级折叠、⌘/Ctrl↵ 提交、busy/错误/重试复用 requestId、成功关闭与提示；viewer/无 source 隐藏；详情顶栏主按钮；`IssueSessionsBlock` 兼容旧 `getIssueSessions` 与新 `listAgentSessions`、状态映射与订阅刷新；locale zh/en 键齐全；修改现有 `sessions-block.interactive.spec.tsx` 断言只做兼容扩展不删旧断言。

**真机验收（实现落地后，本计划不执行）**

1. 在实现 worktree 构建并通过门禁后，按下方部署步骤更新 mini 服务与 Air DSH 面板；先备份生产 DB（虽然无迁移，`sqlite3 … ".backup …"` 或 `MatterDb.backup`）。
2. 用生产当前数据验证：viewer（USR-2 角色）看不到「开始 →」/不可调用（返回拒绝）；owner USR-1 在 `ISS-55` 打开弹窗看到目标 `linmo`、频道 CHN-1/CHN-2 与离线警告（当前心跳过期）；提交后 `agent_channel_handoff` 新增 `queued` + `linkedIssueId=ISS-55`，工单活动出现 `issue/agent-session-started`，详情「处理会话」显示排队中/等待 Agent 上线；`session_link` 此时不新增（正确）。
3. 无在线 Worker 时如实验收排队态与离线提示；**完整完成路径**需在获得老板允许后启动/配置测试 Worker（可复用隔离测试库或现有 dsh-mini/oc-air 配置模式），完成一条测试 Handoff，验证结果消息出现、`session_link` 新增并显示在「处理会话」、活动出现 `issue/agent-session-completed`；再用一次可重试失败样本验证 `failed/retry_wait/dead` 状态与（P1）重试。不得把 fixture/模拟结果冒充真实 Worker 完成。
4. 真机目视：浅/深色、窄宽 390px、弹窗焦点陷阱与 Escape/⌘↵、列表行按钮与行点击不冲突、项目/全局列表与详情顶栏一致；截图留档。

**部署、重建、重启（实现落地后，本计划只记录，不执行）**

- 构建：因 `@matter/issue-controller` 新增依赖 `@matter/agent-channel`（仅当实现选择该依赖），先 `pnpm install` 更新锁文件；再 `pnpm --filter @matter/agent-channel --filter @matter/storage-sqlite --filter @matter/issue-controller --filter @matter/matter-server --filter @matter/ui-matter build`（`issue-controller` 的 build 脚本会跑 `generate-typert`；确保 `lib/typert.*` 新产物进入仓库约定位置）；按需跑 `pnpm --filter @matter/agent-channel-controller build`（若错误映射用到）与 `pnpm run check:docs` / `pnpm run typecheck` 等仓库门禁。
- 重启服务：生产 mini `com.dylan.matter-server` launchd 指向 `/Users/dylan/projects/matter-v3/packages/api/matter-server/lib/cli.js` 与 `~/.dsh-matter-v3/data/matter.sqlite`；合入 main 并构建后 `launchctl kickstart -k gui/$(id -u)/com.dylan.matter-server`，检查 `/healthz` 与 `lsof -nP -iTCP:3211`；服务单写者锁不变。无 schema 迁移（仍 v33），启动不会写 `matter-pre-migration-*.bak`；如果未来加 V34 索引迁移，storage 会在启动时自动生成 `matter-pre-migration-v33-<stamp>.bak`，需先停服务/或预留磁盘并验证后重启，回滚用备份恢复。
- 客户端重建：Air 的 desktop/web profile 用 `link:` 指向 `/Users/dylan/projects/matter-v3/packages/...`，合入 main 后需在 main worktree 构建 `ui-matter`（`lib/client.js`）和 `issue-controller`（`lib/typert.*`），重启 DSH 桌面 App / web profile 让浏览器加载新 bundle；`matter-server` 负责实际 `matterIssues` 端点与新方法。
- 回滚：回退功能提交/恢复旧 UI/服务构建并重启；新方法未改变 schema，旧版本客户端忽略未知方法即可；若测试中产生测试 Handoff 可在测试频道取消/归档或从备份恢复测试库（生产真实工单数据不随意删）。

### 5.12 风险与未关闭问题

- **当前生产没有在线 Worker**（心跳过期 48h，无 worker 守护）：开始后只会排队；若上线时说“开始即可跑”，用户会失望。必须在弹窗与行态显式显示离线警告，并如实验收排队态；完整验收依赖另启 Worker。
- **`matter-server` 未运行 ChannelScheduler**：若不随 P0 接入，租约到期不会回收，`处理中` 会永久卡住；接入时注意单写者/事务和关闭清理，不改 Worker 协议。
- **`retry` 缺引用复制**：不修则重试后的完成不会写 `session_link` 与工单活动；P0 必须修域内 `retry` 或在工单级重试封装中复制引用，并补测试。
- **`linkIssue` 无幂等且非原子**：选择方案 A 后避免前端两步调用；若保留旧 `matterChannels/request+linkIssue` 组合，必须文档标为不完整能力，不用于新入口。
- **列表模板结构变更影响 4+ 列表页**：`ListTemplate` action 外移会动 WorkspaceView/ProjectIssueTabs/ProjectsSection/DocumentsSection；虽然目前没有调用方使用 `row.action`，仍要回归所有列表与列模式/窄屏/键盘焦点测试。
- **DSH profile 未挂 agent-channel-controller**：选择在 `matterIssues` 新增方法避免额外部署；若后续决定改在 `matterChannels`，必须同步 Air desktop/web profile、typert-loader 与远程 mode 转发，成本明显更高。
- **权限与 scope 细节**：`IssueCaller` 目前未携带 role/scopes（`service.ts:69-74`、`host.ts` resolver 仅 actor）；实现必须扩展并在 standalone/DSH 两条路径都保留 scopes，否则 `channel.post` scope 收窄会失效或绕过。
- **活动事件/隐私**：`issue/agent-session-*` 事件会发给所有 issue reader；payload 只能含 IDs/status/errorCode，不能带 request body、result body、未清洗的 errorMessage（可能含本地路径/命令）。频道消息/结果正文仍只在频道参与者可见。
- **运行时审批**：Worker `permission:ask` 时审批弹窗仍在 `ui-agent-channel`，工单侧只是提示；若老板要求工单详情内直接审批，需要 P2 设计并扩展 API/权限，不宜塞进 P0。
- **性能**：`listAgentSessions` 无 `linked_issue_id` 索引，开始时全表扫；当前 Handoff 数量极少（7 条）可接受，P1 观察后若增长再评估 V34 部分索引迁移（自动备份流程见 §5.11）。
- **文档与事实漂移**：`docs/cookbook/agent-channel-staged-deployment.md` 的历史频道/Worker 描述与当前生产 DB（2 频道、1 离线 orca Worker）不一致；实现/验收时以当前只读 DB 与服务状态为准，并同步权威 docs（`docs/subsystems/agent-channel.md`、`standalone-server.md`、相关 README）到新方法。

## 6. 待老板拍板问题（已给推荐默认）

| # | 问题 | 推荐默认 | 备选/影响 |
|---|---|---|---|
| 1 | 「Matter 自己的 Agent 会话」是否就是 Agent Channel 的 Agent 成员/Worker Handoff，而不是未来 Bot/Home 会话？ | 是（本计划按此设计） | 若是 Bot/Home 需等 `@matter/dsh-bots` 落地，方向完全不同 |
| 2 | 目标是只列**现有可写频道**里的 Agent，还是允许自动创建「工单专属频道」并加入 Agent？ | P0 只列现有可写频道；P1 再加自动建频道 | 自动建频道会多权限（`channel.manage`）与清理/归档策略 |
| 3 | 一个工单是否允许同时有多个进行中 Agent 会话？ | 允许；列表有进行中时入口变「查看会话 →」，详情内可再开一个 | 若不允许需服务端加“单活”约束与提示 |
| 4 | 弹窗任务说明是否允许用户编辑整段正文，还是只编辑“补充说明/期望产出”？ | P0 只支持编辑补充说明；完整覆盖只在 API/高级测试保留 `bodyMd` | 全编辑增加误删工单信息/超限风险 |
| 5 | 开始/完成后是否回写工单状态？ | P0 不回写；P1 可选“开始后设为进行中”默认关 | 完成自动回写会引入状态竞争与产品语义争议 |
| 6 | 权限是否复用 `issue.write` + `channel.post`（不新增动作）？viewer 隐藏入口并拒绝？ | 是；不新增 matrix action；PAT 需同时具备 scopes | 若单独加 `issue.startAgent` 需改矩阵/文档/门禁 |
| 7 | 离线 Agent 是否允许选择？ | 允许，默认排序在线优先并显式警告 | 若只允许在线，Worker 心跳抖动/离线时会导致入口不可用 |
| 8 | 失败/超时重试由谁触发？ | 自动重试走 `maxAttempts/retry_wait`；手动重试 P1 走 `retryAgentSession`（新请求，保留旧审计并复制工单关联），P0 先展示状态 | 让用户在原 Handoff 上重跑会破坏租约/审计契约 |
| 9 | 是否先把 `ChannelScheduler` 接入 `matter-server` 作为 P0 前置？ | 是；否则租约过期/重试放出不会运行，状态会卡住 | 推迟会让“处理中/超时”不可靠 |
| 10 | 列表/详情显示设置是否需要“显示开始入口”开关？ | P0 无开关默认显示；P1 在显示面板加开关默认开 | 需改 `SavedViewConfig.display` 校验与视图持久化 |

## 7. 附录

### 7.1 参考图字段对照（参考图 1 / 图 2）

| 参考图字段/位置 | 作用 | Matter 弹窗对应 | 处理 |
|---|---|---|---|
| 图 2 行尾 `开始 →` 按钮 | 行级触发 | 列表两处行尾 action：`开始 →` / `处理中 · 查看会话 →` | 直接采用；action 槽外移修嵌套按钮 |
| 图 2 行尾 `⋮` 菜单 | 更多操作 | 现有右键菜单 + 行尾 action；不新增 `⋮`（P0） | 保持 Linear 风格，右键菜单加「开始 Agent 会话…」 |
| 图 1 标题「创建工作树」 | 弹窗标题 | 「开始 Agent 会话」 | 文案按 Matter 语义替换 |
| 项目（下拉） | 选工作区/仓库 | 不适用；当前工单上下文已确定 | 以只读工单摘要条代替 |
| 运行于（下拉） | 本机/远端机器 | 不适用（Matter Worker 由频道参与者决定） | 不搬；目标 Agent 列表里显示离线/在线与 runtime |
| 创建来源 [可选]（分支） | Git 基线 | 不适用 | 不搬 |
| 智能体 [可选]（OpenCode 2） | 选执行智能体 | **目标 Agent**（成员目录 Agent 成员，显示在线点/频道） | 核心字段；改名并接真实数据 |
| 高级（折叠） | 低频选项 | **高级**：工作频道（多候选时）、重试上限（1..20，默认跟随频道策略） | 只放 Matter 真正支持的字段 |
| 名称 / 运行设置命令 / 等待设置完成后再启动智能体 / 上级工作区 / 检出方式 | Orca worktree 专用 | 不适用 | 全部不搬（已排除非本需求） |
| 备注「添加备注」 | 附加说明 | **补充说明与期望产出（可选）** + 只读工单摘要提示 | 对应并扩展为请求正文的补充段 |
| 底部「创建更多」开关 + 创建 ⌘↵ 按钮 | 提交/继续 | 底部「取消」+「开始」（⌘↵ / Ctrl↵）；不设创建更多，成功关闭并提示 | 保留快捷键与主按钮位置 |

### 7.2 代码/文档证据索引

| 主题 | 路径:行 |
|---|---|
| Agent Channel 术语、状态机、Worker 循环、事件摘要、Remote 方法 | `docs/subsystems/agent-channel.md`「类型定义」「语义」「Worker 循环」；`packages/api/agent-channel-controller/src/remote.ts:86-269` |
| 工单列表无入口与 rowOf | `packages/client/ui-matter/src/client/views/WorkspaceView.tsx:182-257`、`:576-600`、`:824-860`；`views/ProjectIssueTabs.tsx:177-202`、`:620-636` |
| `TemplateRow.action` 在 RowHit 内 | `packages/client/ui-matter/src/client/templates/list-template.tsx:271-272`、`:290-317`、`:337-365`；`list-template.module.css:168` |
| 详情顶栏与处理会话块 | `views/DetailTopBar.tsx:42-77`；`views/IssueDetailTopBar.tsx:36-45`；`detail/session-blocks.tsx:242-310`；`detail/issue-blocks.tsx:12-70` |
| 显示设置 | `views/DisplayPanel.tsx:42-49`、`:172-222`；`views.ts:44-50`；`packages/pm/saved-view/src/index.ts:81-91`、`:433-448` |
| 客户端端口与 Remote 挂载 | `contract/index.ts:369-590`；`source.ts:1-19`、`:557-590`、`:619-622`、`:1025`、`:1177-1180` |
| 权限矩阵与端点映射 | `packages/identity/authorize/src/matrix.ts:57-68`；`endpoints.ts:56-71`、`:105-138`；`auth-host/src/policy.ts:1-75` |
| 工单 getSessions / session_link 投影 | `issue-controller/src/service.ts:150-166`；`remote.ts:98-101`；`dto.ts:243-252`；`storage-sqlite/src/schema.ts:873-885` |
| Handoff 原子性/幂等/引用 | `agent-channel/src/index.ts:1226-1250`（requestHandoff）、`:1904-1918`（linkIssue）、`:1880-1900`（retry）、`:1769-1809`（complete/session_link）、`:1814-1855`（fail/session_link）、`:931-1002`（createHandoff） |
| Scheduler 未接入统一服务 | `scripts/agent-channel/host.ts:103`；`packages/api/matter-server/src` 无 scheduler/recoverExpired/releaseDue |
| Worker 配置与只喂 bodyMd | `agent-channel-worker/src/daemon.ts:18-112`；`worker/src/index.ts:116-191`；`acp-runtime.ts:254`；`opencode-cli.ts:92-99` |
| Worker presence / 成员目录 | `agent-channel/src/index.ts:84`、`:1509-1581`；`identity-controller/src/service.ts:432-470`、`:644-706` |
| ui-agent-channel 面板请求表单 | `ui-agent-channel/src/client/ChannelPanel.tsx:80-82`、`:483-498`；`ui-agent-channel/README.md` |
| Bot/Home 只读投影未落地 | `ui-matter/src/client/source.ts:318-365`；`contract/index.ts:253-300`；`ui-matter/README.md:64` |
| 活动事件描述/兜底 | `ui-matter/src/client/detail/activity-events.ts:294-384`、`activity-registry.tsx`；`detail/issue-blocks.tsx` |
| 生产 DB 快照（只读查询） | 2026-12-25：`user`（USR-1/2/3）、`member`（owner/viewer/member）、`agent_channel`（CHN-1/2）、`agent_channel_participant`（USR-1 owner，USR-3 worker）、`agent_channel_handoff`（DSP-1..7）、`session_link`（3 行）、`agent_channel_worker`（USR-3/orca-bridge-worker 心跳 2026-12-23 19:49:09）、`matter_meta.version=33`；`http://192.168.3.153:3211/healthz` 200 |
