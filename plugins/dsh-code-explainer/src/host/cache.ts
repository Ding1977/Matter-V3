/**
 * Disk cache keyed by file content hash + model identity + prompt/analysis
 * versions. Stores only derived explanation JSON — never the source file —
 * and writes atomically (temp file + rename) with owner-only permissions.
 */
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FileExplanationDto } from '../shared/remote-types.ts'

export interface CachedExplanation {
  readonly version: 1
  readonly contentHash: string
  readonly modelIdentity: string
  readonly path: string
  readonly dto: FileExplanationDto
}

export function cacheKeyFor(parts: {
  contentHash: string
  modelIdentity: string
  promptVersion: number
  analysisVersion: number
}): string {
  return createHash('sha256')
    .update(`${parts.contentHash}\n${parts.modelIdentity}\n${parts.promptVersion}\n${parts.analysisVersion}`, 'utf8')
    .digest('hex')
}

export class ExplanationCache {
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
  }

  private fileOf(key: string): string {
    return join(this.dir, `${key}.json`)
  }

  read(key: string): CachedExplanation | undefined {
    try {
      const raw = readFileSync(this.fileOf(key), 'utf8')
      if (Buffer.byteLength(raw, 'utf8') > 2_000_000) return undefined
      const parsed = JSON.parse(raw) as unknown
      if (typeof parsed !== 'object' || parsed === null) return undefined
      const entry = parsed as Partial<CachedExplanation>
      if (entry.version !== 1 || typeof entry.contentHash !== 'string' || typeof entry.modelIdentity !== 'string'
        || typeof entry.path !== 'string' || typeof entry.dto !== 'object' || entry.dto === null) return undefined
      return entry as CachedExplanation
    } catch {
      return undefined
    }
  }

  write(key: string, entry: CachedExplanation): void {
    const target = this.fileOf(key)
    const temp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 })
      writeFileSync(temp, JSON.stringify(entry), { encoding: 'utf8', mode: 0o600 })
      renameSync(temp, target)
    } catch {
      try { rmSync(temp, { force: true }) } catch { /* best-effort cleanup */ }
    }
  }

  /** Test/diagnostic helper: number of cached JSON files. */
  count(): number {
    try {
      return readdirSync(this.dir).filter(name => name.endsWith('.json')).length
    } catch {
      return 0
    }
  }
}
