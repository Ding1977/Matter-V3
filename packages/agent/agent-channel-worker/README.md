# @matter/agent-channel-worker

## Summary

Agent Channel 的运行时无关 Worker 循环：以独立 Agent member 身份轮询自己的 inbox，接单取租约，在执行期间心跳续租，把运行时结果写为 result 消息并 complete；`execute` 返回字符串或 `{ output, usage }`，显式 usage 随 complete/fail 经 RPC 进入 Host 账本。显式分类的失败进入 retry_wait/dead，未知副作用失败默认不自动重试。内置 `DshAcpRuntime`：每个 Handoff 启动专用 `dsh --profile acp` 子进程，完成初始化/new/prompt，按策略回答一次性权限并收集已提交 assistant 文本、`usage_update.used` 高水位与唯一 `tool_call` id；`OpenCodeCliRuntime` 用专用 session id 调用 `opencode run --format json --session …`，汇总 `step_finish.tokens`、`step_finish.cost`（转整数 micro-USD）与唯一 `tool_use` id，纯文本兼容输出仍回退为文本但不伪造 usage；固定模型/agent/工作目录，默认不启用 `--auto`，处理超时、取消与失败分类并保留已发生的显式用量。

## Use this package

```ts
import { ChannelWorker } from "@matter/agent-channel-worker"

const worker = new ChannelWorker({ member, client: channelService, runtime, heartbeatMs: 60_000, pollMs: 500 })
const stop = new AbortController()
await worker.run(stop.signal)
```

`client` 只需具有 Agent Channel 服务的 `inbox / accept / heartbeat / complete / fail / readMessages`；本机可直接传领域服务，远程 Worker 传 `createRemoteWorkerClient({ baseUrl, token })`。远程客户端对每个请求调用 `POST /api/v1/agent-worker` 并带独立 `channel.work` PAT，不打开数据库。

## Understand the implementation

`runOnce` 取 inbox 的第一条可用 Handoff 并 `accept`；竞态失败跳过。任务正文从 request message 读取，不复制到 Worker 配置。运行期间定时调用 `heartbeat(member, handoffId, leaseVersion)`：间隔取配置 `heartbeatMs` 与已接受租约窗口 `leaseExpiresAt - updatedAt` 的一半两者较小值（至少 1ms），因此频道租约比配置周期短时仍会在到期前至少续租两次；`runtime.execute` 返回文本或显式 `{output, usage}`，后者以 `complete(...usage)` 上报，`WorkerTaskError.usage` 随 `fail` 上报已知部分。未知异常默认 `retryable=false`，避免把可能已经产生副作用的失败自动重跑。OpenCode usage 是该 session JSON 各 step token 字段之和、工具调用数与 `Math.round(sum(cost)*1e6)` micro-USD；DSH usage 是 ACP 报告的 context used 高水位且没有 provider cost 时省略 `costMicros`。两者不可当作同一计费单位比较，缺失 token/tool 指标保持未知且不估算。

`run(signal)` 循环轮询，空队列等待 `pollMs`；领域结算/连接异常通过 `onError` 报告后继续，直到 signal 中止。`ChannelScheduler.tick(time?)` 由 `@matter/agent-channel` 拥有并从本包保留同名导出，依次调用 `recoverExpired` 与 `releaseDue`；Host 组合运行其周期循环，Worker 自身不拥有租约或重试队列，领域事务仍是唯一正确性来源。

`resolveWorkerToken({ envVar, keychain: { service, account } })` 从环境变量或 macOS Keychain 读取独立 `channel.work` PAT；Keychain 入口先找 `envVar`，再调用 `/usr/bin/security find-generic-password -s <service> -a <account> -w`，令牌不在 argv（读取命令的 `-w` 无值）、配置文件或日志中。写条目由部署方执行；读取器不写/轮换 Keychain。`envVar` 允许 supervisor 从受保护的运行时环境注入，包装脚本如把值落到磁盘 secret 文件则是部署方的过渡方案，安全等级低于 Keychain。

`parseWorkerDaemonConfig` / `runWorkerDaemon` 读取不含 PAT 字面量的 JSON 配置（只允许 `token.envVar` 或 `token.keychain` 引用），按 runtime 构造远程 Worker 并运行到信号取消。`renderLaunchdPlist` 生成用户 LaunchAgent plist XML，拒绝把 token/secret 放进环境变量；部署层负责安装到 `~/Library/LaunchAgents`、`launchctl bootstrap`、凭据写入/轮换与多实例治理。`scripts/agent-channel/worker.ts` 是 bundle 前的守护入口，`scripts/agent-channel/host.ts` 是单 Host TLS 与维护循环的部署组合，`rotate-worker-pat.ts` 是 DSH/OpenCode 通用 Worker 的 Keychain PAT 两阶段轮换 runner。它校验成员、runtime kind、规范 service/account 与无字面量 token config；`prepare` 签发同成员 `channel.work` 新 PAT，只在临时 Keychain 存入并通过旧/新 RPC200 后原子切换 config；`revoke` 仅在旧 RPC401/新200并把存活新值写回规范 account、删除临时 account、恢复规范 config 后记录成功。Host 本地直接访问 SQLite，其他机器用 `MATTER_ROTATE_AUTHORITY_SSH` 调同一 bundle 的 authority-only 命令，token 只经加密 stdio，不出现在 SSH argv、明文文件或日志；本地 `/usr/bin/security add ... -w` 的短暂子进程 argv 仍是部署适配器限制。

`smoke:tools`（`scripts/live-tool-smoke.ts`）按 `MATTER_TOOL_SMOKE_RUNTIME=opencode|dsh` 与 `MATTER_TOOL_SMOKE_MODE=write|retry|deny` 执行真实模型工具写入、注入一次可重试失败或 DSH 越界默认拒绝，只用于临时目录与本机。`scripts/live-remote-retry-smoke.ts` 是远程测试客户端：从环境读取 owner 与 worker PAT，经真实 HTTP(S) RPC 让已认证 member 接单，先注入一次 `WorkerTaskError(retryable=true)`，等待 Host 调度器放出到期 `retry_wait`，再用真实 OpenCode/DSH 执行工具写入并验证 attempt 2；运行前须暂停同 member 的常驻 Worker，令牌不落日志。

## Model Experience

不向模型注入提示词。Worker 宿主接收运行时的最终文本作为结果消息；运行时内部工具/权限由 DSH ACP 或 OpenCode 适配器拥有。

## Known Limitations and Deferred Work

- DSH ACP 与 OpenCode CLI 适配器已有模拟子进程单测和真实模型工具/回复路径验收，但协议细节仍绑定已验证的 CLI/ACP 版本；OpenCode 机器可读输出依赖 `--format json`，升级后须重跑真实冒烟。usage 指标是显式遥测：OpenCode token 字段之和与 DSH 上下文 used 高水位语义不同，未报告部分不估算为 0；尚无多币种换算、统一费用汇率或 DSH 缺失成本的估算补记；失败后未由运行时报告的隐式消耗无法补记。
- 失败只在 `WorkerTaskError.retryable=true` 时自动重试；未知异常和传输层 RPC 失败默认不重跑模型任务。租约过期回收与 `retry_wait` 放出依赖 Host 的 `ChannelScheduler`，本包不包含主从选主或多实例调度器治理。
- Keychain/daemon 配置/LaunchAgent 渲染与远程 RPC 已有单测和真实本机/双机路径；Air 与 mini 实例均实际由 launchd 从登录 Keychain 读取 Host 签发的独立 PAT。通用 `rotate-worker-pat.ts` 已分别在 `gui/<uid>` 实际轮换两台生产 Worker：Air OpenCode `USR-2` 的 `PAT-2→PAT-5`（remote-ssh-stdio authority）与 mini DSH `USR-3` 的 `PAT-4→PAT-6`（Host local-db），均旧/新并存 RPC200 → 重启用临时 Keychain 新值完成真实任务 → 撤销旧值后旧401/新200 → 写回规范 account、删除临时 account/config 引用并再次重启由规范 Keychain 完成真实任务。证据仅 token ID/状态。runner 每次调用处理一个显式配置/Keychain实例，需操作员按实例顺序重启并跑真实任务；尚无单次跨机批量事务、自动选目标、调度重试/回滚或 Keychain argv 之外的写入器，正式受信公网 TLS/VPN 和无人值守登录恢复仍属部署层收口项。
- `RemoteWorkerChannelClient` 只支持 Bearer HTTP(S)（默认 30 秒 RPC 超时、无传输重试）；TLS 根由 Node 运行时或部署环境提供，代理/隧道拓扑由部署层负责。
- 并发默认由外部 supervisor 控制；一个 Worker 实例一次只处理一条 Handoff。
