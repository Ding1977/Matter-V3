# @matter/team

## Summary

团队域：在工作区内创建、更新、归档团队，维护团队资源级角色（lead / member）的成员名册与可见性（workspace / private），并提供按工作区角色收窄的可见性与资源作用域判定。团队是资源归属与可见性边界；工作区角色仍是上限，团队角色只收窄。

## API Surface

`createTeam` / `getTeam` / `listTeams` / `listVisibleTeams` / `getVisibleTeam` / `updateTeam` / `setTeamMembers` / `archiveTeam` / `unarchiveTeam`。查询与判定：`teamVisible`、`teamScopeVisible`、`teamRoleOf`，以及事务内的 `teamAssignable` / `assertTeamAssignable` 用于校验资源 `teamId`。每个写操作同事务写 `activity` 与 `outbox`（`team/created`、`team/changed`、`team/archived`、`team/unarchived`）。

规则：创建者自动成为团队 lead；名册至少一个 lead；成员必须是当前工作区活跃成员；最多 200 人；slug 在工作区活团队中唯一；归档团队拒绝更新与修改名册；owner / admin 可见所有团队，其他角色可见 `workspace` 可见团队与自己所在的 `private` 团队。

## Model Experience

#### What the model sees

无。本包不产生提示词内容；团队数据仅通过领域服务与控制器返回给授权客户端。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 团队不拥有工单工作流或自定义状态；资源只通过 `project` / `issue` / `document` 的 `teamId` 归属。
- 没有跨团队层级、部门树或团队模板。
- 团队成员与资源授权之间没有隐式写权限：资源写权限仍由工作区角色与 `team.manageOwn` 等判定决定。
