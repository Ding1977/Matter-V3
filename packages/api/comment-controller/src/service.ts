/**
 * Comment orchestration used by the Remote surface.
 *
 * Enforces entity-kind and visibility rules before delegating to `@matter/comment`;
 * Markdown bodies are parsed into blocks so `exportMarkdown` remains the stored
 * projection, and the same transaction writes the comment activity and outbox.
 *
 * @module @matter/comment-controller/service
 */

import { parseMarkdown } from "@matter/blocks/parse-md"
import { createInteractionService } from "@matter/comment"
import type { AsyncBackend } from "@matter/matter-http-client"
import type { ActorContext, DocumentRecord, MatterDb } from "@matter/storage"
import { teamScopeVisible } from "@matter/team"
import type { MemberRole } from "@matter/vocab"
import type { CommentDto, CreateCommentRequest } from "./dto.ts"
import { CommentError } from "./errors.ts"

/** Entity families that accept comments. */
const COMMENT_ENTITY_KINDS = new Set(["issue", "project", "document"])

/** Acting principal for one comment call. */
export interface CommentCaller {
  readonly actor: ActorContext
  /** Workspace role; absent falls back by actor kind. */
  readonly role?: MemberRole
}

/**
 * Per-call visibility for documents.
 *
 * Supplied by the host, which owns the private-document grant policy; the
 * service only applies it. `undefined` skips the document predicate.
 */
export type CommentDocumentVisibility = (actor: ActorContext, document: DocumentRecord) => boolean

/** Comment orchestration over one database handle. */
export class CommentControllerService {
  /**
   * @param db - database handle.
   * @param now - clock override.
   * @param documentVisibility - optional document visibility predicate.
   */
  constructor(
    private readonly db: MatterDb,
    private readonly now?: () => number,
    private readonly documentVisibility?: CommentDocumentVisibility,
  ) {}

  private options(): { readonly now?: () => number } {
    return this.now === undefined ? {} : { now: this.now }
  }

  private roleOf(caller: CommentCaller): MemberRole {
    if (caller.role !== undefined) return caller.role
    if (caller.actor.kind === "owner") return "owner"
    if (caller.actor.kind === "service") return "admin"
    return "member"
  }

  private notFound(entityKind: string, entityId: string): CommentError {
    return new CommentError("comment/not-found", `no ${entityKind} ${entityId}`)
  }

  /**
   * Assert the caller may read and comment on one entity without leaking whether
   * an invisible entity exists.
   * @param caller - acting principal.
   * @param entityKind - issue, project or document.
   * @param entityId - entity id inside that family.
   */
  private assertVisible(caller: CommentCaller, entityKind: string, entityId: string): void {
    if (!COMMENT_ENTITY_KINDS.has(entityKind)) {
      throw new CommentError("comment/invalid-request", `unknown comment entity kind ${entityKind}`)
    }
    const workspaceId = caller.actor.workspaceId
    const teamVisible = (teamId: string | undefined): boolean => teamScopeVisible(this.db, {
      workspaceId,
      userId: caller.actor.actorId,
      role: this.roleOf(caller),
    }, teamId)
    if (entityKind === "issue") {
      const record = this.db.read(tx => tx.issues.get(entityId))
      if (record === undefined || record.workspaceId !== workspaceId || !teamVisible(record.teamId)) {
        throw this.notFound(entityKind, entityId)
      }
      return
    }
    if (entityKind === "project") {
      const record = this.db.read(tx => tx.projects.get(entityId))
      if (record === undefined || record.workspaceId !== workspaceId || record.deletedAt !== undefined || !teamVisible(record.teamId)) {
        throw this.notFound(entityKind, entityId)
      }
      return
    }
    const record = this.db.read(tx => tx.documents.get(entityId))
    if (record === undefined || record.workspaceId !== workspaceId || record.deletedAt !== undefined
      || !teamVisible(record.teamId) || this.documentVisibility?.(caller.actor, record) === false) {
      throw this.notFound(entityKind, entityId)
    }
  }

  /**
   * Resolve author ids to account display names in one read transaction; system
   * principals and blank names stay absent.
   * @param authorIds - author member ids.
   * @returns id to name map for known accounts.
   */
  private resolveNames(authorIds: readonly string[]): Map<string, string> {
    const out = new Map<string, string>()
    const unique = [...new Set(authorIds)].filter(id => id !== ""
      && id !== "owner" && id !== "sync" && id !== "system" && !id.startsWith("dsh:"))
    if (unique.length === 0) return out
    this.db.read((tx) => {
      for (const id of unique) {
        const user = tx.users.get(id)
        if (user !== undefined && user.name.trim() !== "") out.set(id, user.name)
      }
    })
    return out
  }

  /**
   * List one visible entity's live comments in creation order.
   * @param caller - acting principal.
   * @param entityKind - issue, project or document.
   * @param entityId - entity id inside that family.
   * @returns non-deleted comments with resolved author names.
   */
  list(caller: CommentCaller, entityKind: string, entityId: string): readonly CommentDto[] {
    this.assertVisible(caller, entityKind, entityId)
    const records = createInteractionService(this.db, this.options())
      .listComments({ entityKind, entityId })
      .filter(record => record.deletedAt === undefined)
    const names = this.resolveNames(records.map(record => record.authorId))
    return records.map(record => toCommentDto(record, names.get(record.authorId)))
  }

  /**
   * Create one comment from a Markdown body.
   * @param caller - acting principal.
   * @param request - request id, entity, Markdown body and optional parent.
   * @returns the created comment.
   */
  create(caller: CommentCaller, request: CreateCommentRequest): CommentDto {
    this.assertVisible(caller, request.entityKind, request.entityId)
    const md = request.md.trim()
    if (md === "") throw new CommentError("comment/invalid-request", "comment body must not be blank")
    const blocks = parseMarkdown(md, { createBlockId: () => `c-${crypto.randomUUID()}` })
    const result = createInteractionService(this.db, this.options()).createComment({
      requestId: request.requestId,
      workspaceId: caller.actor.workspaceId,
      entityKind: request.entityKind,
      entityId: request.entityId,
      authorId: caller.actor.actorId,
      blocks,
      ...(request.parentId === undefined || request.parentId === "" ? {} : { parentId: request.parentId }),
    })
    const names = this.resolveNames([result.comment.authorId])
    return toCommentDto(result.comment, names.get(result.comment.authorId))
  }
}

/** Backend port the Remote surface depends on; local service and HTTP adapter implement it. */
export type CommentBackend = AsyncBackend<Pick<CommentControllerService, keyof CommentControllerService>>

/**
 * Project one stored comment onto the wire shape.
 * @param record - stored comment row.
 * @param authorName - resolved author display name, when known.
 * @returns wire DTO.
 */
function toCommentDto(
  record: {
    readonly id: string
    readonly entityKind: string
    readonly entityId: string
    readonly parentId: string | undefined
    readonly authorId: string
    readonly md: string
    readonly createdAt: number
  },
  authorName?: string,
): CommentDto {
  return {
    id: record.id,
    entityKind: record.entityKind,
    entityId: record.entityId,
    ...(record.parentId === undefined ? {} : { parentId: record.parentId }),
    authorId: record.authorId,
    ...(authorName === undefined ? {} : { authorName }),
    md: record.md,
    createdAt: record.createdAt,
  }
}
