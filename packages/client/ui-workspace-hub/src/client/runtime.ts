/**
 * Thin bridge from React to the DSH Client services and optional contributors.
 * The shell (index.ts) calls createRuntime once per plugin activation.
 */

import type {
  ArchiveActivityView, ArchiveSessionResult, ChangeRequestMap, ChangeRequestStateView, JobViewLike, JobsSnapshotLike,
  SessionSearchArchivedScope, SessionSearchItemView, SessionSearchResultView, WorktreeCheckView,
} from "./types.ts"
import { summarizeWorktreeCheck } from "./model.ts"

export interface LocaleSnapshotLike {
  readonly active: string
  readonly revision: number
}

export interface ShortcutCatalogEntryLike {
  readonly id: string
  readonly keys: readonly string[]
  readonly label: string
  readonly conflicts: readonly string[]
  readonly issue: unknown | null
}

export interface JobsClientLike {
  readonly state: {
    getSnapshot(): JobsSnapshotLike
    subscribe(listener: () => void): () => void
  }
  watchRows(sessionId: string): () => void
}

/** Minimal structural frame of DSH 0.4.0-rc.1 `ISessions.searchStream`. */
interface SessionSearchStreamItemLike {
  readonly sessionId: string
  readonly snippet: string
}

type SessionSearchStreamFrameLike =
  | { readonly type: "matches"; readonly items: readonly SessionSearchStreamItemLike[] }
  | {
    readonly type: "done"
    readonly hasMore: boolean
    readonly available: boolean
    readonly complete: boolean
  }

interface ChangeRequestFrameLike {
  readonly type: "baseline" | "changed"
  readonly states: readonly ChangeRequestStateView[]
}

export interface ForgePanelRemoteLike {
  changeRequestStates(signal: AbortSignal): AsyncIterable<ChangeRequestFrameLike>
  follow(sessionId: string, signal: AbortSignal): AsyncIterable<unknown>
}

export interface HomeRuntime {
  readonly getLocaleSnapshot: () => LocaleSnapshotLike
  readonly subscribeLocale: (listener: () => void) => () => void
  readonly getShortcuts: () => readonly ShortcutCatalogEntryLike[]
  readonly subscribeShortcuts: (listener: () => void) => () => void
  readonly searchResultLimit: number
  readonly refreshProjections: (sessionId: string) => Promise<void>
  readonly refreshList: () => Promise<void>
  readonly openSession: (sessionId: string) => void
  readonly startSession: (workspaceId?: string) => void
  readonly pinSession: (sessionId: string) => Promise<void>
  readonly unpinSession: (sessionId: string) => Promise<void>
  readonly archiveSession: (sessionId: string, options?: { readonly stopActivity?: boolean }) => Promise<ArchiveSessionResult>
  readonly unarchiveSession: (sessionId: string) => Promise<void>
  readonly getHomePath?: () => string | undefined
  readonly createWorkspace: (path: string) => Promise<{ readonly workspaceId: string }>
  /**
   * Host content search. When the Host exposes `sessions.searchStream`
   * (DSH 0.4.0-rc.1) the streamed frames are accumulated; otherwise the
   * legacy alpha.1 `sessions.search` unary call is used.
   */
  readonly searchSessions: (
    query: string,
    signal: AbortSignal,
    archived?: SessionSearchArchivedScope,
  ) => Promise<SessionSearchResultView>
  readonly getJobsSnapshot: () => JobsSnapshotLike
  readonly subscribeJobs: (listener: () => void) => () => void
  readonly watchJobRows: (sessionId: string) => () => void
  readonly subscribeForgeChangeRequests: (listener: (states: ChangeRequestMap) => void) => () => void
  /** Monotonic revision of optional jobs/Forge attachment; changes on arrival, departure or replacement. */
  readonly getOptionalServiceRevision: () => number
  /** Subscribe to optional jobs/Forge attachment changes. */
  readonly subscribeOptionalServices: (listener: () => void) => () => void
  /** Open one Session's existing Forge panel stream while its row is expanded. */
  readonly startWorktreeCheck: (sessionId: string, listener: (check: WorktreeCheckView) => void) => () => void
  /** Follow one Session's live Timeline projection while the right-rail Timeline tab is open. */
  readonly followTimeline?: (sessionId: string, listener: (view: unknown) => void) => () => void
}

const NO_JOBS: JobsSnapshotLike = { rows: {} }
const EMPTY_CHANGE_REQUESTS: ChangeRequestMap = new Map()

function noCleanup(): void {}

/**
 * Build the plain service adapter. All fields read through `ctx` at call time
 * so optional services can be attached by Cordis before the page is opened.
 */
export function createRuntime(ctx: any): HomeRuntime {
  let jobs: JobsClientLike | undefined
  let forge: ForgePanelRemoteLike | undefined
  let optionalServiceRevision = 0
  const optionalServiceListeners = new Set<() => void>()

  const notifyOptionalServices = (): void => {
    optionalServiceRevision += 1
    for (const listener of [...optionalServiceListeners]) listener()
  }

  const inject = typeof ctx.inject === "function" ? ctx.inject.bind(ctx) : undefined
  if (inject !== undefined) {
    // jobs and Forge are optional. Each inject callback is its own plugin
    // lifetime: the service arrives, is replaced, or is cleaned up with scope.
    inject(["jobs"], (scope: any) => {
      const next = scope.jobs as JobsClientLike | undefined
      if (next !== undefined && jobs !== next) {
        jobs = next
        notifyOptionalServices()
      }
      scope.effect?.(() => () => {
        if (next !== undefined && jobs === next) {
          jobs = undefined
          notifyOptionalServices()
        }
      }, "ui-workspace-hub: optional jobs")
    })
    // Forge is optional, and its nested Remote namespace is a Cordis service
    // of its own. Hold it only while this plugin is active.
    inject(["remote.forgePanel"], (scope: any) => {
      const panel = scope.remote?.forgePanel as ForgePanelRemoteLike | undefined
      const next = panel !== undefined && typeof panel.changeRequestStates === "function" ? panel : undefined
      if (next !== undefined && forge !== next) {
        forge = next
        notifyOptionalServices()
      }
      scope.effect?.(() => () => {
        if (next !== undefined && forge === next) {
          forge = undefined
          notifyOptionalServices()
        }
      }, "ui-workspace-hub: optional Forge panel")
    })
  }

  // Follow the currently attached jobs service, including attachments that
  // appear or disappear after a React subscriber mounted.
  const subscribeJobs = (listener: () => void): (() => void) => {
    let observed: JobsClientLike | undefined
    let stopState: (() => void) | undefined
    const follow = (notify: boolean): void => {
      if (observed === jobs) {
        if (notify) listener()
        return
      }
      stopState?.()
      stopState = undefined
      observed = jobs
      if (observed !== undefined) stopState = observed.state.subscribe(listener)
      if (notify) listener()
    }
    follow(false)
    const onOptionalServices = (): void => { follow(true) }
    optionalServiceListeners.add(onOptionalServices)
    return () => {
      optionalServiceListeners.delete(onOptionalServices)
      stopState?.()
      stopState = undefined
    }
  }

  return {
    getLocaleSnapshot: () => ctx.locale.getSnapshot() as LocaleSnapshotLike,
    subscribeLocale: listener => ctx.locale.subscribe(listener) as () => void,
    getShortcuts: () => ctx.shortcuts.catalog.getSnapshot() as readonly ShortcutCatalogEntryLike[],
    subscribeShortcuts: listener => ctx.shortcuts.catalog.subscribe(listener) as () => void,
    searchResultLimit: typeof ctx.sessions?.searchResultLimit === "number" ? ctx.sessions.searchResultLimit : 20,
    refreshProjections: sessionId => ctx.sessions.refreshProjections(sessionId) as Promise<void>,
    refreshList: async () => {
      await ctx.sessions.refresh()
    },
    openSession: sessionId => {
      ctx.uiWorkspace.openSession(sessionId)
    },
    startSession: workspaceId => {
      ctx.uiWorkspace.startSession(workspaceId, { clearPreviousDraft: false })
    },
    pinSession: async sessionId => {
      await ctx.uiWorkspace.pinSession(sessionId)
    },
    unpinSession: async sessionId => {
      await ctx.uiWorkspace.unpinSession(sessionId)
    },
    archiveSession: async (sessionId, options) => {
      try {
        await ctx.uiWorkspace.archiveSession(sessionId, options ?? {})
        return { ok: true }
      } catch (error) {
        const candidate = error as {
          readonly name?: unknown
          readonly rpcError?: { readonly code?: unknown; readonly details?: { readonly activity?: unknown } }
        }
        if (candidate?.name === "WorkspaceArchiveError" && candidate.rpcError?.code === "workspace/session-active") {
          const raw = candidate.rpcError.details?.activity
          const activity: readonly ArchiveActivityView[] = Array.isArray(raw) ? raw as ArchiveActivityView[] : []
          return { ok: false, kind: "active", activity }
        }
        return { ok: false, message: error instanceof Error ? error.message : String(error) }
      }
    },
    unarchiveSession: async sessionId => {
      await ctx.uiWorkspace.unarchiveSession(sessionId)
    },
    getHomePath: () => {
      const host = ctx.remote?.$host as { readonly home?: unknown } | undefined
      return typeof host?.home === "string" ? host.home : undefined
    },
    createWorkspace: async path => {
      const workspace = await ctx.workspaces.create({ path }) as { workspaceId: string }
      return { workspaceId: workspace.workspaceId }
    },
    searchSessions: async (query, signal, archived) => {
      const sessions = ctx.sessions
      if (typeof sessions?.searchStream === "function") {
        // DSH 0.4.0-rc.1: streamed ranked hits (`matches` batches, then one `done`).
        const frames = sessions.searchStream(
          archived === undefined ? { query } : { query, archived },
          signal,
        ) as AsyncIterable<SessionSearchStreamFrameLike>
        const items: SessionSearchItemView[] = []
        let hasMore = false
        let available: boolean | undefined
        let complete: boolean | undefined
        for await (const frame of frames) {
          if (signal.aborted) break
          if (frame.type === "matches") {
            for (const item of frame.items) items.push({ sessionId: item.sessionId, snippet: item.snippet })
            continue
          }
          hasMore = frame.hasMore
          available = frame.available
          complete = frame.complete
          break
        }
        return {
          items,
          hasMore,
          ...(available === undefined ? {} : { available }),
          ...(complete === undefined ? {} : { complete }),
        }
      }
      // DSH 0.4.0-alpha.1 fallback: unary `session/search`.
      if (typeof sessions?.search !== "function") throw new Error("session search is unavailable")
      const result = await sessions.search(query, signal) as
        | { ok: true; value: { readonly items: readonly SessionSearchItemView[]; readonly hasMore: boolean } }
        | { ok: false; error: { message: string } }
      if (!result.ok) throw new Error(result.error.message)
      return {
        items: result.value.items.map(item => ({ sessionId: item.sessionId, snippet: item.snippet })),
        hasMore: result.value.hasMore,
      }
    },
    getJobsSnapshot: () => jobs?.state.getSnapshot() ?? NO_JOBS,
    subscribeJobs,
    watchJobRows: sessionId => jobs?.watchRows(sessionId) ?? noCleanup,
    getOptionalServiceRevision: () => optionalServiceRevision,
    subscribeOptionalServices: listener => {
      optionalServiceListeners.add(listener)
      return () => { optionalServiceListeners.delete(listener) }
    },
    subscribeForgeChangeRequests: listener => {
      const panel = forge
      if (panel === undefined) {
        listener(EMPTY_CHANGE_REQUESTS)
        return noCleanup
      }
      const controller = new AbortController()
      let states = new Map<string, ChangeRequestStateView>()
      void (async () => {
        try {
          for await (const frame of panel.changeRequestStates(controller.signal)) {
            if (controller.signal.aborted) break
            if (frame.type === "baseline") {
              states = new Map(frame.states.map(state => [state.url, state]))
            } else {
              for (const state of frame.states) states.set(state.url, state)
            }
            listener(new Map(states))
          }
        } catch (error) {
          if (!controller.signal.aborted) {
            console.warn("[ui-workspace-hub] change request states unavailable:", error)
          }
        }
      })()
      return () => controller.abort()
    },
    startWorktreeCheck: (sessionId, listener) => {
      const panel = forge
      if (panel === undefined || typeof panel.follow !== "function") return noCleanup
      const controller = new AbortController()
      let reference: { ready: Promise<{ session: { getSnapshot(): { openState?: string; openError?: unknown } } }>; release(): void } | undefined
      listener({ state: "loading" })
      void (async () => {
        try {
          // Forge's panel state is Session-scoped. Open only the explicitly
          // expanded row and release the reference when it closes.
          reference = ctx.sessions.retain(sessionId, {
            source: "workspaceHub", signal: controller.signal,
          }) as typeof reference
          const ready = await reference!.ready
          if (controller.signal.aborted) return
          if (ready.session.getSnapshot().openState !== "open") {
            throw new Error("Session is not open")
          }
          for await (const frame of panel.follow(sessionId, controller.signal)) {
            if (controller.signal.aborted) break
            listener(summarizeWorktreeCheck(frame))
          }
        } catch (error) {
          if (!controller.signal.aborted) {
            console.warn("[ui-workspace-hub] worktree check unavailable:", error)
            listener({ state: "error", message: error instanceof Error ? error.message : String(error) })
          }
        } finally {
          const held = reference
          reference = undefined
          held?.release()
        }
      })()
      return () => {
        controller.abort()
        const held = reference
        reference = undefined
        held?.release()
      }
    },
    followTimeline: (sessionId, listener) => {
      const controller = new AbortController()
      let reference: {
        ready: Promise<{
          session: { projections: { faceOf(key: string): { getSnapshot(): unknown; subscribe(notify: () => void): () => void } } }
        }>
        release(): void
      } | undefined
      let stopFace: (() => void) | undefined
      void (async () => {
        try {
          reference = ctx.sessions.retain(sessionId, {
            source: "workspaceHub", signal: controller.signal,
          }) as typeof reference
          const ready = await reference!.ready
          if (controller.signal.aborted) return
          const face = ready.session.projections.faceOf("timeline")
          const emit = (): void => {
            if (controller.signal.aborted) return
            const value = face.getSnapshot()
            if (value !== undefined) listener(value)
          }
          stopFace = face.subscribe(emit)
          emit()
        } catch (error) {
          if (!controller.signal.aborted) {
            console.warn("[ui-workspace-hub] live Timeline unavailable:", error)
          }
        }
      })()
      return () => {
        controller.abort()
        stopFace?.()
        stopFace = undefined
        const held = reference
        reference = undefined
        held?.release()
      }
    },
  }
}

export type { JobViewLike }
