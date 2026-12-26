/**
 * `@matter/matter-server` — standalone Matter data service.
 *
 * @module @matter/matter-server
 */

export {
  addMember,
  bootstrap,
  issueToken,
  revokeToken,
  type AddMemberOptions,
  type AddMemberResult,
  type AdminBaseOptions,
  type BootstrapOptions,
  type BootstrapResult,
  type IssueTokenOptions,
  type IssueTokenResult,
  type RevokeTokenOptions,
} from "./admin.ts"
export { authenticate, bearerOf, type AuthenticatedCaller } from "./auth.ts"
export { failure, failureOf, sendEnvelope, sendJson, type Envelope, type ErrorBody } from "./errors.ts"
export { acquireServerLock, assertNoServerRunning, lockPathOf, releaseServerLock } from "./lock.ts"
export { createEndpoints, type Caller, type EndpointContext, type EndpointDefinition, type EndpointDeps } from "./routes.ts"
export { createRequestHandler, startMatterServer, type MatterServerOptions, type RunningMatterServer } from "./server.ts"
export { createRepoDocsLoop, DEFAULT_REPO_DOCS_INITIAL_DELAY_MS, DEFAULT_REPO_DOCS_INTERVAL_MS, RepoSyncInProgressError, type MatterRepo, type RepoDocsLoop, type RepoDocsLoopOptions } from "./repo-docs-loop.ts"
export { ValidationError, boolean, isRecord, literal, nullable, number, object, optional, string, stringList, type OptionalSchema, type Schema } from "./validate.ts"
export { defaultDbFile, oidcConfigFromEnv, parseServerOptions, runCli } from "./cli.ts"
