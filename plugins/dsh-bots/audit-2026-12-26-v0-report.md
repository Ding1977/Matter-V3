# Matter Bots V0 原生地基验证报告（2026-12-26）

任务：执行 Matter Bots 重构项目的 V0——在隔离 DSH 环境验证 DSH 原生地基（新 preset、会话投递、Host 内部 followup/steer/flush、失败边界、Matter Agent Channel 准备），并在老板批准后补齐收尾两项：V2/V3 两次短真实模型调用（local `matter-gateway`）与真实 Matter CHN-2 带唯一标记的写入/读回/SSE/Bot Home 投递/清理。依据 [审定报告 V0](audit-2026-12-26-dsh-native-foundation-review.md) 与 [目标设计 §7 V0](docs/bots-target-design.md)。**未改真实 profile、未重启 launchd/桌面 DSH/网关/matter-server、未挂载 `@matter/dsh-bots` 到隔离 profile；证据与脚本不含任何 token 值或 Authorization 头原文。**

## 结论摘要

| 步骤 | 状态 | 说明 |
|---|---|---|
| V1 新 preset 可见 | **通过** | 隔离 Web profile 声明静态 `probe-bot` preset；RPC `agentPresets/list`、真实 Chrome 预设菜单均显示 `Probe Bot`；顶层会话 A 的 header/RPC 记录 `agentPreset: probe-bot`，B 为 `standard`，二者 cwd 不同，`subagent: null` |
| V2 模型可见 `session_send_message` | **通过** | 配置与工具行已就绪，`session_send_message` 在 A/B 均可见；直接经真实注册工具执行验证了回执与日志投递；**已执行两次短真实模型调用（A 调工具→B、B 被唤醒后回发→A）**：A 收到 `{message_id}` 回执，B 日志出现 `agent-message/relay/senderSessionId=A` 且前缀正确的 `user/message` 并起新回合；用量与断言见 `v2-v3-real-model.json` |
| V3 双向回复 | **通过** | 同 V2：B 收到回执，A 日志出现 `senderSessionId=B` 的 `agent-message` 并起新回合；无重复投递、无自动回复/重试；总用量（两轮）10 请求、72,778 输入 / 1,382 输出 tokens，低于 120k 硬上限 |
| V4 Host 内部路径 | **通过** | 禁用 `tool-session-control` 后经 `resolveAgent → createUserMessage(agent-message) → followup/steer → sessions.flush` 成功投递；idle 唤醒新回合；running 时 steer 在下一 step 边界、followup 在下一 turn 边界被消费 |
| V5 持久化与失败边界 | **通过** | 重启后 A/B 会话与消息仍在；归档目标拒绝且保持归档；subagent 目标不可用；取消前/后边界符合；确认无内置回复/等待/自动重试/本地速率限制 |
| V6 Matter Agent Channel 准备 | **通过（fake 全流程 + 真实 CHN-2 标记写入/读回/SSE/Bot Home）** | 隔离 fake Matter 以 Bot participant 发消息/Handoff、worker accept/审批/complete、读回 reply/usage/approval、SSE 收到 7 条 `channel/*` 与 `handoff/*` 事件并投入 Bot Home 会话；`@matter/ui-agent-channel` 隔离挂载为 `active`；真实 Matter CHN-2 以 Bot（USR-3）写入带唯一标记的 `MSG-16`/`MSG-17` 与 Handoff `DSP-8`（queued 读回→canceled），SSE 收到 `channel/message`/`handoff/queued`/`handoff/canceled` 3 条并投入 Bot Home 会话；CHN-1 与其他数据未动；消息因 Matter 无删除 API 保留供审计 |

**决策门结论**（维持）：V0 地基已证明 DSH 原生具备「新 preset 声明 + 独立顶层会话 + 双向带发送者身份的会话投递 + 冷恢复/唤醒/输入边界 + Bot 会话接收外部事件」能力，并在收尾中经真实模型两次短回合（V2/V3）与真实 Matter CHN-2 标记写入（V6）补齐验证，足够支撑 **thin orchestration on top of session inbox**：Bot 层只维护 Bot 名册/寻址、Activity/Item、WorkerRun/Dispatch、outbox/重试/预算、群聊/看板与 Matter 映射；本地投递复用 `sessionController.resolveAgent` + `createUserMessage` + `followup/steer` + `sessions.flush`，跨会话/跨机/需审批的可靠交接交给 Matter Agent Channel，**不需要再自建跨会话消息协议或第二套房间/请求状态机**。证据同时表明原生 `session_send_message` 是单向、以发送者会话 id 为身份、无回复关联/超时/重试/限流/优先级约束的工具，这些编排语义仍必须由 Bot 层拥有。

## 证据目录与可复现性

全部证据在 [audit-evidence-2026-12-26-v0/](audit-evidence-2026-12-26-v0/README.md)（`README.md` 为文件索引）：

- 主结果：`outputs.txt`（逐项 PASS/FAIL + 步骤 JSON）、`report.json`（完整结构化结果）。
- 配置：`profile-snapshot/`（隔离 `v0probe` profile 的 `package.json`、`cordis.yml`、`cordis.patch.yml`）、`config-default.txt`、`config-v0.txt`、`config-v4.txt`、`overlay-v4.yml`、`overlay-v5.yml`、`overlay-v6.yml`。
- V1：`presets-list.json`、`session-list-1.json`、`createA.json`、`createB.json`、`ui-check.json`、`ui-check.txt`、`shots/01-initial.png`、`shots/02-after-continue.png`、`shots/03-preset-menu.png`。
- V4：`v4-out.json`。
- V5：`v5-out.json`。
- V6：`v6-fake.json`、`v6-host.json`、`ui-agent-channel-probe.json`。
- 持久化日志摘要：`session-log-A-summary.json`、`session-log-B-summary.json`（从 `session.v4.jsonl.zstd` 解码）。
- 真实 Matter 只读：`real-matter-readonly.json`。
- 真实模型 V2/V3：`v2-v3-real-model.json`（含 `usageRows`、`usageTotals`、`checks`、`receiptMessageIds`、`markers`、两会话持久化日志摘要与离线重算说明）。
- 真实 Matter CHN-2 写入：`real-matter-write.json`（脱敏的 probe 输出：前后快照、标记消息/请求消息、Handoff 状态、SSE 事件、Bot Home 投递、`checks`）。
- 脚本：`scripts/run-v0.mjs`（主入口，临时目录、loopback、结束后清理）、`scripts/probe-plugin.mjs`（临时 Host probe，复制进隔离 profile 的 `node_modules`；含 `v6real` 模式）、`scripts/v6-matter-fixture.mjs`（fake Matter HTTP/MCP/worker/SSE）、`scripts/ui-check.cjs`、`scripts/run-v2-v3-real-model.mjs`（V2/V3 真实模型脚本，默认拒绝执行）、`scripts/evaluate-v2-v3-real-model.mjs`（离线断言重算）、`scripts/run-v6real.mjs`（真实 CHN-2 标记写入隔离运行器，默认拒绝执行）。

复现：`node plugins/dsh-bots/audit-evidence-2026-12-26-v0/scripts/run-v0.mjs`。运行使用临时 `HOME`、`DSH_HOME`、`v0probe` profile、`wsA/wsB` 与 127.0.0.1 fake Matter；日志中的登录 token 已脱敏为 `token=<redacted>`，证据中无真实凭据/令牌。运行后临时目录已删除，真实 `~/.dsh/profiles/web` 的 `package.json` 与 `cordis.patch.yml` SHA-256 与运行前一致。

## V1 新 preset 可见

- 隔离 profile 由 `dsh --profile v0probe --from-default-profile web` 生成，bundles 仅 `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app`；`cordis.patch.yml` 启用全局 `tool-session-control`（`disabled: false`）并 `insert` 静态 `@deepseek-ai/dsh-agent-preset`：`id: probe-bot`、`name: Probe Bot`、`order: 20`，子插件仅 `dsh-persona`（固定前缀、`includeRuntimeContext: false`）、`dsh-tool-fs`（只读、不写/不编辑）、`dsh-tool-ask-user`；不挂 `dsh-bots` 工具、不挂 `tool-subagent`，也不把 `tool-session-control` 放进 preset 作用域（作为全局行观察）。
- `agentPresets/list` 返回 `standard`(default)、`chat`、`ptc`、`minimal`、`cordis` 与 `probe-bot`（`name: Probe Bot`、`description`、`order: 20`），`broken` 字段缺省（未损坏）。原始见 `presets-list.json`。
- 真实 Chrome 无头（1440×900 暗色，隔离 Web）打开后关闭登录弹窗，点击预设选择器按钮：菜单项包含 `Probe BotIsolated V0 native probe preset`，`probeBotVisibleInMenu: true`，`consoleMessages: []`；截图 `shots/03-preset-menu.png`。
- 顶层会话：`session/create({ cwd: .../wsA, agentPreset: 'probe-bot' })` 返回 `{sessionId: session-a21b9c44-a11f-44c8-b26f-109774dfc616, agentPreset: 'probe-bot'}`；`session/create({ cwd: .../wsB, agentPreset: 'standard' })` 返回 `{sessionId: session-f181e76d-5bbb-4145-8161-dda1ba6c19e3, agentPreset: 'standard'}`。`session/list` 两行分别带 `agentPreset: probe-bot/standard`、`cwd` 各自独立、`blank: true`、`subagent: null`、`agentPresetSelectable: true`；持久化 header（`session-log-A-summary.json`、`session-log-B-summary.json`）同样记录 `agentPreset` 与 `delegationDepth: 0`，非 subagent 子会话。

判据：preset 出现在列表并可选并创建会话、header 记录 `agentPreset: probe-bot`、普通顶层会话非 subagent —— **全部满足**。

## V2/V3 模型可见会话互投递（真实模型两次短回合，已通过）

- **已在不调用模型下确认的部分**：
  - 隔离 Web 的 `tool-session-control` 行启用后，Agent A（`probe-bot`）与 Agent B（`standard`）的最终可见工具快照均含 `session_send_message`（`{name, description: "Send a message to an independent session. Use this tool only when the user explicitly asks...", parameters: {session_id, message}, host: 'independent'}`）；A 可见工具为 `session_send_message`、`read`、`ask_user_question`、`cua_run_code`。
  - 在 V5 的 Host probe 中直接调用真实注册的 `session_send_message` 工具（`ctx.tools.execute`，非模型回合）：A→B 返回 `{ message_id: a57c66e5-b16e-4fdd-98a9-98a8bcabf441 }` 回执；B 的持久化会话日志出现 `user/message`，`source: {kind:'agent-message', form:'relay', senderSessionId: A}`，正文前缀 `Session <A-id> sent a message: ` 加原文；`sessions.flush(B)` 为 `true`；B 无自动回复给 A（A 的日志无 `agent-message`）。
- **已批准并执行的两次短真实模型调用**：`V0_V2V3_APPROVED=1 node plugins/dsh-bots/audit-evidence-2026-12-26-v0/scripts/run-v2-v3-real-model.mjs`，provider `matter-gateway`、model `commandcode/deepseek/deepseek-v4.1-flash`、effort `high`，隔离 `HOME`/`DSH_HOME`/`v0probe` profile（该临时 profile `session-title-llm` 禁用，避免额外辅助标题模型请求），硬上限 120k 输入 tokens。**记录一则执行瑕疵**：第一次运行（`11:29:40Z`）完成 V2/V3 全部模型回合，但脚本用 `turn/start.seq > message.seq` 判定「对方被唤醒起新回合」时误判（实际 `turn/start` 在 `user/message` 之前）而提前退出；第二次（修该断言后，`11:33:35Z`）全链路通过并在日志中捕获全部回执/投递/用量，但赋值处残留旧函数名使脚本自身抛 `ReferenceError`（模型回合、回执、日志、用量均已捕获写入 `v2-v3-real-model.json`）。脚本的旧函数引用已修正；针对第二次运行已捕获的持久化日志，由 `scripts/evaluate-v2-v3-real-model.mjs` 离线重算得到 13 项断言全部 `true`（未再调用模型）。
  - **V2（A→B）**：A（`probe-bot`，session `session-a0a010ac-1486-4c26-9fa2-cc74c26d8156`）模型调用 `session_send_message` 一次，工具回执 `{"message_id":"970f8c35-ed1e-489c-b245-c12d4d7a1181"}`；B（`standard`，session `session-9111fbd3-8d2d-4b7e-b2e1-efea4cfcacb8`）持久化日志出现 `user/message`：`source.kind=agent-message`、`form=relay`、`senderSessionId=A`、文本块 0 为 `Session <A> sent a message: `，包含标记 `V0-V2-1798284816817`；B 被唤醒起新回合（`turn/start`→`turn/end` reason `completed`）。该消息同时指示 B 在回合内回发 A，B 的模型按其执行了 V3（`bWokenTurnCalledTool: true`，未使用回退提示）。
  - **V3（B→A）**：B 模型调用 `session_send_message` 一次，回执 `{"message_id":"e9305b82-f76e-4baa-8d2d-1290ebcddcc7"}`；A 持久化日志出现 `senderSessionId=B`、前缀 `Session <B> sent a message: ` 的 `agent-message` 且包含标记 `V0-V3-1798284816817`；A 被唤醒起新回合（`completed`）。回执 `message_id` 与投递消息 id 完全一致；每会话恰好 1 次工具调用、1 条 `agent-message`，无自动回复、无重试、无重复投递。
  - **用量（gateway usage JSONL 的 `agent=dsh`、`provider=commandcode`、`model=deepseek/deepseek-v4.1-flash` 行）**：成功轮次 5 个请求、输入 36,131 tokens、输出 499 tokens（`failedRequests: 0`）；连同第一次修正前的 5 个请求（36,647 输入 / 883 输出，其中 1 次 `client_aborted`），本项总计 10 个请求、72,778 输入 tokens、1,382 输出 tokens，均低于 120k 硬上限。会话日志 `usage` 之和与网关用量一致（A 4,605 + B 6,694 输入；A 268 + B 231 输出）。
- 原始证据 `v2-v3-real-model.json`：`checks` 13 项全真、`usageRows`/`usageTotals`、`receiptMessageIds`、`markers`、`logA`/`logB`（持久化摘要）、`evaluation.mode = offline-from-persisted-logs`。

判据「模型可见路径实际调用 `session_send_message`、回执与日志/发送者身份/前缀、双向起新回合、无自动回复/重试」：**全部满足**。

## V4 Host 内部路径（无需模型）

- 运行配置：`overlay-v4.yml` 将 `tool-session-control` 设回 `disabled: true`，默认模型改为 `v0-fixture/v0-fixture-model`，临时插入 probe Host 插件 `@v0/probe`（仅用 `sessionController`、`sessions`、`agents`、`agentPresets`、`tools`、`llm`、`workspaceRegistry` 与本地 fixture adapter，无网络模型调用）。
- `toolRowEnabled: false`，Agent A 工具仅 `read`、`ask_user_question`、`cua_run_code`，不含 `session_send_message` —— 证明投递不依赖模型工具行。
- **idle 唤醒**：`resolveAgent(A)`、`resolveAgent(B)` → 构造 `createUserMessage` 同形消息（`source: {kind:'agent-message', form:'relay', senderSessionId: A}`）→ `B.followup(msg)` → `B.whenIdle()` → `sessions.flush(B) = true`。B 状态转换 `running → idle`，新事件序列 `agent/inbox/spliced`（`target: next-turn`，插入带发送者身份的消息）→ `turn/start` → `agent/inbox/spliced`（removedCount 1）→ `step/start` → `system/message` → `user/message`（`id` 为消息 id，source 同上，文本前缀 `Session <A> sent a message: `）→ runtime/skill 上下文 → `request/header` → `assistant/message` → `step/end` → `turn/end`（completed）；fixture adapter 被调用 1 次。日志见 `v4-out.json` 的 `idleWake` 与 `sessions` 持久化摘要（A 无投递消息，B 序列 4–…）。
- **running 时 steer**：先 `B.steer(base)` 并等待 `B.status === 'running'` 且 fixture 持住模型响应（`adapter.holding`）；再 `B.steer(steerMsg)`：释放前 B 日志已有 `agent/inbox/spliced`（`target: next-step`，插入 `steerMsg`），但**尚无**对应 `user/message`；释放后同回合内下一 `step/start` 后出现 `user/message`（`steerMsg`），回合结束 `turn/end`。即 running 目标的 steer 在**下一 step 输入边界**被消费，不等待下一 turn。
- **running 时 followup**：同样在 B 运行中调用 `B.followup(queuedMsg)`：释放前 `agent/inbox/spliced`（`target: next-turn`，插入 `queuedMsg`），无对应 `user/message`；释放后当前回合 `turn/end`，随后新 `turn/start`、`agent/inbox/spliced` 取出、`step/start`、`user/message`（`queuedMsg`）、`assistant/message`、`step/end`、`turn/end`（completed）。即 running 目标的 followup 排在**下一 turn**。
- 原始证据：`v4-out.json`（`headers.A/B`、`toolsForA/B`、`idleWake`、`runningSteer`、`runningFollowup`、`finalB`）；摘要在 `outputs.txt`。

判据：不依赖模型工具行也能送入 inbox、`flush` 成功与日志持久化、idle 唤醒与 running 边界差异可观察 —— **全部满足**。该路径与 `plugins/dsh-bots/src/host/wake.ts` 的 `createUserMessage + resolveAgent + agent.followup/steer + sessions.flush` 一致，是 `BotWake` 的底座。

## V5 持久化与失败边界

- **重启**：V4 停机后重新启动隔离 Host（`overlay-v5.yml`，`tool-session-control` 保持启用，默认模型 `v0-fixture/v0-fixture-model`，插入 `@v0/probe` 跑 `boundaries` 模式）。重启后 `resolveAgent(A)`、`resolveAgent(B)` 均恢复：A header `probe-bot`、B header `standard`、cwd 不变；B 已有 V4 的 5 条 `agent-message`（idle followup、running base、steer、running turn base、followup queued）；`agentPresets/list` 仍含 `probe-bot`。持久化日志摘要 `session-log-B-summary.json` 在整个运行结束仍包含这些消息及 `sessions.flush(A/B)` 均 `true`。
- **工具投递与回执**：重启后经 `ctx.tools.execute` 调用 A 的 `session_send_message` 给 B（`V0-V5 tool-path preflight message`）：回执 `{message_id}`、`flush: true`、B 状态 `running → idle`，B 日志 `user/message`（source `agent-message/relay/senderSessionId=A`，文本前缀 `Session <A> sent a message: `），只读一次 `adapterCalls`。
- **无内置自动回复/等待**：`toolDelivery` 后 A 的 `agentMessages` 仍为空（`noAutomaticReply`），A 未启动回合；工具回执只表示 inbox 已接收，不等回复/完成；`finalFlush` 不阻塞。
- **速率/跳数**：连续 3 次 A→B 调用均返回成功回执（3 个 message_id），B 日志新增 3 条 `user/message`，未见本地速率/跳数限制或拒绝。
- **归档目标**：`workspaceRegistry.archiveSession(B)` 后两次发送均被拒：`isError: true`、`SessionMessageError` `code: SESSION_MESSAGE_ARCHIVED`、消息 `session "<B>" is archived; unarchive it before sending a message`；`archivedSessionIds` 前后相同、B 保持归档、B 日志事件数不变；unarchive 后恢复可用。
- **subagent 目标**：用 `ctx.agents.create` 建 `origin: 'subagent'`、`parentSession: B`、`delegationDepth: 1` 的子会话；发送被拒 `code: SESSION_MESSAGE_SUBAGENT_OWNED`（`session "<id>" is not available to session_send_message`），子会话日志事件数不变、无 user/message。
- **取消边界**：
  - 接收前取消（已 aborted 的 signal）：`ABORTED_BEFORE_DISPATCH`（`tool call aborted before dispatch`），B 日志事件数不变、无投递。
  - 接收中取消（`agent/inbox/inserted` 事件触发 abort）：工具返回 `ABORTED`（`tool call aborted`），但 B 已发生 `user/message` 投递 —— 取消不能撤回已接收消息，回执失败不代表未投递。
  - 运行中回合取消：`ctx.sessionController.cancel({sessionId: B})` 返回 `{accepted: true}`；已接收的 `user/message` 仍留在日志（`messageStillLogged: true`），`turn/end` reason 为 `aborted/user`；无法撤回已接收消息。
- **其他失败**：自发送 `SESSION_MESSAGE_SELF`（`session_send_message requires another session`）；空白消息 `INVALID_ARGS`（`invalid arguments: message must contain non-whitespace text`）；B 未被误写。
- 原始结果：`v5-out.json`；摘要 `outputs.txt`；最终持久化日志 `session-log-B-summary.json` 含 11 条 `agent-message` `user/message`（5 条 V4 + 工具直投 1 条 + 连续发送 3 条 + 接收中取消 1 条 + 运行中取消 1 条），A 的日志无 `agent-message`。

判据：重启后会话与消息仍在；归档目标被拒且保持归档；subagent 目标不可用；取消后无法撤回已接收消息；确认无内置回复/等待/自动重试/速率限制 —— **全部满足**。

## V6 Matter Agent Channel 准备

### 隔离 fake Matter（已通过）

`scripts/v6-matter-fixture.mjs` 在 127.0.0.1 起 loopback fake Matter，实现与真实 `packages/agent/mcp/src/http.ts` 一致的读模型（`GET /api/v1/agent-channels`、`/api/v1/agent-channels/:id`、`/:id/messages`）、MCP `POST /mcp` 的 `matter_channel`（`post`/`request`/`getHandoff`/`read`）、worker RPC `POST /api/v1/agent-worker`（`accept`/`heartbeat`/`requestPermission`/`complete`）、`/healthz` 与频道事件 SSE `GET /api/v1/agent-channels/events`。用 fake 脚本内置的 loopback 假 token（不是真实凭据，不入证据）驱动：

- fake fixture 自测 `v6-fake.json`：`ok: true`，12 项断言全通过——`healthOk`、未认证读 401、Bot 可列 CHN-9、Bot `post` 记为 `message`（`MSG-1`, sender `BOT-1`）、Bot `request` 生成 Handoff `DSP-1`（`status: queued`, requester `BOT-1`, assignee `USR-worker`）、worker `accept`→`leased`、`requestPermission`→审批 `APR-1`（`pending`）、`complete`→`completed` 并生成 `result` 消息 `MSG-3` 与 usage 行（`tokenUnits: 123`, `toolCalls: 2`, `costMicros: 4567`）、`getHandoff` 读回 completed、`read` 读回 messages 含 result、读模型含 handoff/usage/approval、SSE 收到 `channel/message`、`handoff/queued`、`handoff/leased`、`handoff/approval-requested`、`handoff/completed`、消息 kind 仅 `message/request/result/reply`（无本地 `group_messages/group_requests` 协议字段）。
- 隔离 Host 以 Bot 身份连接 fake Matter（`overlay-v6.yml` 禁用 `tool-session-control`、fixture 模型、插入 `@v0/probe` 跑 `v6` 模式；`v6-host.json`）：SSE 200 收到全部 7 条事件（`channel/message`×3、`handoff/queued`、`handoff/leased`、`handoff/approval-requested`、`handoff/completed`）；Bot `post`→`MSG-1`（`BOT-1`）、`request`→`DSP-1 queued`；worker accept/审批/complete 后 `getHandoff` 为 `completed`（`resultMessageId: MSG-3`）；`read` 返回 `MSG-1(message,BOT-1)`/`MSG-2(request,BOT-1)`/`MSG-3(result,USR-worker)`；`GET /api/v1/agent-channels/CHN-9` 读模型含 completed Handoff、usage（`tokenUnits: 321`, `toolCalls: 4`, `costMicros: 7654`）与 `APR-1 pending` 审批。
- **Bot Home 接收 `channel/*`/`handoff/*` 事件**：Host 将 7 条 SSE 事件逐条以 `resolveAgent(A) → createUserMessage（producer 声明 source kind `v0-matter-channel-event`，`form: 'notice'`，含 `eventType/eventSeq/channelId`）→ A.followup → A.whenIdle → sessions.flush(A)` 投入 Bot Home 会话 A。A 状态 `running → idle`，新事件 61 条（7 个 episode 的 inbox/turn/step/assistant/`turn/end`）；A 的持久化日志含 7 条 `user/message`（source kind `v0-matter-channel-event`），持久化摘要 `session-log-A-summary.json` 中 `eventType` 依次为 `channel/message`(seq 1)、`channel/message`(2)、`handoff/queued`(3)、`handoff/leased`(4)、`handoff/approval-requested`(5)、`channel/message`(6)、`handoff/completed`(7)，channelId 均 `CHN-9`；A 无 `agent-message` 投递。`sessions.flush(A)` 为 `true`。证据 `v6-host.json` 的 `botHome` 与 `session-log-A-summary.json`。

结论：以 Bot 身份（participant/requester）经 Matter 已有 HTTP/MCP/SSE 契约参与 Agent Channel、读写消息/Handoff/usage/审批，并把频道事件经 DSH 原生 Host 路径唤醒 Bot Home 会话，在隔离 fake 环境中全部成立；未新建 `group_messages`/`group_requests` 或第二套 requestId/租约协议。

### `@matter/ui-agent-channel` bundle 挂载（已通过）

- 在隔离 `v0probe` profile 额外加入 `@matter/ui-agent-channel`（link 到本 worktree 的已构建 `packages/client/ui-agent-channel`，只读引用），启动隔离 Web 后 `pluginInventory/list` 返回 `{entryId: 'include:ui-agent-channel', moduleName: '@matter/ui-agent-channel', enabled: true, fiberPhase: 'active'}`，stderr 0 行（`ui-agent-channel-probe.json`）。其 manifest 声明 `engines.dsh: ">=0.3.0-rc.3 <0.4.0"`；DSH 兼容性预检用 `semver.satisfies(runtimeVersion, range, { includePrerelease: true })`，`0.4.0-alpha.1` 满足该范围而未被禁用。注意：其 `engines.dsh` 声明仍停在 0.3 语义，正式发布前应重新声明 0.4 支持。
- 未在隔离 profile 挂 `@matter/agent-channel-controller/host`（它 `inject: ['matterDb']`，需要 `@matter/storage-sqlite/host` 与 `@matter/auth-host` 组合，DSH web 模板不含）；`matterChannels` Remote 路径本轮未启用，真实接入需在 profile 加上 storage/auth/controller 行并验证 principal/scope（本报告列为遗留）。

### 真实 Matter CHN-2（带唯一标记的写入/读回/SSE/Bot Home，已通过；消息保留供审计）

- 只读探测 `real-matter-readonly.json`（`http://192.168.3.153:3211`）：`GET /healthz` → `200 {ok: true}`；未认证 `GET /api/v1/agent-channels` → `401 unauthorized`；未认证 `POST /mcp` → `401 unauthorized`。
- **凭据引用**：运行时 `MATTER_BOT_PAT` 在 launchctl / 进程环境 / `~/.dsh/.credentials.yaml` 中均不存在（已按名称/存在性只读核对，未打印任何值）；可用且已批准使用的最小权限 Bot 凭据是既有 linmo（`USR-3`，CHN-2 的 worker 参与者）业务 PAT 文件（`~/.orca/bots/linmo/.secrets/matter-bridge.token`，0600，scope 含 `channel.read`/`channel.post` 等）；另有同成员 `channel.work` 的 `matter-channel-worker.token`，但该成员是本次请求的 requester/assignee 之外的身份约束使其不能用于 CHN-2 的 accept/complete（见下）。凭据值只在进程内存读取，证据/日志/脚本/提交中均不含 token 值或 Authorization 头原文。
- **执行**：`V0_REAL_WRITE_APPROVED=1 V0_MARKER=<唯一标记> node scripts/run-v6real.mjs`（隔离 `HOME`/`DSH_HOME`/`v0probe` profile + 临时 `@v0/probe` 跑 `v6real` 模式；`tool-session-control` 禁用、fixture 模型、不挂 `@dsh-bots`；未重启 matter-server pid 9485、gateway 63092、桌面 DSH 或 Orca）。标记 = `[MatterBots-V0-verify-20261226-194220-9014]`。
  - **① 带标记消息**：Bot `USR-3` 经 `POST /mcp` 的 `matter_channel/post` 写 `[MatterBots-V0-verify-20261226-194220-9014] V0 real CHN-2 smoke` → 读回 `MSG-16`（`CHN-2`，seq 6，sender `USR-3`，kind `message`，createdAt `1798285341612`）。
  - **② 带标记 Handoff**：Bot `USR-3` 经 `matter_channel/request`（assignee `USR-1`，maxAttempts 1）写 `[MatterBots-V0-verify-20261226-194220-9014] V0 real CHN-2 handoff smoke` → 生成请求消息 `MSG-17`（kind `request`）与 Handoff `DSP-8`（requester `USR-3`，assignee `USR-1`）。`getHandoff` 读回 `status: queued`、`attemptCount: 0`、`leaseVersion: 0`。**未走 accept/heartbeat/complete**：CHN-2 的 assignee 是既有参与者 `USR-1`（owner，无 `channel.work` PAT），而本机唯一 `channel.work` PAT 属于 requester `USR-3`；`requestHandoff` 禁止 requester==assignee，且 `accept/complete` 仅 assignee 可调用 —— 因此在本表批准范围内无独立 worker 身份可完成租约/审批/result/usage 路径（fake Matter 已覆盖该路径）。按公开 API 以 requester 调 `matter_channel/cancel` → `DSP-8` `status: canceled`、`terminalAt: 1798285341635`；`getHandoff` 读回 canceled；读模型 `GET /api/v1/agent-channels/CHN-2` 含 `DSP-8 canceled`、`usage` 0 条、`approvals` 0 条（无 result/usage/审批，因未租约执行）。
  - **③ SSE**：写入前用 `matter_watch/poll` 解析 outbox 基线（cursor 637；读不回任何历史事件正文），以 Bot `USR-3` 打开 `GET /api/v1/agent-channels/events?since=637`（`channel.read`，HTTP 200），写入后收到 3 条且仅 CHN-2：`channel/message`（seq 638，`MSG-16`，sender `USR-3`）、`handoff/queued`（seq 639，`DSP-8`，requester `USR-3`，assignee `USR-1`）、`handoff/canceled`（seq 640，`DSP-8`，status `canceled`）；未见其他频道事件。3 条事件经 Host 原生路径（`sessionController.create → resolveAgent → createUserMessage(source kind v0-matter-channel-event) → followup → whenIdle → sessions.flush`）投入新 Bot Home 会话 `session-64f5f640-1df3-4e19-9088-dca8632d38a4`：flush `true`、状态 `running → idle`、3 条 `user/message`（`eventType/eventSeq/channelId=CHN-2` 与 SSE 三条一一对应，seq 10/22/29），Bot Home 回合 `turn/start`→`turn/end` 3 次。
  - **④ 只读核对**：CHN-2 变更前 `messageCount 5 / lastMessageId MSG-15 / lastSeq 5 / handoffs DSP-5..7`；变更后 `messageCount 7 / lastMessageId MSG-17 / lastSeq 7 / handoffs DSP-5..8（DSP-8 canceled）`。CHN-1 前后 detail 快照完全一致（注意：因 `readMessages` 会推进调用者 cursor，CHN-1 仅用 detail 端点快照，未调用其 messages 端点；CHN-1 cursor 仍为 `lastReadSeq 10`）。未改任何工单/项目/文档/历史消息。
- **清理**：Matter API 没有删除/编辑已发频道消息或删除 Handoff 的公开动作（`matter_channel` 动作集无 delete/edit；`cancel` 已把 `DSP-8` 终结为 canceled）。因此 `MSG-16`、`MSG-17` 与 `DSP-8 canceled` 保留供审计，标记 `[MatterBots-V0-verify-20261226-194220-9014]`；未触碰 CHN-1/其他频道/工单/历史消息。
- 脱敏证据 `real-matter-write.json`：`probe.before`/`after`、`postMessage`、`requestHandoff`、`afterRequest`、`cancelHandoff`、`getHandoffAfter`、`taggedMessages`、`mcpRead`、`channelDetail`、`sseEvents`（裸 SSE data 帧）、`botHome`、`checks` 12 项全真；已核对不含任何 token 值/Authorization 头。
- **遗留**：真实 CHN-2 的「worker accept/heartbeat/审批/complete→result/usage」真实路径因缺 assignee 的 `channel.work` 凭据（需要老板提供 CHN-2 assignee 的 `channel.work` PAT 引用，或给 CHN-2 加一个可作 assignee 的独立 worker 成员）未在真实环境执行；fake Matter 已覆盖同等契约。

判据：隔离 fake 全通过；真实 Matter 只读可达性通过；真实 CHN-2 标记消息/Handoff 写入、读回、SSE 与 Bot Home 投递、CHN-1 不变、无 token 泄露、清理/保留说明 —— **全部满足**；真实 worker 租约/审批/usage 路径待 assignee `channel.work` 凭据，记为遗留。

## 原生已证明 vs Bot 层仍需拥有

**原生已证明（可直接复用）**：

- 静态 `agent-preset` 声明可在隔离 Web profile 生效、出现在 `agentPresets/list` 与预设选择器，并被 `session/create` 选中写入 header；`probe-bot` preset 与 `standard` 各自独立、可不同 cwd，均为顶层普通会话（`delegationDepth: 0`、非 subagent）。
- `session_send_message` 工具行在所有会话可见，以调用者会话 id 作发送者身份、只回执入队（`{message_id}`）；拒绝自发送、空白、归档目标、subagent 目标；不因 peer 消息自动回复（模型需显式要求才调用）。
- Host 内部 `resolveAgent → createUserMessage(source agent-message) → followup/steer → sessions.flush` 不依赖模型工具行即可把消息送进任一独立顶层会话；idle 唤醒新回合，running 时 steer 在下一 step 边界、followup 在下一 turn 边界被消费；冷会话经 `resolveAgent` 恢复；已接收消息持久化（重启后仍在）且取消不撤回。
- 生产方声明的扩展 source kind（probe 用 `v0-matter-channel-event`，`dsh-bots` 用 `dsh-bots-wake`）可携带事件元数据并写入会话日志、驱动 Bot Home 回合。
- Matter Agent Channel 的 HTTP/MCP/read-model/SSE 契约与 `@matter/ui-agent-channel` 的 DSH host 行在 DSH 0.4.0-alpha.1 下可用（引擎预检兼容）。

**Bot 层仍需拥有（原生没有等价物）**：

- Bot 名册/寻址/权限（谁可给谁发、whoCanAsk、成员与分享）、Bot Home 绑定与修复、家目录/记忆/技能索引。
- 跨会话请求-回复关联、未回复/超时可见性、幂等与去重、重试/退避/死信、投递优先级/并发/预算与速率策略（原生 `session_send_message` 无这些）。
- Activity/Item 主状态与阻塞（human/external）、Matter ISS/PRJ 绑定与受控写回；WorkerRun/Dispatch 账本与跨会话/跨机执行面。
- 群聊房间/成员/看板 UI 与 Matter Channel 的映射（消息/请求/交付真相归 Matter Channel，不在本地复制消息表）。
- 事件到 Bot 的路由（哪个频道事件唤醒哪个 Bot、关联哪个 Item）与外部事件 ingress 游标；原生只提供投递与记录。

## 决策门建议：thin orchestration on top of session inbox

依据 V0 证据，建议选 **thin orchestration on top of session inbox**，而不是更强的跨会话协议：

1. **传输与投递已由原生覆盖**：`resolveAgent + createUserMessage + followup/steer + sessions.flush` 已提供本地会话投递、冷恢复、idle 唤醒、running 边界、持久日志与取消语义；BotWake 直接以该路径为传输，不再自建会话消息协议。
2. **跨会话可靠交接已有 Matter Agent Channel**：Bot 作为 participant/requester，Worker 作为 assignee 承接 Handoff，租约/重试/死信/审批/用量/SSE/面板都在 Matter 权威侧；Bot 层只做 Bot↔member、Item↔issue、WorkerRun↔Handoff 的薄映射，不复制房间/请求状态机。
3. **仍属 Bot 层的编排语义放在插件域**：Bot/Item/WorkerRun 账本、outbox（去重、重试、预算）、唤醒路由、群聊 UI 与看板。这样分层与 V0 测得的原生边界一致：原生负责「消息进会话并触发回合」，插件负责「为何发、发给谁、发完后谁跟进、失败怎么办」。
4. **需要更强协议的唯一合理论据**是：若未来要求「不依赖 Matter、跨多台非 Matter 主机、应用层可靠的会话间 RPC/事务」；当前场景（本机/SSH + Matter 频道）已有 `ctx.execHosts`/`ctx.worktrees` 与 Matter Channel 承担，不值得自建第二套跨会话协议。

## 遗留 / 未验证

1. **真实 CHN-2 的 assignee worker 租约路径**：真实 environment 中唯一 `channel.work` PAT 属于 requester `USR-3`（且 `requestHandoff` 禁止 requester==assignee），CHN-2 的 assignee `USR-1` 没有可用 `channel.work` 凭据；因此真实 accept/heartbeat/审批/complete→result/usage 路径未在真实环境执行（fake Matter 已覆盖同等契约）。需要老板提供 assignee 的 `channel.work` PAT 引用（或为 CHN-2 增加一个可作 assignee 的独立 worker 成员并给出凭据引用）；`MATTER_BOT_PAT` 环境变量实际未设置，本轮使用既有 `~/.orca/bots/linmo/.secrets/matter-bridge.token`（`USR-3` 业务 PAT）。
2. **真实 CHN-2 审计标记**：Matter API 无删除消息/Handoff 的公开动作，`MSG-16`、`MSG-17` 与 `DSP-8 canceled` 保留供审计，标记 `[MatterBots-V0-verify-20261226-194220-9014]`；未触碰 CHN-1/其他频道/工单/历史消息。
3. **V2/V3 脚本执行瑕疵已修但未再耗真实调用重跑**：两次运行共 10 个请求 / 72,778 输入 tokens / 1,382 输出 tokens（低于 120k 硬上限）；第二次运行的全链路结果与 13 项断言已由离线重算写入 `v2-v3-real-model.json`，脚本 `turnAfter` 残留引用已修好；如后续需跑「脚本一次无错跑完」的干净证据，需再批准一次短调用（约 5 请求 / 36k 输入）。
4. **`matterChannels` Remote 与 `@matter/agent-channel-controller/host`**：未在隔离 profile 挂载（依赖 `matterDb` + auth host）；`@matter/ui-agent-channel` 仅验证 host 行 `active`，未验证面板在真实 Matter 数据下的渲染与 Bot 身份显示；其 `engines.dsh` 范围应更新为包含 0.4。
5. **`probe-bot` preset 只验证最小静态组合**（persona + 只读 fs + ask-user），未验证更完整 Bot preset 的工具作用域装配（R1 范围）；`tool-session-control` 本轮作为全局行启用，未验证放入 preset 作用域的装配效果。
6. **`dsh-bots` 本体未挂入隔离 profile**：按 V0 要求验证原生地基而非旧插件；`BotWake` 使用 `dsh-bots-wake` source kind、`home-session` 的 `sessionController.create/resolveAgent/selectModel` 调用与真实 Home 会话创建在 V0 后 R 阶段验证。
7. **真实 web profile** 未改（哈希一致）、桌面 DSH/网关/matter-server/Orca 插件未重启；临时 `HOME`/`DSH_HOME`/profile/Chrome/临时工作目录已清理。

## 改动范围

- 新增 `plugins/dsh-bots/audit-evidence-2026-12-26-v0/`（脚本、证据、截图、profile 快照、README），以及根 README 索引与本报告。
- 本轮收尾修改/新增（仅 `plugins/dsh-bots/audit-evidence-2026-12-26-v0` 与报告）：`scripts/probe-plugin.mjs` 新增 `v6real` 模式；`scripts/run-v2-v3-real-model.mjs` 修复轮次断言与标题模型禁用；新增 `scripts/evaluate-v2-v3-real-model.mjs`、`scripts/run-v6real.mjs`；新增证据 `v2-v3-real-model.json`、`real-matter-write.json`；更新本报告与 `audit-evidence-2026-12-26-v0/README.md`。
- 未改根配置、门禁脚本、`plugins/dsh-bots` 源码或测试、真实 profile、主 worktree；根门禁 `pnpm run verify-md-wrap` / `verify-md-links` / `verify-doc-budgets` 均通过。
