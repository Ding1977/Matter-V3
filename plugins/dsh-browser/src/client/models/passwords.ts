export interface PasswordImportEntry {
  readonly origin: string
  readonly username: string
  readonly password: string
  readonly label?: string
}

export type PasswordImportErrorCode =
  | 'invalid_json'
  | 'empty'
  | 'too_many'
  | 'missing_origin'
  | 'invalid_origin'
  | 'missing_username'
  | 'missing_password'

export type PasswordImportParseResult =
  | { readonly ok: true; readonly entries: readonly PasswordImportEntry[] }
  | { readonly ok: false; readonly code: PasswordImportErrorCode }

export const PASSWORD_IMPORT_LIMIT = 5_000

/** Normalize an http(s) URL/host input to its origin; non-web schemes are rejected. */
export function normalizePasswordOrigin(raw: string): string | null {
  const text = raw.trim()
  if (text.length === 0) return null
  try {
    const parsed = new URL(text)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.origin
  } catch {
    return null
  }
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/** Validate one entry without embedding credential values in the error. */
export function buildPasswordEntry(raw: {
  readonly origin?: unknown
  readonly url?: unknown
  readonly username?: unknown
  readonly password?: unknown
  readonly label?: unknown
}): { readonly ok: true; readonly entry: PasswordImportEntry } | { readonly ok: false; readonly code: PasswordImportErrorCode } {
  const originRaw = typeof raw.origin === 'string' ? raw.origin : typeof raw.url === 'string' ? raw.url : ''
  if (originRaw.trim().length === 0) return { ok: false, code: 'missing_origin' }
  const origin = normalizePasswordOrigin(originRaw)
  if (origin === null) return { ok: false, code: 'invalid_origin' }
  if (typeof raw.username !== 'string' || raw.username.trim().length === 0) return { ok: false, code: 'missing_username' }
  if (typeof raw.password !== 'string' || raw.password.length === 0) return { ok: false, code: 'missing_password' }
  const label = typeof raw.label === 'string' ? raw.label.trim().slice(0, 128) : ''
  return {
    ok: true,
    entry: {
      origin,
      username: raw.username,
      password: raw.password,
      ...(label.length > 0 ? { label } : {}),
    },
  }
}

/** Parse a single-entry form into the import payload accepted by the vault host. */
export function buildSinglePasswordImport(input: {
  readonly origin: string
  readonly username: string
  readonly password: string
  readonly label: string
}): PasswordImportParseResult {
  const built = buildPasswordEntry(input)
  if (!built.ok) return { ok: false, code: built.code }
  return { ok: true, entries: [built.entry] }
}

/** Parse pasted JSON: an array, an object with entries/passwords, or one entry object. */
export function parsePasswordImportJson(text: string): PasswordImportParseResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, code: 'invalid_json' }
  }
  let rawEntries: unknown[]
  const record = recordOf(parsed)
  if (Array.isArray(parsed)) rawEntries = parsed
  else if (record !== null && Array.isArray(record.entries)) rawEntries = record.entries
  else if (record !== null && Array.isArray(record.passwords)) rawEntries = record.passwords
  else if (record !== null) rawEntries = [record]
  else return { ok: false, code: 'empty' }
  if (rawEntries.length === 0) return { ok: false, code: 'empty' }
  if (rawEntries.length > PASSWORD_IMPORT_LIMIT) return { ok: false, code: 'too_many' }
  const entries: PasswordImportEntry[] = []
  for (const raw of rawEntries) {
    const item = recordOf(raw)
    if (item === null) return { ok: false, code: 'empty' }
    const built = buildPasswordEntry(item)
    if (!built.ok) return { ok: false, code: built.code }
    entries.push(built.entry)
  }
  return { ok: true, entries }
}
