import { describe, expect, it } from "vitest"
import {
  assertSynchronous,
  StorageError,
  storageErrorOf,
  type MatterTransaction,
  type SearchStore,
} from "../src/index.ts"

const SEARCH: SearchStore = {
  upsert: () => undefined,
  remove: () => undefined,
  search: () => [],
}

/** Minimal port implementation: proves the transaction contract is satisfiable. */
const TRANSACTION: MatterTransaction = {
  sequences: { next: () => 1 },
  agentChannels: { insert: () => undefined, get: () => undefined, list: () => [], listForMember: () => [], setPaused: () => undefined, setPolicy: () => undefined, setArchived: () => undefined },
  channelParticipants: { add: () => undefined, get: () => undefined, list: () => [], remove: () => false, setRole: () => undefined },
  channelMessages: { insert: () => undefined, get: () => undefined, maxSeq: () => 0, list: () => [] },
  channelHandoffs: { insert: () => undefined, replace: () => undefined, get: () => undefined, getByRequestMessage: () => undefined, listByChannel: () => [], listByAssignee: () => [], listByStatus: () => [], listActive: () => [] },
  channelCursors: { get: () => undefined, put: () => undefined },
  channelUsage: { insert: () => undefined, get: () => undefined, listByRoot: () => [], listByChannel: () => [] },
  channelApprovals: { insert: () => undefined, get: () => undefined, getByClientRequest: () => undefined, replace: () => undefined, listByChannel: () => [] },
  channelWebhooks: { insertSubscription: () => undefined, getSubscription: () => undefined, getDispatcherLease: () => undefined, putDispatcherLease: () => undefined, listSubscriptions: () => [], listEnabledSubscriptions: () => [], setSubscriptionCursor: () => undefined, rotateSubscriptionSecret: () => false, setSubscriptionEnabled: () => false, updateSubscriptionHealth: () => false, updateSubscriptionProbe: () => false, listDueProbeSubscriptions: () => [], updateSubscriptionConfig: () => false, removeSubscription: () => false, insertDelivery: () => undefined, getDelivery: () => undefined, listDeliveries: () => [], listDueDeliveries: () => [], updateDelivery: () => undefined, removeDeliveriesForSubscription: () => 0, insertAlert: () => undefined, getAlert: () => undefined, acknowledgeAlert: () => false, listAlerts: () => [], pruneAlerts: () => 0, removeAlertsForSubscription: () => 0 },
  idempotency: { get: () => undefined, put: () => undefined, prune: () => 0 },
  activity: { append: () => ({ seq: 1, entityKind: "issue", entityId: "ISS-1", event: "issue/created", actorId: "owner", at: 0, uid: "u" }), findByUid: () => undefined, list: () => [], listNewest: () => [], latestAt: () => undefined, listWorkspace: () => [] },
  outbox: { append: () => ({ seq: 1, type: "issue/created", entityKind: "issue", entityId: "ISS-1", actorId: "owner", at: 0 }), since: () => [], head: () => 0, minSeq: () => 1, prune: () => 0 },
  search: SEARCH,
  issues: {
    insert: () => undefined,
    get: () => undefined,
    list: () => [],
    update: () => ({ id: "ISS-1", workspaceId: "ws", title: "t", status: "todo", issueType: "task", areas: [], labels: [], sortKey: "a", createdBy: "owner", rev: 2, contentRev: 1, createdAt: 0, updatedAt: 0 }),
    updateContent: () => ({ id: "ISS-1", workspaceId: "ws", title: "t", status: "todo", issueType: "task", areas: [], labels: [], sortKey: "a", createdBy: "owner", rev: 1, contentRev: 2, createdAt: 0, updatedAt: 0 }),
    touch: () => ({ id: "ISS-1", workspaceId: "ws", title: "t", status: "todo", issueType: "task", areas: [], labels: [], sortKey: "a", createdBy: "owner", rev: 3, contentRev: 1, createdAt: 0, updatedAt: 0 }),
    setAssignees: () => undefined,
    assignees: () => [],
    setDeleted: () => undefined,
  },
  issueProperties: {
    list: () => [],
    get: () => undefined,
    findByName: () => undefined,
    insert: () => undefined,
    update: () => false,
    clearValues: () => undefined,
    remove: () => false,
    values: () => ({}),
    setValues: () => undefined,
  },
  labels: { list: () => [], get: () => undefined, insert: () => undefined, updateColor: () => false, archive: () => false },
  links: { add: () => undefined, remove: () => 0, list: () => [], listByDocument: () => [] },
  edges: { list: () => [], listByTarget: () => [], listBySource: () => [], clearSource: () => 0, clearAll: () => 0, insert: () => undefined },
  documents: {
    insert: () => undefined,
    get: () => undefined,
    listByRepo: () => [],
    findByRepoPath: () => undefined,
    list: () => [],
    updateMeta: () => ({ id: "DOC-1", workspaceId: "ws", kind: "doc", source: "matter", path: "/DOC-1", sortKey: "a", title: "t", labels: [], visibility: "inherit", createdBy: "owner", rev: 2, contentRev: 1, createdAt: 0, updatedAt: 0 }),
    updateContent: () => ({ id: "DOC-1", workspaceId: "ws", kind: "doc", source: "matter", path: "/DOC-1", sortKey: "a", title: "t", labels: [], visibility: "inherit", createdBy: "owner", rev: 1, contentRev: 2, createdAt: 0, updatedAt: 0 }),
    softDelete: () => undefined,
    writePaths: () => undefined,
  },
  entityRelations: {
    insert: () => undefined,
    get: () => undefined,
    findLive: () => undefined,
    listForEntity: () => [],
    list: () => [],
    softDelete: () => false,
  },
  projects: {
    insert: () => undefined,
    get: () => undefined,
    list: () => [],
    update: () => ({ id: "PRJ-1", workspaceId: "ws", key: "K", title: "t", status: "planned", labels: [], rev: 2, createdAt: 0, updatedAt: 0 }),
    delete: () => undefined,
  },
  savedViews: {
    insert: () => undefined,
    get: () => undefined,
    list: () => [],
    update: () => ({ id: "SV-1", workspaceId: "ws", scopeKind: "project", scopeId: "PRJ-1", name: "v", config: {}, sortKey: "0000001000", rev: 2, createdBy: "owner", createdAt: 0, updatedAt: 0 }),
    softDelete: () => ({ id: "SV-1", workspaceId: "ws", scopeKind: "project", scopeId: "PRJ-1", name: "v", config: {}, sortKey: "0000001000", rev: 2, createdBy: "owner", createdAt: 0, updatedAt: 0 }),
    reorder: () => undefined,
    deleteForScope: () => undefined,
  },
  projectMembers: {
    list: () => [],
    replace: () => undefined,
  },
  projectMilestones: {
    insert: () => undefined,
    get: () => undefined,
    list: () => [],
    update: () => {
      throw new Error("not implemented")
    },
    updateContent: () => {
      throw new Error("not implemented")
    },
    softDelete: () => {
      throw new Error("not implemented")
    },
    reorder: () => undefined,
  },
  projectUpdates: {
    insert: () => undefined,
    get: () => undefined,
    list: () => [],
    updateHealth: () => {
      throw new Error("not implemented")
    },
    updateContent: () => {
      throw new Error("not implemented")
    },
    softDelete: () => {
      throw new Error("not implemented")
    },
  },
  teams: {
    insert: () => undefined,
    get: () => undefined,
    list: () => [],
    findBySlug: () => undefined,
    update: () => {
      throw new Error("not implemented")
    },
  },
  teamMembers: {
    list: () => [],
    replace: () => undefined,
  },
  users: {
    insert: () => undefined,
    get: () => undefined,
    findByEmail: () => undefined,
    setPasswordHash: () => undefined,
    setStatus: () => undefined,
    count: () => 0,
  },
  workspaces: {
    insertWorkspace: () => undefined,
    getWorkspace: () => undefined,
    findWorkspaceBySlug: () => undefined,
    updateWorkspace: () => undefined,
    upsertMember: () => undefined,
    getMember: () => undefined,
    listMembers: () => [],
    deleteMember: () => false,
    insertInvite: () => undefined,
    findInvite: () => undefined,
    acceptInvite: () => undefined,
    listInvites: () => [],
    deleteInvite: () => false,
  },
  sessions: {
    insertSession: () => undefined,
    findSession: () => undefined,
    revokeSession: () => undefined,
    revokeSessionsForUser: () => 0,
    insertToken: () => undefined,
    findToken: () => undefined,
    revokeToken: () => undefined,
    listTokens: () => [],
    listSessions: () => [],
    revokeTokensForUser: () => 0,
  },
  externalIdentities: {
    upsert: () => undefined,
    get: () => undefined,
    listForMember: () => [],
    findByLogin: () => undefined,
    remove: () => false,
  },
  resourceGrants: {
    grant: () => undefined,
    revoke: () => false,
    has: () => false,
    listForResource: () => [],
  },
  channelWorkers: {
    upsert: () => undefined,
    get: () => undefined,
    list: () => [],
  },
  agentRegistrationCodes: {
    insert: () => undefined,
    findByHash: () => undefined,
    markUsed: () => false,
  },
  sessionLinks: {
    insert: () => false,
    listByIssue: () => [],
    listByHandoff: () => [],
  },
  timeline: {
    insert: () => false,
    list: () => [],
    clearWorkspace: () => 0,
  },
  comments: {
    insert: () => undefined,
    get: () => undefined,
    list: () => [],
    softDelete: () => undefined,
  },
  watches: {
    add: () => undefined,
    remove: () => false,
    listWatchers: () => [],
    listForMember: () => [],
  },
  notifications: {
    insert: () => false,
    list: () => [],
    markRead: () => 0,
    unreadCount: () => 0,
  },
  externalLinks: {
    insert: () => undefined,
    findByEntity: () => undefined,
    findByExternal: () => undefined,
    update: () => { throw new Error("unused") },
    list: () => [],
    listForEntity: () => [],
    deleteForEntity: () => undefined,
  },
}

describe("@matter/storage contracts", () => {
  it("carries a routing code, a readable message, and the original cause", () => {
    const cause = new Error("SQLITE_BUSY")
    const error = new StorageError("storage/conflict", "issue ISS-1 moved to rev 4", { cause })

    expect(error.code).toBe("storage/conflict")
    expect(error.message).toBe("issue ISS-1 moved to rev 4")
    expect(error.cause).toBe(cause)
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe("StorageError")
  })

  it("narrows only storage failures", () => {
    expect(storageErrorOf(new StorageError("storage/closed", "closed"))?.code).toBe("storage/closed")
    expect(storageErrorOf(new Error("other"))).toBeUndefined()
    expect(storageErrorOf({ code: "storage/closed" })).toBeUndefined()
  })

  it("rejects a thenable transaction result so single-connection isolation holds", () => {
    expect(() => assertSynchronous(Promise.resolve(1))).toThrowError(
      expect.objectContaining({ code: "storage/transaction-async" }),
    )
    expect(() => assertSynchronous({ then: () => undefined })).toThrowError(
      expect.objectContaining({ code: "storage/transaction-async" }),
    )
  })

  it("passes synchronous values through unchanged", () => {
    expect(assertSynchronous(7)).toBe(7)
    expect(assertSynchronous("value")).toBe("value")
    expect(assertSynchronous(null)).toBeNull()
    expect(assertSynchronous(undefined)).toBeUndefined()
    expect(assertSynchronous({ rev: 2 })).toEqual({ rev: 2 })
  })

  it("keeps the transaction surface implementable with the repositories P3.1 owns", () => {
    expect(TRANSACTION.sequences.next("issue")).toBe(1)
    expect(TRANSACTION.outbox.head()).toBe(0)
    expect(TRANSACTION.idempotency.get("issue.create", "r1")).toBeUndefined()
    expect(TRANSACTION.activity.list("issue", "ISS-1")).toEqual([])
    expect(TRANSACTION.search.search("架构")).toEqual([])
  })
})
