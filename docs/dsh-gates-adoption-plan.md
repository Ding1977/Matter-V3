# DSH 门禁体系调研与引入计划

> **状态**：工作计划（2026-12-10），不是现行规范。执行完成后，耐久决策进 Agent Notes，命令与现行规则进 `docs/development.md`。 **调研对象**：`deepseek-ai/deepseek-harness`，tag `v0.2.3-alpha.4`（2026-12-05，`dsh 0.2.3-alpha.4`），本地稀疏副本 `~/dsh-src`。 **调研范围**：`scripts/`（429 个文件）、`.github/workflows/`（38 个）、`package.json`（221 个 scripts）、`docs/development.md`、DSH [`testing.md`](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/testing.md)、`scripts/AGENTS.md`、`.jscpd.json`、`.oxlintrc.json`、`vitest.config.ts`。

---

## 1. 摘要

DSH 的门禁不是一组零散脚本，而是**一个调度器 + 一张门禁图 + 多档聚合**：

- **101 个门禁 ID**，由 `scripts/run-gates.ts`（1,930 行）统一编排。
- **24 个聚合模式**：`doc-sync`、`doc-quick`、`hygiene`、`check-all`、`ci-primary`、`ci-static`、`ci-coverage`、`ci-build`、`ci-consumers`、`ci-bench`、`ci-snapshot`、`ci-web-snapshot-prebuilt`、`ci-windows-*` 等。
- **57 个 `verify-*.ts` 实现**（14,312 行）+ **40 个同名 `.spec.ts` 自测**（9,481 行）；另有 **29 个 `gen-*.ts` 生成器**（12,339 行）以 `--check` 形式进入门禁。
- **43 个门禁**组成完整 `doc-sync`；其中标 `quick: true` 的子集组成免构建的 `doc-quick`（`test:docs`）。
- CI 侧：`ci.yml` 13 个 job，按 static / coverage shard / lint / bench / build / consumers / web snapshot / node compat 分 lane；`ci-master.yml` 跑 `ci-primary` 与 Windows 全量。

**对本仓的结论**：可以引入“全套体系”，但必须分波次。逐 ID 对照见[DSH 门禁 ID 映射](dsh-gate-parity.md)。仓库仍没有 `packages/`、`apps/`、网站或 i18n 术语表；`tsconfig`、Vitest 与 CI 目前只覆盖 `scripts/` 与 fixture 语料。直接拷贝 57 个校验器，绝大多数会因缺少被检对象而变成恒绿或恒红。正确顺序是：**先调度器与文档门禁，后代码卫生，再包/架构，最后生成目录与测试矩阵**。

---

## 2. DSH 门禁体系解剖

### 2.1 单一调度器

`scripts/run-gates.ts` 负责：

- 模式到门禁图的映射：`gatesForMode(mode)`（`:321` 起）。
- 依赖元数据：`needs`（成功后启动）与 `after`（无论结果都等它结束）。
- 并发控制：`DSH_GATE_CONCURRENCY`（默认本机 12，文档/`check:all` 最多 8）。
- 失败语义：`DSH_GATE_FAIL_FAST=1` 首次失败即停；否则失败只跳过依赖它的门禁，独立错误全部报告。
- 进程诊断：超时、信号、退出码、流式输出、重试（仅限远端拉取类）。
- 环境隔离：每个 CLI help 子进程有自己的 `DSH_HOME` / `DSH_AGENTS_HOME` 与 30 秒期限。

`package.json` 只暴露稳定聚合名（`doc-sync`、`hygiene`、`check:ci:*`），具体门禁图归调度器所有。这是“一个事实一个家”在门禁上的落地：**脚本名是公开契约，图是内部实现**。

### 2.2 24 个聚合模式

| 组 | 模式 | 用途 |
|---|---|---|
| 本地 | `doc-quick` | 免构建文档门禁（`test:docs`） |
| 本地 | `doc-sync` | 完整文档门禁（43 个门禁，含生成物与网站） |
| 本地 | `hygiene` | 包/架构/代码卫生，不含测试与构建 |
| 本地 | `check-all` | 全量本地演练（含测试、构建、快照） |
| 本地 | `i18n` | 安装器 locale、插件 locale、字典一致性 |
| 本地 | `node-compat` | 受支持 Node 版本的兼容 smoke |
| Linux PR | `ci-primary` | 静态 + 类型 + lint + 重复 + 覆盖 + 快照 + 文档 + 构建 + publint |
| Linux PR | `ci-linux-primary` | 上者 + Web 快照 |
| Linux PR | `ci-static` | 静态门禁 +（可选）构建 + 文档 |
| Linux PR | `ci-lint-contracts-ready` | oxlint + jscpd |
| Linux PR | `ci-unit`、`ci-coverage`、`ci-coverage-shard` | 单元与 100% 覆盖，覆盖可分片 |
| Linux PR | `ci-build`、`ci-artifacts` | 构建一次，产物供后续 lane 消费 |
| Linux PR | `ci-consumers`、`ci-consumers-prebuilt` | 构建产物消费者 smoke |
| Linux PR | `ci-bench`、`ci-bench-prebuilt` | 性能基准 |
| Linux PR | `ci-snapshot`、`ci-web-snapshot-prebuilt` | 会话快照与 Web 浏览器快照 |
| Windows | `ci-windows-blocking`、`ci-windows-complete`、`ci-windows-observational-ready` | 阻断项 / 全量 / 观测项 |
| 组合 | `ci-primary` + 上述 | `ci-master.yml` 与 `ci-windows.yml` |

### 2.3 门禁分类（按被检表面）

| 家族 | 代表门禁 | 说明 |
|---|---|---|
| 文档 / Agent Notes / Skills | `verify-md-wrap`、`verify-md-links`、`verify-doc-budgets`、`verify-doc-refs`、`verify-concrete-terms`、`verify-agent-note-format`、`verify-skill-invocation-metadata`、`verify-type-equiv` | 纯文本/AST，多数可免构建 |
| 包 / 架构 / 构建 | `verify-package-meta`、`verify-package-paths`、`verify-package-dependencies`、`constraints`、`verify-runtime-closure`、`verify-default-product-isolation`、`publint`、`verify-node-next-types` | 依赖 workspace manifest 与构建产物 |
| 代码卫生 | `verify-empty-catch`、`verify-no-unknown-casts`、`verify-no-nested-ternary`、`verify-no-top-level-await`、`verify-export-jsdoc`、`verify-plugin-entry-exports`、`verify-css-selectors`、`verify-theme-attributes` | 语法树级规则，DSH 用来把“老板点名”的纪律变成可执行门禁 |
| 生成目录 | `verify-dependency-catalog`、`verify-module-graph`、`verify-tool-catalog`、`verify-config-catalog`、`verify-cordis-*`、`verify-session-format-catalog`、`verify-persistence-*` | 生成器 + `--check`，文档永不手抄 |
| 测试 / 覆盖 / 快照 / 基准 | `test`、`coverage`、`expected-output`、`snapshot`、`web-snapshot`、`bench`、`built-bin-smoke` | 依赖 Vitest 配置与构建 |
| i18n | `verify-translation-pairing`、`verify-translation-prompt`、`verify-locale-metadata`、`verify-client-ui-i18n`、`installer-locales` | 三文件配对 + 结构镜像 + 术语 |
| 治理 / 发布 | `approval-policy`、`issue-management`、`stale-pull-requests`、`upgrade-guides`、`release:verify` | GitHub 策略、发布与升级说明 |

### 2.4 运行原则（`scripts/AGENTS.md`）

这些原则比具体脚本更值得移植：

1. **pnpm 调用不经 shell**，仓库相对 glob 统一规范为 `/`，平台差异留在需要它的门禁里。
2. **语法感知发现**：源码所有权门禁用 AST/语法发现，不用正则猜。
3. **空语料防护**：发现范围为空或被意外收窄时门禁必须失败，不能恒绿。
4. **每个门禁有自测**：`verify-*.spec.ts` 与实现同目录，覆盖每个“准入/排除”边界。
5. **编译器唯一入口**：只能通过 `scripts/typescript-compiler.ts` 启动 TypeScript；绕过入口被 `verify-typescript-compiler` 拒绝。
6. **进程隔离**：门禁 spec 与其它门禁进程并行，端口、临时路径、子进程都必须自己拥有到 teardown。

### 2.5 分层：source plane 与 artifact plane

- 静态门禁与测试通过 tsconfig `paths` 解析 workspace 导入到 `src`，在干净树上通过。
- 消费构建产物的门禁显式声明 `needs: ['build']`，不偷偷读 `lib/`。
- 文档门禁分两档：`doc-quick` 免构建；`doc-sync` 含 `doc-typecheck`、生成物、网站与 CLI help。
- `doc-typecheck` 用 `ts`（Host）与 `ts client`（Client）分别编译文档代码块，并统计 `ignore-check` 豁免比例。

### 2.6 CI 映射

`ci.yml` 的 13 个 job 对应聚合：

| Job | 聚合 |
|---|---|
| `node-24` | `check:ci:static` |
| `node-24-lint` | `typecheck` + `check:ci:lint:contracts-ready` |
| `node-24-coverage` / `-report` | `check:ci:coverage-shard` + 合并 |
| `node-24-build` | `check:ci:build` |
| `node-24-consumers` | `check:ci:consumers-prebuilt` |
| `node-24-web-snapshot` | `check:ci:web-snapshot-prebuilt` |
| `node-24-bench` / `-report` | `check:ci:bench-prebuilt` |
| `node-24-typecheck-cross-check` | TypeScript 7 交叉检查 |
| `node-compat` | `node-compat` |
| `publisher-isolated` | 隔离安装 smoke |
| `all-checks-passed` | 汇总必需 job |

### 2.7 成本与前提

- Node `^24.22.3`、pnpm workspace、TypeScript 6/7 双编译器、oxlint（无 Prettier）、jscpd、Vitest、Playwright、Python（部分脚本）。
- 覆盖率：`packages/*/*/src` **per-file 100%**；未覆盖行按死代码处理，删而不是补测试。
- 文档预算：`scripts/doc-budgets.manifest.json`，`wc -w` 语义，至少 5% headroom。**本仓偏离**：中文文档按「CJK 字符 + 非 CJK 空白词」计单位，因为 `wc -w` 会把整段中文算成一个词。
- 重复检测：jscpd `minTokens: 60` / `minLines: 6`。

---

## 3. 本仓差距

| 能力 | DSH 依赖 | 本仓现状 | 影响 |
|---|---|---|---|
| 包与 workspace | `packages/*/*/src`、`pnpm-workspace.yaml` | 无 `packages/`；fixture 语料在 `scripts/__fixtures__/packages/` | 包门禁只对 fixture 语料生效 |
| tsconfig 聚合 | `tsconfig.host.json` / `client.json` | 有单工程 `tsconfig.json` | 路径/构建门禁只覆盖脚本 |
| 测试运行器 | Vitest + 多份 config | Vitest + `vitest.config.ts` | 覆盖、快照、e2e、bench 只覆盖 fixture |
| CI | 38 个 workflow、自托管 runner | `.github/workflows/ci.yml` 覆盖三平台 | 只跑本仓聚合 |
| 生成器 | 29 个 `gen-*.ts` + catalog manifest | 无生成器；fixture 源在 `scripts/__fixtures__/runtime/` | 生成目录门禁只覆盖 fixture |
| 文档门禁 | mdast/AST 工具 + manifest | 有 `docs/`、`AGENTS.md`、`.agents/` | **可立即引入** |
| i18n | 双语三文件 + 术语表 | 中文单语 | 只能先引入骨架，不能启用配对 |
| 网站 | `website/` + VitePress | 无 | 站点投影门禁跳过 |
| 发布/持久化 | release 脚本、persistence catalog | 无 | 最后引入 |

---

## 4. 引入原则

1. **先调度器，后门禁**：没有统一入口，脚本会各自长成第二套体系。
2. **只移植语义，不整体拷贝**：DSH 脚本假设 373 个包与特定 tsconfig；直接拷贝会制造恒绿/恒红。
3. **每个门禁必须能失败**：先写负向 fixture，再写检查；没有负向对照的门禁不算引入。
4. **空语料即失败**：发现范围为空时 exit 1，避免“没有包所以全过”。
5. **门禁有唯一文档归属**：规则进 `docs/defensive-patterns/` 或 `docs/core-guidelines/`，命令进 `docs/development.md`，门禁实现说明进 `scripts/AGENTS.md`。
6. **本地循环 < 60 秒**：`check:docs` 目标 30 秒内；完整 `doc-sync` < 5 分钟；超出的门禁进 CI 专属 lane。
7. **先 build-free，再 build-backed**：`doc-quick` 模式先落地，构建类门禁等产物存在后再加。

---

## 5. 分阶段计划

### P0 — 调度器 + 文档/Agent/Skill 门禁（可立即开始）

**交付**

```
package.json                # pnpm workspace；tsx；mdast 解析
scripts/
  run-gates.ts              # 模式 -> 门禁图（与 DSH 同构，图在代码里）
  doc-budgets.manifest.json # 字数上限
  lib/markdown.ts           # mdast 解析 + 遍历
  lib/repo-files.ts         # 文件发现、glob 规范化、空语料防护
  verify-md-wrap.ts
  verify-md-links.ts
  verify-doc-budgets.ts
  verify-doc-refs.ts
  verify-concrete-terms.ts
  verify-agent-note-format.ts
  verify-agent-note-classification.ts
  verify-skill-invocation-metadata.ts
  verify-doc-graphs.ts
  verify-mermaid.ts
```

**门禁选择理由**：这 10 个只依赖 Markdown/AST 与文件系统，本仓已有全部被检对象（`AGENTS.md`、`docs/`、`.agents/notes/`、`.agents/skills/`）。

**验收**

- `pnpm run check:docs` 在本仓通过，且对 10 类故意违规各失败一次（负向 fixture 放 `scripts/__fixtures__/`）。
- 空目录/空 glob 时失败，不恒绿。
- `verify-md-links` 覆盖相对链接、锚点与外部 URL 白名单。
- `verify-doc-budgets` 缺文件、非法上限、超限都失败。
- 运行时间 < 30 秒。
- `scripts/AGENTS.md` 记录门禁编写规则（shell-free、空语料、自测、路径规范化）。

**工作量**：3–5 人日（调度器 1.5、10 个门禁 2、负向 fixture 1）。

**实施状态（2026-12-10）**

- ✅ 调度器 `scripts/run-gates.ts`（`doc-quick` / `doc-sync` / `hygiene`）
- ✅ `verify-md-wrap`、`verify-md-links`、`verify-doc-budgets`
- ✅ `verify-doc-refs`、`verify-concrete-terms`、`verify-doc-reachability`（可达性）、`verify-doc-graphs`（生成图新鲜度）
- ✅ `verify-subsystem-pages`：每个 `docs/subsystems/*.md` 必须含职责/类型定义/语义/已知限制，并被 README 索引链接
- ✅ `verify-agent-note-format`、`verify-agent-note-classification`、`verify-skill-invocation-metadata`
- ✅ `verify-mermaid`、`verify-doc-typecheck`（`doc-sync`）
  - ✅ 已升级：`verify-mermaid` 用完整 `mermaid.parse`（jsdom 提供 DOM）校验全部已声明图类型；`mermaid` 从本机 bun 缓存安装。
- ✅ `verify-translation-pairing`、`verify-public-repository-links`、`verify-repository-references`、`verify-type-equiv`（`doc-sync`，0 对/0 处时正确空跑，结构出现后即生效）
- ✅ `verify-doc-standard-tests`：从 `doc-sync` 门禁图推导文档规则自测清单，调用 Vitest 运行；套件失败或 0 个通过测试都失败；与 `gate-selfcheck`（只查存在性）语义分离
- ✅ CI：Ubuntu / macOS 两条必需 lane；Windows 已移出矩阵（2026-12-12 改判）
- ⏳ P2 起的包/架构/生成目录/测试门禁

### P1 — 代码卫生门禁（有 TypeScript 源码后）

**门禁**：`verify-empty-catch`、`verify-no-unknown-casts`、`verify-no-nested-ternary`、`verify-no-top-level-await`、`verify-export-jsdoc`、`verify-plugin-entry-exports`。

**前提**：`tsconfig`、`src/`、Oxlint（或等价 linter）。

**验收**：每条规则在当前代码基线上 0 违规；每个门禁有“旧代码通过、新违规失败”的负向测试；`hygiene` 模式 < 60 秒。

**工作量**：4–6 人日。

**实施状态（2026-12-10）**

- ✅ `verify-empty-catch`、`verify-no-unknown-casts`、`verify-no-nested-ternary`、`verify-no-top-level-await`、`verify-export-jsdoc`、`verify-gate-selfcheck`
- ✅ `verify-coverage-exempt-heavy`：`scripts/coverage-exemptions.json` 的每个豁免必须指向重文件、给出理由与真实 lane，且不得与直接 self-test 重复；无豁免或重文件语料时 exit 2
- ✅ `verify-unit` / `verify-test`：分别跑 `scripts/lib` 与全套 Vitest；0 测试文件或 0 通过测试即失败
- ✅ `verify-native-system`：编译并运行 `native/src/hello.c`，校验可执行 magic 与输出标记
- ✅ `verify-windows-site`：`dist/site` 的 Windows 可移植性检查
- ✅ `verify-source-compat-smokes`：`compat/snapshots/*.ts` 用 `tsc -p compat` 以 noEmit 编译，禁止错误抑制，快照为空时 exit 2
- ✅ `verify-typert-contracts`：`contracts/` composite 项目 `tsc --build` 产出声明文件，并校验合同符号导出
- ✅ `verify-build-web`：`apps/web` 由 Vite 构建到 `dist/web`，校验入口 bundle、`dsh-web` 标记与无绝对路径泄漏
- ✅ `verify-provider-data`：`data/providers.json` 的 provider/model 唯一性、id 格式、窗口与输出上限、弃用标志；源缺失时 exit 2
- ✅ `verify-docs-site-build` / `verify-docs-site-projection`：`scripts/lib/site.ts` 把 `docs/` 渲染成静态站；构建校验一源一页与内部链接，投影校验标题、锚点、索引覆盖与孤儿页
- ✅ `verify-build`：`tsconfig.build.json` 先过 emit 配置校验，再用 `tsc` 编译到 `dist/`；诊断、0 产物、缺配置/语料分别失败或 exit 2
- ✅ `verify-lint`：仓库安装 `oxlint`，`.oxlintrc.json` 忽略 fixture 与 `dist/`，warnings 也阻断；未安装时仍 exit 2
- ✅ `verify-cli-lazy-search-startup-smoke`：`help` 不得加载搜索模块、`search` 必须加载，并有启动预算；无构建 CLI 时 exit 2
- ✅ `check-all` 聚合：六个既有聚合并集 + `lint` / `unit` / `test`，由 CI 单独跑一次
- ✅ `verify-duplication`：DSH `.jscpd.json` 的 60 token / 6 行阈值；报告首个重复位置；共享的 `run()` 样板已抽到 `lib/artifacts.ts`、`lib/catalog-specs.ts`、`lib/ast.ts`、`lib/scenarios.ts`
- ⏳ `verify-plugin-entry-exports`（等插件入口）

### P2 — 包 / 架构 / 构建门禁

**门禁**：`verify-package-meta`、`verify-package-paths`、`verify-package-dependencies`、`constraints`、`verify-runtime-closure`、`verify-default-product-isolation`、`verify-product-use`、`verify-tsconfig-paths`、`publint`、`verify-node-next-types`、`verify-npm-install-layout`、`verify-optional-dependency-imports`。

**前提**：pnpm workspace、包清单、构建产物、publint。

**验收**：依赖边与 manifest 一致；删除任一边会失败；`publint` 对每个发布包通过；`node-next` 消费者类型检查通过。

**工作量**：8–12 人日。

**实施状态（2026-12-10）**

- ✅ `verify-runtime-closure`：exports 目标必须存在；workspace 子路径导入必须声明并解析到真实目标；支持 `./*` 通配
- ✅ `verify-version-sync`：workspace 包版本必须全部为合法 semver 且一致
- ✅ `verify-package-exports`：exports key 以 `.` 开头、target 在包内且存在，`main` / `types` 必须与根 export 条件一致
- ✅ `verify-package-scripts`：脚本名格式合法、命令非空且不越出包
- ✅ `verify-package-files`：publishable 包的 files 非空、不越界、不重复且条目存在
- ✅ `verify-package-engines`：publishable 包必须有合法 `engines.node` 版本范围
- ✅ `verify-package-repository`：publishable 包必须有 git 仓库 URL
- ✅ `verify-package-publish-config`：publishable 包必须 `publishConfig.access: public`
- ✅ `verify-package-keywords`：publishable 包必须有唯一、小写 kebab-case keywords
- ✅ `verify-rescope-vendor`：`vendor/` 内不得残留引号包裹的上游包名或 YAML `name:` 标量，manifest 必须为 `@deepseek-ai/*`
- ✅ `verify-workspace-config`：根 package 必须 private、`packageManager: pnpm@x.y.z`、设置 `engines.node`
- ✅ `verify-optional-dependency-imports`、`verify-tsconfig-paths`、`verify-npm-install-layout`、`verify-node-next-types`、`verify-publint`
  - `verify-publint` 使用 `publint({ pack: false })` API，避免依赖 PATH 上的 pnpm；fixture 包全部通过。
- ✅ `verify-package-readme-summaries`、`verify-package-readme-model-experience`、`verify-package-readme-limitations`（fixture README 三段结构）
- ✅ `verify-client-domain-graph`：client 包必须有 contract / domain / apply 三层，依赖方向 contract → domain → apply
- ✅ `verify-client-packages`：client 包必须有 `dsh.client.entry`、`type: module`，入口位于 `src/client/` 且文件存在
- ✅ `verify-client-route-resolution`：支持 `routes.json` 与 `routes.ts`；id/path 在单文件与跨文件都唯一、path 以 `/` 开头、component 必须解析到文件，TS 字段必须是字符串字面量
- ✅ `verify-plugin-entry-exports`：`dsh.plugin` 包必须导出 `apply` 或 default service；`apply` 不得同时 default-export；`name` 必须是字符串字面量
- ✅ `verify-plugin-record-callers`：`ctx.plugin()` 必须接收插件 record，不得传字符串或缺参
- ✅ `verify-typescript-compiler`：脚本只能通过 `scripts/lib/tsc.ts` 启动 TypeScript；禁止直接引用 `typescript/bin/tsc`
- ✅ `verify-compiler-parity`：两份编译器输出逐行比较，行数或内容不一致即失败
- ✅ `verify-client-package-consumer-types`：用 NodeNext tsconfig 将 client 包映射到入口，编译消费者 fixture，验证导出类型可解析
- ✅ `verify-config-source-ownership`：包源码中的配置读取必须解析到 `scripts/config-ownership.json` 的声明所有者
- ✅ `verify-application-entrypoints`：`main` / `bin` 必须留在包内、文件存在，bin 需 shebang
- ✅ `verify-cordis-config`：`cordis.yml` / `cordis.patch.yml` 的插件 id 唯一、package 必须在 workspace、config 必须是对象
- ✅ `verify-cordis-root`：包源码不得直接读取 `ctx.root` / `context.root`，应使用作用域上下文
- ✅ `verify-no-bare-dispatcher`：禁止裸 `dispatch()` 调用，必须使用 `ctx.dispatch()` 等 proxy-aware 接收者
- ✅ `verify-theme-attributes`：包源码/CSS 不得硬编码 `data-theme`，主题归属 shell
- ✅ `verify-css-selectors`：顶层 CSS 选择器必须限定到 class/id/attribute，禁止裸元素与 `*`
- ✅ `verify-locale-metadata`：`locale/en.json` 为基准，其他 locale 的嵌套键必须一致且值非空
- ✅ `verify-client-ui-i18n`：client TSX 不得硬编码可见 JSX 文本或 title/placeholder/aria-label/alt；必须走 locale key
- ✅ fixture `@demo/client-demo` 与 `@demo/plugin`
- ✅ fixture 语料 `scripts/__fixtures__/packages/`（core + app + experimental + client-demo，含 lib/types/tsconfig/optional/README）
- ✅ `packages` 聚合；`packages/` 不存在时 exit 2 → 调度器显示显式跳过，不伪装通过
- ✅ `packages:fixtures` 用 fixture 运行同一组门禁
- ✅ `verify-product-use`、`verify-default-product-isolation`（产品分类配置 `scripts/product-classification.json`）

### P3 — 生成目录（先写生成器，再加 `--check`）

**顺序**：`dependency-catalog` → `module-graph` → `tool-catalog` → `config-catalog` → `session-format-catalog` → `persistence-catalog` → `cordis-*`。

**原则**：生成器是唯一写入者；文档只链接生成物；`--check` 比较新鲜度，不手改。每个生成器先有“源变化 → 生成物变 → check 红”的测试。

**验收**：任一手改生成区都会红；生成物与源码同变更更新；`doc-sync` 内全部 `--check` 通过。

**工作量**：10–15 人日（取决于目录数量）。

**实施状态（2026-12-10）**

- ✅ `verify-dependency-catalog`、`verify-module-graph`（`catalogs`）
- ✅ `verify-tool-catalog`、`verify-config-catalog`、`verify-session-format-catalog`、`verify-persistence-catalog`、`verify-cordis-catalog`、`verify-cli-help`
  - `verify-config-catalog` 增加字段级校验：key dotted camelCase、type 枚举、default 非空、key 唯一
  - `verify-persistence-catalog` 增加字段级校验：store kebab-case 唯一、format 枚举
  - `verify-tool-catalog` 增加字段级校验：name 唯一、description 非空、parameters 为 object schema、required 必须在 properties 内
  - `verify-session-format-catalog` 增加字段级校验：name camelCase 唯一、type 枚举、required 必须为 boolean
- ✅ `verify-doc-site-fragments`：站点页面片段与跨页 fragment 链接必须解析到声明项
- ✅ `verify-v3-event-vocabulary`：v3 事件名 dotted lowercase、version 必须为 3、payload 非空且字段唯一
- ✅ `verify-workflow-guest`：`workflow-guest.json` 的 guest/version/handlers 校验，并比较生成的 `workflow-guest.ts`
- ✅ `verify-cordis-api`：Cordis API context/method 校验并比较生成的 `cordis-api.md`
- ✅ `verify-cordis-inspect-catalog`：inspection 名 kebab-case 唯一、描述非空，并比较生成的 `cordis-inspect-catalog.md`
- ✅ `verify-client-catalog`：组件 PascalCase 唯一、module 非空、props camelCase 唯一，并比较生成的 `client-catalog.md`
- ✅ `verify-plugin-packages`：包名必须 scoped、kind 合法、entry 在 `src/` 内，并比较生成的 `plugin-packages.md`
- ✅ `verify-cordis-surface`：surface 名必须以 `ctx.` 开头、kind 合法、描述非空，并比较生成的 `cordis-surface.md`
- ✅ `verify-doc-graphs`：文档图节点/边校验，并比较生成的 `doc-graph.md`（可达性由 `verify-doc-reachability` 负责）
- ✅ `verify-config-values`：enum key 的 values 必须非空、唯一；非 enum 不得带 values，并比较生成的 `config-values.md`
- ✅ fixture 源 `scripts/__fixtures__/runtime/` 与生成物 `scripts/__fixtures__/catalogs/`
- ✅ `--write` 生成、默认只比较；源缺失时 exit 2 显式跳过；缺文件/内容过期即失败
- ⏳ 真实运行时 catalog（等 Cordis / session / tool 实现）

### P4 — 测试 / 覆盖 / 快照 / 基准

**门禁**：`test`、`coverage`、`expected-output`、`snapshot`、`web-snapshot`（有 Web 后）、`bench`、`built-bin-smoke`、`node-compat`。

**前提**：Vitest 配置、测试分层、fixture 策略、CI runner。

**关键决定**：照抄 per-file 100% 覆盖率。它把死代码转成未覆盖行，是最值得移植的一条。

**验收**：覆盖率门禁能在删除一行实现后失败；快照有 record/replay 双模式；bench 有负向对照与 CI 稳定性证据。

**实施状态（2026-12-10）**

- ✅ `verify-coverage`：fixture 测试 lane + per-file 100%（lines / functions / branches / statements）
- ✅ `verify-expected-output`：fixture scenario 的 stdout 与 expected 文件比较
- ✅ `verify-snapshot`：`DSH_SNAPSHOT=replay|record|refresh`；默认 replay，record 写入 fixture `.snap`
- ✅ `verify-node-compat`：`scripts/node-compat.json` 的 Node 范围 + fixture 运行；配置缺失时 exit 2 跳过
- ✅ `verify-bench`：fixture benchmark + `budgets.json` 的 `maxMs` / `minIterations`；超预算失败
- ✅ `verify-built-bin-smoke`：构建产物缺失时 exit 2 跳过；存在时运行并比较 `expected.txt`
- ✅ `verify-web-snapshot`：fixture 页面渲染 + `DSH_SNAPSHOT=replay|record`；Web lane 缺失时 exit 2 跳过
- ✅ fixture 语料 `scripts/__fixtures__/tests/`、`scripts/__fixtures__/snapshots/`、`scripts/__fixtures__/bench/`、`scripts/__fixtures__/built/`、`scripts/__fixtures__/web-snapshot/`

**工作量**：15–25 人日。

### P5 — 治理 / 发布 / i18n / 持久化

**门禁**：`verify-translation-pairing`、`verify-translation-prompt`、`verify-upgrade-guides`、`verify-persistence-*`、`approval-policy`、`issue-management`、`stale-pull-requests`、`release:verify`、`verify-dsh-package-licenses`。

**前提**：双语术语表、发布流程、持久化格式目录、GitHub 治理规则。

**验收**：配对哈希与结构镜像；升级指南目录/格式/字数；持久化历史只追加；发布包许可证与第三方声明齐全。

**实施状态（2026-12-10）**

- ✅ `verify-upgrade-guides`：`v<semver>/<kebab-item>/guide.md` 路径、`## Change` / `## Migration` 顺序、≤500 单位
- ✅ `verify-persistence-changes`：`records.json` 哈希清单；未登记记录、被修改记录、缺失记录都失败
- ✅ `verify-translation-prompt`：必需占位符 `source_language` / `target_language` / `content`，禁止 TODO 残留
- ✅ `verify-dsh-package-licenses`：许可证允许清单 + 每包 `LICENSE` 文件
- ✅ `verify-persistence-formats`：`v<semver>.schema.json` 的版本与文件名一致、字段非空且不重名
- ✅ `verify-persistence-releases`：`v<semver>.md` 的 frontmatter 版本匹配文件名、format 必须有对应 schema、需 Changes/Compatibility
- ✅ `verify-session-format-status`：current/supported/schema 一致，schema 必须存在
- ✅ `verify-installer-locales`：安装器 locale 必须含 en 基准、必需键、其他 locale 键一致且值非空
- ✅ `verify-locale-dictionaries`：包内 `locale/*.json` 以 `en.json` 为基准，键集合、占位符集合与非空值必须一致；每种语言至少两文件
- ✅ `verify-approval-policy`：审批数、codeowner、路径 glob 与逐路径审批数
- ✅ `verify-issue-management`：issue frontmatter 的 priority/labels 必须属于配置分类，正文需 H1
- ✅ `verify-stale-pull-requests`：stale/close 天数顺序、exempt label 唯一且 kebab-case
- ✅ `verify-release`：semver、发布包必须在 workspace、必需检查项齐全
- ✅ fixture 语料 `scripts/__fixtures__/governance/`
- ✅ `governance` 聚合；目录或配置缺失时 exit 2 显式跳过

**工作量**：10–20 人日。

---

## 6. 目标仓库结构

```
scripts/
  run-gates.ts
  doc-budgets.manifest.json
  AGENTS.md
  lib/
    markdown.ts
    repo-files.ts
  verify-*.ts
  verify-*.spec.ts
.github/workflows/
  ci.yml
docs/
  development.md        # 命令与门禁摘要（唯一归属）
  defensive-patterns/   # 规则与失效模式
  postmortem/           # 门禁漏检后的事故记录
```

门禁不得在 `docs/` 里各写一份规则；`docs/development.md` 只写“怎么跑”，规则链接到 `defensive-patterns/` 或 `core-guidelines/`。

---

## 7. 度量

| 指标 | 目标 |
|---|---|
| P0 本地 `check:docs` | < 30s |
| P0–P2 `hygiene` | < 60s |
| 完整 `doc-sync` | < 5min |
| 门禁自测覆盖 | 每个门禁至少 1 个正例 + 1 个负例 |
| 恒绿风险 | 空语料/范围收窄必须失败 |
| 误报率 | 连续两周 < 2%，否则降级为 warning 并建 issue |
| flake 率 | < 1%，否则进 flaky 诊断流程 |

---

## 8. 风险与对策

| 风险 | 对策 |
|---|---|
| 直接拷贝 24k 行脚本，适配成本失控 | 只移植语义；每个门禁先写本仓最小实现 + 负向测试 |
| 门禁先于被检对象，变成恒绿 | 空语料/无对象必须失败；按阶段启用 |
| 门禁过多拖慢本地循环 | `doc-quick`/`hygiene` 分档；完整矩阵进 CI |
| 文档规则双写 | 规则进 `defensive-patterns/`，命令进 `development.md`，门禁实现进 `scripts/AGENTS.md` |
| Windows 差异 | Windows 已移出 CI 矩阵；`verify-windows-site` 仍在 Linux/macOS 上校验生成站点的保留名与大小写冲突 |
| 生成器不稳定 | 生成器与 `--check` 同 PR；先有负向对照 |
| 覆盖率 100% 造成“补测试”式作弊 | 未覆盖行默认按死代码删除；`v8 ignore` 必须写理由 |

---

## 9. 首批 PR 拆分

1. **PR-1（P0 骨架）**：`run-gates.ts` + `gates.manifest.json` + `lib/` + `verify-md-wrap` + `verify-md-links` + `verify-doc-budgets` + 负向 fixture。
2. **PR-2（文档治理）**：`verify-doc-refs` + `verify-concrete-terms` + `verify-doc-graphs` + `verify-mermaid`。
3. **PR-3（Agent/Skill）**：`verify-agent-note-format` + `verify-agent-note-classification` + `verify-skill-invocation-metadata`。
4. **PR-4（CI）**：`.github/workflows/ci.yml` 运行 `check:docs`，设为必需检查。
5. **PR-5（P1 起步）**：Oxlint + `verify-empty-catch` + `verify-no-unknown-casts`。

---

## 10. 已定决策（对齐 DSH）

| 决策 | 结论 |
|---|---|
| 包管理器 | **pnpm workspace**，与 DSH 一致 |
| 脚本运行时 | **tsx 直跑 TypeScript**，不先编译门禁脚本 |
| Markdown 解析 | **mdast / unified**，用于区分段落与结构节点 |
| 门禁语言 | **全 TypeScript**，共用 `scripts/lib/` |
| 覆盖率 | **per-file 100%**，未覆盖行按死代码处理 |
| Windows | **不在 CI 矩阵**；原先设为 required lane，2026-12-12 改判，理由见 [CI 只跑 macOS 与 Linux](../.agents/notes/implemented/process/2026-12-12-ci-macos-linux-only.md) |
| 门禁自测 | 每个门禁提供最小正/负例；负向对照必须能失败 |

这七项不再作为开放问题；后续实现直接按本表执行。唯一保留的实施顺序是第 5 节的分波次，因为 `packages/`、tsconfig、Vitest 与 CI 尚未建立。

---

## 11. 与 14 层文档架构的对应

| 内容 | 归属 |
|---|---|
| 门禁命令与运行方式 | `docs/development.md` |
| 门禁强制执行的规则 | `docs/defensive-patterns/` |
| 门禁编写规则（shell-free、空语料、自测） | `scripts/AGENTS.md` |
| 门禁引入的决策与取舍 | `.agents/notes/proposed/process/2026-12-10-dsh-gates-adoption.md` |
| 门禁漏检导致的事故 | `docs/postmortem/` |
| 门禁清单与新鲜度 | `scripts/run-gates.ts` 的门禁图，不手写第二份 |
