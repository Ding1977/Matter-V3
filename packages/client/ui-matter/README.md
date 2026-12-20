# @matter/ui-matter

## Summary

Matter 的 dsh 标准客户端 bundle 插件：在中央面板提供工单、项目、文档三个入口与可选右栏详情，数据经 `MatterIssueSource` 读取；另在 `@matter/ui-matter/editor` 子路径导出通用正文块编辑器 `BlockBodyEditor`，供独立插件复用同一 BlockNote 内核、块映射与主题桥接。

## Use this package

包是标准 dsh bundle：`package.json` 的 `dsh.bundle.patch` 指向包内 `cordis.patch.yml`，后者插入 `matter-ui-matter` 行；`dsh.client` 声明浏览器入口与注入面并让 dsh 装载 `lib/client.js`；插件页标题、描述与图标来自 `locale/*.json` 与 `icon.svg`。profile 通过 Plugins 页或 `dsh plugin add` 选择 bundle，不再手写 `matter-ui-matter` insert 行；若旧 profile 仍保留该行，须先摘除再加入 bundle，避免同名 Loader 行重复。

```yaml
- insert:
    - id: matter-ui-matter
      name: "@matter/ui-matter"
```

`apply` 注册三个 `main` keyed slot（`matter-issues`、`matter-projects`、`matter-docs`）与三条匹配的 `sidebar.panellist` 入口，各自包一层 `ctx.effect`；`MatterCentralPage` 共用三栏框架，工单与项目选中后显示右侧详情栏，文档不显示第三栏。右侧栏保留 `matter-ui-matter` 页面类型与引导页 `Matter` 启动卡片，卡片点击调用 `layout.selectPanel("matter-issues")`；已保存的旧右栏标签显示轻量过渡页。文案走 `matter.panel` 字典。

```ts
import { apply, inject, ListTemplate, DetailTemplate } from "@matter/ui-matter/client"
```

## Understand the implementation

- `contract/` 声明 `MatterIssueSource`、项目/文档 DTO 与请求类型（`ProjectDto`、`ProjectProgressDto`、`ProjectMilestoneDto`、`ProjectMilestoneEditorDto`、`CreateProjectRequest`、`UpdateProjectRequest`、`SetProjectMembersRequest`、`UnarchiveProjectRequest`、`CreateMilestoneRequest`、`UpdateMilestoneRequest`、`UpdateMilestoneContentRequest`、`DeleteMilestoneRequest`、`ReorderMilestonesRequest`、`ProjectUpdateDto`、`ProjectUpdateEditorDto`、`CreateProjectUpdateRequest`、`UpdateProjectUpdateRequest`、`DeleteProjectUpdateRequest`、`DocumentDto`、`DocumentEditorDto`、`DocumentTreeNodeDto`、`CreateDocumentRequest`、`UpdateDocumentContentRequest`、`LinkDocumentRequest`）以及区块、视图类型。项目与文档写口是 `MatterIssueSource` 的可选方法；方法缺失时对应入口隐藏，依赖已有数据的方法统一通过 `DocumentDto` 等结构返回，归档为 `archiveProject({ projectId, baseRev })`；`unarchiveProject`、`setProjectMembers`、`updateDocument`、`updateDocumentContent` 、项目里程碑的 `listMilestones` / `getMilestoneForEditor` / `createMilestone` / `updateMilestone` / `updateMilestoneContent` / `deleteMilestone` / `reorderMilestones` 以及进展更新的 `listUpdates` / `getUpdateForEditor` / `createUpdate` / `updateUpdate` / `deleteUpdate` 同为可选口。
- `domain/` 是纯函数：按共享词表的状态顺序分组、优先级色调、把 Markdown 投影拆成简单块。
- `apply/` 是装配点：有网关用缓存源，无网关用内置样例源。`source.ts` 挂载生成的 `matterIssues`、`matterProjects`、`matterDocuments`、`matterReferences`、`matterEvents` Remote 贡献。它优先复用 `ctx.get("matterData")` 的共享缓存，缺失时用 `createMatterClient` 建私有缓存，再由 `createClientDataSource` 提供给页面的 `MatterIssueSource` 端口；缓存按依赖失效，`matterEvents/follow` 的帧经 `dispatch` 驱动实时刷新，reset 时 `dispatchReset` 把游标重置为 0，流断开后按当前游标重连，插件卸载用 `handle.dispose` 结束流。页面通过可选的 `subscribeChanges` 订阅失效并重读当前视图。五个命名空间彼此独立，缺失的命名空间只让该命名空间的调用抛出 `... Remote namespace is unavailable`，不影响工单读取。remote 路径恒提供 `getDocumentReferences` 与 `getIssueReferences`，样例源不提供，对应视图在样例源下回退到原有 Markdown 预览且不显示工单引用块。`contract.ts` 的 `MatterIssueSource` 将这两个读取声明为可选方法。
- `views/MatterCentralPage.tsx` / `views/CentralChrome.tsx`：三个中央面板共用页面外壳。工单与项目面板使用 `@matter/ui-right-rail` 的 `RightRailLayout`，仅在选中记录后打开右侧详情栏，头部出现收起/打开按钮；文档面板不渲染第三栏。右侧栏启动卡片与旧右栏标签过渡页也在这两个视图模块中。`views/MatterPage.tsx` 保留为旧单页组件供 P3.5c 相关导出与单测使用，不再挂载。
- `views/WorkspaceView.tsx`：页头（标题 20 / 副标题 13 / 示例数据提示）、`fixedSection` 模式隐藏分组标签并固定渲染一个分区、列表（共享 `ListTemplate`）/看板（共享 `BoardView`）、加载/空/错三态；默认模式仍显示五个分组标签（项目、工单、文档有内容；交付物、成员仍是空状态）。列表行是 Linear 风格（优先级图标 → 编号 → 状态图标 → 标题，行尾标签 / 负责人头像 / 截止日期 / 类型；列表 `IssueDto.assignees` 供头像显示），分组头可折叠，加载态是骨架行。视图与工具条状态由共享 `ListToolbar` 统一渲染；工单只注入 `FilterPanel` / `DisplayPanel` 与工单视图操作，搜索按编号 / 标题 / 标签过滤列表与看板；筛选面板提供全部 / 任一逻辑与状态、优先级、类型、标签、标题条件；显示面板提供列表 / 看板形态、分组、排序、已完成项、列表选项、空分组、显示属性与重置。当前视图的查询、筛选与显示设置随视图保存。页头、工具条、看板与列表列按页面容器内缩 `clamp(24px, 4cqw, 48px)`（≤480px 容器 20px）取边，内容列 `960px` 封顶居中；容器是中央页宿主 `.centralRoot`（`matter-page`）。
- `views/IssueDetailView.tsx`：读取工单详情并把解析后的详情块交给显示控制器。页头只显示标题：不画状态点，不显示编号。标题就地可编辑（`detail/IssueTitle.tsx`：阅读态是按钮、编辑态是原生 input，Enter 或失焦保存、Esc 取消，空标题与未改动不写；写 `updateIssue` 的 `title`，失败保留编辑态并显示错误）。嵌入中央右栏时 `embedded` 隐藏左右宽度拖拽条并随栏宽自适应；旧单页仍保留 `views/WidthHandle.tsx` 的 320–960 宽度拖拽与 `views/useDetailWidth.ts` 的 `matter.detail.width` 偏好。
- `detail/`：详情页容器化。详情块是可插拔功能单元（内置属性 / 正文 / 关联文档 / 引用与关联 / 代码评审 / 时间线），不是正文里的 `@matter/blocks` 内容块。内置 `references` 块（`detail/IssueReferencesBlock.tsx`）只在 source 提供 `getIssueReferences` 时可用，位于关联文档之后、代码评审与时间线之前；它只列关系，不重复正文也不画图，随工单切换、来源或重试重新读取，过期回答不覆盖较新的读取；不可读、读取失败与空关系各有可见状态。属性值统一胶囊化（0.5px 发丝边、999 圆角 + `corner-shape: round`、24px 高）：状态 / 优先级带 v2 图标，类型 / 项目 / 里程碑带中性点，截止日期为无点日期胶囊，负责人为头像 + 姓名胶囊；空值显示虚线点占位胶囊。状态与优先级使用与列表同一套 v2 图标（状态饼图 / 勾叉 / gear，优先级信号条统一灰色；列表与详情颜色令牌一致），负责人头像与列表共用 `PersonAvatar`（首字母 + 6 档色）。属性行包含状态、优先级、类型、负责人、开始、截止、GitHub、项目、里程碑、标签、领域；GitHub 行按 `externalLinks` 渲染 `#N` 外链。当 source 暴露 `updateIssue` / `setStatus` / `setAssignees` 时，属性胶囊可点击编辑：值选择器使用本地 `Popover` 与原生输入/菜单项（点外 / Esc 关闭），不是官方 primitives import；保存携带当前 `baseRev`，负责人保存后重取详情刷新 rev，失败时菜单保持打开并就地给出错误与重新加载。`session-blocks.tsx` 的代码评审块按关联会话展示变更摘要并调用 `openSessionResource` 打开官方评审资源（真实 host 下由 `ctx.sidebarRight.openResource(address)` 承接，不复制 diff）；时间线块展示关联会话的任务树投影。二者所需的会话摘要通过 `MatterIssueSource` 的可选 `getIssueSessions` / `getSessionReviews` / `getSessionTimeline` 读取；样例源带演示会话数据，Remote 源尚未实现这些方法，缺少时对应详情块自动隐藏。`DetailDisplayController` 维护详情视图：页面是容器，视图标签栏采用与块一致的下划线标签样式（只保留这一排标签页）；内置不可删除的「默认视图」加用户自定义视图，每个视图保存页面内显示的块集合与排列顺序。所有可见块（属性 / 正文 / 关联文档 / 代码评审 / 时间线及插件块）按该顺序在页面容器中堆叠呈现。视图标签页可双击行内重命名（首个默认视图也可改名），除首个外的标签页带删除按钮；`＋` 位于标签页之后，点击复制当前视图配置并进入行内命名。`显示` 固定在标签栏右侧，其面板用左侧拖拽手柄调整块顺序（也可在把手上按上下方向键）、右侧开关控制块显隐，隐藏块保留顺序；不再提供块级第二排标签页或布局模式。视图与显示配置存 `localStorage`（工单键 `matter.ui-matter.detail-views.v1`，项目键 `matter.ui-matter.project-detail-views.v1`）。`registerDetailBlock` 与 `matterDetailBlocks` Cordis 服务向功能插件开放注册面；项目内置块复用同一控制器展示但暂不经该插件注册面。工单与项目的属性块共用 `DetailFields`、胶囊件与本地 `Popover`/原生字段控件，`DetailFields` 的每行带 `data-prop` 业务锚点。`contract.ts` 定义 title / group / order / available / render。
- `views/ProjectsSection.tsx` / `views/ProjectDetailView.tsx` / `views/ProjectCreateDialog.tsx` / `views/ProjectViewPanels.tsx`：项目列表复用与工单相同的 `ListTemplate`、`ListToolbar` 和 `BoardView`，不维护项目自有工具栏或看板壳。`ListToolbar` 统一拥有视图标签（新建/双击重命名/删除/切换）、整行搜索、筛选与显示按钮及 portal 弹层；项目只注入 `ProjectFilterPanel` / `ProjectDisplayPanel` 两个业务面板，并追加刷新与带文字的新建项目按钮（source 不提供 `createProject` 时隐藏新建按钮）。项目 `ListTemplate` 行填键、标题、状态、优先级、负责人、目标日期、标签、健康徽标与派生进度（`progress === null` 显示「暂无有效工单可衡量」而不是 0%），加载/空/错走模板状态槽；行可选中并在右栏打开详情。项目看板直接复用 `BoardView`；时间轴按起止 civil date 在共同范围画比例条并另列未排期，是项目特有可视化而非第二套列表壳。`project-views.ts` 拥有纯过滤（状态/优先级/负责人/标签/健康/全文、归档可见性）、排序（健康风险默认最差优先；最近更新默认降序）、无重名的默认视图命名、分组（状态/优先级/负责人/标签/健康/无）、显示重置与时间轴定位（最小条宽向内收边）。个人保存视图存本机 `matter.projects.views.v1`，不写服务端。项目详情走共享 `IssueDetailTemplate` + `DetailDisplayController`：模板只保留共享 `IssueTitle` 的内联标题与 meta，不再传 `fields` 属性摘要；控制器首个块是唯一的「属性」块（`detail/ProjectPropertiesBlock.tsx`），复用 `DetailFields`、属性胶囊与和工单相同的本地 `Popover`/原生控件字段编辑器（`ChoiceField` / `TextFieldProps` / `TagCapsules`），逐项按项目 `rev` 保存状态、优先级、负责人、标签、成员、起止日期与粒度；负责人与成员写口协作保持 lead 始终在 roster。其后四个内置块为进度、里程碑、项目概览、进展更新，标题与归档/恢复等块内动作由控制器头部呈现；默认视图外可新建命名视图、经共享「显示」面板排序/隐藏块，配置单独存 `matter.ui-matter.project-detail-views.v1`，不污染工单详情视图。归档/恢复保留工作状态且全部属性胶囊退化为只读值，没有第二份项目属性表单；概览是 `overviewDocumentId` 指向的文档，经 `getDocumentForEditor` 读取、`updateDocumentContent({ md, baseContentRev })` 保存，项目改名与概览正文修订互不阻塞。里程碑块展示有序 `MIL-n` 列表、派生完成度/逾期/开放状态与进度条，支持同块创建/编辑（描述按 `baseContentRev` 保存）/删除/上移下移；进展块展示最新健康与历史卡（日期、健康、发布时冻结进度读数、正文、编辑/删除），同块表单发布三档健康 + Markdown，编辑按 `baseRev`/`baseContentRev` 保存且不改快照，删除最新后健康回退上一条或未知；归档后隐藏全部写入口，列表行展示派生健康。工单属性块的里程碑项在 source 提供 `listMilestones` 时改为同项目选择器，只写 `milestoneId`，可清为「无里程碑」；旧文本仅只读展示。`createProject` 可用时工具栏显示「新建项目」：弹窗收集标题、可选键（缺省由 Host 生成）与优先级，提交带幂等 `requestId` 的 `CreateProjectRequest`；成功后关闭并重读列表、打开新项目，失败保留弹窗并显示错误。
- `views/DocsSection.tsx` / `views/DocumentCreateDialog.tsx`：文档标签页读取 `documentTree`，按文件夹/文档递归渲染并默认展开非空文件夹，显示文档数与刷新。`createDocument` 可用时显示新建入口：弹窗可选择文档或文件夹、Matter 或仓库来源、标题、上级文件夹与 Markdown 正文；仓库文档还要求 `repoId`、`repoPath` 与 `md`，文件夹不提交正文。提交带幂等 `requestId` 的 `CreateDocumentRequest`，成功后关闭并重读树。选中文档后以只读 Markdown 投影展示标题、编号、路径与正文：source 提供 `getDocumentReferences` 时优先读取宿主按读者过滤的投影，整页 `unavailable` 只显示不可用状态，`source-unavailable` 显示正文读不出来的提示；投影为 `ok` 且带引用行时，在正文下方由 `ReferenceLists` 列出四组关系——本文引用了谁、谁引用了本文、关联工单（文档关联）、关联文档（文档关联），空组不显示，全空不画列表。正文损坏但关系仍在时列表照常显示。source 不提供该读取时回退到 `getDocumentForEditor` / `getDocument` 的纯 Markdown 预览。正文编辑、移动、重命名、归档不在当前 UI 范围内。
- `views/IssueLinks.tsx`：详情里的关联文档块。只读时显示文档编号与角色胶囊；source 暴露 `linkDocument` 与 `listDocuments` 时提供「关联文档」弹层（仅列出 `kind === "doc"` 的文档、从 `DOCUMENT_LINK_ROLES` 选择角色、默认 `reference` 并在已占用时选下一个未用角色），保存后重取工单详情刷新 rev；source 暴露 `unlinkDocument` 时非 `deliverable` 关联显示移除按钮，交付物关联不可在此移除。重复关联与接口失败在弹层或块内显示 `role=alert` 错误。source 提供 `getDocumentReferences` 时每行按需读取目标文档的只读投影并在原位展开，每次展开都重读来源，不把正文复制进工单；读取中、不可用、正文读不出来、空正文与失败重试各自显示对应状态。
- `views/IssueCreateDialog.tsx`：新建工单弹层，按 v2 样式提供标题、描述、类型 / 优先级 / 项目 / 领域 / 标签 / 截止与连续创建，走 DSH Modal 外框与 elevation；创建走 `MatterIssueSource.create`。
- `editor/`：工单正文编辑器与可复用的通用正文块编辑器，核心是 BlockNote 0.57（`@blocknote/core` / `@blocknote/react` / `@blocknote/mantine`）加 `@matter/blocks` 块契约。`./editor` 子路径（`package.json` 的 `exports`，指向源码入口 `src/client/editor/index.ts`，发布白名单包含 `src/client/editor`）导出通用受控组件 `BlockBodyEditor`（入参 `blocks`、`onChange`、`locale`，另有 `editable` 等可选属性）以及映射、样式和词典辅助；`BlockBodyEditor` 只依赖 `@blocknote/*`、`@matter/blocks`、React 和编辑器本地映射/样式/词典，不依赖 `@deepseek-ai/*` 私有模块或 ui-matter 的 issue 领域 contract，外部插件可直接打包源码使用。`editor-styles.ts` 在编辑器挂载时向 `document.head` 注入 BlockNote/React、Mantine 组件样式表与主题桥接（保留旧 `#matter-issue-body-editor` 兼容）；引用计数与已注入标签挂在 `globalThis` 的 `Symbol.for` 注册表上、跨打包副本共享，最后一个编辑器卸载时移除。vendor 样式表按原样注入（不含 Mantine 全局 reset），只有编辑器局部适配、主题桥接与元素适配规则用编辑器属性选择器限定范围。`BlockBodyEditor` 的 BlockNote 词典在创建时固定（空树与单个空段落视为同一空文档），切换 `locale` 由调用方重新挂载组件，不重建遗留实例。`IssueBodyEditor` 由该模块组装工单详情页的正文编辑：读取走 `getForEditor` 的 `blocksJson`，保存走 `updateContent({ blocksJson, baseContentRev })`，`md` 由 Host 从块树派生。描述区直接内联编辑器，无卡片边框；正文左侧留 12px 槽位放块拖拽手柄（自定义 SideMenu 仅保留拖拽按钮，+ 入口由 `/` 菜单承担，手柄垂直居中对齐悬浮块和标题）。官方 BlockNote 词典在创建编辑器时按当前 Matter locale 传入：`zh-locale.ts` 与 `en-locale.ts` 是从 `@blocknote/core` 0.57.0 生成的词典副本（包内标注来源与上游 MPL-2.0 license）。保留 BlockNote 的 `/` 斜杠菜单（跟随语言的词典、分组、键盘选择）和文本选择浮动工具条（粗体 / 斜体 / 下划线 / 删除线 / 行内代码 / 文本颜色 / 链接，窄栏下省略块类型与对齐选择）。自动保存：编辑停 800ms 或失焦立即写一次，期间可继续输入并排队下一次保存；头部显示 `保存中…` / `已保存`，失败时保留内容并提供重试 / 重新加载；无手动保存 / 取消按钮。当前可编辑 A 档 9 种散文块（段落、标题、无序 / 有序列表、待办、引用、分割线、代码、图片），行内支持粗体 / 斜体 / 下划线 / 删除线 / 行内代码 / 文本颜色 / 链接与 mention 往返；含表格、callout 等未支持块的正文会提示暂不支持编辑并回落到 Markdown 投影只读。
- `views/ListToolbar.tsx`、`views/BoardView.tsx`、`views/FilterPanel.tsx`、`views/DisplayPanel.tsx`、`views/ProjectViewPanels.tsx`、`views/Popover.tsx`：`ListToolbar` 是工单与项目共用的列表工具栏，按域接收视图 store 操作、计数格式、搜索/标签文案、筛选与显示面板插槽、额外动作及创建按钮；`BoardView` 是两者共用的列/卡片骨架；`FilterPanel` / `DisplayPanel` 是工单条件筛选与显示面板，`ProjectViewPanels` 是项目筛选与显示插槽并复用同一 `panels.module.css` 与开关；`Popover` 提供 portal 弹层。
- `views.ts`：视图配置、类型、默认值、localStorage 持久化与校验；`domain/` 另有 `groupIssuesBy`、`filterIssues`、`sortIssues`、`applyIssueView` 纯函数。
- P3.5c 的 `panel.tsx`、`cells.tsx`、`detail.tsx`、`toolbar.tsx` 与 `templates/detail/` 仍保留在包内并有单测，当前挂载的右栏页不加载它们；`templates/index.ts` 继续导出它们的 `DetailTemplate` / `DetailProperties` 等接口。
- `templates/`：列表模板与详情模板各拥有一套几何，变体只填插槽。断点按容器宽度（`container-type: inline-size`）：页面 480 / 360px、列表折行 440 / 380px、详情单栏 900px。列表行自有内缩 8px，模板按「页面内缩 − 8px」外缩，行文字落在页头那条线上。

中央面板是系统导航栏的三个独立入口：Matter 不把完整页面留在官方右栏，工单与项目详情只在自建右栏按需打开，文档与无选中记录时不占第三栏。全局面板激活时官方右栏隐藏且 `sidebarRight` 无在屏会话，因此评审打开经活动面板守卫，不在中央面板里复刻 diff 查看器。数据层只有一条端口 `MatterIssueSource`；页面不直接 fetch。

构建不是 `tsc` 的职责：`tsc -b` 只出声明与 `lib/client/*.js`，浏览器 bundle 由 `scripts/build-client.mjs` 生产，产物形状对齐官方 `@deepseek-ai/dsh-client-*` 包。

## Model Experience

#### What the model sees

面板标题、分组名、字段标签、状态与优先级文案来自 `matter.panel` 字典；列表与详情的值是 Host 返回的工单数据。BlockNote 编辑器 UI 文案来自随包生成的官方 zh / en 词典，按当前 `matter.panel` 语言选择（默认中文）。

#### Token effect

所有颜色、字号、圆角都来自 `--dsw-*` 与 `--dsh-*`，切换主题不需要改模板。

#### KV Cache effect

无。客户端插件不参与提示词。

## Known Limitations and Deferred Work

- 有网关时走 `matterIssues` / `matterProjects` / `matterDocuments` Remote，无网关时走内置样例源并显示「示例数据」提示；远程路径已在隔离的真实 DSH Web 宿主（实际 `dsh` 进程，当前 worktree 包）中验证 API、列表、详情、属性写入、正文保存、项目创建、文档树创建与只读预览、关联文档添加与移除，并在真实 Chrome 中渲染验收项目列表（标签/计数/刷新/新建项目工具条）、共享显示浮层、看板与右栏详情控制器。
- 交付物、成员仍是空状态。项目支持列表、新建、右栏属性/成员/标签/日期/归档恢复、概览 Markdown 编辑、里程碑增删改/排序/进度、进展更新发布/编辑/删除与派生健康徽标（列表与详情共用最新一条更新；无更新显示未知，删除最新回退上一条；历史快照只读展示冻结进度）；工单详情按同项目里程碑选择器用 `milestoneId` 归属。跨设备共享的项目视图、跨项目拖拽排期、提醒、评论表情、项目级 ACL 与 GitHub Projects 外链尚未落地，概览/里程碑/更新正文暂未接块编辑器。文档只支持树浏览、新建与只读预览（不编辑正文，不移动、重命名或归档；工具栏「新建文件夹」与「新建文档」都打开同一弹窗，需在弹窗内选择类型；不暴露 `projectId`、生命周期或 `blocksJson`）。
- 工单详情包含字段、正文、关联文档、代码评审与时间线（后两者仅样例源有数据）；评论、活动时间线、会话标签条依赖 P5/P6。
- 正文编辑器只覆盖 A 档 9 种散文块；table、callout、mermaid、toggle、view、issueRef、docRef 等其余块类型会以只读投影展示并提示暂不支持。行内高亮 / 背景色 / 自定义 size / math / ref 等非 A 档 mark 不在当前 schema 中；BlockNote 产生的嵌套列表保存时按顺序拍平成同一列表的条目（保留文本，不保留缩进）。自动保存冲突时不会覆盖服务端内容，需要重试或重新加载后再改。
- 详情块插件注册面目前只服务工单详情；项目内置块复用共享控制器但暂不经插件注册。文档详情、评论、活动、任务尚未贡献详情块。代码评审与时间线已在样例源上可展示，Remote 源仍缺 `session_link` / 会话投影读取；中央面板激活时 `ctx.sidebarRight.openResource` 会被守卫跳过，从中央面板直接打开评审仍需后续会话导航适配，现有打开依赖会话画面里的 `ctx.sidebarRight.openResource`。
- 工单页头没有手动刷新按钮；项目与文档区域提供刷新。新建工单勾选连续创建时保持在弹层内，新建项目与文档成功后关闭弹层并重读列表/树。
- 视图配置保存在本地 localStorage，不跨设备同步；工单搜索只匹配编号、标题与标签；工单/项目看板卡片不支持拖动改状态（项目 Timeline 也只看排期、不支持拖拽改期、依赖连线或自动顺延）；项目搜索按编号/键/标题/负责人/标签/成员/健康文本匹配。
- 工单负责人以 member id 原样展示在列表头像、属性胶囊与编辑输入框中，尚未接入成员目录解析显示名或提供成员选择器；属性编辑框提交把自由文本原样作为 `memberIds`，目前应只填写已知成员 ID。
- 中央面板三栏由 `@matter/ui-right-rail` 提供可选第三栏；工单与项目选中前、文档面板不显示第三栏。界面已按 390px 覆盖验证；尚未在真实触屏设备上验收。
- 已迁移为中央面板 bundle；真实 DSH Web（隔离 `web` profile + Chrome）已验证三个入口可从系统导航打开、项目列表/看板/详情控制器可见；Electron 桌面安装包里的最终默认 profile 交互与旧标签过渡页仍需实测，旧右栏完整页面已不再作为主界面。
- 引用与关联的界面行为只在组件交互测试（jsdom）中验证，尚未在真实浏览器或真实 host profile 中做渲染验收；引用读取、展开与跳转只展示宿主已返回的行，不在客户端补取被隐藏的实体。
- `./editor` 指向源码 TSX 入口（`src/client/editor/index.ts`），不是 `lib/` 构建产物；消费方打包器需要解析 TSX，且该入口只依赖公开包，不引入 `@deepseek-ai/*` 私有模块或 issue 领域 contract。`BlockBodyEditor` 只接受可编辑的 9 种正文块子集，非子集块由调用方用 `isEditableHostBlocks` 判定并自行降级展示。
