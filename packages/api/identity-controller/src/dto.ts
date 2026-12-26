/**
 * Wire shapes for Matter identity administration.
 *
 * Every DTO carries JSON-safe scalars only. Token hashes never cross the
 * boundary; plaintext secrets appear once in the create/rotate result.
 *
 * @module @matter/identity-controller/dto
 */

/** One workspace member or account as clients receive it. */
export interface MemberDto {
  readonly workspaceId: string
  readonly userId: string
  readonly email: string
  readonly name: string
  readonly role: string
  readonly kind: string
  readonly status: string
}

/** Result of setting one account password. */
export interface PasswordChangeDto {
  readonly userId: string
  readonly revokedSessions: number
  readonly revokedTokens: number
}

/** Change the caller's own password after re-checking the current one. */
export interface ChangeOwnPasswordRequest {
  readonly currentPassword: string
  readonly password: string
}

/** Reset one target account's password as an administrator. */
export interface ResetUserPasswordRequest {
  readonly userId: string
  readonly password: string
}


/** One channel option visible to the caller for onboarding an Agent member. */
export interface AgentChannelOptionDto {
  readonly channelId: string
  readonly name: string
  /** Caller's participant role on the channel. */
  readonly role: string
  /** Whether the caller may add participants (channel owner). */
  readonly canManage: boolean
}

/** Worker presence aggregated for one member; omitted when the caller cannot read channels. */
export interface MemberWorkerDto {
  /** Whether the member has registered a channel worker identity. */
  readonly registered: boolean
  /** Whether the last heartbeat is within the worker online TTL (60 seconds). */
  readonly online: boolean
  readonly runtime?: string
  readonly lastHeartbeatAt?: number
  readonly workerId?: string
}

/** One member list row for the user-facing directory. */
export interface MemberDirectoryEntryDto {
  /** Existing member fields; `email` is masked when the caller may not see the full address. */
  readonly member: MemberDto
  /** `member.created_at` for this workspace membership. */
  readonly joinedAt?: number
  /** Whether this entry belongs to the calling principal. */
  readonly isSelf: boolean
  /** Channel participation visible to the caller; empty when `channelsVisible` is false. */
  readonly channels: readonly MemberChannelDto[]
  /** Worker presence summary; omitted when the caller cannot read channels or the member has no worker. */
  readonly worker?: MemberWorkerDto
  /** Newest activity instant for this member (`activity` max `at`); omitted when there is none. */
  readonly lastActiveAt?: number
  /** True when `member.email` is the masked value rather than the full address. */
  readonly emailRedacted?: boolean
}

/** Directory read model with capability hints for the client. */
export interface MemberDirectoryDto {
  readonly entries: readonly MemberDirectoryEntryDto[]
  /** False when the caller lacks channel.read (or a narrowing token scope); channels are then empty. */
  readonly channelsVisible: boolean
}

/** One safe member activity row (no payload). */
export interface MemberActivityItemDto {
  readonly seq: number
  readonly event: string
  readonly actorId: string
  readonly at: number
}

/** Full member detail; restricted fields are omitted unless the caller passes the matching check. */
export interface MemberProfileDto extends MemberDirectoryEntryDto {
  /** Full address for the member themself or an identity.manageAny caller; otherwise absent. */
  readonly email?: string
  /** Always present; shown when `email` is absent. */
  readonly emailMasked: string
  /** Count of unrevoked, unexpired personal tokens; omitted without token.manageAny or self token.manageOwn. */
  readonly tokenCount?: number
  /** Count of unrevoked, unexpired login sessions; omitted without token.manageAny or self token.manageOwn. */
  readonly sessionCount?: number
  /** External account bindings; omitted without identity.manageAny or self identity.manageOwn. */
  readonly externalIdentities?: readonly ExternalIdentityDto[]
  /** Newest 10 safe activity rows, newest first; never includes payload. */
  readonly activity: readonly MemberActivityItemDto[]
}

/** One member-to-channel participation row used by member and channel pages. */
export interface MemberChannelDto {
  readonly memberId: string
  readonly channelId: string
  readonly channelName: string
  readonly role: string
  /** Present when the member has registered a channel worker identity. */
  readonly workerRegistered?: boolean
  readonly workerOnline?: boolean
  readonly workerRuntime?: string
  readonly workerLastHeartbeatAt?: number
}

/** Register one Agent member with identity, a minimal personal token and channel participation. */
export interface RegisterAgentRequest {
  readonly requestId: string
  readonly name: string
  readonly email?: string
  /** Workspace role; defaults to member. */
  readonly role?: string
  readonly channelId: string
  /** Channel participant role; defaults to worker. */
  readonly channelRole?: "worker" | "observer"
  /** Token scope list; defaults to the minimal set for the channel role. */
  readonly scopes?: readonly string[]
  readonly tokenName?: string
  readonly ttlMs?: number
}

/** One-time result of registering an Agent member; the token is never shown again. */
export interface RegisteredAgentDto {
  readonly member: MemberDto
  readonly token: IssuedTokenDto
  readonly channelId: string
  readonly channelRole: string
}


/** Issue one one-time Agent registration code bound to a channel. */
export interface CreateAgentRegistrationCodeRequest {
  readonly requestId: string
  readonly channelId: string
  readonly role?: string
  readonly channelRole?: "worker" | "observer"
  readonly scopes?: readonly string[]
  readonly tokenName?: string
  readonly ttlMs?: number
}

/** One-time Agent registration code (plaintext shown once; only hash stored). */
export interface AgentRegistrationCodeDto {
  readonly codeId: string
  readonly code: string
  readonly workspaceId: string
  readonly channelId: string
  readonly channelRole: string
  readonly role: string
  readonly scopes: readonly string[]
  readonly expiresAt: number
  readonly createdAt: number
}

/** Self-registration request redeemed by an Agent with a one-time code. */
export interface RedeemAgentRegistrationRequest {
  readonly code: string
  readonly name: string
  readonly email?: string
  readonly workerId?: string
  readonly runtime?: string
}

/** One explicit per-resource grant as clients receive it. */
export interface ResourceGrantDto {
  readonly workspaceId: string
  readonly resourceKind: string
  readonly resourceId: string
  readonly memberId: string
  readonly action: string
  readonly grantedBy: string
  readonly createdAt: number
}

/** List grants on one resource. */
export interface ListResourceGrantsRequest {
  readonly resourceKind: string
  readonly resourceId: string
}

/** Grant one action on one resource to one member. */
export interface GrantResourceRequest {
  readonly resourceKind: string
  readonly resourceId: string
  readonly userId: string
  readonly action?: string
}

/** Revoke one grant on one resource from one member. */
export interface RevokeResourceRequest {
  readonly resourceKind: string
  readonly resourceId: string
  readonly userId: string
  readonly action?: string
}

/** One workspace (organization) profile shared by every deployment unit. */
export interface WorkspaceDto {
  readonly workspaceId: string
  readonly name: string
  readonly slug: string
  readonly description?: string
  readonly createdAt: number
  readonly updatedAt: number
}

/** Update one workspace (organization) display name and/or description. */
export interface UpdateWorkspaceRequest {
  readonly name?: string
  readonly description?: string
}

/** Current caller identity and effective token scopes when any. */
export interface WhoAmIDto extends MemberDto {
  /** Non-empty narrowing scopes carried by a personal token; absent means full role. */
  readonly scopes?: readonly string[]
}

/** One invitation row without the token hash. */
export interface InviteDto {
  readonly inviteId: string
  readonly workspaceId: string
  readonly email: string
  readonly role: string
  readonly expiresAt: number
  readonly acceptedAt?: number
  readonly createdBy: string
  readonly createdAt: number
}

/** Result of creating one invitation; the plaintext token is shown once. */
export interface InviteCreatedDto extends InviteDto {
  readonly token: string
}

/** One personal token without its hash. */
export interface PersonalTokenDto {
  readonly tokenId: string
  readonly userId: string
  readonly name: string
  readonly scopes: readonly string[]
  readonly expiresAt?: number
  readonly revokedAt?: number
  readonly createdAt: number
}

/** Result of issuing a personal token. */
export interface IssuedTokenDto {
  readonly tokenId: string
  readonly token: string
  readonly expiresAt?: number
}

/** Result of rotating a personal token. */
export interface RotatedTokenDto extends IssuedTokenDto {
  readonly previousTokenId: string
}

/** One login session without its token hash. */
export interface SessionDto {
  readonly sessionId: string
  readonly userId: string
  readonly expiresAt: number
  readonly revokedAt?: number
  readonly createdAt: number
}

/** One external account binding. */
export interface ExternalIdentityDto {
  readonly memberId: string
  readonly provider: string
  readonly externalId: string
  readonly login?: string
  readonly verifiedAt?: number
}

/** Create one workspace invitation. */
export interface InviteMemberRequest {
  readonly requestId: string
  readonly email: string
  readonly role: string
  readonly ttlMs?: number
}

/** Change one member's workspace role. */
export interface SetMemberRoleRequest {
  readonly userId: string
  readonly role: string
}

/** Enable or disable one account. */
export interface SetAccountStatusRequest {
  readonly userId: string
  readonly status: "active" | "disabled"
}

/** Create one personal token for the caller. */
export interface CreateOwnTokenRequest {
  readonly requestId: string
  readonly name: string
  readonly scopes?: readonly string[]
  readonly ttlMs?: number
}

/** Create one personal token for a target account. */
export interface CreateUserTokenRequest extends CreateOwnTokenRequest {
  readonly userId: string
}

/** Rotate one personal token owned by the caller. */
export interface RotateOwnTokenRequest {
  readonly requestId: string
  readonly tokenId: string
  readonly name: string
  readonly scopes?: readonly string[]
  readonly ttlMs?: number
}

/** Rotate one personal token belonging to a target account. */
export interface RotateUserTokenRequest extends RotateOwnTokenRequest {
  readonly userId: string
}

/** Revoke one token of a target account. */
export interface RevokeUserTokenRequest {
  readonly userId: string
  readonly tokenId: string
}

/** Revoke one session of a target account. */
export interface RevokeUserSessionRequest {
  readonly userId: string
  readonly sessionId: string
}

/** Link one external identity to the caller. */
export interface LinkOwnExternalIdentityRequest {
  readonly provider: string
  readonly externalId: string
  readonly login?: string
}

/** Unlink one external identity from the caller. */
export interface UnlinkOwnExternalIdentityRequest {
  readonly provider: string
  readonly externalId: string
}

/** Unlink one external identity from a target account. */
export interface UnlinkUserExternalIdentityRequest extends UnlinkOwnExternalIdentityRequest {
  readonly userId: string
}
