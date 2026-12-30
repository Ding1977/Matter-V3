/**
 * Wire failure mapping for the document surface.
 *
 * Shared by the DSH Remote adapter and the standalone data service so both
 * transports publish the same codes and details for the same domain failure.
 *
 * @module @matter/document-controller/errors
 */

import { StorageError } from "@matter/storage"
import type { RemoteFailure } from "@matter/matter-http-client"

/** One protocol-neutral failure returned over any Matter transport. */
export type DocumentFailure = RemoteFailure

/**
 * Map a document domain failure onto one wire failure.
 * @param error - thrown value.
 * @returns the mapped failure, or `undefined` for an unrecognized value.
 */
export function documentFailureOf(error: unknown): DocumentFailure | undefined {
  if (!(error instanceof StorageError)) return undefined
  if (error.code === "storage/conflict") {
    const cause = error.cause
    const detail = cause !== null && typeof cause === "object" ? cause : {}
    return {
      code: "document/conflict",
      message: error.message,
      details: { documentId: String(Reflect.get(detail, "id") ?? ""), rev: Number(Reflect.get(detail, "rev") ?? 0) },
    }
  }
  if (error.code === "storage/not-found") return { code: "document/not-found", message: error.message, details: { documentId: "" } }
  if (error.code === "document/tree-removed") return { code: "document/tree-removed", message: error.message, details: {} }
  return { code: "gateway/bad-request", message: error.message, details: {} }
}
