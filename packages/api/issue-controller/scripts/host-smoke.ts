/**
 * Isolated host smoke for the P3 Remote surface.
 *
 * Mounts a real Cordis `Context`, opens the Matter database, and constructs the
 * three Remote services exactly as a host would, then calls one method per
 * namespace over the Remote objects (not over the services behind them). It
 * proves the assembly and the wire boundary, not the domain logic — the domain
 * suites cover that.
 *
 * Usage:
 *   node --import tsx packages/api/issue-controller/scripts/host-smoke.ts
 *   node --import tsx packages/api/issue-controller/scripts/host-smoke.ts -- --json
 *
 * @module @matter/issue-controller/scripts/host-smoke
 */

import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context } from "@deepseek-ai/cordis"
import { openMatterDb } from "../../../storage/storage-sqlite/src/index.ts"
import { ProjectService, ProjectRemoteService } from "../../project-controller/src/index.ts"
import { IssueService, IssueRemoteService } from "../src/index.ts"
import { DocumentService, DocumentRemoteService } from "../../document-controller/src/index.ts"
import type { ActorContext } from "../../../storage/storage/src/index.ts"

const workspaceId = "ws-host-smoke"
const actor: ActorContext = { kind: "owner", actorId: "owner", workspaceId }

/** Everything the smoke observed, printed as one JSON line. */
interface SmokeReport {
  readonly context: string
  readonly namespaces: readonly string[]
  readonly project: { readonly id: string; readonly key: string; readonly status: string; readonly rev: number }
  readonly issue: { readonly id: string; readonly count: number; readonly status: string }
  readonly documentTree: { readonly roots: number; readonly children: number; readonly path: string }
  readonly gate: { readonly code: string; readonly message: string }
}

/**
 * Run the smoke against a temporary database.
 * @returns the observed report.
 */
export async function runHostSmoke(): Promise<SmokeReport> {
  const dir = mkdtempSync(join(tmpdir(), "matter-host-smoke-"))
  const ctx = new Context()
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId })
  try {
    const resolveCaller = (): ActorContext => actor
    const projects = new ProjectRemoteService(ctx, new ProjectService(db), resolveCaller)
    const issues = new IssueRemoteService(ctx, new IssueService(db), resolveCaller)
    const documents = new DocumentRemoteService(ctx, new DocumentService(db), resolveCaller)

    const project = await projects.create({ requestId: "smoke-project", title: "Host 冒烟", key: "SMOKE" })
    const created = await issues.create({
      requestId: "smoke-issue",
      title: "Remote 可调通",
      issueType: "task",
      md: "## 冒烟\n\n通过 Remote 调用写入。",
    })
    const folder = await documents.create({ requestId: "smoke-folder", kind: "folder", source: "matter", title: "规范" })
    await documents.create({
      requestId: "smoke-doc",
      kind: "doc",
      source: "matter",
      title: "架构",
      parentId: folder.id,
      md: "# 架构",
    })
    const tree = await documents.tree()
    const issueList = await issues.list()

    let gate = { code: "none", message: "no failure observed" }
    try {
      await projects.update({ projectId: project.id, baseRev: 99, patch: { title: "过期写入" } })
    } catch (error) {
      gate = {
        code: remoteCodeOf(error),
        message: error instanceof Error ? error.message : String(error),
      }
    }

    const root = tree.find(node => node.children.length > 0) ?? tree[0]
    return {
      context: "cordis Context + openMatterDb + three Remote services",
      namespaces: ["matterProjects", "matterIssues", "matterDocuments"],
      project: { id: project.id, key: project.key, status: project.status, rev: project.rev },
      issue: { id: created.id, count: issueList.length, status: created.status },
      documentTree: {
        roots: tree.length,
        children: root?.children.length ?? 0,
        path: root?.children[0]?.document.path ?? "",
      },
      gate,
    }
  } finally {
    db.close()
    await ctx.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Read the stable code off a thrown value.
 * @param error - thrown value.
 * @returns the code, or `unknown`.
 */
function remoteCodeOf(error: unknown): string {
  if (error === null || typeof error !== "object") return "unknown"
  const code = Reflect.get(error, "code")
  return typeof code === "string" ? code : "unknown"
}

if (process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].split("/").at(-1) ?? "")) {
  void runHostSmoke()
    .then(report => {
      console.log(process.argv.includes("--json")
        ? JSON.stringify(report)
        : [
          `smoke.matter-host: ${report.context}`,
          `namespaces: ${report.namespaces.join(", ")}`,
          `matterProjects.create -> ${report.project.id} key=${report.project.key} status=${report.project.status} rev=${report.project.rev}`,
          `matterIssues.create -> ${report.issue.id} status=${report.issue.status}`,
          `matterIssues.list -> ${String(report.issue.count)} item(s)`,
          `matterDocuments.tree -> roots=${String(report.documentTree.roots)} children=${String(report.documentTree.children)} path=${report.documentTree.path}`,
          `matterProjects.update(stale rev) -> ${report.gate.code}: ${report.gate.message}`,
        ].join("\n"))
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    })
}
