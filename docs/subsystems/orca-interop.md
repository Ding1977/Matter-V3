# Orca 互通

## 职责

定义 Matter v3 与 Orca 之间的确定性关联键、字段归属、状态映射、幂等重放与人工审批分工。Matter 与 Orca 各自拥有数据、状态机与存储，不合并数据库、不共享进程；[Orca 客户端接入](../../.agents/notes/implemented/architecture/2026-12-23-orca-client-integration.md)规定 L2 边界与桥接 Bot 的唯一入口，本页规定该边界上的引用与回写契约。Matter 内部类型与语义见 [Agent Channel](agent-channel.md)、[MCP 工具面](mcp.md)、[GitHub 同步](github-sync.md)、[身份与权限](identity.md)；Orca 侧行为以 Orca `orca bot item` 契约为准。理由与备选见 [Orca 与 Matter 关联与回写契约](../../.agents/notes/implemented/architecture/2026-12-23-orca-matter-linkback-contract.md)。

## 类型定义

### 关联键

| 对象 | 权威键 | 存放与生成 | 跨系统引用规则 |
|---|---|---|---|
| Matter 工单 | `ISS-<n>` | `IssueRecord.id`，workspace 内唯一，sequence `issue` 分配 | 唯一业务工单引用；不按标题、项目 `key` 或序号模糊匹配 |
| Matter Handoff | `DSP-<n>` | `ChannelHandoffRecord.id`，sequence `agent_channel_handoff` 分配 | `linkedIssueId` 是 Handoff 到工单的唯一结构化引用，由 `linkIssue` / `promoteToIssue` 写入；不复制工单字段 |
| Matter 消息与频道 | `MSG-<n>` / `CHN-<n>` | 消息与频道记录 | 仅在消息/审计与结果引用中使用；消息正文是内容真相 |
| Matter 运行时审批 | `APR-<n>` | `ChannelApprovalRecord.id`；幂等子键 `(handoffId, leaseVersion, clientRequestId)` | 只对应一次运行时权限请求；`clientRequestId` 是 ACP JSON-RPC id，不跨 attempt 复用 |
| Worker 会话 | `session_link(issue_id, handoff_id, session_id, provider, worker_id)` | `(handoff_id, session_id)` 主键；Worker `complete` / `fail` 上报 `sessionId` 且 Handoff 已有 `linkedIssueId` 时同事务写入 | runtime session 的稳定引用；经 `matterIssues/getSessions` 读取；不存 transcript |
| Webhook 投递 | `<subscriptionId>:<eventSeq>`（即 `WHK-<n>:<seq>`） | `ChannelWebhookDeliveryRecord.id`；由订阅 id 与 outbox 全局 `eventSeq` 拼接，同订阅同事件唯一 | 重试与人工重放保留同一 id；接收方按请求头 `matter-webhook-id` 幂等，不能只用 `eventSeq` |
| GitHub PR | `owner/repo#number` | Matter `external_link`：`kind='pr'`、`entity_kind='pull_request'`、`entity_id` 与 `external_id` 均为该字符串 | 工单通过 GitHub 外链 issue 编号匹配 `closingIssues` 读取 PR 投影；Orca 使用 `item_links` 的 `pr:<owner/repo#number>` 或 PR URL |
| Orca Item | `(host, item.uid)`；人读/CLI 用 `item.number` | Orca host 生成；`uid` 稳定，`number` 仅本机/环境内自增 | 跨机或跨环境引用必须带 `uid` 与 host/environment 消歧；Matter 不保存 Orca Item 字段，需要关联时在正文/评论写原生键字面量 |
| Orca dispatch | `dispatch:<ctx_id>` | Orca `item_links(kind='dispatch')`；`worker-start --item <n>` 自动链上自身 | 一个 Item 可链多个 dispatch，不能反推唯一 Handoff；只在 Orca 侧作为 worker 链接权威 |
| Orca automation | `automation:<id>` | Orca `item_links(kind='automation')` | 表示 Item 等待的自动唤醒；不映射为 Matter 审批或 Handoff |

### 字段归属

| 域 | 唯一所有者 | 另一侧能做与不能做 |
|---|---|---|
| 工单身份与内容：`ISS-<n>`、标题、类型、优先级、区域/标签、负责人、项目/团队/父子、日期、正文块、`rev`/`contentRev`、状态、`deliverable` 文档链接、`noDeliverableReason`、评论与活动 | Matter `@matter/issue` / `@matter/comment` | Orca 与桥接 Bot 只做文本引用或经 MCP 显式调用；不得本地镜像后改写 Matter 字段，Matter 也不把工单字段复制进 Orca Item |
| Handoff 生命周期：状态、attempts、`leaseVersion` / `leaseExpiresAt`、`availableAt`、`resultMessageId`、错误码、`linkedIssueId` / `linkedDocumentId`、用量账本、审批记录 | Matter `@matter/agent-channel` | Worker 只能经 `/api/v1/agent-worker` 与 `channel.work` PAT 做状态转换；Orca 不直接改 Handoff 状态，Handoff 不复制消息正文或工单状态 |
| 会话链接 `session_link` | Matter 存储，由 Worker 上报驱动 | 只保存 runtime session 引用；不写 transcript、不保存 Orca Item 编号 |
| 频道、消息、Webhook 订阅/投递/告警、运行时审批 | Matter `@matter/agent-channel` 与存储 | 消息正文只在消息表；outbox 只含摘要；Webhook secret 只在注册/轮换结果返回一次；审批只保留规范化运行点标签，不把工具参数写入 outbox |
| Orca Item：`uid`、`number`、状态、owner/assignee、chat、版本、描述、done-means、问题组、wait note、`item_links` 与事件 | Orca host | Matter 与桥接 Bot 只能经 Orca CLI 更新并遵守 `--expected-version`；Matter 不镜像 Item 状态到工单，也不存 Item 行 |
| 调度、worker、终端、PR/CI 与合并状态 | Orca 与 GitHub | Matter 不写 Orca 调度；GitHub/Orca 的 PR 状态在 Matter 只读投影为 `external_link(kind='pr')`，不回写工单状态 |
| GitHub 镜像字段 | Matter 是主源，`@matter/sync-github` 单向投影 | 外部修改只记 `issue/external-conflict`，不覆盖本地字段；字段对齐以 `ISSUE_GITHUB_FIELD_ALIGNMENT` 为准 |

### 状态映射

| 语义 | Matter 工单 | Orca Item | 映射规则 |
|---|---|---|---|
| 未开始 | `backlog` / `todo` | `planned` | 语义对照；不自动切换 |
| 进行中 | `in_progress` | `working`（CLI `--status in-progress`） | 语义对照；不自动切换 |
| 评审/等待 | `in_review` | `working` / `waiting` / `needs_you` | `in_review` 无单一对应：复核 worker 执行中用 `working`，等 CI/外部评审用 `waiting`（必须带 note 与 wait/automation link），等主人决定用 `needs_you` |
| 完成 | `done` | `done` | 各自校验前置：Matter 必须有 `deliverable` 文档链接或 `noDeliverableReason`；Orca 按 done-means 关闭且拒绝仍有 open/draft PR、live worker 或 active wait 的关闭（除非 `--force --reason`） |
| 取消/不做 | `canceled` / `duplicate` | `canceled` | Orca 取消必须带 `--reason`；`duplicate` 原因写在 Item 说明/评论 |

## 语义

**活动与评论边界。** Matter 本地评论经 `matterComments` 写入并在活动读面把 `comment/created` 投影为 `kind: "comment"`（payload 带 `md`，仅 Matter 内部时间线可见）；Orca 侧评论不镜像进 Matter，Matter 评论也不自动写成 Orca 评论，跨系统仍只经 `matter_comment` 或 Orca CLI 显式调用。

**引用规则。** 跨系统引用只写原生键字面量，落在既有载体：Matter 侧用评论、Handoff 结果、`linkedIssueId` 与 `session_link`（仅 runtime session 引用）；Orca 侧用 Item 描述/评论、`item_links` 的 `dispatch` / `pr` / `url` / `file` / `automation`。匹配按原生键精确等值，不按标题、时间、相似文本或自增序号猜测。反向创建先以 Matter `requestId` 幂等建工单取得 `ISS-<n>`，桥接 Bot 在 Orca 建/更新 Item 时把 `ISS-<n>` 写进描述或评论；建前按已有精确引用查重，命中则更新原 Item。由 Orca 发起时先建/查 Matter 工单，成功后把 `ISS-<n>` 显式回写 Item 评论；Matter 失败时用同一 `requestId` 重试，不建第二个工单。Orca 侧修改 Item 必须带 `--expected-version`，链接受已有 `--link` 去重。

**回写执行者。** 桥接 Bot（linmo）是跨系统调用的执行者，不是第二个状态库：它用业务 PAT 经 `matter_issue` / `matter_comment` / `matter_channel` 写 Matter、用 Orca CLI 写 Item，并把结果分别落回各自正文。Matter 不调用 Orca CLI，Orca 不直连 Matter HTTP API 或 SQLite。

**桥 worker 可靠性。** Orca 侧 `scripts/orca-bridge-worker.mjs`（linmo 技能 `matter-channel-worker/bridge-worker.mjs` 为部署副本）以 Pull 模式消费 `inbox`：每个 Worker RPC/MCP HTTP 请求带超时，仅对网络错误、超时、408/425/429/5xx 做有界指数退避重试；主循环在注册或 `inbox` 失败时退避续跑而不退出。有业务 PAT 时额外订阅 `GET /api/v1/agent-channels/events?since=<游标>` 做 SSE 唤醒并按 `seq` 重连，`MATTER_BRIDGE_POLL_MS` 轮询始终兜底。接受 Handoff 后按剩余租约窗口一半（上限 60s）调用 `heartbeat`；收到 `channel/lease-invalid` 即停止结算、跳过 `complete`/`fail` 回执与失败评论。执行失败按可重试性调用 `fail`：网络/超时与 Orca 启动瞬态错误为 `retryable: true`（进入 `retry_wait`，`attemptCount >= maxAttempts` 时由 Matter 直接置 `dead`），worker 终态失败与审批拒绝为 `retryable: false`；`complete`/`fail` 用 `<workerId>:<handoffId>:<leaseVersion>:<phase>` 幂等重试。状态文件（默认 `~/.orca/bots/linmo/state/bridge-worker.json`，0600）记录每个 Handoff 的 `dispatchId`、状态与最多 50 条 `deadLetters`：重试/重启复用同一 `dispatchId` 的 Orca worker 而不重复起 worker，pid 锁保证单实例。设置 `MATTER_BRIDGE_MODEL`（仅 `opencode` agent；`opencode2` 不接受启动期 `--model`）时先 `orca worktree create` 再用已有 worktree 启动显式模型 worker；生产常驻由 Orca 托管终端内的 supervisor 循环自动重启。成功/失败/死信均以原生键与稳定 `requestId` best-effort 回写工单评论，状态推进仍经 `matter_issue/status` 并检查当前状态。操作与演练见 [验证 Orca 桥 worker 端到端闭环与故障恢复](../cookbook/orca-bridge-worker-smoke.md)。

**反向创建与追踪。** Orca 发起时桥接 Bot 先写 Matter：`matter_issue/create` 用稳定 `requestId`（可由 `(host, item.uid)` 与意图派生并在重试复用）幂等建单并带 `assignees`，`matter_comment/create` 把 `(host, item.uid)` 原文写入工单评论，`matter_channel/request` 建 `DSP-<n>` 后由 `linkIssue` 写 `linkedIssueId`；随后在 Orca 侧把 `ISS-<n>` 原文写进 Item 描述或评论，`item add` 前按已有 `ISS-<n>` 精确字面量查重，命中则更新原 Item。`matter_watch/poll` 由调用方持久化 `since` 回拉状态与失败事件：同一 `since` 重放幂等、失败不推进游标、`reset: true` 时 `next` 为 0，先全量重读再从 0 恢复；事件摘要只用于唤醒与定位，正文用 `matter_issue get` / `matter_channel read` 读取。执行步骤见 [反向创建操作指南](../cookbook/orca-matter-reverse-sync.md)，理由见 [Orca 反向创建与追踪决策](../../.agents/notes/implemented/architecture/2026-12-23-orca-reverse-creation.md)。

**状态映射只读。** 映射只用于阅读与桥接 Bot 判断，不自动同步。Matter 状态变化不调用 Orca；Orca Item 状态变化不回写 Matter；桥接 Bot 的显式更新仍受目标系统状态机校验。Matter `ISSUE_STATUSES` 为 `backlog / todo / in_progress / in_review / done / canceled / duplicate`，只有进入 `done` 有交付依据门禁；GitHub 映射为 `done → closed/completed`、`canceled → closed/not_planned`、`duplicate → closed/duplicate`、其余 `open`。

**Matter 终态。** Matter Handoff 状态为 `queued / leased / retry_wait / completed / failed / dead / canceled`；`completed / failed / dead / canceled` 是终态，不能原记录重新租用或写入；`failed / dead` 只能 `retry` 创建新的请求消息和新 Handoff（新 `DSP-<n>`），旧记录与审计保留。`leased` 只认当前 `leaseVersion` 与未过期的 `leaseExpiresAt`；旧 attempt 的 `heartbeat` / `complete` / `fail` 抛 `channel/lease-invalid`。

**审批终态。** 运行时审批状态为 `pending / approved / denied / expired / canceled`。`pending` 才能在 TTL 内被决定；`denied / expired / canceled` 是终态；`approved` 是历史决定，Worker 兑换时仍须 `leaseVersion` 匹配、Handoff 为 `leased`、租约未过期且审批未过 TTL，否则持久关闭为 `expired / canceled` 并 fail-closed。审批 TTL 固定 120,000ms。

**Webhook 重放。** Webhook 投递状态为 `pending / delivered / dead`。`delivered` 与 `dead` 是自动投递终态；只有 `dead` 可由频道 owner 人工重放回 `pending`，保留同 id、事件与订阅，重置 attempt，并受频道冷却与次数限制（默认 60,000ms、最多 3 次）。投递是至少一次语义；请求头 `matter-webhook-id` 即 delivery id。

**Orca 终态。** Orca Item 状态为 `planned / working / waiting / needs_you / done / canceled`（CLI 标志写作 `planned / in-progress / waiting / needs-you / done / canceled`）。前四个是开启状态；`done` / `canceled` 是关闭状态，关闭后字段修改只能随重开（`planned` 或 `in-progress`）进行；`done` / `cancel` 在存在 open/draft PR、live worker 或 active wait 时拒绝，只有 `--force --reason` 才允许带未完成工作关闭。等待主人回答的 `needs_you` 以问题组表达，主人回答后 Item 回到 `working`。

**两侧终态独立。** Handoff `completed` 或 Orca Item `done` 不会自动关闭 Matter 工单；Matter 工单 `done` / `canceled` 也不会自动关闭 Orca Item。关闭两侧必须分别发起显式调用并各自满足前置条件。

**Matter 写幂等。** Matter 写幂等由 `idempotency_key(scope, request_id, result_json, expires_at)` 提供，同一 scope + requestId 重试返回首次结果、不重复写行/活动/outbox。作用域包括工单创建（`issue.create` 按 requestId 返回首次 `IssueRecord`，`issue/created` 活动 uid 即 requestId）、评论创建（`comment` 作用域按 requestId 返回首次 comment id）、Agent Channel 的 `accept` / `complete` / `fail` / `cancel` / `promoteToIssue` 等（按操作、Handoff 与操作者）。Worker 的请求幂等键固定为 `<workerId>:<handoffId>:<leaseVersion>:<phase>`，`phase` 为 `accept` / `complete` / `fail`；租约换代后自动换键。调用方每个逻辑意图生成新 `requestId`，重试必须复用同一 `requestId`，不得跨意图或跨 phase 复用。

**审批决定幂等。** 运行时审批以 `(handoffId, leaseVersion, clientRequestId)` 幂等：重复 `requestPermission` 返回首次记录；同向重复 `permissionDecision` 返回原记录且不重复写事件；反向决定或对已关闭审批的决定返回 `approval/invalid-state`。审批决定、TTL 到期与租约失配都以 Matter 服务端状态为准。

**Webhook 去重。** Webhook 投递 id 在入队时确定且重试/重放不变；接收方以该 id 作为去重键。若接收方回建 Matter 工单/评论，使用由投递 id 或自身持久映射派生的稳定 `requestId`，使同一投递的重复到达只产生一次业务写入。频道 `replayWebhookDelivery` 只接受 `dead`，默认冷却 60,000ms、最多 3 次，可由频道策略覆盖；重放不产生新的 delivery id。

**Orca 写入幂等。** Orca 侧 Item 修改用 `--expected-version` 乐观锁，版本变化返回 `item_changed` 并要求重读后再决定是否重试；`--link` 对重复引用去重。Orca 创建 Item 没有请求幂等键，重复防护由单一桥接 Bot 在建前按精确引用查重并更新原 Item 承担，不得盲目重发 `add`。

**冲突胜负。** 冲突胜负按领域唯一写者：Matter 工单字段与 Matter 服务端状态是 Matter 域唯一权威，GitHub 外部差异只记 `issue/external-conflict`，不覆盖本地；Handoff 并发以服务端当前 `leaseVersion`、状态与过期时间为准，旧 attempt 迟到写入失败；审批以 owner 在 TTL 内的首次有效决定为准，过期/失租后的迟到批准无效；Orca Item 以 Orca host 当前版本为准，版本冲突不覆盖；PR/CI/合并状态以 GitHub/Orca 为准，Matter 的 PR 投影只读，不反写工单状态。两系统之间没有分布式事务：各自事务提交后按幂等键重试另一侧，失败向调用方返回错误，不静默覆盖或回滚对方已提交状态。

**运行时单次权限。** Matter 的 `requestPermission` / `permissionDecision` 是运行时业务执行授权：只处理活跃 Handoff 租约内 runtime 发出单次工具/动作权限提示（ACP `session/request_permission`），由活跃 assignee Worker 经 `channel.work` RPC 打开、轮询与撤回（`cancelPermission` 的 reason 限 `aborted / runtime_closed / timed_out`），只有频道 owner（`channel.manage` + participant）可经 MCP `decideApproval` 批准（仅当前请求一次 allow-once）或拒绝。审批 TTL 固定 120,000ms；审批记录只保留受长度限制的规范化运行点标签（`toolCallId` / `toolKind` / `toolTitle`，不含工具参数），`handoff/approval-requested` 等 outbox 摘要只含频道/Handoff/审批/租约与时间，不含标签或工具参数。Matter 只记录请求、决定与关闭状态，不执行工具、不重跑任务。

**主人问题与外部等待。** Orca Item 的 `needs_you` 是任务/产品层需主人回答的问题：用 `--comment` 给上下文、`--ask` 提问、`--option` 给选项，可附推荐项；主人回答后 Item 回 `working`。它属于 Orca 侧交互，不授予 Matter 工具执行权，也不能替代 Matter 审批。`waiting` 只用于等待外部对象（CI、部署、审阅、自动唤醒、他人回复）并必须带 `--note` 与 wait/automation link，不用于等待主人。

**同一事项只问一处。** 同一个需要主人介入的事项只在一个渠道出现：单次运行时工具/动作授权走 Matter `APR-<n>` 审批（频道 owner 在 Matter 面板处理），任务范围、优先级、合并取舍、验收标准等主人决策走 Orca `needs_you`（若该任务以 Orca Item 跟踪）或 Matter 工单评论/频道问题，不两边同时弹窗。Worker 不把 ACP permission 转成 Orca 问题；桥接 Bot 不把 Orca 问题写成 Matter 审批。Matter 审批通过只对该次请求有效，不自动关闭 Orca Item 或推进 Matter 工单状态。

**长任务不靠审批干等。** 审批 TTL 固定 120 秒，不是长任务等待机制，Worker 不能用 pending 审批挂起租约；长任务通过 Worker heartbeat 维持 Handoff 租约或由 Orca 侧调度。若要等主人决策超过 TTL，应让当前权限请求过期/取消并 fail-closed，待其关闭后再作为 Orca `needs_you` 提出（或由桥接 Bot 承接），不能同时保留 pending 审批与问主问题。

## 已知限制

- 跨系统关联没有外键表或集中映射索引；Orca Item `uid`、`dispatch:<ctx_id>` 与 `ISS-<n>` 的对应依赖双方正文/评论与 `item_links` 中写出的原生键。
- 桥 worker 的去重与死信状态是单机 0600 文件；多机或多实例共享同一 assignee 时只依赖 Matter 租约与幂等 `requestId`。`retry_wait` 放出与过期租约回收仍要求 Host 运行 `ChannelScheduler`，独立 `matter-server` 不包含该维护循环。
- 状态映射只用于展示与桥接 Bot 判断，不存在自动状态同步或巡检 automation；两侧状态不一致时保持原样，由显式操作对齐。
- Orca Item 创建没有请求幂等键，防重复依赖单一桥接 Bot 的先查后写；Orca `number` 只在同主机/环境内有效。
- 运行时审批 TTL 固定 120 秒且只能一次 allow-once；不支持跨系统审批或长时权限挂起。
