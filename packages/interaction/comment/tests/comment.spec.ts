import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { Block } from "@matter/blocks"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"
import {
  createInteractionService,
  mentionsOf,
  NOTIFY_COMMENT_CREATED,
  NOTIFY_COMMENT_MENTION,
  type InteractionService,
} from "../src/index.ts"

const dirs: string[] = []

/**
 * Open a fresh database and bind the interaction service.
 * @returns the database and service.
 */
function host(): { readonly db: MatterDb; readonly interaction: InteractionService } {
  const dir = mkdtempSync(join(tmpdir(), "matter-comment-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1", now: () => 1_000 })
  return { db, interaction: createInteractionService(db, { now: () => 1_000 }) }
}

/**
 * One paragraph block.
 * @param id - block id.
 * @param text - body text.
 * @returns the block.
 */
function paragraph(id: string, text: string): Block {
  return { id, rev: 1, type: "paragraph", inline: [{ type: "text", text }] } as Block
}

/**
 * One paragraph with a mention.
 * @param id - block id.
 * @param memberId - mentioned member.
 * @returns the block.
 */
function mentionBlock(id: string, memberId: string): Block {
  return {
    id,
    rev: 1,
    type: "paragraph",
    inline: [{ type: "mention", memberId, label: "someone" }],
  } as Block
}

const ENTITY = { workspaceId: "WS-1", entityKind: "issue", entityId: "ISS-1" } as const

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("mentions", () => {
  it("finds mentions at any depth exactly once", () => {
    const blocks: Block[] = [
      mentionBlock("b1", "USR-2"),
      { id: "b2", rev: 1, type: "toggle", title: "t", children: [mentionBlock("b3", "USR-2"), mentionBlock("b4", "USR-3")] } as Block,
    ]
    expect([...mentionsOf(blocks)].sort()).toEqual(["USR-2", "USR-3"])
  })
})

describe("comments", () => {
  it("writes the comment, projects markdown, and subscribes the author", () => {
    const { db, interaction } = host()
    const result = interaction.createComment({
      requestId: "c1", ...ENTITY, authorId: "USR-1", blocks: [paragraph("b1", "第一条评论")],
    })
    expect(result.comment.id).toBe("CMT-1")
    expect(result.comment.md).toBe("第一条评论")
    expect(interaction.listWatches({ workspaceId: "WS-1", memberId: "USR-1" }))
      .toEqual([{ entityKind: "issue", entityId: "ISS-1" }])
    expect(interaction.listComments({ entityKind: "issue", entityId: "ISS-1" })).toHaveLength(1)
    db.close()
  })

  it("notifies watchers but never the author", () => {
    const { db, interaction } = host()
    interaction.watch({ ...ENTITY, memberId: "USR-2" })
    interaction.createComment({
      requestId: "c1", ...ENTITY, authorId: "USR-1", blocks: [paragraph("b1", "回复")],
    })
    const watcherInbox = interaction.listNotifications({ memberId: "USR-2" })
    expect(watcherInbox).toHaveLength(1)
    expect(watcherInbox[0]).toMatchObject({ kind: NOTIFY_COMMENT_CREATED, entityKind: "issue", entityId: "ISS-1", actorId: "USR-1" })
    expect(interaction.listNotifications({ memberId: "USR-1" })).toHaveLength(0)
    db.close()
  })

  it("notifies a mentioned member with the mention kind and subscribes them", () => {
    const { db, interaction } = host()
    const result = interaction.createComment({
      requestId: "c1", ...ENTITY, authorId: "USR-1", blocks: [mentionBlock("b1", "USR-2")],
    })
    expect(result.mentions).toEqual(["USR-2"])
    expect(result.notified).toEqual(["USR-2"])
    expect(interaction.listNotifications({ memberId: "USR-2" })[0]?.kind).toBe(NOTIFY_COMMENT_MENTION)
    expect(interaction.listWatches({ workspaceId: "WS-1", memberId: "USR-2" })).toHaveLength(1)
    db.close()
  })

  it("sends one notification when a member is both watching and mentioned", () => {
    const { db, interaction } = host()
    interaction.watch({ ...ENTITY, memberId: "USR-2" })
    interaction.createComment({
      requestId: "c1", ...ENTITY, authorId: "USR-1", blocks: [mentionBlock("b1", "USR-2")],
    })
    const inbox = interaction.listNotifications({ memberId: "USR-2" })
    expect(inbox).toHaveLength(1)
    expect(inbox[0]?.kind).toBe(NOTIFY_COMMENT_MENTION)
    db.close()
  })

  it("does not duplicate notifications on a retried write", () => {
    const { db, interaction } = host()
    interaction.watch({ ...ENTITY, memberId: "USR-2" })
    const input = { requestId: "c1", ...ENTITY, authorId: "USR-1", blocks: [paragraph("b1", "一次")] } as const
    const first = interaction.createComment(input)
    const second = interaction.createComment(input)
    expect(second.comment.id).toBe(first.comment.id)
    expect(interaction.listNotifications({ memberId: "USR-2" })).toHaveLength(1)
    expect(interaction.listComments({ entityKind: "issue", entityId: "ISS-1" })).toHaveLength(1)
    db.close()
  })

  it("writes comment activity with markdown and an outbox summary without markdown in the same transaction", () => {
    const { db, interaction } = host()
    const result = interaction.createComment({
      requestId: "c1", ...ENTITY, authorId: "USR-1", blocks: [paragraph("b1", "活动评论")],
    })
    const activity = db.read(tx => tx.activity.list("issue", "ISS-1"))
    expect(activity).toHaveLength(1)
    expect(activity[0]).toMatchObject({
      event: "comment/created",
      actorId: "USR-1",
      uid: `comment/created:${result.comment.id}`,
      payload: { commentId: result.comment.id, md: "活动评论" },
    })
    const outbox = db.read(tx => tx.outbox.since(0))
    expect(outbox).toHaveLength(1)
    expect(outbox[0]).toMatchObject({
      type: "comment/created",
      entityKind: "issue",
      entityId: "ISS-1",
      actorId: "USR-1",
      payload: { commentId: result.comment.id },
    })
    expect(JSON.stringify(outbox[0]?.payload)).not.toContain("md")
    db.close()
  })

  it("does not duplicate activity or outbox events on a retried write", () => {
    const { db, interaction } = host()
    const input = { requestId: "c-retry", ...ENTITY, authorId: "USR-1", blocks: [paragraph("b1", "一次")] } as const
    const first = interaction.createComment(input)
    const second = interaction.createComment(input)
    expect(second.comment.id).toBe(first.comment.id)
    expect(db.read(tx => tx.activity.list("issue", "ISS-1"))).toHaveLength(1)
    expect(db.read(tx => tx.outbox.since(0)).filter(row => row.type === "comment/created")).toHaveLength(1)
    db.close()
  })

  it("notifies the parent author on a reply", () => {
    const { db, interaction } = host()
    const root = interaction.createComment({
      requestId: "c1", ...ENTITY, authorId: "USR-1", blocks: [paragraph("b1", "根评论")],
    })
    interaction.unwatch({ ...ENTITY, memberId: "USR-1" })
    interaction.createComment({
      requestId: "c2", ...ENTITY, authorId: "USR-3", parentId: root.comment.id, blocks: [paragraph("b2", "回复")],
    })
    expect(interaction.listNotifications({ memberId: "USR-1" })[0]?.kind).toBe(NOTIFY_COMMENT_CREATED)
    db.close()
  })
})

describe("reply depth", () => {
  it("rejects a reply to a reply", () => {
    const { db, interaction } = host()
    const root = interaction.createComment({
      requestId: "c1", ...ENTITY, authorId: "USR-1", blocks: [paragraph("b1", "根")],
    })
    const reply = interaction.createComment({
      requestId: "c2", ...ENTITY, authorId: "USR-2", parentId: root.comment.id, blocks: [paragraph("b2", "回")],
    })
    expect(() => interaction.createComment({
      requestId: "c3", ...ENTITY, authorId: "USR-3", parentId: reply.comment.id, blocks: [paragraph("b3", "再回")],
    })).toThrow(/one level deep/)
    db.close()
  })

  it("rejects a reply whose parent belongs to another entity", () => {
    const { db, interaction } = host()
    const root = interaction.createComment({
      requestId: "c1", ...ENTITY, authorId: "USR-1", blocks: [paragraph("b1", "根")],
    })
    expect(() => interaction.createComment({
      requestId: "c2", workspaceId: "WS-1", entityKind: "issue", entityId: "ISS-2",
      authorId: "USR-2", parentId: root.comment.id, blocks: [paragraph("b2", "跨实体")],
    })).toThrow(/another entity/)
    db.close()
  })

  it("rejects a reply to an unknown comment", () => {
    const { db, interaction } = host()
    expect(() => interaction.createComment({
      requestId: "c1", ...ENTITY, authorId: "USR-1", parentId: "CMT-404", blocks: [paragraph("b1", "x")],
    })).toThrow(/no parent comment/)
    db.close()
  })
})

describe("deletion", () => {
  it("soft-deletes for the author and hides the row from lists", () => {
    const { db, interaction } = host()
    const result = interaction.createComment({
      requestId: "c1", ...ENTITY, authorId: "USR-1", blocks: [paragraph("b1", "待删")],
    })
    interaction.deleteComment({ id: result.comment.id, actorId: "USR-1" })
    expect(interaction.listComments({ entityKind: "issue", entityId: "ISS-1" })).toHaveLength(0)
    db.close()
  })

  it("refuses deletion by someone other than the author", () => {
    const { db, interaction } = host()
    const result = interaction.createComment({
      requestId: "c1", ...ENTITY, authorId: "USR-1", blocks: [paragraph("b1", "x")],
    })
    expect(() => interaction.deleteComment({ id: result.comment.id, actorId: "USR-2" })).toThrow(/only the author/)
    db.close()
  })
})

describe("watches", () => {
  it("ignores a repeated subscribe and reports removals", () => {
    const { db, interaction } = host()
    interaction.watch({ ...ENTITY, memberId: "USR-2" })
    interaction.watch({ ...ENTITY, memberId: "USR-2" })
    expect(interaction.listWatches({ workspaceId: "WS-1", memberId: "USR-2" })).toHaveLength(1)
    expect(interaction.unwatch({ ...ENTITY, memberId: "USR-2" })).toBe(true)
    expect(interaction.unwatch({ ...ENTITY, memberId: "USR-2" })).toBe(false)
    db.close()
  })
})

describe("notifications", () => {
  it("counts unread, filters unread, and marks read per member", () => {
    const { db, interaction } = host()
    interaction.watch({ ...ENTITY, memberId: "USR-2" })
    interaction.watch({ ...ENTITY, memberId: "USR-3" })
    interaction.createComment({ requestId: "c1", ...ENTITY, authorId: "USR-1", blocks: [paragraph("b1", "一")] })
    interaction.createComment({ requestId: "c2", ...ENTITY, authorId: "USR-1", blocks: [paragraph("b2", "二")] })

    expect(interaction.unreadCount({ memberId: "USR-2" })).toBe(2)
    expect(interaction.listNotifications({ memberId: "USR-2", unreadOnly: true })).toHaveLength(2)

    // Marking USR-2's rows read must not touch USR-3's.
    expect(interaction.markRead({ memberId: "USR-2" })).toBe(2)
    expect(interaction.unreadCount({ memberId: "USR-2" })).toBe(0)
    expect(interaction.unreadCount({ memberId: "USR-3" })).toBe(2)
    db.close()
  })

  it("cannot mark another member's notification read", () => {
    const { db, interaction } = host()
    interaction.watch({ ...ENTITY, memberId: "USR-2" })
    interaction.createComment({ requestId: "c1", ...ENTITY, authorId: "USR-1", blocks: [paragraph("b1", "x")] })
    const target = interaction.listNotifications({ memberId: "USR-2" })[0]
    expect(interaction.markRead({ memberId: "USR-9", ids: [target?.id ?? ""] })).toBe(0)
    expect(interaction.unreadCount({ memberId: "USR-2" })).toBe(1)
    db.close()
  })
})
