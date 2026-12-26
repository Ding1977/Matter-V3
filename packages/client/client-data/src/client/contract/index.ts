/**
 * Client data contract: the RPC seam pages talk to, the cache state they read,
 * and the event shape that invalidates it.
 *
 * Nothing here imports the cache or the wiring; both depend on this file.
 *
 * @module @matter/client-data/client/contract
 */

/** One callable Remote namespace method, as the gateway exposes it. */
export interface MatterTransport {
  /**
   * Invoke one Remote method.
   * @param method - `namespace/method`, for example `matterIssues/list`.
   * @param args - the named arguments the method declares.
   * @returns the method's result, or a rejection carrying the Remote error code.
   */
  call(method: string, args?: Readonly<Record<string, unknown>>): Promise<unknown>
}

/** Identity of one cached read: the resource plus its normalized parameters. */
export interface QueryKey {
  /** Remote method the read calls. */
  readonly method: string
  /** Stable serialization of the parameters; empty when the read takes none. */
  readonly params: string
}

/** Cache state of one key. `error` never masquerades as `empty`. */
export type QueryState<T> =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly value: T }
  | { readonly status: "error"; readonly error: MatterError }

/** Failure as the client sees it: a code to route on, plus a message to show. */
export interface MatterError {
  /** Remote error code such as `issue/conflict`; `client/transport` for a failed call. */
  readonly code: string
  /** Human-readable message; never used for control flow. */
  readonly message: string
}

/** Entity kinds the event stream addresses. */
export type MatterEntityKind = "issue" | "document" | "project" | "comment" | "session" | "team"

/** One change the Host pushed, as far as the cache cares. */
export interface MatterEvent {
  /** Monotonic workspace cursor; the resume position. */
  readonly seq: number
  /** Event type; unknown values are ignored rather than treated as failures. */
  readonly type: string
  /** Primary entity the event is about. */
  readonly entity: { readonly kind: MatterEntityKind; readonly id: string }
  /** Entity revision after the change, when the event carries one. */
  readonly rev?: number
  /** Fields the event changed, each with its before and after value. */
  readonly fields?: Readonly<Record<string, { readonly from: unknown; readonly to: unknown }>>
  /** Entities changed in the same transaction as a batch. */
  readonly ids?: readonly string[]
  /** Cache keys the event makes stale without carrying values. */
  readonly invalidate?: readonly string[]
}

/** Options for one read through the cache. */
export interface ReadOptions {
  /** Re-read even when a cached value exists. */
  readonly refresh?: boolean
}

/**
 * The read seam a page consumes.
 *
 * A page never reaches the transport: it asks for a resource and gets a state it
 * can render, plus a way to re-read.
 */
export interface MatterReader {
  /**
   * Read one resource through the cache.
   * @param method - Remote method name.
   * @param args - its named arguments.
   * @param options - refresh behavior.
   * @returns the value, or a rejection carrying {@link MatterError}.
   */
  read<T>(method: string, args?: Readonly<Record<string, unknown>>, options?: ReadOptions): Promise<T>
  /**
   * Current state of one read, without triggering it.
   * @param method - Remote method name.
   * @param args - its named arguments.
   * @returns the cached state, `idle` when never read.
   */
  peek<T>(method: string, args?: Readonly<Record<string, unknown>>): QueryState<T>
  /**
   * Subscribe to changes of one key.
   * @param method - Remote method name.
   * @param args - its named arguments.
   * @param listener - called after every state change of that key.
   * @returns the unsubscribe function.
   */
  subscribe(method: string, args: Readonly<Record<string, unknown>> | undefined, listener: () => void): () => void
}

/** The write seam a page consumes. */
export interface MatterWriter {
  /**
   * Run one mutation and invalidate what it touched.
   * @param method - Remote method name.
   * @param args - its named arguments.
   * @returns the mutation result.
   */
  write<T>(method: string, args?: Readonly<Record<string, unknown>>): Promise<T>
  /**
   * Apply an optimistic patch to one cached read, returning its rollback.
   * @param method - Remote method name.
   * @param args - its named arguments.
   * @param patch - maps the current value to the optimistic one.
   * @returns a function restoring the pre-patch snapshot.
   */
  optimistic<T>(
    method: string,
    args: Readonly<Record<string, unknown>> | undefined,
    patch: (current: T) => T,
  ): () => void
}

/** Everything a page may use: reads, writes, and the live event feed. */
export interface MatterClient extends MatterReader, MatterWriter {
  /**
   * Declare that one read displays one entity, so an event about that entity
   * invalidates the read without the page subscribing to anything.
   * @param method - the read's Remote method.
   * @param args - its named arguments.
   * @param entity - `kind:id`, for example `issue:ISS-3`.
   */
  depend(method: string, args: Readonly<Record<string, unknown>> | undefined, entity: string): void
  /**
   * Invalidate every read after a stream reset and restart the cursor.
   * Dependencies remain registered for the next reads.
   */
  dispatchReset(): void
  /**
   * Feed one event into the cache.
   * @param event - the event as received.
   */
  dispatch(event: MatterEvent): void
  /**
   * Position after the last event applied.
   * @returns the highest applied `seq`, or `0` when none arrived.
   */
  cursor(): number
}
