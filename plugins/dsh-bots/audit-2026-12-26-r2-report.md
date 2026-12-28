# Matter Bots 重构 R2（#181）Bot & Home / Access / Context 报告（2026-12-27）

> 范围：Ding1977/Matter-V3#181（Orca item 125），基于本地 `main` `c2cdc251`（R1 已合入）。只在隔离 `HOME`/`DSH_HOME`/Web profile/临时工作目录与 loopback fixture 模型适配器内验证；未触碰真实 `~/.dsh/profiles` 或 `~/.dsh/storages`、未重启服务、未调用真实模型、未读取或打印凭据。证据目录见 [audit-evidence-2026-12-26-r2](audit-evidence-2026-12-26-r2/outputs.txt)、[report.json](audit-evidence-2026-12-26-r2/report.json)、[ui-check.json](audit-evidence-2026-12-26-r2/ui-check.json) 与 [migration-check.json](audit-evidence-2026-12-26-r2/migration-check.json)。

## 结论摘要

| 判据（v1 规格 §6 R2 行 / 设计任务书 #181） | 结论 | 证据 |
|---|---|---|
| Home 指令改原生 `agent-instructions`（`projectRootMarkers`）与 `AGENTS.md` | PASS（`AGENTS.md` 在 Bot 家目录经原生指令读取，首轮请求命中 `Instructions from: …/AGENTS.md` marker `R2-LEGACY-INSTRUCTION-MARKER`） | `outputs.txt` `prompt.anyHasInstructionFrame=true`、`nativeInstructionsInjected` |
| 技能经原生 `skill-filesystem`/`tool-skill` + 每 Bot `ctx.skills` provider 发现，DTO 与模型能力一致 | PASS（`dsh-bots-home` provider 列出 `legacy-skill` 并可加载正文；DTO `skills` 替前台 `probe-skill` 含 `name/description/source`） | `outputs.txt` `skills`、`ensureHome.skills`、`skillDiscovery` |
| `MEMORY.md` 只读索引经 `systemPrompt.context`/`agent.inject`，有界、不全文进前缀 | PASS（`systemHasBoundedContext=false`、`anyHasBoundedContext=true`、`anyHasMemoryIndex=true`；system 与全程均无 SOUL/MEMORY 正文 marker） | `outputs.txt` `prompt`、`boundedContextNotInPrefix` |
| 保留 `BotRegistry`/Home；旧 Home 只读 + 新建 `matter-bot` Home（`legacyHomeSessionId`） | PASS（v1 `matter` 记录读出为 `matter-bot` + `legacyHomeSessionId='legacy-session-001'`，`ensureHomeSession` 新建 Home、旧 id 保留且不原地改） | `outputs.txt` `legacy`/`legacyRepair`、`legacyHomeReadOnly`/`legacyNewHomeCreated` |
| whoCanAsk 拒绝未授权外部求助 | PASS（未列白名单的 Matter 频道发送者只落群消息、不入 outbox、不唤醒；白名单 member 产生 1 条 `group-mention` outbox） | `outputs.txt` `whoCanAskDeny`/`whoCanAskAllow`、`whoCanAskDeniesUnauthorized` |
| Home 权限/模型/preset、暂停/恢复、归档/恢复、设置冲突 | PASS（`expectedRev` 过期返回 `bots/conflict`；模型/权限/暂停/`matterMemberId` 更新成功；归档隐藏、恢复可见） | `outputs.txt` `settingsConflict`/`settingsUpdate`/`resumedPaused`/`archiveRestore` |
| Bot↔Agent Channel member 绑定（按 V0；`matterMemberId`/`matters.memberId`） | PASS（旧记录 `matters.memberId='USR-7'` 提升展示为 `matterMemberId`；显式更新 `USR-42` 生效并回读） | `outputs.txt` `legacy.matterMemberId`、`settingsUpdate.matterMemberId` |
| `dsh_bots` v1→v2：`bot_links`/`event_cursors`、`bots` 改造、`bot_events` 保留、`mail_outbox`/`delivery_slots` 改造、旧表冻结、旧 outbox 不重放、旧目录不删、`importedFrom` 写路径删除 | PASS（`version:2 compatibleVersions:[1]`；迁移 dry-run/apply/重跑幂等；旧表目录留在源树；冻结导出生成；源树 dry-run 不变） | `migration-check.json`、`migration-dry-run/`、`migration-apply-migration-report.json`、`test/migrate-v1.test.ts`、`test/domain.test.ts` |
| `cd plugins/dsh-bots && npm run check` 全绿 | PASS（build + typecheck + 302 tests / 0 fail；保留 R1 282 + 新增 20） | 见 §门禁 |
| UI 最小骨架：`BotsPanel`/`BotsList`/`BotDetail`（内联）/`CreateBotDialog`（迁入 `workspace/`）/`NotificationsTrailing`/`ui-store.ts`；`bots-store` 去 30s 轮询；官方 `ui-sidebar` 默认生效（R6 前保留 `DSH_BOTS_SIDEBAR_SHELL=dsh-bots` 自绘回退）；壳内账户/设置/搜索删除 | PASS（官方壳默认下自绘 `dsh-bots-root` 不存在；Bots 入口 order 12 + trailing 派生；列表/新建/详情冲突/打开 Home/亮暗/390/英文通过） | `ui-check.json`、7 张截图、`test/client-r2-panel.test.tsx`、`test/client-entry.test.ts` |
| 隔离 profile 真机：Bots 列表、新建 Bot 对话框、Bot 设置冲突、打开 Home 原生会话、亮暗/390/英文 | PASS（`slotErrors=0`、`slotCrashText=false`、console/pageerror 0、无 dsh-bots 告警、390 无横向溢出、暗亮 body token 计算值、EN 界面无 CJK） | `ui-check.json`、截图 `01`–`07` |
| 根文档门禁（`verify-md-wrap`/`verify-md-links`/`verify-doc-budgets`/`verify-doc-reachability` 等） | PASS；`verify-doc-refs` 仅剩基线既有 34 条 `.agents/specs/2026-12-26-matter-bots-native-redesign.md` 的 DSH 外部路径引用（与 R1 相同，未新增） | 见 §门禁 |
| R1 工具面不回退（普通 `matter-bot` 无 Bot 工具） | PASS（普通会话 Bot 工具 0） | `outputs.txt` `r1Preserved` |

## 判据逐项

### 1. Host 上下文与原生接入

- `home-dir.ts`：`prepareBotHome` 新建 `AGENTS.md`（0600，不覆盖已有）；`parseSkillFrontmatter`/`discoverHomeSkillFiles`/`listHomeSkills` 按 DSH `skill-filesystem` 原生语法（`<name>/SKILL.md` 或 `<name>.md`，YAML frontmatter kebab-case `name` + 非空 `description`）发现技能并跳过坏文件；`renderMemoryIndex`（标题或 bullet 索引，≤24 条/≤1200 字符）与 `renderBotContextText`（SOUL 首段 ≤300 字符 + MEMORY 索引 + 总字节 ≤2048）取代全文注入；旧 `SOUL.md`/`MEMORY.md` 仍生成并兼容。
- `home-session.ts`：`installBotPromptSection` 改为 `systemPrompt.context({ name:'dsh-bots:bot:<id>:context', order:150, required:false, text:()=>bounded })`；`injectBotContextMessage` 把同一有界上下文作为非唤醒 `agent.inject()` 消息推送；`installBotSkillProvider` 在每 Bot agent 作用域向 `ctx.skills.registerProvider` 注册 `dsh-bots-home`（rank 250，`list()` 返回原生候选，`get()` 重读正文）；`remoteProjection`/`renderBotContextText` 对 SSH 家目录同样收薄。
- `registry.ts`：`configureAgent` 为本地 Home 同时安装 context provider + skill provider + 一次有界 `agent.inject()`；`disposeHostResources`/`agent/disposed` 双释放；DTO 增加 `folder`、`legacyHomeSessionId`、`matterMemberId`、`homeSessionAvailable`；`createBot` 拒绝 `importedFrom`/`legacyHomeSessionId` 请求字段；`agentPreset` 输入/输出把退役 `matter` 归一为 `matter-bot`；旧 `matter` Home 在读取/修复时不改写旧 id，写入 `legacyHomeSessionId` 并新建 `matter-bot` Home。
- 隔离实测（fixture LLM adapter，无真实模型）：`systemHasBoundedContext=false`、`anyHasBoundedContext=true`、`anyHasMemoryIndex=true`（含 `## Legacy Topic`）；`systemLeaksSoulSecret`/`systemLeaksMemorySecret`/`anyLeaks*` 全 false；`anyHasInstructionFrame=true`（原生 `AGENTS.md` 指令在首轮上下文）。`ensureHome` 的 `soulPreview` 截断 ≤500 字符。

### 2. 访问策略与外部入口

- 新增 `src/host/access.ts`：`evaluateAsk(policy, asker, roomMemberIds?)` 返回 allow/deny 与稳定 reason；`botMatterMemberId` 优先 `matterMemberId`、回退 `matters.memberId`。
- `groups.ts`：`handleMatterChannelFrame`/`ingestInboundMessage` 传入外部 Matter asker（sender id + channelId），`triggerTargets` 经 `authorizeExternalTargets` 过滤：拒绝时只写群消息 + 在-bound link，不入 outbox、不唤醒，记 `group_ask_denied` 指标与 `ask-denied` 日志；Bot 成员/owner 不进入 whoCanAsk。`requestBot`/`sendMessage` 的 Bot/Bot 路径保持房间成员校验。`matterMemberId` 也用于入站 sender 的 Bot 身份识别。
- 隔离实测：未授权 `USR-stranger` 提及房间消息写 1 条、outbox 0 条；白名单 `USR-1` 产生 1 条 `group-mention` outbox。单测 `test/access.test.ts` + `test/groups.test.ts::whoCanAsk refuses unauthorized external Matter askers without waking the Bot, while listed members wake`。

### 3. 存储 v1→v2 与迁移脚本

- `domain.ts`：`version: 2`、`compatibleVersions: [1]`、`global.lastMigrationAt?`、`bots.legacyHomeSessionId?`/`matterMemberId?`（去 `importedFrom` 声明）、`mail_outbox.issueId?/workerRunId?/channelId?`、新增 `bot_links` 与 `event_cursors`；其余 18 表声明维持（旧表目录磁盘保留）。
- `scripts/migrate-v1.mjs`：Node ESM 无外部依赖；默认 dry-run（只读；`--report` 写 `migration-report.json`/`.md` 与脱敏冻结导出）；`--apply --yes` 先备份源、只写 v2 表、已有 v2 文件跳过（重复 apply 0 written / 8 skipped 且 `updatedAt` 稳定）、不删旧目录、不重放未消费项、不原地改旧 Home；`--target` 分离时源树保持 v1；`--apply` 不带 `--yes`/`--target` 报用法错误。
- 隔离证据：`migration-dry-run/migration-report.md`（表计数、bots、需新 Home、未消费 outbox/jobs/intents、`botLinks=2`、有/无频道房间、automations 触发器、旧 webhook 订阅 1、旧 schedule 目标 1、worktrees 1）；`migration-apply-migration-report.json`（applyStats）；`migration-check.json`（`dryRunOnly`/`applyMigrated`/`rerunIdempotent` 全 true）。
- 持久化记录：`docs/persistence-changes/2026-12-27-dsh-bots-v1-to-v2.md`（日期/根/前后类型/兼容与迁移结论/验证方式）；类型与语义登记在 `docs/subsystems/bots.md`（已在子系统索引登记）。

### 4. Remote/DTO 与错误码

- `remote.ts` 保留 owner-only 方法与 `expectedRev`/`requestId` 语义；`RemoteErrorDetailsMap` 增 `bots/removed`；`shared/constants.ts` 增 `BOTS_COMPATIBLE_STORAGE_VERSIONS=[1]` 与 `bots/removed` 常量；`shared/remote-types.ts` 增加 `legacyHomeSessionId?`、`matterMemberId?`、`homeSessionAvailable?`、`BotSkillDto.description?`、`folder?`、`UpdateBotPatchDto.matterMemberId?: string|null`、`BotsChangedEvent` 扩 `'link'`/`workerRunId?`/`issueId?`/`linkId?`。
- 单测：`test/registry.test.ts`（旧 Home 只读/新建 Home、`matterMemberId` 绑定/清除/校验、`importedFrom` 创建拒绝）、`test/remote.test.ts`/`test/remote-changes.test.ts`（`link` scope 事件）、`test/config.test.ts`（默认侧栏 `official`）、`test/domain.test.ts`（v2 表集与 v1 兼容读取）。

### 5. Client（R2 UI 最小骨架）

- 默认壳：`cordis.patch.yml` 仅在 `DSH_BOTS_SIDEBAR_SHELL === 'dsh-bots'` 禁用官方 `ui-sidebar`；`config.ts` `sidebarShellDefault` 默认 `'official'`；`index.tsx` `sidebarShellOf` 仅显式 `'dsh-bots'` 选自绘回退。隔离 `--dump-config`：`uiSidebarDisabledExpr="!!js process.env.DSH_BOTS_SIDEBAR_SHELL === 'dsh-bots'"`，官方 `ui-sidebar` 默认启用。
- 注册：`sidebar.panellist` `dsh-bots`（order 12，label `Bots`，icon 消息图标）、`sidebar.panellist.trailing` 同 id（`NotificationsTrailing`，经 `hooks.bots` 派生，0/未加载/不可用不渲染，>99 显示 `99+`，装饰 `aria-hidden` + 隐藏文本）、`main[key=dsh-bots]` → `BotsPanel`；`dsh-bots-groups` 入口保留（R5 删除）。
- 新/改组件：`src/client/ui-store.ts`（`BotsUiState{selectedBotId?,query,createOpen}` 原始状态 + `deriveVisibleBots`/`deriveSelectedBot`/`deriveNeedsYouTotal`）；`workspace/BotsList.tsx`（搜索/行内 needs-you/暂停徽标/打开 Home/设置/键盘导航/加载/错误重试/陈旧/空/不可用）；`workspace/BotsPanel.tsx`（列表 + 内联详情 + 新建对话框 + toast，无看板/Activity）；`workspace/BotDetail.tsx`（`mode:'dialog'|'inline'`，新增 Home 会话区：打开 Home/旧 Home 只读入口/新建或修复 Home/归档/恢复/`folder`/`legacyHomeSessionId`/`matterMemberId`，错误码映射，保留 expectedRev/requestId/冲突重读）；`workspace/CreateBotDialog.tsx`（自 `shell/` 迁入）；`workspace/NotificationsTrailing.tsx`。
- `bots-store.ts`：删除 `BOTS_POLL_MS` 与 `setInterval` 轮询；`startRefreshLoop` 仅保留 focus/online/visibilitychange 去抖；新增 `archiveBot`/`restoreBot`；`subscribeChanges` 流驱动保留。`client-store.test.ts` 断言无 `setInterval`。
- 自绘壳（回退）：移除统一搜索、账户菜单与设置触发、BotsGroup 搜索按钮；保留 rail/分组/回退基础能力直到 R6。
- 隔离真机（官方壳默认，1440×900 暗/亮、390×844、zh-CN/en-US）：`01-bots-list-wide-dark-zh.png`（Bots 列表 + needs-you 行内提示，无自绘壳）、`02-create-bot-dialog.png`（新建 Bot 对话框；`data-modal-autofocus`）、`03-bot-settings-conflict.png`（双标签页真实保存得到 `版本冲突：Bot 已在别处更新…`，`[data-bot-save-error="bots/conflict"]`）、`04-open-home-native-chat.png`（打开 Home 原生会话）、`05-light.png`、`06-narrow-390.png`（390 无横向溢出 + Bots 面板）、`07-en.png`。`[data-slot-error]=0`、无 `slot entry crashed`、console/pageerror 0、server 无 dsh-bots 警告、`hasCustomShell=false`。

## 遗留与待老板确认

- **`SOUL.md`/`MEMORY.md` 命名**：按 v1 §8.7 推荐执行——`AGENTS.md` 作原生指令文件，`SOUL.md` 仅作有界摘要（首段 ≤300 字符）经 `systemPrompt.context`/`agent.inject()`，`MEMORY.md` 仅作标题/要点索引（≤1200 字符/24 条）而非全文；若老板要统一改用 `AGENTS.md` 或改名，可在 R3 前调整（影响 `home-dir.ts`/DTO `soulPreview`/`memoryTopicCount` 字段名）。
- **旧 `matter` preset 记录与旧 Home**：v1 记录读取时 DTO 归一 `matter-bot`，旧会话仅保留在 `legacyHomeSessionId`；`ensureHomeSession` 新建 Home 需要 `sessionController` 可用（缺失时 `bots/not-ready`）。旧会话归档/删除交由用户在 DSH 官方界面处理。
- **whoCanAsk 对未配置 Bot 的行为变化**：旧版没有外部入口校验；R2 起外部 Matter 提及未授权时不唤醒。既有未配置 `whoCanAsk` 的 Bot 需显式授权成员/频道才会响应外部提及。
- **未删自绘壳/primitives/群聊/Activity**：`shell/*`、`primitives/*`、`sidebar.css`、`groups/*`、`board/Activity` 与 `activity_*`/`worker_*`/`bot_group_*` 工具按 v1 规格留待 R3–R6；`BotsPanel` 只承载 Bot 列表/详情，不重建看板/Item。
- **迁移 `--create-home-sessions`**：选项已解析并记入报告，但当前脚本不自动新建 Home（按规格默认关闭；新建由首开或 `ensureHomeSession` 触发）。
- **群聊映射/自动化收薄**：`group_rooms` 仅有频道者迁移，`automations` 仅规则字段；`listChannelLinks`/R5 收薄未做。
- **证据脚本路径备注**：`audit-evidence-2026-12-26-r2/scripts/run-r2.mjs` 与 `probe-plugin.mjs`/`ui-check.cjs`/`migrate-check.mjs` 均可对隔离临时目录重跑；不触碰真实 `~/.dsh`。

## 改动范围

- **新增**：`src/host/access.ts`、`src/client/ui-store.ts`、`src/client/workspace/BotsList.tsx`、`src/client/workspace/BotsPanel.tsx`、`src/client/workspace/NotificationsTrailing.tsx`、`scripts/migrate-v1.mjs`、`scripts/migrate-v1.d.mts`、`test/access.test.ts`、`test/migrate-v1.test.ts`、`test/client-r2-panel.test.tsx`、`docs/subsystems/bots.md`、`docs/persistence-changes/2026-12-27-dsh-bots-v1-to-v2.md`、`.agents/notes/implemented/architecture/2026-12-27-matter-bots-r2-home-access.md`、`audit-evidence-2026-12-26-r2/`（outputs/report/ui-check/7 截图/迁移报告与脚本）、本报告。
- **迁移/重命名**：`src/client/shell/CreateBotDialog.tsx` → `src/client/workspace/CreateBotDialog.tsx`（import 更新）。
- **修改（Host）**：`src/shared/constants.ts`（`BOTS_STORAGE_VERSION=2`、`BOTS_COMPATIBLE_STORAGE_VERSIONS`、`bots/removed`）、`src/shared/remote-types.ts`、`src/host/domain.ts`、`src/host/home-dir.ts`、`src/host/home-session.ts`、`src/host/registry.ts`、`src/host/exec-host.ts`、`src/host/groups.ts`、`src/host/remote.ts`、`src/host/config.ts`（默认 `sidebarShell='official'`）、`cordis.patch.yml`（官方 `ui-sidebar` 默认启用；仅 `dsh-bots` env 停用）。
- **修改（Client）**：`src/client/index.tsx`（panellist order 12 `Bots` + `dsh-bots` trailing + `BotsPanel` main；默认 official 壳；`archiveBot`/`restoreBot`/`openSession` 注入）、`src/client/bots-store.ts`（去轮询、增 archive/restore）、`src/client/workspace/BotDetail.tsx`（inline 模式、Home 操作、新 DTO 字段）、`src/client/shell/SidebarRoot.tsx`（回退壳删搜索/账户/设置触发）、`src/client/shell/BotsGroup.tsx`（删内建搜索按钮）、`src/client/locales.ts`（zh/en 新键成对）、`src/client/sidebar.css`（新面板 token-only 样式）。
- **修改（测试/文档）**：`test/domain.test.ts`、`test/registry.test.ts`、`test/projection.test.ts`、`test/group-support.ts`、`test/groups.test.ts`、`test/exec-host.test.ts`、`test/config.test.ts`、`test/remote-changes.test.ts`、`test/client-store.test.ts`、`test/client-entry.test.ts`、`test/client-bot-detail.test.tsx`、`test/client-shell.test.tsx`、`test/client-s7c.test.tsx`、`test/client-bots.test.tsx`、`test/client-groups.test.tsx`、`README.md`（R2 节/存储 v2）、`docs/subsystems/README.md`（登记 Bots 页）。

## 门禁与复现

- `cd plugins/dsh-bots && npm run check`：`build`（5 Typert 产物 + host + client 499 KiB）、`typecheck`、`test` 302/302 通过。
- 根文档门禁：`verify-md-wrap` ok、`verify-md-links` ok、`verify-doc-budgets` ok、`verify-doc-reachability` ok、`verify-subsystem-pages` ok、`verify-agent-note-format` ok、`verify-agent-note-classification` ok、`verify-concrete-terms` ok；`verify-doc-refs` 仅剩既有 34 条（全部位于 `.agents/specs/2026-12-26-matter-bots-native-redesign.md` 引用的 DSH 外部文档路径，非本轮新增）。
- 插件 UI 门禁：`PACKAGES_ROOT=plugins verify-client-ui-i18n/verify-css-selectors/verify-theme-attributes` 对 `plugins/dsh-bots` 零新增违规（其余 plugin 既有违例见基线）。
- 隔离复现：
  - Host + UI 证据：`cd plugins/dsh-bots && node audit-evidence-2026-12-26-r2/scripts/run-r2.mjs`（写 `outputs.txt`、`report.json`、`ui-check.json`、`probe-out.json`、`config-dump.txt`、7 张截图）。
  - 迁移证据：`node audit-evidence-2026-12-26-r2/scripts/migrate-check.mjs`（写 `migration-check.json`、`migration-dry-run/`、`migration-apply-migration-report.*`）。
