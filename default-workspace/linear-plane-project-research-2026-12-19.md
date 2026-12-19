# Linear 与 Plane 的 Project 调研

> 类型：调研工作稿（非决策记录）。调研日期：2026-12-19；本文只承载 Linear、Plane 的外部事实、来源与对比，Matter 的取舍与实施顺序归 [Matter 项目域开发规划（Project v2）](../.agents/notes/proposed/architecture/2026-12-19-matter-project-delivery-plan.md)。Plane 的通用架构、AI、编辑器与许可对照另见 [Plane 开源项目调研](plane-open-source-research-2026-12-13.md)，本文不重复。GitHub 原生 Projects（Projects v2）不在本文原范围，补充调研与字段级对齐见 [GitHub Projects 调研与 Matter 数据对齐](github-projects-research-alignment-2026-12-19.md)。

## 0. 结论先行

两家都证明 Project 不是「工单表上的一个标签」，而是工单之上的**结果协调层**：有独立生命周期、唯一负责人、时间预期、进展叙述和可见的完成度；状态、健康度、进度是三件不同的事。差别在边界：Linear 的 Project 是跨团队、面向结果的目标容器，工作流归 Team、短期计划归 Cycle、更高目标归 Initiative；Plane 开源版的 Project 是工作容器与配置边界，几乎拥有工单所处的一切（状态、标签、估算、Cycle、Module、视图、页面、Intake、成员），托管版文档又在其上叠加了 Project States、Labels、Milestones、Updates、Initiatives 等项目级经营层。

对 Matter 的直接输入有三条。第一，必须补齐项目作为交付单元的**最小完整形态**：可读的概览、谁负责、何时开始结束、健康与进展更新、里程碑与进度，而不是继续扩 CRUD 字段。第二，不复制 Plane 的「项目即工作空间」；Matter 的 workspace / issue / document 已有各自归属，Project 应保持结果边界。第三，Matter 的差异不在再做一个更快的看板，而在把 Project 锚到 **DSH 工作区、Agent 会话、双源文档与 GitHub 交付物**：Linear 和 Plane 的进展靠人写更新、靠工单状态回算；Matter 可以把「结果—计划—执行证据」放在同一条本地数据链上，但证据只读引用，不复制会话或 diff。

## 1. 证据与方法

| 对象 | 可核对的公开面 | 本轮取证 | 不能据此断言的事 |
|---|---|---|---|
| Linear | 闭源商业 SaaS；官方产品文档、公开 GraphQL Schema 与 MIT 的 `linear/linear` SDK 仓库 | `linear.app/llms.txt` 索引下的文档 Markdown；`linear/linear` master `aacef313`（2026-12-17 推送）的 `packages/sdk/src/schema.graphql` | 服务端语言、数据库、内部模块拆分、缓存或同步引擎实现未公开，本文只写产品域模型与公开 API 契约 |
| Plane | 开源仓库 `makeplane/plane`，默认分支 `preview`；另有 Cloud / Community / Commercial / Airgapped edition | 浅克隆 `c0320bc2`（2026-12-19T02:26:33+05:30，包版本 `1.5.2`），读 `db/models`、`app/serializers/project.py`、`app/views/project/base.py`、`app/urls/project.py`、`apps/web/package.json` 等；官方 `docs.plane.so/llms.txt` 索引下的 Markdown | GitHub 开源预览不等于全部托管能力；文档标为 Pro 的功能可能在商业云端代码中，本次公开树未检出其模型 |

说明：Plane 的托管文档描述已经出现 Project States、Project Labels、Milestones、Project Updates、Initiatives 等 Pro 能力，而本轮浅克隆的公开树在 `db/models/project.py` 中仍是较纯粹的容器模型，且 `git ls-tree -r HEAD` 未检出对应模型文件。两者不是谁真谁假，而是版本矩阵的预期差异；下文把「开源树已核实」与「托管文档已声明」分开列。Linear 的字段名与枚举来自 Schema，产品语义来自文档，两者不一致时以 Schema 的机器可读契约为准并注明。

## 2. Linear

### 2.1 定位

Linear 自述是「为产品与软件团队以及 Agent 打造的产品开发系统」，强调一个共享基础承载 intake、plan、build、review；官网首页说团队在这里规划、构建与评审软件，`llms.txt` 把 Issues、Projects、Initiatives 称为组织产品工作的清晰层级。它刻意收窄在软件产品组织，不把自己定位成通用工作管理套件。产品体验偏少配置、高密度、键盘优先与强默认流程；Project 负责「为什么做、做到哪、什么时候算完成」，Issue 才是执行原子。

### 2.2 Project 的产品功能

| 能力 | 可核对的产品语义 |
|---|---|
| 是什么 | 把围绕一个清晰结果或计划完成日期的 issue 分组，可跨多个 Team 共享；官方建议每个项目有明确起止，不鼓励把无限期工作塞成项目 |
| 标识与创建 | 人类可读项目 ID 形如 `P-TEAM-123`；UI 只要名称与状态即可创建，团队、负责人、图标、概览、优先级、标签可同屏补全 |
| 归属与多团队 | Project 属于一个或多个 Team；其中一个是 lead team，决定可用的项目状态；其他团队贡献 issue；项目视图会按团队分 tab；移除团队会同时移除该团队贡献的项目标签 |
| 状态 | 独立于 issue 工作流的生命周期；内置类别在 API 为 `backlog / planned / started / paused / completed / canceled`；状态可自定义名称、颜色、描述与顺序，可按 workspace 或 Team 配置、继承；换 lead team 时优先保留仍可用状态，否则找同名同类别再回落同类别 |
| 优先级 | 可选 `none / low / medium / high / urgent`（API 为整数 `0–4` 与 `priorityLabel`）；缺省无优先级排最后；可按优先级手动微调 `prioritySortOrder`；与 issue 优先级分开 |
| 负责人 | 单一 `lead`，官方明确不提供多 lead；更多参与者做 `members`，成员默认需自行选择关注通知；lead 是写 spec 与总执行责任，不是唯一编辑者 |
| 时间 | `startDate` / `targetDate` 是 civil date，并带 `startDateResolution` / `targetDateResolution`，允许按年、半年、季度、月或精确到日表达确定性；没有开始日期时，创建或移入 started 类别会按 lead team 时区自动补 |
| 概览 | Overview 是项目单一事实来源：短描述 + 可编辑 Markdown 长正文 + 资源区；长正文由背后文档承载（Schema `content`、`documentContent`、`documents`），项目可放文档或外部链接；页面显示属性、进度图、里程碑列表、最新更新与活动 |
| 里程碑 | 每个项目私有的阶段检查点，不可跨项目共享；名称必填、描述可选、目标日可选、可拖拽排序；Markdown 说明；issue 在同一时刻属于至多一个里程碑且须在同一项目；可筛选、分组、在时间线显示，支持把里程碑升格为项目 |
| 更新与健康 | `ProjectUpdate` 是按时间排列的结构化报告：作者、健康度 `onTrack / atRisk / offTrack`、富文本正文、自动计算的进度差异摘要、评论、表情、编辑时间与可选 diff Markdown；项目 `health` 与 `healthUpdatedAt` 来自最新更新，不存在独立手改的健康字段；可提醒 lead 定期写、标出过期未更新；可发到 Slack，后续更新任何成员可写，Agent 可代拟稿 |
| 进度与预测 | `progress`、`scope` 及多组历史序列（issue 数、scope、完成、进行中）由服务端计算；项目 in progress 后生成图，按周粒度更新；在估算开启时用点数、否则每单按 1 点；速度为近周加权完成点数，未完成项在制品按 1/4 折算，给预计完成日与约 ±40% 区间；范围缩减会令进度回落，不是 bug |
| 依赖 | `ProjectRelation` 连接 blocking / blocked project，可带项目或里程碑锚点；当前产品只支持 end→start；可在时间线画线并标红被违反的依赖；拖动时可按状态推后依赖链 |
| 标签 | 独立于 issue 标签的项目标签；可 workspace 级或 Team 级，有颜色、描述、父子/标签组，组可单选或多选；可按标签或组筛选/分组/显示列；多团队项目可混用各团队与 workspace 标签；Team 标签继承 Team 可见性 |
| 模板与通知 | Project template 可预填描述、团队、状态、lead、members、关联 Initiative、里程碑与要创建的 issues，分 workspace 与 Team 范围并可设默认；项目有个人通知订阅、Slack 更新频道、提醒频率与暂停 |
| 更高层 | Initiatives 手工组织项目于公司目标，不属于视图自动匹配；可有 owner、lead team、优先级、标签、状态（Proposed/Planned/Active/Completed/Canceled）、目标日、资源、描述、更新与健康度；Sub-initiatives 最多 5 层且可有多个父级，父级自动含子级项目；团队级 Initiative 可私有；已保存的 Initiative 视图是 Enterprise |
| 视图与导航 | 每个 Team 有项目列表、看板、时间线；workspace 有总项目页；可保存任意过滤/分组/排序为 Project view 并挂到项目/团队/workspace 上下文；视图是透镜，不拥有项目；项目页还可挂该项目的 issue 自定义视图 tabs |

### 2.3 公开架构与操作面

Linear 是托管 SaaS，本轮无法审计内部服务。能从公开 Schema 核实的域结构是 Workspace 为根，Team 拥有 issue 工作流、cycles、labels；Project 通过多对多 team 关系跨 Team，通过 InitiativeToProject 多对多挂 Initiative；Issue 同时只有一个 Project；Project 可有自己的 status、label、milestone、update、relation、document、external link、template 引用、history、每周 history 与统计序列。API 是 GraphQL：Query 149 个字段，Mutation 345 个；Project 相关公开操作包括 `projectCreate/Update/Archive/Delete/Unarchive`、`projectUpdateCreate/Update/Delete/Archive/Unarchive`、`projectMilestoneCreate/Update/Delete/Move`、`projectRelationCreate/Update/Delete`、`projectStatusCreate/Update/Archive/Unarchive`、`projectLabelCreate/Update/Delete/Restore/Retire`、`projectAddLabel/RemoveLabel`、`projectExternalSyncDisable`，以及 Initiative、模板、收藏、提醒等操作。列表用 Connection/Edge/PageInfo 分页，实体有全局 `id` 与 `slugId`/URL；`Node` 统一身份。

从字段形态可以推断它的领域边界而非实现：`health` 由最新 update 派生，进度有多条历史与预测字段，说明服务端维护读模型或历史序列；状态有 `position`、类型与继承关系，说明状态是配置实体而非静态枚举；Project 只保存 `teamIds`/`leadId`/`memberIds` 关系，文本正文引用 `DocumentContent`，说明正文与文档同源而不是项目表里另起一套富文本。以上是契约层推断，不代表其内部表结构。

### 2.4 数据结构（GraphQL 公开契约）

| 类型 | 关键字段（节选，已去参数） | 语义 |
|---|---|---|
| `Project` | `id, slugId, name, description, content, icon, color, status: ProjectStatus!, priority: Int!, priorityLabel, prioritySortOrder, sortOrder, lead: User, members, teams, labels, labelIds, startDate, startDateResolution, targetDate, targetDateResolution, startedAt, completedAt, canceledAt, archivedAt, autoArchivedAt, progress: Float!, scope: Float!, health: ProjectUpdateHealthType, healthUpdatedAt, lastUpdate, projectMilestones, projectUpdates, documents, documentContent, externalLinks, initiatives, relations, inverseRelations, attachments, comments, needs, history, frequencyResolution/update 提醒字段, updateReminder...` | 协调聚合根；自己的状态与时间，不存工单状态；健康/进度/范围是读模型 |
| `ProjectCreateInput` / `ProjectUpdateInput` | create: `name!`, `teamIds!`, `statusId?`, `leadId?`, `memberIds?`, `startDate?/Resolution?`, `targetDate?/Resolution?`, `priority?`, `labelIds?`, `content?`, `description?`, `icon?`, `color?`, `templateId?` 等；update 另有 `convertedFromIssueId`, Slack 提醒/频道字段、`trashed` | 写面直接表达关系集合与可空字段；`statusId` 才写状态，不从 `startedAt` 反推 |
| `ProjectStatus` | `id, name, description, color, position, type: ProjectStatusType!, indefinite, archivedAt`；枚举 `backlog, planned, started, paused, completed, canceled` | 用户可命名的状态与机器可判别的类别分离；`indefinite` 支持不设终态的自定义状态 |
| `ProjectMilestone` | `id!, name!, description, targetDate, sortOrder, status: ProjectMilestoneStatus!, progress: Float!, project!, issues, documentContent, archivedAt`；枚举 `done, next, overdue, unstarted` | 项目内检查点；状态与进度派生；属于唯一项目 |
| `ProjectUpdate` | `id, project!, user, health: ProjectUpdateHealthType!, body!, diff: JSONObject, diffMarkdown, isDiffHidden, isStale, editedAt, shortSummary, commentCount, comments, reactions, reactionData, archivedAt`；枚举 `onTrack, atRisk, offTrack` | 带健康信号的时序报告；diff 是服务端对两次更新间变化的摘要；`isStale` 表示过期未更新 |
| `ProjectRelation` | `project!, relatedProject!, type, anchorType!, relatedAnchorType!, projectMilestone, relatedProjectMilestone, user` | 项目间有向依赖，锚点是项目或里程碑 |
| `ProjectLabel` | `id, name, description, color, parent, children, isGroup, groupType: singleOrMulti, team, organization, inheritedFrom, retiredBy, archivedAt` | 可分组标签树，workspace/team 作用域 |
| `EntityExternalLink` | `id, url!, label!, sortOrder, project, initiative, creator, archivedAt` | 项目/目标的资源链接 |
| `Initiative` | `id, name, description, content, status: InitiativeStatus!, priority, owner, leadTeam, targetDate, projects, subInitiatives, parentInitiative, labels, documents, externalLinks, health, lastUpdate, initiativeUpdates, history, update 提醒, visibility` | 项目之上的战略目标；不是项目视图 |
| `DateResolutionType` | `halfYear, month, quarter, year`（精确日由 TimelessDate 本身表达，不带粗粒度枚举） | 时间预期不是都精确到日 |
| `Template` | `id, name, description, content, icon, color, team, inheritedFrom, templateData, lastAppliedAt` | 项目模板的持久化定义，项目记 `lastAppliedTemplate` |

## 3. Plane

### 3.1 定位与版本边界

开源 README 自述「现代团队的项目管理」「开源的项目管理工具，追踪 issue、跑 cycles、管理产品路线图」，并把自己列为 Jira、Linear、Monday、ClickUp 的开源替代；主产品 AGPL-3.0，可云上或自托管。官方文档在调研日已改口径为「agentic work infrastructure：把 projects、knowledge、work intake 放在人和受支持 AI Agent 可带上下文、所有权、权限与历史行动的一个共享系统」，同时明确项目管理只是核心能力而非全部品类。产品气质是广、可配置、面向所有团队：工作流、字段、视图、估算、时间追踪、Intake、发布、团队空间与权限都可在项目内外配置；和 Linear 的克制默认相反。

版本差异必须保留：开源树是 Community/预览面；托管文档中有大量 Pro 标记（Project States、Project Overview 的里程碑与 Updates、Initiatives、Milestones 等），不能拿文档截图当开源实现。前一份调研已核实 Cloud → Commercial → Community 的功能到达顺序；本文再次确认到 Project 域同样成立。

### 3.2 Project 的产品功能

| 能力 | 开源 preview 代码已核实 | 托管官方文档（部分标 Pro/商业） |
|---|---|---|
| 定位 | Workspace 下的工作容器；每个项目有 name、批量可读 identifier（保存时 trim + upper）、description、network、project lead、default assignee、图标/封面、timezone、external 来源、soft delete 与 archive | 定位补充为可跟踪整体进度的项目组合单元：可看 Your projects / Browse all，按 Access、Priority、State、Leads、Members 过滤，按状态或标签分组 |
| 可见性与加入 | `network`: 0 Secret（仅邀请）/ 2 Public（workspace 内非 Guest 可加入）；ProjectMember role Admin 20 / Member 15 / Guest 5、is_active；ProjectMemberInvite、ProjectPublicMember、favorite、DeployBoard 公开只读看板与 intake | Public/Private 措辞随版本调整；成员可 CSV 导入、角色 Admin/Contributor/Commenter/Guest、订阅与默认负责人；新功能 project states 下成员可创建项目开关 |
| 配置边界 | 项目自身持有 feature switches：`cycle_view`、`module_view`、`issue_views_view`、`page_view`、`intake_view`、`is_time_tracking_enabled`、`is_issue_type_enabled`、`guest_view_all_features`；`estimate`、`default_state`；自动 `archive_in`、`close_in`（0–12 月）；per-user view/filter/default props 存在 ProjectUserProperty 与 ProjectMember.default_props | Project settings 分 General、Features（Cycles/Modules/Views/Pages/Intake/Estimates/Time tracking/Work item types/Automations...）、Work structure、Execution；按项目开关，模板可带自己配置 |
| 工单归属 | Work items 必属一个项目；项目标识 + `sequence_id` 形成 `VIH-19`；Issue 上无 cycle_id/module_id；大量子实体均继承 ProjectBaseModel，同步强制 workspace=project.workspace | 每个项目独立标识、工作流、状态、标签；项目是工作发生的地方；Teamspace 是「谁在做」，可链接多个项目，不拥有工单或 Cycle |
| 项目状态 | 开源 Project 模型没有独立的状态字段；只有 archived_at 与自动归档月数；工单有项目内自定义 State | Project States 是独立于工单状态的 Pro 能力：workspace 级开关，六组 `Draft → Planning → Execution → Monitoring → Completed → Cancelled`，每组可多个自定义状态、可设默认，空状态才能删；同时给项目加 priority（Urgent/High/Medium/Low/None）、lead、members、start/end dates；改项目状态不动任何工单 |
| 项目标签 | 开源没有项目标签；工单 Label 可按 project 或 workspace 作用域并支持父子 | Pro/Business：workspace 级 Project labels 有颜色、可多选，可嵌套一层为标签组；删除会从所有项目移除；不是权限边界；可用来分组项目或按 issue 所属项目的标签分析 |
| 描述与概览 | 项目有 `description` 纯文本 + `description_text` JSON + `description_html` JSON；Pages 是独立项目内容 | Overview 是项目门面：项目图标/封面、富文本计划、反应与链接/附件、五组工单状态进度条与每组的数量/占比 tile、属性、里程碑 tab、Updates 与 Activity 侧栏 tab |
| 工单组织 | Project 内拥有 State（name/color/slug/sequence/group/is_triage/default）、Label、IssueType、Estimate、Cycle（起止、lead、timezone、progress_snapshot、version）、Module（起止、status、lead/members、links）、Views、Pages、Intake；工单有 parent 子工单、relations、blockers、estimate points、start/target dates、priority 五档、assignees/多个 M2M、labels/多个 M2M、completed_at 随 state group 派生、draft/archived | Cycles 是时间盒，Modules 是按范围拆分，二者可同时属于工单（Cycle 同一时刻一个，Module 任意多个）；Epics 归为一种 work item type；Initiatives 可同时链接项目与工单并汇总子项；Releases 可跨项目或项目内发布 |
| 里程碑 | 公开 preview 树未检出模型；不排除商业版前置 | Pro：每项目默认关，启用后出现在 Overview 的 Milestones tab；标题项目内唯一、描述富文本、目标日；一个工单至多属于一个里程碑且只能同项目；进度 = Completed 工单数 ÷ 非 Cancelled 的已链接工单数（四舍五入整百分比），无工单或全取消显示 0%；图标按 0%、进行中、100% 变化，不自动标 overdue；支持时间线、批量操作、Activity 与订阅通知 |
| 更新与健康 | 公开 preview 树未检出 ProjectUpdate 模型 | Pro：项目侧栏 Updates 可发状态指示（On track / At risk / Off track）+ 富文本消息；每条更新记录发布当时的 `{completed}/{total} done` 与 `% progress` 快照；按时间正序/最新展示，可评论、表情；权限区分管理员/贡献者/仅评论者/guest；可开关 Feature |
| 更高层 | 开源无 Initiative；workspace 有 Teamspace 规划、workspace views | Pro：Initiatives 是 workspace 功能，分组项目**和工单**于共同目标；可设 state、lead、dates、labels、关系项目/工单、汇总进度与按类型 rollup、健康指示灯来自最新项目/工单更新；不是项目视图 |
| 模板与发布 | Project templates 在托管文档；公开 preview 有模板基础模型与 Project `external_source/external_id` | 模板可捕获 settings、features、states、labels、work item types 与 starter work items 一步建项目；项目可发布成公开看板，可选布局、评论、反应、投票并撤回 |
| 更新提醒等 | 开源无 | 文档另列 Project updates reminders、Project Audit Logs、项目级 automations、recurring work items；这些是经营层外围，不是 Project 最小核心 |

### 3.3 开源架构（已核实）

这是 pnpm workspace + Turborepo 的多应用 monorepo，包根 `package.json` 版本 `1.5.2`、`packageManager: pnpm@11.10.0`、`apps/*` 与 `packages/*` 为 TS workspace，`apps/api` 由 Python `uv` 管理。`apps/web` 是主工作区，依赖 React、React Router、MobX/mobx-react 与 `@makeplane/propel`、`@plane/blocks/editor/i18n/utils/shared-state` 等 workspace 包；`apps/api` 是 Django + DRF（`djangorestframework==3.18.3`，Python ≥3.12 <3.13）+ PostgreSQL（psycopg）+ Redis/celery；`apps/live` 独立协同服务；另有 `apps/admin`、`apps/space` 公开面。先前调研记录的 13+ 容器拓扑、RabbitMQ/S3/OpenSearch 等支撑仍成立，本文不重抄。

项目域的架构事实有三点。第一，**Project 是后端强制的租户内边界**：`ProjectBaseModel` 的所有子类带 `project` 与 `workspace` 两个 FK，并在 `save` 里用 `self.workspace = self.project.workspace` 校正；State、Cycle、Module、Issue、Label、Estimate、View、Page、Intake 等都挂在这个边界下。第二，**Project 是配置根**：功能开关、默认 state、估算表、自动归档、成员偏好、每用户的 filter/display 都按 project 或 project+user 存；`ProjectUserProperty` 与 `ProjectMember.default_props/view_props/preferences` 是个人视图配置，不是业务属性。第三，**写面是按 workspace slug 嵌套 project UUID 的版本化 REST**：`GET/POST /api/v1/workspaces/:slug/projects/`、`.../projects/:pk/` 取改删、`.../archive/` 归档恢复、`.../members/`、`.../invitations/`、`.../project-views/`、`.../project-deploy-boards/`、`.../user-favorite-projects/`；另有 `api/` 内部未版本化面与 `api/public/` Space 面。没有 GraphQL。GitHub 仓库是开源实现的权威，但托管 Pro 功能可能先到 Cloud 或在商业包中，公开 preview 不可当作全量。

### 3.4 开源 Project 数据结构（`apps/api/plane/db/models`）

| 模型 | 关键字段与关系 | 设计信号 |
|---|---|---|
| `Project(BaseModel)` | `id UUID PK`，`name`，`description/description_text/description_html`，`workspace FK`，`identifier`（≤12，save 时 trim+upper），`network` 0/2，`default_assignee`、`project_lead`，`emoji/icon_prop/logo_props/cover_image`，`project_lead`，feature flags（module/cycle/issue_views/page/intake/time_tracking/issue_type/guest_all），`estimate FK`，`archive_in`、`close_in`，`default_state FK`，`archived_at`，`timezone`（新建未指定时取 workspace），`external_source/external_id`；继承 AuditModel/SoftDelete/ChangeTracker | 唯一约束是软删条件下 `identifier+workspace` 与 `name+workspace`；一个项目能整体开关功能，是「小工作空间」而非目标记录 |
| `ProjectMember(ProjectBaseModel)` | `member FK user`、`role` 20/15/5、`is_active`、`comment`、`default_props`、`view_props`、`preferences`、`sort_order` | 项目级角色与成员配置；唯一约束 `project+member` where deleted null；建成员还写 `ProjectUserProperty` |
| `ProjectUserProperty(ProjectBaseModel)` | `user`、`filters`、`display_filters`、`display_properties`、`rich_filters`、`preferences`、`sort_order` | 每用户每项目视图状态；不是项目业务属性 |
| `ProjectIdentifier(AuditModel)` | workspace、project 1:1、name | 兼容/别名面；主 Project 也有 identifier |
| `ProjectDeployBoard/ProjectPublicMember` | anchor 唯一、comments/reactions/votes/views开关、intake FK、公开成员 | 公开发布与 Intake，非内部核心 |
| `State(ProjectBaseModel)` | `name, color, slug, sequence Float, group, is_triage, default, external_source/id`；`StateGroup`: backlog/unstarted/started/completed/cancelled/triage | 工单状态是项目内实体，可重命名、增删与排序；默认模板六状态；`triage` 专用 manager 排除出普通列表 |
| `Label(WorkspaceBaseModel)` | `parent self, name, description, color, sort_order, external_*`；可 project NULL（workspace 标签）或指定 project；软删条件下唯一 | 工单标签的本源；托管版 Project labels 是另一套项目级标签，不复用此表 |
| `IssueType(BaseModel)+ProjectIssueType(ProjectBaseModel)` | workspace 级类型、is_epic/is_default/is_active/level；项目挂载 junction 带 level/is_default | 类型资产可在项目间治理，项目只选择启用 |
| `Estimate/EstimatePoint` | 项目内估算方案与点 | 估算配置由项目持有；points/categories 影响进度与容量 |
| `Cycle(ProjectBaseModel)` | `name, description, start_date/end_date DateTime, owned_by, view_props, sort_order Float, progress_snapshot JSON, archived_at, logo_props, timezone, version` | 无 status 字段，状态由日期推；进度快照显式存 JSON；无名称唯一约束 |
| `CycleIssue(ProjectBaseModel)` | `issue FK, cycle FK`，关系行仅归属 | 工单表无 cycle_id；多对多式 junction 但业务语义单归属，删除用软删行 |
| `Module(ProjectBaseModel)` | `name, description*, start_date/target_date Date, status:` backlog/planned/in-progress/paused/completed/cancelled，`lead FK, members M2M through ModuleMember, view_props, sort_order, archived_at, logo_props, external_*` | 有显式状态机，与 Cycle 相反；项目内名称唯一；有 ModuleLink(url,metadata) |
| `ModuleIssue(ProjectBaseModel)` | module + issue，软删条件下唯一 | 工单可同时属于多个 Module |
| `Issue(ProjectBaseModel)` | `parent self FK, state FK, point 0–12, estimate_point FK, name, description_json/html/stripped/binary, priority:` urgent/high/medium/low/none，`start_date/target_date Date, assignees M2M, sequence_id Int, labels M2M, sort_order Float, completed_at DateTime, archived_at Date, is_draft, external_*, type FK IssueType`；保存时 advisory lock 按项目发号，state 进 completed group 自动写 completed_at，离开清空；无 project 级 status/milestone/update 列 | 工单明细属性都在工单/关系表；项目不冗余存状态计数，除 `Cycle.progress_snapshot` 外读模型多为查询/分析计算 |
| `Intake(ProjectBaseModel)` / `IntakeIssue(ProjectBaseModel)` | intake 名/描述/默认标记；提交 issue、status -2 pending/-1 rejected/0 snoozed/1 accepted/2 duplicate、snoozed_till、duplicate_to、source、extra | 项目级入口与分类状态独立于工单状态 |
| `View` / `IssueView` / `AnalyticView` | 保存的过滤器/布局配置 | 视图是配置记录，不拥有工单 |

托管文档的 Project States/Project labels/milestones/updates/initiatives 目前只能从产品文档确认字段语义，不能给出数据库列；上面的表不把它们混入开源字段。

## 4. 对照：两种 Project 范式

| 维度 | Linear Project | Plane 开源 Project | 托管 Plane 新增层 | 对 Matter 的意义 |
|---|---|---|---|---|
| 核心隐喻 | 一组 issue 的结果协调单元 | 一个工作容器/小工作空间 | 加上组合经营层 | 先选一个，不要脚踩两船 |
| 上级 | Workspace 下 Team 与 Project 并列可跨团队；Initiative 在 Project 上 | Workspace 下 Project；Teamspace 是人的横向视角 | Workspace Initiatives 跨项目/工单 | Matter workspace 已有，无需 Team 作为权限边界；Project 直属 workspace |
| 工作项归属 | Issue 恰属一个 Team、至多一个 Project；可挂 Cycle/里程碑/initiative | Work item 恰属一个 Project，内部可属 state/cycle/module | 同左并可挂 Initiative/里程碑 | Matter issue.projectId 已是单归属，保留；不把 projectId 变成多选 |
| 工作流所有权 | Team | Project（State/Label/Estimate/IssueType） | Project State 另属 workspace、不代替工单 state | Matter 工单状态归共享词表，Project 不拥有工单工作流 |
| 项目自身状态 | 可命名状态对象 + 生命周期类别 | 开源无；archived_at | Workspace 级 Project States 六组；与工单状态分离 | 固定类别够用；归档必须与工作状态分离 |
| 优先级 | 5 档整数，项目单独字段 | 开源 Project 无；工单五档 | 项目状态开启后 Urgent/High/Medium/Low/None | Matter 复用现有 p0–p3 与 none；值域可与工单共享，但项目字段仍独立，进度计算不把它当估算 |
| 负责人/成员 | 单 lead + members（关注为主） | project_lead + default_assignee + ProjectMember 带角色 | 加成员与 lead 属性 | Matter 单 lead + roster；角色不复制到项目级 |
| 时间 | 粗略粒度或精确日，start/target 双日期 | 开源无项目日期；Cycle/Module 各有日期 | start/end/due 项目属性 | Matter 用 Civil Date + 可选粒度；不存时区瞬间 |
| 进度 | 服务端 progress/scope 历史 + 周速度预测，可用估算点权重 | 开源不聚合项目进度；Cycle 有 progress_snapshot | Overview 按工单状态组分段计数/占比；Milestone 进度排除取消；Initiatives 汇总 | Matter 以状态分类回算；无估算时按单计；预测后置 |
| 健康度 | 最新 update 的 onTrack/atRisk/offTrack；过期未更新显示 stale | 无 | 最新 update 状态；评论/反应 | 必须来自最新进展报告；没报告显示未知 |
| 里程碑 | Project 内，同项目 issue 至多一个；派生 done/next/overdue/unstarted | 公开树无 | Project 内唯一标题，同项目至多一个，进度为完成/非取消 | 规范化为 Project 子实体，禁止跨项目 |
| 更新 | 健康度 + 富文本 + 自动 diff/进度摘要 + 提醒 | 无 | 健康度 + 消息 + 发布时进度快照 | 更新是历史快照，不是当前字段；存快照不重算过去 |
| 文档/资源 | 项目概览正文本身是文档，另有 documents/external links | Pages 独立项目内页面；description 三表示 | 富文本描述、链接、附件、页面 | Matter 已有双源文档；概览应复用文档域而非第三套富文本 |
| 视图 | 保存的 Project/Issue 自定义视图 + 上下文 tabs | per-user view 配置 + 保存 View 实体 | 项目布局 Gallery/Board/List/Timeline | Client 本地保存视图 v1 可接受；Shared server views 后置 |
| 依赖 | 项目/里程碑锚点 end→start，时间线可视化与违规标红 | 无项目间依赖模型；工单有 blocker/timeline dependency | 同左工单 timeline dependencies | 没有时间线交互前不做项目依赖图 |
| 更高层 | Initiatives 手动策划、可嵌套多父；vs 视图自动收集 | 无 Initiative（先前调研称 AI 可管理但它非开源核心模型） | Initiatives 可链接项目与工单，进度 rollup | 先不做 Initiative；Project 多了以后另立提案 |
| 可扩展性 | 闭源，靠 API/MCP/集成/模板 | 开源可自托管、项目级功能开关、配置广度与 AI 商业层 | Pro 功能与审计、自动化 | Matter 保持单进程轻与 Agent 同源，不用配置数量竞赛 |

## 5. 对 Matter 的启示（事实到取舍）

1. **Project 的票面功能不是可选项**：状态、单一 lead、成员、日期、标签、概览、里程碑、进展更新、进度与视图是两家共同收敛的最小集；Matter 若停在「标题 + 状态 + 优先级」，在人类项目管理面上仍是占位。Matter 的 `PROJECT_HEALTHS` 词表已经存在但无载体，`issue.milestone` 仍是自由文本，正好说明需要补齐的是语义而不是装饰。
2. **状态、健康、进度必须三权分立**：状态是人维护的生命周期（做不做、做到哪阶段）；健康是负责人最新一次判断；进度是工单事实回算。两家一致把健康从更新派生、把进度从工作项派生；Matter 不应在 project 表存可手改的 `progress` 或与最新更新脱节的 `health`。
3. **概览和资源不要造第二份正文真相**：Linear 把项目 overview 归到文档，Plane 把 Pages 作为独立域。Matter 已有块树/md 双源文档、引用、协作与权限；项目概览应是一篇项目域的托管文档并复用，而不是在 project 加第三个富文本列或复制文档到项目卡片。
4. **Plane 的容器模型不适合直接搬**：Project 拥有 state/label/cycle/module/view/page/intake 会让 Matter 的 project 变成租户内第二个 God object，与现有共享 vocab、独立 document/issue/comment 域和扁平 workspace 权限冲突；Matter 的用户想围绕结果看证据，不想为每个项目重新配一套状态机和标签库。Linear 的多团队项目也暂不需要，因为 Matter 没有独立 Team 工作流边界。
5. **Agent 原生不是抄一个「AI 帮我写更新」按钮**：Linear 的 Agent 代拟更新仍在闭源 SaaS 内读活动。Matter 可以让同一更新草稿引用真实 issue/docs/session/PR 证据且由人确认发布；但需遵守现有边界：不把会话或 transcript 存成项目字段，进展报告的正文是人的判断，自动摘要只可作为可审阅草稿；让 Agent 通过同一权限动作写，不另开特权通道。
6. **先证据、后组合**：依赖、预测、Initiatives 都有较高模型成本且依赖长期历史或路线图交互；在 Matter 项目数量与使用频次未证明前不做。先让一个项目的「概览—里程碑—进展—工单—文档—DSH/GitHub 证据」闭环，再谈跨项目组合。

## 6. Matter 当前基线（2026-12-19）

| 面 | 现状 | 缺口 |
|---|---|---|
| 存储 | `project(id PRJ-N, workspace_id, key, title, status, priority, lead_id, dsh_workspace_id, rev, props_json, deleted_at, created_at, updated_at)`；唯一 key where deleted null；索引 status | 无描述/概览、日期、tags、成员、里程碑、更新、归档时间；`deleted_at` 有列但无项目 trash 流程；`props_json` 不应承载核心字段 |
| 词表 | `PROJECT_STATUSES = planned/active/paused/completed/archived`；`PROJECT_HEALTHS = on-track/at-risk/off-track`；优先级复用 `ISSUE_PRIORITIES = p0/p1/p2/p3/none` | health 未被任何业务使用；没有 canceled、状态类别、归档与工作状态分离；日期精度未定义 |
| 域 | `@matter/project` create/get/list/update/archive；idempotent create by requestId；update baseRev；archive 置 status archived、移出搜索；活动/outbox/FTS 同事务；lead 不校验；无权限判定 | 无成员/标签/日期/取消/恢复；无概览/里程碑/更新/进度；无 issue↔milestone 结构关系 |
| 控制面与权限 | `matterProjects` Remote list/get/create/update/archive；`auth-host` 将 update 暂映射到 `project.create`；owner/admin/member 可写 project，viewer 只读；new methods 必须进 exhaustive policy | 需新增 `project.write` 或等价语义动作并同步矩阵文档；新子域写方法都要有 endpoint 映射与 actor 解析 |
| MCP/事件 | `matter_project` 工具 action list/get/create；事件与时间线已有 project 主体；写走 activity/outbox；实时链路接收 | 缺读进展/更新/里程碑与受权写入；新增 type/kind 要更新契约、客户端失效与测试 |
| 文档/工单关系 | `document.project_id` 已能挂项目；`issue.project_id` 单值、已有 start_date/due_date/status/parent；`issue.milestone` 只是自由文本，无外键无日期无进度；`@matter/ui-matter` 项目页只有 `ProjectsSection` 列表、计数、状态胶囊、优先级、lead id 原文与 `ProjectCreateDialog` 新建 | 关系可用但未利用；没有项目概览/详情/编辑/成员/标签/里程碑/更新；文档项目作用域尚无项目侧入口 |
| 客户端布局 | 中央面板迁移 M2/M3 目标已有 `matter-projects` 左列项目列表、中列概览、右列信息；实际项目内容仍只有列表与新建 | 计划落在目标三栏与现有列表模板、RightRail、locale、容器查询规范上，不另造外壳 |

## 7. 来源

- Linear：[Projects](https://linear.app/docs/projects)、[Project milestones](https://linear.app/docs/project-milestones)、[Project status](https://linear.app/docs/project-status)、[Project priority](https://linear.app/docs/project-priority)、[Project labels](https://linear.app/docs/project-labels)、[Project dependencies](https://linear.app/docs/project-dependencies)、[Project graph](https://linear.app/docs/project-graph)、[Project templates](https://linear.app/docs/project-templates)、[Project notifications](https://linear.app/docs/project-notifications)、[Initiative and project updates](https://linear.app/docs/initiative-and-project-updates)、[Initiatives](https://linear.app/docs/initiatives)、[Sub-initiatives](https://linear.app/docs/sub-initiatives)、[Concepts](https://linear.app/docs/conceptual-model)、[Teams & Cycles](https://linear.app/docs/teams)、[Custom Views](https://linear.app/docs/custom-views)、[Documents](https://linear.app/docs/documents)、[Project planning](https://linear.app/learn/project-planning)、官网 [index](https://linear.app/index.md)；GraphQL Schema 取自 `linear/linear` master `aacef313` 的 `packages/sdk/src/schema.graphql`（`Project`、`ProjectMilestone`、`ProjectStatus`、`ProjectLabel`、`ProjectUpdate`、`ProjectRelation`、`Initiative`、相关 input/enum 与 Mutation 根）。
- Plane：[makeplane/plane](https://github.com/makeplane/plane) `preview` `c0320bc27ec0a89277ca11afe63485b20b045ac5`；`apps/api/plane/db/models/{project,cycle,module,issue,state,label,issue_type,intake,estimate,view}.py`、`apps/api/plane/app/serializers/project.py`、`apps/api/plane/app/views/project/base.py`、`apps/api/plane/app/urls/project.py`、`apps/web/package.json`、根 `package.json`、`pnpm-workspace.yaml`；[docs.plane.so](https://docs.plane.so/) 的 [Introduction](https://docs.plane.so/introduction/home)、[Core concepts](https://docs.plane.so/introduction/core-concepts)、[Manage projects](https://docs.plane.so/core-concepts/projects/overview)、[Project Overview](https://docs.plane.so/core-concepts/projects/project-overview)、[Project States](https://docs.plane.so/core-concepts/projects/project-states)、[Project labels](https://docs.plane.so/core-concepts/projects/project-labels)、[Project settings](https://docs.plane.so/projects/project-settings)、[Milestones](https://docs.plane.so/projects/milestones)、[Project updates](https://docs.plane.so/communication-and-collaboration/project-updates)、[Initiatives](https://docs.plane.so/core-concepts/projects/initiatives)、[Project templates](https://docs.plane.so/templates/project-templates)、[Cycles](https://docs.plane.so/core-concepts/cycles)、[Modules](https://docs.plane.so/core-concepts/modules)、[Views](https://docs.plane.so/core-concepts/views)、[Teamspaces](https://docs.plane.so/teamspaces)、[Project members](https://docs.plane.so/core-concepts/projects/manage-project-members)。
- 仓内基线：`packages/storage/storage-sqlite/src/schema.ts` V2；`packages/storage/storage/src/types.ts` `ProjectRecord/ProjectInsert/ProjectPatch/ProjectStore`；`packages/pm/project/src/index.ts`；`packages/api/project-controller/src/{dto,service,remote,host}.ts`；`packages/storage/vocab/src/index.ts`；`packages/pm/issue/src/index.ts`；`packages/kb/document/src/index.ts`；`packages/identity/auth-host/src/policy.ts`；`packages/agent/mcp/src/tools.ts`；`packages/client/ui-matter/src/client/views/{ProjectsSection,ProjectCreateDialog}.tsx`；[中央面板迁移提案](../.agents/notes/proposed/architecture/2026-12-18-matter-central-panel-migration.md)。
