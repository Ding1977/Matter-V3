/**
 * Durable ledger backed by one JSON snapshot. Each mutation atomically replaces
 * the file; the in-memory repository remains the behavioral reference.
 *
 * @module @matter/llm-ledger/json-repository
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { LedgerRepository } from "./repository.ts"
import type { LedgerSnapshot } from "./types.ts"

/** Read and validate one snapshot. */
function readSnapshot(path: string): LedgerSnapshot {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"))
  if (parsed === null || typeof parsed !== "object") throw new Error(`ledger ${path}: not an object`)
  const record = parsed as Partial<LedgerSnapshot>
  if (record.version !== 1) throw new Error(`ledger ${path}: unsupported version`)
  return {
    version: 1,
    usage: Array.isArray(record.usage) ? record.usage : [],
    daily: Array.isArray(record.daily) ? record.daily : [],
    dailyRows: Array.isArray(record.dailyRows) ? record.dailyRows : [],
    rolledUp: Array.isArray(record.rolledUp) ? record.rolledUp : [],
    balances: Array.isArray(record.balances) ? record.balances : [],
    plans: Array.isArray(record.plans) ? record.plans : [],
    audits: Array.isArray(record.audits) ? record.audits : [],
    watermarks: Array.isArray(record.watermarks) ? record.watermarks : [],
  }
}

/** Durable ledger repository. */
export class JsonLedgerRepository extends LedgerRepository {
  private readonly path: string

  /** @param path - snapshot file. */
  constructor(path: string) {
    const holder: { save: () => void } = { save: () => undefined }
    super({ onChange: () => holder.save() })
    this.path = path
    holder.save = () => this.save()
    if (existsSync(path)) this.restore(readSnapshot(path))
  }

  /** Persist the current snapshot. */
  private save(): void {
    mkdirSync(dirname(this.path), { recursive: true })
    const temporary = `${this.path}.tmp`
    writeFileSync(temporary, `${JSON.stringify(this.snapshot(), null, 2)}\n`)
    renameSync(temporary, this.path)
  }
}
