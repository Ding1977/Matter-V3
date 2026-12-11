# DSH 门禁 ID 与本地门禁映射

> **来源**：[`deepseek-ai/deepseek-harness`](https://github.com/deepseek-ai/deepseek-harness/tree/da0d9842)，`dsh 0.2.3-alpha.4`。
>
> **方法**：从 DSH `scripts/run-gates.ts` 提取全部 `pnpmScript` / `pnpmExec` 门禁 ID，与本仓 `scripts/run-gates.ts` 的 `tsx` 门禁逐一对照。

## 汇总

| 指标 | 数量 |
|---|---:|
| DSH 门禁 ID | 101 |
| 已有本地对应 | 101 |
| 仍缺（无本地对应） | 0 |
| 本地门禁总数 | 121 |
| 本地额外门禁（DSH 无同名） | 20 |

## 对照表

| DSH ID | 本地门禁 | 状态 |
|---|---|---|
| `agent-note-classification` | `agent-note-classification` | 同名 |
| `agent-note-format` | `agent-note-format` | 同名 |
| `application-entrypoints` | `application-entrypoints` | 同名 |
| `approval-policy` | `approval-policy` | 同名 |
| `archived-agent-notes` | `archived-agent-notes` | 同名 |
| `bench` | `bench` | 同名 |
| `build` | `build` | 同名 |
| `build:web` | `build:web` | 同名 |
| `built-bin-smoke` | `built-bin-smoke` | 同名 |
| `cli-help` | `cli-help` | 同名 |
| `cli-lazy-search-startup-smoke` | `cli-lazy-search-startup-smoke` | 同名 |
| `client-catalog` | `client-catalog` | 同名 |
| `client-domain-graph` | `client-domain-graph` | 同名 |
| `client-package-consumer-types` | `client-package-consumer-types` | 同名 |
| `client-packages` | `client-packages` | 同名 |
| `client-route-resolution` | `client-route-resolution` | 同名 |
| `client-ui-i18n` | `client-ui-i18n` | 同名 |
| `concrete-terms` | `concrete-terms` | 同名 |
| `config-catalog` | `config-catalog` | 同名 |
| `config-source-ownership` | `config-source-ownership` | 同名 |
| `constraints` | `constraints` | 同名 |
| `cordis-catalog` | `cordis-catalog` | 同名 |
| `cordis-config` | `cordis-config` | 同名 |
| `cordis-inspect-catalog` | `cordis-inspect-catalog` | 同名 |
| `cordis-root` | `cordis-root` | 同名 |
| `coverage` | `coverage` | 同名 |
| `coverage-exempt-heavy` | `coverage-exempt-heavy` | 同名 |
| `css-selectors` | `css-selectors` | 同名 |
| `default-product-isolation` | `default-product-isolation` | 同名 |
| `dependency-catalog` | `dependency-catalog` | 同名 |
| `doc-budgets` | `doc-budgets` | 同名 |
| `doc-graphs` | `doc-graphs` | 同名 |
| `doc-refs` | `doc-refs` | 同名 |
| `doc-standard-tests` | `doc-standard-tests` | 同名 |
| `doc-typecheck` | `doc-typecheck` | 同名 |
| `docs-site-build` | `docs-site-build` | 同名 |
| `docs-site-projection` | `docs-site-projection` | 同名 |
| `dsh-package-licenses` | `package-licenses` | 重命名 |
| `duplication` | `duplication` | 同名 |
| `empty-catch` | `empty-catch` | 同名 |
| `expected-output` | `expected-output` | 同名 |
| `export-jsdoc` | `export-jsdoc` | 同名 |
| `installer-locales` | `installer-locales` | 同名 |
| `issue-management` | `issue-management` | 同名 |
| `lint` | `lint` | 同名 |
| `locale-dictionaries` | `locale-dictionaries` | 同名 |
| `locale-metadata` | `locale-metadata` | 同名 |
| `markdown-links` | `markdown-links` | 同名 |
| `markdown-wrap` | `markdown-wrap` | 同名 |
| `mermaid` | `mermaid` | 同名 |
| `module-graph` | `module-graph` | 同名 |
| `native-system` | `native-system` | 同名 |
| `no-bare-dispatcher` | `no-bare-dispatcher` | 同名 |
| `no-nested-ternary` | `no-nested-ternary` | 同名 |
| `no-top-level-await` | `no-top-level-await` | 同名 |
| `no-unknown-casts` | `no-unknown-casts` | 同名 |
| `node-compat` | `node-compat` | 同名 |
| `node-next-types` | `node-next-types` | 同名 |
| `official-bundle-catalog` | `official-bundle-catalog` | 同名 |
| `optional-dependency-imports` | `optional-dependency-imports` | 同名 |
| `package-dependencies` | `package-dependencies` | 同名 |
| `package-meta` | `package-meta` | 同名 |
| `package-paths` | `package-paths` | 同名 |
| `package-readme-limitations` | `package-readme-limitations` | 同名 |
| `package-readme-model-experience` | `package-readme-model-experience` | 同名 |
| `package-readme-summaries` | `package-readme-summaries` | 同名 |
| `persistence-catalog` | `persistence-catalog` | 同名 |
| `persistence-changes` | `persistence-changes` | 同名 |
| `persistence-formats` | `persistence-formats` | 同名 |
| `persistence-releases` | `persistence-releases` | 同名 |
| `plugin-entry-exports` | `plugin-entry-exports` | 同名 |
| `plugin-packages` | `plugin-packages` | 同名 |
| `plugin-record-callers` | `plugin-record-callers` | 同名 |
| `product-use` | `product-use` | 同名 |
| `provider-data` | `provider-data` | 同名 |
| `public-repository-links` | `public-repository-links` | 同名 |
| `publint` | `publint` | 同名 |
| `repository-references` | `repository-references` | 同名 |
| `rescope-vendor` | `rescope-vendor` | 同名 |
| `runtime-closure` | `runtime-closure` | 同名 |
| `session-format-catalog` | `session-format-catalog` | 同名 |
| `skill-invocation-metadata` | `skill-invocation-metadata` | 同名 |
| `snapshot` | `snapshot` | 同名 |
| `source-compat-smokes` | `source-compat-smokes` | 同名 |
| `stale-pull-requests` | `stale-pull-requests` | 同名 |
| `subsystem-pages` | `subsystem-pages` | 同名 |
| `test` | `test` | 同名 |
| `theme-attributes` | `theme-attributes` | 同名 |
| `tool-catalog` | `tool-catalog` | 同名 |
| `translation-pairing` | `translation-pairing` | 同名 |
| `translation-prompt` | `translation-prompt` | 同名 |
| `tsconfig-paths` | `tsconfig-paths` | 同名 |
| `type-equivalence` | `type-equiv` | 重命名 |
| `typecheck` | `typecheck` | 同名 |
| `typert-contracts` | `typert-contracts` | 同名 |
| `typescript-compiler` | `typescript-compiler` | 同名 |
| `unit` | `unit` | 同名 |
| `upgrade-guides` | `upgrade-guides` | 同名 |
| `web-snapshot` | `web-snapshot` | 同名 |
| `windows-site` | `windows-site` | 同名 |
| `workflow-guest` | `workflow-guest` | 同名 |

## 仍缺的 DSH ID

无。101 个 ID 都有本地门禁；其中部分实现是按本仓表面做的等价改写：

- `native-system`：编译并运行 `native/src/hello.c`，校验可执行文件 magic 与输出标记；没有编译器时 `exit 2`。
- `windows-site`：对 `dist/site` 做 Windows 可移植性检查（大小写冲突、反斜杠、绝对路径、保留设备名、悬空链接），不实际运行 Windows 构建。

## 本地额外门禁

这些是本仓新增、DSH 没有同名 ID 的门禁：

- `compiler-parity`
- `config-values`
- `cordis-api`
- `cordis-surface`
- `doc-reachability`
- `doc-site-fragments`
- `gate-selfcheck`
- `npm-install-layout`
- `package-engines`
- `package-exports`
- `package-files`
- `package-keywords`
- `package-publish-config`
- `package-repository`
- `package-scripts`
- `release`
- `session-format-status`
- `v3-event-vocabulary`
- `version-sync`
- `workspace-config`

## 语料位置

- `locale-dictionaries`：读取包 corpus 内的 `locale/*.json`；真实 `packages/` 缺失时 `exit 2`。
- `rescope-vendor`：读取 `vendor/`（`VENDOR_ROOT` 可覆盖）；没有 vendor 树时 `exit 2`。
- `coverage-exempt-heavy`：读取 `scripts/coverage-exemptions.json`（`COVERAGE_EXEMPTIONS` 可覆盖）；重文件必须有直接 self-test 或带理由与 lane 的豁免。
- `build`：读取 `tsconfig.build.json`，先校验 emit 配置，再用 `tsc` 编译 `scripts/` 到 `dist/`；诊断或 0 个产物都失败，配置缺失/无语料时 `exit 2`。
- `native-system`：`native/src/hello.c` 由 `cc`/`clang`/`gcc` 编译到 `dist/native`，校验可执行 magic 与 `dsh-native:ok` 输出；无编译器或源码时 `exit 2`。
- `windows-site`：读取 `dist/site`，校验大小写冲突、反斜杠、绝对路径、Windows 保留名与内部链接可解析；产物缺失时 `exit 2`。
- `source-compat-smokes`：`compat/snapshots/*.ts` 是提交的消费者快照，导入 `contracts/` 或 `scripts/` 公共类型；`tsc -p compat` 必须以 `noEmit` 编译通过，快照禁止 `@ts-ignore`/`@ts-expect-error`；目录或快照为空时 `exit 2`。
- `typert-contracts`：`contracts/` 是独立 composite 项目，`tsc --build` 产出 `contracts/dist/*.d.ts`；校验 compose/declaration/outDir/include 与导出的合同符号，缺项目时 `exit 2`。
- `build:web`：`apps/web` 是真实 Vite 前端，投影 `data/providers.json`；门禁用 `vite build` 产出 `dist/web`，校验入口 bundle 存在/非空、含 `dsh-web` 标记、index 不含绝对路径；缺 `apps/web` 或 vite 时 `exit 2`。
- `provider-data`：读取 `data/providers.json`（`PROVIDER_DATA` 可覆盖）；provider/model id 唯一、kebab/dotted 格式、窗口与输出上限为正整数且 `maxOutput <= contextWindow`；只校验内部一致性，不追踪上游 SDK 漂移。
- `docs-site-build` / `docs-site-projection`：把 `docs/**/*.md` 渲染到 `dist/site`（`DOCS_SITE_OUT` 可覆盖），校验一源一页、内部 `.md` 链接可解析、索引覆盖、标题/锚点/无孤儿页；投影依赖构建产物，产物缺失时 `exit 2`。渲染器在 `scripts/lib/site.ts`，不是 VitePress。
- `cli-lazy-search-startup-smoke`：对 `BUILT_BIN_ROOT`（默认 `dist`）的 CLI 跑 `help` 与 `search`；`help` 不得加载搜索模块、`search` 必须加载，并受 `LAZY_STARTUP_BUDGET_MS` 约束；无 CLI 时 `exit 2`。
- `unit` / `test`：真实 Vitest 套件，`unit` 跑 `scripts/lib`，`test` 跑全套；0 个测试文件或 0 个通过测试都失败，不因 `check-all` 之外而空跑。
- `lint`：优先 `oxlint`、其次 `eslint`；本仓已装 `oxlint 1.97`（`.oxlintrc.json` 忽略 fixture 与 `dist/`，warning 也阻断）。
- 以上三项只在 `check-all` 聚合中运行，避免 `test:gates` 递归调用 Vitest。
- 其余目录与包门禁同样默认真实路径，fixture 只由 `*:fixtures` 显式启用。

## 关于 fixture 语料

`scripts/__fixtures__/` 是门禁自测语料，不是生产替代品。每个目录门禁默认读取真实路径（`runtime/catalogs`、`docs/...`），只有 `*:fixtures` 脚本通过 `--packages-root` / `--catalog-source-root` 指向 fixture；真实路径缺失时门禁 `exit 2` 显式跳过，不会把 fixture 结果当作生产通过。

## 语义对齐说明

- `verify-mermaid` 使用完整 `mermaid.parse` + jsdom，非结构简化。
- `verify-type-equiv` 与 `verify-translation-pairing` 已有正对象。
- `doc-graphs` 负责生成图新鲜度；可达性拆到 `doc-reachability`。
- 仍存在语义差异的门禁已在各脚本注释与引入计划中标注；数量对齐不等于逐条语义等价。
