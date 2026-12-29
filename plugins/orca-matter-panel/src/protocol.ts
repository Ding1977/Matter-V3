// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export {}

/** DSH Web process state as the worker knows it. */
export type DshState = 'stopped' | 'starting' | 'running' | 'error'

/** Whether an Orca built-in browser tab showing Matter v3 exists. */
export type TabState = 'open' | 'none' | 'unknown'

export interface MatterLauncherStatus {
  dsh: DshState
  tab: TabState
  /** Safe, already-redacted explanation (never a URL or token), or null. */
  detail: string | null
  /** The fixed target workspace the launcher resolves to, when one is known. */
  target?: { label: string; selector: string } | null
}

export interface MatterOpenResult {
  outcome: 'opened' | 'reused' | 'error'
  /** Safe, already-redacted message suitable for the panel and command palette. */
  message: string
  status: MatterLauncherStatus
}

declare module 'orca' {
  interface PluginRequests {
    /** Reads the DSH Web and Orca browser-tab state without starting anything. */
    'matter.status': { output: MatterLauncherStatus }
    /** Starts DSH Web if needed and opens or reuses the Matter v3 tab in Orca's built-in browser. */
    'matter.open': { output: MatterOpenResult }
  }
  interface PluginPanelEvents {}
}
