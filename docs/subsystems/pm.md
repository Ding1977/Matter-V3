# PM 域

## 职责

PM 域负责 Matter 的业务真相：项目、工单、双源文档树与交付物链接。传输认证、身份权限、实时推送与 GitHub 同步分别归适配层、身份阶段与后续阶段。

## 类型定义

公开类型各有唯一出处：

| 类型 | 出处 |
|---|---|
| `MatterDb`、`MatterTransaction`、`ActorContext`、`StorageError`、`ProjectRecord`、`DocumentRecord`、`IssueRecord`、`DocumentLinkRecord` | `@matter/storage` |
| `Block`、`RichText`、`InlineNode`、`BlockOp`、`exportMarkdown`、`parseMarkdown`、`renderEmailHtml` | `@matter/blocks` |
| 项目/里程碑/更新输入、`ProjectUpdateSnapshot`、`ProjectUpdateDiff` | `@matter/project` |
| `SavedViewConfig` 与视图输入 | `@matter/saved-view` |
| `CreateDocumentInput`、`ContentChannel`、`DocumentTreeNode` | `@matter/document` |
| `CreateIssueInput`、`IssueFieldsPatch`、`ContentChannel` | `@matter/issue` |
| `ProjectDto`、`ProjectMilestoneDto`、`ProjectUpdateDto`、`ProjectActivityPageDto`、`ProjectExternalLinkDto`、`SavedViewDto`、`IssueDto`、`IssueEditorDto`、`DocumentDto`、`DocumentEditorDto` | 三个控制器包 |

状态、类型、优先级、视图形态（`VIEW_TYPES`）、文档来源、节点种类、可见性、Note 生命周期与 10 种交付物角色来自 `@matter/vocab`。

## 语义

- **单库事务**：业务写在一个纯同步事务里完成业务表、`activity`、单行 `outbox` 与搜索索引；事务内无异步或网络调用。
- **双 revision 与双源正文**：元数据 `rev`、正文 `contentRev`、块级 `rev` 独立；`source = matter` 以块树为真相、`md` 为投影，`source = repo` 以 Git 文件为真相、`blocks_json` 恒空。
- **团队与可见性**：项目、工单、文档可选 `teamId`；读面按团队可见性过滤，见[团队](teams.md)。文档 `private` 经 `resource_grant` 授权。
- **文档树**：`path` 由稳定 id 组成，移动时同事务重写子树；成环与超过 8 层拒绝。
- **关单门禁与幂等**：工单进入 `done` 必须有 `deliverable` 链接或非空「无交付物」理由；创建与块操作按 `requestId` 去重。
- **读面契约**：列表与详情只回 `md`；块树只在 `getForEditor` 返回序列化文本。
- **项目**：本体含 summary/icon/color/updateCadence、计划日期、名册与概览文档指针；归档与回收站正交，trash/restore/purge 前拒绝仍有工单或非概览文档的项目；进入 active 且无开始日时同事务补当天 `day` 精度并记 `autoStart`。里程碑派生 `done/overdue/next/open`，进度回算自工单；更新发布冻结快照，差异摘要由相邻存活快照读时派生；`healthStale` 只在配置节奏且已有更新超过周期时为真。项目外链只存 manual link，不授予远端可见性。
- **视图与筛选**：`saved_view` 只存配置（project 作用域），`SavedViewConfig.type` 取 `VIEW_TYPES`，读面强制注入并禁止携带 `projectId`；视图带 `rev`、幂等、软删与排序。`matterIssues.list` 与 MCP 列表按 `projectId`/`milestoneId` 服务端过滤。

## 生成的 Cordis API

三个控制器用 `@Remote` 声明契约，由 typert 生成器产出 `lib/typert.host.*` 与 `lib/typert.remote-client.*`，命名空间为 `matterProjects`、`matterIssues`、`matterDocuments`。每个包有 `/host`：`@matter/storage-sqlite/host` 打开数据库并发布 `matterDb`，控制器 `/host` 注入并构造 Remote 服务。`pnpm run smoke:matter-host` 在真实 Cordis `Context` 上挂载并调用；隔离 profile 步骤见[验证 Matter Remote](../cookbook/matter-host-smoke.md)。`@matter/matter-server` 用同一批 Service 提供独立 HTTP/SSE/MCP 服务；控制器 `/host` 配 `remote: { url, tokenEnv }` 时不打开本地库并转发，见[独立数据服务](standalone-server.md)。

## 客户端插件

`@matter/ui-matter` 是标准 dsh bundle 客户端插件：`cordis.patch.yml` 经 `dsh.bundle.patch` 插入 `matter-ui-matter`，`dsh.client` 声明入口与注入面，插件页信息来自 `locale/*.json` 与 `icon.svg`。`apply` 注册三个中央面板与匹配的 `sidebar.panellist`，各包 `ctx.effect`。`MatterCentralPage` 共用外壳，工单与项目点击后在主面板内整页详情并可返回（共享 `DetailTopBar`；项目详情一级页签为概览 / 工单，工单页签复用项目作用域保存视图），文档不显示第三栏，默认面板为 `matter-issues`。列宽由显示设置的窄/标准/宽三档决定，持久化 `matter.detail.widthTier`，不再有手柄。右栏保留 `matter-ui-matter`：引导卡片跳到 `matter-issues`，旧标签显示过渡页。文案走 `matter.panel`；数据经 `MatterIssueSource`（网关走 Remote，否则样例源）；布局最小验收 390px。列表几何归 `templates/list-template.tsx`；工单与项目共用 `ListToolbar`/`ListTemplate`/`BoardView`，详情共用 `IssueDetailTemplate`/`DetailDisplayController`。样式是 CSS Module，由 `scripts/build-client-bundle.mjs` 作用域化，产物形状对齐官方客户端包。`tsc -b` 只出声明与 `lib/client/*.js`；浏览器 bundle 由 `node scripts/build-client.mjs` 生成。

## 已知限制

- 列表未分页；更新提醒/通知与项目级 ACL 待补。项目列表个人视图存本机；项目内工单视图存服务端且只启用 project 作用域，workspace 共享视图后置。
- 项目资料含文档清单与 manual 外链；证据块聚合 PR 外链与 todo 投影（未接入单列）并可跳 workspace-hub；仓库文档扫描、在线建议与评论通知后置。
- 看板与里程碑不支持拖拽改期，里程碑升格、项目依赖与速度预测不做。
