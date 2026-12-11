---
name: dsh-pr-description
description: 创建或更新本项目 PR 描述时使用：定义 Motivation、Changes、Testing、AI Usage 四节，Issue 引用、模块职责与依赖边、测试设计、变更披露，以及 AI 参与级别与徽章。
user-invocable: false
---

# 编写 PR 描述

本 skill 定义 PR 描述包含什么、怎么写、何时更新。模板只提供标题与占位符，要求以本 skill 为准。用 `gh pr create --body-file` 创建的 PR 也遵守本 skill。

## 范围

- 建 PR 时写完整描述。
- PR 存在后，描述与代码不符时更新受影响小节。
- 栈里每个 PR 有自己的描述，只覆盖本层相对 base 的变更。

## 结构

固定四个二级标题，按顺序：`## Motivation`、`## Changes`、`## Testing`、`## AI Usage`。

固定标签（**Interface changes**、**Behavior changes**、**Module responsibilities and dependencies**、**Test design**、**Test entries**）用英文；表头与正文用描述语言（默认中文，除非作者要求其他语言）。

### Motivation

- 一句话说明问题。
- 至少引用一个同仓 Issue：解决时用 `Fixes #N` / `Closes #N` / `Resolves #N`；只提供上下文用 `Refs #N`。PR 号不算 Issue 引用；HTML 注释、代码围栏、行内代码里的引用也不算。

### Changes

- **Interface changes**：命令（含仓库脚本）、参数、配置键、环境变量、公开导出、插件注册值、协议或持久化格式的变化；没有写 None。
- **Behavior changes**：用户、模型、开发者或系统可观察的结果，包括默认值、性能、时序与输出；没有写 None。README、`AGENTS.md`、skill 等文档/agent 指令的变化，对其读者而言也是行为变化。
- **Module responsibilities and dependencies**：按下方格式写每个受影响包的职责，以及新增/删除的工作区包运行时依赖；没有包变更、依赖变更与职责转移时写 None。
- 只写 diff 保证且测试覆盖的行为。

#### 模块职责与依赖

评审者读 diff 前，用这一项判断每个包是否只有一个职责、每条新增依赖是否必要。工作区包用 manifest 的 `name` 称呼。非 None 时按顺序三部分：

1. **职责表**：新增/删除的包、新增/删除依赖边的源/目标、获得或失去职责的包，各一行。列为：包、一句话职责、本 PR 对它的变化（新增 / 删除 / 改成什么 / 不变但被依赖）。角色与变化相同的包可以合并一行；纯组合边不单独占行。
2. **依赖边**：每条新增/删除的工作区运行时依赖写成 `A → B`（A 依赖 B），标注新增或删除。边从 diff 取，不凭记忆：在 `git diff <base>...HEAD -- '*package.json'` 里比较各 manifest 的 `dependencies`、`peerDependencies`、`optionalDependencies`。排除 `devDependencies`、fixture/模板的 manifest 与 vendored 包。可选 peer 或 `optionalDependencies` 标 optional。共享源或目标可以合并条目，但每条边都要出现。只挂载插件或把包加入闭包的 bundle/app/deploy 根，单独列为组合项，不算运行时调用。结尾加反向边检查：对每条新增 `A → B`，确认 B 的运行时依赖不指向 A；没有反向边就明确写「无」，有就逐条列出。
3. **调用流程**：三到六行伪代码，放在代码块里，只展示跨包主调用路径；PR 没有新增或改变跨包调用时省略。

涉及四个以上包时，列表后可附 Mermaid `graph`，但不替代列表。

### Testing

先测试设计，再测试条目。

**Test design**：说明测试如何覆盖 Changes 的每一项，以及为什么覆盖完整。按变更类型选形式：

| 变更类型 | 测试设计写什么 |
|---|---|
| 行为变更 | 场景 × 变更前行为 × 变更后行为 × 覆盖测试的矩阵，指出变更前失败或不同的场景 |
| 性能变更 | 各阶段/场景的前后数值与测量条件：机器、运行次数、取值方式 |
| 无行为变化的重构/迁移 | 如何证明行为未变：逐字节比较、未变快照、新旧对比测试 |
| 纯文档 | 内容如何检查：链接、双语配对、示例编译等 |

混合类型时每种给一种形式。Changes 为 None 的项不需要测试设计。

**Test entries**：

- 每个测试方法一条；可见地写出命令或步骤，以及覆盖的行为。
- 只列实际跑过的测试与结果；更新描述时追加后续运行。写明证据来自本地还是 CI。
- 可评审证据（测试输出、截图、录屏、日志）放进该条目的 `<details><summary>Proof</summary>` 块；输出很长时块内放命令、计数与结果摘要。

### 变更披露

每条披露写在相关小节（通常是 Changes），用加粗英文标签点名，不加标题。

| 变更 | 描述要写什么 |
|---|---|
| 改变既有测试描述的行为 | 为什么行为变化 |
| 提高文档字数上限 | 每个上限的旧值、新值，以及为什么需要这些词 |
| 改变产品用户可见 GUI 行为 | 嵌入演示 GIF，并附 record-browser-gif 要求的披露；没有 GIF 的 GUI 变更要说明为什么没有 |
| 使用术语表没有的翻译词 | 渲染来源，或在待定术语下提出渲染 |

## AI Usage

记录 AI 在每个阶段的参与程度，以及谁做决策。

### 级别

从少到多；级别名英文 + 中文。AI 参与度是 AI 在该阶段决策与工作中的参与比例，按所选级别区间以 5% 为步长记录；不是代码量、时间或 token 量。

| 级别 | 含义 | AI 参与度 |
|---|---|---|
| hint 人工独立 | 人完成工作；AI 只给被动建议，由人接受或拒绝 | 0–10% |
| assist 人工主导 | 人提供主要内容或每个关键决策；AI 完成部分工作 | 15–25% |
| pair 人工引导 | 人给出关键方向或约束，并多次修改 AI 输出；人理解内部机制 | 30–50% |
| copilot 人工把关 | AI 完成整个任务；人评审、选择或拒绝，并对关键点做决定或澄清，但不提供实质内容 | 55–85% |
| auto 模型自主 | AI 自主完成任务；人只设定目标或接受输出 | 90–100% |
| n/a 暂不适用 | 该阶段不存在或尚未发生 | — |

### 阶段与判据

阶段顺序固定，英文名 + 中文名。判据覆盖 assist 到 auto；hint 按级别表含义判断。

**breakdown 问题拆解**：问题出现后，人是否参与拆解，还是 Agent 直接处理。确认「该修」属于本阶段，不属于设计。

- auto：Agent 直接处理问题。
- copilot：Agent 识别子问题、根因与范围；人只确认，或从列表删项。
- pair：人给一两个关键事实（疑似方向、关键子问题、触发条件、范围限制），或要求追根因；其余由 Agent 识别。
- assist：人给出构成 PR 范围的问题/子问题清单，或根因判断，并设定范围；Agent 追根因或按清单工作。

**design 方案设计**：谁提供逻辑设计，人做了多少取舍与细节修改。按**被采用的设计结构**由谁提供来判，不按谁先提出候选：Agent 提候选、人随后给出被采用的结构，仍算 assist。设计结构指模块拆分、数据流、关键接口或状态转换；文档则为目录、页面拆分与职责分层。以可观察结果表达的约束是约束，不是结构。人通过连续修正达到的结构算人提供。

- auto：人按提案采用 Agent 的设计，或只确认 Agent 推荐的选项。
- copilot：人在 Agent 的多个设计中选，或否掉其中一部分。
- pair：Agent 提出设计结构；人给关键约束、命名或多次修改。
- assist：人提供设计结构（模块拆分、数据流、关键接口）；Agent 补机制或写出来。

**testing 验收测试**：谁设定验收目标、用例与测试矩阵，谁检查结果。纯文档变更的验收目标是内容要求。只安排工作顺序（如先写测试再修）不算。

- auto：Agent 设定目标与用例；人最多批准发布或确认 Agent 推荐的范围。
- copilot：人评审或评论用例、矩阵或 Agent 报告的结果。
- pair：人设定量化目标或必需场景（触发条件、必须覆盖的前后对比；纯文档则为内容要求）；Agent 设计具体用例。
- assist：人定义测试矩阵的维度或行，并运行/试用结果检查；Agent 可填值与用例。

**implementation 技术实现**：人对变更内容的介入，包括生产代码、文档、CI 与发布脚本。

- auto：Agent 写完所有变更，记录里没有人审 diff。
- copilot：人审 diff（含逐块 stage），接受或只提几条不需要重做的评论。
- pair：人要求回退或重做某部分，或指定重构/实现方式。
- assist：人在 diff 里写关键部分，Agent 补其余。口述让 Agent 写不算人写。

**review 评审处理**：每条已处理评审意见由谁决定修还是拒。机器人与人提出的都算；按谁决定判，不按谁回复。没有处理过评审意见时该行保持 n/a，即使存在评论或合并后才到。

- auto：Agent 决定并回复每条。
- copilot：人只给一揽子授权或类别级指示，或只回复 Agent 准备清单里的少数项，其余交给 Agent。
- pair：人逐项（措辞除外）在 thread 或清单上决定修/拒/延期，即使只是简短接受；合并的重复评论算一项，措辞类可按类别处理；Agent 执行决定并回复。
- assist：人直接回复评审者，或主持争议项讨论；人决定、Agent 发回复算 pair。

### 评级规则

- 按会话与任务记录评级；人在 subagent 会话里发的消息算，Agent 写给 subagent 的指令不算人的消息。
- 只算最终进入本 PR 的工作，包括早先会话后来进入本 PR 的工作。人要求回退/重做也算，即使被回退的工作没留下。
- breakdown、design、testing、implementation 里，人是与 Agent 合作的作者；评审者的批准与评论只在 review 阶段算。
- 分支、工作顺序、stage、何时 commit/push/开 PR 等流程性指令，不算任何阶段的人参与。
- 记录足够时，取记录满足「人参与最多」的级别，并用 AI 参与度表达人/Agent 比例；只有记录不足时，才取记录支持的、人参与更少的级别。
- 一个阶段覆盖多个变更时，按主变更评级，并在描述里说明其他变更的差异。主变更是 diff 与评审投入占比最大的；没有单一主变更时，按人参与最多的变更评级。后续工作改变主变更时重新评级。
- 在所选级别区间内，人参与越接近更高一级的判据，AI 参与度取越低；越接近更低一级，取越高。

### 徽章 URL

AI-DECLARATION 固定规范版本 0.1.2。徽章跟随 [AI-DECLARATION](https://ai-declaration.md)。

| 级别 | 徽章 URL |
|---|---|
| hint 人工独立 | `https://img.shields.io/badge/䷼%20AI--DECLARATION-hint-ecfccb?labelColor=ecfccb` |
| assist 人工主导 | `https://img.shields.io/badge/䷼%20AI--DECLARATION-assist-fef9c3?labelColor=fef9c3` |
| pair 人工引导 | `https://img.shields.io/badge/䷼%20AI--DECLARATION-pair-ffedd5?labelColor=ffedd5` |
| copilot 人工把关 | `https://img.shields.io/badge/䷼%20AI--DECLARATION-copilot-fee2e2?labelColor=fee2e2` |
| auto 模型自主 | `https://img.shields.io/badge/䷼%20AI--DECLARATION-auto-ede9fe?labelColor=ede9fe` |

上游规范变化时，更新本 skill 与 PR 模板里的每个版本引用。

### 小节格式

AI-DECLARATION 块在前，然后按固定顺序每个阶段一行：

```markdown
## AI Usage

<!-- ai-declaration:start -->
[![AI-DECLARATION: <最高级别>](<徽章 URL>)](https://ai-declaration.md)

**AI declaration** ([v0.1.2](https://ai-declaration.md/en/0.1.2)): `<最高级别>`
<!-- ai-declaration:end -->

| 阶段 | 级别 | AI 参与度 | 决策记录 |
|:--|:--|--:|:--|
| <阶段英文名> <阶段中文名> | <级别英文名> <级别中文名> | <AI 参与度> | <说明> |
```

- 徽章取阶段行中 AI 参与最多的级别，忽略 n/a；规范规定全局级别为声明的最高级别。
- 保留 `ai-declaration` 标记，便于原地替换而不重复。
- 说明用描述语言，1–2 句，中文不超过 80 字或英文不超过 40 词。写谁做了什么决定：点一两个代表性决策，其余只给数量。
- 用确定事实，不用「会话里没看到」「待作者确认」这类含糊话。
- 用「作者」「评审者」称呼人，不写用户名。不写判断、会话时间、session id、直接引语，以及检查/CI 的运行或处理（本地跳过、hook、重跑、无关失败）。

### 更新时机

- 建 PR 时，review 行写 `| review 评审处理 | n/a 暂不适用 | — | `，后接「尚未处理评审意见」的说明。
- PR 存在后更新描述时，重写受影响行以覆盖到目前为止的全部工作，包括后续工作改变了决策或人参与比例的早期阶段；不要追加变更历史。
- 阶段级别变化时更新该行；最高级别变化时同步更新徽章 URL 与声明行。
- review 行只记录已处理评审意见，不含批准、合并时机与未处理评论。
- 一轮评审在其修复已 push、评论已回复时结束；合并后到的评论不触发更新。

## 创建与更新

1. 描述写到 git 忽略的文件（如 `.artifacts/pr/body.md`），用 `gh pr create --body-file <file>` 创建，或 `gh pr edit <number> --body-file <file>` 更新；嵌入 GIF 时按 [record-browser-gif](../record-browser-gif/SKILL.md) 用 `--attach`。
2. 更新前用 `gh pr view <number> --json body --jq .body` 保存当前描述，只改需要改的小节：保留作者写的内容与媒体，只替换既有 `ai-declaration` 块内容，删除与代码不符的陈述。仍有旧 `## Human and Agent Roles` 标题时，用 `## AI Usage` 与对应块替换，只保留一个 AI Usage 小节。
3. 写完后回读，确认四节齐全、Changes 的依赖边与当前 diff 一致、AI Usage 与当前代码/评审状态一致、没有旧标题残留。
