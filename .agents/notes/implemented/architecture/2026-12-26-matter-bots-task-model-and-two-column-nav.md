# Agent Note: Matter Bots 任务模型融合与左侧两列导航

Status: implemented

> 关系：本条记录 2026-12-26 老板拍板（#178）的决策理由，现已在 R3/R6 落地并经 #186 收尾；对象是 [Matter Bots 重构设计任务书](../../../specs/2026-12-26-matter-bots-redesign-design-brief.md) §2.6/§8 与 [目标设计草案](../../../../plugins/dsh-bots/docs/bots-target-design.md) §2.2/§9。各阶段实现记录见 [R3](2026-12-27-matter-bots-r3-task-fusion.md)、[R6](2026-12-28-matter-bots-r6-two-column-sidebar.md)，删除清单完成结果与放弃项见 [#186 收尾 Agent Note](2026-12-28-matter-bots-186-closeout.md)。

## Problem

旧 Bots 实现并存三套任务与进度模型：Bots 自建 Activity/Item 域与七列看板（`planned/in_progress/waiting/needs_you/in_review/done/archived`）、Matter 的 ISS/PRJ 工单项目真相、DSH 会话内 `todo_write`/`todos` 与单会话 Timeline。同一件工作要在三处同步状态，模型被迫每回合调用工具镜像状态，看板与 Matter 真相漂移；同时 UI 有自绘侧栏壳与官方 `ui-sidebar` 两套导航、Bots 自建七列看板与 `ui-matter` 的 `BoardView` 两套看板，重复度高且与 DSH 升级强耦合。

## Decision

- **任务模型一套（老板 2026-12-26）**：Matter PRJ = 项目（对标 Orca 项目/项目分组），Matter ISS = 任务（对标 Orca Tasks/Item），ISS 下的 Timeline = 步骤 step（即 DSH 执行过程 todo：`todo_write`/`todos`，整表替换 last-wins）+ 报告（Worker 终态 `summary` ≤4KiB、ISS 交付物）+ 活动（Matter `activity`）+ 评论（Matter `comment`，`matterComments/list|create`）。任务/项目状态、看板、Timeline、活动与评论的唯一权威在 Matter（`issue-controller`/`project-controller`/`comment-controller`）；DSH 拥有执行原始事实（turn/step、`todo/write`、`sessionStats`/`tokenUsage`/`tokenMeter`）；Bots 只保留会话层（Bot 身份/Home/WorkerRun/Dispatch/outbox/路由与映射），把 Bot 角色映射为 Matter 成员/`assignee`/Channel participant。
- **DSH 执行投影进 ISS Timeline**：Bots 的 `TaskProjection` 把 `todo/write` 与 turn/step 映射为 step（`bots/step`），把 Worker 终态 summary 映射为报告（`bots/report`）与交付物，幂等键 `sourceId = {sessionId}:{writeSeq}:{index}` / `{workerRunId}:{terminalSeq}`（A1 写 `activity` 行，`uid = bots:step:{sourceId}` / `bots:report:{sourceId}`）；活动与评论复用 Matter 现有实现与 ui-matter 详情块；Timeline 嵌入 ISS 详情（`issueDetailSessionBlocks` 的 `timeline` 块与 `registerDetailBlock`/`matterDetailBlocks` 的只读块），不做独立顶层页。
- **看板复用 Matter**：不再自建七列看板；v1 复用 `@matter/ui-matter` 的 ISS 看板（`WorkspaceView`/`BoardView`/`groupIssuesBy`）与 PRJ 看板，Bots 只注册侧栏入口与容器，不 runtime import `ui-matter` 内部文件（看板细化如 step 进度条、Bot 徽标、needs-you 列 P1，ui-matter 加可选增强端口后接入）。拖拽改状态 P2，v1 只读列 + 详情改。
- **UI 左侧官方导航两列再设计（老板 2026-12-26「参考 orca，两列设计」「用 dsh 规范设计。官方的要收」）**：把官方 `ui-sidebar` 再设计为 rail 56px 图标列 + 右列 224px 列表列（总宽 280px 沿用 `SIDEBAR_DEFAULT`），官方既有入口（`sidebar.brand.*`、`sidebar.session.action`、`sidebar.panellist` 官方与 Matter 项、`sidebar.panellist.actions` More、`sidebar.workspaces` 工作区浏览器、`sidebar.settings`/`footer.action`/`toggle.badge`）全部收编进两列，不再并存两套导航；实现为向 DSH `ui-sidebar` 上游 propose 两列模式 + 本地 bundle fork（`fork/ui-sidebar/`，包 `@matter/ui-sidebar-two-column`），`DSH_BOTS_SIDEBAR_SHELL=official` 回退官方一列。
- **#178 五问按推荐拍板**：Worker 独立顶层 DSH 会话不进名册；Agent Channel 默认权威、本地仅显式降级；群聊复用 Agent Channel 频道/原生面板/读模型；本机用原生 `ctx.worktrees`、远程列 P1；connectors 等只列 P1/P2。A 组八问全按推荐，其中 B4（自绘壳不保留）升级为「官方导航两列再设计」。

## Alternatives considered

- **保留 Bots 自建 Item/Activity 作为跨会话任务模型**：被否决——与 Matter ISS/PRJ 双份真相，模型要镜像状态，正是「生搬硬套」的来源；老板明确要用 Matter ISS/PRJ 对标 Orca 任务。
- **把 DSH 单会话 `todo`/`dsh-timeline` 当任务实体**：被否决——单会话且 last-wins，无跨会话分配/项目上下文/交付物；它只是 ISS Timeline 的 step 数据来源。
- **自绘壳作为可选主题（保留 B 方案）**：被否决——与 DSH 升级强耦合（S7a 已记录多处差异），且老板要求对官方导航再设计并收编官方入口，而不是并存两套。
- **在 Bots 内再实现一套看板/详情**：被否决——ui-matter 已有 `BoardView`/`IssueDetailView`/`registerDetailBlock`，重复实现会继续漂移。
- **B7=B（保留最小自绘控件）**：未采用；R6 按平台模块基线使用官方 `@deepseek-ai/dsh-client-ui-primitives/client`。

## Consequences

- R3 删除旧 Activity/Item sidecar、`item_events`、七列看板自建读模型与 `activity_*` 工具集；任务/项目/评论读写走 Matter 既有控制器、MCP 与 `tool-issue`/`tool-project`；旧表目录冻结保留、`scripts/migrate-v1.mjs` 只读导出。
- R6 删除自绘 `shell/*`、`primitives/*`、`sidebar.css`、`sidebar-model.ts`、`dsh-bots-groups` 入口与停用 `ui-sidebar` 的旧 patch，改由两列 fork 与官方组件承载；`DSH_BOTS_SIDEBAR_SHELL` 语义从 `official|dsh-bots` 变为 `two-column|official`（默认 `two-column`）。
- #186 完成旧实现删除清单（表声明、旧模块、旧测试与旧常量）与文档同步：旧规格降为 superseded 存档、README 重写为薄插件说明、旧表目录保持冻结归档（读与写均不触碰），证据见 [#186 收尾报告](../../../../plugins/dsh-bots/audit-2026-12-28-186-closeout-report.md)。
- 验收以 [设计任务书](../../../specs/2026-12-26-matter-bots-redesign-design-brief.md) §8.8 与 §6.3 不变量为准：无第二套任务/看板/导航，Timeline step 幂等，活动/评论为 Matter 既有实现。
