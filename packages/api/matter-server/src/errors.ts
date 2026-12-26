/**
 * Wire envelopes and transport error mapping for the standalone Matter service.
 *
 * Every JSON endpoint answers with the same `RemoteResult` envelope the panels
 * already consume. Domain failures keep the controller-owned codes; transport
 * and authorization failures use the stable codes declared here.
 *
 * @module @matter/matter-server/errors
 */

import type { ServerResponse } from "node:http"
import { ChannelError } from "@matter/agent-channel"
import { commentFailureOf } from "@matter/comment-controller/errors"
import { documentFailureOf } from "@matter/document-controller/errors"
import { identityFailureOf } from "@matter/identity-controller/errors"
import { teamFailureOf } from "@matter/team-controller/errors"
import { issueFailureOf } from "@matter/issue-controller/errors"
import { projectFailureOf } from "@matter/project-controller/errors"
import { StorageError } from "@matter/storage"
import { ValidationError } from "./validate.ts"

/** Structured failure body carried by a failed envelope. */
export interface ErrorBody {
  /** Stable machine-routable failure code. */
  readonly code: string
  /** Human-readable detail; never parsed. */
  readonly message: string
  /** Structured detail fields carried beside the code. */
  readonly details?: unknown
}

/** One response envelope. */
export type Envelope<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ErrorBody }

/**
 * Build one failure body.
 * @param code - stable code.
 * @param message - human-readable detail.
 * @param details - structured details, when any.
 * @returns the failure body.
 */
export function failure(code: string, message: string, details?: unknown): ErrorBody {
  return { code, message, ...(details === undefined ? {} : { details }) }
}

/**
 * Write one JSON response.
 * @param res - response socket.
 * @param status - HTTP status.
 * @param body - JSON value.
 */
export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) {
    if (!res.writableEnded) res.end()
    return
  }
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    connection: "close",
  })
  res.end(JSON.stringify(body))
}

/**
 * Send one success or failure envelope with HTTP 200.
 * @param res - response socket.
 * @param envelope - envelope body.
 */
export function sendEnvelope(res: ServerResponse, envelope: Envelope<unknown>): void {
  sendJson(res, 200, envelope)
}

/**
 * Map a thrown failure to one envelope error for a controller namespace.
 * @param namespace - `matterProjects`, `matterIssues`, `matterDocuments` or another namespace.
 * @param error - thrown value.
 * @returns the failure body.
 */
export function failureOf(namespace: string, error: unknown): ErrorBody {
  if (error instanceof ValidationError) return failure("http/invalid-request", error.message)
  if (namespace === "matterProjects") {
    const mapped = projectFailureOf(error)
    if (mapped !== undefined) return mapped
  }
  if (namespace === "matterIssues") {
    const mapped = issueFailureOf(error)
    if (mapped !== undefined) return mapped
  }
  if (namespace === "matterDocuments") {
    const mapped = documentFailureOf(error)
    if (mapped !== undefined) return mapped
  }
  if (namespace === "matterIdentity") {
    const mapped = identityFailureOf(error)
    if (mapped !== undefined) return mapped
  }
  if (namespace === "matterTeams") {
    const mapped = teamFailureOf(error)
    if (mapped !== undefined) return mapped
  }
  if (namespace === "matterComments") {
    const mapped = commentFailureOf(error)
    if (mapped !== undefined) return mapped
  }
  if (namespace === "matterChannels") {
    if (error instanceof ChannelError) return failure("channel/failure", error.message, { domainCode: error.code })
  }
  if (error instanceof StorageError) return failure("gateway/bad-request", error.message)
  return failure("http/internal", "internal error")
}
