# Agent Note: Matter 项目域开发计划（Project v3：补齐、对齐与视图深化）

Status: proposed

> 本计划接续 [Project v2 开发规划](2026-12-19-matter-project-delivery-plan.md)：保留其唯一真相、三权分立、概览复用文档域与 JP1–JP6 边界，只写增量、验收缺口收尾与界面基准。外部对照仍以 [Linear 与 Plane 的 Project 调研](../../../../default-workspace/linear-plane-project-research-2026-12-19.md) 为事实来源；工单最新界面形态归 [工单详情生命周期与详情块](2026-12-15-issue-lifecycle-and-detail-plugins.md)、[中央面板迁移](2026-12-18-matter-central-panel-migration.md) 与主分支近期提交。

## Problem

Project v2 的 JP1–JP4 已落地（V10–V12、`@matter/project`、`matterProjects`、项目工作台 UI），但对照其验收判据仍有缺口，且 JP5、JP6 未开工：

- 概览、里程碑描述、进展更新正文仍是 `<textarea>` 纯 Markdown，未复用块编辑器与文档域 `contentRev` 通道。
- 项目详情没有活动流、没有项目文档/资料清单、没有关联工单区；项目列表时间线无里程碑菱形；工单列表/看板不能按里程碑筛选；里程碑只能上下键排序，不能拖拽。
- 项目详情仍开在 420px 右栏；工单已经是最新形态：整页详情（面包屑顶栏、收藏、复制链接、刷新、更多/删除、居中列与显示设置里的宽度档位）、块编辑器正文、标签目录与色板、属性行拖拽/显隐与自定义属性、列表右键菜单、条件构造器筛选面板。
- 用户新增要求：项目内工单视图页签（挂在项目上下文、可保存共享）、项目本体对齐 Linear、里程碑/进度/健康深化设计、视图与导航新计划。

边界不变：单库同步事务、唯一写路径、项目不存 health/progress 缓存、概览正文归文档域、固定五态与单层项目。对齐 Linear 只做有本地事实支撑、与单真相不冲突的部分；自定义状态、多 Team 工作流、模板、Slack、通知订阅、项目依赖图等继续保持不做或另立提案。

## Decision

### D1 · 界面基准：项目对照工单最新调整的对比清单

| 区域 | 工单最新形态 | 项目现状 | 本项目动作 |
|---|---|---|---|
| 详情容器 | 中央面板整页详情：列表隐藏 + `detailPane` + 居中列 + 显示设置里的宽度档位（取消左右拖动手柄）+ URL `?issue=` 深链（`MatterCentralPage` 的 `MatterIssuesPage`） | 项目详情在 420px 右栏（`MatterProjectsPage` 的 `useRightRail`），列表不被替换；工单详情宽度仍来自左右拖动手柄的像素偏好 | JP7 改为整页详情，保留 URL `?project=` 深链，抽共享居中列/顶栏；宽度设置组件化：`DetailDisplayController` 显示面板内的宽度档位组件同步到工单详情页，删除 `WidthHandle` 手柄 |
| 详情顶栏 | `IssueDetailTopBar`：面包屑（列表名 → ID/标题）、收藏（localStorage）、复制链接、复制 ID、复制标题、刷新、更多菜单、删除、返回 | 无顶栏；归档/恢复按钮放在属性块右上 | JP7 抽共享 `DetailTopBar`：项目同构（列表名 → key/标题），操作含收藏、复制链接、复制 ID、刷新、更多（复制标题、返回、归档/恢复），删除项随 JP8 回收站出现 |
| 列表右键菜单 | 工单行右键 + 详情菜单：打开、复制链接、复制 ID、删除（`WorkspaceView` 的 `ContextMenu`） | 项目行无右键菜单，也无删除项目的入口 | JP7 接入同一 `ContextMenu`（打开、复制链接、复制 ID；删除项随 JP8 回收站出现） |
| 列表工具栏/面板 | 共用 `ListToolbar`；`FilterPanel` 是条件构造器（and/or + 条件行，字段 status/priority/type/labels/title）；`DisplayPanel` 支持 list/board、分组、排序、完成策略、可见属性、设置重置 | 共用 `ListToolbar`；`ProjectFilterPanel` 是固定字段表单（状态/优先级/健康/负责人文本/标签文本）；`ProjectDisplayPanel` 支持 list/board/timeline、分组、排序、归档显示、紧凑、空分组 | JP7 把项目筛选改为同一条件行结构（字段：状态、优先级、健康、负责人、标签、归档），负责人/标签改用共享选择控件；JP8 在显示面板补项目属性/显示开关 |
| 属性块与行菜单 | `IssuePropertiesBlock`：胶囊值 + `PropertyRowMenu`（拖拽排序、显隐、二级级联面板、`PropertyIcon` 图标选择器、`DatePicker`、`LabelsPicker`、内联文本、自定义属性新建/编辑/删除） | `ProjectPropertiesBlock` 复用同一胶囊/`PropertyRowMenu`/`DetailFields`/`DateFieldProps`；状态/优先级/日期/粒度共享选择器；负责人、成员、标签是文本输入；健康只读；无自定义属性 | JP7 标签改 `LabelsPicker` + workspace 标签目录；JP8 负责人/成员与工单 assignees 同批换共享 `PersonPicker`（`listMembers` 目录），状态补展示色；项目不加自定义属性（Linear 项目自身无自定义字段） |
| 详情块布局 | 同一 `DetailDisplayController`：块可收起、正文块分割线、命名显示视图、块拖拽/显隐、属性拖拽/显隐；内置块 properties/body/references/activity/session | 同一控制器已用于项目（`PROJECT_DETAIL_VIEWS_STORAGE_KEY`），块为 properties/progress/milestones/overview/updates；无活动、资料、关联工单 | 保持共用控制器；JP7 加活动块；JP8 加资料块（文档清单 + 外链）；JP10 加项目内工单页签；概览/里程碑/更新切块编辑器 |
| 富文本编辑器 | 工单正文 `IssueBodyEditor` 包裹的块编辑器：斜杠菜单、批注、块拖拽、Markdown 投影 | 概览/里程碑/更新为 `<textarea>` 纯 md | JP7 概览切编辑器；JP8 里程碑描述；JP9 更新正文。统一走文档域/块域 `contentRev` 通道，不新增第二套编辑器 |
| 标签体系 | `LabelManagerDialog` + `LabelsPicker` + `ColorPicker` + 标签目录/系统色板，胶囊与菜单同色 | 项目标签是逗号分隔字符串，无颜色、无选择器 | JP7 项目标签选择复用标签目录与色板，只显示已登记标签颜色、未登记名给默认色；不建项目专属标签实体 |
| 新建对话框 | `IssueCreateDialog`：属性胶囊排在底部操作区上方，选状态/优先级/类型/区域/标签/项目/日期/负责人等 | `ProjectCreateDialog` 只有标题、key、优先级 `<select>` | JP7 改同款弹窗布局与 `SelectMenu`/`LabelsPicker`/日期控件；后端 `createProject` 已支持状态/lead/标签/日期/成员，不需要新域接口 |
| 活动时间线 | `IssueActivityBlock`：读 `getActivity`、相对时间、事件标签映射、订阅 `subscribeChanges` | `activity` 记录已写入，但项目无读取端点与块 | JP7 加项目活动读面与活动块（覆盖 project/milestone/update/member 事件），同模式不重建时间线表 |
| 列表行/卡/时间线 | 工单与项目共用 `ListTemplate`/`BoardView`；工单列表行展示状态/优先级/ID/标题/显示属性；看板卡展示状态点/ID/优先级 | 项目行展示 key/标题/状态/优先级/健康/标签/进度；看板卡含进度；时间线是静态条，无里程碑 | JP3.1 项目时间线加里程碑菱形；JP7 行/卡与右键一致；JP7 不要求工单看板拖拽，项目看板拖拽另列 |
| 拖拽与手势 | 属性与正文拖拽已改 Pointer Events（支持内置浏览器） | 里程碑排序只有 ↑/↓ 按钮 | JP3.1 里程碑拖拽复用 `property-drag-motion` 的 Pointer Events 模式，保留键盘上下与可访问名称 |
| 只读/归档/三态 | 共用 `IssueDetailTemplate`/`DetailDisplayController`，归档只读提示由项目提供 | 已有归档只读提示，归档禁止写属性/里程碑/更新 | 整页化后保持同等覆盖；JP8 回收站与归档正交，不把归档当删除 |
| 归档与恢复 | — | 属性块右上按钮，整页化后需新的落点 | JP7 收到顶栏更多菜单，属性块仍保留可见状态胶囊；不再把动作按钮塞在属性块 header |

### D2 · 补齐 Project v2 的验收缺口

| 缺口 | 落点 | 验收 |
|---|---|---|
| 概览 md 文本框 | JP7 改用共享块编辑器，写走文档域 `updateContent`（`baseContentRev`） | 编辑保存后 `contentRev` 前进、项目 `rev` 不变；并发旧 `contentRev` 走冲突并保留草稿 |
| 里程碑描述 md 文本框、更新正文 md 文本框 | JP8 里程碑、JP9 更新；同一块编辑器组件 | 里程碑 `rev`/`contentRev` 独立；更新编辑不重算快照 |
| 无项目活动流 | JP7 项目活动读端点 + 活动块 | 事件流只读、倒序分页、覆盖里程碑/更新/成员/归档；隐藏于无权限项目 |
| 时间线无里程碑菱形 | JP3.1 项目列表时间线在项目条上按目标日画里程碑标记 | 有目标日里程碑显示在正确比例位置，无目标日/归档/软删不画 |
| 工单不能按里程碑筛选 | JP3.1 `FilterPanel`/`DisplayPanel` 可选 milestoneId；客户端与服务端过滤同口径 | 按项目里程碑过滤后计数随筛选变化；无项目工单不出现 milestone 选项 |
| 里程碑只能按钮排序 | JP3.1 拖拽排序 + 保留键盘上下 | 拖拽与键盘都调 `reorderMilestones`，冲突时保留状态并刷新 |
| 项目内无关联工单区 | JP10 项目内工单页签（项目强制过滤） | 项目页签只显示 `projectId = 当前项目` 的未删工单；切项目重置选中 |
| 项目无资料/文档区 | JP8 概览页加资料块：项目作用域文档清单（只读标题/来源/种类/链接）+ 手动外链（`external_link` 端口） | 不复制文档正文；不可读来源不泄露标题；外链不授予可见性 |
| 进入 active 不自动补开始日 | JP8 沿用 v2 D2.1：无 `startDate` 时同事务补当天 `day` 精度并记 `autoStart` 活动 | 改计划日期不抹生命周期时刻；重开不覆盖 `startedAt` |
| 新建对话框字段少 | JP7 同款属性胶囊（标题/key/状态/优先级/负责人/日期+粒度/标签/成员） | 创建后列表与详情同显；客户端的可选字段省略时由后端默认 |

### D3 · 项目本体对齐 Linear（JP8）

| 能力 | 决定 | 理由或落点 |
|---|---|---|
| 工作流状态 | 保留固定五态 `planned/active/paused/completed/canceled`，补展示色映射；不做自定义状态、颜色、描述、继承 | 状态词表前后端共享，Matter 无独立 Team 工作流边界；颜色只是显示映射，不进词表值域 |
| 优先级 | 保留 `p0/p1/p2/p3/none` | 与工单共享同一优先级语义；不引入 Linear 1–4 整数 |
| 负责人/成员 | 单 lead + 名册保持；lead/成员改 `PersonPicker`，只允许活跃 workspace 成员，lead 移除需先换人 | 名册仍是受众不是授权边界；不做项目级 RBAC、多 lead |
| 时间 | 保留双日期 + 五种粒度 + 生命周期时刻；增加进入 active 自动补开始日 | 粗粒度规范化入列规则已存在；不存时区瞬间 |
| 概览 | 保留概览托管文档；新增 `summary` 短描述列（可清空）、`icon`/`color` 列（复用 `IconPicker`/`ColorPicker` 视觉）、资料块（文档清单 + 外链） | 不建第二正文；`summary` 不进入 FTS v1，项目标题与概览文档索引保持现状 |
| 标签 | `labels_json` 保持字符串数组；展示/选择复用 workspace 自定义标签目录与色板；未登记名给默认色 | 不建项目专属标签表/标签组/作用域；标签目录归档不影响已写标签 |
| 图标与颜色 | 新增项目列并进 DTO/列表卡/详情页头/项目图标 | 复用现有 `IconPicker`/`ColorPicker` 组件，不引入封面图上传（附件域未接） |
| 归档与删除 | 保留 archive/unarchive（正交、只读）；新增回收站：`trashProject`/`restoreProject`/`purgeProject`，复用 `deleted_at` 列；purge 前存在活跃工单或文档则拒绝 | Linear 有 archive + delete/trash；Matter 不因删除项目连带删工单/文档，避免悬挂与丢事实；活动记录保留 |
| 模板、通知、Slack、多团队、图 | 保持不做或另立 | 依赖 Team 边界、通知调度或外部集成；项目多起来后再立提案 |
| 项目新建与属性控件 | 新建对话框胶囊化；属性块负责人/成员用人员选择器、标签用标签选择器 | 与工单最新界面同源；工单 assignees 同批换 `PersonPicker`，避免两套控件 |

### D4 · 里程碑、进度与健康深化（JP9）

口径不变：进度只从 live 工单状态分类回算（`done→completed`、`in_progress/in_review→started`、`backlog/todo→unstarted`、`canceled/duplicate→excluded`）；`scope = total − excluded`；空分母 `null` 不是 0%；更新快照创建即冻结，之后不重算。

| 能力 | 设计 | 约束 |
|---|---|---|
| 里程碑派生状态 | 由 `done/overdue/open` 改为 `done/overdue/next/open`：进度 100% 为 `done`；未完成且有 `targetDate` 早于今天为 `overdue`；其余未完成项按 `sortKey` 最靠前一项为 `next`（当前焦点）；不落库 | 纯函数 `milestoneState` 统一供 DTO 与 UI；`next` 只有一个，删除/完成焦点后自然顺延 |
| 里程碑展示深化 | 项目列表时间线菱形；工单列表/看板按里程碑筛选；里程碑拖拽排序；里程碑卡显示目标日、进度、当前焦点标识 | 时间线不改期、无依赖连线；升格为项目另案评估（涉及引用重写与生命周期） |
| 更新差异摘要 | 新增纯函数 `summarizeUpdateDiff(previous, current)`：比较相邻存活 `project_update` 快照的 counts、progress、milestones、plan，输出“较上次：完成 +N、进度 +X%……”；读时派生不写库 | 删除最新更新后自动对再上一条比较；快照自身仍不可变；不复制正文 |
| 健康趋势 | 以存活更新快照为数据点，在更新区显示健康时间线与进度变化列表；无更新为“未报告” | 不建历史表、不按周回放、不做预计完成日/速度预测/估算加权 |
| 更新节奏与 stale | 项目新增可选 `update_cadence`（`off/weekly/biweekly/monthly`，默认 `off`）；派生 `healthStale`（`cadence != off` 且 `now − healthUpdatedAt > 周期`）；列表与详情显示“待更新” | 只做页面派生提示；不建 cron/定时器、不发通知，通知/提醒调度接既有通知域时另立 |
| 更新正文与权限 | JP9 切块编辑器；作者可编辑正文/健康度，owner/admin 可删任意，member 删自己的；软删最新回退上一条健康 | 沿用 v2 D2.3；不新增评论/表情（等评论域接 UI 后另立） |
| 进度口径 | 保持现有分类与冻结快照；范围缩减时进度回落如实展示 | 不存 `progress` 列；客户端不复制公式 |

### D5 · 视图与导航新计划（JP7 先行，JP10 收口）

信息架构：

- 项目整页详情（JP7）：项目列表隐藏，整页详情替换；居中列 + 宽度档位组件（显示设置中选窄/标准/宽，取消拖动手柄）+ 共享 `DetailTopBar`；URL `?project=PRJ-N` 深链；返回列表清参数。
- 项目一级页签（JP10）：`概览`（默认）与 `工单`；概览页内继续用 `DetailDisplayController` 的命名显示视图（块集合）；工单页签使用项目内工单保存视图 tabs。两者命名、组件和存储键分开，不共用一个“视图”概念。
- 项目内工单页签：项目页只展示 `projectId = 当前项目` 的工单（强制过滤，不可从过滤器移除）；内置“全部工单”视图不可删、可复制；用户可新增/重命名/复制/删除/排序视图；筛选/分组/排序/列表或看板复用 `ListToolbar`/`ListTemplate`/`BoardView`/`FilterPanel`/`DisplayPanel`；工单点击进入工单整页详情并保留返回项目的面包屑上下文。v1 视图类型只做 list/board；工单时间线后置。

保存视图数据模型（新增 `saved_view` 表，归属新领域包 `@matter/saved-view`）：

| 列 | 语义 |
|---|---|
| `id` | `SV-<n>`，由 `id_sequence` 同事务发号 |
| `workspace_id` | 工作区 |
| `scope_kind`、`scope_id` | 先只支持 `'project'` + 项目 id；schema 预留 `'workspace'`，后置启用 |
| `name` | 视图名，同作用域活行唯一（软删条件下部分唯一索引） |
| `config_json` | 视图配置，schema 带版本：`type`（list/board）、`filter`（and/or 条件数组，字段用项目内工单字段）、`groupBy`、`sort`、`sortDir`、`display`（紧凑、空分组、分组色、可见属性） |
| `sort_key` | 视图页签顺序，十位补零十进制键，规则同里程碑 |
| `created_by`、`rev`、`deleted_at`、`created_at`、`updated_at` | 与项目其他子实体一致的双写审计与软删 |

读写规则：视图只是透镜，不拥有工单，不存结果；`projectId` 不进 `config_json`，由读面强制注入；创建带 `requestId` 幂等，更新带 `baseRev` 冲突映射 `view/conflict`，缺失 `view/not-found`；读 `resource.view` 且走项目可见性，写 `project.write`，viewer 被拒；写视图同事务写 `activity`/`outbox`；删除软删，不删工单也不改工单。控制面由 `matterProjects` 扩展 `listViews/createView/updateView/deleteView/reorderViews`，不新建 Remote 命名空间；未来 workspace 作用域若需独立权限再拆。

后端读面：`matterIssues.list` 扩可选过滤 `{ projectId?, milestoneId? }`，空参保持现状；服务端过滤并沿用团队/私有文档权限；客户端不复制过滤口径。分页、服务端全文搜索继续后置（数据量出现后另立）。

导航与时间线：

- 项目列表时间线补里程碑菱形（JP3.1），点击项目条进入整页概览；不做拖拽改期与依赖连线。
- 从项目工单页签打开工单整页详情时，面包屑根显示项目名并可返回项目概览；从工单列表进入仍回工单列表。
- 项目列表本机视图键（`matter.projects.views.v1`）保持本地存储不变；服务端共享的项目列表视图后置，不把现有本机配置强迁。

### D6 · 切片、顺序与依赖

沿用 JP 代号，增量切片与收尾均标在原编号后：

| 切片 | 范围 | 依赖 | 出口判据 |
|---|---|---|---|
| **JP3.1 · 里程碑收尾**（S） | 里程碑 `next` 派生不在本片（归 JP9）；本片：时间线菱形、工单列表/看板按里程碑筛选、里程碑拖拽排序、里程碑卡状态展示 | JP1–JP3 | 菱形位置正确；筛选与服务端同口径；拖拽/键盘排序落库且冲突可恢复；不出现样例数据 |
| **JP7 · 项目整页详情与界面对齐**（M–L） | 项目详情从右栏迁到整页（共享居中列/宽度档位组件/`DetailTopBar`），URL 深链；顶栏操作；列表右键菜单；新建弹窗胶囊化；筛选面板条件行；标签改 `LabelsPicker`；概览切块编辑器；项目活动读端点 + 活动块；归档动作收进顶栏；宽度从左右手柄改为显示设置中的窄/标准/宽三档，组件化并同步工单详情页 | JP1–JP4；`@matter/ui-right-rail` 已有共享几何 | 390px/窄中列/宽屏无溢出；浅深主题与键盘焦点；面包屑返回列表；刷新/冲突/只读/归档/错误三态；标签选中落库；活动只读分页；不出现 textarea 概览；工单与项目详情无宽度手柄且档位选择持久化并双向可见 |
| **JP8 · 项目本体对齐 Linear**（M） | 迁移新增 `project.summary/icon/color` 列；概览资料块（项目文档清单 + 外链）；项目标签复用目录色板；共享 `PersonPicker`（工单 assignees 与项目 lead/members）；进入 active 自动补开始日；回收站 `trashProject/restoreProject/purgeProject` 与顶栏/右键删除、恢复入口；里程碑描述块编辑器；DTO/MCP 扩展 | JP7（整页与顶栏/右键）；`external_link` 端口已有 | 新列不落 props；概览文档与 summary 独立保存互不阻塞；purge 有活跃工单/文档时拒绝；trash 隐藏但可 includeDeleted 读、restore 恢复、活动保留；标签颜色与工单一致；成员选择只列活跃成员；归档与 trash 互不混淆 |
| **JP9 · 里程碑、进度与健康深化**（M） | 里程碑 `next` 派生；`update_cadence` 列 + `healthStale` 派生；`summarizeUpdateDiff` 读时派生与更新卡展示；健康时间线/进度变化列表；更新正文块编辑器；列表/详情“待更新”提示 | JP8（界面与迁移基线）；JP3/JP4 数据已有 | 焦点顺延、overdue 优先、100% done；删除最新更新后 diff/健康回退正确；cadence=off 不标 stale；快照逐字段不变；旧数据无迁移破坏 |
| **JP10 · 项目内工单视图页签与导航**（M–L） | `saved_view` 表 + `@matter/saved-view` 领域包 + `matterProjects` 视图方法；项目一级页签（概览/工单）；项目内工单保存视图 tabs（list/board、条件筛选含里程碑、分组/排序/显示、新建/重命名/复制/删除/排序）；`matterIssues.list` 过滤参数；跨页跳转上下文；MCP 读面过滤参数 | JP7（整页框架）；JP8（控件/迁移）；JP3.1（里程碑筛选字段） | 视图强制项目过滤；视图 CRUD 有幂等/冲突/权限；viewer 只读；删除视图不影响工单；切项目重置选中；项目内工单与工单列表口径一致；URL 深链往返 |
| **JP5 · 工程证据与 Agent 协作面**（保留，M） | 仍按 v2 JP5 范围；项目资料块与关联工单就绪后做交付物缺口/会话投影/DSH 工作区入口/Agent 更新草稿与 `tool-project` | JP8 资料块、JP10 工单页签、对应只读桥 | 无第二证据表；未接入与没有分开展示；Agent 与人类同权限同审计；不把草稿算作健康度 |
| **JP6 · GitHub Projects v2**（保留，M–L） | 仍按 v2 JP6，触发式后置 | JP1–JP4 稳定且有真实需求 | 只读外链/受控发布不改变本地权威，权限过滤后不泄露私有 item |

排期顺序：JP3.1 → JP7 → JP8 → JP9 与 JP10 可并行收口 → JP5 → JP6（触发）。每片独立工作树与 PR，可单独回滚；迁移只追加，不删列。

### D7 · 数据与契约变更汇总

| 层 | 增量 |
|---|---|
| 存储 | `project` 加 `summary`、`icon`、`color`、`update_cadence`；`saved_view` 新表；`deleted_at` 复用；`external_link` 复用；`ExternalLinkStore`、成员目录读取接口、`MatterTransaction` 新查询键随领域包落；SQL 只在 `@matter/storage-sqlite`；迁移版本按实施顺序追加，不预占版本号 |
| 领域 | `@matter/project`：`trashProject/restoreProject/purgeProject`、summary/icon/color、autoStart、milestone `next`、stale/diff 纯函数；`@matter/saved-view`：视图配置校验与读写；`@matter/issue`：列表过滤参数与里程碑筛选用同一校验 |
| 控制面 | `matterProjects` 扩 `listActivity`、视图方法、trash/restore/purge、DTO 新字段；`matterIssues.list` 参数过滤；错误码 `view/conflict`、`view/not-found`、`project/trashed`；`auth-host` 端点矩阵补齐，项目写仍用 `project.write`，回收站 purge 用 `project.archive` 或新动作按矩阵评估 |
| MCP/Agent | `matter_project` 扩展 summary/icon/color/视图读与回收站动作（不把正文塞默认返回）；`matter_issue` 列表动作支持 projectId/milestoneId；`tool-project` 留给 JP5 |
| 客户端 | `MatterIssueSource` 扩展可选项目方法（活动、视图、回收站、成员目录复用）；样例源同步实现但不为真实宿主兜底；全部文案进 `matter.panel` 中英字典；新存储键与旧本机键分开 |
| 文档 | 实现同一变更更新 `docs/subsystems/pm.md`、相关包 README、权限矩阵与项目域计划状态；本计划实施后转正或拆分 |

### D8 · 门禁

| 门禁 | 判红 |
|---|---|
| 项目唯一真相 | summary/icon/color 进 `props_json`；project 表出现可写 health/progress；更新 diff 冻结进快照；概览另存 md/blocks 列；视图表存工单快照或结果 |
| 视图透镜 | `saved_view.config_json` 含 projectId；视图删改改工单或改项目；跨项目视图可读另一项目工单；viewer 可写视图；本机视图键与服务端视图混用 |
| 界面基准 | 项目详情仍开在右栏；概览/里程碑/更新保留 textarea；标签仍用逗号文本输入；新组件复制 `IssueDetailTopBar`/属性胶囊而不复用；390px 溢出、浅深主题不一致、无权限仍显示删除/编辑 |
| 回收站与归档 | trash 被当成归档或丢失原状态；purge 后遗留悬挂 projectId；purge 有活跃工单/文档仍通过；归档项目仍可写；restore 不恢复搜索与读面 |
| 证据与健康 | 无更新显示 on-track；cadence=off 仍标 stale；删最新更新后 diff/健康对错对象；进度读模型出现第二公式；Agent 草稿未经发布改变健康度 |
| 迁移与兼容 | 旧项目/工单/里程碑数据读失败；旧本机视图 localStorage 丢失；新增列导致旧 JSON 载荷不兼容；测试基于假服务通过 |

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| 项目详情继续放 420px 右栏，只补细节 | 工单已整页；项目内工单视图页签需要列表/看板宽度，右栏放不下筛选面板与看板；整页才能对齐 Linear 的项目页导航。 |
| 项目内工单视图 tabs 只存本机 localStorage | 项目页是多人协作面，本机 tabs 换机/协作者即丢失；`saved_view` 只存配置、成本小，且为后续共享视图留同一表。 |
| 项目筛选与工单筛选各写一套面板 | 工单 `FilterPanel` 已是条件构造器，两套会在字段/操作/分组口径上漂移；复用结构并按项目字段注入选项即可。 |
| 为项目建专属标签实体与标签组 | 与现有 workspace 标签目录双轨，管理成本翻倍且 Linear 的项目标签颜色/分组并非 Matter v1 必需；先复用目录展示与选择，不建实体。 |
| 把项目状态做成可自定义对象 | 状态是共享词表与无 Team 边界决定的固定五态；自定义状态会迫使前端、筛选、MCP 与迁移都按配置对象重做，背离 v2 D0。 |
| 把更新 diff 冻结到新列 | 删除最新更新后 diff 会指向已删快照而失真；相邻存活快照派生既保留快照不可变，也能自然回退。 |
| 做按周速度预测/估算点数/项目依赖 | 依赖尚未存在的估算域与长期历史；当前用更新快照可提供免费趋势，预测/依赖继续后置。 |
| 新建独立 `matterViews` Remote 命名空间 | 项目作用域视图方法少，沿用 `matterProjects` 可复用已有 auth-host/客户端装配；workspace 视图出现独立权限需求时再拆分为新领域包控制器。 |
| 里程碑升格为项目一次做完 | 需要引用重写、里程碑生命周期与项目 id 迁移，复杂度高且使用频次未知；先做 `next`/拖拽/筛选/时间线，升格另案评估。 |
| 让项目自定义属性与工单共用一套 | Linear 项目没有自定义字段，Plane 的配置广度正是 Matter 不复制的那部分；项目本体字段固定，保持可审计的少数真相列。 |

## Consequences

正向：

- 项目页从“右栏附属”升级为与工单同源的整页交付工作台：顶栏、块编辑、属性控件、标签、活动与资料都在同一套模板和 token 上，视觉与交互不再分裂。
- 补齐后的项目域可回答“谁负责、何时交付、做到哪、最近怎么判断、材料在哪”，且每个读数都有单真源：状态人维护、健康更新派生、进度工单回算、历史冻结在快照。
- 项目内工单视图 tabs 让项目成为真正的导航入口；`saved_view` 只存配置，后续 workspace 共享视图可复用同一模型，不推翻已有本机视图。
- 对齐线性项集中在低成本、不破坏架构的本体字段与控件（summary/icon/color、人员/标签选择、回收站、自动开始日），不用为了功能数量把 Project 变成第二个 workspace。

代价与风险：

- JP7 是界面大改：整页化会改 `MatterCentralPage` 的项目页路由、`ProjectsSection` 选中态、`ProjectDetailView` 嵌入模式与大量测试；需保留右栏启动兼容和 URL 深链，避免用户丢失当前项目。
- JP8 的回收站要在项目/工单/文档/MCP/搜索索引之间做悬挂清除与恢复验证；purge 拒绝规则必须先有测试再上线，不能把归档与删除混为一谈。
- JP9 把 diff、stale 做成纯派生：需要清晰的时间与快照相邻算法，否则删除最新更新、编辑健康或跨时钟测试会出现口径漂移。
- JP10 引入新表与领域包，若实施时试图把 workspace 视图一并做会让范围膨胀；必须守项目作用域与 list/board v1 边界。
- 块编辑器替换概览/里程碑/更新正文时，要同步处理 `md`/`blocks` 互转、冲突保留草稿与旧 Markdown 回读，不能破坏已有 update 快照与文档域双 revision。
- 标签复用现有目录时，未登记历史标签只能显示默认色；用户若需要项目专属标签颜色/分组，另立提案，不在本计划中偷偷加表。

验证要求：

- 每片按 `dsh-pre-push-checks` 选最小必测集；JP7/JP8/JP10 必须在真实 Cordis host 与隔离 profile 里验收，不以单测或设计稿代替；覆盖浅深主题、390px、宽中列、键盘焦点与只读/空/错三态。
- JP3.1/JP8/JP9/JP10 各补一条正例与负例：里程碑排序冲突、purge 悬挂拒绝、stale off、diff 回退、视图越权/跨项目、`projectId` 过滤绕过。
- JP8 的迁移用旧版数据库备份恢复副本演练，再跑 `integrity_check`；旧本机 localStorage 视图键不丢失。
- JP10 真实宿主完成“建视图 → 重命名 → 筛选里程碑 → 看板 → 切项目 → 删除视图 → 工单不丢失”全链路；JP7 完成“列表右键 → 整页顶栏 → 编辑概览 → 返回列表”全链路。
- 所有 D8 门禁至少一条负例判红，文档与包 README 在实现同变更更新。
