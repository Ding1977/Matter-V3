# PM 域

## 职责

PM 域负责 Matter 的业务真相：项目、工单、双源文档与交付物链接。认证、实时推送与 GitHub 同步归适配层与后续阶段。

## 类型定义

| 类型 | 出处 |
|---|---|
| `MatterDb`、`MatterTransaction`、`ActorContext`、`StorageError`、`ProjectRecord`、`DocumentRecord`、`IssueRecord`、`DocumentLinkRecord`、`EntityRelationRecord` | `@matter/storage` |
| `Block`、`RichText`、`InlineNode`、`BlockOp`、`exportMarkdown`、`parseMarkdown`、`renderEmailHtml` | `@matter/blocks` |
| 项目/里程碑/更新输入、`ProjectUpdateSnapshot`、`ProjectUpdateDiff` | `@matter/project` |
| `SavedViewConfig` 与视图输入 | `@matter/saved-view` |
| `CreateDocumentInput`、`ContentChannel`、`DocumentTreeNode`、`DocumentRelationView` | `@matter/document` |
| `CreateIssueInput`、`IssueFieldsPatch`、`ContentChannel`、`AppendBotTimelineInput`、`AnswerAskInput`、`AnswerAskResult`、`IssueBotState`、`IssueError` | `@matter/issue` |
| `ProjectDto`、`ProjectMilestoneDto`、`ProjectUpdateDto`、`ProjectActivityPageDto`、`ProjectExternalLinkDto`、`SavedViewDto`、`IssueDto`、`IssueEditorDto`、`DocumentDto`、`DocumentEditorDto`、`AppendBotTimelineRequest`、`AppendBotTimelineResultDto`、`BotTimelineStepPayload`、`BotTimelineReportPayload`、`BotTimelineStatePayload`、`BotTimelineAskPayload`、`BotTimelineAnswerPayload`、`BotTimelineWaitPayload`、`AnswerAskRequest`、`IssueBotStateDto` | 三个控制器包 |

状态、类型、优先级、视图形态（`VIEW_TYPES`）、文档来源、节点种类、四态文档状态、可见性与 New 10 种交付物角色来自 `@matter/vocab`。

## 语义

- **单库事务**：业务写在一个同步事务里完成业务表、`activity`、单行 `outbox` 与搜索索引。
- **双 revision 与双源正文**：`rev`、`contentRev`、块级 `rev` 独立；`matter` 以块树为真相、`md` 为投影，`repo` 以 Git 文件为真相、`blocks_json` 恒空；读入块树走兼容读（见 [`@matter/blocks`](../../packages/storage/blocks/README.md)），写路径严格。
- **团队与可见性**：项目、工单、文档可选 `teamId`，读面按团队可见性过滤（见[团队](teams.md)）；文档 `visibility` 仅 `workspace`/`private`（v32 归一旧 `inherit`），`private` 经 `resource_grant` 授权。
- **文档模型**：扁平无父子树，`path` 为 `/<DOC-id>`；`parent_id` 停读停写，旧值 v32 迁为 `entity_relation`（`legacy_parent`，folder 跳过）；`move` 非空 `parentId` 返回 `document/tree-removed`；`documentTree` 扁平兼容；删除只删当前文档。
- **文档状态与标签**：`status` 四态 `proposed/implemented/rejected/archived`（新文档默认 `proposed`，仓库文档按目录派生且只读）；`labels_json` 只存用户标签，来源与层级读时派生只读系统标签，生命周期不再作为标签。
- **文档关联**：文档↔文档走 `entity_relation`（无向、默认 `related`、类型数据驱动、可选描述、软删去重、过滤不可见目标）；工单走 `document_link`，正文引用走 `entity_edge`；关联/权限变更写文档活动。
- **关单门禁与幂等**：工单进入 `done` 必须有 `deliverable` 链接或非空理由；创建与块操作按 `requestId` 去重。
- **Bot Timeline 写入口**：`matterIssues/appendBotTimeline`（`issue.write`）校验工单存在、`payload` ≤16 KiB 且无禁键后写 `activity`+`outbox`；`bots/step`/`bots/report`/`bots/state`/`bots/ask`/`bots/answer`/`bots/wait` 与 sourceKind 一一配对、`uid`=`bots:<kind>:{sourceId}` 与 `requestId` 双幂等（字段见 [`@matter/issue`](../../packages/pm/issue/README.md)）；错误码 `issue/not-found`/`issue/invalid`/`issue/forbidden`；读面复用 `getActivity`，`rebuildTimeline` 保留。
- **二级状态与提问**：`matterIssues/answerAsk`（`issue.write`，仅 owner）写 `bots/answer`+`bots/state(working)`，同 `askId` 只认第一个；`matterIssues/listBotStates`（`resource.view`）只读 `activity` 聚合每工单最新 `bots/state` 与未答 `bots/ask`；`getActivity` 把 `bots/ask` 归 `kind:'ask'`（payload 折 ask 卡形状，已答 `state:'answered'`）、`bots/wait` 归 `wait`，其余 `event`。
- **读面契约**：列表/详情只回 `md`；块树只在 `getForEditor` 返回文本；`comment/created` 映射为 `kind: "comment"` 且 payload 带 `{commentId, md}`，工单/项目/文档活动均解析 `actorName`；文档 `getActivity`（含 `actorName`、字段差异）/`listLinks`/`listRelations` 读活动与关联摘要。
- **评论**：`matterComments`（`@matter/comment-controller`）提供 `list` / `create`，只接受 `issue` / `project` / `document` 且按团队范围与文档私有可见性过滤；`create` 把 Markdown 解析为块后经 `@matter/comment` 同事务写评论、活动与 outbox（outbox payload 只带 `{commentId}`）。详情活动块在 source 提供 `createComment` 时于底部显示评论框（Enter 发送、Shift+Enter 换行、输入法合成期间不发送、失败保留文本并以同一 requestId 重试）。
- **项目**：本体含 summary/icon/color/updateCadence、计划日期、名册与概览文档指针；归档与回收站正交，trash/restore/purge 拒绝仍有工单或非概览文档的项目；进入 active 且无开始日时补当天 `day` 精度并记 `autoStart`；里程碑派生 `done/overdue/next/open`，更新发布冻结快照；外链只存 manual link。
- **视图与筛选**：`saved_view` 只存 project 作用域配置，`SavedViewConfig.type` 取 `VIEW_TYPES`，读面强制注入并禁止携带 `projectId`；列表按 `projectId`/`milestoneId` 服务端过滤。

## 生成的 Cordis API

三个控制器用 `@Remote` 声明契约，typert 生成 `lib/typert.host.*` 与 `lib/typert.remote-client.*`（`matterProjects`、`matterIssues`、`matterDocuments`）；`/host` 注入 `matterDb` 或按 `remote` 配置转发。`@matter/matter-server` 用同一批 Service 提供 HTTP/SSE/MCP，见[独立数据服务](standalone-server.md)。

## 客户端插件

`@matter/ui-matter` 是标准 dsh bundle，注册五个中央面板，文档支持 `?doc=`/`?doc=new` 整页流，数据经 `MatterIssueSource`，文案走 `matter.panel`。文档详情注册属性/正文/引用/活动四块（关联引用编辑在「更多」菜单）；属性区为标签、作者、类别（层级）、状态、创建时间、更新时间、关联引用七行，关联引用、权限设置与仓库信息都在「更多」菜单；列表按统一标签与四态状态筛选分组（详见包 README）。

## 已知限制

- 列表未分页；项目/工单视图共享与项目级 ACL 待补。
- 仓库文档扫描、在线建议与评论通知后置。
- 文档关联的项目仅只读展示；「打开路径」复制仓库路径；自定义关系类型可写库。
- 看板不支持拖拽改期，里程碑升格、项目依赖与速度预测不做。
- 工单 Timeline 读面仍经 `getActivity`；`matterIssues/listTimeline` 与 `linkSession` 未做。
