# Agent Note: Orca 桥 worker 端到端可靠性与恢复

Status: implemented

## Problem

Orca 桥 worker 以 Pull 模式消费 Matter Agent Channel：用 `channel.work` PAT 轮询 `inbox`，接单后运行 Orca worker，并把结果回传频道与关联工单。它需要在不改 Matter 或 Orca 核心、不合并存储、不新增状态巡检 automation 的 L2 边界内，承受 Matter 重启或网络抖动导致的 `fetch failed`、HTTP 5xx/超时、SSE 断线、长于租约的任务、重试与重复投递、进程重启、Orca 启动瞬态失败与执行终态失败、以及死信排查。

## Decision

- **请求级重连与常驻循环。** 桥 worker 对每个 Matter HTTP 请求（Worker RPC 与 MCP）设置超时；网络错误、超时、408/425/429/5xx 做有界指数退避重试，4xx 域错误不重试。主循环在 `registerWorker`、`inbox` 或 SSE 失败时记录原因并退避后继续，不退出进程；`unhandledRejection` 只记录不终止；`SIGINT`/`SIGTERM` 在当前 Handoff 结算后优雅退出并释放锁。`--once` 保持一次性排空语义，失败以非零退出码返回。
- **SSE 唤醒 + 轮询兜底。** 有业务 PAT 时，桥 worker 用 `channel.read` 订阅 `GET /api/v1/agent-channels/events?since=<游标>`，按事件 `seq` 推进游标并在断线后从游标重连；事件只用于唤醒 `inbox` 轮询，轮询本身始终是接单的可靠来源，SSE 不可用或鉴权失败不阻塞任务。
- **租约续租与失租收敛。** 接受 Handoff 后按剩余租约窗口一半（上限 60s、下限 200ms）调用 `heartbeat` 续租；瞬时失败短退避后继续，收到 `channel/lease-invalid` 等失租错误时停止结算并跳过 `complete`/`fail` 回执与失败评论，避免旧 attempt 覆盖新 attempt。
- **失败分类与死信。** 网络/超时和 Orca `worker-start` 类启动瞬态失败以 `fail retryable: true` 上报：`attemptCount < maxAttempts` 由 Matter 进入 `retry_wait`，耗尽后直接进入 `dead`；Orca worker 终态失败、审批拒绝与请求消息缺失为 `retryable: false` 进入 `failed`。`complete`/`fail` 使用确定性的 `<workerId>:<handoffId>:<leaseVersion>:<phase>` requestId 重试；`done` 一次的结算请求在工作区内幂等。`dead` 同时写入状态文件 `deadLetters`（最多 50 条）、日志 `DEAD-LETTER` 与关联工单评论（含人工 `matter_channel retry` 提示）。
- **去重与状态恢复。** 桥 worker 在状态文件（默认 `~/.orca/bots/linmo/state/bridge-worker.json`，0600，临时文件原子替换）记录每个 Handoff 的 `dispatchId`、状态与错误；重试或重启后遇到同一 Handoff 已有 `dispatchId` 时复用原 Orca dispatch 并读取其终态/结果，不重复启动 worker。`complete` 成功后才写完成态，失败报告未成功时记 `fail-report-pending` 不复写评论。状态文件旁的 pid 锁保证同一状态文件只运行一个 daemon，持有者不存活时自动回收陈旧锁。
- **Orca worker 状态轮询容错与审批幂等。** `worker-show` 连续瞬时失败最多容忍 5 次再以可重试错误上报；`worker-read` 重试读取最后一段 assistant 文本。运行时审批的 `requestPermission` requestId 固定为 `<workerId>:<handoffId>:<leaseVersion>:approval`，重试复用同值，符合 `(handoffId, leaseVersion, clientRequestId)` 幂等键。
- **显式模型与已有工作树启动。** 设置 `MATTER_BRIDGE_MODEL`（仅 `MATTER_BRIDGE_AGENT=opencode`；`opencode2` 不支持启动期 `--model`）时，桥 worker 先 `orca worktree create --name matter-<handoff>-v<lease>` 创建子 worktree，再以已有 worktree 选择器 `--worktree path:<path>` 传 `--agent opencode --model <id> [--effort <level>]` 启动 Orca worker，不传 `--repo`/`--name`/`--setup` 等创建参数；worktree 路径写入状态供重试复用，未设模型时沿用 `--worktree new-child --repo` 单步启动。
- **生产常驻部署。** 桥 worker 在 Orca 托管的「Matter Bridge Worker」终端内由 supervisor 循环运行，进程退出或 `SIGTERM` 后等待 5 秒重启并复用同一状态文件与单实例锁；`orca orchestration worker-start` 需要调用方终端的 `ORCA_TERMINAL_HANDLE`，因此不使用没有终端上下文的 launchd 直接启动。生产令牌只留在 linmo 的 0600 文件，不写入 plist、环境变量或仓库。
- **工单回写 best-effort。** 成功/失败/死信评论与状态推进仍经 MCP 业务 PAT 调用并各自捕获错误，不阻断 Handoff 结算；`in_progress` 在 accept 后推进，`in_review` 仅在 `complete` 成功后按当前状态检查推进。

## Alternatives considered

- **把桥 worker 迁进 Matter 服务端或新增调度进程**：把 Orca 执行接入变成 Matter 内的第二套调度，违反 L2 边界且需要跨系统部署凭据；保持独立常驻脚本与 Matter 领域状态机分工，放弃。
- **只依赖 SSE 驱动、去掉轮询**：SSE 断线、重连间隔或业务 PAT 权限变化会让任务无人接单；SSE 只做低延迟唤醒、轮询做可靠兜底，放弃纯流式方案。
- **对所有失败统一 `retryable: true` 或统一 `false`**：前者会重复执行已产生副作用的任务，后者无法从 Matter/Orca 启动瞬态错误恢复；按错误类别区分并在状态中保留已启动 dispatchId 供复用，放弃统一策略。
- **用跨系统关联表或变更新表记录去重/死信**：L2 不新增跨系统外键或共享存储；本地 0600 状态文件 + Matter 现有 `idempotency_key`/租约与 `dead` 状态已能承担去重与死信，放弃 schema 变更。
- **用 launchd 直接守护桥 worker**：`orca orchestration worker-start` 在无终端上下文的 launchd 环境中报 `no_active_sender_terminal`，伪造其他终端的 handle 还会作用到其邮箱；改由 Orca 托管终端内 supervisor 循环重启，放弃无上下文守护。
- **把模型选择强塞给 opencode2 或修改全局 OpenCode 配置**：`opencode2` 启动期不接受 `--model`，改全局配置会影响其他会话并可能路由到 DeepSeek 官方流量；生产用 `opencode` agent + 显式 `minimax-cn-coding-plan/DeepSeek-Flash` 与先建 worktree 的方式固定模型，放弃全局配置与 `opencode2 --model`。
- **加入状态巡检 automation**：Orca 托管终端 supervisor 与脚本自身 HTTP 自愈已覆盖常驻，单实例锁与状态文件覆盖去重；L2 明确先不做状态巡检 automation，放弃。

## Consequences

- `scripts/orca-bridge-worker.mjs` 是受版本控制的规范源；linmo 技能的 `matter-channel-worker/bridge-worker.mjs` 是部署副本，两者内容保持一致。令牌仍只从环境变量或 0600 文件读取，不进入日志、状态文件、SQLite 或仓库。
- 桥 worker 对 Matter 的所有常驻通信都在请求级重试与重连下工作；Matter 或 Orca 短暂不可用不再要求人工重启进程，恢复后自动接续。
- `retry_wait` 的放出仍依赖 Host 的 `ChannelScheduler`（DSH Host 或 `scripts/agent-channel/host.ts`）；独立 `matter-server` 不运行调度器，使用独立服务时需由部署方提供维护循环，否则死信/失败仍可人工 `retry`。
- 生产常驻、真实工单/频道请求闭环、真实 opencode worker 的 `model=minimax-cn-coding-plan/DeepSeek-Flash`/`effort=high`、Matter 短暂停服后的 `fetch failed` 自愈与 SSE 重连、验收死信后人工 `retry` 均已在临时 loopback 演练与本机生产验收中取证；操作步骤、命令与复跑方法见 [验证 Orca 桥 worker 端到端闭环与故障恢复](../../../../docs/cookbook/orca-bridge-worker-smoke.md)。
- 去重状态按单机状态文件工作；多机或多实例共享同一 assignee 时依赖 Matter 租约与幂等 requestId 防重，不提供跨机共享去重索引。
