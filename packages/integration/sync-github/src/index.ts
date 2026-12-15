/**
 * `@matter/sync-github` — outbound GitHub sync with echo suppression.
 *
 * The package is a seam plus two functions: {@link GitHubClient} is the only path
 * to GitHub (a fake in tests, {@link createGhCliClient} in production), and
 * {@link syncOutbound} / {@link pollInbound} push Matter issues and separate our
 * own writes from external edits. The repository is always configured by the
 * caller — nothing here names a repo, and no credential is read or stored.
 *
 * @module @matter/sync-github
 */

export {
  createGhCliClient,
  fromRaw,
  type GhCliClientOptions,
  type GitHubClient,
} from "./client.ts"

export {
  ANCHOR_END,
  ANCHOR_START,
  bodyWithAnchor,
  isClosed,
  labelsOf,
  nativeAssignees,
  project,
  projectionHash,
  remoteHashOf,
  stateOf,
  stripAnchor,
  type GitHubRepoSettings,
  type RemoteIssue,
  type RemoteIssueInput,
} from "./projection.ts"

export {
  createSyncLoop,
  DEFAULT_POLL_INTERVAL_MS,
  type SyncLoop,
  type SyncLoopOptions,
  type SyncTick,
} from "./loop.ts"

export {
  listPullRequests,
  projectPullRequest,
  pullRequestHash,
  pullRequestKey,
  pullRequestState,
  pullRequestsForIssue,
  PULL_REQUEST_ENTITY_KIND,
  PULL_REQUEST_KIND,
  syncPullRequests,
  type ProjectPullRequestResult,
  type PullRequestClosingIssue,
  type PullRequestProjectionOptions,
  type PullRequestSnapshot,
  type PullRequestState,
  type SyncPullRequestsReport,
} from "./pull-request.ts"

export {
  DEFAULT_PROVIDER,
  ISSUE_ENTITY_KIND,
  ISSUE_KIND,
  linkOfIssue,
  pollInbound,
  syncOutbound,
  type GitHubSyncOptions,
  type InboundReport,
  type OutboundReport,
} from "./sync.ts"
