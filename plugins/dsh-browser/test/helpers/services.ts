import type { BrowserApprovalOutcome, BrowserApprovalPort, BrowserApprovalRequest, BrowserToolCallContext } from '../../src/shared/contracts.ts'
import type { BrowserHostConfig } from '../../src/host/config.ts'
import { resolveBrowserConfig } from '../../src/host/config.ts'
import { BrowserService, type BrowserServiceOptions } from '../../src/host/service.ts'
import { BrowserStore } from '../../src/host/store.ts'
import type { DesktopBrowserHost } from '../../src/shared/contracts.ts'

export interface RecordedApproval extends BrowserApprovalRequest {}

export class FakeApproval implements BrowserApprovalPort {
  readonly requests: RecordedApproval[] = []
  outcomes: BrowserApprovalOutcome[] = []

  outstanding(): number {
    return this.requests.length
  }

  async request(request: BrowserApprovalRequest): Promise<BrowserApprovalOutcome> {
    this.requests.push(request)
    return this.outcomes.shift() ?? 'allowed-once'
  }
}

export function testConfig(overrides: Partial<BrowserHostConfig> = {}): BrowserHostConfig {
  return resolveBrowserConfig({
    dataDir: '',
    agentTools: false,
    requireConsent: true,
    ownShortcut: false,
    defaultProfileId: 'default',
    defaultSearchEngine: 'google',
    defaultZoom: 0,
    memorySaverHours: 4,
    historyEnabled: true,
    browserIdentity: 'native',
    extensionsEnabled: false,
    passwordManagerEnabled: false,
    webStoreEnabled: false,
    ...overrides,
  })
}

export function testService(options: {
  host: DesktopBrowserHost | null
  config?: Partial<BrowserHostConfig>
  approval?: BrowserApprovalPort
  deliverAnnotations?: BrowserServiceOptions['deliverAnnotations'] | null
  resolveScope?: BrowserServiceOptions['resolveScope']
  now?: () => number
  newId?: () => string
}): { service: BrowserService; store: BrowserStore; approvals: FakeApproval; config: BrowserHostConfig } {
  const approvals = new FakeApproval()
  const store = new BrowserStore(':memory:')
  const config = testConfig(options.config)
  const tick = options.now ?? (() => 1_000)
  const delivery = options.deliverAnnotations === null ? undefined : options.deliverAnnotations ?? (async () => undefined)
  const service = new BrowserService({
    config,
    host: options.host,
    store,
    now: tick,
    ...(options.newId === undefined ? {} : { newId: options.newId }),
    ...(options.resolveScope === undefined ? {} : { resolveScope: options.resolveScope }),
    ...(delivery === undefined ? {} : { deliverAnnotations: delivery }),
  })
  return { service, store, approvals, config }
}

export function toolContext(approvals: FakeApproval, sessionId: string, signal: AbortSignal = new AbortController().signal, toolName = 'browser_read'): BrowserToolCallContext {
  return {
    sessionId,
    signal,
    toolName,
    requestApproval: (reason: string) => approvals.request({ agent: { id: sessionId }, callId: `call-${sessionId}`, signal, toolName, reason }),
  }
}

export function withPage(host: { pages: Map<string, unknown> }, page: unknown): void {
  host.pages.set((page as { pageId: string }).pageId, page)
}
