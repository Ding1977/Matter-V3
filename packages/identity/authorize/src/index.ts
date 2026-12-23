/**
 * `@matter/authorize` — the pure authorization kernel.
 *
 * Zero runtime dependencies beyond the vocabulary: decisions are a table lookup,
 * visibility is a filter, and membership is an in-memory snapshot with an
 * invalidation version. Nothing here talks to a database, a gateway or a clock,
 * which is what lets the matrix be tested cell by cell and reused by the Remote
 * gateway, the controllers and the client's own affordances without drift.
 *
 * @module @matter/authorize
 */

export {
  actions,
  cellOf,
  decide,
  filterVisible,
  type Cell,
  type Decision,
  type DecisionReason,
  type Ownership,
} from "./matrix.ts"

export {
  decideRequest,
  resourceAllows,
  type ChannelResourceScope,
  type RequestDecisionInput,
  type ResourceScope,
  type TeamResourceScope,
} from "./decision.ts"

export { scopeAllows } from "./scope.ts"

export {
  createMembershipCache,
  type Membership,
  type MembershipCache,
  type MembershipSnapshot,
} from "./cache.ts"

export {
  actionOfEndpoint,
  allowedEndpoints,
  mappedEndpoints,
} from "./endpoints.ts"
