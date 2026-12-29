/** Resolve the DSH workspace storage account for one Session; mirrors the official sidebar browser. */
export interface WorkspaceSourceLike {
  getSnapshot?(): {
    readonly phase?: string
    readonly items?: readonly { readonly sessionIds?: readonly string[]; readonly path?: string }[]
  }
  subscribe?(listener: () => void): () => void
}

export function workspaceKeyForSession(source: WorkspaceSourceLike | undefined, sessionId: string): string {
  if (source?.getSnapshot !== undefined) {
    const snapshot = source.getSnapshot()
    if (snapshot.phase === 'ready' && Array.isArray(snapshot.items)) {
      const item = snapshot.items.find(entry => Array.isArray(entry.sessionIds) && entry.sessionIds.includes(sessionId))
      if (item !== undefined && typeof item.path === 'string' && item.path.length > 0) return `cwd:${item.path}`
    }
  }
  return `session:${sessionId}`
}

/** Wait for the authoritative Workspace list before falling back to the isolated Session key. */
export async function resolveBrowserWorkspaceKey(source: WorkspaceSourceLike | undefined, sessionId: string, signal: AbortSignal): Promise<string> {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return 'session:local'
  signal.throwIfAborted()
  const subscribe = source?.subscribe
  if (source?.getSnapshot !== undefined && source.getSnapshot().phase !== 'ready' && subscribe !== undefined) {
    await new Promise<void>((resolve, reject) => {
      const abort = (): void => {
        stop()
        reject(signal.reason ?? new Error('aborted'))
      }
      const stop = subscribe(() => {
        if (source.getSnapshot?.().phase !== 'ready') return
        stop()
        signal.removeEventListener('abort', abort)
        resolve()
      })
      signal.addEventListener('abort', abort, { once: true })
    })
  }
  signal.throwIfAborted()
  return workspaceKeyForSession(source, sessionId)
}
