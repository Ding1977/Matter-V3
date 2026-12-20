# PM 域

## 职责

PM 域负责 Matter 的业务真相：项目、工单、双源文档树与交付物链接。它不负责传输认证、身份与权限、实时推送与 GitHub 同步：那些分别归适配层、身份阶段与后续阶段。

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

- **单库事务**：一次业务写在一个纯同步事务里完成业务表、`activity`、单行 `outbox` 与搜索索引；事务内不做异步或网络调用。
- **双 revision**：元数据用 `rev`，正文用 `contentRev`，块用块级 `rev`；改名不阻塞改正文。
- **双源正文**：`source = matter` 以块树为真相、`md` 为投影；`source = repo` 以 Git 文件为真相、`blocks_json` 恒空。
- **稳定路径**：文档 `path` 由稳定 id 组成，移动时同事务重写整棵子树；成环与超过 8 层直接拒绝。
- **关单门禁**：工单进入 `done` 必须存在 `deliverable` 链接，或已记录「无交付物」理由。
- **幂等**：创建与块操作按 `requestId` 去重，重放返回首次结果。
- **读面契约**：列表与详情只回 `md`；块树只在 `getForEditor` 以序列化文本返回。
- **项目**：新增 `project.write`；归档正交，里程碑/更新见 README。

## 生成的 Cordis API

三个控制器用 `@Remote` 声明契约，由 typert 生成器产出 `lib/typert.host.*` 与 `lib/typert.remote-client.*`，命名空间为 `matterProjects`、`matterIssues`、`matterDocuments`。每个包另有 `/host` 子路径：`@matter/storage-sqlite/host` 打开数据库并发布 `matterDb`，三个控制器 `/host` 注入它并构造 Remote 服务。`pnpm run smoke:matter-host` 在真实 Cordis `Context` 上挂载数据库与三个 Remote 服务并逐个调用；隔离 profile 的端到端步骤见[在隔离 profile 里验证 Matter Remote](../cookbook/matter-host-smoke.md)。线上 `args` 字段名即方法参数名，三个命名空间统一为 `request`。`@matter/matter-server` 用同一批 Service 提供独立 HTTP/SSE/MCP 服务；控制器 `/host` 配 `remote: { url, tokenEnv }` 时不开本地库并转发，见[独立数据服务](standalone-server.md)。

## 客户端插件

`@matter/ui-matter` 是标准 dsh bundle 客户端插件：包内 `cordis.patch.yml` 经 `dsh.bundle.patch` 插入 `matter-ui-matter` 行，`dsh.client` 声明入口与注入面，插件页显示来自 `locale/*.json` 与 `icon.svg`。`apply` 注册三个中央面板（`main` key 与 `sidebar.panellist` id 同为 `matter-issues` / `matter-projects` / `matter-docs`，对应工单、项目、文档），各包一层 `ctx.effect`；`MatterCentralPage` 共用中央面板外壳，工单点击跳转主面板整页详情，项目打开右侧详情栏，文档隐藏第三栏。右栏保留 `matter-ui-matter` 页面类型：引导页 Matter 卡片跳到 `matter-issues`，旧右栏标签显示过渡页。文案走 `matter.panel` 字典；数据经 `MatterIssueSource` 端口（有网关走 `matterIssues.list/get`，否则样例源）。布局按容器宽度自适应，最小验收 390px。

列表几何归 `templates/list-template.tsx`：页头、行高（normal 44 / compact 32）、分组头、三态位置与 `data-ui-template` 锚点；变体只填 `leading` / `title` / `trailing` / `action` 插槽。工单与项目列表共用 `ListToolbar`、`ListTemplate` 与 `BoardView`，详情共用 `IssueDetailTemplate` 与 `DetailDisplayController`；`cells.tsx` 与 `issue-icons.tsx` 仍为独立导出。样式是 CSS Module，构建时由仓根 `scripts/build-client-bundle.mjs` 作用域化（每个样式表一个六字符前缀，如 `OnJcLZ_root`），产物形状对齐官方客户端包：`window.__ModuleLoader__.load({ id, factory, meta: () => ({ stylesheets }) })`，dsh 的 renderer 读 `meta().stylesheets[path].text()` 注入 `<style>`。

`tsc -b` 只出声明与 `lib/client/*.js`；浏览器 bundle 是 `node scripts/build-client.mjs` 的产物，不进 `tsc` 的视线。

## 已知限制

- 列表可见性只覆盖文档的 `private`：`DocumentService` 接受一个由 host 组装的谓词（owner 全见，成员按 `document.viewPrivate` / `resource.view` 判定），`list` 与 `tree` 都过滤。工单与项目没有 `visibility` 字段，因此不做逐条过滤。
- 私有文档的授权来自「无授权」：`decide` 的 `granted` 恒为 `false`，逐资源授权表还没建。
- 列表未分页；更新提醒、ACL 与外链待补；个人视图仅存本机。
- `comment`、`external_link` 与仓库文档索引只在 schema 预留，业务分别在实时协作与外部集成阶段落地。
- 仓库文档的 Git 扫描、搬家识别与在线建议修改归后续插件。
- 有网关走 Remote 读面，否则样例源；看板不支持拖动。
