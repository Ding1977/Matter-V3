# Matter Bots #186 收尾报告：旧实现删除清单完成 + 文档同步（2026-12-28）

> 分支：`Ding1977/bots-186-closeout`（worktree `bots-186-closeout`），基线本地 `main` `189238b9`（R6 已合，`git log -1` 确认，未前进）。只在 worktree 内改动；未 push、未建 PR、未改本地 `main`、未碰主 worktree 在途 llm 改动与其他 worktree；未触碰真实 `~/.dsh/profiles`、真实 Matter 或真实模型；`packages/**` 零改动。证据目录见 [audit-evidence-2026-12-28-186](audit-evidence-2026-12-28-186/)（`deletion-greps.txt`、`domain-legacy-dirs.txt`、`docs-gate.txt`、`check.txt`、`migrate-dryrun/`、`i18n-gate.txt`、`ui-gates.txt`、`git-diff-check.txt`、`scripts/verify-domain-legacy-dirs.mjs`）。

## 结论摘要

| 判据（v1 规格 §6.1 #186 行 + §7 / 草案 §7） | 结论 | 证据 |
|---|---|---|
| 旧实现删除清单完成（R1–R6 项逐项核对无残留） | PASS：grep 与文件清单核对；R1 根工具注册/按名 mask/subagent 默认、R3 Activity 模块与看板/Item、R4 `WorktreeManager` 主路径与 `worker_*` 4→1、R5 群聊权威/表/工具与 schedule 镜像、R6 自绘壳/primitives/sidebar.css/30s 轮询/`dsh-bots-groups` 均无残留引用 | `deletion-greps.txt`；`test/preset-tools.test.ts`、`test/client-entry.test.ts`、`test/client-build.test.ts` |
| 表声明删除（`group_messages`/`group_requests`/`group_matter_links`/`counters`/`worktrees`；`bot_shares` 保留） | PASS：`domain.ts` 声明 13 张（含 `bot_shares` 预留），版本仍 `5`、`compatibleVersions [1,2,3,4]`（不 bump） | `src/host/domain.ts`、`test/domain.test.ts`（`EXPECTED_TABLES` 13、`REMOVED_LEGACY_TABLES`） |
| 删声明后 domain 打开旧目录验证 | PASS：带 6 个旧表目录的 v5 域正常打开（`revision`/`bots` 读出），旧表无表句柄（`declares no table`），写入已声明表并关闭后 6 个旧文档 SHA-256 不变 | `domain-legacy-dirs.txt`（19 项 PASS）；`test/domain.test.ts` 新用例 |
| `migrate-v1.mjs` 冻结导出仍能读旧目录 | PASS：不依赖 domain 声明（`readPerRecordTree` 直接扫目录）；dry-run `tableCounts` 与 `groups-export.jsonl`/`worktrees-export.json`/`activity-export.jsonl` 均含旧行 | `domain-legacy-dirs.txt` 末尾 4 项；`test/migrate-v1.test.ts`（4 项）；`migrate-dryrun/` |
| `exportLegacyWorktreeRows` 删声明后仍可用 | PASS：改为 `exportLegacyWorktreeRows(domainDir)` 直接读 `<dsh_bots>/worktrees/*.json`；新增单测 | `src/host/worktree.ts`、`test/worktree.test.ts` 新用例 |
| `bot_shares` 按 §2.1 #20 保留（不删） | PASS：R6 报告把 `bot_shares` 列在「表声明保留（#186 删）」；按 v1 规格 §2.1 #20「保留（预留，v1 无读写）」执行保留，未删 | `src/host/domain.ts`、`test/domain.test.ts` |
| 旧规格 §7.1 逐章修订（顶部、§2.2、§4.3、§4.6/§4.7、§6.3、§8.4/§8.5、§15、§16.1–§16.20、§17、§18） | PASS：只加修订注记与指向，不删旧正文；旧规格标记 superseded 指向 v1 规格/设计任务书/草案/#186 报告 | `.agents/specs/2026-12-24-dsh-orchestration-bot-plugin-design.md`（32 处注记） |
| README 重写为薄插件说明（§7.2 ①–⑨） | PASS：850 行 → 152 行；S0–S8 叙事与旧报告清单已删，保留「历史证据」指针段 | `plugins/dsh-bots/README.md` |
| `plugins/dsh-bots/docs/` 保留清单 + 互链 | PASS：保留组成图/内部图/能力对照/目标设计/上游 propose；`bots-target-design.md` 顶部已有设计任务书与 v1 规格互链 | `plugins/dsh-bots/docs/` |
| Agent Notes：proposed→implemented 迁移 + 新增 #186 汇总 | PASS：`2026-12-26-matter-bots-task-model-and-two-column-nav.md` 迁 `implemented/architecture/`（Status: implemented、现在时），引用全部修正；新增 `2026-12-28-matter-bots-186-closeout.md`；无 S0–S8 旧笔记可归档 | `.agents/notes/implemented/architecture/`、`verify-agent-note-format`/`-classification` ok |
| 文档陈旧引用清理（`docs/subsystems/bots.md` 等） | PASS：`bots.md` 更新为 13 表 + #186 说明、`WorktreeManager` 行、迁移/限知；`docs/architecture.md`/`dependency-catalog.md`/`pm.md`/`subsystems/README.md` 核对无过时引用；新增 `docs/persistence-changes/2026-12-28-dsh-bots-v5-table-removal.md` 并接入 `bots.md`（reachability ok） | `docs/subsystems/bots.md`、`docs/persistence-changes/2026-12-28-dsh-bots-v5-table-removal.md` |
| `cd plugins/dsh-bots && npm run check` 全绿 | PASS：build（Typert 5 产物 + host + client 201 KiB + fork 37 KiB）/ typecheck 0 错 / **225 tests pass, 0 fail** | `check.txt` |
| 根 `pnpm run check:docs` | PASS（除基线既有 `verify-doc-refs` 34 条）：`verify-doc-refs` 34 条全部与基线相同（`.agents/specs/2026-12-26-matter-bots-native-redesign.md` 历史外部断链，未新增）；`verify-md-wrap`/`verify-md-links`/`verify-doc-budgets`/`concrete-terms`/`doc-reachability`/`subsystem-pages`/`archived-agent-notes`/`agent-note-format`/`agent-note-classification`/`skill-invocation-metadata` ok | `docs-gate.txt`（与基线对比） |
| UI 门禁 `PACKAGES_ROOT=plugins pnpm exec tsx scripts/verify-client-ui-i18n.ts`（及其他） | PASS：i18n 26 条全部基线既有（dsh-code-explainer/dsh-mail），dsh-bots 零新增；css-selectors 4 条基线既有（dsh-calendar），dsh-bots 零新增；theme-attributes ok | `i18n-gate.txt`、`ui-gates.txt` |
| `git diff --check` | PASS（无输出） | `git-diff-check.txt` |
| 不改 `packages/**` | PASS：`git status --short packages` 空 | `git status` |

## 删除清单逐项核对

每一项都由 grep 与文件清单核对，命令与输出见 `audit-evidence-2026-12-28-186/deletion-greps.txt`。

| 阶段 | 清单项 | 结果 | 证据（命令/断言） |
|---|---|---|---|
| R1 | 插件根 `ctx.tools.register()`、非 matter mask/按名 guard、协调者默认 `subagent`/`subagent_fork` | 已删，无残留：`grep isMatterPresetAgent\|installMatterTools\|tools.restrict({deny})\|tool-subagent'` 0 命中（仅 `tool-subagent-control`）；`cordis.patch.yml` 无 `tool-subagent`/`tool-subagent-fork` | `test/preset-tools.test.ts` 四上下文快照：Bot Home 仅 `dispatch_worker`；`test/apply.test.ts` 根注册为空 |
| R3 | `activity.ts`/`transition.ts`/`execution.ts`/`registrar.ts`/`tools.ts`、`item_events`、`workspace/BoardPanel.tsx`/`ItemDetail.tsx`/`board-store`/`workspace-store.ts`、`getBoard`/`getActivity`/`answerBlocker`、`activity_*` 10 工具 | 已删：6 个文件不存在；`src/` 无 `activity_sidecar`/`item_events`/`BoardPanel`/`ItemDetail`/`board-store`/`workspace-store`/`getBoard`/`answerBlocker` 引用（`remote.ts` 头注释只说明已删方法，`bots/blocker-in-matter` 为保留错误码）；`activity_*` 工具定义 0 命中 | `ls` 6 文件不存在；`test/preset-tools.test.ts` `prefixOf(homeNames,'activity_')===[]` |
| R3 | 旧表声明 `activity_*` | 早已删除（R3），本次核对 13 表表集不含 | `test/domain.test.ts` `REMOVED_LEGACY_TABLES` |
| R4 | DshAdapter 自维护 WorkerRecord/turn 副本、`WorktreeManager` 主路径、`worker_*` 4→1 | 已收薄/删除：`worker_start`/`worker_status`/`worker_stop`/`worker_send` 工具定义 0 命中（`worker_start` 仅作 scheduler job kind 与指标名）；`WORKER_TOOL_NAMES=['dispatch_worker']`；本机工作树主路径 `ctx.worktrees`，`WorktreeManager` 仅缺口适配器 | `test/worker-tools.test.ts`、`test/worker-runs.test.ts`、`test/worker-dsh.test.ts` |
| R4 | `worktrees` 表声明 + `exportLegacyWorktreeRows` | 表声明已删；`exportLegacyWorktreeRows(domainDir)` 改读目录并新增单测 | `domain.ts` 无 `worktrees`；`test/worktree.test.ts` 新用例；`domain-legacy-dirs.txt` |
| R5 | `group_messages`/`group_requests`/`group_matter_links` 权威、房间状态机、`bot_group_*`、schedule 镜像（`recentRuns`/`webhookSecretHash`/`groupContext`） | 已删：`bot_group_` 工具定义 0 命中；`src/` 无 `recentRuns`/`webhookSecretHash`/`groupContext` 逻辑（仅 `domain.ts`/`automations.ts` 头注释说明已删）；`group_messages`/`group_requests`/`group_matter_links`/`counters` 声明已删 | `test/channel-links.test.ts`（旧表无句柄、未写入）；`test/automations.test.ts`（清理不触碰旧目录） |
| R5/R6 | `dsh-bots-groups` 面板/入口、自绘群聊 `groups/*`/`groups-store`/`groups-model` | 已删：文件不存在；`src/client` 无 `dsh-bots-groups`/`GROUPS_PANEL_ID` 引用；`test/client-entry.test.ts` 断言未注册 | `deletion-greps.txt`、`test/client-entry.test.ts` |
| R6 | 自绘壳 `shell/*`、`primitives/*`、`sidebar.css`、`sidebar-model.ts`、`SIDEBAR_CHILDREN`、重复 Factory、`ui-sidebar disabled` 旧 patch、`BOTS_POLL_MS`/30s 轮询、`dsh-bots-root` | 已删：目录/文件不存在；`src/client` 无 `SIDEBAR_CHILDREN`/`BOTS_POLL_MS`/`setInterval`；`cordis.patch.yml` 只有 A 决策两行 patch（`DSH_BOTS_SIDEBAR_SHELL` 表达式），无 `disabled: true`；`primitives/` 仅剩对官方 `@deepseek-ai/dsh-client-ui-primitives/client` 的合法 import | `test/client-entry.test.ts`（`sidebar`/`shell.leading` 0 注册）；`test/client-build.test.ts`；`deletion-greps.txt` |
| 旧测试/fixture | 旧壳/看板/Activity/群聊测试与 harness 清理 | 已删：`client-shell`/`client-s7c`/`client-sidebar-model`/`client-bots`/`client-s7b-wiring`/`client-harness`/`client-board`/`client-activity`/`groups`/`group-tools` 测试文件不存在；`test/` 中旧引用均为注释或新断言（例如 `test/guardrails.test.ts` 保留 `activity_get` 作为「已删工具名被 guard 忽略」的负例；`test/migrate-v1.test.ts` 保留旧表 fixture 验证迁移脚本读旧目录） | `ls` 10 文件不存在；`npm test` 225/225 |
| 常量/导出 | `GROUP_MESSAGE_MAX_BYTES`（唯一未用导出）、`exportLegacyWorktreeRows` 签名 | `GROUP_MESSAGE_MAX_BYTES` 已删（`constants.ts` 与 `index.ts` 导入）；`exportLegacyWorktreeRows` 改为 `domainDir: string` 并由 `index.ts` 导出 | `grep GROUP_MESSAGE_MAX_BYTES` 0 命中 |
| 保留项 | `bot_shares`（预留）、`bots/blocker-in-matter`/`bots/removed` 错误码、`scripts/migrate-v1.mjs` 冻结导出、全部旧审计报告与 `audit-evidence-*`、`docs/` 保留文件 | 保留 | `domain.ts`、`error-codes.ts`、`plugins/dsh-bots/docs/` |

### 说明：R6 报告与 §2.1 对 `bot_shares` 的差异

R6 报告 P1/P2 表写「`bot_shares` 表声明保留（#186 删）」，但 v1 规格 §2.1 #20 明确写「`bot_shares`（shareId）| 共享 L3 预留表（从未启用）| 保留（预留，v1 无读写）| 不迁移旧行（无写入）」。按任务要求与 §2.1 #20 为准，`bot_shares` **保留声明**（13 表中含 `bot_shares`），未删。

## 表声明删除与兼容性验证

- **不 bump**：`BOTS_STORAGE_VERSION=5`、`BOTS_COMPATIBLE_STORAGE_VERSIONS=[1,2,3,4]` 保持不变。理由：删除的是已冻结、零读写的旧表声明；现役 13 表 schema、`global` 单例与兼容版本语义不变；`dsh-storage-json` per-record 的 `loadPerRecordState` 只遍历 `descriptor.tables` 中的目录名（`Object.entries(spec.tables)` + `state.tables.get(entry.name)`），未声明目录被忽略不读不删（已核实安装版 `@deepseek-ai/dsh-storage-domain/lib/index.js` 与 `@deepseek-ai/dsh-storage-json/lib/index.js`）。
- **实测**：`audit-evidence-2026-12-28-186/scripts/verify-domain-legacy-dirs.mjs` 构造带 `group_messages/`、`group_requests/`、`group_matter_links/`、`counters/`、`worktrees/`、`activity_sidecar/` 旧目录的 v5 存储树，用构建产物 `lib/host/domain.js` 经真实 `storage`/`storage-json`/`storage-domain` 设施打开：19 项全部 PASS——域打开成功（`revision=9`）、声明表集为 13 张（含 `bot_shares`）、6 个旧表无表句柄（`declares no table`）、对 `bot_events` 写入并关闭后 6 个旧文档 SHA-256 与打开前完全一致、`migrate-v1.mjs` dry-run 仍数出旧表行并写出 `groups-export.jsonl`/`worktrees-export.json`/`activity-export.jsonl` 旧行。
- **单测**：`test/domain.test.ts` 新增「#186: opening a v5 domain with frozen legacy table directories keeps them on disk and undeclared」用例；`test/worktree.test.ts` 新增 `exportLegacyWorktreeRows` 目录读取用例（含坏 JSON 跳过与缺目录返回空）；`test/channel-links.test.ts`/`test/automations.test.ts` 改为断言旧表无句柄且旧目录零写入/不被清理。
- **迁移脚本**：`scripts/migrate-v1.mjs` 本就不经 domain 声明（`readPerRecordTree` 直接 `readdir`），无需改动；`test/migrate-v1.test.ts` 4 项全部通过。
- **回滚**：旧目录未动、版本未变，回滚代码即可恢复旧声明（无需数据迁移）。

## 旧规格 §7.1 逐章修订对照

修订只在旧规格 `.agents/specs/2026-12-24-dsh-orchestration-bot-plugin-design.md` 顶部与各章标题下加注记（`>` 引用行），不删旧正文、不造断链（`verify-md-links` 0 违规）。

| 章节 | 注记要点 | 指向 |
|---|---|---|
| 顶部 superseded | 复核并补充：R1–R6 已落地并删除旧实现；收尾与删除清单结果指向 #186 报告 | 目标设计草案、设计任务书、v1 规格、#186 报告 |
| §2.2 原生编排能力 | 历史核对；以原生重做调研 §2 与审定报告为准；Worker 不是 subagent（R4 定为独立顶层会话）；`dsh-timeline`/`dsh-webhook`/`dsh-im`/`ctx.worktrees`/`exec-host` 标实验性 | 调研 §2、审定报告、v1 规格 §3.2/§3.4、R4 报告 |
| §4.3 Host 服务与依赖 | 以目标设计草案 §3 域服务为准；`BotActivity`/`BotTransition` 已删、`BotScheduler` 收薄为 Worker 队列、`BotGroups` 收薄映射、`WorkerAdapters` 改原生投影观察 | 草案 §3、R3/R4/R5 报告 |
| §4.6 / §4.7 自绘壳与 Sidebar | 「本组设计已废弃（#186）：R6 两列官方侧栏 + R3 看板复用 Matter」 | R6 报告、设计任务书 §8.2.1 |
| §6.3 机制归属表 | 以任务书 §2.6 与草案 §4 权威/投影矩阵为准；Timeline=ISS 下 step/报告/活动/评论；旧 locator/sidecar 归属删 | 任务书 §2.6、草案 §4 |
| §8.4 / §8.5 | 「本组设计已废弃（#186）：R6 两列官方侧栏 + R3 看板复用 Matter」；Activity 状态机与守卫随 R3 删除 | R3 报告、Bots 子系统页 |
| §15 架构总览与完整性检查 | 图/速查/§15.3「已完成」为历史记录；现行架构与融合数据流指向草案 §2/§4 与任务书 §8.2 | 草案 §2/§4、任务书 §8.2、Bots 子系统页、#186 报告 |
| §16 接口契约回填（16.1–16.20） | 导语一行 + 每小节顶部一行「已被取代」；`dshBots` 方法表=v1 规格 §3.1/`remote.ts`；表清单=§2；Worker/Group/Automation/UI/工作树=§3.3/§6；保留错误码命名与 Typert 约定；§16.19/§16.20 标 P1/实验性 | v1 规格 §2–§6、草案 §4、R3/R4/R5/R6 报告 |
| §17 合规评估 | 以任务书 §3 与 DSH `core-guidelines` 为权威；旧 §17.2「不 import ui-primitives」被官方 `ui-primitives` 平台模块接入取代（R6）；§17.5 S0 记录归档 | 任务书 §3、v1 规格 §5.2、`scripts/build.mjs` |
| §18 子计划拆分 | S0–S8 已完成/停机，旧表保留历史对照；现行阶段 #179–#186（R1–R6）已全部完成；S8c 仅设计 | v1 规格 §6、#186 报告、S8c 设计 |

## README 重写要点（旧 850 行 → 新 152 行）

- 结构按 §7.2 ①–⑨ 重组并补 Host 运行行为/持久化历史段：1 配置、2 目录与文件布局、3 Preset 与工具面、4 Host 运行行为与观察、5 Remote 契约（只指向 v1 规格 §3.1 与 `shared/remote-types.ts`，不写第二份目录）、6 存储与迁移、7 UI 与官方 `ui-sidebar` 两列（差异/升级风险/回退/面板行为）、8 Model Experience / Token effect / KV Cache effect、9 Known Limitations、10 构建/测试与门禁、历史证据。
- 删除全部 S0–S8b 旧实现叙事段与旧测试逐项清单；保留一段「历史证据」指针（旧规格存档、各阶段报告、证据目录、决策 Agent Notes、组成图/内部图/能力对照）。
- 所有链接核对通过（相对路径存在）；`docs/subsystems/bots.md` 中 README 锚点引用无需修改（无 `README.md#` 锚点引用）。
- `locale/{zh,en}.json` 的 `meta.description` 从旧「Orca 风格侧栏壳/群聊/统一搜索」更新为当前薄插件定位（zh/en 成对）；`test/package.test.ts` 仍断言 title/非空 description。

## Agent Notes 迁移 / 新增

- **迁移**：`.agents/notes/proposed/architecture/2026-12-26-matter-bots-task-model-and-two-column-nav.md` → `.agents/notes/implemented/architecture/2026-12-26-matter-bots-task-model-and-two-column-nav.md`（`Status: implemented`、现在时、Decision/Alternatives/Consequences 对齐已发布现实并互链 R3/R6/#186）；全仓引用修正（v1 规格 3 处；R6 报告历史行保留为当时状态记录）。
- **新增**：`.agents/notes/implemented/architecture/2026-12-28-matter-bots-186-closeout.md`——#186 收尾汇总（最终状态、表声明删除与不 bump 理由、放弃项、指向 R1–R6 与任务模型 Note；不重复各阶段内容）。
- **归档**：`.agents/notes/` 中无 S0–S8 旧路线笔记（仅 `implemented/architecture/` 的 R1–R6 六篇与本篇，以及迁入的一篇），无需 `archived/` 归档；`verify-archived-agent-notes` 跳过（无归档目录条目）。
- 门禁：`verify-agent-note-format`、`verify-agent-note-classification` 通过。

## 文档门禁与 `npm run check` 结果

- `cd plugins/dsh-bots && npm ci --registry https://registry.npmjs.org --prefer-online --cache /tmp/dsh-bots-rc1-npm-cache`：成功（安装 rc.1 依赖含 `@deepseek-ai/dsh-client-ui-primitives 0.4.0-rc.1`、`clsx 2.1.1`）。
- `npm run check`：build（Typert 5 产物、host、client 201 KiB 1 stylesheet、fork 37 KiB 2 stylesheets）/ typecheck 0 错 / **225 tests pass, 0 fail**（基线 223 → 新增 2 项，无删除）。
- 根 `pnpm run check:docs`：`verify-doc-refs` 34 条全部为基线既有（`.agents/specs/2026-12-26-matter-bots-native-redesign.md` 指向外部 DSH 文档的断链；与基线 34 条完全一致、无新增），其余 10 个 doc-quick 门禁 ok（`markdown-wrap`/`markdown-links`/`doc-budgets`/`concrete-terms`/`doc-reachability`/`subsystem-pages`/`archived-agent-notes`/`agent-note-format`/`agent-note-classification`/`skill-invocation-metadata`）。
- 根环境说明：在本 worktree 全新 checkout 上 `npm run typecheck` 曾因测试 `import { JSDOM } from 'jsdom'` 找不到声明而失败（`@types/jsdom` 由根 `pnpm install` 的根层 `node_modules` 提供，`plugins/dsh-bots` 的 npm 树不含它）；执行 `pnpm install --frozen-lockfile` 后 typecheck 通过。这是环境/基线既有现象，与 #186 改动无关，未改 `package.json`/锁文件。
- UI 门禁（`PACKAGES_ROOT=plugins`）：`verify-client-ui-i18n` 26 条（全部基线既有 dsh-code-explainer/dsh-mail，dsh-bots 0）；`verify-css-selectors` 4 条（全部基线既有 dsh-calendar，dsh-bots 0）；`verify-theme-attributes` ok。
- `git diff --check`：无输出。
- `git status --short packages`：空。

## 各阶段证据索引

- V0：[报告](audit-2026-12-26-v0-report.md)、[证据](audit-evidence-2026-12-26-v0/README.md)。
- R1：[报告](audit-2026-12-26-r1-report.md)、[证据](audit-evidence-2026-12-26-r1/outputs.txt)。
- R2：[报告](audit-2026-12-26-r2-report.md)、[证据](audit-evidence-2026-12-26-r2/outputs.txt)。
- R3：[报告](audit-2026-12-27-r3-report.md)、[证据](audit-evidence-2026-12-26-r3/outputs.txt)。
- R4：[报告](audit-2026-12-28-r4-report.md)、[证据](audit-evidence-2026-12-28-r4/outputs.txt)。
- R5：[报告](audit-2026-12-28-r5-report.md)、[证据](audit-evidence-2026-12-28-r5/outputs.txt)。
- R6：[报告](audit-2026-12-28-r6-report.md)、[证据](audit-evidence-2026-12-28-r6/outputs.txt)。
- 合流 PR #195：[报告](audit-2026-12-28-converge-pr195-report.md)、[证据](audit-evidence-2026-12-28-converge-pr195/)。
- rc.1 基线：[报告](audit-2026-12-27-dsh-0.4.0-rc.1-r2base-report.md)、[证据](audit-evidence-2026-12-27-dsh-0.4.0-rc.1-r2base/)；rc.1 适配：[证据](audit-evidence-2026-12-27-dsh-0.4.0-rc.1/)。
- 其他历史报告（未改、保留）：`audit-2026-12-26-dsh-native-foundation-review.md`、`audit-2026-12-26-s5b/s6/s6-ui/s7a/s7b/s7c/s8b-report.md`、`audit-2026-12-26-real-chain-acceptance-{plan,report}.md`、`audit-2026-12-26-real-mount-web-report.md`、`audit-2026-12-27-convergence-{direction-a,spike}-report.md`、`audit-2026-12-28-r6-blocker-report.md` 及对应 `audit-evidence-*`。
- #186：[证据目录](audit-evidence-2026-12-28-186/)、`domain-legacy-dirs.txt`、`deletion-greps.txt`、`migrate-dryrun/`、`docs-gate.txt`、`check.txt`、`i18n-gate.txt`、`ui-gates.txt`、`git-diff-check.txt`。

## 遗留与放弃项

- **未做（不在 #186 范围）**：P1/P2 功能（Look around、Memory tidy-up、connectors、shares L3、paired computers、完整房间回合、Automation 高级面板、worktree 高级能力、看板拖拽改状态）；R6 已逐项决策且 README 记录降级。
- **保留的实验性/降级项**：`ctx.worktrees` 仅本机、`ctx.webhookRuntime` 未随 rc.1 打包、`dsh-timeline` 不默认、远程 SSH/exec-host P1、`channel.work` CHN-2 worker 凭据遗留、`--create-home-sessions` 不自动建 Home、`matter_intents` 旧 pending 不重放。
- **未跑**：真实模型回合、真实 Matter 闭环、真实桌面壳（Web 隔离验收为既有证据）；本次仅构建/typecheck/单测/文档门禁/domain 旧目录与迁移 dry-run 实测。
- **基线既有失败（单列确认）**：`verify-doc-refs` 34 条（`.agents/specs/2026-12-26-matter-bots-native-redesign.md` 的外部 DSH 文档断链，与基线一致）；`verify-client-ui-i18n` 26 条与 `verify-css-selectors` 4 条为其他插件既有基线，dsh-bots 零新增。本 task 允许顺手修 34 条断链但标注「与 #186 相关的是旧 spec 的 superseded 注记，按实做、不强求」——未改该文件，避免超出 #186 文档范围。
- **`dsh_bots` 存储版本**：保持 v5 未 bump（理由见上）；若后续需要更强的旧目录清理能力，可另立 v6 迁移议题。
