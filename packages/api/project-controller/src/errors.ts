/**
 * Wire failure mapping for the project surface.
 *
 * Shared by the DSH Remote adapter and the standalone data service so both
 * transports publish the same codes and details for the same domain failure.
 *
 * @module @matter/project-controller/errors
 */

import { StorageError } from "@matter/storage"

/** One protocol-neutral failure returned over any Matter transport. */
export interface ProjectFailure {
  /** Stable machine-routable failure code. */
  readonly code: string
  /** Human-readable detail; never parsed. */
  readonly message: string
  /** Structured detail fields carried beside the code. */
  readonly details: Record<string, unknown>
}

/**
 * Map a project domain failure onto one wire failure.
 * @param error - thrown value.
 * @returns the mapped failure, or `undefined` for an unrecognized value.
 */
export function projectFailureOf(error: unknown): ProjectFailure | undefined {
  if (!(error instanceof StorageError)) return undefined
  if (error.code === "storage/conflict") {
    const cause = error.cause
    const detail = cause !== null && typeof cause === "object" ? cause : {}
    const id = String(Reflect.get(detail, "id") ?? "")
    // Body conflicts carry the current content revision rather than the metadata rev.
    const rev = Number(Reflect.get(detail, "rev") ?? Reflect.get(detail, "contentRev") ?? 0)
    if (id.startsWith("MIL-")) return { code: "project-milestone/conflict", message: error.message, details: { milestoneId: id, rev } }
    if (id.startsWith("PUP-")) return { code: "project-update/conflict", message: error.message, details: { updateId: id, rev } }
    if (id.startsWith("SV-")) return { code: "view/conflict", message: error.message, details: { viewId: id, rev } }
    return { code: "project/conflict", message: error.message, details: { projectId: id, rev } }
  }
  if (error.code === "storage/not-found") {
    const cause = error.cause
    const detail = cause !== null && typeof cause === "object" ? cause : {}
    const milestoneId = Reflect.get(detail, "milestoneId")
    if (typeof milestoneId === "string") return { code: "project-milestone/not-found", message: error.message, details: { milestoneId } }
    const updateId = Reflect.get(detail, "updateId")
    if (typeof updateId === "string") return { code: "project-update/not-found", message: error.message, details: { updateId } }
    const viewId = Reflect.get(detail, "viewId")
    if (typeof viewId === "string") return { code: "view/not-found", message: error.message, details: { viewId } }
    return { code: "project/not-found", message: error.message, details: { projectId: "" } }
  }
  if (error.code === "storage/invalid-request") {
    const cause = error.cause
    const detail = cause !== null && typeof cause === "object" ? cause : {}
    if (Reflect.get(detail, "reason") === "project/trashed") {
      const projectId = Reflect.get(detail, "projectId")
      return { code: "project/trashed", message: error.message, details: { projectId: typeof projectId === "string" ? projectId : "" } }
    }
  }
  return { code: "gateway/bad-request", message: error.message, details: {} }
}
