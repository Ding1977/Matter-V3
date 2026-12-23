# Linear 里程碑、进展更新与健康度机制调研

> 类型：调研工作稿（非决策记录）。调研日期：2026-12-22。本文只承载 Linear 的公开产品事实、公开 Schema 线索、Matter 当前实现基线与差距分析，不直接代表最终取舍；实施切分需另立 Agent Note 并由产品确认。本文把「里程碑、健康度、更新」当作一个闭环调研，不孤立看三个展示块。

## 0. 结论先行

Linear 的三块不是三个独立卡片，而是围绕 Issue 事实构成的一个反馈闭环：

```text
工单状态（backlog / started / completed / canceled）
        │
        ├──► 里程碑：把项目内工单按阶段分组，进度由工单派生；当前焦点里程碑带黄色标记
        │
        ├──► 进展更新：负责人定期发布「健康度 + 富文本判断 + 自动进度报告」，
        │         发布瞬间冻结进度/范围/里程碑/计划快照，后续不重算
        │
        ├──► 健康度：不手改，永远取最新一条更新的 On track / At risk / Off track；
        │         更新节奏决定是否过期（Update Missing / No Update expected）
        │
        └──► 提醒与通知：按 workspace 默认或项目自定义节奏提醒负责人，
                  过期/跟进提示进入 Inbox，更新和提醒可发到 Slack，驱动下一次更新
```

对照 Matter 现有实现，结论是：**数据骨架和单点派生已经有了一半，缺的是「机制」而不是「字段」**。当前已有里程碑排序/目标日/描述/工单归属/派生进度、更新快照/相邻 diff/健康度派生/更新节奏与 stale、项目列表健康筛选与里程碑菱形，但三块几乎互不联动，也缺少让它们真正被使用的反馈回路：

- 里程碑只是详情块里的一排卡片：不能从里程碑点进/筛选对应工单，不能按里程碑分组工单，不能在新建工单时建议里程碑；进度只按 `completed / scope`，而 Linear 官方明确进度在工单进入 started 时就开始计入；里程碑/更新写入的活动事件在项目活动流里也没有事件描述，显示为未知活动。
- 进展更新只是「健康度下拉 + 正文 + 一行计数差」：没有显示作者，没有把快照里已经计算出的里程碑变化展示出来，`planChanges` 直接显示了内部字段名；没有自动进度报告的完整内容、没有作者/编辑时间/链接复制/评论/反应，也没有完成「发更新」的提醒回路；更新卡还重复显示「读数冻结」提示。
- 健康度只是「最新更新健康值 + 一个待补徽标」：没有独立的过期状态机（从未更新、正常、略过期、Update Missing、No Update expected），没有下次到期日/最近更新时间/作者/跳转到最新更新，没有提醒和 Inbox，也没有解释「为什么是这个健康度」；`healthStale` 在从未发过更新的项目上返回 false，导致设了节奏但一条都没发的项目反而不标过期。
- 三个模块的读模型（进度、快照、diff、stale）已经为深入联动准备了基础，继续在 UI 上堆装饰没有意义；下一步应优先把「工单 → 里程碑 → 更新快照 → 健康度 → 到期提醒 → 下一次更新」这条链路接通，再考虑评论、反应、Slack、预计完成日等外围能力。

## 1. 调研范围、方法与证据边界

### 1.1 取证来源

| 来源 | 本轮取证 | 用途 |
|---|---|---|
| Linear 官方文档索引 | `https://linear.app/llms.txt` | 确认文档页清单与最新入口 |
| Projects | `https://linear.app/docs/projects`（2026-12-22 取得） | 项目对象、issue 归属、resources、milestone 所属、时间粒度、项目视图 |
| Project milestones | `https://linear.app/docs/project-milestones` | 里程碑创建/编辑/删除/排序/转项目/挂工单/筛选/分组/进度/焦点/跨项目限制 |
| Updates（Initiative and project updates） | `https://linear.app/docs/initiative-and-project-updates` | 更新结构、健康度、自动进度报告、Activity、评论/反应、提醒、项目级 schedule、staleness、Agent 代拟 |
| Project notifications | `https://linear.app/docs/project-notifications` | 项目铃铛订阅、个人/Slack 通知内容、更新提醒独立 schedule |
| Project graph | `https://linear.app/docs/project-graph` | 进度图、范围/开始/完成序列、每小时刷新、7 天粒度、周速度预测、估算关闭时一单一点 |
| Project status | `https://linear.app/docs/project-status` | 项目生命周期状态类别与健康度的区别 |
| Initiatives | `https://linear.app/docs/initiatives` | 健康度/活跃项目在 Initiative 的 rollup、颜色语义、无更新为灰色 |
| Timeline / Filters / Custom Views | `https://linear.app/docs/timeline`、`/filters`、`/custom-views` | 时间线里程碑与健康显示、里程碑筛选需先限定项目、按最新更新日期过滤、项目视图 |
| Project dependencies / priority / insights | `https://linear.app/docs/project-dependencies`、`/project-priority`、`/insights` | 依赖锚点与违规红线的上下文、优先级排序、里程碑维度分析 |
| Linear Method / Learn | `https://linear.app/learn/project-planning`、`/learn/insights-and-analytics`、`https://linear.app/method.md` | 官方推荐的项目规划节奏：先概览、再里程碑、定期写更新、项目进度图判读 |
| 既有 Schema 调研 | 仓内 [Linear 与 Plane 的 Project 调研](linear-plane-project-research-2026-12-19.md)（基于 2026-12-17 master 的 `linear/linear` SDK `schema.graphql`） | 补充 GraphQL 字段形态：`ProjectMilestone.status/progress`、`ProjectUpdate.health/diff/isStale/editedAt/comments/reactions`、提醒字段等 |

### 1.2 证据边界

- Linear 是闭源 SaaS。官方文档说明产品语义；上一轮调研读到的 GraphQL SDL 是公开 API 契约。两者都不暴露内部数据库、定时任务实现或健康度颜色阈值算法。
- 本文明确区分：**官方文档明示**、**公开 Schema 字段**、**基于公开面的事实归纳**、**Matter 现状**、**建议**。官方没有公开的细节（例如里程碑 started 的精确权重、过期图标变灰的具体天数）不臆造。
- 本轮 `websearch` 不可用，直接按 `llms.txt` 抓取官方 Markdown；GitHub raw Schema 下载过程中连接被重置，因此 Schema 细节引用上一轮已保存的仓内调研记录，不重复声称本轮重新下载。

## 2. Linear 全景：三块在项目对象中的位置

### 2.1 对象层级与边界

Linear 的产品模型（官方 Concepts 与 Projects 文档）：

- **Issue** 是工作原子，属于一个 Team，拥有状态、负责人、标签、项目、周期等；一个 Issue 至多属于一个 Project、至多属于一个 Milestone。
- **Project** 是共享结果的工作集合，可跨 Team；有独立生命周期状态、单一 lead、成员、priority、labels、start/target 日期（支持年/半年/季度/月/日粒度）、Overview 文档与资源、里程碑、最新更新与历史更新、进度与范围图。
- **Milestone** 是 Project 内部的检查点（checkpoint），不是有起止区间的独立阶段/Phase 实体；它用目标日和完成度标记项目生命周期中某个阶段目标的达成节点。官方文档说它代表项目生命周期中的不同 stage，指的是用多个里程碑把生命周期标成若干节点；结构上只有可选目标日、没有 start/end 区间，不能跨项目共享，且多个里程碑可并行。
- **ProjectUpdate** 是按时间追加的结构化报告，不是普通文档：一次发布同时带健康度、富文本正文、发布瞬间的进度快照与自动 diff；编辑不重算快照。
- **Initiative** 在 Project 之上手工汇总多个 Project（及子 Initiative），用最新 Initiative 更新和项目最新健康度做组合视图 rollup。

### 2.2 三权分立：状态、健康度、进度不是一回事

| 维度 | 谁维护 | 数据性质 | 变化来源 | Linear 用途 |
|---|---|---|---|---|
| Project 状态 | 人 | 生命周期阶段 | 人在属性里修改 | 做不做、做到哪阶段；自定义状态归在 API 类别 `backlog/planned/started/paused/completed/canceled` |
| 健康度 | 负责人判断，随更新发布 | 最新一条 ProjectUpdate 的 `health` | 新更新、编辑/删除更新 | `On track / At risk / Off track`；过期显示/提醒；Initiative rollup |
| 进度/范围 | 服务端从 Issue 事实计算 | 读模型，不手改 | Issue 增删、状态变化、取消/重复 | 项目进度、范围变化、里程碑进度、更新快照、进度图 |

对 Matter 的直接镜鉴：当前 `project` 表没有存 health/progress 缓存，`health` 来自最新 update，`progress` 来自 live issue 聚合，这个方向是对的；问题在「最新更新 → 健康度 → 提醒」这段没有闭环，以及派生公式、展示与交互太薄。

## 3. 里程碑（Project Milestones）

### 3.1 产品定义与约束（官方文档）

- 里程碑是项目生命周期中**阶段目标的检查点**：官方用“stages in a project's lifecycle”描述其意义，但底层数据不是阶段区间，而是带可选目标日、可挂工单的阶段达成节点（如 Internal alpha、Beta 1、Public launch）。用于把项目内工作项组织成可检查的交付节点；多个里程碑可以并行，焦点只是人工顺序里的第一个未完成项，不是串行阶段机。
- **项目私有**：不能跨项目共享；同一个工作项同一时刻只能属于一个里程碑，且必须与项目同属（换项目需要同事务清理/重挂）；不支持跨项目里程碑复用。
- **字段**：名称（项目内唯一）、可选描述、可选目标日（日精度日历）、人工顺序 `sortOrder`。
- **创建入口**：项目概览详细描述下方、项目详情侧栏 `⌘/Ctrl+I` 的 milestones 标题旁 `+`、命令菜单、项目时间线上右键目标日期直接创建。
- **编辑/删除/排序**：概览 hover 出现 `⋮` 可编辑/删除/复制链接/设置目标日；详情侧栏 `…` 菜单；概览/侧栏可拖 `⋮⋮` 排序；时间线上可拖动里程碑改期（支持多选/Shift 拖动整组）。
- **挂工单**：工单属于带里程碑的项目时，通过命令菜单「Add to milestone」、快捷键 `Shift+M`，或把工单拖到项目详情侧栏的里程碑上；新建项目内工单时会**自动推荐合适里程碑**，也可选其他里程碑。
- **筛选与分组**：项目内按 `F` 进入过滤器选 Milestone（Linear Filters 文档说明：按里程碑过滤必须先按项目过滤）；看板/列表 Display 可按里程碑分组；项目详情侧栏点击单个里程碑快速过滤；工单详情里里程碑旁的箭头可打开「该项目 + 该里程碑」的快速过滤视图。
- **跨层可见**：项目列表时间线/Initiative 时间线上显示当前里程碑及其完成百分比；Initiative 可按「下一里程碑/已完成里程碑」过滤；Insights 可把里程碑作为维度/分段。
- **升格**：里程碑变大后可一键 Convert to project，并基于里程碑内容与原项目属性给出建议；这是把里程碑从项目子实体迁移为独立 Project，涉及引用重写，属于进阶生命周期动作。

### 3.2 派生状态与进度机制

官方文档明说：

- 项目详情侧栏显示每个里程碑的完成百分比，来自关联工单。
- **“Progress starts counting the moment an issue moves to a started status, and increases further once it's completed.”** 即工单进入 started 状态就开始计入进度，完成时进一步提升；官方公开文档没有给出 started 的精确权重数值（内部公式未公开）。
- 里程碑菱形在时间线上表示状态；**当前正在推进的里程碑（最靠前的未完成里程碑）会显示黄色焦点图标**；完成/逾期有不同状态。
- 既有 Schema 调研记录的 `ProjectMilestone` 字段：`name, description, targetDate, sortOrder, status, progress, project, issues, archivedAt`，状态枚举 `done, next, overdue, unstarted`；`progress` 是派生读数，不存业务表。
- 逾期是未完成且目标日早于当前日期；已完成/无工单/全部取消等空分母行为由产品定义（Matter 现状对空分母区分 `null` 与 0%，避免把“没工单”伪装成 0%）。

Matter 现状的公式是：`scope = total - canceled - duplicate`，`progress = completed / scope`；`in_progress`、`in_review` 归为 `started` 但不计入分子。也就是说，Matter 当前**没有** Linear 文档所述的「进入 started 即开始计入进度」：一个工单从 todo 变成 in_progress，Matter 里程碑进度仍为 0；Linear 会开始推进。这是一个需要在本地先定的产品口径，不是简单 UI 问题。

### 3.3 官方推荐的用法（Learn）

Linear Learn「Project planning」建议：先明确项目目标与概览，再把主要 deadline 映射成里程碑，然后把工单挂到每个里程碑，用里程碑反推每张工单的 due date；项目概览是单一事实来源，里程碑是执行节奏的骨架。Linear 官方还展示了自己把项目拆成 `Internal alpha → Beta 1 → Beta 2 → Public launch → Post launch` 的里程碑序列，用于每周同步时快速看当前里程碑完成度与其中阻塞工单。

### 3.4 Matter 当前实现盘点

| 层 | 现状 | 证据（路径） |
|---|---|---|
| 存储 | `project_milestone`：id `MIL-n`、workspace_id、project_id、title、blocks_json/md、content_rev、rev、sort_key、target_date（只到日）、created_by、deleted_at、created_at、updated_at；活行项目内标题唯一 | `packages/storage/storage-sqlite/src/schema.ts`；`packages/pm/project/src/milestones.ts` |
| 域 | 创建/更新标题与目标日/独立更新正文 `contentRev`/删除（同事务清所有关联 issue 的 `milestone_id` 并记录 activity/outbox）/重排 `reorderMilestones`；每步写 activity/outbox，幂等 requestId | `packages/pm/project/src/milestones.ts` |
| 进度/状态 | 复用 issue 分类：`done` 完成、`in_progress/in_review` started、`backlog/todo` unstarted、`canceled/duplicate` excluded；`scope=completed+started+unstarted`；`progress=completed/scope`；`done` 仅 `scope>0 && completed===scope`；`overdue` 未完成且目标日 < today；按手动顺序第一个 `open` 标 `next`；其余 `open`；不落库 | `packages/pm/project/src/milestones.ts`；`packages/api/project-controller/src/service.ts` |
| 控制面/DTO | `ProjectMilestoneDto` 带 `state/progress/counts/contentRev/targetDate/sortKey`，`listMilestones/createMilestone/updateMilestone/updateMilestoneContent/deleteMilestone/reorderMilestones` | `packages/api/project-controller/src` |
| 工单关系 | `issue.milestoneId` 单值；`updateIssue` 校验同项目里程碑；换项目/清项目时清里程碑；删除里程碑批量清理；工单详情属性里可通过 ChoiceField 选当前项目里程碑（仅当有 projectId 且 listMilestones 存在）；工单列表 FilterPanel 支持 milestone 过滤选项 | `packages/pm/issue`；`packages/client/ui-matter/src/client/detail/IssuePropertiesBlock.tsx`；`packages/client/ui-matter/src/client/views/FilterPanel.tsx` |
| 详情 UI | 里程碑块：新增/编辑/删除/拖拽与上下键排序；卡片显示标题、状态、目标日、百分比 `% · completed/scope`、进度条、描述纯文本摘录；无点击/展开/过滤；无里程碑详情页；描述被 `replace(/^#{1,6}\s+/gm,"")` 剥成纯段落 | `ProjectDetailView.tsx` |
| 项目列表/时间线 | 项目列表行仅在显示属性开启时显示一个 `focusMilestone`（next→未完成→第一个）的标题+日期；时间线仅按 `target_date` 画菱形（无进度/无 hover 进度/无拖拽改期/无点击筛选） | `ProjectsSection.tsx` |
| 项目工单页签 | 按里程碑过滤存在于 FilterPanel，但 DisplayPanel 无「按里程碑分组」；工单行无里程碑列/标记；新建工单不提示/预选里程碑 | `ProjectIssueTabs.tsx`；`DisplayPanel.tsx` |
| 活动流 | 后端写入 `project-milestone/created|changed|content-updated|deleted`，但 `activity-events.ts` 的 `ACTIVITY_EVENT_DESCRIPTORS` 未注册这些事件，项目活动流会落到未知活动/通用图标；成员及更新事件同样未注册 | `packages/pm/project/src/milestones.ts`；`packages/client/ui-matter/src/client/detail/activity-events.ts` |
| 空态/边界 | 空里程碑、无关联工单 `暂无关联工单`、`null` 进度区分；归档只读；标题重复后端拒绝 | 既有测试与 UI |

### 3.5 Matter 里程碑的主要缺口（按影响排序）

| 优先级 | 缺口 | 对比 Linear |
|---|---|---|
| P0 | 里程碑与工单列表没有形成「点击即下钻」：卡片不可点/不可快速过滤；项目工单页签无法按里程碑分组；新建工单不推荐里程碑 | Linear 的里程碑是 work 的导航入口与分组维度，不是静态徽章 |
| P0 | 进度公式没有体现 started：in_progress/in_review 对进度贡献为 0；让用户觉得里程碑「不动」 | Linear 明说工单 started 就开始计入进度；需先定本地权重，并同步影响项目总进度、更新快照 schema |
| P0 | 活动流缺里程碑/更新事件描述；里程碑变更、正文更新在项目活动里不可读 | Linear 项目 Activity 是属性/里程碑/更新变化统一时间线 |
| P1 | 里程碑描述在卡片里剥成纯文本；无法展开看 rich body/块内容；没有复制链接/分享定位 | Linear 支持丰富描述并在概览/侧栏展示；里程碑可复制链接/时间线定位 |
| P1 | 目标日只支持原生日期输入、卡片直接显示 `YYYY-MM-DD`，项目日期已有的粒度/可读格式未复用；时间线只画当前目标日不显示进度/不改期 | Linear 把里程碑放进项目时间线、Initiative 时间线，可拖动改期并显示完成度 |
| P1 | 项目列表只展示一个 focus milestone，且 `focusMilestone` 取的是 next/非 done，过期项可能被 next 压过；时间线菱形无状态进度含义（只有颜色状态） | Linear 在 timeline 展示当前里程碑与完成度、可 hover/click，Initiative 可按下一/已完成过滤 |
| P2 | 不能把里程碑转成项目；不支持时间线右键创建/批量拖动改期；没有里程碑维度 Insights | Linear 有 convert to project、右键/批量、Insights 维度；可后置 |

## 4. 进展更新（Project Updates）

### 4.1 产品定义与结构（官方文档）

- **定位**：面向团队和领导的结构化进展报告，由「健康指标 + 富文本描述」组成，目标是把决策、阻塞、时间线与范围调整讲清楚；与普通项目文档不同，更新是按时序发布的报告，不是持续覆盖编辑的文档。
- **内容**：
  - 健康指标：`On track` / `At risk` / `Off track`；
  - 富文本正文（支持格式、文件上传）；
  - **自动进度报告（Progress reports）**：每次更新自动附带上一次更新以来的进度概览，包括项目延迟、目标日变化、新负责人、里程碑进度、整体进度等；在 web/desktop 新更新中这些细节**不能被隐藏**；整体进度变化必须超过 2% 才会出现在摘要里（Initiative 更新还包含 owner/target/status 变化）。
- **谁写**：项目 owner/lead 负责发第一条更新，之后任何 workspace 成员都可以写后续更新；编辑时只有创建者本人能编辑（别人需让创建者改，owner/lead 也不代改）；更新可从菜单删除（文档未细述更细的角色限制），可 emoji 反应。
- **查看**：项目 Overview 显示最新一条更新；过去的更新在 **Activity** tab 按时间顺序查看；列表视图点击健康状态也能看最新更新；任何成员可复制链接/⌘K 复制为 Markdown；Slack 可同步；Inbox 可接收通知。
- **评论与反应**：更新下可评论，参与者收 Inbox 通知；Slack 与 Linear 线程双向同步；可 emoji 反应。
- **Agent 辅助**：`Write with Agent` 会读取上次更新以来变化与关联 Slack 频道消息，生成可编辑草稿；人确认后才发布。

### 4.2 更新节奏、提醒与 staleness（让更新真的被写出来的机制）

官方文档明确列出三层机制：

1. **Workspace 级配置**：Admin 在 Workspace Settings 配置默认 Slack 频道（如 `#project-updates`）与可选提醒节奏（如每周三、每隔几周/天、指定日与时间）。提醒仅发给 **In Progress 类别且项目 lead 本人**；如果最近 24 小时已发过更新则不再提醒；初次提醒后若有遗漏，会在 1 个工作日后追加 nudge，再过 2 个工作日再追加一次；按 lead 本地时区；不保证精确到所选分钟，但会在所选小时或稍后送达。
2. **项目级 schedule**：通过项目页铃铛图标可为单个项目选择：
   - 跟随 workspace 默认通知节奏
   - 为此项目设置自定义节奏
   - 此项目永不提醒（Never）
3. **Staleness 展示**：
   - 当配置了更新节奏时，Active 项目中过期未更新的项目会被标记；健康图标反映错过更新；
   - **Update Missing** 需同时满足：最后一条项目更新是 `On Track`，且已超过预期周期「一个提醒周期 + 3 天」；
   - **No Update expected**：项目已完成，或该项目 schedule 设为 Never；
   - 略微过期时以虚线轮廓提示，继续长期不更新后健康图标会变灰表示不活跃；
   - 项目列表可按 **Dates > Latest update date** 过滤（例如最近更新早于/晚于 1 周前）。
4. **通知**：项目页铃铛可订阅个人或 Slack；个人通知覆盖工单加项目、概览/里程碑描述变更、工单完成/取消、新更新发布；Slack 频道通知覆盖工单新增/完成/取消/状态变化/评论或新更新；更新提醒用独立的项目级 schedule，不受个人通知设置影响。

### 4.3 更新与快照、diff、健康度的数据契约

既有 Schema 调研记录的 `ProjectUpdate` 关键字段：

- `health: ProjectUpdateHealthType!`（`onTrack / atRisk / offTrack`）
- `body`、`diff`、`diffMarkdown`、`isDiffHidden`、`shortSummary`
- `isStale`、`editedAt`、`commentCount`、`comments`、`reactions`、`reactionData`
- `archivedAt`；`user`（作者）、`project` 关系
- 项目侧记录 `health`、`healthUpdatedAt`、`lastUpdate` 等读模型，以及更新提醒相关字段（频率/提醒设置等，属于提醒机制而非进度缓存）。

推论（公开契约层）：Linear 的更新是**不可覆盖历史的报告实体**，diff/进度摘要是服务端在每次发布时根据相邻两次更新状态生成的；健康度是项目从最新一条未删更新投影出来的字段，不存在独立「手改健康度」属性。

### 4.4 Matter 当前实现盘点

| 层 | 现状 | 证据 |
|---|---|---|
| 存储 | `project_update`：id `PUP-n`、workspace_id、project_id、author_id、health、blocks_json/md、content_rev、rev、snapshot_json、edited_at、deleted_at、created_at、updated_at；索引项目+created_at desc | `schema.ts`；`packages/pm/project/src/updates.ts` |
| 快照 | 发布事务内冻结 `schema:1`：`capturedAt`、`counts{total,scope,completed,started,unstarted,excluded,canceled,duplicate}`、`progress`、`milestones[{id,title,targetDate,state,progress,counts}]`、`plan{status,priority,targetDate,targetResolution,leadId}`；之后编辑正文/健康度、工单变化、删除均不改历史快照 | `updates.ts::captureSnapshot` |
| 编辑/删除 | 创建幂等 requestId；更新支持改 health 和/或正文（双 rev `baseRev`/`baseContentRev`，正文块/ md 互转）；删除软删；旧快照不重算；所有写写 activity/outbox | `updates.ts` |
| diff | 读时由相邻存活更新快照计算 `summarizeUpdateDiff`：`counts` 差值、`progressDelta`、`milestones` 变更（added/removed/changed，progressDelta/completedDelta）、`planChanges`（status/priority/targetDate/targetResolution/leadId 键名）；无持久化 diff 列 | `updates.ts::summarizeUpdateDiff`；`service.ts::updateDtos` |
| 权限 | 创建要求 project 可写；更新/删除默认只允许作者或 deployment owner（`actor.kind === "owner"` 或 actorId === update.authorId）；归档项目只读 | `updates.ts::assertAuthor/assertWritable` |
| DTO/读面 | `ProjectUpdateDto{id,workspaceId,projectId,authorId,health,md,rev,contentRev,snapshot,diff?,editedAt?,createdAt,updatedAt}`；`listUpdates` 最新在前、`listProjects` 每项目附最新 health/healthUpdatedAt/healthStale；`ProjectUpdateEditorDto` 提供块树给编辑器 | `packages/api/project-controller/src/dto.ts`、`service.ts` |
| UI 更新块 | 标题 `进展更新 · N`，action「写进展」；表单：health `<select>`（on-track/at-risk/off-track，默认 on-track）+ 块编辑器正文 + 取消/发布/保存；仅编辑态有保存；更新卡只显示日期 + health 文本、`% · completed/scope`、正文纯 md 文本、`diffSummaryText` 一行、固定的「读数冻结」提示；>1 条时显示「健康趋势」为日期+health 文本列表 | `ProjectDetailView.tsx` |
| UI 其他 | 详情头部显示 healthStale 徽标；健康块仅徽标/stale；列表健康列、健康筛选/分组/排序；时间线显示健康属性（若显示开启）；更新未进入项目活动事件描述；无提醒/铃铛/评论/表情/复制链接/Slack/Agent 草稿 | `ProjectDetailView.tsx`、`ProjectsSection.tsx`、`ProjectViewPanels.tsx`、`project-views.ts` |

### 4.5 Matter 更新模块的主要缺口

| 优先级 | 缺口 | 对比 Linear |
|---|---|---|
| P0 | 自动进度报告太薄：`diffSummaryText` 没展示 `diff.milestones` 变化；`planChanges` 直接拼接内部键名（如 `targetDate`），不是可读摘要；没有「项目延迟/目标日变化/新负责人/里程碑进度/整体进度」的完整分段；没有 2% 阈值/展示口径 | Linear 新更新强制显示自动进度报告，涵盖上述变化并带可读说明；Matter 已有快照数据但没转成报告 |
| P0 | 更新卡不显示作者、不显示是否编辑过、无最新/历史区分；固定提示「读数冻结」每条重复，噪音大 | Linear 显示作者/时间/编辑状态、最新置顶概览、历史进 Activity、表情/评论/复制链接 |
| P0 | 没有更新提醒/节奏闭环：仅 `update_cadence` 项目字段和 `healthStale` 布尔；没有 workspace 默认节奏、项目级 follow/custom/never、定制星期/时间、提醒触发/追问、Inbox/Slack | Linear 提醒是更新发生的发动机；没有提醒，更新历史容易停在第一条 |
| P1 | 发布表单健康度默认 `on-track`，没有「未选择」防默认乐观；正文可空也可发布，缺少对「关键变化/下一步」的结构化提示（可以保持自由正文但需 draft/提示） | Linear 是结构化报告（健康 + 富文本 + 自动 diff）；默认乐观会制造虚假的健康信号 |
| P1 | 没有评论、emoji 反应、更新讨论线程；编辑/删除权限只由作者+owner，与 Linear 的「创建者可改，其他成员需请求」不完全一致但接近；无复制链接/Markdown；无草稿保存/误关闭保护 | Linear 把更新变成团队讨论节点，而不只是记录 |
| P1 | 更新与活动流脱节：后端写 `project-update/created|changed|deleted` activity，但客户端事件描述无对应条目，活动块落到未知；没有「最新更新摘要」在概览页或健康块中突出显示 | Linear 最新更新在项目 Overview 突出显示，历史更新在 Activity |
| P2 | 没有 Agent 代拟更新草稿（`Write with Agent`）；没有 Slack 集成与线程同步 | Linear 已有；Matter 可按自身 Agent/DSH 能力后置，但草稿必须人审 |

## 5. 健康度（Project Health）

### 5.1 产品机制（官方文档 + Schema）

- Linear 的 Project health 不是独立手改字段：它来自**最新一条 ProjectUpdate 的 health**，只有三档：
  - `On track`（绿）
  - `At risk`（黄）
  - `Off track`（红）
- 项目页展示最新更新；列表/侧栏的健康状态可点击查看对应最新更新；Initiative 页的 **Initiative Health** 取最新 Initiative 更新，**Active Projects** 把项目健康汇总成颜色：绿=On track、黄=At risk、红=Off track、灰=No current update；完成/其他非活跃项目不计入活跃项目健康统计（changelog 2026 年也有修复说明）。
- 健康状态会随时间变旧：当更新节奏存在时，超过预期周期就会显示提醒/过期；规则见 §4.2：Update Missing（最后是 On track 且一个提醒周期+3天过期）、No Update expected（已完成或 schedule=Never）、略过期虚线轮廓、长期没更新变灰。文档还给出筛选：Dates > Latest update date。
- 健康度也会进入项目视图的筛选/分组/排序，以及 Timeline 的可见属性（Timeline 文档列健康为可配置显示属性之一）。
- Project health 不能和 Project status 混淆：status 是生命周期阶段；health 是负责人基于当前信息做的判断（且只在更新时更新）。

### 5.2 健康度的完整状态机（把 Linear 机制抽象为本地的可计算状态）

按官方文档可落成以下本地派生状态，而不是只有 `stale: true/false`：

| 状态 | 定义 | 展示 | 谁触发 |
|---|---|---|---|
| `unreported` | 从未发布过更新（无论是否配置 cadence） | 灰色虚线/「未报告」；若配置了 cadence 且项目 active，应提示「待补首条更新」而不是静默 | 无更新 |
| `fresh` | 有最新更新，且未超过下一周期 | 显示三档健康色 + 最新更新时间/作者 | 发布更新 |
| `due`/`slightly_overdue` | 超过预期周期但未到 Update Missing 阈值 | 虚线轮廓/轻提示 | 时间推进/读取时计算 |
| `update_missing` | 最后一条更新为 on-track 且超过「提醒周期 + 3 天」 | 灰色/Update Missing，进入待补清单 | 读取时派生 + 通知调度 |
| `no_update_expected` | 项目已完成或 schedule=Never | 明确「无需更新」而非报错 | 状态/节奏变化 |
| `at-risk`/`off-track` 过期 | Linear 文档只定义最后为 On track 的 Update Missing；at-risk/off-track 仍可能有过期提示，但不应被误判为「一切正常」 | 保留健康色 + 年龄/过期提示 | 读取时/提醒 |

关键点：**没有更新不等于 on-track**；`healthStale` 不能只在有 `healthUpdatedAt` 时才算（当前 Matter 代码问题）；cadence=off/never 不算过期；completed/canceled 不催更。

### 5.3 Matter 当前实现盘点

| 层 | 现状 | 证据 |
|---|---|---|
| DTO | `ProjectDto.health/healthUpdatedAt/healthStale?`；`toProjectDto` 从 read model 注入；`ProjectDtoReadModel` 说明 health 最新健康、healthUpdatedAt 最新时间、healthStale 为 cadence 到期提示 | `packages/api/project-controller/src/dto.ts` |
| 派生 | `ProjectService.dto` 取最新 update：`health=latest.health`、`healthUpdatedAt=latest.createdAt`、`healthStale=healthStale(latest?.createdAt, record.updateCadence, now)`；`healthStale` 纯函数：`cadence` undefined/off → false；cadence weekly=7 / biweekly=14 / monthly=30 天；`healthUpdatedAt===undefined → false`；`now - updatedAt > days` | `packages/pm/project/src/updates.ts`；`service.ts` |
| 健康块 | `HealthBlock`：根据 project.health 显示 CircleCheck/CircleAlert/CircleX/CircleDashed + 文案（未报告）；显示 healthStale 徽标「进展更新待补」；无最新更新时间/作者/最新更新内容/行动按钮 | `ProjectDetailView.tsx` |
| 头部/列表 | 头部 meta 显示 stale 徽标；项目列表健康列显示 health 或未报告、stale chip；健康过滤字段 `health`（on-track/at-risk/off-track/unreported）、分组、排序 rank；无 latest update date 过滤/排序 | `ProjectsSection.tsx`、`ProjectViewPanels.tsx`、`project-views.ts` |
| 更新趋势 | 更新块 >1 条显示 `data-health-trend` 文本列表（日期 · health label），非图形/非可交互；无趋势数据点可见在健康块 | `ProjectDetailView.tsx` |
| 权限/刷新 | 健康随 update 写后 `refreshProject()` 刷新读面；`project_health` 不单独写事件/outbox；`activity-events` 无 update 事件描述 | 代码 |

### 5.4 Matter 健康度的主要缺口

| 优先级 | 缺口 | 对比 Linear |
|---|---|---|
| P0 | `healthStale` 不覆盖「从未发过更新但设置了 cadence」的项目 | Linear 会标无当前更新/提醒，项目列表应可见；否则节奏设了等于没设 |
| P0 | 只有布尔 stale，缺完整状态机（due / slightly overdue / update_missing / no_update_expected / fresh / unreported）；无 next due date | Linear 通过 icon 虚线/灰色与 Update Missing / No Update expected 区分；本地需要可解释状态 |
| P0 | 健康块信息量太低：只有健康词 + 待补；不能在健康块里看到最近更新时间/作者/摘要/「去写更新」，也不能点击查看最新更新 | Linear 最新更新在 Overview 显著展示，健康状态可点击查看最新更新 |
| P1 | 没有提醒/通知/Inbox 载体（与更新共用缺口）；项目级 schedule 仅有 cadence off/weekly/biweekly/monthly，没有 workspace 默认、follow/custom/never、day/time | Linear 提醒是健康度 staleness 的发动机 |
| P1 | 没有按 latest update date 过滤/排序，不能像 Linear 那样查「1 周前之后没更新」的项目 | Linear Dates > Latest update date |
| P1 | 趋势仅文本 item；没有可读图形/时间轴/颜色变化；最新快照 progress 变化与健康变化无对应 | Linear 在 Initiative/时间线看健康与更新，Matter 可做本地 trend |
| P2 | 无 Initiative 层 rollup（本地尚无 Initiative 域）；多项目健康汇总只能靠项目列表分组/过滤 | Linear Initiative Health/Active Projects 是组合视图能力 |

## 6. 三块联动缺口：现在的「样子」为什么没有作用

当前代码里三块基本各自为政，完整链路断点如下：

1. **工单 → 里程碑**：工单可被挂到里程碑（仅详情属性），也能过滤；但新建工单不推荐/不继承、列表不显示、不能按里程碑分组、不能从里程碑卡快速过滤；`milestoneId` 在 issue 行的 `rowOf` 中只透传 data 属性，没有可见列。导致里程碑无法驱动日常执行。
2. **里程碑 → 更新快照**：快照里已冻结每里程碑 `progress/counts/state/targetDate`，diff 也算了 milestone change，但 UI `diffSummaryText` 只拼 progress/counts/planChanges，**完全没渲染 milestones 变更**；用户看不到「Beta 发布从 40%→70%」这种真正有用的进展报告。
3. **更新 → 健康度**：新更新会更新 health 并刷新 project，但健康块、头部 stale、更新块趋势各自重复展示，没有统一「最新更新摘要 + 状态机 + 下一到期日 + 行动」；`healthStale` 还没覆盖首条缺失。
4. **里程碑/更新 → 活动流**：后端 `project-milestone/*`、`project-update/*` 事件已写 `activity`，但 `ACTIVITY_EVENT_DESCRIPTORS` 只有 `project/created/changed/...` 与 issue/link；打开项目活动块这些事件会落到 `activityUnknown`/generic。更新历史与活动历史割裂。
5. **更新 → 提醒 → 下一次更新**：`update_cadence` 只存在于 `project` 行与设置子菜单，没有调度/通知/收件箱/提醒。没有闭环，cadence 只是装饰字段。
6. **里程碑/健康/更新 → 项目列表/视图/时间线**：
   - 项目列表只显示一个 focus milestone 标题+日期，不显示里程碑进度；
   - 时间线里程碑只有目标日菱形，没显示完成度，不能点击/拖拽/改期；
   - 项目列表可按 health 过滤但无 latest update date，无「更新到期/缺更新」筛选；
   - 项目工单页签有 milestone 过滤选项但无里程碑分组/列。
7. **更新/健康 → 项目进度图（Project graph）**：Linear 的项目图按周记录 Scope/Started/Completed 历史、每小时刷新、按周速度预测完成日，且估算关闭时一单按 1 点、在制按 1/4 折算；Matter 目前没有历史序列/预测，只有当前快照；这属于 P2 可选，不应混进这次三块 P0。

## 7. 完整对标矩阵

| 能力 | Linear 机制 | Matter 现状 | 差距级别 |
|---|---|---|---|
| 里程碑归属 | Project 私有；Issue 至多一个且须同项目；跨项目不可共享 | 已实现同项目校验/单值 `milestoneId`/删除清理 | 已对齐基础 |
| 里程碑 CRUD/排序 | 概览/侧栏/命令/时间线右键；拖拽+复制链接+转项目 | CRUD、拖拽/上下键排序已有；时间线/复制/转项目无 | P1/P2 |
| 里程碑挂工单 | Shift+M、命令、拖拽、新建工单推荐、详情快速过滤 | 详情属性 ChoiceField、列表过滤有；新建推荐/拖拽/快速过滤无 | P0/P1 |
| 里程碑进度 | 进入 started 开始计入、completed 提升；done/next/overdue/unstarted；黄色焦点 | 公式只算 completed/scope；started 不计；next/open/overdue/done 已派生；卡片无下钻 | P0（先定权重口径） |
| 里程碑展示 | 概览/侧栏/时间线/Initiative 显示完成度、可过滤/分组/Insights 维度 | 详情卡片/时间线菱形/项目列表 focus；无分组/列/进度图/Insights | P0/P1 |
| 更新正文/健康 | 已发布报告 + 健康三档 + 自动进度报告（2% 阈值、不可隐藏） | 表单发布、快照冻结、diff 计数/计划；缺里程碑 diff 展示、可读字段、阈值、作者/编辑态 | P0/P1 |
| 更新历史 | 最新在 Overview、历史在 Activity、表情/评论/复制链接/Slack/Agent 草稿 | 更新块倒序列表 + 正文/冻结提示；无作者/评论/表情/复制/Slack/Agent | P0/P1/P2 |
| 更新权限 | owner/lead 发首条，之后成员可写；创建者可编辑；可删除 | 项目写权限可创建；仅作者或 owner 可编辑/删除；无 owner/lead 首条区别 | P1（按本地权限域确认） |
| 更新节奏/提醒 | workspace 默认 + 项目 follow/custom/never + 日/时间时区 + 24h 防重 + 1/2 工作日跟进 + Inbox/Slack | 仅项目 `updateCadence` 4 档 + 简化 stale；无调度/通知/日程 | P0/P1 |
| 健康来源 | 最新 update；无独立手改字段；Initiative rollup | 最新 live update 派生；无手改；列表筛选/分组已有；无状态机/rollup | 基础对齐，状态机 P0 |
| 健康 staleness | Update Missing（On track + 周期+3天）/No Update expected/虚线/灰；列表日期过滤 | 只有布尔 stale（7/14/30 天），无首条缺失/完成/never 细分/宽限/到期日/过滤 | P0/P1 |
| 活动流 | 属性/里程碑/更新统一 Activity | 后端记录，前端 update/milestone 事件未描述；未知落入 | P0 |
| 视图/时间线 | 项目视图健康/最新更新日期筛选；时间线显示健康/里程碑进度 | 项目列表 health 筛选、里程碑菱形；无最新更新日期筛选/里程碑进度/点击 | P1 |
| 通知 | 项目铃铛订阅个人/Slack；里程碑描述/工单/更新通知 | 无通知域接入 | P2（接通知域另立） |
| 进度历史/预测 | 项目图每小时更新、周粒度、周速度预测 ±40%、估算/1/4 权重 | 无历史序列与预测 | P2（可选后置） |

## 8. 深化建议（面向 Matter 的产品与机制路线图）

原则：保持既有的单一事实来源与边界，不把 health/progress 变成可手写列，不复制第二套公式；先让三个模块形成可操作闭环，再谈通知/Slack/预测。

### 8.1 P0：最小可用闭环（建议先做）

| 切片 | 目标 | 建议实现 |
|---|---|---|
| M1 里程碑下钻与每日执行 | 让里程碑成为工单视图入口，而不是展示块 | 里程碑卡片可点击 → 项目「工单」页签带入 milestone 筛选（DisplayPanel/ListToolbar 可见当前过滤 chip，可一键清除）；卡片展示四类计数（完成/进行中/未开始/排除）与已关联工单数；已逾期/当前焦点有明确色标；新建工单弹窗在项目有里程碑时预选或建议里程碑；工单行/看板卡显示里程碑标记（可选显示列） |
| M2 里程碑分组与进度口径 | 让里程碑数据进入视图与报表 | DisplayPanel 增加「按里程碑分组」+ 工单列表属性「里程碑」；里程碑进度公式做产品决策：若对齐 Linear 的 started 计入口径，建议统一为「completed=1，started=0.5，unstarted=0，canceled/duplicate 排除」，并同步修改项目总 progress、里程碑 DTO、更新快照 schema 升到 v2（旧快照保留 v1 只读），否则会与项目进度口径分裂；若不改公式，也需在 UI 明确「完成度」而非「进度」 |
| U1 更新报告真正可读 | 把已冻结的快照/diff 变成用户能读的进展摘要 | 重写 `diffSummaryText` 为结构化报告：整体进度（含阈值/百分比）、完成/进行中/范围计数变化、**每个里程碑的 progress/count/counts 变化（渲染 diff.milestones）**、计划字段可读变化（status/lead/targetDate/targetResolution 等字典映射，禁止 raw key）；首次更新显示发布时读数；更新卡增加作者、更新时间/编辑态、最新徽标；移除每张卡重复的冻结提示，改成摘要/查看详情；保留快照不变 |
| U2 发布体验与防虚假乐观 | 减少随便发布与默认 on-track 噪声 | 发布表单增加「发布前预览自动进度报告」；健康度初始值使用未选择或要求确认（不要默认 on-track）；空正文+无变化禁止发布或明确警告；保留块编辑器；显示发布后最新更新 |
| H1 健康状态机 | 把 healthStale 布尔升级为可解释状态 | 后端新增纯派生函数（如 `projectHealthState`）返回：`unreported / fresh / due / update_missing / no_update_expected`（并保留 health 三档）；规则：无更新且 cadence≠off 且 active → due/unreported；有更新且 cadence≠off 且 active，超过「周期 + 3 天」且最后为 on-track → update_missing；completed/canceled 或 cadence=off → no_update_expected；否则 fresh/due；返回 `nextUpdateDueAt` / `lastUpdateAt`。DTO 用结构化 healthState 或兼容保留 healthStale 字段（过渡期两者并存但单一计算） |
| H2 健康块真正可用 | 让用户看到一个健康度就知道「为什么、何时该写、去哪写」 | 健康块显示三档健康 + 状态机文案 + 最近更新作者/时间/摘要（最新 update 的短摘要/正文片段）+ 下一到期日 + `写更新`/`查看最新更新` 行动；点击更新滚动/打开对应更新；头部/列表/健康块共用同一点击/shape |
| A1 活动流补齐 | 让里程碑/更新变更进入项目活动 | 在 `activity-events.ts` 注册 `project-milestone/created|changed|content-updated|deleted`、`project-update/created|changed|deleted` 描述器、图标与字段变化胶囊；更新卡/里程碑卡与活动互相可定位 |
| S1 节奏设置基础 | 把 `updateCadence` 从装饰变成规则 | 项目设置保留 off/weekly/biweekly/monthly；先只做读取时派生状态与「下次到期日」；若后续接通知域，再扩展 workspace 默认/项目 follow/custom/never；列表增加按 `latestUpdateAt`/`healthState` 过滤/排序（Dates > Latest update date 等价） |

### 8.2 P1：形成协作闭环

- **里程碑**：卡片展开显示关联工单迷你列表（或点击筛选）；里程碑描述块内容可展开阅读；项目时间线显示里程碑完成度、支持拖拽改期（写回 `targetDate`），并支持从时间线/项目页进入对应里程碑过滤视图；项目列表 focus 规则修正（逾期优先提示，不与 next 混淆）；项目新建/新建工单建议里程碑。可选：里程碑复制链接、按里程碑分组的看板列、活动流跳转。
- **更新**：更新卡支持复制链接/复制 Markdown、编辑态（已有 `editedAt` 字段但 UI 未显示）、折叠/展开长正文、分页加载早期更新；发布草稿可保留（关闭不丢）；更新权限按本地 owner/admin/member 规则决定编辑/删除（至少明确作者可编辑、owner/admin 可删）；更新评论/emoji 反应若接入评论域后再开放。
- **健康度**：健康趋势可视化（最近 N 次更新的健康折线/色点 + 进度变化），最新更新在概览展示并可与健康块联动；状态机在项目列表显示差异化图标/文案；更新节奏不足时的提醒文案与待补清单。
- **提醒**：接入现有通知/自动化域后，支持 workspace 默认节奏 + 项目覆盖/never + 领队本地时区提醒 + 24 小时不重复 + 1/2 工作日跟进；在没有桌面通知前，至少列表/健康块显示到期/逾期，不伪造已发送提醒。
- **项目视图**：项目列表新增 latest update 过滤/排序；时间线显示里程碑进度与健康；项目工单页签按里程碑分组并显示关联计数。

### 8.3 P2：外围增强（明确后置）

- Project graph / 速度预测：需要 Issue 状态历史序列（当前仅有 clinic 当前状态和更新快照）；若做，建议按周采样 Scope/Started/Completed、估算关闭时一单 1 点、在制 1/4 权重（与 Linear 文档一致需再验证偏差）；不放在 P0。
- Initiatives / 跨项目 rollup：当前本地没有 Initiative 域，先不做；项目列表健康分组/筛选可先承担组合视角。
- Slack / Inbox / Agent 更新草稿 / 项目模板预设里程碑 / 里程碑转项目 / 项目依赖：按触发条件另立提案；Agent 代拟稿只能作为草稿，不改变健康度直到人工发布。
- 里程碑升格/时间线依赖/批量拖拽：涉及跨域引用与时间线交互，后置。

### 8.4 数据模型与契约建议（不破坏既有边界）

| 需要的能力 | 建议放置 | 避免 |
|---|---|---|
| 健康状态机/下一到期日 | 控制面/领域层纯派生函数 + DTO 读字段；不新增 `project.health/progress` 缓存列；可加 `project_update_last_at` 等只读投影（若查询性能需要） | 把手改 health 写进 project 表；客户端复制公式 |
| 更新自动报告 | 继续使用已有 `snapshot_json` 与读时 diff；补齐 milestones/plan 可读输出；若改进度权重，schema 版本升 2 并在旧快照保留 v1 读逻辑 | 反写/重算历史快照；把 diff 冻结成新列（删除更新时回退还失真） |
| 更新提醒 schedule | 先使用既有 `updateCadence` 基础；后续如需 workspace 默认/项目自定义，再在配置域/项目字段新增 schedule（允许字段或独立设置，按既有架构选最小）；提醒发送事件接已有 outbox/通知域 | 在 UI 用 setTimeout 假装提醒；把提醒状态和健康派生混在一起 |
| 里程碑 started 权重 | 统一项目进度/里程碑进度/快照的纯函数与版本；若变更需评估历史快照与测试 | 只改里程碑公式导致项目/里程碑/快照三套口径 |
| 校验与权限 | 里程碑/更新/健康读写沿既有 `project.write` 与 `entity.deleteOwn/Any`；活动事件写入同事务；DTO 缺失/冲突映射保持 | 新增绕过权限的旁路；把更新正文/里程碑描述塞入 project 行 |

### 8.5 验收建议（按切片）

- **M1**：在 PRJ 详情/项目工单页签点击里程碑卡 → 工单列表只显示该里程碑工单且计数/筛选 chip 同步；清除过滤恢复全部；新建工单时项目有里程碑会建议/预选；空里程碑/无工单显示 `未关联工单` 而非 0%。
- **M2**：DisplayPanel 按里程碑分组后列与计数正确；看板/列表切换不丢分组；进度权重变动后项目/里程碑/快照三处读数一致（旧快照保持 v1 读）；取消/重复工单退出分母。
- **U1/U2**：发布更新后卡片显示可读自动报告（进度 + 计划变化 + 里程碑变化，不出现 `targetDate` raw key）；2 条以上更新按相邻快照计算；首发无 diff；编辑正文/健康度不改变报告快照；无正文/未选健康度有明确校验；最新徽标/作者/时间正确。
- **H1/H2**：无更新+cadence weekly+active → 显示未报告/待补首条；有更新后 4 天 → 略过期；超过 7+3 天且最后 on-track → Update Missing；最后 at-risk/off-track 不被误判为 on-track 缺失；completed/cadence=off → No Update expected；health 块显示最新更新时间/作者/摘要/下一到期日并可跳转写更新；删除最新更新后状态回退正确。
- **A1**：项目活动流出现里程碑创建/修改/删除、更新发布/编辑/删除事件，图标、时间、作者、字段变化可读；刷新/分页不丢事件。
- **数据一致性**：`snapshot_json` 逐字段不可变；progress 唯一纯函数；无新增 health/progress 可手改列；归档只读；回放幂等；所有写同事务 activity/outbox。

## 9. 需要产品拍板的 6 个问题

1. Matter 里程碑/项目进度的「started」权重是否跟随 Linear 改为部分计入？若改，项目总进度、里程碑进度、更新快照的旧 schema 兼容策略是什么？
2. 健康度首条更新缺失的默认展示：没有更新但配置了 weekly cadence 的项目，在列表/健康块里显示「未报告」还是直接显示「待补更新」？
3. 更新提醒的最小范围：先做读取时状态与到期提示，还是本轮就接通知域做 Inbox/桌面提醒？（Slack 是否明确后置？）
4. 健康度是否要作为独立可编辑属性？建议保持「只来自最新更新」，不开放手改；但允许在发布更新表单中一键修改。
5. 更新正文是否需要结构化模板（进展/风险/下一步）还是保持富文本自由正文 + 自动进度报告？若要结构化，是否破坏与现有块编辑器的兼容？
6. 里程碑是否支持「转项目」与时间线拖拽改期？前者涉及引用重写，后者涉及交互与权限，建议明确先后。

## 10. 来源

- Linear 官方文档（2026-12-22 取得，`llms.txt` 索引）：
  - [Projects](https://linear.app/docs/projects.md)
  - [Project milestones](https://linear.app/docs/project-milestones.md)
  - [Initiative and project updates](https://linear.app/docs/initiative-and-project-updates.md)
  - [Project notifications](https://linear.app/docs/project-notifications.md)
  - [Project graph](https://linear.app/docs/project-graph.md)
  - [Project status](https://linear.app/docs/project-status.md)
  - [Project priority](https://linear.app/docs/project-priority.md)
  - [Project dependencies](https://linear.app/docs/project-dependencies.md)
  - [Initiatives](https://linear.app/docs/initiatives.md)
  - [Timeline](https://linear.app/docs/timeline.md)
  - [Filters](https://linear.app/docs/filters.md)
  - [Custom Views](https://linear.app/docs/custom-views.md)
  - [Concepts](https://linear.app/docs/conceptual-model.md)
  - [Project planning (Learn)](https://linear.app/learn/project-planning.md)
  - [Insights and analytics (Learn)](https://linear.app/learn/insights-and-analytics.md)
  - [Insights](https://linear.app/docs/insights.md)
  - [Linear Method](https://linear.app/method.md)
- 既有仓内调研：[Linear 与 Plane 的 Project 调研](linear-plane-project-research-2026-12-19.md)（Schema 细节来源：`linear/linear` master `aacef313` 的 `packages/sdk/src/schema.graphql`，2026-12-19 记录），[GitHub Projects 调研与 Matter 数据对齐](github-projects-research-alignment-2026-12-19.md)。
- Matter 当前代码基线（2026-12-22）：
  - `packages/pm/project/src/{index,updates,milestones}.ts`
  - `packages/api/project-controller/src/{dto,service}.ts`
  - `packages/storage/storage-sqlite/src/schema.ts`
  - `packages/storage/vocab/src/index.ts`
  - `packages/client/ui-matter/src/client/views/ProjectDetailView.tsx`
  - `packages/client/ui-matter/src/client/views/{ProjectIssueTabs,FilterPanel,DisplayPanel,ProjectViewPanels,ProjectsSection}.tsx`
  - `packages/client/ui-matter/src/client/detail/activity-events.ts`
  - `packages/client/ui-matter/src/client/project-views.ts`
  - 既有规划（含既有不做的边界）：[Matter 项目域开发计划（Project v3）](../.agents/notes/proposed/architecture/2026-12-21-matter-project-v3-delivery-plan.md)、[Matter 项目域开发规划（Project v2）](../.agents/notes/proposed/architecture/2026-12-19-matter-project-delivery-plan.md)
