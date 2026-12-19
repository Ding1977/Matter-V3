/**
 * The query cache: one entry per read key, with in-flight merging, invalidation
 * by entity, and rollback-able optimistic patches.
 *
 * Pure and transport-agnostic: it never calls the network, so the rules can be
 * tested without a Host. The wiring layer supplies the transport.
 *
 * @module @matter/client-data/client/domain/cache
 */

import type {
  MatterClient,
  MatterError,
  MatterEvent,
  MatterTransport,
  QueryKey,
  QueryState,
  ReadOptions,
} from "../contract/index.ts"

export type { MatterClient, MatterEntityKind, MatterEvent } from "../contract/index.ts"

/** One cached entry: its last settled state plus the readers waiting on it. */
interface Entry {
  state: QueryState<unknown>
  /** Settled value kept apart so an optimistic patch has a base to restore. */
  settled?: unknown
  /** Keys that this read depends on, used by invalidation. */
  deps: Set<string>
  inflight?: Promise<unknown>
  /** Invalidations bump this so a read that started earlier cannot settle stale data. */
  generation: number
  listeners: Set<() => void>
}

/** Normalize parameters into a stable key component. */
function normalize(args: Readonly<Record<string, unknown>> | undefined): string {
  if (args === undefined) return ""
  const keys = Object.keys(args).sort()
  return keys.map((key) => `${key}=${JSON.stringify(args[key])}`).join("&")
}

/**
 * Build the cache key of one read.
 * @param method - Remote method name.
 * @param args - its named arguments.
 * @returns the key.
 */
export function keyOf(method: string, args?: Readonly<Record<string, unknown>>): QueryKey {
  return { method, params: normalize(args) }
}

/** Serialize a key for use in maps and dependency sets. */
function idOf(key: QueryKey): string {
  return `${key.method}?${key.params}`
}

/** Map a transport rejection to the client-facing failure. */
function toMatterError(cause: unknown): MatterError {
  if (typeof cause === "object" && cause !== null) {
    const code = (cause as { readonly code?: unknown }).code
    const message = (cause as { readonly message?: unknown }).message
    if (typeof code === "string") {
      return { code, message: typeof message === "string" ? message : code }
    }
  }
  return { code: "client/transport", message: cause instanceof Error ? cause.message : "request failed" }
}

/**
 * Create the cache.
 * @param transport - the Remote seam the cache reads through.
 * @returns a client whose reads are cached and whose writes invalidate.
 */
export function createMatterClient(transport: MatterTransport): MatterClient {
  const entries = new Map<string, Entry>()
  /** Entity identity to the read keys that display it. */
  const byEntity = new Map<string, Set<string>>()
  let cursor = 0

  /** Get or create the entry of one key. */
  function entryOf(key: QueryKey): Entry {
    const id = idOf(key)
    const existing = entries.get(id)
    if (existing !== undefined) return existing
    const created: Entry = { state: { status: "idle" }, deps: new Set(), generation: 0, listeners: new Set() }
    entries.set(id, created)
    return created
  }

  /** Publish a state change to the key's subscribers. */
  function emit(entry: Entry): void {
    for (const listener of [...entry.listeners]) listener()
  }

  /** Replace an entry's state and notify. */
  function setState(entry: Entry, state: QueryState<unknown>): void {
    entry.state = state
    if (state.status === "ready") entry.settled = state.value
    emit(entry)
  }

  /** Forget the settled value and everything derived from it. */
  function invalidate(id: string): void {
    const entry = entries.get(id)
    if (entry === undefined) return
    entry.settled = undefined
    entry.generation += 1
    entry.inflight = undefined
    if (entry.state.status !== "idle") entry.state = { status: "idle" }
    emit(entry)
  }

  /** Associate an entity with the key that displays it, so events can invalidate it. */
  function depend(id: string, entity: string): void {
    const entry = entries.get(id)
    if (entry === undefined) return
    entry.deps.add(entity)
    const keys = byEntity.get(entity) ?? new Set<string>()
    keys.add(id)
    byEntity.set(entity, keys)
  }

  /** Read one key, reusing a settled value unless a refresh is asked for. */
  async function read<T>(
    method: string,
    args?: Readonly<Record<string, unknown>>,
    options?: ReadOptions,
  ): Promise<T> {
    const key = keyOf(method, args)
    const id = idOf(key)
    const entry = entryOf(key)
    const refresh = options?.refresh === true
    if (!refresh && entry.state.status === "ready") return entry.state.value as T
    if (entry.inflight !== undefined) return entry.inflight as Promise<T>
    const generation = entry.generation
    setState(entry, { status: "loading" })
    const pending = transport.call(method, args).then((value) => {
      if (entry.generation !== generation) return value
      entry.inflight = undefined
      setState(entry, { status: "ready", value })
      return value
    }).catch((cause: unknown) => {
      if (entry.generation === generation) {
        entry.inflight = undefined
        setState(entry, { status: "error", error: toMatterError(cause) })
      }
      throw cause
    })
    entry.inflight = pending
    return pending as Promise<T>
  }

  return {
    read,
    peek<T>(method: string, args?: Readonly<Record<string, unknown>>): QueryState<T> {
      const entry = entries.get(idOf(keyOf(method, args)))
      return (entry?.state ?? { status: "idle" }) as QueryState<T>
    },
    subscribe(method, args, listener) {
      const entry = entryOf(keyOf(method, args))
      entry.listeners.add(listener)
      return () => { entry.listeners.delete(listener) }
    },
    async write<T>(method: string, args?: Readonly<Record<string, unknown>>): Promise<T> {
      const value = await transport.call(method, args) as T
      // A write makes every read of the same resource stale; a page that needs a
      // narrower scope invalidates by entity through the event feed instead.
      invalidateResource(method)
      return value
    },
    optimistic<T>(
      method: string,
      args: Readonly<Record<string, unknown>> | undefined,
      patch: (current: T) => T,
    ): () => void {
      const key = keyOf(method, args)
      const entry = entryOf(key)
      const before = entry.settled
      if (before === undefined) return () => {}
      setState(entry, { status: "ready", value: patch(before as T) })
      return () => {
        if (entry.settled === undefined) return
        setState(entry, { status: "ready", value: before })
      }
    },
    dispatch(event: MatterEvent): void {
      if (event.seq > cursor) cursor = event.seq
      const kind = event.entity.kind
      const entities = new Set<string>([`${kind}:${event.entity.id}`, `${kind}:*`])
      for (const id of event.ids ?? []) {
        entities.add(id.includes(":") ? id : `${kind}:${id}`)
      }
      for (const entity of entities) {
        for (const id of byEntity.get(entity) ?? []) invalidate(id)
      }
      for (const id of event.invalidate ?? []) invalidate(id)
    },
    dispatchReset(): void {
      for (const [id] of entries) invalidate(id)
      cursor = 0
    },
    depend(method, args, entity) {
      depend(idOf(keyOf(method, args)), entity)
    },
    cursor(): number {
      return cursor
    },
  }

  /** Invalidate every read whose method matches a write's resource. */
  function invalidateResource(method: string): void {
    const namespace = method.split("/")[0] ?? method
    const affected = new Set<string>([namespace, ...(RELATED_READ_NAMESPACES[namespace] ?? [])])
    for (const [id] of entries) {
      for (const prefix of affected) {
        if (id.startsWith(`${prefix}/`)) {
          invalidate(id)
          break
        }
      }
    }
  }
}

/**
 * Reads that project entities written by another namespace.
 * Work-item and document writes change the references projection (links,
 * titles, citation targets), even though its Remote method sits under
 * `matterReferences`.
 */
const RELATED_READ_NAMESPACES: Readonly<Record<string, readonly string[]>> = {
  matterIssues: ["matterReferences"],
  matterDocuments: ["matterReferences"],
}
