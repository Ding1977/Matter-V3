# Agent Note: Matter 项目域开发规划（Project v2）

Status: proposed

> 本笔记保留 Project v2 的边界、JP1–JP6 记录与当时理由；后续补齐、对齐、视图深化与界面基准见 [Project v3 开发计划](2026-12-21-matter-project-v3-delivery-plan.md)。

## Problem

Matter 的 P3 把 Project 作为三大业务域之一落地，但当前只有身份、生命周期占位、优先级、lead id、DSH 工作区指针与最小列表/新建：`project` 表没有日期、标签、成员、概览、里程碑、进展更新或归档时间；`PROJECT_HEALTHS` 已进词表却没有任何读写；`issue.milestone` 是自由文本，既不属于项目也没有日期、完成度与归属校验；项目页只展示标题、key、状态、优先级与 lead 原始 id；MCP 的 `matter_project` 只有 list/get/create。

外部对照见[Linear 与 Plane 的 Project 调研](../../../../default-workspace/linear-plane-project-research-2026-12-19.md)与 [GitHub Projects 调研与 Matter 数据对齐](../../../../default-workspace/github-projects-research-alignment-2026-12-19.md)。Linear、Plane 两家都已把 Project 做成工单之上的结果协调层：独立生命周期、单一负责人、时间预期、里程碑、进展更新、派生健康度与完成度、概览与资源、可导航的视图。Matter 若只继续加字段，最省事的结果会是：把描述、日期、标签、成员全部塞进 `props_json`；把健康度做成项目表上可手改的列，与最新更新打架；把里程碑继续当字符串，改名或移项目后失联；把更新写成可覆盖的普通文档，历史进度随当前工单漂移；或者照搬 Plane 把状态、标签、Cycle、Module、页面与权限都挂到 Project，让项目变成 workspace 内的第二个上帝对象。

Matter 的定位不是通用 PM 套件，而是 DSH 内人和 Agent 共用、项目与工程证据同源的协作工作台。Project 规划必须同时回答三件事：哪些表要建、状态和派生量由谁拥有；哪些项目能力值得对齐、哪些明确不做；如何分切片交付、每片怎样用真宿主与负例证明没有造出第二份真相。

## Decision

### D0 · 定位与边界

**Matter 的 Project 是一个有明确结果的交付单元，围绕结果组织工单、文档与执行证据。** 它回答「为什么做、谁负责、计划何时交付、现在做到哪、证据在哪」；不回答「这个团队的工作流怎么配」。Agent 与 Human 同属 workspace member，使用同一项目读写动作；项目对 Agent 的价值是可读到精炼、可信的进展摘要，并能用受权写动作更新计划，而不是把 transcript 存进项目。

| 维度 | Matter Project 拥有 | 明确不属于 Project |
|---|---|---|
| 结果与责任 | 标题、key、生命周期状态、优先级、单一 lead、成员名册、标签、计划日期、概览文档指针 | Team/部门层级、项目级角色与独立 ACL、多 lead |
| 时间与检查点 | 起止预期、里程碑及其目标日、账目式进展更新 | Cycle 节奏、Module 范围分组、Releases、重复工单 |
| 判断与读数 | 最新更新给出的健康度；按状态分类回算的完成度；更新发布时冻结的进度快照 | 可手改的 health/progress 列、周速度预测、工时与点数估算（工单域尚无这些事实） |
| 材料 | 一篇项目概览托管文档；项目作用域的文档清单；关联工单 | 第二套富文本正文列、把仓库文档复制进项目、评论/附件新实现 |
| 执行证据 | 只读聚合已有 issue/doc/session_link/external_link 中的明确关系与 DSH 工作区指针 | Agent transcript、工具参数、diff、会话 todo 的副本；未接入时伪造样例 |
| 组织层级 | workspace 下的平级项目与项目视图透镜 | Initiative/Program 层级、项目间依赖图、项目模板、公开分享 |

与既有规划的关系：本规划只深化项目域，不改变 [PM 核心](2026-12-12-pm-core.md) 的单库纯同步事务、双 revision、单行 outbox、G1–G3 门禁；不改变 [实时协作](2026-12-12-realtime-collaboration.md) 的 activity/timeline 边界；不改变 [工单生命周期与详情块](2026-12-15-issue-lifecycle-and-detail-plugins.md) 的「只列材料、不宣布通过」与不复制执行现场；Cycle/Module 仍是 [Plane 调研](../../../../default-workspace/plane-open-source-research-2026-12-13.md) §8.3 已决但排期后置的独立能力，不与里程碑合并。界面落在[中央面板迁移](2026-12-18-matter-central-panel-migration.md) 的 `matter-projects` 三栏目标内，前端几何与文案规范仍归[前端总体规划](2026-12-14-client-ui-master-plan.md)。

### D1 · 数据模型

所有业务事实仍只在 `@matter/storage` 端口与 `@matter/storage-sqlite` 的 SQLite 表。下面表名、列是规划口径，实施时类型定义进 `docs/subsystems/pm.md`，SQL 只在 provider。`props_json` 保留为既有扩展逃生口，不再写核心字段。

#### D1.1 `project`（布局版本 10 的增量）

| 列 | 语义 |
|---|---|
| `status` | 新增可写值 `canceled`；新写只允许 `planned / active / paused / completed / canceled`，不再写入 `archived`。历史 `archived` 行可读，首次 unarchive 时必须显式选一个工作状态，见 D2.1 |
| `start_date TEXT`、`start_resolution TEXT` | 可空计划开始；civil date `YYYY-MM-DD`，精度 `year / half_year / quarter / month / day`；粗粒度按周期起始日规范化入列，原精度另存供展示、排序与时间线取周期边界 |
| `target_date TEXT`、`target_resolution TEXT` | 可空计划完成；同上，粗粒度目标代表该周期的截止预期，不伪造成某一天到期 |
| `started_at INTEGER`、`completed_at INTEGER`、`canceled_at INTEGER` | 实际生命周期瞬间，epoch ms；首次进入 `active` 记 `started_at` 且重开不覆盖；进入 `completed` / `canceled` 分别设置并互斥清空，离开终态清空对应瞬间 |
| `archived_at INTEGER` | 归档是可见性/可写性状态，不是工作状态；归档保留原 `status`，恢复后无歧义回到原状态，历史 `status = archived` 行迁移时取 `updated_at` 填本列 |
| `labels_json TEXT` | 去空白、去重的字符串数组；v1 沿用 issue 自由标签语义，不建颜色/重命名注册表、不建单选多选标签组、不做 team 标签继承 |
| `overview_document_id TEXT` | 可空到首次概览写入后必有；指向同一项目下一篇 `source = matter` 的 `DOC-<n>` 托管文档，正文真相、`content_rev`、块编辑与重建全归 `@matter/document`。创建项目时在同一事务创建空概览并回填指针；项目 `rev` 与概览 `content_rev` 独立，改标题不阻塞写正文 |

`priority` 保留既有 `p0 / p1 / p2 / p3 / none`，不换 Linear 1–4 或 Plane 文本优先级；`lead_id` 保存 workspace member id，`dsh_workspace_id` 保留现有主代码工作区链接；`key` 创建后不可改。日期是计划而不是审计事实：clear 或改计划不抹去 `started_at` / `completed_at`。

#### D1.2 `project_member`（版本 10）

`project_id, member_id, added_by, added_at`，主键 `(project_id, member_id)`。写时校验 `member_id` 是当前 workspace 活跃成员；移除是删行，本表不做软删历史，变更记在 `activity`。成员是名册、通知对象「我的项目」口径与 UI 头像，不是授权边界：项目仍由 workspace 角色决定可写，v1 不建项目级私有可见性。`lead_id` 必须是活跃 member；设 lead 不要求同时加入名册，改名册或移除成员时若被移除者正任 lead，在同一事务拒绝并提示先换 lead，避免隐式替人换负责人。创建者若为 member 自动加入名册。

#### D1.3 `project_milestone`（版本 11）

`id TEXT PK` 形如 `MIL-<n>`；`workspace_id, project_id, title, blocks_json, md, content_rev, rev, sort_key, target_date, created_by, deleted_at, created_at, updated_at`。标题 1–255 字符，活行 `(project_id, title)` 唯一；描述可选，块树为真相、`md` 为投影，复用 `@matter/blocks` 与复合写；`target_date` 只到精确日、可空；`sort_key` 为项目内人工顺序。状态、进度、是否过期**不落库**：`done` 由完成度达 100%、`overdue` 由未完成且目标日早于当前 civil date 派生；可选的「当前焦点」取有序未完成第一项，是 UI 读数不是存储状态。一个里程碑只属一个项目、不可跨项目共享或挂到另一项目。

`issue` 同迁移新增 `milestone_id TEXT` 可空与索引。规范归属是 `issue.milestone_id`，仅当 issue 有同一 `project_id` 且该里程碑活行存在时可写；一个 issue 至多一个里程碑。旧 `milestone TEXT` 降级为只读迁移列：对有项目的旧值按 `(project_id, trim(title))` 建里程碑并回填 `milestone_id`、清空旧列形成单真相；无项目的历史自由文本保留在旧列作为「未归属外部标记」只读展示，不参与项目进度，UI 不写它。工单换项目或清空项目时同事务清 `milestone_id`；删除里程碑同事务清其全部 `issue.milestone_id`、每张受影响 issue bump `rev` 并记一条批量 activity/outbox；不留下悬挂引用。

#### D1.4 `project_update`（版本 12）

`id TEXT PK` 形如 `PUP-<n>`；`workspace_id, project_id, author_id, health, blocks_json, md, content_rev, rev, snapshot_json, edited_at, deleted_at, created_at, updated_at`。`health` 只允许既有词表 `on-track / at-risk / off-track`，必填；正文可空但通常非空，块树为真相、`md` 投影，编辑带 `baseContentRev`；`rev` 管 health/元数据编辑，`content_rev` 管正文。更新按 `created_at, id` 时序排列；默认只允许作者编辑自己的正文与健康度，owner/admin 可按既有 `entity.deleteAny` 删除任意、members 只能删自己的（`entity.deleteOwn`），删除为软删，被删最新条不再贡献健康度。`snapshot_json` 在创建事务内从当前工单事实计算后冻结，之后正文编辑、工单变化或删除都不重算它；schema 见 D2.3。更新不是文档：文档是协作编辑的长期知识，更新是不可重排的报告，带健康信号与发布时读数，二者不共用实体。

#### D1.5 派生读模型，不建表

项目 `health` 取按时间最新一条未删 `project_update.health`，`healthUpdatedAt` 取该条 `created_at`；无更新则两者为空，不等于 `on-track`。健康度变化不单独写事件，更新写入事件让消费者重新读取即可，派生量不产生事件。项目与里程碑进度由 issue 状态实时聚合，不存 project 列；更新中的历史读数只存在 `snapshot_json`。搜索继续由项目标题与概览文档各自拥有：项目 FTS 记标题与空正文，概览由文档域索引，更新与里程碑不进入 FTS v1。

### D2 · 语义规则

#### D2.1 生命周期与归档

状态是给人维护的粗粒度阶段，不是门禁状态机，允许相邻或跨阶段纠正；每次变更写 `activity` 的 from/to 与 outbox。`planned` 是未开始，`active` 是进行中，`paused` 是明确暂停但仍承诺，`completed` / `canceled` 是终态；重开清终态瞬间但保留 `started_at`。进入 `active` 不会偷偷改计划日期；若 `start_date` 为空，可在同一写里由服务端以当前部署 civil date 补 `day` 精度并在 activity 标 `autoStart: true`，不伪造用户输入。`archiveProject` 改为只写 `archived_at`、不改 status；归档项目默认从日常工作列表与写入目标中隐藏，仍可按 `includeArchived` 读到详情与历史；归档期间除 unarchive 外拒绝元数据、成员、里程碑与更新写；不删 FTS 以外任何事实，unarchive 恢复搜索索引。项目 v1 不做 trash/purge；软删列继续保留给未来单独的删除与保留策略，不把归档等同删除。

#### D2.2 进度分类

用 issue 自己的状态词表，不新增进度枚举：`done → completed`；`in_progress / in_review → started`；`backlog / todo → unstarted`；`canceled / duplicate → excluded`。项目读数只统计未软删且 `project_id = 本项目` 的 issue；子 issue 若也属于本项目，是独立工作项照常计入，不因有父级被隐藏或重复加权。`total` 为全部计入（含 excluded）；`scope = total − excluded = completed + started + unstarted`；`progress = scope > 0 ? completed / scope : null`。`null` 表示「无有效工单可衡量」，UI 必须区别于 0%；全部取消/重复与没有工单都是 `null`，全 backlog 是 0%。里程碑读数是同一分类下再过滤 `milestone_id = M`；无估算/点数 v1，一单权重 1。project 列表的 progress 与 counts 是同一纯聚合函数供 DTO、更新快照与测试共用，禁止客户端复制算法公式或写回缓存。

#### D2.3 更新与快照

`createUpdate` 在 `BEGIN IMMEDIATE` 事务内取当前进度聚合与项目元数据，生成 `snapshot_json`（`schema: 1`, `capturedAt`, `counts: { total, scope, completed, started, unstarted, excluded, canceled, duplicate }`, `progress: number | null`, `milestones: [{ id, title, progress, completed, scope }]`, `plan: { status, targetDate, targetResolution, leadId }`）后插入更新，与 activity/outbox/幂等键同事务；失败全部回滚。更新正文可引用工单、文档、里程碑或会话链接，但只存引用文本与锚点，不存被引用正文副本。草稿编辑不进入时间线；首次发布才是报告。Agent 或自动化代拟稿必须作为可见草稿交人或受权调用创建，不得绕过 `project.write` 直接写表，也不得把未确认草稿算作健康度。提醒、过期未更新标记 `isStale` 依赖通知调度器，v1 不建 cron/提醒字段；先有真实更新历史，再另开切片接现有通知与订阅。

#### D2.4 权责与写路径

新增授权动作 `project.write`：owner/admin/member 允许，viewer 拒绝；`matterProjects/update` 从暂借 `project.create` 改用 `project.write`；`setMembers`、里程碑与更新写端点全映射 `project.write`，unarchive 映射既有 `project.archive`，删除更新复用 `entity.deleteOwn/Any`。lead 与名册不改变授权；Agent member 与人类 member 同权同审计。每个写方法通过控制器解析 principal 的 `ActorContext`，在单事务写业务表、`activity`、单行 `outbox`、必要搜索更新；`requestId` 只用于创建（项目含概览一次事务、里程碑、更新），更新走 `baseRev` / `baseContentRev`。概览正文的写直接走既有 `matterDocuments.update/updateContent`，项目控制器不复制一套正文接口；项目域只持指针与事务内首次创建。

### D2.5 · GitHub Projects（Projects v2）数据对齐

GitHub 原生 Projects 不是第三种「拥有工单的 Project 记录」，而是跨 issue / PR 的规划画布：`ProjectV2` 拥有字段定义、视图、自动化、README 与状态更新；每一行 `ProjectV2Item` 只是对 `Issue / PullRequest / DraftIssue` 的引用，同一 issue 可出现在多个 Projects v2，内置字段归 issue/PR 并自动同步，自定义字段值归该项目的 item，组织级 Issue fields 又归 issue。完整公开契约与字段表见 [GitHub Projects 调研](../../../../default-workspace/github-projects-research-alignment-2026-12-19.md)。对齐遵守下列非对称规则：

1. **项目本体只做外链身份，不做一对一权威同步。** Matter `project` 的状态、lead、日期、优先级、标签、里程碑、更新与进度仍是唯一本地真相。需要关联时复用既有 `external_link`：`entity_kind='project'`, `provider='github'`, `kind='project-v2'`, `external_id=ProjectV2.id`, `url=resourcePath`，`state_json` 只存只读快照（owner/number/title/public/closed/updatedAt 与最新 status update 摘要）；remote title/closed/owner 不覆盖本地字段，不自动把 closed 当 archived。GitHub user/org owner、collaborator、team/repo link 不映射 Matter lead/member/权限。
2. **item 是 many-to-many 外部成员，不是 `issue.project_id`。** 不为每个 GitHub Project item 建 Matter 工单，不把 DraftIssue 自动导入，不因远端删/归档 item 删/归档本地 issue。既有 GitHub issue/PR 同步继续由原域拥有；若将来要镜像成员，另建 `external_project_item` 映射（remote project link、item id、content type/id、可空 matter issue id、is_archived、field_snapshot_json、synced_at），只作外部映射，不改单归属约束。
3. **字段所有权逐列固定。** GitHub 内置 Title/Assignees/Labels/Issue Type/Parent issue 对齐既有 Matter issue 字段并归原 sync 域；`Milestone` 是仓库级 issue milestone，**不是** Matter 项目私有 `project_milestone`；`Sub-issue progress` 是父子单读数，不是项目进度；Linked PR/Reviewers/Repository 只是 forge/工作区证据。GitHub 项目的 Status/Priority/Date/Iteration/Text/Number/Multi-select 等是 item 级自定义值，多个 GitHub 项目可各有不同值，v1 不导入 Matter 核心列；需要展示只留在外部 `field_snapshot_json`。GitHub 的 Status 即使开启与 GitHub issue status 同步，也不等于 Matter 项目生命周期状态；不把 remote issue milestone 与项目里程碑做双向同步。
4. **状态更新与 Matter 更新只做有损对齐，且默认不自动往返。** `ProjectV2StatusUpdate` 的 `status` 枚举为 `ON_TRACK / AT_RISK / OFF_TRACK / COMPLETE / INACTIVE`；前三档才映射 Matter `on-track / at-risk / off-track` 健康度，`COMPLETE / INACTIVE` 只保留 raw 快照，不冒充健康或项目 completed、不参与 Matter 健康徽标。`body` Markdown 可经既有解析只取可往返块，导出用 Matter `md` 有损投影；`startDate/targetDate` 是报告快照，导入不自动改项目计划日，导出只发 `day` 精度，粗粒度日期不伪造成某一天。远端 `creator` 须显式映射本地 member，否则只存快照。未来若允许把 Matter 更新显式发布为远端 status update，记 `external_link(entity_kind='project_update', kind='github:status-update')` 防重，失败不改本地真相。
5. **视图与自动化是远端配置。** `ProjectV2View` 的 Table/Board/Roadmap 只与本地 List/Board/Timeline 布局语义近似；GitHub filter 是专属 DSL，v1 不翻译、不导入为 Matter 本地保存视图，不建共享服务端视图表。GitHub Insights 不计归档/删除 item，其图表值不是 Matter `progress`。GitHub workflows 的加入/关闭/同步状态不替代 Matter outbox，也不因 project 外链存在而自动镜像。
6. **外链不授予可见性。** GitHub 用户能读项目仍须能读底层私有仓库；Matter 聚合外部摘要时继续按 `resource.view` 与底层文档/来源可见性过滤，未授权来源的标题、字段值、健康说明都不下发。Matter 写项目也不推断有 GitHub project WRITER 权限；未来写回须单独远端授权。

**阶段落点**：JP1–JP4 不调用 GitHub Projects API、不加镜像表；它们只保证 Matter 模型本身干净可对齐。可选 JP6 才接远端，且先只读、再显式单向发布，不因接 GitHub 改变 D1–D2 的任何本地权威。

### D3 · 包、契约与界面落点

| 层 | 落点 | 规划改动 |
|---|---|---|
| 词表 | `@matter/vocab` | `PROJECT_STATUSES` 可写集加 `canceled` 并标注 `archived` 只读兼容；新增 `PROJECT_DATE_RESOLUTIONS`；`PROJECT_HEALTHS` 开始被使用；新增 `project.write` 到 `AUTHORIZATION_ACTIONS`。零 import 保持浏览器安全，实施同一变更更新 `docs/subsystems/` 与矩阵测试 |
| 存储端口 | `@matter/storage` / `@matter/storage-sqlite` | `ProjectRecord/Patch/Store` 扩列；新增 `ProjectMemberStore/ProjectMilestoneStore/ProjectUpdateStore` 加入 `MatterTransaction`；`IssueRecord` 加 `milestoneId`；V10/V11/V12 迁移、备份与恢复测试；SQL 与事务仍只在 provider |
| 域 | `@matter/project` | v1 仍一包，按 `project/`、`members/`、`milestones/`、`updates/`、`progress/` 分文件，不先拆空包。`createProject` 与概览 doc 同事务；`updateProject` 支持 status/priority/lead/labels/dates；新增 archive/unarchive、setMembers、里程碑 CRUD/排序、更新创建/编辑/删除、纯 `summarizeProgress`。复合写 `{fields, blocks|md}` 用于里程碑描述与更新正文，issue 里程碑补丁/校验与批量清理由 issue 域共用事务实现 |
| 控制面 | `@matter/project-controller` | `matterProjects` 保留既有方法，新增 `unarchive`、`setMembers`、`listMilestones/createMilestone/updateMilestone/deleteMilestone/reorderMilestones`、`listUpdates/createUpdate/updateUpdate/deleteUpdate`；`get/list` 返回 `ProjectSummaryDto`/`ProjectDetailDto`（元数据、lead 解析、`memberIds`、labels、日期、`archivedAt`、派生 `health/healthUpdatedAt`、`progress` 与 counts、`overviewDocumentId`；详情可带最新更新摘要）；列表不返回正文/块；编辑器首页读 `matterDocuments.getForEditor(overviewDocumentId)`。冲突映射保持 `project/conflict`，新增 missing milestone/update 相应 not-found |
| 权限与 MCP | `@matter/identity` auth-host、`@matter/mcp` | endpoint 策略 exhaustive 测试覆盖每个新 `@Remote`；`matter_project` 扩 actions：读精炼 summary、按游标分页 list_updates、update/archive/unarchive 与里程碑读；写动作走同一 `project.write/project.archive` 授权；不把完整概览块或更新正文塞进默认工具返回 |
| 事件与客户端 | `@matter/events`、`@matter/client-data`、`@matter/ui-matter` | outbox 新 `project-milestone/*`、`project-update/*` 与成员变更的 `project/changed`，更新契约与失效映射；项目 UI 继续经 `MatterIssueSource` 扩展的项目读端口与 Remote `matterProjects`，样例源同步实现但不为真实宿主兜底。事件只传摘要与 id，不广播正文块 |
| 界面席位 | `matter-projects` 中央面板 | 按迁移目标三栏：左列项目搜索/筛选/保存视图/新建；中列选中项目概览（页头指标 + 概览正文 + 里程碑 + 最近更新 + 关联工单/资料）；右列 RightRail 项目属性/成员/标签/归档操作。390px 起容器自适应，空/错/加载、冲突重载、权限只读与焦点环遵循总体规划；全部可见文案进 `matter.panel` 字典中英两版，不写裸字面量、不复制 RightRail |

列表与时间线 v1 的视图配置存 `localStorage`（如 `matter.projects.views.v1`），只做 workspace 内个人保存，不建服务端共享 view 表；等真实需要共享视图再按 issue 保存视图一起设计。

### D4 · 交付切片

阶段代号用 JP（Project）避免与总规划 P 段和前端 F 段冲突。每片独立工作树与 PR，可单独回滚代码；迁移只追加不删列。JP1 是硬前置；JP2 与 JP3 在 JP1 契约冻结后可并行；JP4 依赖 JP3 的里程碑快照；JP5 不阻塞人类项目核心发布。

| 阶段 | 范围与任务 | 依赖 | 出口判据 |
|---|---|---|---|
| **JP1 · Project v2 核心、概览与基本进度**（L） | V10：project 新列、`project_member`、旧 archived 兼容。域：扩展 create/update；概览同事务建 doc 并回填指针；setMembers lead/成员校验；archive/unarchive；日期精度规范化与 lifecycle 时间。纯 `summarizeProgress` 读 issue 现有 projectId/status。控制面：DTO、新 Remote、`project.write` 权限矩阵与 policy、MCP update/unarchive；客户端：现有项目列表升级卡面（解析 lead、健康未知、进度条空态、目标日、成员标签），中央面板项目详情壳：页头 + 概览文档块编辑器/只读复用、右栏属性/成员/标签/日期/归档/恢复；创建对话框仅保留标题/key/优先级以外的可选 lead/目标日可后移。 | 中央面板 `matter-projects` 槽位可注册；备份演练基线 | 真实宿主创建一个项目后同事务存在概览 `DOC-n`，项目改名与概览块保存互不冲突；两浏览器/两个会话按 `baseRev` 改属性冲突可复现，重放 create 不产生第二项目或第二概览；状态/取消/重开瞬间正确，archive 不改 status 且默认列表隐藏、includeArchived 可读、unarchive 恢复；viewer 写被各层拒绝；概览正文只在文档接口可写可回读；默认列表对无更新显示健康未知、对无工单显示进度不可衡量而非 0%；`project.write` 矩阵与 policy 负例判红。 |
| **JP2 · 项目工作台与视图**（M–L） | 不新增表。`matter-projects` 左列完整列表/搜索/筛选状态·lead·成员·标签·健康·是否归档；List/Board 分组与排序；Timeline 以起止精度画项目条（无依赖连线、无拖拽改期、无自动顺延）；`localStorage` 个人视图 tab（新建/重命名/删除/切换）复用既有 `templates/list-template` 几何、状态图标与 `domain` 纯函数；中列概览按空态逐步显示已有进度/关联工单；右列完善编辑属性/日期精度选择/成员多选/标签；项目内跳转工单走既有 issue 面板深链或选中适配；空错加载、冲突重载、只读、窄宽容器测试。 | JP1 DTO 与写面冻结；与 JP3 可并行推进 | 390 / 窄中列 / 深色浅色下三栏可用，无横向溢出；筛选、分组、排序、归档可见性与刷新后本机视图恢复；归档只读不可编辑；不出现未接入的里程碑/更新假数据；Reload/错误不丢可见数据；客户端 bundle 无 `node:`/SQL/服务端实现，文案全走字典。 |
| **JP3 · 里程碑与项目进度**（M–L） | V11 `project_milestone`、`issue.milestone_id` 与旧文本迁移。域：里程碑 CRUD/排序/描述复合写/唯一标题；issue 同项目校验、换项目或清项目清里程碑、删除批量清引用与事件；进度聚合扩展里程碑切片。控制面与 MCP 里程碑读；UI：中列概览里程碑区（顺序、目标日、派生完成度/过期/空）、创建编辑删除与拖拽/键盘排序；TimeLine 项目条上显示里程碑菱形与目标日；工单详情属性里程碑由文本输入换为同项目里程碑选择器（无项目时说明不可选）；工单列表/看板可按里程碑筛选；里程碑变更加载不重置选中项目。 | JP1；迁移测试基于真实旧数据副本；后端可先于前端，与 JP2 并行收口 | 旧数据迁移后所有有项目且非空旧里程碑成为同项目实体并可回读，无项目旧文本只读且不计数；跨项目指派、无项目指派被拒；改 issue projectId 与清里程碑同事务；删除里程碑后无悬挂、受影响 issue rev 递增、一条批量 outbox；状态变更实时改变项目与里程碑进度，取消/重复退出分母，空分母 null，全 done 100%；排序与标题唯一冲突可复现；真实宿主完成「建两项里程碑→挂单→进行→完成→删除」全链路。 |
| **JP4 · 进展更新、健康度与历史快照**（M） | V12 `project_update`。域：create 冻结快照、list 时间序、edit health/正文带双 rev、soft delete latest 回退，权限作者/管理员；最新健康派生；MCP 读最新更新摘要与受权创建。UI：中列概览最近更新卡与 Updates 历史列表、健康三选一 + 块编辑器正文、发布/编辑/删除确认、无更新/未知健康空态；项目列表卡与页头健康徽标只读来自派生；右栏或详情活动流展示 project-update 事件；不做提醒/过期标记/评论/表情 v1。 | JP1、JP3（里程碑快照与进度切片） | 创建一条 `at-risk` 更新后同事务快照与当时 counts/progress 一致；随后改工单为 done，旧快照字节不变、当前进度更新、health 仍来自最新更新；编辑最新更新正文不重算快照；删除最新回退到上一条健康或空；无更新项目不被默认 on-track；viewer 不能创建、非作者 member 不能编辑他人正文；断线重连后另一客户端收到更新并刷新健康；`snapshot_json` 可由单测逐字段断言。 |
| **JP5 · 工程证据与 Agent 协作面（条件段）**（M） | 不建第二份证据表。宿主只读适配器在项目概览聚合：本项目工单的交付物缺口/关联文档按角色、项目作用域文档、交付物与 PR 外链、通过 issue session_link 明确关联的会话/todo 投影摘要、链接 DSH 工作区；沿用 references/详情块已定的可见性、不可读不等于缺失、轮询标时间、不复制 transcript/diff。扩展 `matter_project`/新只读资源给 Agent：项目 summary、里程碑进度、最新更新、交付物缺口；可选「生成更新草稿」只返回带引用的草稿，发布仍走人工或同一受权写。DSH 工作区入口到 ui-workspace-hub 的关联只做导航/过滤提示。 | JP4；对应会话/forge 只读桥真实可用；不可用则该项如实隐藏只交付文档/工单聚合 | 真实项目页能看到来源于真实工单与文档的交付物清单、缺口与角色，空态区分没有与未接入；会话桥未接通时证据区只显示暂不可读或隐藏入口，不混样例；断开 DSH/GitHub 其他项目区域仍可用；Agent 通过 MCP 读到的进度/健康与 UI 同一读模型，写动作与人类同权限同审计；Matter 表无 transcript/diff/被引用正文副本。 |
| **JP6 · GitHub Projects v2 只读镜像与受控发布（后置独立触发）**（M–L） | 触发条件：JP1–JP4 已稳定，且有真实用户要把 Matter Project 与已有 GitHub Projects v2 对照；不因「GitHub 有同名概念」自动开工。A 只读：复用 `external_link(provider=github, kind=project-v2)` 绑定远端项目，只取 owner/number/title/public/closed/updatedAt/latest status update 摘要缓进 `state_json`，项目页显示外链卡、远端关闭仅作提示与最近同步时间；不读写 remote README/views/custom fields 到核心。B 受控发布：显式动作把选定 Matter 更新以 ON_TRACK/AT_RISK/OFF_TRACK + `day` 精度日期 + `md` 投影发布为远端 status update，记 `status-update` external link 防重，失败/编辑冲突保留 raw、不改本地真相；不自动导入远端 COMPLETE/INACTIVE、自定义字段、item Status 或 item/closed 事件。C item 镜像与反向导入若确有需求另立提案，才建 `external_project_item` 快照表并处理多项目归属。 | 仅 JP1–JP4 完成且触发成立；需 GitHub App/PAT 具备 Projects v2 读写 scope 与测试 org/repo；无凭据/无权限时只读入口隐藏、不混样例 | A：真实 token 读到既有 GitHub Project 的只读摘要与最新 update raw/映射健康，权限过滤后不泄露私有仓库 item 标题；Matter project 字段不因远端变化漂移。B：发布一条 at-risk 更新产生一条远端 status update，重放不重复；COMPLETE/INACTIVE 不显示成 Matter 健康；粗粒度计划日不写成假日期；远端编辑/删除后本地原记录与快照保持，冲突有提示。C 未立项不做，不因 JP6 A/B 出现 `issue.project_id` 多值或自动导入 Issue/Draft。 |

JP1 不等待里程碑与更新就交付后，项目已经具备定位（结果与责任人）、计划（日期）与客观进度；JP2 让它成为可日常导航的工作台；JP3 给阶段计划，JP4 给主观健康与沟通历史；JP5 是差异化增强；JP6 是对接 GitHub 原生规划画布的可选外部适配，不是核心模型成立的前提。若排期必须停止，停在任一完整 JP 都应可发布，不留下半写接口或假数据区块。

### D5 · 门禁

| 门禁 | 判红 |
|---|---|
| 项目唯一真相 | 核心字段进 `props_json`；project 表出现可写的 health/progress/completed 缓存；概览另存 md/blocks 列；里程碑进度或状态落库；更新历史快照随当前工单重算 |
| 归属与归档 | 里程碑与 issue 项目不一致仍可写；换项目/删除里程碑留下 `milestone_id`；归档被当成工作状态或 unarchive 丢失原状态；归档项目仍可改成员/里程碑/更新；硬删项目留下孤儿 |
| 派生与空态 | 无更新显示 on-track；scope 0 显示 0% 或可手改；客户端复制第二份进度公式；health 派生变化单独写 outbox；把里程碑材料当作通过/完成门禁 |
| 单一写与并发 | 绕过 `DbFacet` 写库；业务表写未同事务写 activity/outbox；更新快照创建后再算；create/replayed 重放重复建概览或重复发号；里程碑/更新/正文 stale rev 不冲突 |
| 权限与入口 | 新 `@Remote` 未进 auth-host 映射或矩阵；viewer 可写；项目级 lead/member 改变授权；MCP 写绕过同一动作；客户端收到更新正文块而非摘要 |
| Agent 证据边界 | 项目表出现会话正文/工具参数/diff；未接入写成没有；实时/轮询状态假称实时；Agent 草稿未经发布改变健康度；从会话文本猜项目状态 |
| 界面边界 | 裸字面量/字面颜色绕过 token；390px 溢出；真实宿主出现样例里程碑/更新；无更新、无工单、只读、错误被伪装成空正常 |
| GitHub Projects 非对称对齐 | 把 `ProjectV2` 标题/closed/owner/README/自定义字段写进 Matter project 核心；把 `ProjectV2Item` 落成 `issue.project_id` 多值或每个 item 自动建 Matter Issue；把 DraftIssue 暗导入；把仓库级 GitHub Milestone 当 `project_milestone` 双向同步；把 `COMPLETE/INACTIVE` 映射为 Matter 健康或项目状态；把远端 Insights/视图/自定义字段当本地进度或视图真相 |
| 外链不授权 | 仅有 `external_link` 就允许读私有仓库 item 标题/字段值，或把 GitHub collaborator/owner 直接当 Matter member/lead；Matter 写权推断 GitHub WRITER 并越权发布；双写无防重哈希导致回声循环 |

每条门禁至少一条正例与一条负例自测；实现阶段更新 `scripts/verify-matter-*` 或对应包测试，不写只存在于文档的规则。

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| 复刻 Plane：Project 拥有自己的状态、标签、估算、Cycle、Module、视图、页面 | Matter 的工单状态已是共享词表、文档独立域、权限 workspace 级；再造项目内配置会让每个项目一套语义、迁移与 UI 翻倍，并把 Project 从结果层变成第二个 workspace。Matter 不需要无限可配置来证明价值。 |
| 复刻 Linear 全量：自定义项目状态、多 Team、Initiative 嵌套、依赖时间线、速度预测一次上齐 | 自定义状态/多 Team 依赖 Matter 没有的 Team 边界；依赖与预测依赖交互式路线图与数周历史，提前造空壳会锁定错模型。先固定五态、单 workspace、单层项目，按需要另立提案。 |
| 项目概览在 project 表加 `md` + `blocks_json`，像 issue 正文 | 会造第三套正文真相，与文档域的块并发、引用、搜索、权限、双源治理重复。概览本来就是文档，指针复用才符合一个事实一个家。 |
| 概览直接复用任意项目文档、不设指针 | 项目可能有多个文档，无法确定哪篇是门面；写入接口、空态与保护删除都含糊。显式 `overview_document_id` 只做指针，不复制内容。 |
| 把更新做成普通文档或项目字段最新值 | 普通文档被持续编辑没有发布时刻健康度与不可变快照；只存最新值又丢历史。独立追加式报告才能回答「截至当时怎么判断、数字是多少」。 |
| project 表加 `health` / `progress` / `progress_updated_at` 列并手写 | 三个真相必然漂移；健康度由更新派生、进度由工单回算、历史由快照保存，全部只读或冻结才自洽。 |
| 里程碑继续用 issue 自由文本，项目另存名称日期目录 | 改名/删除/跨项目会悬挂，同项目同名歧义，进度只能模糊匹配；字符串目录是第二份事实。规范外键 + 一次迁移是唯一长期解。 |
| v1 就建项目级角色、私有项目 ACL、多 lead | 现有授权只有 workspace 角色与私有文档；项目级 RBAC 会把授权矩阵膨胀，多 lead 与 Linear/Plane 的单一问责相反。名册先做受众，权限统一留待真实企业需求。 |
| 项目写入暂借 `project.create`，不加 `project.write` | 创建项目与编辑已有项目后果不同，借用会让 viewer 负例与未来细粒度策略含糊；新动作只改词表/矩阵一处，成本低。 |
| 直接做项目依赖、周预测、Initiative | 它们依赖尚未存在的路线图拖动、足够历史点数与跨项目层级；没有核心使用数据先建只会增加维护面。列为后续评估触发条件，不承诺在 JP 序列。 |
| 把 GitHub Projects v2 当 Matter Project 的双向镜像，或让 Matter 工单也一单多项目 | GitHub Project 是引用 issue/PR 的规划画布，item 多对多且字段 item 级、健康状态枚举与日期语义不同；一对一双写必然造出第二权威、多个远端 Status 争写一个本地 issue。外链只读 + 受控发布 + 显式字段所有权才能保住单真相。 |
| 把 Agent 写入做成专用自动发布通道 | 绕过同一权限、审计与健康语义，会把草稿或模型猜测变成官方状态。Agent 只使用同一写动作或提交可见草稿，让人保留发布判断。 |

## Consequences

正向：

- Project 从最小注册表变成可用的交付单元，且每个像素都有对应事实：状态是人维护、进度从工单回算、健康度从最新报告派生、历史冻结在报告快照。
- 复用文档域承载概览、共享进度函数、单包单控制器与渐进切片，避免新造富文本、估算、权限与视图基础设施；JP1 后就能交付价值，后续每片不破坏已有契约。
- 以 Matter 的 DSH/GitHub 证据同源而非配置广度竞争，和 Linear/Plane 的差异可被验收：别人抄项目字段容易，把会话/交付物/文档在本地同一真相链上不容易。
- 固定状态、扁平标签、单层项目把 v1 约束清楚；未来若要自定义状态、共享视图、Initiative，它们是在清晰边界上的增量而不是推翻。
- GitHub Projects v2 对齐被明确为可选外部透镜而非核心依赖：Matter 可以直接展示已有 GitHub 规划画布而不复制其配置，也可以把健康更新显式发布过去；字段与权限所有权清楚，不会因为 GitHub 支持多项目 item 就动摇本地单归属模型。

代价与风险：

- JP1 跨词表、存储、域、控制面、权限、MCP、客户端与数据库迁移，是最大的一片；若一次塞入里程碑与更新会难评审，必须守切片边界。
- 概览复用文档域带来项目包对 `@matter/document` 的依赖与创建事务编排；必须在同一纯同步事务验证 rollback 与 idempotent replay，否则会出现项目无概览或重复概览。
- 日期精度与 civil date 需要统一周期边界函数，否则时间线排序、筛选与「过期」口径会各自实现；实施时应由一个共享纯函数拥有规范化和比较，测试跨年/半年/季度边界。
- 健康度依赖人写更新频次，v1 没有提醒会出现大量「未报告」；这是诚实的状态而不是缺陷，提醒后续接通知调度，不能用默认 on-track 掩盖。
- 工单里程碑从字符串迁到引用会改 issue DTO、UI 选择器、事件与测试；无项目旧文本只能只读保留，可能长期留少量脏标记，需在 UI 提示补归项目而非猜测分配。
- JP5 的项目—会话/仓库证据依赖既有 session_link、forge 只读桥与权限过滤的真实可用性；任何一项未接通，差异化就只兑现到文档/工单/交付物部分，不能拿样例补位。
- GitHub Projects v2 的状态更新有 Matter 没有的 `COMPLETE / INACTIVE`，日期只有精确日，正文是 Markdown，item 自定义字段和视图是另一套配置；JP6 必须接受有损单向映射并保留 raw，任何「回读再写回完全保真」的承诺都不成立。远端 Projects API 需要额外凭据 scope，未授权时只能隐藏入口，不能降低权限或伪造同步。
- 单进程 SQLite 上每次读聚合进度是小查询，但项目/工单量增大后列表 N+1 会成为问题；DTO 批量聚合或单 SQL 读模型在实现时验证执行计划，不在没有测量前物化缓存列。

验证要求：

- 每个 JP 独立在真实 Cordis host 与隔离 profile 验收，不以单测替代真实 UI；使用一份旧版数据库备份恢复副本演练 V10–V12 迁移，再跑 `integrity_check`。
- JP1/JP3/JP4 各覆盖一次 idempotent 重放与 stale rev；JP3 用「有项目/无项目、同名、取消、换项目、删里程碑、全 done、全取消、全 backlog」构造完整状态矩阵，断言 counts/progress 与快照。
- JP2/JP3/JP4 在浅深主题、390px 与宽中央面板、Remote 与样例双源走通 loading/empty/error/readonly；真实工单上不出现样例。
- 所有 D5 门禁至少跑一条负例；权限矩阵、endpoint policy、事件失效、MCP action 映射必须穷举并通过类型检查；最后按 `dsh-pre-push-checks` 选最小覆盖集，遵守 14 层文档归属与包 README/subsystems 更新。
