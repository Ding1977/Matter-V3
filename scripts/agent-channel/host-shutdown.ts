/**
 * Graceful shutdown for the long-running Agent Channel Host.
 *
 * Active SSE responses never end on their own, so `server.close()` alone waits
 * forever for them. Shutdown stops maintenance, waits for its loops to settle,
 * then destroys all remaining sockets; a force timeout still releases the
 * database and exits if a loop or request refuses to finish.
 */
import type { Server } from "node:http"

/** Inputs for the Host graceful-shutdown coordinator. */
export interface HostShutdownOptions {
  readonly server: Server
  readonly abortMaintenance: () => void
  readonly maintenanceRuns: readonly Promise<unknown>[]
  readonly closeDb: () => void
  readonly exit: (code: number) => void
  readonly forceTimeoutMs?: number
}

/**
 * Build the idempotent SIGTERM/SIGINT handler that stops maintenance, closes sockets and releases the database.
 * @param options - server, maintenance loops and final database/exit actions.
 * @returns a shutdown function safe to invoke more than once.
 */
export function createHostShutdown(options: HostShutdownOptions): () => void {
  const forceTimeoutMs = options.forceTimeoutMs ?? 5_000
  let started = false
  let finished = false

  const finish = (): void => {
    if (finished) return
    finished = true
    try { options.closeDb() } finally { options.exit(0) }
  }

  return () => {
    if (started) return
    started = true
    let serverClosed = false
    let maintenanceSettled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const maybeFinish = (): void => {
      if (finished || !serverClosed || !maintenanceSettled) return
      if (timer !== undefined) clearTimeout(timer)
      finish()
    }

    options.abortMaintenance()
    options.server.close(() => { serverClosed = true; maybeFinish() })
    options.server.closeIdleConnections()
    timer = setTimeout(() => {
      // Last resort: drop every socket (including SSE) and finish even if a maintenance loop is still pending.
      options.server.closeAllConnections()
      serverClosed = true
      maintenanceSettled = true
      maybeFinish()
    }, forceTimeoutMs)
    void Promise.allSettled(options.maintenanceRuns).then(() => {
      maintenanceSettled = true
      // Maintenance loops have stopped; long-lived SSE responses have no owner left to finish them.
      options.server.closeAllConnections()
      maybeFinish()
    })
  }
}
