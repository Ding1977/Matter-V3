/**
 * Client-side registry for issue detail block contributions. Built-in blocks
 * are supplied by the shell; feature plugins can add blocks by calling
 * registerDetailBlock from @matter/ui-matter/client.
 *
 * @module @matter/ui-matter/client/detail/registry
 */

import type { DocumentDetailBlockContribution, IssueDetailBlockContribution } from "./contract.ts"

const contributions = new Map<string, IssueDetailBlockContribution>()
const listeners = new Set<() => void>()
let snapshot: readonly IssueDetailBlockContribution[] = []

const documentContributions = new Map<string, DocumentDetailBlockContribution>()
const documentListeners = new Set<() => void>()
let documentSnapshot: readonly DocumentDetailBlockContribution[] = []

/** Refresh the cached document snapshot and notify subscribers. */
function publishDocument(): void {
  documentSnapshot = [...documentContributions.values()].sort((left, right) =>
    (left.order ?? 1000) - (right.order ?? 1000) || left.id.localeCompare(right.id))
  for (const listener of documentListeners) listener()
}

/**
 * Register or replace one document detail block contribution.
 * @param contribution - block contribution owned by the shell or a plugin.
 * @returns disposer removing this exact contribution.
 */
export function registerDocumentDetailBlock(contribution: DocumentDetailBlockContribution): () => void {
  if (contribution.id.trim() === "") throw new Error("detail block id must not be blank")
  documentContributions.set(contribution.id, contribution)
  publishDocument()
  return () => {
    if (documentContributions.get(contribution.id) === contribution) {
      documentContributions.delete(contribution.id)
      publishDocument()
    }
  }
}

/** Subscribe to document detail block registry changes. */
export function subscribeDocumentDetailBlocks(listener: () => void): () => void {
  documentListeners.add(listener)
  return () => { documentListeners.delete(listener) }
}

/** Current document detail block snapshot in controller order. */
export function snapshotDocumentDetailBlocks(): readonly DocumentDetailBlockContribution[] {
  return documentSnapshot
}

/** Refresh the cached snapshot and notify subscribers. */
function publish(): void {
  snapshot = [...contributions.values()].sort((left, right) =>
    (left.order ?? 1000) - (right.order ?? 1000) || left.id.localeCompare(right.id))
  for (const listener of listeners) listener()
}

/**
 * Register or replace one issue detail block contribution.
 * @param contribution - block contribution owned by the shell or a plugin.
 * @returns disposer removing this exact contribution.
 */
export function registerDetailBlock(contribution: IssueDetailBlockContribution): () => void {
  if (contribution.id.trim() === "") throw new Error("detail block id must not be blank")
  contributions.set(contribution.id, contribution)
  publish()
  return () => {
    if (contributions.get(contribution.id) === contribution) {
      contributions.delete(contribution.id)
      publish()
    }
  }
}

/**
 * Subscribe to registry changes (for useSyncExternalStore).
 * @param listener - callback invoked when contributions change.
 * @returns unsubscribe function.
 */
export function subscribeDetailBlocks(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/**
 * Current issue detail block snapshot. The reference is stable between
 * registry mutations, as useSyncExternalStore requires.
 * @returns registered contributions in controller order.
 */
export function snapshotDetailBlocks(): readonly IssueDetailBlockContribution[] {
  return snapshot
}

/** Service shape published to other client plugins. */
export interface MatterDetailBlocksService {
  /** Register or replace an issue detail block contribution. */
  readonly register: typeof registerDetailBlock
  /** Subscribe to registry changes. */
  readonly subscribe: typeof subscribeDetailBlocks
  /** Current stable snapshot. */
  readonly snapshot: typeof snapshotDetailBlocks
}

/** Cordis service object other plugins can inject as matterDetailBlocks. */
export const matterDetailBlocksService: MatterDetailBlocksService = {
  register: registerDetailBlock,
  subscribe: subscribeDetailBlocks,
  snapshot: snapshotDetailBlocks,
}
