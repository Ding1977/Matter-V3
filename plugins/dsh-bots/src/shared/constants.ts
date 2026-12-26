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
/** Storage domain format version. */
export const BOTS_STORAGE_VERSION = 1
/** Default coordinator preset id for Bot Home sessions. */
export const BOTS_PRESET_ID = 'matter'
/** Default worker preset id for Worker sessions and subagents. */
export const BOTS_WORKER_PRESET_ID = 'matter-worker'

/** Host service key for the read-only Bot projection consumed by ui-matter. */
export const MATTER_BOT_PROJECTION_SERVICE = 'matterBotProjection'
/** Host service key for the wake outbox delivery service (S3). */
export const BOTS_WAKE_SERVICE = 'matterBotsWake'
/** Host service key for the base job scheduler (S3). */
export const BOTS_SCHEDULER_SERVICE = 'matterBotsScheduler'
/** Host service key for in-process Bots metrics (S3). */
export const BOTS_METRICS_SERVICE = 'matterBotsMetrics'
/** Host service key for the shared Activity domain service (internal integrations). */
export const BOTS_ACTIVITY_SERVICE = 'matterBotsActivity'
/** Host service key for the guarded Activity transition writer (internal integrations). */
export const BOTS_TRANSITION_SERVICE = 'matterBotsTransition'
/** Host service key for the Matter binding, intents, and event loop (S4). */
export const BOTS_MATTER_SERVICE = 'matterBotsMatter'
/** Host service key for the WorkerRun service (S5a). */
export const BOTS_WORKERS_SERVICE = 'matterBotsWorkers'
/** Host service key for the managed WorktreeManager (S5a). */
export const BOTS_WORKTREE_SERVICE = 'matterBotsWorktree'
/** Host service key for the Automations service (S5b). */
export const BOTS_AUTOMATIONS_SERVICE = 'matterBotsAutomations'
/** Host service key for the group chat service (S6). */
export const BOTS_GROUPS_SERVICE = 'matterBotsGroups'
