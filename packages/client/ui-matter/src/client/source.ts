/**
 * Build the work-item read source for this client.
 *
 * The page never talks to the Remote gateway itself: with a Host, reads go
 * through the shared `matterData` cache; without one (tests and a bare preview)
 * the sample source keeps the page renderable.
 *
 * @module @matter/ui-matter/client/source
 */

import type { MatterClient } from "@matter/client-data/client"
import type { IssueDetailDto, IssueDto, IssueEditorDto } from "@matter/issue-controller/types"
import type {
  MatterIssueContentInput,
  MatterIssueCreateInput,
  MatterIssueFieldsInput,
  MatterIssueLinkInput,
  MatterIssueStatusInput,
  MatterIssueSource,
  MatterNamedRef,
  MatterReadOptions,
  MatterSourceHandle,
} from "./contract/index.ts"
import { createSampleIssueSource } from "./sample.ts"

/** Minimal client context surface this source reads. */
export interface MatterSourceContext {
  /** Resolve one client service, such as `matterData`. */
  get?(name: string): unknown
}

/** Project/Document list rows needed to label work-item references. */
interface NamedRecord {
  readonly id: string
  readonly title: string
}

/**
 * Adapt the shared client cache to the page's work-item port.
 * @param client - client data service published by `@matter/client-data`.
 * @returns source reads that use the cache, including entity dependencies.
 */
export function createClientIssueSource(client: MatterClient): MatterIssueSource {
  const readOptions = (options: MatterReadOptions | undefined): { readonly refresh: boolean } | undefined =>
    options?.refresh === true ? { refresh: true } : undefined

  return {
    async list(options) {
      const rows = await client.read<readonly IssueDto[]>("matterIssues/list", undefined, readOptions(options))
      for (const issue of rows) client.depend("matterIssues/list", undefined, `issue:${issue.id}`)
      return rows
    },
    async get(issueId, options) {
      const args = { issueId }
      const detail = await client.read<IssueDetailDto>("matterIssues/get", args, readOptions(options))
      client.depend("matterIssues/get", args, `issue:${issueId}`)
      return detail
    },
    async getForEditor(issueId, options) {
      const args = { issueId }
      const editor = await client.read<IssueEditorDto>("matterIssues/getForEditor", args, readOptions(options))
      client.depend("matterIssues/getForEditor", args, `issue:${issueId}`)
      return editor
    },
    async projects(): Promise<readonly MatterNamedRef[]> {
      const rows = await client.read<readonly NamedRecord[]>("matterProjects/list")
      return rows.map((row) => ({ id: row.id, title: row.title }))
    },
    async documents(): Promise<readonly MatterNamedRef[]> {
      const rows = await client.read<readonly NamedRecord[]>("matterDocuments/list")
      return rows.map((row) => ({ id: row.id, title: row.title }))
    },
    async create(input: MatterIssueCreateInput): Promise<IssueDto> {
      return client.write<IssueDto>("matterIssues/create", { request: input })
    },
    async updateFields(input: MatterIssueFieldsInput): Promise<IssueDto> {
      return client.write<IssueDto>("matterIssues/update", { request: input })
    },
    async updateContent(input: MatterIssueContentInput): Promise<IssueDto> {
      return client.write<IssueDto>("matterIssues/updateContent", { request: input })
    },
    async setStatus(input: MatterIssueStatusInput): Promise<IssueDto> {
      return client.write<IssueDto>("matterIssues/setStatus", { request: input })
    },
    async linkDocument(input: MatterIssueLinkInput): Promise<void> {
      return client.write<void>("matterIssues/linkDocument", { request: input })
    },
    async unlinkDocument(input: MatterIssueLinkInput): Promise<boolean> {
      return client.write<boolean>("matterIssues/unlinkDocument", { request: input })
    },
  }
}

/**
 * Pick the work-item read source for this client.
 * @param ctx - client context that may carry the shared data service.
 * @returns the handle with its kind; `sample` without `matterData`.
 */
export function createMatterSource(ctx: MatterSourceContext): MatterSourceHandle {
  const client = ctx.get?.("matterData") as MatterClient | undefined
  if (client === undefined || client === null) {
    return { kind: "sample", source: createSampleIssueSource() }
  }
  return { kind: "remote", source: createClientIssueSource(client) }
}
