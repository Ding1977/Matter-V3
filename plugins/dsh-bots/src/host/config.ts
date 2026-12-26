/**
 * Host configuration for `@matter/dsh-bots`.
 *
 * Only JSON-synced fields are visible through DSH configuration surfaces;
 * credentials and endpoint secrets are never stored in this config.
 */
import type { Volatile } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'

/**
 * Worker adapter identifiers supported by the S5a surface.
 * `orca-orcad` and `matter-channel` are reserved for S5b and report unavailable.
 */
export const WORKER_ADAPTER_NAMES = [
  'dsh-session',
  'opencode2',
  'claude-acp',
  'codex-acp',
  'orca-orcad',
  'matter-channel',
] as const

/** Union of supported Worker adapter identifiers. */
export type WorkerAdapterName = (typeof WORKER_ADAPTER_NAMES)[number]

/** Orchestrator mode for the optional Orca bridge. */
export type OrcaMode = 'disabled' | 'matter-handoff' | 'orcad'

/** Sidebar shell selection for the S7a UI switch. */
export type SidebarShellMode = 'dsh-bots' | 'official'

/**
 * Deployment default for `Config.ui.sidebarShell`: the Matter shell unless the
 * isolation/deployment environment opts into the official fallback.
 * @param env - process environment (injectable for tests).
 */
export function sidebarShellDefault(env: Readonly<Record<string, string | undefined>> = process.env): SidebarShellMode {
  return env['DSH_BOTS_SIDEBAR_SHELL'] === 'official' ? 'official' : 'dsh-bots'
}

/** Worker execution and output defaults. */
export interface WorkersConfig {
  defaultAdapter: WorkerAdapterName
  commands: Record<string, string>
  timeoutMs: number
  outputMaxBytes: number
}

/** Wake delivery loop limits. */
export interface WakeConfig {
  pollMs: number
  maxAttempts: number
  digestMaxItems: number
  digestMaxBytes: number
}

/** Scheduler queue, lease, and concurrency limits. */
export interface SchedulerConfig {
  pollMs: number
  maxConcurrentWorkersPerHost: number
  maxConcurrentWorkersPerBot: number
  leaseMs: number
  heartbeatMs: number
  maxAttempts: number
}

/** Optional Matter binding and event polling configuration. */
export interface MatterConfig {
  baseUrl?: string
  credentialRef: string
  workspaceId?: string
  eventsPath: string
  pollFallbackMs: number
  /** Matter channel id (CHN-n) used by MatterAdapter handoffs. */
  channelId: string
  /** Assignee member id of handoffs requested by MatterAdapter. */
  assigneeId: string
  /** Handoff status poll interval for MatterAdapter wait/status. */
  channelPollMs: number
}

/** Optional Orca bridge configuration. */
export interface OrcaConfig {
  mode: OrcaMode
  orcadUrl?: string
  credentialRef?: string
  /** Matter channel id (CHN-n) used by OrcaAdapter matter-handoff mode. */
  channelId: string
  /** Assignee member id (orca-bridge-worker) for handoffs in matter-handoff mode. */
  assigneeId: string
  /** Orcad worker status poll interval in milliseconds. */
  pollMs: number
  /** Orca repository selector used by orcad workerStart. */
  repo: string
  /** Orca agent used by orcad workerStart. */
  agent: string
  /** Optional Orca model id used by orcad workerStart. */
  model: string
  /** Orca worktree selector used by orcad workerStart (new-child|new-top-level). */
  worktree: string
  /** Orca setup mode used by orcad workerStart (run|skip|inherit). */
  setup: string
  /** Optional existing Orca terminal handle passed as workerStart `terminal` instead of `agent`. */
  terminalHandle: string
  /** Task title prefix used for Orca worker starts. */
  taskTitlePrefix: string
  /** Orcad RPC request timeout in milliseconds. */
  requestTimeoutMs: number
  /** Consecutive status poll failures tolerated by orcad wait before failing the attempt. */
  maxPollErrors: number
}

/** Automation webhook endpoint configuration. */
export interface AutomationsConfig {
  /** DSH webServer path prefix for inbound automation webhook events. */
  webhookPath: string
  /** Credential reference for the inbound webhook bearer token; never the token itself. */
  webhookCredentialRef: string
}

/** Managed worktree settings. */
export interface WorktreeConfig {
  enabled: boolean
  basePath?: string
  branchPrefix: string
  keepRemovedNames: boolean
  lockTtlMs: number
}

/** Optional DSH execution-host (SSH) usage. */
export interface ExecHostConfig {
  enabled: boolean
  aliases?: string[]
}

/** Group chat guardrails. */
export interface GroupsConfig {
  replyMode: 'mentions' | 'all'
  maxRequestDepth: number
  chainBudgets?: {
    maxTokens?: number
    maxToolCalls?: number
    maxCostMicros?: number
  }
}

/** Data retention periods in days. */
export interface RetentionConfig {
  eventsDays: number
  workerRunsDays: number
  outboxSentDays: number
  outboxDeadDays: number
  idempotencyDays: number
}

/** UI-related feature flags. */
export interface UiConfig {
  sidebarShell: SidebarShellMode
}

/** Plugin configuration resolved by the Cordis loader. */
export interface Config {
  enabled: boolean
  botsRoot: string
  agentPreset: string
  workerPreset: string
  workers: WorkersConfig
  defaultPermissionMode?: string
  defaultLaunch: {
    model?: string
    options?: Record<string, unknown>
  }
  wake: WakeConfig
  scheduler: SchedulerConfig
  matter: MatterConfig
  orca: OrcaConfig
  automations: AutomationsConfig
  worktree: WorktreeConfig
  execHost: ExecHostConfig
  groups: GroupsConfig
  retention: RetentionConfig
  ui: Volatile<UiConfig | undefined>
}

const workerAdapterSchema = Schema.union([...WORKER_ADAPTER_NAMES] as const)
const orcaModeSchema = Schema.union(['disabled', 'matter-handoff', 'orcad'] as const)
const sidebarShellSchema = Schema.union(['dsh-bots', 'official'] as const)

/** Schemastery schema applied by the Cordis loader before `apply`. */
export const Config: Schema<Config> = Schema.object({
  enabled: Schema.boolean().default(true)
    .description('Master switch for the Matter Bots host plugin.'),
  botsRoot: Schema.string().default('~/.dsh/bots')
    .description('Root of Bot home directories; point at ~/.orca/bots to share assets with Orca.'),
  agentPreset: Schema.string().default('matter')
    .description('Agent preset used for Bot Home sessions.'),
  workerPreset: Schema.string().default('matter-worker')
    .description('Agent preset used for Worker sessions and subagents.'),
  workers: Schema.object({
    defaultAdapter: workerAdapterSchema.default('dsh-session')
      .description('Default worker adapter; dsh-session creates an internal top-level worker session.'),
    commands: Schema.dict(Schema.string()).default({})
      .description('Executable path overrides for external adapters, keyed by opencode2, claude-acp, or codex-acp.'),
    timeoutMs: Schema.natural().min(1).default(600000)
      .description('Default worker execution timeout in milliseconds.'),
    outputMaxBytes: Schema.natural().min(1).default(65536)
      .description('Maximum captured worker output per stream.'),
  }),
  defaultPermissionMode: Schema.string()
    .description('Optional dsh-permission-presets preset name for new Bots; omitted uses the Host default.'),
  defaultLaunch: Schema.object({
    model: Schema.string(),
    options: Schema.dict(Schema.any()).default({}),
  }),
  wake: Schema.object({
    pollMs: Schema.natural().min(1).default(500)
      .description('Wake outbox poll interval.'),
    maxAttempts: Schema.natural().min(1).default(6)
      .description('Maximum wake delivery attempts before dead-lettering.'),
    digestMaxItems: Schema.natural().min(1).default(20)
      .description('Maximum digest items delivered in one wake message.'),
    digestMaxBytes: Schema.natural().min(1).default(4096)
      .description('Maximum serialized digest size in bytes.'),
  }),
  scheduler: Schema.object({
    pollMs: Schema.natural().min(1).default(500),
    maxConcurrentWorkersPerHost: Schema.natural().min(1).default(4),
    maxConcurrentWorkersPerBot: Schema.natural().min(1).default(2),
    leaseMs: Schema.natural().min(1).default(30000),
    heartbeatMs: Schema.natural().min(1).default(10000),
    maxAttempts: Schema.natural().min(1).default(6),
  }),
  matter: Schema.object({
    baseUrl: Schema.string().default('')
      .description('Matter base URL; empty disables Matter binding and runs locally.'),
    credentialRef: Schema.string().default('MATTER_BOT_PAT')
      .description('Credential reference for the Matter Bot PAT; the secret itself is never stored in config.'),
    workspaceId: Schema.string().default('')
      .description('Optional Matter workspace id.'),
    eventsPath: Schema.string().default('/api/v1/events')
      .description('Matter SSE event stream path.'),
    pollFallbackMs: Schema.natural().min(1).default(30000)
      .description('Fallback polling interval when the SSE stream is unavailable.'),
    channelId: Schema.string().default('')
      .description('Matter Agent Channel id (CHN-n) used by MatterAdapter handoffs; empty marks matter-channel unavailable.'),
    assigneeId: Schema.string().default('')
      .description('Assignee member id that receives MatterAdapter handoffs; empty marks matter-channel unavailable.'),
    channelPollMs: Schema.natural().min(1).default(2000)
      .description('MatterAdapter handoff status poll interval in milliseconds.'),
  }),
  orca: Schema.object({
    mode: orcaModeSchema.default('disabled')
      .description('Orca integration mode; disabled until a deployment opts in.'),
    orcadUrl: Schema.string().default('http://127.0.0.1:6768'),
    credentialRef: Schema.string().default('ORCA_ORCAD_TOKEN'),
    channelId: Schema.string().default('')
      .description('Matter channel id used by OrcaAdapter matter-handoff mode.'),
    assigneeId: Schema.string().default('')
      .description('Matter assignee (orca-bridge-worker) for OrcaAdapter matter-handoff mode.'),
    pollMs: Schema.natural().min(1).default(2000)
      .description('OrcaAdapter status poll interval in milliseconds.'),
    repo: Schema.string().default('')
      .description('Orca repository selector for orcad workerStart; empty marks orca-orcad orcad mode unavailable.'),
    agent: Schema.string().default('opencode'),
    model: Schema.string().default(''),
    worktree: Schema.string().default('new-child'),
    setup: Schema.string().default('skip'),
    terminalHandle: Schema.string().default('')
      .description('Optional existing Orca terminal handle for orcad workerStart; empty uses the configured agent.'),
    taskTitlePrefix: Schema.string().default('Matter Bot'),
    requestTimeoutMs: Schema.natural().min(1).default(15000),
    maxPollErrors: Schema.natural().min(1).default(5),
  }),
  automations: Schema.object({
    webhookPath: Schema.string().default('/api/dsh-bots/automations/events')
      .description('DSH webServer path for inbound automation webhook events.'),
    webhookCredentialRef: Schema.string().default('DSH_BOTS_WEBHOOK_TOKEN')
      .description('Credential reference for the inbound automation webhook bearer token.'),
  }),
  worktree: Schema.object({
    enabled: Schema.boolean().default(true),
    basePath: Schema.string().default('~/.dsh/bots/worktrees'),
    branchPrefix: Schema.string().default('bot/'),
    keepRemovedNames: Schema.boolean().default(true),
    lockTtlMs: Schema.natural().min(1).default(300000),
  }),
  execHost: Schema.object({
    enabled: Schema.boolean().default(false),
    aliases: Schema.array(Schema.string()).default([]),
  }),
  groups: Schema.object({
    replyMode: Schema.union(['mentions', 'all'] as const).default('mentions'),
    maxRequestDepth: Schema.natural().min(0).default(4),
    chainBudgets: Schema.object({
      maxTokens: Schema.natural(),
      maxToolCalls: Schema.natural(),
      maxCostMicros: Schema.natural(),
    }),
  }),
  retention: Schema.object({
    eventsDays: Schema.natural().min(0).default(90),
    workerRunsDays: Schema.natural().min(0).default(90),
    outboxSentDays: Schema.natural().min(0).default(7),
    outboxDeadDays: Schema.natural().min(0).default(30),
    idempotencyDays: Schema.natural().min(0).default(7),
  }),
  ui: Schema.object({
    sidebarShell: sidebarShellSchema.default(sidebarShellDefault())
      .description('Sidebar shell selection; the official shell remains the fallback.'),
  }).volatile()
    .description('Browser-synced UI switches; the Client face reads sidebarShell to choose the shell.'),
})
