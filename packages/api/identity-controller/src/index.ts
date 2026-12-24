/**
 * Matter identity administration Remote contract and orchestration.
 *
 * @module @matter/identity-controller
 */

export type {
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
  MemberActivityItemDto,
  MemberChannelDto,
  MemberDirectoryDto,
  MemberDirectoryEntryDto,
  MemberDto,
  MemberProfileDto,
  MemberWorkerDto,
  RedeemAgentRegistrationRequest,
  RegisterAgentRequest,
  RegisteredAgentDto,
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
  WorkspaceDto,
} from "./dto.ts"
export { IdentityControllerService, type IdentityBackend, type IdentityCaller } from "./service.ts"
export { IdentityRemoteService, type IdentityCallerResolver } from "./remote.ts"
export { identityOf } from "./caller.ts"
export { IdentityError, identityFailureOf, type IdentityFailure } from "./errors.ts"
