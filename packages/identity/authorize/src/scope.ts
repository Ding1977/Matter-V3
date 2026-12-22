/**
 * Token scope narrowing: a personal access token may be restricted to a subset
 * of the actions its role already allows.
 *
 * An empty or absent scope list keeps the historical meaning: the token carries
 * the full role. Only a non-empty list narrows the grant. Capability scopes such
 * as `channel.work` live in the vocabulary beside the business actions, but a
 * capability scope never widens a business action because the matrix is checked
 * first.
 *
 * @module @matter/authorize/scope
 */

/**
 * Whether a token scope list permits one action.
 * @param scopes - token scopes; `undefined` or empty means the full role.
 * @param action - authorization action or capability scope being attempted.
 * @returns whether the scope list includes the action, or is empty.
 */
export function scopeAllows(scopes: readonly string[] | undefined, action: string): boolean {
  return scopes === undefined || scopes.length === 0 || scopes.includes(action)
}
