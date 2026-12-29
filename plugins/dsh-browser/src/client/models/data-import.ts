export const DATA_IMPORT_TYPES = ['history', 'cookies', 'passwords', 'extensions'] as const
export type DataImportType = (typeof DATA_IMPORT_TYPES)[number]

export interface DataImportWarning {
  readonly code: string
  readonly message: string
  readonly dataType?: string
}

export interface DataImportSourceResult {
  readonly family: string
  readonly profileName: string
  readonly dataType: string
  readonly status: string
  readonly count: number
  readonly reason: string
}

export interface DataImportSummary {
  readonly imported: {
    readonly history: number
    readonly cookies: number
    readonly passwords: number
    readonly extensions: number
  }
  readonly storedHistory: number
  readonly warnings: readonly DataImportWarning[]
  readonly results: readonly DataImportSourceResult[]
}

function objectOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function countOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** Normalize the shape returned by Desktop Host `dataImport.run` without trusting extra fields. */
export function summarizeDataImport(raw: unknown): DataImportSummary {
  const record = objectOf(raw)
  const imported = objectOf(record.imported)
  const stored = objectOf(record.stored)
  const rawWarnings = Array.isArray(record.warnings) ? record.warnings : []
  const rawResults = Array.isArray(record.results) ? record.results : []
  const warnings: DataImportWarning[] = []
  for (const item of rawWarnings) {
    const warning = objectOf(item)
    const code = stringOf(warning.code)
    if (code.length === 0) continue
    const dataType = stringOf(warning.dataType)
    warnings.push({
      code,
      message: stringOf(warning.message),
      ...(dataType.length > 0 ? { dataType } : {}),
    })
  }
  const results: DataImportSourceResult[] = []
  for (const item of rawResults) {
    const result = objectOf(item)
    const family = stringOf(result.family)
    const dataType = stringOf(result.dataType)
    if (family.length === 0 && dataType.length === 0) continue
    results.push({
      family,
      profileName: stringOf(result.profileName),
      dataType,
      status: stringOf(result.status) || 'unknown',
      count: countOf(result.count),
      reason: stringOf(result.reason),
    })
  }
  return {
    imported: {
      history: countOf(imported.history),
      cookies: countOf(imported.cookies),
      passwords: countOf(imported.passwords),
      extensions: countOf(imported.extensions),
    },
    storedHistory: countOf(stored.history),
    warnings,
    results,
  }
}
