/**
 * HTTP adapter for the document backend port.
 *
 * @module @matter/document-controller/remote-backend
 */

import type { MatterHttpClient } from "@matter/matter-http-client"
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
import type { DocumentBackend, DocumentCaller } from "./service.ts"

/** Remote implementation of {@link DocumentBackend} over HTTP. */
export class DocumentRemoteBackend implements DocumentBackend {
  /**
   * @param client - Matter HTTP client bound to the standalone service.
   */
  constructor(private readonly client: MatterHttpClient) {}

  private call<T>(method: string, args: Record<string, unknown>): Promise<T> {
    return this.client.call<T>(`matterDocuments/${method}`, args)
  }

  tree(_caller: DocumentCaller): Promise<readonly DocumentTreeNodeDto[]> {
    return this.call("tree", {})
  }

  list(_caller: DocumentCaller): Promise<readonly DocumentDto[]> {
    return this.call("list", {})
  }

  get(_caller: DocumentCaller, documentId: string): Promise<DocumentDto> {
    return this.call("get", { documentId })
  }

  getForEditor(_caller: DocumentCaller, documentId: string): Promise<DocumentEditorDto> {
    return this.call("getForEditor", { documentId })
  }

  getActivity(_caller: DocumentCaller, request: GetDocumentActivityRequest): Promise<DocumentActivityPageDto> {
    return this.call("getActivity", { request })
  }

  listLinks(_caller: DocumentCaller, documentId: string): Promise<readonly DocumentLinkSummaryDto[]> {
    return this.call("listLinks", { documentId })
  }

  listRelations(_caller: DocumentCaller, documentId: string): Promise<DocumentRelationsDto> {
    return this.call("listRelations", { documentId })
  }

  addRelation(_caller: DocumentCaller, request: AddDocumentRelationRequest): Promise<DocumentRelationDto> {
    return this.call("addRelation", { request })
  }

  removeRelation(_caller: DocumentCaller, request: RemoveDocumentRelationRequest): Promise<boolean> {
    return this.call("removeRelation", { request })
  }

  create(_caller: DocumentCaller, request: CreateDocumentRequest): Promise<DocumentDto> {
    return this.call("create", { request })
  }

  update(_caller: DocumentCaller, request: UpdateDocumentRequest): Promise<DocumentDto> {
    return this.call("update", { request })
  }

  updateContent(_caller: DocumentCaller, request: UpdateDocumentContentRequest): Promise<DocumentDto> {
    return this.call("updateContent", { request })
  }

  move(_caller: DocumentCaller, request: MoveDocumentRequest): Promise<DocumentDto> {
    return this.call("move", { request })
  }

  delete(_caller: DocumentCaller, request: DeleteDocumentRequest): Promise<number> {
    return this.call("delete", { request })
  }

  rebuildMd(_caller: DocumentCaller, documentId: string): Promise<boolean> {
    return this.call("rebuildMd", { documentId })
  }
}
