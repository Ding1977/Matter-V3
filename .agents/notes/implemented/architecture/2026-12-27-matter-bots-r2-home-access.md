# Agent Note: Matter Bots R2 — Bot Home 上下文改接原生说明/技能，旧 Home 只读与 v1→v2 迁移

Status: implemented

## Problem

R1 之后 `@matter/dsh-bots` 的 Bot 上下文仍是旧路线：`home-session.ts` 把 `SOUL.md` 与 `MEMORY.md` 全文拼成 `<bot-soul>/<bot-memory>` 系统提示段；`skills/` 只被 `home-dir.ts` 按文件名列成 DTO，模型不可见也不可加载；旧 `matter` preset 会话在首轮后锁定，升级到 `matter-bot` 时不能原地改挂；`whoCanAsk` 只是展示字段，外部 Matter 频道不校验；`dsh_bots` 域仍是 v1（无 `bot_links`/`event_cursors`/`legacyHomeSessionId`）；客户端默认仍是自绘壳与 30 秒轮询。

## Decision

- **上下文接入改原生**：Bot 家目录 `AGENTS.md` 作为原生指令文件（`dsh-agent-instructions` 按 `projectRootMarkers: ['.git']` 从 `cwd = homeDir` 发现）；`SOUL.md`/`MEMORY.md` 全文不再进系统提示前缀或段落——`systemPrompt.context`（`required: false`，order 150）与一次 `agent.inject()` 只传有界 `<bot-context>`（SOUL 首段 ≤300 字符 + MEMORY 标题/要点索引 ≤1200 字符/24 条，总 ≤2048 字节）。`skills/` 经每 Bot agent 作用域的 `ctx.skills.registerProvider`（provider `dsh-bots-home`）按原生格式发现（`<name>/SKILL.md` 或 `<name>.md` + YAML frontmatter 的 kebab-case `name` 与非空 `description`），DTO 与模型 skill catalog 同源；不新增预设行、不复制 DSH 发现逻辑。
- **旧 Home 只读 + 新 Home**：`dsh_bots` v2 新增 `legacyHomeSessionId`。读取旧 `matter` preset 记录时 DTO 展示 `agentPreset: 'matter-bot'` 并给出 `legacyHomeSessionId`；`ensureHomeSession` 不修改旧会话（preset 锁定），只新建 `matter-bot` Home 写入 `homeSessionId`，旧 id 仅作只读入口；归档/恢复/暂停/模型/权限/preset 语义不变。
- **访问策略**：新增 `src/host/access.ts`；群聊入站对外部（非 owner、非房间 Bot 成员）发送者执行 `whoCanAsk` 校验（`member` 按 sender id，`channel-member` 按 member id 或频道 id），拒绝只记日志/指标不唤醒；同房间 Bot 之间不进入 `whoCanAsk`。`matterMemberId` 显式绑定优先于旧 `matters.memberId`，供 Agent Channel participant 使用。
- **存储 v2 与迁移**：`dsh_bots` `version: 2` + `compatibleVersions: [1]`；新增 `bot_links` 与可选 `event_cursors`，`bots` 加 `legacyHomeSessionId`/`matterMemberId`、删 `importedFrom` 写路径（创建时拒绝），`mail_outbox` 加可选 `issueId`/`workerRunId`/`channelId`；`scripts/migrate-v1.mjs` 默认只读 dry-run，`--apply --yes` 先备份、只写 v2 表、已有 v2 不覆盖、不删旧表目录、不重放未消费项、不原地改旧 Home。
- **客户端壳与数据**：官方 `ui-sidebar` 成为 R2 默认（`DSH_BOTS_SIDEBAR_SHELL=dsh-bots` 才启用自绘壳回退，直到 R6 删除）；新增 `BotsPanel`/`BotsList`/`NotificationsTrailing`/`ui-store.ts`，`CreateBotDialog` 迁入 `workspace/`，`sidebar.panellist` order 12 + `sidebar.panellist.trailing` 派生 needs-you；`bots-store` 删 `BOTS_POLL_MS`/`startRefreshLoop` 30 秒轮询，改 `subscribeChanges` 流 + focus/visibilitychange/online 重取；自绘壳移除账户菜单、设置触发与统一搜索（§8.6 R2），保留分组与回退能力。

## Alternatives considered

- **把 `SOUL.md`/`MEMORY.md` 整文继续作为动态 `systemPrompt.context`**：被否决。老板与任务书要求「MEMORY 不再全文动态进系统提示」；全文会无界膨胀首轮 token 并在每轮前缀缓存中失配。只给有界摘要 + 只读预览（`soulPreview`/`memoryTopicCount`）。
- **在 `cordis.patch.yml` 的 `matter-bot` preset 内加 `customSkillDirs` 指向固定目录**：被否决。每个 Bot 家目录不同，preset 行是共享作用域；用每 agent 作用域的 `skills.registerProvider` 才能按 Bot 隔离且不复制发现逻辑。
- **旧 Home 会话原地改 `agentPreset` 为 `matter-bot`**：不可行。DSH `AgentPresetRegistry` 在首轮后对会话 preset 锁定（`agent-preset/locked`）；改记录会让工具面与日志不一致。因此保留只读 `legacyHomeSessionId` 并新建 Home。
- **R2 就删自绘壳并做两列**：被否决。两列与删壳归 R6；R2 只切默认到官方壳并保留 `dsh-bots` 回退，以免提前耦合 R6 的 rail/fork。
- **迁移默认 `--apply` 或原地重写源目录**：被否决。默认 dry-run、显式 `--apply --yes` + 备份、源树不改（分离 target），避免不可逆损坏与旧表信息丢失。

## Consequences

- 模型在 Bot Home 看到原生 `AGENTS.md` 指令与可加载的 `skills/`；`MEMORY.md` 只以有界索引出现在 `<bot-context>`，全文仅作为只读预览；首轮 token 不再随记忆增长。
- 旧 v1 记录在 v2 域下可读；迁移可重跑且不破坏旧存储；未消费 outbox/worker/intent 只被报告与冻结导出，人工决定是否重新派发。
- 默认侧栏切回官方壳，Bots 面板/入口/needs-you 角标在官方壳下可见；已有自绘壳只在显式 `DSH_BOTS_SIDEBAR_SHELL=dsh-bots` 时出现，并在 R6 删除。
- 外部 Matter 频道的未授权提及仍写入房间消息记录但不唤醒 Bot（可观测 `group_ask_denied`）；既有未配置 `whoCanAsk` 的 Bot 需要显式授权外部成员后才会响应。
- 新增 `scripts/migrate-v1.mjs` 与 `docs/subsystems/bots.md`、持久化变更记录；`R2` 的 `dispatch_worker` 收敛、Activity 删除与群聊/自动化收薄仍按 R3/R4/R5 推进。
