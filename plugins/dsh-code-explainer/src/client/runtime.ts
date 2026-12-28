/**
 * Client runtime shared by all registered surfaces: tracks the mounted
 * `dshCodeExplainer` Remote namespace, the Host status snapshot, and the
 * current workspace root typed in the panel.
 */
import type {
  ExplainSelectionRequest,
  ExplainerStatusDto,
  FileExplanationDto,
  FileSourceDto,
  GetFileCardRequest,
  GetFileSourceRequest,
  GetTourRequest,
  GetWorkspaceMapRequest,
  GlossaryListDto,
  RemoteOutcome,
  SelectionExplanationDto,
  TourDto,
  WorkspaceMapDto,
} from '../shared/remote-types.ts'

export interface CodeExplainerRemoteApi {
  getFileCard(request: GetFileCardRequest): Promise<RemoteOutcome<FileExplanationDto>>
  explainSelection(request: ExplainSelectionRequest): Promise<RemoteOutcome<SelectionExplanationDto>>
  getFileSource(request: GetFileSourceRequest): Promise<RemoteOutcome<FileSourceDto>>
  getWorkspaceMap(request: GetWorkspaceMapRequest): Promise<RemoteOutcome<WorkspaceMapDto>>
  getTour(request: GetTourRequest): Promise<RemoteOutcome<TourDto>>
  getGlossary(): Promise<RemoteOutcome<GlossaryListDto>>
  getStatus(): Promise<RemoteOutcome<ExplainerStatusDto>>
}

export interface RuntimeSnapshot {
  readonly phase: 'idle' | 'connecting' | 'ready' | 'unavailable'
  readonly error?: string
  readonly status?: ExplainerStatusDto
  readonly root: string
}

export class ClientRuntime {
  private api: CodeExplainerRemoteApi | undefined
  private state: RuntimeSnapshot = { phase: 'connecting', root: '' }
  private readonly listeners = new Set<() => void>()

  getSnapshot = (): RuntimeSnapshot => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private set(next: Partial<RuntimeSnapshot>): void {
    const merged: RuntimeSnapshot = { ...this.state, ...next }
    if (merged.phase === this.state.phase && merged.error === this.state.error
      && merged.status === this.state.status && merged.root === this.state.root) return
    this.state = merged
    for (const listener of [...this.listeners]) listener()
  }

  attach(api: CodeExplainerRemoteApi): void {
    this.api = api
    this.set({ phase: 'ready', error: undefined })
    void this.refreshStatus()
  }

  detach(): void {
    this.api = undefined
    this.set({ phase: 'unavailable', status: undefined, error: 'remote-detached' })
  }

  markUnavailable(reason = 'remote-unavailable'): void {
    this.api = undefined
    this.set({ phase: 'unavailable', status: undefined, error: reason })
  }

  markConnecting(): void {
    this.set({ phase: 'connecting', error: undefined })
  }

  async refreshStatus(): Promise<void> {
    const api = this.api
    if (api === undefined) return
    try {
      const outcome = await api.getStatus()
      if (this.api !== api) return
      if (outcome.ok) this.set({ phase: 'ready', status: outcome.value, error: undefined })
      else this.set({ phase: 'unavailable', error: outcome.error.code ?? outcome.error.message ?? 'status-failed' })
    } catch (error) {
      if (this.api !== api) return
      this.set({ phase: 'unavailable', error: error instanceof Error ? error.message : 'status-failed' })
    }
  }

  setRoot(root: string): void {
    this.set({ root })
  }

  private async call<T>(invoke: (api: CodeExplainerRemoteApi) => Promise<RemoteOutcome<T>>): Promise<T> {
    const api = this.api
    if (api === undefined) throw new Error('unavailable: 讲解服务未连接')
    const outcome = await invoke(api)
    if (!outcome.ok) {
      const code = outcome.error.code ?? 'failed'
      const message = outcome.error.message ?? code
      throw new Error(`${code}: ${message}`)
    }
    return outcome.value
  }

  getFileCard(request: GetFileCardRequest): Promise<FileExplanationDto> {
    return this.call(api => api.getFileCard(request))
  }

  explainSelection(request: ExplainSelectionRequest): Promise<SelectionExplanationDto> {
    return this.call(api => api.explainSelection(request))
  }

  getFileSource(request: GetFileSourceRequest): Promise<FileSourceDto> {
    return this.call(api => api.getFileSource(request))
  }

  getWorkspaceMap(request: GetWorkspaceMapRequest): Promise<WorkspaceMapDto> {
    return this.call(api => api.getWorkspaceMap(request))
  }

  getTour(request: GetTourRequest): Promise<TourDto> {
    return this.call(api => api.getTour(request))
  }

  getGlossary(): Promise<GlossaryListDto> {
    return this.call(api => api.getGlossary())
  }
}
