/**
 * Document Remote contract and orchestration.
 *
 * @module @matter/document-controller
 */

export {
  toDocumentDto,
  type CreateDocumentRequest,
  type DeleteDocumentRequest,
  type DocumentDto,
  type DocumentEditorDto,
  type DocumentTreeNodeDto,
  type MoveDocumentRequest,
  type UpdateDocumentContentRequest,
  type UpdateDocumentRequest,
} from "./dto.ts"
export { DocumentService, type DocumentCaller } from "./service.ts"
export { DocumentRemoteService, type DocumentCallerResolver } from "./remote.ts"
