import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import { annotationForModel, validateAnnotationInput, normalizeAnnotationAnchor, type BrowserAnnotation } from '../shared/annotations.ts'
import {
  BROWSER_HOST_PROTOCOL,
  BROWSER_CAPABILITIES,
  DEFAULT_BROWSER_SETTINGS,
  type BrowserApprovalOutcome,
  type BrowserAnnotationDelivery,
  type BrowserAnnotationPatch,
  type BrowserDrawingDelivery,
  type BrowserConfigView,
  type BrowserGrant,
  type BrowserHostStatus,
  type BrowserIdentityMode,
  type BrowserPageInfo,
  type BrowserProfileInfo,
  type BrowserReadRequest,
  type BrowserSettings,
  type BrowserStatusView,
  type BrowserToolCallContext,
  type DesktopBrowserHost,
} from '../shared/contracts.ts'
import { BrowserError, toBrowserErrorEnvelope, isBrowserErrorCode } from '../shared/errors.ts'
import { BROWSER_LIMITS, UNTRUSTED_PAGE_NOTICE } from '../shared/limits.ts'
import { truncateSnapshotText } from '../shared/refs.ts'
import { originOf, sameExpectedUrl, normalizeBrowserUrl, parseExpectUrl } from '../shared/url.ts'
import type { BrowserHostConfig } from './config.ts'
import { defaultBrowserSettings, resolveBrowserConfig } from './config.ts'
import { GrantStore } from './grants.ts'
import {
  actArgsSchema,
  assertActRequirements,
  dialogArgsSchema,
  envArgsSchema,
  rpcViewportArgs,
  grantLevelSchema,
  navigateArgsSchema,
  parseWaitCondition,
  privilegedArgsSchema,
  readArgsSchema,
  rpcAnnotationAddArgs,
  rpcAnnotationDeliverArgs,
  rpcAnnotationIdArgs,
  rpcAnnotationListArgs,
  rpcAnnotationUpdateArgs,
  rpcDrawingSendArgs,
  rpcDomainArgs,
  rpcGrantListArgs,
  rpcGrantRevokeArgs,
  rpcGrantSetArgs,
  rpcHistoryClearArgs,
  rpcHistoryListArgs,
  rpcIdentityArgs,
  rpcProfilesArgs,
  rpcSettingsSetArgs,
  tabsArgsSchema,
  waitArgsSchema,
} from './schemas.ts'
import type { BrowserStore } from './store.ts'

export interface BrowserServiceOptions {
  readonly config: BrowserHostConfig
  readonly host: DesktopBrowserHost | null
  readonly store: BrowserStore
  readonly grants?: GrantStore
  readonly now?: () => number
  readonly newId?: () => string
  readonly resolveScope?: (sessionId: string) => Promise<string> | string
  readonly deliverAnnotations?: (input: BrowserAnnotationDelivery) => Promise<void>
  readonly deliverDrawing?: (input: BrowserDrawingDelivery) => Promise<void>
  readonly applicationOrigin?: string
}

function parseWith<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    const issue = result.error.issues[0]
    const where = issue === undefined || issue.path.length === 0 ? '' : ` (${issue.path.join('.')})`
    throw new BrowserError('browser_invalid_request', `Invalid browser ${what}${where}: ${issue?.message ?? 'invalid input'}.`)
  }
  return result.data
}

function pageView(page: BrowserPageInfo, grant: BrowserGrant | undefined) {
  return {
    pageId: page.pageId,
    url: page.url,
    title: page.title,
    scope: page.scope,
    profileId: page.profileId,
    loading: page.loading,
    canGoBack: page.canGoBack,
    canGoForward: page.canGoForward,
    grantLevel: grant?.level ?? null,
    notice: UNTRUSTED_PAGE_NOTICE,
  }
}

function trimTo(value: unknown, maxChars: number): { result: unknown; truncated: boolean } {
  const serialized = JSON.stringify(value)
  if (serialized === undefined || serialized.length <= maxChars) return { result: value ?? null, truncated: false }
  return { result: serialized.slice(0, maxChars), truncated: true }
}

export class BrowserService {
  readonly grants: GrantStore
  private readonly options: BrowserServiceOptions
  private host: DesktopBrowserHost | null
  private hostDefaultProfileId: string
  private readonly observedPageHistory = new Map<string, string>()
  private readonly store: BrowserStore
  private readonly now: () => number
  private readonly newId: () => string
  private unsubscribe: (() => void) | null = null

  constructor(options: BrowserServiceOptions) {
    this.options = options
    this.host = options.host
    this.hostDefaultProfileId = resolveBrowserConfig(options.config).defaultProfileId
    this.store = options.store
    this.now = options.now ?? Date.now
    this.newId = options.newId ?? randomUUID
    this.grants = options.grants ?? new GrantStore(this.now)
    this.setHost(options.host)
  }

  setHost(host: DesktopBrowserHost | null): void {
    const previous = this.unsubscribe
    this.unsubscribe = null
    if (previous !== null) previous()
    this.host = host
    if (host !== null && typeof host.subscribe === 'function') {
      this.unsubscribe = host.subscribe(event => {
        if (event.type === 'page-closed') {
          this.grants.revokePage(event.pageId)
          this.observedPageHistory.delete(event.pageId)
          return
        }
        if (event.type === 'page-updated' && event.page !== undefined) {
          const page = event.page
          if (page.loading) return
          this.recordHistory(page)
        }
      })
    }
    this.syncMemoryPolicy(host)
  }

  private syncMemoryPolicy(host: DesktopBrowserHost | null = this.host): void {
    const api = host?.memory
    if (api === undefined) return
    const idleHours = this.mergeSettings().memorySaverHours
    try {
      void Promise.resolve(api.setPolicy({ idleHours })).catch(() => undefined)
    } catch { /* host policy sync is optional for test doubles */ }
  }

  dispose(): void {
    if (this.unsubscribe !== null) {
      this.unsubscribe()
      this.unsubscribe = null
    }
    this.grants.clear()
  }

  private config(): BrowserHostConfig {
    return resolveBrowserConfig(this.options.config)
  }

  private requireHost(): DesktopBrowserHost {
    const host = this.host
    if (host === null) throw new BrowserError('browser_unavailable', 'The browser requires DSH Desktop with the desktopBrowserHost bridge.')
    if (host.protocolVersion !== BROWSER_HOST_PROTOCOL) {
      throw new BrowserError('browser_protocol_unsupported', `The browser bridge protocol ${host.protocolVersion} is not supported; this plugin requires ${BROWSER_HOST_PROTOCOL}.`)
    }
    return host
  }

  private async resolveScope(sessionId: string): Promise<string> {
    if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 256) {
      throw new BrowserError('browser_scope_unavailable', 'A trusted Session identity is required to resolve the browser scope.')
    }
    if (this.options.resolveScope === undefined) return `session:${sessionId}`
    try {
      const scope = await this.options.resolveScope(sessionId)
      if (typeof scope !== 'string' || scope.length === 0 || scope.length > 4_096) {
        throw new BrowserError('browser_scope_unavailable', 'The browser scope could not be resolved for this Session.')
      }
      return scope
    } catch (error) {
      if (error instanceof BrowserError) throw error
      throw new BrowserError('browser_scope_unavailable', 'The browser scope could not be resolved for this Session.')
    }
  }

  private async pageForScope(scope: string, pageId: string): Promise<BrowserPageInfo> {
    const host = this.requireHost()
    const pages = await host.listPages(scope)
    const page = pages.find(item => item.pageId === pageId)
    if (page === undefined) throw new BrowserError('browser_page_not_found', 'The browser page does not exist in this Session workspace.', { pageId })
    return page
  }

  private async findPage(sessionId: string, pageId: string): Promise<{ scope: string; page: BrowserPageInfo }> {
    const scope = await this.resolveScope(sessionId)
    const page = await this.pageForScope(scope, pageId)
    return { scope, page }
  }

  private async authorizeObserve(sessionId: string, pageId: string): Promise<{ scope: string; page: BrowserPageInfo; grant: BrowserGrant }> {
    const { scope, page } = await this.findPage(sessionId, pageId)
    const grant = this.grants.get(sessionId, pageId)
    if (grant === undefined) {
      throw new BrowserError('browser_page_not_granted', 'This browser page is not granted to this Session.', { pageId })
    }
    return { scope, page, grant }
  }

  private async authorizeInteract(context: BrowserToolCallContext, pageId: string, reason: string): Promise<{ scope: string; page: BrowserPageInfo; grant: BrowserGrant }> {
    const { scope, page } = await this.findPage(context.sessionId, pageId)
    const origin = originOf(page.url)
    let grant = this.grants.get(context.sessionId, pageId)
    if (grant !== undefined && grant.level === 'interact') {
      if (grant.origin === origin) return { scope, page, grant }
      // A top-level navigation crossed origins: interact falls back to pending.
      grant = this.grants.set(context.sessionId, pageId, 'observe', origin)
    }
    if (!this.config().requireConsent) {
      this.grants.set(context.sessionId, pageId, 'interact', origin)
      return { scope, page, grant: this.grants.get(context.sessionId, pageId) as BrowserGrant }
    }
    const outcome = await context.requestApproval(reason)
    if (outcome !== 'allowed-once') {
      throw new BrowserError('browser_consent_required', 'The user did not allow browser interaction for this page.', { pageId, outcome })
    }
    this.grants.set(context.sessionId, pageId, 'interact', origin)
    return { scope, page, grant: this.grants.get(context.sessionId, pageId) as BrowserGrant }
  }

  private async authorizePrivileged(context: BrowserToolCallContext, pageId: string, action: string): Promise<{ scope: string; page: BrowserPageInfo }> {
    const { scope, page } = await this.findPage(context.sessionId, pageId)
    const outcome = await context.requestApproval(`Allow privileged browser action "${action}" on ${page.url}?`)
    if (outcome !== 'allowed-once') {
      throw new BrowserError('browser_privileged_denied', 'The user did not allow this privileged browser action.', { pageId, action, outcome })
    }
    return { scope, page }
  }

  private assertExpectedUrl(page: BrowserPageInfo, expectedRaw: string | undefined): void {
    if (expectedRaw === undefined) return
    let expected: string
    try {
      expected = parseExpectUrl(expectedRaw)
    } catch {
      throw new BrowserError('browser_invalid_request', 'expectUrl must be an absolute HTTP(S) URL.')
    }
    if (!sameExpectedUrl(page.url, expected)) {
      throw new BrowserError('browser_expected_url_mismatch', 'The page URL does not match expectUrl; read the page state again before acting.', { pageId: page.pageId, expectedUrl: expected, actualUrl: page.url })
    }
  }

  private async markPageAnnotationsStale(sessionId: string, pageId: string): Promise<void> {
    const live = this.store.listAnnotations(sessionId, pageId).filter(annotation => annotation.state === 'live')
    if (live.length === 0) return
    const updatedAt = this.now()
    for (const annotation of live) {
      this.store.updateAnnotation(annotation.id, { state: 'stale', updatedAt })
    }
  }

  private mergeSettings(): BrowserSettings {
    return { ...defaultBrowserSettings(this.config()), ...this.store.readSettings() }
  }

  configView(): BrowserConfigView {
    const config = this.config()
    return {
      ...this.mergeSettings(),
      agentTools: config.agentTools,
      requireConsent: config.requireConsent,
      ownShortcut: config.ownShortcut,
      defaultProfileId: this.hostDefaultProfileId,
    }
  }

  async status(): Promise<BrowserStatusView> {
    const config = this.configView()
    const host = this.host
    if (host === null) {
      return { state: 'unavailable', protocolVersion: null, capabilities: [], reason: 'desktop_browser_host_unavailable', profiles: [], defaultProfileId: this.hostDefaultProfileId, config }
    }
    const capabilities = typeof host.capabilities === 'function' ? [...host.capabilities()] : []
    if (host.protocolVersion !== BROWSER_HOST_PROTOCOL) {
      return { state: 'unavailable', protocolVersion: host.protocolVersion, capabilities, reason: 'protocol_unsupported', profiles: [], defaultProfileId: this.hostDefaultProfileId, config }
    }
    let hostStatus: BrowserHostStatus
    try {
      hostStatus = await host.getStatus()
    } catch {
      return { state: 'unavailable', protocolVersion: host.protocolVersion, capabilities, reason: 'host_status_failed', profiles: [], defaultProfileId: this.hostDefaultProfileId, config }
    }
    if (hostStatus.state === 'ready' && typeof hostStatus.defaultProfileId === 'string' && hostStatus.defaultProfileId.length > 0) {
      this.hostDefaultProfileId = hostStatus.defaultProfileId
    }
    return {
      state: hostStatus.state === 'ready' ? 'ready' : 'unavailable',
      protocolVersion: hostStatus.protocolVersion ?? host.protocolVersion,
      capabilities: hostStatus.capabilities === undefined ? capabilities : [...hostStatus.capabilities],
      reason: hostStatus.state === 'ready' ? null : (hostStatus.reason ?? 'unavailable'),
      profiles: hostStatus.profiles === undefined ? [] : [...hostStatus.profiles],
      defaultProfileId: hostStatus.defaultProfileId ?? this.hostDefaultProfileId,
      config,
    }
  }

  private recordHistory(page: BrowserPageInfo): void {
    if (!page.url.startsWith('http://') && !page.url.startsWith('https://')) return
    if (this.observedPageHistory.get(page.pageId) === page.url) return
    this.observedPageHistory.set(page.pageId, page.url)
    if (!this.mergeSettings().historyEnabled) return
    this.store.addHistory({ profileId: page.profileId, scope: page.scope, url: page.url, title: page.title, visitedAt: this.now() })
  }

  listHistory(raw: unknown): { entries: ReturnType<BrowserStore['listHistory']> } {
    const args = parseWith(rpcHistoryListArgs, raw, 'history list request')
    return { entries: this.store.listHistory(args.profileId ?? this.hostDefaultProfileId, args.scope, args.limit ?? 200) }
  }

  clearHistory(raw: unknown): { cleared: boolean } {
    const args = parseWith(rpcHistoryClearArgs, raw, 'history clear request')
    this.store.clearHistory(args.profileId ?? this.hostDefaultProfileId)
    return { cleared: true }
  }

  /** Persist history entries returned by Desktop Host dataImport.run into the plugin store. */
  private storeDataImportResult(result: unknown): Record<string, unknown> {
    const record = typeof result === 'object' && result !== null && !Array.isArray(result) ? result as Record<string, unknown> : {}
    const rawEntries = Array.isArray(record.entries) ? record.entries : []
    let stored = 0
    for (const item of rawEntries.slice(0, BROWSER_LIMITS.importEntries)) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
      const entry = item as Record<string, unknown>
      const url = typeof entry.url === 'string' ? entry.url.trim().slice(0, 2_048) : ''
      if (!url.startsWith('http://') && !url.startsWith('https://')) continue
      const title = typeof entry.title === 'string' ? entry.title.slice(0, 1_024) : ''
      const visitedAt = typeof entry.visitedAt === 'number' && Number.isFinite(entry.visitedAt) && entry.visitedAt > 0 ? Math.trunc(entry.visitedAt) : this.now()
      this.store.addHistory({ profileId: this.hostDefaultProfileId, scope: 'data-import', url, title, visitedAt })
      stored += 1
    }
    const { entries: _entries, ...summary } = record
    return { ...summary, stored: { history: stored } }
  }

  /** Owner UI viewport preset switch; delegates to the same Host emulation API as browser_env. */
  async viewport(raw: unknown): Promise<unknown> {
    const args = parseWith(rpcViewportArgs, raw, 'viewport request')
    const host = this.requireHost()
    const request = args.preset === 'desktop'
      ? { action: 'setViewport' as const, pageId: args.pageId, width: 1280, height: 900, scale: 1, mobile: false, reset: true }
      : { action: 'setDevice' as const, pageId: args.pageId, name: args.preset }
    return await host.env(args.pageId, request)
  }

  // ── settings, identity, profiles, P2 domains ─────────────────────────────

  async getSettings(): Promise<BrowserConfigView> {
    return this.configView()
  }

  async updateSettings(raw: unknown): Promise<BrowserConfigView> {
    const { patch } = parseWith(rpcSettingsSetArgs, raw, 'settings')
    const clean: Partial<BrowserSettings> = {}
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) (clean as Record<string, unknown>)[key] = value
    }
    this.store.writeSettings(clean)
    this.syncMemoryPolicy()
    return this.configView()
  }

  async identity(raw: unknown): Promise<{ mode: BrowserIdentityMode }> {
    const args = parseWith(rpcIdentityArgs, raw, 'identity request')
    if (args.action === 'get') {
      if (this.host?.identity !== undefined) {
        const mode = await this.host.identity.get()
        return { mode }
      }
      return { mode: this.mergeSettings().browserIdentity }
    }
    const mode = args.mode
    if (mode === undefined) throw new BrowserError('browser_invalid_request', 'identity set requires mode native or clean.')
    if (this.host?.identity === undefined) {
      throw new BrowserError('browser_capability_unavailable', 'Browser identity management is not available on this Desktop bridge.')
    }
    await this.host.identity.set(mode)
    this.store.writeSettings({ browserIdentity: mode })
    return { mode }
  }

  async profiles(raw: unknown): Promise<unknown> {
    const args = parseWith(rpcProfilesArgs, raw, 'profiles request')
    const host = this.requireHost()
    const api = host.profiles
    if (api === undefined) throw new BrowserError('browser_capability_unavailable', 'Browser profile management is not available on this Desktop bridge.')
    switch (args.action) {
      case 'list': return { profiles: [...await api.list()] }
      case 'create': {
        if (args.label === undefined) throw new BrowserError('browser_invalid_request', 'A profile label is required.')
        return { profile: await api.create({ label: args.label, scope: args.scope ?? 'isolated' }) }
      }
      case 'delete': {
        if (args.profileId === undefined) throw new BrowserError('browser_invalid_request', 'A profileId is required.')
        await api.delete(args.profileId)
        return { deleted: args.profileId }
      }
      case 'setDefault': {
        await api.setDefault(args.profileId ?? null)
        this.hostDefaultProfileId = args.profileId ?? 'default'
        return { defaultProfileId: args.profileId ?? null }
      }
      default: throw new BrowserError('browser_invalid_request', 'Unknown profiles action.')
    }
  }

  async domain(domain: unknown, action: unknown, payload: unknown): Promise<unknown> {
    const host = this.requireHost()
    const domainName = typeof domain === 'string' ? domain : ''
    const actionName = typeof action === 'string' ? action : ''
    const body = typeof payload === 'object' && payload !== null && !Array.isArray(payload) ? payload as Record<string, unknown> : {}
    if (domainName === 'cookies') {
      const api = host.cookies
      if (api === undefined) throw new BrowserError('browser_capability_unavailable', 'Browser cookie import is not available on this Desktop bridge.')
      if (actionName === 'sources') return api.sources()
      if (actionName === 'import') return api.import(body)
      if (actionName === 'refresh') return api.refresh(body)
      if (actionName === 'clear') return api.clear(body)
      throw new BrowserError('browser_invalid_request', 'Unknown cookies action.')
    }
    if (domainName === 'dataImport') {
      const api = host.dataImport
      if (api === undefined) throw new BrowserError('browser_capability_unavailable', 'Browser data import is not available on this Desktop bridge.')
      if (actionName === 'detect') {
        if (typeof api.detect !== 'function') throw new BrowserError('browser_capability_unavailable', 'Browser data source detection is not available on this Desktop bridge.')
        return api.detect()
      }
      if (actionName === 'run') {
        if (typeof api.run !== 'function') throw new BrowserError('browser_capability_unavailable', 'Browser data import is not available on this Desktop bridge.')
        return this.storeDataImportResult(await api.run(body))
      }
      throw new BrowserError('browser_invalid_request', 'Unknown dataImport action.')
    }
    if (domainName === 'extensions') {
      const api = host.extensions
      if (api === undefined) throw new BrowserError('browser_capability_unavailable', 'Browser extensions are not available on this Desktop bridge.')
      if (actionName === 'list') return api.list()
      if (actionName === 'reload') {
        const id = typeof body.id === 'string' ? body.id : ''
        if (id.length === 0) throw new BrowserError('browser_invalid_request', 'An extension id is required.')
        return api.reload({ id })
      }
      if (actionName === 'setEnabled') {
        const id = typeof body.id === 'string' ? body.id : ''
        if (id.length === 0 || typeof body.enabled !== 'boolean') throw new BrowserError('browser_invalid_request', 'Extension id and enabled boolean are required.')
        return api.setEnabled({ id, enabled: body.enabled })
      }
      if (actionName === 'add') {
        const path = typeof body.path === 'string' ? body.path.trim() : ''
        if (path.length === 0) throw new BrowserError('browser_invalid_request', 'An unpacked extension directory path is required.')
        if (typeof api.add !== 'function') throw new BrowserError('browser_capability_unavailable', 'Adding unpacked browser extensions is not available on this Desktop bridge.')
        return api.add({ path })
      }
      if (actionName === 'remove') {
        const id = typeof body.id === 'string' ? body.id : ''
        if (id.length === 0) throw new BrowserError('browser_invalid_request', 'An extension id is required.')
        if (typeof api.remove !== 'function') throw new BrowserError('browser_capability_unavailable', 'Removing browser extensions is not available on this Desktop bridge.')
        return api.remove({ id })
      }
      throw new BrowserError('browser_invalid_request', 'Unknown extensions action.')
    }
    if (domainName === 'passwords') {
      const api = host.passwords
      if (api === undefined) throw new BrowserError('browser_capability_unavailable', 'The browser password vault is not available on this Desktop bridge.')
      if (actionName === 'status') return api.status()
      if (actionName === 'list') return api.list()
      if (actionName === 'import') return api.import(body)
      if (actionName === 'remove') {
        const id = typeof body.id === 'string' ? body.id : ''
        if (id.length === 0) throw new BrowserError('browser_invalid_request', 'A password entry id is required.')
        return api.remove({ id })
      }
      throw new BrowserError('browser_invalid_request', 'Unknown passwords action.')
    }
    throw new BrowserError('browser_invalid_request', 'Unknown browser domain.')
  }

  // ── grants (owner UI RPC) ────────────────────────────────────────────────

  listGrants(raw: unknown): { grants: BrowserGrant[] } {
    const args = parseWith(rpcGrantListArgs, raw, 'grant list request')
    return { grants: this.grants.list(args.sessionId) }
  }

  async setGrant(raw: unknown): Promise<BrowserGrant> {
    const args = parseWith(rpcGrantSetArgs, raw, 'grant set request')
    this.grants.assertKnownLevel(args.level)
    const scope = await this.resolveScope(args.sessionId)
    const page = await this.pageForScope(scope, args.pageId)
    const origin = originOf(page.url)
    return this.grants.set(args.sessionId, args.pageId, args.level, origin)
  }

  revokeGrant(raw: unknown): { revoked: boolean } {
    const args = parseWith(rpcGrantRevokeArgs, raw, 'grant revoke request')
    const level = parseWith(grantLevelSchema, 'observe', 'grant level') // validates the shared schema stays loadable
    void level
    return { revoked: this.grants.revoke(args.sessionId, args.pageId) }
  }

  // ── annotations ──────────────────────────────────────────────────────────

  listAnnotations(raw: unknown): { annotations: BrowserAnnotation[] } {
    const args = parseWith(rpcAnnotationListArgs, raw, 'annotation list request')
    return { annotations: this.store.listAnnotations(args.sessionId, args.pageId) }
  }

  async addAnnotation(raw: unknown): Promise<BrowserAnnotation> {
    const args = parseWith(rpcAnnotationAddArgs, raw, 'annotation add request')
    const scope = await this.resolveScope(args.sessionId)
    if (this.host !== null) await this.pageForScope(scope, args.pageId)
    const input = validateAnnotationInput({
      sessionId: args.sessionId,
      pageId: args.pageId,
      pageUrl: args.pageUrl,
      ...(args.pageTitle === undefined ? {} : { pageTitle: args.pageTitle }),
      note: args.note,
      anchor: args.anchor === undefined ? null : args.anchor,
      screenshotPath: args.screenshotPath === undefined ? null : args.screenshotPath,
      styleEvidence: args.styleEvidence === undefined ? null : args.styleEvidence,
    })
    return this.store.addAnnotation(input, `ann-${this.newId()}`, this.now())
  }

  updateAnnotation(raw: unknown): BrowserAnnotation {
    const args = parseWith(rpcAnnotationUpdateArgs, raw, 'annotation update request')
    const existing = this.store.getAnnotation(args.id)
    if (existing === null) throw new BrowserError('browser_invalid_request', 'Unknown annotation id.')
    if (args.note !== undefined && (args.note.trim().length === 0 || args.note.length > BROWSER_LIMITS.noteChars)) {
      throw new BrowserError('browser_invalid_request', `The annotation note must be 1..${BROWSER_LIMITS.noteChars} characters.`)
    }
    const patch: BrowserAnnotationPatch = {
      ...(args.note === undefined ? {} : { note: args.note }),
      ...(args.anchor === undefined ? {} : { anchor: args.anchor === null ? null : normalizeAnnotationAnchor(args.anchor) }),
      ...(args.screenshotPath === undefined ? {} : { screenshotPath: args.screenshotPath }),
      ...(args.styleEvidence === undefined ? {} : { styleEvidence: args.styleEvidence }),
      ...(args.state === undefined ? {} : { state: args.state }),
    }
    const updated = this.store.updateAnnotation(args.id, { ...patch, updatedAt: this.now() })
    if (updated === null) throw new BrowserError('browser_invalid_request', 'Unknown annotation id.')
    return updated
  }

  removeAnnotation(raw: unknown): { removed: boolean } {
    const args = parseWith(rpcAnnotationIdArgs, raw, 'annotation remove request')
    if (!this.store.removeAnnotation(args.id)) throw new BrowserError('browser_invalid_request', 'Unknown annotation id.')
    return { removed: true }
  }

  async deliverAnnotations(raw: unknown, signal: AbortSignal): Promise<{ annotations: BrowserAnnotation[] }> {
    const args = parseWith(rpcAnnotationDeliverArgs, raw, 'annotation delivery request')
    const records: BrowserAnnotation[] = []
    for (const id of args.ids) {
      const record = this.store.getAnnotation(id)
      if (record === null || record.sessionId !== args.sessionId) throw new BrowserError('browser_invalid_request', 'Unknown annotation id for this Session.')
      if (record.deliveredAt !== null) continue
      records.push(record)
    }
    if (records.length === 0) return { annotations: [] }
    if (this.options.deliverAnnotations === undefined) {
      throw new BrowserError('browser_capability_unavailable', 'Annotation delivery to a Session is not connected in this Host.')
    }
    await this.options.deliverAnnotations({ sessionId: args.sessionId, annotations: records, signal })
    const updated = this.store.markAnnotationsDelivered(records.map(record => record.id), this.now())
    return { annotations: updated }
  }

  async sendDrawing(raw: unknown, signal: AbortSignal): Promise<{ sent: boolean }> {
    const args = parseWith(rpcDrawingSendArgs, raw, 'drawing send request')
    const scope = await this.resolveScope(args.sessionId)
    if (this.host !== null) await this.pageForScope(scope, args.pageId)
    if (this.options.deliverDrawing === undefined) {
      throw new BrowserError('browser_capability_unavailable', 'Screenshot delivery to a Session is not connected in this Host.')
    }
    await this.options.deliverDrawing({
      sessionId: args.sessionId,
      pageUrl: args.pageUrl,
      pageTitle: args.pageTitle ?? '',
      screenshotPath: args.screenshotPath,
      signal,
    })
    return { sent: true }
  }

  // ── agent tools ──────────────────────────────────────────────────────────

  async tabs(context: BrowserToolCallContext, raw: unknown): Promise<unknown> {
    const args = parseWith(tabsArgsSchema, raw, 'tabs arguments')
    const host = this.requireHost()
    const scope = await this.resolveScope(context.sessionId)
    if (args.action === 'list') {
      const pages = await host.listPages(scope)
      const grants = new Map(this.grants.list(context.sessionId).map(grant => [grant.pageId, grant]))
      return {
        pages: pages.filter(page => grants.has(page.pageId)).map(page => pageView(page, grants.get(page.pageId))),
        notice: UNTRUSTED_PAGE_NOTICE,
      }
    }
    if (args.action === 'open') {
      const url = normalizeBrowserUrl(args.url, this.options.applicationOrigin === undefined ? {} : { applicationOrigin: this.options.applicationOrigin })
      if (this.config().requireConsent && !this.grants.isOpenAllowed(context.sessionId)) {
        const outcome = await context.requestApproval('Allow the agent to open browser pages in this Session?')
        if (outcome !== 'allowed-once') throw new BrowserError('browser_consent_required', 'The user did not allow the agent to open browser pages.', { outcome })
        this.grants.allowOpen(context.sessionId)
      } else if (!this.config().requireConsent) {
        this.grants.allowOpen(context.sessionId)
      }
      const page = await host.createPage({ scope, profileId: this.hostDefaultProfileId, url, ownerSessionId: context.sessionId, agentOwned: true })
      this.grants.set(context.sessionId, page.pageId, 'interact', originOf(page.url))
      this.recordHistory(page)
      return { page: pageView(page, this.grants.get(context.sessionId, page.pageId)), notice: UNTRUSTED_PAGE_NOTICE }
    }
    if (args.action === 'close') {
      const page = await this.pageForScope(scope, args.pageId)
      const grant = this.grants.get(context.sessionId, args.pageId)
      if (!page.agentOwned && grant === undefined) throw new BrowserError('browser_page_not_granted', 'This browser page is not owned by or granted to this Session.', { pageId: page.pageId })
      await host.closePage(page.pageId)
      this.grants.revokePage(page.pageId)
      return { closed: true, pageId: page.pageId }
    }
    if (args.pageId !== undefined) {
      const { page, grant } = await this.authorizeObserve(context.sessionId, args.pageId)
      return { page: pageView(page, grant) }
    }
    const grants = this.grants.list(context.sessionId)
    const pages = await host.listPages(scope)
    for (const grant of grants) {
      const page = pages.find(item => item.pageId === grant.pageId)
      if (page !== undefined) return { page: pageView(page, grant) }
    }
    return { page: null }
  }

  async read(context: BrowserToolCallContext, raw: unknown): Promise<unknown> {
    const args = parseWith(readArgsSchema, raw, 'read arguments')
    if (args.action === 'annotations') {
      await this.authorizeObserve(context.sessionId, args.pageId)
      const annotations = this.store.listAnnotations(context.sessionId, args.pageId).filter(record => record.deliveredAt === null).map(annotationForModel)
      return { annotations, notice: UNTRUSTED_PAGE_NOTICE }
    }
    await this.authorizeObserve(context.sessionId, args.pageId)
    const host = this.requireHost()
    switch (args.action) {
      case 'snapshot': {
        const hostRequest: BrowserReadRequest = {
          action: 'snapshot',
          options: {
            ...(args.interactive === undefined ? {} : { interactive: args.interactive }),
            ...(args.selector === undefined ? {} : { selector: args.selector }),
            ...(args.depth === undefined ? {} : { depth: args.depth }),
            ...(args.compact === undefined ? {} : { compact: args.compact }),
            ...(args.urls === undefined ? {} : { urls: args.urls }),
            ...(args.delta === undefined ? {} : { delta: args.delta }),
          },
        }
        const result = await host.read(args.pageId, hostRequest) as { pageId: string; revision: number; url: string; title: string; snapshot: string; truncated: boolean }
        if (typeof result?.snapshot !== 'string') throw new BrowserError('browser_internal_error', 'The Desktop browser host returned an invalid snapshot.')
        const truncated = truncateSnapshotText(result.snapshot, BROWSER_LIMITS.snapshotChars)
        return {
          pageId: result.pageId,
          revision: result.revision,
          url: result.url,
          title: result.title,
          snapshot: truncated.text,
          truncated: result.truncated || truncated.truncated,
          notice: UNTRUSTED_PAGE_NOTICE,
        }
      }
      case 'find': {
        const result = await host.read(args.pageId, { action: 'find', locator: args.locator, value: args.value })
        return { result, notice: UNTRUSTED_PAGE_NOTICE }
      }
      case 'get': {
        const result = await host.read(args.pageId, { action: 'get', what: args.what, ...(args.element === undefined ? {} : { element: args.element }), ...(args.selector === undefined ? {} : { selector: args.selector }) })
        return { result, notice: UNTRUSTED_PAGE_NOTICE }
      }
      case 'is': {
        const result = await host.read(args.pageId, { action: 'is', what: args.what, ...(args.element === undefined ? {} : { element: args.element }), ...(args.selector === undefined ? {} : { selector: args.selector }) })
        return { result, notice: UNTRUSTED_PAGE_NOTICE }
      }
      case 'console': {
        const result = await host.read(args.pageId, { action: 'console', ...(args.limit === undefined ? {} : { limit: args.limit }) })
        return { result, notice: UNTRUSTED_PAGE_NOTICE }
      }
      case 'network': {
        const result = await host.read(args.pageId, { action: 'network', ...(args.limit === undefined ? {} : { limit: args.limit }) })
        return { result, notice: UNTRUSTED_PAGE_NOTICE }
      }
      case 'screenshot': {
        const result = await host.read(args.pageId, { action: 'screenshot', ...(args.format === undefined ? {} : { format: args.format }), ...(args.selector === undefined ? {} : { selector: args.selector }) })
        return { result, notice: UNTRUSTED_PAGE_NOTICE }
      }
      case 'fullScreenshot': {
        const result = await host.read(args.pageId, { action: 'fullScreenshot', ...(args.format === undefined ? {} : { format: args.format }) })
        return { result, notice: UNTRUSTED_PAGE_NOTICE }
      }
      case 'pdf': {
        const result = await host.read(args.pageId, { action: 'pdf', ...(args.path === undefined ? {} : { path: args.path }) })
        return { result, notice: UNTRUSTED_PAGE_NOTICE }
      }
      default: throw new BrowserError('browser_invalid_request', 'Unknown browser read action.')
    }
  }

  async act(context: BrowserToolCallContext, raw: unknown): Promise<unknown> {
    const args = parseWith(actArgsSchema, raw, 'act arguments')
    assertActRequirements(args)
    await this.authorizeInteract(context, args.pageId, `Allow the agent to interact with browser page ${args.pageId}?`)
    const host = this.requireHost()
    const request = {
      action: args.action,
      ...(args.element === undefined ? {} : { element: args.element }),
      ...(args.selector === undefined ? {} : { selector: args.selector }),
      ...(args.value === undefined ? {} : { value: args.value }),
      ...(args.text === undefined ? {} : { text: args.text }),
      ...(args.key === undefined ? {} : { key: args.key }),
      ...(args.from === undefined ? {} : { from: args.from }),
      ...(args.to === undefined ? {} : { to: args.to }),
      ...(args.x === undefined ? {} : { x: args.x }),
      ...(args.y === undefined ? {} : { y: args.y }),
      ...(args.deltaX === undefined ? {} : { deltaX: args.deltaX }),
      ...(args.deltaY === undefined ? {} : { deltaY: args.deltaY }),
      ...(args.direction === undefined ? {} : { direction: args.direction }),
      ...(args.amount === undefined ? {} : { amount: args.amount }),
    }
    const result = await host.act(args.pageId, request)
    return { ...result, notice: UNTRUSTED_PAGE_NOTICE }
  }

  async navigate(context: BrowserToolCallContext, raw: unknown): Promise<unknown> {
    const args = parseWith(navigateArgsSchema, raw, 'navigate arguments')
    if (args.action === 'goto' && args.url === undefined) throw new BrowserError('browser_invalid_request', 'goto requires url.')
    const { page } = await this.authorizeInteract(context, args.pageId, `Allow the agent to navigate browser page ${args.pageId}?`)
    this.assertExpectedUrl(page, args.expectUrl)
    const host = this.requireHost()
    const url = args.action === 'goto' && args.url !== undefined
      ? normalizeBrowserUrl(args.url, this.options.applicationOrigin === undefined ? {} : { applicationOrigin: this.options.applicationOrigin })
      : undefined
    const oldOrigin = originOf(page.url)
    const action = {
      kind: args.action,
      ...(url === undefined ? {} : { url }),
      ...(args.ignoreCache === undefined ? {} : { ignoreCache: args.ignoreCache }),
    }
    const result = await host.navigate(args.pageId, action)
    if (args.action !== 'stop') {
      await this.markPageAnnotationsStale(context.sessionId, args.pageId)
      const latest = await host.getPage(args.pageId)
      if (latest !== null) this.recordHistory(latest)
      else this.recordHistory({ ...page, url: result.url, title: result.title })
    }
    if (result.url !== undefined && result.url !== page.url) {
      const nextOrigin = originOf(result.url)
      if (nextOrigin !== oldOrigin) {
        const grant = this.grants.get(context.sessionId, args.pageId)
        if (grant !== undefined && grant.level === 'interact') this.grants.set(context.sessionId, args.pageId, 'observe', nextOrigin)
      }
    }
    return { ...result, notice: UNTRUSTED_PAGE_NOTICE }
  }

  async wait(context: BrowserToolCallContext, raw: unknown): Promise<unknown> {
    const args = parseWith(waitArgsSchema, raw, 'wait arguments')
    const condition = parseWaitCondition(args)
    await this.authorizeInteract(context, args.pageId, `Allow the agent to wait on and observe browser page ${args.pageId}?`)
    const host = this.requireHost()
    const result = await host.wait(args.pageId, {
      condition: condition.condition,
      value: condition.value,
      ...(args.timeoutMs === undefined ? {} : { timeoutMs: args.timeoutMs }),
    })
    return { ...result, notice: UNTRUSTED_PAGE_NOTICE }
  }

  async dialog(context: BrowserToolCallContext, raw: unknown): Promise<unknown> {
    const args = parseWith(dialogArgsSchema, raw, 'dialog arguments')
    await this.authorizeInteract(context, args.pageId, `Allow the agent to answer browser dialogs on page ${args.pageId}?`)
    const host = this.requireHost()
    const result = await host.dialog(args.pageId, { action: args.action, ...(args.text === undefined ? {} : { text: args.text }) })
    return { result, notice: UNTRUSTED_PAGE_NOTICE }
  }

  async env(context: BrowserToolCallContext, raw: unknown): Promise<unknown> {
    const args = parseWith(envArgsSchema, raw, 'environment arguments')
    await this.authorizeInteract(context, args.pageId, `Allow the agent to change the browser environment on page ${args.pageId}?`)
    const host = this.requireHost()
    const envRequest = Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined)) as unknown as import('../shared/contracts.ts').BrowserEnvRequest
    const result = await host.env(args.pageId, envRequest)
    return { result, notice: UNTRUSTED_PAGE_NOTICE }
  }

  async privileged(context: BrowserToolCallContext, raw: unknown): Promise<unknown> {
    const args = parseWith(privilegedArgsSchema, raw, 'privileged arguments')
    if (args.action === 'upload') {
      for (const file of args.files) {
        if (file.length === 0 || file.length > 1_024 || file.startsWith('/') || file.includes('\\') || file.split('/').some(part => part === '..' || part === '')) {
          throw new BrowserError('browser_upload_denied', 'Upload files must be workspace-relative paths without traversal.')
        }
      }
      if (args.element === undefined && args.selector === undefined) throw new BrowserError('browser_invalid_request', 'upload requires element or selector.')
    }
    const { page } = await this.authorizePrivileged(context, args.pageId, args.action)
    const host = this.requireHost()
    const request = Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined)) as unknown as import('../shared/contracts.ts').BrowserPrivilegedRequest
    const result = await host.privileged(page.pageId, request)
    if (args.action === 'evaluate') {
      const trimmed = trimTo(result, BROWSER_LIMITS.evaluateResultChars)
      return { action: 'evaluate', result: trimmed.result, truncated: trimmed.truncated, notice: UNTRUSTED_PAGE_NOTICE }
    }
    return { result, notice: UNTRUSTED_PAGE_NOTICE }
  }

  // ── RPC dispatcher ───────────────────────────────────────────────────────

  async handleRpc(endpoint: string, payload: unknown, signal: AbortSignal): Promise<{ ok: true; value: unknown } | { ok: false; error: { code: string; message: string; details: Record<string, unknown> } }> {
    try {
      const value = await this.dispatchRpc(endpoint, payload, signal)
      return { ok: true, value }
    } catch (error) {
      const envelope = toBrowserErrorEnvelope(error)
      const code = isBrowserErrorCode(envelope.code) ? envelope.code : 'browser_internal_error'
      return { ok: false, error: { code, message: envelope.message, details: { ...envelope.details } } }
    }
  }

  private async dispatchRpc(endpoint: string, payload: unknown, signal: AbortSignal): Promise<unknown> {
    switch (endpoint) {
      case 'status': return this.status()
      case 'grants.list': return this.listGrants(payload)
      case 'grants.set': return this.setGrant(payload)
      case 'grants.revoke': return this.revokeGrant(payload)
      case 'annotations.list': return this.listAnnotations(payload)
      case 'annotations.add': return this.addAnnotation(payload)
      case 'annotations.update': return this.updateAnnotation(payload)
      case 'annotations.remove': return this.removeAnnotation(payload)
      case 'annotations.markDelivered': return this.deliverAnnotations(payload, signal)
      case 'drawing.send': return this.sendDrawing(payload, signal)
      case 'settings.get': return this.getSettings()
      case 'settings.set': return this.updateSettings(payload)
      case 'history.list': return this.listHistory(payload)
      case 'history.clear': return this.clearHistory(payload)
      case 'viewport': return this.viewport(payload)
      case 'profiles': return this.profiles(payload)
      case 'identity': return this.identity(payload)
      case 'cookies': {
        const args = parseWith(rpcDomainArgs, { domain: 'cookies', ...(typeof payload === 'object' && payload !== null ? payload as Record<string, unknown> : {}) }, 'cookies request')
        return this.domain(args.domain, args.action, args.payload)
      }
      case 'dataImport': {
        const args = parseWith(rpcDomainArgs, { domain: 'dataImport', ...(typeof payload === 'object' && payload !== null ? payload as Record<string, unknown> : {}) }, 'dataImport request')
        return this.domain(args.domain, args.action, args.payload)
      }
      case 'extensions': {
        const args = parseWith(rpcDomainArgs, { domain: 'extensions', ...(typeof payload === 'object' && payload !== null ? payload as Record<string, unknown> : {}) }, 'extensions request')
        return this.domain(args.domain, args.action, args.payload)
      }
      case 'passwords': {
        const args = parseWith(rpcDomainArgs, { domain: 'passwords', ...(typeof payload === 'object' && payload !== null ? payload as Record<string, unknown> : {}) }, 'passwords request')
        return this.domain(args.domain, args.action, args.payload)
      }
      default: throw new BrowserError('browser_invalid_request', `Unknown browser RPC endpoint: ${endpoint}`)
    }
  }
}

export { BROWSER_CAPABILITIES, DEFAULT_BROWSER_SETTINGS }

export type BrowserApprovalCallback = (reason: string) => Promise<BrowserApprovalOutcome>
export type { BrowserAnnotationDelivery, BrowserProfileInfo }
