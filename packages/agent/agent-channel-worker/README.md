# @matter/agent-channel-worker

## Summary

Agent Channel 的运行时无关 Worker 循环：以独立 Agent member 身份轮询自己的 inbox，接单取租约，在执行期间心跳续租，把运行时结果写为 result 消息并 complete；显式分类的失败进入 retry_wait/dead，未知副作用失败默认不自动重试。内置 `DshAcpRuntime`：每个 Handoff 启动专用 `dsh --profile acp` 子进程，完成初始化/new/prompt，按策略回答一次性权限并收集已提交 assistant 文本；`OpenCodeCliRuntime` 用专用 session id 调用 `opencode run --session …`，固定模型/agent/工作目录，默认不启用 `--auto`，以 stdout 最终文本为 result 并处理超时、取消与失败分类。

## Use this package

```ts
import { ChannelWorker } from "@matter/agent-channel-worker"

const worker = new ChannelWorker({ member, client: channelService, runtime, heartbeatMs: 60_000, pollMs: 500 })
const stop = new AbortController()
await worker.run(stop.signal)
```

`client` 只需具有 Agent Channel 服务的 `inbox / accept / heartbeat / complete / fail / readMessages`；本机可直接传领域服务，远程 Worker 传 `createRemoteWorkerClient({ baseUrl, token })`。远程客户端对每个请求调用 `POST /api/v1/agent-worker` 并带独立 `channel.work` PAT，不打开数据库。

## Understand the implementation

`runOnce` 取 inbox 的第一条可用 Handoff 并 `accept`；竞态失败跳过。任务正文从 request message 读取，不复制到 Worker 配置。运行期间定时调用 `heartbeat(member, handoffId, leaseVersion)`；`runtime.execute` 得到结果后以确定性的 requestId 调 `complete`，异常按 `WorkerTaskError.retryable` 分类后调 `fail`。未知异常默认 `retryable=false`，避免把可能已经产生副作用的失败自动重跑。

`run(signal)` 循环轮询，空队列等待 `pollMs`；领域结算/连接异常通过 `onError` 报告后继续，直到 signal 中止。`ChannelScheduler.tick(time?)` 依次调用 `recoverExpired` 与 `releaseDue`，`run(signal)` 按 `intervalMs` 周期回收过期租约并放出到期重试；领域事务仍是唯一正确性来源。Worker 不修改 Issue、不直接打开数据库、不向模型暴露 lease token。

`resolveWorkerToken({ envVar, keychain: { service, account } })` 从环境变量或 macOS Keychain 读取独立 `channel.work` PAT；Keychain 入口先找 `envVar`，再调用 `/usr/bin/security find-generic-password -s <service> -a <account> -w`，令牌不在 argv、配置或日志中。建议配置 `security add-generic-password -U -a <instance> -s matter-agent-channel -w <PAT>`，由 Worker 启动时解析；本包不负责写入/轮换 keychain。

`parseWorkerDaemonConfig` / `runWorkerDaemon` 读取不含 PAT 字面量的 JSON 配置（只允许 `token.envVar` 或 `token.keychain` 引用），按 runtime 构造远程 Worker 并运行到信号取消。`renderLaunchdPlist` 生成用户 LaunchAgent plist XML，拒绝把 token/secret 放进环境变量；安装到 `~/Library/LaunchAgents`、`launchctl bootstrap`、Keychain 写入/轮换与真实守护运行由部署层完成。

`smoke:tools`（`scripts/live-tool-smoke.ts`）按 `MATTER_TOOL_SMOKE_RUNTIME=opencode|dsh` 与 `MATTER_TOOL_SMOKE_MODE=write|retry|deny` 执行真实模型工具写入、注入一次可重试失败或 DSH 越界默认拒绝的现场取证，消耗真实模型额度；只用于临时目录，不是跨机/守护验收。

## Model Experience

不向模型注入提示词。Worker 宿主接收运行时的最终文本作为结果消息；运行时内部工具/权限由 DSH ACP 或 OpenCode 适配器拥有。

## Known Limitations and Deferred Work

- `DshAcpRuntime` 已通过模拟 ACP 子进程单测，尚未在真实 DSH/跨机环境做端到端验收；OpenCode 适配器仅通过模拟 CLI 子进程测试，未在真实 OpenCode/跨机环境验收；守护进程安装、TLS 与远程 MCP 客户端仍未实现。
- `ChannelScheduler` 只是周期驱动；守护进程安装、主从选主和多实例并发调度器治理仍未实现。
- Keychain 读取器、daemon 配置解析和 LaunchAgent plist 渲染仅经注入/单测；尚未在 Air/mini 上实际安装 launchd、写入生产 Keychain 或轮换，也未做过进程崩溃恢复验收。
- `RemoteWorkerChannelClient` 只支持 Bearer HTTP（默认 30s RPC 超时、无重试）；TLS/VPN 由部署层负责，尚未接真实跨机 DSH/OpenCode。
- 并发默认由外部 supervisor 控制；一个 Worker 实例一次只处理一条 Handoff。
