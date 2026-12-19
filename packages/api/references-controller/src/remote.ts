/**
 * Remote surface for read-only document and work-item references.
 *
 * Both methods are reads: the caller's principal is resolved on every call and
 * the service decides visibility from it. A resolver failure or an unknown
 * principal kind is passed to the service as `undefined`, which answers the same
 * `unavailable` shape as a missing entity.
 *
 * @module @matter/references-controller/remote
 */

import type { Context } from "@deepseek-ai/cordis"
import { Remote, RemoteError, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol"
import { MatterRemoteError } from "@matter/matter-http-client"
import type { CallerIdentity } from "./caller.ts"
import type { DocumentReferencesDto, IssueReferencesDto } from "./dto.ts"
import type { ReferencesBackend } from "./service.ts"

/** Resolves who is calling, per invocation; `undefined` when the principal is unknown. */
export type ReferencesCallerResolver = (invocation: Context["invocation"]) => CallerIdentity | undefined

/** Remote namespace for read-only references. */
export class ReferencesRemoteService extends TypertRemoteService {
  /**
   * @param ctx - owning context.
   * @param service - read-only reference orchestration.
   * @param resolveCaller - principal resolver supplied by the host.
   */
  constructor(
    ctx: Context,
    private readonly service: ReferencesBackend,
    private readonly resolveCaller: ReferencesCallerResolver,
  ) {
    super(ctx, "matterReferences")
  }

  /**
   * Read a document body and its references as the caller.
   * @param documentId - document id.
   * @returns the document view, or `unavailable`.
   */
  @Remote("documentReferences")
  async documentReferences(documentId: string): Promise<DocumentReferencesDto> {
    return translate(() => this.service.documentReferences(this.caller(), documentId))
  }

  /**
   * Read a work-item body and its references as the caller.
   * @param issueId - work-item id.
   * @returns the work-item view, or `unavailable`.
   */
  @Remote("issueReferences")
  async issueReferences(issueId: string): Promise<IssueReferencesDto> {
    return translate(() => this.service.issueReferences(this.caller(), issueId))
  }

  private caller(): CallerIdentity | undefined {
    try {
      return this.resolveCaller(this.ctx.invocation)
    } catch {
      return undefined
    }
  }
}

/**
 * Run one read and map a transport failure onto a Remote failure.
 * @param run - read operation.
 * @returns its result.
 */
async function translate<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof MatterRemoteError) {
      return Promise.reject(new RemoteError(error.code as never, error.message, (error.details ?? {}) as never))
    }
    throw error
  }
}
