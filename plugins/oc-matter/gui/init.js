"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);

// gui-src/init.ts
var import_plugin = __toESM(require("@opencode/plugin"), 1);

// gui-src/errors.ts
var MatterError = class extends Error {
  constructor(code, message, details) {
    super(message);
    /** Stable machine-routable failure code. */
    __publicField(this, "code");
    /** Structured details, when any. */
    __publicField(this, "details");
    this.name = new.target.name;
    this.code = code;
    this.details = details;
  }
};
function asMatterError(error) {
  if (error instanceof MatterError) return error;
  if (error instanceof Error) return new MatterError("matter/unknown", error.message);
  return new MatterError("matter/unknown", String(error));
}
function errorCodeOf(error) {
  if (error instanceof MatterError) return error.code;
  if (typeof error === "object" && error !== null && typeof error.code === "string") {
    return error.code;
  }
  return "matter/unknown";
}
function errorMessageOf(error) {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && typeof error.message === "string") {
    return error.message;
  }
  return String(error);
}
function isConflictError(error) {
  const code = errorCodeOf(error);
  return code.endsWith("/conflict");
}
function isConfigurationError(error) {
  const code = errorCodeOf(error);
  return code === "matter/not-configured" || code === "matter/unauthorized" || code === "identity/unauthorized";
}
function isConnectionError(error) {
  const code = errorCodeOf(error);
  return code === "matter/unreachable" || code === "matter/invalid-response" || code === "matter/rpc-unavailable" || code === "http/transport-failed";
}

// gui-src/types.ts
var ISSUE_STATUSES = ["backlog", "todo", "in_progress", "in_review", "done", "canceled", "duplicate"];
var ISSUE_TYPES = ["feature", "bug", "task"];
var ISSUE_PRIORITIES = ["p0", "p1", "p2", "p3", "none"];
var DOCUMENT_LINK_ROLES = [
  "proposal",
  "decision",
  "spec",
  "plan",
  "report",
  "reference",
  "deliverable",
  "review",
  "postmortem",
  "upgrade-guide"
];

// gui-src/domain/issue-view.ts
var COMPLETED_STATUSES = ["done", "canceled", "duplicate"];
var BOARD_STATUSES = ["backlog", "todo", "in_progress", "in_review", "done"];
var CLOSED_STATUSES = ["canceled", "duplicate"];
var DEFAULT_VIEW_ID = "default";
function emptyFilter() {
  return { statuses: [], priorities: [], types: [], query: "" };
}
function defaultViewsState() {
  return {
    views: [
      {
        id: DEFAULT_VIEW_ID,
        name: null,
        mode: "list",
        groupBy: "status",
        sortBy: "updated",
        showCompleted: true,
        compact: false,
        filters: emptyFilter()
      }
    ],
    activeId: DEFAULT_VIEW_ID
  };
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function stringList(value, known) {
  if (!Array.isArray(value)) return [];
  const strings = value.filter((item) => typeof item === "string");
  if (known === void 0) return [...new Set(strings)];
  return [...new Set(strings.filter((item) => known.includes(item)))];
}
function viewOf(raw, index) {
  if (!isRecord(raw)) return void 0;
  const id = typeof raw["id"] === "string" && raw["id"] !== "" ? raw["id"] : void 0;
  if (id === void 0) return void 0;
  const mode = raw["mode"] === "board" ? "board" : "list";
  const groupBy = raw["groupBy"];
  const group = groupBy === "priority" || groupBy === "assignee" || groupBy === "none" || groupBy === "status" ? groupBy : "status";
  const sortByRaw = raw["sortBy"];
  const sortBy = sortByRaw === "created" || sortByRaw === "priority" || sortByRaw === "title" || sortByRaw === "updated" ? sortByRaw : "updated";
  const filtersRaw = isRecord(raw["filters"]) ? raw["filters"] : {};
  return {
    id,
    name: typeof raw["name"] === "string" ? raw["name"] : null,
    mode,
    groupBy: group,
    sortBy,
    showCompleted: raw["showCompleted"] !== false,
    compact: raw["compact"] === true,
    filters: {
      statuses: stringList(filtersRaw["statuses"], ISSUE_STATUSES),
      priorities: stringList(filtersRaw["priorities"], ISSUE_PRIORITIES),
      types: stringList(filtersRaw["types"], ISSUE_TYPES),
      query: typeof filtersRaw["query"] === "string" ? filtersRaw["query"] : ""
    }
  };
}
function normalizeViewsState(value) {
  if (!isRecord(value) || !Array.isArray(value["views"])) return defaultViewsState();
  const views = [];
  for (let index = 0; index < value["views"].length; index += 1) {
    const view = viewOf(value["views"][index], index);
    if (view !== void 0 && !views.some((existing) => existing.id === view.id)) views.push(view);
  }
  if (views.length === 0) return defaultViewsState();
  const requested = typeof value["activeId"] === "string" ? value["activeId"] : "";
  const activeId = views.some((view) => view.id === requested) ? requested : views[0]?.id ?? DEFAULT_VIEW_ID;
  return { views, activeId };
}
function activeViewOf(state) {
  return state.views.find((view) => view.id === state.activeId) ?? state.views[0] ?? defaultViewsState().views[0];
}
function withView(state, view) {
  const views = state.views.map((existing) => existing.id === view.id ? view : existing);
  return { views, activeId: state.activeId };
}
function addCopiedView(state, id, name) {
  const current = activeViewOf(state);
  const copied = { ...current, id, name, filters: { ...current.filters } };
  return { views: [...state.views, copied], activeId: id };
}
function removeView(state, id) {
  if (id === DEFAULT_VIEW_ID) return state;
  const views = state.views.filter((view) => view.id !== id);
  if (views.length === 0) return defaultViewsState();
  const activeId = state.activeId === id ? views[0]?.id ?? DEFAULT_VIEW_ID : state.activeId;
  return { views, activeId };
}
function renameView(state, id, name) {
  const trimmed = name.trim();
  if (trimmed === "") return state;
  return {
    ...state,
    views: state.views.map((view) => view.id === id ? { ...view, name: trimmed } : view)
  };
}
function matchesQuery(issue, query) {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  const haystack = [
    issue.id,
    issue.title,
    ...issue.labels,
    ...issue.areas,
    ...issue.assignees ?? [],
    issue.issueType,
    issue.status
  ].join("\n").toLowerCase();
  return haystack.includes(needle);
}
function filterIssues(issues, view) {
  const filters = view.filters;
  return issues.filter((issue) => {
    if (issue.deletedAt !== void 0) return false;
    if (!view.showCompleted && COMPLETED_STATUSES.includes(issue.status)) return false;
    if (filters.statuses.length > 0 && !filters.statuses.includes(issue.status)) return false;
    if (filters.priorities.length > 0 && !filters.priorities.includes(issue.priority ?? "none")) return false;
    if (filters.types.length > 0 && !filters.types.includes(issue.issueType)) return false;
    return matchesQuery(issue, filters.query);
  });
}
function compareTitles(left, right) {
  return left.title.localeCompare(right.title, void 0, { sensitivity: "base", numeric: true }) || left.id.localeCompare(right.id);
}
function priorityRank(priority) {
  const index = ISSUE_PRIORITIES.indexOf(priority ?? "none");
  return index === -1 ? ISSUE_PRIORITIES.length : index;
}
function sortIssues(issues, sortBy) {
  const copy = [...issues];
  copy.sort((left, right) => {
    switch (sortBy) {
      case "created":
        return right.createdAt - left.createdAt || left.id.localeCompare(right.id);
      case "priority":
        return priorityRank(left.priority) - priorityRank(right.priority) || compareTitles(left, right);
      case "title":
        return compareTitles(left, right);
      case "updated":
      default:
        return right.updatedAt - left.updatedAt || right.createdAt - left.createdAt || left.id.localeCompare(right.id);
    }
  });
  return copy;
}
function groupIssues(issues, groupBy) {
  if (groupBy === "none") return [{ key: "all", issues: [...issues] }];
  if (groupBy === "status") {
    return ISSUE_STATUSES.map((status) => ({
      key: status,
      issues: issues.filter((issue) => issue.status === status)
    })).filter((group) => group.issues.length > 0);
  }
  if (groupBy === "priority") {
    return ISSUE_PRIORITIES.map((priority) => ({
      key: priority,
      issues: issues.filter((issue) => (issue.priority ?? "none") === priority)
    })).filter((group) => group.issues.length > 0);
  }
  const buckets = /* @__PURE__ */ new Map();
  for (const issue of issues) {
    const key = issue.assignees?.[0] ?? "";
    const bucket = buckets.get(key);
    if (bucket === void 0) buckets.set(key, [issue]);
    else bucket.push(issue);
  }
  return [...buckets.entries()].sort(([left], [right]) => {
    if (left === "" && right !== "") return 1;
    if (right === "" && left !== "") return -1;
    return left.localeCompare(right);
  }).map(([key, grouped]) => ({ key, issues: grouped }));
}
function listRows(issues, view, collapsedGroups) {
  const filtered = sortIssues(filterIssues(issues, view), view.sortBy);
  const groups = groupIssues(filtered, view.groupBy);
  const rows = [];
  for (const group of groups) {
    const groupKey = `${view.groupBy}:${group.key}`;
    const collapsed = collapsedGroups[groupKey] === true;
    if (view.groupBy !== "none") rows.push({ kind: "group", key: groupKey, count: group.issues.length, collapsed });
    if (collapsed) continue;
    const sortedGroup = view.groupBy === "none" ? sortIssues(group.issues, view.sortBy) : sortIssues(group.issues, view.sortBy);
    for (const issue of sortedGroup) rows.push({ kind: "issue", key: `issue:${issue.id}`, issue });
  }
  return rows;
}
function boardColumns(issues, view) {
  const filtered = filterIssues(issues, view);
  const columns = BOARD_STATUSES.map((status) => ({
    key: status,
    status,
    issues: sortIssues(filtered.filter((issue) => issue.status === status), view.sortBy)
  }));
  const closed = filtered.filter((issue) => CLOSED_STATUSES.includes(issue.status));
  if (closed.length > 0 || view.showCompleted) {
    columns.push({ key: "closed", closed: true, issues: sortIssues(closed, view.sortBy) });
  }
  return columns;
}

// gui-src/controller.ts
function normalizePrefs(value) {
  const record = typeof value === "object" && value !== null ? value : {};
  const width = typeof record["splitWidth"] === "number" && Number.isFinite(record["splitWidth"]) ? record["splitWidth"] : 320;
  return {
    splitWidth: Math.max(240, Math.min(640, Math.round(width))),
    contentPreview: record["contentPreview"] === true
  };
}
function errorTextKey(code) {
  if (code === "matter/not-configured") return "error.notConfigured";
  if (code === "remote-access/denied") return "error.denied";
  if (code === "matter/unauthorized" || code === "identity/unauthorized") return "error.unauthorized";
  if (code === "matter/unreachable" || isConnectionError({ code }) || code === "http/transport-failed") return "error.unreachable";
  if (code === "matter/invalid-response") return "error.invalidResponse";
  if (code === "matter/rpc-unavailable") return "error.rpcUnavailable";
  if (code === "http/invalid-request") return "error.invalidRequest";
  if (code.endsWith("/not-found")) return "error.notFound";
  if (code.endsWith("/conflict")) return "error.conflict";
  return "error.generic";
}
function failureText(translate, failure, fallbackMessage = "") {
  if (failure === void 0) return fallbackMessage;
  if (failure.code === "local/validation") return failure.message || fallbackMessage;
  const key = errorTextKey(failure.code);
  const translated = translate(key);
  if (key === "error.generic") return failure.message !== "" ? failure.message : translated;
  return translated === key ? failure.message || fallbackMessage || translated : translated;
}
function toFailure(error) {
  if (typeof error === "object" && error !== null) {
    const record = error;
    if (typeof record.code === "string" && typeof record.message === "string") {
      return { code: record.code, message: record.message };
    }
  }
  const matterError = asMatterError(error);
  return { code: matterError.code, message: matterError.message };
}
function splitList(text) {
  return [...new Set(text.split(/[,，\n]/).map((item) => item.trim()).filter((item) => item !== ""))];
}
function mergeListItem(issues, updated) {
  const index = issues.findIndex((issue) => issue.id === updated.id);
  if (index === -1) return [updated, ...issues];
  const copy = [...issues];
  copy[index] = updated;
  return copy;
}
function sortLabelText(link) {
  return `${link.documentId}:${link.role}`;
}
var MatterController = class {
  constructor(deps) {
    __publicField(this, "deps", deps);
    __publicField(this, "state");
    __publicField(this, "panelVisible", false);
    __publicField(this, "detailAttempt", 0);
    __publicField(this, "suppressSearch", false);
    __publicField(this, "suppressContent", false);
    __publicField(this, "contentTimer");
    __publicField(this, "saveContentPromise");
    __publicField(this, "polling", false);
    __publicField(this, "disposed", false);
    __publicField(this, "connections", []);
    const views = normalizeViewsState(deps.stores.views.Get());
    const prefs = normalizePrefs(deps.stores.prefs.Get());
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
      members: { status: "idle", members: [], invites: [], tokens: [] }
    };
    this.bindEditors();
    this.bindStores();
  }
  /** Stop timers and editor subscriptions. */
  dispose() {
    this.disposed = true;
    if (this.contentTimer !== void 0) clearTimeout(this.contentTimer);
    this.contentTimer = void 0;
    for (const connection of this.connections) connection.Disconnect?.();
    this.connections.length = 0;
  }
  /** Read the active saved view. */
  activeView() {
    return activeViewOf(this.state.views);
  }
  /** Host editor handles created once per setup. */
  get editors() {
    return this.deps.editors;
  }
  /** Monotonic version of the change signal for memo keys. */
  version() {
    return this.deps.changed.Version();
  }
  /** Fire a redraw unless disposed. */
  touch() {
    if (!this.disposed) this.deps.changed.Fire();
  }
  /** Attach to persistent stores so another window's edits apply here too. */
  bindStores() {
    const viewsChanged = (value) => {
      this.state.views = normalizeViewsState(value);
      this.syncSearchEditor();
      this.touch();
    };
    const prefsChanged = (value) => {
      this.state.prefs = normalizePrefs(value);
      this.state.contentPreview = this.state.prefs.contentPreview;
      this.touch();
    };
    const connections = this.deps.stores.views.Changed;
    if (connections !== void 0) {
      const handle = connections.Connect(viewsChanged);
      if (handle !== void 0) this.connections.push(handle);
    }
    const prefsSignals = this.deps.stores.prefs.Changed;
    if (prefsSignals !== void 0) {
      const handle = prefsSignals.Connect(prefsChanged);
      if (handle !== void 0) this.connections.push(handle);
    }
    this.syncSearchEditor();
  }
  /** Subscribe to editor input signals and schedule content saves. */
  bindEditors() {
    const editors = this.deps.editors;
    this.connections.push(editors.content.Changed.Connect((text) => this.onContentEdited(text)));
    this.connections.push(editors.content.FocusChanged.Connect((focused) => {
      if (!focused) void this.flushContentSave();
    }));
    this.connections.push(editors.search.Changed.Connect((text) => this.onSearchEdited(text)));
    this.connections.push(editors.title.Submitted.Connect(() => {
      if (this.state.editingTitle) void this.saveTitleEdit();
    }));
    this.connections.push(editors.title.KeyPressed.Connect((key) => {
      if (key === "Escape" && this.state.editingTitle) {
        this.cancelTitleEdit();
        return false;
      }
      return void 0;
    }));
  }
  // ---- saved views and filters ----
  saveViews(next) {
    this.state.views = next;
    this.deps.stores.views.Set(next);
    this.syncSearchEditor();
    this.touch();
  }
  syncSearchEditor() {
    const query = this.activeView().filters.query;
    if (this.deps.editors.search.Text() === query) return;
    this.suppressSearch = true;
    this.deps.editors.search.SetText(query);
    this.suppressSearch = false;
  }
  onSearchEdited(text) {
    if (this.suppressSearch) return;
    const view = this.activeView();
    if (view.filters.query === text) return;
    this.patchActiveFilters({ query: text }, false);
  }
  setActiveView(id) {
    if (!this.state.views.views.some((view) => view.id === id)) return;
    this.saveViews({ ...this.state.views, activeId: id });
  }
  patchActiveView(patch) {
    const view = { ...this.activeView(), ...patch };
    this.saveViews(withView(this.state.views, view));
  }
  setViewMode(mode) {
    this.patchActiveView({ mode });
  }
  setGroupBy(groupBy) {
    this.patchActiveView({ groupBy });
  }
  setSortBy(sortBy) {
    this.patchActiveView({ sortBy });
  }
  patchActiveFilters(patch, syncEditor = true) {
    const current = this.activeView();
    const next = { ...current, filters: { ...current.filters, ...patch } };
    this.saveViews(withView(this.state.views, next));
    if (!syncEditor) {
    }
  }
  toggleFilterList(kind, value) {
    const current = this.activeView().filters[kind];
    const next = current.includes(value) ? current.filter((item) => item !== value) : [...current, value];
    this.patchActiveFilters({ [kind]: next });
  }
  clearFilters() {
    this.patchActiveFilters(emptyFilter());
  }
  async addView() {
    const answer = await this.deps.dialog.PromptAsync({
      title: this.t("view.newTitle"),
      body: this.t("view.newBody"),
      placeholder: this.t("view.namePlaceholder"),
      confirmLabel: this.t("common.create"),
      cancelLabel: this.t("common.cancel")
    });
    if (answer === null || answer === void 0) return;
    const existing = new Set(this.state.views.views.map((view) => view.name).filter((name2) => name2 !== null));
    let name = answer.trim();
    if (name === "") {
      let index = this.state.views.views.length + 1;
      while (existing.has(this.t("view.copyName", { count: index }))) index += 1;
      name = this.t("view.copyName", { count: index });
    }
    const id = `view-${this.deps.system.RandomId().slice(0, 8)}`;
    this.saveViews(addCopiedView(this.state.views, id, name));
  }
  async renameActiveView() {
    const view = this.activeView();
    const currentName = view.name ?? this.t("view.defaultName");
    const answer = await this.deps.dialog.PromptAsync({
      title: this.t("view.renameTitle"),
      initial: currentName,
      placeholder: this.t("view.namePlaceholder"),
      confirmLabel: this.t("common.save"),
      cancelLabel: this.t("common.cancel")
    });
    if (answer === null || answer === void 0 || answer.trim() === "") return;
    this.saveViews(renameView(this.state.views, view.id, answer));
  }
  async deleteActiveView() {
    const view = this.activeView();
    if (view.id === "default") return;
    const confirmed = await this.deps.dialog.ConfirmAsync({
      title: this.t("view.deleteTitle", { name: view.name ?? "" }),
      body: this.t("view.deleteBody"),
      confirmLabel: this.t("common.delete"),
      cancelLabel: this.t("common.cancel"),
      destructive: true
    });
    if (!confirmed) return;
    this.saveViews(removeView(this.state.views, view.id));
  }
  toggleGroupCollapsed(groupKey) {
    this.state.collapsedGroups = { ...this.state.collapsedGroups, [groupKey]: !this.state.collapsedGroups[groupKey] };
    this.touch();
  }
  // ---- preferences ----
  setSplitWidth(width) {
    const prefs = normalizePrefs({ ...this.state.prefs, splitWidth: width });
    this.state.prefs = prefs;
    this.deps.stores.prefs.Set(prefs);
    this.touch();
  }
  toggleContentPreview() {
    const prefs = normalizePrefs({ ...this.state.prefs, contentPreview: !this.state.prefs.contentPreview });
    this.state.prefs = prefs;
    this.state.contentPreview = prefs.contentPreview;
    this.deps.stores.prefs.Set(prefs);
    this.touch();
  }
  // ---- connection and system ----
  async loadSystemStatus() {
    try {
      const status = await this.deps.source.systemStatus();
      if (this.disposed) return;
      this.state.system = { ...this.state.system, status, statusFailure: void 0 };
      this.touch();
    } catch (error) {
      if (this.disposed) return;
      this.state.system = { ...this.state.system, statusFailure: toFailure(error) };
      this.touch();
    }
  }
  async testConnection() {
    if (this.state.system.testing) return;
    this.state.system = { ...this.state.system, testing: true, testResult: void 0 };
    this.touch();
    try {
      const value = await this.deps.source.systemTest();
      if (this.disposed) return;
      this.state.system = { ...this.state.system, testing: false, testResult: { ok: true, value } };
      this.state.connection = null;
      this.touch();
    } catch (error) {
      if (this.disposed) return;
      const failure = toFailure(error);
      this.state.system = { ...this.state.system, testing: false, testResult: { ok: false, failure } };
      if (isConfigurationError(error) || isConnectionError(error)) this.state.connection = failure;
      this.touch();
    }
  }
  openSettings() {
    this.deps.layout.OpenSettings("matter");
  }
  // ---- identity management ----
  async ensureMembersLoaded() {
    if (this.state.members.status === "idle") await this.refreshMembers();
  }
  async refreshMembersState() {
    const source = this.deps.source;
    if (source.membersList === void 0 || source.ownTokensList === void 0) {
      throw new MatterError("matter/rpc-unavailable", "Identity management is not available in this plugin");
    }
    const [members, invites, tokens, me, workspace] = await Promise.all([
      source.membersList(),
      source.invitesList === void 0 ? Promise.resolve([]) : source.invitesList(),
      source.ownTokensList(),
      source.whoami === void 0 ? Promise.resolve(void 0) : source.whoami().catch(() => void 0),
      source.workspaceGet === void 0 ? Promise.resolve(void 0) : source.workspaceGet().catch(() => void 0)
    ]);
    if (this.disposed) return;
    this.state.members = {
      status: "ready",
      members: [...members],
      invites: [...invites],
      tokens: [...tokens],
      ...me === void 0 ? {} : { me },
      ...workspace === void 0 ? {} : { workspace }
    };
    this.touch();
  }
  async refreshMembers() {
    if (this.state.members.status === "loading") return;
    this.state.members = { ...this.state.members, status: "loading", failure: void 0 };
    this.touch();
    try {
      await this.refreshMembersState();
      this.state.connection = null;
    } catch (error) {
      if (this.disposed) return;
      const failure = toFailure(error);
      this.setConnectionFromError(error);
      this.state.members = { ...this.state.members, status: "error", failure };
      this.touch();
    }
  }
  async mutateMembers(action) {
    try {
      await action();
      this.state.members = { ...this.state.members, failure: void 0 };
      await this.refreshMembersState();
    } catch (error) {
      if (this.disposed) return;
      this.state.members = { ...this.state.members, failure: toFailure(error) };
      this.touch();
    }
  }
  identityRequestId() {
    return `oc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
  async updateWorkspace(name, description) {
    const source = this.deps.source;
    if (source.workspaceUpdate === void 0) return;
    await this.mutateMembers(async () => {
      const updated = await source.workspaceUpdate({ name, description });
      this.state.members = { ...this.state.members, workspace: updated };
    });
  }
  async changeMemberRole(userId, role) {
    const source = this.deps.source;
    if (source.setMemberRole === void 0) return;
    await this.mutateMembers(async () => {
      await source.setMemberRole({ userId, role });
    });
  }
  async removeMember(userId) {
    const source = this.deps.source;
    if (source.removeMember === void 0) return;
    await this.mutateMembers(async () => {
      await source.removeMember(userId);
    });
  }
  async inviteMember(email, role) {
    const source = this.deps.source;
    if (source.inviteMember === void 0) return;
    await this.mutateMembers(async () => {
      const created = await source.inviteMember({ requestId: this.identityRequestId(), email, role });
      this.state.membersSecret = { kind: "invite", text: created.token };
    });
  }
  async revokeInvite(inviteId) {
    const source = this.deps.source;
    if (source.revokeInvite === void 0) return;
    await this.mutateMembers(async () => {
      await source.revokeInvite(inviteId);
    });
  }
  async createOwnToken(name, scopes) {
    const source = this.deps.source;
    if (source.createOwnToken === void 0) return;
    await this.mutateMembers(async () => {
      const issued = await source.createOwnToken({ requestId: this.identityRequestId(), name, scopes });
      this.state.membersSecret = { kind: "token", text: issued.token };
    });
  }
  async revokeOwnToken(tokenId) {
    const source = this.deps.source;
    if (source.revokeOwnToken === void 0) return;
    await this.mutateMembers(async () => {
      await source.revokeOwnToken(tokenId);
    });
  }
  async rotateOwnToken(token) {
    const source = this.deps.source;
    if (source.rotateOwnToken === void 0) return;
    await this.mutateMembers(async () => {
      const rotated = await source.rotateOwnToken({
        requestId: this.identityRequestId(),
        tokenId: token.tokenId,
        name: `${token.name}-rotated`,
        scopes: token.scopes
      });
      this.state.membersSecret = { kind: "token", text: rotated.token };
    });
  }
  // ---- issue list and details ----
  setConnectionFromError(error) {
    if (isConfigurationError(error) || isConnectionError(error)) {
      this.state.connection = toFailure(error);
    }
  }
  async ensureIssuesLoaded() {
    if (this.state.issues.status === "idle") await this.refreshIssues();
  }
  async refreshIssues(options = {}) {
    if (this.state.issues.status === "loading" && !options.silent) return;
    const silent = options.silent === true && this.state.issues.status === "ready";
    if (!silent) {
      this.state.issues = { ...this.state.issues, status: "loading", failure: void 0 };
      this.touch();
    }
    try {
      const items = await this.deps.source.issuesList();
      if (this.disposed) return;
      this.state.issues = { status: "ready", items: [...items] };
      this.state.connection = null;
      this.touch();
    } catch (error) {
      if (this.disposed) return;
      const failure = toFailure(error);
      this.setConnectionFromError(error);
      if (this.state.issues.items.length === 0) {
        this.state.issues = { status: "error", items: [], failure };
      } else {
        this.state.issues = { ...this.state.issues, status: "ready", failure };
      }
      this.touch();
    }
  }
  async openIssue(issueId) {
    if (issueId.trim() === "") return;
    if (this.state.selectedIssueId === issueId && this.state.detail?.status === "ready") return;
    this.state.selectedIssueId = issueId;
    this.resetEditState();
    const recent = this.deps.stores.recent.Get();
    const issueIds = [issueId, ...recent.issueIds.filter((id) => id !== issueId)].slice(0, 8);
    this.deps.stores.recent.Set({ issueIds });
    await this.loadDetail(issueId, "full");
  }
  closeDetail() {
    this.detailAttempt += 1;
    this.state.selectedIssueId = null;
    this.state.detail = null;
    this.resetEditState();
    this.touch();
  }
  resetEditState() {
    if (this.contentTimer !== void 0) clearTimeout(this.contentTimer);
    this.contentTimer = void 0;
    this.state.editingTitle = false;
    this.state.editingContent = false;
    this.state.contentDirty = false;
    this.state.contentSaving = "idle";
    this.state.contentError = void 0;
  }
  /** Load one detail view; metadata mode keeps the editor draft and ready screen. */
  async loadDetail(issueId, mode) {
    const attempt = ++this.detailAttempt;
    const prior = this.state.detail?.issueId === issueId ? this.state.detail : void 0;
    const keepReady = mode === "metadata" && prior?.status === "ready";
    if (keepReady && prior !== void 0) {
      this.state.detail = { ...prior, referencesLoading: true, opError: void 0 };
    } else {
      this.state.detail = {
        issueId,
        status: "loading",
        editor: mode === "metadata" ? prior?.editor : void 0,
        editorLoading: mode === "full",
        references: mode === "metadata" ? prior?.references : void 0,
        referencesLoading: mode === "full" || mode === "metadata",
        ...prior?.opError === void 0 ? {} : { opError: prior.opError }
      };
      if (mode === "full") this.resetEditState();
      this.touch();
    }
    let detail;
    try {
      detail = await this.deps.source.issuesGet(issueId);
    } catch (error) {
      if (this.disposed || attempt !== this.detailAttempt) return;
      const failure = toFailure(error);
      this.setConnectionFromError(error);
      if (keepReady && this.state.detail?.issueId === issueId && this.state.detail.status === "ready") {
        this.state.detail = { ...this.state.detail, referencesLoading: false, opError: failure };
        this.touch();
        return;
      }
      this.state.detail = {
        issueId,
        status: "error",
        failure,
        editorLoading: false,
        referencesLoading: false
      };
      this.touch();
      return;
    }
    if (this.disposed || attempt !== this.detailAttempt) return;
    this.state.connection = null;
    this.state.issues = { ...this.state.issues, items: mergeListItem(this.state.issues.items, detail.issue) };
    const previous = this.state.detail;
    this.state.detail = {
      issueId,
      status: "ready",
      detail,
      editor: mode === "metadata" ? previous?.editor : void 0,
      editorLoading: mode === "full",
      references: mode === "metadata" ? previous?.references : void 0,
      referencesLoading: true,
      ...previous?.opError === void 0 ? {} : { opError: previous.opError }
    };
    this.touch();
    const editorTask = mode === "full" ? this.deps.source.issuesGetForEditor(issueId).then((editor) => {
      if (this.disposed || attempt !== this.detailAttempt) return;
      const current = this.state.detail;
      if (current?.issueId !== issueId) return;
      this.state.detail = {
        ...current,
        editor: { md: editor.md, blocksJson: editor.blocksJson, contentRev: editor.contentRev },
        editorLoading: false,
        editorFailure: void 0
      };
      if (this.state.editingContent) {
        this.suppressContent = true;
        this.deps.editors.content.SetText(editor.md);
        this.suppressContent = false;
      }
      this.touch();
    }).catch((error) => {
      if (this.disposed || attempt !== this.detailAttempt) return;
      const current = this.state.detail;
      if (current?.issueId !== issueId) return;
      this.state.detail = { ...current, editorLoading: false, editorFailure: toFailure(error) };
      this.touch();
    }) : Promise.resolve();
    const referencesTask = this.deps.source.issueReferences(issueId).then((references) => {
      if (this.disposed || attempt !== this.detailAttempt) return;
      const current = this.state.detail;
      if (current?.issueId !== issueId) return;
      this.state.detail = { ...current, references, referencesLoading: false, referencesFailure: void 0 };
      this.touch();
    }).catch((error) => {
      if (this.disposed || attempt !== this.detailAttempt) return;
      const current = this.state.detail;
      if (current?.issueId !== issueId) return;
      this.state.detail = { ...current, referencesLoading: false, referencesFailure: toFailure(error) };
      this.touch();
    });
    await Promise.allSettled([editorTask, referencesTask]);
  }
  retryDetail() {
    if (this.state.selectedIssueId !== null) void this.loadDetail(this.state.selectedIssueId, "full");
  }
  retryReferences() {
    const detail = this.state.detail;
    if (detail === null || detail.status !== "ready") return;
    const issueId = detail.issueId;
    this.state.detail = { ...detail, referencesLoading: true, referencesFailure: void 0 };
    this.touch();
    void this.deps.source.issueReferences(issueId).then((references) => {
      const current = this.state.detail;
      if (current?.issueId !== issueId) return;
      this.state.detail = { ...current, references, referencesLoading: false, referencesFailure: void 0 };
      this.touch();
    }).catch((error) => {
      const current = this.state.detail;
      if (current?.issueId !== issueId) return;
      this.state.detail = { ...current, referencesLoading: false, referencesFailure: toFailure(error) };
      this.touch();
    });
  }
  currentDetail() {
    return this.state.detail?.status === "ready" ? this.state.detail : void 0;
  }
  setDetailOpError(error) {
    const detail = this.state.detail;
    if (detail === null) return;
    this.state.detail = { ...detail, opError: toFailure(error) };
    if (isConfigurationError(error) || isConnectionError(error)) this.setConnectionFromError(error);
    this.touch();
  }
  /** Dismiss the inline operation error without reloading. */
  dismissOpError() {
    this.clearDetailOpError();
  }
  clearDetailOpError() {
    const detail = this.state.detail;
    if (detail?.opError === void 0) return;
    this.state.detail = { ...detail, opError: void 0 };
    this.touch();
  }
  // ---- title editing ----
  startTitleEdit() {
    const detail = this.currentDetail();
    if (detail?.detail === void 0) return;
    this.state.editingTitle = true;
    this.deps.editors.title.SetText(detail.detail.issue.title);
    this.deps.editors.title.Focus?.();
    this.touch();
  }
  cancelTitleEdit() {
    this.state.editingTitle = false;
    this.touch();
  }
  async saveTitleEdit() {
    const detail = this.currentDetail();
    if (detail?.detail === void 0 || !this.state.editingTitle) return;
    const title = this.deps.editors.title.Text().trim();
    if (title === "") {
      this.setDetailOpError({ code: "local/validation", message: this.t("issue.titleRequired") });
      return;
    }
    if (title === detail.detail.issue.title) {
      this.state.editingTitle = false;
      this.touch();
      return;
    }
    this.clearDetailOpError();
    try {
      const updated = await this.deps.source.issuesUpdate({
        issueId: detail.issueId,
        baseRev: detail.detail.issue.rev,
        patch: { title }
      });
      if (this.disposed) return;
      this.state.editingTitle = false;
      this.state.issues = { ...this.state.issues, items: mergeListItem(this.state.issues.items, updated) };
      if (this.state.selectedIssueId === detail.issueId) await this.loadDetail(detail.issueId, "metadata");
      else this.touch();
    } catch (error) {
      if (this.disposed) return;
      this.setDetailOpError(error);
    }
  }
  // ---- field editing ----
  async updateFields(patch) {
    const detail = this.currentDetail();
    if (detail?.detail === void 0) return false;
    this.clearDetailOpError();
    try {
      const updated = await this.deps.source.issuesUpdate({
        issueId: detail.issueId,
        baseRev: detail.detail.issue.rev,
        patch
      });
      if (this.disposed) return false;
      this.state.issues = { ...this.state.issues, items: mergeListItem(this.state.issues.items, updated) };
      if (this.state.selectedIssueId === detail.issueId) await this.loadDetail(detail.issueId, "metadata");
      else this.touch();
      return true;
    } catch (error) {
      if (this.disposed) return false;
      this.setDetailOpError(error);
      return false;
    }
  }
  async updateAssignees(memberIds) {
    const detail = this.currentDetail();
    if (detail?.detail === void 0) return false;
    this.clearDetailOpError();
    try {
      const assignees = await this.deps.source.issuesSetAssignees({ issueId: detail.issueId, memberIds });
      if (this.disposed) return false;
      const issue = detail.detail.issue;
      const updated = { ...issue, assignees: [...assignees] };
      this.state.issues = { ...this.state.issues, items: mergeListItem(this.state.issues.items, updated) };
      if (this.state.selectedIssueId === detail.issueId) await this.loadDetail(detail.issueId, "metadata");
      else this.touch();
      return true;
    } catch (error) {
      if (this.disposed) return false;
      this.setDetailOpError(error);
      return false;
    }
  }
  // ---- status changes and close gate ----
  async requestStatusChange(issueId, status) {
    let detailDto = this.state.detail?.issueId === issueId ? this.state.detail.detail : void 0;
    if (detailDto === void 0) {
      try {
        detailDto = await this.deps.source.issuesGet(issueId);
        if (this.disposed) return;
        this.state.issues = { ...this.state.issues, items: mergeListItem(this.state.issues.items, detailDto.issue) };
      } catch (error) {
        if (this.disposed) return;
        if (this.state.selectedIssueId === issueId) this.setDetailOpError(error);
        this.deps.toast.Error(this.t("action.failed"), failureText((key, args) => this.t(key, args), toFailure(error)));
        return;
      }
    }
    if (status === "done" && !detailDto.links.some((link) => link.role === "deliverable")) {
      this.openCloseGate(detailDto.issue.id, detailDto.issue.title, detailDto.issue.rev);
      return;
    }
    await this.applyStatusChange(issueId, status, detailDto.issue.rev, void 0);
  }
  async applyStatusChange(issueId, status, baseRev, noDeliverableReason) {
    try {
      const updated = await this.deps.source.issuesSetStatus({
        issueId,
        baseRev,
        status,
        ...noDeliverableReason === void 0 ? {} : { noDeliverableReason }
      });
      if (this.disposed) return false;
      this.state.issues = { ...this.state.issues, items: mergeListItem(this.state.issues.items, updated) };
      if (this.state.selectedIssueId === issueId) await this.loadDetail(issueId, "metadata");
      else this.touch();
      return true;
    } catch (error) {
      if (this.disposed) return false;
      if (this.state.selectedIssueId === issueId) this.setDetailOpError(error);
      else this.deps.toast.Error(this.t("action.failed"), failureText((key, args) => this.t(key, args), toFailure(error)));
      return false;
    }
  }
  openCloseGate(issueId, issueTitle, baseRev) {
    this.deps.editors.closeReason.SetText("");
    this.state.closeGate = { issueId, issueTitle, baseRev, busy: false };
    this.deps.dialog.Open("closeGate", { issueId });
    this.touch();
  }
  dismissCloseGate() {
    if (this.state.closeGate?.busy === true) return;
    this.state.closeGate = null;
    this.touch();
  }
  async submitCloseGate() {
    const gate = this.state.closeGate;
    if (gate === null || gate.busy) return;
    const reason = this.deps.editors.closeReason.Text().trim();
    if (reason === "") {
      this.state.closeGate = { ...gate, error: { code: "local/validation", message: this.t("closeGate.reasonRequired") } };
      this.touch();
      return;
    }
    this.state.closeGate = { ...gate, busy: true, error: void 0 };
    this.touch();
    try {
      const updated = await this.deps.source.issuesSetStatus({
        issueId: gate.issueId,
        baseRev: gate.baseRev,
        status: "done",
        noDeliverableReason: reason
      });
      if (this.disposed) return;
      this.state.closeGate = null;
      this.deps.dialog.Close();
      this.state.issues = { ...this.state.issues, items: mergeListItem(this.state.issues.items, updated) };
      if (this.state.selectedIssueId === gate.issueId) await this.loadDetail(gate.issueId, "metadata");
      else this.touch();
      this.deps.toast.Success(this.t("issue.statusChanged"), this.t("status.done"));
    } catch (error) {
      if (this.disposed) return;
      this.state.closeGate = { ...gate, busy: false, error: toFailure(error) };
      if (isConfigurationError(error) || isConnectionError(error)) this.setConnectionFromError(error);
      this.touch();
    }
  }
  closeGateOpenLink() {
    const gate = this.state.closeGate;
    if (gate === null || gate.busy) return;
    this.state.closeGate = null;
    this.openLinkDialog(gate.issueId, gate.issueTitle, "deliverable");
  }
  // ---- Markdown content editing ----
  startContentEdit() {
    const detail = this.currentDetail();
    if (detail?.editor === void 0) return;
    this.suppressContent = true;
    this.deps.editors.content.SetText(detail.editor.md);
    this.suppressContent = false;
    this.state.editingContent = true;
    this.state.contentDirty = false;
    this.state.contentSaving = "idle";
    this.state.contentError = void 0;
    this.deps.editors.content.Focus?.();
    this.touch();
  }
  /** Open an external link in the system browser. */
  openExternal(url) {
    if (url.trim() === "") return;
    this.deps.system.OpenExternal(url);
  }
  /** Save and leave Markdown editing; keeps editing if the save failed. */
  async finishContentEdit() {
    if (this.state.contentDirty) await this.flushContentSave();
    if (this.state.contentError === void 0) this.cancelContentEdit();
  }
  cancelContentEdit() {
    if (this.contentTimer !== void 0) clearTimeout(this.contentTimer);
    this.contentTimer = void 0;
    this.state.editingContent = false;
    this.state.contentDirty = false;
    this.state.contentSaving = "idle";
    this.state.contentError = void 0;
    this.touch();
  }
  onContentEdited(text) {
    if (this.suppressContent || !this.state.editingContent) return;
    const detail = this.currentDetail();
    if (detail?.editor === void 0) return;
    if (text === detail.editor.md) {
      this.state.contentDirty = false;
      this.state.contentSaving = "idle";
      this.touch();
      return;
    }
    this.state.contentDirty = true;
    this.state.contentSaving = "idle";
    this.state.contentError = void 0;
    if (this.contentTimer !== void 0) clearTimeout(this.contentTimer);
    this.contentTimer = setTimeout(() => {
      this.contentTimer = void 0;
      void this.flushContentSave();
    }, 800);
    this.touch();
  }
  /** Save the current Markdown draft now; resolves after the request settles. */
  async flushContentSave() {
    if (this.contentTimer !== void 0) {
      clearTimeout(this.contentTimer);
      this.contentTimer = void 0;
    }
    if (this.saveContentPromise !== void 0) {
      await this.saveContentPromise;
      if (this.state.contentDirty) await this.flushContentSave();
      return;
    }
    const detail = this.currentDetail();
    if (detail === void 0 || detail.editor === void 0 || !this.state.editingContent || !this.state.contentDirty) return;
    const issueId = detail.issueId;
    const baseContentRev = detail.editor.contentRev;
    const md = this.deps.editors.content.Text();
    this.state.contentSaving = "saving";
    this.state.contentError = void 0;
    this.touch();
    const task2 = this.deps.source.issuesUpdateContent({ issueId, baseContentRev, md }).then((updated) => {
      const current = this.state.detail;
      if (this.disposed || current?.issueId !== issueId) return;
      this.state.issues = { ...this.state.issues, items: mergeListItem(this.state.issues.items, updated) };
      const editor = current.editor;
      if (editor !== void 0) {
        this.state.detail = {
          ...current,
          detail: current.detail === void 0 ? void 0 : { ...current.detail, issue: updated },
          editor: { ...editor, md, contentRev: updated.contentRev }
        };
      }
      this.state.contentSaving = "saved";
      const stillChanged = this.deps.editors.content.Text() !== md;
      this.state.contentDirty = stillChanged;
      if (this.state.selectedIssueId === issueId) {
        this.state.detail = this.state.detail === null ? null : { ...this.state.detail };
      }
      this.touch();
    }).catch((error) => {
      const current = this.state.detail;
      if (this.disposed || current?.issueId !== issueId) return;
      this.state.contentSaving = "error";
      this.state.contentError = toFailure(error);
      if (isConfigurationError(error) || isConnectionError(error)) this.setConnectionFromError(error);
      this.touch();
    }).finally(() => {
      if (this.saveContentPromise === task2) this.saveContentPromise = void 0;
    });
    this.saveContentPromise = task2;
    await task2;
  }
  // ---- linked documents ----
  async loadDocuments(force = false) {
    if (this.state.documents.status === "loading") return;
    if (!force && this.state.documents.status === "ready") return;
    this.state.documents = { ...this.state.documents, status: "loading", failure: void 0 };
    this.touch();
    try {
      const items = await this.deps.source.documentsList();
      if (this.disposed) return;
      this.state.documents = { status: "ready", items: [...items] };
      this.touch();
    } catch (error) {
      if (this.disposed) return;
      this.state.documents = { status: "error", items: this.state.documents.items, failure: toFailure(error) };
      this.touch();
    }
  }
  openLinkDialog(issueId, issueTitle, preferredRole = "reference") {
    this.state.linkDialog = {
      issueId,
      issueTitle,
      preferredRole,
      documentId: "",
      role: preferredRole,
      busy: false
    };
    this.deps.dialog.Open("linkDocument", { issueId });
    this.touch();
    void this.loadDocuments(true);
  }
  dismissLinkDialog() {
    if (this.state.linkDialog?.busy === true) return;
    this.state.linkDialog = null;
    this.touch();
  }
  setLinkDocument(documentId) {
    const current = this.state.linkDialog;
    if (current === null) return;
    this.state.linkDialog = { ...current, documentId, error: void 0 };
    this.touch();
  }
  setLinkRole(role) {
    const current = this.state.linkDialog;
    if (current === null) return;
    this.state.linkDialog = { ...current, role, error: void 0 };
    this.touch();
  }
  async submitLinkDocument() {
    const dialog = this.state.linkDialog;
    if (dialog === null || dialog.busy) return;
    if (dialog.documentId === "") {
      this.state.linkDialog = { ...dialog, error: { code: "local/validation", message: this.t("link.selectDocumentRequired") } };
      this.touch();
      return;
    }
    this.state.linkDialog = { ...dialog, busy: true, error: void 0 };
    this.touch();
    try {
      await this.deps.source.issuesLinkDocument({
        issueId: dialog.issueId,
        documentId: dialog.documentId,
        role: dialog.role
      });
      if (this.disposed) return;
      this.state.linkDialog = null;
      this.deps.dialog.Close();
      if (this.state.selectedIssueId === dialog.issueId) await this.loadDetail(dialog.issueId, "metadata");
      else this.touch();
      this.deps.toast.Success(this.t("link.linked"), this.t("issue.linkedDocuments"));
    } catch (error) {
      if (this.disposed) return;
      this.state.linkDialog = { ...dialog, busy: false, error: toFailure(error) };
      if (isConfigurationError(error) || isConnectionError(error)) this.setConnectionFromError(error);
      this.touch();
    }
  }
  async unlinkDocument(link) {
    const detail = this.currentDetail();
    if (detail === void 0 || link.role === "deliverable") return;
    const confirmed = await this.deps.dialog.ConfirmAsync({
      title: this.t("link.unlinkTitle"),
      body: this.t("link.unlinkBody", { role: this.t(`role.${link.role}`) === `role.${link.role}` ? link.role : this.t(`role.${link.role}`) }),
      confirmLabel: this.t("link.unlink"),
      cancelLabel: this.t("common.cancel"),
      destructive: true
    });
    if (!confirmed) return;
    this.clearDetailOpError();
    try {
      await this.deps.source.issuesUnlinkDocument({
        issueId: detail.issueId,
        documentId: link.documentId,
        role: link.role
      });
      if (this.disposed) return;
      await this.loadDetail(detail.issueId, "metadata");
    } catch (error) {
      if (this.disposed) return;
      this.setDetailOpError(error);
    }
  }
  // ---- project picker cache ----
  async loadProjects() {
    if (this.state.projects.status === "loading" || this.state.projects.status === "ready") return;
    this.state.projects = { ...this.state.projects, status: "loading", failure: void 0 };
    this.touch();
    try {
      const items = await this.deps.source.projectsList();
      if (this.disposed) return;
      this.state.projects = { status: "ready", items: [...items] };
      this.touch();
    } catch (error) {
      if (this.disposed) return;
      this.state.projects = { ...this.state.projects, status: "error", failure: toFailure(error) };
      this.touch();
    }
  }
  // ---- create issue dialog ----
  openCreateIssue() {
    this.state.create = { issueType: "task", priority: "", more: this.state.create.more, busy: false };
    this.deps.editors.createTitle.SetText("");
    this.deps.editors.createDescription.SetText("");
    this.deps.editors.createLabels.SetText("");
    this.deps.editors.createDueDate.SetText("");
    this.deps.dialog.Open("createIssue");
    this.touch();
  }
  dismissCreateIssue() {
    if (this.state.create.busy) return;
    this.touch();
  }
  setCreateField(patch) {
    if (this.state.create.busy) return;
    this.state.create = { ...this.state.create, ...patch, error: void 0 };
    this.touch();
  }
  async submitCreateIssue() {
    const form = this.state.create;
    if (form.busy) return;
    const title = this.deps.editors.createTitle.Text().trim();
    const errorOf = (key) => ({ code: "local/validation", message: this.t(key) });
    if (title === "") {
      this.state.create = { ...form, error: errorOf("create.titleRequired") };
      this.touch();
      return;
    }
    const dueDate = this.deps.editors.createDueDate.Text().trim();
    if (dueDate !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
      this.state.create = { ...form, error: errorOf("create.dueInvalid") };
      this.touch();
      return;
    }
    const labels = splitList(this.deps.editors.createLabels.Text());
    const description = this.deps.editors.createDescription.Text().trim();
    const request = {
      requestId: this.deps.system.RandomId(),
      title,
      issueType: form.issueType,
      ...form.priority === "" ? {} : { priority: form.priority },
      ...labels.length === 0 ? {} : { labels },
      ...dueDate === "" ? {} : { dueDate },
      ...description === "" ? {} : { md: description }
    };
    this.state.create = { ...form, busy: true, error: void 0 };
    this.touch();
    try {
      const created = await this.deps.source.issuesCreate(request);
      if (this.disposed) return;
      this.state.issues = { ...this.state.issues, items: mergeListItem(this.state.issues.items, created) };
      this.deps.toast.Success(this.t("create.created"), created.id);
      this.deps.editors.createTitle.SetText("");
      this.deps.editors.createDescription.SetText("");
      this.deps.editors.createLabels.SetText("");
      this.deps.editors.createDueDate.SetText("");
      this.state.create = { issueType: form.issueType, priority: form.priority, more: form.more, busy: false };
      if (form.more) {
        this.touch();
        return;
      }
      this.deps.dialog.Close();
      this.touch();
      await this.openIssue(created.id);
    } catch (error) {
      if (this.disposed) return;
      this.state.create = { ...form, busy: false, error: toFailure(error) };
      if (isConfigurationError(error) || isConnectionError(error)) this.setConnectionFromError(error);
      this.touch();
    }
  }
  // ---- event polling ----
  /** Poll the server-part event cursor once; safe to call repeatedly. */
  async pollOnce() {
    if (this.polling || this.disposed) return;
    this.polling = true;
    try {
      const cursor = this.deps.stores.eventsCursor.Get();
      const result = await this.deps.source.eventsPoll(cursor);
      if (this.disposed) return;
      this.deps.stores.eventsCursor.Set(result.next);
      if (this.state.connection !== null && !isConfigurationError({ code: this.state.connection.code })) {
        if (!isConnectionError({ code: this.state.connection.code })) this.state.connection = null;
      }
      const frames = result.events;
      const reset = result.reset;
      if (reset) {
        this.state.documents = { ...this.state.documents, status: "idle" };
        this.state.projects = { ...this.state.projects, status: "idle" };
        if (this.state.issues.status === "ready") await this.refreshIssues({ silent: true });
        const selected2 = this.state.selectedIssueId;
        if (selected2 !== null && this.state.detail?.issueId === selected2) await this.loadDetail(selected2, "metadata");
        this.touch();
        return;
      }
      if (frames.length === 0) return;
      const selected = this.state.selectedIssueId;
      const affectsSelected = (frame) => selected !== null && (frame.entityId === selected || (frame.ids ?? []).includes(selected));
      const issueEvents = frames.filter((frame) => frame.entityKind === "issue" || frame.type.startsWith("issue/"));
      const documentEvents = frames.filter((frame) => frame.entityKind === "document" || frame.type.startsWith("document/"));
      const projectEvents = frames.filter((frame) => frame.entityKind === "project" || frame.type.startsWith("project/"));
      if (documentEvents.length > 0) this.state.documents = { ...this.state.documents, status: "idle" };
      if (projectEvents.length > 0) this.state.projects = { ...this.state.projects, status: "idle" };
      if (issueEvents.length > 0 && this.state.issues.status === "ready") {
        await this.refreshIssues({ silent: true });
      }
      if (issueEvents.some(affectsSelected) && selected !== null && this.state.detail?.issueId === selected) {
        await this.loadDetail(selected, "metadata");
      }
      this.touch();
    } catch (error) {
      if (this.disposed) return;
      if (isConfigurationError(error) || isConnectionError(error)) {
        const failure = toFailure(error);
        const previous = this.state.connection;
        if (previous?.code !== failure.code || previous.message !== failure.message) {
          this.state.connection = failure;
          this.touch();
        }
      }
    } finally {
      this.polling = false;
    }
  }
  /** Clear a stale connection banner and retry the current screen. */
  async retryConnection() {
    await this.loadSystemStatus();
    if (this.state.selectedIssueId !== null && this.state.detail?.status === "error") {
      await this.loadDetail(this.state.selectedIssueId, "full");
    } else {
      await this.refreshIssues({ silent: false });
    }
  }
  // ---- small shared helpers ----
  /** Filtered issues for the active view; exported for tests. */
  visibleIssues() {
    return filterIssues(this.state.issues.items, this.activeView());
  }
  /** Translate one key. */
  t(key, args) {
    return this.deps.translate(key, args);
  }
  /** Close the current plugin dialog and clear modal state. */
  closeCurrentDialog() {
    this.deps.dialog.Close();
    this.state.create = { ...this.state.create, busy: false };
    this.state.linkDialog = null;
    this.state.closeGate = null;
    this.touch();
  }
  /** Read one issue from the list cache. */
  issueById(issueId) {
    return this.state.issues.items.find((issue) => issue.id === issueId);
  }
  /** Return the current link label for tests and views. */
  linkKey(link) {
    return sortLabelText(link);
  }
  /** Explain a failure through the active locale. */
  explain(failure, fallback = "") {
    return failureText((key, args) => this.t(key, args), failure, fallback);
  }
  /** Read a code from a thrown value for views that catch directly. */
  codeOf(error) {
    return errorCodeOf(error);
  }
  /** Helper for views that store raw error messages. */
  messageOf(error) {
    return errorMessageOf(error);
  }
  /** Determine whether an error is a conflict. */
  isConflict(error) {
    return isConflictError(error);
  }
  /** Keep the default export shape stable for consumers importing defaults. */
  static defaultViews() {
    return defaultViewsState();
  }
};

// gui-src/source.ts
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function rpcOutputOf(body) {
  if (!isRecord2(body)) return body;
  if (Object.prototype.hasOwnProperty.call(body, "output")) return body["output"];
  const data = body["data"];
  if (isRecord2(data) && Object.prototype.hasOwnProperty.call(data, "output")) return data["output"];
  return body;
}
function isEnvelope(value) {
  return isRecord2(value) && typeof value["ok"] === "boolean";
}
function rpcFailure(status, errorText, body) {
  const detail = errorText ?? (isRecord2(body) && typeof body["error"] === "string" ? body["error"] : void 0);
  if (status === 401 || status === 403) {
    return new MatterError("matter/unauthorized", detail ?? "OpenCode RPC was not authorized");
  }
  if (status === 0) return new MatterError("matter/rpc-unavailable", detail ?? "OpenCode server is not reachable");
  if (status === 404) return new MatterError("matter/rpc-unavailable", detail ?? "Matter plugin RPC is not available");
  if (status === 400) return new MatterError("matter/invalid-request", detail ?? "Invalid Matter RPC request");
  return new MatterError("matter/rpc-unavailable", detail ?? `Matter RPC failed (HTTP ${String(status)})`);
}
var RpcMatterSource = class {
  constructor(server) {
    __publicField(this, "server", server);
  }
  async call(rpcId, method, input) {
    let response;
    try {
      response = await this.server.RpcAsync(rpcId, method, input);
    } catch (error) {
      throw new MatterError("matter/rpc-unavailable", error instanceof Error ? error.message : String(error));
    }
    const output = rpcOutputOf(response.json);
    if (!response.ok) throw rpcFailure(response.status, response.error, response.json);
    if (isEnvelope(output)) {
      if (output.ok === true) return output.value;
      const error = isRecord2(output.error) ? output.error : {};
      throw new MatterError(
        typeof error["code"] === "string" ? error["code"] : "matter/unknown",
        typeof error["message"] === "string" ? error["message"] : "Matter request failed",
        error["details"]
      );
    }
    if (isRecord2(output)) {
      const failure = output["error"];
      if (isRecord2(failure)) {
        const type = typeof failure["type"] === "string" ? failure["type"] : "matter/rpc-unavailable";
        const message = typeof failure["message"] === "string" ? failure["message"] : "Matter RPC failed";
        throw new MatterError(type, message);
      }
    }
    throw new MatterError("matter/invalid-response", "Matter RPC returned no envelope");
  }
  async issuesList() {
    return this.call("matterIssues", "list", {});
  }
  async issuesGet(issueId) {
    return this.call("matterIssues", "get", { issueId });
  }
  async issuesGetForEditor(issueId) {
    return this.call("matterIssues", "getForEditor", { issueId });
  }
  async issuesCreate(request) {
    return this.call("matterIssues", "create", { request });
  }
  async issuesUpdate(request) {
    return this.call("matterIssues", "update", { request });
  }
  async issuesUpdateContent(request) {
    return this.call("matterIssues", "updateContent", { request });
  }
  async issuesSetAssignees(request) {
    return this.call("matterIssues", "setAssignees", { request });
  }
  async issuesSetStatus(request) {
    return this.call("matterIssues", "setStatus", { request });
  }
  async issuesLinkDocument(request) {
    await this.call("matterIssues", "linkDocument", { request });
  }
  async issuesUnlinkDocument(request) {
    return this.call("matterIssues", "unlinkDocument", { request });
  }
  async issuesTrash(issueId) {
    return this.call("matterIssues", "trash", { issueId });
  }
  async issuesRestore(issueId) {
    return this.call("matterIssues", "restore", { issueId });
  }
  async issueReferences(issueId) {
    return this.call("matterReferences", "issueReferences", { issueId });
  }
  async projectsList(options) {
    const input = {};
    if (options !== void 0) input["options"] = options;
    return this.call("matterProjects", "list", input);
  }
  async documentsList() {
    return this.call("matterDocuments", "list", {});
  }
  async whoami() {
    return this.call("matterIdentity", "whoami", {});
  }
  async workspaceGet() {
    return this.call("matterIdentity", "getWorkspace", {});
  }
  async workspaceUpdate(request) {
    return this.call("matterIdentity", "updateWorkspace", { request });
  }
  async membersList() {
    return this.call("matterIdentity", "listMembers", {});
  }
  async invitesList() {
    return this.call("matterIdentity", "listInvites", {});
  }
  async inviteMember(request) {
    return this.call("matterIdentity", "inviteMember", { request });
  }
  async revokeInvite(inviteId) {
    return this.call("matterIdentity", "revokeInvite", { inviteId });
  }
  async setMemberRole(request) {
    return this.call("matterIdentity", "setMemberRole", { request });
  }
  async removeMember(userId) {
    return this.call("matterIdentity", "removeMember", { userId });
  }
  async ownTokensList() {
    return this.call("matterIdentity", "listOwnTokens", {});
  }
  async createOwnToken(request) {
    return this.call("matterIdentity", "createOwnToken", { request });
  }
  async revokeOwnToken(tokenId) {
    return this.call("matterIdentity", "revokeOwnToken", { tokenId });
  }
  async rotateOwnToken(request) {
    return this.call("matterIdentity", "rotateOwnToken", { request });
  }
  async eventsPoll(since, limit) {
    const input = { since };
    if (limit !== void 0) input["limit"] = limit;
    return this.call("matterEvents", "poll", input);
  }
  async systemStatus() {
    return this.call("matterSystem", "status", {});
  }
  async systemTest() {
    return this.call("matterSystem", "test", {});
  }
};
function createRpcSource(server) {
  return new RpcMatterSource(server);
}

// gui-src/views/panel.ts
var import_ui4 = __toESM(require("@opencode/ui"), 1);

// gui-src/views/issue-list.ts
var import_ui2 = __toESM(require("@opencode/ui"), 1);

// gui-src/domain/labels.ts
var AVATAR_TOKENS = [
  "avatar-orange",
  "avatar-yellow",
  "avatar-cyan",
  "avatar-green",
  "avatar-red",
  "avatar-pink",
  "avatar-blue",
  "avatar-purple"
];
function statusLabelKey(status) {
  return ISSUE_STATUSES.includes(status) ? `status.${status}` : void 0;
}
function priorityLabelKey(priority) {
  const value = priority ?? "none";
  return ISSUE_PRIORITIES.includes(value) ? `priority.${value}` : `priority.${value}`;
}
function typeLabelKey(type) {
  return ISSUE_TYPES.includes(type) ? `type.${type}` : void 0;
}
function statusIconName(status) {
  return statusLabelKey(status) === void 0 ? "matter-status-todo" : `matter-status-${status}`;
}
function statusColor(status) {
  switch (status) {
    case "done":
      return "status-success";
    case "in_progress":
    case "in_review":
      return "status-info";
    case "todo":
      return "icon-weaker";
    case "canceled":
    case "duplicate":
      return "icon-weaker";
    case "backlog":
    default:
      return "status-warning";
  }
}
function priorityIconName(priority) {
  const value = priority ?? "none";
  return `matter-priority-${ISSUE_PRIORITIES.includes(value) ? value : "none"}`;
}
function priorityColor(priority) {
  switch (priority) {
    case "p0":
      return "status-danger";
    case "p1":
      return "status-warning";
    case "p2":
      return "status-info";
    case "p3":
    case "none":
    default:
      return "icon-weaker";
  }
}
function typeIconName(type) {
  return `matter-type-${ISSUE_TYPES.includes(type) ? type : "task"}`;
}
function avatarTokenFor(name) {
  if (name === "") return "avatar-blue";
  let hash = 0;
  for (const character of name) hash = hash * 31 + (character.codePointAt(0) ?? 0) >>> 0;
  return AVATAR_TOKENS[hash % AVATAR_TOKENS.length] ?? "avatar-blue";
}
function avatarLetter(name) {
  const trimmed = name.trim();
  if (trimmed === "") return "?";
  const codePoint = [...trimmed][0];
  return (codePoint ?? "?").toUpperCase();
}
function memberDisplay(memberId) {
  return memberId.trim() === "" ? "?" : memberId;
}

// gui-src/views/common.ts
var import_ui = __toESM(require("@opencode/ui"), 1);
function asHostEditor(editor) {
  return editor;
}
function tt(env, key, args) {
  return env.i18n.T(key, args);
}
function versionOf(env, extra = "") {
  return `${String(env.controller.version())}:${env.i18n.Locale().id}:${extra}`;
}
function failureDescription(env, failure, fallback = "") {
  return env.controller.explain(failure, fallback);
}
function MemberAvatar(memberId, key) {
  return import_ui.default.row(
    {
      key,
      w: 20,
      h: 20,
      center: true,
      radius: 999,
      fill: avatarTokenFor(memberId),
      border: "avatar-ring",
      borderWidth: 0.5,
      shrink: false,
      label: memberId,
      help: memberId
    },
    [import_ui.default.text(avatarLetter(memberId), { size: 11, weight: "medium", lineHeight: 20, color: "avatar-text" })]
  );
}
function loadingRows(env, key, rows = 5) {
  const children = [];
  for (let index = 0; index < rows; index += 1) {
    children.push(
      import_ui.default.row({ key: `row-${String(index)}`, w: "full", px: 16, py: 7, gap: 8, align: "center" }, [
        import_ui.default.icon("matter-status-todo", { size: 14, color: "icon-weaker" }),
        import_ui.default.shimmer(tt(env, "loading.placeholder"), { size: 13, lineHeight: 18, color: "text-weaker", grow: 1 })
      ])
    );
  }
  return import_ui.default.col({ key, w: "full", gap: 2, role: "status", label: tt(env, "loading.label") }, children);
}
function emptyState(env, key, title, body, action) {
  const children = [
    import_ui.default.icon("matter-issues", { size: 22, color: "icon-weaker", mb: 2 }),
    import_ui.default.text(title, { size: 13, weight: "medium", lineHeight: 18, color: "text-base", textAlign: "center" }),
    import_ui.default.text(body, { size: 12, lineHeight: 18, color: "text-weak", textAlign: "center", maxW: 320 })
  ];
  if (action !== void 0) children.push(action);
  return import_ui.default.col({ key, w: "full", grow: 1, align: "center", justify: "center", gap: 6, pad: 24 }, children);
}
function errorState(env, key, title, failure, onRetry) {
  const children = [
    import_ui.default.icon("matter-alert", { size: 20, color: "status-danger", mb: 2 }),
    import_ui.default.text(title, { size: 13, weight: "medium", lineHeight: 18, color: "text-base", textAlign: "center" }),
    import_ui.default.text(failureDescription(env, failure), {
      size: 12,
      lineHeight: 18,
      color: "text-weak",
      textAlign: "center",
      maxW: 360
    })
  ];
  if (onRetry !== void 0) {
    children.push(import_ui.default.button({ key: `${key}-retry`, text: tt(env, "common.retry"), size: "small", variant: "outline", onPress: onRetry }));
  }
  return import_ui.default.col({ key, w: "full", grow: 1, align: "center", justify: "center", gap: 6, pad: 24, role: "alert" }, children);
}
function ConnectionBanner(env, failure) {
  if (failure === null) return null;
  const controller = env.controller;
  const configIssue = isConfigurationError(failure);
  const warning = configIssue || failure.code === "matter/unreachable" || failure.code === "matter/invalid-response";
  const background = warning ? "status-warning-bg" : "status-danger-bg";
  const children = [
    import_ui.default.icon(configIssue ? "matter-settings" : "matter-alert", {
      size: 14,
      color: warning ? "status-warning" : "status-danger"
    }),
    import_ui.default.text(failureDescription(env, failure), {
      size: 12,
      lineHeight: 18,
      color: "text-base",
      wrap: true,
      grow: 1
    })
  ];
  if (configIssue) {
    children.push(
      import_ui.default.button({
        key: "banner-settings",
        text: tt(env, "settings.title"),
        size: "small",
        variant: "ghost",
        onPress: () => controller.openSettings()
      })
    );
  } else {
    children.push(
      import_ui.default.button({
        key: "banner-retry",
        text: tt(env, "common.retry"),
        size: "small",
        variant: "ghost",
        onPress: () => {
          void controller.retryConnection();
        }
      })
    );
  }
  return import_ui.default.row(
    {
      key: "matter-connection-banner",
      w: "full",
      gap: 8,
      px: 12,
      py: 7,
      align: "center",
      fill: background,
      role: "alert"
    },
    children
  );
}
function roleText(env, role) {
  const key = `role.${role}`;
  const translated = tt(env, key);
  return translated === key ? role : translated;
}
function statusText(env, status) {
  const key = `status.${status}`;
  const translated = tt(env, key);
  return translated === key ? status : translated;
}
function DetailSection(key, title, children, trailing) {
  const head = [
    import_ui.default.text(title, { key: `${key}-title`, size: 12, weight: "medium", lineHeight: 18, color: "text-weak", grow: 1 })
  ];
  if (trailing !== void 0) head.push(trailing);
  return import_ui.default.col({ key, w: "full", gap: 6 }, [
    import_ui.default.row({ key: `${key}-head`, w: "full", gap: 8, align: "center" }, head),
    import_ui.default.col({ key: `${key}-body`, w: "full", gap: 4 }, children)
  ]);
}
function PropertyLabel(text, key) {
  return import_ui.default.text(text, { key, size: 12, lineHeight: 18, color: "text-weak", w: 72, shrink: false });
}
function MutedText(content, props = {}, key) {
  return import_ui.default.text(content, { key, size: 12, lineHeight: 18, color: "text-weak", ...props });
}

// gui-src/views/issue-list.ts
function groupLabel(env, view, key) {
  if (view.groupBy === "status") {
    const labelKey = statusLabelKey(key);
    return labelKey === void 0 ? key : tt(env, labelKey);
  }
  if (view.groupBy === "priority") return tt(env, priorityLabelKey(key));
  if (view.groupBy === "assignee") return key === "" ? tt(env, "issue.unassigned") : memberDisplay(key);
  return tt(env, "view.allIssues");
}
function GroupIcon(env, view, key) {
  if (view.groupBy === "status") {
    return import_ui2.default.icon(statusIconName(key), { size: 13, color: statusColor(key), shrink: false });
  }
  if (view.groupBy === "priority") {
    return import_ui2.default.icon(priorityIconName(key), { size: 13, color: priorityColor(key), shrink: false });
  }
  if (view.groupBy === "assignee") return key === "" ? import_ui2.default.icon("matter-user", { size: 13, color: "icon-weaker" }) : MemberAvatar(key);
  return import_ui2.default.icon("matter-list", { size: 13, color: "icon-weaker" });
}
function IssueRow(env, issue, view) {
  const controller = env.controller;
  const selected = controller.state.selectedIssueId === issue.id;
  const height = view.compact ? 26 : 32;
  const children = [
    import_ui2.default.icon(priorityIconName(issue.priority), { size: 13, color: priorityColor(issue.priority) }),
    import_ui2.default.icon(statusIconName(issue.status), { size: 14, color: statusColor(issue.status) }),
    import_ui2.default.text(issue.id, { size: 12, lineHeight: 18, mono: true, color: "text-weaker", noWrap: true, shrink: false }),
    import_ui2.default.text(issue.title, {
      size: 13,
      lineHeight: 18,
      color: "text-base",
      truncate: true,
      grow: 1,
      minW: 0
    })
  ];
  if (!view.compact) {
    const trailing = [];
    for (const label of issue.labels.slice(0, 2)) {
      trailing.push(import_ui2.default.badge({ key: `label-${label}`, text: label, variant: "subtle" }));
    }
    if (issue.labels.length > 2) {
      trailing.push(import_ui2.default.text(`+${String(issue.labels.length - 2)}`, { size: 11, lineHeight: 18, color: "text-weaker" }));
    }
    if (issue.dueDate !== void 0) {
      trailing.push(import_ui2.default.text(issue.dueDate, { size: 11, lineHeight: 18, mono: true, color: "text-weak", noWrap: true }));
    }
    const assignee = issue.assignees?.[0];
    if (assignee !== void 0 && assignee !== "") {
      trailing.push(MemberAvatar(assignee, `avatar-${issue.id}`));
    }
    const typeKey = typeLabelKey(issue.issueType);
    if (typeKey !== void 0) {
      trailing.push(import_ui2.default.icon(typeIconName(issue.issueType), { size: 13, color: "icon-weak" }));
    }
    children.push(import_ui2.default.row({ key: "trailing", gap: 6, align: "center", shrink: false }, trailing));
  }
  return import_ui2.default.row(
    {
      key: `issue-row-${issue.id}`,
      w: "full",
      h: height,
      px: 8,
      gap: 7,
      align: "center",
      radius: 4,
      selected,
      hover: "surface-hover",
      press: "surface-press",
      hoverTransition: "instant",
      focusable: true,
      role: "button",
      label: `${issue.id} ${issue.title}`,
      onPress: () => {
        void controller.openIssue(issue.id);
      }
    },
    children
  );
}
function GroupRow(env, view, row) {
  const controller = env.controller;
  const groupKey = row.key;
  const rawKey = groupKey.slice(groupKey.indexOf(":") + 1);
  return import_ui2.default.row(
    {
      key: `group-${row.key}`,
      w: "full",
      h: 26,
      px: 6,
      gap: 6,
      align: "center",
      radius: 4,
      hover: "surface-hover",
      hoverTransition: "instant",
      role: "button",
      focusable: true,
      label: tt(env, "issue.toggleGroup", { group: groupLabel(env, view, rawKey) }),
      onPress: () => {
        controller.toggleGroupCollapsed(row.key);
      }
    },
    [
      import_ui2.default.icon(row.collapsed ? "matter-chevron-right" : "matter-chevron-down", { size: 12, color: "icon-weak" }),
      GroupIcon(env, view, rawKey),
      import_ui2.default.text(groupLabel(env, view, rawKey), {
        size: 12,
        weight: "medium",
        lineHeight: 18,
        color: "text-base",
        truncate: true,
        grow: 1
      }),
      import_ui2.default.text(String(row.count), { size: 11, lineHeight: 18, color: "text-weaker", tabular: true })
    ]
  );
}
function IssueListView(env, view) {
  const controller = env.controller;
  const active = activeViewOf(controller.state.views);
  const rows = listRows(controller.state.issues.items, active, controller.state.collapsedGroups);
  const version = versionOf(env, `list:${active.id}:${JSON.stringify(active)}:${controller.state.collapsedGroups ? JSON.stringify(controller.state.collapsedGroups) : ""}`);
  return view.Memo(
    "issue-list-view",
    version,
    () => import_ui2.default.virtualList({
      key: "issue-list",
      w: "full",
      grow: 1,
      minH: 0,
      count: rows.length,
      estimatedRowHeight: active.compact ? 26 : 32,
      version,
      rowKey: (index) => rows[index]?.key ?? `row-${String(index)}`,
      renderRow: (index) => {
        const row = rows[index];
        if (row === void 0) return import_ui2.default.spacer({ key: `empty-${String(index)}` });
        if (row.kind === "group") return GroupRow(env, active, row);
        return IssueRow(env, row.issue, active);
      }
    })
  ) ?? import_ui2.default.spacer({ key: "issue-list-empty" });
}
function IssueCard(env, issue, closed) {
  const controller = env.controller;
  const labels = issue.labels.slice(0, 2).map((label) => import_ui2.default.badge({ key: label, text: label, variant: "subtle" }));
  const meta = [];
  if (issue.dueDate !== void 0) {
    meta.push(import_ui2.default.text(issue.dueDate, { size: 11, lineHeight: 16, mono: true, color: "text-weak" }));
  }
  const assignee = issue.assignees?.[0];
  if (assignee !== void 0 && assignee !== "") meta.push(MemberAvatar(assignee, "assignee"));
  const card = import_ui2.default.col(
    {
      key: `card-${issue.id}`,
      w: "full",
      gap: 5,
      pad: 8,
      radius: 6,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 0.5,
      hover: "surface-hover",
      press: "surface-press",
      hoverTransition: "instant",
      focusable: true,
      role: "button",
      label: `${issue.id} ${issue.title}`,
      onPress: () => {
        void controller.openIssue(issue.id);
      }
    },
    [
      import_ui2.default.row({ key: "card-head", w: "full", gap: 6, align: "center" }, [
        import_ui2.default.icon(priorityIconName(issue.priority), { size: 13, color: priorityColor(issue.priority) }),
        import_ui2.default.text(issue.id, { size: 11, lineHeight: 16, mono: true, color: "text-weaker", noWrap: true }),
        import_ui2.default.spacer(),
        import_ui2.default.icon(typeIconName(issue.issueType), { size: 13, color: "icon-weak" })
      ]),
      import_ui2.default.text(issue.title, { key: "card-title", size: 13, lineHeight: 18, color: "text-base", wrap: true }),
      labels.length > 0 ? import_ui2.default.row({ key: "card-labels", w: "full", gap: 4, wrap: true }, labels) : null,
      meta.length > 0 ? import_ui2.default.row({ key: "card-meta", w: "full", gap: 6, align: "center" }, meta) : null
    ]
  );
  return import_ui2.default.dragItem(
    {
      key: `drag-${issue.id}`,
      w: "full",
      group: "matter-issue-status",
      data: issue.id,
      label: issue.title,
      disabled: closed
    },
    [card]
  );
}
function IssueBoardView(env, view) {
  const controller = env.controller;
  const active = activeViewOf(controller.state.views);
  const version = versionOf(env, `board:${active.id}:${JSON.stringify(active)}`);
  return view.Memo("issue-board-view", version, () => {
    const columns = boardColumns(controller.state.issues.items, active).map((column) => {
      const closed = column.closed === true;
      const label = closed ? tt(env, "board.closed") : statusLabelKey(column.status ?? "") === void 0 ? column.status ?? "" : tt(env, statusLabelKey(column.status ?? "") ?? "");
      const header = import_ui2.default.row({ key: "column-head", w: "full", gap: 6, align: "center", px: 2 }, [
        import_ui2.default.icon(
          closed ? "matter-status-canceled" : statusIconName(column.status ?? ""),
          { size: 13, color: closed ? "icon-weaker" : statusColor(column.status ?? "") }
        ),
        import_ui2.default.text(label, { size: 12, weight: "medium", lineHeight: 18, color: "text-base", grow: 1, truncate: true }),
        import_ui2.default.text(String(column.issues.length), { size: 11, lineHeight: 18, color: "text-weaker", tabular: true })
      ]);
      const cards = column.issues.map((issue) => IssueCard(env, issue, closed));
      const body = cards.length > 0 ? import_ui2.default.col({ key: "cards", w: "full", gap: 6 }, cards) : import_ui2.default.text(tt(env, "board.empty"), {
        key: "empty",
        size: 12,
        lineHeight: 18,
        color: "text-weaker",
        px: 4,
        py: 10
      });
      return import_ui2.default.dropZone(
        {
          key: `drop-${column.key}`,
          w: 248,
          shrink: false,
          group: "matter-issue-status",
          disabled: closed,
          onDrop: (event) => {
            if (closed) return;
            const issueId = event.data;
            const status = column.status;
            if (typeof issueId === "string" && issueId !== "" && status !== void 0) {
              void controller.requestStatusChange(issueId, status);
            }
          }
        },
        [
          import_ui2.default.col(
            {
              key: `column-${column.key}`,
              w: "full",
              gap: 8,
              pad: 8,
              radius: 8,
              fill: "bg-weak",
              border: "border-weak",
              borderWidth: 0.5,
              minH: 120
            },
            [header, body]
          )
        ]
      );
    });
    return import_ui2.default.row(
      {
        key: "issue-board",
        w: "full",
        grow: 1,
        gap: 10,
        px: 12,
        pb: 12,
        align: "start",
        scrollX: true
      },
      columns
    );
  }) ?? import_ui2.default.spacer({ key: "issue-board-empty" });
}

// gui-src/views/issue-detail.ts
var import_ui3 = __toESM(require("@opencode/ui"), 1);
function PropButton(env, key, text, onPress, help) {
  return import_ui3.default.button({
    key,
    text,
    size: "small",
    variant: "ghost",
    ...help === void 0 ? {} : { help },
    onPress: () => onPress()
  });
}
function PropertyRow(key, label, control) {
  return import_ui3.default.row({ key, w: "full", gap: 8, align: "center", minH: 26 }, [PropertyLabel(label, `${key}-label`), control]);
}
function splitIds(text) {
  return [...new Set(text.split(/[,，\n]/).map((item) => item.trim()).filter((item) => item !== ""))];
}
async function promptDate(env, titleKey, initial) {
  const answer = await env.dialog.PromptAsync({
    title: tt(env, titleKey),
    initial: initial ?? "",
    placeholder: "YYYY-MM-DD",
    confirmLabel: tt(env, "common.save"),
    cancelLabel: tt(env, "common.cancel")
  });
  return answer === null || answer === void 0 ? null : answer.trim();
}
function TitleBlock(env, issue) {
  const controller = env.controller;
  if (controller.state.editingTitle) {
    return import_ui3.default.row({ key: "detail-title-edit", w: "full", gap: 6, align: "center", wrap: true }, [
      import_ui3.default.field({
        key: "detail-title-field",
        editor: asHostEditor(controller.editors.title),
        w: "full",
        placeholder: tt(env, "issue.titlePlaceholder"),
        onSubmit: () => {
          void controller.saveTitleEdit();
        },
        keys: ["Escape"]
      }),
      import_ui3.default.button({
        key: "detail-title-save",
        text: tt(env, "common.save"),
        size: "small",
        variant: "primary",
        onPress: () => {
          void controller.saveTitleEdit();
        }
      }),
      import_ui3.default.button({
        key: "detail-title-cancel",
        text: tt(env, "common.cancel"),
        size: "small",
        variant: "ghost",
        onPress: () => {
          controller.cancelTitleEdit();
        }
      })
    ]);
  }
  const links = issue.externalLinks ?? [];
  const children = [
    import_ui3.default.text(issue.title, {
      key: "detail-title",
      size: 16,
      weight: "medium",
      lineHeight: 22,
      color: "text-strong",
      wrap: true,
      grow: 1,
      minW: 0
    }),
    import_ui3.default.iconButton({
      key: "detail-title-edit-btn",
      icon: "matter-edit",
      label: tt(env, "issue.editTitle"),
      size: "small",
      variant: "ghost",
      onPress: () => {
        controller.startTitleEdit();
      }
    })
  ];
  if (links.length > 0) {
    const externalButtons = links.filter((link) => link.url !== void 0 && link.url !== "").map(
      (link) => import_ui3.default.button({
        key: `detail-external-${link.provider}-${link.externalId}`,
        text: `${link.provider} #${link.externalId}`,
        icon: "matter-external",
        size: "small",
        variant: "ghost",
        onPress: () => {
          if (link.url !== void 0) controller.openExternal(link.url);
        }
      })
    );
    if (externalButtons.length > 0) {
      children.push(import_ui3.default.row({ key: "detail-external", gap: 4, align: "center", shrink: false }, externalButtons));
    }
  }
  return import_ui3.default.row({ key: "detail-title-row", w: "full", gap: 6, align: "start" }, children);
}
function OpErrorBanner(env) {
  const controller = env.controller;
  const failure = controller.state.detail?.opError;
  if (failure === void 0) return null;
  return import_ui3.default.row(
    {
      key: "detail-op-error",
      w: "full",
      gap: 8,
      px: 10,
      py: 7,
      radius: 4,
      fill: "status-danger-bg",
      align: "center",
      role: "alert"
    },
    [
      import_ui3.default.icon("matter-alert", { size: 14, color: "status-danger" }),
      import_ui3.default.text(failureDescription(env, failure), { size: 12, lineHeight: 18, color: "text-base", wrap: true, grow: 1 }),
      import_ui3.default.button({
        key: "detail-op-retry",
        text: tt(env, "common.reload"),
        size: "small",
        variant: "ghost",
        onPress: () => {
          controller.dismissOpError();
          controller.retryDetail();
        }
      })
    ]
  );
}
async function editAssignees(env, current) {
  const answer = await env.dialog.PromptAsync({
    title: tt(env, "issue.editAssignees"),
    body: tt(env, "issue.editAssigneesBody"),
    initial: current.join(", "),
    placeholder: tt(env, "issue.editAssigneesPlaceholder"),
    confirmLabel: tt(env, "common.save"),
    cancelLabel: tt(env, "common.cancel")
  });
  if (answer === null || answer === void 0) return;
  const ids = splitIds(answer);
  void env.controller.updateAssignees(ids);
}
async function editLabels(env, kind, current) {
  const answer = await env.dialog.PromptAsync({
    title: tt(env, kind === "labels" ? "issue.editLabels" : "issue.editAreas"),
    initial: current.join(", "),
    placeholder: tt(env, "issue.editListPlaceholder"),
    confirmLabel: tt(env, "common.save"),
    cancelLabel: tt(env, "common.cancel")
  });
  if (answer === null || answer === void 0) return;
  const list = splitIds(answer);
  void env.controller.updateFields({ [kind]: list });
}
async function editKind(env, current) {
  const answer = await env.dialog.PromptAsync({
    title: tt(env, "issue.editKind"),
    initial: current ?? "",
    placeholder: tt(env, "issue.kindPlaceholder"),
    confirmLabel: tt(env, "common.save"),
    cancelLabel: tt(env, "common.cancel")
  });
  if (answer === null || answer === void 0) return;
  const value = answer.trim();
  void env.controller.updateFields({ kind: value === "" ? null : value });
}
async function editDate(env, field, current) {
  const answer = await promptDate(env, field === "startDate" ? "issue.editStartDate" : "issue.editDueDate", current);
  if (answer === null) return;
  void env.controller.updateFields({ [field]: answer === "" ? null : answer });
}
async function pickStatus(env, issue) {
  const picked = await env.menu.OpenAsync({
    anchorKey: "prop-status-btn",
    label: tt(env, "issue.field.status"),
    minWidth: 180,
    items: ISSUE_STATUSES.map((status) => ({
      id: status,
      title: statusText(env, status),
      checked: status === issue.status
    }))
  });
  if (typeof picked === "string" && picked !== issue.status) {
    void env.controller.requestStatusChange(issue.id, picked);
  }
}
async function pickPriority(env, issue) {
  const current = issue.priority ?? "none";
  const picked = await env.menu.OpenAsync({
    anchorKey: "prop-priority-btn",
    label: tt(env, "issue.field.priority"),
    minWidth: 160,
    items: [...ISSUE_PRIORITIES].reverse().map((priority) => ({
      id: priority,
      title: tt(env, priorityLabelKey(priority)),
      checked: priority === current
    }))
  });
  if (typeof picked === "string" && picked !== current) {
    void env.controller.updateFields({ priority: picked === "none" ? null : picked });
  }
}
async function pickType(env, issue) {
  const picked = await env.menu.OpenAsync({
    anchorKey: "prop-type-btn",
    label: tt(env, "issue.field.type"),
    minWidth: 160,
    items: ISSUE_TYPES.map((type) => ({
      id: type,
      title: tt(env, typeLabelKey(type) ?? type),
      checked: type === issue.issueType
    }))
  });
  if (typeof picked === "string" && picked !== issue.issueType) {
    void env.controller.updateFields({ issueType: picked });
  }
}
async function pickProject(env, issue) {
  await env.controller.loadProjects();
  const projects = env.controller.state.projects.items;
  const picked = await env.menu.OpenAsync({
    anchorKey: "prop-project-btn",
    label: tt(env, "issue.field.project"),
    minWidth: 220,
    items: [
      { id: "", title: tt(env, "issue.noProject"), checked: issue.projectId === void 0 },
      ...projects.map((project) => ({
        id: project.id,
        title: `${project.key} ${project.title}`,
        detail: statusText(env, project.status),
        checked: project.id === issue.projectId
      }))
    ]
  });
  if (typeof picked === "string" && picked !== (issue.projectId ?? "")) {
    void env.controller.updateFields({ projectId: picked === "" ? null : picked });
  }
}
function PropertiesBlock(env, issue, assignees) {
  const controller = env.controller;
  const typeLabel = typeLabelKey(issue.issueType);
  const project = issue.projectId === void 0 ? void 0 : controller.state.projects.items.find((item) => item.id === issue.projectId);
  const assigneeNodes = assignees.length === 0 ? [
    PropButton(env, "prop-assignees-btn", tt(env, "issue.unset"), () => {
      void editAssignees(env, assignees);
    })
  ] : [
    ...assignees.slice(0, 3).map((member, index) => MemberAvatar(member, `prop-assignee-${String(index)}`)),
    import_ui3.default.row(
      {
        key: "prop-assignees-btn",
        h: 24,
        px: 6,
        radius: 4,
        align: "center",
        role: "button",
        focusable: true,
        hover: "surface-hover",
        hoverTransition: "instant",
        label: tt(env, "issue.editAssignees"),
        onPress: () => {
          void editAssignees(env, assignees);
        }
      },
      [import_ui3.default.text(assignees.join(", "), { size: 12, lineHeight: 18, color: "text-base", truncate: true, maxW: 200 })]
    )
  ];
  return DetailSection("detail-properties", tt(env, "detail.properties"), [
    PropertyRow("prop-status", tt(env, "issue.field.status"), import_ui3.default.button({
      key: "prop-status-btn",
      text: statusText(env, issue.status),
      icon: statusIconName(issue.status),
      size: "small",
      variant: "ghost",
      onPress: () => {
        void pickStatus(env, issue);
      }
    })),
    PropertyRow("prop-priority", tt(env, "issue.field.priority"), import_ui3.default.button({
      key: "prop-priority-btn",
      text: tt(env, priorityLabelKey(issue.priority)),
      icon: priorityIconName(issue.priority),
      size: "small",
      variant: "ghost",
      onPress: () => {
        void pickPriority(env, issue);
      }
    })),
    PropertyRow("prop-type", tt(env, "issue.field.type"), PropButton(env, "prop-type-btn", typeLabel ?? issue.issueType, () => {
      void pickType(env, issue);
    }, tt(env, "issue.field.type"))),
    PropertyRow("prop-assignees", tt(env, "issue.field.assignees"), import_ui3.default.row({ gap: 4, align: "center", wrap: true }, assigneeNodes)),
    PropertyRow("prop-dates", tt(env, "issue.field.dates"), import_ui3.default.row({ gap: 4, align: "center", wrap: true }, [
      PropButton(env, "prop-start-btn", issue.startDate ?? tt(env, "issue.startPlaceholder"), () => {
        void editDate(env, "startDate", issue.startDate);
      }, tt(env, "issue.field.startDate")),
      import_ui3.default.text("\u2192", { size: 12, lineHeight: 18, color: "text-weaker" }),
      PropButton(env, "prop-due-btn", issue.dueDate ?? tt(env, "issue.duePlaceholder"), () => {
        void editDate(env, "dueDate", issue.dueDate);
      }, tt(env, "issue.field.dueDate"))
    ])),
    PropertyRow("prop-project", tt(env, "issue.field.project"), PropButton(
      env,
      "prop-project-btn",
      project === void 0 ? issue.projectId ?? tt(env, "issue.noProject") : `${project.key} ${project.title}`,
      () => {
        void pickProject(env, issue);
      }
    )),
    PropertyRow("prop-labels", tt(env, "issue.field.labels"), issue.labels.length === 0 ? PropButton(env, "prop-labels-btn", tt(env, "issue.unset"), () => {
      void editLabels(env, "labels", issue.labels);
    }) : import_ui3.default.row({ gap: 4, align: "center", wrap: true, key: "prop-labels-wrap" }, [
      ...issue.labels.map((label) => import_ui3.default.badge({ key: `prop-label-${label}`, text: label, variant: "subtle" })),
      import_ui3.default.iconButton({
        key: "prop-labels-edit",
        icon: "matter-edit",
        label: tt(env, "issue.editLabels"),
        size: "small",
        variant: "ghost",
        onPress: () => {
          void editLabels(env, "labels", issue.labels);
        }
      })
    ])),
    PropertyRow("prop-areas", tt(env, "issue.field.areas"), issue.areas.length === 0 ? PropButton(env, "prop-areas-btn", tt(env, "issue.unset"), () => {
      void editLabels(env, "areas", issue.areas);
    }) : import_ui3.default.row({ gap: 4, align: "center", wrap: true, key: "prop-areas-wrap" }, [
      ...issue.areas.map((area) => import_ui3.default.badge({ key: `prop-area-${area}`, text: area, variant: "neutral" })),
      import_ui3.default.iconButton({
        key: "prop-areas-edit",
        icon: "matter-edit",
        label: tt(env, "issue.editAreas"),
        size: "small",
        variant: "ghost",
        onPress: () => {
          void editLabels(env, "areas", issue.areas);
        }
      })
    ])),
    PropertyRow("prop-kind", tt(env, "issue.field.kind"), PropButton(env, "prop-kind-btn", issue.kind ?? tt(env, "issue.unset"), () => {
      void editKind(env, issue.kind);
    }))
  ]);
}
function ContentBlock(env, issue) {
  const controller = env.controller;
  const detail = controller.state.detail;
  const md = detail?.editor?.md ?? issue.md ?? "";
  const editing = controller.state.editingContent;
  const trailing = [];
  if (editing) {
    if (controller.state.contentSaving === "saving") {
      trailing.push(import_ui3.default.text(tt(env, "content.saving"), { key: "content-saving", size: 12, lineHeight: 18, color: "text-weak" }));
    } else if (controller.state.contentSaving === "saved") {
      trailing.push(import_ui3.default.text(tt(env, "content.saved"), { key: "content-saved", size: 12, lineHeight: 18, color: "text-weak" }));
    }
    trailing.push(
      import_ui3.default.button({
        key: "content-finish",
        text: tt(env, "content.finish"),
        size: "small",
        variant: "outline",
        onPress: () => {
          void controller.finishContentEdit();
        }
      })
    );
  } else {
    trailing.push(
      import_ui3.default.button({
        key: "content-edit",
        text: tt(env, "content.edit"),
        icon: "matter-edit",
        size: "small",
        variant: "outline",
        disabled: detail?.editorLoading === true || detail?.editor !== void 0 ? false : true,
        onPress: () => {
          controller.startContentEdit();
        }
      })
    );
  }
  const body = [];
  if (detail?.editorLoading === true) {
    body.push(import_ui3.default.row({ key: "content-loading", gap: 6, align: "center", py: 8 }, [
      import_ui3.default.loader({ size: 14 }),
      import_ui3.default.text(tt(env, "content.loading"), { size: 12, lineHeight: 18, color: "text-weak" })
    ]));
  } else if (detail?.editorFailure !== void 0 && detail.editor === void 0) {
    body.push(import_ui3.default.row({ key: "content-load-error", gap: 8, align: "center", role: "alert" }, [
      import_ui3.default.text(failureDescription(env, detail.editorFailure), { size: 12, lineHeight: 18, color: "text-weak", wrap: true, grow: 1 }),
      import_ui3.default.button({
        key: "content-reload-editor",
        text: tt(env, "common.reload"),
        size: "small",
        variant: "outline",
        onPress: () => {
          controller.retryDetail();
        }
      })
    ]));
  } else if (editing) {
    const preview = controller.state.contentPreview;
    body.push(
      import_ui3.default.segmented({
        key: "content-mode",
        value: preview ? "preview" : "source",
        showLabels: true,
        items: [
          { id: "source", label: tt(env, "content.source"), icon: "matter-edit" },
          { id: "preview", label: tt(env, "content.preview"), icon: "matter-eye" }
        ],
        onChange: (event) => {
          const wantsPreview = event.value === "preview";
          if (wantsPreview !== controller.state.contentPreview) controller.toggleContentPreview();
        }
      })
    );
    if (preview) {
      const source = controller.editors.content.Text();
      body.push(
        source.trim() === "" ? MutedText(tt(env, "content.empty"), { px: 2, py: 4 }, "content-preview-empty") : import_ui3.default.markdown({ key: "content-preview", source, size: "normal", selectable: true, w: "full" })
      );
    } else {
      body.push(
        import_ui3.default.field({
          key: "content-editor",
          editor: asHostEditor(controller.editors.content),
          w: "full",
          multiline: true,
          minH: 160,
          placeholder: tt(env, "content.placeholder")
        })
      );
    }
    if (controller.state.contentError !== void 0) {
      body.push(
        import_ui3.default.row({ key: "content-save-error", gap: 8, align: "center", role: "alert", wrap: true }, [
          import_ui3.default.icon("matter-alert", { size: 14, color: "status-danger" }),
          import_ui3.default.text(failureDescription(env, controller.state.contentError), { size: 12, lineHeight: 18, color: "text-base", wrap: true, grow: 1 }),
          import_ui3.default.button({
            key: "content-save-retry",
            text: tt(env, "common.retry"),
            size: "small",
            variant: "outline",
            onPress: () => {
              void controller.flushContentSave();
            }
          }),
          import_ui3.default.button({
            key: "content-save-reload",
            text: tt(env, "common.reload"),
            size: "small",
            variant: "ghost",
            onPress: () => {
              controller.retryDetail();
            }
          })
        ])
      );
    }
  } else if (md.trim() === "") {
    body.push(MutedText(tt(env, "content.empty"), { px: 2, py: 4 }, "content-empty"));
  } else {
    body.push(import_ui3.default.markdown({ key: "content-read", source: md, size: "normal", selectable: true, w: "full" }));
  }
  return DetailSection("detail-content", tt(env, "detail.content"), body, import_ui3.default.row({ key: "content-actions", gap: 8, align: "center", shrink: false }, trailing));
}
function LinkedDocumentsBlock(env, detail) {
  const controller = env.controller;
  const references = controller.state.detail?.references;
  const linked = references?.status === "ok" ? references.linkedDocuments : [];
  const rows = detail.links.map((link) => {
    const info = linked.find((entry) => entry.documentId === link.documentId && entry.role === link.role);
    const title = info?.title ?? link.documentId;
    return import_ui3.default.row(
      {
        key: `linked-${link.documentId}-${link.role}`,
        w: "full",
        gap: 6,
        align: "center",
        minH: 24,
        role: "listitem"
      },
      [
        import_ui3.default.icon(info?.kind === "folder" ? "matter-folder" : "matter-doc", { size: 14, color: "icon-weak" }),
        import_ui3.default.text(title, { size: 12, lineHeight: 18, color: "text-base", truncate: true, grow: 1, minW: 0 }),
        import_ui3.default.badge({ key: `role-${link.role}`, text: roleText(env, link.role), variant: link.role === "deliverable" ? "success" : "neutral" }),
        import_ui3.default.text(link.documentId, { size: 11, lineHeight: 18, mono: true, color: "text-weaker", shrink: false }),
        link.role === "deliverable" ? null : import_ui3.default.iconButton({
          key: `unlink-${link.documentId}-${link.role}`,
          icon: "matter-remove",
          label: tt(env, "link.unlink"),
          size: "small",
          variant: "ghost",
          onPress: () => {
            void controller.unlinkDocument(link);
          }
        })
      ]
    );
  });
  if (rows.length === 0) rows.push(MutedText(tt(env, "link.empty"), {}, "linked-empty"));
  return DetailSection(
    "detail-links",
    tt(env, "issue.linkedDocuments"),
    [import_ui3.default.col({ key: "links-list", w: "full", gap: 4, role: "list" }, rows)],
    import_ui3.default.button({
      key: "detail-link-btn",
      text: tt(env, "link.action"),
      icon: "matter-link",
      size: "small",
      variant: "outline",
      onPress: () => {
        controller.openLinkDialog(detail.issue.id, detail.issue.title);
      }
    })
  );
}
function referenceIcon(kind) {
  if (kind === "document" || kind === "doc") return "matter-doc";
  if (kind === "issue") return "matter-issues";
  return "matter-external";
}
function ReferencesBlock(env) {
  const controller = env.controller;
  const detail = controller.state.detail;
  const references = detail?.references;
  const rows = [];
  if (detail?.referencesLoading === true) {
    rows.push(import_ui3.default.row({ key: "refs-loading", gap: 6, align: "center", py: 4 }, [
      import_ui3.default.loader({ size: 14 }),
      import_ui3.default.text(tt(env, "loading.placeholder"), { size: 12, lineHeight: 18, color: "text-weak" })
    ]));
  } else if (detail?.referencesFailure !== void 0) {
    rows.push(import_ui3.default.row({ key: "refs-error", gap: 8, align: "center", role: "alert" }, [
      import_ui3.default.text(failureDescription(env, detail.referencesFailure), { size: 12, lineHeight: 18, color: "text-weak", wrap: true, grow: 1 }),
      import_ui3.default.button({
        key: "refs-retry",
        text: tt(env, "common.retry"),
        size: "small",
        variant: "outline",
        onPress: () => {
          controller.retryReferences();
        }
      })
    ]));
  } else if (references?.status === "unavailable") {
    rows.push(MutedText(tt(env, "references.unavailable"), {}, "refs-unavailable"));
  } else if (references?.status === "ok") {
    for (const entry of references.outgoing) {
      rows.push(
        import_ui3.default.row({ key: `ref-out-${entry.targetKind}-${entry.targetId}-${entry.origin}`, w: "full", gap: 6, align: "center", minH: 22, role: "listitem" }, [
          import_ui3.default.icon(referenceIcon(entry.targetKind), { size: 13, color: "icon-weak" }),
          import_ui3.default.text(entry.targetTitle ?? entry.authorText ?? entry.targetId, {
            size: 12,
            lineHeight: 18,
            color: "text-base",
            truncate: true,
            grow: 1,
            minW: 0
          }),
          entry.status === "ok" ? null : import_ui3.default.badge({ key: "ref-status", text: tt(env, `reference.${entry.status}`), variant: "warning" })
        ])
      );
    }
    for (const entry of references.incoming) {
      rows.push(
        import_ui3.default.row({ key: `ref-in-${entry.sourceKind}-${entry.sourceId}-${entry.origin}`, w: "full", gap: 6, align: "center", minH: 22, role: "listitem" }, [
          import_ui3.default.icon(referenceIcon(entry.sourceKind), { size: 13, color: "icon-weak" }),
          import_ui3.default.text(entry.sourceTitle, { size: 12, lineHeight: 18, color: "text-base", truncate: true, grow: 1, minW: 0 }),
          import_ui3.default.text(entry.authorText, { size: 11, lineHeight: 18, color: "text-weaker", truncate: true, maxW: 160 })
        ])
      );
    }
    if (rows.length === 0) rows.push(MutedText(tt(env, "references.empty"), {}, "refs-empty"));
  }
  return DetailSection("detail-references", tt(env, "detail.references"), [import_ui3.default.col({ key: "refs-list", w: "full", gap: 4, role: "list" }, rows)]);
}
function IssueDetailView(env, options = {}) {
  const controller = env.controller;
  const detail = controller.state.detail;
  const head = [];
  if (options.showBack === true) {
    head.push(
      import_ui3.default.iconButton({
        key: "detail-back",
        icon: "matter-back",
        label: tt(env, "common.back"),
        size: "small",
        variant: "ghost",
        onPress: () => {
          controller.closeDetail();
        }
      })
    );
  }
  if (detail === null || detail.status === "loading") {
    return import_ui3.default.col({ key: "detail-root", w: "full", h: "full", fill: "bg-base" }, [
      import_ui3.default.row({ key: "detail-top", w: "full", px: 12, py: 8, gap: 6, align: "center" }, head),
      loadingRows(env, "detail-loading", 6)
    ]);
  }
  if (detail.status === "error") {
    return import_ui3.default.col({ key: "detail-root", w: "full", h: "full", fill: "bg-base" }, [
      import_ui3.default.row({ key: "detail-top", w: "full", px: 12, py: 8, gap: 6, align: "center" }, head),
      errorState(env, "detail-error", tt(env, "detail.loadFailed"), detail.failure, () => {
        controller.retryDetail();
      })
    ]);
  }
  const dto = detail.detail;
  if (dto === void 0) {
    return import_ui3.default.col({ key: "detail-root", w: "full", h: "full", fill: "bg-base" }, []);
  }
  head.push(
    import_ui3.default.text(dto.issue.id, { key: "detail-id", size: 12, lineHeight: 18, mono: true, color: "text-weaker" }),
    import_ui3.default.spacer(),
    import_ui3.default.text(
      `${controller.t("issue.statusPrefix")}${statusText(env, dto.issue.status)}`,
      { key: "detail-status-text", size: 12, lineHeight: 18, color: statusColor(dto.issue.status) }
    )
  );
  const content = [
    TitleBlock(env, dto.issue),
    OpErrorBanner(env),
    PropertiesBlock(env, dto.issue, dto.assignees),
    import_ui3.default.divider({ key: "detail-div-1", color: "border-weak" }),
    ContentBlock(env, dto.issue),
    import_ui3.default.divider({ key: "detail-div-2", color: "border-weak" }),
    LinkedDocumentsBlock(env, dto),
    import_ui3.default.divider({ key: "detail-div-3", color: "border-weak" }),
    ReferencesBlock(env)
  ];
  void (options.narrow === true);
  return import_ui3.default.col({ key: "detail-root", w: "full", h: "full", minH: 0, fill: "bg-base" }, [
    import_ui3.default.row({ key: "detail-top", w: "full", px: 12, py: 8, gap: 6, align: "center" }, head),
    import_ui3.default.divider({ key: "detail-top-div", color: "border-weak" }),
    import_ui3.default.col(
      {
        key: "detail-scroll",
        w: "full",
        grow: 1,
        minH: 0,
        scrollY: true,
        px: 12,
        pb: 20,
        gap: 12
      },
      content
    )
  ]);
}

// gui-src/views/panel.ts
var SPLIT_MIN_WIDTH = 760;
var DETAIL_MIN_WIDTH = 320;
function PanelHeader(env) {
  const controller = env.controller;
  const state = controller.state;
  const active = controller.activeView();
  const total = state.issues.items.length;
  const visible = state.issues.status === "ready" ? filterIssues(state.issues.items, active).length : 0;
  const count = state.issues.status === "ready" ? tt(env, "issues.count", { visible, total }) : tt(env, "loading.short");
  return import_ui4.default.row(
    {
      key: "matter-panel-head",
      w: "full",
      h: 44,
      px: 12,
      gap: 8,
      align: "center",
      shrink: false,
      fill: "bg-base"
    },
    [
      import_ui4.default.icon("matter-issues", { size: 16, color: "icon-base" }),
      import_ui4.default.text(tt(env, "tab.title"), {
        size: 13,
        weight: "medium",
        lineHeight: 20,
        color: "text-strong"
      }),
      import_ui4.default.text(count, { key: "head-count", size: 12, lineHeight: 18, color: "text-weaker", tabular: true }),
      import_ui4.default.spacer(),
      import_ui4.default.iconButton({
        key: "head-refresh",
        icon: "matter-refresh",
        label: tt(env, "common.refresh"),
        size: "small",
        variant: "ghost",
        disabled: state.issues.status === "loading",
        onPress: () => {
          void controller.refreshIssues();
        }
      }),
      import_ui4.default.button({
        key: "head-new",
        text: tt(env, "issue.new"),
        icon: "matter-plus",
        size: "small",
        variant: "primary",
        onPress: () => controller.openCreateIssue()
      })
    ]
  );
}
function ViewToolbar(env) {
  const controller = env.controller;
  const active = controller.activeView();
  const views = controller.state.views;
  const viewItems = views.views.map((view) => ({
    id: view.id,
    label: view.name ?? tt(env, "view.defaultName")
  }));
  return import_ui4.default.col(
    {
      key: "issue-toolbar",
      w: "full",
      gap: 6,
      px: 12,
      pt: 4,
      pb: 8,
      shrink: false,
      fill: "bg-base"
    },
    [
      import_ui4.default.row({ key: "toolbar-views", w: "full", gap: 4, align: "center" }, [
        import_ui4.default.tabs({
          key: "view-tabs",
          value: views.activeId,
          items: viewItems,
          variant: "pill",
          size: "small",
          grow: 1,
          minW: 0,
          onChange: (event) => {
            if (typeof event.value === "string") controller.setActiveView(event.value);
          }
        }),
        import_ui4.default.iconButton({
          key: "view-add-btn",
          icon: "matter-plus",
          label: tt(env, "view.add"),
          size: "small",
          variant: "ghost",
          onPress: () => {
            void controller.addView();
          }
        }),
        import_ui4.default.iconButton({
          key: "view-actions-btn",
          icon: "matter-more",
          label: tt(env, "view.actions"),
          size: "small",
          variant: "ghost",
          onPress: () => {
            void (async () => {
              const items = [{ id: "rename", title: tt(env, "view.rename") }];
              if (active.id !== "default") {
                items.push({ id: "delete", title: tt(env, "view.delete"), danger: true });
              }
              const picked = await env.menu.OpenAsync({
                anchorKey: "view-actions-btn",
                label: tt(env, "view.actions"),
                minWidth: 170,
                items
              });
              if (picked === "rename") await controller.renameActiveView();
              else if (picked === "delete") await controller.deleteActiveView();
            })();
          }
        })
      ]),
      import_ui4.default.row({ key: "toolbar-controls", w: "full", gap: 6, align: "center", wrap: true }, [
        import_ui4.default.field({
          key: "issue-search-field",
          editor: asHostEditor(controller.editors.search),
          variant: "filter",
          placeholder: tt(env, "issue.searchPlaceholder"),
          clearable: active.filters.query !== "",
          grow: 1,
          minW: 120
        }),
        import_ui4.default.iconButton({
          key: "matter-filter-btn",
          icon: "matter-filter",
          label: tt(env, "filter.title"),
          size: "small",
          variant: active.filters.statuses.length + active.filters.priorities.length + active.filters.types.length > 0 ? "outline" : "ghost",
          help: tt(env, "filter.title"),
          onPress: () => {
            env.popover.Toggle({
              id: "filter",
              anchorKey: "matter-filter-btn",
              triggerKey: "matter-filter-btn"
            });
          }
        }),
        import_ui4.default.iconButton({
          key: "matter-display-btn",
          icon: "matter-display",
          label: tt(env, "display.title"),
          size: "small",
          variant: "ghost",
          help: tt(env, "display.title"),
          onPress: () => {
            env.popover.Toggle({
              id: "display",
              anchorKey: "matter-display-btn",
              triggerKey: "matter-display-btn"
            });
          }
        }),
        import_ui4.default.segmented({
          key: "issue-mode",
          value: active.mode,
          showLabels: true,
          shrink: false,
          items: [
            { id: "list", label: tt(env, "view.list"), icon: "matter-list" },
            { id: "board", label: tt(env, "view.board"), icon: "matter-board" }
          ],
          onChange: (event) => {
            const value = event.value;
            if (value === "list" || value === "board") controller.setViewMode(value);
          }
        })
      ])
    ]
  );
}
function ListPane(env, view) {
  const controller = env.controller;
  const state = controller.state;
  const active = activeViewOf(state.views);
  const inBoard = active.mode === "board";
  const filtered = filterIssues(state.issues.items, active);
  let content;
  if (state.issues.status === "idle" || state.issues.status === "loading") {
    content = import_ui4.default.col({ key: "issues-loading-wrap", w: "full", grow: 1, minH: 0 }, [
      loadingRows(env, "issues-loading", 6)
    ]);
  } else if (state.issues.status === "error" && state.issues.items.length === 0) {
    content = errorState(env, "issues-error", tt(env, "issues.loadFailed"), state.issues.failure, () => {
      void controller.refreshIssues();
    });
  } else if (state.issues.items.length === 0) {
    content = emptyState(
      env,
      "issues-empty",
      tt(env, "issues.emptyTitle"),
      tt(env, "issues.emptyBody"),
      import_ui4.default.button({
        key: "empty-new",
        text: tt(env, "issue.new"),
        icon: "matter-plus",
        size: "small",
        variant: "primary",
        onPress: () => controller.openCreateIssue()
      })
    );
  } else if (filtered.length === 0) {
    content = emptyState(
      env,
      "issues-no-match",
      tt(env, "issues.noMatchTitle"),
      tt(env, "issues.noMatchBody"),
      import_ui4.default.button({
        key: "empty-clear-filters",
        text: tt(env, "filter.clearAll"),
        size: "small",
        variant: "outline",
        onPress: () => controller.clearFilters()
      })
    );
  } else if (inBoard) {
    content = IssueBoardView(env, view);
  } else {
    content = IssueListView(env, view);
  }
  return import_ui4.default.col(
    {
      key: "list-pane",
      w: "full",
      h: "full",
      minH: 0,
      fill: "bg-base"
    },
    [ViewToolbar(env), content]
  );
}
function MainArea(env, view, props) {
  const controller = env.controller;
  const selected = controller.state.selectedIssueId;
  if (selected !== null) {
    if (props.width >= SPLIT_MIN_WIDTH) {
      const prefs = controller.state.prefs;
      const maxSize = Math.max(240, props.width - DETAIL_MIN_WIDTH);
      const size = Math.max(240, Math.min(prefs.splitWidth, maxSize));
      return import_ui4.default.splitPane(
        {
          key: "matter-split",
          dir: "horizontal",
          w: "full",
          grow: 1,
          minH: 0,
          size,
          minSize: 240,
          maxSize,
          onResize: (event) => {
            if (typeof event.size === "number") controller.setSplitWidth(event.size);
          }
        },
        [
          ListPane(env, view),
          import_ui4.default.col(
            {
              key: "detail-pane",
              w: "full",
              h: "full",
              minH: 0,
              fill: "bg-base"
            },
            [IssueDetailView(env, { narrow: props.width - size < 520 })]
          )
        ]
      );
    }
    return import_ui4.default.col({ key: "detail-narrow", w: "full", h: "full", grow: 1, minH: 0 }, [
      IssueDetailView(env, { showBack: true, narrow: true })
    ]);
  }
  return import_ui4.default.col({ key: "list-full", w: "full", h: "full", grow: 1, minH: 0 }, [ListPane(env, view)]);
}
function PanelView(env, view, props) {
  return import_ui4.default.col(
    {
      key: "matter-panel",
      w: "full",
      h: "full",
      minH: 0,
      fill: "bg-base"
    },
    [
      PanelHeader(env),
      import_ui4.default.divider({ key: "matter-panel-divider", color: "border-weak" }),
      ConnectionBanner(env, env.controller.state.connection),
      MainArea(env, view, props)
    ]
  );
}

// gui-src/views/dialogs.ts
var import_ui5 = __toESM(require("@opencode/ui"), 1);
function FormField(key, label, control, help) {
  const labelNode = help === void 0 ? import_ui5.default.text(label, { key: `${key}-label`, size: 12, lineHeight: 18, color: "text-weak" }) : import_ui5.default.text(label, { key: `${key}-label`, size: 12, lineHeight: 18, color: "text-weak", help });
  return import_ui5.default.col({ key, w: "full", gap: 4 }, [labelNode, control]);
}
function ErrorAlert(env, failure, key) {
  if (failure === void 0) return null;
  return import_ui5.default.row({ key, w: "full", gap: 8, align: "center", px: 8, py: 6, radius: 4, fill: "status-danger-bg", role: "alert" }, [
    import_ui5.default.icon("matter-alert", { size: 14, color: "status-danger" }),
    import_ui5.default.text(failureDescription(env, failure), { size: 12, lineHeight: 18, color: "text-base", wrap: true, grow: 1 })
  ]);
}
function CreateIssueDialog(env, view) {
  return view.Memo("matter-create-dialog", versionOf(env, JSON.stringify({ ...env.controller.state.create })), () => {
    const controller = env.controller;
    const form = controller.state.create;
    const typeOptions = ISSUE_TYPES.map((type) => ({ value: type, label: tt(env, typeLabelKey(type) ?? type) }));
    const priorityOptions = [
      { value: "", label: tt(env, "priority.unset") },
      ...ISSUE_PRIORITIES.filter((priority) => priority !== "none").map((priority) => ({
        value: priority,
        label: tt(env, priorityLabelKey(priority))
      }))
    ];
    return import_ui5.default.col({ key: "create-issue-dialog", w: "full", gap: 10, pad: 16 }, [
      import_ui5.default.dialogHeader({
        title: tt(env, "create.title"),
        description: tt(env, "create.description"),
        closeLabel: tt(env, "common.close")
      }),
      ErrorAlert(env, form.error, "create-error"),
      FormField(
        "create-title",
        tt(env, "create.fieldTitle"),
        import_ui5.default.field({
          key: "create-title-field",
          editor: asHostEditor(controller.editors.createTitle),
          w: "full",
          placeholder: tt(env, "create.titlePlaceholder"),
          onSubmit: () => {
            void controller.submitCreateIssue();
          }
        })
      ),
      FormField(
        "create-description",
        tt(env, "create.fieldDescription"),
        import_ui5.default.field({
          key: "create-description-field",
          editor: asHostEditor(controller.editors.createDescription),
          w: "full",
          multiline: true,
          minH: 72,
          placeholder: tt(env, "create.descriptionPlaceholder")
        })
      ),
      import_ui5.default.row({ key: "create-type-priority", w: "full", gap: 10, wrap: true }, [
        import_ui5.default.col({ key: "create-type", grow: 1, minW: 120, gap: 4 }, [
          import_ui5.default.text(tt(env, "create.fieldType"), { key: "create-type-label", size: 12, lineHeight: 18, color: "text-weak" }),
          import_ui5.default.select({
            key: "create-type-select",
            value: form.issueType,
            options: typeOptions,
            disabled: form.busy,
            onChange: (event) => {
              if (event.value !== void 0) controller.setCreateField({ issueType: event.value });
            }
          })
        ]),
        import_ui5.default.col({ key: "create-priority", grow: 1, minW: 120, gap: 4 }, [
          import_ui5.default.text(tt(env, "create.fieldPriority"), { key: "create-priority-label", size: 12, lineHeight: 18, color: "text-weak" }),
          import_ui5.default.select({
            key: "create-priority-select",
            value: form.priority,
            options: priorityOptions,
            disabled: form.busy,
            onChange: (event) => {
              controller.setCreateField({ priority: event.value ?? "" });
            }
          })
        ])
      ]),
      import_ui5.default.row({ key: "create-labels-due", w: "full", gap: 10, wrap: true }, [
        import_ui5.default.col({ key: "create-labels", grow: 2, minW: 150, gap: 4 }, [
          import_ui5.default.text(tt(env, "create.fieldLabels"), { key: "create-labels-label", size: 12, lineHeight: 18, color: "text-weak" }),
          import_ui5.default.field({
            key: "create-labels-field",
            editor: asHostEditor(controller.editors.createLabels),
            w: "full",
            placeholder: tt(env, "create.labelsPlaceholder"),
            disabled: form.busy
          })
        ]),
        import_ui5.default.col({ key: "create-due", grow: 1, minW: 120, gap: 4 }, [
          import_ui5.default.text(tt(env, "create.fieldDue"), { key: "create-due-label", size: 12, lineHeight: 18, color: "text-weak" }),
          import_ui5.default.field({
            key: "create-due-field",
            editor: asHostEditor(controller.editors.createDueDate),
            w: "full",
            mono: true,
            placeholder: "YYYY-MM-DD",
            disabled: form.busy
          })
        ])
      ]),
      import_ui5.default.checkbox({
        key: "create-more",
        text: tt(env, "create.more"),
        checked: form.more,
        disabled: form.busy,
        onChange: (event) => {
          controller.setCreateField({ more: event.checked === true });
        }
      }),
      import_ui5.default.divider({ key: "create-divider", color: "border-weak" }),
      import_ui5.default.row({ key: "create-actions", w: "full", gap: 8, justify: "end", align: "center" }, [
        import_ui5.default.button({
          key: "create-cancel",
          text: tt(env, "common.cancel"),
          size: "small",
          variant: "ghost",
          disabled: form.busy,
          onPress: () => controller.closeCurrentDialog()
        }),
        import_ui5.default.button({
          key: "create-submit",
          text: tt(env, "common.create"),
          size: "small",
          variant: "primary",
          loading: form.busy,
          disabled: form.busy,
          onPress: () => {
            void controller.submitCreateIssue();
          }
        })
      ])
    ]);
  });
}
function LinkDocumentDialog(env, view) {
  return view.Memo("matter-link-dialog", versionOf(env, JSON.stringify({
    link: env.controller.state.linkDialog,
    docsStatus: env.controller.state.documents.status
  })), () => {
    const controller = env.controller;
    const dialog = controller.state.linkDialog;
    if (dialog === null) return null;
    const documents = controller.state.documents;
    const docs = documents.items.filter((doc) => doc.kind === "doc");
    const docOptions = docs.map((doc) => ({ value: doc.id, label: `${doc.title} \xB7 ${doc.id}` }));
    const roleOptions = DOCUMENT_LINK_ROLES.map((role) => ({ value: role, label: roleText(env, role) }));
    const docSection = documents.status === "loading" ? import_ui5.default.row({ key: "link-docs-loading", gap: 8, align: "center", py: 6 }, [
      import_ui5.default.loader({ size: 14 }),
      import_ui5.default.text(tt(env, "loading.placeholder"), { size: 12, lineHeight: 18, color: "text-weak" })
    ]) : documents.status === "error" ? import_ui5.default.col({ key: "link-docs-error", gap: 6, w: "full" }, [
      ErrorAlert(env, documents.failure, "link-docs-alert"),
      import_ui5.default.button({
        key: "link-docs-retry",
        text: tt(env, "common.retry"),
        size: "small",
        variant: "outline",
        onPress: () => {
          void controller.loadDocuments(true);
        }
      })
    ]) : docs.length === 0 ? import_ui5.default.text(tt(env, "link.noDocuments"), { key: "link-no-docs", size: 12, lineHeight: 18, color: "text-weak" }) : import_ui5.default.select({
      key: "link-doc-select",
      value: dialog.documentId,
      placeholder: tt(env, "link.selectDocument"),
      options: docOptions,
      disabled: dialog.busy,
      onChange: (event) => controller.setLinkDocument(event.value ?? "")
    });
    return import_ui5.default.col({ key: "link-document-dialog", w: "full", gap: 10, pad: 16 }, [
      import_ui5.default.dialogHeader({
        title: tt(env, "link.title"),
        description: tt(env, "link.description", { title: dialog.issueTitle }),
        closeLabel: tt(env, "common.close")
      }),
      ErrorAlert(env, dialog.error, "link-error"),
      FormField("link-doc", tt(env, "link.fieldDocument"), docSection),
      FormField(
        "link-role",
        tt(env, "link.fieldRole"),
        import_ui5.default.select({
          key: "link-role-select",
          value: dialog.role,
          options: roleOptions,
          disabled: dialog.busy,
          onChange: (event) => {
            if (event.value !== void 0) controller.setLinkRole(event.value);
          }
        })
      ),
      import_ui5.default.divider({ key: "link-divider", color: "border-weak" }),
      import_ui5.default.row({ key: "link-actions", w: "full", gap: 8, justify: "end", align: "center" }, [
        import_ui5.default.button({
          key: "link-cancel",
          text: tt(env, "common.cancel"),
          size: "small",
          variant: "ghost",
          disabled: dialog.busy,
          onPress: () => controller.closeCurrentDialog()
        }),
        import_ui5.default.button({
          key: "link-submit",
          text: tt(env, "link.submit"),
          size: "small",
          variant: "primary",
          loading: dialog.busy,
          disabled: dialog.busy || dialog.documentId === "",
          onPress: () => {
            void controller.submitLinkDocument();
          }
        })
      ])
    ]);
  });
}
function CloseGateDialog(env, view) {
  return view.Memo("matter-close-gate-dialog", versionOf(env, JSON.stringify(env.controller.state.closeGate)), () => {
    const controller = env.controller;
    const gate = controller.state.closeGate;
    if (gate === null) return null;
    return import_ui5.default.col({ key: "close-gate-dialog", w: "full", gap: 10, pad: 16 }, [
      import_ui5.default.dialogHeader({
        title: tt(env, "closeGate.title"),
        description: tt(env, "closeGate.description", { title: gate.issueTitle }),
        closeLabel: tt(env, "common.close")
      }),
      ErrorAlert(env, gate.error, "close-gate-error"),
      import_ui5.default.text(tt(env, "closeGate.body"), { key: "close-gate-body", size: 13, lineHeight: 20, color: "text-base", wrap: true }),
      import_ui5.default.field({
        key: "close-gate-reason",
        editor: asHostEditor(controller.editors.closeReason),
        w: "full",
        multiline: true,
        minH: 64,
        invalid: gate.error !== void 0,
        placeholder: tt(env, "closeGate.placeholder"),
        disabled: gate.busy
      }),
      import_ui5.default.row({ key: "close-gate-actions", w: "full", gap: 8, justify: "end", align: "center", wrap: true }, [
        import_ui5.default.button({
          key: "close-gate-link",
          text: tt(env, "closeGate.linkDocument"),
          size: "small",
          variant: "outline",
          disabled: gate.busy,
          onPress: () => controller.closeGateOpenLink()
        }),
        import_ui5.default.button({
          key: "close-gate-cancel",
          text: tt(env, "common.cancel"),
          size: "small",
          variant: "ghost",
          disabled: gate.busy,
          onPress: () => {
            controller.dismissCloseGate();
            env.dialog.Close();
          }
        }),
        import_ui5.default.button({
          key: "close-gate-submit",
          text: tt(env, "closeGate.confirm"),
          size: "small",
          variant: "primary",
          loading: gate.busy,
          disabled: gate.busy,
          onPress: () => {
            void controller.submitCloseGate();
          }
        })
      ])
    ]);
  });
}

// gui-src/views/popovers.ts
var import_ui6 = __toESM(require("@opencode/ui"), 1);
function FilterGroup(env, key, title, children) {
  return import_ui6.default.col({ key, w: "full", gap: 2 }, [
    import_ui6.default.text(title, { key: `${key}-title`, size: 11, weight: "medium", lineHeight: 16, color: "text-weak" }),
    import_ui6.default.col({ key: `${key}-rows`, w: "full", gap: 2 }, children)
  ]);
}
function FilterPopover(env, view) {
  const controller = env.controller;
  const active = controller.activeView();
  return view.Memo("matter-filter-popover", versionOf(env, `filter:${active.id}:${JSON.stringify(active.filters)}`), () => {
    const current = controller.activeView();
    const hasFilters = current.filters.statuses.length > 0 || current.filters.priorities.length > 0 || current.filters.types.length > 0 || current.filters.query.trim() !== "";
    function toggle(kind, value) {
      controller.toggleFilterList(kind, value);
    }
    const statusRows = ISSUE_STATUSES.map(
      (status) => import_ui6.default.checkbox({
        key: `filter-status-${status}`,
        text: statusText(env, status),
        checked: current.filters.statuses.includes(status),
        onChange: () => toggle("statuses", status)
      })
    );
    const priorityRows = ISSUE_PRIORITIES.map(
      (priority) => import_ui6.default.checkbox({
        key: `filter-priority-${priority}`,
        text: tt(env, priorityLabelKey(priority)),
        checked: current.filters.priorities.includes(priority),
        onChange: () => toggle("priorities", priority)
      })
    );
    const typeRows = ISSUE_TYPES.map(
      (type) => import_ui6.default.checkbox({
        key: `filter-type-${type}`,
        text: tt(env, typeLabelKey(type) ?? type),
        checked: current.filters.types.includes(type),
        onChange: () => toggle("types", type)
      })
    );
    return import_ui6.default.col({ key: "filter-popover", w: "full", gap: 8, pad: 6 }, [
      import_ui6.default.row({ key: "filter-head", w: "full", gap: 8, align: "center" }, [
        import_ui6.default.text(tt(env, "filter.title"), { size: 12, weight: "medium", lineHeight: 18, color: "text-strong", grow: 1 }),
        import_ui6.default.button({
          key: "filter-clear",
          text: tt(env, "filter.clear"),
          size: "small",
          variant: "ghost",
          disabled: !hasFilters,
          onPress: () => controller.clearFilters()
        })
      ]),
      import_ui6.default.col({ key: "filter-sections", w: "full", gap: 10, maxH: 360, scrollY: true }, [
        FilterGroup(env, "filter-group-status", tt(env, "issue.field.status"), statusRows),
        FilterGroup(env, "filter-group-priority", tt(env, "issue.field.priority"), priorityRows),
        FilterGroup(env, "filter-group-type", tt(env, "issue.field.type"), typeRows)
      ])
    ]);
  });
}
function DisplayPopover(env, view) {
  const controller = env.controller;
  return view.Memo("matter-display-popover", versionOf(env, `display:${JSON.stringify(controller.activeView())}`), () => {
    const current = controller.activeView();
    const groupOptions = [
      { value: "status", label: tt(env, "display.group.status") },
      { value: "priority", label: tt(env, "display.group.priority") },
      { value: "assignee", label: tt(env, "display.group.assignee") },
      { value: "none", label: tt(env, "display.group.none") }
    ];
    const sortOptions = [
      { value: "updated", label: tt(env, "display.sort.updated") },
      { value: "created", label: tt(env, "display.sort.created") },
      { value: "priority", label: tt(env, "display.sort.priority") },
      { value: "title", label: tt(env, "display.sort.title") }
    ];
    return import_ui6.default.col({ key: "display-popover", w: "full", gap: 10, pad: 6 }, [
      import_ui6.default.row({ key: "display-head", w: "full", gap: 8, align: "center" }, [
        import_ui6.default.text(tt(env, "display.title"), { size: 12, weight: "medium", lineHeight: 18, color: "text-strong", grow: 1 })
      ]),
      import_ui6.default.col({ key: "display-group", w: "full", gap: 4 }, [
        import_ui6.default.text(tt(env, "display.groupBy"), { key: "display-group-label", size: 12, lineHeight: 18, color: "text-weak" }),
        import_ui6.default.select({
          key: "display-group-select",
          value: current.groupBy,
          options: groupOptions,
          onChange: (event) => {
            const value = event.value;
            if (value === "status" || value === "priority" || value === "assignee" || value === "none") {
              controller.setGroupBy(value);
            }
          }
        })
      ]),
      import_ui6.default.col({ key: "display-sort", w: "full", gap: 4 }, [
        import_ui6.default.text(tt(env, "display.sortBy"), { key: "display-sort-label", size: 12, lineHeight: 18, color: "text-weak" }),
        import_ui6.default.select({
          key: "display-sort-select",
          value: current.sortBy,
          options: sortOptions,
          onChange: (event) => {
            const value = event.value;
            if (value === "updated" || value === "created" || value === "priority" || value === "title") {
              controller.setSortBy(value);
            }
          }
        })
      ]),
      import_ui6.default.col({ key: "display-toggles", w: "full", gap: 4 }, [
        import_ui6.default.checkbox({
          key: "display-show-completed",
          text: tt(env, "display.showCompleted"),
          checked: current.showCompleted,
          onChange: (event) => controller.patchActiveView({ showCompleted: event.checked === true })
        }),
        import_ui6.default.checkbox({
          key: "display-compact",
          text: tt(env, "display.compact"),
          checked: current.compact,
          onChange: (event) => controller.patchActiveView({ compact: event.checked === true })
        })
      ]),
      import_ui6.default.divider({ key: "display-divider", color: "border-weak" }),
      import_ui6.default.row({ key: "display-actions", w: "full", justify: "end" }, [
        import_ui6.default.button({
          key: "display-reset",
          text: tt(env, "display.reset"),
          size: "small",
          variant: "ghost",
          onPress: () => controller.patchActiveView({ groupBy: "status", sortBy: "updated", showCompleted: true, compact: false })
        })
      ])
    ]);
  });
}

// gui-src/views/settings.ts
var import_ui7 = __toESM(require("@opencode/ui"), 1);
var CONFIG_SNIPPET = `{
  "plugins": [
    {
      "package": "./plugins/oc-matter",
      "options": {
        "url": "http://127.0.0.1:3211",
        "tokenEnv": "MATTER_TOKEN"
      }
    }
  ]
}`;
function StatusBadge(env, text, variant) {
  return import_ui7.default.badge({ key: "settings-status-badge", text, variant });
}
function MatterSettingsView(env, view) {
  const controller = env.controller;
  return view.Memo("matter-settings-view", versionOf(env, JSON.stringify(controller.state.system)), () => {
    const system = controller.state.system;
    const status = system.status;
    const configured = status?.configured === true;
    const statusText2 = status === void 0 ? tt(env, "settings.unknown") : configured ? tt(env, "settings.configured") : tt(env, "settings.notConfigured");
    const statusVariant = status === void 0 ? "neutral" : configured ? "success" : "warning";
    const baseUrl = status?.baseUrl ?? tt(env, "settings.baseUrlUnset");
    const tokenEnv = status?.tokenEnv ?? "MATTER_TOKEN";
    const events = status?.events;
    const eventsText = events === void 0 ? tt(env, "settings.eventsIdle") : events.state === "connected" ? tt(env, "settings.eventsConnected") : events.message ?? tt(env, "settings.eventsState", { state: events.state });
    const problem = status?.problem ?? system.statusFailure?.message;
    const rows = [
      import_ui7.default.settingsRow(
        {
          id: "matter-connection-state",
          title: tt(env, "settings.connectionTitle"),
          description: problem ?? tt(env, "settings.connectionDescription")
        },
        StatusBadge(env, statusText2, statusVariant)
      ),
      import_ui7.default.settingsRow(
        {
          id: "matter-base-url",
          title: tt(env, "settings.baseUrl"),
          description: baseUrl
        },
        StatusBadge(env, status?.hasToken === true ? tt(env, "settings.tokenPresent") : tt(env, "settings.tokenMissing"), status?.hasToken === true ? "success" : "warning")
      ),
      import_ui7.default.settingsRow(
        {
          id: "matter-token-env",
          title: tt(env, "settings.tokenEnv"),
          description: tt(env, "settings.tokenEnvDescription", { env: tokenEnv })
        },
        import_ui7.default.button({
          key: "settings-test",
          text: tt(env, "settings.test"),
          size: "small",
          variant: "outline",
          loading: system.testing,
          disabled: system.testing,
          onPress: () => {
            void controller.testConnection();
          }
        })
      ),
      import_ui7.default.settingsRow(
        {
          id: "matter-events-state",
          title: tt(env, "settings.eventsTitle"),
          description: eventsText
        },
        import_ui7.default.button({
          key: "settings-refresh",
          text: tt(env, "settings.refresh"),
          size: "small",
          variant: "ghost",
          onPress: () => {
            void controller.loadSystemStatus();
          }
        })
      )
    ];
    const testResult = system.testResult;
    const resultNode = testResult === void 0 ? null : testResult.ok ? import_ui7.default.row({ key: "settings-test-ok", w: "full", gap: 8, align: "center", px: 10, py: 8, radius: 4, fill: "status-success-bg", role: "status" }, [
      import_ui7.default.icon("matter-check", { size: 14, color: "status-success" }),
      import_ui7.default.text(tt(env, "settings.testSuccess"), { size: 12, lineHeight: 18, color: "text-base", wrap: true, grow: 1 })
    ]) : import_ui7.default.row({ key: "settings-test-fail", w: "full", gap: 8, align: "center", px: 10, py: 8, radius: 4, fill: "status-danger-bg", role: "alert" }, [
      import_ui7.default.icon("matter-alert", { size: 14, color: "status-danger" }),
      import_ui7.default.text(failureDescription(env, testResult.failure), { size: 12, lineHeight: 18, color: "text-base", wrap: true, grow: 1 })
    ]);
    return import_ui7.default.col({ key: "matter-settings", w: "full", gap: 14, pad: 16, scrollY: true }, [
      import_ui7.default.settingsList({ key: "settings-connection-list", title: tt(env, "settings.connectionTitle") }, rows),
      resultNode,
      import_ui7.default.settingsList({ key: "settings-config-list", title: tt(env, "settings.configTitle") }, [
        import_ui7.default.settingsRow({
          id: "matter-config-row",
          title: tt(env, "settings.configRowTitle"),
          description: tt(env, "settings.configRowDescription")
        })
      ]),
      import_ui7.default.code({ key: "settings-config-snippet", content: CONFIG_SNIPPET, language: "json", wrap: true }),
      import_ui7.default.text(tt(env, "settings.securityNote"), { key: "settings-security-note", size: 12, lineHeight: 18, color: "text-weak", wrap: true })
    ]);
  });
}

// gui-src/views/members.ts
var import_ui8 = __toESM(require("@opencode/ui"), 1);
var ROLES = ["owner", "admin", "member", "viewer"];
function nextRole(role) {
  const index = ROLES.indexOf(role);
  return ROLES[(index + 1) % ROLES.length] ?? "member";
}
async function promptText(env, title, body, initial = "") {
  const answer = await env.dialog.PromptAsync({ title, body, initial, confirmLabel: tt(env, "common.save"), cancelLabel: tt(env, "common.cancel") });
  if (answer === null) return null;
  const trimmed = answer.trim();
  return trimmed === "" ? null : trimmed;
}
function MembersPanelView(env, view) {
  const controller = env.controller;
  return view.Memo("matter-members-panel", versionOf(env), () => {
    const state = controller.state.members;
    const canManage = state.me?.role === "owner" || state.me?.role === "admin";
    const selfId = state.me?.userId;
    const head = import_ui8.default.row({ key: "members-head", w: "full", h: 44, px: 12, gap: 8, align: "center", shrink: false, fill: "bg-base" }, [
      import_ui8.default.icon("matter-issues", { size: 16, color: "icon-base" }),
      import_ui8.default.text(tt(env, "members.title"), { size: 13, weight: "medium", lineHeight: 20, color: "text-strong" }),
      import_ui8.default.text(tt(env, "members.count", { count: state.members.length }), { size: 12, lineHeight: 18, color: "text-weaker", tabular: true }),
      import_ui8.default.spacer(),
      ...canManage ? [import_ui8.default.button({
        key: "members-invite",
        text: tt(env, "members.invite"),
        icon: "matter-plus",
        size: "small",
        variant: "primary",
        disabled: state.status === "loading",
        onPress: () => {
          void (async () => {
            const email = await promptText(env, tt(env, "members.inviteTitle"), tt(env, "members.inviteEmail"));
            if (email === null) return;
            const role = await promptText(env, tt(env, "members.inviteTitle"), tt(env, "members.inviteRole"), "member");
            if (role === null) return;
            await controller.inviteMember(email, role);
          })();
        }
      })] : [],
      import_ui8.default.iconButton({
        key: "members-refresh",
        icon: "matter-refresh",
        label: tt(env, "common.refresh"),
        size: "small",
        variant: "ghost",
        disabled: state.status === "loading",
        onPress: () => {
          void controller.refreshMembers();
        }
      })
    ]);
    if (state.status === "idle" || state.status === "loading") {
      return import_ui8.default.col({ key: "matter-members-panel", w: "full", h: "full", fill: "bg-base" }, [
        head,
        import_ui8.default.col({ key: "members-loading", w: "full", grow: 1, align: "center", justify: "center", gap: 6 }, [
          import_ui8.default.icon("matter-issues", { size: 20, color: "icon-weaker" }),
          import_ui8.default.text(tt(env, "loading.short"), { size: 12, color: "text-weak" })
        ])
      ]);
    }
    if (state.status === "error") {
      return import_ui8.default.col({ key: "matter-members-panel", w: "full", h: "full", fill: "bg-base" }, [
        head,
        import_ui8.default.col({ key: "members-error", w: "full", grow: 1, align: "center", justify: "center", gap: 8, pad: 24, role: "alert" }, [
          import_ui8.default.icon("matter-alert", { size: 20, color: "status-danger" }),
          import_ui8.default.text(tt(env, "members.loadFailed"), { size: 13, weight: "medium", color: "text-base" }),
          import_ui8.default.text(failureDescription(env, state.failure), { size: 12, color: "text-weak", textAlign: "center", maxW: 360 }),
          import_ui8.default.button({
            key: "members-retry",
            text: tt(env, "common.retry"),
            size: "small",
            variant: "outline",
            onPress: () => {
              void controller.refreshMembers();
            }
          })
        ])
      ]);
    }
    const rows = [];
    const workspace = state.workspace;
    if (workspace !== void 0) {
      rows.push(import_ui8.default.row({
        key: "members-org",
        w: "full",
        minH: 44,
        px: 12,
        py: 6,
        gap: 8,
        align: "center",
        border: "border-weak",
        borderWidth: 0.5,
        role: "status"
      }, [
        import_ui8.default.col({ key: "org-info", grow: 1, minW: 0, gap: 1 }, [
          import_ui8.default.text(`${tt(env, "members.orgTitle")} \xB7 ${workspace.slug}`, { size: 11, color: "text-weaker", truncate: true }),
          import_ui8.default.text(workspace.name, { size: 13, weight: "medium", lineHeight: 18, color: "text-base", truncate: true }),
          ...workspace.description === void 0 || workspace.description === "" ? [] : [import_ui8.default.text(workspace.description, { size: 11, lineHeight: 16, color: "text-weak", truncate: true })]
        ]),
        ...canManage ? [import_ui8.default.button({
          key: "org-edit",
          text: tt(env, "members.orgEdit"),
          size: "small",
          variant: "outline",
          onPress: () => {
            void (async () => {
              const name = await env.dialog.PromptAsync({
                title: tt(env, "members.orgTitle"),
                body: tt(env, "members.orgName"),
                initial: workspace.name,
                confirmLabel: tt(env, "common.save"),
                cancelLabel: tt(env, "common.cancel")
              });
              if (name === null || name.trim() === "") return;
              const description = await env.dialog.PromptAsync({
                title: tt(env, "members.orgTitle"),
                body: tt(env, "members.orgDescription"),
                initial: workspace.description ?? "",
                confirmLabel: tt(env, "common.save"),
                cancelLabel: tt(env, "common.cancel")
              });
              if (description === null) return;
              await controller.updateWorkspace(name.trim(), description.trim());
            })();
          }
        })] : []
      ]));
    }
    rows.push(import_ui8.default.text(tt(env, "members.sectionMembers"), { key: "members-section-title", size: 11, weight: "medium", color: "text-weaker" }));
    if (state.members.length === 0) {
      rows.push(import_ui8.default.text(tt(env, "members.empty"), { key: "members-empty", size: 12, color: "text-weak", py: 8 }));
    }
    for (const member of state.members) {
      const self = member.userId === selfId;
      const ownerProtected = member.role === "owner" && state.me?.role !== "owner";
      const editable = canManage && !self && !ownerProtected;
      rows.push(import_ui8.default.row({
        key: `member-${member.userId}`,
        w: "full",
        minH: 40,
        px: 12,
        py: 4,
        gap: 8,
        align: "center",
        border: "border-weak",
        borderWidth: 0.5,
        role: "listitem"
      }, [
        import_ui8.default.col({ key: "info", grow: 1, minW: 0, gap: 1 }, [
          import_ui8.default.text(`${member.name}${member.kind === "agent" ? ` \xB7 ${tt(env, "members.agent")}` : ""}`, {
            size: 13,
            weight: "medium",
            lineHeight: 18,
            color: "text-base",
            truncate: true
          }),
          import_ui8.default.text(`${member.email} \xB7 ${member.userId}`, { size: 11, lineHeight: 16, color: "text-weak", truncate: true })
        ]),
        import_ui8.default.badge({ key: "role", text: tt(env, `members.role.${member.role}`), variant: "neutral" }),
        ...editable ? [
          import_ui8.default.button({
            key: "role-change",
            text: tt(env, "members.changeRole"),
            size: "small",
            variant: "outline",
            onPress: () => {
              void controller.changeMemberRole(member.userId, nextRole(member.role));
            }
          }),
          import_ui8.default.iconButton({
            key: "remove",
            icon: "matter-delete",
            label: tt(env, "members.remove"),
            size: "small",
            variant: "ghost",
            onPress: () => {
              void (async () => {
                const ok = await env.dialog.ConfirmAsync({
                  title: tt(env, "members.remove"),
                  body: tt(env, "members.removeConfirm", { name: member.name }),
                  confirmLabel: tt(env, "common.delete"),
                  cancelLabel: tt(env, "common.cancel"),
                  destructive: true
                });
                if (ok) await controller.removeMember(member.userId);
              })();
            }
          })
        ] : []
      ]));
    }
    if (state.invites.length > 0) {
      rows.push(import_ui8.default.text(tt(env, "members.sectionInvites"), { key: "invites-title", size: 11, weight: "medium", color: "text-weaker", pt: 8 }));
      for (const invite of state.invites) {
        rows.push(import_ui8.default.row({
          key: `invite-${invite.inviteId}`,
          w: "full",
          minH: 32,
          px: 12,
          py: 4,
          gap: 8,
          align: "center",
          border: "border-weak",
          borderWidth: 0.5,
          role: "listitem"
        }, [
          import_ui8.default.text(`${invite.email} \xB7 ${tt(env, `members.role.${invite.role}`)}`, {
            size: 12,
            lineHeight: 18,
            color: "text-base",
            grow: 1,
            minW: 0,
            truncate: true
          }),
          import_ui8.default.badge({
            key: "invite-state",
            text: tt(env, invite.acceptedAt === void 0 ? "members.pending" : "members.accepted"),
            variant: invite.acceptedAt === void 0 ? "warning" : "success"
          }),
          ...canManage && invite.acceptedAt === void 0 ? [import_ui8.default.iconButton({
            key: "revoke",
            icon: "matter-delete",
            label: tt(env, "members.revokeInvite"),
            size: "small",
            variant: "ghost",
            onPress: () => {
              void controller.revokeInvite(invite.inviteId);
            }
          })] : []
        ]));
      }
    }
    rows.push(import_ui8.default.row({ key: "tokens-head", w: "full", px: 12, pt: 10, gap: 8, align: "center" }, [
      import_ui8.default.text(tt(env, "members.sectionTokens"), { size: 11, weight: "medium", color: "text-weaker", grow: 1 }),
      import_ui8.default.button({
        key: "token-create",
        text: tt(env, "members.createToken"),
        size: "small",
        variant: "outline",
        onPress: () => {
          void (async () => {
            const name = await promptText(env, tt(env, "members.createToken"), tt(env, "members.tokenName"));
            if (name === null) return;
            const scopesText = await promptText(env, tt(env, "members.createToken"), tt(env, "members.tokenScopes"));
            const scopes = scopesText === null ? [] : scopesText.split(/[,\s]+/).map((part) => part.trim()).filter((part) => part !== "");
            await controller.createOwnToken(name, scopes);
          })();
        }
      })
    ]));
    rows.push(import_ui8.default.text(tt(env, "members.tokenHint"), {
      key: "token-hint",
      w: "full",
      px: 12,
      py: 2,
      size: 11,
      lineHeight: 16,
      color: "text-weaker",
      wrap: true
    }));
    if (state.tokens.length === 0) {
      rows.push(import_ui8.default.text(tt(env, "members.noTokens"), { key: "tokens-empty", size: 12, color: "text-weak", px: 12, py: 4 }));
    }
    for (const token of state.tokens) {
      rows.push(import_ui8.default.row({
        key: `token-${token.tokenId}`,
        w: "full",
        minH: 36,
        px: 12,
        py: 4,
        gap: 8,
        align: "center",
        border: "border-weak",
        borderWidth: 0.5,
        role: "listitem"
      }, [
        import_ui8.default.col({ key: "info", grow: 1, minW: 0, gap: 1 }, [
          import_ui8.default.text(token.name, { size: 12, weight: "medium", lineHeight: 18, color: "text-base", truncate: true }),
          import_ui8.default.text(token.scopes.length === 0 ? tt(env, "members.fullRole") : token.scopes.join(", "), {
            size: 11,
            lineHeight: 16,
            color: "text-weak",
            truncate: true
          })
        ]),
        ...token.revokedAt === void 0 ? [
          import_ui8.default.button({
            key: "rotate",
            text: tt(env, "members.rotate"),
            size: "small",
            variant: "outline",
            onPress: () => {
              void controller.rotateOwnToken(token);
            }
          }),
          import_ui8.default.iconButton({
            key: "revoke-token",
            icon: "matter-delete",
            label: tt(env, "members.revokeToken"),
            size: "small",
            variant: "ghost",
            onPress: () => {
              void controller.revokeOwnToken(token.tokenId);
            }
          })
        ] : [import_ui8.default.badge({ key: "revoked", text: tt(env, "members.revoked"), variant: "neutral" })]
      ]));
    }
    const secret = controller.state.membersSecret;
    const banner = secret === void 0 ? null : import_ui8.default.row({ key: "members-secret", w: "full", px: 12, py: 6, gap: 6, align: "center", fill: "status-warning-bg", wrap: true, role: "status" }, [
      import_ui8.default.text(tt(env, secret.kind === "invite" ? "members.inviteSecret" : "members.tokenSecret"), {
        size: 11,
        color: "text-base",
        shrink: false
      }),
      import_ui8.default.text(secret.text, { size: 11, color: "text-base", grow: 1, wrap: true, selectable: true })
    ]);
    const failure = state.failure === void 0 ? null : import_ui8.default.row({ key: "members-action-error", w: "full", px: 12, py: 6, gap: 6, align: "center", fill: "status-danger-bg", role: "alert" }, [
      import_ui8.default.text(failureDescription(env, state.failure), { size: 12, color: "text-base", grow: 1, wrap: true })
    ]);
    return import_ui8.default.col({ key: "matter-members-panel", w: "full", h: "full", fill: "bg-base" }, [
      head,
      banner,
      failure,
      import_ui8.default.col({ key: "members-list", w: "full", grow: 1, gap: 0, scrollY: true }, rows)
    ]);
  });
}

// gui-src/init.ts
module.exports = import_plugin.default.defineWindow((ctx) => {
  const I18n = ctx.GetService("I18n");
  const Server = ctx.GetService("Server");
  const Store = ctx.GetService("Store");
  const Dialog = ctx.GetService("Dialog");
  const Menu = ctx.GetService("Menu");
  const Popover = ctx.GetService("Popover");
  const Toast = ctx.GetService("Toast");
  const Layout = ctx.GetService("Layout");
  const System = ctx.GetService("System");
  const changed = ctx.CreateSignal();
  const editors = {
    title: ctx.CreateEditor(""),
    content: ctx.CreateEditor(""),
    search: ctx.CreateEditor(""),
    closeReason: ctx.CreateEditor(""),
    createTitle: ctx.CreateEditor(""),
    createDescription: ctx.CreateEditor(""),
    createLabels: ctx.CreateEditor(""),
    createDueDate: ctx.CreateEditor("")
  };
  const source = createRpcSource(Server);
  const controller = new MatterController({
    source,
    editors,
    stores: {
      views: Store.Value("views", defaultViewsState()),
      prefs: Store.Value("prefs", { splitWidth: 320, contentPreview: false }),
      recent: Store.Value("recent", { issueIds: [] }),
      eventsCursor: Store.Value("eventsCursor", 0)
    },
    dialog: Dialog,
    toast: Toast,
    layout: Layout,
    system: {
      RandomId: () => System.RandomId(),
      Now: () => System.Now(),
      OpenExternal: (url) => System.OpenExternal(url)
    },
    translate: (key, args) => I18n.T(key, args),
    changed
  });
  const env = { controller, i18n: I18n, menu: Menu, popover: Popover, dialog: Dialog };
  let disposed = false;
  ctx.Disposing.Connect(() => {
    disposed = true;
    controller.dispose();
    try {
      task.cancel(pollTask);
    } catch {
    }
  });
  I18n.Changed.Connect(() => {
    changed.Fire();
  });
  const pollTask = task.spawn(async () => {
    while (!disposed) {
      try {
        await task.wait(1.5);
      } catch {
        break;
      }
      if (disposed) break;
      if (controller.panelVisible) {
        try {
          await controller.pollOnce();
        } catch {
        }
      }
    }
  });
  void controller.ensureIssuesLoaded();
  void controller.loadSystemStatus();
  ctx.AddPanel({
    id: "issues",
    title: I18n.T("tab.title"),
    description: I18n.T("tab.description"),
    icon: "matter-issues",
    order: 30,
    launcher: true,
    wide: true,
    closed: { title: I18n.T("tab.title"), icon: "matter-issues" },
    mobile: { title: I18n.T("tab.title"), order: 30, kind: "tab", icon: "matter-issues" },
    render(view, props) {
      controller.panelVisible = props.active === true;
      const extra = `${String(props.width)}:${String(props.active)}:${props.placement}:${String(view.dark)}:${props.sessionId}`;
      return view.Memo("matter-issues-panel", versionOf(env, extra), () => PanelView(env, view, props));
    },
    onFocus() {
      controller.panelVisible = true;
      void controller.ensureIssuesLoaded();
      void controller.pollOnce();
    },
    onClose() {
      controller.panelVisible = false;
    }
  });
  ctx.AddPanel({
    id: "members",
    title: I18n.T("members.title"),
    description: I18n.T("members.description"),
    icon: "matter-issues",
    order: 31,
    launcher: true,
    wide: true,
    closed: { title: I18n.T("members.title"), icon: "matter-issues" },
    mobile: { title: I18n.T("members.title"), order: 31, kind: "tab", icon: "matter-issues" },
    render(view, props) {
      const extra = `${String(props.width)}:${String(props.active)}:${props.placement}:${String(view.dark)}`;
      return view.Memo("matter-members-panel-view", versionOf(env, extra), () => MembersPanelView(env, view));
    },
    onFocus() {
      void controller.ensureMembersLoaded();
    }
  });
  ctx.AddMenuItem({
    menu: "session.panel",
    id: "open",
    title: I18n.T("tab.title"),
    icon: "matter-issues",
    order: 30,
    keybind: "matter.open",
    run(sessionId) {
      Layout.OpenPanel("issues", sessionId === void 0 ? void 0 : { sessionId });
    }
  });
  ctx.AddMenuItem({
    menu: "session.panel",
    id: "members",
    title: I18n.T("members.title"),
    icon: "matter-issues",
    order: 31,
    run(sessionId) {
      Layout.OpenPanel("members", sessionId === void 0 ? void 0 : { sessionId });
    }
  });
  ctx.AddCommand({
    id: "open",
    title: I18n.T("command.open"),
    description: I18n.T("command.openDescription"),
    group: I18n.T("command.group"),
    keywords: "matter issue issues ticket work item \u5DE5\u5355",
    section: "navigation",
    bind: "mod+alt+i",
    requiresSession: true,
    slash: { name: "matter", arguments: true },
    run(input) {
      const raw = typeof input === "string" ? input.trim() : "";
      const lower = raw.toLowerCase();
      if (lower === "new" || lower === "create") {
        Layout.OpenPanel("issues");
        controller.openCreateIssue();
        return;
      }
      if (lower.startsWith("issue ")) {
        const issueId = raw.slice(6).trim();
        Layout.OpenPanel("issues");
        if (issueId !== "") void controller.openIssue(issueId);
        return;
      }
      Layout.OpenPanel("issues");
    }
  });
  ctx.AddDialog({
    id: "createIssue",
    title: I18n.T("create.title"),
    size: "tall",
    render: (view) => CreateIssueDialog(env, view),
    onDismiss: () => {
      controller.dismissCreateIssue();
      changed.Fire();
    }
  });
  ctx.AddDialog({
    id: "linkDocument",
    title: I18n.T("link.title"),
    size: "normal",
    render: (view) => LinkDocumentDialog(env, view),
    onDismiss: () => {
      controller.dismissLinkDialog();
      changed.Fire();
    }
  });
  ctx.AddDialog({
    id: "closeGate",
    title: I18n.T("closeGate.title"),
    size: "normal",
    render: (view) => CloseGateDialog(env, view),
    onDismiss: () => {
      controller.dismissCloseGate();
      changed.Fire();
    }
  });
  ctx.AddPopover({
    id: "filter",
    title: I18n.T("filter.title"),
    width: 300,
    render: (view) => FilterPopover(env, view)
  });
  ctx.AddPopover({
    id: "display",
    title: I18n.T("display.title"),
    width: 280,
    render: (view) => DisplayPopover(env, view)
  });
  ctx.AddSettingsPage({
    id: "matter",
    title: I18n.T("settings.title"),
    description: I18n.T("settings.description"),
    icon: "matter-settings",
    entries: [
      {
        id: "matter-connection-state",
        title: I18n.T("settings.connectionTitle"),
        description: I18n.T("settings.connectionDescription")
      }
    ],
    render: (view) => MatterSettingsView(env, view)
  });
});
