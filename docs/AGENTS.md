# AGENTS.md — 文档标准

本文件定义本项目的文档结构、14 层归属、写作规则与字数预算。规范来源是 DSH 官方仓库 `docs/AGENTS.md`（tag `v0.2.3-alpha.4`，2026-12-05），调研译文见 [`dsh-14-tier-doc-architecture.md`](dsh-14-tier-doc-architecture.md)。

## 文档结构

本规则适用于所有面向人的文档；[Agent Notes](../.agents/notes/README.md) 不在其作用域内。[postmortem](postmortem/README.md) 是事故范围内的 reference，时间线只记录证据，不承担教学顺序。

文档的主题与树中位置决定其作用域：只详细描述自己的主题与直接子节点（按用途、职责、高层行为）；更底层细节链接到拥有它的后代文档。文档类型不扩大作用域；只有 reference 可以对自己的主题做到穷尽。测试机制、fixture、harness 放在最低的归属层，高层文档只链接。

每份在范围内的文档必须归为 **tutorial** 或 **reference**：

- **Tutorial**：沿有序路径到达一个结果，只引入当前步骤需要的概念。
- **Reference**：声明查找范围与当前行为，不设教学顺序。

大量 tutorial 与 reference 内容要分开；某一部分很小时，用标题标注。写 tutorial 前先判定读者起点知识与每个概念的难度（beginner / intermediate / advanced），先讲前置，再逐步加难。

写作顺序：定位树中位置 → 设定允许的细节层级 → 选择 tutorial / reference →（tutorial）按前置与难度排序 → 把后代拥有的细节搬走 → 用链接替代低层解释。

## 14 层分工：一个事实一个家

**Each fact has one home: the tier whose job it is; elsewhere, link there.**

| # | Tier | Job | Does NOT belong there |
|---|---|---|---|
| 1 | 根 [`AGENTS.md`](../AGENTS.md) | 常驻命令：每次会话都要进上下文的规则，每条 1–3 行并链接其归属文档 | 故事、示例、场景化步骤、任何从链接处转述的内容 |
| 2 | 子树 `AGENTS.md`（`packages/`、`docs/`、`.agents/notes/`） | 仅该子树特有的命令 | 根文件已承载的全仓规则 |
| 3 | [`architecture.md`](architecture.md) | 有序地图：组成、核心包、主循环、seam、扩展点；改代码前先读 | 类型定义（→ subsystems）、单包细节（→ 包 README）、决策理由（→ Agent Notes）、实现状态标注 |
| 4 | [`subsystems/`](subsystems/README.md) | 每个子系统一页 reference：类型定义、语义、生成的 Cordis API | 行为叙事（→ architecture.md） |
| 5 | [`Agent Notes`](../.agents/notes/README.md) | 生效中的决策记录：为什么、放弃了什么、要求的验证；`implemented/` 用现在时描述已发布现实 | 迁移计划、验收清单、fixture 走读、已发布后仍写「should…」的规格语；归档笔记是冻结历史，不是现行权威 |
| 6 | [`defensive-patterns/`](defensive-patterns/README.md) | 评审时强制执行的规则，按产物拆分：一篇通用 bug 类页面 + 各领域页面 | 类型定义与语义（→ subsystems）、决策理由（→ Agent Notes）、写代码的设计规则（→ core-guidelines/） |
| 7 | [`core-guidelines/`](core-guidelines/README.md) | 写代码的编号设计规则，按领域一文件（general、frontend、backend、data exchange、prompt） | 业务域规则（→ 包 README、subsystems/、Agent Notes）；产物 bug 类检查（→ defensive-patterns/） |
| 8 | [`postmortem/`](postmortem/README.md) | 事故故事——**唯一允许战争故事叙事的层** | — |
| 9 | [`persistence-changes/`](persistence-changes/README.md) 与 [`historical-formats/`](persistence-changes/historical-formats/README.md) | 类型变更确认、版本对比、完整历史格式 schema | 仅行为变更；当前运行时契约 |
| 10 | [`cookbook/`](cookbook/README.md) | 带编号验证步骤的操作指南 | 设计理由（→ 指南链接的 Agent Note） |
| 11 | [`user/`](user/index.md) | 产品向指南（对外发布） | 生成参考表、贡献者流程、决策历史 |
| 12 | Package README | 每包契约：配置、语义、限制、扩展点、Model Experience | JSDoc 转述、生成的目录转述（事件/工具表）、其他包的事务 |
| 13 | [`development.md`](development.md) | 贡献者环境、日常工作流、CI 摘要；中英文成对维护 | 运行时/版本理由（→ Agent Notes）、会与 `package.json` scripts 漂移的逐项检查清单 |
| 14 | Generated reference | 从源码再生成、有新鲜度门禁的英文穷尽源；中文对照按 [配对流程](i18n/README.md)维护 | 手工改生成的英文源或生成区；中文只走配对更新 |
| 15 | [`Skills`](../.agents/skills/README.md) | 可复用工作流与专门决策标准（支撑层） | 产品与运行时契约（→ docs 或源码） |

## 放置速查

**Placement: bugs → postmortems; rationale → Agent Notes; procedures → cookbooks; type definitions → subsystems; package contracts → READMEs; standing orders → root `AGENTS.md` with a rationale link; artifact-specific review rules → `defensive-patterns/`; design rules for writing code → `core-guidelines/`.**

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

## 写作规则

- **只写当前状态。** 历史留在 commit、PR、Agent Note、postmortem 或持久化记录里。普通 prose 说现行机制，不写变更或栈位置。
- **一段一行**（`verify-md-wrap`）：靠编辑器软换行。代码块、表格、列表保持原格式；代码注释遵守 linter 列宽。
- **围栏 `ts` 代码块必须编译**（`doc-typecheck`）。粘贴类型声明用 ` ```ts type-equiv `，剥离方法体的公开类声明用 ` ```ts public-api `，并登记 manifest 防漂移。
- **改已记录类型的同一变更里，更新所属 [subsystems](subsystems/README.md) 页。** `verify-type-equiv` 只抓粘贴漂移，抓不到从未记录的新类型。
- **中英文成对更新**：术语引导、单遍主动修改、保留未触碰的 prose、重新记录。
- **注释与 JSDoc 写完整契约**，不写推理过程：保留行为、失败、时序、所有权、模态、异常、后果与非显然取向；删叙事、测试走读、评审分析与代码复述。
- **直接写**：点名 actor 与事实；`seam` 只用于已定义能力；用精确的检查/类型/API/操作/行为名，不用隐喻性的「gate / vocabulary / surface」。

## 字数预算

清单：`scripts/doc-budgets.manifest.json`（`verify-doc-budgets` 已建，按目标值执行）。超限处置顺序：

1. **Relocate**：搬到真正归属的层，必要时留一行链接。
2. **Condense**：该留在这里但可以更短。
3. **Raise**：只有确实需要空间才抬上限，并在 PR 里说明理由。上限太低是预算 bug。

上限是护栏，不是压缩目标：低于目标时保留至少 **5% headroom**。具体上限以 `scripts/doc-budgets.manifest.json` 为唯一出处，不进本页第二份表。

计数单位：每个 CJK 字符计 1，每个非 CJK 空白词计 1。中文没有词间空格，`wc -w` 会把整段中文算成一个词，故本仓改用此混合单位。

门禁：`pnpm run verify-doc-budgets`；`--list` 查看当前用量。

## 反 slop 清单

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

## 当前落地状态

| 项 | 状态 |
|---|---|
| 14 层目录骨架 | 已建 |
| `docs/AGENTS.md` | 已建 |
| Agent Notes 生命周期 | 已建目录与说明 |
| Skills | 22 个已引入，22 个已本地化 |
| 字数预算 manifest | 已建（`scripts/doc-budgets.manifest.json`） |
| 文档门禁 | 本地 121 个；101 个与 DSH 门禁 ID 对应（见[映射](dsh-gate-parity.md)），缺口见[DSH 门禁 ID 映射](dsh-gate-parity.md) |
| 中英文配对流程 | 未建；[i18n 契约](i18n/README.md)先记录语言策略 |
