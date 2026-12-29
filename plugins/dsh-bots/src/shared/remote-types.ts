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

/** One skill available to a Bot home directory (matches the native model-visible catalog). */
export interface BotSkillDto {
  readonly name: string
  readonly description?: string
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
  /** Pre-v2 Home session id kept read-only; never receives new deliveries. */
  readonly legacyHomeSessionId?: string
  /** Matter member id bound to this Bot as an Agent Channel participant. */
  readonly matterMemberId?: string
  readonly whoCanAskCount?: number
  readonly skillsCount?: number
  readonly lastActiveAt?: number
  readonly paused?: boolean
  readonly lastMessagePreview?: string
  readonly lastMessageAt?: number
  readonly counts?: BotCountsDto
  /** Bot home directory path, for the Matter member-page read model. */
  readonly homeDir?: string
  /** Bot folder slug under the bots root (read-only). */
  readonly folder?: string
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
  /** Whether the Bot can still create or repair a Home session (no legacy lock in progress). */
  readonly homeSessionAvailable?: boolean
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

/** Options accepted by `listWorkerRuns`; R3 filters by Matter issue and worker run. */
export interface ListWorkerRunsOptionsDto {
  readonly botId?: string
  readonly issueId?: string
  readonly workerRunId?: string
  readonly limit?: number
}

/** Request for one controlled assignee write on a Matter issue. */
export interface AssignIssueRequestDto {
  readonly requestId: string
  readonly issueId: string
  /** Explicit member ids; mutually exclusive with `toBotId`/`clear`. */
  readonly memberIds?: readonly string[]
  /** Reassign to this Bot's Matter member id (`matterMemberId`). */
  readonly toBotId?: string
  /** Clear all assignees. */
  readonly clear?: boolean
  /** Revision the caller read; a stale value conflicts without overwriting. */
  readonly expectedRev?: number
  /** Calling Bot id; when present the issue must be bound to this Bot. */
  readonly botId?: string
}

/** Request for one gated status write on a Matter issue. */
export interface SetIssueStatusRequestDto {
  readonly requestId: string
  readonly issueId: string
  readonly status: string
  readonly baseRev: number
  readonly noDeliverableReason?: string
  readonly botId?: string
  readonly force?: boolean
  readonly forceReason?: string
}

/** Request for one controlled issue comment. */
export interface AddIssueCommentRequestDto {
  readonly requestId: string
  readonly issueId: string
  readonly md: string
  readonly botId?: string
}

/** Gate verdict returned with a controlled write. */
export interface IssueWriteGateDto {
  readonly allowed: boolean
  readonly code: string
  readonly reason: string
}

/** Result of one controlled Matter issue write. */
export interface IssueWriteResultDto {
  readonly issue: {
    readonly issueId: string
    readonly status: string
    readonly rev: number
    readonly assignees?: readonly string[]
  }
  readonly intentId: string
  readonly intentState: string
  readonly duplicate: boolean
  readonly gate?: IssueWriteGateDto
}

/** One persisted Matter write intent, as the owner reads it. */
export interface IssueIntentDto {
  readonly intentId: string
  readonly kind: string
  readonly state: 'pending' | 'confirmed' | 'stale' | 'failed'
  readonly attempts: number
  readonly issueId?: string
  readonly requestId?: string
  readonly sourceId?: string
  readonly baseRev?: number
  readonly commentId?: string
  readonly resultSummary?: string
  readonly errorCode?: string
  readonly errorSummary?: string
  readonly createdAt: number
  readonly updatedAt: number
}

/** Options accepted by `listIssueIntents`. */
export interface ListIssueIntentsOptionsDto {
  readonly issueId?: string
  readonly state?: 'pending' | 'confirmed' | 'stale' | 'failed'
  readonly kind?: string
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
  /** Matter issue this run executes, when bound; replaces the retired Activity id. */
  readonly issueId?: string
  readonly botId: string
  readonly hostId?: string
  readonly adapter: WorkerRunAdapter
  readonly status: WorkerRunStatus
  readonly sessionId?: string
  readonly worktree?: string
  readonly worktreeAdapter?: 'dsh-worktrees' | 'worktree-adapter'
  readonly prUrl?: string
  readonly attempt: number
  readonly maxAttempts?: number
  readonly startedAt?: number
  readonly finishedAt?: number
  readonly summary?: string
  readonly evidence?: readonly WorkerRunEvidenceDto[]
  readonly links?: readonly WorkerRunLinkDto[]
  readonly error?: { readonly code: string; readonly message: string; readonly retryable: boolean }
  readonly updatedAt?: number
}

/** One evidence reference reported by a settled worker run. */
export interface WorkerRunEvidenceDto {
  readonly kind: string
  readonly ref: string
  readonly note?: string
}

/** One external link reported by a settled worker run. */
export interface WorkerRunLinkDto {
  readonly kind: string
  readonly value: string
}

/** Request accepted by `createBot` once the write surface is enabled. */
export interface CreateBotRequestDto {
  readonly requestId: string
  /** Execution host id; defaults to `local`, or `ssh:<alias>` for a configured SSH execution host. */
  readonly hostId?: string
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
  /** Bind or clear the Matter member id used as the Bot's Agent Channel participant identity. */
  readonly matterMemberId?: string | null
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
  readonly scope: 'bot' | 'worker' | 'group' | 'link'
  readonly botId?: string
  readonly issueId?: string
  readonly workerRunId?: string
  readonly linkId?: string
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

/** One bounded structured fact included in a wake digest. */
export interface WakeDigestItemDto {
  /** Matter issue context, when known; replaces the retired Activity id. */
  readonly issueId?: string
  readonly workerRunId?: string
  readonly kind: string
  readonly fact: string
  readonly requiredAction: string
  readonly idempotencyKey: string
  readonly completedSteps?: readonly string[]
}

/** Owner-visible summary of one outbox row returned by `retryOutbox`. */
export interface WakeOutboxDto {
  readonly outboxId: string
  readonly botId: string
  readonly issueId?: string
  readonly workerRunId?: string
  /** Matter Agent Channel context for channel-event digests (R5). */
  readonly channelId?: string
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

/** Owner-visible automation rule read model; task and history live in `ctx.schedule`. */
export interface AutomationDto {
  readonly automationId: string
  readonly botId: string
  readonly title: string
  /** Prompt read through from the referenced `ctx.schedule` task when available. */
  readonly prompt?: string
  readonly trigger: AutomationTriggerDto
  readonly enabled: boolean
  /** Referenced `ctx.schedule` task id; Bots never copies the task or its history. */
  readonly scheduleId?: string
  readonly targetSessionId?: string
  /** Referenced Matter Agent Channel webhook subscription (`WHK-n`), when one is bound. */
  readonly webhookSubscriptionId?: string
  readonly channelId?: string
  readonly issueId?: string
  /** Whether `ctx.schedule` is mounted right now (schedule rules are read-only while absent). */
  readonly scheduleAvailable?: boolean
  /** Whether the experimental `ctx.webhookRuntime` is mounted right now. */
  readonly webhookRuntimeAvailable?: boolean
  readonly degradedReason?: string
  readonly rev: number
  readonly createdAt: number
  readonly updatedAt: number
}

/** Create request for one automation; owner-only and `requestId` idempotent. */
export interface CreateAutomationRequestDto {
  readonly requestId: string
  readonly botId: string
  readonly title: string
  /** Required for schedule rules (stored by `ctx.schedule`); optional for webhook rules. */
  readonly prompt?: string
  readonly trigger: AutomationTriggerDto
  readonly enabled?: boolean
  readonly targetSessionId?: string
  readonly issueId?: string
  readonly channelId?: string
}

/** Partial update accepted by `updateAutomation`. */
export interface UpdateAutomationPatchDto {
  readonly title?: string
  readonly prompt?: string
  readonly trigger?: AutomationTriggerDto
  readonly enabled?: boolean
  readonly targetSessionId?: string
  readonly issueId?: string
  readonly channelId?: string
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

/** Chain-level budget ceilings kept in room policy (enforcement now lives in Agent Channel). */
export interface GroupChainBudgetsDto {
  readonly maxTokens?: number
  readonly maxToolCalls?: number
  readonly maxCostMicros?: number
}

/** Bots-owned room policy stored beside the room↔channel mapping. */
export interface GroupRoomSettingsDto {
  readonly replyMode: 'mentions' | 'all'
  readonly maxRequestDepth: number
  readonly chainBudgets?: GroupChainBudgetsDto
}

/** Settings accepted when creating or updating one mapping row (service-level). */
export interface GroupRoomSettingsInputDto {
  readonly replyMode?: 'mentions' | 'all'
  readonly maxRequestDepth?: number
  readonly chainBudgets?: GroupChainBudgetsDto | null
}

/** Read-only room↔Agent Channel mapping projected by `dshBots/listChannelLinks`. */
export interface ChannelLinkDto {
  readonly roomId: string
  readonly name: string
  readonly channelId?: string
  readonly memberBotIds: readonly string[]
  readonly replyMode: 'mentions' | 'all'
  readonly maxRequestDepth: number
  readonly chainBudgets?: GroupChainBudgetsDto
}

/** One selectable answer option of a Bot ask (`bots/ask`). */
export interface IssueAskOptionDto {
  readonly key: string
  readonly label: string
}

/** Pending owner question attached to an issue's secondary state (`bots/ask`). */
export interface IssueAskDto {
  readonly askId: string
  readonly question: string
  readonly options: readonly IssueAskOptionDto[]
  readonly recommendedKey?: string
  readonly multi?: boolean
  readonly askFreeText?: boolean
  readonly askedAt: number
  readonly askedBy?: string
}

/** Non-terminal or terminal worker reference attached to an issue state. */
export interface IssueWorkerRefDto {
  readonly workerRunId: string
  readonly status: WorkerRunStatus
  readonly startedAt?: number
  readonly prUrl?: string
  readonly issueId?: string
}

/** Secondary activity state of one issue (`dshBots/listIssueStates`). */
export interface IssueSecondaryStateDto {
  readonly issueId: string
  readonly issueTitle: string
  readonly botId: string
  readonly botName: string
  readonly state?: 'working' | 'waiting' | 'needs_you' | 'reviewing'
  readonly since: number
  readonly ask?: IssueAskDto
  readonly worker?: IssueWorkerRefDto
  readonly actorId?: string
}

/** Owner-only answer write (`dshBots/answerAsk`). */
export interface AnswerAskRequestDto {
  readonly requestId: string
  readonly issueId: string
  readonly askId: string
  readonly choices?: readonly string[]
  readonly text?: string
}

/** Result of `dshBots/answerAsk`. */
export interface AnswerAskResultDto {
  readonly ok: boolean
  readonly code?: 'ask-not-found' | 'ask-already-answered' | 'invalid' | 'forbidden' | 'matter-unavailable'
  readonly answeredAt?: number
}
