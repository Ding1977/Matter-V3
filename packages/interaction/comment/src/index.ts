/**
 * Comments, watches and notifications.
 *
 * One comment write is one transaction that also does the housekeeping: mentions
 * are extracted from the block tree, the author and everyone mentioned are
 * subscribed, and watchers get notified. Separate calls for "write comment" and
 * "notify watchers" would leave a window where a comment exists with no
 * notifications — or with two.
 *
 * ## One-level replies
 *
 * A reply's parent must be a root comment on the same entity. Replying to a reply
 * is rejected rather than silently re-parented: threads stay two levels deep, which
 * is what the note promises and what the UI can render.
 *
 * ## Notifications never go to the author
 *
 * The author already knows what they wrote. Deduplication is the schema's job
 * (`(member_id, kind, source_id)` unique), so a retried handler inserts nothing
 * twice; this layer only decides *who* and *which kind*.
 *
 * @module @matter/comment
 */

import { exportMarkdown, type Block } from "@matter/blocks"
import { StorageError, type CommentRecord, type MatterDb, type NotificationRecord } from "@matter/storage"

/** Clock override. */
export type Clock = () => number

/** Options shared by every interaction operation. */
export interface InteractionOptions {
  /** Clock override, mainly for tests. */
  readonly now?: Clock
}

/** Notification kind for a new comment on a watched entity. */
export const NOTIFY_COMMENT_CREATED = "comment.created"

/** Notification kind for an explicit mention. */
export const NOTIFY_COMMENT_MENTION = "comment.mention"

/** Fields accepted when creating a comment. */
export interface CreateCommentInput {
  /** Request id; a retry returns the first comment. */
  readonly requestId: string
  /** Workspace the entity lives in. */
  readonly workspaceId: string
  /** Entity family the comment is attached to. */
  readonly entityKind: string
  /** Entity id inside that family. */
  readonly entityId: string
  /** Block the comment is anchored to, when any. */
  readonly blockId?: string
  /** Root comment this replies to, when any. */
  readonly parentId?: string
  /** Author member id. */
  readonly authorId: string
  /** Comment body as blocks. */
  readonly blocks: readonly Block[]
}

/** Result of one comment write. */
export interface CreateCommentResult {
  /** Stored comment. */
  readonly comment: CommentRecord
  /** Members notified by this write. */
  readonly notified: readonly string[]
  /** Members mentioned in the body. */
  readonly mentions: readonly string[]
}

/** Interaction operations bound to one database. */
export interface InteractionService {
  /**
   * Create a comment and fan out watches and notifications in one transaction.
   * @param input - entity, author and body.
   * @returns the comment and who was notified.
   */
  createComment(input: CreateCommentInput): CreateCommentResult
  /**
   * List one entity's live comments in creation order.
   * @param input - entity identity.
   * @returns ascending rows (roots and replies together; `parentId` links them).
   */
  listComments(input: { readonly entityKind: string; readonly entityId: string }): readonly CommentRecord[]
  /**
   * Soft-delete one comment. Only its author may delete it.
   * @param input - comment id and actor id.
   */
  deleteComment(input: { readonly id: string; readonly actorId: string }): void
  /**
   * Subscribe a member to an entity's future comments.
   * @param input - workspace, entity and member.
   */
  watch(input: {
    readonly workspaceId: string
    readonly entityKind: string
    readonly entityId: string
    readonly memberId: string
  }): void
  /**
   * Unsubscribe a member.
   * @param input - workspace, entity and member.
   * @returns whether a subscription was removed.
   */
  unwatch(input: {
    readonly workspaceId: string
    readonly entityKind: string
    readonly entityId: string
    readonly memberId: string
  }): boolean
  /**
   * List one member's subscriptions.
   * @param input - workspace and member.
   * @returns watch rows.
   */
  listWatches(input: { readonly workspaceId: string; readonly memberId: string }): readonly {
    readonly entityKind: string
    readonly entityId: string
  }[]
  /**
   * List one member's notifications, newest first.
   * @param input - member and optional unread filter.
   * @returns rows.
   */
  listNotifications(input: { readonly memberId: string; readonly unreadOnly?: boolean }): readonly NotificationRecord[]
  /**
   * Mark notifications read for one member.
   * @param input - member, optional ids.
   * @returns how many rows changed.
   */
  markRead(input: { readonly memberId: string; readonly ids?: readonly string[] }): number
  /**
   * Count one member's unread notifications.
   * @param input - member.
   * @returns unread count.
   */
  unreadCount(input: { readonly memberId: string }): number
}

/**
 * Extract mentioned member ids from a block tree, at any depth.
 * @param blocks - comment body.
 * @returns unique member ids in first-seen order.
 */
export function mentionsOf(blocks: readonly Block[]): readonly string[] {
  const seen = new Set<string>()
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    if (value === null || typeof value !== "object") return
    const node = value as { readonly type?: unknown; readonly memberId?: unknown }
    if (node.type === "mention" && typeof node.memberId === "string") seen.add(node.memberId)
    for (const child of Object.values(node as Record<string, unknown>)) visit(child)
  }
  visit(blocks)
  return [...seen]
}

/**
 * Bind interaction operations to one database.
 * @param db - open Matter database.
 * @param options - clock override.
 * @returns the service.
 */
export function createInteractionService(db: MatterDb, options: InteractionOptions = {}): InteractionService {
  const now = options.now ?? Date.now

  return {
    createComment(input) {
      return db.transaction((tx) => {
        const cached = tx.idempotency.get("comment", input.requestId)
        if (cached !== undefined) {
          const commentId = JSON.parse(cached) as string
          const existing = tx.comments.get(commentId)
          if (existing === undefined) throw new StorageError("storage/not-found", `no comment ${commentId}`)
          return { comment: existing, notified: [], mentions: [] }
        }
        const at = now()

        // One-level replies only: a reply's parent must be a root comment on the same entity.
        if (input.parentId !== undefined) {
          const parent = tx.comments.get(input.parentId)
          if (parent === undefined || parent.deletedAt !== undefined) {
            throw new StorageError("storage/not-found", `no parent comment ${input.parentId}`)
          }
          if (parent.entityKind !== input.entityKind || parent.entityId !== input.entityId) {
            throw new StorageError("storage/invalid-request", "reply parent belongs to another entity")
          }
          if (parent.parentId !== undefined) {
            throw new StorageError("storage/invalid-request", "replies are one level deep; reply to the root comment")
          }
        }

        const mentions = mentionsOf(input.blocks)
        const md = exportMarkdown(input.blocks)
        const id = `CMT-${String(tx.sequences.next("comment"))}`
        tx.comments.insert({
          id,
          workspaceId: input.workspaceId,
          entityKind: input.entityKind,
          entityId: input.entityId,
          ...(input.blockId === undefined ? {} : { blockId: input.blockId }),
          ...(input.parentId === undefined ? {} : { parentId: input.parentId }),
          authorId: input.authorId,
          md,
          blocksJson: JSON.stringify(input.blocks),
          createdAt: at,
        })

        // Comment activity and the integration event share the comment transaction.
        // The activity payload carries the Markdown for the timeline; the outbox
        // event must stay a summary because its payload rejects `md`.
        tx.activity.append({
          entityKind: input.entityKind,
          entityId: input.entityId,
          event: "comment/created",
          actorId: input.authorId,
          at,
          uid: `comment/created:${id}`,
          payload: { commentId: id, md },
        })
        tx.outbox.append({
          type: "comment/created",
          entityKind: input.entityKind,
          entityId: input.entityId,
          actorId: input.authorId,
          at,
          payload: { commentId: id },
        })

        // Author and mentions follow the thread.
        tx.watches.add({
          workspaceId: input.workspaceId, entityKind: input.entityKind, entityId: input.entityId,
          memberId: input.authorId, createdAt: at,
        })
        for (const memberId of mentions) {
          tx.watches.add({
            workspaceId: input.workspaceId, entityKind: input.entityKind, entityId: input.entityId,
            memberId, createdAt: at,
          })
        }

        // Recipients: watchers, mentions and the parent author; the author is never told about their own comment.
        const ordinary = new Set<string>()
        for (const watch of tx.watches.listWatchers(input.workspaceId, input.entityKind, input.entityId)) {
          ordinary.add(watch.memberId)
        }
        if (input.parentId !== undefined) {
          const parent = tx.comments.get(input.parentId)
          if (parent !== undefined) ordinary.add(parent.authorId)
        }
        ordinary.delete(input.authorId)

        const notified: string[] = []
        const mentionSet = new Set(mentions)
        // Mentions first: someone who is both mentioned and watching gets the stronger kind.
        for (const memberId of mentions) {
          if (memberId === input.authorId) continue
          const written = tx.notifications.insert({
            id: `NTF-${String(tx.sequences.next("notification"))}`,
            workspaceId: input.workspaceId,
            memberId,
            kind: NOTIFY_COMMENT_MENTION,
            entityKind: input.entityKind,
            entityId: input.entityId,
            sourceId: id,
            actorId: input.authorId,
            payload: { commentId: id },
            createdAt: at,
          })
          if (written) notified.push(memberId)
        }
        for (const memberId of ordinary) {
          if (mentionSet.has(memberId)) continue
          const written = tx.notifications.insert({
            id: `NTF-${String(tx.sequences.next("notification"))}`,
            workspaceId: input.workspaceId,
            memberId,
            kind: NOTIFY_COMMENT_CREATED,
            entityKind: input.entityKind,
            entityId: input.entityId,
            sourceId: id,
            actorId: input.authorId,
            payload: { commentId: id },
            createdAt: at,
          })
          if (written) notified.push(memberId)
        }

        tx.idempotency.put("comment", input.requestId, JSON.stringify(id), at)
        const stored = tx.comments.get(id)
        if (stored === undefined) throw new StorageError("storage/not-found", `no comment ${id}`)
        return { comment: stored, notified, mentions }
      })
    },

    listComments(input) {
      return db.read((tx) => tx.comments.list(input.entityKind, input.entityId))
    },

    deleteComment(input) {
      db.transaction((tx) => {
        const comment = tx.comments.get(input.id)
        if (comment === undefined || comment.deletedAt !== undefined) {
          throw new StorageError("storage/not-found", `no live comment ${input.id}`)
        }
        if (comment.authorId !== input.actorId) {
          throw new StorageError("storage/invalid-request", "only the author may delete a comment")
        }
        tx.comments.softDelete(input.id, now())
      })
    },

    watch(input) {
      db.transaction((tx) => {
        tx.watches.add({ ...input, createdAt: now() })
      })
    },

    unwatch(input) {
      return db.transaction((tx) => tx.watches.remove(input.workspaceId, input.entityKind, input.entityId, input.memberId))
    },

    listWatches(input) {
      return db.read((tx) => tx.watches.listForMember(input.workspaceId, input.memberId)
        .map((row) => ({ entityKind: row.entityKind, entityId: row.entityId })))
    },

    listNotifications(input) {
      return db.read((tx) => tx.notifications.list(input.memberId, {
        ...(input.unreadOnly === undefined ? {} : { unreadOnly: input.unreadOnly }),
      }))
    },

    markRead(input) {
      return db.transaction((tx) => tx.notifications.markRead(input.memberId, now(), input.ids))
    },

    unreadCount(input) {
      return db.read((tx) => tx.notifications.unreadCount(input.memberId))
    },
  }
}
