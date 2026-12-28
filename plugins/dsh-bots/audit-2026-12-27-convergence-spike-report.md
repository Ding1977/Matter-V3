# 本地 main ↔ origin/main 分叉收敛方向 spike 报告（2026-12-27）

> 范围：只读分析 + 隔离 `/tmp` worktree 试验（已在结束前清理；未改本地 `main`、未改 `origin/main`、未 push、未建 PR、未动 PR #195 分支、未动 vela / leatherback 等活跃 worktree、未触碰 `~/.dsh` / 凭据 / 服务）。worktree：`salmon`（`Ding1977/spike-main-origin-divergence`，based on `main` `b45d1a29`）。可复现统计脚本与原始输出在 [audit-evidence-2026-12-27-convergence-spike](audit-evidence-2026-12-27-convergence-spike/stats.txt)。

## 结论摘要

| 问题 | 结论 | 关键数字 |
|---|---|---|
| 两边内容是否同一批东西 | **大部分是同一批**。`origin/main` 树 2482 个路径中 2272 个与本地 `main` blob 完全相同（91.5%）；差异主要来自 `a19b22fb`（#175，687 文件，683 个 changed path 中 582 个与本地 main tip 字节相同、72 个在本地历史里、仅 29 个是新内容）与 `d99b2a3b`（#176，43 文件的 blob 全部存在于本地 main 历史）。两边真正各自独有的净新增很少。 | tip 差异 513 文件（含 audit 202 个 path），非 audit 311：仅 main 101 / 仅 origin 22 / 两边不同 187 / rename 1；`git diff --shortstat` = 513 files changed, +11148 / -71191（其中 audit 贡献 36909 行删除、dsh-bots 贡献 19888 行删除）。 |
| 是否可直接用 merge 收敛 | **不可**。`git merge-tree --write-tree main origin/main`：**151 个冲突路径 / 152 条 CONFLICT（128 add/add + 24 content）**；dsh-bots 56、packages/client 30、packages/agent 23、scripts 9、orca-matter-panel 8、api 6、storage 4、llm 3、pm 3、dsh-mail 3、identity 2、dsh-calendar 1、.agents/.github/docs 3。add/add 是同一批代码两套落库（`a19b22fb` 重建 vs 本地 S0→S8 提交历史）的伪冲突。 | 见 `plugins/dsh-bots/audit-evidence-2026-12-27-convergence-spike/merge-tree-main-vs-origin.txt` |
| 方向 A（以本地 main 为线，吸收 origin 净新增） | **可行且成本低**。origin 在 merge-base 之后真正有价值的净新增集中在 7 个提交（#191/#189/#192/#193/#190/#196 编辑器线 + #194 pin）+ 若干安全/加固文件；6 个编辑器/测试提交按序 `cherry-pick -x` 到本地 main **全部 CLEAN**（单独 pick 时 #193/#190/#196 只与 `packages/client/ui-matter/README.md` 冲突，按序 pick 时 README 也自动合并；#196 单独 pick 还会在 `slash-command.spec.tsx` 1 hunk 冲突，按序 pick 后消失）。`git checkout origin/main -- <packages 范围 + dsh-mail/calendar>` 吸收 135 文件（staged +9791/−1010），在隔离 worktree 跑 120 文件 / **1114 tests 全绿**（需先 `node packages/api/issue-controller/scripts/generate-typert.mjs`；基线 main 本身有 1 个 #191 时钟失败、1 个 admin.spec 超时失败、1 个 channel.spec schema 版本断言失败，吸收后全部消失）。 | 预计 2–3 人日（见 §2） |
| 方向 B（以 origin 为线，搬本地 main 净新增） | **可行但明显更贵**。本地 main 独有的内容是 **`plugins/dsh-bots` 的 R1/R2/S8b exec-host/S6/S7c 整条重做线（46 个 only-main 文件 + 56 个内容不同，约 2 万行）+ `plugins/dsh-code-explainer` 整插件（45 文件/9830 行）+ `plugins/orca-matter-panel` 8 文件（+560/-48）+ `.agents` 架构规格 8 份 + 根 `CLAUDE.md`**。按提交逐个 cherry-pick 到 origin：explainer（`4a858e44` 等）全 CLEAN，dsh-bots S5b/S6/S7c/R1/R2/b45d1a29 全部冲突（R2 `2c577940` 14 文件、S7c `fb4aa770` 10 文件，README/locale/SidebarRoot/client-entry 等骨架不同）；中段 `75abd680`/`7bd1d40a`/`50c86260`/`2f4b45ed` 也冲突；`5d519a9b`/`ab7d570f`/`1b77351f` 在 origin 上已是 EMPTY（内容已存在）。机械 `git checkout main -- <main 独有目录>` 会覆盖 166 文件 / +33231 −1224（不含 audit），其中 dsh-bots 99 文件/约 2 万行需要整体覆盖 origin 的旧版 S5b/S6 树，机器可做但**会丢掉 origin 的 dsh-bots rc.1 pin 差异（需重放 #194）并覆盖 origin 独占的 `CreateBotDialog` 位置（origin `shell/` vs main `workspace/`，内容 99% 同、仅 1 行 import 路径不同）**。 | 预计 4–6 人日（见 §2） |
| 方向 C（双线并存/镜像） | **不建议**。两边各有对方没有的必须保留修复：origin 独有的**安全/加固净新增**（`webhookAllowedHosts`/`webhook-target.ts` DNS+私网校验、`terminateChildProcess`、`frameVisible` 二次可见性过滤、OIDC 流式 body 上限、`worker-pat-lock/redact/keychain`、`host-shutdown`、`projectTrashed` 回收站写入门禁、`deleteForScope/deleteForEntity` purge 清理、v14→v31 迁移测试、rc.1 `dsh-mail`/`dsh-calendar` pin 等）；本地 main 独有的 **dsh-bots R1/R2/rc.1 适配（含 S8b exec-host）+ dsh-code-explainer + orca-matter-panel 改动**。镜像只能保住一边。（`commandcode-session`、简洁属性胶囊、成员页 Bot 投影 P3、repo-docs mtime、成员目录聚合端点两边已同 blob，不构成单边差异。） | — |
| 推荐方向 | **方向 A（本地 main 为开发主线，吸收 origin 净新增）**——成本低、本地 main 上正在跑的 R3 和后续 R3–R6 线不中断、origin 侧的有价值净新增基本可无冲突 cherry-pick 或用同路径覆盖。第一步见 §2「第一步任务拆分」。 | — |
| PR #195 怎么办 | **已不需要「删 dsh-bots 两行」**：#195 当前 head `d599e136`（2026-12-27 21:00）**已经**删掉了 `SidebarRoot.tsx`/`client-shell.test.tsx` 的 collapsed 两处改动（其提交信息即「从 #195 移除 dsh-bots collapsed 改动（与本地 main W8 同一改法，dsh-bots 侧以本地 main 为准）」）。PR 现在只剩 33 个非 audit 文件（+567/−617）= `ui-workspace-hub` searchStream 双分支（5 文件）+ W7 工作区包 DSH 0.4.0-rc.1 范围对齐（26 文件）+ `docs/dependency-catalog.md` + `pnpm-lock.yaml` + 48 个 rc.1 证据文件。**建议：现在先不合**（等合流方向落地，见 §3）；若现在就合到 origin/main 也没有 dsh-bots 侧冲突，但它把 26 个 `package.json` 的 DSH 范围 bump + `pnpm-lock.yaml` 改了，会额外给后续合流增加 12 个冲突路径（`pnpm-lock`、10 个 package.json、dependency-catalog），最好由合流后的单一主线一次性对齐。 | main vs #195 head merge-tree：163 冲突路径/164 条（比 main vs origin 多 12 条，全部是 #195 的 lock/package/dependency-catalog）；若按方向 A 先 cherry-pick #195 的 `128bc4dd`/`ae36b745`/`0a4d1058` 全部 CLEAN，测试 671/671 通过。 |

## 1. 两边内容差异到底有多大、是否同一批东西

### 1.1 三向树比较（基 `aabc2109`）

三者基础事实：`main` 领先 249 个 commit（first-parent 含很多 squash），`origin/main` 领先 18 个（`be7ef6de` #149 到 `d169d021` #196 共 18 个 first-parent 提交；其中 `28613f9a`、`d169d021` 等）。`git rev-list --left-right --count main...origin/main` = `249 18`。

三向分类（以 `aabc2109` 树为 base，排除 audit 目录；`git diff --name-status --no-renames main origin/main` + `git ls-tree` 比较）：

| 分类 | 文件数 | 说明 |
|---|---:|---|
| local-only-change（base 那方＝origin/main） | 102 | **本地 main 独有的 102 个路径**（全部是 main-only 路径）：dsh-bots 46、dsh-code-explainer 45、.agents 8、docs 2、CLAUDE.md 1 |
| origin-only-change（base 那方＝main） | 50 | **origin 独有的 50 个路径**：27 个是两边都有路径但 main 仍是 base 版本（编辑器线 14 个 ui-matter 编辑器文件 + oc-dsh-web 8 + storage 4 + scripts 1）＋ 23 个 origin 独有路径（terminate/webhook-target/host-shutdown/worker-pat-*/db-v14/v31 fixtures/generate-editor-vendor/save-error/4 个 ui-agent-channel 测试/verify-matter-two-machine.spec/CreateBotDialog shell 路径） |
| both-identical（两边都从 base 改到同一 blob） | 792 | 同一批东西 |
| both-different（两边都改了但内容不同） | 160 | 见 1.2 拆解：dsh-bots 56；其余 104 个中大块是 origin 更全的 agent-channel hardening、ui-agent-channel 本地化版、pm/storage 新门禁等，本地 main 多为较早或未带 origin 加固 |
| 合计 changed paths | 1104 | — |

`git diff --stat main origin/main` 按目录汇总（默认 rename detection：`513 files changed, 11148 insertions(+), 71191 deletions(-)`；含 202 个 audit-only 路径的删除贡献 ~36909 行；下表排除 `audit-evidence-*` / `audit-*-report.md` 并用 `--no-renames` 统计，方向为 **main→origin**，`D` = 本地有 origin 无，`A` = origin 有本地无，`M` = 两边都有但内容不同；默认 rename detection 下另有 1 个 rename `workspace/CreateBotDialog.tsx`→`shell/CreateBotDialog.tsx`，对应非审计口径为 D=101 / A=22 / M=187 / R=1）：

| 目录 | D（本地有 origin 无） | A（origin 有本地无） | M（内容不同） | 合计 |
|---|---:|---:|---:|---:|
| plugins/dsh-bots | 46 | 1 | 56 | 103 |
| packages/client | 0 | 6 | 45 | 51 |
| plugins/dsh-code-explainer | 45 | 0 | 0 | 45 |
| packages/agent | 0 | 2 | 24 | 26 |
| scripts | 0 | 10 | 10 | 20 |
| packages/storage | 0 | 3 | 8 | 11 |
| packages/api | 0 | 0 | 9 | 9 |
| plugins/oc-dsh-web | 0 | 0 | 8 | 8 |
| plugins/orca-matter-panel | 0 | 0 | 8 | 8 |
| .agents/specs | 5 | 0 | 2 | 7 |
| packages/pm | 0 | 0 | 5 | 5 |
| packages/llm | 0 | 1 | 3 | 4 |
| .agents/notes | 3 | 0 | 0 | 3 |
| plugins/dsh-mail | 0 | 0 | 3 | 3 |
| docs/subsystems | 1 | 0 | 1 | 2 |
| packages/identity | 0 | 0 | 2 | 2 |
| .github / docs/cookbook / docs/persistence-changes / plugins/dsh-calendar / (root) | 0–1 | 0 | 0–1 | 5 |

完整逐文件分类见 [diff-classification.txt](audit-evidence-2026-12-27-convergence-spike/diff-classification.txt)。

### 1.2 两边不同（`M`）的进一步拆解（187 个 both-present differing）

| 关系 | 文件数 | 内容 | 去向 |
|---|---:|---|---|
| origin==older-main（main 更新） | 62 | dsh-bots 53（`a19b22fb` 里还是旧版本落库）、`plugins/orca-matter-panel` 8（main 的 `eefe30e7` 左对齐+快捷键、`3aa8cbbf` linmo 工作区、`3ef8fc25` 白名单）、docs 1 | **以本地 main 为准**；origin 侧丢弃 |
| main==base（origin 更新） | 27 | `packages/client/ui-matter` 编辑器 14（#192/#193/#196 的编辑器/契约/测试）、`plugins/oc-dsh-web` 8、`packages/storage` 4（`deleteForScope/deleteForEntity`）、`scripts/lib/repo-files.ts` 1 | **取 origin 版本**（编辑器净新增 + purge 清理） |
| origin superset（main==older-origin） | 17 | `packages/client/ui-matter` 10（编辑器/ProjectOverviewEditor/DocumentDeleteDialog/locale 等，origin 在共同基线之上继续修了保存冲突 reload / deep-link error / mdListItem / membersAgentCorner i18n）、`plugins/dsh-mail` 3（rc.1 pin + lock）、`plugins/dsh-calendar` 1、`packages/pm/project/tests/updates.spec.ts`（#191 时钟）、`.github/workflows/ci.yml` 1（补了 identity/team/comment/ui-gateway 的 build filter）、`scripts/coverage-exemptions.json` 1 | **取 origin 版本**（main 的这些文件是较旧快照或未含 #191/#193/#196） |
| diverged-both（两边从 base 各自演进） | 81 | dsh-bots 3（`worker-dsh.ts` 本地 S8b exec-host vs origin 无 exec-host；`package.json`/`lock` 本地多了为 exec-host 的 deps 与 preset-tools export；`package.json` 还有 `./preset-tools` export）＋ 非 bot 78（`packages/agent` 24 = agent-channel-worker 12 + agent-channel 6 + mcp 4 + tool-project 2；`packages/api` 9；`packages/client` 21 = ui-agent-channel 15 + ui-matter 6；`scripts` 8；`packages/pm` 4；`packages/storage` 4；`packages/llm` 3；`packages/identity` 2；`.agents` 2；`docs` 1） | **见下表逐块判定**：大部分是 origin 侧更新（加固/本地化/清理）或本地 main 更新（`commandcode-session` 已同 blob；`llm-gateway-dsh-project/shadow` 本地老结构、origin 有重构但功能等价） |

### 1.3 `plugins/dsh-bots` 逐文件判定

非 audit：main 173 文件、origin 128 文件；same 71、only-main 46、only-origin 1（`src/client/shell/CreateBotDialog.tsx`，本地已迁到 `workspace/CreateBotDialog.tsx`，内容仅 1 行 import 路径不同）、both-diff 56。

**origin 侧实际没有、本地 main 独有的新功能/修复（必须保留本地）**：
- R1 `c2cdc251`：`src/host/preset-tools.ts`、`src/host/toolkit.ts`、`src/host/tools.ts` 的 `installMatterTools`/`isMatterPresetAgent` 作用域装配（origin 的 `tools.ts` 里是旧版无该函数，本地 main 删了旧注册路径）、`cordis.patch.yml`/`package.json` 的 `./preset-tools` export。
- R2 `2c577940` + `1bf0e564`：`src/host/access.ts`、`exec-host.ts`（本地 S8b 执行主机 SSH，origin 不存在，`dsh-exec-host`/`dsh-fs`/`dsh-fs-exec-host` 依赖也是本地独有）、`home-dir.ts` 的 bot skill/context（`BOT_HOME_SKILL_SOURCE` 等 10 个导出）、`home-session.ts` 的 `injectBotContextMessage`/`installBotSkillProvider`、`groups.ts`/`group-tools.ts`、`workspace/` 迁移后的 `CreateBotDialog.tsx`、`src/client/groups/*`（6 文件）、`shell/ConversationsGroup.tsx`/`GroupsGroup.tsx`/`ProjectsGroup.tsx`、`UnifiedSearch.tsx`/`sidebar-model.ts`/`ui-store.ts`、`test/access.test.ts`/`client-r2-panel.test.tsx`/`client-groups*`/`client-room*`/`client-s7c*`/`client-sidebar-model*`/`exec-host*`/`preset-tools*`/`migrate-v1*`/`remote-changes*` 共 46 个 only-main 文件。
- W1/W2/W5/W8 `b45d1a29`：`wake.ts:29`/`worker-dsh.ts:38` 改 `@deepseek-ai/dsh-llm/types`（origin 也改了——两边同 blob 不需取）；`package.json` rc.1 pin（本地含 exec-host 三项）、`package-lock.json` 99 条 `registry.npmjs.org`（origin 92 条 npm 源，是 #194 重生成）——**以本地为准**（本地多 3 个 dsh-exec-host 系依赖，且 `package.test.ts` 断言本地版）。
- 文档：`docs/subsystems/bots.md`、`audit-2026-12-27-dsh-0.4.0-rc.1-r2base-report.md`、`docs/persistence-changes/2026-12-27-dsh-bots-v1-to-v2.md`、`.agents/specs`/`notes` 8 份——只在本地。
- W5 `src/client/index.tsx` 的 `searchStream` 双分支（本地；origin 的 `client/index.tsx` 是旧结构无该功能）。

**origin 侧独有的 dsh-bots 内容**：
- 除 `dsh-mail`/`dsh-calendar` pin（本地旧：`^0.4.0-alpha.1`、`cordis ~4.2.1`、`schemastery 3.20.2-alpha.3`；origin 已对齐 rc.1，`#194` 做了）外，dsh-bots 自身只有 `.agents` 里 2 个规格 docs 的旧写法、`worker-dsh.ts` 里**删掉** exec-host 分支的版本（本地是 superset）、`package.json` 8 行差异（`./preset-tools` 本地多，`dsh-exec-host` 三项依赖本地多，origin 全无）——**origin 的 dsh-bots 没有任何本地缺少的净新增功能**（逐行比较：origin-only 行 882 行中绝大多数是本地重构删掉的旧代码/旧测试，main-only 3495 行）。结论：`plugins/dsh-bots` **以本地 main 为准直接覆盖/保留**，唯一要吸收的是 `dsh-mail`/`dsh-calendar` 的 rc.1 pin 与 lock（canonical `9b2d0d73` 的 dsh-mail/dsh-calendar 部分）。

### 1.4 `packages/` 两边净新增清单

**origin 侧净新增（本地 main 没有、有价值）**：
1. 编辑器线 #189–#196（`packages/storage/blocks/src/parse-md.ts` 548 行、`packages/client/ui-matter/src/client/editor/*` 10+ 文件、`save-error.ts`、`generate-editor-vendor.mjs` 两个位置、locale `editorConflictReload`/`membersAgentCorner`、`ActivityMarkdown`/`activity.module.css` 的 `mdListItem` 局部修正、`ProjectOverviewEditor`/`IssueBodyEditor`/`BodyEditor` 冲突 reload、slash schema 单一事实源、表格编辑 schema/映射/往返、`#191` `packages/pm/project/tests/updates.spec.ts` 时钟一行；并核实本机 `admin.spec` 在 main 失败（timeout 60）而在 origin 通过（1500），`channel.spec` main 断言 31 而 schema 33、origin 已改 33）。
2. agent-channel 加固（origin 独有，main 缺失）：`packages/agent/agent-channel/src/webhook-target.ts`（新文件，SSRF/私网 DNS 校验）+ `webhooks.ts` 的 `webhookAllowedHosts`/`resolveHost`；`packages/agent/agent-channel-worker/src/terminate.ts`（新文件，SIGTERM→grace→SIGKILL）+ `opencode-cli.ts`/`acp-runtime.ts` 的取消语义；`packages/agent/agent-channel/src/index.ts` 的 `ReleaseHandoffInput`/`release`、`MAX_HANDOFF_ATTEMPTS` 读取 clamp、outbox payload 16KB 上限、`updatePolicy` 幂等 requestId、probe 重排；`packages/agent/agent-channel-worker/src/index.ts` 的 `instanceNonce` 幂等键、lease/credential 丢失分类；`daemon.ts` 的 `boundedCall`/`isApprovalRecord`/审批对账；`remote-client.ts` 的 `RemoteWorkerCallOptions`/`boundedCall`；`packages/agent/mcp/src/http.ts` 的 SSE 定时器清理 + webhookAllowedHosts；`packages/api/realtime-controller/src/remote.ts` 的 `frameVisible` 二次输出过滤；`packages/api/agent-channel-controller` 的 `webhookAllowedHosts` 透传与 `scopesAllow`；`packages/client/ui-agent-channel` 的完整英文本地化（`ui-copy.ts` 689 行 vs 165 行，`interpolate`/`defaultTranslate`）、`channel-stream.ts` 的 CRLF/CR 帧与 `ready`/keepalive 校验、`APPROVAL_REFRESH_FALLBACK_MS` 等（`a649a454` 本地版是旧快照）；`packages/identity/auth-host/src/oidc.ts` 流式 body 上限（main 是 `response.text()` 先读全再判断）；`packages/pm/project` 的 `projectTrashed` 回收站写入门禁 + `updates.ts`/`milestones.ts`/`index.ts`；`packages/storage` 的 `deleteForScope`/`deleteForEntity` 契约与 sqlite 实现 + `contract.spec` entityRelations/delete mock；`packages/storage/storage-sqlite/tests/db-v14-upgrade.spec.ts`/`db-upgrade-v31.spec.ts`/`fixtures/base-v14-schema.ts`；`scripts/agent-channel/{host-shutdown,worker-pat-keychain,worker-pat-lock,worker-pat-redact}.*`；`scripts/lib/repo-files.ts` exclude `dist`；`.github/workflows/ci.yml` build filter 补 4 个包；`plugins/oc-dsh-web`（a60021cf：默认手动打开、manual open generation）；`plugins/dsh-mail`/`dsh-calendar` pin。
3. 小清理/版本：`packages/llm/llm-gateway` LICENSE 文件、`package.json` version 0.0.0 vs 本地 0.1.0（无功能差异）、`admin.spec.ts` `upstreamTimeoutMs` 1500 vs 本地 60（**origin 的 1500 是通过测试的版本，main 60 实际在当前机器上跑出 timeout 失败**）；`scripts/llm-gateway-dsh-shadow.ts`/`project.ts` 的 `parseGatewayCliArgs`/`extractGatewayKeyFromJson`/`resolveGatewayKeyWith`/`defaultDshPatchPath` 公共 helper 重构（hygiene 修复，功能等价；`project.spec` 15/15 两边都过；origin 的 `project.ts` 调用 `extractGatewayKeyFromJson(trimmed, sourceLabel, "dsh")` 保留了 dsh 优先）。

**本地 main 侧净新增（origin 没有、必须保留）**：
- `plugins/dsh-bots` 整条 R1/R2/S8b/S6/S7c/rc.1 线与 W5 searchStream（见 1.3）。
- `plugins/dsh-code-explainer` 整个插件（45 文件，`.agents/specs/2026-12-26-dsh-code-explainer-design.md`、`scripts/build` 相关）。
- `plugins/orca-matter-panel` 的 3 个本地提交（状态栏左对齐+`Mod+Alt+M`、linmo 工作区固定、`@matter/dsh-bots` Web profile 白名单——`worker.ts`/`orca-plugin.json`/tests/README）。
- `packages/llm/llm-gateway/src/commandcode-session.ts`（本地 `1b77351f`；**已核实 origin 也有同 blob**，不算 main 独有——`git diff --quiet main origin/main -- packages/llm/llm-gateway/src/commandcode-session.ts` 输出同）。
- `packages/client/ui-matter/src/client/detail/property-display.tsx`/`DetailPropertiesDisplaySetting.tsx`（75abd680/5d519a9b 简洁属性胶囊）；`views/members/BotDetailView.tsx`、`MemberRow.tsx`（ab7d570f 成员页 Bot 只读投影 P3）；`packages/api/document-controller/src/dto.ts` 等 `repoModifiedAt`（0fb2f2ee repo-docs mtime）；`packages/api/identity-controller`（0310ec4e 成员目录/详情聚合）——**逐文件核实：这些文件在 origin/main 与 main 上 blob 全部相同（SAME）**，即 origin 的 `a19b22fb` 已带入本地 12/24–25 的后半段提交，不是本地独有，因此不需要在合流时搬。
- 真正只在本地、origin 没有的 `packages`/非 dsh-bots 内容：逐 blob 核实 `main` tip 中不在 `origin/main` 任何历史 blob 里的非 audit、非 bot/explainer 文件共 **98 个**：`packages/agent` 24（agent-channel/worker/mcp 等两边 diverged，origin 为加固 superset）、`packages/client` 21（ui-agent-channel 15 本地化版被 origin 覆盖 + ui-matter 6 diverged）、`packages/api` 9、`plugins/orca-matter-panel` 8（main 更新，origin 为旧版）、`scripts` 8（agent-channel 加固本地版 + llm-gateway-dsh-* 本地写法）、`.agents` 10、`packages/pm` 4、`packages/storage` 4、`packages/llm` 3、`docs` 4、`packages/identity` 2、`CLAUDE.md` 1；其中真正本地独有且 origin 无对应新版的只有 `scripts/llm-gateway-dsh-project.ts`（61 行本地写法）和 `packages/agent/tool-project/src/operations.ts` 的 `health: on-track` 1 行；其余均为 origin 侧有更新 superset 或本地文档/规格（见 `diff-classification.txt` 与 §1.3 `dsh-bots` 逐块说明）。
### 1.5 去向建议表

| 改动块 | 建议归属 | 做法 |
|---|---|---|
| `plugins/dsh-bots`（本地 173 非 audit 文件 / R1/R2/S8b/rc.1/W5/W8） | **以本地 main 为准** | 直接保留本地；origin 那边无净新增可吸收（`worker-dsh.ts` origin 是删 exec-host 的旧版，不取）；`dsh-bots` 的 rc.1 pin/lock 本地已是超集 |
| `plugins/dsh-code-explainer`（本地 45 文件） | **以本地 main 为准** | 保留本地；origin 无此插件，合流时不删 |
| `plugins/orca-matter-panel` 8 文件 | **以本地 main 为准** | 保留本地（`eefe30e7`/`3aa8cbbf`/`3ef8fc25` 均 main 更新；origin 是 `a19b22fb` 旧版） |
| `dsh-mail` / `dsh-calendar` package.json/lock/测试 pin | **吸收 origin #194 的对应部分** | `git checkout origin/main -- plugins/dsh-mail plugins/dsh-calendar` 即可（本地只有旧 pin；`dsh-bots` 自身不取 origin） |
| `packages/client/ui-matter` 编辑器线 #189–#196（+ #191 updates.spec 一行） | **replay 到本地 main（可自动）** | 顺序 `git cherry-pick -x 92ddc2c9 2b46b212 596ba23e 3655d235 21c10de5 d169d021`（隔离实测 6 个全部 CLEAN；单独 pick #193/#190/#196 仅 README 冲突，可 `--ours` 保留本地 README） |
| `packages/client/ui-matter` origin 安全/修复类（`DocumentDeleteDialog` busyRef、`MatterCentralPage` deepLinkError、`ActivityMarkdown`/`activity.module.css` mdListItem、`locale.ts` `editorConflictReload`/`membersAgentCorner`、`MemberRow` i18n、`tests/central-page...`/`primitives-client.ts`） | **取 origin 版本**（两边都有改动且 origin 是 superset） | `git checkout origin/main -- <files>` 或纳入下一条包范围覆盖 |
| `packages/agent/*`（agent-channel、worker、mcp、tool-project）、`packages/api/*`（realtime、agent-channel-controller、document-controller、references-controller）、`packages/identity/auth-host`、`packages/pm/project`、`packages/storage/*`、`scripts/agent-channel`、`scripts/llm-gateway-dsh-*`、`.github/workflows/ci.yml`、`scripts/lib/repo-files.ts`、`scripts/coverage-exemptions.json`、`plugins/oc-dsh-web` | **取 origin 版本（origin 加固/新门禁/superset）** | 隔离实测：按 §2 方向 A「包范围吸收实测」的 31 路径 `git checkout origin/main -- ...` 后 120 文件 / 1114 tests 全绿。注意 `tool-project`：origin 去掉了 `draft.health` 字段并改测试，属可接受的产品语义变化（原 `on-track` 固定值本来就是误报）；若要保留本地语义则只取 `operations.ts`/spec 的回退（不推荐，与 origin 的 `#160` 修复相反）。`llm-gateway/package.json` version 0.0.0 与本地 0.1.0 无功能差异，二选一（建议取 origin 保持一致 + 补 LICENSE）；`admin.spec` 取 origin `1500`（修 main 现有失败）。 |
| `packages/llm/llm-gateway/src/commandcode-session.ts`、`packages/client/ui-matter` 的简洁属性/Bot 投影/成员页、`repoModifiedAt`、`identity-controller` 聚合端点 | **无需搬运（两边已同 blob）** | 已核实 SAME |
| `.agents/specs` 2 个旧设计文档、`docs/cookbook/deploy-llm-gateway.md`、`docs/subsystems/README.md`、`packages/llm/llm-balance/README.md` | **人工判断/以本地或合并文档为准** | 两边各自新增段落（本地加 bots/OpenRouter 段落；origin 是旧文本或无关段），建议按本地为主、人工合入 origin 新句（量小：1–5 行） |
| `audit-evidence-2026-12-27-dsh-0.4.0-rc.1`（48 文件） | **不搬 / PR #195 自留（或合流后统一放 audit 目录）** | origin 没有；本地已有 `audit-evidence-2026-12-27-dsh-0.4.0-rc.1-r2base`（21 文件）不同目录；两份不重名 |
| `pnpm-lock.yaml` | **以本地 main 为准（合流后用 `pnpm install --lockfile-only` 统一重新生成）** | #195 的 lock 是针对 origin 的基线解析的；合流后一次重生成 |

## 2. 试算两个方向的成本与可行性（隔离 worktree 实测）

### 方向 A：以本地 main 为开发主线，吸收 origin 净新增

- **cherry-pick 实测**（`/tmp/spike-dirA`，base `b45d1a29`）：
  - 92ddc2c9（#191）：CLEAN（1 文件 1 行；单独 pick 也 CLEAN）。**这条修掉了本地 main 当前 `packages/pm/project/tests/updates.spec.ts` 的 `UNIQUE constraint failed: activity.workspace_id, activity.uid` 失败**（隔离 worktree 在未 pick 前复现：1 failed / 2 passed；pick 后 3/3 通过）。
  - 2b46b212（#189 parse-markdown）：CLEAN（3 文件 +800/-38）。
  - 596ba23e（#192 slash-menu schema）：CLEAN（4 文件 +209/-7）。
  - 3655d235（#193 保存冲突 reload）：按序 CLEAN；单独 pick 冲突 `packages/client/ui-matter/README.md` 1 hunk。
  - 21c10de5（#190 generate-editor-vendor）：按序 CLEAN；单独 pick 冲突 README 1 hunk。
  - d169d021（#196 table 编辑）：按序 CLEAN；单独 pick 冲突 README（2 hunk）+ `tests/slash-command.spec.tsx` 1 hunk。
  - **顺序 pick 6 个提交（按 191→189→192→193→190→196）0 冲突**（因 #192 已在 main 写入 schema 单一事实源的基线，后续 #196 的测试增量没有冲突）。
- **包范围吸收实测**（同 worktree，reset 到 main 后按下列命令 `git checkout origin/main --` 共 31 个路径，staged **135 文件 / +9791 −1010**）：`packages/agent packages/api packages/client/ui-agent-channel packages/client/ui-matter packages/identity packages/pm packages/storage packages/llm/llm-gateway/LICENSE scripts/agent-channel scripts/lib/repo-files.ts scripts/coverage-exemptions.json plugins/oc-dsh-web .github/workflows/ci.yml plugins/dsh-mail plugins/dsh-calendar packages/client/ui-matter/scripts/generate-editor-vendor.mjs packages/client/ui-matter/src/client/editor/save-error.ts scripts/generate-editor-vendor.mjs scripts/verify-matter-two-machine.spec.ts scripts/agent-channel/host-shutdown.spec.ts scripts/agent-channel/worker-pat-keychain.spec.ts scripts/agent-channel/worker-pat-lock.spec.ts scripts/agent-channel/worker-pat-redact.spec.ts packages/agent/agent-channel/src/webhook-target.ts packages/agent/agent-channel-worker/src/terminate.ts`；剩余非 audit、非 bots/explainer 差异只剩本地 docs/orca-matter-panel/llm-gateway-dsh-* 等有意保留项。
- **测试实测**（隔离 worktree，未安装新依赖，仅 `ln -s` 复用主 worktree node_modules 并复制各包 node_modules；运行 `node packages/api/issue-controller/scripts/generate-typert.mjs` 生成控制器 Typert 产物后）：
  - `packages/client/ui-matter` + `ui-agent-channel` + `agent-channel` + `agent-channel-worker` + `agent/mcp` + `api/agent-channel-controller` + `api/realtime-controller` + `identity/auth-host` + `storage/storage-sqlite` + `storage/blocks` + `pm/project`：**120 文件 / 1114 tests 全通过**。
  - 与 PR #195 有用提交（`128bc4dd`/`ae36b745`/`0a4d1058`）同树再跑 `ui-workspace-hub` + `ui-matter` + `ui-agent-channel` + `storage/blocks` + `pm/project/tests/updates.spec.ts`：**91 文件 / 818 tests 全通过**。
- **本地 main 基线已有失败**（隔离 worktree 复现，确认不是 spike 引入）：`packages/pm/project/tests/updates.spec.ts`（#191 修）、`packages/llm/llm-gateway/tests/admin.spec.ts`（`expected {provider:'zai'} to match {available:false, reason:'network'}`，实际 `reason:'timeout'`；本地 `upstreamTimeoutMs:60` vs origin `1500`）、`packages/agent/agent-channel/tests/channel.spec.ts`（`expected 33 to be 31`，main 测试断言 `MATTER_SCHEMA_VERSION 31` 而 `schema.ts` 是 33；origin 已改成 33）、`ui-matter/tests/{apply,source}.spec.ts`（需先 `generate:typert`，否则 `Cannot find package @matter/issue-controller/remote` / `@matter/project-controller/remote`，两边在未生成时都会这样）；`packages/client/ui-gateway/tests/panel.spec.tsx` 在本地 main 与隔离 worktree 同样有 30 条 `Element type is invalid`（本地既存失败，与本分支无关，需另查）。
- **dsh-bots 测试**：本 spike worktree 没有安装 `plugins/dsh-bots/node_modules`（`ls plugins/dsh-bots/node_modules` 无），未在隔离 worktree 跑其 306 tests；但方向 A 不改 dsh-bots（仅保持本地 main 现状），对 dsh-bots 306 无影响；根门禁 `verify-md-wrap`/`verify-md-links` 在 spike worktree 已通过。
- **预计工作量**：核心 6 个编辑器/测试提交按序 cherry-pick + 31 路径覆盖核对 = **约 0.5–1 人日**；加上 `dsh-mail`/`dsh-calendar` pin、`.github/ci.yml`、`package.json`/`pnpm-lock` 统一重生成（`pnpm install --lockfile-only`）、根门禁 `pnpm run check-all` 在合流后跑通、`ui-gateway panel.spec` 既有失败（不属于本合流，但会挡门禁，需要先确认/豁免）和 `ui-matter` README 人工合并 = **总计约 2–3 人日**（1 个 worker 可完成；若把 `ui-gateway panel.spec` 既有失败单列，则合流本身 1–1.5 人日 + 既有失败另算）。
- **自动 vs 人工**：6 个 pick 自动（顺序固定即可 CLEAN）；`git checkout origin/main -- <31 路径>` 自动（机械）；**需人工的**：README 类 3–4 个（`ui-matter/README.md`、`docs/subsystems/README.md`、`docs/cookbook/deploy-llm-gateway.md`、`.agents/specs` 2 个旧设计文档）、`scripts/llm-gateway-dsh-shadow.ts`/`project.ts` 是否取 origin 重构（功能等价、取即可，但 `project.ts` 本地有 `agent==='dsh'` 优先逻辑的差异要保留 dsh 优先——origin 的 `extractGatewayKeyFromJson(text, sourceLabel, "dsh")` 已保留同等逻辑）、`tool-project` 的 `draft.health` 取舍、`llm-gateway/package.json` version、`pnpm-lock` 重生成、`audit-evidence` 归置。

### 方向 B：以 origin/main 为开发主线，把本地 main 净新增搬过去

- **按提交 cherry-pick 实测**（`/tmp/spike-dirB` + `/tmp/spike-b2`，base `origin/main` `d169d021`；本地 main 在 `67ae8762`（S7b，2026-12-26 04:03）之后的 28 个 commit，以及更早 12/24–12/25 的 ui-matter 成员页/Bot/简洁属性提交，逐个 reset origin 单测）：
  - 本地独有 **explainer** `4a858e44`（+63 文件 10435 行）、`9ee9c4ff`、`0ca180c5`：CLEAN（origin 完全无此插件）。
  - `eefe30e7`、`3ef8fc25`、`3aa8cbbf`（orca-matter-panel）：CLEAN（origin 在 `a19b22fb` 有旧版；三条均能直接叠）。
  - `b63be0f2`、`86e4d58a`（CLAUDE.md）等 docs：CLEAN（纯新增文档）。
  - dsh-bots：`7d81e84f`（S5b）CONFLICT 10 文件、`8c6052c8`（S6）在单提交重测中因「已存在同 blob」被判 EMPTY（其 25 文件里 24 个与 origin tip 相同，仅 `wake.ts` 不同，需顺序叠加时以 wake 的 1 处小改处理；`d99b2a3b` 同仅 wake 1 行差异）、`d76f7cf0` S8b CONFLICT 2、`1e19c57a` S6 UI CONFLICT 1、`fb4aa770` S7c CONFLICT 10、`a7ffa3b2` docs CONFLICT 1、`ea0ddaa8` CONFLICT 1、`febef4bd` CONFLICT 1、`c2cdc251`（R1）CONFLICT 1、`2c577940`（R2）CONFLICT 14、`b45d1a29`（rc.1）CONFLICT 8；`1bf0e564`（删除旧路径）CLEAN 149 行删除）。**原因是 origin 的 dsh-bots 是 `a19b22fb` 重建的 S0–S7b 旧树，文件骨架（SidebarRoot/client-entry/README/locale）与本地不同**；`7d81e84f`（S5b）25 文件中 12 个与 origin tip 相同、13 个不同（README/automations/config/domain/index/matter-channel-client/remote/constants/remote-types/tests）。
  - 本地 12/24–25 的 ui-matter 中段（`75abd680`、`7bd1d40a` 成员页 P0、`50c86260`、`2f4b45ed`、`0310ec4e`、`0fb2f2ee`）：多数 CONFLICT（2–12 文件）；`5d519a9b`（简洁属性横排胶囊）、`ab7d570f`（Bot 投影 P3）、`1b77351f`（commandcode session）在 origin 上 **EMPTY（内容已存在）**——说明 origin 的 `a19b22fb` 已带入这些提交，不需要搬。
- **机械覆盖实测**（`/tmp/spike-dirB`，`git checkout main -- <main 独有或 main 更新且 origin 没有的目录/路径>`）：`plugins/dsh-bots plugins/dsh-code-explainer plugins/orca-matter-panel docs/subsystems/bots.md docs/persistence-changes/... docs/subsystems/README.md .agents CLAUDE.md packages/llm/llm-gateway/package.json` → staged **372 文件 +70204/-1223**（含 202 audit-only 文件；非 audit 约 169 文件 / +33293 −1371）。准确「必须搬」集合（main-only 102 + main-superset 62 + 3 个 main-newer 分歧文件）= **166 文件 / +33231 −1224**，其中 `plugins/dsh-bots` 99 文件约 2 万行、`dsh-code-explainer` 45 文件 9830 行、`.agents` 8、orca-matter-panel 8、docs 3、CLAUDE.md 1。
- **预计工作量**：机械覆盖 166 文件脚本化只要 0.5 人日，但**覆盖 `plugins/dsh-bots` 会覆盖掉 origin 的 `#194` pin/lock（需重放 `dsh-bots` 的 rc.1 pin 与 `package.test.ts` 断言、`dsh-mail`/`dsh-calendar` 保留原 #194）并把 `CreateBotDialog` 从 `shell/` 移回 `workspace/`（origin 的 `src/client/index.tsx`/`shell/SidebarRoot.tsx` 是旧版无 R2/rc.1/W5，需整目录覆盖后它们由本地版本替代，而本地 `index.tsx` 依赖本地 `tools.ts`/`preset-tools`/`exec-host` 等所有本地文件，覆盖整目录后能自洽）**；之后要修 origin 独有的 `dsh-bots` 无关差异（origin 3 个 `plugin/dsh-bots` 文件只有 `CreateBotDialog` 位置差异、`worker-dsh.ts` 版本、`package.json`/lock，其中 `worker-dsh`/`package`/`lock` 取本地即可）。真正风险：覆盖后 origin 基线的 `packages/client/ui-matter` 编辑器线文件（#189–#196）与新 dsh-bots 无交叉（不同包），但 `.agents/specs` 两个旧文档和 `docs/subsystems/README.md` 里 bots 链接需要人工；另外 origin 的 `pnpm-lock.yaml` 要按本地 packages 重解析（本地 `pnpm-lock.yaml` 与 origin **同 blob**? 实测 `git diff --quiet main origin/main -- pnpm-lock.yaml` 无输出 → 两边 tip 同锁；但 #195 改过锁）。**预计 4–6 人日**（1 个 worker 2–3 天做 dsh-bots 覆盖 + 重放 pin + 全量门禁，另加回归排查），且会让正在 R3 的本地 main 线停下来或产生双写。
- **自动 vs 人工**：`git checkout main -- <166 路径>` 自动；`plugins/dsh-bots` 整目录取 main 后 pin 与 lock 自然来自本地版本（不需要再重放 `#194`），`dsh-mail`/`dsh-calendar` 不覆盖则保留 origin #194（直接取自 origin 即可）；需人工：`pnpm-lock` 重生成、根门禁、`.agents` 文档合并、`.agents/specs` 2 篇旧设计文档和 `docs/subsystems/README.md` 链接核对、`CreateBotDialog` 路径引用 eye-check（本地 `client/index.tsx` 已指向 `workspace/`），以及确认 `plugins/orca-matter-panel` 取 main 版后 origin 侧残留旧版的 `worker.ts` 无额外依赖差异。

### 方向 C：双线并存/只做镜像

- 不可行。origin 独有且本地没有的**安全/加固修复**（`webhook-target.ts` 私网校验、`terminate.ts`、`frameVisible`、`oidc` 流式上限、`worker-pat-lock/redact/keychain`、`host-shutdown`、`projectTrashed`、`deleteForScope/deleteForEntity`、v14/v31 迁移测试、`dsh-mail`/`dsh-calendar` rc.1 pin、`oc-dsh-web` 手动打开）不是重复内容，丢掉会有安全和兼容回归；本地独有且 origin 没有的 **dsh-bots R1/R2/rc.1/Exec-host/explainer** 是整条在研线，镜像到 origin 等于做完方向 B。双线还会持续把同一批代码分叉（当前 91.5% 同 blob 的代价已经显现：151 冲突路径）。

### 推荐方向 + 理由 + 第一步

**推荐方向 A**：本地 `main` 继续当开发主线（R3 在跑、R3–R6 在基线上），把 origin 的净新增（7 个提交：`#191/#189/#192/#193/#190/#196` + `#194` 的 `dsh-mail`/`dsh-calendar` 部分 + 上文 1.4 origin 加固文件）以「按序 cherry-pick + `checkout origin/main -- <31 路径>`」吸收进本地 main。理由：① 实测 6 个提交按序 0 冲突、31 路径覆盖 135 文件后 120 文件 1114 tests 全绿；② 非 audit 差异中，main 独有的净内容（`plugins/dsh-bots` +19888 行、`plugins/dsh-code-explainer` +9830 行、`plugins/orca-matter-panel` +560 行、`.agents` 规格等，方向 B 需搬 166 文件 / +33231 −1224）远大于 origin 独有的净内容（方向 A 要吸收的 135 文件 / +9791 −1010，且其中大量是 main 已存在旧版的 superset 替换）；把小的搬到大的一侧成本低约 2 倍；③ 不打断 R3。

**第一步（1–3 个 worker 任务，全在本地主线分支上做，不在 origin）**：
1. `W-A1`：在基于本地 main 的新 worktree/临时分支顺序 `git cherry-pick -x 92ddc2c9 2b46b212 596ba23e 3655d235 21c10de5 d169d021`（CLEAN 预期），跑 `packages/storage/blocks` + `pm/project/tests/updates.spec.ts` + `ui-matter` 相关测试（`generate:typert` 后），确认 README 无冲突、docs 更新按需；提交一个 PR 到本地 main 分支线（或等老板指定分支）。
2. `W-A2`：按 §2 方向 A 的 31 路径清单 `git checkout origin/main -- ...`（含 `packages/agent packages/api packages/client/ui-agent-channel packages/client/ui-matter packages/identity packages/pm packages/storage scripts/agent-channel scripts/lib/repo-files.ts scripts/coverage-exemptions.json plugins/oc-dsh-web .github/workflows/ci.yml plugins/dsh-mail plugins/dsh-calendar` 及 22 个 origin-only 新增文件），跑 `pnpm run typecheck:packages` + 上文 120 文件测试 + 根 `verify-md-wrap/links`；人工处理 `ui-matter/README.md`、`docs/cookbook/deploy-llm-gateway.md`、`docs/subsystems/README.md`、`.agents/specs` 2 个旧文档和 `tool-project draft.health` 取舍。
3. `W-A3`：`pnpm install --lockfile-only` 重生成 `pnpm-lock.yaml`；把 `pnpm run check-all`（或至少 `check:docs` + `typecheck:packages` + `test:llm`）跑通；对已知基线失败 `ui-gateway panel.spec`（`Element type is invalid`）先记录/另开 issue；PR #195 的 `ui-workspace-hub searchStream` 与 `0a4d1058` 证据可作为 W-A2 的一部分或紧随合流后 cherry-pick（实测 3 个提交 CLEAN、671 tests 过）。

**取舍点**（若老板更看重 `origin/main` 作为 GitHub 上唯一主线/CI 基线的治理，则只能走方向 B，需接受 4–6 人日、dsh-bots 整树覆盖与 R3 停顿；两方向成本**不相近**：A 约 2–3 人日 vs B 约 4–6 人日且 B 要搬的内容是 A 的 ~4 倍）。

## 3. PR #195 怎么办（只读分析）

- **当前 head 已不是任务描述的旧状态**：任务里说 #195 含 `SidebarRoot.tsx` `collapsed` 与 `client-shell.test.tsx` 两处；实测 PR #195 的 head `d599e136`（`git log -1` 2026-12-27 21:00:46 +0800，消息「chore(dsh-bots): 从 #195 移除 dsh-bots collapsed 改动（与本地 main W8 同一改法，dsh-bots 侧以本地 main 为准）」）**已经删掉这两处**，`git diff --name-status origin/main d599e136 -- plugins/dsh-bots | grep -v audit-evidence` 为空。旧 head `6b349c8f` 确实与本地 `b45d1a29` 同改法：旧 #195 的 `SidebarRoot.tsx` 加 `collapsed: collapsed`（注释「added `collapsed`」）、`client-shell.test.tsx` 加 1 条 `assert.equal(workspaces?.owner.collapsed, false)`；本地 `b45d1a29` 同一处加 `collapsed: collapsed`（注释「added required `collapsed`」），测试加 3 行（wide false/collapsed false、collapse 后 true、cold true）。两处同一行只差注释文字（`added` vs `added required`），**若旧 head 与本地 main 合并会在 `plugins/dsh-bots/src/client/shell/SidebarRoot.tsx` 与 `test/client-shell.test.tsx` 两个文件同一 hunk 冲突**（`merge-tree main 6b349c8f` 实测两文件 CONFLICT(add/add 或 content)）。现在 head 已删，**该冲突已不存在**，且 `b45d1a29` 的 W8 断言仍在本地 main 完整保留。
- **#195 现在的剩余内容**（`git diff --name-only origin/main d599e136`，81 文件）：
  - 48 个 `audit-evidence-2026-12-27-dsh-0.4.0-rc.1/` 证据文件（目录名与本地 `audit-evidence-2026-12-27-dsh-0.4.0-rc.1-r2base/` 不同；仅 2 个文件名相同，不重名目录，互不覆盖）。
  - 33 个非 audit：`docs/dependency-catalog.md`、26 个 `package.json`（`dsh` 范围 `>=0.3.0-rc.3 <0.5.0`、`cordis ~4.3.0`、devDeps `0.4.0-rc.1` 等）、`pnpm-lock.yaml`、`packages/client/ui-workspace-hub` 5 文件（`runtime.ts` 的 `searchStream` 优先 + alpha.1 `sessions.search` 回退、`HomePage.tsx` archived scope 透传 + available 显示、`types.ts` 的 `SessionSearchArchivedScope`、`tests/apply.spec.ts` 2 条新测试、`native-actions.interactive.spec.tsx` 1 行）+ `ui-matter/package.json` 的 `@deepseek-ai/dsh-client-ui-primitives` 0.3.0-rc.4→0.4.0-rc.1。
- **与本地 main 的重复/关系核实**：
  - **`ui-workspace-hub` 的 `searchStream` 在本地 main 不存在**：`git grep searchStream main -- packages/client/ui-workspace-hub` 无结果；本地 main 的 `runtime.ts` 仍是 `sessions.search` 单次（`searchSessions: async (query, signal) => ... ctx.sessions.search(...)`），主 main 的 `dsh-bots` 客户端 `plugins/dsh-bots/src/client/index.tsx` 有 `searchStream` 双分支（`searchStream` 5 处）但那是 dsh-bots 自绘壳，不是 `ui-workspace-hub`。即 PR #195 的 `ui-workspace-hub searchStream` 是**本地 main 没有的净新增**（W4 的真实落点）。
  - #195 的 26 个 `package.json` 与 `docs/dependency-catalog.md`、`pnpm-lock.yaml`：本地 main 的对应文件与 `origin/main` 同 blob（`git diff --quiet main origin/main -- <package.json>` 无输出），所以 #195 相对 main 是「origin 基线 + 范围 bump」；**取 #195 会把 26 个工作区包的 DSH 范围 bump 到 rc.1（本地目前是 0.3.0-rc.3 / ~4.2.0 / alpha.1 混用）**，是真实价值，但 `pnpm-lock` 在 main 上重新解析后与 #195 的 lock 不会逐字一致。
  - #195 的 48 个 rc.1 证据目录：本地没有同名目录（本地是 `-r2base` 21 文件），不重复；若合流到本地 main 需决定保留两份还是一份（建议两份都不删，或仅保留一份目录名，避免两个 audit 证据目录并存增加仓库体积——两者共 69 文件/多 MB）。
- **建议**：
  1. **#195 不需要再改 dsh-bots 两行**（已删）；如果要改，最多是把 `d599e136` 之后不再需要动作。
  2. **现在先不合 #195 到 origin/main**：等方向 A 合流落地后，把 #195 的三个非-evidence 提交（`128bc4dd` searchStream、`ae36b745` W7 范围、`0a4d1058` 证据）以 cherry-pick 到本地 main 或（若老板选 B）合到 origin 主线；隔离实测这三个 cherry-pick 到本地 main **全部 CLEAN**（`ui-workspace-hub` + 相关测试 83 文件/671 通过；`pnpm-lock` 在 cherry-pick 后与 origin 不同，需在合流后统一重生成）。
  3. 若老板要求现在先合 #195 到 origin/main：安全（无 dsh-bots 冲突，`mergeable: MERGEABLE`，CI ubuntu 过/macOS pending），但它会给 main↔origin 的合流新增 **12 个冲突路径**（`pnpm-lock.yaml`、10 个 `package.json`、`docs/dependency-catalog.md`；`merge-tree main d599e136` 163 vs `main origin/main` 151），让后续方向 A 需要额外解这 12 个 lock/包冲突。**结论：不推荐现在合**；若合，合后要紧接着在合流时以本地/重生成 lock 为准。
  4. 对两条线分叉的影响：合了 #195 后，origin 的 `ui-workspace-hub` 有 `searchStream`、工作区包范围对齐 rc.1；本地 main 的 `dsh-bots` 已有 rc.1 pin（`dsh-bots` 自身）但 `dsh-mail`/`dsh-calendar` 仍 alpha.1 旧范围；#195 的 dsh-bots 代码已删所以**不再与本地 `b45d1a29` 同 hunk 冲突**（旧 head 会，现 head 不会；`git merge-tree main origin/main` 中 dsh-bots 56 个冲突路径不因 #195 变化）。

## 4. 可复现命令（摘要）

```sh
git merge-base main origin/main                     # aabc2109
git rev-list --left-right --count main...origin/main # 249 18
git diff --shortstat main origin/main               # 513 files, +11148 -71191（含 audit）
python3 plugins/dsh-bots/audit-evidence-2026-12-27-convergence-spike/collect-stats.py
git merge-tree --write-tree --name-only --messages main origin/main   # 151 paths / 152 CONFLICT (128 add/add + 24 content)
# 方向 A 试验（隔离 /tmp worktree）
git worktree add --detach /tmp/spike-dirA main
git -C /tmp/spike-dirA cherry-pick -x 92ddc2c9 2b46b212 596ba23e 3655d235 21c10de5 d169d021   # 6 个 CLEAN
git -C /tmp/spike-dirA checkout origin/main -- packages/agent packages/api packages/client/ui-agent-channel packages/client/ui-matter packages/identity packages/pm packages/storage packages/llm/llm-gateway/LICENSE scripts/agent-channel scripts/lib/repo-files.ts scripts/coverage-exemptions.json plugins/oc-dsh-web .github/workflows/ci.yml plugins/dsh-mail plugins/dsh-calendar packages/client/ui-matter/scripts/generate-editor-vendor.mjs packages/client/ui-matter/src/client/editor/save-error.ts scripts/generate-editor-vendor.mjs scripts/verify-matter-two-machine.spec.ts scripts/agent-channel/host-shutdown.spec.ts scripts/agent-channel/worker-pat-keychain.spec.ts scripts/agent-channel/worker-pat-lock.spec.ts scripts/agent-channel/worker-pat-redact.spec.ts packages/agent/agent-channel/src/webhook-target.ts packages/agent/agent-channel-worker/src/terminate.ts
# 方向 B 试验（隔离 /tmp worktree）
git worktree add --detach /tmp/spike-dirB origin/main
# 单提交 cherry-pick 见 audit-evidence-2026-12-27-convergence-spike/experiment-log.txt
# PR #195
git log -1 origin/Ding1977/dsh-0-4-0-rc1-workspace     # d599e136（已删 dsh-bots 两处）
git diff --name-status origin/main d599e136 -- plugins/dsh-bots | grep -v audit-evidence  # 空
git merge-tree --write-tree --name-only --messages main d599e136  # 163 paths / 164 CONFLICT
```

## 5. 限制与未做

- 隔离 worktree 未安装新依赖（复用主 worktree 的 `node_modules`、复制各包 `node_modules`；未跑 `pnpm install`），因此 `pnpm-lock.yaml` 重生成、根 `check-all`/`typecheck:packages` 全量门禁未在隔离树跑；这些留作 W-A2/W-A3。
- 未在隔离 worktree 跑 `plugins/dsh-bots` 的 306 tests（本 spike worktree 无 `plugins/dsh-bots/node_modules`）；方向 A 不改该插件，其状态由本地 main 既有 `b45d1a29` 报告保证。
- 本地 main 既有失败（`ui-gateway panel.spec` 30 条 `Element type is invalid`、`channel.spec` schema 31 断言、`admin.spec` 超时）在隔离树复现；其中 `channel.spec`/`admin.spec` 在吸收 origin 对应文件后消失（120 文件 1114 tests 全绿），`ui-gateway panel.spec` 在吸收前后均失败（与本次合流无关，需另查）。
- 未修改任何源码、未提交临时分支到原仓库（临时 worktree `/tmp/spike-dirA`、`/tmp/spike-dirB`、`/tmp/spike-b2`、`/tmp/spike-a3`、`/tmp/spike-combined`、`/tmp/spike-recheck`、`/tmp/spike-origin-check` 已全部 `git worktree remove --force` 清理；只保留本报告与 evidence 目录并待你提交）。
