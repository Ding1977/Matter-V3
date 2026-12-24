/**
 * Identity administration orchestration used by the Remote surface.
 *
 * The service owns authorization for self-versus-any operations that share one
 * endpoint action, enforces member governance (last owner, self changes, owner
 * protection), records every mutation in `activity`, and delegates storage
 * changes to `@matter/identity`. Caller identity always comes from the
 * transport principal, never from request fields.
 *
 * @module @matter/identity-controller/service
 */

import { randomBytes, randomUUID } from "node:crypto"
import { decideRequest } from "@matter/authorize"
import { CHANNEL_WORKER_ONLINE_TTL_MS, ChannelError, createAgentChannelService, type AgentChannelService, type ChannelMember } from "@matter/agent-channel"
import { createIdentityService, hashToken, type IdentityService } from "@matter/identity"
import type { AsyncBackend } from "@matter/matter-http-client"
import type { ActorContext, MatterDb } from "@matter/storage"
import { isTokenScope, MEMBER_ROLES, type AuthorizationAction, type MemberRole } from "@matter/vocab"
import type {
  AgentChannelOptionDto,
  AgentRegistrationCodeDto,
  CreateAgentRegistrationCodeRequest,
  ChangeOwnPasswordRequest,
  CreateOwnTokenRequest,
  CreateUserTokenRequest,
  ExternalIdentityDto,
  InviteCreatedDto,
  InviteDto,
  InviteMemberRequest,
  IssuedTokenDto,
  LinkOwnExternalIdentityRequest,
  ListResourceGrantsRequest,
  MemberActivityItemDto,
  MemberDirectoryDto,
  MemberDirectoryEntryDto,
  MemberDto,
  MemberProfileDto,
  MemberWorkerDto,
  PasswordChangeDto,
  MemberChannelDto,
  PersonalTokenDto,
  RedeemAgentRegistrationRequest,
  RegisterAgentRequest,
  RegisteredAgentDto,
  ResetUserPasswordRequest,
  ResourceGrantDto,
  RevokeResourceRequest,
  GrantResourceRequest,
  RevokeUserSessionRequest,
  RevokeUserTokenRequest,
  RotatedTokenDto,
  RotateOwnTokenRequest,
  RotateUserTokenRequest,
  SessionDto,
  SetAccountStatusRequest,
  SetMemberRoleRequest,
  UnlinkOwnExternalIdentityRequest,
  UnlinkUserExternalIdentityRequest,
  UpdateWorkspaceRequest,
  WhoAmIDto,
  WorkspaceDto,
} from "./dto.ts"
import { IdentityError } from "./errors.ts"

/** Grantable authorization actions on resource instances. */
const GRANTABLE_ACTIONS = ["document.viewPrivate", "channel.read", "channel.post", "channel.manage"] as const

/** Resource kinds the grant table knows about. */
const GRANTABLE_RESOURCE_KINDS = ["document", "project", "issue", "team", "channel"] as const

function assertGrantTarget(caller: IdentityCaller, resourceKind: string, resourceId: string, action: string): void {
  if (!(GRANTABLE_RESOURCE_KINDS as readonly string[]).includes(resourceKind)) {
    throw new IdentityError("identity/invalid-request", `unknown grant resource kind: ${resourceKind}`)
  }
  if (resourceId.trim() === "") throw new IdentityError("identity/invalid-request", "resourceId is required")
  if (!(GRANTABLE_ACTIONS as readonly string[]).includes(action)) {
    throw new IdentityError("identity/invalid-request", `action is not grantable: ${action}`)
  }
  if (caller.actor.workspaceId === "") throw new IdentityError("identity/invalid-request", "workspace is required")
}

/**
 * Mask an email address for callers without permission to see the full value.
 * Keeps the first character of a multi-character local part; single-character
 * local parts and strings without a domain degrade to `***`.
 * @param email - raw email address.
 * @returns masked address.
 */
function maskEmail(email: string): string {
  const at = email.indexOf("@")
  if (at <= 0 || at !== email.lastIndexOf("@")) return "***"
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  if (local.length <= 1 || domain === "") return "***"
  return `${local.slice(0, 1)}***@${domain}`
}

function channelErrorToIdentity(error: ChannelError): IdentityError {
  const code = error.code === "channel/forbidden" ? "identity/forbidden"
    : error.code === "channel/not-found" || error.code === "handoff/not-found" ? "identity/not-found"
      : error.code === "channel/conflict" ? "identity/conflict" : "identity/invalid-request"
  return new IdentityError(code, error.message)
}

function workspaceProfile(workspace: {
  readonly workspaceId: string
  readonly name: string
  readonly slug: string
  readonly settings?: Readonly<Record<string, unknown>>
  readonly createdAt: number
  readonly updatedAt: number
}): WorkspaceDto {
  const description = workspace.settings?.["description"]
  return {
    workspaceId: workspace.workspaceId,
    name: workspace.name,
    slug: workspace.slug,
    ...(typeof description === "string" ? { description } : {}),
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
  }
}

/** Acting principal for one identity call. */
export interface IdentityCaller {
  readonly actor: ActorContext
  /** Workspace role resolved by the transport, the upper authorization bound. */
  readonly role: MemberRole
  /** Non-empty personal token scopes; absent means the full role. */
  readonly scopes?: readonly string[]
}

/** Identity orchestration over one database handle. */
export class IdentityControllerService {
  private readonly identity: IdentityService

  /**
   * @param db - database handle.
   * @param now - clock override.
   */
  constructor(
    private readonly db: MatterDb,
    private readonly now?: () => number,
  ) {
    this.identity = createIdentityService(db, now === undefined ? {} : { now })
  }

  private clock(): number {
    return this.now?.() ?? Date.now()
  }

  private assertAction(caller: IdentityCaller, action: AuthorizationAction): void {
    const decision = decideRequest({
      role: caller.role,
      ...(caller.scopes === undefined ? {} : { scopes: caller.scopes }),
      action,
    })
    if (!decision.allowed) {
      if (decision.reason === "scope") {
        throw new IdentityError("identity/forbidden", `action ${action} is outside token scopes`)
      }
      throw new IdentityError("identity/forbidden", `role ${caller.role} may not ${action}`)
    }
  }

  /** Non-throwing companion to {@link assertAction} for field-level visibility. */
  private canDo(caller: IdentityCaller, action: AuthorizationAction): boolean {
    return decideRequest({
      role: caller.role,
      ...(caller.scopes === undefined ? {} : { scopes: caller.scopes }),
      action,
    }).allowed
  }

  /** Caller's member id with the same resolution as whoami, without throwing. */
  private resolvedSelfId(caller: IdentityCaller, members: readonly MemberDto[]): string | undefined {
    if (caller.actor.kind === "member") {
      return members.some(row => row.userId === caller.actor.actorId) ? caller.actor.actorId : undefined
    }
    if (caller.actor.kind === "owner") {
      return members.find(row => row.role === "owner")?.userId
    }
    return undefined
  }

  private members(caller: IdentityCaller): readonly MemberDto[] {
    return this.identity.listMembers(caller.actor.workspaceId)
  }

  private memberOf(caller: IdentityCaller, userId: string): MemberDto {
    const member = this.members(caller).find(row => row.userId === userId)
    if (member === undefined) throw new IdentityError("identity/not-found", `no member ${userId} in ${caller.actor.workspaceId}`)
    return member
  }

  private selfId(caller: IdentityCaller): string {
    if (caller.actor.kind === "member") {
      const member = this.members(caller).find(row => row.userId === caller.actor.actorId)
      if (member === undefined) throw new IdentityError("identity/forbidden", `actor ${caller.actor.actorId} is not a member`)
      return member.userId
    }
    if (caller.actor.kind === "owner") {
      const owner = this.members(caller).find(row => row.role === "owner")
      if (owner !== undefined) return owner.userId
    }
    throw new IdentityError("identity/forbidden", `actor ${caller.actor.actorId} has no member account in ${caller.actor.workspaceId}`)
  }

  private selfMember(caller: IdentityCaller): MemberDto {
    return this.memberOf(caller, this.selfId(caller))
  }

  private record(caller: IdentityCaller, entityId: string, event: string, payload: Record<string, unknown>, entityKind = "member"): void {
    const at = this.clock()
    this.db.transaction((tx) => {
      tx.activity.append({
        entityKind,
        entityId,
        event,
        actorId: caller.actor.actorId,
        at,
        payload,
        uid: `${event}:${entityId}:${String(at)}:${randomUUID()}`,
      })
    })
  }

  private audit(caller: IdentityCaller, userId: string, event: string, payload: Record<string, unknown> = {}): void {
    this.record(caller, userId, event, payload)
  }

  /** Current member identity and narrowing scopes. */
  whoami(caller: IdentityCaller): WhoAmIDto {
    this.assertAction(caller, "resource.view")
    const self = caller.actor.kind === "owner"
      ? this.members(caller).find(row => row.role === "owner")
      : this.members(caller).find(row => row.userId === caller.actor.actorId)
    if (self === undefined && caller.actor.kind === "member") {
      throw new IdentityError("identity/forbidden", `actor ${caller.actor.actorId} is not a member`)
    }
    const base: MemberDto = self ?? {
      workspaceId: caller.actor.workspaceId,
      userId: caller.actor.actorId,
      email: "owner@localhost",
      name: "Owner",
      role: caller.role,
      kind: "human",
      status: "active",
    }
    return caller.scopes === undefined || caller.scopes.length === 0
      ? base
      : { ...base, scopes: caller.scopes }
  }

  private channelsFor(workspaceId: string): AgentChannelService {
    return createAgentChannelService(this.db, {
      workspaceId,
      ...(this.now === undefined ? {} : { now: this.now }),
    })
  }

  private channelActor(caller: IdentityCaller): ChannelMember {
    return { memberId: this.selfId(caller), role: caller.role }
  }

  private assertChannelScope(caller: IdentityCaller, action: AuthorizationAction): void {
    const decision = decideRequest({
      role: caller.role,
      ...(caller.scopes === undefined ? {} : { scopes: caller.scopes }),
      action: "channel.manage",
    })
    if (!decision.allowed) {
      throw new IdentityError("identity/forbidden", decision.reason === "scope"
        ? `action ${action} is outside token scopes`
        : `role ${caller.role} may not ${action}`)
    }
  }

  /** Register one Agent member: identity, minimal personal token and channel participant atomically. */
  registerAgent(caller: IdentityCaller, request: RegisterAgentRequest): RegisteredAgentDto {
    this.assertAction(caller, "member.invite")
    this.assertChannelScope(caller, "channel.manage")
    const name = request.name.trim()
    if (name === "" || name.length > 120) throw new IdentityError("identity/invalid-request", "name must be 1..120 characters")
    const role = request.role ?? "member"
    if (!(MEMBER_ROLES as readonly string[]).includes(role)) {
      throw new IdentityError("identity/invalid-request", `unknown member role: ${role}`)
    }
    if (role === "owner" && caller.role !== "owner") {
      throw new IdentityError("identity/forbidden", "only an owner may register another owner")
    }
    const channelId = request.channelId.trim()
    if (channelId === "") throw new IdentityError("identity/invalid-request", "channelId is required")
    const channelRole = request.channelRole ?? "worker"
    if (channelRole !== "worker" && channelRole !== "observer") {
      throw new IdentityError("identity/invalid-request", "channelRole must be worker or observer")
    }
    if (request.requestId.trim() === "") throw new IdentityError("identity/invalid-request", "requestId is required")
    if (request.ttlMs !== undefined && (!Number.isInteger(request.ttlMs) || request.ttlMs <= 0)) {
      throw new IdentityError("identity/invalid-request", "ttlMs must be a positive integer")
    }
    const scopes = request.scopes === undefined
      ? (channelRole === "observer" ? ["channel.read"] : ["channel.work"])
      : [...new Set(request.scopes.map(scope => scope.trim()).filter(scope => scope !== ""))]
    if (scopes.length === 0) throw new IdentityError("identity/invalid-request", "scopes must not be empty")
    for (const scope of scopes) {
      if (!isTokenScope(scope)) throw new IdentityError("identity/invalid-request", `unknown token scope: ${scope}`)
    }
    const email = request.email?.trim() || `agent-${randomUUID().slice(0, 8)}@agents.matter.local`
    if (!email.includes("@")) throw new IdentityError("identity/invalid-request", "email is invalid")
    const workspaceId = caller.actor.workspaceId
    const actor = this.channelActor(caller)
    const channels = this.channelsFor(workspaceId)
    let result: { readonly created: MemberDto; readonly issued: { readonly tokenId: string; readonly token: string; readonly expiresAt?: number } }
    try {
      result = this.db.transaction((tx) => {
        if (tx.users.findByEmail(email) !== undefined) {
          throw new IdentityError("identity/conflict", `an account with email ${email} already exists`)
        }
        const created = this.identity.addMember({
          requestId: `${request.requestId}:member`,
          workspaceId,
          email,
          name,
          role: role as MemberRole,
          kind: "agent",
        })
        const issued = this.identity.createPersonalToken({
          requestId: `${request.requestId}:token`,
          userId: created.userId,
          name: request.tokenName?.trim() || `${name} worker`,
          scopes,
          ...(request.ttlMs === undefined ? {} : { ttlMs: request.ttlMs }),
        })
        channels.addParticipant(actor, channelId, created.userId, channelRole)
        return { created, issued }
      })
    } catch (error) {
      if (error instanceof ChannelError) throw channelErrorToIdentity(error)
      throw error
    }
    this.audit(caller, result.created.userId, "agent/registered", {
      channelId, role, channelRole, scopes, tokenId: result.issued.tokenId, kind: "agent",
    })
    return {
      member: {
        workspaceId: result.created.workspaceId,
        userId: result.created.userId,
        email: result.created.email,
        name: result.created.name,
        role: result.created.role,
        kind: result.created.kind,
        status: result.created.status,
      },
      token: {
        tokenId: result.issued.tokenId,
        token: result.issued.token,
        ...(result.issued.expiresAt === undefined ? {} : { expiresAt: result.issued.expiresAt }),
      },
      channelId,
      channelRole,
    }
  }

  /** Issue a one-time Agent registration code bound to a channel the caller owns. */
  createAgentRegistrationCode(caller: IdentityCaller, request: CreateAgentRegistrationCodeRequest): AgentRegistrationCodeDto {
    this.assertAction(caller, "member.invite")
    this.assertChannelScope(caller, "channel.manage")
    if (request.requestId.trim() === "") throw new IdentityError("identity/invalid-request", "requestId is required")
    const channelId = request.channelId.trim()
    if (channelId === "") throw new IdentityError("identity/invalid-request", "channelId is required")
    const role = request.role ?? "member"
    if (!(MEMBER_ROLES as readonly string[]).includes(role)) throw new IdentityError("identity/invalid-request", `unknown member role: ${role}`)
    if (role === "owner" && caller.role !== "owner") throw new IdentityError("identity/forbidden", "only an owner may register another owner")
    const channelRole = request.channelRole ?? "worker"
    if (channelRole !== "worker" && channelRole !== "observer") throw new IdentityError("identity/invalid-request", "channelRole must be worker or observer")
    const ttlMs = request.ttlMs ?? 10 * 60_000
    if (!Number.isInteger(ttlMs) || ttlMs <= 0 || ttlMs > 24 * 60 * 60_000) {
      throw new IdentityError("identity/invalid-request", "ttlMs must be a positive integer within 24 hours")
    }
    const scopes = request.scopes === undefined
      ? (channelRole === "observer" ? ["channel.read"] : ["channel.work"])
      : [...new Set(request.scopes.map(scope => scope.trim()).filter(scope => scope !== ""))]
    if (scopes.length === 0) throw new IdentityError("identity/invalid-request", "scopes must not be empty")
    for (const scope of scopes) {
      if (!isTokenScope(scope)) throw new IdentityError("identity/invalid-request", `unknown token scope: ${scope}`)
    }
    const workspaceId = caller.actor.workspaceId
    const actor = this.channelActor(caller)
    const channels = this.channelsFor(workspaceId)
    try {
      const detail = channels.getChannel(actor, channelId)
      const self = detail.participants.find(participant => participant.memberId === actor.memberId)
      if (self?.role !== "owner") throw new IdentityError("identity/forbidden", "only a channel owner may issue registration codes")
    } catch (error) {
      if (error instanceof ChannelError) throw channelErrorToIdentity(error)
      throw error
    }
    const code = randomBytes(32).toString("base64url")
    const at = this.clock()
    const expiresAt = at + ttlMs
    const tokenName = request.tokenName?.trim() || `${role}-agent`
    let codeId = ""
    this.db.transaction((tx) => {
      if (tx.idempotency.get("agent-registration-code", request.requestId) !== undefined) {
        throw new IdentityError("identity/conflict", `registration code request ${request.requestId} was already issued`)
      }
      codeId = `ARC-${String(tx.sequences.next("agent_registration_code"))}`
      tx.agentRegistrationCodes.insert({
        id: codeId,
        workspaceId,
        channelId,
        channelRole,
        role,
        scopes,
        tokenName,
        tokenHash: hashToken(code),
        createdBy: actor.memberId,
        expiresAt,
        createdAt: at,
      })
      tx.idempotency.put("agent-registration-code", request.requestId, JSON.stringify(codeId), at)
    })
    this.record(caller, codeId, "agent/registration-code-issued", {
      channelId, role, channelRole, scopes, expiresAt,
    }, "agent_registration_code")
    return { codeId, code, workspaceId, channelId, channelRole, role, scopes, expiresAt, createdAt: at }
  }

  /** Channels the caller participates in, with whether the caller can manage participants. */
  listAgentChannels(caller: IdentityCaller): readonly AgentChannelOptionDto[] {
    this.assertAction(caller, "channel.read")
    const actor = this.channelActor(caller)
    const channels = this.channelsFor(caller.actor.workspaceId)
    return channels.listChannels(actor).map((channel) => {
      const detail = channels.getChannel(actor, channel.id)
      const self = detail.participants.find(participant => participant.memberId === actor.memberId)
      return {
        channelId: channel.id,
        name: channel.name,
        role: self?.role ?? "observer",
        canManage: self?.role === "owner",
      }
    })
  }

  /** Member-to-channel participation rows across channels visible to the caller. */
  listMemberChannels(caller: IdentityCaller): readonly MemberChannelDto[] {
    this.assertAction(caller, "channel.read")
    const actor = this.channelActor(caller)
    const channels = this.channelsFor(caller.actor.workspaceId)
    const rows: MemberChannelDto[] = []
    const at = this.clock()
    for (const channel of channels.listChannels(actor)) {
      const detail = channels.getChannel(actor, channel.id)
      for (const participant of detail.participants) {
        const worker = this.db.read(tx => tx.channelWorkers.get(caller.actor.workspaceId, participant.memberId))
        rows.push({
          memberId: participant.memberId,
          channelId: channel.id,
          channelName: channel.name,
          role: participant.role,
          ...(worker === undefined ? {} : {
            workerRegistered: true,
            workerOnline: at - worker.lastHeartbeatAt <= CHANNEL_WORKER_ONLINE_TTL_MS,
            workerRuntime: worker.runtime,
            workerLastHeartbeatAt: worker.lastHeartbeatAt,
          }),
        })
      }
    }
    return rows
  }

  /** Read the workspace (organization) profile. */
  getWorkspace(caller: IdentityCaller): WorkspaceDto {
    this.assertAction(caller, "resource.view")
    const workspace = this.identity.getWorkspace(caller.actor.workspaceId)
    if (workspace === undefined) {
      throw new IdentityError("identity/not-found", `no workspace ${caller.actor.workspaceId}`)
    }
    return workspaceProfile(workspace)
  }

  /** Update the workspace (organization) display name and/or description. */
  updateWorkspace(caller: IdentityCaller, request: UpdateWorkspaceRequest): WorkspaceDto {
    this.assertAction(caller, "workspace.settings")
    if (request.name === undefined && request.description === undefined) {
      throw new IdentityError("identity/invalid-request", "nothing to update")
    }
    if (request.description !== undefined && request.description.length > 2000) {
      throw new IdentityError("identity/invalid-request", "description must be at most 2000 characters")
    }
    const current = this.identity.getWorkspace(caller.actor.workspaceId)
    const settings = request.description === undefined
      ? undefined
      : { ...(current?.settings ?? {}), description: request.description }
    const updated = this.identity.updateWorkspace({
      workspaceId: caller.actor.workspaceId,
      ...(request.name === undefined ? {} : { name: request.name }),
      ...(settings === undefined ? {} : { settings }),
    })
    const changed = [
      ...(request.name === undefined ? [] : ["name"]),
      ...(request.description === undefined ? [] : ["description"]),
    ]
    this.record(caller, caller.actor.workspaceId, "workspace/updated", { changed }, "workspace")
    return workspaceProfile(updated)
  }

  /** Change the caller's password after verifying the current one. */
  changeOwnPassword(caller: IdentityCaller, request: ChangeOwnPasswordRequest): PasswordChangeDto {
    this.assertAction(caller, "identity.manageOwn")
    const self = this.selfMember(caller)
    const verified = this.identity.authenticate({ email: self.email, password: request.currentPassword })
    if (verified === undefined || verified.id !== self.userId) {
      throw new IdentityError("identity/forbidden", "current password is incorrect")
    }
    const result = this.identity.setPassword({ userId: self.userId, password: request.password })
    this.audit(caller, self.userId, "password/changed")
    return result
  }

  /** Reset another account's password as an administrator; revokes its sessions and tokens. */
  resetUserPassword(caller: IdentityCaller, request: ResetUserPasswordRequest): PasswordChangeDto {
    this.assertAction(caller, "identity.manageAny")
    const target = this.memberOf(caller, request.userId)
    if (target.userId === this.selfId(caller)) {
      throw new IdentityError("identity/forbidden", "use changeOwnPassword for your own account")
    }
    if (target.role === "owner" && caller.role !== "owner") {
      throw new IdentityError("identity/forbidden", "only an owner may reset another owner's password")
    }
    const result = this.identity.setPassword({ userId: target.userId, password: request.password })
    this.audit(caller, target.userId, "password/reset")
    return result
  }

  /** List explicit grants on one resource. */
  listResourceGrants(caller: IdentityCaller, request: ListResourceGrantsRequest): readonly ResourceGrantDto[] {
    this.assertAction(caller, "workspace.settings")
    const kind = request.resourceKind
    if (kind.trim() === "" || request.resourceId.trim() === "") {
      throw new IdentityError("identity/invalid-request", "resourceKind and resourceId are required")
    }
    return this.db.read(tx => tx.resourceGrants.listForResource(caller.actor.workspaceId, kind, request.resourceId))
  }

  /** Grant one action on one resource to one member. */
  grantResource(caller: IdentityCaller, request: GrantResourceRequest): ResourceGrantDto {
    this.assertAction(caller, "workspace.settings")
    const action = request.action ?? "document.viewPrivate"
    assertGrantTarget(caller, request.resourceKind, request.resourceId, action)
    const target = this.memberOf(caller, request.userId)
    const at = this.clock()
    const record = {
      workspaceId: caller.actor.workspaceId,
      resourceKind: request.resourceKind,
      resourceId: request.resourceId,
      memberId: target.userId,
      action,
      grantedBy: this.selfId(caller),
      createdAt: at,
    }
    this.db.transaction((tx) => {
      tx.resourceGrants.grant(record)
      if (request.resourceKind === "document") {
        const payload = { memberId: target.userId, action }
        tx.activity.append({
          entityKind: "document",
          entityId: request.resourceId,
          event: "document/permission-granted",
          actorId: caller.actor.actorId,
          at,
          uid: `${request.resourceId}:permission-granted:${target.userId}:${action}:${String(at)}`,
          payload,
        })
        tx.outbox.append({
          type: "document/permission-granted",
          entityKind: "document",
          entityId: request.resourceId,
          rev: 0,
          actorId: caller.actor.actorId,
          at,
          payload,
        })
      }
    })
    this.record(caller, request.resourceId, "resource/granted", {
      resourceKind: request.resourceKind, userId: target.userId, action,
    }, request.resourceKind)
    return record
  }

  /** Revoke one explicit grant from one member. */
  revokeResource(caller: IdentityCaller, request: RevokeResourceRequest): boolean {
    this.assertAction(caller, "workspace.settings")
    const action = request.action ?? "document.viewPrivate"
    assertGrantTarget(caller, request.resourceKind, request.resourceId, action)
    const target = this.memberOf(caller, request.userId)
    const at = this.clock()
    const removed = this.db.transaction((tx) => {
      const done = tx.resourceGrants.revoke(
        caller.actor.workspaceId, request.resourceKind, request.resourceId, target.userId, action,
      )
      if (done && request.resourceKind === "document") {
        const payload = { memberId: target.userId, action }
        tx.activity.append({
          entityKind: "document",
          entityId: request.resourceId,
          event: "document/permission-revoked",
          actorId: caller.actor.actorId,
          at,
          uid: `${request.resourceId}:permission-revoked:${target.userId}:${action}:${String(at)}`,
          payload,
        })
        tx.outbox.append({
          type: "document/permission-revoked",
          entityKind: "document",
          entityId: request.resourceId,
          rev: 0,
          actorId: caller.actor.actorId,
          at,
          payload,
        })
      }
      return done
    })
    if (!removed) throw new IdentityError("identity/not-found", "grant not found")
    this.record(caller, request.resourceId, "resource/revoked", {
      resourceKind: request.resourceKind, userId: target.userId, action,
    }, request.resourceKind)
    return true
  }

  /** List workspace members. */
  listMembers(caller: IdentityCaller): readonly MemberDto[] {
    this.assertAction(caller, "resource.view")
    return this.members(caller)
  }

  /** List the workspace member directory with activity and presence summary. */
  listMemberDirectory(caller: IdentityCaller): MemberDirectoryDto {
    this.assertAction(caller, "resource.view")
    const workspaceId = caller.actor.workspaceId
    const members = this.members(caller)
    const joinedAt = new Map(
      this.db.read(tx => tx.workspaces.listMembers(workspaceId)).map(row => [row.userId, row.createdAt] as const),
    )
    const selfId = this.resolvedSelfId(caller, members)
    const channelsVisible = this.canDo(caller, "channel.read")
    const canSeeAnyEmail = this.canDo(caller, "identity.manageAny")
    const at = this.clock()
    const channelsByMember = new Map<string, MemberChannelDto[]>()
    const workerByMember = new Map<string, MemberWorkerDto>()
    if (channelsVisible) {
      const actor = this.channelActor(caller)
      const channels = this.channelsFor(workspaceId)
      for (const channel of channels.listChannels(actor)) {
        const detail = channels.getChannel(actor, channel.id)
        for (const participant of detail.participants) {
          const worker = this.db.read(tx => tx.channelWorkers.get(workspaceId, participant.memberId))
          const row: MemberChannelDto = {
            memberId: participant.memberId,
            channelId: channel.id,
            channelName: channel.name,
            role: participant.role,
            ...(worker === undefined ? {} : {
              workerRegistered: true,
              workerOnline: at - worker.lastHeartbeatAt <= CHANNEL_WORKER_ONLINE_TTL_MS,
              workerRuntime: worker.runtime,
              workerLastHeartbeatAt: worker.lastHeartbeatAt,
            }),
          }
          const list = channelsByMember.get(participant.memberId)
          if (list === undefined) channelsByMember.set(participant.memberId, [row])
          else list.push(row)
          if (worker !== undefined && !workerByMember.has(participant.memberId)) {
            workerByMember.set(participant.memberId, {
              registered: true,
              online: at - worker.lastHeartbeatAt <= CHANNEL_WORKER_ONLINE_TTL_MS,
              runtime: worker.runtime,
              lastHeartbeatAt: worker.lastHeartbeatAt,
            })
          }
        }
      }
    }
    const entries: MemberDirectoryEntryDto[] = members.map((member) => {
      const isSelf = selfId === member.userId
      const emailVisible = isSelf || canSeeAnyEmail
      const masked = maskEmail(member.email)
      const lastActiveAt = this.db.read(tx => tx.activity.latestAt("member", member.userId))
      const worker = channelsVisible ? workerByMember.get(member.userId) : undefined
      const joined = joinedAt.get(member.userId)
      return {
        member: emailVisible ? member : { ...member, email: masked },
        ...(joined === undefined ? {} : { joinedAt: joined }),
        isSelf,
        channels: channelsByMember.get(member.userId) ?? [],
        ...(worker === undefined ? {} : { worker }),
        ...(lastActiveAt === undefined ? {} : { lastActiveAt }),
        ...(emailVisible ? {} : { emailRedacted: true }),
      }
    })
    return { entries, channelsVisible }
  }

  /** Read one workspace member's profile with activity and permitted details. */
  getMemberProfile(caller: IdentityCaller, userId: string): MemberProfileDto {
    this.assertAction(caller, "resource.view")
    const target = this.memberOf(caller, userId)
    const directory = this.listMemberDirectory(caller)
    const entry = directory.entries.find(row => row.member.userId === target.userId)
    if (entry === undefined) {
      throw new IdentityError("identity/not-found", `no member ${userId} in ${caller.actor.workspaceId}`)
    }
    const isSelf = entry.isSelf
    const canSeeTokenCounts = this.canDo(caller, "token.manageAny")
      || (isSelf && this.canDo(caller, "token.manageOwn"))
    const canSeeIdentity = this.canDo(caller, "identity.manageAny")
      || (isSelf && this.canDo(caller, "identity.manageOwn"))
    const at = this.clock()
    const activity: readonly MemberActivityItemDto[] = this.db.read(
      tx => tx.activity.listNewest("member", target.userId, { limit: 10 }),
    ).map(row => ({ seq: row.seq, event: row.event, actorId: row.actorId, at: row.at }))
    const emailVisible = entry.emailRedacted !== true
    return {
      ...entry,
      ...(emailVisible ? { email: target.email } : {}),
      emailMasked: maskEmail(target.email),
      ...(canSeeTokenCounts ? {
        tokenCount: this.identity.listPersonalTokens(target.userId)
          .filter(row => row.revokedAt === undefined && (row.expiresAt === undefined || row.expiresAt > at)).length,
        sessionCount: this.identity.listSessions(target.userId)
          .filter(row => row.revokedAt === undefined && row.expiresAt > at).length,
      } : {}),
      ...(canSeeIdentity ? { externalIdentities: this.externalIdentitiesOf(target.userId) } : {}),
      activity,
    }
  }

  /** Create one workspace invitation and return its one-time token. */
  inviteMember(caller: IdentityCaller, request: InviteMemberRequest): InviteCreatedDto {
    this.assertAction(caller, "member.invite")
    if (!(MEMBER_ROLES as readonly string[]).includes(request.role)) {
      throw new IdentityError("identity/invalid-request", `unknown member role: ${request.role}`)
    }
    const role = request.role as MemberRole
    if (role === "owner" && caller.role !== "owner") {
      throw new IdentityError("identity/forbidden", "only an owner may invite another owner")
    }
    const email = request.email.trim()
    if (email === "") throw new IdentityError("identity/invalid-request", "email is required")
    const createdBy = this.selfId(caller)
    const created = this.identity.createInvite({
      requestId: request.requestId,
      workspaceId: caller.actor.workspaceId,
      email,
      role,
      createdBy,
      ...(request.ttlMs === undefined ? {} : { ttlMs: request.ttlMs }),
    })
    this.audit(caller, created.inviteId, "member/invited", { email, role })
    return {
      inviteId: created.inviteId,
      workspaceId: caller.actor.workspaceId,
      email,
      role,
      expiresAt: created.expiresAt,
      createdBy,
      createdAt: this.clock(),
      token: created.token,
    }
  }

  /** List workspace invitations without token hashes. */
  listInvites(caller: IdentityCaller): readonly InviteDto[] {
    this.assertAction(caller, "member.invite")
    return this.identity.listInvites(caller.actor.workspaceId)
  }

  /** Revoke one pending invitation. */
  revokeInvite(caller: IdentityCaller, inviteId: string): boolean {
    this.assertAction(caller, "member.invite")
    const removed = this.identity.revokeInvite({ workspaceId: caller.actor.workspaceId, inviteId })
    if (!removed) throw new IdentityError("identity/not-found", `no invitation ${inviteId}`)
    this.audit(caller, inviteId, "member/invite-revoked")
    return true
  }

  /** Change one member's role. */
  setMemberRole(caller: IdentityCaller, request: SetMemberRoleRequest): MemberDto {
    this.assertAction(caller, "member.setRole")
    if (!(MEMBER_ROLES as readonly string[]).includes(request.role)) {
      throw new IdentityError("identity/invalid-request", `unknown member role: ${request.role}`)
    }
    const target = this.memberOf(caller, request.userId)
    if (target.userId === this.selfId(caller)) throw new IdentityError("identity/forbidden", "cannot change your own role")
    if (target.role === "owner" && caller.role !== "owner") {
      throw new IdentityError("identity/forbidden", "only an owner may change an owner's role")
    }
    if (request.role === "owner" && caller.role !== "owner") {
      throw new IdentityError("identity/forbidden", "only an owner may grant the owner role")
    }
    this.identity.setRole({ workspaceId: caller.actor.workspaceId, userId: target.userId, role: request.role as MemberRole })
    this.audit(caller, target.userId, "member/role-changed", { from: target.role, to: request.role })
    return this.memberOf(caller, target.userId)
  }

  /** Remove one member; sessions and tokens are revoked in the same write. */
  removeMember(caller: IdentityCaller, userId: string): boolean {
    this.assertAction(caller, "member.remove")
    const target = this.memberOf(caller, userId)
    if (target.userId === this.selfId(caller)) throw new IdentityError("identity/forbidden", "cannot remove yourself")
    if (target.role === "owner" && caller.role !== "owner") {
      throw new IdentityError("identity/forbidden", "only an owner may remove an owner")
    }
    const removed = this.identity.removeMember({ workspaceId: caller.actor.workspaceId, userId })
    if (!removed) throw new IdentityError("identity/not-found", `no member ${userId}`)
    this.audit(caller, userId, "member/removed", { role: target.role })
    return true
  }

  /** Enable or disable one account; disabling revokes all sessions and tokens. */
  setAccountStatus(caller: IdentityCaller, request: SetAccountStatusRequest): MemberDto {
    this.assertAction(caller, "member.setStatus")
    if (request.status !== "active" && request.status !== "disabled") {
      throw new IdentityError("identity/invalid-request", `unknown account status: ${String(request.status)}`)
    }
    const target = this.memberOf(caller, request.userId)
    if (target.userId === this.selfId(caller)) throw new IdentityError("identity/forbidden", "cannot change your own account status")
    if (target.role === "owner" && caller.role !== "owner") {
      throw new IdentityError("identity/forbidden", "only an owner may change an owner's account status")
    }
    this.identity.setAccountStatus({
      workspaceId: caller.actor.workspaceId,
      userId: target.userId,
      status: request.status,
    })
    this.audit(caller, target.userId, "account/status-changed", { from: target.status, to: request.status })
    return this.memberOf(caller, target.userId)
  }

  /** List the caller's personal tokens without hashes. */
  listOwnTokens(caller: IdentityCaller): readonly PersonalTokenDto[] {
    this.assertAction(caller, "token.manageOwn")
    return this.identity.listPersonalTokens(this.selfId(caller))
  }

  /** Issue one personal token for the caller. */
  createOwnToken(caller: IdentityCaller, request: CreateOwnTokenRequest): IssuedTokenDto {
    this.assertAction(caller, "token.manageOwn")
    const userId = this.selfId(caller)
    const issued = this.identity.createPersonalToken({
      requestId: request.requestId,
      userId,
      name: request.name,
      scopes: request.scopes ?? [],
      ...(request.ttlMs === undefined ? {} : { ttlMs: request.ttlMs }),
    })
    this.audit(caller, userId, "token/issued", { tokenId: issued.tokenId, name: request.name, scopes: request.scopes ?? [] })
    return issued
  }

  /** Revoke one personal token owned by the caller. */
  revokeOwnToken(caller: IdentityCaller, tokenId: string): boolean {
    this.assertAction(caller, "token.manageOwn")
    const userId = this.selfId(caller)
    const revoked = this.identity.revokePersonalToken({ userId, tokenId })
    if (!revoked) throw new IdentityError("identity/not-found", `no token ${tokenId} for ${userId}`)
    this.audit(caller, userId, "token/revoked", { tokenId })
    return true
  }

  /** Rotate one personal token owned by the caller. */
  rotateOwnToken(caller: IdentityCaller, request: RotateOwnTokenRequest): RotatedTokenDto {
    this.assertAction(caller, "token.manageOwn")
    const userId = this.selfId(caller)
    const rotated = this.identity.rotatePersonalToken({
      requestId: request.requestId,
      userId,
      tokenId: request.tokenId,
      name: request.name,
      scopes: request.scopes ?? [],
      ...(request.ttlMs === undefined ? {} : { ttlMs: request.ttlMs }),
    })
    this.audit(caller, userId, "token/rotated", { previousTokenId: rotated.previousTokenId, tokenId: rotated.tokenId })
    return rotated
  }

  /** List a target account's personal tokens. */
  listUserTokens(caller: IdentityCaller, userId: string): readonly PersonalTokenDto[] {
    this.assertAction(caller, "token.manageAny")
    this.memberOf(caller, userId)
    return this.identity.listPersonalTokens(userId)
  }

  /** Issue one personal token for a target account. */
  createUserToken(caller: IdentityCaller, request: CreateUserTokenRequest): IssuedTokenDto {
    this.assertAction(caller, "token.manageAny")
    const target = this.memberOf(caller, request.userId)
    const issued = this.identity.createPersonalToken({
      requestId: request.requestId,
      userId: target.userId,
      name: request.name,
      scopes: request.scopes ?? [],
      ...(request.ttlMs === undefined ? {} : { ttlMs: request.ttlMs }),
    })
    this.audit(caller, target.userId, "token/issued", { tokenId: issued.tokenId, name: request.name, scopes: request.scopes ?? [] })
    return issued
  }

  /** Revoke one token of a target account. */
  revokeUserToken(caller: IdentityCaller, request: RevokeUserTokenRequest): boolean {
    this.assertAction(caller, "token.manageAny")
    const target = this.memberOf(caller, request.userId)
    const revoked = this.identity.revokePersonalToken({ userId: target.userId, tokenId: request.tokenId })
    if (!revoked) throw new IdentityError("identity/not-found", `no token ${request.tokenId} for ${target.userId}`)
    this.audit(caller, target.userId, "token/revoked", { tokenId: request.tokenId })
    return true
  }

  /** Rotate one token of a target account. */
  rotateUserToken(caller: IdentityCaller, request: RotateUserTokenRequest): RotatedTokenDto {
    this.assertAction(caller, "token.manageAny")
    const target = this.memberOf(caller, request.userId)
    const rotated = this.identity.rotatePersonalToken({
      requestId: request.requestId,
      userId: target.userId,
      tokenId: request.tokenId,
      name: request.name,
      scopes: request.scopes ?? [],
      ...(request.ttlMs === undefined ? {} : { ttlMs: request.ttlMs }),
    })
    this.audit(caller, target.userId, "token/rotated", { previousTokenId: rotated.previousTokenId, tokenId: rotated.tokenId })
    return rotated
  }

  /** List the caller's login sessions. */
  listOwnSessions(caller: IdentityCaller): readonly SessionDto[] {
    this.assertAction(caller, "token.manageOwn")
    return this.identity.listSessions(this.selfId(caller))
  }

  /** Revoke one login session owned by the caller. */
  revokeOwnSession(caller: IdentityCaller, sessionId: string): boolean {
    this.assertAction(caller, "token.manageOwn")
    const userId = this.selfId(caller)
    const revoked = this.identity.revokeSession({ userId, sessionId })
    if (!revoked) throw new IdentityError("identity/not-found", `no session ${sessionId} for ${userId}`)
    this.audit(caller, userId, "session/revoked", { sessionId })
    return true
  }

  /** Revoke every login session owned by the caller. */
  revokeOwnSessions(caller: IdentityCaller): number {
    this.assertAction(caller, "token.manageOwn")
    const userId = this.selfId(caller)
    const count = this.identity.logoutAll({ userId })
    this.audit(caller, userId, "session/revoked-all", { count })
    return count
  }

  /** List a target account's login sessions. */
  listUserSessions(caller: IdentityCaller, userId: string): readonly SessionDto[] {
    this.assertAction(caller, "token.manageAny")
    this.memberOf(caller, userId)
    return this.identity.listSessions(userId)
  }

  /** Revoke one login session of a target account. */
  revokeUserSession(caller: IdentityCaller, request: RevokeUserSessionRequest): boolean {
    this.assertAction(caller, "token.manageAny")
    const target = this.memberOf(caller, request.userId)
    const revoked = this.identity.revokeSession({ userId: target.userId, sessionId: request.sessionId })
    if (!revoked) throw new IdentityError("identity/not-found", `no session ${request.sessionId} for ${target.userId}`)
    this.audit(caller, target.userId, "session/revoked", { sessionId: request.sessionId })
    return true
  }

  /** Revoke every login session of a target account. */
  revokeUserSessions(caller: IdentityCaller, userId: string): number {
    this.assertAction(caller, "token.manageAny")
    const target = this.memberOf(caller, userId)
    const count = this.identity.logoutAll({ userId: target.userId })
    this.audit(caller, target.userId, "session/revoked-all", { count })
    return count
  }

  /** List the caller's external account bindings. */
  listOwnExternalIdentities(caller: IdentityCaller): readonly ExternalIdentityDto[] {
    this.assertAction(caller, "identity.manageOwn")
    return this.externalIdentitiesOf(this.selfId(caller))
  }

  /** Link one external account binding to the caller. */
  linkOwnExternalIdentity(caller: IdentityCaller, request: LinkOwnExternalIdentityRequest): ExternalIdentityDto {
    this.assertAction(caller, "identity.manageOwn")
    const userId = this.selfId(caller)
    const linked = this.identity.linkExternalIdentity({
      userId,
      workspaceId: caller.actor.workspaceId,
      provider: request.provider,
      externalId: request.externalId,
      ...(request.login === undefined ? {} : { login: request.login }),
    })
    this.audit(caller, userId, "external-identity/linked", { provider: linked.provider, externalId: linked.externalId })
    return linked
  }

  /** Unlink one external account binding from the caller. */
  unlinkOwnExternalIdentity(caller: IdentityCaller, request: UnlinkOwnExternalIdentityRequest): boolean {
    this.assertAction(caller, "identity.manageOwn")
    const userId = this.selfId(caller)
    const removed = this.identity.unlinkExternalIdentity({
      userId,
      provider: request.provider,
      externalId: request.externalId,
    })
    if (!removed) throw new IdentityError("identity/not-found", `no linked identity ${request.provider}:${request.externalId}`)
    this.audit(caller, userId, "external-identity/unlinked", { provider: request.provider, externalId: request.externalId })
    return true
  }

  /** List a target account's external account bindings. */
  listUserExternalIdentities(caller: IdentityCaller, userId: string): readonly ExternalIdentityDto[] {
    this.assertAction(caller, "identity.manageAny")
    this.memberOf(caller, userId)
    return this.externalIdentitiesOf(userId)
  }

  /** Map account bindings to the wire DTO with owner id attached. */
  private externalIdentitiesOf(userId: string): readonly ExternalIdentityDto[] {
    return this.identity.listExternalIdentities(userId).map(binding => ({
      memberId: userId,
      provider: binding.provider,
      externalId: binding.externalId,
      ...(binding.login === undefined ? {} : { login: binding.login }),
      ...(binding.verifiedAt === undefined ? {} : { verifiedAt: binding.verifiedAt }),
    }))
  }

  /** Unlink one external account binding from a target account. */
  unlinkUserExternalIdentity(caller: IdentityCaller, request: UnlinkUserExternalIdentityRequest): boolean {
    this.assertAction(caller, "identity.manageAny")
    const target = this.memberOf(caller, request.userId)
    const removed = this.identity.unlinkExternalIdentity({
      userId: target.userId,
      provider: request.provider,
      externalId: request.externalId,
    })
    if (!removed) throw new IdentityError("identity/not-found", `no linked identity ${request.provider}:${request.externalId}`)
    this.audit(caller, target.userId, "external-identity/unlinked", { provider: request.provider, externalId: request.externalId })
    return true
  }
}

/**
 * Redeem one one-time Agent registration code: create the Agent member, a
 * minimal personal token, channel participation and optional worker presence
 * atomically. The code is consumed only when the whole composition commits.
 * @param db - database handle.
 * @param options - workspace and clock.
 * @param request - code, Agent profile and optional worker identity.
 * @returns the created Agent member and one-time token.
 */
export function redeemAgentRegistrationCode(
  db: MatterDb,
  options: { readonly workspaceId: string; readonly now?: () => number },
  request: RedeemAgentRegistrationRequest,
): RegisteredAgentDto {
  if (request === null || typeof request !== "object" || Array.isArray(request)) {
    throw new IdentityError("identity/invalid-request", "registration request must be an object")
  }
  const raw = request as unknown as Record<string, unknown>
  const requiredString = (field: string, max?: number): string => {
    const value = raw[field]
    if (typeof value !== "string") throw new IdentityError("identity/invalid-request", `${field} must be a string`)
    const trimmed = value.trim()
    if (trimmed === "" || (max !== undefined && trimmed.length > max)) {
      throw new IdentityError("identity/invalid-request", max === undefined ? `${field} is required` : `${field} must be 1..${String(max)} characters`)
    }
    return trimmed
  }
  const optionalString = (field: string, max: number): string | undefined => {
    const value = raw[field]
    if (value === undefined) return undefined
    if (typeof value !== "string") throw new IdentityError("identity/invalid-request", `${field} must be a string`)
    const trimmed = value.trim()
    if (trimmed === "" || trimmed.length > max) {
      throw new IdentityError("identity/invalid-request", `${field} must be 1..${String(max)} characters`)
    }
    return trimmed
  }
  const code = requiredString("code")
  const name = requiredString("name", 120)
  const rawEmail = raw["email"]
  if (rawEmail !== undefined && typeof rawEmail !== "string") {
    throw new IdentityError("identity/invalid-request", "email must be a string")
  }
  const suppliedEmail = typeof rawEmail === "string" ? rawEmail.trim() : ""
  const email = suppliedEmail === "" ? `agent-${randomUUID().slice(0, 8)}@agents.matter.local` : suppliedEmail
  if (email.length > 254 || !email.includes("@")) throw new IdentityError("identity/invalid-request", "email is invalid")
  const workerId = optionalString("workerId", 128)
  const runtime = optionalString("runtime", 64)
  const now = options.now ?? Date.now
  const identity = createIdentityService(db, options.now === undefined ? {} : { now })
  const channels = createAgentChannelService(db, {
    workspaceId: options.workspaceId,
    validateMembers: true,
    ...(options.now === undefined ? {} : { now }),
  })
  const hash = hashToken(code)
  try {
    return db.transaction((tx) => {
      const record = tx.agentRegistrationCodes.findByHash(hash)
      if (record === undefined || record.workspaceId !== options.workspaceId) {
        throw new IdentityError("identity/invalid-request", "registration code is invalid")
      }
      const at = now()
      if (record.usedAt !== undefined) throw new IdentityError("identity/conflict", "registration code was already used")
      if (record.expiresAt <= at) throw new IdentityError("identity/conflict", "registration code expired")
      if (tx.users.findByEmail(email) !== undefined) {
        throw new IdentityError("identity/conflict", `an account with email ${email} already exists`)
      }
      const created = identity.addMember({
        requestId: `registration:${record.id}:member`,
        workspaceId: options.workspaceId,
        email,
        name,
        role: record.role as MemberRole,
        kind: "agent",
      })
      const issued = identity.createPersonalToken({
        requestId: `registration:${record.id}:token`,
        userId: created.userId,
        name: record.tokenName,
        scopes: record.scopes,
      })
      channels.addParticipant({ memberId: record.createdBy, role: "owner" }, record.channelId, created.userId, record.channelRole as "worker" | "observer")
      tx.agentRegistrationCodes.markUsed(record.id, at, created.userId)
      if (workerId !== undefined || runtime !== undefined) {
        channels.registerWorker({ memberId: created.userId, role: created.role as MemberRole }, {
          ...(workerId === undefined ? {} : { workerId }),
          ...(runtime === undefined ? {} : { runtime }),
        })
      }
      tx.activity.append({
        entityKind: "member",
        entityId: created.userId,
        event: "agent/registered",
        actorId: record.createdBy,
        at,
        payload: {
          via: "registration-code", codeId: record.id, channelId: record.channelId,
          role: record.role, channelRole: record.channelRole, tokenId: issued.tokenId,
        },
        uid: `agent/registered:${created.userId}:${String(at)}:${randomUUID()}`,
      })
      return {
        member: {
          workspaceId: created.workspaceId,
          userId: created.userId,
          email: created.email,
          name: created.name,
          role: created.role,
          kind: created.kind,
          status: created.status,
        },
        token: {
          tokenId: issued.tokenId,
          token: issued.token,
          ...(issued.expiresAt === undefined ? {} : { expiresAt: issued.expiresAt }),
        },
        channelId: record.channelId,
        channelRole: record.channelRole,
      }
    })
  } catch (error) {
    if (error instanceof ChannelError) throw channelErrorToIdentity(error)
    throw error
  }
}

/** Backend port the Remote surface depends on; local service and HTTP adapter implement it. */
export type IdentityBackend = AsyncBackend<Pick<IdentityControllerService, keyof IdentityControllerService>>
