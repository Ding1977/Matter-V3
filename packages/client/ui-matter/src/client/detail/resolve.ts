/**
 * Resolve registered detail block contributions into renderable blocks for the
 * current issue detail context.
 *
 * @module @matter/ui-matter/client/detail/resolve
 */

import type {
  DocumentDetailBlockContext,
  DocumentDetailBlockContribution,
  IssueDetailBlockContext,
  IssueDetailBlockContribution,
  ResolvedDetailBlock,
} from "./contract.ts"

/**
 * Filter, sort and render detail block contributions.
 * @param contributions - built-in and plugin contributions.
 * @param context - current issue detail context.
 * @returns resolved blocks in controller order.
 */
export function resolveIssueDetailBlocks(
  contributions: readonly IssueDetailBlockContribution[],
  context: IssueDetailBlockContext,
): readonly ResolvedDetailBlock[] {
  const theme = context.t
  return [...contributions]
    .filter((contribution) => contribution.scope === "issue")
    .filter((contribution) => contribution.available?.(context) !== false)
    .sort((left, right) => (left.order ?? 1000) - (right.order ?? 1000) || left.id.localeCompare(right.id))
    .map((contribution) => ({
      id: contribution.id,
      title: contribution.title(theme),
      ...(contribution.group === undefined ? {} : { group: contribution.group(theme) }),
      ...(contribution.icon === undefined ? {} : { icon: contribution.icon(theme) }),
      order: contribution.order ?? 1000,
      ...(contribution.defaultActive === undefined ? {} : { defaultActive: contribution.defaultActive }),
      content: contribution.render(context),
    }))
}

/**
 * Filter, sort and render document detail block contributions.
 * @param contributions - built-in and plugin document contributions.
 * @param context - current document detail context.
 * @returns resolved blocks in controller order.
 */
export function resolveDocumentDetailBlocks(
  contributions: readonly DocumentDetailBlockContribution[],
  context: DocumentDetailBlockContext,
): readonly ResolvedDetailBlock[] {
  const theme = context.t
  return [...contributions]
    .filter((contribution) => contribution.scope === "document")
    .filter((contribution) => contribution.available?.(context) !== false)
    .sort((left, right) => (left.order ?? 1000) - (right.order ?? 1000) || left.id.localeCompare(right.id))
    .map((contribution) => ({
      id: contribution.id,
      title: contribution.title(theme),
      ...(contribution.group === undefined ? {} : { group: contribution.group(theme) }),
      ...(contribution.icon === undefined ? {} : { icon: contribution.icon(theme) }),
      order: contribution.order ?? 1000,
      ...(contribution.defaultActive === undefined ? {} : { defaultActive: contribution.defaultActive }),
      content: contribution.render(context),
    }))
}
