import type {
  BrowserActionResult,
  BrowserActRequest,
  BrowserConfigView,
  BrowserDialogRequest,
  BrowserEnvRequest,
  BrowserHostEvent,
  BrowserHostStatus,
  BrowserNavigateAction,
  BrowserPageInfo,
  BrowserPrivilegedRequest,
  BrowserMemoryHostApi,
  BrowserProfileInfo,
  BrowserReadRequest,
  BrowserSnapshotResult,
  BrowserWaitRequest,
  BrowserWaitResult,
  DesktopBrowserHost,
} from '../../src/shared/contracts.ts'
import { BROWSER_CAPABILITIES } from '../../src/shared/contracts.ts'

export interface FakeHostOptions {
  readonly protocolVersion?: number
  readonly capabilities?: readonly string[]
  readonly snapshotText?: string
  readonly withDomains?: boolean
}

export class FakeDesktopBrowserHost implements DesktopBrowserHost {
  readonly protocolVersion: number
  private readonly capabilityList: readonly string[]
  private readonly snapshotText: string
  readonly pages = new Map<string, BrowserPageInfo>()
  private revision = 0
  private pageCounter = 0
  readonly calls: string[] = []
  readonly memoryCalls: string[] = []
  readonly listeners = new Set<(event: BrowserHostEvent) => void>()
  readonly profilesApi: BrowserProfileInfo[] = [
    { id: 'default', label: 'Default', scope: 'default', partition: 'persist:matter-browser-default' },
  ]
  defaultProfileId: string | null = 'default'
  identityMode: 'native' | 'clean' = 'native'
  readonly domains = new Map<string, unknown>()
  private readonly domainsEnabled: boolean

  constructor(options: FakeHostOptions = {}) {
    this.protocolVersion = options.protocolVersion ?? 1
    this.capabilityList = options.capabilities ?? Object.values(BROWSER_CAPABILITIES)
    this.snapshotText = options.snapshotText ?? '- heading "Example" [ref=e1]\n- button "Save" [ref=e2]'
    this.domainsEnabled = options.withDomains ?? true
    if (this.domainsEnabled) {
      this.domains.set('profiles', {
        list: async () => [...this.profilesApi],
        create: async (input: { label: string; scope: 'default' | 'isolated' }) => {
          const profile: BrowserProfileInfo = { id: `p-${this.profilesApi.length + 1}`, label: input.label, scope: input.scope, partition: `persist:matter-browser-p${this.profilesApi.length + 1}` }
          this.profilesApi.push(profile)
          return profile
        },
        delete: async (profileId: string) => {
          const index = this.profilesApi.findIndex(profile => profile.id === profileId)
          if (index >= 0) this.profilesApi.splice(index, 1)
        },
        setDefault: async (profileId: string | null) => { this.defaultProfileId = profileId },
      })
      this.domains.set('identity', {
        get: async () => this.identityMode,
        set: async (mode: 'native' | 'clean') => { this.identityMode = mode },
      })
      this.domains.set('cookies', {
        sources: async () => [{ family: 'chrome', profileName: 'Default' }],
        import: async (input: unknown) => ({ imported: true, input }),
        refresh: async (input: unknown) => ({ refreshed: true, input }),
        clear: async (input: unknown) => ({ cleared: true, input }),
      })
      this.domains.set('dataImport', {
        detect: async () => ({ browsers: ['chrome'] }),
        run: async (input: unknown) => ({
          imported: { history: 1, cookies: 0, passwords: 0, extensions: 0 },
          entries: [{ url: 'https://imported.test/', title: 'Imported', visitedAt: 1_700_000_000_000 }],
          results: [{ family: 'chrome', profileName: 'Default', dataType: 'history', status: 'imported', count: 1 }],
          warnings: [],
          input,
        }),
      })
      this.domains.set('extensions', {
        list: async () => [{ id: 'ext-1', enabled: true }],
        add: async (input: { path: string }) => ({ added: 'ext-2', path: input.path }),
        reload: async (input: { id: string }) => ({ reloaded: input.id }),
        setEnabled: async (input: { id: string; enabled: boolean }) => ({ ...input }),
        remove: async (input: { id: string }) => ({ removed: input.id }),
      })
      this.domains.set('passwords', {
        status: async () => ({ available: true }),
        list: async () => [{ id: 'pw-1', username: 'alice', origin: 'https://example.test' }],
        import: async (input: unknown) => ({ imported: true, input }),
        remove: async (input: { id: string }) => ({ removed: input.id }),
      })
    }
  }

  capabilities(): readonly string[] {
    return this.capabilityList
  }

  async getStatus(): Promise<BrowserHostStatus> {
    return {
      state: 'ready',
      protocolVersion: this.protocolVersion,
      capabilities: this.capabilityList,
      profiles: [...this.profilesApi],
      defaultProfileId: this.defaultProfileId,
    }
  }

  async listPages(scope: string): Promise<readonly BrowserPageInfo[]> {
    return [...this.pages.values()].filter(page => page.scope === scope)
  }

  async getPage(pageId: string): Promise<BrowserPageInfo | null> {
    return this.pages.get(pageId) ?? null
  }

  async createPage(input: { scope: string; profileId: string; url: string; ownerSessionId: string | null; agentOwned: boolean }): Promise<BrowserPageInfo> {
    this.calls.push(`createPage:${input.url}`)
    this.pageCounter += 1
    const page: BrowserPageInfo = {
      pageId: `page-${this.pageCounter}`,
      scope: input.scope,
      profileId: input.profileId,
      url: input.url,
      title: `Title for ${input.url}`,
      faviconUrl: null,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      ownerSessionId: input.ownerSessionId,
      agentOwned: input.agentOwned,
    }
    this.pages.set(page.pageId, page)
    this.emit({ type: 'page-created', pageId: page.pageId, page })
    return page
  }

  async closePage(pageId: string): Promise<void> {
    this.calls.push(`closePage:${pageId}`)
    this.pages.delete(pageId)
    this.emit({ type: 'page-closed', pageId })
  }

  async navigate(pageId: string, action: BrowserNavigateAction): Promise<BrowserActionResult> {
    this.calls.push(`navigate:${action.kind}:${pageId}`)
    const page = this.requirePage(pageId)
    this.revision += 1
    if (action.kind === 'goto' && action.url !== undefined) {
      this.pages.set(pageId, { ...page, url: action.url, title: `Title for ${action.url}`, canGoBack: true })
    }
    const updated = this.requirePage(pageId)
    return { pageId, revision: this.revision, url: updated.url, title: updated.title, httpStatus: 200 }
  }

  async read(pageId: string, request: BrowserReadRequest): Promise<unknown> {
    this.calls.push(`read:${request.action}:${pageId}`)
    const page = this.requirePage(pageId)
    this.revision += 1
    if (request.action === 'snapshot') {
      const result: BrowserSnapshotResult = { pageId, revision: this.revision, url: page.url, title: page.title, snapshot: this.snapshotText, truncated: false }
      return result
    }
    if (request.action === 'find') return { matches: [{ ref: '@e1', role: request.locator ?? 'text', name: request.value ?? '' }] }
    if (request.action === 'get' || request.action === 'is') return { pageId, what: request.what ?? null, value: 'sample' }
    if (request.action === 'console' || request.action === 'network') return { entries: [{ level: 'log', text: 'hello' }] }
    if (request.action === 'screenshot' || request.action === 'fullScreenshot') return { pageId, path: `.dsh-browser/shot-${this.revision}.${request.format ?? 'png'}`, bytes: 128 }
    if (request.action === 'pdf') return { pageId, path: request.path ?? `.dsh-browser/page-${this.revision}.pdf`, bytes: 256 }
    return { pageId }
  }

  async act(pageId: string, request: BrowserActRequest): Promise<BrowserActionResult> {
    this.calls.push(`act:${request.action}:${pageId}`)
    const page = this.requirePage(pageId)
    this.revision += 1
    return {
      pageId,
      revision: this.revision,
      url: page.url,
      title: page.title,
      httpStatus: null,
      effects: { page: `- action ${request.action} applied` },
    }
  }

  async wait(pageId: string, request: BrowserWaitRequest): Promise<BrowserWaitResult> {
    this.calls.push(`wait:${request.condition}:${pageId}`)
    const page = this.requirePage(pageId)
    const met = request.value !== 'never'
    return { pageId, met, timedOut: !met, url: page.url, title: page.title, ...(met ? {} : { snapshot: '[timeout]' }) }
  }

  async dialog(pageId: string, request: BrowserDialogRequest): Promise<unknown> {
    this.calls.push(`dialog:${request.action}:${pageId}`)
    this.requirePage(pageId)
    return { pageId, dialog: { type: 'prompt', message: 'Confirm?' }, answered: request.action === 'accept' ? request.text ?? true : request.action === 'dismiss' ? false : null }
  }

  async env(pageId: string, request: BrowserEnvRequest): Promise<unknown> {
    this.calls.push(`env:${request.action}:${pageId}`)
    this.requirePage(pageId)
    return { pageId, ...request }
  }

  async privileged(pageId: string, request: BrowserPrivilegedRequest): Promise<unknown> {
    this.calls.push(`privileged:${request.action}:${pageId}`)
    this.requirePage(pageId)
    if (request.action === 'evaluate') {
      if (request.expression === 'huge') return 'x'.repeat(20_000)
      return { value: 42, expression: request.expression }
    }
    if (request.action === 'upload') return { uploaded: request.files ?? [] }
    if (request.action === 'cookieGet') return { cookies: [] }
    if (request.action === 'clipboardRead') return { text: 'clip' }
    return { ok: true, action: request.action }
  }

  subscribe(listener: (event: BrowserHostEvent) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  emit(event: BrowserHostEvent): void {
    for (const listener of [...this.listeners]) listener(event)
  }

  private requirePage(pageId: string): BrowserPageInfo {
    const page = this.pages.get(pageId)
    if (page === undefined) throw new Error(`FakeDesktopBrowserHost: unknown page ${pageId}`)
    return page
  }

  get memory(): BrowserMemoryHostApi {
    return {
      setPolicy: async (input) => { this.memoryCalls.push(`policy:${String(input.idleHours)}`) },
      getPolicy: async () => ({ idleHours: 4 }),
      hold: async (pageId) => { this.memoryCalls.push(`hold:${pageId}`) },
      release: async (pageId) => { this.memoryCalls.push(`release:${pageId}`) },
      reclaim: async (input) => { this.memoryCalls.push(`reclaim:${input?.force === true ? 'force' : 'idle'}`); return { reclaimed: 0 } },
    }
  }

  get profiles() {
    return this.domainsEnabled ? this.domains.get('profiles') as BrowserProfileHostApiShape : undefined
  }
  get identity() {
    return this.domainsEnabled ? this.domains.get('identity') as BrowserIdentityHostApiShape : undefined
  }
  get cookies() {
    return this.domainsEnabled ? this.domains.get('cookies') as BrowserCookiesHostApiShape : undefined
  }
  get dataImport() {
    return this.domainsEnabled ? this.domains.get('dataImport') as BrowserDataImportHostApiShape : undefined
  }
  get extensions() {
    return this.domainsEnabled ? this.domains.get('extensions') as BrowserExtensionsHostApiShape : undefined
  }
  get passwords() {
    return this.domainsEnabled ? this.domains.get('passwords') as BrowserPasswordsHostApiShape : undefined
  }
}

interface BrowserProfileHostApiShape {
  list(): Promise<readonly BrowserProfileInfo[]>
  create(input: { label: string; scope: 'default' | 'isolated' }): Promise<BrowserProfileInfo>
  delete(profileId: string): Promise<void>
  setDefault(profileId: string | null): Promise<void>
}
interface BrowserIdentityHostApiShape { get(): Promise<'native' | 'clean'>; set(mode: 'native' | 'clean'): Promise<void> }
interface BrowserCookiesHostApiShape { sources(): Promise<unknown>; import(input: Record<string, unknown>): Promise<unknown>; refresh(input: Record<string, unknown>): Promise<unknown>; clear(input: Record<string, unknown>): Promise<unknown> }
interface BrowserDataImportHostApiShape { detect(): Promise<unknown>; run(input: Record<string, unknown>): Promise<unknown> }
interface BrowserExtensionsHostApiShape { list(): Promise<unknown>; add?(input: { path: string }): Promise<unknown>; reload(input: { id: string }): Promise<unknown>; setEnabled(input: { id: string; enabled: boolean }): Promise<unknown>; remove?(input: { id: string }): Promise<unknown> }
interface BrowserPasswordsHostApiShape { status(): Promise<unknown>; list(): Promise<unknown>; import(input: Record<string, unknown>): Promise<unknown>; remove(input: { id: string }): Promise<unknown> }

export type { BrowserConfigView }
