/**
 * Document Remote contract and orchestration.
 *
 * @module @matter/document-controller
 */

export {
  toDocumentDto,
  type AddDocumentRelationRequest,
  type CreateDocumentRequest,
  type DeleteDocumentRequest,
  type DocumentActivityItemDto,
  type DocumentActivityPageDto,
  type DocumentDto,
  type DocumentEditorDto,
  type DocumentLinkSummaryDto,
  type DocumentRelationDto,
  type DocumentRelationsDto,
  type DocumentTreeNodeDto,
  type GetDocumentActivityRequest,
  type MoveDocumentRequest,
  type RemoveDocumentRelationRequest,
  type UpdateDocumentContentRequest,
  type UpdateDocumentRequest,
} from "./dto.ts"
export { DocumentService, type DocumentCaller } from "./service.ts"
export { DocumentRemoteService, type DocumentCallerResolver } from "./remote.ts"
