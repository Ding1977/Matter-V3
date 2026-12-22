/**
 * The permission matrix, transcribed cell by cell from the identity note (D4)
 * and the Agent Channel decision.
 *
 * Two things this file refuses to do:
 *
 * 1. **No rules, only cells.** A decision table written as `if viewer then …` drifts
 *    from the note the moment either side changes; transcription makes a mismatch a
 *    visible diff. `tests/matrix.spec.ts` reads the same table the note prints.
 * 2. **No member kind.** Human and agent at the same role get the same cell — the
 *    matrix has no `MEMBER_KINDS` column, and `verify-matter-authorization-branch`
 *    fails the build if one appears.
 *
 * @module @matter/authorize/matrix
 */

import type { AuthorizationAction, MemberRole } from "@matter/vocab"
import { scopeAllows } from "./scope.ts"

/**
 * One matrix cell.
 *
 * - `allow` / `deny`: fixed for the role.
 * - `own`: allowed only for a resource the caller created (D4 "删除：member 仅自己创建").
 * - `granted`: allowed only with an explicit per-resource grant (D4 "查看私有文档：被授权时").
 */
export type Cell = "allow" | "deny" | "own" | "granted"

/** Ownership of the resource being touched, as resolved by the caller. */
export type Ownership = "own" | "other" | "unknown"

/** Which cell or narrowing layer produced the answer. */
export type DecisionReason = Cell | "unknown-action" | "scope" | "resource-role"

/** A decision plus the reason it was reached. */
export interface Decision {
  readonly allowed: boolean
  /** Which cell or narrowing rule produced the answer; `undefined` for an unknown action. */
  readonly reason: DecisionReason | undefined
}

/**
 * The matrix: action → role → cell.
 *
 * Column order is the note's order (`owner`, `admin`, `member`, `viewer`) so a
 * reviewer can diff it against the table without reordering anything.
 */
const MATRIX: Readonly<Record<AuthorizationAction, Readonly<Record<MemberRole, Cell>>>> = {
  "workspace.settings": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "member.invite": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "member.remove": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "member.setRole": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "member.setStatus": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "project.create": { owner: "allow", admin: "allow", member: "allow", viewer: "deny" },
  "project.write": { owner: "allow", admin: "allow", member: "allow", viewer: "deny" },
  "project.archive": { owner: "allow", admin: "allow", member: "allow", viewer: "deny" },
  "issue.write": { owner: "allow", admin: "allow", member: "allow", viewer: "deny" },
  "document.write": { owner: "allow", admin: "allow", member: "allow", viewer: "deny" },
  // Two rows, not one rule: "delete own" and "delete anyone's" are different actions
  // and the note gives them different columns.
  "entity.deleteOwn": { owner: "allow", admin: "allow", member: "own", viewer: "deny" },
  "entity.deleteAny": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "comment.write": { owner: "allow", admin: "allow", member: "allow", viewer: "allow" },
  "resource.view": { owner: "allow", admin: "allow", member: "allow", viewer: "allow" },
  "document.viewPrivate": { owner: "allow", admin: "allow", member: "granted", viewer: "granted" },
  "channel.read": { owner: "allow", admin: "allow", member: "allow", viewer: "allow" },
  "channel.post": { owner: "allow", admin: "allow", member: "allow", viewer: "deny" },
  "channel.manage": { owner: "allow", admin: "allow", member: "allow", viewer: "deny" },
  "team.create": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "team.manageOwn": { owner: "allow", admin: "allow", member: "allow", viewer: "deny" },
  "team.manageAny": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "team.archive": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "token.manageOwn": { owner: "allow", admin: "allow", member: "allow", viewer: "allow" },
  "token.manageAny": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
  "identity.manageOwn": { owner: "allow", admin: "allow", member: "allow", viewer: "allow" },
  "identity.manageAny": { owner: "allow", admin: "allow", member: "deny", viewer: "deny" },
}

/**
 * The cell for one action and role.
 * @param action - action being attempted.
 * @param role - workspace role of the caller.
 * @returns the cell, or `undefined` for an action outside the matrix.
 */
export function cellOf(action: AuthorizationAction, role: MemberRole): Cell | undefined {
  return MATRIX[action]?.[role]
}

/** Every action the matrix distinguishes, in table order. */
export function actions(): readonly AuthorizationAction[] {
  return Object.keys(MATRIX) as readonly AuthorizationAction[]
}

/**
 * Decide one action.
 *
 * @param input.role - workspace role of the caller.
 * @param input.action - action being attempted.
 * @param input.ownership - whether the caller created the resource; `unknown` is
 *   treated as `other` for `own` cells, so a caller that forgets to pass it is
 *   denied rather than silently allowed.
 * @param input.granted - whether an explicit per-resource grant exists.
 * @returns the decision and the cell it came from.
 */
export function decide(input: {
  readonly role: MemberRole
  readonly action: AuthorizationAction
  readonly ownership?: Ownership
  readonly granted?: boolean
}): Decision {
  const cell = cellOf(input.action, input.role)
  if (cell === undefined) return { allowed: false, reason: "unknown-action" }
  switch (cell) {
    case "allow": return { allowed: true, reason: cell }
    case "deny": return { allowed: false, reason: cell }
    case "own": return { allowed: input.ownership === "own", reason: cell }
    case "granted": return { allowed: input.granted === true, reason: cell }
  }
}

/**
 * List predicate: keep an item when the caller may view it.
 *
 * A list row carries its own visibility facts, so the caller supplies them once
 * and the predicate stays a pure function — no cache lookups inside a filter.
 * @param input - role of the caller and the row's facts.
 * @returns whether the row belongs in the result.
 */
export function filterVisible<T>(input: {
  readonly role: MemberRole
  readonly scopes?: readonly string[]
  readonly items: readonly T[]
  readonly factsOf: (item: T) => { readonly privateDocument?: boolean; readonly granted?: boolean }
}): readonly T[] {
  return input.items.filter((item) => {
    const facts = input.factsOf(item)
    if (facts.privateDocument !== true) return true
    return decide({ role: input.role, action: "document.viewPrivate", granted: facts.granted }).allowed
      && scopeAllows(input.scopes, "document.viewPrivate")
  })
}
