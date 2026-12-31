// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export {}

/** DSH Web process state as the worker knows it. */
export type DshState = 'stopped' | 'starting' | 'running' | 'error'

/** Whether an Orca built-in browser tab showing Matter v3 exists in the target workspace. */
export type TabState = 'open' | 'none' | 'unknown'

export type MatterErrorCode =
  | 'no_focused_workspace'
  | 'invalid_target'
  | 'selector_not_found'
  | 'workspace_lookup_failed'
  | 'unsupported_host'
  | 'cli_unavailable'
  | 'cli_timeout'
  | 'browser_tab_not_found'
  | 'dsh_start_failed'
  | 'disposed'
  | 'action_failed'

export interface MatterTokenState {
  configured: boolean
  source: 'secret' | 'file' | 'launchctl' | null
}

export interface MatterTargetSummary {
  label: string
  selector: string
  source?: 'configured' | 'focused'
}

export interface MatterLauncherStatus {
  dsh: DshState
  tab: TabState
  /** Safe, already-redacted explanation (never a URL or token), or null. */
  detail: string | null
  /** Safe error from the latest failed open/start, preserved separately from warnings. */
  error: string | null
  /** Non-fatal warnings (profile sync, token, cross-workspace tabs), preserved across failures. */
  warnings: string[]
  /** The target workspace the launcher resolves to, when one is known. */
  target: MatterTargetSummary | null
  token: MatterTokenState
}

export interface MatterOpenResult {
  outcome: 'opened' | 'reused' | 'error'
  code: MatterErrorCode | null
  /** Safe, already-redacted message suitable for the panel and command palette. */
  message: string
  status: MatterLauncherStatus
}

export interface MatterActionOutcome {
  ok: boolean
  message: string
  status: MatterLauncherStatus
}

declare module 'orca' {
  interface PluginRequests {
    /** Reads the DSH Web and Orca browser-tab state without starting anything. */
    'matter.status': { output: MatterLauncherStatus }
    /** Starts DSH Web if needed and opens or reuses the Matter v3 tab in Orca's built-in browser. */
    'matter.open': { output: MatterOpenResult }
    /** Stores MATTER_TOKEN in the plugin's own encrypted secrets (`secrets:own`). */
    'matter.saveToken': { input: { token: string }; output: MatterActionOutcome }
    /** Removes MATTER_TOKEN from `secrets:own`. */
    'matter.clearToken': { output: MatterActionOutcome }
    /** Stores the currently focused workspace as the fixed `worktree` setting. */
    'matter.pinWorktree': { output: MatterActionOutcome }
  }
  interface PluginPanelEvents {
    /** Worker-pushed status updates (workspace changes, settings changes, open progress). */
    'matter.status.changed': MatterLauncherStatus
  }
}
