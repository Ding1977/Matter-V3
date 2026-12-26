/**
 * Remote surface for the document tree.
 *
 * @module @matter/document-controller/remote
 */

import type { Context } from "@deepseek-ai/cordis"
import { Remote, RemoteError, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol"
import { StorageError, type ActorContext } from "@matter/storage"
import type {
  AddDocumentRelationRequest,
  CreateDocumentRequest,
  DeleteDocumentRequest,
  DocumentActivityPageDto,
  DocumentDto,
  DocumentEditorDto,
  DocumentLinkSummaryDto,
  DocumentRelationDto,
  DocumentRelationsDto,
  DocumentTreeNodeDto,
  GetDocumentActivityRequest,
  MoveDocumentRequest,
  RemoveDocumentRelationRequest,
  UpdateDocumentContentRequest,
  UpdateDocumentRequest,
} from "./dto.ts"
import type { DocumentBackend } from "./service.ts"
import { documentFailureOf } from "./errors.ts"
import { MatterRemoteError } from "@matter/matter-http-client"

declare module "@deepseek-ai/dsh-typert-protocol" {
  interface RemoteErrorDetailsMap {
    /** The revision the caller read is stale. */
    "document/conflict": { readonly documentId: string; readonly rev: number }
    /** No document carries that id in this workspace. */
    "document/not-found": { readonly documentId: string }
    /** Hierarchy was removed; a non-null move parent is refused. */
    "document/tree-removed": Record<string, never>
  }
}

/** Resolves who is calling. P3 always answers the deployment owner. */
export type DocumentCallerResolver = (invocation: Context["invocation"]) => ActorContext

/** Remote namespace for documents. */
export class DocumentRemoteService extends TypertRemoteService {
  /**
   * @param ctx - owning context.
   * @param service - orchestration behind the surface.
   * @param resolveCaller - principal resolver supplied by the host.
   */
  constructor(
    ctx: Context,
    private readonly service: DocumentBackend,
    private readonly resolveCaller: DocumentCallerResolver,
  ) {
    super(ctx, "matterDocuments")
  }

  /** Render the document tree. */
  @Remote("tree")
  async tree(): Promise<readonly DocumentTreeNodeDto[]> {
    return translate(() => this.service.tree({ actor: this.resolveCaller(this.ctx.invocation) }))
  }

  /** List document nodes in path order. */
  @Remote("list")
  async list(): Promise<readonly DocumentDto[]> {
    return translate(() => this.service.list({ actor: this.resolveCaller(this.ctx.invocation) }))
  }

  /**
   * Read one node.
   * @param documentId - document id.
   * @returns the node.
   */
  @Remote("get")
  async get(documentId: string): Promise<DocumentDto> {
    return translate(() => this.service.get({ actor: this.resolveCaller(this.ctx.invocation) }, documentId))
  }

  /**
   * Read one node for the rich editor.
   * @param documentId - document id.
   * @returns Markdown, serialized blocks, and the content revision.
   */
  @Remote("getForEditor")
  async getForEditor(documentId: string): Promise<DocumentEditorDto> {
    return translate(() => this.service.getForEditor({ actor: this.resolveCaller(this.ctx.invocation) }, documentId))
  }

  /**
   * Read one node's local activity newest first.
   * @param request - document, page size and exclusive sequence cursor.
   * @returns newest-first page plus the next older cursor.
   */
  @Remote("getActivity")
  async getActivity(request: GetDocumentActivityRequest): Promise<DocumentActivityPageDto> {
    return translate(() => this.service.getActivity({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * List the work items linked to one document.
   * @param documentId - document id.
   * @returns links with work-item summaries.
   */
  @Remote("listLinks")
  async listLinks(documentId: string): Promise<readonly DocumentLinkSummaryDto[]> {
    return translate(() => this.service.listLinks({ actor: this.resolveCaller(this.ctx.invocation) }, documentId))
  }

  /**
   * Read the unified relations of one document.
   * @param documentId - document id.
   * @returns document relations, work-item links, project and source summaries.
   */
  @Remote("listRelations")
  async listRelations(documentId: string): Promise<DocumentRelationsDto> {
    return translate(() => this.service.listRelations({ actor: this.resolveCaller(this.ctx.invocation) }, documentId))
  }

  /**
   * Add one explicit document-to-document relation.
   * @param request - wire request.
   * @returns the created relation.
   */
  @Remote("addRelation")
  async addRelation(request: AddDocumentRelationRequest): Promise<DocumentRelationDto> {
    return translate(() => this.service.addRelation({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Remove one explicit relation.
   * @param request - wire request.
   * @returns whether a live relation was removed.
   */
  @Remote("removeRelation")
  async removeRelation(request: RemoveDocumentRelationRequest): Promise<boolean> {
    return translate(() => this.service.removeRelation({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Create a node.
   * @param request - wire request.
   * @returns the created node.
   */
  @Remote("create")
  async create(request: CreateDocumentRequest): Promise<DocumentDto> {
    return translate(() => this.service.create({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Update metadata.
   * @param request - wire request.
   * @returns the updated node.
   */
  @Remote("update")
  async update(request: UpdateDocumentRequest): Promise<DocumentDto> {
    return translate(() => this.service.update({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Write the body.
   * @param request - wire request.
   * @returns the updated node.
   */
  @Remote("updateContent")
  async updateContent(request: UpdateDocumentContentRequest): Promise<DocumentDto> {
    return translate(() => this.service.updateContent({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Move a node.
   * @param request - wire request.
   * @returns the moved node.
   */
  @Remote("move")
  async move(request: MoveDocumentRequest): Promise<DocumentDto> {
    return translate(() => this.service.move({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Delete a node.
   * @param request - wire request.
   * @returns how many nodes were soft-deleted.
   */
  @Remote("delete")
  async delete(request: DeleteDocumentRequest): Promise<number> {
    return translate(() => this.service.delete({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Recompute Markdown from the block truth.
   * @param documentId - document id.
   * @returns whether the stored Markdown changed.
   */
  @Remote("rebuildMd")
  async rebuildMd(documentId: string): Promise<boolean> {
    return translate(() => this.service.rebuildMd({ actor: this.resolveCaller(this.ctx.invocation) }, documentId))
  }
}

/**
 * Run one domain call and map a storage failure onto a Remote failure.
 * @param run - domain call.
 * @returns its result.
 */
async function translate<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    throw remoteErrorOf(error)
  }
}

/**
 * Map a domain failure onto one Remote code.
 * @param error - thrown value.
 * @returns the Remote failure.
 */
function remoteErrorOf(error: unknown): unknown {
  if (error instanceof MatterRemoteError) {
    return new RemoteError(error.code as never, error.message, (error.details ?? {}) as never)
  }
  const failure = documentFailureOf(error)
  if (failure === undefined) return error
  return new RemoteError(failure.code as never, failure.message, failure.details as never)
}
