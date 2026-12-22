/**
 * Portable RPC contracts exposed by the Matter server part.
 *
 * RPC ids and method keys mirror the standalone Matter namespaces and their
 * endpoints. Every method returns the service's own envelope
 * (`{ ok: true, value }` / `{ ok: false, error }`), so business failures keep
 * their stable codes without relying on the host RPC error wrapper.
 *
 * @module @matter/oc-matter/rpc
 */

import { Rpc } from "@opencode/plugin/rpc"

type JsonSchemaObject = Record<string, unknown>

const outputSchema = { type: "object", properties: {}, additionalProperties: true } as const

/** Build one object input schema. */
function schema(properties: JsonSchemaObject, required: readonly string[]): JsonSchemaObject {
  return {
    type: "object",
    properties,
    required: [...required],
    additionalProperties: false,
  }
}

/** Build one RPC method definition with an object envelope output. */
function method(properties: JsonSchemaObject, required: readonly string[] = Object.keys(properties)): unknown {
  return {
    input: schema(properties, required),
    output: outputSchema,
  }
}

const string = { type: "string" } as const
const number = { type: "number" } as const
const object = { type: "object" } as const

const noArgs = () => method({}, [])

const idArgs = (name: string) => method({ [name]: string })

const requestArgs = () => method({ request: object })

/** Contract for `matterIssues/*`. */
export const matterIssues = Rpc.define({
  id: "matterIssues",
  methods: {
    list: noArgs() as never,
    get: idArgs("issueId") as never,
    getForEditor: idArgs("issueId") as never,
    create: requestArgs() as never,
    update: requestArgs() as never,
    updateContent: requestArgs() as never,
    setAssignees: requestArgs() as never,
    setStatus: requestArgs() as never,
    linkDocument: requestArgs() as never,
    unlinkDocument: requestArgs() as never,
    trash: idArgs("issueId") as never,
    restore: idArgs("issueId") as never,
  },
  events: {},
})

/** Contract for `matterProjects/*`. */
export const matterProjects = Rpc.define({
  id: "matterProjects",
  methods: {
    list: method({ options: object }, []) as never,
    get: idArgs("projectId") as never,
    create: requestArgs() as never,
    update: requestArgs() as never,
    setMembers: requestArgs() as never,
    archive: requestArgs() as never,
    unarchive: requestArgs() as never,
    listMilestones: idArgs("projectId") as never,
    getMilestoneForEditor: idArgs("milestoneId") as never,
    createMilestone: requestArgs() as never,
    updateMilestone: requestArgs() as never,
    updateMilestoneContent: requestArgs() as never,
    deleteMilestone: requestArgs() as never,
    reorderMilestones: requestArgs() as never,
    listUpdates: idArgs("projectId") as never,
    getUpdateForEditor: idArgs("updateId") as never,
    createUpdate: requestArgs() as never,
    updateUpdate: requestArgs() as never,
    deleteUpdate: requestArgs() as never,
  },
  events: {},
})

/** Contract for `matterDocuments/*`. */
export const matterDocuments = Rpc.define({
  id: "matterDocuments",
  methods: {
    tree: noArgs() as never,
    list: noArgs() as never,
    get: idArgs("documentId") as never,
    getForEditor: idArgs("documentId") as never,
    create: requestArgs() as never,
    update: requestArgs() as never,
    updateContent: requestArgs() as never,
    move: requestArgs() as never,
    rebuildMd: idArgs("documentId") as never,
    delete: requestArgs() as never,
  },
  events: {},
})

/** Contract for `matterReferences/*`. */
export const matterReferences = Rpc.define({
  id: "matterReferences",
  methods: {
    documentReferences: idArgs("documentId") as never,
    issueReferences: idArgs("issueId") as never,
  },
  events: {},
})

/** Contract for `matterIdentity/*`. */
export const matterIdentity = Rpc.define({
  id: "matterIdentity",
  methods: {
    whoami: noArgs() as never,
    getWorkspace: noArgs() as never,
    updateWorkspace: requestArgs() as never,
    listMembers: noArgs() as never,
    inviteMember: requestArgs() as never,
    listInvites: noArgs() as never,
    revokeInvite: idArgs("inviteId") as never,
    setMemberRole: requestArgs() as never,
    removeMember: idArgs("userId") as never,
    listOwnTokens: noArgs() as never,
    createOwnToken: requestArgs() as never,
    revokeOwnToken: idArgs("tokenId") as never,
    rotateOwnToken: requestArgs() as never,
  },
  events: {},
})

/** Contract for the server part's event cursor. */
export const matterEvents = Rpc.define({
  id: "matterEvents",
  methods: {
    poll: method({ since: number, limit: number }, ["since"]) as never,
  },
  events: {},
})

/** Contract for connection diagnostics. */
export const matterSystem = Rpc.define({
  id: "matterSystem",
  methods: {
    status: noArgs() as never,
    test: noArgs() as never,
  },
  events: {},
})

/** All RPC contracts the server part registers. */
export const RPC_DEFINITIONS = {
  matterIssues,
  matterProjects,
  matterDocuments,
  matterReferences,
  matterIdentity,
  matterEvents,
  matterSystem,
} as const
