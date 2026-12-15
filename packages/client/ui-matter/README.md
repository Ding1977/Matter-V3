# @matter/ui-matter

## Summary

Matter 的 dsh 客户端插件：把整个 Matter 工作区注册成官方右栏页面 `matter`。工单可列表/看板浏览、新建并编辑正文与属性；项目可列出与新建；文档可浏览树、新建并只读预览；详情可增删关联文档；数据经 `MatterIssueSource` 读取。

## Use this package

包的 `dsh.client` 声明让 `dsh plugin add` 把它当做客户端插件层；`cordis.patch.yml` 把 `@matter/ui-matter` 插进 profile：

```yaml
- insert:
    - id: matter-ui-matter
      name: "@matter/ui-matter"
```

`apply` 注册一个右栏 page 类型（`id` `matter-ui-matter`、`kind` `matter`）与它的 pane 体，两条注册各包一层 `ctx.effect`；引导页用 `guide` 里的 `Matter` 条目进入。文案走 `matter.panel` 字典。

```ts
import { apply, inject, ListTemplate, DetailTemplate } from "@matter/ui-matter/client"
```

## Understand the implementation

- `contract/` 声明 `MatterIssueSource`、项目/文档 DTO 与请求类型（`ProjectDto`、`CreateProjectRequest`、`UpdateProjectRequest`、`DocumentDto`、`DocumentEditorDto`、`DocumentTreeNodeDto`、`CreateDocumentRequest`、`LinkDocumentRequest`）以及区块、视图类型。项目与文档写口是 `MatterIssueSource` 的可选方法；方法缺失时对应入口隐藏，依赖已有数据的方法统一通过 `DocumentDto` 等结构返回，归档为 `archiveProject({ projectId, baseRev })`。
- `domain/` 是纯函数：按共享词表的状态顺序分组、优先级色调、把 Markdown 投影拆成简单块。
- `apply/` 是装配点：有网关用远程源，无网关用内置样例源。`source.ts` 分别挂载生成的 `matterIssues`、`matterProjects`、`matterDocuments` Remote 贡献；三个命名空间彼此独立，缺失的命名空间只让该命名空间的调用抛出 `... Remote namespace is unavailable`，不影响工单读取。
- `views/MatterPage.tsx` 是页面本体：工作区（`WorkspaceView`）与详情（`IssueDetailView`）是同一页面的两个状态；打开详情时工作区保留挂载，返回列表不丢当前段、视图与滚动位置。
- `views/WorkspaceView.tsx`：页头（标题 20 / 副标题 13 / 示例数据提示）、五个分组标签（项目、工单、文档有内容；交付物、成员仍是空状态）、列表/看板、加载/空/错三态。列表行是 Linear 风格（优先级图标 → 编号 → 状态图标 → 标题，行尾标签 / 负责人头像 / 截止日期 / 类型；列表 `IssueDto.assignees` 供头像显示），分组头可折叠，加载态是骨架行。工具栏左侧是保存的自定义视图 tabs（新建 / 双击重命名 / 删除 / 切换），右侧是搜索、筛选、显示与新建四个按钮：搜索展开为整行搜索框，按编号 / 标题 / 标签过滤列表与看板；筛选面板提供全部 / 任一逻辑与状态、优先级、类型、标签、标题条件；显示面板提供列表 / 看板形态、分组、排序、已完成项、列表选项、空分组、显示属性与重置。当前视图的查询、筛选与显示设置随视图保存。
- `views/IssueDetailView.tsx`：读取工单详情并把解析后的详情块交给显示控制器。
- `detail/`：详情页容器化。详情块是可插拔功能单元（内置属性 / 正文 / 关联文档 / 代码评审 / 时间线），不是正文里的 `@matter/blocks` 内容块。属性值统一胶囊化（0.5px 发丝边、999 圆角 + `corner-shape: round`、24px 高）：状态 / 优先级带 v2 图标，类型 / 项目 / 里程碑带中性点，截止日期为无点日期胶囊，负责人为头像 + 姓名胶囊；空值显示虚线点占位胶囊。状态与优先级使用与列表同一套 v2 图标（状态饼图 / 勾叉 / gear，优先级信号条统一灰色；列表与详情颜色令牌一致），负责人头像与列表共用 `PersonAvatar`（首字母 + 6 档色）。当 source 暴露 `updateIssue` / `setStatus` / `setAssignees` 时，属性胶囊可点击编辑：状态 / 优先级 / 类型为选项菜单，日期为原生 date 输入，负责人 / 项目 / 里程碑 / 标签 / 领域为文本表单；保存携带当前 `baseRev`，负责人保存后重取详情刷新 rev，失败保留当前值并提供重新加载。当前属性行包含状态、优先级、类型、负责人、开始、截止、项目、里程碑、标签、领域。`session-blocks.tsx` 的代码评审块按关联会话展示变更摘要并调用 `openSessionResource` 打开官方评审资源（真实 host 下由 `ctx.sidebarRight.openResource(address)` 承接，不复制 diff）；时间线块展示关联会话的任务树投影。二者所需的会话摘要通过 `MatterIssueSource` 的可选 `getIssueSessions` / `getSessionReviews` / `getSessionTimeline` 读取；样例源带演示会话数据，Remote 源尚未实现这些方法，缺少时对应详情块自动隐藏。`DetailDisplayController` 维护详情视图：页面是容器，视图标签栏采用与块一致的下划线标签样式（只保留这一排标签页）；内置不可删除的「默认视图」加用户自定义视图，每个视图保存页面内显示的块集合与排列顺序。所有可见块（属性 / 正文 / 关联文档 / 代码评审 / 时间线及插件块）按该顺序在页面容器中堆叠呈现。视图标签页可双击行内重命名（首个默认视图也可改名），除首个外的标签页带删除按钮；`＋` 位于标签页之后，点击复制当前视图配置并进入行内命名。`显示` 固定在标签栏右侧，其面板用左侧拖拽手柄调整块顺序（也可在把手上按上下方向键）、右侧开关控制块显隐，隐藏块保留顺序；不再提供块级第二排标签页或布局模式。视图与显示配置存 `localStorage`（`matter.ui-matter.detail-views.v1`）。`registerDetailBlock` 与 `matterDetailBlocks` Cordis 服务向功能插件开放注册面；`contract.ts` 定义 title / group / order / available / render。
- `views/ProjectsSection.tsx` / `views/ProjectCreateDialog.tsx`：项目标签页读取 `listProjects`，显示键、标题、状态、优先级与创建日期，提供刷新与加载 / 空 / 错三态。`createProject` 可用时显示「新建项目」：弹窗收集标题、可选键（缺省由 Host 生成）与优先级，提交带幂等 `requestId` 的 `CreateProjectRequest`；成功后关闭并重读列表，失败保留弹窗并显示错误。
- `views/DocsSection.tsx` / `views/DocumentCreateDialog.tsx`：文档标签页读取 `documentTree`，按文件夹/文档递归渲染并默认展开非空文件夹，显示文档数与刷新。`createDocument` 可用时显示新建入口：弹窗可选择文档或文件夹、Matter 或仓库来源、标题、上级文件夹与 Markdown 正文；仓库文档还要求 `repoId`、`repoPath` 与 `md`，文件夹不提交正文。提交带幂等 `requestId` 的 `CreateDocumentRequest`，成功后关闭并重读树。选中文档后以只读 Markdown 投影展示标题、编号、路径与正文（优先 `getDocumentForEditor`，回退 `getDocument`）；正文编辑、移动、重命名、归档不在当前 UI 范围内。
- `views/IssueLinks.tsx`：详情里的关联文档块。只读时显示文档编号与角色胶囊；source 暴露 `linkDocument` 与 `listDocuments` 时提供「关联文档」弹层（仅列出 `kind === "doc"` 的文档、从 `DOCUMENT_LINK_ROLES` 选择角色、默认 `reference` 并在已占用时选下一个未用角色），保存后重取工单详情刷新 rev；source 暴露 `unlinkDocument` 时非 `deliverable` 关联显示移除按钮，交付物关联不可在此移除。重复关联与接口失败在弹层或块内显示 `role=alert` 错误。
- `views/IssueCreateDialog.tsx`：新建工单弹层，按 v2 样式提供标题、描述、类型 / 优先级 / 标签 / 截止与连续创建，走 DSH Modal 外框与 elevation；创建走 `MatterIssueSource.create`。
- `editor/`：工单正文编辑器，核心是 BlockNote 0.57（`@blocknote/core` / `@blocknote/react` / `@blocknote/mantine`）加 `@matter/blocks` 块契约。读取走 `getForEditor` 的 `blocksJson`，保存走 `updateContent({ blocksJson, baseContentRev })`，`md` 由 Host 从块树派生。描述区直接内联编辑器，无卡片边框；正文左侧留 12px 槽位放块拖拽手柄（自定义 SideMenu 仅保留拖拽按钮，+ 入口由 `/` 菜单承担，手柄垂直居中对齐悬浮块和标题）。BlockNote / Mantine 组件 CSS 随编辑器样式模块内联注入（不向宿主注入 Mantine 全局 reset）。官方 BlockNote 词典在创建编辑器时按当前 Matter locale 传入：`zh-locale.ts` 与 `en-locale.ts` 是从 `@blocknote/core` 0.57.0 生成的词典副本（包内标注来源与上游 MPL-2.0 license）。保留 BlockNote 的 `/` 斜杠菜单（跟随语言的词典、分组、键盘选择）和文本选择浮动工具条（粗体 / 斜体 / 下划线 / 删除线 / 行内代码 / 文本颜色 / 链接，窄栏下省略块类型与对齐选择）。自动保存：编辑停 800ms 或失焦立即写一次，期间可继续输入并排队下一次保存；头部显示 `保存中…` / `已保存`，失败时保留内容并提供重试 / 重新加载；无手动保存 / 取消按钮。当前可编辑 A 档 9 种散文块（段落、标题、无序 / 有序列表、待办、引用、分割线、代码、图片），行内支持粗体 / 斜体 / 下划线 / 删除线 / 行内代码 / 文本颜色 / 链接与 mention 往返；含表格、callout 等未支持块的正文会提示暂不支持编辑并回落到 Markdown 投影只读。
- `views/ListToolbar.tsx`、`views/FilterPanel.tsx`、`views/DisplayPanel.tsx`、`views/Popover.tsx`：工具栏、筛选 / 显示面板与 portal 弹层。
- `views.ts`：视图配置、类型、默认值、localStorage 持久化与校验；`domain/` 另有 `groupIssuesBy`、`filterIssues`、`sortIssues`、`applyIssueView` 纯函数。
- P3.5c 的 `panel.tsx`、`cells.tsx`、`detail.tsx`、`toolbar.tsx` 与 `templates/detail/` 仍保留在包内并有单测，当前挂载的右栏页不加载它们；`templates/index.ts` 继续导出它们的 `DetailTemplate` / `DetailProperties` 等接口。
- `templates/`：列表模板与详情模板各拥有一套几何，变体只填插槽。断点按容器宽度（`container-type: inline-size`）：页面 480 / 360px、列表折行 440 / 380px、详情单栏 900px。

单页设计的原因：全局面板激活时官方右栏隐藏且 `sidebarRight.openTab` 抛 `no session surface is mounted`，因此 Matter 不注册主面板；右栏只在主栏是会话（`activePanelId === null`）时可见。数据层只有一条端口 `MatterIssueSource`；页面不直接 fetch。

构建不是 `tsc` 的职责：`tsc -b` 只出声明与 `lib/client/*.js`，浏览器 bundle 由 `scripts/build-client.mjs` 生产，产物形状对齐官方 `@deepseek-ai/dsh-client-*` 包。

## Model Experience

#### What the model sees

面板标题、分组名、字段标签、状态与优先级文案来自 `matter.panel` 字典；列表与详情的值是 Host 返回的工单数据。BlockNote 编辑器 UI 文案来自随包生成的官方 zh / en 词典，按当前 `matter.panel` 语言选择（默认中文）。

#### Token effect

所有颜色、字号、圆角都来自 `--dsw-*` 与 `--dsh-*`，切换主题不需要改模板。

#### KV Cache effect

无。客户端插件不参与提示词。

## Known Limitations and Deferred Work

- 有网关时走 `matterIssues` / `matterProjects` / `matterDocuments` Remote，无网关时走内置样例源并显示「示例数据」提示；远程路径已在隔离的真实 DSH web 宿主（当前 worktree 包）中验证列表、详情、属性写入、正文保存，以及项目创建、文档树创建与只读预览、关联文档添加与移除。
- 交付物、成员仍是空状态。项目只支持列表与新建（状态固定 `planned`，UI 不编辑负责人、描述、日期或归档）；文档只支持树浏览、新建与只读预览（不编辑正文，不移动、重命名或归档；工具栏「新建文件夹」与「新建文档」都打开同一弹窗，需在弹窗内选择类型；不暴露 `projectId`、生命周期或 `blocksJson`）。
- 工单详情包含字段、正文、关联文档、代码评审与时间线（后两者仅样例源有数据）；评论、活动时间线、会话标签条依赖 P5/P6。
- 正文编辑器只覆盖 A 档 9 种散文块；table、callout、mermaid、toggle、view、issueRef、docRef 等其余块类型会以只读投影展示并提示暂不支持。行内高亮 / 背景色 / 自定义 size / math / ref 等非 A 档 mark 不在当前 schema 中；BlockNote 产生的嵌套列表保存时按顺序拍平成同一列表的条目（保留文本，不保留缩进）。自动保存冲突时不会覆盖服务端内容，需要重试或重新加载后再改。
- 详情块注册面目前只服务工单详情；文档详情、评论、活动、任务尚未贡献详情块。代码评审与时间线已在样例源上可展示，Remote 源仍缺 `session_link` / 会话投影读取；真实 host 的评审打开依赖 `ctx.sidebarRight.openResource`。
- 工单页头没有手动刷新按钮；项目与文档区域提供刷新。新建工单勾选连续创建时保持在弹层内，新建项目与文档成功后关闭弹层并重读列表/树。
- 视图配置保存在本地 localStorage，不跨设备同步；搜索只匹配编号、标题与标签；看板卡片不支持拖动改状态。
- 工单负责人以 member id 原样展示在列表头像、属性胶囊与编辑输入框中，尚未接入成员目录解析显示名或提供成员选择器；属性编辑框提交把自由文本原样作为 `memberIds`，目前应只填写已知成员 ID。
- 容器自适应覆盖 390px（头部竖排、标签条滚动、看板单列、行折行、详情单栏）；尚未在真实触屏设备上验收。
- 单页已在隔离的真实 DSH web 宿主中做过 smoke（工单列表与详情、视图标签与块显示、属性与正文写入、项目创建、文档新建与只读预览、关联文档添加与移除）；Electron 桌面窗口内的同一 bundle 未逐项手工 smoke。
