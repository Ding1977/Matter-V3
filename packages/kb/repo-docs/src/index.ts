/**
 * Repository documentation indexer.
 *
 * Scans a checkout's `docs/` tree and `.agents/notes/` lifecycle folders, then
 * reconciles them into `source = repo` document rows. The hard requirement is
 * stable ids: when an agent note moves from `proposed/` to `implemented/`, the
 * `DOC-N` must not change, because issues and comments link to it.
 *
 * ## Three-level move detection
 *
 * 1. **Git rename** — the caller passes `renames` from `git diff --find-renames`.
 * 2. **Agent Note semantic key** — `{class}/{filename}` survives a lifecycle move
 *    because the filename carries the authoring date.
 * 3. **Content fingerprint** — a path that disappeared and a path that appeared
 *    with the same `content_hash` in the same scan are the same document.
 *
 * A `repo` document is a pointer row: the checkout is the only content truth, so
 * the row stores metadata (`title`, `content_hash`, `doc_tier`, `lifecycle`) and
 * no Markdown. The candidate Markdown read during a scan is used transiently for
 * hashing and derived edges. A `repo` document never goes through
 * `@matter/blocks`' parser: DSH's own docs use `<details>`, HTML anchors and
 * comments that the parser is right to reject for authored content.
 *
 * @module @matter/repo-docs
 */

import { createHash } from "node:crypto"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import {
  createDocument,
  deleteDocument,
  updateDocumentMeta,
} from "@matter/document"
import { edgesFromMarkdown, rebuildWorkspaceEdges, refreshDocumentMarkdownEdges } from "@matter/references"
import type { ActorContext, DocumentRecord, MatterDb } from "@matter/storage"

/** One Markdown file found in the repository. */
export interface RepoDocCandidate {
  /** Path relative to the repository root, forward slashes. */
  readonly repoPath: string
  /** Title from the first heading (Agent Note gate prefix stripped for notes), or the file name. */
  readonly title: string
  /** Raw Markdown read from the checkout; used for hashing and edges, never stored. */
  readonly md: string
  /** SHA-256 of `md`. */
  readonly contentHash: string
  /** Disk modification time of the file in epoch milliseconds. */
  readonly modifiedAt: number
  /** Document tier derived from the path. */
  readonly docTier: string
  /** Note lifecycle when the file lives under `.agents/notes/<lifecycle>/`. */
  readonly lifecycle?: string
  /** Stable semantic key for agent notes: `{class}/{filename}`. */
  readonly noteKey?: string
}

/** Input for one sync run. */
export interface RepoSyncInput {
  /** Open database. */
  readonly db: MatterDb
  /** Workspace the repository belongs to. */
  readonly workspaceId: string
  /** Repository identity stored on every row. */
  readonly repoId: string
  /** Absolute path of the checkout. */
  readonly root: string
  /** Actor credited for created or updated rows. */
  readonly actor: ActorContext
  /** Rename pairs from `git diff --find-renames`, relative paths. */
  readonly renames?: readonly { readonly from: string; readonly to: string }[]
  /** Clock override. */
  readonly now?: () => number
}

/** Outcome of one sync run. */
export interface RepoSyncReport {
  readonly created: number
  readonly updated: number
  readonly moved: number
  readonly removed: number
  readonly unchanged: number
  /** Final `repoPath → DOC-N` map, so callers can link without querying. */
  readonly ids: Readonly<Record<string, string>>
}

/** Lifecycle folder names under `.agents/notes/`. */
const LIFECYCLES: ReadonlySet<string> = new Set(["proposed", "implemented", "rejected", "archived"])

/** Frozen first-phase exclusions: generated files, retired research and bilingual pairs. */
const EXCLUDED_PATHS: ReadonlySet<string> = new Set([
  "docs/dependency-catalog.md",
  "docs/module-graph.md",
  "docs/dsh-14-tier-doc-architecture.md",
  "docs/dsh-gate-parity.md",
  "docs/dsh-gates-adoption-plan.md",
  "docs/i18n/pair-example.md",
  "docs/i18n/pair-example.zh.md",
  "docs/AGENTS.md",
])

/**
 * Frozen first-phase scope: only `docs/` and `.agents/notes/`, minus explicit
 * exclusions and any `AGENTS.md`.
 * @param repoPath - repository-relative path.
 * @returns whether the path may become a candidate.
 */
function isIndexable(repoPath: string): boolean {
  if (repoPath === "AGENTS.md" || repoPath.endsWith("/AGENTS.md")) return false
  if (EXCLUDED_PATHS.has(repoPath)) return false
  return repoPath.startsWith("docs/") || repoPath.startsWith(".agents/notes/")
}

/**
 * Recursively list Markdown files under one directory.
 * @param dir - absolute directory.
 * @returns absolute paths.
 */
function markdownFiles(dir: string): string[] {
  const out: string[] = []
  let entries: readonly string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = join(dir, entry)
    const info = statSync(full)
    if (info.isDirectory()) out.push(...markdownFiles(full))
    else if (entry.endsWith(".md")) out.push(full)
  }
  return out
}

/**
 * First `# ` heading, or the file name without extension. Agent Notes carry a
 * gate-mandated `Agent Note: ` H1 prefix, so titles derived from notes strip
 * that prefix (case-insensitively) and fall back to the file name if empty.
 * @param md - file contents.
 * @param repoPath - path used as the fallback title and notes check.
 * @returns the title.
 */
function titleOf(md: string, repoPath: string): string {
  const fallback = (repoPath.split("/").at(-1) ?? repoPath).replace(/\.md$/, "")
  for (const line of md.split("\n")) {
    if (line.startsWith("# ")) {
      const heading = line.slice(2).trim()
      if (repoPath.startsWith(".agents/notes/") && /^agent note:/i.test(heading)) {
        const stripped = heading.replace(/^agent note:/i, "").trim()
        return stripped === "" ? fallback : stripped
      }
      return heading
    }
  }
  return fallback
}

/**
 * Classify one path into a tier, lifecycle and note key.
 * @param repoPath - repository-relative path.
 * @returns classification.
 */
function classify(repoPath: string): { readonly docTier: string; readonly lifecycle?: string; readonly noteKey?: string } | undefined {
  const segments = repoPath.split("/")
  if (segments[0] === ".agents" && segments[1] === "notes") {
    const lifecycle = segments[2]
    if (lifecycle !== undefined && LIFECYCLES.has(lifecycle)) {
      const rest = segments.slice(3)
      const className = rest.length >= 2 ? rest[0] ?? "misc" : "misc"
      const file = rest.at(-1) ?? repoPath
      return {
        docTier: `notes/${className}`,
        lifecycle,
        noteKey: `${className}/${file}`,
      }
    }
    // `.agents/notes/README.md` and other root notes are unclassified notes.
    return { docTier: "notes" }
  }
  if (segments[0] === "docs") {
    if (segments.length >= 3) return { docTier: segments[1] ?? "docs" }
    return { docTier: (segments[1] ?? "docs").replace(/\.md$/, "") }
  }
  return undefined
}

/**
 * Derive the document status from a repository path. Agent Notes map directly
 * to their lifecycle folder; other repository docs are current (`implemented`).
 * @param lifecycle - lifecycle folder when the path is an Agent Note.
 * @returns the derived status.
 */
function statusFor(lifecycle: string | undefined): string {
  return lifecycle ?? "implemented"
}

/**
 * Discover every indexable Markdown file in a checkout.
 * @param root - absolute path of the repository.
 * @returns candidates ordered by path.
 */
export function discoverRepoDocs(root: string): readonly RepoDocCandidate[] {
  const files = [
    ...markdownFiles(join(root, "docs")),
    ...markdownFiles(join(root, ".agents", "notes")),
  ]
  return files
    .flatMap((full) => {
      const repoPath = relative(root, full).split("\\").join("/")
      if (!isIndexable(repoPath)) return []
      const classification = classify(repoPath)
      if (classification === undefined) return []
      const md = readFileSync(full, "utf8")
      const modifiedAt = Math.round(statSync(full).mtimeMs)
      return [{
        repoPath,
        title: titleOf(md, repoPath),
        md,
        contentHash: createHash("sha256").update(md).digest("hex"),
        modifiedAt,
        docTier: classification.docTier,
        ...(classification.lifecycle === undefined ? {} : { lifecycle: classification.lifecycle }),
        ...(classification.noteKey === undefined ? {} : { noteKey: classification.noteKey }),
      }]
    })
    .sort((left, right) => left.repoPath.localeCompare(right.repoPath))
}

/**
 * Move one existing row to a new repository path, keeping its id.
 * @param db - open database.
 * @param actor - writer.
 * @param record - current row.
 * @param repoPath - new path.
 * @returns the updated row.
 */
function moveRow(db: MatterDb, actor: ActorContext, record: DocumentRecord, repoPath: string): DocumentRecord {
  return updateDocumentMeta(db, actor, {
    documentId: record.id,
    baseRev: record.rev,
    patch: { repoPath },
  })
}

/**
 * Reconcile the checkout into repository documents.
 * @param input - database, repository identity, checkout path and actor.
 * @returns counts and the final path → id map.
 */
export function syncRepoDocs(input: RepoSyncInput): RepoSyncReport {
  const { db, workspaceId, repoId, root, actor } = input
  const now = input.now ?? Date.now
  const candidates = discoverRepoDocs(root)
  const byPath = new Map(candidates.map((candidate) => [candidate.repoPath, candidate]))

  const existing = db.read((tx) => tx.documents.listByRepo(workspaceId, repoId))
  const rowsByPath = new Map(existing.map((row) => [row.repoPath ?? "", row]))
  const claimed = new Set<string>()
  let created = 0
  let updated = 0
  let moved = 0
  let unchanged = 0

  const validateEdges = (md: string): void => {
    // Parse before mutating the row so a malformed escape cannot leave a row
    // whose content hash a later unchanged sync would skip.
    edgesFromMarkdown(workspaceId, "pending", md)
  }
  const refreshEdges = (documentId: string, md: string): void => {
    db.transaction((tx) => {
      refreshDocumentMarkdownEdges(tx, workspaceId, documentId, md)
    })
  }

  // Level 1: renames supplied by git.
  const movedPaths = new Set<string>()
  for (const rename of input.renames ?? []) {
    const row = rowsByPath.get(rename.from)
    const target = byPath.get(rename.to)
    if (row === undefined || target === undefined) continue
    validateEdges(target.md)
    const next = moveRow(db, actor, row, rename.to)
    rowsByPath.delete(rename.from)
    rowsByPath.set(rename.to, next)
    claimed.add(next.id)
    movedPaths.add(rename.to)
    moved += 1
  }

  // Level 2: agent-note semantic key. Level 3: identical content at a vanished path.
  const movedSemantic = (candidate: RepoDocCandidate): DocumentRecord | undefined => {
    if (candidate.noteKey === undefined) return undefined
    for (const [path, row] of rowsByPath) {
      if (claimed.has(row.id)) continue
      if (byPath.has(path)) continue
      if (classify(path)?.noteKey !== candidate.noteKey) continue
      return row
    }
    return undefined
  }
  const movedByContent = (candidate: RepoDocCandidate): DocumentRecord | undefined => {
    for (const [path, row] of rowsByPath) {
      if (claimed.has(row.id)) continue
      if (byPath.has(path)) continue
      if (row.contentHash !== candidate.contentHash) continue
      return row
    }
    return undefined
  }

  const ids: Record<string, string> = {}

  for (const candidate of candidates) {
    const existingRow = rowsByPath.get(candidate.repoPath)
    if (existingRow !== undefined) {
      // A row already sitting at this path — whether it was there before or was
      // moved here by a git rename in this run — is the existing branch; claiming
      // it twice is harmless, creating a second row would hit the unique index.
      claimed.add(existingRow.id)
      ids[candidate.repoPath] = existingRow.id
      let current = existingRow
      let changed = false
      const candidateStatus = statusFor(candidate.lifecycle)
      const movedHere = movedPaths.has(candidate.repoPath)
      const needsMeta = current.contentHash !== candidate.contentHash
        || current.title !== candidate.title
        || current.docTier !== candidate.docTier
        || current.lifecycle !== candidate.lifecycle
        || current.status !== candidateStatus
        || current.repoModifiedAt !== candidate.modifiedAt
      if (needsMeta || movedHere) validateEdges(candidate.md)
      if (needsMeta) {
        current = updateDocumentMeta(db, actor, {
          documentId: current.id,
          baseRev: current.rev,
          patch: {
            title: candidate.title,
            docTier: candidate.docTier,
            lifecycle: candidate.lifecycle ?? null,
            status: candidateStatus,
            contentHash: candidate.contentHash,
            repoModifiedAt: candidate.modifiedAt,
          },
        })
        rowsByPath.set(candidate.repoPath, current)
        changed = true
      }
      if (changed) updated += 1
      else if (!movedHere) unchanged += 1
      if (changed || movedHere) refreshEdges(current.id, candidate.md)
      continue
    }

    const source = movedSemantic(candidate) ?? movedByContent(candidate)
    if (source !== undefined) {
      validateEdges(candidate.md)
      claimed.add(source.id)
      let current = moveRow(db, actor, source, candidate.repoPath)
      rowsByPath.delete(source.repoPath ?? "")
      rowsByPath.set(candidate.repoPath, current)
      ids[candidate.repoPath] = current.id
      // A move may also change the content hash, title, tier, lifecycle, status or mtime.
      const candidateStatus = statusFor(candidate.lifecycle)
      if (current.contentHash !== candidate.contentHash
        || current.title !== candidate.title
        || current.docTier !== candidate.docTier
        || current.lifecycle !== candidate.lifecycle
        || current.status !== candidateStatus
        || current.repoModifiedAt !== candidate.modifiedAt) {
        current = updateDocumentMeta(db, actor, {
          documentId: current.id,
          baseRev: current.rev,
          patch: {
            title: candidate.title,
            docTier: candidate.docTier,
            lifecycle: candidate.lifecycle ?? null,
            status: candidateStatus,
            contentHash: candidate.contentHash,
            repoModifiedAt: candidate.modifiedAt,
          },
        })
        rowsByPath.set(candidate.repoPath, current)
      }
      refreshEdges(current.id, candidate.md)
      moved += 1
      continue
    }

    validateEdges(candidate.md)
    const row = createDocument(db, actor, {
      requestId: `repo:${repoId}:${candidate.repoPath}`,
      kind: "doc",
      source: "repo",
      title: candidate.title,
      repoId,
      repoPath: candidate.repoPath,
      docTier: candidate.docTier,
      status: statusFor(candidate.lifecycle),
      ...(candidate.lifecycle === undefined ? {} : { lifecycle: candidate.lifecycle }),
      contentHash: candidate.contentHash,
      repoModifiedAt: candidate.modifiedAt,
    }, { now })
    claimed.add(row.id)
    rowsByPath.set(candidate.repoPath, row)
    ids[candidate.repoPath] = row.id
    refreshEdges(row.id, candidate.md)
    created += 1
  }

  // Rows whose path vanished and that were not claimed by a move are gone.
  let removed = 0
  for (const row of existing) {
    if (claimed.has(row.id)) continue
    deleteDocument(db, actor, { documentId: row.id, mode: "cascade" }, { now })
    removed += 1
  }

  // The sync is not one transaction across files; once it settles, rebuild the
  // workspace's managed edges. Repository rows keep the edges just written from
  // candidate Markdown because their stored rows carry no Markdown to derive from.
  db.transaction(tx => {
    rebuildWorkspaceEdges(tx, workspaceId)
  })

  return { created, updated, moved, removed, unchanged, ids }
}
