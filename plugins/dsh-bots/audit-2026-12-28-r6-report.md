# Matter Bots 重构 R6（#185）UI 两列侧栏 / 客户端公开槽位 / 观察与清理 / P1-P2 报告（2026-12-28）

> 分支：`Ding1977/r6-ui-sidebar-redesign`（worktree `galeocerdo`），基线本地 `main` `b7fecbf8`（R5 提交，未前进）。未 push、未建 PR、未改本地 `main`、未碰其他 worktree。只在隔离 `HOME`/`DSH_HOME`/profile/临时 SQLite 与 loopback `matter-server` 内验证；未触碰真实 `~/.dsh/profiles`、真实 Matter 服务、真实模型（loopback fixture 适配器 `r6-fixture`）或生产数据；未打印凭据（证据已脱敏）。`packages/**` 源码零改动（隔离验收前临时构建了 gitignored `lib/` 产物，git 状态干净）。证据目录见 [audit-evidence-2026-12-28-r6](audit-evidence-2026-12-28-r6/outputs.txt)（保留 `blocker/` 子目录）。

## 结论摘要

| 判据（任务书 / 老板 item 139 决策 A / v1 规格 §5.2、§6.1 R6） | 结论 | 证据 |
|---|---|---|
| 默认 two-column：`--dump-config` 中官方 `ui-sidebar` 行带 `disabled: !!js ... !== 'official'`（two-column 时停用），fork 行 `ui-sidebar-two-column`（`@matter/ui-sidebar-two-column`，ModuleLoader id 同名）`disabled: !!js ... === 'official'` | PASS | `dump-config-two-column.txt`、`dump-config-official.txt`；`report.json` `dumpTwoColumnOfficialDisabled`/`dumpTwoColumnForkEnabled`/`dumpOfficialEnabled` |
| fork 行生效并被浏览器挂载：`sidebar` 槽由 fork 挂载（无官方 `data-plugin="@deepseek-ai/dsh-client-ui-sidebar"`）、无 `dsh-bots-root` 自绘 DOM、`slotErrors=0`、console/pageerror 0 | PASS | `ui-check-two-column.json` `shellDark`（`forkPresent=true, forkStylePresent=true, officialOneColumnPresent=false, legacySelfShellRoot=false, slotErrors=0, consoleErrors=[]`） |
| rail 56 / 右列 224 / 总宽 280；拖拽 264–420（右列 208–364）；折叠只留 rail（实测 55px 内宽因 0.5px 列边框） | PASS | `shellDark`（railWidth 56, listWidth 224, rootWidth 280）；`shellCollapsed`（railOnly, railWidth 55, listWidth null）；`dragFacts`（360/304 → 420/364 → 264/208） |
| 390 抽屉两列不溢出（抽屉内 rail 56 + 右列 224 = 280，`scrollWidth===innerWidth`） | PASS | `ui-check-two-column.json` `narrowDrawerFacts`（innerWidth 390, scrollWidth 390, drawer=true, railWidth 56, listWidth 224, rootWidth 280, slotErrors 0） |
| 亮暗 token（无 hex/rgb 字面量；仅 `--dsw-*`/`--dsh-*` 变量） | PASS | `BotsWorkspace.module.css`/`SidebarRoot.module.css` 静态检查（`test/client-build.test.ts`）；`lightFacts.bodyBg=rgb(255,255,255)` |
| zh-en（en 文案无 CJK，rail 标签 `Global navigation`/`Conversation`，Bots rail list 英文） | PASS | `enShell`/`enRailFacts`/`enBotsFacts`（cjkInChrome=false） |
| 键盘 aria（rail `nav` + `aria-label`、按钮 `aria-current`、`aria-label`；official 槽位保持） | PASS | 单测 `test/client-two-column.test.tsx`（rail/aria-current/role dialog/aria-modal）；隔离 `enRailFacts`/`shellDark.railEntries` |
| `prefers-reduced-motion` 关闭过渡（`transitionDuration` 0s） | PASS | `reduceMotionFacts`（reducedMotionQuery=true, rootTransition=0s, railTransition=0s, railWidth 56, listWidth 224） |
| 官方入口收编齐全：rail（对话、Bots、工单、项目、Agent Channels）+ More（插件、主页、自动化任务、文档、成员、团队、模型网关）+ 浏览/创建插件行 | PASS | `moreMenu.items`、`railReach`（10/10 opened=true）；`ui-check-two-column.json` `railReachComplete=true` |
| `sidebar.workspaces` 同一实例挂「对话」右列（切换 rail 项不卸载） | PASS | `sidebarslot` 切到 `dsh-bots` 后 `workspacesSlot=true` 且 `data-conversation-pane hidden`（`botsRailFacts`、`test/client-two-column.test.tsx`） |
| Bots 项右列 Bots 列表（搜索、needs-you、打开 Home/设置、新建、频道映射摘要 + 跳 `agent-channels`） | PASS | `botsRailFacts`（botsRailList=true, rows>=1, text 含 Bot/摘要/映射）、`test/client-rail-list.test.tsx`（3 项） |
| `main` keyed 面板不变（`dsh-bots` 面板 tab 两枚；ISS 看板复用 ui-matter） | PASS | `botsPanelFacts`（botsPanel=true, botsTabs=`bots,channelLinks`）、`lightFacts`（page=issues, groups=[todo], cards=[ISS-1,ISS-2]）、`narrowDetailFacts`（blocks 含 properties/body/sessions/activity/references/dsh-bots/workers，activityEvents 含 4×bots/step + bots/report，workersBlock=ready） |
| `DSH_BOTS_SIDEBAR_SHELL=official`：官方行 enabled、fork 行 disabled、官方一列侧栏恢复（`slotErrors=0`、console/pageerror 0） | PASS | `ui-check-official.json`（officialOneColumn=true, forkPresent=false, slotErrors=0, consoleErrors=[], ok=true）；`report.checks.uiOfficialFallbackPassed=true` |
| `Config.ui.sidebarShell` 语义 `two-column|official`（默认 `two-column`）；`SidebarShellMode`/`sidebarShellDefault` 同步；「fork 加载由 Host patch 层决定、Client config 不能反向 load/unload」写入报告/README/Note | PASS | `src/host/config.ts`；`test/config.test.ts`；`src/client/index.tsx` `sidebarShellOf`；README R6 节；Agent Note；§「限制」 |
| 上游 propose 文档 | PASS | [docs/upstream-propose-two-column-sidebar.md](docs/upstream-propose-two-column-sidebar.md) |
| Bots 客户端只注册公开槽位：`sidebar.panellist`（`dsh-bots`, order 12）、`sidebar.panellist.trailing`、`main`（`dsh-bots`）、`sidebar.rail.list`（keyed）、locale、`matterDetailBlocks`；不注册 `sidebar`/`shell.leading`；删除 `shell/*`、`primitives/*`、`sidebar.css`、`sidebar-model.ts`、`SIDEBAR_CHILDREN`/重复 Factory | PASS | `src/client/index.tsx`；`test/client-entry.test.ts`（9 项，含 `core.entries('sidebar').length===0`/`shell.leading` 0）；`test/client-build.test.ts` 断言唯一 CSS 文件 `BotsWorkspace.module.css` |
| CSS 改 CSS Modules；`scripts/build.mjs` 只放行 `@deepseek-ai/dsh-client-ui-primitives/client`（及类型），其余 `@deepseek-ai/*` 仍抛错；`CreateBotDialog`/`BotDetail` 对话框用官方 `Modal` | PASS | `scripts/build.mjs`；`fork/ui-sidebar/scripts/build.mjs`；`lib/client.js` requires=`@deepseek-ai/dsh-client-ui-primitives/client, react, react/jsx-runtime, zod`；`test/client-build.test.ts` |
| `cordis.patch.yml` 旧 `ui-sidebar disabled: ... === 'dsh-bots'` 覆盖改为 A 表达式；`BOTS_POLL_MS`/30s 轮询残留清除 | PASS | `cordis.patch.yml`；`grep -rn "BOTS_POLL_MS\|setInterval" src/client` 0 命中 |
| 通知/用量/审计/清理保留期逐项核对 + 补齐 + 单测验证清理 | PASS | 见 §「观察与清理逐项」；`src/host/automations.ts` `runCleanup` 新增 `bot_events` 清理（`eventsDays`）+ `botEventsDeleted`；`test/automations.test.ts`（7 项，含旧 `bot_events` 删除/新行保留/冻结行保留） |
| P1/P2 候选逐项决策表（最多做 1 项低成本） | PASS（全部不做，保留最小只读面） | 见 §「P1/P2 候选决策表」；README 同步 |
| 文档：`docs/subsystems/bots.md`、README（薄插件说明 + 两列与官方壳差异/升级风险 + 回退）、Agent Note `implemented/architecture/` | PASS | `docs/subsystems/bots.md`；`README.md` §R6；`.agents/notes/implemented/architecture/2026-12-28-matter-bots-r6-two-column-sidebar.md`；#186 旧 spec/README superseded 与删除清单未动（留 #186） |
| `cd plugins/dsh-bots && npm run check` 全绿（build/typecheck/test） | PASS：build（Typert 5 产物 + host + client 201 KiB + fork 37 KiB）、typecheck 0 错、**223/223 tests**（较 R5 256 → 223：删旧自绘壳/群聊/R2 壳相关测试 47 项，新增 R6 7 项 + 更新既有断言） | `npm run check` 输出；`test/` |
| 根 `pnpm run check:docs`（`verify-doc-refs` 基线既有 34 条单列，确认未新增；其余 ok） | PASS：`verify-doc-refs` 34 条全部为基线既有的 `.agents/specs/2026-12-26-matter-bots-native-redesign.md` 历史断链（与基线相同 35 行输出，无新增）；`doc-budgets`/`markdown-wrap`/`markdown-links`/`concrete-terms`/`doc-reachability`/`subsystem-pages`/`agent-note-format`/`agent-note-classification`/`skill-invocation-metadata` ok | `/tmp/r6-docs.log` 对比基线 `/tmp/r6-baseline-docs.log`；已写入证据目录 `docs-gate.txt` |
| UI 门禁：`PACKAGES_ROOT=plugins pnpm exec tsx scripts/verify-client-ui-i18n.ts`、`verify-css-selectors`、`verify-theme-attributes`（与基线比对，dsh-bots 零新增） | PASS：i18n 26 违例（全部基线既有 dsh-code-explainer/dsh-mail，dsh-bots 0）；css-selectors 4 违例（全部基线既有 dsh-calendar，dsh-bots 0；新 CSS Modules 直接检查为空）；theme-attributes ok | `/tmp/r6-i18n.log`/`/tmp/r6-css.log`/`/tmp/r6-theme.log` 对比基线；`docs-gate.txt` |
| `git diff --check` | PASS（无输出） | 运行记录 |
| 隔离验收：rc.1 CLI + 隔离 HOME/DSH_HOME + 最小 profile + loopback matter-server + headless Chrome：6 张截图 + `outputs.txt` + official 回退 | PASS：`node audit-evidence-2026-12-28-r6/scripts/run-r6.mjs` → `ok: true`，17/17 checks | `report.json`、`outputs.txt`、`01`–`06` 截图、`ui-check-two-column.json`、`ui-check-official.json` |
| 不改 `packages/**` | PASS：`git status --short packages` 空；仅 gitignored `lib/` 临时产物 | `git status` |

## 实现要点

### 1. 两列侧栏 fork（决策 A）

- `plugins/dsh-bots/fork/ui-sidebar/`：本地 fork，包名 `@matter/ui-sidebar-two-column`（`package.json`，`dsh.client.platform: 'web'`，`inject` 同官方），`src/index.ts`（host 空入口）、`src/client/index.ts`（注册 `sidebar` 占位者 + 官方 `sidebar.*` 子槽 + fork 专属 `sidebar.panel.icon`/`sidebar.panel.trailing` Factory + keyed `sidebar.rail.list` + `shell.leading`；当官方行占位时被动让位）、`SidebarRoot.tsx`（56px rail + 右列；「对话」→ 同一 `sidebar.workspaces` 实例；`dsh-bots` 等 → `sidebar.rail.list` keyed；其他 → 面板行列表；折叠 → 只留 rail；抽屉 → 两列；More 菜单收 `sidebar.panellist.actions`）、`SidebarRoot.module.css`、`HeaderLeadingControls.tsx`、`PanelIcon.tsx`、`scroll-handoff.ts`、`panel-pins.ts`、`locales.ts`、`types.ts`。
- `fork/ui-sidebar/scripts/build.mjs`：esbuild CJS + CSS Modules（6 字符 scoped class，`meta().stylesheets`），输出 `fork/ui-sidebar/lib/{index.js,client.js}`；构建时固定 `DSH_CLIENT_VERSION` 等常量（浏览器无 `process`，与官方 bundle 对齐）。主 `scripts/build.mjs` 调用 fork 构建。
- `cordis.patch.yml`：`- id: ui-sidebar` 改为 `disabled: !!js "process.env.DSH_BOTS_SIDEBAR_SHELL !== 'official'"`；`insert` 首行新增 `- id: ui-sidebar-two-column`，`name: './fork/ui-sidebar/lib/index.js'`，`disabled: !!js "process.env.DSH_BOTS_SIDEBAR_SHELL === 'official'"`。
- `package.json`：`files` 增 `fork/ui-sidebar/lib`；devDependencies 固定 `@deepseek-ai/dsh-client-ui-primitives: 0.4.0-rc.1`、`clsx: 2.1.1`；`test` 脚本增 `--import ./test/client-hooks.mjs`（把 `*.module.css` 解析为类名代理、把 `@deepseek-ai/dsh-client-ui-primitives/client` 解析为 `test/primitives-client.ts` 的官方源码测试面）。
- 限制（已写入 README/Note/报告）：Host bundle patch（`DSH_BOTS_SIDEBAR_SHELL`）决定加载官方行还是 fork 行；`Config.ui.sidebarShell` 只是 Host→Client 同步的模式镜像（`two-column | official`），Client config 不能反向 load/unload 官方行。

### 2. Bots 客户端（公开槽位 + CSS Modules + 官方原语）

- `src/client/index.tsx` 重写：只注册 `sidebar.panellist`（`dsh-bots`, order 12）、`sidebar.panellist.trailing`（同 id）、`main[key=dsh-bots]`（`BotsPanel`）、`sidebar.rail.list[key=dsh-bots]`（`BotsRailList`）、locale 与 `matterDetailBlocks` 只读块；`sidebarShellOf` 默认 `two-column`、仅显式 `official` 返回 `official`；`inject` 收窄为 `['slots','layout','uiWorkspace','locale']`；`dshBots` Remote 挂载 + `subscribeChanges` 流 + focus/visibility/online 刷新保持。
- 新增 `workspace/BotsRailList.tsx`（右列 Bots 列表：搜索、needs-you 汇总、行内打开 Home/面板、新建（官方 Modal）、频道映射摘要 + 打开 `agent-channels`）；`workspace/BotsWorkspace.module.css`（CSS Modules，顶层类/条件类选择器，token only）；`client-types.ts`（原 `shell/types.ts` 精简）；`workspace/css-modules.d.ts`。
- `BotsList.tsx`/`BotsPanel.tsx`/`ChannelLinkTab.tsx`/`BotsDetailBlocks.tsx`/`NotificationsTrailing.tsx`/`CreateBotDialog.tsx`/`BotDetail.tsx` 改为官方原语（`Icon*Regular`、`Modal`、`Switch`、`Tooltip`）+ CSS Modules；`CreateBotDialog` 与 `BotDetail` 的 dialog 模式改用官方 `Modal`（`data-modal-autofocus`/Esc/焦点陷阱/回焦由 `useModalLayer` 提供）；`BotDetail` inline 模式保持 `role=region` 内联卡片。
- 删除：`src/client/shell/*`（9 文件）、`src/client/primitives/*`（10 文件）、`src/client/sidebar.css`、`src/client/sidebar-model.ts`、`BOTS_POLL_MS`/30s 轮询（R2 已删，本轮 grep 0 命中）。
- `src/host/config.ts`：`SidebarShellMode = 'two-column' | 'official'`，`sidebarShellDefault` 仅 `DSH_BOTS_SIDEBAR_SHELL=official` 返回 `official`（默认 `two-column`），schema `Schema.union(['two-column','official'])`。

### 3. 观察与清理逐项

| 项 | 有/无 | 处理与原因 |
|---|---|---|
| `usage.ts`（`dsh-bots-usage` 宿主投影 + `DshBotsUsageCollector`） | 有（保持） | `turn/end`/`tool/result`/`assistant/message` 折叠 turns/toolCalls/tokens/lastAssistantText（≤4096），`previewOf` ≤200 字符供 Bot 行预览；R3 起不再写 `activity_usage`，真值在 DSH 会话投影，不新增账本（R6 复核无重复账本）。`bot_events` 不记 usage。 |
| `registry.computeCounts` | 有（保持） | 仅由 `worker_runs` 派生 `runningWorkers`（starting/running/waiting）；`needsYou`/`waiting`/`inProgress`/`total` 固定 0，因活动真相在 Matter（R3 决定），不新增伪造计数。 |
| `automations.runCleanup` | 有（R6 补齐 `bot_events`） | 清理：过期 `idempotency_keys`；`mail_outbox` 的 `sent`（`outboxSentDays` 7）与 `dead`（`outboxDeadDays` 30）；终态 `worker_runs`（`workerRunsDays` 90）；**新增** `bot_events`（`eventsDays` 90，按 `at`）；返回 `{idempotencyKeysDeleted, outboxDeleted, workerRunsDeleted, botEventsDeleted}`；规则行、活跃 Worker、冻结表（`group_*`/`counters`/`worktrees`）与 schedule 历史不清理。每日一次（`lastCleanupAt`）与 scheduler `cleanup` handler 共用入口。 |
| `bot_events` 保留期 | 有（R6 新增清理） | 原 `eventsDays: 90` 只有 schema 无消费者；R6 让 `runCleanup` 按 `at < now - eventsDays*day` 删除旧审计行；R6 前审计行无限增长。单测验证旧行删、新行留。 |
| 通知（needs-you 角标） | 有（保持） | `sidebar.panellist.trailing` 同 id 注册 `NotificationsTrailing`（派生 `needsYou` 总数，0/未加载不渲染，>99 显示 `99+`）；rail 项右上角与面板行 tail 同源；`BotsStore` 的 `notice` 序列与 toast 保持。 |
| 清理触发 | 有（保持） | `runCleanup` 经 `BotAutomations.start()` 的定时器（1h 检查、距上次 ≥24h）与 scheduler `cleanup` handler；隔离/单测 `test/automations.test.ts` 验证 `runCleanup` + scheduler handler。 |

> 隔离清理验证：`test/automations.test.ts`「Retention cleanup...」新增 `bot_events` 旧/新行与冻结 `group_messages` 行断言（`botEventsDeleted=1`、旧行删、新行留、冻结行留），并在 `start()` 后的 scheduler `cleanup` job 二次执行。

### 4. P1/P2 候选决策表

| 候选 | 决策 | 理由 | 成本/降级 |
|---|---|---|---|
| Look around（定期只读巡检） | **不做**（P1 待立项） | 需要只读巡检产品流程（建议/审批/预算）与调度策略；v1 已可通过 `ctx.schedule` 定时触发 Bot Home 回合手动达成。 | 零新增 UI/工具；能力对照清单保留「未实现」；README 记降级。 |
| Memory tidy-up（无工具记忆整理/可审阅 Undo） | **不做**（P1 待立项） | 需要可审阅/可回滚的后台整理流程与模型回合；v1 只做只读 `MEMORY.md` 索引注入（R2）。 | 零新增 UI/工具；`MEMORY.md` 保持只读。 |
| connectors（Slack/GitHub/Linear 等） | **不做**（P2 待立项） | 需外部身份/会话映射与鉴权网关；v1 以 Matter Agent Channel + `ctx.webhookRuntime` 薄入口为主。 | 零连接器；外部 whoCanAsk 仍仅 Matter 频道身份。 |
| shares L3（多用户共享） | **不做**（P2 待立项） | 多用户权限/隔离域超出 v1 owner-only；`bot_shares` 表声明保留（#186 删）。 | 零新增 API/UI。 |
| paired computers（配对设备/多主机） | **不做**（P2 待立项；远程 SSH 已有 P1） | 需跨主机配对与身份；v1 只有 `hostId` 字段与 exec-host（P1 显式启用）。 | 远程 Worker 走 `WorktreeManager`+exec-host（P1，不验收）；本机 `ctx.worktrees` 已落地。 |
| 完整房间回合 | **不做**（P1 待立项；R5 已收薄） | 群聊/房间权威在 Matter Agent Channel 与 `@matter/ui-agent-channel`；Bots 只留映射与 `ChannelLinkTab`。 | 零房间 UI；全房间回合由 Agent Channel 面板承担。 |
| Automation 高级面板 | **不做**（P1 待立项） | v1 Automation 只做规则/关联与 `ctx.schedule` 透读；高级操作面板 P1。 | 零面板；`dshBots` 已有规则 CRUD/run/list。 |
| worktree 高级能力 | **不做**（P1 待立项；本机原生已用） | 远程/托管/高级清理走 exec-host（P1）；v1 本机 `ctx.worktrees` + `WorktreeManager` 缺口 adapter。 | `worktrees` 表冻结（#186 删声明）。 |

本轮未做任何 P1/P2 代码（符合「最多做 1 项低成本」的约束但选择 0 项，全部在 README/报告写明降级）。

### 5. 文档

- `README.md`：新增 §「R6 两列侧栏与 Bots 客户端（#185）」、§「两列侧栏与官方壳的差异 / 升级风险 / 回退」、§「P1/P2 候选决策表（R6 逐项）」。旧 S0–S8 叙事段保留（#186 收尾重写为薄插件说明）。
- `docs/subsystems/bots.md`：更新「Client 两列侧栏与公开槽位（R6）」、「清理与保留期（R6）」、已知限制（P1/P2 与 #186 留项）。
- `.agents/notes/implemented/architecture/2026-12-28-matter-bots-r6-two-column-sidebar.md`（新，Status: implemented）。
- `plugins/dsh-bots/docs/upstream-propose-two-column-sidebar.md`（新，上游 propose）。
- 旧 spec/README superseded 与删除清单归 #186：本轮未动（未留断链：旧 spec 注记与 README 状态行仍在）。

## 门禁记录

- `cd plugins/dsh-bots && npm run check`：build 成功（Typert 5 产物；host + client 201 KiB + fork 37 KiB）/ typecheck 0 错 / **223 tests pass, 0 fail**。
- 根 `pnpm run check:docs`：`verify-doc-refs` 34 条（全部基线既有的 `2026-12-26-matter-bots-native-redesign.md` 断链，与基线一致，无新增）；其余 10 个 doc-quick 门禁 ok。
- 根 UI 门禁（`PACKAGES_ROOT=plugins`）：`verify-client-ui-i18n` 26 条（全部基线既有，dsh-bots 0 新增）；`verify-css-selectors` 4 条（全部基线既有 dsh-calendar，dsh-bots 0 新增；新 CSS Modules 直接调用 `checkSelectors` 返回空）；`verify-theme-attributes` ok。
- `git status --short packages` 空（`packages/**` 零改动；临时构建的 gitignored `lib/` 保留本地）。
- `git diff --check` 无输出。
- 隔离验收：`cd plugins/dsh-bots && node audit-evidence-2026-12-28-r6/scripts/run-r6.mjs` → `ok: true`（17/17 checks），产出 `outputs.txt`、`report.json`、`probe-out.json`、`ui-check-two-column.json`、`ui-check-official.json`、`dump-config-two-column.txt`、`dump-config-official.txt`、`overlay.yml`、`server-*.log`、`matter.log` 与 6 张截图。
  - 复现前置：rc.1 CLI `/tmp/dsh-bots-rc1-cli/node_modules/.bin/dsh`；workspace 包 `lib/` 临时构建产物（`packages/{storage/storage-sqlite, api/{issue,project,identity,team,comment,document,references,realtime}-controller, client/{client-data,ui-matter,ui-agent-channel,ui-workspace-hub,ui-gateway}}`，gitignored）。

## 隔离证据摘要（rc.1 + 隔离 profile + loopback matter-server）

- 两列：`data-two-column-root` 存在；`forkPresent=true`（`style[data-plugin="@matter/ui-sidebar-two-column"]` 存在）；`officialOneColumnPresent=false`；`legacySelfShellRoot=false`；`slotErrors=0`；`consoleErrors=[]`；rail 56 / 右列 224 / 总宽 280；拖拽 360→304、420→364、264→208；折叠只留 rail；390 抽屉 rail 56 + 右列 224 无横向溢出。
- rail 入口：`__conversation__`、`dsh-bots`、`matter-issues`、`matter-projects`、`agent-channels`；More 菜单：插件、主页、自动化任务、文档、成员、团队、模型网关、浏览更多插件、创建你的插件；10/10 入口可打开。
- Bots rail 列表：Bot 行 + 摘要 + 频道映射「1 个频道映射」+ 打开 Agent Channel 面板；Bots 面板 tabs `bots,channelLinks`。
- ISS/workers：ISS 看板（亮色 `rgb(255,255,255)`、`page=issues`、`groups=[todo]`、`cards=[ISS-1,ISS-2]`）；390 ISS 详情 blocks `properties,body,sessions,activity,references,dsh-bots/workers`，`activityEvents` 含 `bots/step`×4 + `bots/report`，`workersBlock=ready`。
- reduced motion：`matchMedia(true)`，root/rail `transitionDuration=0s`，rail 56 + 右列 224。
- official 回退：官方一列 `ui-sidebar` 在行（`officialOneColumn=true`、fork 不在行、`twoColumnRoot=false`），`slotErrors=0`、`consoleErrors=[]`、`ok=true`。
- 过程发现并修正：fork 初版直接 `ctx.productAnalytics` 访问触发 cordis「without inject」崩溃（改为 `ctx.get('productAnalytics')` 与官方一致，bundle 中无 `process` 引用）；collapse 内宽 55px（0.5px 列边框，断言容差 55–56.5）。

## 遗留 / 未做

- 旧 spec/README superseded 与删除清单（#186）；`worktrees`/`group_*`/`counters` 表声明删除（#186）；README 旧 S0–S8 叙事重写（#186）。
- fork 随 DSH 升级维护（`fork/ui-sidebar/src/client/` 对 diff）；上游 propose 落地后删 fork 与两行 patch。
- P1/P2 候选（全部未做，见上表）。
- 真实桌面端（macOS hiddenInset/Windows caption）只做了静态代码对齐，未在桌面壳运行；隔离为 Web 模式。
- 对话框模式 `data-bot-detail-close` 关闭按钮由官方 `Modal` 自带关闭按钮替代（测试改为断言 `aria-label`/Modal 行为）；`BotsPanel` 的 inline 详情保留 `data-bot-detail-mode="inline"`。
- `.agents/notes/proposed/architecture/2026-12-26-matter-bots-task-model-and-two-column-nav.md` 仍为 proposed（R3/R6 已落地；迁 `implemented/` 属 #186 收尾，可在 #186 一并迁移或按旧 spec §7.3 迁移）。

## 改动范围

- **新增**：`plugins/dsh-bots/fork/ui-sidebar/**`（`package.json`、`src/**`、`scripts/build.mjs`；`lib/` 为构建产物 gitignored）；`src/client/workspace/BotsRailList.tsx`、`BotsWorkspace.module.css`、`css-modules.d.ts`；`src/client/client-types.ts`；`src/client/workspace/css-modules.d.ts`；`test/{client-two-column.test.tsx,client-rail-list.test.tsx,fork-ui-sidebar.test.ts,client-hooks.mjs,primitives-client.ts}`；`README.md` §R6；`docs/subsystems/bots.md` 更新；`plugins/dsh-bots/docs/upstream-propose-two-column-sidebar.md`；`.agents/notes/implemented/architecture/2026-12-28-matter-bots-r6-two-column-sidebar.md`；`audit-evidence-2026-12-28-r6/**`；本报告。
- **修改**：`cordis.patch.yml`、`package.json`、`package-lock.json`、`scripts/build.mjs`、`src/host/config.ts`、`src/host/automations.ts`、`src/client/{index.tsx,locales.ts}`、`src/client/workspace/{BotDetail,BotsDetailBlocks,BotsList,BotsPanel,ChannelLinkTab,CreateBotDialog,NotificationsTrailing}.tsx`、`test/{automations,client-bot-detail,client-build,client-entry,client-model,client-r2-panel,config,package,presets}.test.ts(x)`、`tsconfig.test.json`。
- **删除**：`src/client/shell/*`、`src/client/primitives/*`、`src/client/sidebar.css`、`src/client/sidebar-model.ts`；`test/{client-harness.tsx,client-shell.test.tsx,client-s7c.test.tsx,client-sidebar-model.test.ts,client-bots.test.tsx,client-s7b-wiring.test.tsx}`。
- **未改**：`packages/**`（源码）；本地 `main`；其他 worktree。
