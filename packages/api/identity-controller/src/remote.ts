/**
 * Remote surface for Matter identity administration.
 *
 * Every method resolves the acting principal from the transport, delegates to
 * {@link IdentityControllerService}, and maps identity failures to stable
 * Remote codes. No storage or governance rule lives here.
 *
 * @module @matter/identity-controller/remote
 */

import type { Context } from "@deepseek-ai/cordis"
import { Remote, RemoteError, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol"
import { MatterRemoteError } from "@matter/matter-http-client"
import type {
  AgentChannelOptionDto,
  CreateAgentRegistrationCodeRequest,
  AgentRegistrationCodeDto,
  ChangeOwnPasswordRequest,
  CreateOwnTokenRequest,
  CreateUserTokenRequest,
  ExternalIdentityDto,
  GrantResourceRequest,
  InviteCreatedDto,
  InviteDto,
  InviteMemberRequest,
  IssuedTokenDto,
  LinkOwnExternalIdentityRequest,
  ListResourceGrantsRequest,
  MemberDirectoryDto,
  MemberDto,
  MemberProfileDto,
  PasswordChangeDto,
  PersonalTokenDto,
  ResetUserPasswordRequest,
  ResourceGrantDto,
  RevokeResourceRequest,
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
  MemberChannelDto,
  RegisterAgentRequest,
  RegisteredAgentDto,
  WorkspaceDto,
} from "./dto.ts"
import { identityFailureOf } from "./errors.ts"
import type { IdentityBackend, IdentityCaller } from "./service.ts"

/** Resolves who is calling, per invocation. */
export type IdentityCallerResolver = (invocation: Context["invocation"]) => IdentityCaller | undefined

/** Remote namespace for identity administration. */
export class IdentityRemoteService extends TypertRemoteService {
  /**
   * @param ctx - owning context.
   * @param service - identity administration backend.
   * @param resolveCaller - principal resolver supplied by the host.
   */
  constructor(
    ctx: Context,
    private readonly service: IdentityBackend,
    private readonly resolveCaller: IdentityCallerResolver,
  ) {
    super(ctx, "matterIdentity")
  }

  private caller(): IdentityCaller | undefined {
    try {
      return this.resolveCaller(this.ctx.invocation)
    } catch {
      return undefined
    }
  }

  private denial(): Promise<never> {
    return Promise.reject(new RemoteError("identity/forbidden" as never, "unknown or missing principal", {} as never))
  }

  /** Read the caller's identity and effective scopes. */
  @Remote("whoami")
  async whoami(): Promise<WhoAmIDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.whoami(caller))
  }

  /** Read the workspace (organization) profile. */
  @Remote("getWorkspace")
  async getWorkspace(): Promise<WorkspaceDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.getWorkspace(caller))
  }

  /** Update the workspace (organization) display name and/or settings. */
  @Remote("updateWorkspace")
  async updateWorkspace(request: UpdateWorkspaceRequest): Promise<WorkspaceDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.updateWorkspace(caller, request))
  }

  /** Change the caller's own password after verifying the current one. */
  @Remote("changeOwnPassword")
  async changeOwnPassword(request: ChangeOwnPasswordRequest): Promise<PasswordChangeDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.changeOwnPassword(caller, request))
  }

  /** Reset another account's password as an administrator. */
  @Remote("resetUserPassword")
  async resetUserPassword(request: ResetUserPasswordRequest): Promise<PasswordChangeDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.resetUserPassword(caller, request))
  }

  /** List explicit grants on one resource. */
  @Remote("listResourceGrants")
  async listResourceGrants(request: ListResourceGrantsRequest): Promise<readonly ResourceGrantDto[]> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.listResourceGrants(caller, request))
  }

  /** Grant one action on one resource to one member. */
  @Remote("grantResource")
  async grantResource(request: GrantResourceRequest): Promise<ResourceGrantDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.grantResource(caller, request))
  }

  /** Revoke one explicit grant from one member. */
  @Remote("revokeResource")
  async revokeResource(request: RevokeResourceRequest): Promise<boolean> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.revokeResource(caller, request))
  }

  /** Register one Agent member with identity, minimal token and channel participation. */
  @Remote("registerAgent")
  async registerAgent(request: RegisterAgentRequest): Promise<RegisteredAgentDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.registerAgent(caller, request))
  }

  /** Issue a one-time Agent registration code for a channel the caller owns. */
  @Remote("createAgentRegistrationCode")
  async createAgentRegistrationCode(request: CreateAgentRegistrationCodeRequest): Promise<AgentRegistrationCodeDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.createAgentRegistrationCode(caller, request))
  }

  /** List channels visible to the caller for onboarding Agents. */
  @Remote("listAgentChannels")
  async listAgentChannels(): Promise<readonly AgentChannelOptionDto[]> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.listAgentChannels(caller))
  }

  /** Member-to-channel participation rows across channels visible to the caller. */
  @Remote("listMemberChannels")
  async listMemberChannels(): Promise<readonly MemberChannelDto[]> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.listMemberChannels(caller))
  }

  /** List workspace members. */
  @Remote("listMembers")
  async listMembers(): Promise<readonly MemberDto[]> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.listMembers(caller))
  }

  /** List the workspace member directory with activity and presence summary. */
  @Remote("listMemberDirectory")
  async listMemberDirectory(): Promise<MemberDirectoryDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.listMemberDirectory(caller))
  }

  /** Read one workspace member's profile with activity and permitted details. */
  @Remote("getMemberProfile")
  async getMemberProfile(userId: string): Promise<MemberProfileDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.getMemberProfile(caller, userId))
  }

  /** Create one invitation. */
  @Remote("inviteMember")
  async inviteMember(request: InviteMemberRequest): Promise<InviteCreatedDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.inviteMember(caller, request))
  }

  /** List workspace invitations. */
  @Remote("listInvites")
  async listInvites(): Promise<readonly InviteDto[]> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.listInvites(caller))
  }

  /** Revoke one pending invitation. */
  @Remote("revokeInvite")
  async revokeInvite(inviteId: string): Promise<boolean> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.revokeInvite(caller, inviteId))
  }

  /** Change one member's role. */
  @Remote("setMemberRole")
  async setMemberRole(request: SetMemberRoleRequest): Promise<MemberDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.setMemberRole(caller, request))
  }

  /** Remove one member. */
  @Remote("removeMember")
  async removeMember(userId: string): Promise<boolean> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.removeMember(caller, userId))
  }

  /** Enable or disable one account. */
  @Remote("setAccountStatus")
  async setAccountStatus(request: SetAccountStatusRequest): Promise<MemberDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.setAccountStatus(caller, request))
  }

  /** List the caller's personal tokens. */
  @Remote("listOwnTokens")
  async listOwnTokens(): Promise<readonly PersonalTokenDto[]> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.listOwnTokens(caller))
  }

  /** Issue one personal token for the caller. */
  @Remote("createOwnToken")
  async createOwnToken(request: CreateOwnTokenRequest): Promise<IssuedTokenDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.createOwnToken(caller, request))
  }

  /** Revoke one personal token of the caller. */
  @Remote("revokeOwnToken")
  async revokeOwnToken(tokenId: string): Promise<boolean> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.revokeOwnToken(caller, tokenId))
  }

  /** Rotate one personal token of the caller. */
  @Remote("rotateOwnToken")
  async rotateOwnToken(request: RotateOwnTokenRequest): Promise<RotatedTokenDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.rotateOwnToken(caller, request))
  }

  /** List a target account's personal tokens. */
  @Remote("listUserTokens")
  async listUserTokens(userId: string): Promise<readonly PersonalTokenDto[]> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.listUserTokens(caller, userId))
  }

  /** Issue one personal token for a target account. */
  @Remote("createUserToken")
  async createUserToken(request: CreateUserTokenRequest): Promise<IssuedTokenDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.createUserToken(caller, request))
  }

  /** Revoke one token of a target account. */
  @Remote("revokeUserToken")
  async revokeUserToken(request: RevokeUserTokenRequest): Promise<boolean> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.revokeUserToken(caller, request))
  }

  /** Rotate one token of a target account. */
  @Remote("rotateUserToken")
  async rotateUserToken(request: RotateUserTokenRequest): Promise<RotatedTokenDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.rotateUserToken(caller, request))
  }

  /** List the caller's login sessions. */
  @Remote("listOwnSessions")
  async listOwnSessions(): Promise<readonly SessionDto[]> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.listOwnSessions(caller))
  }

  /** Revoke one login session of the caller. */
  @Remote("revokeOwnSession")
  async revokeOwnSession(sessionId: string): Promise<boolean> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.revokeOwnSession(caller, sessionId))
  }

  /** Revoke every login session of the caller. */
  @Remote("revokeOwnSessions")
  async revokeOwnSessions(): Promise<number> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.revokeOwnSessions(caller))
  }

  /** List a target account's login sessions. */
  @Remote("listUserSessions")
  async listUserSessions(userId: string): Promise<readonly SessionDto[]> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.listUserSessions(caller, userId))
  }

  /** Revoke one login session of a target account. */
  @Remote("revokeUserSession")
  async revokeUserSession(request: RevokeUserSessionRequest): Promise<boolean> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.revokeUserSession(caller, request))
  }

  /** Revoke every login session of a target account. */
  @Remote("revokeUserSessions")
  async revokeUserSessions(userId: string): Promise<number> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.revokeUserSessions(caller, userId))
  }

  /** List the caller's external account bindings. */
  @Remote("listOwnExternalIdentities")
  async listOwnExternalIdentities(): Promise<readonly ExternalIdentityDto[]> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.listOwnExternalIdentities(caller))
  }

  /** Link one external account binding to the caller. */
  @Remote("linkOwnExternalIdentity")
  async linkOwnExternalIdentity(request: LinkOwnExternalIdentityRequest): Promise<ExternalIdentityDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.linkOwnExternalIdentity(caller, request))
  }

  /** Unlink one external account binding from the caller. */
  @Remote("unlinkOwnExternalIdentity")
  async unlinkOwnExternalIdentity(request: UnlinkOwnExternalIdentityRequest): Promise<boolean> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.unlinkOwnExternalIdentity(caller, request))
  }

  /** List a target account's external account bindings. */
  @Remote("listUserExternalIdentities")
  async listUserExternalIdentities(userId: string): Promise<readonly ExternalIdentityDto[]> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.listUserExternalIdentities(caller, userId))
  }

  /** Unlink one external account binding from a target account. */
  @Remote("unlinkUserExternalIdentity")
  async unlinkUserExternalIdentity(request: UnlinkUserExternalIdentityRequest): Promise<boolean> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.unlinkUserExternalIdentity(caller, request))
  }
}

/**
 * Run one identity call and translate failures to the Remote error shape.
 * @param run - backing call.
 * @returns its result.
 */
async function translate<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    const mapped = identityFailureOf(error)
    if (mapped !== undefined) {
      return Promise.reject(new RemoteError(mapped.code as never, mapped.message, mapped.details as never))
    }
    if (error instanceof MatterRemoteError) {
      return Promise.reject(new RemoteError(error.code as never, error.message, (error.details ?? {}) as never))
    }
    throw error
  }
}
