# Agent Note: 工单状态门禁与状态内动作

Status: proposed

## Problem

Matter 工单已有 `backlog / todo / in_progress / in_review / done / canceled / duplicate` 七个状态，但状态目前几乎只是一个可任意改写的字段：除了进入 `done` 时要求交付物链接或理由，任何状态之间都能直接跳转；同状态重复写入也会推进 revision；`issue/status` 的 outbox payload 是裸的 `{ from, to }`，经 `@matter/events` 包装后不是稳定的 `fields.status`。状态变化因此既不能约束下一步能做什么，也不能让消费者可靠地按“状态变化”路由。

同时，“提案 / 澄清 / 方案设计 / 规划 / 执行 / 评审 / 交付”在 [工单详情的需求生命周期与详情块插件规划](2026-12-15-issue-lifecycle-and-detail-plugins.md) 里被定成只读材料目录。材料聚合仍然必要，但它只回答“现在有什么”，没有回答“这个状态下谁该做什么、做完通过什么、下一步是谁”。DSH 的研发规范已经提供了各类动作的做法与机器门禁，forge 的旧流程规范提供了“状态是关卡、动作发生在状态内”的结构参考；但 forge 的 Lead / builder 分工、estimate 档位、任务书、施工图与工作树字段属于 forge 自己的研发组织方式，不能整体搬进 Matter，更不能把 DSH 的 skill 变成新的强制审批。

本提案要补的是：在 Matter 单一事实源里，让状态成为流程门禁，让七阶段成为状态内的可执行动作，让 DSH 规范与 skill 成为动作的执行协议；状态变化在本地事务里留下规范事件，下游只按事件与当前聚合做幂等变化。GitHub Projects 对应的是 Matter 的项目，本期不接、不映射，也不为细状态新增 GitHub label。

## Decision

把四个概念分开，任何一层都不再兼任另一层：

| 概念 | 回答什么 | 唯一归属 | 不是什么 |
|---|---|---|---|
| 状态 | 这张单现在处在哪个关卡、能往哪走 | `@matter/vocab` 词表、`@matter/issue` 转移与门禁 | 不是标签，不是材料有无，不是七个阶段 |
| 动作 | 在当前状态下实际去做什么 | 本提案的七阶段动作目录与各域已有写接口 | 不是另一组状态，不是自动推进会 |
| Skill 与规范 | 这个动作按 DSH 的标准怎么做、怎么自检 | DSH 仓库的 `AGENTS.md`、`.agents/skills/` 与各宿主规范 | 不是 Matter 能复算的审批结论，不复制进库 |
| 材料与证据 | 做过的明确产出与外部事实 | 原主人：Matter 工单 / 文档 / 会话，DSH 会话投影，GitHub / forge | 不是从正文、摘要或文件名猜出来的状态 |

```mermaid
flowchart LR
  subgraph Matter["Matter 本地事实"]
    ST["工单状态<br/>七态，唯一流程门禁"]
    ACT["状态内动作<br/>proposal 提案 / clarification 澄清 / design 方案设计 / planning 规划 / execution 执行 / review 评审 / delivery 交付"]
    EV["activity + outbox<br/>issue/status 规范事件"]
    ST -->|"决定可用动作与入口"| ACT
    ACT -->|"显式转换命令，经域校验"| ST
    ST -->|"同事务写入"| EV
  end
  subgraph Owners["各域真相"]
    DOC["Matter 文档与关联角色"]
    SES["DSH 会话 · 待办 · 时间线"]
    GH["GitHub / forge<br/>PR · 检查 · 评审"]
  end
  subgraph Protocol["执行协议，不存进库"]
    SKILL["DSH 规范与 skill<br/>按改动面触发"]
  end
  ACT -->|"调用已有写接口或打开现有现场"| DOC
  ACT -->|"打开会话与评审现场"| SES
  ACT -->|"只读证据"| GH
  SKILL -.->|"指导人与 Agent 怎么执行"| ACT
  EV -->|"幂等消费者"| GH
  EV -->|"事件流与失效"| ST
```

### D1 · 状态是关卡，不是标签

状态只表达流程位置，不表达材料是否齐全或阶段是否通过。七个值仍是 `ISSUE_STATUSES` 的唯一词表，不新增状态、子状态、阶段字段、审批字段或表。

| 状态 | 含义 | 可以停在这里做什么 | 正常离开 |
|---|---|---|---|
| `backlog` | 已记录，尚未承诺近期处理；普通新建的默认落点 | 补全提案、澄清、方案设计、规划；可长期停放 | 排入 `todo`，或取消、判重 |
| `todo` | 已承诺要做，可以开始（对齐就绪态） | 澄清、方案设计、规划；准备执行条件 | 开始执行进 `in_progress`；退回 `backlog`；取消、判重 |
| `in_progress` | 正在执行 | 执行；必要时继续澄清、方案设计、调整规划 | 提交评审进 `in_review`；暂停退回 `todo`；取消、判重 |
| `in_review` | 已提交，等待独立评审与验收 | 评审、交付；澄清不改变方案范围；记录方案设计结论 | 需修改退回 `in_progress`；验收交付进 `done`；取消、判重 |
| `done` | 已验收并有交付记录或明确无交付物的理由 | 无工作动作；结果、文档与平台证据只读留存 | 显式重开到 `backlog` |
| `canceled` | 明确不做 | 无工作动作 | 显式重开到 `backlog` |
| `duplicate` | 判为重复 | 无工作动作 | 显式重开到 `backlog` |

普通新建只落 `backlog` 或 `todo`，缺省改为 `backlog`：工单刚被记录时尚未承诺排期，不能因建单就被视为已就绪；确已明确要做且可直接开始时才由创建者或负责人显式选择 `todo`。`backlog` 包容 DSH 的收件与待排意愿，`todo` 对应“已准备就绪、可以开始”。系统导入历史工单时可以保留远端终态，这不是用户转换，也不发 `issue/status`。

### D2 · 转换表与完成语义

转换只在当前状态、目标状态与命令都合法时发生；客户端菜单只是提示，服务端域在事务里重新判定。

| 当前状态 | 允许的目标 | 触发语义 |
|---|---|---|
| `backlog` | `todo`、`canceled`、`duplicate` | 排入待办、决定不做、判重 |
| `todo` | `backlog`、`in_progress`、`canceled`、`duplicate` | 暂缓退回、开始执行、取消、判重 |
| `in_progress` | `todo`、`in_review`、`canceled`、`duplicate` | 暂停或重新定范围、提交评审、取消、判重 |
| `in_review` | `in_progress`、`done`、`canceled`、`duplicate` | 评审或检查要求修改、验收交付、取消、判重 |
| `done` | `backlog` | 仅显式重开；重新进入待定，不直接视为就绪 |
| `canceled` | `backlog` | 仅显式重开 |
| `duplicate` | `backlog` | 仅显式重开 |

三条硬规则：

- **不得跳关。** `backlog → in_progress`、`todo → in_review`、`in_progress → done` 等表外目标一律拒绝；即使任务没有交付物，也要提交到 `in_review` 再以无交付物的理由关闭，`in_review` 是验收关卡而不是“有代码 PR 才用”的状态。重开只回 `backlog`，不直接回 `todo` 或 `in_progress`，先重新确认是否仍要做以及是否已就绪。
- **同状态是 no-op。** 目标等于当前时原样返回，不推进 `rev`、不写 `activity`、不写 `outbox`；当前 `done` 关闭门禁仍只由域判，不因调用方传了理由就跳过交付物或理由的检查。“无交付物的理由”只在目标为 `done` 时记录；重开不自动删除交付物链接或已记录理由，下一次关闭按当前事实重新判定。
- **终态不是自动重开。** `done / canceled / duplicate` 只能由显式重开命令回到 `backlog`；外部 PR、GitHub 冲突或材料变化都不能直接改本地状态。

`in_progress` 首次进入时在同一事务内初始化空的 `startDate`；已有值不覆盖，之后每次进入也不重写。除此之外，状态转换不自动改负责人、不自动建任务、不自动写文档、不自动关单、不删除链接。

### D3 · 七阶段是状态内的动作，不是第二套状态机

七个阶段成为动作目录：动作是实际工作，可在允许的状态里反复做；它不存储在工单上，也不自动推进状态。完成一个动作不等于通过关卡，有关卡的转换仍由显式命令完成。不是每张单都要依次做齐七个动作，适用性由工作类型与 DSH skill 触发条件决定。

动作使用通用的阶段名称，稳定的规范标识为 `proposal`、`clarification`、`design`、`planning`、`execution`、`review`、`delivery`。它们是代码、词表、权限、测试与事件里引用的唯一动作名；中文名（提案、澄清、方案设计、规划、执行、评审、交付）只是本地化显示，不另造口语化别名，也不作为持久化值。

| 动作 | 实际做什么 | DSH 规范与 skill 参考（按改动面触发，不是一一绑定，覆盖见 D9） | 产出与证据仍归谁 |
|---|---|---|---|
| `proposal` · 提案 | 把要解决的问题、期望结果、初始范围与约束写成可讨论的提案：需求、缺陷或任务；记录标题、正文、类型、领域、优先级、项目，新建落 `backlog` 或确已就绪的 `todo`。提案不要求已经选定方案或排期 | DSH Issue 模板按类型给出正文骨架：feature 写 Motivation / Behavior，bug 写现象、复现、实际与期望、环境，task 写 Summary / Deliverables；Matter 用 `matter_issue/create` 或建单表单 | Matter 工单字段与正文 |
| `clarification` · 澄清 | 消除提案中的歧义：补全用户场景、背景、范围边界、验收标准与约束，回答评审疑问；输出可判定的需求基线。只澄清问题与验收，不评选方案、不排期 | 写给人读的文字时按 `dsh-doc-writing`；涉及文档树与字数/链接门禁时按 `docs/AGENTS.md`。不把自由文本语义解析成状态或通过结论 | Matter 正文修订、评论、活动记录；评论域未接前不假称已有 |
| `design` · 方案设计 | 针对已澄清的需求调研可选方案，比较取舍，选定要采用的方案并记录依据、约束、影响与被放弃的替代项；判断是否需要 Agent Note 或 spec。只定义“怎么做”，不重新定义需求，也不安排进度与工作拆分 | 需要长期保留的方案决策按 `.agents/notes` 生命周期与 `dsh-doc-writing`、`dsh-archive-agent-notes`；轻量方案记录可留在工单、PR 或提交记录，不强制每单写 ADR | 关联文档角色 `proposal` / `decision` / `spec`，或原仓 Note / PR；是否采纳看文档自身状态 |
| `planning` · 规划 | 把选定方案转成可执行计划：工作分解、先后顺序与依赖、验证办法、风险与回滚；不回改需求定义或另选方案，若发现方案不可行则回到 `clarification` 或 `design` | 复杂任务才需要计划文档；会话里的 `plan`、`timeline`、`tool-todo` 是执行记录，不是 Matter 的持久计划。计划写成文档时角色为 `plan` | Matter 关联文档 `plan`；DSH 会话规划仍归会话投影 |
| `execution` · 执行 | 按计划实际改代码、文档、配置或做调研；自检并准备 PR；范围或方案偏离时回到前期动作显式修订，不静默扩张 | 代码与契约按 DSH 编码规范；推送前按 `dsh-pre-push-checks` 选最小充分证据；UI 改动按 `dsh-client-ui-ux` 真机验收；破坏外部可感知契约按 `dsh-create-upgrade-guide`；文档改动随 diff 按 `dsh-doc-writing`；写 PR 描述按 `dsh-pr-description`。不把任意 skill 变成每单必跑清单 | Git 提交与分支、测试结果、DSH 会话、待办快照、执行进度、已开 PR 的只读快照 |
| `review` · 评审 | 由非实施者独立审查变更与验收标准；处理 checks、评审意见与回归 | 核对 PR 四段式、Issue 引用与 AI Usage 证据，代码审查按 `dsh-code-review`；UI 累计可见改动按 `dsh-client-ui-ux` 的最低检查与设计审批规则；CI、有效评审与加权审批由仓库 GitHub 规则裁决 | 平台评审记录、检查结论、review 文档、PR 只读快照；Matter 不另存 approved 字段、不复算权重、不把审查文本当结论 |
| `delivery` · 交付 | 验收通过后落地结果：合入约定的交付面、交付文档或记录无交付物的理由、完成文档与 Note 转正，再显式关闭工单 | 代码变更以 PR 合入与 `Fixes #N` 收口；笔记从 `proposed/` 转 `implemented/`；需要时附升级指南或复盘。发布、部署、通知等额外动作有独立任务才做，不藏在“交付”里 | Matter `deliverable` 文档链接或 `noDeliverableReason`；已合并 PR 只读快照；DSH 文档树与 Git 仓库 |

表中的 skill 是当前 DSH 仓库的参考样例，不是 Matter 的 skill 加载表；一个 skill 可跨多个动作，多个动作也没有专用 skill。动作在状态中的可用性如下；空位表示该状态不做这类工作，不表示缺材料：

| 动作 ID | `backlog` | `todo` | `in_progress` | `in_review` | 终态 |
|---|---|---|---|---|---|
| `proposal` | 新建可落 | 新建可落（确已就绪） | — | — | — |
| `clarification` | ✓ | ✓ | ✓ | ✓（澄清评审疑问；改变范围则退回） | — |
| `design` | ✓ | ✓ | ✓ | ✓（记录方案结论；要改实现则退回） | — |
| `planning` | ✓ | ✓ | ✓ | ✓（调整交付或返工安排） | — |
| `execution` | — | — | ✓ | — | — |
| `review` | — | — | —（自检属于执行） | ✓ | — |
| `delivery` | — | — | — | ✓（显式关闭为 `done`） | — |

- **前期塑造动作贯穿非终态。** `proposal` 在建单时形成；`clarification` / `design` / `planning` 可在任何非终态发生并在评审反馈后继续；它们不因做了一次就打勾，也不自动改变状态。状态真正独占的是 `execution`、`review`、`delivery` 三关。`done` 后没有工作动作，只读留档；需要继续则显式重开。
- **动作不自动产生状态转换。** 写了方案文档不等于决定已采纳，开了 PR 不等于进入 `in_review`，评审通过文本不等于可以 `done`；反过来，状态也不会自动补出材料。只有“开始执行”“提交评审”“要求修改”“验收交付”等显式命令才改状态，且必须过 D2 与 D4。
- **详情动作块只显示动作与证据快照，不定义“进展”。** 当前状态允许的动作目录、可用性与已有证据快照分开展示（“已有材料 / 尚未产出 / 暂不可读”）；它不是历史、不评完成度。每个真实入口指向已有现场：建单、正文/评论、文档、会话、PR/评审页；已接的交付 / 重开调用 domain 状态命令，未接的现场不造样例。块自己不写库、不造动作引擎、不保存“已完成阶段”。真正的“进展”是系统活动，定义见 D10。

### D4 · 区分 Matter 本地硬门禁与 DSH 执行规范

forge 的流程规范把状态当关卡、动作在状态内、门禁要可判定且要有牙齿，这些结构保留。只搬结构，不搬 forge 的组织角色与字段；按 DSH 实际规范和 skill 落地出口条件。

| 转换 | Matter 本地硬门禁（权限在调用入口按共享表判定；其余同步在事务内） | DSH 工作流出口条件（由原主人判定，不复制） |
|---|---|---|
| `backlog → todo` | 合法转换、`baseRev`；无额外字段要求 | 认为值得排入；不要求 estimate、负责人或任务书，可由人或 Agent 显式决定 |
| `todo → in_progress` | 合法转换、`baseRev`；首次进入补空 `startDate` | 准备执行；代码改动在 DSH 工作树 / 分支中做，工作树路径不新增为 Matter 字段 |
| `in_progress → in_review` | 合法转换、`baseRev` | 实施者已按 `dsh-pre-push-checks` 自检：相关测试 / 类型 / 文档门禁通过，UI 有实际渲染证据；需要 PR 的变更已按 `dsh-pr-description` 写好四段式与 AI Usage，Agent Note 与升级指南等按触发条件更新。未跑或未接的检查必须如实登记，不能冒充通过 |
| `in_review → in_progress` | 合法转换、`baseRev`；同事务写规范事件 | 评审或检查给出需修改、CI 红或验收不满足；反馈留在平台 / 工单，返工不另建状态。谁提交的反馈仍受权限与身份约束 |
| `in_review → done` | 合法转换、`baseRev`；既有交付物 / 无交付物的理由门禁；失败仍返回 `issue/deliverable-required` | 代码变更由非实施者按 `dsh-code-review` 与仓库 UI / 文档检查验收，CI 与加权审批按仓库规则；PR 合并落地、交付物可定位。Matter 不解析评审文本、不自己算审批分，也不把“approved”写成可随便改的工单字段。无代码任务可用 `review` 文档或明确验收记录作为证据，但 Matter 只强制自己的交付物 / 理由门禁 |
| 任意非终态 → `canceled` / `duplicate` | 合法转换、`baseRev` | 通过显式决定关闭为取消或判重；原因留在评论或活动记录，本期不新增必填字段或表。判重不强制指向母单的字段，避免为状态机先造关系模型 |
| 终态 → `todo` | 仅显式重开、`baseRev` | 确认需要继续做；保留历史链接与理由，不自动恢复负责人任务或外部 PR 状态 |

Matter 只强制执行自己拥有的本地事实：调用入口的权限判定、合法转换、修订冲突、`done` 的交付物门禁与确定的本地副作用。DSH 的测试、文档、UI、PR 与审批门禁仍归 DSH 仓库、GitHub 和评审现场；Matter 详情只读呈现。以后若 forge/GitHub 适配器要以 PR 状态作为硬拦截，必须读权威快照并由该适配器明确声明规则，不能信任人手填的“已通过”或 skill 自述。

### D5 · 一次转换如何驱动变更

唯一写入口仍是工单域的 `setIssueStatus`（可加语义化别名，不新增第二个写面），由 Remote `matterIssues/setStatus`、`matter_issue/status` 与前端端口共同调用。流程固定为：

```text
调用入口（Remote / matter_issue / UI 端口）
  0. 适配器按共享权限表 decide：viewer 等无写权限者在触达域前被拒，不写任何东西
setIssueStatus(issueId, baseRev, target, noDeliverableReason?)
  1. 在事务里读当前工单：归属 workspace、未删除
  2. 校验 target 在 ISSUE_STATUSES；同状态则直接返回，不写任何东西
  3. 校验 baseRev 与 current → target 在 ISSUE_STATUS_TRANSITIONS；非法则拒绝且不写 activity/outbox
  4. 目标为 done 时执行交付物 / 无交付物的理由门禁；失败抛 issue/deliverable-required
  5. 准备同事务副作用：status；首次进 in_progress 且 startDate 为空时写 startDate
  6. 更新 issue（rev + 1）→ 写 activity(issue/status) → 写 outbox(issue/status)
  7. 提交；任何一步失败全部回滚
```

- **规范事件。** `activity` 与 `outbox` 共用同一 payload：`{ "fields": { "status": { "from": "todo", "to": "in_progress" } } }`。`@matter/events` 的 `eventOf` 已把 `fields` 作为标准 patch 透传，消费方只读 `patch.fields.status.from/to`，不再猜 `{from,to}` 被包成哪个键。事件 `rev` 是转换后的新修订，`actorId` 是实际发起者，`entity` 仍是 `issue / ISS-N`。既有其他事件类型的 payload 不在本提案顺手重写；状态事件先成为稳定规范。
- **稳定错误。** 非法跳转返回 `issue/transition-invalid`，details 带 `{ issueId, from, to, allowed }`；过期修订仍是 `issue/conflict`，不存在仍是 `issue/not-found`，关闭门禁失败仍是 `issue/deliverable-required`。工具与界面只按错误码处理并展示，不在客户端复制转换表判定。
- **消费者只从当前聚合与事件推导。** `issue/status` 是触发信号，不是“请把状态改成 payload 的 to”；消费者要更新平台投影时重读当前工单，用自己的幂等键与水位去重。

| 消费者 | 状态变化后做什么 | 幂等 / 失败边界 |
|---|---|---|
| `activity` 与 timeline 投影 | 同事务记下规范 `fields.status`；`rebuildTimeline` 从 activity 原样重放摘要 | 审计是本地事实；重建幂等，不把 outbox 再写回 activity |
| 实时流（Remote follow / SSE / MCP `matter_watch`） | 从 outbox 按 seq 推送规范事件；以后客户端缓存可只失效对应工单 | 游标推进，断线重连由现有流处理；不建第二套分发总线 |
| `@matter/sync-github` | 对 `issue` 的 outbox 事件重算完整 GitHub 投影；只读当前 issue，不拿历史 payload 覆盖 | 投影 hash 相同则跳过，不相同才 PATCH；细状态都映射 GitHub `open`，所以 `backlog / todo / in_progress / in_review` 互转不会产生 GitHub 更新，只有 `done` / `canceled` / `duplicate` 的关闭原因与重开为 `open` 才真正同步。这是预期镜像，不是失败 |
| GitHub 回站 | 外部修改仍只记 `issue/external-conflict`，不自动改本地状态；无 Webhook 时只在轮询时发现 | 保持 Matter 主源与已有防回声 hash；不接 GitHub Projects，不新增状态 label |
| 前端与 `@matter/client-data` | 状态选择器只列当前状态允许目标；写后按返回 DTO / 重新读取更新；`ui-matter` 远程源独占订阅 `matterEvents/follow`，按 `issue:*` 失效列表、按 `issue:<id>` 失效对应详情，reset 调 `dispatchReset` 全量失效并复位游标，断线按缓存游标退避重连；页面经 `subscribeChanges` 重读 | 事件只触发失效/重读，不把 payload 当新状态写回；缓存与页面不保存第二套状态机；缺少实时 host 时退回一次性读取与写后失效，不伪造推送 |
| forge / GitHub PR 事件适配器（后续，不在本期） | 若接入，作为显式命令调用域：PR 打开 / 重开可请求开始或提交评审，请求评审可请求进入 `in_review`，changes requested 请求退回 `in_progress`，merged 仅在本地交付门禁通过时请求 `done` | 适配器不直接写库、不绕过转换表；每条命令带幂等键与权威快照，冲突或门禁失败留给域裁决；本期不实现、不把它宣称为自动状态同步 |

GitHub Projects 完全不进这张图。Matter 的 `project` 是自己的工作范围；GitHub Projects 不映射、不读写 ProjectV2 的 Status / Priority / Start Date，也不把细状态伪装成 label。

### D6 · 状态驱动读取面与入口

- **一张纯目录表供宿主与界面共用。** `@matter/vocab` 增加 `ISSUE_STATUS_TRANSITIONS` 与 `ISSUE_ACTIONS` / `ISSUE_STATUS_ACTIONS` 纯常量（动作只作流程提示，不持久化）；`@matter/issue` 用同一转移表兜底校验。两者关系由测试覆盖：每个状态有转移定义、每个动作有适用状态、终态无工作动作、转换表目标都在词表内。
- **读面返回派生建议，不新增存储。** 工单详情服务 / DTO 可以带 `allowedTransitions` 与 `actions` 投影，由当前状态从 vocab 表纯计算；工具 `matter_issue/get` 可返回同样提示，让 Agent 在改状态前先知道允许目标与下一步动作入口，减少无效写入。没有新表、新列、迁移或缓存字段。
- **skill 不进稳定投影。** `actions` 只带动作 ID、定义与入口类型，不带硬编码 skill 名、skill 路径或“已具备 skill 指引”布尔值；DSH skill 清单随仓库与版本变化，宿主要提示时另行只读提供，不改 Matter 词表。
- **界面只做渲染与发起。** 属性里的状态胶囊只给合法目标；不合法的目标不出现，若要解释原因则显示当前状态而不是伪造禁用状态。动作块把“可用动作”与“证据快照”并排，不充当历史活动流：已接的交付 / 重开才经 `MatterIssueSource.setStatus` 调用域；未接会话 / PR 现场不显示样例。界面不通过材料存在推断动作已完成，也不把它当进展。进展应由 D10 的活动投影呈现。
- **Agent 工具仍以域为准。** `matter_issue/status` 的最短路径是 `get` 读允许目标 → 显式 `status` 带当前 `baseRev`；工具描述提示按 DSH 规范执行动作，但不把 skill 名或文本输出当作状态条件。viewer 写入仍在 `decide` 被拒，原生工具与 MCP 共用同一契约与权限表。

### D7 · 落地切片与可验证出口

| 切片 | 范围 | 可验收出口 |
|---|---|---|
| S1 状态机与规范事件 | `@matter/vocab` 纯表与动作目录；`@matter/issue` 转换/门禁/no-op/`startDate`/规范 payload；新建缺省改落 `backlog`；重开只回 `backlog`；controller 与新错误码；tool 透出错误 | 非法跳转、同状态、过期修订、viewer 拒写、无交付物关闭的负向用例全部有可观察结果；outbox / activity 的 `fields.status.from/to` 正确且失败无残留 |
| S2 入口与展示 | 状态选择器只列合法目标；详情动作块展示当前状态动作、可用性与证据快照（不定义进展）；读面带派生 allowedTransitions/actions；文档与本地化 | 真机打开真实工单：不同状态下可用动作不同；已接的交付 / 重开落到真实域，未接会话 / PR 入口诚实记为不可用；完成动作不自动改状态，显式交付仍被门禁裁决；不出现样例冒充证据；历史进展由后续 activity 块按 D10 接入 |
| S3 下游与后续适配 | 实时消费者按规范字段消费；`sync-github` 验证细状态 skip、关闭与重开同步；前端缓存事件失效已接入 `matterEvents/follow`（ISS-14）并单测 / 真机接线；forge / GitHub PR 适配器由 T10 裁决决定不默认启用（ISS-16 已取消） | 细状态互转不 PATCH GitHub、`done/canceled/duplicate` 与重开按 hash 同步；外部冲突不改本地状态；事件只使依赖读取失效、reset 全量重读、断线按游标续流并随插件销毁；未启用权威 PR 适配器时不宣称自动驱动 |

必须覆盖的变异与边界：删除转换表校验必须让非法跳转用例变红；去掉 `done` 交付物 / 理由判定必须让关闭失败用例变红；把同状态写成推进 rev 必须变红；把 payload 改回裸 `{ from, to }` 必须让事件字段断言变红；把 `startDate` 初始化写到已存在日期上必须变红。真机验证至少走一条真实工单：从允许状态开始执行 → `in_progress` 首次自动填开始日期 → 显式提交评审 → 退回返工 → 验收交付，并在 Matter 页面与本地库看到同一状态与事件。

### D8 · 与 DSH 当前流程的对比：规范层可对齐，运行时状态层仍有差异与冲突

对照 DSH 官方仓库当前实现（`AGENTS.md`、`.agents/skills/`、`.github/issue-management/`、`.github/review-ownership/`）：可对齐的是执行规范、证据归属与审查原则；不能假装已经对齐的是状态承载、状态词表、PR 自动流转、验收硬门禁与字段口径。

| 维度 | DSH 当前流程 | 本提案 Matter | 差异、冲突与处置 |
|---|---|---|---|
| 流程规范与 skill | 由 DSH `AGENTS.md` 与 `.agents/skills/` 按任务面触发：PR 描述用 `dsh-pr-description`，评审用 `dsh-code-review` / `dsh-client-ui-ux`，推送前用 `dsh-pre-push-checks`，文档与升级指南按触发条件；DSH 没有七动作词表，skill 不直接读写工单状态，覆盖缺口见 D9 | `proposal / clarification / design / planning / execution / review / delivery` 是 Matter 自己的动作标识；只把 DSH skill 当作执行协议参考 | 不对 action ID 声称是 DSH 原生标准；不用 Matter 状态去强制加载 skill，也不新增 DSH skill 或改 Agent preset。状态只提供入口与建议，skill 仍由工作类型触发 |
| 状态载体与主源 | GitHub Issue 原生 `state` / `state_reason` 加 GitHub ProjectV2 自定义 `Status`；`.github/issue-management` 的 `Issue lifecycle` 工作流直接写 ProjectV2 状态，以 GitHub / Project 为流程现场 | Matter 本地 `issue.status` 是主源；`@matter/sync-github` 只镜像 Issue 原生 open/closed 与既有关闭原因，不读写 GitHub Projects | **直接冲突**：Matter 状态变化对 DSH 的 Project Status 自动化不可见，DSH 自动化写 Project Status 也不写 Matter。本期按范围排除 GitHub Projects，Matter 状态只在本地驱动自己的读取面与 outbox；不得宣称与 DSH Project Status 同步。若目标仓仍启用 DSH lifecycle，两套状态会并存漂移，接入前必须决定由谁作主或做显式桥接 |
| 状态词表与粒度 | Project 配置的七个 Status：`Inbox`、`Backlog`、`Ready`、`In progress`、`In review`、`Done`、`No action`；新开 Issue 进 `Inbox`，重开回 `Inbox` | 七个状态：`backlog`、`todo`、`in_progress`、`in_review`、`done`、`canceled`、`duplicate`；本提案新建缺省 `backlog`，重开回 `backlog` | **不一一对应**：Matter 不新增 `Inbox` / `Ready`，`backlog` 合并表达未分诊与待排期，`todo` 对应 Ready；DSH 只有 `No action` 一个非行动终态，Matter 保留 `canceled` / `duplicate` 两种原因。仅作语义映射，不做字段或枚举同步 |
| 自动转换规则 | PR `opened` / `reopened` / 改正文触发 `implementation`：可从 `Inbox` / `Backlog` / `Ready` 直接前进到 `In progress`；`review_requested` 可把任意较早活跃状态推到 `In review`；只有自动化主体负责的 `In review` 才会被 `changes_requested` 退回 `In progress`，人类覆盖受保护；approved / comment / dismiss / push / label / assignee 不改状态；终态受保护 | 严格转换表：`backlog → in_progress`、`todo → in_review` 等均禁止；重开只到 `backlog`；PR / forge 自动转换本期不实现，后续适配器只能发显式域命令 | **规则冲突**：DSH 自动信号允许跳级且是前向单调，Matter 要逐关且拒绝跳级；若把 DSH 命令原样转发会被 Matter 拒绝。未来适配器必须逐条定义“信号 → Matter 合法命令”，不能照抄 DSH 工作流；在适配器与冲突策略确定前，DSH PR 事件不自动改 Matter 状态 |
| 评审、加权审批与完成 | 独立评审者按 `dsh-code-review` 审查；PR 合并要求有效 `APPROVED` 达到加权分（防作者/机器人自批、`CHANGES_REQUESTED` 阻塞），checks 由仓库 CI 裁决；PR 合并使 Issue 关闭，DSH lifecycle 再把 Project Status 写为 `Done` | `in_review → done` 的域内硬门禁只有交付物链接或无交付物的理由；`issue.write` 权限即可发转换，Matter 不复算审批分、不验证评审者是否独立于作者；外部评审只读展示 | **语义冲突/未闭合**：Matter 的 `done` 是“本地验收与交付记录齐全”，不等于 DSH 的“已获加权批准并合并”；单机上同一 owner 可以本地关单。未接权威 forge/GitHub 校验前必须明说这一差异，不能把本地 `done` 当成 DSH 合规证明；若要硬门禁需另立适配器提案 |
| 开始日期 | PR 打开（包括正文只有信息性引用的 Issue）时，用 PR 创建日期在 `Asia/Shanghai` 初始化空的 Project `Start Date`，已有值保留；PR title-only 编辑不触发实现信号 | 首次进入 `in_progress` 时在 Matter 事务内初始化空的 `startDate`，已有值保留；不写 GitHub Project 字段 | 语义近似但触发点不同：DSH 看 PR 创建，Matter 看状态进入执行；`startDate` 在字段矩阵里是 Matter-only，本期不冲突，但不能把两者当作同一字段同步 |
| Issue 类型、优先级与标签口径 | DSH 当前 Issue 用原生 Issue Type（Feature / Bug / Task）；Issue Priority 以 Project 自定义 `Priority` 字段校验；PR 使用封闭 `kind/*`、`area/*` 等标签规则（详见 DSH 的统一标签 Note 与 Issue policy） | 本分支既有 `@matter/vocab` 字段矩阵把 `issueType` 投到 `enhancement` / `bug` / `task` 标签、`priority` 投到 `priority/p0–p3`，并明确不接 GitHub Projects 字段 | **另一层口径冲突**：若目标仓库是当前 DSH 官方仓，Matter 的 label 映射并不等价于原生 Type 与 Project Priority。本提案不顺手改字段矩阵；在对接 DSH 仓前需另案决定是改投射、改用原生 Type/Priority 适配器，还是限制到仍接受该标签约定的仓库 |

语义映射只用于讨论与以后的适配设计，不是同步契约：

| DSH Project Status | 本提案最近的 Matter 状态 | 说明 |
|---|---|---|
| `Inbox` | `backlog` | 刚收录未分诊，不单独新增收件状态 |
| `Backlog` | `backlog` | 已记录但未承诺排期 |
| `Ready` | `todo` | 已就绪可以开始 |
| `In progress` | `in_progress` | 正在执行 |
| `In review` | `in_review` | 已提交待评审与验收 |
| `Done` | `done` | 本地交付记录；是否等于 DSH 平台验收需权威适配器才能判断 |
| `No action` | `canceled` / `duplicate` | DSH 单一非行动终态在 Matter 保留两种关闭原因 |

冲突分三类处置：

- **本期明确排除**：GitHub Projects / ProjectV2 读写、Project Status 映射、Project Priority / Start Date 投射、DSH `Issue lifecycle` 工作流的替代实现。Matter 状态机不依赖它们，也不声称替换它们。
- **保留并诚实标注的差异**：动作 ID 是 Matter 规范而非 DSH 词表；Matter 把 DSH 的 `Inbox` 收入 `backlog`、把 `No action` 拆成 `canceled / duplicate`；严格逐关与 DSH PR 信号跳级不同；开始日期触发面不同。
- **接入 DSH 仓前必须另案裁决的冲突**：目标仓库到底以 Matter 状态还是 GitHub Project Status 为任务流转主源；DSH `Issue lifecycle` 是否停用或改为向 Matter 发命令；PR 信号如何映射合法 Matter 转换及人类覆盖；`done` 是否要求权威评审/合并证据；Issue 类型与优先级投射如何对齐当前 DSH 原生 Type / Project Priority。在这些决策前，本提案只对齐 DSH 的执行规范与证据边界，不宣称与 DSH 实际看板或自动化闭环兼容。

### D9 · 七动作的 skill 覆盖调研：部分有指引，多个缺口，且不是一一对应

调研范围是 DSH 官方仓库当前 22 个 `.agents/skills/`、其 preset 内置的 `dsh-doc` / `dsh-upgrade-plugin`、Issue 模板与 GitHub 规则；Matter 引入的本地化 skill 作为对照。结论是：DSH skill 主要是代码、文档、UI 与评审等具体改动面的质量协议，并不覆盖完整工单流程；没有任何 DSH skill 以 Matter 状态或七动作作为触发条件，也没有一个动作对应一个 skill。

| 动作 ID | 直接或邻接的 skill / 规范 | 覆盖判断 | 缺口或冲突 |
|---|---|---|---|
| `proposal` | Issue 模板 `.github/ISSUE_TEMPLATE/{feature,bug,task}.md` 提供 Problem / Motivation / Behavior / Deliverables 骨架；`dsh-find-simplifications` 只为“简化提案”写 Problem / Proposal / Alternatives / Acceptance / Risks，并负责证据与范围；`dsh-doc-writing`、`dsh-prose-standard` 只在提案落成 Markdown 文档时管写作与格式 | 缺口 | 没有面向一般 feature / bug / task 的提案 skill；Issue 模板是 GitHub 表单，不是 skill。`dsh-find-simplifications` 只针对删减既有义务，不能当所有提案的通用方法；把任何文档写作 skill 说成提案 skill 会混淆编辑质量与提案是否值得做 |
| `clarification` | 无专用 skill。`dsh-doc-writing` / `dsh-prose-standard` 只在把澄清结果写进文档或评论时约束文字；`agent-experience` 面向工具、skill 与多步工作流设计，不用于澄清产品需求；`dsh-find-simplifications` 仅在简化调研时要求约束与证据 | 缺口 | 没有需求澄清、验收标准推导、范围确认、冲突需求处理的 skill；DSH 在这一步依赖提出者 / 实施者 / 负责人直接沟通与仓库常识，不能指望模型自动按 skill 得到可判定验收基线 |
| `design` | 无通用方案设计 skill。领域守卫是零散的：`dsh-error-handling` 设计失败路径，`dsh-session-projection` 设计会话 projection，`dsh-client-ui-ux` / `dsh-responsive-ui` 设计 UI，`dsh-ci-test-reliability` 设计高风险测试，`agent-experience` 设计模型可见工具 / skill / 工作流，`dsh-find-simplifications` 只做简化取舍。`dsh-archive-agent-notes` 管 Agent Notes 的 supersession、保留与归档，不是方案比较方法；`dsh-doc-writing` 管文档格式，不判断方案好坏 | 只有领域局部指引，通用缺口 | 没有架构、方案备选比较、成本/风险权衡、设计决策记录的统一 skill。把归档 skill 或写作 skill 当“设计 skill”会跳过方案论证；普通代码的方案设计仍依赖仓库 `AGENTS.md`、核心规范、Agent Notes 与人工判断 |
| `planning` | 无专用 skill。`dsh-find-simplifications` 要求实质提案写 Acceptance criteria 与 Risks，只是提案模板的一部分；`dsh-pre-push-checks` 只选推送前检查，不是计划；`dsh-ci-test-reliability` 只设计测试；`agent-experience` 只设计 skill / 多步工作流。DSH 的 plan / timeline / todo 是运行工具，不是 plan skill | 缺口 | 没有工作拆分、依赖顺序、里程碑、验证与回滚规划的 skill。会话内 `plan` / `tool-todo` 的待办不能自动等同或替代持久计划文档；不能把 `dsh-pr-description` 的 Testing 模板倒过来当执行前计划 |
| `execution` | 按改动面有较充分但非全覆盖的指引：文档与文字用 `dsh-doc-writing`、`dsh-prose-standard`、`dsh-trim-cot-leakage`；破坏外部可感知表面用 `dsh-create-upgrade-guide`；失败路径用 `dsh-error-handling`；UI 用 `dsh-client-ui-ux`、`dsh-responsive-ui`、`record-browser-gif`、官方图标用 `dsh-official-plugin-artwork`；测试可靠性用 `dsh-ci-test-reliability`；性能用 `dsh-speed-up-perf`；会话 projection 用 `dsh-session-projection`；简化用 `dsh-find-simplifications`；模型可见工具 / skill 用 `agent-experience`；推送前自检用 `dsh-pre-push-checks`；写 PR 描述用 `dsh-pr-description` | 改动面触发，覆盖较好；没有通用“实施 skill” | 普通代码改动没有专属 skill，靠 `AGENTS.md`、core-guidelines、defensive-patterns 与领域文档；`dsh-pre-push-checks` 明确只选覆盖 diff 的最小证据、CI 才负责穷尽覆盖，不能把它包装成全量检查或通过凭证。若 Matter 按状态一次加载全部执行 skill，会制造固定清单并与按需触发冲突 |
| `review` | PR 代码评审有 `dsh-code-review`；插件生命周期专项有 `cordis-styling-nitpicking`；UI 评审有 `dsh-client-ui-ux`、`dsh-responsive-ui`、`record-browser-gif`；错误、测试可靠性、文档与 prose 分别有对应评审规范。加权审批、有效评审与 CI 由 `.github/review-ownership/` 与工作流裁决，不是 skill | 代码 / UI 强，非代码交付缺口 | `dsh-code-review` 明确是 PR 场景的指导而非完整清单，要求在真实 base/head 上读 diff 与周边代码；用它评需求文档、方案或计划会脱离触发条件。`cordis-styling-nitpicking` 只报有证据的 P0 生命周期问题，不是全面审查。没有对提案 / 澄清基线 / 方案设计 / 计划进行独立验收的 skill；这类 `in_review` 只能由负责人或关联 review 文档按验收标准判断 |
| `delivery` | 无通用交付 / 收口 skill。`dsh-pr-description` 管 PR 四段式与 AI Usage（创建或更新 PR 时）；`dsh-pre-push-checks` 管推送前证据；`dsh-create-upgrade-guide` 管破坏性变更的升级指南；`dsh-archive-agent-notes` 管 Agent Note 的保留、归档与冻结，不负责一般产品交付；`dsh-merging-stacked-prs` 只适用于官方 stacked PR 的合并，普通单 PR 不由它指导；`dsh-translate-docs` 只手动运行双语文档流程 | 缺口；只有窄场景和收尾文档指引 | 没有交付清单、合并落点核验、`Fixes #N` 收口、交付物完整性、无交付物的理由审查、发布/通告的统一 skill。GitHub 规则与 Matter 域门禁负责可机检部分，但“是否真的交付”仍是负责人判断；不能把 stacked-PR skill 或归档 skill 当通用交付 skill |

按动作归纳：

- **明确缺口**：`proposal`（一般提案）、`clarification`、`planning`、`delivery`（通用收口）没有专用 skill；`design` 只有领域局部守卫，`review` 只覆盖代码 / UI / 专项，对需求、方案、计划等非代码交付没有验收型 skill。
- **有覆盖但触发面较宽**：`execution` 的每个具体改动面大多有 skill，但没有一个“执行”总 skill，普通代码依赖仓库常驻规范；`review` 的 PR、UI、插件生命周期覆盖较强。
- **有明确边界的邻接 skill**：`dsh-find-simplifications` 只做有证据的简化提案；`dsh-error-handling`、`dsh-session-projection`、`dsh-ci-test-reliability`、`dsh-client-ui-ux` 只覆盖各自设计面；`dsh-archive-agent-notes` 只管决策记录生命周期；`dsh-merging-stacked-prs` 只管 stacked PR；不能把这些窄 skill 泛化为通用提案、设计、规划、验收或交付 skill。

skill 与本方案的冲突和处置：

1. **触发方式冲突：按改动面，不按状态。** DSH skill 的 description 以任务或产物为触发条件；没有 skill 订阅 `matter_issue/status`，也没有证据表明按 `backlog / in_progress / in_review` 加载 skill 会得到正确覆盖。处置：Matter 状态只决定可用动作与入口，skill 仍由 Agent 按 DSH 自身规则与任务面选择；状态机不自动加载、不强制完成、不记录“skill 已执行”。
2. **多对多，不能硬编码一一映射。** `dsh-client-ui-ux` 同时指导 UI 设计、执行与评审；`dsh-error-handling` 同时指导失败路径设计与评审；`dsh-doc-writing` 可横跨澄清、方案、执行、评审与交付文档；`dsh-pre-push-checks` 既在提审前自检，也会在返工推送前重跑；`dsh-find-simplifications` 可出现在提案、方案与评审。处置：动作目录与 skill 目录解耦；`@matter/vocab`、域与 DTO 只保存动作 ID / 可用性与定义，不保存 skill 名作为契约或持久化值；需要给用户提示时由宿主按部署仓库的指引另行提供，不写进 Matter 通用状态机。
3. **把评审指导当审批结论会冲突。** `dsh-code-review` 自述为 guidance not complete checklist；`dsh-pre-push-checks` 自述选最小证据且 CI 拥有穷尽覆盖；加权 approval 是独立 GitHub 规则。处置：动作 `review` 的完成证据看权威评审记录、检查与审批规则；skill 被加载或审查者写了报告不等于通过；Matter 不复算、不解析文本。
4. **缺口不能靠改名或硬塞邻接 skill 填平。** 把 `dsh-doc-writing` 标成澄清 skill、把 `dsh-archive-agent-notes` 标成设计 skill、把 `dsh-pr-description` / `dsh-merging-stacked-prs` 标成交付 skill，会让模型在错误时机拿到不匹配的指令，并掩盖真实无指引的事实。处置：方案不新增 Matter 内“平行动作 skill”或假 coverage；动作入口如没有专用 skill，就不显示 skill 指引，仅给动作定义与仓库现有规范 / 模板入口（例如提案用 Issue 模板，非代码评审由负责人按验收标准验收）。
5. **skill 缺口不妨碍状态机落地，但限制承诺。** Matter 可以实现动作目录、可用状态、域门禁与规范事件；不能承诺“每个动作都有 DSH skill 指导”或“加载某个 skill 就能通过 `review` / `delivery`”。若后续要补 DSH skill，归 DSH 仓库另案评估，优先考虑澄清、方案设计、规划与通用交付收口；本提案不修改 DSH skill，也不要求 DSH 仓为 Matter 状态机新增技能。

### D10 · “进展”是系统活动的派生读取，不新增持久概念

评估后把动作与进展彻底分开：

- **动作是能力，不是进展。** `ISSUE_ACTIONS` / `ISSUE_STATUS_ACTIONS` 回答“现在允许做什么、从哪里进入”；动作没有完成度、不存储被执行次数。详情块标题改为“动作”，展示能力目录与证据快照（有材料 / 尚未产出 / 暂不可读）仅作参考，不能计分、不能换算百分比、不能推导阶段通过。
- **进展是系统已经发生的活动。** 一条进展事实必须是具体来源的明确活动记录：Matter 本地 `activity` / `outbox`（创建、字段与正文变更、状态转换、指派、文档关联等，与业务写入同事务）；后续可接入 DSH 会话的任务树 / 待办 / 评审投影与 GitHub / forge 的 PR / 检查快照（显式关联后只读）。定义上包含来源 owner、活动类型、关联对象（issue / 文档 / 会话 / PR）、actor、发生时间、规范化摘要或字段 patch、可回查引用；不从正文关键词、材料有没有或动作卡片猜。
- **不新增持久领域概念。** 不新增 `progress` / `stage` 表、列、枚举或写接口，也不把阶段完成度存进工单或 `props_json`。现有 `activity` 是本地事实日志，`outbox` 是事务发布流，`timeline_entry` 可由 `activity` 重建；它们已经承载“发生过什么”。外部系统的活动仍归 DSH / GitHub / forge，Matter 不复制 transcript 或 diff。
- **如需新的读取面，只加派生视图。** 若 UI 以后要按工单聚合“进展”，由宿主新增只读的 `IssueActivityView`（或在旧详情规划中落 `activity` 块）合并已有来源并按来源类型分区：Matter 活动、DSH 执行活动、PR / 评审活动各归其源、各标更新时间与可读状态（空 / 有记录 / 暂不可读），不合成一份新的权威历史。读取视图可以缓存或复用 timeline 投影，但没有写入端，也不成为状态机输入；DTO 名称若需要可叫 `IssueProgressView`，语义始终是活动列表而非阶段完成度。
- **当前交付与未接项。** 动作块只显示能力与证据快照，不等同于进展；真正的活动块见 D12，当前已接入 Matter 本地 `activity` 事实与 Remote，不分页复制内容。DSH 会话 / 评审与 GitHub / forge PR 外部来源仍未接入真实 Remote，保持独立后续；在此之前页面只显示本地真实活动，不伪造外部时间线。GitHub Project Status 仍未接入，不作为活动来源。

### D11 · DSH 冲突裁决：当前范围不接双轨，保持 Matter 本地主源

T10 / Matter ISS-15 对 D8 未闭合冲突作出当前范围的产品裁决，取代 D8 中“待另案裁决”的状态；日后若接入 DSH 仓需新建提案或显式重开决策，不把本裁决读作两套运行时已经对齐：

1. **状态主源：Matter 本地唯一。** `issue.status` 是 Matter 工作区内工单流转唯一可写主源，`backlog / todo / in_progress / in_review / done / canceled / duplicate` 不映射、不读写 GitHub ProjectV2 Status / Priority / Start Date，也不自动同步 DSH `Issue lifecycle` 的 Project automation。GitHub 仅保留既有 `open/closed` 与关闭原因的异步镜像。若目标仓启用 DSH Issue lifecycle，其 Project 状态是外部独立看板，不能写回 Matter，Matter 也不声称更新它；接入前需停用/隔离该 automation 或另立适配提案。
2. **完成门禁：`done` 只表示 Matter 本地验收与交付记录齐全。** `in_review → done` 强制 `deliverable` 链接或 `noDeliverableReason`；不要求也不复算 DSH 独立评审、加权审批、CI 或合并。DSH 的 PR / review / checks 仍归 GitHub / forge，只能作为只读外部证据，不得在 Matter 存 `approved` 字段或把本地 `done` 当作 DSH 合规证明。
3. **PR / forge 自动转换：当前不采用。** 不实现权威 PR/forge 适配器，不把 DSH Project workflow 信号转发为 Matter 命令；T11（ISS-16）据此取消，未来若需要自动驱动必须重开并提交新的适配提案（带幂等键、权威快照、合法转换映射、人类覆盖与系统 actor 规则），不在本状态机内偷跑。外部 PR/merge 默认不自动改本地状态，人工或工具显式动作才走 `setIssueStatus`。
4. **字段口径：维持本仓已确认的 label 对齐，不接 DSH 原生字段。** 沿用 `ISSUE_GITHUB_FIELD_ALIGNMENT`：`issueType` → `enhancement/bug/task` 标签、`priority` → `priority/p0-p3`、`areas` → `area/*`；`kind/startDate/dueDate/projectId` Matter-only，`milestone/parentId` deferred，`assignees` 双通道。当前 DSH 官方仓的原生 Issue Type / Project Priority 口径与之不同，明确记录为上游兼容差异；不为对齐它改现有已确认字段矩阵或新增 label，需对接官方仓时另立字段适配任务。
5. **skill 缺口：Matter 不新增平行 skill。** 通用提案/澄清/方案设计/规划/交付收口缺口按 D9 归 DSH 仓另案；七动作目录仍是 Matter 自己的流程能力提示，不声称每个动作都有 DSH skill 或由状态自动加载。

### D12 · 活动前端表达：参考 Linear / Forge 的紧凑时间线，以声明表与 kind 注册表扩展

活动块（`activity`）与动作块分离，数据走只读 `matterIssues/getActivity`：先读 Matter 本地 `activity` 真源并规范化为 `{ source: "matter", kind: "event", eventType, seq, actorId, at, payloadJson }`，按最新在上分页；`beforeSeq` 页游标，不建新表、不复制 transcript / diff。`payloadJson` 保留事件细节供描述表消费，未知事件不直接吐出英文原名。

前端参考 Linear 与 Forge `activity-stream` 的信息结构：紧凑单列时间线、24px 节点圆与连线、状态 / 优先级专属图标与 tone、`from → to` 胶囊、actor 与确定性时间、显式空 / 错 / 暂不可读 / 旧页加载态、显示更早活动；视觉完全使用 Matter 的 DSH 语义令牌与现有图标 / CSS Module，不复制 Forge 的组件、事件词表或硬编码操作者。评论 composer 槽位与 DSH / PR 富条目待对应域接通后再扩展。

扩展分三层，新增情况不改容器：

- **事件描述表**（`activity-events.ts`）：`ACTIVITY_EVENT_DESCRIPTORS` 登记每个事件类型的本地化文案、图标键、tone 与字段胶囊格式；当前覆盖本地工单全部事件，测试固定列表，未知类型使用本地化通用句。
- **kind 渲染注册表**（`activity-registry.tsx`）：规范化 `kind` 选择渲染件，核心注册 `event`，并公开 `registerActivityKind(kind, renderer)` 返回 disposer；新来源只需先归一化为条目再注册 kind，未注册 kind 显式显示“不支持”而不静默丢失，不按事件名写巨型分支。
- **视图与分页**：同一行渲染由描述表数据驱动；时间线密度 / 收起 / 排序变化属于视图配置，未来 cards 变体只换呈现，不改变事件真源。事件到达经现有 `subscribeChanges` 使活动块重读最新页；reset 同理。

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| 把七个阶段再做成第二套状态机或必填七步审批 | 一张单会同时有两组进度；DSH 的工作类型差异大，UI 与文档的 skill 触发条件不同，强制每单走完七步会把只读导航变成流程负担，且与 Matter 已有七态冲突 |
| 继续只做只读材料目录，状态仍可任意改 | 读者知道缺什么材料却不能从状态得到下一步；非法跳转、同状态写事件与不稳定 payload 继续存在，状态驱动的自动化没有可靠输入 |
| 整体照搬 forge 状态机：Lead / builder、estimate、任务书、四段施工图、`write_scope`、工作树字段、done 前收树 | 这些是 forge 的组织角色与研发制度，不是 DSH 规范。DSH 没有强制 estimate 档位或每单施工图，工作树与 PR 由 DSH 工具和 GitHub 管；搬进来会造出 Matter 不拥有的必填字段与假门禁 |
| 让 GitHub Projects 的 Status 成为细状态来源或双向同步 | GitHub Projects 对应 Matter 的 project，不是工单状态。需要额外 Project 配置、GraphQL 权限与冲突规则；本期明确排除，细状态留在 Matter，GitHub 只保留既有 open/closed 粗镜像 |
| 从 PR / 文件 / 会话内容自动推状态，或把 skill 文本输出当审批 | 开了 PR 不等于提交评审，写了方案不等于通过；外部事实由 GitHub / forge / DSH 拥有，只能经权威适配器显式发命令，不能扫描文本猜 |
| 在 Matter 域内重新执行 DSH 的测试、文档、审查门禁 | 会复制第二份规则并与 DSH 仓库漂移，也会挡住非代码任务；Matter 只强制本地拥有的调用权限、转换、修订与交付物门禁，其余由宿主规范与平台负责 |

## Consequences

正向：

- 工单状态第一次有明确含义与边界：任何客户端、工具或 Agent 都不能再绕过跳关，`in_progress`、`in_review`、`done` 分别对应执行、独立评审与验收交付；状态事件有稳定的 `fields.status.from/to`，审计、实时流与 GitHub 投影共用同一事实。
- 七阶段从展示目录升级为可执行动作目录：人和 Agent 在任意非终态都能 `clarification`、`design`、`planning`，真正 `execution`、`review`、`delivery` 有清楚的状态与 DSH skill 指引；不新增第二组状态、工具执行引擎或持久“阶段完成度”。
- 在 DSH 执行规范层对齐其轻量原则：不强制 estimate、任务书、每单 ADR 或所有 skill；只在触发面调用相应规范，但运行时的 GitHub Project 状态与自动化不作为已对齐范围。GitHub 仍只做粗粒度镜像，不需要 Projects 权限或新 label。
- 本地转换与事件规范化不需要数据库 schema 迁移，现有交付物门禁与 outbox / sync-github 幂等模型继续复用。

代价与风险：

- 严格转换会拒绝过去可用的捷径（例如 `todo` 直接 `done`、`backlog` 直接 `in_progress`）；需要同步所有调用方与测试，并接受存量单保持原状态、只约束未来转换。
- DSH 的检查、评审、审批与文档门禁不由 Matter 域强制，所以 Matter 不能宣称“关闭即代表所有 DSH 检查通过”，只能出示本地门禁结果与外部证据入口；若要硬拦截外部条件，必须另接权威适配器。
- 动作目录只提示可用工作，不保证动作已做或材料齐全；UI 与 Agent 仍需按证据区分“尚未产出”与“暂不可读”，不能把空目录伪装成完成度。
- DSH skill 并非每个动作都有，且按改动面触发；动作目录只提示工作与入口，不承诺所有动作有 skill 指引，也不能把邻接 skill 冒充专用 skill。缺口不影响 Matter 状态机实现，但影响后续 Agent 自动化的预期边界。
- 后续若接 PR 事件适配器，需要单独设计 idempotency、系统 actor 与外部快照过期处理；本期未实现前，相关自动化保持不可用而不是半真半假地运行。
