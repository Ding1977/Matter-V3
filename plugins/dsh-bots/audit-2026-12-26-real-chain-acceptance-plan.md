# Matter Bots 真机验收清单（S5b / S6 / S7c / S8b，2026-12-26）

本清单用于老板批准后的真实链路与真机使用验收。只读核对与安全实测结论见 [audit-2026-12-26-real-chain-acceptance-report.md](audit-2026-12-26-real-chain-acceptance-report.md)，原始证据见 [audit-evidence-2026-12-26-real-chain-acceptance/outputs.txt](audit-evidence-2026-12-26-real-chain-acceptance/outputs.txt)。设计依据见 [规格 §16.8/§16.9/§16.10/§16.19/§16.20/§18](../../.agents/specs/2026-12-24-dsh-orchestration-bot-plugin-design.md) 与 [README.md](README.md)。

## 0. 需老板批准的前置门（G0–G6）

| 门 | 需老板批准/配合 | 当前状态与依据 | 通过条件 |
|---|---|---|---|
| G0 基线 | 确认验收入口工作分支基于 main `fb4aa770`；不修改主 worktree 在途 66 条改动 | 工作分支 `Ding1977/matter-bots-acceptance-prep` 已重置到 `fb4aa770` | 分支 commit 与 main 基线一致；主 worktree 仍保留原改动 |
| G1 真实 desktop profile | 备份 `~/.dsh/profiles/desktop/{package.json,cordis.patch.yml}`，加入 `@matter/dsh-bots` 与（S8b）`@deepseek-ai/dsh-client-ui-exec-host`，重启 DSH 桌面应用 | 真实四 profile 均无插件条目；已核对挂载点为 profile `dsh.profile.bundles` + `cordis.patch.yml` + `node_modules/@matter/dsh-bots` 链接 | 备份文件存在；`dsh --profile desktop --dump-config` 含唯一有效 `ui-sidebar` 与 `dsh-bots`；启动日志无 `dsh-bots` warning/error |
| G2 真实 Matter 凭据 | 提供 `MATTER_BOT_PAT` 凭据引用（只写引用名，不写值），scope 至少 `resource.view`/`issue.write`/`channel.read`/`channel.post`；桥 worker 另需 `channel.work` | 真实 DB 有 `CHN-1`/`CHN-2`、USR-1(owner)/USR-3(worker)、`orca-bridge-worker` 记录但心跳停在 2026-12-24；未读取 token | `ctx.credentials.resolve('MATTER_BOT_PAT')` 可解析（不落盘/不进日志）；认证 GET 频道/工单可用；scope 校验通过 |
| G3 验收数据边界 | 指定真实验收频道（`CHN-1`/`CHN-2` 或新建专用测试频道）、`assigneeId`（USR-3 或桥 worker 成员）、允许写入的测试工单/消息范围与清理约定；确认桥 worker 恢复/启动 | `CHN-2` 名称为「生产验收-2026-12-23 桥 worker 端到端」；现有真实消息/Handoff 只读未改 | 老板书面点名频道/assignee 与测试边界；测试标记可识别（如 `MatterBots-验收-<日期>`） |
| G4 真实模型付费调用 | 选定 25 个 selectable 中低费用模型与 token/费用预算上限；批准一次 Home 唤醒回合、一次 `dsh-session` Worker 回合、一次 Automation 投递；禁止无限轮询自动触发付费 | gateway `/healthz` 9 provider ready；25 模型与 profile 一致；本轮未调用任何 chat | 模型名与预算书面确认；活动 sidecar/WorkerSpec 预算护栏生效；usage/cost 可核对 |
| G5 S8b 真实 SSH 目标 | 提供安全 SSH alias、目标主机指纹 `SHA256:`、SSH/登录 shell/Node（`^24.22.3 || >=26.13.1` 或 provider 引导）与 sandbox runner（如 Linux bwrap）条件；批准远程临时目录写入与清理；非生产关键主机 | 本机仅隔离验证过假 alias `s8b-fake`，未建立 SSH 连接 | alias 在 `~/.ssh/config` 为具体 Host；`known_hosts`/`ssh.hostKeys` 指纹固定；临时 Bot/Worktree 清理方案明确 |
| G6 Orca 线路 | 决定首期走 `matter-handoff`（恢复桥 worker）还是 `orcad`（解决 Unix socket/owner authToken 或设备配对 WebSocket/HTTP 桥、Node 24.16+/bun-aot、desktop 占用 `orcad.lock`）；本机 `:6768` 是 Web/WS（`e2ee_hello`）不是通用 HTTP JSON-RPC | Orca desktop pid 63795 可达；Unix NDJSON 拒绝 invalid token；WS 需 `e2ee_hello`；桥 worker 心跳陈旧 | 线路写入选票；`orca.mode`/`orcadUrl`/凭据引用与运行进程就绪；若选 `orcad`，明确 HTTP 桥或 owner token 注入方案 |

## 1. 最小风险执行顺序（每阶段用完即停，不通过不进下一阶段）

| 阶段 | 内容 | 风险/写入 | 进入条件 | 完成后必须确认 |
|---|---|---|---|---|
| P0 只读预检 | 复跑本报告只读探测（matter `/healthz`、无认证路由 401/404、gateway `/healthz`、Orca HTTP/socket/WS、profile diff）；插件 `npm run check` 与隔离 profile 端到端（已有结果） | 无生产写入、无付费调用、无真实 profile 修改 | 本清单评审通过 | 证据 outputs.txt 更新；任何服务无异常 |
| P1 真实 profile 挂载（本地模式） | 备份 desktop profile → 仅加 `@matter/dsh-bots` 与最小 `- id: dsh-bots` 配置（先不配 Matter 凭据、`matter.baseUrl` 留空/不启用 orca）→ 启动 DSH 桌面验收 S7c 壳与官方回退 | 仅写真实 profile 与 DSH 本地 `dsh_bots` 存储；无 Matter 写入、无模型回合 | G0/G1 批准 | S7c-1..S7c-5（只读部分）通过；`DSH_BOTS_SIDEBAR_SHELL=official` 回退可恢复；无告警 |
| P2 真实 Matter 只读接入 | profile 加 `matter.baseUrl=http://192.168.3.153:3211` 与 `credentialRef`，注入 `MATTER_BOT_PAT` 凭据引用 → 仅做只读：认证 GET 频道/工单、SSE 连接告警、`activity_adopt` 选老板指定的测试工单（不写 Matter）→ 确认无未授权写 | 认证读取/SSE/本地活动；不写 Matter | G1/G2/G3 批准 | `getIssue`/`listChannels` 读数正确；SSE 游标推进；token 不出现在日志/存储/错误 |
| P3 S7c 真机 UI 验收 | 真实 desktop 窗口检查项目/对话分组、统一搜索（真实历史的索引命中或降级提示）、前进后退/Alt 快捷键、账户菜单打开官方设置、rail 溢出/More、双页 `subscribeChanges`、暗/亮/窄屏 | UI 操作与本地存储（创建临时 Bot 需 G1 许可） | P1 通过 | S7c-1..S7c-8 全部通过并留截图；官方回退仍可用 |
| P4 S6 本地→真实频道受控写入 | 先建本地房间（不绑频道）验消息/请求/设置；再绑定老板指定的真实 `CHN-n`，只发一条带唯一标记的 `@Bot` 消息；真实 Matter 侧以测试消息回流/自回声去重；按约定清理或保留审计记录 | 真实 Matter 频道消息/可能 SSE 回流、本地 outbox；不触发付费回合（先用 paused/long poll 或仅验证投递 owed） | G2/G3 批准；P2 通过 | 房间 seq、mention、out link/`room:<roomId>:msg:<seq>` 幂等、入站 `in` 链接去重、`deliveredTo` 最终状态符合预期；记录唯一测试标记 |
| P5 真实模型回合与 S5b/S6 Bot 行为 | 在预算上限与人工触发下运行：Home 唤醒回合（digest→模型→activity_get/settle）、S6 群聊 Bot 回合（@mention→outbox→模型回复/NO_REPLY）、Automations 手动 run/定时一次性投递（ctx.schedule） | 付费模型调用；真实 Matter 写回（按测试工单/频道边界） | G2/G3/G4 批准；P3/P4 通过 | worker/activity/usage/cost 数据正确；NO_REPLY 不转发；automation run history 与 schedule 同步；无失控重试 |
| P6 S5b 外部 Handoff | 选定线路：① `matter-channel`/`orca-orcad`（matter-handoff）经已恢复桥 worker 在指定频道建 `DSP-n`→accept/heartbeat/complete/fail→result/usage；② 若批准 `orcad`，配置可用 transport/token 后 `workerStart/workerShow/workerRead/workerStop` | 真实 Matter Handoff 写入、Orca 派发/终端/工作树（外部副作用）；按测试边界 | G2/G3/G6 批准；桥 worker 运行；P5 通过或并行独立测试 | Handoff 状态机/幂等 requestId、`dsp` 链接、usage 账本、`APR-n` 不进 blocker、停止/取消与失败重试/死信符合预期 |
| P7 S8b 真实 SSH | 在 P1 profile 加 exec-host bundle/config 与 alias；先 `--dump-config` 与只读 `execHosts.list()`/capabilities 验证；再经 `dshBots/createBot hostId:'ssh:<alias>'` 建远程测试 Bot → 远程 home（`SOUL.md`/`MEMORY.md`/`skills/`）→ 远程 Worker `dsh-session`（带 repo/worktree）→ 核对远端路径与 origin 状态 → 清理 | 远程主机写入（home/worktree/daemon 引导/可能 sandbox 限制）；不把状态写到远端 | G1/G5 批准；独立测试主机 | 远程文件落盘与 `homeSessionState:'ready'`；`worker_runs.hostId=ssh:<alias>`/Activity/outbox 留 origin；Windows 远程拒绝；清理完成 |
| P8 收尾 | 归档测试 Bot/活动/房间、清理远程 worktree 与测试数据；如无需保留则恢复 desktop profile 备份并重启 DSH；保存完整证据与验收结论；列出未通过项 | 回滚真实 profile/清理测试记录 | 老板确认清理范围 | 备份/恢复记录、清理清单、最终报告与截图齐全 |

## 2. S5b 真机验收步骤

### S5b-1 MatterAdapter（`matter-channel`）

1. **前置（G2/G3）**：配置 `dsh-bots` 的 `matter.baseUrl='http://192.168.3.153:3211'`、`matter.channelId='<指定 CHN-n>'`、`matter.assigneeId='<指定 worker member>'`、`channelPollMs` 默认 2000；`credentialRef='MATTER_BOT_PAT'` 指向具备 `resource.view`/`issue.write`/`channel.read`/`channel.post` 的真实 PAT（桥 worker 另有 `channel.work`）；确认频道参与者与 assignee 有效、桥 worker 在跑。
2. **步骤**：在测试 Bot/活动下经 Matter 模式工具 `worker_start({ activityId, goal, adapter:'matter-channel' })`（或批准后等价 Remote/驱动入口）→ 观察真实 Matter 频道出现 `request` 消息和 `DSP-n` Handoff → 桥 worker accept/heartbeat → 返回结果/complete 或 fail → 等待 WorkerRun 结算 → 核对 `dshBots/listWorkerRuns({activityId})`、`getActivity` 事件/links/usage。
3. **预期**：`DSP-n` 真实可见且 `requestId=worker:<workerRunId>:handoff:<attempt>` 幂等；Handoff 状态 `queued/leased/completed` 正常推进；`worker_runs` 终态 `succeeded`（或按失败注入进入 `failed/dead/retry_wait`）；`activity_links(kind='dsp')` + `file/url` 证据、usage 按 `handoffId+attemptCount` 写入且不重复；活动主状态未被 Worker 自动改写；pending `APR-n` 不写 blocker/apr link；token 不出现在日志/事件/outbox/DTO。
4. **可自动化**：Matter 认证 GET 核对（`GET /api/v1/agent-channels/:id` 的 handoffs/messages/usage/approvals）、Remote 轮询与 DTO 断言、日志脱敏扫描；真实桥 worker 进程与模型/外部委托需人工批准与观察。
5. **风险控制**：只在指定频道发测试请求；先单条后重放一次同 requestId 验证幂等；不触发重复重试付费；停止/取消用 `worker_stop` 验证一次。

### S5b-2 OrcaAdapter（`orca-orcad` / `matter-handoff` / `orcad`）

1. **前置（G3/G6）**：首选 `orca.mode='matter-handoff'`，确保同一 Matter 频道存在运行的 `orca-bridge-worker`（真实 DB 记录心跳已陈旧，需恢复/启动并确认其 PAT/Keychain 与状态文件）；备选 `orcad` 需先确定 transport/凭据（Unix socket owner authToken/设备配对/HTTP 桥）且满足 Node 运行时与 `orcad.lock` 约束。
2. **步骤（matter-handoff）**：配置 `orca.channelId/assigneeId`（缺省回退 `matter.*`）与 `mode='matter-handoff'` → `worker_start({ activityId, goal, adapter:'orca-orcad' })` → 验证 Matter `DSP-n` 被桥 worker 接单并在 Orca 内创建/关联真实 dispatch/worktree → complete 或 cancel → 核对 WorkerRun、`activity_links(dsp/file)`、usage。
3. **步骤（orcad，若选）**：配置 `orca.orcadUrl`/`credentialRef`/`repo`/`agent`/`worktree` → 先只读 `status.get` 探测通过 → `worker_start(adapter:'orca-orcad')` 验证 `orchestration.workerStart` 返回 dispatchId → `workerShow`/`workerRead(transcript)` 结算 → `workerStop` 取消路径；只向测试 repo 派发最小任务。
4. **预期**：真实 Handoff/Orca 派发与结果回写闭环；`dsp`/`dispatch`/`file` 链接幂等；结果摘要 ≤4KiB 无 transcript/toolargs；usage 映射正确；桥 worker 失租/重试/死信按契约；真实 `orcad` 调用参数与响应字段与安装版 Orca 一致；token 不泄漏。
5. **可自动化**：只读 `matter_channel/getHandoff`/读模型与 WorkerRun DTO 断言、日志扫描、`--dump-config` 检查；Orca 真实派发/终端交互需人工确认。
6. **风险控制**：首期建议只在 `matter-handoff` 上做一次最小成功 + 一次幂等重放；`orcad` 等线路决定后再验，不在未确认 transport 下向真实 Orca 写入。

### S5b-3 Automations（定时 / 手动 / webhook）

1. **前置（G2/G4）**：配置 `automations.webhookCredentialRef` 指向真实 `DSH_BOTS_WEBHOOK_TOKEN`（如需 webhook）；选定可接受真实模型回合的 Bot 与预算上限；真实 profile 有 `webServer`/`schedule` 服务（隔离已确认）。
2. **步骤**：经 owner Remote `createAutomation`（先 `timing.kind='at'` 设未来时间，避免立刻自动触发）→ 查 `ctx.schedule` 存在且启用；`updateAutomation` 暂停/恢复验证 `active` 同步；`runAutomation` 手动触发一次（受控模型回合）→ 轮询 `listAutomationRuns` 观察 `delivered`/`failed`；`deleteAutomation` 清理；独立用 `curl POST <webhookPath>`（Bearer token、测试 `subscriptionId:eventSeq`）验证 200/幂等/错 token 401/事件过滤 skipped；验证 enabled+已注册 automation 的活动 `settle(done)` 被 `active-automation-wait` 阻止、`force+forceReason` 放行；执行一次 cleanup 检查 run history 保留期与 `lastCleanupAt`。
3. **预期**：`automationId`/`scheduleId` 真实持久化且暂停/恢复/删除同步；手动/定时投递产生 run history（不含 prompt/正文/密钥）；webhook 路由鉴权与幂等正确；活动完成守卫行为符合规格；无失控触发付费回合。
4. **可自动化**：Remote CRUD/状态断言、HMAC/Bearer HTTP 测试、`schedule.view`/`schedule.history` 读取、日志与 run history 脱敏扫描；定时到点的真实模型投递需 G4 批准后选一次短窗口验证。

## 3. S6 群聊真机验收步骤

### S6-1 本地模式基础（可先于 Matter 写入）

1. **步骤**：真实 profile（或已挂载插件桌面）创建两个测试 Bot；经 UI/Remote 创建房间（mentions/默认 maxRequestDepth 4，先不绑频道）→ 验证成员头像簇/频道芯片空/设置/创建校验 → 发送 `@Bot` 消息（Enter/Shift+Enter/IME）→ 验证房间 seq=1、mention 高亮、outbox digest、`deliveredTo` 待投递；设置回复方式/成员/深度/预算/解绑频道并核对 rev/乐观锁冲突路径；将请求种子或真实 Bot-to-bot 请求置为 `sent/failed/unknown` 后经 UI「确认完成」→ `done`。
2. **预期**：S6 UI 全部读写走 `dshBots` Remote；`NO_REPLY` quiet 不转发；`sending` 无假按钮；设置冲突重读保留草稿；`group_rooms`/`group_messages`/`group_requests` 落盘一致；无 `[data-slot-error]`/console/pageerror。
3. **可自动化**：Remote/存储/DOM 断言（隔离已部分覆盖）；真实桌面截图与触屏/窄屏几何人工确认。

### S6-2 真实 Matter 频道映射（G2/G3/G4 批准后）

1. **步骤**：房间绑定老板指定的真实 `CHN-n`（或先确认已有 `CHN-1`/`CHN-2` 使用边界）；发送一条带唯一验收标记的 owner 消息 → 核对 Matter 频道新消息、`group_matter_links(direction='out')`、`message.matter` 链接、`requestId=room:<roomId>:msg:<seq>` 幂等（重复调用不重复发）；在 Matter 侧（真实 UI 或授权 MCP）发一条 `@Bot` 消息 → 核对真实 SSE `channel/message` 拉正文生成房间消息、`in` 链接去重、重复帧不重复、Bot outbox digest；等待自回声被 out link 跳过；触发一次真实模型 Bot 回合（G4）验证回复/quiet 行为，含一次 `NO_REPLY`。
2. **预期**：Matter 消息与房间消息 seq 独立；出/入链接各一条、无重复；SSE 断线按游标重连；quiet 不写 Matter post；真实频道测试有唯一标记且记录清理/保留约定；usage/链预算按 chainId 记账（如触发 Bot-to-bot）。
3. **可自动化**：认证读模型 GET / 房间 Remote 查询、幂等重放、日志脱敏/计数核对；真实频道写入和模型回合需批准与人工见证。

## 4. S7c 真机验收步骤

1. **S7c-1 挂载与壳切换（G1）**：备份 desktop profile；加入 `@matter/dsh-bots` 到依赖/`dsh.profile.bundles` 末尾并链接（`dsh plugin --profile desktop add link:<批准路径>` 或等价操作）；`--dump-config` 确认 dsh-bots 行与唯一有效 `ui-sidebar`；启动 DSH 桌面/日志无 `dsh-bots` warning/error；真实桌面窗口确认 Matter 壳接管 sidebar（`[data-dsh-bots-root]` 存在），官方壳回退 `DSH_BOTS_SIDEBAR_SHELL=official` 时大头针/入口恢复且 Bots 看板/群聊入口仍可用。
2. **S7c-2 项目/对话分组**：核对真实 workspace/session 存储下的「项目」分组（当前项目胶囊、对话数、添加项目打开官方工作区浏览器/「完整工作区浏览器」开关收起不卸载）与「对话」分组（当前会话、新对话、进行中/全部/已完成筛选、最多 8 行+再显示、归档计数）；点击行通过官方 `openWorkspace`/`openSession` 跳转；空/加载/错误/无结果态。
3. **S7c-3 统一搜索**：输入项目/对话/Bot/群聊/面板名验证中文分组与每组 5 条上限、键盘 ArrowDown/Enter/Esc/外部关闭、点击跳转后清空查询；真实 profile 的 Host 历史消息搜索（`sessions.search`）命中真实会话或按环境降级显示「历史消息搜索暂不可用：{code}」，不阻断本地结果；不接管官方 WorkspaceBrowser 搜索。
4. **S7c-4 前进/后退与账户区**：按钮初始禁用；切面板/切会话后 back/forward 启用并按栈回退/前进；`Alt+←/→` 工作且忽略输入框/文本域；底部账户菜单显示本地用户/所有者模式/设置，点击设置经官方快捷键目录真实打开官方设置 `role=dialog`（含通用设置），Esc/外部关闭恢复焦点。
5. **S7c-5 rail 与溢出**：真实 profile 多插件（calendar/mail/workspace-hub/matter/插件/自动化任务等）下 rail 顺序 `dsh-bots`→`dsh-bots-groups`→`plugins` 优先，其余固定入口最多 3 个，溢出进「…」更多菜单（自绘溢出项 + 官方 actions）；非 owner/频道角色不可见的 owner-only 入口隐藏；窄屏 drawer 焦点陷阱/Esc/恢复 opener。
6. **S7c-6 实时变更流**：两个已认证页面（同一 DSH 桌面/Web）A/B；B 页真实 `createBot`/建房后 A 页未刷新/未聚焦即出现；若 `dshBots/subscribeChanges` 流失败则降级到 focus/online/30s 轮询仍正确；日志无坏订阅影响写入。
7. **S7c-7 视觉/平台/语言**：真实桌面 macOS hiddenInset 顶部拖动条/红绿灯避让（及如适用 Windows caption）、暗/亮 token、390 窄屏无横向溢出、英文页面无 CJK 残留/键一致、`[data-slot-error]=0`、console/pageerror=0；截图归档（暗/亮/窄屏/回退）。
8. **S7c-8 官方壳回退与恢复**：环境变量回退和 profile 两处一致覆盖（`ui.sidebarShell: official` + `ui-sidebar disabled:false`）均验证；恢复默认后再次确认 Matter 壳；验收结束按老板要求保留或回滚 profile 备份。
- **可自动化部分**：`--dump-config` 校验、启动日志扫描、真实 HTTP Remote/存储/DOM 断言、headless 截图/几何/console 检查、官方回退页启动检查；真实桌面窗口拖拽/视觉评审需人工。

## 5. S8b 执行主机 SSH 真机验收步骤

1. **S8b-1 前置（G1/G5）**：目标机 SSH 可达、具体 Host alias（非通配/Match）、登录 shell、Node `^24.22.3 || >=26.13.1` 或 provider 自动引导、Linux sandbox runner（若需 `workspace-write`/`read-only` bash）、目标机用户可写 home；主机指纹记录为 `SHA256:...` 并加入 `known_hosts` 或 profile `exec-host-ssh-config` `hosts`/`ssh.hostKeys`；desktop profile 增加 `@deepseek-ai/dsh-client-ui-exec-host` bundle（必须在 web-app/desktop 之后）。
2. **S8b-2 配置与激活**：`cordis.patch.yml` 的 `- id: dsh-bots` 配 `execHost: { enabled: true, aliases: ['<alias>'] }`；可选 `- id: exec-host-ssh-config` 收窄 `hosts: ['<alias>']`；`dsh --profile desktop --dump-config` 确认 `exec-host`/`exec-host-ssh-config`/`exec-host-policy`/`client-ui-exec-host` 四行与 dsh-bots 配置；启动日志无 `dsh-bots` warning/error；只读探测 `execHosts.list()` 发现 `ssh-<alias>`、`execHostPolicy`/`execHostOption` 服务激活（未连接；连接在下一步）。
3. **S8b-3 远程 Bot 创建**：经 owner Remote `dshBots/createBot({ request:{ requestId, name, hostId:'ssh:<alias>', folder } })`（UI 新建对话框尚无机选择器，按现状用 Remote/API）→ 验证远程 `<home>/.dsh/bots/<folder>` 下创建 `SOUL.md`/`MEMORY.md`/`skills/`/`memory/`（已有文件不被覆盖）、本地无同 folder 回退写入；`getBot` 返回 `hostId:'ssh:<alias>'`、`homeSessionState:'ready'`、远程 `SOUL.md` 投影读取；Home 会话 cwd 使用 `execHostOption.createWorkspace` 本地占位且 `execHostPolicy` 唯一主机放置（验证 `currentHost` 指向该远程 home）；不冒落到 local。
4. **S8b-4 远程 Worker 与 Worktree**：准备远程测试 git repo（或批准使用的 repo）；`worker_start({ activityId, goal, adapter:'dsh-session', repo, worktree })` → 远程 worktree 创建于远程 `<home>/.dsh/bots/worktrees/...`（branch `bot/...`/`worker-...`）；Worker 会话以占位 cwd + `matter-worker` 启动并立即远程放置；结果由 `turn/end` 结算，`worker_runs.hostId=ssh:<alias>`、remote path/identity `wt2:ssh:<alias>:<instance>`；Activity/outbox/scheduler/usage 留 origin；远程 git list/preflight/带 hostId remove（缺 hostId 破坏操作返回 `worktree/not-found` 不误碰）；外部 adapter（orca-orcad/matter-channel/opencode2/claude-acp/codex-acp）对非 local 返回 `exec_host_unsupported`；Windows 远程返回 `worktree/host-unsupported`。
5. **S8b-5 失败/安全与清理**：未授权 alias→`bots/invalid alias-not-allowed`；disabled→`exec-host-disabled`；缺失/未注册主机→`bots/not-ready`；连接/指纹失败→明确 `bots/upstream-unavailable`/`EXEC_HOST_SSH_HOST_KEY_UNTRUSTED`；无 sandbox runner 的 bash 拒绝 `SANDBOX_UNAVAILABLE`；远程测试 Bot/worktree/home 按约定清理并核对 origin 记录；日志/事件/outbox 无 token。
- **可自动化部分**：配置 dump/启动日志、远程文件存在性（SSH 只读检查）、Remote DTO/worker_runs/事件/链接断言、清理核对；真实 SSH 连接/daemon 引导/known_hosts 交互与目标机条件需人工批准和窗口。

## 6. 回滚、清理与证据

- **回滚真实 profile**：P1 备份的 `package.json`/`cordis.patch.yml` 恢复后重启 DSH；如已生成真实 `dsh_bots` 存储（`~/.dsh/storages/dsh_bots`）按老板确认保留或移除（Bots 暂不提供硬删除，测试 Bot 走归档/保留记录）。
- **清理 Matter 真实测试数据**：仅按 G3 约定在指定测试频道/工单操作；消息/事件为追加历史，不尝试绕过领域删除；记录测试标记、Handoff/DSP、评论/工单与保留/关闭决策。
- **清理远程/Orca**：删除/归档远程测试 Bot 与 worktree（带 hostId 预检）；停止测试 worker 进程；恢复 `~/.ssh/config`/`known_hosts` 备份（如改动）。
- **证据归档**：每阶段保存命令输出（token 脱敏）、DOM/截图、DB 计数前后对比、日志扫描、Remote DTO、费用/usage 汇总；追加到 [audit-evidence-2026-12-26-real-chain-acceptance/](audit-evidence-2026-12-26-real-chain-acceptance/outputs.txt) 或新建对应日期证据目录；失败项单独列出原因与重试计划。

## 7. 本轮已完成的自动化检查（可直接复用）

- 已执行：`plugins/dsh-bots` `npm run check`（fb4aa770，279/279）；只读真实 Matter/gateway/Orca/profile 探测；隔离 DSH 0.4.0-alpha.1（含 exec-host bundle）启动、`--dump-config`、真实 HTTP Remote CRUD（createBot/group room/group message/Automation）、真实 headless Chrome 页面检查、生产 DB 计数前后一致核对。
- 未执行（按约束留待批准）：真实 desktop profile 修改与重启、真实 Matter 认证读写、真实模型回合/付费消费、真实 SSH 连接、真实 Orca 任务派发、真实外部 webhook 投递。
- 详细命令、脱敏输出与证据文件见 [audit-2026-12-26-real-chain-acceptance-report.md](audit-2026-12-26-real-chain-acceptance-report.md) 与 [outputs.txt](audit-evidence-2026-12-26-real-chain-acceptance/outputs.txt)。
