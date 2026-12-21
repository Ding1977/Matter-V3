# @matter/agent-channel

## Summary

Agent 间持久消息与可选可靠任务交接的领域包：Channel 管理参与者与 owner 控制的暂停状态，Message 保存只追加的对话内容，Handoff 仅保存一次执行委托的租约、尝试与结果消息引用；所有写入通过 Matter storage 端口进入同一 SQLite 事务。

## Use this package

```ts
import { createAgentChannelService } from "@matter/agent-channel"

const channels = createAgentChannelService(db, { workspaceId: "default" })
const channel = channels.createChannel({ memberId: "USR-A", role: "member" }, {
  requestId: "create-1", name: "pair",
})
channels.addParticipant({ memberId: "USR-A", role: "member" }, channel.id, "USR-B", "worker")
channels.postMessage({ memberId: "USR-B", role: "member" }, {
  requestId: "m1", channelId: channel.id, bodyMd: "hello",
})
const { handoff } = channels.requestHandoff({ memberId: "USR-A", role: "member" }, {
  requestId: "req-1", channelId: channel.id, assigneeId: "USR-B", bodyMd: "please inspect",
})
```

通过 Matter MCP 使用 `matter_channel` 工具；动作按 `channel.read / channel.post / channel.manage` 映射。

## Understand the implementation

- **消息是内容真相。** `agent_channel_message` 按频道内 `seq` 单调追加；`request` 是任务说明，`result` 是执行结果，普通消息/回复不创建任务。
- **Handoff 只拥有投递状态。** `agent_channel_handoff` 引用 `requestMessageId` 与 `resultMessageId`，状态为 `queued / leased / retry_wait / completed / failed / dead / canceled`，不复制标题、说明、验收或结果正文。
- **租约 fencing。** `accept` 递增 `attemptCount` 与 `leaseVersion` 并设定到期时间；`heartbeat` 续租；旧版本或过期 worker 的 `complete/fail` 被拒。可重试失败退避进入 `retry_wait`，耗尽进入 `dead`。
- **人物分离。** 消息只表示发生过什么；Handoff 终态不修改 Issue。Issue 关联是后续可选能力，不是消息或交接的前置条件。
- **outbox 只做唤醒摘要。** 写入 `channel/message`、`handoff/queued`、`handoff/completed` 等事件，payload 只含 ID、序号、角色与状态，不含正文、结果或租约凭证。
- **暂停只停新接力。** `pauseChannel` / `resumeChannel` 需 `channel.manage` 且仅频道 owner 可调用；`AgentChannelRecord.pausedAt` 暴露在读模型。暂停后 `inbox` 隐藏 queued Handoff、`accept`/`requestHandoff`/手动 `retry` 返回 `channel/paused`、`releaseDue` 不放出 `retry_wait`；普通消息、进行中租约的 heartbeat/complete/fail/cancel 与人工作业不被阻断。恢复后 queued 与已到期 retry 重新可取，暂停/恢复各只发一次无正文 `channel/paused` / `channel/resumed` 摘要。
- **请求预算按频道滑动窗口计数。** `ChannelPolicy.maxRequestsPerWindow` 与 `requestWindowMs` 必须成对提供或省略；计数对象是频道内 `createdAt > now-window` 的 Handoff（包括手动 `retry` 创建的新 Handoff），达到上限时 `createHandoff` 在写消息前返回 `channel/rate-limited`；HTTP 映射 `429`。同 requestId 的幂等重放仍返回原结果。默认不限制；预算不统计普通消息，也不是 token/费用预算。
- **请求深度与显式用量预算。** `requestHandoff` 可带同频道 `replyToMessageId`；消息 `replyToMessageId` 形成因果父边，`requestMessageId` 继承根请求，Handoff 持久化 `rootRequestMessageId / chainDepth`。根请求 depth=1，回复到已有 Handoff 链的消息 depth=父链+1，回复普通闲聊的新请求重新从 depth=1 开始；`policy.maxRequestDepth` 在写消息前拒绝超限 `channel/depth-exceeded`。`complete/fail` 可带显式 `usage { tokenUnits?, toolCalls?, costMicros?, source? }`，costMicros 为整数微美元（1 USD=1,000,000 micros）且只在适配器实际报告时记账、缺失保持未知。每次 attempt 追加到 `agent_channel_usage` 账本，缺失指标保持未知、不推算为 0；`policy.maxTokensPerChain / maxToolCallsPerChain / maxCostMicrosPerChain` 按根链汇总。`complete` 在配置对应预算时缺少该指标返回 `channel/usage-required`；累计达到上限后新嵌套 request/手动 retry/queued accept 返回 `channel/budget-exhausted` 并写无正文 `channel/budget-exhausted` 摘要。已开始的 attempt 可完成并如实记账，因此可能超过上限一个执行窗口；无预算时 usage 可选，失败 attempt 可通过 `WorkerTaskError.usage` 报已知部分用量。`tokenUnits` 是适配器显式上报单位：OpenCode 为 JSON `step_finish.tokens` 各项之和，DSH ACP 为 `usage_update.used` 高水位，不是统一计费金额。
- **Webhook 订阅与签名投递。** 频道 owner（`channel.manage` + 频道 owner）可 `registerWebhook({channelId,url,events?})`；URL 必须 https，只有 loopback 接收器允许 http，禁止 URL 内凭据；`events` 为 `*` 或最多32个 `channel/...`/`handoff/...` 精确事件名，默认 `*`，每频道最多10个订阅。注册只从当前 outbox head 起监听未来事件并返回一次 `signingSecret`（`whsec_` 前缀）；`listWebhooks`/GET 读模型永不返回 secret（DB 需保管用于签名）。`ChannelWebhookDispatcher` 周期把匹配且属于该频道的 outbox 摘要转成持久 `pending` delivery，HTTP POST JSON `{id,type,channelId,createdAt,data}`；只含摘要 payload，不含消息/结果正文。请求头 `Matter-Signature: t=<unix>,v1=<hex>` 是 HMAC-SHA256(`"<t>.<rawBody>"`, secret)，另有 `Matter-Webhook-Id`、`Matter-Event-Type`、`Matter-Delivery-Attempt`、`Matter-Timestamp`。2xx → delivered；408/429/5xx/超时/网络错误按指数退避重试至 `maxAttempts` 后 dead；其他 4xx/3xx立即 dead，记录 `lastHttpStatus/lastError/lastAttemptAt/nextAttemptAt/deliveredAt`，不记录响应正文。至少一次投递语义（进程崩溃或确认前窗口可重投同一 webhook id，接收方应按 id 幂等）。V21 在 `agent_channel_webhook_dispatcher_lease` 持久单行 leader 租约：每个 dispatcher 实例默认随机 `ownerId`，可配 `ownerId`/`leaseTtlMs`/`claimTtlMs`（正安全整数；默认 TTL 30000ms、claim 默认 max(30000, timeoutMs+5000) 且必须大于 timeoutMs）。仅无租约/租约过期/自身 owner 的实例可取得或续租；接任与过期重取将 `fencingToken` 加一，follower 不扫描不发送并返回 `leader:false, leaseToken:0`。持租者逐 attempt 按当前域时钟续租；每次 HTTP 前在同一 immediate 事务原子预留：`attemptCount+1`、`nextAttemptAt=now+claimTtlMs`、`lastAttemptAt=now`。结算只接受同 `attemptCount` 的 pending 记录，被回收后的旧 leader 结算为 stale 且不写状态/遥测；可见性到期后新 leader 以下一 attempt 重试。若进程在预留最后一次 attempt 后崩溃，到期 pending 残留不再发 HTTP，直接 dead 且 `lastError=delivery_attempts_exhausted`。自动探针也用 `nextProbeAt` 临时占用至 claim deadline，只有 mark 匹配的占位者可结算。`run` 在信号 abort 的 finally 优雅释放本 owner 租约（`leaseExpiresAt=0`），下任立即接任并提升 token；`releaseLeadership()` 只释放本实例持有的有效租约。`ChannelWebhookTickResult` 暴露 `leader` 与当前 `leaseToken`。多进程须共享同一 SQLite 数据库/文件且时钟偏差显著小于 TTL 与 claim 余量；租约与预留防止并发重复发送和旧结算覆盖，但超时/暂停超过 claim deadline 仍可能重投，不提供 exactly-once。`removeWebhook` 删除订阅及其deliveries。`replayWebhookDelivery({channelId,deliveryId})` 仅频道 owner 可调用，只允许 `dead` 投递：保留同一 id/事件/subscription 重置为 `pending`、`attemptCount=0`、`nextAttemptAt=now`并清除上次失败/HTTP/deliveredAt，由 dispatcher 再次按尝试次数上限投递；非 dead 返回 `webhook/invalid-state`，不存在返回 `webhook/not-found`。V18 持久 `replay_count` 与 `last_replayed_at`：每次成功人工重放递增计数并写本次域时间；同一投递再次 dead 后，距上次人工重放不足 `WEBHOOK_REPLAY_COOLDOWN_MS=60000` 或已用满 `WEBHOOK_MAX_REPLAYS=3` 次人工重放，返回 `webhook/replay-throttled`（HTTP 映射 429）且不改状态/不写 wakeup；冷却边界 elapsed≥60000ms 才允许下一次。限额按 delivery，不按 event/subscription；新 dead letter 独立计数，普通 dispatcher 退避/重投不消耗人工额度。读取视图含 `replayCount` 与可选 `lastReplayedAt`，重放/dispatcher 摘要也带这些无正文数值。重放成功和 dispatcher 对 delivered/pending/dead 的每次更新都写 `channel/webhook-delivery` 无正文摘要事件，SSE 会唤醒面板刷新管理状态。dispatcher 不把任何 `channel/webhook-*` 内部投递遥测当作业务事件转发，即使订阅为 `*` 也不自激增队。投递进入终态 `dead`（不可重试4xx/3xx、耗尽重试的408/429/5xx，或网络/超时耗尽）时 dispatcher 在同一事务将订阅 `consecutiveFailures+1`（暂时5xx退避仍pending不改）；成功 `delivered` 将该streak重置为0。`ChannelPolicy.webhookFailureThreshold` 为可选正整数（创建频道policy，默认1；非法0/小数/负数拒绝），达到阈值时自动置 `enabled=false` fail-closed并写无正文 `channel/webhook-disabled` 摘要（webhookId/deliveryId/attempt/HTTP/error/reason=dead_delivery/consecutiveFailures/threshold，无secret/响应正文）；未达阈值保持enabled并将streak暴露在订阅视图。停用后扫描/投递/人工重放均停止，已入队pending保留、未扫描业务事件留待恢复。`setWebhookEnabled({channelId,webhookId,enabled})` 仅 owner/`channel.manage`，布尔值校验；相同状态幂等无事件，改变时更新updatedAt并写无secret `channel/webhook-enabled|disabled` 摘要（reason=manual、by actor）；重新启用会把 `consecutiveFailures` 重置为0并保留游标/历史/secret，下个tick可处理积压业务事件和due pending，再按同一阈值从零累计终态dead；手工停用保留已有streak。`rotateWebhookSecret({channelId,webhookId})` 仅频道 owner/`channel.manage`：生成新随机 `whsec_` secret并原子更新同一订阅的 `secret/updatedAt`，只在该次结果返回一次；ID/URL/事件/enabled/游标/已有deliveries/replay账本均保留。旧secret不再用于后续新投递签名；已签名在途请求或历史签名不会被追溯改变，新事件由dispatcher重读订阅使用新值。不存在订阅为 `webhook/not-found`；列表/GET/outbox/api结果均不回显旧或已保存secret。
- **权限。** `@matter/authorize` 的频道动作先做 workspace 角色判断，领域再检查频道 participant：observer 只读、worker 可写并接单、owner 管理参与者、暂停与归档及 Webhook。`member.kind` 不参与授权。

可选项目引用：`linkIssue` / `linkDocument` 只保存已有 Issue/Document 的 id；`promoteToIssue` 在事务内从 request 消息创建新 Issue，并把 `linkedIssueId` 写回 Handoff。标题/状态/正文不会复制或同步，Handoff 完成不改变 Issue 状态。

## Model Experience

#### What the model sees

MCP `matter_channel` 工具的参数 schema 与动作结果；消息正文只在授权读取时返回，不在 outbox 事件中重复出现。

#### Token effect

无隐式提示词注入。工具 schema 固定一份；读取消息/交接结果的 token 消耗与返回内容成比例。

#### KV Cache effect

无。模型调用不改变既有提示词前缀。

## Known Limitations and Deferred Work

- `@matter/mcp/http` 提供每请求 PAT 的 `/mcp` JSON 模式、仅 `channel.work` scope 可用的 worker RPC、认证 GET 读模型与 `GET /channels` 参考页面；`createMatterHttpsServer` 直接接收部署方提供的 PEM 做 TLS 终止，证书签发/信任或 VPN 拓扑由部署层拥有；生产已将Host绑定127.0.0.1并通过`tailscale serve --https=443`以Tailscale签发的受信证书终止TLS、内存中反代到loopback自签后端，外部不再使用自签或SSH隧道。
- `matter_channel` 对非空 PAT scope 强制匹配 `channel.*`；空 scopes 仍按旧部署约定。Remote/SSE 与 MCP `matter_watch/poll` 已按当前 participant 过滤频道事件；隐藏帧仍推进游标。
- 领域导出 `ChannelScheduler` / `createChannelScheduler`；Host 组合必须在单进程内运行周期维护并避免多调度器竞争。`tick` 周期调用 `recoverExpired` 与 `releaseDue`，领域事务仍是正确性来源；过期的 `leased` 需回收，到期的 `retry_wait` 需放出后才重新进入 inbox。
- `@matter/ui-agent-channel` 提供原生 React 频道面板（GET 读模型 + `matter_channel` 动作 + 认证 SSE 自动刷新/断线续传）与旧 `/channels` 参考 iframe；手工 PAT 仅存在组件内存，尚无 SSO/Matter Remote gateway。消息只追加，不允许编辑或撤回；人工重试 `retry` 只能对 `failed/dead` 创建新的请求消息与 Handoff。
- 一个 Handoff 同时只有一个租约；消息只追加，不允许编辑或撤回；人工重试 `retry` 只能对 `failed/dead` 创建新的请求消息与 Handoff。请求预算只限制新 Handoff 数量；token/tool/cost 预算依赖调用方显式上报，缺失指标不估算；costMicros 仅支持显式微美元，不做多币种换算或 DSH 缺失成本推算，尚无自动循环检测。Webhook 只投递频道摘要事件，不替代 MCP 唤醒；原生面板可注册 URL/事件过滤、仅内存显示一次签名密钥并在隐藏/切换后清除、两步确认轮换签名密钥、两步确认删除订阅及投递、重放 dead 项并显示人工重放次数；V21 dispatcher 多实例选主/续租/attempt fence 已持久化，V22 探针失败已支持有界指数退避、对称抖动与独立告警历史；V24原生主面板由 `ChannelPolicyEditor` 覆盖完整租约/重试/频控/深度/显式预算/Webhook 治理共16字段并通过同一 `updatePolicy` 提交，尚有告警邮件/Slack等其它通道或 leader 健康管理UI未做；旧六字段WebhookPolicyEditor保留兼容，运行时策略API始终可改全部允许字段；owner `updateWebhook({channelId,webhookId,url?,events?})` 仅改URL/事件过滤并校验HTTPS/loopback/事件白名单，ID/secret/enabled/streak/游标/deliveries/replay账本保留；无变更幂等，写无secret `channel/webhook-updated` changedFields。后续新扫描按新过滤/URL；已入队或重试投递会发往新URL，不追溯完成投递。原生订阅行支持内联编辑URL/事件、保存/取消。启用 Host 的实例运行 dispatcher，至少一次语义需接收方按 `id` 幂等。V19起 ChannelPolicy另有 webhookReplayCooldownMs（非负整数默认60000）与 webhookMaxReplays（非负整数默认3），replay按频道策略执行，0冷却无需等待、0上限禁人工重放。 V20新增 `webhookProbeIntervalMs` 非负整数默认0（关闭）；自动停用的订阅在持久 `probe_failures/next_probe_at` 上按间隔发送HMAC签名 `webhook/probe` 合成健康探针（不计业务delivery/usage），非2xx/超时递增探测失败并按固定间隔重排，2xx自动恢复enabled/streak0/probeFailures0并清排期，摘要channel/webhook-probe-failed或channel/webhook-enabled reason=probe_succeeded无secret；手工启停清空排期且手工disabled不探测。V22以 `webhookProbeMaxIntervalMs` 正整数（>=base，默认动态max(base,3,600,000)）界定期望延迟、以 `webhookProbeJitterPercent` 整数0..100（默认20）控制对称抖动：第N次失败名义 `min(cap,base×2^(N-1))`，offset为 `[-floor(nominal×J/100),+range]` 内均匀整数，最终 `delay=max(0,min(cap,nominal+offset))`；首失败nominal=base，合法随机/畸形值clamp/回落。alert历史落 strict `agent_channel_webhook_alert`（id/workspace/channel/subscription/kind/created_at/payload_json），仅dispatcher自动停用`auto_disabled`、探针失败`probe_failed`（probeAttempt/probeFailures/nominalDelayMs/jitterMs/delayMs/capped/nextProbeAt/HTTP/error）及探测恢复`probe_recovered`（probeAttempt/failedProbes/HTTP）生成，无正文/secret；每频道保留最新200条、其余prune。`listWebhookAlerts`参与者可读，GET详情投影`webhookAlerts`及MCP action同名支持1..200 limit（非法拒绝）；删除订阅同时删其alerts，手工人为启停/普通投递不生成自动告警。V23新增 `purpose: business|alerts` 订阅（默认business，旧行迁移默认business）：alerts sink注册只接受events `["*"]`，只接收新的内部outbox事件 `channel/webhook-alert` 摘要，且不接收业务事件/内部delivery遥测或自己的告警（`webhookId===sink.id`跳过）以防自激；提醒正文只含alertId/channelId/at/webhookId/kind及该告警的非秘密字段。告警经与业务投递相同的签名HMAC-SHA256、独立重试/死信/自动停用/探针租约流水线发送到sink当前URL/secret，delivery.eventType=`channel/webhook-alert`；sink发送失败也会按阈值自动停用并生成自己的auto_disabled告警历史，但不会回发自己；被其他alert sink转发。删除订阅清其alerts/deliveries；`updateWebhook`对alerts只可改URL/保持`["*"]`，拒业务事件过滤；rotates/enable保留purpose。V23在alert持久`acknowledged_at/by`：`acknowledgeWebhookAlert({channelId,alertId})` 仅频道owner/channel.manage，校验alert属于channels/workspace；首次写双方元数据、写一条无secret `channel/webhook-alert-acknowledged` outbox审计摘要，重复确认同alert幂等不变不写事件（不可覆盖确认人/时间）；审计事件不被任何业务或alert sink转发。列表视图含optional acknowledgedAt/acknowledgedBy；删除订阅会一并删除其告警（包括确认记录）。 updatePolicy({channelId,policy,requestId?}) 可运行时补丁更新policyJson：未知字段/非法值拒绝、零值有效、可选null清除回默认、required不可null、空补丁幂等；写仅changedFields的无正文channel/policy-updated摘要。V24原生主面板的 ChannelPolicyEditor 编辑全部16个允许字段：leaseMs/maxAttempts/retryBaseMs/retryCapMs；可选配对maxRequestsPerWindow+requestWindowMs；可选正整数maxRequestDepth/maxTokensPerChain/maxToolCallsPerChain/maxCostMicrosPerChain；以及六个Webhook治理字段。可选预算空表示未设置并从patch省略，清除原本持久字段才发送null；成本只编辑显式微美元，仍无多币种/汇率或DSH缺失成本估算。旧 WebhookPolicyEditor 六字段仍导出供专项管理，非主面板重复编辑器。
