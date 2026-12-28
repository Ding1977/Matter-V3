/**
 * `dshCodeExplainer` Remote service: thin owner-only host facade over the
 * explainer engine. Every method refuses non-owner principals with
 * `code-explainer/forbidden`; all reads are read-only and local.
 */
import type { Context } from '@deepseek-ai/cordis'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import {
  EXPLAINER_ERROR_CODES,
  type ExplainSelectionRequest,
  type ExplainerStatusDto,
  type FileExplanationDto,
  type FileSourceDto,
  type GetFileCardRequest,
  type GetFileSourceRequest,
  type GetTourRequest,
  type GetWorkspaceMapRequest,
  type GlossaryListDto,
  type SelectionExplanationDto,
  type TourDto,
  type WorkspaceMapDto,
} from '../shared/remote-types.ts'
import type { ExplainerEngine } from './explainer.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** `dshCodeExplainer` Remote facade backed by the explainer engine. */
    dshCodeExplainer: CodeExplainerService
  }
}

/** Remote namespace `dshCodeExplainer` backed by the local read-only engine. */
export class CodeExplainerService extends TypertRemoteService {
  constructor(ctx: Context, private readonly engine: ExplainerEngine) {
    super(ctx, 'dshCodeExplainer')
  }

  @Remote('getFileCard')
  async getFileCard(request: GetFileCardRequest): Promise<FileExplanationDto> {
    this.requireOwner()
    return await this.engine.explainFile(request)
  }

  @Remote('explainSelection')
  async explainSelection(request: ExplainSelectionRequest): Promise<SelectionExplanationDto> {
    this.requireOwner()
    return await this.engine.explainSelection(request)
  }

  @Remote('getFileSource')
  async getFileSource(request: GetFileSourceRequest): Promise<FileSourceDto> {
    this.requireOwner()
    return this.engine.getFileSource(request)
  }

  @Remote('getWorkspaceMap')
  async getWorkspaceMap(request: GetWorkspaceMapRequest): Promise<WorkspaceMapDto> {
    this.requireOwner()
    return this.engine.getWorkspaceMap(request)
  }

  @Remote('getTour')
  async getTour(request: GetTourRequest): Promise<TourDto> {
    this.requireOwner()
    return this.engine.getTour(request)
  }

  @Remote('getGlossary')
  async getGlossary(): Promise<GlossaryListDto> {
    this.requireOwner()
    return this.engine.listGlossary()
  }

  @Remote('getStatus')
  async getStatus(): Promise<ExplainerStatusDto> {
    this.requireOwner()
    return await this.engine.getStatus()
  }

  private requireOwner(): void {
    if (principalOf(this.ctx.invocation) !== undefined) {
      throw new RemoteError(EXPLAINER_ERROR_CODES.forbidden, 'only the local owner may call dshCodeExplainer', {
        reason: 'not-owner',
      })
    }
  }
}
