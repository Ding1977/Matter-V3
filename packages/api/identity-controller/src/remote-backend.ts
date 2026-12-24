/**
 * HTTP adapter for the identity backend port.
 *
 * Each method forwards the same named parameters to the standalone Matter data
 * service; caller identity is carried by the configured token, not by the local
 * actor argument.
 *
 * @module @matter/identity-controller/remote-backend
 */

import type { MatterHttpClient } from "@matter/matter-http-client"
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
import type { IdentityBackend, IdentityCaller } from "./service.ts"

/** Remote implementation of {@link IdentityBackend} over HTTP. */
export class IdentityRemoteBackend implements IdentityBackend {
  /**
   * @param client - Matter HTTP client bound to the standalone service.
   */
  constructor(private readonly client: MatterHttpClient) {}

  private call<T>(method: string, args: Record<string, unknown>): Promise<T> {
    return this.client.call<T>(`matterIdentity/${method}`, args)
  }

  whoami(_caller: IdentityCaller): Promise<WhoAmIDto> { return this.call("whoami", {}) }
  getWorkspace(_caller: IdentityCaller): Promise<WorkspaceDto> { return this.call("getWorkspace", {}) }
  updateWorkspace(_caller: IdentityCaller, request: UpdateWorkspaceRequest): Promise<WorkspaceDto> {
    return this.call("updateWorkspace", { request })
  }
  changeOwnPassword(_caller: IdentityCaller, request: ChangeOwnPasswordRequest): Promise<PasswordChangeDto> {
    return this.call("changeOwnPassword", { request })
  }
  resetUserPassword(_caller: IdentityCaller, request: ResetUserPasswordRequest): Promise<PasswordChangeDto> {
    return this.call("resetUserPassword", { request })
  }
  listResourceGrants(_caller: IdentityCaller, request: ListResourceGrantsRequest): Promise<readonly ResourceGrantDto[]> {
    return this.call("listResourceGrants", { request })
  }
  grantResource(_caller: IdentityCaller, request: GrantResourceRequest): Promise<ResourceGrantDto> {
    return this.call("grantResource", { request })
  }
  revokeResource(_caller: IdentityCaller, request: RevokeResourceRequest): Promise<boolean> {
    return this.call("revokeResource", { request })
  }
  registerAgent(_caller: IdentityCaller, request: RegisterAgentRequest): Promise<RegisteredAgentDto> {
    return this.call("registerAgent", { request })
  }
  createAgentRegistrationCode(_caller: IdentityCaller, request: CreateAgentRegistrationCodeRequest): Promise<AgentRegistrationCodeDto> {
    return this.call("createAgentRegistrationCode", { request })
  }
  listAgentChannels(_caller: IdentityCaller): Promise<readonly AgentChannelOptionDto[]> {
    return this.call("listAgentChannels", {})
  }
  listMemberChannels(_caller: IdentityCaller): Promise<readonly MemberChannelDto[]> {
    return this.call("listMemberChannels", {})
  }
  listMembers(_caller: IdentityCaller): Promise<readonly MemberDto[]> { return this.call("listMembers", {}) }
  listMemberDirectory(_caller: IdentityCaller): Promise<MemberDirectoryDto> { return this.call("listMemberDirectory", {}) }
  getMemberProfile(_caller: IdentityCaller, userId: string): Promise<MemberProfileDto> {
    return this.call("getMemberProfile", { userId })
  }
  inviteMember(_caller: IdentityCaller, request: InviteMemberRequest): Promise<InviteCreatedDto> {
    return this.call("inviteMember", { request })
  }
  listInvites(_caller: IdentityCaller): Promise<readonly InviteDto[]> { return this.call("listInvites", {}) }
  revokeInvite(_caller: IdentityCaller, inviteId: string): Promise<boolean> {
    return this.call("revokeInvite", { inviteId })
  }
  setMemberRole(_caller: IdentityCaller, request: SetMemberRoleRequest): Promise<MemberDto> {
    return this.call("setMemberRole", { request })
  }
  removeMember(_caller: IdentityCaller, userId: string): Promise<boolean> {
    return this.call("removeMember", { userId })
  }
  setAccountStatus(_caller: IdentityCaller, request: SetAccountStatusRequest): Promise<MemberDto> {
    return this.call("setAccountStatus", { request })
  }
  listOwnTokens(_caller: IdentityCaller): Promise<readonly PersonalTokenDto[]> { return this.call("listOwnTokens", {}) }
  createOwnToken(_caller: IdentityCaller, request: CreateOwnTokenRequest): Promise<IssuedTokenDto> {
    return this.call("createOwnToken", { request })
  }
  revokeOwnToken(_caller: IdentityCaller, tokenId: string): Promise<boolean> {
    return this.call("revokeOwnToken", { tokenId })
  }
  rotateOwnToken(_caller: IdentityCaller, request: RotateOwnTokenRequest): Promise<RotatedTokenDto> {
    return this.call("rotateOwnToken", { request })
  }
  listUserTokens(_caller: IdentityCaller, userId: string): Promise<readonly PersonalTokenDto[]> {
    return this.call("listUserTokens", { userId })
  }
  createUserToken(_caller: IdentityCaller, request: CreateUserTokenRequest): Promise<IssuedTokenDto> {
    return this.call("createUserToken", { request })
  }
  revokeUserToken(_caller: IdentityCaller, request: RevokeUserTokenRequest): Promise<boolean> {
    return this.call("revokeUserToken", { request })
  }
  rotateUserToken(_caller: IdentityCaller, request: RotateUserTokenRequest): Promise<RotatedTokenDto> {
    return this.call("rotateUserToken", { request })
  }
  listOwnSessions(_caller: IdentityCaller): Promise<readonly SessionDto[]> { return this.call("listOwnSessions", {}) }
  revokeOwnSession(_caller: IdentityCaller, sessionId: string): Promise<boolean> {
    return this.call("revokeOwnSession", { sessionId })
  }
  revokeOwnSessions(_caller: IdentityCaller): Promise<number> { return this.call("revokeOwnSessions", {}) }
  listUserSessions(_caller: IdentityCaller, userId: string): Promise<readonly SessionDto[]> {
    return this.call("listUserSessions", { userId })
  }
  revokeUserSession(_caller: IdentityCaller, request: RevokeUserSessionRequest): Promise<boolean> {
    return this.call("revokeUserSession", { request })
  }
  revokeUserSessions(_caller: IdentityCaller, userId: string): Promise<number> {
    return this.call("revokeUserSessions", { userId })
  }
  listOwnExternalIdentities(_caller: IdentityCaller): Promise<readonly ExternalIdentityDto[]> {
    return this.call("listOwnExternalIdentities", {})
  }
  linkOwnExternalIdentity(_caller: IdentityCaller, request: LinkOwnExternalIdentityRequest): Promise<ExternalIdentityDto> {
    return this.call("linkOwnExternalIdentity", { request })
  }
  unlinkOwnExternalIdentity(_caller: IdentityCaller, request: UnlinkOwnExternalIdentityRequest): Promise<boolean> {
    return this.call("unlinkOwnExternalIdentity", { request })
  }
  listUserExternalIdentities(_caller: IdentityCaller, userId: string): Promise<readonly ExternalIdentityDto[]> {
    return this.call("listUserExternalIdentities", { userId })
  }
  unlinkUserExternalIdentity(_caller: IdentityCaller, request: UnlinkUserExternalIdentityRequest): Promise<boolean> {
    return this.call("unlinkUserExternalIdentity", { request })
  }
}
