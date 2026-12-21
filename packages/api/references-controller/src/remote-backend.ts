/**
 * HTTP adapter for the references backend port.
 *
 * @module @matter/references-controller/remote-backend
 */

import type { MatterHttpClient } from "@matter/matter-http-client"
import type { CallerIdentity } from "./caller.ts"
import type { DocumentReferencesDto, IssueReferencesDto } from "./dto.ts"
import type { ReferencesBackend } from "./service.ts"

/** Remote implementation of {@link ReferencesBackend} over HTTP. */
export class ReferencesRemoteBackend implements ReferencesBackend {
  /**
   * @param client - Matter HTTP client bound to the standalone service.
   */
  constructor(private readonly client: MatterHttpClient) {}

  documentReferences(_caller: CallerIdentity | undefined, documentId: string): Promise<DocumentReferencesDto> {
    return this.client.call<DocumentReferencesDto>("matterReferences/documentReferences", { documentId })
  }

  issueReferences(_caller: CallerIdentity | undefined, issueId: string): Promise<IssueReferencesDto> {
    return this.client.call<IssueReferencesDto>("matterReferences/issueReferences", { issueId })
  }
}
