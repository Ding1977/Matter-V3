# Agent Note: Matter Bots R1 按作用域装配 Bot 工具与所有权 guard

Status: implemented

## Problem

R1 前，`@matter/dsh-bots` 的 17 个 Bot 模型工具（10 `activity_*`、4 `worker_*`、3 `bot_group_*`）在插件根 `ctx.tools.register()` 全局注册，再按 `'matter'` preset 名字符串给非 matter Agent 加 `agent.ctx.tools.restrict({ deny })` 掩码并由 `ctx.tools.guard()` 以同一字符串放行。后果有三：普通 `matter` 会话（非 Bot Home）也能看到全部 Bot 工具并只靠工具内业务守卫拒绝；preset id 字符串被当成权限边界；协调者 preset 同时给会话内 `subagent`/`subagent_fork` 与跨会话 `worker_*`，模型难以区分派工层。这是装配错误，与 Bot 层是否合法无关。

## Decision

- 插件根不再注册 Bot 工具、不再做 per-preset `restrict({ deny })`，也不以 preset id 判定权限。新增 `src/host/toolkit.ts`（`ctx.provide('matterBotsToolkit')`）：持有 17 个保留工具定义与同步所有权索引（`domain/changed` + 初始扫描维护 `bots.homeSessionId`、`activity_sidecar.botId/issueId`、`worker_runs.botId`、`group_rooms.memberBotIds`）；`ctx.tools.guard()` 只校验真实所有权（Bot Home 会话、本 Bot 的 Activity/issue/WorkerRun、房间成员与目标成员），拒绝返回 `bots/forbidden`。
- 新增 `src/host/preset-tools.ts`（`@matter/dsh-bots/preset-tools`，由 `cordis.patch.yml` 的 `matter-bot` preset `preset-tools` 行挂载）：在 `agent/created`、已有 `agents.list()`、`agent-preset/selected` 与 `bots` 行写入时，对 `matter-bot` preset 且为 Bot Home 的 Agent 通过 `agent.ctx.tools.register()` 安装 17 个工具；注册包在 `agent.ctx.effect()` 与插件自身 effect 两处，agent 释放或插件卸载任一路径都会注销。preset id 只用于路由既有 agent 的安装路径，不参与授权。普通 `matter-bot` 会话、`matter-worker` 与 `standard` 看不到任何 Bot 工具。
- 协调者 preset 由 `matter` 重命名为 `matter-bot`（`BOTS_PRESET_ID`/`Config.agentPreset`/`bots.agentPreset` 默认值同步），默认移除 `tool-subagent` 与 `tool-subagent-fork`，只保留会话内 `tool-subagent-control`（`interrupt: false`）与协调者工具；`matter-worker` 保持不变。最终 `dispatch_worker` 单一派工入口与 `worker_*` 4→1 收敛留在 R4，R1 保留现有 17 个工具名与行为并由 `presetTools` 数组预留 preset 级入口（R1 为空）。

## Alternatives considered

- **保留根注册 + per-preset 掩码，只修 guard**：被否决。根注册让所有会话承担注册冲突与 guard 成本；`restrict({ deny })` 依赖 preset 名推断，普通 `matter` 会话仍可见并须靠业务守卫拒绝；这不是装配权归作用域。
- **把 17 个工具全部放进 `matter-bot` preset 行的 `ctx.tools.register()`（preset 作用域）**：被否决。规格 §3.2 要求「仅 Bot Home 可用的动作在 `agent/created` 的 `agent.ctx.tools.register()`」；preset 作用域会让普通 `matter-bot` 会话也看到 Bot 工具。R4 的 `dispatch_worker` 是唯一的 preset-wide 候选，`presetTools` 为此预留。
- **在 R1 直接改名为 `dispatch_worker` 并删除 `worker_status/stop/send` 与 `activity_*`/`bot_group_*`**：被否决。规格 §6 把 `worker_*` 收敛放在 R4、`activity_*` 删除放在 R3、`bot_group_*` 删除放在 R5；R1 只做工具面/预设收敛与快照，避免越阶段删工具导致 R2/R3 断档。
- **基线/普通会话改为 `standard` 默认或调整部署默认 preset**：被否决。两项 preset 显式声明 `name` 归入 Custom 且不设 `deployment default`（既有约定），隔离验证用 `agent-default-model` fixture 与显式 `agentPreset` 创建会话。

## Consequences

- Bot Home 会话模型可见 17 个 Bot 工具；普通 `matter-bot`、`matter-worker`、`standard` 为 0。R1 后无 `matter` preset id；旧 `matter` 会话/旧 Home 的迁移与只读保留按 v1 规格 §2.4 归 R2。
- 首轮 prompt token（隔离 fixture 启发式）：Bot Home 从基线 31 工具 / 13816 tokens 降到 28 工具 / 12659；普通 `matter`→`matter-bot` 会话从 31 工具 / 13799 降到 11 工具 / 9166；`matter-worker` 9719 与 `standard` 14626 不变。普通 `matter` 会话在基线可见 17 个 Bot 工具且 guard 不拒绝，R1 后看不到且 guard 返回 `bots/forbidden`。
- `toolkit.presetTools` 为空数组；R4 可把 `dispatch_worker` 放入其中由 `preset-tools` 行直接 `presetScope.ctx.tools.register()`，同时对 Bot Home 的归属校验仍在所有权 guard。`agent.ctx.tools.restrict` 不再由本插件使用。
- `package.json` 新增 `./preset-tools` 导出；`package-lock.json` 未改；`cordis.patch.yml` preset 行与 README 需随 R4 的 `dispatch_worker` 收敛同步更新（本 Note 只跟踪 R1 现状）。
