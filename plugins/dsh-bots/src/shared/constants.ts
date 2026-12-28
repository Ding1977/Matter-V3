/** Shared identifiers for the Matter Bots host and client halves. */
export const BOTS_PACKAGE_NAME = '@matter/dsh-bots'
/** Cordis plugin label and bundle patch row id. */
export const BOTS_PLUGIN_NAME = 'dsh-bots'
/** Typert Remote wire namespace published by the host. */
export const BOTS_REMOTE_NAMESPACE = 'dshBots'
/** Cordis event emitted when a client-visible Bots read model changes. */
export const BOTS_CHANGED_EVENT = 'dshBots/changed'
/** Storage domain name reserved for plugin-owned durable state. */
export const BOTS_STORAGE_DOMAIN = 'dsh_bots'
/** Storage domain format version (R5 thinned `group_rooms`/`automations`; #186 removed the frozen legacy table declarations without bumping). */
export const BOTS_STORAGE_VERSION = 5
/** Storage formats readable by the v5 domain declaration. */
export const BOTS_COMPATIBLE_STORAGE_VERSIONS = [1, 2, 3, 4] as const
/** Default coordinator preset id for Bot Home sessions (renamed from `matter` in v1 R1). */
export const BOTS_PRESET_ID = 'matter-bot'
/** Default worker preset id for Worker sessions and subagents. */
export const BOTS_WORKER_PRESET_ID = 'matter-worker'
/** Experimental `ctx.webhookRuntime` provider kind the thin automation entry registers for. */
export const AUTOMATION_WEBHOOK_KIND = 'dsh-bots-automation'
/** Matter Channel event-source cursor key in `event_cursors`. */
export const AUTOMATION_CHANNEL_CURSOR_PREFIX = 'automation-channel-'

/** Host service key for the scoped Bot tool toolkit (definitions + ownership index). */
export const BOTS_TOOLKIT_SERVICE = 'matterBotsToolkit'
/** Host service key for the read-only Bot projection consumed by ui-matter. */
export const MATTER_BOT_PROJECTION_SERVICE = 'matterBotProjection'
/** Host service key for the wake outbox delivery service (S3). */
export const BOTS_WAKE_SERVICE = 'matterBotsWake'
/** Host service key for the base job scheduler (S3). */
export const BOTS_SCHEDULER_SERVICE = 'matterBotsScheduler'
/** Host service key for in-process Bots metrics (S3). */
export const BOTS_METRICS_SERVICE = 'matterBotsMetrics'
/** Host service key for the shared session-layer BotsStore (domain lifecycle, idempotency, revisions). */
export const BOTS_STORE_SERVICE = 'matterBotsStore'
/** Host service key for the TaskProjection Timeline adapter. */
export const BOTS_PROJECTION_SERVICE = 'matterBotsProjection'
/** Host service key for the Matter issue-write bridge, intents, and event loop. */
export const BOTS_MATTER_SERVICE = 'matterBotsMatter'
/** Host service key for the WorkerRun service (S5a). */
export const BOTS_WORKERS_SERVICE = 'matterBotsWorkers'
/** Host service key for the managed WorktreeManager (S5a). */
export const BOTS_WORKTREE_SERVICE = 'matterBotsWorktree'
/** Host service key for the Automations service (S5b). */
export const BOTS_AUTOMATIONS_SERVICE = 'matterBotsAutomations'
/** Host service key for the thin channel-mapping service (R5). */
export const BOTS_GROUPS_SERVICE = 'matterBotsGroups'
