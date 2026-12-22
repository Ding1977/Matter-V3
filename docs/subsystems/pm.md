# PM 域

## 职责

PM 域负责项目、工单、双源文档树与交付物链接的业务真相；认证、身份权限、实时推送与 GitHub 同步归后续适配阶段。

## 类型定义

公开类型各有唯一出处：

| 类型 | 出处 |
|---|---|
| `MatterDb`、`MatterTransaction`、`ActorContext`、`StorageError`、`ProjectRecord`、`DocumentRecord`、`IssueRecord`、`DocumentLinkRecord` | `@matter/storage` |
| `Block`、`RichText`、`InlineNode`、`BlockOp`、`exportMarkdown`、`parseMarkdown`、`renderEmailHtml` | `@matter/blocks` |
| `CreateProjectInput`、`UpdateProjectInput`、`SetProjectMembersInput`、`UnarchiveProjectInput`、`CreateProjectMilestoneInput`、`CreateProjectUpdateInput` | `@matter/project` |
| `SavedViewConfig` 与视图输入 | `@matter/saved-view` |
| `CreateDocumentInput`、`ContentChannel`、`DocumentTreeNode` | `@matter/document` |
| `CreateIssueInput`、`IssueFieldsPatch`、`ContentChannel` | `@matter/issue` |
| `ProjectDto`、`ProjectMilestoneDto`、`ProjectUpdateDto`、`ProjectActivityPageDto`、`ProjectExternalLinkDto`、`SavedViewDto`、`IssueDto`、`IssueEditorDto`、`DocumentDto`、`DocumentEditorDto` | 三个控制器包 |

状态、类型、优先级、文档来源、节点种类、可见性、Note 生命周期与 10 种交付物角色来自 `@matter/vocab`。

## 语义

- **事务与 revision**：业务表、`activity`、单行 `outbox` 与搜索索引在一个同步事务写入；元数据 `rev`、正文 `contentRev`、块 `rev` 独立，改名与改正文互不阻塞。
- **双源正文与稳定路径**：`matter` 以块树为真相、`md` 为投影，`repo` 以 Git 为真相、`blocks_json` 恒空；文档 `path` 由稳定 id 组成，移动同事务重写子树，成环或超过 8 层拒绝。
- **文档标签**：`labels_json` 只存用户标签，写入走 `rev` 不推进 `contentRev`；来源、层级与生命周期是派生系统标签，不入库。
- **关单与幂等**：工单进入 `done` 必须有 `deliverable` 链接或「无交付物」理由；创建与块操作按 `requestId` 去重。
- **读面契约**：列表与详情只回 `md`，块树只在 `getForEditor` 返回；文档 `getActivity` / `listLinks` 读活动与关联工单摘要，读方法应用宿主可见性谓词。
- **团队作用域**：项目、工单与文档可选 `teamId`，写面校验团队可分配，读面按团队可见性过滤；详见[团队](teams.md)。
- **项目**：本体含 summary/icon/color/updateCadence、计划日期、名册与概览指针；归档与回收站正交，trash/restore/purge 拒绝仍有工单或非概览文档并清理 saved_view/external_link；进入 active 且无开始日补当天 `day` 并记 `autoStart`；里程碑派生 `done/overdue/next/open`；更新冻结快照、相邻存活快照派生 diff，`healthStale` 按配置节奏判定；外链仅 manual link；archived/trashed 写面拒绝，`project/trashed` 映射错误码。
- **视图与筛选**：`saved_view` 只存配置（project 作用域），读面强制注入 `projectId`，config 禁止携带它；视图带 `rev`、幂等创建、软删与排序；`matterIssues.list` 与 MCP 按 `projectId`/`milestoneId` 服务端过滤。

## 生成的 Cordis API

三个控制器用 `@Remote` 声明契约，typert 生成 `lib/typert.host.*` 与 `lib/typert.remote-client.*`，命名空间 `matterProjects`、`matterIssues`、`matterDocuments`。`@matter/storage-sqlite/host` 发布 `matterDb`，控制器 `/host` 注入并构造 Remote；`pnpm run smoke:matter-host` 在 Cordis `Context` 验证，隔离步骤见[验证 Matter Remote](../cookbook/matter-host-smoke.md)。`@matter/matter-server` 用同一批 Service 提供 HTTP/SSE/MCP，控制器 `/host` 配 `remote` 时转发，见[独立数据服务](standalone-server.md)。

## 客户端插件

`@matter/ui-matter` 是 dsh bundle 客户端插件：`cordis.patch.yml` 经 `dsh.bundle.patch` 插入 `matter-ui-matter`，`dsh.client` 声明入口与注入面，文案走 `matter.panel`。`apply` 注册三个中央面板（`matter-issues` / `matter-projects` / `matter-docs`），各包一层 `ctx.effect`；`MatterCentralPage` 在中央面板内切换列表与整页详情并支持 `?issue=` / `?project=` / `?doc=` 深链；项目详情含概览/工单页签与项目作用域保存视图，详情宽度由显示设置三档选择并持久化 `matter.detail.widthTier`。数据经 `MatterIssueSource`（网关走 Remote，否则样例源）；布局最小验收 390px。

列表几何归 `templates/list-template.tsx`，变体只填 `leading` / `title` / `trailing` / `action` 槽；三域列表经 `WorkspaceView` 共用页头与布局。三域共用 `ListTemplate`、`ListToolbar`、`IssueDetailTemplate`、`DetailDisplayController`、`useDetailWidth` 与 `DetailTopBar`，详情复用 `pageRoot` / `detailPane` / `detailBody` 布局；`FilterPanel` 与 `DocumentFilterPanel` 共用 `FilterBuilder`。项目详情含属性/进度/里程碑/概览/更新/活动（本地化分页）、文档外链与工程证据（缺口/文档角色/PR/会话/todo，缺能力单列未接入，DSH 工作区可跳 workspace-hub）；文档详情经 `document` scope 注册属性/正文/子文档/关联工单/引用/活动块，托管正文块编辑、仓库正文只读；样式为 CSS Module，`tsc -b` 只出 `lib/client/*.js`，bundle 由 `scripts/build-client.mjs` 生成。

## 已知限制

- 文档列表、详情与写方法按 `private` 与角色判定（host 组装谓词），文档 `private` 经 `resource_grant` 授权；项目、工单与文档的 `teamId` 由读面按团队可见性过滤；`visibility` 字段只在文档上，项目与工单无 `visibility` 字段。
- 列表未分页；更新提醒/通知、项目级 ACL 与跨设备共享视图待补；项目列表视图存本机，项目内工单视图仅 project 作用域，workspace 视图后置。
- `comment` 与仓库文档索引只在 schema 预留；项目资料含文档清单与 manual 外链，工程证据桥依赖真实 session/forge；仓库文档扫描与在线建议后置。
- 看板与里程碑不支持拖拽改期，里程碑升格、项目依赖与速度预测不做；有网关走 Remote，否则样例源。
