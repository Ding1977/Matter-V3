import assert from "node:assert/strict"
import { test } from "node:test"
import { MatterController, failureText, normalizePrefs, normalizeRecent } from "../gui-src/controller.ts"
import { MatterError } from "../gui-src/errors.ts"
import type { MatterSource } from "../gui-src/source.ts"
import type {
  CreateIssueRequest,
  DocumentDto,
  EventPollResult,
  InviteDto,
  IssueDetailDto,
  InviteCreatedDto,
  MemberDto,
  PersonalTokenDto,
  WhoAmIDto,
  IssueDto,
  IssueEditorDto,
  IssueLinkDto,
  IssueReferencesDto,
  LinkDocumentRequest,
  ProjectDto,
  SetAssigneesRequest,
  SetStatusRequest,
  SystemStatusDto,
  SystemTestDto,
  UpdateIssueContentRequest,
  UpdateIssueRequest,
} from "../gui-src/types.ts"

type Listener<T> = (value: T) => void

class Emitter<T> {
  private listeners = new Set<Listener<T>>()
  Connect(callback: Listener<T>): { Disconnect(): void } {
    this.listeners.add(callback)
    return { Disconnect: () => { this.listeners.delete(callback) } }
  }
  emit(value: T): void {
    for (const listener of [...this.listeners]) listener(value)
  }
}

class FakeEditor {
  private text: string
  readonly Changed = new Emitter<string>()
  readonly Submitted = new Emitter<string>()
  readonly FocusChanged = new Emitter<boolean>()
  readonly KeyPressed = new Emitter<string>()
  focused = false
  constructor(initial = "") {
    this.text = initial
  }
  Text(): string { return this.text }
  SetText(text: string): void { this.text = text }
  Version(): number { return 1 }
  Focus(): void { this.focused = true; this.FocusChanged.emit(true) }
  Blur(): void { this.focused = false; this.FocusChanged.emit(false) }
  type(text: string): void { this.text = text; this.Changed.emit(text) }
  submit(text: string): void { this.text = text; this.Submitted.emit(text) }
}

class FakeStore<T> {
  private value: T
  private version = 0
  readonly Changed = new Emitter<T>()
  constructor(initial: T) { this.value = initial }
  Get(): T { return this.value }
  Set(value: T): void { this.value = value; this.version += 1; this.Changed.emit(value) }
  Version(): number { return this.version }
}

function issue(id: string, patch: Partial<IssueDto> = {}): IssueDto {
  return {
    id,
    workspaceId: "w",
    title: `Title ${id}`,
    status: "todo",
    issueType: "task",
    areas: [],
    labels: [],
    rev: 1,
    contentRev: 1,
    createdAt: 100,
    updatedAt: 200,
    ...patch,
  }
}

class FakeSource implements MatterSource {
  calls: Array<{ method: string; input: unknown }> = []
  issues: IssueDto[] = [
    issue("ISS-1", { title: "First issue", priority: "p1", labels: ["auth"], contentRev: 3 }),
    issue("ISS-2", { title: "Second issue", status: "in_progress" }),
  ]
  links: Record<string, IssueLinkDto[]> = { "ISS-1": [], "ISS-2": [{ documentId: "DOC-1", role: "deliverable" }] }
  editorBodies: Record<string, IssueEditorDto> = {
    "ISS-1": { id: "ISS-1", md: "# First", blocksJson: "[]", contentRev: 3 },
    "ISS-2": { id: "ISS-2", md: "", blocksJson: "[]", contentRev: 1 },
  }
  documents: DocumentDto[] = [
    { id: "DOC-1", workspaceId: "w", kind: "doc", source: "matter", path: "DOC-1", title: "Doc One", visibility: "workspace", rev: 1, contentRev: 1, createdAt: 1, updatedAt: 1 },
    { id: "DOC-2", workspaceId: "w", kind: "doc", source: "matter", path: "DOC-2", title: "Doc Two", visibility: "workspace", rev: 1, contentRev: 1, createdAt: 1, updatedAt: 1 },
  ]
  projects: ProjectDto[] = [
    { id: "PRJ-1", workspaceId: "w", key: "P1", title: "Project One", status: "active", rev: 1, createdAt: 1, updatedAt: 1 },
  ]
  refs: IssueReferencesDto = {
    status: "ok",
    id: "ISS-1",
    title: "First issue",
    issueType: "task",
    issueStatus: "todo",
    contentStatus: "ok",
    outgoing: [{ targetKind: "document", targetId: "DOC-1", anchor: "", origin: "docRef", authorText: "Doc One", snippet: "", status: "ok", targetTitle: "Doc One" }],
    incoming: [],
    linkedDocuments: [],
  }
  failures: Record<string, unknown> = {}
  identityMembers: MemberDto[] = [
    { workspaceId: "w", userId: "USR-1", email: "owner@example.com", name: "Owner", role: "owner", kind: "human", status: "active" },
    { workspaceId: "w", userId: "USR-2", email: "agent@example.com", name: "Agent", role: "member", kind: "agent", status: "active" },
  ]
  identityInvites: InviteDto[] = []
  identityTokens: PersonalTokenDto[] = [
    { tokenId: "PAT-1", userId: "USR-1", name: "cli", scopes: ["resource.view"], createdAt: 1 },
  ]
  identityMe: WhoAmIDto = {
    workspaceId: "w", userId: "USR-1", email: "owner@example.com", name: "Owner", role: "owner", kind: "human", status: "active",
  }
  identityWorkspace = {
    workspaceId: "w", name: "Acme", slug: "acme", description: "Delivery", createdAt: 1, updatedAt: 1,
  }
  pollResults: EventPollResult[] = []
  systemStatusValue: SystemStatusDto = {
    configured: true,
    baseUrl: "http://matter.local:3211",
    tokenEnv: "MATTER_TOKEN",
    hasToken: true,
    problem: null,
    events: { state: "connected" },
  }
  systemTestValue: SystemTestDto = {
    baseUrl: "http://matter.local:3211",
    tokenEnv: "MATTER_TOKEN",
    health: true,
    authenticated: true,
  }
  private nextId = 3
  private record(method: string, input: unknown): void {
    this.calls.push({ method, input })
    if (this.failures[method] !== undefined) throw this.failures[method]
  }
  findIssue(issueId: string): IssueDto | undefined {
    return this.issues.find(item => item.id === issueId)
  }
  detailOf(issueId: string): IssueDetailDto {
    const found = this.findIssue(issueId)
    if (found === undefined) throw new MatterError("issue/not-found", "missing")
    return {
      issue: found,
      assignees: [...(found.assignees ?? [])],
      links: [...(this.links[issueId] ?? [])],
    }
  }
  async issuesList(): Promise<readonly IssueDto[]> {
    this.record("issuesList", undefined)
    return this.issues
  }
  async issuesGet(issueId: string): Promise<IssueDetailDto> {
    this.record("issuesGet", issueId)
    return this.detailOf(issueId)
  }
  async issuesGetForEditor(issueId: string): Promise<IssueEditorDto> {
    this.record("issuesGetForEditor", issueId)
    const body = this.editorBodies[issueId]
    if (body === undefined) throw new MatterError("issue/not-found", "missing editor")
    return body
  }
  async issuesCreate(request: CreateIssueRequest): Promise<IssueDto> {
    this.record("issuesCreate", request)
    const created = issue(`ISS-${this.nextId}`, {
      title: request.title,
      issueType: request.issueType,
      ...(request.priority === undefined ? {} : { priority: request.priority }),
      ...(request.labels === undefined ? {} : { labels: [...request.labels] }),
      ...(request.dueDate === undefined ? {} : { dueDate: request.dueDate }),
      ...(request.md === undefined ? {} : { md: request.md }),
    })
    this.nextId += 1
    this.issues = [created, ...this.issues]
    this.links[created.id] = []
    this.editorBodies[created.id] = { id: created.id, md: request.md ?? "", blocksJson: "[]", contentRev: 1 }
    return created
  }
  async issuesUpdate(request: UpdateIssueRequest): Promise<IssueDto> {
    this.record("issuesUpdate", request)
    const current = this.findIssue(request.issueId)
    if (current === undefined) throw new MatterError("issue/not-found", "missing")
    const updated: IssueDto = {
      ...current,
      ...(request.patch.title === undefined ? {} : { title: request.patch.title }),
      ...(request.patch.issueType === undefined ? {} : { issueType: request.patch.issueType }),
      ...(request.patch.priority === undefined ? {} : { priority: request.patch.priority ?? undefined }),
      ...(request.patch.labels === undefined ? {} : { labels: [...request.patch.labels] }),
      ...(request.patch.kind === undefined ? {} : { kind: request.patch.kind ?? undefined }),
      ...(request.patch.startDate === undefined ? {} : { startDate: request.patch.startDate ?? undefined }),
      ...(request.patch.dueDate === undefined ? {} : { dueDate: request.patch.dueDate ?? undefined }),
      ...(request.patch.projectId === undefined ? {} : { projectId: request.patch.projectId ?? undefined }),
      rev: current.rev + 1,
      updatedAt: current.updatedAt + 1,
    }
    this.replaceIssue(updated)
    return updated
  }
  async issuesUpdateContent(request: UpdateIssueContentRequest): Promise<IssueDto> {
    this.record("issuesUpdateContent", request)
    const current = this.findIssue(request.issueId)
    const body = this.editorBodies[request.issueId]
    if (current === undefined || body === undefined) throw new MatterError("issue/not-found", "missing")
    const updated: IssueDto = { ...current, contentRev: current.contentRev + 1, rev: current.rev + 1 }
    this.replaceIssue(updated)
    this.editorBodies[request.issueId] = { ...body, md: request.md ?? body.md, contentRev: body.contentRev + 1 }
    return updated
  }
  async issuesSetAssignees(request: SetAssigneesRequest): Promise<readonly string[]> {
    this.record("issuesSetAssignees", request)
    const current = this.findIssue(request.issueId)
    if (current === undefined) throw new MatterError("issue/not-found", "missing")
    const updated = { ...current, assignees: [...request.memberIds], rev: current.rev + 1 }
    this.replaceIssue(updated)
    return request.memberIds
  }
  async issuesSetStatus(request: SetStatusRequest): Promise<IssueDto> {
    this.record("issuesSetStatus", request)
    const current = this.findIssue(request.issueId)
    if (current === undefined) throw new MatterError("issue/not-found", "missing")
    const updated: IssueDto = {
      ...current,
      status: request.status,
      ...(request.noDeliverableReason === undefined ? {} : { noDeliverableReason: request.noDeliverableReason }),
      rev: current.rev + 1,
    }
    this.replaceIssue(updated)
    return updated
  }
  async issuesLinkDocument(request: LinkDocumentRequest): Promise<void> {
    this.record("issuesLinkDocument", request)
    const links = this.links[request.issueId] ?? []
    if (!links.some(link => link.documentId === request.documentId && link.role === request.role)) {
      links.push({ documentId: request.documentId, role: request.role })
    }
    this.links[request.issueId] = links
  }
  async issuesUnlinkDocument(request: LinkDocumentRequest): Promise<boolean> {
    this.record("issuesUnlinkDocument", request)
    const links = this.links[request.issueId] ?? []
    const next = links.filter(link => !(link.documentId === request.documentId && link.role === request.role))
    this.links[request.issueId] = next
    return next.length !== links.length
  }
  async issuesTrash(issueId: string): Promise<IssueDto> {
    this.record("issuesTrash", issueId)
    const current = this.findIssue(issueId)
    if (current === undefined) throw new MatterError("issue/not-found", "missing")
    const updated = { ...current, deletedAt: 999, rev: current.rev + 1 }
    this.replaceIssue(updated)
    return updated
  }
  async issuesRestore(issueId: string): Promise<IssueDto> {
    this.record("issuesRestore", issueId)
    const current = this.findIssue(issueId)
    if (current === undefined) throw new MatterError("issue/not-found", "missing")
    const { deletedAt: _removed, ...rest } = current
    const updated = { ...rest, rev: current.rev + 1 }
    this.replaceIssue(updated)
    return updated
  }
  async issueReferences(issueId: string): Promise<IssueReferencesDto> {
    this.record("issueReferences", issueId)
    const linked = (this.links[issueId] ?? []).map(link => {
      const doc = this.documents.find(item => item.id === link.documentId)
      return {
        documentId: link.documentId,
        role: link.role,
        title: doc?.title ?? link.documentId,
        kind: doc?.kind ?? "doc",
        source: doc?.source ?? "matter",
      }
    })
    if (this.refs.status === "ok") return { ...this.refs, linkedDocuments: linked }
    return this.refs
  }
  async projectsList(): Promise<readonly ProjectDto[]> {
    this.record("projectsList", undefined)
    return this.projects
  }
  async documentsList(): Promise<readonly DocumentDto[]> {
    this.record("documentsList", undefined)
    return this.documents
  }
  async whoami(): Promise<WhoAmIDto> {
    this.record("whoami", undefined)
    return this.identityMe
  }
  async workspaceGet(): Promise<typeof this.identityWorkspace> {
    this.record("workspaceGet", undefined)
    return this.identityWorkspace
  }
  async workspaceUpdate(request: { readonly name?: string; readonly description?: string }): Promise<typeof this.identityWorkspace> {
    this.record("workspaceUpdate", request)
    this.identityWorkspace = { ...this.identityWorkspace, ...request, updatedAt: 2 }
    return this.identityWorkspace
  }
  async membersList(): Promise<readonly MemberDto[]> {
    this.record("membersList", undefined)
    return this.identityMembers
  }
  async invitesList(): Promise<readonly InviteDto[]> {
    this.record("invitesList", undefined)
    return this.identityInvites
  }
  async inviteMember(request: { readonly requestId: string; readonly email: string; readonly role: string }): Promise<InviteCreatedDto> {
    this.record("inviteMember", request)
    const created: InviteCreatedDto = {
      inviteId: `INV-${String(this.identityInvites.length + 1)}`,
      workspaceId: "w", email: request.email, role: request.role, expiresAt: 100,
      createdBy: "USR-1", createdAt: 1, token: `invite-${request.email}`,
    }
    this.identityInvites = [...this.identityInvites, created]
    return created
  }
  async revokeInvite(inviteId: string): Promise<boolean> {
    this.record("revokeInvite", inviteId)
    this.identityInvites = this.identityInvites.filter(invite => invite.inviteId !== inviteId)
    return true
  }
  async setMemberRole(request: { readonly userId: string; readonly role: string }): Promise<MemberDto> {
    this.record("setMemberRole", request)
    const current = this.identityMembers.find(member => member.userId === request.userId)
    if (current === undefined) throw new MatterError("identity/not-found", "missing member")
    const updated = { ...current, role: request.role }
    this.identityMembers = this.identityMembers.map(member => (member.userId === updated.userId ? updated : member))
    return updated
  }
  async removeMember(userId: string): Promise<boolean> {
    this.record("removeMember", userId)
    this.identityMembers = this.identityMembers.filter(member => member.userId !== userId)
    return true
  }
  async ownTokensList(): Promise<readonly PersonalTokenDto[]> {
    this.record("ownTokensList", undefined)
    return this.identityTokens
  }
  async createOwnToken(request: { readonly requestId: string; readonly name: string; readonly scopes: readonly string[] }): Promise<{ readonly tokenId: string; readonly token: string }> {
    this.record("createOwnToken", request)
    const created: PersonalTokenDto = {
      tokenId: `PAT-${String(this.identityTokens.length + 1)}`, userId: "USR-1",
      name: request.name, scopes: request.scopes, createdAt: 2,
    }
    this.identityTokens = [...this.identityTokens, created]
    return { tokenId: created.tokenId, token: `token-${request.name}` }
  }
  async revokeOwnToken(tokenId: string): Promise<boolean> {
    this.record("revokeOwnToken", tokenId)
    this.identityTokens = this.identityTokens.map(token => token.tokenId === tokenId ? { ...token, revokedAt: 9 } : token)
    return true
  }
  async rotateOwnToken(request: { readonly requestId: string; readonly tokenId: string; readonly name: string; readonly scopes: readonly string[] }): Promise<{ readonly tokenId: string; readonly token: string; readonly previousTokenId: string }> {
    this.record("rotateOwnToken", request)
    return { tokenId: "PAT-9", token: "rotated-token", previousTokenId: request.tokenId }
  }
  async eventsPoll(since: number, limit?: number): Promise<EventPollResult> {
    this.record("eventsPoll", { since, limit })
    const nextResult = this.pollResults.shift()
    if (nextResult !== undefined) return nextResult
    return { events: [], next: since, reset: false }
  }
  async systemStatus(): Promise<SystemStatusDto> {
    this.record("systemStatus", undefined)
    return this.systemStatusValue
  }
  async systemTest(): Promise<SystemTestDto> {
    this.record("systemTest", undefined)
    return this.systemTestValue
  }
  private replaceIssue(updated: IssueDto): void {
    this.issues = this.issues.map(item => (item.id === updated.id ? updated : item))
  }
  last(method: string): unknown {
    const call = [...this.calls].reverse().find(item => item.method === method)
    return call?.input
  }
  count(method: string): number {
    return this.calls.filter(item => item.method === method).length
  }
}

class FakeDialog {
  opened: string[] = []
  closed = 0
  prompts: Array<string | null> = []
  confirms: boolean[] = []
  Open(id: string): void { this.opened.push(id) }
  Close(): void { this.closed += 1 }
  async ConfirmAsync(): Promise<boolean> { return this.confirms.shift() ?? false }
  async PromptAsync(): Promise<string | null> { return this.prompts.shift() ?? null }
}

function harness() {
  const source = new FakeSource()
  const editors = {
    title: new FakeEditor(),
    content: new FakeEditor(),
    search: new FakeEditor(),
    closeReason: new FakeEditor(),
    createTitle: new FakeEditor(),
    createDescription: new FakeEditor(),
    createLabels: new FakeEditor(),
    createDueDate: new FakeEditor(),
  }
  const stores = {
    views: new FakeStore<any>({ views: [{ id: "default", name: null, mode: "list", groupBy: "status", sortBy: "updated", showCompleted: true, compact: false, filters: { statuses: [], priorities: [], types: [], query: "" } }], activeId: "default" }),
    prefs: new FakeStore<any>({ splitWidth: 320, contentPreview: false }),
    recent: new FakeStore<any>({ issueIds: [] }),
    eventsCursor: new FakeStore<number>(0),
  }
  const dialog = new FakeDialog()
  const toasts: Array<{ kind: string; title: string; description?: string }> = []
  const settingsOpened: Array<string | undefined> = []
  const external: string[] = []
  let idCounter = 0
  let nowValue = 1000
  const changed = { version: 0, Fire() { this.version += 1 }, Version() { return this.version } }
  const controller = new MatterController({
    source,
    editors,
    stores,
    dialog,
    toast: {
      Success: (title, description) => { toasts.push({ kind: "success", title, ...(description === undefined ? {} : { description }) }) },
      Error: (title, description) => { toasts.push({ kind: "error", title, ...(description === undefined ? {} : { description }) }) },
    },
    layout: { OpenSettings: (pageId) => { settingsOpened.push(pageId) } },
    system: {
      RandomId: () => `id-${(idCounter += 1)}`,
      Now: () => (nowValue += 1),
      OpenExternal: url => { external.push(url) },
    },
    translate: key => key,
    changed,
  })
  return { controller, source, editors, stores, dialog, toasts, settingsOpened, external, changed }
}

// Read mutable state through helpers so earlier assertions do not narrow away later transitions.
function connectionOf(controller: MatterController): { code: string; message: string } | null {
  return controller.state.connection
}
function testResultOf(controller: MatterController): MatterController["state"]["system"]["testResult"] {
  return controller.state.system.testResult
}

test("prefs and recent normalize malformed persisted values", () => {
  assert.deepEqual(normalizePrefs(null), { splitWidth: 320, contentPreview: false })
  assert.deepEqual(normalizePrefs({ splitWidth: 10, contentPreview: true }), { splitWidth: 240, contentPreview: true })
  assert.deepEqual(normalizePrefs({ splitWidth: 9999 }), { splitWidth: 640, contentPreview: false })
  assert.deepEqual(normalizeRecent({ issueIds: ["ISS-1", 3, "ISS-2"] }), { issueIds: ["ISS-1", "ISS-2"] })
  assert.equal(failureText(key => (key === "error.conflict" ? "conflict!" : key), { code: "issue/conflict", message: "m" }), "conflict!")
  assert.equal(failureText(key => key, { code: "custom/code", message: "raw" }), "raw")
})

test("initial list load, error state, connection retry and settings guidance", async () => {
  const { controller, source, settingsOpened } = harness()
  await controller.ensureIssuesLoaded()
  assert.equal(controller.state.issues.status, "ready")
  assert.equal(controller.state.issues.items.length, 2)
  assert.equal(controller.state.connection, null)
  controller.openSettings()
  assert.deepEqual(settingsOpened, ["matter"])

  source.failures["issuesList"] = new MatterError("matter/unreachable", "down")
  await controller.refreshIssues()
  assert.equal(controller.state.issues.status, "ready")
  assert.equal(controller.state.issues.items.length, 2)
  assert.equal(connectionOf(controller)?.code, "matter/unreachable")
  assert.equal(controller.state.issues.failure?.code, "matter/unreachable")

  delete source.failures["issuesList"]
  await controller.retryConnection()
  assert.equal(controller.state.connection, null)
  assert.equal(controller.state.issues.failure, undefined)
})

test("initial list failure shows an error state and system test stores its result", async () => {
  const { controller, source } = harness()
  source.issues = []
  source.failures["issuesList"] = new MatterError("matter/not-configured", "no url")
  await controller.ensureIssuesLoaded()
  assert.equal(controller.state.issues.status, "error")
  assert.equal(controller.state.issues.failure?.code, "matter/not-configured")
  assert.equal(connectionOf(controller)?.code, "matter/not-configured")

  await controller.loadSystemStatus()
  assert.equal(controller.state.system.status?.configured, true)
  await controller.testConnection()
  assert.equal(controller.state.system.testResult?.ok, true)
  assert.equal(controller.state.system.testing, false)

  source.failures["systemTest"] = new MatterError("matter/unauthorized", "bad token")
  await controller.testConnection()
  assert.equal(testResultOf(controller)?.ok, false)
  const failedTest = testResultOf(controller)
  if (failedTest?.ok === false) {
    assert.equal(failedTest.failure.code, "matter/unauthorized")
  }
})

test("views persist, search syncs with the active view and copy/rename/delete use host prompts", async () => {
  const { controller, editors, stores, dialog } = harness()
  controller.patchActiveView({ mode: "board", groupBy: "priority", showCompleted: false, compact: true, sortBy: "title" })
  assert.equal(controller.activeView().mode, "board")
  assert.equal(stores.views.Get().views[0].mode, "board")
  assert.equal(stores.views.Get().views[0].showCompleted, false)

  editors.search.type("login")
  assert.equal(controller.activeView().filters.query, "login")
  assert.equal(stores.views.Get().views[0].filters.query, "login")

  dialog.prompts.push("Sprint view")
  await controller.addView()
  assert.equal(controller.activeView().name, "Sprint view")
  assert.equal(controller.state.views.views.length, 2)
  assert.equal(editors.search.Text(), "login")
  assert.equal(controller.state.views.activeId !== "default", true)

  dialog.prompts.push("Renamed view")
  await controller.renameActiveView()
  assert.equal(controller.activeView().name, "Renamed view")

  controller.setActiveView("default")
  assert.equal(controller.activeView().filters.query, "login")
  editors.search.type("other")
  controller.setActiveView(controller.state.views.views[1]!.id)
  assert.equal(controller.activeView().filters.query, "login")
  assert.equal(editors.search.Text(), "login")

  dialog.confirms.push(true)
  await controller.deleteActiveView()
  assert.equal(controller.state.views.views.length, 1)
  assert.equal(controller.state.views.activeId, "default")
  controller.toggleFilterList("statuses", "todo")
  assert.deepEqual(controller.activeView().filters.statuses, ["todo"])
  controller.toggleFilterList("statuses", "todo")
  assert.deepEqual(controller.activeView().filters.statuses, [])
  controller.clearFilters()
  assert.equal(controller.activeView().filters.query, "")
})

test("opening an issue loads detail, editor and references and records recents", async () => {
  const { controller, source, stores } = harness()
  await controller.ensureIssuesLoaded()
  await controller.openIssue("ISS-1")
  assert.equal(controller.state.selectedIssueId, "ISS-1")
  assert.equal(controller.state.detail?.status, "ready")
  assert.equal(controller.state.detail?.detail?.issue.title, "First issue")
  assert.equal(controller.state.detail?.editor?.md, "# First")
  assert.equal(controller.state.detail?.references?.status, "ok")
  assert.deepEqual(stores.recent.Get().issueIds, ["ISS-1"])
  await controller.openIssue("ISS-2")
  assert.deepEqual(stores.recent.Get().issueIds, ["ISS-2", "ISS-1"])
  controller.closeDetail()
  assert.equal(controller.state.selectedIssueId, null)

  source.failures["issuesGet"] = new MatterError("issue/not-found", "gone")
  await controller.openIssue("ISS-404")
  assert.equal(controller.state.detail?.status, "error")
  assert.equal(controller.state.detail?.failure?.code, "issue/not-found")
  controller.retryDetail()
  await new Promise<void>(resolve => setTimeout(resolve, 0))
  assert.equal(controller.state.detail?.status, "error")
})

test("title and field edits send revisions, reload metadata and surface conflict errors", async () => {
  const { controller, source, editors } = harness()
  await controller.ensureIssuesLoaded()
  await controller.openIssue("ISS-1")

  controller.startTitleEdit()
  assert.equal(controller.state.editingTitle, true)
  assert.equal(editors.title.Text(), "First issue")
  editors.title.type("Renamed issue")
  await controller.saveTitleEdit()
  assert.equal(controller.state.editingTitle, false)
  assert.deepEqual(source.last("issuesUpdate"), {
    issueId: "ISS-1",
    baseRev: 1,
    patch: { title: "Renamed issue" },
  })
  assert.equal(controller.state.detail?.detail?.issue.title, "Renamed issue")

  controller.startTitleEdit()
  editors.title.type("   ")
  await controller.saveTitleEdit()
  assert.equal(controller.state.detail?.opError?.message, "issue.titleRequired")
  controller.cancelTitleEdit()

  assert.equal(await controller.updateFields({ priority: "p0" }), true)
  assert.equal(controller.state.detail?.detail?.issue.priority, "p0")
  assert.equal(await controller.updateFields({ labels: ["one", "two"] }), true)
  assert.deepEqual(controller.state.detail?.detail?.issue.labels, ["one", "two"])
  assert.equal(await controller.updateAssignees(["dylan", "lin"]), true)
  assert.equal(source.last("issuesSetAssignees") instanceof Object, true)
  assert.deepEqual(controller.state.detail?.detail?.assignees, ["dylan", "lin"])

  source.failures["issuesUpdate"] = new MatterError("issue/conflict", "stale", { issueId: "ISS-1", rev: 5 })
  assert.equal(await controller.updateFields({ priority: "p1" }), false)
  assert.equal(controller.state.detail?.opError?.code, "issue/conflict")
  assert.equal(controller.state.detail?.detail?.issue.priority, "p0")
  delete source.failures["issuesUpdate"]
})

test("status changes enforce the close gate and link-document removes a blocker", async () => {
  const { controller, source, editors, dialog, toasts } = harness()
  await controller.ensureIssuesLoaded()
  await controller.openIssue("ISS-1")

  await controller.requestStatusChange("ISS-1", "in_progress")
  assert.equal(controller.state.detail?.detail?.issue.status, "in_progress")

  await controller.requestStatusChange("ISS-1", "done")
  assert.equal(controller.state.closeGate?.issueId, "ISS-1")
  assert.equal(dialog.opened.includes("closeGate"), true)
  assert.equal(source.last("issuesSetStatus")?.toString() !== undefined, true)

  await controller.submitCloseGate()
  assert.equal(controller.state.closeGate?.error?.message, "closeGate.reasonRequired")

  editors.closeReason.type("Superseded by DOC-1, no new file needed")
  await controller.submitCloseGate()
  const request = source.last("issuesSetStatus") as SetStatusRequest
  assert.equal(request.status, "done")
  assert.equal(request.noDeliverableReason, "Superseded by DOC-1, no new file needed")
  assert.equal(controller.state.closeGate, null)
  assert.equal(controller.state.detail?.detail?.issue.status, "done")
  assert.equal(dialog.closed >= 1, true)
  assert.equal(toasts.some(toast => toast.kind === "success"), true)

  await controller.openIssue("ISS-2")
  assert.equal(controller.state.detail?.detail?.links.some(link => link.role === "deliverable"), true)
  await controller.requestStatusChange("ISS-2", "done")
  assert.equal(controller.state.closeGate, null)
  const direct = source.last("issuesSetStatus") as SetStatusRequest
  assert.equal(direct.issueId, "ISS-2")
  assert.equal(direct.status, "done")
})

test("close gate can open the deliverable link dialog; linking refreshes links and references", async () => {
  const { controller, source, dialog, toasts } = harness()
  await controller.openIssue("ISS-1")
  await controller.requestStatusChange("ISS-1", "done")
  assert.equal(controller.state.closeGate !== null, true)
  controller.closeGateOpenLink()
  assert.equal(controller.state.closeGate, null)
  assert.equal(controller.state.linkDialog?.preferredRole, "deliverable")
  assert.equal(controller.state.linkDialog?.role, "deliverable")
  assert.equal(dialog.opened.includes("linkDocument"), true)
  await new Promise<void>(resolve => setTimeout(resolve, 0))
  assert.equal(controller.state.documents.status, "ready")
  assert.equal(controller.state.documents.items.length, 2)

  dialog.opened = []
  controller.openLinkDialog("ISS-1", "First issue")
  await controller.submitLinkDocument()
  assert.equal(controller.state.linkDialog?.error?.message, "link.selectDocumentRequired")
  controller.setLinkDocument("DOC-2")
  controller.setLinkRole("spec")
  await controller.submitLinkDocument()
  const linkRequest = source.last("issuesLinkDocument") as LinkDocumentRequest
  assert.deepEqual(linkRequest, { issueId: "ISS-1", documentId: "DOC-2", role: "spec" })
  assert.equal(controller.state.linkDialog, null)
  assert.equal(controller.state.detail?.detail?.links.some(link => link.role === "spec"), true)
  assert.equal(controller.state.detail?.references?.status, "ok")
  assert.equal(toasts.some(toast => toast.title === "link.linked"), true)

  dialog.confirms.push(true)
  await controller.unlinkDocument({ documentId: "DOC-2", role: "spec" })
  const unlinkRequest = source.last("issuesUnlinkDocument") as LinkDocumentRequest
  assert.deepEqual(unlinkRequest, { issueId: "ISS-1", documentId: "DOC-2", role: "spec" })
  assert.equal(controller.state.detail?.detail?.links.length, 0)
  assert.equal(source.count("issuesUnlinkDocument"), 1)
  await controller.unlinkDocument({ documentId: "DOC-1", role: "deliverable" })
  assert.equal(source.count("issuesUnlinkDocument"), 1)
})

test("create issue validates fields, generates a request id, respects create-more and opens the result", async () => {
  const { controller, source, editors, dialog, toasts } = harness()
  await controller.ensureIssuesLoaded()
  controller.openCreateIssue()
  assert.equal(dialog.opened.at(-1), "createIssue")

  await controller.submitCreateIssue()
  assert.equal(controller.state.create.error?.message, "create.titleRequired")

  editors.createTitle.type("New issue")
  editors.createDueDate.type("tomorrow")
  await controller.submitCreateIssue()
  assert.equal(controller.state.create.error?.message, "create.dueInvalid")

  editors.createDueDate.type("2026-12-31")
  editors.createLabels.type("auth, ui, auth")
  editors.createDescription.type("Body text")
  controller.setCreateField({ issueType: "bug", priority: "p1", more: true })
  await controller.submitCreateIssue()
  const request = source.last("issuesCreate") as CreateIssueRequest
  assert.equal(request.title, "New issue")
  assert.equal(request.issueType, "bug")
  assert.equal(request.priority, "p1")
  assert.deepEqual(request.labels, ["auth", "ui"])
  assert.equal(request.dueDate, "2026-12-31")
  assert.equal(request.md, "Body text")
  assert.equal(request.requestId, "id-1")
  assert.equal(controller.state.create.busy, false)
  assert.equal(controller.state.create.more, true)
  assert.equal(editors.createTitle.Text(), "")
  assert.equal(controller.state.issues.items.some(item => item.id === "ISS-3"), true)
  assert.equal(toasts.some(toast => toast.title === "create.created"), true)
  assert.equal(controller.state.selectedIssueId, null)

  editors.createTitle.type("Second issue")
  controller.setCreateField({ issueType: "feature", priority: "", more: false })
  const closedBefore = dialog.closed
  await controller.submitCreateIssue()
  assert.equal(dialog.closed, closedBefore + 1)
  assert.equal(controller.state.selectedIssueId, "ISS-4")
  assert.equal(controller.state.detail?.detail?.issue.title, "Second issue")
  assert.equal((source.last("issuesCreate") as CreateIssueRequest).requestId, "id-2")

  source.failures["issuesCreate"] = new MatterError("issue/conflict", "nope")
  controller.openCreateIssue()
  editors.createTitle.type("Failing issue")
  await controller.submitCreateIssue()
  assert.equal(controller.state.create.error?.code, "issue/conflict")
  assert.equal(controller.state.create.busy, false)
})

test("content editing auto-saves through updateContent and keeps drafts on conflict", async () => {
  const { controller, source, editors } = harness()
  await controller.openIssue("ISS-1")
  controller.startContentEdit()
  assert.equal(controller.state.editingContent, true)
  assert.equal(editors.content.Text(), "# First")
  editors.content.type("# Updated")
  assert.equal(controller.state.contentDirty, true)
  await controller.flushContentSave()
  const request = source.last("issuesUpdateContent") as UpdateIssueContentRequest
  assert.deepEqual(request, { issueId: "ISS-1", baseContentRev: 3, md: "# Updated" })
  assert.equal(controller.state.contentSaving, "saved")
  assert.equal(controller.state.contentDirty, false)
  assert.equal(controller.state.detail?.editor?.md, "# Updated")
  assert.equal(controller.state.detail?.editor?.contentRev, 4)

  editors.content.type("# Updated again")
  source.failures["issuesUpdateContent"] = new MatterError("issue/conflict", "stale content")
  await controller.flushContentSave()
  assert.equal(controller.state.contentSaving, "error")
  assert.equal(controller.state.contentError?.code, "issue/conflict")
  assert.equal(controller.state.contentDirty, true)
  assert.equal(editors.content.Text(), "# Updated again")
  delete source.failures["issuesUpdateContent"]
  controller.cancelContentEdit()
  assert.equal(controller.state.editingContent, false)
  assert.equal(controller.state.contentDirty, false)
})

test("projects and documents load lazily and event polling invalidates caches and cursors", async () => {
  const { controller, source, stores } = harness()
  await controller.ensureIssuesLoaded()
  await controller.openIssue("ISS-1")
  await controller.loadProjects()
  assert.equal(controller.state.projects.status, "ready")
  assert.equal(controller.state.projects.items[0]?.id, "PRJ-1")
  await controller.loadProjects()
  assert.equal(source.count("projectsList"), 1)

  const beforeList = source.count("issuesList")
  const beforeGet = source.count("issuesGet")
  source.pollResults.push({
    events: [{ seq: 11, type: "issue/changed", entityKind: "issue", entityId: "ISS-1", at: 1 }],
    next: 11,
    reset: false,
  })
  await controller.pollOnce()
  assert.equal(stores.eventsCursor.Get(), 11)
  assert.equal(source.count("issuesList"), beforeList + 1)
  assert.equal(source.count("issuesGet"), beforeGet + 1)
  assert.equal(controller.state.connection, null)

  source.pollResults.push({ events: [], next: 50, reset: true })
  controller.state.documents = { status: "ready", items: [] }
  controller.state.projects = { status: "ready", items: [] }
  await controller.pollOnce()
  assert.equal(controller.state.documents.status, "idle")
  assert.equal(controller.state.projects.status, "idle")
  assert.equal(stores.eventsCursor.Get(), 50)

  source.failures["eventsPoll"] = new MatterError("matter/unreachable", "offline")
  await controller.pollOnce()
  assert.equal(connectionOf(controller)?.code, "matter/unreachable")
  assert.equal(controller.state.system.testResult, undefined)

  delete source.failures["eventsPoll"]
  await controller.retryConnection()
  assert.equal(controller.state.connection, null)
})

test("members and tokens load and mutate through identity methods", async () => {
  const { controller, source } = harness()
  await controller.ensureMembersLoaded()
  assert.equal(controller.state.members.status, "ready")
  assert.equal(controller.state.members.members.length, 2)
  assert.equal(controller.state.members.me?.userId, "USR-1")
  assert.equal(controller.state.members.tokens[0]?.name, "cli")
  assert.equal(controller.state.members.workspace?.name, "Acme")
  await controller.updateWorkspace("Acme Delivery", "One instance, one organization")
  assert.deepEqual(source.last("workspaceUpdate"), { name: "Acme Delivery", description: "One instance, one organization" })
  assert.equal(controller.state.members.workspace?.name, "Acme Delivery")

  await controller.changeMemberRole("USR-2", "admin")
  assert.equal(source.identityMembers.find(member => member.userId === "USR-2")?.role, "admin")
  assert.deepEqual(source.last("setMemberRole"), { userId: "USR-2", role: "admin" })

  await controller.inviteMember("new@example.com", "member")
  assert.equal(controller.state.membersSecret?.kind, "invite")
  assert.equal(controller.state.membersSecret?.text, "invite-new@example.com")
  assert.equal(controller.state.members.invites[0]?.email, "new@example.com")

  const inviteId = controller.state.members.invites[0]?.inviteId ?? ""
  await controller.revokeInvite(inviteId)
  assert.equal(controller.state.members.invites.length, 0)

  await controller.createOwnToken("ci", ["resource.view", "issue.write"])
  assert.equal(controller.state.membersSecret?.kind, "token")
  assert.equal(controller.state.membersSecret?.text, "token-ci")
  assert.equal(controller.state.members.tokens.length, 2)

  await controller.rotateOwnToken(controller.state.members.tokens[0]!)
  assert.equal(controller.state.membersSecret?.text, "rotated-token")
  await controller.revokeOwnToken("PAT-1")
  assert.equal(controller.state.members.tokens.find(token => token.tokenId === "PAT-1")?.revokedAt, 9)

  await controller.removeMember("USR-2")
  assert.equal(controller.state.members.members.length, 1)

  source.failures["setMemberRole"] = new MatterError("identity/forbidden", "not allowed")
  await controller.changeMemberRole("USR-1", "viewer")
  assert.equal(controller.state.members.failure?.code, "identity/forbidden")
})

test("reference retry and dismiss helpers update state cleanly", async () => {
  const { controller, source, dialog } = harness()
  await controller.openIssue("ISS-1")
  source.failures["issueReferences"] = new MatterError("matter/unreachable", "down")
  controller.retryReferences()
  await new Promise<void>(resolve => setTimeout(resolve, 0))
  assert.equal(controller.state.detail?.referencesFailure?.code, "matter/unreachable")
  delete source.failures["issueReferences"]
  controller.retryReferences()
  await new Promise<void>(resolve => setTimeout(resolve, 0))
  assert.equal(controller.state.detail?.referencesFailure, undefined)
  assert.equal(controller.state.detail?.references?.status, "ok")

  controller.openCreateIssue()
  controller.closeCurrentDialog()
  assert.equal(dialog.closed, 1)
  controller.openLinkDialog("ISS-1", "First issue")
  controller.dismissLinkDialog()
  assert.equal(controller.state.linkDialog, null)
  controller.openCloseGate("ISS-1", "First issue", 1)
  controller.dismissCloseGate()
  assert.equal(controller.state.closeGate, null)
})
