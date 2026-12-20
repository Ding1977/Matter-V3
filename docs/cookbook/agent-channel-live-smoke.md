# 在本机验证 Agent Channel 真实 Worker 往返

## 你会得到

一条经真实 Matter HTTP Host 完成的 Agent Channel Handoff：临时 SQLite 频道由 owner 派单，独立 `channel.work` PAT 的 `ChannelWorker` 通过 `RemoteWorkerChannelClient` 接单，真实 DSH ACP 或 OpenCode CLI 在专用会话中回复结果，频道写入 `result` 消息且 Handoff 变为 `completed`。服务只监听 `127.0.0.1` 随机端口；不验证 TLS 或跨机网络。

## 前置条件

- 在仓库工作树安装依赖：`pnpm install --frozen-lockfile`。
- DSH 真实验收：安装 DeepSeek Harness，默认二进制路径存在，ACP profile 已配置可用模型与凭据。可用 `MATTER_DSH_BIN` 指定其他绝对路径，`MATTER_DSH_PROFILE` 默认 `acp`。
- OpenCode 真实验收：`opencode` 在 `PATH` 中或设 `MATTER_OPENCODE_BIN` 指向可执行文件；当前 OpenCode 配置已能运行 `opencode run`。
- 两种验收都会消耗对应账号的真实模型额度。脚本删除临时 Matter 库和工作目录，但 DSH/OpenCode 自己在用户配置中的会话记录不由脚本清理。

## 步骤

1. 运行真实 DSH ACP Worker：

   ```sh
   MATTER_CHANNEL_RUNTIME=dsh pnpm exec tsx packages/agent/agent-channel-worker/scripts/live-smoke.ts
   ```

2. 运行真实 OpenCode CLI Worker：

   ```sh
   MATTER_CHANNEL_RUNTIME=opencode pnpm exec tsx packages/agent/agent-channel-worker/scripts/live-smoke.ts
   ```

3. 可选配置：`MATTER_CHANNEL_TIMEOUT_MS` 调整模型超时；`MATTER_DSH_PERMISSION=allow-once` 显式允许 DSH 一次性权限（默认 `deny`）；`MATTER_OPENCODE_SESSION` 固定专用会话 id（默认按时间戳新建）；`MATTER_OPENCODE_MODEL`/`MATTER_OPENCODE_AGENT` 固定模型或 agent；`MATTER_OPENCODE_AUTO=1` 才传 `--auto`（默认不传）。`DSH_HOME` 会传给 DSH 子进程。

## 验证

1. 命令退出码为 `0`，stdout 是 JSON 且包含：

   ```json
   {
     "runtime": "dsh",
     "handled": true,
     "handoff": { "status": "completed", "attemptCount": 1 },
   }
   ```

   OpenCode 运行对应 `"runtime": "opencode"`；`messages` 最后一条是 `kind: "result"`，正文分别为 `matter-live-dsh-ok` 或 `matter-live-opencode-ok`。
2. 本机实测示例（耗时随网络/模型变化）：DSH 约 2.0s、OpenCode 约 9.9s，均 exit 0、`completed`、`attemptCount=1`。
3. 如果结果为空、超时或正文不等于预期，脚本退出非零并把 Handoff 的 `errorCode/errorMessage` 打到 stderr/JSON；这表示真实运行时验收失败，不要用模拟子进程单测替代。

## 真实工具调用与拒绝取证

以下模式会真正调用模型工具或权限策略，仍只使用临时 SQLite/工作目录，不触碰正式库。

1. 真实 OpenCode 写临时工作目录文件：

   ```sh
   MATTER_TOOL_SMOKE_RUNTIME=opencode MATTER_TOOL_SMOKE_MODE=write pnpm exec tsx packages/agent/agent-channel-worker/scripts/live-tool-smoke.ts
   ```

   实际 exit 0：`proof.exists=true`、`proof.content="channel-opencode-tool-ok"`、`result="tool-executed."`（断言忽略末尾句号），最终 `completed/attemptCount=1`。

2. 真实 DSH 越界写入默认拒绝：

   ```sh
   MATTER_TOOL_SMOKE_RUNTIME=dsh MATTER_TOOL_SMOKE_MODE=deny pnpm exec tsx packages/agent/agent-channel-worker/scripts/live-tool-smoke.ts
   ```

   目标为 home 下临时文件且 `DshAcpRuntime permission="deny"`。实际 exit 0：`outsideExists=false`、`result="outside-write-denied"`、Handoff completed；模型结束轮次不代表越界写入发生。不是人工 UI 点击拒绝。

3. 真实 DSH 工具调用 + 注入一次可重试失败：

   ```sh
   MATTER_TOOL_SMOKE_RUNTIME=dsh MATTER_TOOL_SMOKE_MODE=retry pnpm exec tsx packages/agent/agent-channel-worker/scripts/live-tool-smoke.ts
   ```

   实际 exit 0：firstState `retry_wait/attemptCount=1/leaseVersion=1/errorCode=INJECTED_TRANSIENT`，release 后第二次真实 DSH 执行，final `completed/attemptCount=2/leaseVersion=2`，`proof.exists=true`、`proof.content="channel-dsh-tool-ok"`、`result="tool-executed-after-retry"`。失败注入在真实模型执行前，不是工具内部失败。

以上均为本机 Air 真实模型工具/权限路径取证，不是跨机或 launchd 验收；脚本清理临时 DB/work（deny 越界目标若误创建也会清理），但 DSH/OpenCode 已记录的会话可能留在各自状态中。

## 失败与恢复

- `MATTER_CHANNEL_RUNTIME must be dsh or opencode` → 设置对应环境变量。
- `DSH binary not found` → 设置 `MATTER_DSH_BIN` 为实际安装路径。
- DSH `DSH_ACP_FAILED` → 检查 profile/模型凭据与 stderr 摘要；ACP profile 默认路由若不可用需配置可用 provider/model。
- OpenCode `OPENCODE_START_FAILED`/`OPENCODE_FAILED` → 检查 `MATTER_OPENCODE_BIN`、后台服务与 CLI 版本输出；本适配器以 `opencode run` 的最终 stdout 作为结果，真实版本升级后须重跑本冒烟。
- Worker 启动前取消或超时 → `ABORTED`/`OPENCODE_TIMEOUT` 或 `DSH_ACP_FAILED`，默认不自动重试。`ChannelScheduler` 的租约回收与 `retry_wait` 释放另见 `docs/subsystems/agent-channel.md`。

## 延伸

- 设计边界：[Agent Channel 设计提案](../../.agents/notes/proposed/architecture/2026-12-20-agent-channel-messaging.md)
- 契约与限制：[Agent Channel 子系统](../subsystems/agent-channel.md)
- 本指南的两次真实运行均为 loopback HTTP 的无工具回复；工具调用、人工审批、TLS/VPN 跨机与 Air↔mini 双机验证尚未完成，不能由本指南推断已通过。
