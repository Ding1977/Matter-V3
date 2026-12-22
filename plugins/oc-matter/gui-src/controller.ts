/**
 * State container and operations for the Matter work-item panel.
 *
 * Reads and writes go through {@link MatterSource}; the controller owns cached
 * state, saved views, optimistic status moves, auto-saving Markdown content,
 * dialogs and cursor polling. Views read `controller.state` and call these
 * methods; every visible transition fires the injected change signal.
 *
 * @module @matter/oc-matter/gui-src/controller
 */

import { MatterError, asMatterError, errorCodeOf, errorMessageOf, isConfigurationError, isConnectionError, isConflictError } from "./errors"
import {
  activeViewOf,
  addCopiedView,
  defaultViewsState,
  emptyFilter,
  filterIssues,
  normalizeViewsState,
  removeView,
  renameView,
  withView,
  type IssueFilter,
  type IssueGroupBy,
  type IssueSortBy,
  type IssueViewConfig,
  type IssueViewMode,
  type ViewsStoreState,
} from "./domain/issue-view"
import type { MatterSource } from "./source"
import type {
  CreateIssueRequest,
  DocumentDto,
  EventFrameDto,
  InviteCreatedDto,
  InviteDto,
  IssueDetailDto,
  IssueDto,
  IssueFieldsPatch,
  IssueLinkDto,
  IssueReferencesDto,
  MemberDto,
  PersonalTokenDto,
  WhoAmIDto,
  WorkspaceDto,
  ProjectDto,
  SystemStatusDto,
  SystemTestDto,
} from "./types"

/** Stable failure snapshot stored in UI state. */
export interface FailureInfo {
  readonly code: string
  readonly message: string
}

/** Store value shape used by the controller. */
export interface StoreValueLike<T> {
  Get(): T
  Set(value: T): void
  Version(): number
}

/** Signal connection returned by host signals. */
export interface EditorSignalLike<T> {
  Connect(callback: (value: T) => void): unknown
}

/** Minimal host Editor surface the controller needs. */
export interface EditorLike {
  Text(): string
  SetText(text: string): void
  Version(): number
  Focus?(): void
  readonly Changed: EditorSignalLike<string>
  readonly Submitted: EditorSignalLike<string>
  readonly FocusChanged: EditorSignalLike<boolean>
  readonly KeyPressed: EditorSignalLike<string>
}

/** Minimal host Dialog service used for prompts and confirms. */
export interface DialogLike {
  Open(id: string, data?: Record<string, unknown>): void
  Close(): void
  ConfirmAsync(opts: {
    title: string
    body?: string
    confirmLabel?: string
    cancelLabel?: string
    destructive?: boolean
  }): Promise<boolean>
  PromptAsync(opts: {
    title: string
    body?: string
    initial?: string
    placeholder?: string
    confirmLabel?: string
    cancelLabel?: string
  }): Promise<string | null>
}

/** Minimal host Toast service. */
export interface ToastLike {
  Success(title: string, description?: string): void
  Error(title: string, description?: string): void
}

/** Minimal host Layout service. */
export interface LayoutLike {
  OpenSettings(pageId?: string): void
}

/** Minimal host System service. */
export interface SystemLike {
  RandomId(): string
  Now(): number
  OpenExternal(url: string): void
}

/** Translate callback bound to host I18n. */
export type Translate = (key: string, args?: Record<string, unknown>) => string

/** Provider of editor handles created once per window setup. */
export interface EditorSet {
  readonly title: EditorLike
  readonly content: EditorLike
  readonly search: EditorLike
  readonly closeReason: EditorLike
  readonly createTitle: EditorLike
  readonly createDescription: EditorLike
  readonly createLabels: EditorLike
  readonly createDueDate: EditorLike
}

/** Injected controller dependencies; tests provide plain fakes. */
export interface ControllerDeps {
  readonly source: MatterSource
  readonly editors: EditorSet
  readonly stores: {
    readonly views: StoreValueLike<ViewsStoreState>
    readonly prefs: StoreValueLike<PrefsState>
    readonly recent: StoreValueLike<RecentState>
    readonly eventsCursor: StoreValueLike<number>
  }
  readonly dialog: DialogLike
  readonly toast: ToastLike
  readonly layout: LayoutLike
  readonly system: SystemLike
  readonly translate: Translate
  readonly changed: { Fire(): void; Version(): number }
}

/** Persistent UI preferences. */
export interface PrefsState {
  readonly splitWidth: number
  readonly contentPreview: boolean
}

/** Recently opened issues. */
export interface RecentState {
  readonly issueIds: readonly string[]
}

/** Normalize persisted preferences. */
export function normalizePrefs(value: unknown): PrefsState {
  const record = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
  const width = typeof record["splitWidth"] === "number" && Number.isFinite(record["splitWidth"]) ? record["splitWidth"] : 320
  return {
    splitWidth: Math.max(240, Math.min(640, Math.round(width))),
    contentPreview: record["contentPreview"] === true,
  }
}

/** Normalize the persisted recent list. */
export function normalizeRecent(value: unknown): RecentState {
  const record = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
  const ids = Array.isArray(record["issueIds"]) ? record["issueIds"].filter((id): id is string => typeof id === "string") : []
  return { issueIds: ids.slice(0, 12) }
}

/** List load state. */
export interface IssuesState {
  status: "idle" | "loading" | "ready" | "error"
  items: readonly IssueDto[]
  failure?: FailureInfo
}

/** One detail session state. */
export interface DetailState {
  readonly issueId: string
  status: "loading" | "ready" | "error"
  detail?: IssueDetailDto
  failure?: FailureInfo
  editor?: { readonly md: string; readonly blocksJson: string; readonly contentRev: number }
  editorLoading: boolean
  editorFailure?: FailureInfo
  references?: IssueReferencesDto
  referencesLoading: boolean
  referencesFailure?: FailureInfo
  opError?: FailureInfo
}

/** Create-issue dialog state. */
export interface CreateState {
  issueType: string
  priority: string
  more: boolean
  busy: boolean
  error?: FailureInfo
}

/** Link-document dialog state. */
export interface LinkDialogState {
  issueId: string
  issueTitle: string
  preferredRole: string
  documentId: string
  role: string
  busy: boolean
  error?: FailureInfo
}

/** Close-gate dialog state. */
export interface CloseGateState {
  issueId: string
  issueTitle: string
  baseRev: number
  busy: boolean
  error?: FailureInfo
}

/** Documents list cache. */
export interface DocumentsState {
  status: "idle" | "loading" | "ready" | "error"
  items: readonly DocumentDto[]
  failure?: FailureInfo
}

/** Projects list cache. */
export interface ProjectsState {
  status: "idle" | "loading" | "ready" | "error"
  items: readonly ProjectDto[]
  failure?: FailureInfo
}

/** System and test connection status. */
export interface SystemState {
  status?: SystemStatusDto
  statusFailure?: FailureInfo
  testing: boolean
  testResult?: { readonly ok: true; readonly value: SystemTestDto } | { readonly ok: false; readonly failure: FailureInfo }
}

/** Identity management state: members, pending invites and personal tokens. */
export interface MembersState {
  status: "idle" | "loading" | "ready" | "error"
  members: readonly MemberDto[]
  invites: readonly InviteDto[]
  tokens: readonly PersonalTokenDto[]
  me?: WhoAmIDto
  workspace?: WorkspaceDto
  failure?: FailureInfo
}

/** One-time secret shown after creating an invitation or token. */
export interface MembersSecret {
  readonly kind: "invite" | "token"
  readonly text: string
}

/** Complete panel state read by views. */
export interface MatterUiState {
  views: ViewsStoreState
  prefs: PrefsState
  selectedIssueId: string | null
  detail: DetailState | null
  issues: IssuesState
  collapsedGroups: Record<string, boolean>
  connection: FailureInfo | null
  editingTitle: boolean
  editingContent: boolean
  contentPreview: boolean
  contentDirty: boolean
  contentSaving: "idle" | "saving" | "saved" | "error"
  contentError?: FailureInfo
  create: CreateState
  linkDialog: LinkDialogState | null
  closeGate: CloseGateState | null
  documents: DocumentsState
  projects: ProjectsState
  system: SystemState
  members: MembersState
  membersSecret?: MembersSecret
}

/** Map a failure code to the locale key describing it. */
export function errorTextKey(code: string): string {
  if (code === "matter/not-configured") return "error.notConfigured"
  if (code === "remote-access/denied") return "error.denied"
  if (code === "matter/unauthorized" || code === "identity/unauthorized") return "error.unauthorized"
  if (code === "matter/unreachable" || isConnectionError({ code } as { code: string }) || code === "http/transport-failed") return "error.unreachable"
  if (code === "matter/invalid-response") return "error.invalidResponse"
  if (code === "matter/rpc-unavailable") return "error.rpcUnavailable"
  if (code === "http/invalid-request") return "error.invalidRequest"
  if (code.endsWith("/not-found")) return "error.notFound"
  if (code.endsWith("/conflict")) return "error.conflict"
  return "error.generic"
}

/** Translate one failure to a user-facing message. */
export function failureText(translate: Translate, failure: FailureInfo | undefined, fallbackMessage = ""): string {
  if (failure === undefined) return fallbackMessage
  if (failure.code === "local/validation") return failure.message || fallbackMessage
  const key = errorTextKey(failure.code)
  const translated = translate(key)
  if (key === "error.generic") return failure.message !== "" ? failure.message : translated
  return translated === key ? failure.message || fallbackMessage || translated : translated
}

function toFailure(error: unknown): FailureInfo {
  if (typeof error === "object" && error !== null) {
    const record = error as { readonly code?: unknown; readonly message?: unknown }
    if (typeof record.code === "string" && typeof record.message === "string") {
      return { code: record.code, message: record.message }
    }
  }
  const matterError = asMatterError(error)
  return { code: matterError.code, message: matterError.message }
}

function splitList(text: string): string[] {
  return [...new Set(text.split(/[,，\n]/).map(item => item.trim()).filter(item => item !== ""))]
}

function mergeListItem(issues: readonly IssueDto[], updated: IssueDto): IssueDto[] {
  const index = issues.findIndex(issue => issue.id === updated.id)
  if (index === -1) return [updated, ...issues]
  const copy = [...issues]
  copy[index] = updated
  return copy
}

function sortLabelText(link: IssueLinkDto): string {
  return `${link.documentId}:${link.role}`
}

/** UI controller for the work-item panel. */
export class MatterController {
  readonly state: MatterUiState
  panelVisible = false
  private detailAttempt = 0
  private suppressSearch = false
  private suppressContent = false
  private contentTimer: ReturnType<typeof setTimeout> | undefined
  private saveContentPromise: Promise<void> | undefined
  private polling = false
  private disposed = false
  private readonly connections: Array<{ Disconnect?(): void }> = []

  constructor(private readonly deps: ControllerDeps) {
    const views = normalizeViewsState(deps.stores.views.Get())
    const prefs = normalizePrefs(deps.stores.prefs.Get())
    this.state = {
      views,
      prefs,
      selectedIssueId: null,
      detail: null,
      issues: { status: "idle", items: [] },
      collapsedGroups: {},
      connection: null,
      editingTitle: false,
      editingContent: false,
      contentPreview: prefs.contentPreview,
      contentDirty: false,
      contentSaving: "idle",
      create: { issueType: "task", priority: "", more: false, busy: false },
      linkDialog: null,
      closeGate: null,
      documents: { status: "idle", items: [] },
      projects: { status: "idle", items: [] },
      system: { testing: false },
      members: { status: "idle", members: [], invites: [], tokens: [] },
    }
    this.bindEditors()
    this.bindStores()
  }

  /** Stop timers and editor subscriptions. */
  dispose(): void {
    this.disposed = true
    if (this.contentTimer !== undefined) clearTimeout(this.contentTimer)
    this.contentTimer = undefined
    for (const connection of this.connections) connection.Disconnect?.()
    this.connections.length = 0
  }

  /** Read the active saved view. */
  activeView(): IssueViewConfig {
    return activeViewOf(this.state.views)
  }

  /** Host editor handles created once per setup. */
  get editors(): EditorSet {
    return this.deps.editors
  }

  /** Monotonic version of the change signal for memo keys. */
  version(): number {
    return this.deps.changed.Version()
  }

  /** Fire a redraw unless disposed. */
  private touch(): void {
    if (!this.disposed) this.deps.changed.Fire()
  }

  /** Attach to persistent stores so another window's edits apply here too. */
  private bindStores(): void {
    const viewsChanged = (value: ViewsStoreState) => {
      this.state.views = normalizeViewsState(value)
      this.syncSearchEditor()
      this.touch()
    }
    const prefsChanged = (value: PrefsState) => {
      this.state.prefs = normalizePrefs(value)
      this.state.contentPreview = this.state.prefs.contentPreview
      this.touch()
    }
    const connections = (this.deps.stores.views as unknown as { Changed?: EditorSignalLike<ViewsStoreState> }).Changed
    if (connections !== undefined) {
      const handle = connections.Connect(viewsChanged)
      if (handle !== undefined) this.connections.push(handle as { Disconnect?(): void })
    }
    const prefsSignals = (this.deps.stores.prefs as unknown as { Changed?: EditorSignalLike<PrefsState> }).Changed
    if (prefsSignals !== undefined) {
      const handle = prefsSignals.Connect(prefsChanged)
      if (handle !== undefined) this.connections.push(handle as { Disconnect?(): void })
    }
    this.syncSearchEditor()
  }

  /** Subscribe to editor input signals and schedule content saves. */
  private bindEditors(): void {
    const editors = this.deps.editors
    this.connections.push(editors.content.Changed.Connect(text => this.onContentEdited(text)) as { Disconnect?(): void })
    this.connections.push(editors.content.FocusChanged.Connect(focused => {
      if (!focused) void this.flushContentSave()
    }) as { Disconnect?(): void })
    this.connections.push(editors.search.Changed.Connect(text => this.onSearchEdited(text)) as { Disconnect?(): void })
    this.connections.push(editors.title.Submitted.Connect(() => {
      if (this.state.editingTitle) void this.saveTitleEdit()
    }) as { Disconnect?(): void })
    this.connections.push(editors.title.KeyPressed.Connect(key => {
      if (key === "Escape" && this.state.editingTitle) {
        this.cancelTitleEdit()
        return false
      }
      return undefined
    }) as { Disconnect?(): void })
  }

  // ---- saved views and filters ----

  private saveViews(next: ViewsStoreState): void {
    this.state.views = next
    this.deps.stores.views.Set(next)
    this.syncSearchEditor()
    this.touch()
  }

  private syncSearchEditor(): void {
    const query = this.activeView().filters.query
    if (this.deps.editors.search.Text() === query) return
    this.suppressSearch = true
    this.deps.editors.search.SetText(query)
    this.suppressSearch = false
  }

  private onSearchEdited(text: string): void {
    if (this.suppressSearch) return
    const view = this.activeView()
    if (view.filters.query === text) return
    this.patchActiveFilters({ query: text }, false)
  }

  setActiveView(id: string): void {
    if (!this.state.views.views.some(view => view.id === id)) return
    this.saveViews({ ...this.state.views, activeId: id })
  }

  patchActiveView(patch: Partial<Pick<IssueViewConfig, "mode" | "groupBy" | "sortBy" | "showCompleted" | "compact">>): void {
    const view = { ...this.activeView(), ...patch }
    this.saveViews(withView(this.state.views, view))
  }

  setViewMode(mode: IssueViewMode): void {
    this.patchActiveView({ mode })
  }

  setGroupBy(groupBy: IssueGroupBy): void {
    this.patchActiveView({ groupBy })
  }

  setSortBy(sortBy: IssueSortBy): void {
    this.patchActiveView({ sortBy })
  }

  patchActiveFilters(patch: Partial<IssueFilter>, syncEditor = true): void {
    const current = this.activeView()
    const next = { ...current, filters: { ...current.filters, ...patch } }
    this.saveViews(withView(this.state.views, next))
    if (!syncEditor) {
      // saveViews already synced the editor; this branch only documents intent.
    }
  }

  toggleFilterList(kind: "statuses" | "priorities" | "types", value: string): void {
    const current = this.activeView().filters[kind]
    const next = current.includes(value) ? current.filter(item => item !== value) : [...current, value]
    this.patchActiveFilters({ [kind]: next } as Partial<IssueFilter>)
  }

  clearFilters(): void {
    this.patchActiveFilters(emptyFilter())
  }

  async addView(): Promise<void> {
    const answer = await this.deps.dialog.PromptAsync({
      title: this.t("view.newTitle"),
      body: this.t("view.newBody"),
      placeholder: this.t("view.namePlaceholder"),
      confirmLabel: this.t("common.create"),
      cancelLabel: this.t("common.cancel"),
    })
    if (answer === null || answer === undefined) return
    const existing = new Set(this.state.views.views.map(view => view.name).filter((name): name is string => name !== null))
    let name = answer.trim()
    if (name === "") {
      let index = this.state.views.views.length + 1
      while (existing.has(this.t("view.copyName", { count: index }))) index += 1
      name = this.t("view.copyName", { count: index })
    }
    const id = `view-${this.deps.system.RandomId().slice(0, 8)}`
    this.saveViews(addCopiedView(this.state.views, id, name))
  }

  async renameActiveView(): Promise<void> {
    const view = this.activeView()
    const currentName = view.name ?? this.t("view.defaultName")
    const answer = await this.deps.dialog.PromptAsync({
      title: this.t("view.renameTitle"),
      initial: currentName,
      placeholder: this.t("view.namePlaceholder"),
      confirmLabel: this.t("common.save"),
      cancelLabel: this.t("common.cancel"),
    })
    if (answer === null || answer === undefined || answer.trim() === "") return
    this.saveViews(renameView(this.state.views, view.id, answer))
  }

  async deleteActiveView(): Promise<void> {
    const view = this.activeView()
    if (view.id === "default") return
    const confirmed = await this.deps.dialog.ConfirmAsync({
      title: this.t("view.deleteTitle", { name: view.name ?? "" }),
      body: this.t("view.deleteBody"),
      confirmLabel: this.t("common.delete"),
      cancelLabel: this.t("common.cancel"),
      destructive: true,
    })
    if (!confirmed) return
    this.saveViews(removeView(this.state.views, view.id))
  }

  toggleGroupCollapsed(groupKey: string): void {
    this.state.collapsedGroups = { ...this.state.collapsedGroups, [groupKey]: !this.state.collapsedGroups[groupKey] }
    this.touch()
  }

  // ---- preferences ----

  setSplitWidth(width: number): void {
    const prefs = normalizePrefs({ ...this.state.prefs, splitWidth: width })
    this.state.prefs = prefs
    this.deps.stores.prefs.Set(prefs)
    this.touch()
  }

  toggleContentPreview(): void {
    const prefs = normalizePrefs({ ...this.state.prefs, contentPreview: !this.state.prefs.contentPreview })
    this.state.prefs = prefs
    this.state.contentPreview = prefs.contentPreview
    this.deps.stores.prefs.Set(prefs)
    this.touch()
  }

  // ---- connection and system ----

  async loadSystemStatus(): Promise<void> {
    try {
      const status = await this.deps.source.systemStatus()
      if (this.disposed) return
      this.state.system = { ...this.state.system, status, statusFailure: undefined }
      this.touch()
    } catch (error) {
      if (this.disposed) return
      this.state.system = { ...this.state.system, statusFailure: toFailure(error) }
      this.touch()
    }
  }

  async testConnection(): Promise<void> {
    if (this.state.system.testing) return
    this.state.system = { ...this.state.system, testing: true, testResult: undefined }
    this.touch()
    try {
      const value = await this.deps.source.systemTest()
      if (this.disposed) return
      this.state.system = { ...this.state.system, testing: false, testResult: { ok: true, value } }
      this.state.connection = null
      this.touch()
    } catch (error) {
      if (this.disposed) return
      const failure = toFailure(error)
      this.state.system = { ...this.state.system, testing: false, testResult: { ok: false, failure } }
      if (isConfigurationError(error) || isConnectionError(error)) this.state.connection = failure
      this.touch()
    }
  }

  openSettings(): void {
    this.deps.layout.OpenSettings("matter")
  }

  // ---- identity management ----

  async ensureMembersLoaded(): Promise<void> {
    if (this.state.members.status === "idle") await this.refreshMembers()
  }

  private async refreshMembersState(): Promise<void> {
    const source = this.deps.source
    if (source.membersList === undefined || source.ownTokensList === undefined) {
      throw new MatterError("matter/rpc-unavailable", "Identity management is not available in this plugin")
    }
    const [members, invites, tokens, me, workspace] = await Promise.all([
      source.membersList(),
      source.invitesList === undefined ? Promise.resolve([] as readonly InviteDto[]) : source.invitesList(),
      source.ownTokensList(),
      source.whoami === undefined ? Promise.resolve(undefined) : source.whoami().catch(() => undefined),
      source.workspaceGet === undefined ? Promise.resolve(undefined) : source.workspaceGet().catch(() => undefined),
    ])
    if (this.disposed) return
    this.state.members = {
      status: "ready",
      members: [...members],
      invites: [...invites],
      tokens: [...tokens],
      ...(me === undefined ? {} : { me }),
      ...(workspace === undefined ? {} : { workspace }),
    }
    this.touch()
  }

  async refreshMembers(): Promise<void> {
    if (this.state.members.status === "loading") return
    this.state.members = { ...this.state.members, status: "loading", failure: undefined }
    this.touch()
    try {
      await this.refreshMembersState()
      this.state.connection = null
    } catch (error) {
      if (this.disposed) return
      const failure = toFailure(error)
      this.setConnectionFromError(error)
      this.state.members = { ...this.state.members, status: "error", failure }
      this.touch()
    }
  }

  private async mutateMembers(action: () => Promise<void>): Promise<void> {
    try {
      await action()
      this.state.members = { ...this.state.members, failure: undefined }
      await this.refreshMembersState()
    } catch (error) {
      if (this.disposed) return
      this.state.members = { ...this.state.members, failure: toFailure(error) }
      this.touch()
    }
  }

  private identityRequestId(): string {
    return `oc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  }

  async updateWorkspace(name: string, description: string): Promise<void> {
    const source = this.deps.source
    if (source.workspaceUpdate === undefined) return
    await this.mutateMembers(async () => {
      const updated = await source.workspaceUpdate!({ name, description })
      this.state.members = { ...this.state.members, workspace: updated }
    })
  }

  async changeMemberRole(userId: string, role: string): Promise<void> {
    const source = this.deps.source
    if (source.setMemberRole === undefined) return
    await this.mutateMembers(async () => { await source.setMemberRole!({ userId, role }) })
  }

  async removeMember(userId: string): Promise<void> {
    const source = this.deps.source
    if (source.removeMember === undefined) return
    await this.mutateMembers(async () => { await source.removeMember!(userId) })
  }

  async inviteMember(email: string, role: string): Promise<void> {
    const source = this.deps.source
    if (source.inviteMember === undefined) return
    await this.mutateMembers(async () => {
      const created: InviteCreatedDto = await source.inviteMember!({ requestId: this.identityRequestId(), email, role })
      this.state.membersSecret = { kind: "invite", text: created.token }
    })
  }

  async revokeInvite(inviteId: string): Promise<void> {
    const source = this.deps.source
    if (source.revokeInvite === undefined) return
    await this.mutateMembers(async () => { await source.revokeInvite!(inviteId) })
  }

  async createOwnToken(name: string, scopes: readonly string[]): Promise<void> {
    const source = this.deps.source
    if (source.createOwnToken === undefined) return
    await this.mutateMembers(async () => {
      const issued = await source.createOwnToken!({ requestId: this.identityRequestId(), name, scopes })
      this.state.membersSecret = { kind: "token", text: issued.token }
    })
  }

  async revokeOwnToken(tokenId: string): Promise<void> {
    const source = this.deps.source
    if (source.revokeOwnToken === undefined) return
    await this.mutateMembers(async () => { await source.revokeOwnToken!(tokenId) })
  }

  async rotateOwnToken(token: PersonalTokenDto): Promise<void> {
    const source = this.deps.source
    if (source.rotateOwnToken === undefined) return
    await this.mutateMembers(async () => {
      const rotated = await source.rotateOwnToken!({
        requestId: this.identityRequestId(), tokenId: token.tokenId, name: `${token.name}-rotated`, scopes: token.scopes,
      })
      this.state.membersSecret = { kind: "token", text: rotated.token }
    })
  }

  // ---- issue list and details ----

  private setConnectionFromError(error: unknown): void {
    if (isConfigurationError(error) || isConnectionError(error)) {
      this.state.connection = toFailure(error)
    }
  }

  async ensureIssuesLoaded(): Promise<void> {
    if (this.state.issues.status === "idle") await this.refreshIssues()
  }

  async refreshIssues(options: { silent?: boolean } = {}): Promise<void> {
    if (this.state.issues.status === "loading" && !options.silent) return
    const silent = options.silent === true && this.state.issues.status === "ready"
    if (!silent) {
      this.state.issues = { ...this.state.issues, status: "loading", failure: undefined }
      this.touch()
    }
    try {
      const items = await this.deps.source.issuesList()
      if (this.disposed) return
      this.state.issues = { status: "ready", items: [...items] }
      this.state.connection = null
      this.touch()
    } catch (error) {
      if (this.disposed) return
      const failure = toFailure(error)
      this.setConnectionFromError(error)
      if (this.state.issues.items.length === 0) {
        this.state.issues = { status: "error", items: [], failure }
      } else {
        this.state.issues = { ...this.state.issues, status: "ready", failure }
      }
      this.touch()
    }
  }

  async openIssue(issueId: string): Promise<void> {
    if (issueId.trim() === "") return
    if (this.state.selectedIssueId === issueId && this.state.detail?.status === "ready") return
    this.state.selectedIssueId = issueId
    this.resetEditState()
    const recent = this.deps.stores.recent.Get()
    const issueIds = [issueId, ...recent.issueIds.filter(id => id !== issueId)].slice(0, 8)
    this.deps.stores.recent.Set({ issueIds })
    await this.loadDetail(issueId, "full")
  }

  closeDetail(): void {
    this.detailAttempt += 1
    this.state.selectedIssueId = null
    this.state.detail = null
    this.resetEditState()
    this.touch()
  }

  private resetEditState(): void {
    if (this.contentTimer !== undefined) clearTimeout(this.contentTimer)
    this.contentTimer = undefined
    this.state.editingTitle = false
    this.state.editingContent = false
    this.state.contentDirty = false
    this.state.contentSaving = "idle"
    this.state.contentError = undefined
  }

  /** Load one detail view; metadata mode keeps the editor draft and ready screen. */
  async loadDetail(issueId: string, mode: "full" | "metadata"): Promise<void> {
    const attempt = ++this.detailAttempt
    const prior = this.state.detail?.issueId === issueId ? this.state.detail : undefined
    const keepReady = mode === "metadata" && prior?.status === "ready"
    if (keepReady && prior !== undefined) {
      this.state.detail = { ...prior, referencesLoading: true, opError: undefined }
    } else {
      this.state.detail = {
        issueId,
        status: "loading",
        editor: mode === "metadata" ? prior?.editor : undefined,
        editorLoading: mode === "full",
        references: mode === "metadata" ? prior?.references : undefined,
        referencesLoading: mode === "full" || mode === "metadata",
        ...(prior?.opError === undefined ? {} : { opError: prior.opError }),
      }
      if (mode === "full") this.resetEditState()
      this.touch()
    }
    let detail: IssueDetailDto
    try {
      detail = await this.deps.source.issuesGet(issueId)
    } catch (error) {
      if (this.disposed || attempt !== this.detailAttempt) return
      const failure = toFailure(error)
      this.setConnectionFromError(error)
      if (keepReady && this.state.detail?.issueId === issueId && this.state.detail.status === "ready") {
        this.state.detail = { ...this.state.detail, referencesLoading: false, opError: failure }
        this.touch()
        return
      }
      this.state.detail = {
        issueId,
        status: "error",
        failure,
        editorLoading: false,
        referencesLoading: false,
      }
      this.touch()
      return
    }
    if (this.disposed || attempt !== this.detailAttempt) return
    this.state.connection = null
    this.state.issues = { ...this.state.issues, items: mergeListItem(this.state.issues.items, detail.issue) }
    const previous = this.state.detail
    this.state.detail = {
      issueId,
      status: "ready",
      detail,
      editor: mode === "metadata" ? previous?.editor : undefined,
      editorLoading: mode === "full",
      references: mode === "metadata" ? previous?.references : undefined,
      referencesLoading: true,
      ...(previous?.opError === undefined ? {} : { opError: previous.opError }),
    }
    this.touch()
    const editorTask =
      mode === "full"
        ? this.deps.source
            .issuesGetForEditor(issueId)
            .then(editor => {
              if (this.disposed || attempt !== this.detailAttempt) return
              const current = this.state.detail
              if (current?.issueId !== issueId) return
              this.state.detail = {
                ...current,
                editor: { md: editor.md, blocksJson: editor.blocksJson, contentRev: editor.contentRev },
                editorLoading: false,
                editorFailure: undefined,
              }
              if (this.state.editingContent) {
                this.suppressContent = true
                this.deps.editors.content.SetText(editor.md)
                this.suppressContent = false
              }
              this.touch()
            })
            .catch(error => {
              if (this.disposed || attempt !== this.detailAttempt) return
              const current = this.state.detail
              if (current?.issueId !== issueId) return
              this.state.detail = { ...current, editorLoading: false, editorFailure: toFailure(error) }
              this.touch()
            })
        : Promise.resolve()
    const referencesTask = this.deps.source
      .issueReferences(issueId)
      .then(references => {
        if (this.disposed || attempt !== this.detailAttempt) return
        const current = this.state.detail
        if (current?.issueId !== issueId) return
        this.state.detail = { ...current, references, referencesLoading: false, referencesFailure: undefined }
        this.touch()
      })
      .catch(error => {
        if (this.disposed || attempt !== this.detailAttempt) return
        const current = this.state.detail
        if (current?.issueId !== issueId) return
        this.state.detail = { ...current, referencesLoading: false, referencesFailure: toFailure(error) }
        this.touch()
      })
    await Promise.allSettled([editorTask, referencesTask])
  }

  retryDetail(): void {
    if (this.state.selectedIssueId !== null) void this.loadDetail(this.state.selectedIssueId, "full")
  }

  retryReferences(): void {
    const detail = this.state.detail
    if (detail === null || detail.status !== "ready") return
    const issueId = detail.issueId
    this.state.detail = { ...detail, referencesLoading: true, referencesFailure: undefined }
    this.touch()
    void this.deps.source
      .issueReferences(issueId)
      .then(references => {
        const current = this.state.detail
        if (current?.issueId !== issueId) return
        this.state.detail = { ...current, references, referencesLoading: false, referencesFailure: undefined }
        this.touch()
      })
      .catch(error => {
        const current = this.state.detail
        if (current?.issueId !== issueId) return
        this.state.detail = { ...current, referencesLoading: false, referencesFailure: toFailure(error) }
        this.touch()
      })
  }

  private currentDetail(): DetailState | undefined {
    return this.state.detail?.status === "ready" ? this.state.detail : undefined
  }

  private setDetailOpError(error: unknown): void {
    const detail = this.state.detail
    if (detail === null) return
    this.state.detail = { ...detail, opError: toFailure(error) }
    if (isConfigurationError(error) || isConnectionError(error)) this.setConnectionFromError(error)
    this.touch()
  }

  /** Dismiss the inline operation error without reloading. */
  dismissOpError(): void {
    this.clearDetailOpError()
  }

  private clearDetailOpError(): void {
    const detail = this.state.detail
    if (detail?.opError === undefined) return
    this.state.detail = { ...detail, opError: undefined }
    this.touch()
  }

  // ---- title editing ----

  startTitleEdit(): void {
    const detail = this.currentDetail()
    if (detail?.detail === undefined) return
    this.state.editingTitle = true
    this.deps.editors.title.SetText(detail.detail.issue.title)
    this.deps.editors.title.Focus?.()
    this.touch()
  }

  cancelTitleEdit(): void {
    this.state.editingTitle = false
    this.touch()
  }

  async saveTitleEdit(): Promise<void> {
    const detail = this.currentDetail()
    if (detail?.detail === undefined || !this.state.editingTitle) return
    const title = this.deps.editors.title.Text().trim()
    if (title === "") {
      this.setDetailOpError({ code: "local/validation", message: this.t("issue.titleRequired") })
      return
    }
    if (title === detail.detail.issue.title) {
      this.state.editingTitle = false
      this.touch()
      return
    }
    this.clearDetailOpError()
    try {
      const updated = await this.deps.source.issuesUpdate({
        issueId: detail.issueId,
        baseRev: detail.detail.issue.rev,
        patch: { title },
      })
      if (this.disposed) return
      this.state.editingTitle = false
      this.state.issues = { ...this.state.issues, items: mergeListItem(this.state.issues.items, updated) }
      if (this.state.selectedIssueId === detail.issueId) await this.loadDetail(detail.issueId, "metadata")
      else this.touch()
    } catch (error) {
      if (this.disposed) return
      this.setDetailOpError(error)
    }
  }

  // ---- field editing ----

  async updateFields(patch: IssueFieldsPatch): Promise<boolean> {
    const detail = this.currentDetail()
    if (detail?.detail === undefined) return false
    this.clearDetailOpError()
    try {
      const updated = await this.deps.source.issuesUpdate({
        issueId: detail.issueId,
        baseRev: detail.detail.issue.rev,
        patch,
      })
      if (this.disposed) return false
      this.state.issues = { ...this.state.issues, items: mergeListItem(this.state.issues.items, updated) }
      if (this.state.selectedIssueId === detail.issueId) await this.loadDetail(detail.issueId, "metadata")
      else this.touch()
      return true
    } catch (error) {
      if (this.disposed) return false
      this.setDetailOpError(error)
      return false
    }
  }

  async updateAssignees(memberIds: string[]): Promise<boolean> {
    const detail = this.currentDetail()
    if (detail?.detail === undefined) return false
    this.clearDetailOpError()
    try {
      const assignees = await this.deps.source.issuesSetAssignees({ issueId: detail.issueId, memberIds })
      if (this.disposed) return false
      const issue = detail.detail.issue
      const updated = { ...issue, assignees: [...assignees] }
      this.state.issues = { ...this.state.issues, items: mergeListItem(this.state.issues.items, updated) }
      if (this.state.selectedIssueId === detail.issueId) await this.loadDetail(detail.issueId, "metadata")
      else this.touch()
      return true
    } catch (error) {
      if (this.disposed) return false
      this.setDetailOpError(error)
      return false
    }
  }

  // ---- status changes and close gate ----

  async requestStatusChange(issueId: string, status: string): Promise<void> {
    let detailDto: IssueDetailDto | undefined = this.state.detail?.issueId === issueId ? this.state.detail.detail : undefined
    if (detailDto === undefined) {
      try {
        detailDto = await this.deps.source.issuesGet(issueId)
        if (this.disposed) return
        this.state.issues = { ...this.state.issues, items: mergeListItem(this.state.issues.items, detailDto.issue) }
      } catch (error) {
        if (this.disposed) return
        if (this.state.selectedIssueId === issueId) this.setDetailOpError(error)
        this.deps.toast.Error(this.t("action.failed"), failureText((key, args) => this.t(key, args), toFailure(error)))
        return
      }
    }
    if (status === "done" && !detailDto.links.some(link => link.role === "deliverable")) {
      this.openCloseGate(detailDto.issue.id, detailDto.issue.title, detailDto.issue.rev)
      return
    }
    await this.applyStatusChange(issueId, status, detailDto.issue.rev, undefined)
  }

  private async applyStatusChange(
    issueId: string,
    status: string,
    baseRev: number,
    noDeliverableReason: string | undefined,
  ): Promise<boolean> {
    try {
      const updated = await this.deps.source.issuesSetStatus({
        issueId,
        baseRev,
        status,
        ...(noDeliverableReason === undefined ? {} : { noDeliverableReason }),
      })
      if (this.disposed) return false
      this.state.issues = { ...this.state.issues, items: mergeListItem(this.state.issues.items, updated) }
      if (this.state.selectedIssueId === issueId) await this.loadDetail(issueId, "metadata")
      else this.touch()
      return true
    } catch (error) {
      if (this.disposed) return false
      if (this.state.selectedIssueId === issueId) this.setDetailOpError(error)
      else this.deps.toast.Error(this.t("action.failed"), failureText((key, args) => this.t(key, args), toFailure(error)))
      return false
    }
  }

  openCloseGate(issueId: string, issueTitle: string, baseRev: number): void {
    this.deps.editors.closeReason.SetText("")
    this.state.closeGate = { issueId, issueTitle, baseRev, busy: false }
    this.deps.dialog.Open("closeGate", { issueId })
    this.touch()
  }

  dismissCloseGate(): void {
    if (this.state.closeGate?.busy === true) return
    this.state.closeGate = null
    this.touch()
  }

  async submitCloseGate(): Promise<void> {
    const gate = this.state.closeGate
    if (gate === null || gate.busy) return
    const reason = this.deps.editors.closeReason.Text().trim()
    if (reason === "") {
      this.state.closeGate = { ...gate, error: { code: "local/validation", message: this.t("closeGate.reasonRequired") } }
      this.touch()
      return
    }
    this.state.closeGate = { ...gate, busy: true, error: undefined }
    this.touch()
    try {
      const updated = await this.deps.source.issuesSetStatus({
        issueId: gate.issueId,
        baseRev: gate.baseRev,
        status: "done",
        noDeliverableReason: reason,
      })
      if (this.disposed) return
      this.state.closeGate = null
      this.deps.dialog.Close()
      this.state.issues = { ...this.state.issues, items: mergeListItem(this.state.issues.items, updated) }
      if (this.state.selectedIssueId === gate.issueId) await this.loadDetail(gate.issueId, "metadata")
      else this.touch()
      this.deps.toast.Success(this.t("issue.statusChanged"), this.t("status.done"))
    } catch (error) {
      if (this.disposed) return
      this.state.closeGate = { ...gate, busy: false, error: toFailure(error) }
      if (isConfigurationError(error) || isConnectionError(error)) this.setConnectionFromError(error)
      this.touch()
    }
  }

  closeGateOpenLink(): void {
    const gate = this.state.closeGate
    if (gate === null || gate.busy) return
    this.state.closeGate = null
    this.openLinkDialog(gate.issueId, gate.issueTitle, "deliverable")
  }

  // ---- Markdown content editing ----

  startContentEdit(): void {
    const detail = this.currentDetail()
    if (detail?.editor === undefined) return
    this.suppressContent = true
    this.deps.editors.content.SetText(detail.editor.md)
    this.suppressContent = false
    this.state.editingContent = true
    this.state.contentDirty = false
    this.state.contentSaving = "idle"
    this.state.contentError = undefined
    this.deps.editors.content.Focus?.()
    this.touch()
  }

  /** Open an external link in the system browser. */
  openExternal(url: string): void {
    if (url.trim() === "") return
    this.deps.system.OpenExternal(url)
  }

  /** Save and leave Markdown editing; keeps editing if the save failed. */
  async finishContentEdit(): Promise<void> {
    if (this.state.contentDirty) await this.flushContentSave()
    if (this.state.contentError === undefined) this.cancelContentEdit()
  }

  cancelContentEdit(): void {
    if (this.contentTimer !== undefined) clearTimeout(this.contentTimer)
    this.contentTimer = undefined
    this.state.editingContent = false
    this.state.contentDirty = false
    this.state.contentSaving = "idle"
    this.state.contentError = undefined
    this.touch()
  }

  private onContentEdited(text: string): void {
    if (this.suppressContent || !this.state.editingContent) return
    const detail = this.currentDetail()
    if (detail?.editor === undefined) return
    if (text === detail.editor.md) {
      this.state.contentDirty = false
      this.state.contentSaving = "idle"
      this.touch()
      return
    }
    this.state.contentDirty = true
    this.state.contentSaving = "idle"
    this.state.contentError = undefined
    if (this.contentTimer !== undefined) clearTimeout(this.contentTimer)
    this.contentTimer = setTimeout(() => {
      this.contentTimer = undefined
      void this.flushContentSave()
    }, 800)
    this.touch()
  }

  /** Save the current Markdown draft now; resolves after the request settles. */
  async flushContentSave(): Promise<void> {
    if (this.contentTimer !== undefined) {
      clearTimeout(this.contentTimer)
      this.contentTimer = undefined
    }
    if (this.saveContentPromise !== undefined) {
      await this.saveContentPromise
      if (this.state.contentDirty) await this.flushContentSave()
      return
    }
    const detail = this.currentDetail()
    if (detail === undefined || detail.editor === undefined || !this.state.editingContent || !this.state.contentDirty) return
    const issueId = detail.issueId
    const baseContentRev = detail.editor.contentRev
    const md = this.deps.editors.content.Text()
    this.state.contentSaving = "saving"
    this.state.contentError = undefined
    this.touch()
    const task = this.deps.source
      .issuesUpdateContent({ issueId, baseContentRev, md })
      .then(updated => {
        const current = this.state.detail
        if (this.disposed || current?.issueId !== issueId) return
        this.state.issues = { ...this.state.issues, items: mergeListItem(this.state.issues.items, updated) }
        const editor = current.editor
        if (editor !== undefined) {
          this.state.detail = {
            ...current,
            detail: current.detail === undefined ? undefined : { ...current.detail, issue: updated },
            editor: { ...editor, md, contentRev: updated.contentRev },
          }
        }
        this.state.contentSaving = "saved"
        const stillChanged = this.deps.editors.content.Text() !== md
        this.state.contentDirty = stillChanged
        if (this.state.selectedIssueId === issueId) {
          this.state.detail = this.state.detail === null ? null : { ...this.state.detail }
        }
        this.touch()
      })
      .catch(error => {
        const current = this.state.detail
        if (this.disposed || current?.issueId !== issueId) return
        this.state.contentSaving = "error"
        this.state.contentError = toFailure(error)
        if (isConfigurationError(error) || isConnectionError(error)) this.setConnectionFromError(error)
        this.touch()
      })
      .finally(() => {
        if (this.saveContentPromise === task) this.saveContentPromise = undefined
      })
    this.saveContentPromise = task
    await task
  }

  // ---- linked documents ----

  async loadDocuments(force = false): Promise<void> {
    if (this.state.documents.status === "loading") return
    if (!force && this.state.documents.status === "ready") return
    this.state.documents = { ...this.state.documents, status: "loading", failure: undefined }
    this.touch()
    try {
      const items = await this.deps.source.documentsList()
      if (this.disposed) return
      this.state.documents = { status: "ready", items: [...items] }
      this.touch()
    } catch (error) {
      if (this.disposed) return
      this.state.documents = { status: "error", items: this.state.documents.items, failure: toFailure(error) }
      this.touch()
    }
  }

  openLinkDialog(issueId: string, issueTitle: string, preferredRole = "reference"): void {
    this.state.linkDialog = {
      issueId,
      issueTitle,
      preferredRole,
      documentId: "",
      role: preferredRole,
      busy: false,
    }
    this.deps.dialog.Open("linkDocument", { issueId })
    this.touch()
    void this.loadDocuments(true)
  }

  dismissLinkDialog(): void {
    if (this.state.linkDialog?.busy === true) return
    this.state.linkDialog = null
    this.touch()
  }

  setLinkDocument(documentId: string): void {
    const current = this.state.linkDialog
    if (current === null) return
    this.state.linkDialog = { ...current, documentId, error: undefined }
    this.touch()
  }

  setLinkRole(role: string): void {
    const current = this.state.linkDialog
    if (current === null) return
    this.state.linkDialog = { ...current, role, error: undefined }
    this.touch()
  }

  async submitLinkDocument(): Promise<void> {
    const dialog = this.state.linkDialog
    if (dialog === null || dialog.busy) return
    if (dialog.documentId === "") {
      this.state.linkDialog = { ...dialog, error: { code: "local/validation", message: this.t("link.selectDocumentRequired") } }
      this.touch()
      return
    }
    this.state.linkDialog = { ...dialog, busy: true, error: undefined }
    this.touch()
    try {
      await this.deps.source.issuesLinkDocument({
        issueId: dialog.issueId,
        documentId: dialog.documentId,
        role: dialog.role,
      })
      if (this.disposed) return
      this.state.linkDialog = null
      this.deps.dialog.Close()
      if (this.state.selectedIssueId === dialog.issueId) await this.loadDetail(dialog.issueId, "metadata")
      else this.touch()
      this.deps.toast.Success(this.t("link.linked"), this.t("issue.linkedDocuments"))
    } catch (error) {
      if (this.disposed) return
      this.state.linkDialog = { ...dialog, busy: false, error: toFailure(error) }
      if (isConfigurationError(error) || isConnectionError(error)) this.setConnectionFromError(error)
      this.touch()
    }
  }

  async unlinkDocument(link: IssueLinkDto): Promise<void> {
    const detail = this.currentDetail()
    if (detail === undefined || link.role === "deliverable") return
    const confirmed = await this.deps.dialog.ConfirmAsync({
      title: this.t("link.unlinkTitle"),
      body: this.t("link.unlinkBody", { role: this.t(`role.${link.role}`) === `role.${link.role}` ? link.role : this.t(`role.${link.role}`) }),
      confirmLabel: this.t("link.unlink"),
      cancelLabel: this.t("common.cancel"),
      destructive: true,
    })
    if (!confirmed) return
    this.clearDetailOpError()
    try {
      await this.deps.source.issuesUnlinkDocument({
        issueId: detail.issueId,
        documentId: link.documentId,
        role: link.role,
      })
      if (this.disposed) return
      await this.loadDetail(detail.issueId, "metadata")
    } catch (error) {
      if (this.disposed) return
      this.setDetailOpError(error)
    }
  }

  // ---- project picker cache ----

  async loadProjects(): Promise<void> {
    if (this.state.projects.status === "loading" || this.state.projects.status === "ready") return
    this.state.projects = { ...this.state.projects, status: "loading", failure: undefined }
    this.touch()
    try {
      const items = await this.deps.source.projectsList()
      if (this.disposed) return
      this.state.projects = { status: "ready", items: [...items] }
      this.touch()
    } catch (error) {
      if (this.disposed) return
      this.state.projects = { ...this.state.projects, status: "error", failure: toFailure(error) }
      this.touch()
    }
  }

  // ---- create issue dialog ----

  openCreateIssue(): void {
    this.state.create = { issueType: "task", priority: "", more: this.state.create.more, busy: false }
    this.deps.editors.createTitle.SetText("")
    this.deps.editors.createDescription.SetText("")
    this.deps.editors.createLabels.SetText("")
    this.deps.editors.createDueDate.SetText("")
    this.deps.dialog.Open("createIssue")
    this.touch()
  }

  dismissCreateIssue(): void {
    if (this.state.create.busy) return
    this.touch()
  }

  setCreateField(patch: Partial<Pick<CreateState, "issueType" | "priority" | "more">>): void {
    if (this.state.create.busy) return
    this.state.create = { ...this.state.create, ...patch, error: undefined }
    this.touch()
  }

  async submitCreateIssue(): Promise<void> {
    const form = this.state.create
    if (form.busy) return
    const title = this.deps.editors.createTitle.Text().trim()
    const errorOf = (key: string): FailureInfo => ({ code: "local/validation", message: this.t(key) })
    if (title === "") {
      this.state.create = { ...form, error: errorOf("create.titleRequired") }
      this.touch()
      return
    }
    const dueDate = this.deps.editors.createDueDate.Text().trim()
    if (dueDate !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
      this.state.create = { ...form, error: errorOf("create.dueInvalid") }
      this.touch()
      return
    }
    const labels = splitList(this.deps.editors.createLabels.Text())
    const description = this.deps.editors.createDescription.Text().trim()
    const request: CreateIssueRequest = {
      requestId: this.deps.system.RandomId(),
      title,
      issueType: form.issueType,
      ...(form.priority === "" ? {} : { priority: form.priority }),
      ...(labels.length === 0 ? {} : { labels }),
      ...(dueDate === "" ? {} : { dueDate }),
      ...(description === "" ? {} : { md: description }),
    }
    this.state.create = { ...form, busy: true, error: undefined }
    this.touch()
    try {
      const created = await this.deps.source.issuesCreate(request)
      if (this.disposed) return
      this.state.issues = { ...this.state.issues, items: mergeListItem(this.state.issues.items, created) }
      this.deps.toast.Success(this.t("create.created"), created.id)
      this.deps.editors.createTitle.SetText("")
      this.deps.editors.createDescription.SetText("")
      this.deps.editors.createLabels.SetText("")
      this.deps.editors.createDueDate.SetText("")
      this.state.create = { issueType: form.issueType, priority: form.priority, more: form.more, busy: false }
      if (form.more) {
        this.touch()
        return
      }
      this.deps.dialog.Close()
      this.touch()
      await this.openIssue(created.id)
    } catch (error) {
      if (this.disposed) return
      this.state.create = { ...form, busy: false, error: toFailure(error) }
      if (isConfigurationError(error) || isConnectionError(error)) this.setConnectionFromError(error)
      this.touch()
    }
  }

  // ---- event polling ----

  /** Poll the server-part event cursor once; safe to call repeatedly. */
  async pollOnce(): Promise<void> {
    if (this.polling || this.disposed) return
    this.polling = true
    try {
      const cursor = this.deps.stores.eventsCursor.Get()
      const result = await this.deps.source.eventsPoll(cursor)
      if (this.disposed) return
      this.deps.stores.eventsCursor.Set(result.next)
      if (this.state.connection !== null && !isConfigurationError({ code: this.state.connection.code } as { code: string })) {
        // A successful poll clears transport errors; auth/config errors still need action.
        if (!isConnectionError({ code: this.state.connection.code } as { code: string })) this.state.connection = null
      }
      const frames = result.events
      const reset = result.reset
      if (reset) {
        this.state.documents = { ...this.state.documents, status: "idle" }
        this.state.projects = { ...this.state.projects, status: "idle" }
        if (this.state.issues.status === "ready") await this.refreshIssues({ silent: true })
        const selected = this.state.selectedIssueId
        if (selected !== null && this.state.detail?.issueId === selected) await this.loadDetail(selected, "metadata")
        this.touch()
        return
      }
      if (frames.length === 0) return
      const selected = this.state.selectedIssueId
      const affectsSelected = (frame: EventFrameDto): boolean =>
        selected !== null && (frame.entityId === selected || (frame.ids ?? []).includes(selected))
      const issueEvents = frames.filter(frame => frame.entityKind === "issue" || frame.type.startsWith("issue/"))
      const documentEvents = frames.filter(frame => frame.entityKind === "document" || frame.type.startsWith("document/"))
      const projectEvents = frames.filter(frame => frame.entityKind === "project" || frame.type.startsWith("project/"))
      if (documentEvents.length > 0) this.state.documents = { ...this.state.documents, status: "idle" }
      if (projectEvents.length > 0) this.state.projects = { ...this.state.projects, status: "idle" }
      if (issueEvents.length > 0 && this.state.issues.status === "ready") {
        await this.refreshIssues({ silent: true })
      }
      if (issueEvents.some(affectsSelected) && selected !== null && this.state.detail?.issueId === selected) {
        await this.loadDetail(selected, "metadata")
      }
      this.touch()
    } catch (error) {
      if (this.disposed) return
      if (isConfigurationError(error) || isConnectionError(error)) {
        const failure = toFailure(error)
        const previous = this.state.connection
        if (previous?.code !== failure.code || previous.message !== failure.message) {
          this.state.connection = failure
          this.touch()
        }
      }
    } finally {
      this.polling = false
    }
  }

  /** Clear a stale connection banner and retry the current screen. */
  async retryConnection(): Promise<void> {
    await this.loadSystemStatus()
    if (this.state.selectedIssueId !== null && this.state.detail?.status === "error") {
      await this.loadDetail(this.state.selectedIssueId, "full")
    } else {
      await this.refreshIssues({ silent: false })
    }
  }

  // ---- small shared helpers ----

  /** Filtered issues for the active view; exported for tests. */
  visibleIssues(): readonly IssueDto[] {
    return filterIssues(this.state.issues.items, this.activeView())
  }

  /** Translate one key. */
  t(key: string, args?: Record<string, unknown>): string {
    return this.deps.translate(key, args)
  }

  /** Close the current plugin dialog and clear modal state. */
  closeCurrentDialog(): void {
    this.deps.dialog.Close()
    this.state.create = { ...this.state.create, busy: false }
    this.state.linkDialog = null
    this.state.closeGate = null
    this.touch()
  }

  /** Read one issue from the list cache. */
  issueById(issueId: string): IssueDto | undefined {
    return this.state.issues.items.find(issue => issue.id === issueId)
  }

  /** Return the current link label for tests and views. */
  linkKey(link: IssueLinkDto): string {
    return sortLabelText(link)
  }

  /** Explain a failure through the active locale. */
  explain(failure: FailureInfo | undefined, fallback = ""): string {
    return failureText((key, args) => this.t(key, args), failure, fallback)
  }

  /** Read a code from a thrown value for views that catch directly. */
  codeOf(error: unknown): string {
    return errorCodeOf(error)
  }

  /** Helper for views that store raw error messages. */
  messageOf(error: unknown): string {
    return errorMessageOf(error)
  }

  /** Determine whether an error is a conflict. */
  isConflict(error: unknown): boolean {
    return isConflictError(error)
  }

  /** Keep the default export shape stable for consumers importing defaults. */
  static defaultViews(): ViewsStoreState {
    return defaultViewsState()
  }
}
