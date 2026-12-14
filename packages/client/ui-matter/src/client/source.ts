/**
 * Pick the work-item source for this client: the generated `matterIssues`
 * Remote namespace when a gateway exists, the sample source when it does not.
 *
 * Mounting the generated contribution is what makes the namespace visible on
 * the client context; both calls wait for that mount so an early render does
 * not report a missing namespace.
 *
 * @module @matter/ui-matter/client/source
 */

import TYPERT_REMOTE from "@matter/issue-controller/remote"
import type { IssueDetailDto, IssueDto } from "@matter/issue-controller/types"
import type { MatterIssueSource, MatterSourceHandle } from "./contract/index.ts"
import { createSampleIssueSource } from "./sample.ts"

/** One Remote outcome, as the generated client returns it. */
interface RemoteResult<T> {
  readonly ok: boolean
  readonly value?: T
  readonly error?: unknown
}

/** The generated `matterIssues` namespace surface this client reads. */
export interface MatterIssuesNamespace {
  list(): Promise<RemoteResult<readonly IssueDto[]>>
  get(issueId: string): Promise<RemoteResult<IssueDetailDto>>
}

/** Minimal gateway surface the source mounts the generated contribution on. */
export interface RemoteCapableContext {
  readonly remote?: { $mount(contribution: unknown): Promise<unknown> }
  get?(name: string): unknown
}

/** Unwrap one Remote result or throw its error. */
function unwrap<T>(result: RemoteResult<T>): T {
  if (result.ok !== true || result.value === undefined) {
    throw result.error instanceof Error ? result.error : new Error("matter: remote call failed")
  }
  return result.value
}

/**
 * Build the source for this client context.
 * @param ctx - client context that may carry the Remote gateway.
 * @returns the handle with its kind; `sample` when no gateway exists.
 */
export function createMatterSource(ctx: RemoteCapableContext): MatterSourceHandle {
  const remote = ctx.remote
  if (remote === undefined) return { kind: "sample", source: createSampleIssueSource() }
  let mounting: Promise<unknown>
  try {
    mounting = remote.$mount(TYPERT_REMOTE)
  } catch (error) {
    mounting = Promise.reject(error instanceof Error ? error : new Error("matter: could not mount remote"))
  }
  // Observe the failure here so an early mount rejection is not unhandled; the
  // first read still observes the same rejection.
  void mounting.catch(() => undefined)

  const namespace = (): MatterIssuesNamespace => {
    const found = ctx.get?.("remote.matterIssues")
    if (found === undefined || found === null) throw new Error("matterIssues Remote namespace is unavailable")
    return found as MatterIssuesNamespace
  }

  const source: MatterIssueSource = {
    async list() {
      await mounting
      return unwrap(await namespace().list())
    },
    async get(issueId) {
      await mounting
      return unwrap(await namespace().get(issueId))
    },
  }
  return { kind: "remote", source }
}
