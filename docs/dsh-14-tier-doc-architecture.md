# DSH 14 层文档架构（tier taxonomy）

> **一手来源**：`deepseek-ai/deepseek-harness`（官方仓库）`docs/AGENTS.md:15-47` **调研快照**：tag `v0.2.3-alpha.4`（2026-12-05，`dsh 0.2.3-alpha.4`） **本地副本**：`~/dsh-src/docs/AGENTS.md` **一句话**：**一个事实只有一个家**——放到职责对应的那一层；其他地方只放链接。

---

## 0. 关于「14 层」

官方文档没有写「14 层」这个数字，但 `docs/AGENTS.md:19-35` 的分工表恰好是：

- **14 个内容层**（Root `AGENTS.md` → Generated reference）
- **第 15 行 `Skills`** 是支撑层（可复用工作流），不属于内容归属层

因此「DSH 的 14 层文档架构」= 下表的 14 个内容层，外加 `Skills` 支撑层。

---

## 1. 总原则

`docs/AGENTS.md:15,17`：

> `## The tier taxonomy: one home per fact` `Each fact has one home: the tier whose job it is; elsewhere, link there.`

文档层级同时决定**作用域**（`docs/AGENTS.md:7`）：

> 一份文档只详细描述**自己的主题**与**直接子节点**（按用途、职责、高层行为）；更底层细节链接到拥有它的后代文档。文档类型不会扩大这个作用域；只有 reference 可以对自己的主题做到穷尽。

---

## 2. 14 层分工表（逐字原文）

`docs/AGENTS.md:19-35`（表中链接均为 DSH 仓库内相对路径）：

| Tier | Job | Does NOT belong there |
|---|---|---|
| Root `AGENTS.md` | Standing orders: rules an agent needs in context in every session, one to three lines each, linking its home | Stories, worked examples, situational procedures, anything restated from a linked home |
| Subtree `AGENTS.md` (`packages/`, `docs/`, `.agents/notes/`) | Orders specific to that subtree | Repo-wide rules the root file already carries |
| [architecture.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md) | Ordered map: composition, core packages, loop, seams, extension points; read before changing `packages/` | Type definitions (→ subsystems), per-package detail (→ package READMEs), decision rationale (→ Agent Notes), implementation-status annotations |
| [subsystems/](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/README.md) | One reference page per subsystem: type definitions, semantics, and the generated Cordis API | Behavior narration (→ architecture.md) |
| [Agent Notes](https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/notes/README.md) | Active decision records: the why, what-was-given-up, and required verification; `implemented/` notes describe shipped reality in present tense | Migration plans, acceptance-task checklists, fixture walkthroughs, and spec-speak ("should…") once the decision has shipped; archived notes are frozen history, never current authority |
| [defensive-patterns/](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/defensive-patterns/README.md) | Rules this repository enforces in review, split by artifact: one general bug-class page plus per-domain pages | Type definitions and semantics (→ subsystems), decision rationale (→ Agent Notes), design rules for writing code (→ core-guidelines/) |
| [core-guidelines/](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/core-guidelines/README.md) | Numbered design rules for writing code, one file per area (general, frontend, backend, data exchange, prompt), in the format its rule G.1 defines | Business-domain rules (→ package READMEs, subsystems/, Agent Notes); artifact bug-class checks (→ defensive-patterns/) |
| [postmortem/](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/postmortem/README.md) | Incident stories — the only tier where war-story narrative belongs | — |
| [Persistence history](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/persistence-changes/README.md) and [format references](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/persistence-changes/historical-formats/README.md) | Type-change acknowledgements, release comparisons, and complete historical format schemas | Behavior-only changes; current runtime contracts |
| [cookbook/](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cookbook/adding-a-package.md) | Step-by-step how-tos with numbered verify steps | Design rationale (→ the Agent Note each guide links) |
| [user/](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/index.md) | Product-facing guides published by the documentation website | Generated reference tables, contributor procedures, decision history |
| Package README | The per-package contract: config, semantics, limitations, extension points, and [Model Experience](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cookbook/adding-a-package.md) | JSDoc restatement, generated-catalog restatement (event/tool tables), other packages' concerns |
| [development.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/development.md) | Contributor setup, daily workflow, and a summary of CI; a bilingual pair under the [i18n contract](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/i18n/README.md) | Runtime/version rationale (→ Agent Notes), check-by-check lists that drift from `package.json` scripts |
| Generated reference: the per-page `cordis-surface` regions in [subsystems/](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/README.md), the [Cordis core API + inherited tier](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cordis-api/context.md), [tool-catalog](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/tool-catalog.md), [config-catalog](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/config-catalog.md), [persistence-catalog](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/persistence-catalog.md), [module-graph.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/module-graph.md), [cli-help](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cli-help.md) | Exhaustive English sources regenerated from source and freshness-gated; reviewed Chinese counterparts follow the [pairing workflow](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/i18n/README.md) | Hand edits to generated English sources or regions; Chinese counterparts update through pairing only |
| Skills (`.agents/skills/`) | Reusable workflows and specialized decision standards | Product and runtime contracts (→ docs or source) |

### 中文速查

| # | 层 | 职责 | 不许放 |
|---|---|---|---|
| 1 | 根 `AGENTS.md` | 常驻命令：每次会话都要进上下文的规则，每条 1–3 行并链接其归属文档 | 故事、示例、场景化步骤、任何从链接处转述的内容 |
| 2 | 子树 `AGENTS.md`（`packages/`、`docs/`、`.agents/notes/`） | 仅该子树特有的命令 | 根文件已承载的全仓规则 |
| 3 | `architecture.md` | 有序地图：组合、核心包、主循环、seam、扩展点；改 `packages/` 前先读 | 类型定义（→ subsystems）、单包细节（→ 包 README）、决策理由（→ Agent Notes）、实现状态标注 |
| 4 | `subsystems/` | 每个子系统一页 reference：类型定义、语义、生成的 Cordis API | 行为叙事（→ architecture.md） |
| 5 | `Agent Notes` | 生效中的决策记录：为什么、放弃了什么、要求的验证；`implemented/` 用现在时描述已发布现实 | 迁移计划、验收清单、fixture 走读、已发布后仍写「should…」的规格语；归档笔记是冻结历史，不是现行权威 |
| 6 | `defensive-patterns/` | 评审时强制执行的规则，按产物拆分：一篇通用 bug 类页面 + 各领域页面 | 类型定义与语义（→ subsystems）、决策理由（→ Agent Notes）、写代码的设计规则（→ core-guidelines/） |
| 7 | `core-guidelines/` | 写代码的编号设计规则，按领域一文件（general、frontend、backend、data exchange、prompt），格式由 G.1 规则定义 | 业务域规则（→ 包 README、subsystems/、Agent Notes）；产物 bug 类检查（→ defensive-patterns/） |
| 8 | `postmortem/` | 事故故事——**唯一允许战争故事叙事的层** | — |
| 9 | Persistence history / format references | 类型变更确认、版本对比、完整历史格式 schema | 仅行为变更；当前运行时契约 |
| 10 | `cookbook/` | 带编号验证步骤的操作指南 | 设计理由（→ 指南链接的 Agent Note） |
| 11 | `user/` | 文档网站发布的产品向指南 | 生成参考表、贡献者流程、决策历史 |
| 12 | Package README | 每包契约：配置、语义、限制、扩展点、Model Experience | JSDoc 转述、生成的目录转述（事件/工具表）、其他包的事务 |
| 13 | `development.md` | 贡献者环境、日常工作流、CI 摘要；在 i18n 契约下成对维护 | 运行时/版本理由（→ Agent Notes）、会与 `package.json` scripts 漂移的逐项检查清单 |
| 14 | Generated reference | 从源码再生成、有新鲜度门禁的英文穷尽源；中文对照按配对流程维护 | 手工改生成的英文源或生成区；中文只走配对更新 |
| 15 | `Skills`（`.agents/skills/`） | 可复用工作流与专门决策标准（支撑层） | 产品与运行时契约（→ docs 或源码） |

---

## 3. 归属速查（Placement）

`docs/AGENTS.md:37`：

> `Placement: bugs → postmortems; rationale → Agent Notes; procedures → cookbooks; type definitions → subsystems; package contracts → READMEs; standing orders → root AGENTS.md with a rationale link; artifact-specific review rules → defensive-patterns/; design rules for writing code → core-guidelines/.`

| 内容类型 | 归属层 |
|---|---|
| Bug / 事故复盘 | `postmortem/` |
| 决策理由（为什么、放弃了什么） | `Agent Notes` |
| 操作步骤 | `cookbook/` |
| 类型定义与语义 | `subsystems/` |
| 包级契约 | 包 `README` |
| 常驻命令 | 根 `AGENTS.md`（附理由链接） |
| 产物相关的评审规则 | `defensive-patterns/` |
| 写代码的设计规则 | `core-guidelines/` |

---

## 4. 文档形态：tutorial vs reference

`docs/AGENTS.md:9-13`：

- 每份在范围内的文档必须归为 **tutorial** 或 **reference** 之一。
- **Tutorial**：沿有序路径到达一个结果，只引入当前步骤需要的概念。
- **Reference**：声明查找范围与当前行为，不设教学顺序。
- 大量 tutorial 与 reference 内容要分开；某一部分很小时，用标题标注。
- 写 tutorial 前先私下判定读者起点知识与每个概念的难度（beginner / intermediate / advanced），先讲前置，再逐步加难。
- 写作顺序：定位树中位置 → 设定允许的细节层级 → 选择 tutorial/reference →（tutorial）按前置与难度排序 → 把后代拥有的细节搬走 → 用链接替代低层解释。

---

## 5. 写作规则（`docs/AGENTS.md:41-48`）

| 规则 | 要点 |
|---|---|
| Document current state | 只写当前状态；历史留在 commit / PR / Agent Note / postmortem / 持久化记录。普通 prose 说现行机制，不写变更或栈位置 |
| Apply the Agent Note creation criteria | 机械性/局部编辑豁免（含局部 UI）；保持既有归属笔记准确 |
| One physical line per paragraph | 一段一行（`verify-md-wrap`），靠编辑器软换行；代码块、表格、列表保持原格式 |
| Fenced `ts` blocks must compile | Markdown 里的 `ts` 代码块必须编译（`doc-typecheck`）；粘贴类型声明用 ` ```ts type-equiv `，剥离方法体的公开类声明用 ` ```ts public-api `，并登记 manifest 防漂移 |
| Owning subsystems page updates in the same change | 改变已记录类型的同一变更里更新所属 `subsystems/` 页；`verify-type-equiv` 只抓粘贴漂移，抓不到从未记录的新类型 |
| Pairs update together | 中英文成对更新：术语引导、单遍主动修改、重新记录；`dsh-translate-docs` 仍由用户触发 |
| Comments/JSDoc state complete contracts | 写完整契约（行为、失败、时序、所有权、模态、异常、后果、非显然取向），删叙事、测试走读、评审分析、代码复述；本地契约 + 理由链接 |
| Write directly | 直接点名 actor 与事实；`seam` 只用于已定义能力；用精确的检查/类型/API/操作/行为名，不用隐喻性的「gate / vocabulary / surface」 |

---

## 6. 文档字数预算

`docs/AGENTS.md:50-60`：

- 清单：`scripts/doc-budgets.manifest.json`
- 门禁：`pnpm run verify-doc-budgets`，超限或缺文件都红。
- 超限处置顺序：
  1. **Relocate**：搬到真正归属的层，必要时留一行链接。
  2. **Condense**：该留在这里但可以更短。
  3. **Raise**：只有确实需要空间才抬上限，并在 PR 里说明理由。上限太低是预算 bug。
- 上限是护栏，不是压缩目标。低于目标时保留至少 **5% headroom**；高于目标时冻结上限，直到搬走或压缩到达标。

当前上限（`docs/AGENTS.md:60`）：

| 文档 | 上限（words） |
|---|---|
| 根 `AGENTS.md` | ≤ 2,080 |
| `architecture.md` | ≤ 2,400 |
| 子树 `AGENTS.md` | ≤ 600 |
| `packages/AGENTS.md` | ≤ 810 |
| `docs/AGENTS.md`（本文件） | ≤ 1,430 |
| `packages/README.md` | ≤ 1,100 |
| `cordis-primer.md` | 600 |
| `testing.md` | 1,300 |
| `examples/AGENTS.md` | 310 |

---

## 7. 反 slop 清单（`docs/AGENTS.md:62-74`）

任何文档都要查：

- **重复规则**：搜一个有辨识度的短语；只留一个家，其余放链接。
- **历史放错层**：只写当前事实，历史链到它的归属层。
- **实现状态标注**：正文或图里的「implemented!」「future: …」。状态会腐烂，仓库布局与包 manifest 才是权威。
- **手写第二份目录**：源码或生成器已是权威时，不许手写测试、包、状态清单。
- **推理过程**：逐步实现叙事、显然分支的证明、测试走读、被否掉的局部备选。只留最终契约或长期理由。
- **理由重复**：同一理由不要在每个兄弟方法旁重复，放在所属能力/helper 一次。
- **段落墙**：一段塞多条规则和括号补充时，拆开或把细节降级到归属层。
- **强调膨胀**：到处都是加粗、大写、「critically」等于没有重点；只强调会改变行为的那一句。
- **`implemented/` 里的规格语**：「should」、迁移计划、验收清单。已实现的 Agent Note 用现在时描述「是什么」。

---

## 8. postmortem 层规范

`docs/postmortem/README.md`：

- 定位：bug 到达了不该到达的地方（真实用户、已合并 PR、发布），重点不是一行修复，而是**为什么流程放它过去**。
- 与 Agent Note 的区别：Agent Note 记录有意的设计决策与被否备选；postmortem 是**向后看的事故记录**。
- 触发条件（三条同时满足）：**subtle**（机制不显然，细心的工程师也要重新推导）、**systemic**（逃逸原因是测试/工具/约定缺口，不是一次性笔误）、**costly to rediscover**（真的花了调试时间，而且会再花一次）。
- 结构：开头必须是 **Executive summary**（30 秒可读完：坏了什么、根因、为何逃逸、长期教训），之后才是 Summary / Timeline / Root cause / Guardrails。

---

## 9. 落到本项目的最小集合

1. 建 `docs/AGENTS.md`，写入总原则、14 层分工表、Placement、写作规则、反 slop 清单。
2. 目录骨架：`docs/subsystems/`、`docs/core-guidelines/`、`docs/defensive-patterns/`、`docs/postmortem/`、`docs/cookbook/`、`docs/persistence-changes/`、`docs/user/`、`docs/architecture.md`、`docs/development.md`、`.agents/notes/`、`.agents/skills/`。
3. 每个包写 `README.md`（契约：配置 / 语义 / 限制 / 扩展点 / Model Experience）。
4. 能生成的清单（包、工具、事件、配置、持久化）一律生成，不手写第二份。
5. 门禁：`verify-md-wrap`、`doc-typecheck`、`verify-subsystem-pages`、`verify-type-equiv`、`verify-translation-pairing`、`verify-md-links`、`verify-doc-budgets`、`verify-package-readme-*`。
6. 文档预算进 `doc-budgets.manifest.json`，超限先搬家、再压缩、最后才抬上限。
7. 中英文成对维护；网站只是仓库 Markdown 的受测投影，永不作为第二份可编辑源。
