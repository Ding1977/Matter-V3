/**
 * ActivityRegistrar: lazily turns new top-level Timeline root tasks in Bot
 * Home sessions into Activity sidecars with local `#n` numbers.
 *
 * Only the official `timeline` projection view changes are observed; a Home
 * session with no Bot binding is ignored, and duplicate locators are
 * idempotent through the shared domain write chain.
 */
import type { Context } from '@deepseek-ai/cordis'
import { extractTimelineRoots } from './execution.ts'
import { getHostService } from './home-session.ts'
import type { BotActivity } from './activity.ts'

/** Dependencies of one registrar. */
export interface ActivityRegistrarDeps {
  readonly activity: BotActivity
  /** Read the timeline wire view from a live Session object. */
  readonly viewOfSession?: (session: unknown) => unknown
  /** Read the timeline wire view by session id from live sessions when available. */
  readonly viewForSessionId?: (sessionId: string) => unknown
}

interface ProjectionChange {
  readonly key?: string
  readonly val?: unknown
}

interface ProjectionsLike {
  onEventChanged?(listener: (session: unknown, changes: readonly ProjectionChange[], seq: unknown) => void): (() => void) | undefined
}

/**
 * Projection-driven Activity lazy registrar.
 */
export class ActivityRegistrar {
  private disposed = false
  private tail: Promise<void> = Promise.resolve()
  private readonly off: (() => void) | undefined

  /**
   * @param ctx - plugin context for listeners and cleanup.
   * @param deps - Activity service and optional timeline view readers.
   */
  constructor(private readonly ctx: Context, private readonly deps: ActivityRegistrarDeps) {
    const projections = getHostService<ProjectionsLike>(ctx, 'sessionProjections')
    if (projections !== undefined && typeof projections.onEventChanged === 'function') {
      try {
        this.off = projections.onEventChanged((session, changes) => {
          if (this.disposed) return
          const timeline = changes.find(change => change.key === 'timeline')
          if (timeline === undefined) return
          const sessionId = typeof session === 'object' && session !== null
            && typeof (session as { id?: unknown }).id === 'string'
            ? (session as { id: string }).id
            : undefined
          if (sessionId === undefined) return
          this.enqueue(() => this.processView(sessionId, timeline.val))
        })
      } catch (error) {
        this.ctx.logger?.warn?.(`dsh-bots: failed to subscribe timeline projection changes: ${error instanceof Error ? error.message : 'unknown'}`)
      }
    }
    const effect = (ctx as unknown as { readonly effect?: (cb: () => () => void, label?: string) => unknown }).effect
    if (typeof effect === 'function') {
      effect.call(ctx, () => () => this.dispose(), 'dsh-bots: ActivityRegistrar cleanup')
    }
    this.enqueue(() => this.initialScan())
  }

  /** Stop observing and wait for already queued registrations to settle. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    try {
      this.off?.()
    } catch (error) {
      this.ctx.logger?.warn?.(`dsh-bots: timeline listener dispose failed: ${error instanceof Error ? error.message : 'unknown'}`)
    }
  }

  /** Wait for all queued registration work to settle (tests and shutdown). */
  async whenSettled(): Promise<void> {
    await this.tail
  }

  private enqueue(task: () => Promise<void>): void {
    this.tail = this.tail
      .then(task)
      .catch((error: unknown) => {
        this.ctx.logger?.warn?.(`dsh-bots: activity registration failed: ${error instanceof Error ? error.message : 'unknown'}`)
      })
  }

  private async initialScan(): Promise<void> {
    if (this.disposed) return
    await this.deps.activity.ensureInitialized()
    for (const { botId, sessionId } of await this.deps.activity.homeSessions()) {
      if (this.disposed) return
      let view: unknown
      try {
        view = this.deps.viewForSessionId?.(sessionId)
      } catch {
        view = undefined
      }
      if (view === undefined) continue
      await this.registerRoots(botId, sessionId, view)
      await this.deps.activity.noteTimelineExecutionChanged(sessionId)
    }
  }

  private async processView(sessionId: string, view: unknown): Promise<void> {
    if (this.disposed) return
    const botId = await this.deps.activity.botIdForHomeSession(sessionId)
    if (botId === undefined) return
    await this.registerRoots(botId, sessionId, view)
    await this.deps.activity.noteTimelineExecutionChanged(sessionId)
  }

  private async registerRoots(botId: string, sessionId: string, view: unknown): Promise<void> {
    const roots = extractTimelineRoots(view)
    for (const root of roots) {
      if (this.disposed) return
      await this.deps.activity.registerFromTimeline({
        ownerSessionId: sessionId,
        botId,
        treeId: root.treeId,
        rootTaskId: root.rootTaskId,
        title: root.title,
        ...(root.description === undefined ? {} : { description: root.description }),
      })
    }
  }
}

/** Type of an agent-like payload delivered by `agent/created` for optional hooks. */
export interface RegistrarAgentLike {
  readonly id: string
  readonly session?: unknown
}
