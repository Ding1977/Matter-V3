# Agent Channel

## 职责

给 DSH、OpenCode 等外部 Agent runtime 提供 Matter 原生的持久消息与可选可靠任务交接：服务端拥有频道、参与者、消息内容、读取/确认游标以及执行委托的租约、尝试、重试与死信。它不拥有项目工单、交付物、完整会话 transcript，也不把消息正文写入 outbox。

## 类型定义

权威类型在 `@matter/storage` 的 `channel.ts` 合约与 `@matter/agent-channel` 的领域导出：

| 类型 | 字段与不变量 |
|---|---|
| `AgentChannelRecord` | `id`（`CHN-n`）、workspace、名称、可选用途、JSON `policy`、创建者、可选 `pausedAt` 与归档时刻。`policy` 提供 `leaseMs / maxAttempts / retryBaseMs / retryCapMs`，可选成对的 `maxRequestsPerWindow / requestWindowMs` 以及 `maxRequestDepth / maxTokensPerChain / maxToolCallsPerChain / maxCostMicrosPerChain`。 |
| `ChannelParticipantRecord` | `(channelId, memberId)` 唯一，频道角色 `owner / worker / observer`，独立于 workspace role。 |
| `ChannelMessageRecord` | 频道内唯一递增 `seq`；`kind` 为 `message / request / reply / result`；正文 `bodyMd` 最长 65,536 UTF-8 字节；可选 `replyToMessageId` 与根 `requestMessageId`。只追加。 |
| `ChannelHandoffRecord` | 引用 `requestMessageId`；记录 `rootRequestMessageId`（根请求，legacy fallback 为 requestMessageId）、`chainDepth`（根为 1）、requester/assignee、`status`、`attemptCount / maxAttempts`、`leaseVersion / leaseExpiresAt / availableAt`、`resultMessageId`、错误码与终端时刻。正文不在该记录中。可选 `linkedIssueId / linkedDocumentId` 仅保存显式引用。 |
| `ChannelUsageRecord` | 每次 Handoff attempt 的显式遥测账本：`handoffId+attemptCount` 主键、channel/root、可选 `tokenUnits`、可选 `toolCalls`、可选 `costMicros`（整数微美元）、`source`、`recordedAt`。缺失指标为未知而非 0，重复结算幂等不重复记账。 |
| `ChannelCursorRecord` | 每 `(channelId, memberId)` 的 `lastReadSeq` 与 `lastAckedSeq`，仅前进不回退。 |

| `ChannelWebhookRecord` / `ChannelWebhookDeliveryRecord` | 频道订阅：`WHK-n`、url、事件过滤器、server-side secret、startSeq/lastScannedSeq、enabled/createdBy；投递：`<subscriptionId>:<eventSeq>`、eventType/summary payload、pending/delivered/dead、attemptCount、nextAttemptAt、lastAttempt/lastHttpStatus/lastError/deliveredAt。列表 DTO 不含 secret。 |

Handoff 状态为 `queued / leased / retry_wait / completed / failed / dead / canceled`。`leased` 由 `leaseVersion` 举证；`retry_wait` 带 `availableAt`；`completed / failed / dead / canceled` 为终态。

## 语义

**所有写操作是同步事务。** 领域服务 `createAgentChannelService(db, { workspaceId, now? })` 经由 `MatterDb.transaction` 调 port；消息、参与者、Handoff 与 outbox 摘要同提交，回滚不留残行。每个变更带 `requestId` 的操作按目标作用域幂等，重试返回首次结果。

**消息不创建任务。** `postMessage` 普通消息或回复，`replyToMessageId` 必须指向同频道消息；回复继承根 `requestMessageId`。`requestHandoff` 写一条 `request` 消息并附一个 `queued` Handoff。`complete` 在同一事务写 `result` 消息并把 Handoff 置 `completed`。普通回复、进度与 heartbeat 默认不唤醒模型。

**租约只保护投递。** `accept` 仅允许 assignee、频道可写且 `queued/availableAt<=now`，递增 `attemptCount` 与 `leaseVersion` 并设置 `leaseExpiresAt`。`heartbeat` 延长租约。`complete/fail` 必须匹配当前 `leaseVersion` 且未过期；旧 attempt 的迟到写入抛 `channel/lease-invalid`。成功存在 `resultMessageId` 引用，失败分为 `retry_wait / failed / dead`；`recoverExpired` 将租约过期的 `leased` 回收，`releaseDue` 将到期 `retry_wait` 转回 `queued`。传输/事件重投不创建新 attempt；执行重试必须经过这些状态转换。

**可选项目引用。** `linkIssue(handoffId, issueId)` / `linkDocument(handoffId, documentId)` 要求 requester 或频道 owner、对应 workspace `issue.write`/`document.write` 与同工作区已存在资源，只写引用并发 `handoff/reference-linked` 摘要。`promoteToIssue` 在同一事务用 `@matter/issue.createIssue` 从 request 消息生成新 Issue（默认取正文首行最多 120 字为标题，保留完整正文 Markdown），只把新 `issueId` 写回 Handoff；重试按 requestId 幂等。Issue/Document 的标题、状态、正文、生命周期不会复制进 Handoff，也不会被状态转换自动更新。

**人工控制。** requester 或频道 owner 可 `cancel` 非终态；仅 `failed/dead` 可 `retry` 创建新的 request 消息和 Handoff，旧审计保留。频道 owner 增删/调整 `worker/observer` 并归档；不能移除/降级唯一 owner，归档后拒绝写入。owner 可 `pauseChannel` / `resumeChannel`（`matter_channel` 的 `pause` / `resume`）：`pausedAt` 是正交于归档的临时状态，暂停时新 request、手动 retry 与 `accept` 返回 `channel/paused`（HTTP Worker 路径 409），`inbox` 过滤该频道，`releaseDue` 不放出其 `retry_wait`；普通消息与进行中租约的 heartbeat/complete/fail/cancel 仍可用。恢复后保留 queued 或已到期 retry 重新可取；暂停/恢复各发一次无正文摘要。

**请求预算。** `policy.maxRequestsPerWindow` 与 `policy.requestWindowMs` 可选且必须成对正整数；默认无限制。每次 `requestHandoff` 或手动 `retry` 创建新 Handoff 前，按频道统计 `createdAt > at - requestWindowMs` 的 Handoff 数（包含所有状态与重试新建），达到上限返回 `channel/rate-limited`（HTTP 映射 429）且不写消息、不消耗 Handoff 序号；同 requestId 幂等重放先返回原结果。此预算只约束新投递，不限制普通消息，也不是 token/费用/调用深度限制。

**深度与显式用量账本。** `requestHandoff.replyToMessageId` 可引用同频道消息；算法沿 `replyToMessageId` 找到父链上的 Handoff（legacy 结果回退用 `requestMessageId`），新请求继承根并令 `chainDepth=parent+1`；回复普通消息且父链无 Handoff 时作为新根 depth1。结果消息同时记录 `replyToMessageId=其请求消息` 和 `requestMessageId=链根`。超过 `maxRequestDepth` 在写消息前返回 `channel/depth-exceeded`（HTTP 409）；手动 retry 保持原根与深度。`complete/fail` 的 `usage.tokenUnits/toolCalls/costMicros` 必须为非负安全整数；`complete` 在配置对应链预算时缺指标返回 `channel/usage-required`。每 attempt 追加一行账本并按根汇总；累计 token 或 tools 达到上限后新嵌套 request、手动 retry 或 queued `accept` 返回 `channel/budget-exhausted`（HTTP 409），首次跨限写 `channel/budget-exhausted` 摘要（仅 ID/数值/上限）。已开始的一次尝试仍可完成并如实记账，因此可超出上限一个执行窗口；失败可报已知部分。`costMicros` 是 provider 报告的美元成本乘 1,000,000 后四舍五入的整数；OpenCode 汇总每步 `step_finish.cost` 后统一取整，DSH ACP 没有成本字段时不报。token/context 高水位与费用都不是统一账单或跨币种换算，缺失值不估算。

**Webhook 投递。** `registerWebhook/listWebhooks/removeWebhook/listWebhookDeliveries` 属领域，注册/移除仅频道 owner 且有 `channel.manage`，列表参与者可读且不含 secret；secret 只在注册结果返回一次并在 DB 保存用于签名。只监听注册后 outbox 事件，过滤器 `*` 或精确 `channel/*`,`handoff/*`；最多10订阅/频道。`ChannelWebhookDispatcher.tick` 在 Host 中扫描 enabled 订阅的 outbox 游标（仅 payload.channelId 匹配的摘要），按 subscription/seq 唯一入队，再以 fetch POST JSON 并附 HMAC-SHA256 `Matter-Signature: t=<unix>,v1=<hex>`（签 `<t>.<rawBody>`）。2xx delivered；408/429/5xx/timeout/network 指数退避至 maxAttempts 后 dead；其他 4xx/3xx立即 dead；不保存响应正文，不把消息/结果正文写入投递。至少一次语义；`removeWebhook` 删除订阅及deliveries；`replayWebhookDelivery` 仅 owner 可对 `dead` 投递重放，保留同 id/事件/subscription 重置 pending/attempt0/nextAttemptAt=now并清除旧失败字段，非 dead 为 `webhook/invalid-state`。V18 在 delivery 持久 `replay_count`/`last_replayed_at`；每次允许的人工重放 `replayCount+1` 并记 `lastReplayedAt=now`。同一 delivery 再次 dead 后，在 60,000ms 域时间冷却内或累计已重放3次时返回 `webhook/replay-throttled`（HTTP 429），不修改记录也不发 outbox；冷却按 elapsed≥60000 的边界放行，额度按 delivery 独立计算，普通 dispatcher attempt/backoff/redelivery 不计数。读取视图含 `replayCount` 与可选 `lastReplayedAt`；成功重置与每次 dispatcher 状态转换均写 `channel/webhook-delivery` 无正文摘要（channelId/deliveryId/subscriptionId/eventType/status/attempt/replayCount/可选lastReplayedAt/HTTP/error/nextAttemptAt），SSE 因此唤醒原生面板更新；原生 React `WebhookManagement` 从 GET 读模型显示订阅/投递及人工重放次数，owner 可注册 URL/事件过滤（逗号/空格分隔去重、空默认 `*`）、两步确认删除订阅及投递、为 dead 项显示重放并由通用错误状态展示后端冷却/额度拒绝；注册返回的签名密钥仅暂存在组件内存并显示于只读文本框，隐藏/切换频道/删除/卸载即清除，不写状态文本、URL、cookie 或浏览器存储，刷新不能重取。真实打包 Electron 生产 `CHN-14`/`WHK-11` 走 PAT 暂存路径实际注册、隐藏后刷新、取消删除及确认删除，后端读模型始终脱敏；该演练未向 `receiver.example` 投递事件。dead replay 的真实打包点击审计仍为 HTTP400→dead→重放→同id204 delivered/attempt1、按钮消失。`rotateWebhookSecret({channelId,webhookId})` 仅 owner，原子替换同订阅 `secret/updatedAt` 并在唯一结果返回新 `signingSecret`，保留 ID/URL/事件/enabled/游标/deliveries/replay账本；后续签名使用新secret，历史及已签名在途请求不追溯，不存在为 `webhook/not-found`。dispatcher从业务转发中排除 `channel/webhook-*` 内部遥测，`*`订阅不会投递自己的delivery状态而自激增队。尚无编辑URL/事件订阅、自动停用、运行时可配的重放冷却/额度、按频道的重放总预算或多 dispatcher 选主。生产V18 secret轮换真实演练见staged cookbook；Host runner 内嵌 dispatcher（部署实例每库单 dispatcher）。

**授权分两层。** `@matter/authorize` 的 `channel.read / channel.post / channel.manage` 先按 workspace 角色判定；领域再要求 participant。observer 只读，worker 可发消息/接单，owner 管理频道。`member.kind` 不参与判定。频道内写入资格不依赖如 `comment.write` 的通用动作。

**事件仅摘要。** Outbox 事件包括 `channel/created`、`channel/message`、`handoff/queued|leased|retry-scheduled|completed|failed|dead|canceled` 等；payload 只含频道/消息/Handoff ID、seq、成员 ID、状态与版本，不包含 `bodyMd`、`result` 或租约凭证。频道历史只在消息表，不写公共 Issue activity/timeline/FTS。

**服务端读模型。** 领域 `listChannels/getChannel/listHandoffs/listUsage/getCursor/readMessages/ackMessages` 提供 UI 所需读模型；`@matter/mcp/http` 的 `createMatterHttpsServer` 支持部署方传入 PEM 直接 TLS 终止；`GET /api/v1/agent-channels...` 仅做认证/DTO：频道列表、频道详情（含 participants、全部 Handoff 状态与根/深度、`usage` 显式账本、成员游标）、消息分页 `since/limit` 返回 `messages/nextSeq/cursor`。读取消息按已认证成员推进 `lastReadSeq`；`ack` 仍单独确认。人工控制操作继续走 `matter_channel` 的 cancel/retry/archive 等授权动作，没有新增独立前端状态。

**外部接入与过滤。** `@matter/mcp` 的 `matter_channel` 通过 PAT→member 解析调用者，把动作映射到上述领域操作；MCP 的错误返回为工具错误，不绕过权限。非空 PAT `scopes` 必须包含对应 `channel.*` 动作；空 scopes 暂沿用既有部署约定。实时 `RealtimeService.canSeeChannelEvent` 在 Remote/SSE 每次投递时重新读取频道参与关系：`channel/message`、`handoff/*` 等频道路事件仅参与者可见，其他领域事件继续按 `resource.view`。

**Worker 凭据。** `resolveWorkerToken` 支持 `envVar` 或 macOS Keychain（`/usr/bin/security find-generic-password -s <service> -a <account> -w`）；PAT 只存在于进程内存，不写配置/argv/outbox。Air Worker 已实际由 launchd 启动并从登录 Keychain 读取 Host 签发的独立 `channel.work` PAT；mini 在本机解锁登录钥匙串后，由 `gui/<uid>` 域的一次性 LaunchAgent 调用 `/usr/bin/security add-generic-password` 写入并核对，随后切换到 `token.keychain`、删除临时 `worker.env` 与迁移脚本并重启，DSP-12/13 证明仅 Keychain 即可完成真实任务。通用两阶段 `rotate-worker-pat.ts` 支持 DSH/OpenCode Worker config、本地 SQLite authority 与远程 SSH authority-only stdio；每次显式处理一台 Worker 的规范/临时 Keychain account，校验成员/runtime/config引用，prepare只在旧/新RPC均200后切换非秘密引用，revoke在旧401/新200后把存活新值写回规范account并删临时account、恢复config，仅输出token ID/状态。生产实测 Air OpenCode `USR-2 PAT-2→PAT-5` 与 mini DSH `USR-3 PAT-4→PAT-6`，各自用临时Keychain新值完成真实任务，再撤销旧值并由规范Keychain新值再次完成真实任务；两机临时account均删除、config均恢复规范引用。尚无单次跨机批量事务、自动目标发现、失败自动回滚或写入不经过 `security -w` 子进程argv的方案。

**守护配置。** `parseWorkerDaemonConfig` 只接受 PAT 引用（`envVar` 或 Keychain service/account）并拒绝字面量；`runWorkerDaemon` 解析凭据后构造远程 Worker 持续到取消；`renderLaunchdPlist` 输出拒绝 secret 环境的用户 LaunchAgent XML。`scripts/agent-channel/host.ts` 与 `worker.ts` 是可由 esbuild 打包的部署入口；launchd bootstrap、重启恢复与运维仍由部署层负责。两实例已删除 bootstrap 与 env 暂存，Worker 只从 Keychain 引用解析 PAT。正式公网证书/VPN 与整机无人值守重启尚未验收；两阶段通用轮换已分别在 Air OpenCode 与 mini DSH 生产验证；批量自动化、调度、回滚与更高安全等级的 Keychain 写入仍未产品化。

**Worker 循环。** `@matter/agent-channel-worker` 提供运行时无关的 `ChannelWorker.runOnce/run`：以已认证 member 读 `inbox`、`accept`、定时 `heartbeat`、把 `ChannelWorkerRuntime.execute` 返回的文本或 `{output,usage}` 写为 result 消息并通过 `complete` 上报显式 usage（`WorkerTaskError.usage` 随 `fail`），未知异常默认不重试，避免重复副作用。`RemoteWorkerChannelClient` 是 `WorkerChannelClient` 的 fetch 实现：每请求带独立 `channel.work` PAT 调 `/api/v1/agent-worker`，把 HTTP 失败映射为稳定 `RemoteWorkerRpcError.code/status` 并对 `readMessages` 组装 Worker 需要的分页形状。领域包导出 `ChannelScheduler` / `createChannelScheduler`（worker 包保留同名再导出）；Host 组合必须在单进程周期调用其 `run` 或 `tick`，依次执行 `recoverExpired` / `releaseDue` 回收过期租约并放出到期重试。Worker 自身只轮询和接单，不拥有维护队列；执行中心跳间隔取 Worker 配置与已接受租约窗口一半的较小值，避免长任务在短频道租约中途过期。`DshAcpRuntime` 为每个 Handoff 启动专用 `dsh --profile acp` 子进程并用 ACP `initialize/session/new/session/prompt` 执行、处理一次性权限与取消；`OpenCodeCliRuntime` 用专用 session 调 `opencode run` 的文本 stdout 并固定模型/agent/cwd，默认不自动批准工具。两者有模拟子进程单测，并已在真实本机及 Air↔mini 守护/远程路径验证回复、工具写入、DSH 越界拒绝与注入可重试失败后的 attempt 2。生产演练亦验证租约过期：4s 租约的无心跳领取被 Host 回收 `retry_wait`、放出后真实 OpenCode Worker attempt 2 因 30s 配置周期过长再次过期并耗尽为 `dead`（配置约束）；修复自适应心跳后同一 4s 策略下长 13s 的真实工具任务保持 attempt 1 完成，15s 租约策略也验证了过期回收后重试 attempt 2 成功。

## 生成的 Cordis API

无生成 Remote；当前对外接口是包导出与 MCP 工具。后续 Host controller/通信连接器沿用此领域服务。

## 已知限制

- `@matter/mcp/http` 提供认证的 `/mcp` JSON 响应模式、`channel.work` scope 的 worker RPC、GET 读模型，`createMatterHttpsServer` 支持调用方 PEM 终止 TLS；跨机阶段部署经 SSH 隧道复用该 TLS endpoint，正式受信公网 HTTPS/VPN 与证书轮换不在本包自动完成。`ChannelScheduler` 提供周期回收/放出，但需 Host 组合实际运行，不含 OS 守护安装或主从选主。
- PAT scope 对 `matter_channel` 已收紧；其他工具与更细资源 scope 仍沿用既有约定。实时过滤已覆盖 Remote stream、SSE 与 MCP `matter_watch/poll`：频道/消息/Handoff 帧只发给当前 participant，隐藏帧仍推进游标。
- 服务端读模型/HTTP GET 接口已实现并有 loopback 测试，`GET /channels` 是旧的自包含参考面板（仍用 sessionStorage 保存 PAT）；`@matter/mcp/http` 认证 `GET /api/v1/agent-channels/events?since=seq` 返回 `text/event-stream`（ready + participant-visible channel-event + keepalive，250ms outbox pump，断线按已收 id 从客户端重连），非空 PAT scopes 需含 `channel.read`，verified Matter session cookie 也可订阅。
- `@matter/ui-agent-channel` 是 DSH bundle：Host `Config.panelUrl` 只接受同源相对路径或无凭据 HTTP(S) URL 并经 `webserver/index-inject` 注入非秘密配置；客户端注册 `main`/`sidebar.panellist`，原生 React `ChannelPanel` 直接调 HTTP 读模型/`matter_channel`/SSE，无 iframe、SQL 或浏览器存储。`src/client/channel-auth.ts` 隔离两种认证：Matter 账号模式仅当 API 与页面同主机时启用，`/matter/auth/me` 探测既有会话，登录表单提交 auth-host `/matter/auth/login`，密码仅暂存 React state 并在提交 finally 清空；会话由 `matter_session` HttpOnly SameSite=Lax cookie 持有、所有调用 credentials include 且不加 Authorization；会话写操作读取非 HttpOnly `matter_csrf` 并回送 `x-matter-csrf`，缺 CSRF 报 403、不回退 PAT；退出带 CSRF 调 auth-host 撤销并清本地频道状态。跨主机打包 `dsh-app://app` 和暂存 loopback edge 仅启用手工 PAT 回退（组件内存、credentials omit、Bearer），不持久化。
- `createMatterHttp*` 复用 `@matter/auth-host` `/matter/auth/*`（setup/login/logout/me/invites）：`matter_session` cookie 可认证读模型/SSE 与带 `x-matter-csrf` 的 `/mcp` 写；`/api/v1/agent-worker` 仍只允许 Bearer PAT `channel.work`，cookie 会话 403。精确 origin 的 `allowedOrigins` 返回 `Allow-Credentials: true` 并允许 `x-matter-csrf`，显式 `"*"` 不带 credentials；不允许的 origin 无 CORS 头，Worker scope/401 边界与双读者 participant 过滤/断线续传由 HTTP 测试覆盖。
- 真实浏览器验证（隔离打包 DSH runtime 提供 Web UI `http://127.0.0.1:50367`，临时 Matter HTTP fixture `http://127.0.0.1:17445` 精确允许该 origin）：Google Chrome 原生 React 零 iframe 经账号表单登录，实际 cookie store 确认 `matter_session` HttpOnly/Lax、CSRF 可读而 `document.cookie` 无 session；加载频道/消息，第二 cookie 客户端发消息后浏览器 DOM 经 credentialed SSE 自动更新，CSRF `POST /mcp` 暂停成功并读回 paused 状态，退出后两 cookie 清空且旧 session HTTP 401。同配置的打包 Electron `dsh-app://app/` 真机显示账号模式因跨主机禁用并停留在 PAT 密码输入回退；无外部 SSO/OIDC、Matter Remote gateway 或跨站 cookie 方案，暂存自签 HTTPS/SSH tunnel/HTTP edge 不是正式网络信任且 edge 尚未转发 cookie/CSRF。`ChannelPanel` 已支持核验的 Webhook 注册/隐藏密钥/两步删除、死信重放及 SSE 状态刷新，投递行显示人工重放计数并由服务端强制冷却/额度；尚无自动停用、运行时可配重放治理或多 dispatcher 选主。可按 Handoff 显式提升/引用单个 Issue/Document，没有通用多对多关联表或项目状态同步。
- Participant 的账户存在性由上层认证接口承担责任；纯领域字符串调用不做账户表查询。
