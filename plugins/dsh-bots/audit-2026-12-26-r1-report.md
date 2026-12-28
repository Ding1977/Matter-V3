# Matter Bots 重构 R1（#180）工具面与预设收敛报告（2026-12-26）

> 范围：Ding1977/Matter-V3#180（Orca item 121），基于本地 `main` `febef4bd`。只在隔离 `HOME`/`DSH_HOME`/Web profile/临时工作目录与 loopback fixture 模型适配器内验证；未触碰真实 `~/.dsh/profiles`、未重启任何服务、未调用真实模型、未读取或打印凭据。证据目录见 [audit-evidence-2026-12-26-r1](audit-evidence-2026-12-26-r1/outputs.txt) 与 [基线 outputs](audit-evidence-2026-12-26-r1/baseline-outputs.txt)。

## 结论摘要

| 判据（v1 规格 §6 R1 行） | 结论 | 证据 |
|---|---|---|
| 只有一套跨会话派工入口 | PASS（R1 保留现有工具名：`worker_start` 为唯一跨会话派工入口；`dispatch_worker` 命名/4→1 收敛按规格 §3.2/§6 归 R4） | `probe-out.json` `botHome` 可见 `worker_start`；`toolSnapshotNames` |
| 普通会话看不到 Bot 工具 | PASS | 普通 `matter-bot`（非 Home）、`matter-worker`、`standard` 三者 Bot 工具数均为 0；`botHome` 为 17 |
| 无 `'matter'` 权限字符串 | PASS（代码检索：`isMatterPresetAgent`/`installMatterTools` 已删除，guard 不读 preset id；preset 仅用于 `preset-tools` 路由安装） | `test/preset-tools.test.ts`、`test/guardrails.test.ts`；`src/host/toolkit.ts`、`src/host/preset-tools.ts` |
| 插件根全局注册与非 matter mask 删除 | PASS | `test/apply.test.ts` 断言根 `register` 调用为 `[]`、`guard` 回调 1 个；`kit` 持有 17 个工具定义 |
| 协调者默认移除 `subagent`/`subagent_fork` | PASS | `cordis.patch.yml` `preset-matter-bot` 无 `tool-subagent`/`tool-subagent-fork`；`dump-config` 校验 `hasCoordinatorToolSubagent=false`；真实 `botHome` 快照无 `subagent`/`subagent_fork` |
| 仅 Bot Home 动作在 `agent/created` 的 `agent.ctx.tools.register()`（双 effect 释放） | PASS | `test/preset-tools.test.ts` 验证 agent 释放与插件卸载两路径注销；隔离 fixture 实测 4 上下文 |
| `ctx.tools.guard()` 只校验真实所有权 | PASS | 隔离 fixture 实测：Home 允许、非 Home `bots/forbidden`、不相关工具放行；单测覆盖跨 Bot Activity/WorkerRun/房间成员 |
| 四上下文工具快照 | PASS | Bot Home 28 个总工具（其中 17 Bot）、普通 `matter-bot` 11（0 Bot）、`matter-worker` 14（0 Bot）、`standard` 32（0 Bot） |
| 首轮 prompt token 前后测量 | PASS | 见下表；R1 前普通 `matter` 会话 17 Bot 工具且 guard 不拒绝，R1 后 0 且拒绝 |
| `cd plugins/dsh-bots && npm run check` 全绿 | PASS | 282 tests / 0 fail（build + typecheck + test） |
| 隔离 profile `--dump-config` 无根工具行 | PASS | `config-dump.txt`：`hasNoRootBotToolRow=true`、`hasPresetMatterBot=true`、`hasPresetToolsRow=true`、`hasPresetMatterLegacyId=false` |
| 真机场景（隔离 DSH Web + headless Chrome） | PASS | `ui-check.json`：`slotErrors=0`、`slotCrashText=false`、`botsShellPresent=true`、console error/warning 空 |
| 根文档门禁 `verify-md-wrap`/`verify-md-links`/`verify-doc-budgets`（`check:docs`） | PASS | 见 §门禁 |

## 改动范围

- **新文件**：`src/host/toolkit.ts`（`BotToolkit` 所有权索引 + `createBotToolkit` + `installBotToolGuard`）、`src/host/preset-tools.ts`（`@matter/dsh-bots/preset-tools` preset 行插件：按 Bot Home 在 `agent.ctx.tools.register()` 安装 17 个工具，双 effect 释放）。
- **删除**：`src/host/tools.ts` 的 `installMatterTools`/`installActivityTools`/`isMatterPresetAgent` 与根 `register`/`restrict({deny})`/preset-string guard；`group-tools.ts`/`worker-tools.ts` 的 `install*` 根安装包装。
- **修改**：`src/host/index.ts`（不再根注册工具；创建 toolkit + 根所有权 guard；提供 `matterBotsToolkit` 服务；注册表接线 pending Home 提示）、`src/host/registry.ts`（Home 创建期间 `notePendingHome`/`forgetPendingHome`）、`src/shared/constants.ts`（`BOTS_PRESET_ID='matter-bot'`、新增 `BOTS_TOOLKIT_SERVICE`）、`src/host/config.ts` 与 `src/host/domain.ts`（默认 `agentPreset='matter-bot'`）、`package.json`（新增 `./preset-tools` 导出；`package-lock.json` 未改）、`cordis.patch.yml`（`preset-matter-bot` id/name、`id: matter-bot`、`preset-tools` 行；移除协调者 `tool-subagent`/`tool-subagent-fork`）、`README.md`（新增 R1 工具面节、预设行/测试/Model Experience 更新）。
- **测试**：新增 `test/preset-tools.test.ts` + `test/preset-tools-support.ts`（preset-tools 生命周期、真实 `ToolsService` 四上下文快照、所有权 guard 拒绝）；改写 `test/tools.test.ts`、`test/worker-tools.test.ts`、`test/group-tools.test.ts`、`test/guardrails.test.ts` 的旧 mask+preset-name 可见性测试为所有权 guard 测试；更新 `test/apply.test.ts`（断言根注册为 0）、`test/presets.test.ts`（preset 改名与 `subagent` 移除）、`test/config.test.ts`/`test/projection.test.ts`/`test/registry.test.ts`（默认 preset）。
- **Agent Note**：`.agents/notes/implemented/architecture/2026-12-27-matter-bots-r1-scoped-tools.md`（工具按作用域装配与所有权 guard 的长期理由）。
- **证据**：`audit-evidence-2026-12-26-r1/`（`run-r1.mjs`、`probe-plugin.mjs`、`ui-check.cjs`、`verify-report.py`、`outputs.txt`、`report.json`、`config-dump.txt`、`probe-out.json`、`ui-check.*`、`baseline-*` 同套基线证据）。

## 判据与实测

### 工具清单前后对比

- **R1 前（`febef4bd` 基线）**：插件根 `ctx.tools.register()` 注册 17 个工具（10 `activity_*`、4 `worker_*`、3 `bot_group_*`）；对非 `matter` Agent 调 `agent.ctx.tools.restrict({ deny })` 并按 `'matter'` 字符串 guard。普通 `matter` 会话（非 Home）可见 17 个 Bot 工具；`matter-worker`/`standard` 看不到（mask+guard 拒绝）。
- **R1 后**：插件根注册 0 个；17 个保留工具定义只在 `matter-bot` preset 的 `preset-tools` 行内按 Bot Home 通过 `agent.ctx.tools.register()` 安装。Bot Home 可见 17 个；普通 `matter-bot`、`matter-worker`、`standard` 为 0；`ctx.tools.guard()` 只按所有权拒绝。
- **保留工具名（R1）**：`activity_list`、`activity_get`、`activity_link`、`activity_unlink`、`activity_transition`、`activity_settle`、`activity_ask`、`activity_wait`、`activity_promote`、`activity_adopt`、`worker_start`、`worker_status`、`worker_stop`、`worker_send`、`bot_group_send`、`bot_group_ask`、`bot_group_handoff`。
- **待 R4 收敛**：规格 §3.2 的单一 `dispatch_worker`（替代 `worker_start` 的命名/输入收敛）与 `worker_*` 4→1、`activity_*` 10 个（R3 删除）、`bot_group_*` 3 个（R5 删除）。R1 按要求只做作用域装配与协调者 `subagent` 默认移除，不做 R3–R5 的删除。
- **Preset**：`preset-matter`/`id: matter` → `preset-matter-bot`/`id: matter-bot`（`BOTS_PRESET_ID`、`Config.agentPreset`、`bots.agentPreset` 默认值同步）；`matter-bot` 新增 `preset-tools` 行并移除 `tool-subagent`/`tool-subagent-fork`；`matter-worker` 未改（保留会话内 subagent 能力）。

### 四上下文快照（隔离 DSH Web + 真实 `ctx.tools.getAll(agent)`）

| 上下文 | 总可见工具 | Bot 工具（17 个范围） | 备注 |
|---|---|---|---|
| Bot Home（`matter-bot` 且 `homeSessionId`） | 28 | 17 | 17 工具经 `preset-tools` 行 `agent.ctx.tools.register()` 安装；无 `subagent`/`subagent_fork` |
| 普通 `matter-bot` 会话（非 Home） | 11 | 0 | 只见 `ask_user_question`、`schedule_*`、`todo_write`、`skill` 等预设行工具 |
| `matter-worker` | 14 | 0 | 执行工具面不变（bash/edit/read/write/glob/grep/jobs/todo 等） |
| `standard` | 32 | 0 | 官方标准工具面（含 `subagent`/`subagent_fork`） |

- 根（unscoped）视图 Bot 工具数 0；普通会话、worker、standard 均无 `activity_*`/`worker_*`/`bot_group_*`。
- 所有权 guard 实测：Bot Home `activity_list`、`worker_start` allowed；普通 `matter-bot`、`matter-worker`、`standard` 上的 `activity_list`/`worker_start` 均 `bots/forbidden`（`reason: not-a-bot-session`）；不相关工具（`read_file`）不受 guard 影响。

### 首轮 prompt token 前后测量（fixture LLM 适配器捕获首请求，启发式 `ceil(chars/4)`）

| 上下文 | 基线工具数 / toolsTokens / systemTokens / 首轮总 | R1 工具数 / toolsTokens / systemTokens / 首轮总 | 变化 |
|---|---|---|---|
| Bot Home（基线 `matter` Home → R1 `matter-bot` Home） | 31 / 7931 / 5885 / 13816 | 28 / 6934 / 5725 / 12659 | −3 工具，−997 toolsTokens，−1157 总（`subagent`/`subagent_fork` 与两处预设文案移除） |
| 普通 `matter`/`matter-bot` 会话（非 Home） | 31 / 7931 / 5868 / 13799 | 11 / 3457 / 5709 / 9166 | −20 工具（其中 17 Bot 工具），−4474 toolsTokens，−4633 总 |
| `matter-worker` | 14 / 3688 / 6031 / 9719 | 14 / 3688 / 6031 / 9719 | 不变 |
| `standard` | 32 / 8263 / 6363 / 14626 | 32 / 8263 / 6363 / 14626 | 不变 |

- 基线轮：`createBot` 默认 preset 为 `matter`、普通 `matter` 会话可见 17 个 Bot 工具且 guard 不拒绝（`baseline-report.json` `steps.baselineClauses` 全 true）。
- 测量方式：隔离 profile + loopback fixture 适配器记录每上下文首个模型请求的 `tools` schema 与 system prompt 文本长度（不调用真实模型）；`toolsTokens = ceil(JSON.stringify(tools).length/4)+4`、`systemTokens = ceil(systemText.trim().length/4)+4`，与 DSH `dsh-token-meter` 的固定密度启发式一致。

### 错误边界与描述去重（P.1）

- 错误码：非 Home/跨 Bot 所有权 `bots/forbidden`（guard denial `info.name='BotToolError'`、`info.code='bots/forbidden'`）；工具内业务校验维持既有 `bots/*` 码（单测覆盖 `bots/not-found`、`bots/conflict`、`bots/locked`、`INVALID_ARGS`、`TOOL_CONTEXT_UNAVAILABLE`）。
- 工具描述与系统提示去重：R1 未新增 system prompt section；`preset-tools` 行不注册 section、不写 guidance；工具描述仍只写行为/返回，参数规则只在参数描述/schema（既有测试断言无 `sidecar`/`projection`/`scheduler_jobs` 字样）。

## 门禁与复现

- `cd plugins/dsh-bots && npm run check`：build（5 Typert 产物 + host + client shell 497 KiB）、typecheck、test 全部通过（282 tests，0 fail）。
- 根门禁：`pnpm run verify-md-wrap`、`pnpm run verify-md-links`、`pnpm run verify-doc-budgets`、`pnpm run check:docs`（见提交前命令结果）。
- 隔离复现（隔离 `HOME`/`DSH_HOME`/profile，loopback fixture，不调用真实模型、不写真实 profile）：
  - R1：`cd plugins/dsh-bots && R1_PHASE=r1 node audit-evidence-2026-12-26-r1/scripts/run-r1.mjs`
  - 基线（R1 前 `febef4bd` 构建副本，`R1_BASELINE_PLUGIN_DIR` 指向该副本）：`R1_PHASE=baseline R1_BASELINE_PLUGIN_DIR=<baseline-build> node audit-evidence-2026-12-26-r1/scripts/run-r1.mjs`
  - 报告数值核对：`python3 audit-evidence-2026-12-26-r1/scripts/verify-report.py`

## 遗留与待老板确认

- **`dispatch_worker` 命名与 4→1 收敛**：v1 规格 §3.2 写最终入口为 `dispatch_worker`、§6 R1 行又标 R4 收敛；R1 采用「保留现有工具名 + 按 Bot Home 作用域装配」，`dispatch_worker` 与 `worker_*` 4→1 留在 R4。若老板希望 R1 即改名为 `dispatch_worker`，可在 R1 后续增量或 R4 一并处理（影响既有测试与 README，未见其他消费方）。
- **普通 `matter-bot` 会话的工具面**：按规格 §3.2 普通 `matter-bot` 会话「看不到 Bot 专属工具」，因此当前 17 个保留工具只在 Bot Home 会话可见；`presetTools` 预留为空数组供 R4 的 preset 级派工入口使用。若 R4 收敛为「`dispatch_worker` 对所有 `matter-bot` 会话可见、仅 Bot Home 能通过所有权校验」，`preset-tools` 行已支持 `presetTools` 直接 `ctx.tools.register()`。
- **旧会话 preset 锁定**：默认 `agentPreset` 已改为 `matter-bot`；旧 `matter` 会话仍按其记录 preset 运行，旧 Home 的只读迁移与新建 Home 归 R2（v1 规格 §2.4）。隔离基线中 `matter-worker` 快照与工具面不变。
- **R1 不做的事**：未删除 `activity_*`/`worker_*`/`bot_group_*` 工具定义与测试（R3/R4/R5 各自阶段）；未改 UI 代码（隔离 Web `slotErrors=0`、无 console error）；未迁移数据、未改真实 profile、未重启服务、未调用真实模型。
- **R4 待接**：`toolkit.presetTools` 现为空数组；Worker 会话内 `subagent`（`matter-worker`）未改；`agent.ctx.tools.restrict` 不再被本插件使用。
