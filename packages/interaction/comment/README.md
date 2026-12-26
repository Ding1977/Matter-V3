# @matter/comment

## Summary

评论、关注与通知：一条评论写入即完成 mention 提取、自动关注与事务内通知去重；回复只允许一层；已读按成员隔离。

## Use this package

```ts
import { createInteractionService } from "@matter/comment"

const interaction = createInteractionService(db)
const { comment, notified } = interaction.createComment({
  requestId: "c1",
  workspaceId: "WS-1",
  entityKind: "issue",
  entityId: "ISS-1",
  authorId: "USR-1",
  blocks: [{ id: "b1", rev: 1, type: "paragraph", inline: [{ type: "mention", memberId: "USR-2", label: "dev" }] }],
})
interaction.listNotifications({ memberId: "USR-2", unreadOnly: true })
interaction.markRead({ memberId: "USR-2" })
```

## Understand the implementation

`createComment` 是一个事务：写 `comment`（md 由 `exportMarkdown` 从块树投影）、给作者与提及者加 `watch`、给关注者与父评论作者写 `notification`、追加以 `comment/created:<id>` 为 uid 的 `activity`（payload 含 `{commentId, md}`）与同事务 `outbox`（payload 只含 `{commentId}`，因为 outbox 拒绝 `md` 键）。收件人排除作者；同一个人同时被提及又在关注时只收一条 `comment.mention`。

通知以 `(member_id, kind, source_id)` 唯一，`insert` 用 `ON CONFLICT DO NOTHING`，所以同一条评论重试也只会有一条通知；`requestId` 幂等还会让重试直接返回首次的评论。

回复的父必须是同一实体的根评论（`parentId` 为空）；回复的回复与跨实体父评论都抛 `storage/invalid-request` / `storage/not-found`。

`markRead` 按 `member_id` 过滤，改不到别人的行；`deleteComment` 只允许作者，软删后不出现在列表。

## Model Experience

#### What the model sees

无。本包不产生提示词内容。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 「被指派时自动关注」与「创建时自动关注」未接 issue/document 域，目前只有显式 watch、评论与 @。
- 通知只写不推：没有实时推送与未读订阅。
- 已读全部或按 id；没有按时间批量清空。
- 评论正文没有编辑；删除是软删且不级联回复，`deleteComment` 暂不写 activity / outbox。
- 偏好（站内开 / 关）未实现。
