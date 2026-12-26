/**
 * Repository document body reader port.
 *
 * Repository documents are pointer rows: the checkout holds the only Markdown
 * copy. The read-only references service asks this port for the current text on
 * every read; an unavailable checkout degrades the body to `source-unavailable`
 * without failing the rest of the view.
 *
 * @module @matter/references-controller/reader
 */

import { readFileSync } from "node:fs"
import { isAbsolute, relative, resolve, sep } from "node:path"
import type { DocumentRecord } from "@matter/storage"

/**
 * Supply the Markdown body of one repository document.
 * Returns `undefined` when the checkout cannot be read for that record.
 */
export type DocumentContentReader = (record: DocumentRecord) => string | undefined

/**
 * Build a filesystem reader over a fixed `repoId → absolute root` map.
 * Paths are resolved inside the mapped root and rejected when they escape it;
 * any lookup or read failure answers `undefined`.
 * @param repoRoots - repository identity to absolute checkout path.
 * @returns reader function for injection into the references service.
 */
export function createRepoReader(repoRoots: Readonly<Record<string, string>>): DocumentContentReader {
  const roots = new Map<string, string>()
  for (const [repoId, root] of Object.entries(repoRoots)) {
    roots.set(repoId, resolve(root))
  }
  return (record: DocumentRecord): string | undefined => {
    if (record.source !== "repo" || record.repoId === undefined || record.repoPath === undefined) return undefined
    const root = roots.get(record.repoId)
    if (root === undefined) return undefined
    const candidate = resolve(root, record.repoPath)
    const inside = relative(root, candidate)
    if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) return undefined
    try {
      return readFileSync(candidate, "utf8")
    } catch {
      return undefined
    }
  }
}
