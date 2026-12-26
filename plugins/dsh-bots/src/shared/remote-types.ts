/**
 * Wire DTOs shared by the `dshBots` Remote service and its consumers.
 *
 * Every value is JSON-safe, camelCase, and uses epoch milliseconds for time.
 * DTOs never expose internal storage rows, SOUL/MEMORY full text, session
 * transcripts, tool arguments, or secrets.
 */

/** Recursive JSON value used by opaque launch options. */
export type BotJsonValue =
  | null
  | boolean
  | number
  | string
  | BotJsonValue[]
  | { [key: string]: BotJsonValue }

/** Counts shown on one Bot row, derived from Activity state. */
export interface BotCountsDto {
  readonly needsYou: number
  readonly waiting: number
  readonly inProgress: number
  readonly total: number
  readonly runningWorkers: number
}

/** Bot launch preferences applied to newly created Home sessions. */
export interface BotLaunchDto {
  readonly model?: string
  readonly options?: Readonly<Record<string, BotJsonValue>>
}

/** One Matter member who may ask this Bot questions. */
export interface BotWhoCanAskDto {
  readonly kind: string
  readonly name: string
  readonly id?: string
  readonly source?: string
}

/** Who-can-ask entry accepted by updateBot. */
export interface BotWhoCanAskEntryDto {
  readonly kind: string
  readonly id: string
  readonly name?: string
  readonly source?: string
}

/** One skill available to a Bot home directory. */
export interface BotSkillDto {
  readonly name: string
  readonly source: string
}

/** Summary projection aligned with the Matter member-page Bot segment. */
export interface BotSummaryDto {
  readonly id: string
  readonly hostId?: string
  readonly name: string
  readonly avatar?: string | null
  readonly avatarColor?: string
  readonly purpose?: string
  readonly agent?: string
  readonly agentPreset?: string
  readonly model?: string
  readonly permissionMode?: string
  readonly homeSessionId?: string
  readonly whoCanAskCount?: number
  readonly skillsCount?: number
  readonly lastActiveAt?: number
  readonly paused?: boolean
  readonly lastMessagePreview?: string
  readonly lastMessageAt?: number
  readonly counts?: BotCountsDto
  /** Bot home directory path, for the Matter member-page read model. */
  readonly homeDir?: string
  /** Matter channel name mapped to this Bot, when one is bound. */
  readonly channelName?: string
  /** Matter channel id mapped to this Bot, when one is bound. */
  readonly channelId?: string
  /** Raw registry status text, when a surface needs it. */
  readonly status?: string
  /** Home session binding state; pending/missing degrade without hiding the Bot. */
  readonly homeSessionState?: 'ready' | 'pending' | 'missing'
}

/** Complete Bot read model for the detail and settings surfaces. */
export interface BotDetailDto extends BotSummaryDto {
  readonly soulPreview?: string
  readonly memoryTopicCount?: number
  readonly skills?: readonly BotSkillDto[]
  readonly whoCanAsk?: readonly BotWhoCanAskDto[]
  readonly launch?: BotLaunchDto
  readonly rev: number
  /** Number of shares; omitted while sharing is not implemented. */
  readonly sharesCount?: number
  /** Archive instant; archived Bots are hidden from snapshot lists. */
  readonly archivedAt?: number
}

/** Empty-list snapshot read model for the sidebar and Bots list. */
export interface BotsSnapshotDto {
  readonly revision: number
  readonly generatedAt: number
  readonly bots: readonly BotSummaryDto[]
}

/** Unified Activity main status vocabulary. */
export type ActivityStatus =
  | 'backlog'
  | 'todo'
  | 'in_progress'
  | 'in_review'
  | 'done'
  | 'canceled'
  | 'duplicate'

/** Blocking sub-state shown alongside the main status. */
export interface ActivityBlockerDto {
  readonly kind: 'human' | 'external'
  readonly question?: string
  readonly options?: readonly string[]
  readonly reason?: string
  readonly wakeRef?: string
  readonly askEventId?: string
  readonly since: number
}

/** Read-only rollup of the execution sub-state owned by Timeline. */
export interface ActivityExecutionDto {
  readonly kind: 'plan'
  readonly sessionId: string
  readonly treeId: string
  readonly rootTaskId: string
  readonly rollup: 'pending' | 'active' | 'paused' | 'blocked' | 'done' | 'retired'
  readonly progress?: number
  readonly counts?: Readonly<Record<string, number>>
}

/** Matter binding projection cached on one bound Activity; never carries secrets or bodies. */
export interface ActivityMatterBindingDto {
  readonly issueId: string
  /** Cached Matter issue revision used as baseRev for authoritative writes. */
  readonly rev?: number
  readonly statusConfirmedAt?: number
  readonly stale: boolean
  readonly bindingState: 'active' | 'trashed'
  readonly questionCommentId?: string
}

/** Activity row shown on boards and in Bot detail lists. */
export interface ActivitySummaryDto {
  readonly activityId: string
  readonly displayId: string
  readonly number?: number
  readonly issueId?: string
  readonly botId: string
  readonly hostId?: string
  readonly title: string
  readonly status: ActivityStatus
  readonly blocker: ActivityBlockerDto | null
  readonly execution: ActivityExecutionDto | null
  readonly rev: number
  readonly updatedAt: number
  readonly linkKinds?: readonly string[]
  /** Present when the Activity is bound to a Matter issue. */
  readonly matter?: ActivityMatterBindingDto
}

/** One external link attached to an Activity; values are native keys or URLs. */
export interface ActivityLinkDto {
  readonly linkId: string
  readonly activityId: string
  readonly kind: string
  readonly value: string
  readonly label?: string
  readonly createdAt: number
  readonly createdBy: string
}

/** One recent Activity event summary; never includes full payloads. */
export interface ActivityEventSummaryDto {
  readonly eventId: string
  readonly at: number
  readonly kind: string
  readonly summary?: string
}

/** Complete Activity read model for the detail surface. */
export interface ActivityDetailDto extends ActivitySummaryDto {
  readonly description?: string
  readonly links?: readonly ActivityLinkDto[]
  readonly workerRuns?: readonly WorkerRunDto[]
  readonly recentEvents?: readonly ActivityEventSummaryDto[]
}

/** One column of the derived Activity board. */
export interface ActivityBoardColumnDto {
  readonly key: string
  readonly status: ActivityStatus
  readonly blocker?: 'human' | 'external'
  readonly activities: readonly ActivitySummaryDto[]
}

/** Paged board view derived from status and blocker. */
export interface ActivityBoardDto {
  readonly revision: number
  readonly generatedAt: number
  readonly botId?: string
  readonly columns: readonly ActivityBoardColumnDto[]
  readonly total: number
  readonly nextCursor?: string
}

/** Options accepted by `getBoard`. */
export interface GetBoardOptionsDto {
  readonly botId?: string
  readonly cursor?: string
  readonly limit?: number
}

/** Options accepted by `listWorkerRuns`. */
export interface ListWorkerRunsOptionsDto {
  readonly botId?: string
  readonly activityId?: string
}

/** Execution adapter identifiers supported by WorkerRun. */
export type WorkerRunAdapter =
  | 'dsh-session'
  | 'opencode2'
  | 'claude-acp'
  | 'codex-acp'
  | 'orca-orcad'
  | 'matter-channel'

/** WorkerRun lifecycle status. */
export type WorkerRunStatus =
  | 'queued'
  | 'starting'
  | 'running'
  | 'waiting'
  | 'succeeded'
  | 'failed'
  | 'canceled'
  | 'dead'

/** One worker execution attempt. */
export interface WorkerRunDto {
  readonly workerRunId: string
  readonly activityId: string
  readonly botId: string
  readonly hostId?: string
  readonly adapter: WorkerRunAdapter
  readonly status: WorkerRunStatus
  readonly sessionId?: string
  readonly worktree?: string
  readonly prUrl?: string
  readonly attempt: number
  readonly maxAttempts?: number
  readonly startedAt?: number
  readonly finishedAt?: number
  readonly summary?: string
  readonly error?: { readonly code: string; readonly message: string; readonly retryable: boolean }
  readonly updatedAt?: number
}

/** Request accepted by `createBot` once the write surface is enabled. */
export interface CreateBotRequestDto {
  readonly requestId: string
  readonly name: string
  readonly folder?: string
  readonly avatar?: string
  readonly avatarColor?: string
  readonly agentPreset?: string
  readonly launch?: BotLaunchDto
  readonly permissionMode?: string
}

/** Partial Bot changes accepted by `updateBot`. */
export interface UpdateBotPatchDto {
  readonly name?: string
  readonly avatar?: string | null
  readonly avatarColor?: string
  readonly agentPreset?: string
  readonly launch?: BotLaunchDto
  readonly permissionMode?: string
  readonly paused?: boolean
  readonly sidebarOrder?: number
  readonly whoCanAsk?: readonly BotWhoCanAskEntryDto[]
}

/** Request accepted by `updateBot`. */
export interface UpdateBotRequestDto {
  readonly requestId: string
  readonly botId: string
  readonly patch: UpdateBotPatchDto
  readonly expectedRev?: number
}

/** Request accepted by `archiveBot`. */
export interface ArchiveBotRequestDto {
  readonly requestId: string
  readonly botId: string
  readonly expectedRev?: number
}

/** Request accepted by `restoreBot`. */
export interface RestoreBotRequestDto {
  readonly requestId: string
  readonly botId: string
  readonly expectedRev?: number
}

/** Client-visible Bots change notification emitted on the Cordis event bus. */
export interface BotsChangedEvent {
  readonly revision: number
  readonly scope: 'bot' | 'activity' | 'worker' | 'group'
  readonly botId?: string
  readonly activityId?: string
}

/** Answer value supplied to `answerBlocker`. */
export interface BotBlockerAnswerDto {
  readonly kind: 'choice' | 'text'
  readonly value: string
}

/** Request accepted by `answerBlocker` once the write surface is enabled. */
export interface AnswerBlockerRequestDto {
  readonly requestId: string
  readonly activityId: string
  readonly expectedRev: number
  readonly askEventId: string
  readonly answer: BotBlockerAnswerDto
}

/** Wake outbox delivery states. */
export type WakeOutboxState = 'owed' | 'inflight' | 'sent' | 'dead'

/** Wake outbox source kinds; later slices add their own triggers under these kinds. */
export type WakeOutboxKind =
  | 'wake'
  | 'question-answered'
  | 'matter-event'
  | 'worker-settled'
  | 'group-mention'
  | 'human-directive'

/** Bounded group room context carried by a group mention digest item. */
export interface WakeDigestGroupContextDto {
  readonly roomId: string
  readonly messageId?: string
  readonly seq?: number
  readonly threadId?: string
  readonly author?: string
  readonly mention?: string
  readonly excerpt?: string
  readonly excerptBeforeChars?: number
  readonly excerptAfterChars?: number
  readonly chainId?: string
  readonly depth?: number
  readonly followUps?: 'steer' | 'queue'
  readonly replyTo?: string
}

/** One bounded structured fact included in a wake digest. */
export interface WakeDigestItemDto {
  readonly activityId?: string
  readonly displayId?: string
  readonly kind: string
  readonly fact: string
  readonly requiredAction: string
  readonly idempotencyKey: string
  readonly completedSteps?: readonly string[]
  readonly groupContext?: WakeDigestGroupContextDto
}

/** Owner-visible summary of one outbox row returned by `retryOutbox`. */
export interface WakeOutboxDto {
  readonly outboxId: string
  readonly botId: string
  readonly activityId?: string
  readonly kind: WakeOutboxKind
  readonly idempotencyKey: string
  readonly digestItem?: WakeDigestItemDto
  readonly followUps?: 'steer' | 'queue'
  readonly state: WakeOutboxState
  readonly attempts: number
  readonly replayCount: number
  readonly nextAttemptAt?: number
  readonly claimedBy?: string
  readonly leaseUntil?: number
  readonly messageId?: string
  readonly sentAt?: number
  readonly lastError?: string
  readonly createdAt: number
  readonly updatedAt: number
}

/** Automation trigger kind supported by `dshBots` owner-only methods. */
export type AutomationTriggerKind = 'schedule' | 'webhook'

/** Daily timing selector accepted by the Host schedule service. */
export interface AutomationDailyTimingDto {
  readonly time: string
  readonly time_zone: string
}

/** Weekly timing selector accepted by the Host schedule service. */
export interface AutomationWeeklyTimingDto {
  readonly time: string
  readonly time_zone: string
  readonly weekdays: readonly number[]
}

/** Five-field cron timing selector accepted by the Host schedule service. */
export interface AutomationCronTimingDto {
  readonly expression: string
  readonly time_zone: string
}

/** Schedule timing selector passed through to `ctx.schedule`; only the matching member is used. */
export interface AutomationTimingDto {
  readonly kind: 'after' | 'at' | 'every' | 'daily' | 'weekly' | 'cron' | 'rrule'
  readonly at?: string
  readonly after_seconds?: number
  readonly every_seconds?: number
  readonly daily?: AutomationDailyTimingDto
  readonly weekly?: AutomationWeeklyTimingDto
  readonly cron?: AutomationCronTimingDto
  readonly rrule?: string
}

/** Trigger projection of an automation. */
export interface AutomationTriggerDto {
  readonly kind: AutomationTriggerKind
  readonly timing?: AutomationTimingDto
  readonly subscriptionId?: string
  readonly events?: readonly string[]
}

/** Run history entry; never contains prompts, bodies, or secrets. */
export interface AutomationRunDto {
  readonly runId: string
  readonly automationId: string
  readonly trigger: 'schedule' | 'webhook' | 'manual'
  readonly status: 'scheduled' | 'triggered' | 'delivered' | 'failed' | 'dead' | 'skipped'
  readonly at: number
  readonly eventSeq?: string
  readonly subscriptionId?: string
  readonly scheduleMessageId?: string
  readonly errorCode?: string
  readonly summary?: string
}

/** Owner-visible automation read model; never contains webhook secrets or hashes. */
export interface AutomationDto {
  readonly automationId: string
  readonly botId: string
  readonly title: string
  readonly prompt: string
  readonly trigger: AutomationTriggerDto
  readonly enabled: boolean
  readonly scheduleId?: string
  readonly targetSessionId?: string
  readonly webhookSubscriptionId?: string
  readonly webhookEndpoint?: string
  readonly activityId?: string
  readonly scheduleAvailable?: boolean
  readonly degradedReason?: string
  readonly rev: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly lastRunAt?: number
  readonly lastRunStatus?: AutomationRunDto['status']
  readonly recentRuns?: readonly AutomationRunDto[]
}

/** Create request for one automation; owner-only and `requestId` idempotent. */
export interface CreateAutomationRequestDto {
  readonly requestId: string
  readonly botId: string
  readonly title: string
  readonly prompt: string
  readonly trigger: AutomationTriggerDto
  readonly enabled?: boolean
  readonly targetSessionId?: string
  readonly activityId?: string
}

/** Partial update accepted by `updateAutomation`. */
export interface UpdateAutomationPatchDto {
  readonly title?: string
  readonly prompt?: string
  readonly trigger?: AutomationTriggerDto
  readonly enabled?: boolean
  readonly targetSessionId?: string
  readonly activityId?: string
}

/** Update request for one automation with optimistic revision locking. */
export interface UpdateAutomationRequestDto {
  readonly requestId: string
  readonly automationId: string
  readonly patch: UpdateAutomationPatchDto
  readonly expectedRev?: number
}

/** Delete request for one automation. */
export interface DeleteAutomationRequestDto {
  readonly requestId: string
  readonly automationId: string
  readonly expectedRev?: number
}

/** Delete outcome for one automation. */
export interface DeleteAutomationResultDto {
  readonly automationId: string
  readonly deleted: boolean
}

/** Manual run-now request for one automation. */
export interface RunAutomationRequestDto {
  readonly requestId: string
  readonly automationId: string
}

/** Optional Bot filter for automation listing. */
export interface ListAutomationsOptionsDto {
  readonly botId?: string
}

/** Options for owner-only automation run history reads. */
export interface ListAutomationRunsOptionsDto {
  readonly automationId?: string
  readonly botId?: string
  readonly limit?: number
}

/** Group message delivery record owned by the outbox digest handoff. */
export interface GroupMessageDeliveryDto {
  readonly botId: string
  readonly messageId?: string
}

/** Author of one group room message. */
export interface GroupMessageAuthorDto {
  readonly kind: 'owner' | 'bot' | 'system'
  readonly id: string
  readonly name?: string
}

/** Chain-level budget ceilings applied to bot-to-bot group requests. */
export interface GroupChainBudgetsDto {
  readonly maxTokens?: number
  readonly maxToolCalls?: number
  readonly maxCostMicros?: number
}

/** Guardrail settings of one group room. */
export interface GroupRoomSettingsDto {
  readonly replyMode: 'mentions' | 'all'
  readonly maxRequestDepth: number
  readonly chainBudgets?: GroupChainBudgetsDto
}

/** Settings accepted when creating or updating a group room. */
export interface GroupRoomSettingsInputDto {
  readonly replyMode?: 'mentions' | 'all'
  readonly maxRequestDepth?: number
  readonly chainBudgets?: GroupChainBudgetsDto | null
}

/** Owner-visible group room read model. */
export interface GroupRoomDto {
  readonly roomId: string
  readonly name: string
  readonly memberBotIds: readonly string[]
  readonly channelId?: string
  readonly settings: GroupRoomSettingsDto
  readonly createdBy?: string
  readonly createdAt: number
  readonly updatedAt?: number
  readonly rev: number
}

/** Owner-visible group message read model. */
export interface GroupMessageDto {
  readonly messageId: string
  readonly roomId: string
  readonly threadId?: string
  readonly seq: number
  readonly author: GroupMessageAuthorDto
  readonly text: string
  readonly mentions: readonly string[]
  readonly followUps: 'steer' | 'queue'
  readonly effectiveFollowUps?: 'steer' | 'queue'
  readonly replyTo?: string
  readonly requestId?: string
  readonly chainId?: string
  readonly depth?: number
  readonly createdAt: number
  readonly deliveredTo: readonly GroupMessageDeliveryDto[]
  readonly ambiguousMentions?: readonly string[]
  readonly matter?: {
    readonly linked: boolean
    readonly matterChannelId?: string
    readonly matterMessageId?: string
    readonly errorCode?: string
  }
}

/** Group request lifecycle states for handoff and peer ask. */
export type GroupRequestState = 'sending' | 'sent' | 'failed' | 'unknown' | 'done'

/** Kind of a bot-to-bot group request. */
export type GroupRequestKind = 'handoff' | 'peer'

/** Owner-visible group request read model. */
export interface GroupRequestDto {
  readonly requestId: string
  readonly roomId: string
  readonly fromBotId: string
  readonly toBotId: string
  readonly kind: GroupRequestKind
  readonly state: GroupRequestState
  readonly payload?: string
  readonly depth: number
  readonly chainId: string
  readonly retries: number
  readonly messageId?: string
  readonly lastError?: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly rev: number
}

/** Create request accepted by owner-only `createGroupRoom`. */
export interface CreateGroupRoomRequestDto {
  readonly requestId: string
  readonly name: string
  readonly memberBotIds: readonly string[]
  readonly channelId?: string
  readonly settings?: GroupRoomSettingsInputDto
}

/** Partial room changes accepted by `updateGroupRoom`. */
export interface UpdateGroupRoomPatchDto {
  readonly name?: string
  readonly memberBotIds?: readonly string[]
  readonly channelId?: string | null
  readonly settings?: GroupRoomSettingsInputDto
}

/** Update request accepted by owner-only `updateGroupRoom`. */
export interface UpdateGroupRoomRequestDto {
  readonly requestId: string
  readonly roomId: string
  readonly patch: UpdateGroupRoomPatchDto
  readonly expectedRev?: number
}

/** Options accepted by `listGroupMessages`. */
export interface ListGroupMessagesOptionsDto {
  readonly roomId: string
  readonly threadId?: string
  readonly sinceSeq?: number
  readonly limit?: number
}

/** Owner-authored group message accepted by `sendGroupMessage`. */
export interface SendGroupMessageRequestDto {
  readonly requestId: string
  readonly roomId: string
  readonly text: string
  readonly mentions?: readonly string[]
  readonly followUps?: 'steer' | 'queue'
  readonly threadId?: string
  readonly replyTo?: string
}

/** Result returned by group message sends (quiet suppresses the room message). */
export interface GroupSendResultDto {
  readonly quiet: boolean
  readonly message?: GroupMessageDto
  readonly effectiveFollowUps: 'steer' | 'queue'
  readonly deliveredTo: readonly GroupMessageDeliveryDto[]
  readonly ambiguousMentions: readonly string[]
}

/** Options accepted by `listGroupRequests`. */
export interface ListGroupRequestsOptionsDto {
  readonly roomId?: string
  readonly state?: GroupRequestState
  readonly limit?: number
}

/** Request accepted by owner-only `acknowledgeGroupRequest`. */
export interface AcknowledgeGroupRequestDto {
  readonly requestId: string
  readonly groupRequestId: string
  readonly result?: string
}

/** Host-side webhook event ingress request (owner-only Remote extension point). */
export interface IngestAutomationEventRequestDto {
  readonly subscriptionId: string
  readonly eventSeq: string
  readonly eventType?: string
  readonly summary?: string
}
