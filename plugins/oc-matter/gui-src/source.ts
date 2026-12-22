/**
 * Data port for Matter views and its RPC implementation.
 *
 * Pages depend only on {@link MatterSource}; the RPC implementation unwraps
 * the server part's envelopes and turns failures into {@link MatterError}.
 *
 * @module @matter/oc-matter/gui-src/source
 */

import { asMatterError, MatterError } from "./errors"
import type {
  CreateIssueRequest,
  DocumentDto,
  EventPollResult,
  InviteCreatedDto,
  InviteDto,
  IssueDetailDto,
  IssuedTokenDto,
  MemberDto,
  PersonalTokenDto,
  RotatedTokenDto,
  WhoAmIDto,
  IssueDto,
  IssueEditorDto,
  IssueFieldsPatch,
  IssueReferencesDto,
  LinkDocumentRequest,
  ProjectDto,
  SetAssigneesRequest,
  SetStatusRequest,
  SystemStatusDto,
  SystemTestDto,
  UpdateIssueContentRequest,
  UpdateIssueRequest,
  UpdateWorkspaceRequest,
  WorkspaceDto,
} from "./types"

/** Minimal shape of the host `Server` service used by the plugin. */
export interface RpcCaller {
  RpcAsync(
    rpcId: string,
    method: string,
    input?: unknown,
  ): Promise<{ readonly ok: boolean; readonly status: number; readonly json?: unknown; readonly text?: string; readonly error?: string }>
}

/** Data port consumed by the interface. */
export interface MatterSource {
  issuesList(): Promise<readonly IssueDto[]>
  issuesGet(issueId: string): Promise<IssueDetailDto>
  issuesGetForEditor(issueId: string): Promise<IssueEditorDto>
  issuesCreate(request: CreateIssueRequest): Promise<IssueDto>
  issuesUpdate(request: UpdateIssueRequest): Promise<IssueDto>
  issuesUpdateContent(request: UpdateIssueContentRequest): Promise<IssueDto>
  issuesSetAssignees(request: SetAssigneesRequest): Promise<readonly string[]>
  issuesSetStatus(request: SetStatusRequest): Promise<IssueDto>
  issuesLinkDocument(request: LinkDocumentRequest): Promise<void>
  issuesUnlinkDocument(request: LinkDocumentRequest): Promise<boolean>
  issuesTrash(issueId: string): Promise<IssueDto>
  issuesRestore(issueId: string): Promise<IssueDto>
  issueReferences(issueId: string): Promise<IssueReferencesDto>
  projectsList(options?: { readonly includeArchived?: boolean }): Promise<readonly ProjectDto[]>
  documentsList(): Promise<readonly DocumentDto[]>
  whoami?(): Promise<WhoAmIDto>
  workspaceGet?(): Promise<WorkspaceDto>
  workspaceUpdate?(request: UpdateWorkspaceRequest): Promise<WorkspaceDto>
  membersList?(): Promise<readonly MemberDto[]>
  invitesList?(): Promise<readonly InviteDto[]>
  inviteMember?(request: { readonly requestId: string; readonly email: string; readonly role: string }): Promise<InviteCreatedDto>
  revokeInvite?(inviteId: string): Promise<boolean>
  setMemberRole?(request: { readonly userId: string; readonly role: string }): Promise<MemberDto>
  removeMember?(userId: string): Promise<boolean>
  ownTokensList?(): Promise<readonly PersonalTokenDto[]>
  createOwnToken?(request: { readonly requestId: string; readonly name: string; readonly scopes: readonly string[] }): Promise<IssuedTokenDto>
  revokeOwnToken?(tokenId: string): Promise<boolean>
  rotateOwnToken?(request: { readonly requestId: string; readonly tokenId: string; readonly name: string; readonly scopes: readonly string[] }): Promise<RotatedTokenDto>
  eventsPoll(since: number, limit?: number): Promise<EventPollResult>
  systemStatus(): Promise<SystemStatusDto>
  systemTest(): Promise<SystemTestDto>
}

interface Envelope<T> {
  readonly ok: boolean
  readonly value?: T
  readonly error?: { readonly code?: unknown; readonly message?: unknown; readonly details?: unknown }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Extract the handler output from an RPC HTTP reply body. */
export function rpcOutputOf(body: unknown): unknown {
  if (!isRecord(body)) return body
  if (Object.prototype.hasOwnProperty.call(body, "output")) return body["output"]
  const data = body["data"]
  if (isRecord(data) && Object.prototype.hasOwnProperty.call(data, "output")) return data["output"]
  return body
}

function isEnvelope(value: unknown): value is Envelope<unknown> {
  return isRecord(value) && typeof value["ok"] === "boolean"
}

/** Raised when the RPC call itself failed before the Matter envelope exists. */
function rpcFailure(status: number, errorText: string | undefined, body: unknown): MatterError {
  const detail = errorText ?? (isRecord(body) && typeof body["error"] === "string" ? body["error"] : undefined)
  if (status === 401 || status === 403) {
    return new MatterError("matter/unauthorized", detail ?? "OpenCode RPC was not authorized")
  }
  if (status === 0) return new MatterError("matter/rpc-unavailable", detail ?? "OpenCode server is not reachable")
  if (status === 404) return new MatterError("matter/rpc-unavailable", detail ?? "Matter plugin RPC is not available")
  if (status === 400) return new MatterError("matter/invalid-request", detail ?? "Invalid Matter RPC request")
  return new MatterError("matter/rpc-unavailable", detail ?? `Matter RPC failed (HTTP ${String(status)})`)
}

/** Matter source backed by the plugin server part over host RPC. */
export class RpcMatterSource implements MatterSource {
  constructor(private readonly server: RpcCaller) {}

  private async call<T>(rpcId: string, method: string, input: Record<string, unknown>): Promise<T> {
    let response: Awaited<ReturnType<RpcCaller["RpcAsync"]>>
    try {
      response = await this.server.RpcAsync(rpcId, method, input)
    } catch (error) {
      throw new MatterError("matter/rpc-unavailable", error instanceof Error ? error.message : String(error))
    }
    const output = rpcOutputOf(response.json)
    if (!response.ok) throw rpcFailure(response.status, response.error, response.json)
    if (isEnvelope(output)) {
      if (output.ok === true) return output.value as T
      const error = isRecord(output.error) ? output.error : {}
      throw new MatterError(
        typeof error["code"] === "string" ? error["code"] : "matter/unknown",
        typeof error["message"] === "string" ? error["message"] : "Matter request failed",
        error["details"],
      )
    }
    // Some host RPC failures arrive as a successful HTTP reply carrying why.
    if (isRecord(output)) {
      const failure = output["error"]
      if (isRecord(failure)) {
        const type = typeof failure["type"] === "string" ? failure["type"] : "matter/rpc-unavailable"
        const message = typeof failure["message"] === "string" ? failure["message"] : "Matter RPC failed"
        throw new MatterError(type, message)
      }
    }
    throw new MatterError("matter/invalid-response", "Matter RPC returned no envelope")
  }

  async issuesList(): Promise<readonly IssueDto[]> {
    return this.call("matterIssues", "list", {})
  }

  async issuesGet(issueId: string): Promise<IssueDetailDto> {
    return this.call("matterIssues", "get", { issueId })
  }

  async issuesGetForEditor(issueId: string): Promise<IssueEditorDto> {
    return this.call("matterIssues", "getForEditor", { issueId })
  }

  async issuesCreate(request: CreateIssueRequest): Promise<IssueDto> {
    return this.call("matterIssues", "create", { request })
  }

  async issuesUpdate(request: UpdateIssueRequest): Promise<IssueDto> {
    return this.call("matterIssues", "update", { request })
  }

  async issuesUpdateContent(request: UpdateIssueContentRequest): Promise<IssueDto> {
    return this.call("matterIssues", "updateContent", { request })
  }

  async issuesSetAssignees(request: SetAssigneesRequest): Promise<readonly string[]> {
    return this.call("matterIssues", "setAssignees", { request })
  }

  async issuesSetStatus(request: SetStatusRequest): Promise<IssueDto> {
    return this.call("matterIssues", "setStatus", { request })
  }

  async issuesLinkDocument(request: LinkDocumentRequest): Promise<void> {
    await this.call("matterIssues", "linkDocument", { request })
  }

  async issuesUnlinkDocument(request: LinkDocumentRequest): Promise<boolean> {
    return this.call("matterIssues", "unlinkDocument", { request })
  }

  async issuesTrash(issueId: string): Promise<IssueDto> {
    return this.call("matterIssues", "trash", { issueId })
  }

  async issuesRestore(issueId: string): Promise<IssueDto> {
    return this.call("matterIssues", "restore", { issueId })
  }

  async issueReferences(issueId: string): Promise<IssueReferencesDto> {
    return this.call("matterReferences", "issueReferences", { issueId })
  }

  async projectsList(options?: { readonly includeArchived?: boolean }): Promise<readonly ProjectDto[]> {
    const input: Record<string, unknown> = {}
    if (options !== undefined) input["options"] = options
    return this.call("matterProjects", "list", input)
  }

  async documentsList(): Promise<readonly DocumentDto[]> {
    return this.call("matterDocuments", "list", {})
  }

  async whoami(): Promise<WhoAmIDto> {
    return this.call("matterIdentity", "whoami", {})
  }

  async workspaceGet(): Promise<WorkspaceDto> {
    return this.call("matterIdentity", "getWorkspace", {})
  }

  async workspaceUpdate(request: UpdateWorkspaceRequest): Promise<WorkspaceDto> {
    return this.call("matterIdentity", "updateWorkspace", { request })
  }

  async membersList(): Promise<readonly MemberDto[]> {
    return this.call("matterIdentity", "listMembers", {})
  }

  async invitesList(): Promise<readonly InviteDto[]> {
    return this.call("matterIdentity", "listInvites", {})
  }

  async inviteMember(request: { readonly requestId: string; readonly email: string; readonly role: string }): Promise<InviteCreatedDto> {
    return this.call("matterIdentity", "inviteMember", { request })
  }

  async revokeInvite(inviteId: string): Promise<boolean> {
    return this.call("matterIdentity", "revokeInvite", { inviteId })
  }

  async setMemberRole(request: { readonly userId: string; readonly role: string }): Promise<MemberDto> {
    return this.call("matterIdentity", "setMemberRole", { request })
  }

  async removeMember(userId: string): Promise<boolean> {
    return this.call("matterIdentity", "removeMember", { userId })
  }

  async ownTokensList(): Promise<readonly PersonalTokenDto[]> {
    return this.call("matterIdentity", "listOwnTokens", {})
  }

  async createOwnToken(request: { readonly requestId: string; readonly name: string; readonly scopes: readonly string[] }): Promise<IssuedTokenDto> {
    return this.call("matterIdentity", "createOwnToken", { request })
  }

  async revokeOwnToken(tokenId: string): Promise<boolean> {
    return this.call("matterIdentity", "revokeOwnToken", { tokenId })
  }

  async rotateOwnToken(request: { readonly requestId: string; readonly tokenId: string; readonly name: string; readonly scopes: readonly string[] }): Promise<RotatedTokenDto> {
    return this.call("matterIdentity", "rotateOwnToken", { request })
  }

  async eventsPoll(since: number, limit?: number): Promise<EventPollResult> {
    const input: Record<string, unknown> = { since }
    if (limit !== undefined) input["limit"] = limit
    return this.call("matterEvents", "poll", input)
  }

  async systemStatus(): Promise<SystemStatusDto> {
    return this.call("matterSystem", "status", {})
  }

  async systemTest(): Promise<SystemTestDto> {
    return this.call("matterSystem", "test", {})
  }
}

/** Adapter helper used by callers that have a source promise. */
export async function resolveSource(source: MatterSource | Promise<MatterSource>): Promise<MatterSource> {
  try {
    return await source
  } catch (error) {
    throw asMatterError(error)
  }
}

/** Build a source around the host Server service. */
export function createRpcSource(server: RpcCaller): MatterSource {
  return new RpcMatterSource(server)
}

export type { IssueFieldsPatch }
