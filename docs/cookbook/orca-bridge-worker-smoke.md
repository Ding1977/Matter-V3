# 验证 Orca 桥 worker 端到端闭环与故障恢复

## 你会得到

在临时 loopback `matter-server` 上，用真实 `scripts/orca-bridge-worker.mjs` 走完 Pull 模式的闭环与故障演练：真实工单/频道请求自动接单、结果消息与工单评论/状态回写、同一 `requestId` 与桥 worker 重启去重、单实例锁、Matter 断线时 `fetch failed` 不退出并自动恢复 SSE 与轮询、长于租约的任务靠 `heartbeat` 保持 attempt 1、可重试失败进入 `retry_wait`、耗尽进入 `dead` 死信并回写工单、失败后人工 `retry` 成功，且令牌不进入日志、状态文件或 SQLite。

## 前置条件

- macOS 本机，Node 24+ 与 Corepack pnpm 10.34.9，在仓库根目录执行过 `pnpm install`。
- 临时验收只用 `127.0.0.1` 与空闲端口 `34873`（可用 `MATTER_BRIDGE_PORT` 覆盖；脚本拒绝 `3211`、`63564`、`34871`、`34872`）；数据库、令牌文件（0600）、状态文件与临时 fake CLI 都放在 `os.tmpdir()` 下，退出时删除。
- 脚本使用真实的 `matter-server`、真实桥 worker、真实 Worker RPC 与 MCP；仅 `orca` CLI 由临时 `FAKE_ORCA_CONTROL` 脚本替代，用来确定性地产生成功、慢任务、启动失败与执行终态失败。不触碰生产 Matter 数据、生产 Webhook 或 automation，也不消耗真实模型额度。
- 常驻部署涉及 linmo 的 Matter 令牌（0600 文件）与 Orca 终端；`orca orchestration worker-start` 需要调用方终端的 `ORCA_TERMINAL_HANDLE`，因此生产常驻放在 Orca 托管终端内的 supervisor 循环，不放进无终端上下文的 launchd 或定时调度器。

## 步骤

### 1. 运行端到端与故障恢复演练（已实跑）

```sh
node scripts/orca-bridge-worker-smoke.mjs
```

脚本依次覆盖：建单 `ISS-1` 与频道请求 `DSP-1` → 桥 worker 接单、续租、先 `worktree create` 再以显式 `--model minimax-cn-coding-plan/DeepSeek-Flash --effort high` 起 worker、`complete` → 结果消息与工单评论/`in_review`；重复 `requestId` 与重启桥 worker 不重复执行或评论；单实例锁拒绝第二个实例；停掉并重启 `matter-server` 验证 `fetch failed` 期间进程存活、SSE 重连、新请求完成；`leaseMs=1500` 下 3.5s 慢任务保持 attempt 1；Orca worker 失败写入 `failed` 且人工 `retry` 生成新 Handoff 完成；Orca 启动瞬态失败在 `maxAttempts=2` 进入 `retry_wait`、在 `maxAttempts=1` 进入 `dead` 并写状态死信与工单评论；退出释放锁与令牌不落盘检查。本机实跑末尾输出：

```text
31 passed, 0 failed
```

### 2. 部署 linmo 的常驻桥 worker（本机生产已实跑）

仓库 `scripts/orca-bridge-worker.mjs` 是规范源，部署副本同步到 linmo 技能：

```sh
cp scripts/orca-bridge-worker.mjs /Users/dylan/.orca/bots/linmo/skills/matter-channel-worker/bridge-worker.mjs
chmod 0755 /Users/dylan/.orca/bots/linmo/skills/matter-channel-worker/bridge-worker.mjs
```

生产使用 Orca 托管终端「Matter Bridge Worker」（linmo workspace，`ORCA_TERMINAL_HANDLE` 可用）里的 supervisor 循环启动；模型通过 `MATTER_BRIDGE_AGENT=opencode` + `MATTER_BRIDGE_MODEL=minimax-cn-coding-plan/DeepSeek-Flash` + `MATTER_BRIDGE_EFFORT=high` 显式固定（`opencode2` 不接受启动期 `--model`），脚本会先 `orca worktree create` 再用已有 worktree 选择器起 worker：

```sh
cd /Users/dylan/projects/matter-v3
export MATTER_BRIDGE_AGENT=opencode MATTER_BRIDGE_MODEL=minimax-cn-coding-plan/DeepSeek-Flash MATTER_BRIDGE_EFFORT=high
while true; do
  echo "[bridge-supervisor] $(date -u +%FT%TZ) starting"
  node /Users/dylan/.orca/bots/linmo/skills/matter-channel-worker/bridge-worker.mjs
  code=$?
  echo "[bridge-supervisor] $(date -u +%FT%TZ) exited=$code; restarting in 5s"
  sleep 5
done
```

默认读取 `MATTER_URL=http://192.168.3.153:3211`、`MATTER_WORKER_TOKEN_FILE`（`channel.work` PAT）与 `MATTER_BUSINESS_TOKEN_FILE`（业务 PAT），状态落在 `/Users/dylan/.orca/bots/linmo/state/bridge-worker.json` 与 `.lock`（目录 0700、文件 0600）。`--once` 只排空当前就绪请求后退出。令牌只在进程启动时读取且不进入环境变量、日志或状态文件；轮换令牌后优雅重启（`SIGTERM` 等当前 Handoff 结算后退出，supervisor 5 秒后拉起同一脚本与状态文件）。

### 3. 生产故障与闭环演练（本机生产已实跑）

2026-12-23 在本机生产 Matter `192.168.3.153:3211` 验收：创建明确标注「生产验收」的专用频道 `CHN-2`、工单 `ISS-55`（来源写 Orca Item #17）；首条请求 `DSP-5` 因 `--setup` 不适用于已有 worktree 进入 `dead/ORCA_START_FAILED` 死信并回写工单；修复后用 `matter_channel retry` 新建 `DSP-6` 完成真实 opencode worker（`minimax-cn-coding-plan/DeepSeek-Flash`、effort high），结果 `MSG-13`、工单评论 `CMT-4`、`in_review` 与 `session_link` 均落盘；随后对 `com.dylan.matter-server` 做约 4 秒 `launchctl bootout`/`bootstrap`，桥 worker 日志出现 `network error: fetch failed` 与 `sse wake-up failed`、进程不退出并在恢复后 `sse wake-up connected`，新请求 `DSP-7` 完成。生产只创建上述验收专用频道/工单与请求，未修改现有业务数据、Webhook 或 automation。

## 验证

1. 第 1 步退出码为 `0`，末尾输出 `31 passed, 0 failed`；逐项应看到：
   - `真实工单/频道请求自动接单并完成`：`DSP-1` `completed`、attempt 1、leaseVersion 1；结果消息含 `模拟结果 ctx_fake_001`，工单 `ISS-1` 自动进入 `in_review`，评论含 `Orca Worker 已完成 Agent Channel 请求 DSP-1` 与 `ctx_fake_001`；
   - `同一 requestId 重投不新增 Handoff`、`桥 worker 重启后不重复启动任务或重复评论`：Handoff 仍 1 条、worker 启动仍 1 次、评论不增；
   - `单实例锁拒绝重复启动的桥 worker`、`第二个实例退出不影响常驻实例`：第二个实例退出码 1 且日志含 `BRIDGE_LOCKED`；
   - `Matter 断线期间桥 worker 仍在运行（不被 fetch failed 终止）`、`Matter 恢复后 SSE 自动重连`、`断线恢复后新请求自动完成`：No exit，连接数增加，新请求 attempt 1 完成；
   - `长于租约的任务靠 heartbeat 保持 attempt 1 并完成`：3.5s 任务在 1.5s 租约下 attempt 1、leaseVersion 1 完成；
   - `Orca worker 失败记录 failed 且不自动重跑`、`失败后人工 retry 生成新 Handoff 并完成`：错误码 `ORCA_WORKER_FAILED`，人工 retry 得到新 Handoff 并完成；
   - `可重试启动失败进入 retry_wait 等待 Host 调度`、`可重试失败耗尽 maxAttempts 进入 dead 死信`、`死信写入状态文件 deadLetters`、`retry_wait 失败原因评论回写工单`、`死信原因与人工 retry 提示回写工单评论`：错误码 `ORCA_START_FAILED`，状态文件有死信，工单评论出现 `retry_wait`/`死信（dead，ORCA_START_FAILED）`；
   - `桥 worker 优雅退出并释放单实例锁`：锁文件不存在；
   - `令牌明文不进入日志、状态文件与 SQLite`、`临时令牌文件权限为 0600`：`leaks=0` 且权限正确。
   - `首条任务只启动 1 次 Orca worker 且带显式模型`：`worktree=path:/tmp/fake-worktrees/matter-dsp-1-v1`、`model=minimax-cn-coding-plan/DeepSeek-Flash`、`effort=high`。
2. 第 1 步结束后 `lsof -nP -iTCP:34873 -sTCP:LISTEN` 应无输出；临时目录已删除。
3. 生产常驻检查：`pgrep -fl matter-channel-worker/bridge-worker` 有且仅有 1 个进程、pid 与 `/Users/dylan/.orca/bots/linmo/state/bridge-worker.json.lock` 一致、状态目录为 `drwx------` 且状态/lock 文件为 `-rw-------`；再次运行同一脚本应以 `BRIDGE_LOCKED` 退出 1 且不影响常驻进程。终止桥 worker 后 supervisor 循环在 5 秒后自动拉起并重新 `registered`；终止 Matter 服务约 4 秒后日志出现 `fetch failed` 重试与 `sse wake-up connected`，桥 worker pid 不变且新请求完成。终端输出与状态文件均搜不到 Matter 令牌明文。
4. `orca orchestration worker-show --dispatch <ctx>` 显示验收 worker `agent=opencode`、`model=minimax-cn-coding-plan/DeepSeek-Flash`、`effort=high`、`state=succeeded`；`matterIssues/getSessions` 返回 `{issueId, sessionId, provider:"orca", workerId:"orca-bridge-worker", handoffId}`，工作树无文件改动。

## 失败与恢复

- 日志出现 `network error: fetch failed` 或 `transient failure ... retrying` → 桥 worker 正在自动重试；恢复 Matter 网络后无需重启进程，观察下一次 `sse wake-up connected` 或 `inbox` 恢复成功。若进程被杀/机器重启，用同一 `MATTER_BRIDGE_STATE_FILE` 与令牌文件重新启动。
- 日志持续 `sse wake-up failed` 但轮询正常 → SSE 只是唤醒加速；检查业务 PAT 是否含 `channel.read` 且是频道 participant，或确认 `MATTER_BRIDGE_SSE=0` 时仍可处理请求。
- 日志 `BRIDGE_LOCKED` 或退出码 1 → 另一个桥 worker 持有同一状态文件的锁；用日志/锁文件中的 pid 确认旧进程，避免同时启动两个 daemon。进程已不存在的陈旧锁会在下次启动自动回收。
- 启动报 `MATTER_BRIDGE_HTTP_RETRIES must be a number >= 0` 等配置错误 → 按日志修正数值环境变量；`MATTER_BRIDGE_MODEL` 要求 `MATTER_BRIDGE_AGENT=opencode`（`opencode2` 不接受启动期 `--model`），且 `--effort` 需要同时设 `--model`；状态文件或令牌文件不可读时检查 0600 权限与路径，令牌轮换后优雅重启。
- `worker-start` 报 `Creation and setup options apply only to new-child or new-top-level worktrees` → 用已有 worktree 时不要传 `--setup`、`--repo`、`--name` 等创建参数；桥 worker 的已有 worktree 分支只保留 `--worktree path:... --agent --model --effort --spec-file`。
- `orca orchestration worker-start` 报 `no_active_sender_terminal` → 桥 worker 必须在带 `ORCA_TERMINAL_HANDLE` 的 Orca 托管终端内运行，不能在无终端上下文的 launchd/shell 中直接启动；把 supervisor 循环放进 Orca 终端会话。
- 状态文件 JSON 损坏 → 日志提示 `state file unreadable` 并以空状态继续；Matter 已完成 Handoff 不会重放，未决租约由 Host 回收重投，核对工单评论与 Orca worker 日志后可删除损坏文件。不要手工修改状态里的 `dispatchId`。
- 日志 `lease lost ... skipping fail report` → 当前 attempt 已失去租约，worker 不会覆盖新 attempt；等待 Host `ChannelScheduler` 回收过期租约/放出重试，重投时桥 worker 复用状态中的 `dispatchId` 读取原 Orca worker 结果或按其终态收敛。
- `retry_wait` 长时间未重新接单 → 需要运行 `ChannelScheduler` 的进程才能 `releaseDue` 重试（`matter-server` 默认运行，或 `scripts/agent-channel/host.ts`）；若 `matter-server` 以 `channelMaintenance.enabled: false` 启动，由 owner 对 `failed`/`dead` 调用 `matter_channel retry`，对卡住的 `retry_wait` 可先 `cancel` 再新建请求。
- 工单评论出现 `死信（dead，...）` 或日志 `DEAD-LETTER` → 查状态文件 `deadLetters` 中的错误码与消息；修复根因（例如 `ORCA_START_FAILED` 对应的 `orca` CLI/环境参数）后，由 owner 用 `matter_channel { action: "retry", handoffId: "DSP-<n>", requestId: ... }` 新建 request 消息与 Handoff，旧 Handoff 与审计保留；retry 不继承 `linkedIssueId`，新建后需立即 `linkIssue`（或在验收脚本中顺序完成）。
- 租约仍过期或 `channel/lease-invalid` → 确认频道策略 `leaseMs` 与 `heartbeat` 日志；心跳间隔按剩余租约一半（上限 60s）发送，必要时调大 `leaseMs` 或检查 Matter 服务时钟/网络，不要修改桥 worker 状态绕过租约。
- 令牌明文出现在日志/状态/仓库 → 立即停止临时服务、删除临时目录并撤销临时令牌；生产令牌只放环境变量、launchd 或 0600 文件，不写进仓库、日志、命令历史或聊天。

## 延伸

- 关联键、字段归属、桥 worker 职责与可靠性契约：[Orca 互通](../subsystems/orca-interop.md)
- 可靠性理由与放弃备选：[Orca 桥 worker 端到端可靠性与恢复](../../.agents/notes/implemented/architecture/2026-12-23-orca-bridge-worker-reliability.md)
- 反向创建、双向留链与 `matter_watch` 回拉：[从 Orca 反向创建 Matter 工单并双向追踪](orca-matter-reverse-sync.md)
- Agent Channel Worker、重试与 Host 调度契约：[Agent Channel](../subsystems/agent-channel.md)、[`@matter/agent-channel-worker` README](../../packages/agent/agent-channel-worker/README.md)
- 本机真实 Worker 往返与远程注入失败重试：[在本机验证 Agent Channel 真实 Worker 往返](agent-channel-live-smoke.md)
