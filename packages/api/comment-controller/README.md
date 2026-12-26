# @matter/comment-controller

## Summary

工单、项目与文档的服务与 Remote 契约：`matterComments` 命名空间提供 `list` / `create`，把 Markdown 正文解析成块树后走 `@matter/comment` 同事务写评论、关注、通知、活动与 outbox；读与写都先按实体种类、工作区、团队范围与文档私有可见性过滤，不可见实体统一报 not-found。

## API Surface

`CommentControllerService` 暴露 `list(caller, entityKind, entityId)` 与 `create(caller, request)`；`CommentRemoteService` 绑定到 `matterComments`，`commentFailureOf` 把 `CommentError`、`BlockError` 与 StorageError 映射为 `comment/not-found` / `comment/invalid-request` / `gateway/bad-request`。`entityKind` 只接受 `issue` / `project` / `document`；项目与文档软删后视为不存在；文档额外应用宿主注入的可见性谓词（私有文档按 `document.viewPrivate` 与授权判定）。`list` 过滤软删评论并按 `tx.users` 补非空 `authorName`（`owner` / `sync` / `system` / `dsh:*` 不解析）；`create` 的空正文、未知实体与 Markdown 解析失败都按 invalid-request 拒绝。`./host` 默认挂本地服务并复用文档控制器的可见性谓词，`remote: { url, tokenEnv? }` 时经 `CommentRemoteBackend` 转发同一命名空间端点。

## Model Experience

#### What the model sees

无。评论不作为 MCP 工具暴露。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 评论编辑、删除、回复 UI、附件与 @ 提及不在本控制器范围内。
- 列表一次返回实体全部未删评论，不分页；历史评论不做回填。
- DSH 本地 host 只按 actor 种类推默认角色（member / admin / owner），真实工作区角色由独立 matter-server 从 token 解析。
