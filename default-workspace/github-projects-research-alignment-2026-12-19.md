# GitHub Projects（Projects v2）调研与 Matter 数据对齐

> 类型：调研工作稿（非决策记录）。调研日期：2026-12-19。本文补充 [Linear 与 Plane 的 Project 调研](linear-plane-project-research-2026-12-19.md) 未覆盖的 GitHub 原生 Projects；Matter 的取舍与阶段见 [Matter 项目域开发规划（Project v2）](../.agents/notes/proposed/architecture/2026-12-19-matter-project-delivery-plan.md) D2.5 与 JP6。

## 0. 结论先行

GitHub Projects v2 不是 Linear / Plane 那种「Project 拥有工单」的项目记录，而是**横跨 issue 与 pull request 的可配置规划画布**：一个 `ProjectV2` 拥有字段定义、视图、工作流、模板、README 与状态更新；真正的工单仍是仓库里的 `Issue`，项目里的每一行是 `ProjectV2Item` 引用（`content` 为 Issue、PullRequest 或仅存在于项目的 DraftIssue）。一个 issue 可以同时出现在多个 Projects v2；迁移或归档的是 item，不是 issue。内置字段从 issue/PR 实时同步，自定义字段的值属于该项目的 item，组织级 issue fields 又是第三层。

因此数据对齐不能做成 `GitHub ProjectV2 ↔ Matter project` 的一对一拷贝。正确口径是：

| GitHub 对象 | 对齐到 Matter | 方向与权威 |
|---|---|---|
| `ProjectV2` | 可选绑定到 Matter Project 的外部规划画布引用 | 外部链接/只读快照；不覆盖 Matter 项目状态、日期、里程碑 |
| `ProjectV2Item` | 远程项目与 issue/PR 的 many-to-many 成员关系 | 不能写进 Matter 的单一 `issue.project_id`；只作外部映射 |
| `Issue` / `PullRequest`（item.content） | 既有 Matter Issue ↔ GitHub issue 同步、PR 外部链接 | 仍是原域真相；Project item 不复制一份工单 |
| `ProjectV2StatusUpdate` | Matter `project_update` 的近亲 | 可对齐健康度与时间线报告；枚举 5 对 3、日期精度与正文格式有损，不能盲目双向 |
| `ProjectV2View` / `ProjectV2Field` / workflows | 外部配置，v1 只读展示 | 不映射成 Matter 项目状态/标签/里程碑 schema |
| `DraftIssue` | 无直接对应；未来可显式「导入为 Matter Issue」 | 不自动成为 Matter 工单，Matter 工单也不自动发布成草稿 |

## 1. 取证范围

- GitHub Docs 仓库 `github/docs` main `92b5c4d` 的 `content/issues/planning-and-tracking-with-projects/**`：`about-projects`、`best-practices-for-projects`、`quickstart-for-projects`、字段类型页、待办与归档、视图、automations、insights、templates、access、export、`sharing-project-updates` 等 Markdown。
- `https://docs.github.com/public/fpt/schema.docs.graphql` 公开 GraphQL Schema 快照（1,600,755 bytes，2026-12-19 取得）：`ProjectV2`、`ProjectV2Item`、`ProjectV2StatusUpdate`、`ProjectV2View`、`ProjectV2Field*`、`ProjectV2Workflow` 及全部 ProjectV2 input/payload/enum。
- 官方 `automating-your-project/using-the-api-to-manage-projects` 的 GraphQL 示例与 mutation 语义。GitHub 平台闭源；本文只写公开文档与 API 契约，不推断服务内部存储。

## 2. 定位与产品功能

### 2.1 定位

GitHub 官方定义：Projects v2 是「在 GitHub 上规划与追踪工作的可适配、灵活工具」，在 user 或 organization 层提供可配置的表格、看板与路线图，与 GitHub 上的 issues、pull requests 深度集成，靠近代码做 backlog、迭代规划、路线图、发布与 triage。它不另造执行域：`about-projects` 明说项目由加入的 issues/PR 构成，项目与工作之间是直接引用，issue/PR 信息变化会自动同步进项目且双向反映；`best-practices` 把「have a single source of truth」列为最佳实践，内置 assignees、labels、milestones 跟随 issue/PR，项目里改这些字段也就改了 issue/PR。这使 GitHub Projects 的定位是**研发平台内的规划与追踪层**，不是独立的全公司工作管理系统；优势是紧贴仓库、代码与自动化，弱点是产品经营模型（目标层级、项目健康节奏、组合管理）不如 Linear / 托管 Plane 强。

### 2.2 Project 自身

| 能力 | 可核对事实 |
|---|---|
| 归属与范围 | user 或 organization 所有；`ProjectV2.owner: ProjectV2Owner!`、`number`、`resourcePath`、`url`、`title`、`public`、`closed/closedAt`、`template`、`creator`；可 link 到 repository 与 team 便于访问/展示，项目本身与仓库不是同一实体 |
| 标识 | GraphQL `id`（opaque node ID）与 `databaseId/fullDatabaseId`；人类见 URL 中 owner + number，没有 Linear 式 `P-ENG-123` 业务键 |
| 描述 | `shortDescription` 短描述 + `readme: String` Markdown 长 README；位于项目侧栏/头部，是叙述与文档，不是可查询工作项字段 |
| 状态更新 | `ProjectV2StatusUpdate`：`status`、`body`（Markdown，GraphQL 另给 `bodyHTML`）、`startDate`、`targetDate`、`creator`、`createdAt/updatedAt`。写在项目侧栏与头部，最新在上、完整历史在下；写权限者可发，读权限者可看/订阅。产品文案示例 On track / At risk；Schema 枚举有 5 值，见 §3.4 |
| 项目生命周期 | `closed` 是项目自身关闭（从项目列表隐藏、保留内容、可 reopen）；`deleteProjectV2` 永久删除。与 item 的 Status 字段不是一回事；`clear` 等 item 状态变化也不关闭项目 |
| 可见性与权限 | 组织项目可设 base role `No access / Read / Write / Admin`，可邀请团队、个人、外部协作者，roles `ADMIN / WRITER / READER / NONE`；用户项目可邀请个人协作者。查看 item 仍须对底层 issue/PR 所在私有仓库有权限，项目权限本身不授予仓库权限；公开项目不等于公开私有仓库项 |
| 模板 | 组织可标记项目为 template 或建模板；创建/复制可带 views、custom fields、draft issues 及字段、已配置 workflows（不含 auto-add）、insights；不能给 template 发 status update；API `copyProjectV2`、mark/unmark template |
| 导出 | 任一 view 可导出 TSV；不是完整备份格式 |

### 2.3 Items（项目行）

- 可加入 issue / PR（文档说明可从任意可访问仓库加入，创建组织项目时重点覆盖组织仓库）、或创建 **draft issue**：草稿只在项目里，可有 title、body、assignees 与自定义字段；要变成正式 issue 必须 `convertProjectV2DraftIssueItemToIssue` 选仓库，之后才能有仓库 labels/milestones。GitHub 文档明确添加、移除、改 Status 等操作会在 issue/PR 时间线留下事件，且只有对项目有至少读权限的人可见；内置工作流改动归属给 `github-actions` bot。
- `ProjectV2Item` 是引用行：`id`、`project`、`content: ProjectV2ItemContent`（`Issue | PullRequest | DraftIssue`）、`type: ISSUE / PULL_REQUEST / DRAFT_ISSUE / REDACTED`、`isArchived`、`creator`、时间戳、`fieldValues`。没有自己的 title/body/assignee 副本，这些都读 `content`。
- **归档 item**：保留自定义字段上下文，从日常项目视图隐藏，可在 Archived items 找回；**从项目删除 item** 只解除引用不删 issue/PR；删除项目永久。归档与删除不是工单状态，也不影响原 issue 存在。项目同时存在 active 与 archive 页 item 上限（官网文档为产品配额）。
- 同一 issue 可在多个项目各自拥有不同的自定义字段值；它不是 Linear/Plane 的「issue 恰属一个 Project」。

### 2.4 字段

`about-projects` 称最多 50 个字段，含 built-in metadata 与 custom fields。三类字段必须分清：

| 层 | 谁拥有/存哪 | 类型与行为 | 在项目里改 |
|---|---|---|---|
| 内置 metadata | issue/PR 本身，项目字段是映射/读取 | title、assignees、labels、repository、milestone、linked pull requests、reviewers、issue type、parent issue、sub-issue progress、created/updated、closed 等；Schema `ProjectV2FieldType` 含 `TITLE, ASSIGNEES, LABELS, MILESTONE, REPOSITORY, LINKED_PULL_REQUESTS, REVIEWERS, ISSUE_TYPE, PARENT_ISSUE, SUB_ISSUES_PROGRESS, TRACKED_BY, TRACKS, CLOSED, CREATED, UPDATED` 等 | 文档与 API 都说明 Assignees/Labels/Milestone/Repository 不能通过 `updateProjectV2ItemFieldValue` 改，需改 issue/PR；改了自动同步 |
| 项目自定义字段 | 该项目 `ProjectV2FieldConfiguration` 定义，值在 item 的 field value | `ProjectV2CustomFieldType`：`DATE, ITERATION, MULTI_SELECT, NUMBER, SINGLE_SELECT, TEXT`；单选项有 name/description/color、可设默认，单选最多 50 项；iteration 有 duration/startDay/startDate 配置、completed/current 迭代、break；文本/数字可默认值；日期 `YYYY-MM-DD` 无默认 | 通过 `updateProjectV2ItemFieldValue` / clear 写 item；不写回 issue（除非该字段来自 issue field） |
| 组织级 Issue fields | 组织/user 级类型化元数据定义在 issue，项目可添加为列并编辑值 | 仅同一 org/user 的 issue 有值；PR、draft、外组织 issue 该列为空；同样计入 50 字段上限；公开/内部项目只显示 Public visibility 字段 | 表格里直接改会同步回 issue；`ProjectV2Field.isIssueField/issueField`、`ProjectV2ItemIssueFieldValue` 可见 |

默认/常见 Status 是项目内 single-select 项字段，不是 ProjectV2 自身生命周期；快捷入门让用户显示 `Status`、`Priority`、`Estimate` 等字段并配置「item 加入设 Todo」「issue 关闭设 Done」。当前文档另有 issue status 与项目 Status 的可选同步开关，默认关闭；开启后 issue 状态变化与拖动项目状态可互相更新，仍可关掉保持独立。这证明 GitHub 自己也在处理「issue 状态 vs 项目项状态」的所有权，而不是天然同义。

### 2.5 视图、自动化与洞察

- **Views**：`ProjectV2View` 持久配置，有 name、number、layout、filter、groupBy/groupByFields、verticalGroupBy、sortByFields、visibleFields、`configuration`；布局 `TABLE_LAYOUT / BOARD_LAYOUT / ROADMAP_LAYOUT`。保存视图是项目 tab，可复制、改名、排序、删除；未保存改动仅自己可见，保存后团队共享。
- **Table**：高密表，显隐/重排字段、列行拖拽、分组、切片、排序、数字求和。**Board**：列由任一 single-select 或 iteration 字段决定，拖卡改该字段值；可隐藏列、设列上限（仅提示不阻止）、分组切片排序、数字求和。**Roadmap**：选 date 或 iteration 字段作 start/target，可加 iteration、item dates、milestone 垂直 marker，按月/季/年缩放。**Filters** 是文本限定语法，支持多条件 AND、否定、`@me`、`@today`、相对日期、范围、`@current/@previous/@next` iteration、关联字段与 issue type 等；可直接导出当前视图 TSV。
- **自动化**：内置 workflows 按事件设置/同步 Status、按条件自动加入项目、按条件自动归档；Actions + GraphQL 可做任意读写。自动加入只对启用后新建/更新命中的条目生效，不回填既有；workflow 可配多份按计划设上限。
- **Insights**：当前图表按 item 字段/过滤聚合；历史图表按时间跟踪 Open、Completed（issue completed / PR merged）、Closed PR、Not planned 等状态与数量/求和，含默认 Burn up；**归档或删除 items 不计入 Insights**，所以「项目进度」不是对所有历史事实的无条件回算。
- GraphQL 写面（部分）：`createProjectV2/updateProjectV2/deleteProjectV2/copyProjectV2`、`updateProjectV2Collaborators`、`linkProjectV2ToRepository/Team`、`createProjectV2Field/updateProjectV2Field/deleteProjectV2Field`、`createProjectV2IssueField`、`addProjectV2DraftIssue/updateProjectV2DraftIssue/convertProjectV2DraftIssueItemToIssue`、`addProjectV2ItemById/deleteProjectV2Item/archiveProjectV2Item/unarchiveProjectV2Item/updateProjectV2ItemPosition`、`updateProjectV2ItemFieldValue/clearProjectV2ItemFieldValue`、`createProjectV2View/updateProjectV2View/deleteProjectV2View`、`createProjectV2StatusUpdate/updateProjectV2StatusUpdate/deleteProjectV2StatusUpdate`、`deleteProjectV2Workflow`、mark/unmark template。官方 API 指南明确：不能在同一次调用里 add 和 update item，须先 `addProjectV2ItemById` 再 `updateProjectV2ItemFieldValue`；内置 owned 字段不能经 item mutation 改。

## 3. GraphQL 数据契约（公开 Schema）

### 3.1 ProjectV2

`id!, number!, owner: ProjectV2Owner!, creator: Actor, createdAt!, updatedAt!, title!, shortDescription, readme, public!, closed!, closedAt, template!, url!, resourcePath!, databaseId/fullDatabaseId`；关系 `fields/field(name)`, `items`, `views/view`, `workflows/workflow`, `statusUpdates`, `repositories`, `teams`；能力字段 `viewerCanUpdate/viewerCanClose/viewerCanReopen`。**没有**项目级 work-status 类别、优先级、start/target 或 progress 标量；项目级日期与健康只在 StatusUpdate。

### 3.2 Item 与字段值

| 类型 | 关键字段 |
|---|---|
| `ProjectV2Item` | `id!, project!, content, type!, isArchived!, creator, createdAt!, updatedAt!, fieldValues, fieldValueByName` |
| `ProjectV2ItemContent` union | `Issue | PullRequest | DraftIssue`；redacted item 内容可为空 |
| `ProjectV2FieldConfiguration` union | `ProjectV2Field | ProjectV2IterationField | ProjectV2MultiSelectField | ProjectV2SingleSelectField`；共同字段 `id!, name!, dataType: ProjectV2FieldType!, createdAt!, updatedAt!, project…`；字段 mutation 用 node ID/选项 ID/迭代 ID |
| `ProjectV2SingleSelectField` / `MultiSelect` | `options: [{ id, name, description, color }]`（单 select 最多 50 项）/ `multiSelectOptions` 同类；颜色枚举蓝灰绿橙粉紫红黄 |
| `ProjectV2IterationField` | `configuration: { startDay, duration, iterations: [{ id, title, startDate, duration }], completedIterations }`；输入 `ProjectV2Iteration { startDate, duration }`；item 值记 `iterationId` 并冗余 startDate/duration/title |
| `ProjectV2FieldValue` input | 互斥：`date, iterationId, multiSelectOptionIds[], number, singleSelectOptionId, text` |
| `ProjectV2ItemFieldValue` union | Date(`date`), Iteration(`iterationId/startDate/duration/title`), SingleSelect(`optionId/name/color/description`), MultiSelect, Number(`number Float`), Text(`text`), Label(`labels`), Milestone(`milestone`), PullRequest(`pullRequests`), Repository(`repository`), User(`users`), IssueField(`issueFieldValue`), … 每个 value 带 `field/项目字段` 与 `item` |
| `DraftIssue` | `id!, title!, body/bodyHTML/bodyText, assignees, creator, createdAt/updatedAt, projectV2Items, projectsV2`；无仓库 labels/milestones 等，转换后才正式化 |

### 3.3 视图与工作流

`ProjectV2View`: `id!, number!, name!, layout: ProjectV2ViewLayout!, filter: String, groupBy/Fields, verticalGroupBy/Fields, sortByFields (field+direction), visibleFields, configuration { visibleFields }`；`ProjectV2Workflow`: `id!, name!, number!, enabled!, project!, timestamps`。

### 3.4 状态更新

`ProjectV2StatusUpdate`: `id!, project!, creator: Actor, status: ProjectV2StatusUpdateStatus, body/bodyHTML, startDate: Date, targetDate: Date, createdAt!, updatedAt!`；输入 create/update 都可带 body/status/startDate/targetDate，update/delete 按 statusUpdateId。`ProjectV2StatusUpdateStatus` 精确值为 `ON_TRACK, AT_RISK, OFF_TRACK, COMPLETE, INACTIVE`（Schema 注释分别描述 on track、at risk、off track、complete、inactive）。`ProjectV2StatusUpdateOrderField` 可按创建/更新时间排序。

## 4. 与 Linear / Plane 的 Project 再对照

| 维度 | GitHub Projects v2 | 含义 |
|---|---|---|
| 本体 | 可配置视图/字段系统，item 引用 issue/PR | 同一 issue 可进多个项目，项目不拥有工单 |
| 状态分层 | issue 自身状态 + 项目 item 的 Status 单选项（可选同步）+ 项目 closed | 项目没有固定生命周期类别；生命周期只有开/关；健康在 status update |
| 项目级计划 | status update 带 start/target；项目本体无日期字段 | 日期是报告快照语义，不是项目实体持久属性 |
| 负责人/成员 | 项目 owner 是 user/org，collab/team/repo 管权限，无单一 project lead 字段 | 规划画布不是问责单元 |
| 进度 | 由 item state、closed 等图表回算；sub-issue progress 是父 issue 子项读数；Insights 不计归档/删除 | 进度依赖引用与归档口径，不是项目域刚性字段 |
| 字段/自动化 | 配置力最强、贴近代码平台；自定义字段值项目私有 | 与 Plane 开源 Project 的配置广度相近，但 Plane 拥有工单，GitHub 仅引用 |
| 文档/更新 | README/描述 Markdown + status updates | 与 Linear/Plane 的概览与健康报告收敛，但字段更少且是 GraphQL 模型 |
| 更高层 | 无 Initiative/Program；org 的多个项目靠视图/列表/人工组合 | 不做组合经营模型 |

## 5. 与 Matter 的字段级数据对齐

### 5.1 实体对齐与权威

| GitHub → Matter | 对齐规则 | 不可强行映射 |
|---|---|---|
| `ProjectV2` → `project` | 只作可选外部规划画布链接。可复用既有 `external_link`：`provider='github'`, `kind='project-v2'`, `entity_kind='project'`, `external_id=ProjectV2.id`, `url=resourcePath`, `state_json` 存只读快照（owner/number/title/public/closed/updatedAt） | 不用 remote title 覆盖 Matter 标题；不把 remote closed 自动当 Matter `archived_at`；不把 user/org owner 当 Matter lead/成员；Matter 项目状态/Cycle/里程碑不写入 remote |
| `ProjectV2Item` → external membership | 若未来镜像，单独 `external_project_item` 映射（project link, item_id, content_type, content_external_id, matter_issue_id nullable, is_archived, field_snapshot_json, synced_at）；一个 remote item 对零/一个 Matter issue（若已同步），一个 Matter issue 可对多个 remote item | 不落到 `issue.project_id`；不为每个 remote item 新建 Matter Issue；DraftIssue 不自动导入；不因 remote item 删除而删 Matter issue |
| `Item.content Issue` → Matter `issue` | 沿用既有 GitHub issue 同步（`external_link provider=github kind=issue`），标题/正文/状态/labels/assignees/type 等由原同步域管 | Project item 不是新工单；不同项目的自定义字段不回写 Matter 核心 issue 字段 |
| `Item.content PullRequest` → Matter `external_link(kind=pr)` / forge 只读状态 | 沿用 P6 PR 投影；项目里只显示关联 | 不把 PR 变 Matter issue；不复制 diff/checks 进项目表 |
| `DraftIssue` → 无 | 未来如需，只能作为用户显式「导入草稿为 Matter Issue」的创建动作，记来源 external id，后续转换走显式映射 | 不暗同步、不把 Matter Issue 自动发布为 GitHub Draft |
| `ProjectV2StatusUpdate` → `project_update` | 见 §5.2；以 Matter 自己的更新为真相时 remote 只读；若用户显式导入，生成 Matter update 并记 external link，不静默覆盖 | 不能假定一一对应；作者身份映射到 Matter member 可能缺失；编辑/删除冲突需显式策略 |
| `ProjectV2` shortDescription/readme → `document` overview | 只作为远端 README 链接/预览；若导入，用一次性 Markdown→blocks 创建/复制为独立源文档并标明来源，不建立双向正文同步 | README Markdown 不拥有 Matter blocks 的并发/引用/锚点；不能用 remote 覆盖 overview |
| `ProjectV2View` → local saved view config | 仅布局语义可类比：TABLE≈List/Table、BOARD≈Board、ROADMAP≈Timeline；filter 是 GitHub 专属 DSL，不翻译进 Matter 本地视图 v1 | 不建服务端共享项目视图表，不 import remote filter/sort/visible fields 当 Matter 视图 |
| `ProjectV2Field` / `IssueFields` → Matter core fields | 只映射内置可对齐项到既有 issue 字段（见 §5.3）；自定义字段仅保留在 `field_snapshot_json` 供展示/搜索外部视图 | 不把 item-level 自定义 date/priority/status 写进 Matter project 或 issue 核心列；Issues fields 不自动进 Matter `props_json` 变第二真相 |
| workflows / insights | 外部自动化与读数，状态回到 item/issue；Matter 不复制其配置到项目域 | 不将 Insights 图表值存为 Matter `progress`；不把 workflow 当 Matter outbox 的新真相 |

### 5.2 StatusUpdate 到 Matter 更新/健康

| GitHub 字段/值 | Matter 对齐 | 说明 |
|---|---|---|
| `status: ON_TRACK` | `health: "on-track"` | 直接可逆 |
| `status: AT_RISK` | `health: "at-risk"` | 直接可逆 |
| `status: OFF_TRACK` | `health: "off-track"` | 直接可逆 |
| `status: COMPLETE` / `INACTIVE` | 不进入 `PROJECT_HEALTHS`；只在外部快照保留 raw status | 不可把 COMPLETE 偷换成 completed 项目状态或 on-track；若 UI 要显示，标「GitHub 标记：完成/不活跃」且不参与 Matter 健康徽标。反向 Matter 只发三档，不发 COMPLETE/INACTIVE |
| `body` Markdown + `bodyHTML` | 导入可作为 Markdown 通道过既有 `parseMarkdown`，只保留可往返块；导出用 Matter `md` 投影，损失清单归 `@matter/blocks` | 非无损互转；不要以 remote HTML 覆盖 Matter blocks；remote 更新无 Matter 块级 rev，导入后是本地新 rev |
| `startDate` / `targetDate` | 导入只写入该条 update 的 `plan`/dates 快照，不自动改 Matter 项目的计划日期；导出只能发送 Matter 精确到 `day` 的日期，coarse `month/quarter/half_year/year` 不伪造成某一天，省略或以外部适配显式报道 | GitHub Date 是 `YYYY-MM-DD`；Matter 项目计划日期是权威，remote 更新日期是报告时点值 |
| `creator` / createdAt / updatedAt | 保留 remote 作者与时间快照；若映射到本地 member 需身份表显式匹配，不猜 | Matter update `author_id` 是本地 member；没有映射不能写成某本地人 |
| update id | external_link `entity_kind='project_update'`, `kind='github:status-update'` 记 `statusUpdateId` | 后续编辑/删除需按映射处理；默认不同步，避免双主 |

### 5.3 内置字段到 Matter 已有工单字段

| GitHub built-in / Issue field | Matter 既有或规划字段 | 对齐结论 |
|---|---|---|
| Title / Body（content） | `issue.title` / `md·blocks` | 既有 issue 同步已拥有；项目镜像只读其引用 |
| Assignees / Labels | `issue.assignees` / `issue.labels` | 既有同步域；项目不能通过 item field mutation 改 |
| Issue Type | `issue.issueType` | 既有 feature/bug/task 映射 |
| Parent issue | `issue.parentId` | 既有父子关系；只读投影 |
| Sub-issue progress | 由 parent 的子项 done 数回算 | **不是** Matter 项目进度；不混两套公式 |
| Milestone（GitHub issue milestone，仓库级） | Matter `project_milestone` 是项目私有且有进度/目标日；`issue.milestoneId` 指向它 | **同名不同物**。不能把 GitHub repo milestone 直接当 Matter project milestone 双向同步；若导出/映射只按标题给外部 issue milestone，需单列适配冲突策略，Matter 项目里程碑仍是本地真相 |
| Repository | 仓库/DSH 工作区外部链接，不是 issue 核心列 | 用于定位，不写项目 dshWorkspaceId 除非显式绑定 |
| Linked pull requests / Reviewers | forge/PR 外部链接与评审摘要，只读 | 不从项目 item 写回 |
| Closed / Created / Updated | GitHub issue 状态与审计时间 | 不映射 Matter project status 或 lifecycle 时刻 |
| Tracked by / Tracks | GitHub issue 依赖关系，只读投影 | 不自动变成 Matter 项目依赖或 issue 关系（v1未建模） |
| Status（项目单选项，可选与 issue status 同步） | Matter issue.status（全局工作流词表）或本项目 item 快照 | 默认只入 item 快照；若未来用户显式启用同步，须遵守 GitHub 自身「sync off/on」开关与冲突报告，不把多个 GitHub 项目的不同 Status 同时写一个 Matter issue |
| Priority / Estimate / Iteration / Date 等自定义字段 | 可能分别类似 Matter issue.priority/start/due 或未来估算/Cycle | 字段归 remote 项目所有，多个项目不同值；v1不导入核心列。Cycle/估算在 Matter 尚未落地，不偷跑到 Project schema |
| Text / Number / Multi-select / Single-select 自定义字段 | Matter `props_json` 是逃生口，不承载核心；外部快照可存 `fields` map | 只读展示，不自动写 Matter props 造成假对齐 |

### 5.4 标识、时间与权限

- **标识**：remote key 用 `(provider="github", kind="project-v2", external_id=GraphQL node ID)`，展示用 `owner/number` 与 URL；`databaseId/fullDatabaseId` 不面向前端。item/field/option/iteration/statusUpdate 均以 remote opaque ID 保存映射，display names 可变不作键。
- **时间**：remote `Date` 是 civil `YYYY-MM-DD`，与 Matter plan/day 兼容；`DateTime` 是带时区瞬间（如 createdAt/updatedAt），对应 epoch ms 时保留 UTC 转换；Matter 粗粒度计划日无法无损回写 remote Date。
- **权限**：GitHub 项目 READER 仍要求底层私有仓库读权限；Matter `resource.view` 过滤同样必须过滤关联的私有文档与不可读 item。`external_link` 或镜像表不能授予 Workspace 访问；remote collaborators 不自动变成 Matter members，remote owner/creator 不等同 lead；未授权来源的标题/状态也不得泄露。Matter 若把项目写回 GitHub，必须在对方 project WRITER 权限范围内显式授权，不能以 Matter 项目写权推断 GitHub 写权。

## 6. 推荐的对齐策略（供 Project v2 规划）

1. **v1 只做可选外链身份 + 只读快照，不做自动双向同步。** Matter Project 的状态、lead、日期、里程碑、健康度、进度、更新与概览是本地真相；GitHub Projects v2 是外部规划透镜。需要时在项目处理 `external_link` 绑定 `github:project-v2`，UI 可展示远端标题/owner/number/是否关闭/URL/最近同步时间；不把其字段写回 `project` 或 `project_update`。
2. **先只读、再人工发布、最后才考虑显式导入。** 后续 JP6 若要同步：A 段只读引用（链接/远端元数据+latest status update 预览）；B 段受控单向发布（用户显式把一条 Matter 更新发布成 GitHub status update；本地记 external link 防重；仅 on-track/at-risk/off-track 与 day 精度，正文 md 有损，失败不改本地真相）；C 段才评估 item 镜像（`external_project_item` 只读快照 + 既有 issue external link 连接；不自动倒灌 Status/Priority/custom fields）。反向导入 remote COMPLETE/INACTIVE、remote README、remote views、remote custom fields 均不自动落入 Matter 核心。
3. **每字段只有一个写入权威。** Issue 的 title/body/status/labels/assignees/type 等已有 GitHub sync 归原域；Matter 项目级字段只归 Matter；GitHub Project item 自定义字段只归远端项目快照。跨系统适配层出错要报冲突/保留 raw，不静默取最后写入。
4. **幂等与防环沿用既有投影哈希思想。** 若将来写 GitHub Projects，复用 `external_link.sync_hash` 或独立 mirror hash 比较自己写入回声，不能靠时间戳；每个 remote mutation 以 local idempotency/request id 防重；远端删除/归档 item 不与本地删除 issue 混同。
5. **不引入 GitHub Projects 为先例的「一工单多项目」。** Matter `issue.project_id` 单归属保持；remote 多项目成员只存在于外部映射，不反推 Matter 多选 projectId。若产品真要一单多项目，另立领域提案，先处理进度重复计入与权限可见性。

## 7. 来源

- GitHub Docs 仓库 `github/docs` main `92b5c4d58ad626ce9babb7aef4e37f687f76f1ca`，`content/issues/planning-and-tracking-with-projects/`：[about-projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/learning-about-projects/about-projects)、[best-practices](https://docs.github.com/en/issues/planning-and-tracking-with-projects/learning-about-projects/best-practices-for-projects)、[quickstart](https://docs.github.com/en/issues/planning-and-tracking-with-projects/learning-about-projects/quickstart-for-projects)、[creating-a-project](https://docs.github.com/en/issues/planning-and-tracking-with-projects/creating-projects/creating-a-project)、[understanding-fields](https://docs.github.com/en/issues/planning-and-tracking-with-projects/understanding-fields) 各子页、[adding-items](https://docs.github.com/en/issues/planning-and-tracking-with-projects/managing-items-in-your-project/adding-items-to-your-project)、[archiving-items](https://docs.github.com/en/issues/planning-and-tracking-with-projects/managing-items-in-your-project/archiving-items-from-your-project)、[converting-draft-issues](https://docs.github.com/en/issues/planning-and-tracking-with-projects/managing-items-in-your-project/converting-draft-issues-to-issues)、[views/board/roadmap/table/filtering](https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/changing-the-layout-of-a-view)、[built-in automations](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-built-in-automations)、[auto-add](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/adding-items-automatically)、[auto-archive](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/archiving-items-automatically)、[insights](https://docs.github.com/en/issues/planning-and-tracking-with-projects/viewing-insights-from-your-project/about-insights-for-projects)、[templates](https://docs.github.com/en/issues/planning-and-tracking-with-projects/managing-your-project/managing-project-templates-in-your-organization)、[access](https://docs.github.com/en/issues/planning-and-tracking-with-projects/managing-your-project/managing-access-to-your-projects)、[closing/delete](https://docs.github.com/en/issues/planning-and-tracking-with-projects/managing-your-project/closing-and-deleting-your-projects)、[export](https://docs.github.com/en/issues/planning-and-tracking-with-projects/managing-your-project/exporting-your-projects-data)、[status updates](https://docs.github.com/en/issues/planning-and-tracking-with-projects/sharing-project-updates)、[GraphQL API 管理项目](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-api-to-manage-projects)。
- GitHub GraphQL 公开 Schema 快照 `https://docs.github.com/public/fpt/schema.docs.graphql`（2026-12-19，1,600,755 bytes）：`ProjectV2`、`ProjectV2Item`、`ProjectV2ItemContent`、`ProjectV2Field*`、`ProjectV2ItemFieldValue`、`ProjectV2StatusUpdate*`、`ProjectV2View*`、`ProjectV2Workflow*`、`ProjectV2StatusUpdateStatus`、`ProjectV2FieldType`、`ProjectV2CustomFieldType`、`ProjectV2Roles`、相关 mutations/input。
- Matter 对齐基线：[Matter 项目域开发规划](../.agents/notes/proposed/architecture/2026-12-19-matter-project-delivery-plan.md) 的 D1–D2、D3 事件/权限与既有 `@matter/sync-github`、`external_link` 单真相边界。
