# @matter/team-controller

## Summary

工作区团队的服务与 Remote 契约：`matterTeams` 命名空间提供列表、详情、创建、改属性、成员名册、归档与恢复；读操作按工作区角色与团队可见性过滤，写操作按团队 lead 或工作区 owner / admin 判定。

## API Surface

`TeamControllerService` 暴露 `list` / `get` / `create` / `update` / `setMembers` / `archive` / `unarchive`；`TeamRemoteService` 绑定到 `matterTeams`，`teamFailureOf` 把 StorageError / TeamError 映射为 `team/forbidden` / `team/not-found` / `team/conflict` / `team/invalid-request`。列表按 `workspace` 可见团队 + 自己所在的 `private` 团队返回，owner / admin 可见全部；`update` 与 `setMembers` 用 `decideRequest({ role, scopes, action: "team.manageOwn", resource: { kind: "team", role } })` 判定团队 lead 或 owner / admin；创建与归档要求 `team.create` / `team.archive`（owner / admin）。`./host` 默认挂本地服务，`remote: { url, tokenEnv? }` 时经 `TeamRemoteBackend` 转发同一命名空间端点。

## Model Experience

#### What the model sees

无。团队管理不作为 MCP 工具暴露。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 团队可见性过滤已接入项目 / 工单 / 文档的列表与详情、引用视图和 SSE 事件；独立服务之外的本机 DSH 本地调用仍按成员默认角色处理。
- 没有 owner 转让或团队模板；团队写操作在团队域同一事务里写 `activity` 与 outbox，团队控制器不另写审计。
- 还没有团队管理页面。
