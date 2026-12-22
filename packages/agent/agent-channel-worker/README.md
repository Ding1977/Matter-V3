# @matter/agent-channel-worker

## Summary

Agent Channel 运行时无关 Worker：认证后维护在线 presence、轮询 inbox、接单租约/心跳/回写结果，经受限 RPC 上报显式 usage 与运行时会话标识；未知异常不自动重试。

## Use this package

```ts
import { ChannelWorker } from "@matter/agent-channel-worker"

const worker = new ChannelWorker({ member, client: channelService, runtime, heartbeatMs: 60_000, pollMs: 500 })
const stop = new AbortController()
await worker.run(stop.signal)
```

`client` 只需具有 Agent Channel 服务的 `registerWorker / heartbeatWorker / inbox / accept / heartbeat / complete / fail / readMessages`，可选 `release`；本机可直接传领域服务，远程 Worker 传 `createRemoteWorkerClient({ baseUrl, token })`。远程客户端对每个请求调用 `POST /api/v1/agent-worker` 并带独立 `channel.work` PAT，不打开数据库；`RemoteWorkerChannelClient` 实现 `release`，`/api/v1/agent-worker` 接受 `release` operation（沿用 `channel.work` scope 与成员检查）。`WorkerChannelClient.release?` 可省略，旧自定义客户端退化为等待租约过期。`run(signal)` 启动时 `registerWorker` 并在运行期间按 `presenceMs`（默认 20s）调用 `heartbeatWorker` 上报在线；complete/fail 携带运行时返回的 `sessionId` / `provider` 与 `workerId`，由服务端按 Handoff 的 `linkedIssueId` 写 `session_link`。`redeemWorkerRegistration({ baseUrl, code, name, ... })` 调用匿名 `POST /api/v1/agent-register` 一次性兑换成员与 PAT。

## Understand the implementation

`runOnce` 取 inbox 的第一条可用 Handoff 并 `accept`；竞态失败跳过。任务正文从 request message 读取，不复制到 Worker 配置。运行期间定时调用 `heartbeat(member, handoffId, leaseVersion)`：间隔取配置 `heartbeatMs` 与已接受租约窗口 `leaseExpiresAt - updatedAt` 的一半两者较小值（至少 1ms），因此频道租约比配置周期短时仍会在到期前至少续租两次；`runtime.execute` 返回文本或显式 `{output, usage}`，后者以 `complete(...usage)` 上报，`WorkerTaskError.usage` 随 `fail` 上报已知部分。未知异常默认 `retryable=false`，避免把可能已经产生副作用的失败自动重跑。OpenCode CLI usage 是该 session JSON 各 step token 字段之和、工具调用数与 `Math.round(sum(cost)*1e6)` micro-USD；DSH ACP 与 OpenCode ACP 的 `tokenUnits` 都是 ACP `usage_update.used` context 高水位、工具数为唯一 tool_call id，且没有 provider cost 时省略 `costMicros`（显式 source 分别为 `dsh-acp:…`/`opencode-acp:…`）。它们不可当作同一计费单位比较，缺失 token/tool 指标保持未知且不估算。`runOnce` 在 signal 已中止时不读取/领取任务；accept 后、`runtime.execute` 开始前若 abort（含读取 request 期间/之后），立即经 `client.release` 归还为 queued；release RPC 失败只 `onError` 并保持 leased；execute 已开始后的 abort 或心跳失租不 release。每个 Worker 实例生成随机 nonce，accept/complete/fail/release 的 requestId 都带该 nonce，同成员多实例不会复用彼此的幂等记录。运行时正常返回结果后，`complete` 的确定性 4xx 拒绝（如 `channel/invalid-request`）只试一次，先心跳确认租约仍有效，再以 `fail(errorCode:"RESULT_REJECTED", retryable:false)` 终态结算并保留 usage；瞬时错误以同 requestId 最多重试三次，仍失败只 `onError` 并保持 leased；租约/凭据丢失不走 `fail`。心跳错误中的 `unauthorized`/`forbidden` 也按租约/凭据丢失中止 runtime 且不写 `fail`，其他心跳错误只经 `onError` 报告。

`DshAcpRuntime` 与 `OpenCodeAcpRuntime` 共用 ACP v1 客户端核心。每 Handoff 启动专用子进程：DSH 参数 `--profile acp`；OpenCode 参数 `acp` 且每次新 session，不复用旧 CLI 的专用 `sessionId`。两者只在 `session/request_permission` 到达时按 `permission` 处理：缺省 `deny` 静态拒绝，DSH 可显式 `allow-once`，`ask` 调用异步 `onPermissionRequest(task,prompt,signal)`；缺少回调、回调同步抛错/异步拒绝、子进程退出或调用方 abort 都 fail-closed，不允许默认放行。提示包含 JSON-RPC requestId、toolCallId、从 tool_call/update 合并的 title/kind 与 options；批准仅选 kind `allow_once`（不选 OpenCode 同时提供的 `allow_always`），拒绝/过期选 `reject_once`，取消或失租回 `cancelled`。DSH 把拒绝作为模型可读的普通工具结果继续；OpenCode 的 ACP server 在 reject 后通常返回 `stopReason:"cancelled"` 且无 assistant 文本，因此适配器用非重试 `WorkerTaskError` 分类为 `OPENCODE_PERMISSION_DENIED`/`_EXPIRED`/`_CANCELED`，携带当时已报告的 usage，不伪造完成结果。适配器把回调信号绑定到 task abort 与子进程退出，强制取消记录 `ABORTED`。任务 abort 会立即拒绝挂起的 `session/new`/`session/prompt`；清理时先关闭 stdin、等待短退出，再经 SIGTERM→有界宽限→SIGKILL 并在子进程退出后结算；OpenCode CLI 的取消/超时同样等待子进程退出后才 reject。

守护 `createDaemonWorker` 为 `kind:"dsh",permission:"ask"` 或 `kind:"opencode",transport:"acp",permission:"ask"` 接上同一个 `RemoteWorkerChannelClient.requestPermission / permissionDecision / cancelPermission` 桥：ACP JSON-RPC id 作为该 attempt 的幂等 requestId，展示受限 tool label，按 `permissionPollMs`（默认 250ms）轮询，最长 `permissionTimeoutMs`（正安全整数、不得大于 Host 120000ms TTL，默认 120000ms）。传输/畸形响应只重试到本地截止且绝不自动批准；lease/授权错误立即终止；超时报告 `timed_out`，task abort 或子进程关闭观察为回调信号中止并报告 `aborted`，随后返回取消/过期/拒绝结果。Host 返回 approved/denied/expired/canceled 或 lease 失效时 Worker 立即收敛；已读取 approved 后的迟到 abort 会先尝试撤回。OpenCode 自己的 permission 规则决定哪些工具发 ask；Worker 的 `permission:"ask"` 只负责把已发出的提示接到 Matter，不会放宽运行时策略。审批响应必须通过严格 DTO 校验（id、状态、expiresAt、handoffId、leaseVersion）；畸形响应按传输失败仅重试到截止，不自动批准。RPC 的 per-call `signal`/剩余 `timeoutMs` 同时覆盖 fetch 与响应体读取，撤回 cancel 调用也带短超时。首个 `requestPermission` 在途 abort/timeout 时，会用同一 requestId 补查以取得可能已创建的审批 id 再撤回；补查不改变本地 fail-closed 结果。

`run(signal)` 循环轮询，空队列等待 `pollMs`；领域结算/连接异常通过 `onError` 报告后继续，直到 signal 中止。`ChannelScheduler.tick(time?)` 由 `@matter/agent-channel` 拥有并从本包保留同名导出，依次调用 `recoverExpired` 与 `releaseDue`；Host 组合运行其周期循环，Worker 自身不拥有租约或重试队列，领域事务仍是唯一正确性来源。

`resolveWorkerToken({ envVar, keychain: { service, account } })` 从环境变量或 macOS Keychain 读取独立 `channel.work` PAT；Keychain 入口先找 `envVar`，再调用 `/usr/bin/security find-generic-password -s <service> -a <account> -w`，令牌不在 argv（读取命令的 `-w` 无值）、配置文件或日志中。写条目由部署方执行；读取器不写/轮换 Keychain。`envVar` 允许 supervisor 从受保护的运行时环境注入，包装脚本如把值落到磁盘 secret 文件则是部署方的过渡方案，安全等级低于 Keychain。

`parseWorkerDaemonConfig` / `runWorkerDaemon` 读取不含 PAT 字面量的 JSON 配置（只允许 `token.envVar` 或 `token.keychain` 引用），按 runtime 构造远程 Worker 并运行到信号取消。OpenCode 旧 CLI transport 需要专用 `sessionId`，不接受 permission 桥字段；`transport:"acp"` 不接收 CLI 的 `sessionId/model/agent/autoApprove`，`permission` 仅 `deny|ask`，并校验 `timeoutMs/startupTimeoutMs/permissionTimeoutMs/permissionPollMs` 为正安全整数且 permission 等待参数不超过 Host TTL。未知 `env/extra` 不进入规范化 runtime。`renderLaunchdPlist` 生成用户 LaunchAgent plist XML，拒绝把 token/secret（含 64-hex PAT 值）放进环境变量；部署层负责安装到 `~/Library/LaunchAgents`、`launchctl bootstrap`、凭据写入/轮换与多实例治理。`scripts/agent-channel/worker.ts` 是 bundle 前的守护入口，`scripts/agent-channel/host.ts` 是单 Host TLS 与维护循环的部署组合，`rotate-worker-pat.ts` 是 DSH/OpenCode 通用 Worker 的 Keychain PAT 两阶段轮换 runner。它校验成员、runtime kind、规范 service/account 与无字面量 token config；`prepare` 签发同成员 `channel.work` 新 PAT，只在临时 Keychain 存入并通过旧/新 RPC200 后原子切换 config；`revoke` 仅在旧 RPC401/新200并把存活新值写回规范 account、删除临时 account、恢复规范 config 后记录成功。Host 本地直接访问 SQLite，其他机器用 `MATTER_ROTATE_AUTHORITY_SSH` 调同一 bundle 的 authority-only 命令，token 只经加密 stdio，不出现在 SSH argv、明文文件或日志；本地 `/usr/bin/security add ... -w` 的短暂子进程 argv 仍是部署适配器限制。Keychain 读取区分缺失（exit 44）与其他读取失败，只有确定不存在才视为没有账户；`security add ... -w` 失败的错误只含 account 与退出码、不携带 PAT/argv；错误文本与报告经脱敏（含 32+ hex secret）。`rotate-worker-pat.ts` 的 prepare/revoke/abort 持跨进程目录锁，status 不等待锁。

`scripts/agent-channel/rotate-worker-pat-batch.ts` 是跨机批量协调器，配套 `worker-pat-batch.ts` 纯 saga 库与 `worker-pat-batch.spec.ts` 7 个故障注入测试。非秘密 manifest（version=1、safe batchId、1..32 targets）为每个 Worker 指定 userId/workerId/runtime、uid、绝对 node/rotation-bundle 路径、worker launchd label、local/ssh 执行方式及仅含 HOME/PATH/MATTER_ROTATE_* 的配置；manifest loader 拒绝 token/secret/password 环境键、Bearer/whsec_/PAT 值及未知字段。CLI `rotate-worker-pat-batch <prepare|commit|rollback|status> <manifest>` 在目标账号 `gui/<uid>` 的一次性 `RunAtLoad=true/KeepAlive=false` LaunchAgent 内运行原 `rotate-worker-pat.mjs`，stdout 只解析非秘密 JSON，临时 plist/out/err 删除；远程以 SSH+scp 投递，不传 token。Worker-side `status` 只读 Keychain/authority/config 并报告 canonical/temporary token ID、live/rpc/scope、config引用；`abort` 仅在 canonical 仍live时撤销临时 replacement、删临时 account、恢复规范 config 并核对旧 RPC200/临时401；commit 后 `abort` 是 canonical no-op，绝不撤销存活新值。`prepare` 在签发后任何失败自动撤销未使用新 PAT、删除临时account、恢复原config；`revoke` 可恢复“旧已撤销但未promote”及“canonical已是新值但临时仍在”的中间态。协调器 prepare 逐目标签发/切引用→kickstart真实Worker并等pid/runs变化→向 `matter_channel.request` 派发真实模型任务核对结果消息包含随机非秘密 marker；任何目标失败自动对已prepare目标及失败目标逆序abort并再次重启、派真实任务证旧规范凭据可用。全部成功报告 `prepared`。commit 先 status 必须全部 `prepared`；逐目标 revoke，每次失败可重查status并最多重试一次，若canonical tokenId等于prepare临时新ID则确认已提交；否则对仍未提交目标逆序abort，已提交目标不得回退旧值，最终重启全部Worker并用canonical新/回滚旧凭据跑真实任务。提交后的回滚不会复活已revoked旧PAT。显式rollback只补偿未提交临时值。结果/报告只写non-secret IDs、状态、marker、pid/任务ID，0600落盘；协调器需要机器自身或SSH可用的owner Keychain凭据仅内存读取，不写日志/报告。每阶段返回 `prepared|committed|rolled-back` 才exit0，失败/partial/recovery-required/verification-failed exit1；commit preflight 失败时，有 prepared 目标且未请求补偿返回 `recovery-required`，已补偿返回 `failed`，不会假成功。真实任务 marker 对 target id 追加 sha256 摘要前缀，规范化后不同 id 不碰撞。限制：无自动目标发现、无跨机线性一致的两阶段提交；revocation是commit边界，commit中不可撤销的部分只做自动补偿剩余目标与向前恢复，不保证全批回到旧凭据；worker-side `security add-generic-password -w` 短暂argv仍存在；任务验证会消耗真实模型额度并在配置频道（生产CHN-1）写审计 Handoff/usage；默认无人工退避调度，显式重跑status/commit用于恢复。

`smoke:tools`（`scripts/live-tool-smoke.ts`）按 `MATTER_TOOL_SMOKE_RUNTIME=opencode|dsh` 与 `MATTER_TOOL_SMOKE_MODE=write|retry|deny` 执行真实模型工具写入、注入一次可重试失败或 DSH 越界默认拒绝，只用于临时目录与本机。`scripts/live-remote-retry-smoke.ts` 是远程测试客户端：从环境读取 owner 与 worker PAT，经真实 HTTP(S) RPC 让已认证 member 接单，先注入一次 `WorkerTaskError(retryable=true)`，等待 Host 调度器放出到期 `retry_wait`，再用真实 OpenCode/DSH 执行工具写入并验证 attempt 2；运行前须暂停同 member 的常驻 Worker，令牌不落日志；读取 owner/worker PAT 后立即从 `process.env` 删除两者，运行时子进程无法继承。

## Model Experience

#### What the model sees

不向模型注入提示词。Worker 宿主接收运行时的最终文本作为结果消息；运行时内部工具/权限由 DSH ACP 或 OpenCode 适配器拥有。

#### Token effect

无额外封装层提示词；消耗由外部运行时会话、任务内容与显式回报的 usage 决定。

#### KV Cache effect

无；本包不修改模型提示词前缀。

## Known Limitations and Deferred Work

- DSH ACP、OpenCode CLI 与 OpenCode ACP 适配器已有模拟子进程单测和真实模型工具/回复路径验收，但协议细节仍绑定已验证的 CLI/ACP 版本（真实 OpenCode 2.6.4）；OpenCode CLI 机器可读输出依赖 `--format json`，升级后须重跑真实冒烟。usage 指标是显式遥测：OpenCode token 字段之和与 DSH 上下文 used 高水位语义不同，未报告部分不估算为 0；尚无多币种换算、统一费用汇率或 DSH 缺失成本的估算补记；失败后未由运行时报告的隐式消耗无法补记。
- 失败只在 `WorkerTaskError.retryable=true` 时自动重试；未知异常和传输层 RPC 失败默认不重跑模型任务。租约过期回收与 `retry_wait` 放出依赖 Host 的 `ChannelScheduler`，本包不包含主从选主或多实例调度器治理。
- Keychain/daemon 配置/LaunchAgent 渲染与远程 RPC 已有单测和真实本机/双机路径；Air 与 mini 实例均实际由 launchd 从登录 Keychain 读取 Host 签发的独立 PAT。通用 `rotate-worker-pat.ts` 已分别在 `gui/<uid>` 实际轮换两台生产 Worker：Air OpenCode `USR-2` 的 `PAT-2→PAT-5`（remote-ssh-stdio authority）与 mini DSH `USR-3` 的 `PAT-4→PAT-6`（Host local-db），均旧/新并存 RPC200 → 重启用临时 Keychain 新值完成真实任务 → 撤销旧值后旧401/新200 → 写回规范 account、删除临时 account/config 引用并再次重启由规范 Keychain 完成真实任务。证据仅 token ID/状态。V22 批量 saga 已在生产完成 mini 单目标 prepare→真实任务→自动补偿 rollback（撤临时 PAT7、恢复旧 PAT6、重启后真实任务），随后跨机批量 Air+mini prepare（临时新 PAT8/PAT9，重启后真实任务）→commit（撤旧 PAT5/PAT6，旧 RPC401/新200；规范 Keychain 持有新值、删除临时 account/config 恢复）、重启并由新规范值完成真实任务；每阶段仅非秘密证据。仍无自动目标发现、自动调度重试队列、跨机线性一致事务或 Keychain `-w` 之外的写入器；commit 后的失败只可向前修复，不能恢复已撤销旧 PAT；无人值守登录恢复仍属部署层。
- DSH 与 OpenCode ACP 真人审批都是显式配置能力：DSH `permission:"ask"` 路由 ACP 升级提示；OpenCode 同时要求自身 permission 规则为 `ask`（如 launchd 非秘密环境 `OPENCODE_CONFIG_CONTENT={"permission":{"bash":"ask","edit":"ask"}}`）和 Worker `transport:"acp",permission:"ask"`，否则运行时不会发出提示。等待上限120秒且依赖 Worker 进程在线；超时/崩溃/失租/拒绝都 fail-closed，不自动重跑模型任务。OpenCode ACP 拒绝会失败该 Handoff（无伪造 assistant/result），DSH 拒绝继续由模型返回最终回复；`allow_always`/全局 `--auto` 均不被用于 Matter 人工审批路径。旧 OpenCode CLI 仍使用其原有专用 session 与 `--auto` 显式选项，无真人审批桥。
- `RemoteWorkerChannelClient` 只支持 Bearer HTTP(S)（默认 30 秒 RPC 超时、无传输重试）；每次调用可传 `signal`/`timeoutMs`，超时或取消覆盖 fetch 与响应体读取。TLS 根由 Node 运行时或部署环境提供，代理/隧道拓扑由部署层负责。
- 并发默认由外部 supervisor 控制；一个 Worker 实例一次只处理一条 Handoff。
