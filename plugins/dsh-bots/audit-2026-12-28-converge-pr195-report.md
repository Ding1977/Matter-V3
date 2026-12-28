# PR #195 非 dsh-bots 三提交合流收尾报告（2026-12-28）

> 范围：按 2026-12-27 老板拍板方向 A（item 130/131/134）在 worktree `eagleray`（分支 `Ding1977/converge-pr195`，基于本地 `main` `1c195be1`）把 PR #195（`Ding1977/dsh-0-4-0-rc1-workspace`，head `d599e136`）的三个非 dsh-bots 提交 `128bc4dd`、`ae36b745`、`0a4d1058` cherry-pick 到合流后的 `main`。未 push、未建 PR、未改 PR #195、未改本地 `main`、未碰主 worktree 在途改动与 vela/其他 worktree、未碰 `~/.dsh`/凭据/真实模型。证据见 [audit-evidence-2026-12-28-converge-pr195](audit-evidence-2026-12-28-converge-pr195/)。

基线：本地 `main` = `1c195be1`（开工时 `git rev-parse main` 确认，运行中未前进）。`origin/main` = `223082fb`（#197 callout，合流已吸收）。

## 结论摘要

| 项 | 结果 | 关键数字 |
|---|---|---|
| 3 个 cherry-pick（`-x`） | **全部 CLEAN，0 冲突、0 手工编辑** | `2d026c33`（128bc4dd）、`bd75e8a8`（ae36b745）、`8aa84fff`（0a4d1058） |
| 自动合并（非冲突 hunk） | 2 处：`packages/client/ui-matter/package.json`、`pnpm-lock.yaml` | 合流字段（`src/client/locale.ts`、`generate:vendor`、`@matter/events` lock 行）全部保留 |
| lock | `pnpm install --lockfile-only` 在 pick 后运行成功、**无 diff**；`--frozen-lockfile` 校验通过 | 相对 main `+324 −505 pnpm-lock.yaml` |
| catalog 再生 | `docs/dependency-catalog.md`、`docs/module-graph.md` 用仓库生成器 `--write` 再生 1 行 | 基线既有 stale（main 上`verify-dependency-catalog`/`verify-module-graph` 已失败），非本轮引入 |
| 测试 | `vitest run packages/client/ui-workspace-hub packages/client/ui-matter`：**72 文件 / 645 tests 全绿**（workspace-hub 8 文件 / 54 tests，含新增 rc.1 搜索单测） | 见 §3 |
| 类型 | 根 `typecheck` 绿；`typecheck:packages` 绿（先 `pnpm --filter @matter/ui-llm build` 与 `node scripts/generate-typert.mjs` 生成被依赖 `lib/`，均 gitignore） | 见 §3 |
| dsh-bots | 本 worktree `npm ci` + `npm run check`：**278/278**（build + typecheck + test）；`plugins/dsh-bots` 非证据目录文件相对 main **零改动** | 见 §3 |
| 改动范围 | `git diff 1c195be1 HEAD`：pick 3 个 = 81 文件（+3249 −617：48 A + 33 M）；另加本报告 + 证据目录 19 文件 | 见 §4 |
| 未带入 | `635acf5a`、`1d939fbe`、merge commits `6b349c8f`/`4ed830be` 及 dsh-bots 两处自删文件均**未** cherry-pick | — |

## 1. cherry-pick 结果

命令（worktree `eagleray`，`Ding1977/converge-pr195` 基于 `1c195be1`）：

```sh
git cherry-pick -x 128bc4dd ae36b745 0a4d1058   # 实际按序逐个执行，日志见证据
```

| # | PR #195 提交 | pick 后 sha | 结果 | 文件 |
|---|---|---|---|---|
| 1 | `128bc4dd` feat(ui-workspace-hub): 会话搜索迁移到 DSH 0.4.0-rc.1 searchStream（保留 alpha.1 回退） | `2d026c33` | CLEAN | 5 文件 +145 −14 |
| 2 | `ae36b745` chore(dsh): 工作区包 DSH 0.4.0-rc.1 pin/范围对齐（W7） | `bd75e8a8` | CLEAN（`ui-matter/package.json`、`pnpm-lock.yaml` 自动合并） | 28 文件 +422 −603 |
| 3 | `0a4d1058` docs(dsh-bots): 新增 DSH 0.4.0-rc.1 隔离验收证据与报告 | `8aa84fff` | CLEAN | 48 文件 +2682 |

日志：[01-pick-128bc4dd.txt](audit-evidence-2026-12-28-converge-pr195/01-pick-128bc4dd.txt)、[02-pick-ae36b745.txt](audit-evidence-2026-12-28-converge-pr195/02-pick-ae36b745.txt)、[03-pick-0a4d1058.txt](audit-evidence-2026-12-28-converge-pr195/03-pick-0a4d1058.txt)。

### 1.1 冲突与语义合并核验

- `128bc4dd`：开工前核实本地 main 的 `packages/client/ui-workspace-hub` 与 `128bc4dd~1`（其父提交）**逐字节相同**（`git diff 1c195be1 128bc4dd~1 -- packages/client/ui-workspace-hub` 为空），main 上无 `searchStream`；故为全量新增、CLEAN。`HomePage.tsx` 的 `archivedFilter` 映射与 `runtime.searchSessions(query, signal, archived)` 双分支（`typeof sessions.searchStream === "function"` 优先，否则旧 `sessions.search`）均落盘。
- `ae36b745`：`ae36b745~1` 与 main 在 26 个 `package.json` 中仅 `packages/client/ui-matter/package.json` 有差（main 多了 `files: "src/client/locale.ts"` 与 `scripts.generate:vendor`，来自合流/PR-4/#190）；git 自动合并保留这两项，仅 `@deepseek-ai/dsh-client-ui-primitives` 从 `0.3.0-rc.4` → `0.4.0-rc.1`。其余 25 包相对 main 完全相同，pick 直接应用（`engines.dsh <0.5.0`、`peerDependencies` `<0.5.0`、`cordis ~4.3.0`、DSH devDeps `0.4.0-rc.1`），根 `dsh-typert-generator 0.3.0-rc.2` 保留。`packages/pm/issue/package.json`（`@matter/events` 依赖）与 `packages/api/issue-controller`、`packages/api/matter-server` 等 R3 相关文件不在 #195 改动中，未被触碰。
- `docs/dependency-catalog.md`：pick 后 `verify-dependency-catalog` 报 stale，差 1 行（`@matter/issue` 行缺 `@matter/events`）。**核实基线既有**：在 `1c195be1` 等价的 worktree `undine` 上同脚本同样报 stale（main 的 `packages/pm/issue/package.json` 已加 `@matter/events`，但 catalog 未重生成）；因此用仓库生成器 `tsx scripts/verify-dependency-catalog.ts --write` 重生成（[17-catalog-regenerated.patch](audit-evidence-2026-12-28-converge-pr195/17-catalog-regenerated.patch)），同时把同因 stale 的 `docs/module-graph.md` 用 `tsx scripts/verify-module-graph.ts --write` 重生成 1 行（`_matter_issue --> _matter_events`）。这是本分支唯一 2 个非 pick 内容改动（随本 docs commit 落盘）。
- `pnpm-lock.yaml`：#195 的 lock（基于旧 origin `d169d021`）自动合并到 main 后经 `pnpm install --lockfile-only` 复核**无进一步 diff**；[15-lock-diff-main-to-pick2.patch](audit-evidence-2026-12-28-converge-pr195/15-lock-diff-main-to-pick2.patch) 与 [16-lock-numstat.txt](audit-evidence-2026-12-28-converge-pr195/16-lock-numstat.txt)：相对 main `+324 −505`；`cordis@4.3.0`、`dsh-*@0.4.0-rc.1` 已解析，`packages/pm/issue` importer 的 `@matter/events` 链接保留。`pnpm install --lockfile-only --frozen-lockfile` 通过（61 workspace projects）。
- `0a4d1058`：本地 main 无 `plugins/dsh-bots/audit-evidence-2026-12-27-dsh-0.4.0-rc.1/`，全量新增 CLEAN。报告 `report-dsh-0.4.0-rc.1-verification.md` 无 markdown 链接、未发现断链，未改一字。该目录当日验收基线为旧 `d99b2a3b` 且 dsh-bots 侧已按本地 main 为准（见 §5）。

## 2. 排除项确认

未 pick：`635acf5a`（dsh-bots 硬阻断修复+pin，已由本地 `b45d1a29` 覆盖）、`1d939fbe`（dsh-bots collapsed，已由 `b45d1a29` 覆盖）、merge commits `6b349c8f`/`4ed830be`、PR #195 中 vela 自删的 `plugins/dsh-bots/src/.../SidebarRoot.tsx` 与 `client-shell.test.tsx`（本地 main 版为准）。`git diff --name-status 1c195be1 HEAD -- plugins/dsh-bots | grep -v 'audit-evidence-2026-12-27-dsh-0.4.0-rc.1/'` 为空。

## 3. 验证（worktree 内实跑）

环境：worktree `eagleray` 自带 `node_modules`（pnpm 10.34.9，node 24.13.1）；入库前 `node scripts/generate-typert.mjs`（写 10 artifact，gitignore）与 `pnpm --filter @matter/ui-llm build`（gitignore）用于满足包间 lib 依赖。

| 验证项 | 结果 | 关键数字/说明 |
|---|---|---|
| `pnpm install --lockfile-only` | ✓ 无 diff | [04-pnpm-install-lockfile-only.txt](audit-evidence-2026-12-28-converge-pr195/04-pnpm-install-lockfile-only.txt) |
| `pnpm exec vitest run packages/client/ui-workspace-hub packages/client/ui-matter` | ✓ **72 文件 / 645 tests** | 初次因缺 `lib/typert.remote-client.js` 2 个 ui-matter suite 失败；`generate-typert` 后全绿。ui-workspace-hub 单跑 8 文件 / 54 tests（含新增 2 条 rc.1 searchStream 单测与 native-actions `"exclude"` 断言）。[06-vitest-ui-workspace-hub-ui-matter.txt](audit-evidence-2026-12-28-converge-pr195/06-vitest-ui-workspace-hub-ui-matter.txt) |
| `pnpm run typecheck` | ✓ exit 0 | [07-typecheck-root.txt](audit-evidence-2026-12-28-converge-pr195/07-typecheck-root.txt) |
| `pnpm run typecheck:packages` | ✓ exit 0（先 `pnpm --filter @matter/ui-llm build`） | 首次仅 `llm-e2e` 4 条 `Cannot find module '@matter/ui-llm'`（缺 lib 产物），构建后 0 error。[08-typecheck-packages.txt](audit-evidence-2026-12-28-converge-pr195/08-typecheck-packages.txt) |
| `pnpm run catalogs` | ✓ exit 0 | catalog 再生后 `dependency-catalog` 与 `module-graph` 绿；其余 lane 因 `runtime/catalogs/ absent` skip。[10-catalogs.txt](audit-evidence-2026-12-28-converge-pr195/10-catalogs.txt) |
| `pnpm run check:docs` | ✗ 仅 `doc-refs` **34 条**（基线既有） | 全部来自 `.agents/specs/2026-12-26-matter-bots-native-redesign.md`；在 `1c195be1` 等价 worktree `undine` 复跑同为 34 条；其余 9 个 doc gate 全绿，无新增。[09-check-docs.txt](audit-evidence-2026-12-28-converge-pr195/09-check-docs.txt) |
| `PACKAGES_ROOT=plugins pnpm exec tsx scripts/verify-client-ui-i18n.ts` | ✗ **26 条**（基线既有） | 全部在 `plugins/dsh-code-explainer`（23）与 `plugins/dsh-mail`（3）未改文件；本轮未改 i18n。[11-i18n-plugins.txt](audit-evidence-2026-12-28-converge-pr195/11-i18n-plugins.txt)。根默认检查 `ok`（[12-i18n-root.txt](audit-evidence-2026-12-28-converge-pr195/12-i18n-root.txt)） |
| `cd plugins/dsh-bots && npm ci --registry https://registry.npmjs.org --prefer-offline --cache /tmp/dsh-bots-rc1-npm-cache` + `npm run check` | ✓ **278/278 tests**，build + typecheck 过 | [13-dsh-bots-npm-ci.txt](audit-evidence-2026-12-28-converge-pr195/13-dsh-bots-npm-ci.txt)、[14-dsh-bots-check.txt](audit-evidence-2026-12-28-converge-pr195/14-dsh-bots-check.txt)；验证后已删该 worktree 的 `plugins/dsh-bots/node_modules`（gitignore，未入库） |

## 4. 提交与文件统计

分支 `Ding1977/converge-pr195`（基于 `main` `1c195be1`）：

```
<docs commit>  docs(dsh-bots): PR #195 合流收尾报告与证据（converge-pr195）  ← 本报告；见下"取 sha 方法"
8aa84fff        docs(dsh-bots): 新增 DSH 0.4.0-rc.1 隔离验收证据与报告（不覆盖旧 alpha.1 证据）
bd75e8a8        chore(dsh): 工作区包 DSH 0.4.0-rc.1 pin/范围对齐（W7）
2d026c33        feat(ui-workspace-hub): 会话搜索迁移到 DSH 0.4.0-rc.1 searchStream（保留 alpha.1 回退）
1c195be1        docs(dsh-bots): 补全方向 A 报告最终统计（160 文件 / 提交 sha）
```

docs commit 的 sha 在写入本报告时尚未存在（报告本身是该 commit 内容，无法自引用）；取法：`git log --format='%H %s' -1`（或 `git rev-parse HEAD`）。

`git diff --name-status 1c195be1 8aa84fff`（pick 后、docs commit 前）见 [18-changed-files.txt](audit-evidence-2026-12-28-converge-pr195/18-changed-files.txt)：81 文件（48 A / 33 M），+3249 −617。另 docs commit（`git show --stat HEAD`）22 文件 +2824 −1（含修正后追加的 2 行）：本报告 + 证据目录 19 文件 + `docs/dependency-catalog.md`、`docs/module-graph.md` 2 处再生（-1 为 catalog 中 `@matter/issue` 行）。分支总计 `git diff 1c195be1 HEAD --shortstat`：102 文件 +6073 −618。未 push、未建 PR。

## 5. 遗留与基线既有问题（未修）

- 基线既有：`check:docs` 的 `doc-refs` 34 条（`.agents/specs/2026-12-26-matter-bots-native-redesign.md`）；`PACKAGES_ROOT=plugins` i18n 26 条（dsh-code-explainer 23 + dsh-mail 3）；main 上 `docs/dependency-catalog.md`/`docs/module-graph.md` 对 `@matter/issue → @matter/events` 已 stale（本分支用生成器再生，未改生成器/依赖）。
- dsh-bots 文档侧 `plugins/dsh-bots/README.md` 等仍写 alpha.1（#195 验收报告 W9 P2 未做，按约束未顺手改）。
- 本地 `main` 未前进（仍 `1c195be1`），下一步由协调者决定是否把本分支（`2d026c33..` + docs commit）并入 `main` 或开 PR；PR #195 未关未改。
- `plugins/dsh-bots/audit-evidence-2026-12-27-dsh-0.4.0-rc.1/` 内报告基于旧基线 `d99b2a3b`，其中 S1/S5 引用的 dsh-bots 代码路径/测试数以本地 main 版为准（按任务约束未改报告）。
