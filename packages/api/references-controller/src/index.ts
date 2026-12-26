/**
 * `@matter/references-controller` — read-only document and work-item references
 * over the built-in Remote transport.
 *
 * Two reads, `matterReferences/documentReferences` and
 * `matterReferences/issueReferences`, project a visible body on the host and
 * resolve the citations around it for the calling reader. Nothing here writes,
 * caches, or returns editable content.
 *
 * @module @matter/references-controller
 */

export { identityOf, type CallerIdentity } from "./caller.ts"
export type {
  DocumentDeliverableDto,
  DocumentReferencesAvailableDto,
  DocumentReferencesDto,
  IncomingReferenceDto,
  IssueLinkedDocumentDto,
  IssueReferencesAvailableDto,
  IssueReferencesDto,
  OutgoingReferenceDto,
  ProjectionInlineDto,
  ProjectionListItemDto,
  ProjectionNodeDto,
  ProjectionNodeLocatorDto,
  ProjectionTableRowDto,
  UnavailableReferencesDto,
} from "./dto.ts"
export {
  projectBlockBody,
  projectBlockBodyWithLocators,
  projectMarkdownBody,
  projectMarkdownBodyWithLocators,
  type ProjectionResult,
  type ProjectionResultWithLocators,
} from "./projection.ts"
export { createRepoReader, type DocumentContentReader } from "./reader.ts"
export { ReferencesRemoteService, type ReferencesCallerResolver } from "./remote.ts"
export { ReferencesService } from "./service.ts"
