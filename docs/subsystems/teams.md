# 团队

## 职责

团队域负责工作区（组织）内的团队、成员名册（资源级角色）与可见性，以及资源通过 `teamId` 归属团队后的可见性判定。工作区角色仍是权限上限；团队角色（lead / member）只收窄团队内权限与 private 团队的可见范围。团队不拥有工单工作流、自定义状态或独立 ACL。成员管理见[身份与权限](identity.md)，全部包与远程后端见[独立数据服务](standalone-server.md)。

## 类型定义

| 类型 | 出处 | 含义 |
|---|---|---|
| `TEAM_ROLES` | `@matter/vocab` | `lead` / `member` |
| `TEAM_VISIBILITIES` | `@matter/vocab` | `workspace` / `private` |
| `AUTHORIZATION_ACTIONS` 团队动作 | `@matter/vocab` | `team.create` / `team.manageOwn` / `team.manageAny` / `team.archive` |
| `TeamRecord`、`TeamInsert`、`TeamPatch`、`TeamStore`、`TeamMemberRecord`、`TeamMemberInsert`、`TeamMemberStore` | `@matter/storage` | 团队与名册存储端口；`project.teamId` / `issue.teamId` / `document.teamId` 为可选归属 |
| `TeamDto`、`TeamMemberDto`、`TeamListOptions`、`CreateTeamRequest`、`UpdateTeamRequest`、`SetTeamMembersRequest` | `@matter/team-controller/types` | `matterTeams` 线形状 |
| `TeamControllerService`、`TeamRemoteService`、`teamFailureOf` | `@matter/team-controller` | 编排、`matterTeams` Remote 与错误映射（`team/forbidden` / `team/not-found` / `team/conflict` / `team/invalid-request`） |
| `createTeam` / `getTeam` / `listTeams` / `listVisibleTeams` / `getVisibleTeam` / `updateTeam` / `setTeamMembers` / `archiveTeam` / `unarchiveTeam`、`teamVisible` / `teamScopeVisible` / `teamRoleOf` / `entityTeamVisible` / `teamAssignable` / `assertTeamAssignable` | `@matter/team` | 团队域操作与作用域谓词 |

统一 v27 迁移（含启动时 schema reconciliation）新增 `team`、`team_member`、`resource_grant` 与 `project` / `issue` / `document` 的 `team_id` 列及索引；`team_member.role` 约束为 `lead` / `member`。文档私有可见性用 `resource_grant` 判定；通道 / 团队资源参与判定由 Agent Channel 与授权内核提供。v28 `agent_channel_worker`、v29 `agent_registration_code`、v30 `session_link` 属 Agent Channel 入职与运行态。

## 语义

**创建与名册。** 创建者自动成为团队 lead；名册至少一个 lead、最多 200 人、成员必须是当前工作区成员；slug 在活团队内唯一，省略时由名称派生并在冲突时附加团队 id；`createTeam` 按 `requestId` 幂等；归档团队拒绝更新与改成员，恢复后重新可写。每次写操作同事务写 `team` 实体的 `activity` 与 outbox（`team/created` / `team/changed` / `team/archived` / `team/unarchived`）。

**可见性。** 工作区 owner / admin 可见全部团队；其他角色可见 `workspace` 可见团队 + 自己所在的 `private` 团队；不可见团队在 `get` 返回 `team/not-found`。项目、工单、文档的 `teamId` 指向不可见/归档/他组织团队时由 `assertTeamAssignable` 拒绝；读面按 `teamScopeVisible` 过滤（项目/工单列表与详情、文档列表/树/详情、引用视图），事件流按 `entityTeamVisible` 过滤 team 实体与带 teamId 的资源的 outbox 事件；DSH Remote 流、SSE 与 MCP 读面使用同一谓词。未设置 `teamId` 的资源保持原有可见性；私有文档另需 `document.viewPrivate` 授权（见[身份与权限](identity.md)）。

**写权限。** `matterTeams/create` 与 `matterTeams/archive` / `unarchive` 需要 `team.create` / `team.archive`（owner / admin）；`update` 与 `setMembers` 先通过 `verify team visibility` 再调用 `decideRequest({ role, scopes, action: "team.manageOwn", resource: { kind: "team", role } })`：团队 lead 允许，owner / admin 绕过名册直接允许，其他成员拒绝；资源级 `private` 团队对非成员表现为 `team/not-found`。

**与外层 URL 的关系。** `matterTeams/*` 端点与其他控制器一样经 `@matter/authorize` 端点映射与 `matter-server` 的 `decideRequest` scope 收窄；DSH 控制器包可经 `/host` 本地或远程挂载。

## 已知限制

- 没有多团队层级、团队模板、团队级自定义工作流或项目级 ACL。
- 团队资源作用域已覆盖项目 / 工单 / 文档 / 引用 / DSH Remote 流 / SSE / MCP 读面与事件；独立服务之外的本机 DSH 本地调用仍按成员默认角色处理。
- 成员写操作与对应审计都在团队域的同一事务里；身份管理的审计与之独立。
- 客户端团队管理入口在 `@matter/ui-matter` 的团队中央面板，经同一 `matterTeams` Remote 读写；见其包 README。
