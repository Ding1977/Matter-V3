/**
 * Matter comment Remote contract and orchestration.
 *
 * @module @matter/comment-controller
 */

export type { CommentDto, CreateCommentRequest } from "./dto.ts"
export {
  CommentControllerService,
  type CommentBackend,
  type CommentCaller,
  type CommentDocumentVisibility,
} from "./service.ts"
export { CommentRemoteService, type CommentCallerResolver } from "./remote.ts"
export { commentCallerOf, roleOfActor } from "./caller.ts"
export { CommentError, commentFailureOf, type CommentFailure } from "./errors.ts"
