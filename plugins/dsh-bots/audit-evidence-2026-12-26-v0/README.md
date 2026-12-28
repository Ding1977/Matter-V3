# Matter Bots V0 隔离验证证据（2026-12-26）

本目录保存 [V0 报告](../audit-2026-12-26-v0-report.md) 的原始输出、配置快照、会话日志摘要、截图和可复现脚本。全部步骤在临时 `HOME`、临时 `DSH_HOME`、临时 Web profile、临时工作目录与本地 loopback fake Matter 中进行；未改真实 `~/.dsh/profiles`，最初基线轮未调用真实模型、未写真实 Matter；收尾轮按老板批准执行 `run-v2-v3-real-model.mjs`（两次短真实模型回合）与 `run-v6real.mjs`（真实 CHN-2 标记写入）；均未重启任何 launchd 服务、桌面 DSH、网关或 matter-server。

## 环境事实

- DSH：安装版 `0.4.0-alpha.1`（`/Users/dylan/AItools/apps/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh`）。
- 隔离 profile：`v0probe`，由 `dsh --profile v0probe --from-default-profile web` 生成，bundles 仅 `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app`；`cordis.patch.yml` 启用 `tool-session-control` 并插入静态 `probe-bot` preset（见 `profile-snapshot/`）。未挂 `@matter/dsh-bots`。
- 两次顶层会话：A（`probe-bot`，cwd 临时 `wsA`）与 B（`standard`，cwd 临时 `wsB`），session id 见 `createA.json`、`createB.json`、`session-list-1.json` 与 `report.json`。
- 真实 Matter `192.168.3.153:3211`：最初只读轮仅做 `GET /healthz` 与未认证 `GET /api/v1/agent-channels`、`POST /mcp` 拒绝探测（`real-matter-readonly.json`）；老板批准后的收尾轮在 CHN-2 以 Bot `USR-3` 写入带唯一标记的 `MSG-16`/`MSG-17` 与 `DSP-8`（读回 queued→canceled），SSE 收到 3 条事件并投入 Bot Home，CHN-1 未动（`real-matter-write.json`）；Matter 无删除消息 API，两条标记消息与 `DSP-8 canceled` 保留供审计。凭据只从既有 0600 文件读入内存，证据与脚本不含 token 值或 Authorization 原文。
- 运行结束后临时目录已删除；真实 web profile 的 `package.json` 与 `cordis.patch.yml` 哈希与运行前一致。

## 文件

- `outputs.txt`：运行摘要（逐项 PASS/FAIL 与各步骤 JSON）；`report.json`：完整结构化结果。
- `config-default.txt`、`config-v0.txt`、`config-v4.txt`、`presets-list.json`、`session-list-1.json`、`createA.json`、`createB.json`：隔离 profile 合成配置、preset 列表与 V1 会话回执。
- `ui-check.json`、`ui-check.txt`、`shots/01-initial.png`、`shots/02-after-continue.png`、`shots/03-preset-menu.png`：真实 Chrome 无头打开隔离 Web，预设选择器显示 `Probe Bot`。
- `v4-out.json`：V4 Host 内部投递原始结果（idle `followup`、running `steer`/`followup`、adapter 调用、事件序列）。
- `v5-out.json`：V5 重启、工具投递、自动回复、速率、归档/子代理/取消边界原始结果。
- `v6-fake.json`、`v6-host.json`、`ui-agent-channel-probe.json`：V6 隔离 fake Matter Agent Channel 与 Host 以 Bot 身份发消息/Handoff、读回执与用量/审批、SSE 事件进入 Bot Home 会话、`@matter/ui-agent-channel` 隔离挂载状态。
- `session-log-A-summary.json`、`session-log-B-summary.json`：从持久化 `session.v4.jsonl.zstd` 解码的 header、事件计数与投递消息摘要。
- `overlay-v4.yml`、`overlay-v5.yml`、`overlay-v6.yml`：每轮 Host 的 `--patch` overlay；`profile-snapshot/`：隔离 profile 快照。
- `real-matter-readonly.json`：真实 Matter 只读健康/未认证探测结果（最初只读轮）。
- `v2-v3-real-model.json`：V2/V3 两次短真实模型调用（`matter-gateway` / `commandcode/deepseek/deepseek-v4.1-flash` / effort high）的双向回执、持久会话日志摘要、`agent-message` 来源/前缀、`usageRows`/`usageTotals`（成功轮 5 请求 36,131 输入 / 499 输出 tokens；含首轮 5 请求共 10 请求 72,778 输入 / 1,382 输出 tokens）、13 项 `checks` 与离线重算说明。
- `real-matter-write.json`：真实 Matter CHN-2 带唯一标记 `[MatterBots-V0-verify-20261226-194220-9014]` 的写入与读回（`MSG-16` 消息、`MSG-17` 请求、`DSP-8` queued→canceled）、SSE 3 条事件（`channel/message`、`handoff/queued`、`handoff/canceled`）、Bot Home 会话投递、前后快照（CHN-1 不变）、12 项 `checks`；无 token/Authorization 原文。
- `scripts/`：复现脚本（`run-v0.mjs` 主入口；`probe-plugin.mjs` 临时 Host probe（含 `v6real` 模式）；`v6-matter-fixture.mjs` fake Matter HTTP/SSE fixture；`ui-check.cjs` Chrome 检查；`run-v2-v3-real-model.mjs` V2/V3 真实模型脚本，默认拒绝执行；`evaluate-v2-v3-real-model.mjs` 离线断言重算；`run-v6real.mjs` 真实 CHN-2 标记写入隔离运行器，默认拒绝执行）。
- 历史产物：`audit-evidence-2026-12-26-v0/scripts/probe-plugin.mjs` 与 `v6-matter-fixture.mjs` 由前一个 opencode2 worker 起草，本 worker 在其上补齐 V6 Host 事件接收并重跑全部步骤。

## 复现

```sh
node plugins/dsh-bots/audit-evidence-2026-12-26-v0/scripts/run-v0.mjs
```

脚本只写临时目录并将证据复制回本目录；默认不会调用真实模型、不会写真实 Matter。真实模型 V2/V3 用 `V0_V2V3_APPROVED=1 node scripts/run-v2-v3-real-model.mjs`（已按批准执行过，证据见 `v2-v3-real-model.json`）；真实 CHN-2 标记写入用 `V0_REAL_WRITE_APPROVED=1 V0_MARKER=<unique> node scripts/run-v6real.mjs`（已按批准执行过，证据见 `real-matter-write.json`）。两者均默认拒绝执行，凭据值只在内存读取且不进任何输出。
