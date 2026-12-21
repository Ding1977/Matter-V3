# PM 域

## 职责

PM 域负责 Matter 的业务真相：项目、工单、双源文档树与交付物链接。传输认证、身份与权限、实时推送与 GitHub 同步各自归适配层、身份阶段与后续阶段。

## 类型定义

公开类型各有唯一出处，不在这里抄第二份：

| 类型 | 出处 |
|---|---|
| `MatterDb`、`MatterTransaction`、`ActorContext`、`StorageError`、`ProjectRecord`、`DocumentRecord`、`IssueRecord`、`DocumentLinkRecord` | `@matter/storage` |
| `Block`、`RichText`、`InlineNode`、`BlockOp`、`exportMarkdown`、`parseMarkdown`、`renderEmailHtml` | `@matter/blocks` |
| `CreateProjectInput`、`UpdateProjectInput`、`SetProjectMembersInput`、`UnarchiveProjectInput`、`CreateProjectMilestoneInput`、`CreateProjectUpdateInput` | `@matter/project` |
| `CreateDocumentInput`、`ContentChannel`、`DocumentTreeNode` | `@matter/document` |
| `CreateIssueInput`、`IssueFieldsPatch`、`ContentChannel` | `@matter/issue` |
| `ProjectDto`、`ProjectMilestoneDto`、`ProjectUpdateDto`、`IssueDto`、`IssueEditorDto`、`DocumentDto`、`DocumentEditorDto` | 三个控制器包 |

状态、类型、优先级、文档来源、节点种类、可见性、Note 生命周期与 10 种交付物角色都来自 `@matter/vocab`，不在这里重复取值。

## 语义

- **单库事务**：业务表、`activity`、单行 `outbox` 与搜索索引在一个纯同步事务内写入；不发起异步或网络调用。
- **双 revision**：元数据用 `rev`，正文用 `contentRev`，块用块级 `rev`；改名与改正文互不阻塞。
- **双源正文**：`source = matter` 以块树为真相、`md` 为投影；`source = repo` 以 Git 文件为真相、`blocks_json` 恒空。
- **稳定路径**：`path` 由稳定 id 组成，移动同事务重写子树；成环与超过 8 层拒绝；父节点可为文件夹或文档。
- **文档标签**：`labels_json` 只存用户标签，写入走 `rev` 不推进 `contentRev`；来源、层级与生命周期是派生系统标签，不入库。
- **关单门禁**：工单进入 `done` 必须有 `deliverable` 链接，或记录「无交付物」理由。
- **幂等**：创建与块操作按 `requestId` 去重，重放返回首次结果。
- **读面契约**：列表与详情只回 `md`，块树只在 `getForEditor` 返回；文档 `getActivity` 与 `listLinks` 读活动页与关联工单摘要，读方法都应用宿主可见性谓词。
- **项目**：新增 `project.write`；归档正交，里程碑/更新见 README。

## 生成的 Cordis API

三个控制器用 `@Remote` 声明契约，typert 生成器产出 `lib/typert.host.*` 与 `lib/typert.remote-client.*`，命名空间为 `matterProjects`、`matterIssues`、`matterDocuments`。`@matter/storage-sqlite/host` 打开数据库并发布 `matterDb`，控制器 `/host` 注入它并构造 Remote 服务；`pnpm run smoke:matter-host` 在真实 Cordis `Context` 上挂载并逐个调用，隔离 profile 步骤见[在隔离 profile 里验证 Matter Remote](../cookbook/matter-host-smoke.md)。线上 `args` 字段名即方法参数名，统一为 `request`。`@matter/matter-server` 用同一批 Service 提供 HTTP/SSE/MCP 服务；控制器 `/host` 配 `remote: { url, tokenEnv }` 时转发，见[独立数据服务](standalone-server.md)。

## 客户端插件

`@matter/ui-matter` 是标准 dsh bundle 客户端插件：包内 `cordis.patch.yml` 经 `dsh.bundle.patch` 插入 `matter-ui-matter` 行，`dsh.client` 声明入口与注入面，文案走 `matter.panel` 字典。`apply` 注册三个中央面板（`main` key 与 `sidebar.panellist` id 同为 `matter-issues` / `matter-projects` / `matter-docs`），各包一层 `ctx.effect`；`MatterCentralPage` 共用外壳，工单与文档在中央面板内切换列表与整页详情并支持 `?issue=` / `?doc=` 深链，项目打开右侧详情栏。数据经 `MatterIssueSource` 端口，有网关走 Remote，否则走样例源。布局按容器宽度自适应，最小验收 390px。

列表几何归 `templates/list-template.tsx`：页头、行高、分组头、三态与 `data-ui-template` 锚点，变体只填 `leading` / `title` / `trailing` / `action`。工单、项目与文档共用 `ListTemplate`、`ListToolbar`、`IssueDetailTemplate`、`DetailDisplayController` 与 `DetailTopBar`；`FilterPanel` 与 `DocumentFilterPanel` 共用参数化 `FilterBuilder`。文档默认只有内置「全部」视图，其他为本机自建视图；显示设置含「显示子文档」，行尾为标签胶囊；详情经注册表 `document` scope 注册属性、正文、子文档、关联工单、引用与活动块，托管正文走 `contentRev` 块编辑，仓库正文只读投影。样式为 CSS Module，构建时由仓根 `scripts/build-client-bundle.mjs` 作用域化，产物形状对齐官方客户端包；`tsc -b` 只出声明与 `lib/client/*.js`，浏览器 bundle 不进 `tsc`。

## 已知限制

- 列表可见性按文档 `private` 与资源 `teamId` 过滤（`DocumentService` 由 host 组装谓词）；私有文档经 `resource_grant` 的 `document.viewPrivate` 授权，未授权按不存在处理；工单与项目没有 `visibility` 字段。
- 列表未分页；更新提醒、ACL 与外链待补；个人视图存本机。
- `comment`、`external_link` 与仓库文档索引只在 schema 预留，业务分别在实时协作与外部集成阶段落地。
- 仓库文档的 Git 扫描、搬家识别与在线建议修改归后续插件。
- 有网关走 Remote 读面，否则样例源；看板不支持拖动。
