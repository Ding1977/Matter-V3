/**
 * GitHub client seam.
 *
 * {@link GitHubClient} is the only way the sync touches GitHub, so tests inject an
 * in-memory client and live runs inject the CLI one. No credentials live here: the
 * CLI client borrows the host's existing `gh` login, and an injected client decides
 * its own auth. Nothing in this package reads a token or stores one.
 *
 * @module @matter/sync-github/client
 */

import { spawnSync } from "node:child_process"
import type { GitHubRepoSettings, RemoteIssue, RemoteIssueInput } from "./projection.ts"

/** The remote side of the sync. */
export interface GitHubClient {
  /**
   * Open a new issue in the repository.
   * @param repo - target repository.
   * @param input - fields to write.
   * @returns the created issue as GitHub reports it.
   */
  createIssue(repo: GitHubRepoSettings, input: RemoteIssueInput): Promise<RemoteIssue>
  /**
   * Replace the owned fields of an existing issue.
   * @param repo - target repository.
   * @param number - GitHub issue number.
   * @param input - fields to write.
   * @returns the updated issue.
   */
  updateIssue(repo: GitHubRepoSettings, number: number, input: RemoteIssueInput): Promise<RemoteIssue>
  /**
   * Read one issue.
   * @param repo - target repository.
   * @param number - GitHub issue number.
   * @returns the issue, or `undefined` when it does not exist.
   */
  getIssue(repo: GitHubRepoSettings, number: number): Promise<RemoteIssue | undefined>
  /**
   * List issues updated since a point in time.
   * @param repo - target repository.
   * @param options - `since` as an ISO timestamp; omit for every issue.
   * @returns issues, most recently updated first as GitHub returns them.
   */
  listIssues(repo: GitHubRepoSettings, options: { readonly since?: string }): Promise<readonly RemoteIssue[]>
}

/** Subset of a GitHub issue payload this package reads. */
interface RawIssue {
  readonly number?: number
  readonly html_url?: string
  readonly title?: string
  readonly body?: string | null
  readonly state?: string
  readonly state_reason?: string | null
  readonly labels?: readonly (string | { readonly name?: string })[]
  readonly assignees?: readonly { readonly login?: string }[]
  readonly updated_at?: string
}

/**
 * Map a raw GitHub issue payload to the package shape.
 * @param raw - API payload.
 * @returns the issue.
 */
export function fromRaw(raw: RawIssue): RemoteIssue {
  const labels = (raw.labels ?? [])
    .map((label) => (typeof label === "string" ? label : label.name ?? ""))
    .filter((label) => label !== "")
  const assignees = (raw.assignees ?? [])
    .map((assignee) => assignee.login ?? "")
    .filter((login) => login !== "")
  return {
    number: Number(raw.number ?? 0),
    url: raw.html_url ?? "",
    title: raw.title ?? "",
    body: raw.body ?? "",
    labels,
    assignees,
    state: raw.state === "closed" ? "closed" : "open",
    ...(typeof raw.state_reason === "string" && raw.state_reason !== "" ? { stateReason: raw.state_reason } : {}),
    updatedAt: raw.updated_at ?? "",
  }
}

/** Options for the `gh` CLI client. */
export interface GhCliClientOptions {
  /** Executable to run; defaults to `gh`. */
  readonly command?: string
  /** Clock override for the fake-free path; unused beyond tests. */
  readonly now?: () => number
}

/**
 * A GitHub client backed by the host's signed-in `gh` CLI.
 *
 * The `gh` binary is the auth boundary: whoever is logged in gets their token used
 * and nothing is ever read or written by this package. The repository is passed on
 * every call rather than configured here, so a host can sync several repos.
 * @param options - command override.
 * @returns the client.
 */
export function createGhCliClient(options: GhCliClientOptions = {}): GitHubClient {
  const command = options.command ?? "gh"

  /**
   * Run one `gh api` call with a JSON body on stdin.
   * @param args - API path, method and flags.
   * @param body - JSON body, when the call sends one.
   * @returns parsed response.
   */
  const api = <T>(args: readonly string[], body?: unknown): T => {
    const result = spawnSync(command, ["api", ...args], {
      input: body === undefined ? undefined : JSON.stringify(body),
      encoding: "utf8",
    })
    if (result.status !== 0) {
      const detail = (result.stderr ?? "").trim() || `gh exited with status ${String(result.status)}`
      throw new Error(`gh api ${args.join(" ")} failed: ${detail}`)
    }
    const text = (result.stdout ?? "").trim()
    return (text === "" ? undefined : JSON.parse(text)) as T
  }

  const pathOf = (repo: GitHubRepoSettings): string => `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`

  const fields = (input: RemoteIssueInput): Record<string, unknown> => ({
    title: input.title,
    body: input.body,
    labels: input.labels,
    assignees: input.assignees,
    state: input.state,
    ...(input.stateReason === undefined ? {} : { state_reason: input.stateReason }),
  })

  return {
    async createIssue(repo, input) {
      const raw = api<RawIssue>(["-X", "POST", `${pathOf(repo)}/issues`, "--input", "-"], fields(input))
      return fromRaw(raw)
    },
    async updateIssue(repo, number, input) {
      const raw = api<RawIssue>(["-X", "PATCH", `${pathOf(repo)}/issues/${String(number)}`, "--input", "-"], fields(input))
      return fromRaw(raw)
    },
    async getIssue(repo, number) {
      try {
        const raw = api<RawIssue>([`${pathOf(repo)}/issues/${String(number)}`])
        return fromRaw(raw)
      } catch (error) {
        if (error instanceof Error && /HTTP 404|Not Found|not found/i.test(error.message)) return undefined
        throw error
      }
    },
    async listIssues(repo, options) {
      const query = new URLSearchParams({ state: "all", per_page: "100" })
      if (options.since !== undefined) query.set("since", options.since)
      const raw = api<readonly RawIssue[]>([`${pathOf(repo)}/issues?${query.toString()}`])
      return (raw ?? []).map(fromRaw)
    },
  }
}
