import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { BrowserAnnotation, AnnotationAnchor } from '../shared/annotations.ts'
import { validateAnnotationInput, normalizeAnnotationAnchor } from '../shared/annotations.ts'
import type { BrowserSettings } from '../shared/contracts.ts'
import { BROWSER_LIMITS } from '../shared/limits.ts'
import { BrowserError } from '../shared/errors.ts'
import { isBrowserSearchEngine } from '../shared/url.ts'
import { BROWSER_IDENTITY_MODES } from '../shared/contracts.ts'

interface AnnotationRow {
  id: string
  session_id: string
  page_id: string
  data: string
  delivered_at: number | null
  created_at: number
  updated_at: number
}

function parseJsonObject(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function rowToAnnotation(row: AnnotationRow): BrowserAnnotation {
  const data = parseJsonObject(row.data)
  return {
    id: row.id,
    sessionId: row.session_id,
    pageId: row.page_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    pageUrl: typeof data.pageUrl === 'string' ? data.pageUrl : '',
    pageTitle: typeof data.pageTitle === 'string' ? data.pageTitle : '',
    note: typeof data.note === 'string' ? data.note : '',
    anchor: normalizeAnnotationAnchor(data.anchor),
    screenshotPath: typeof data.screenshotPath === 'string' ? data.screenshotPath : null,
    styleEvidence: data.styleEvidence ?? null,
    state: data.state === 'stale' || data.state === 'detached' ? data.state : 'live',
    deliveredAt: row.delivered_at,
  }
}

/** Browser plugin persistence: settings, history and unsent annotations only (never cookies/passwords/tokens). */
export class BrowserStore {
  private readonly db: DatabaseSync
  private closed = false

  constructor(filePath: string) {
    if (typeof filePath !== 'string' || filePath.length === 0 || filePath.length > 4_096 || /\0/.test(filePath)) {
      throw new BrowserError('browser_invalid_request', 'The browser store path is invalid.')
    }
    if (filePath !== ':memory:') {
      mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 })
    }
    this.db = new DatabaseSync(filePath)
    this.db.exec('PRAGMA foreign_keys = ON')
    if (filePath !== ':memory:') {
      try { this.db.exec('PRAGMA journal_mode = WAL') } catch { /* in-memory or restricted filesystems may not support WAL */ }
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS annotations (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        page_id TEXT NOT NULL,
        data TEXT NOT NULL,
        delivered_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS annotations_session_page ON annotations(session_id, page_id, created_at);
      CREATE TABLE IF NOT EXISTS history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        profile_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        url TEXT NOT NULL,
        title TEXT NOT NULL,
        visited_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS history_profile_scope ON history(profile_id, scope, visited_at);
    `)
  }

  private assertOpen(): void {
    if (this.closed) throw new BrowserError('browser_unavailable', 'The browser store is closed.')
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }

  /** Read persisted settings, keeping only valid values from the known keys. */
  readSettings(): Partial<BrowserSettings> {
    this.assertOpen()
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get('settings') as { value: string } | undefined
    if (row === undefined) return {}
    const raw = parseJsonObject(row.value)
    const out: { -readonly [K in keyof BrowserSettings]?: BrowserSettings[K] } = {}
    if (isBrowserSearchEngine(raw.defaultSearchEngine)) out.defaultSearchEngine = raw.defaultSearchEngine
    if (typeof raw.defaultZoom === 'number' && Number.isFinite(raw.defaultZoom)) out.defaultZoom = Math.min(50, Math.max(-50, raw.defaultZoom))
    if (typeof raw.memorySaverHours === 'number' && Number.isFinite(raw.memorySaverHours)) out.memorySaverHours = Math.min(720, Math.max(0, raw.memorySaverHours))
    if (typeof raw.historyEnabled === 'boolean') out.historyEnabled = raw.historyEnabled
    if (typeof raw.browserIdentity === 'string' && (BROWSER_IDENTITY_MODES as readonly string[]).includes(raw.browserIdentity)) out.browserIdentity = raw.browserIdentity as BrowserSettings['browserIdentity']
    if (typeof raw.extensionsEnabled === 'boolean') out.extensionsEnabled = raw.extensionsEnabled
    if (typeof raw.passwordManagerEnabled === 'boolean') out.passwordManagerEnabled = raw.passwordManagerEnabled
    if (typeof raw.webStoreEnabled === 'boolean') out.webStoreEnabled = raw.webStoreEnabled
    return out
  }

  writeSettings(patch: Partial<BrowserSettings>): void {
    this.assertOpen()
    const merged = { ...this.readSettings(), ...patch }
    this.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run('settings', JSON.stringify(merged))
  }

  addAnnotation(input: ReturnType<typeof validateAnnotationInput>, id: string, now: number): BrowserAnnotation {
    this.assertOpen()
    const record: BrowserAnnotation = {
      id,
      sessionId: input.sessionId,
      pageId: input.pageId,
      createdAt: now,
      updatedAt: now,
      pageUrl: input.pageUrl,
      pageTitle: input.pageTitle ?? '',
      note: input.note,
      anchor: input.anchor ?? null,
      screenshotPath: input.screenshotPath ?? null,
      styleEvidence: input.styleEvidence ?? null,
      state: 'live',
      deliveredAt: null,
    }
    const data = {
      pageUrl: record.pageUrl,
      pageTitle: record.pageTitle,
      note: record.note,
      anchor: record.anchor,
      screenshotPath: record.screenshotPath,
      styleEvidence: record.styleEvidence,
      state: record.state,
    }
    this.db.prepare(`INSERT INTO annotations (id, session_id, page_id, data, delivered_at, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?)`)
      .run(id, record.sessionId, record.pageId, JSON.stringify(data), now, now)
    return record
  }

  listAnnotations(sessionId: string, pageId?: string): BrowserAnnotation[] {
    this.assertOpen()
    const rows = pageId === undefined
      ? this.db.prepare('SELECT id, session_id, page_id, data, delivered_at, created_at, updated_at FROM annotations WHERE session_id = ? ORDER BY created_at ASC, id ASC').all(sessionId)
      : this.db.prepare('SELECT id, session_id, page_id, data, delivered_at, created_at, updated_at FROM annotations WHERE session_id = ? AND page_id = ? ORDER BY created_at ASC, id ASC').all(sessionId, pageId)
    return (rows as unknown as AnnotationRow[]).map(rowToAnnotation)
  }

  getAnnotation(id: string): BrowserAnnotation | null {
    this.assertOpen()
    const row = this.db.prepare('SELECT id, session_id, page_id, data, delivered_at, created_at, updated_at FROM annotations WHERE id = ?').get(id) as unknown as AnnotationRow | undefined
    return row === undefined ? null : rowToAnnotation(row)
  }

  updateAnnotation(id: string, patch: { note?: string; anchor?: AnnotationAnchor | null; screenshotPath?: string | null; styleEvidence?: unknown | null; state?: BrowserAnnotation['state']; updatedAt: number }): BrowserAnnotation | null {
    this.assertOpen()
    const existing = this.getAnnotation(id)
    if (existing === null) return null
    if (patch.note !== undefined && (patch.note.trim().length === 0 || patch.note.length > BROWSER_LIMITS.noteChars)) {
      throw new BrowserError('browser_invalid_request', `The annotation note must be 1..${BROWSER_LIMITS.noteChars} characters.`)
    }
    const next: BrowserAnnotation = {
      ...existing,
      note: patch.note === undefined ? existing.note : patch.note.trim(),
      anchor: patch.anchor === undefined ? existing.anchor : patch.anchor,
      screenshotPath: patch.screenshotPath === undefined ? existing.screenshotPath : patch.screenshotPath,
      styleEvidence: patch.styleEvidence === undefined ? existing.styleEvidence : patch.styleEvidence,
      state: patch.state ?? existing.state,
      updatedAt: patch.updatedAt,
    }
    const data = {
      pageUrl: next.pageUrl,
      pageTitle: next.pageTitle,
      note: next.note,
      anchor: next.anchor,
      screenshotPath: next.screenshotPath,
      styleEvidence: next.styleEvidence,
      state: next.state,
    }
    this.db.prepare('UPDATE annotations SET data = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(data), patch.updatedAt, id)
    return next
  }

  removeAnnotation(id: string): boolean {
    this.assertOpen()
    const result = this.db.prepare('DELETE FROM annotations WHERE id = ?').run(id)
    return Number(result.changes) > 0
  }

  markAnnotationsDelivered(ids: readonly string[], deliveredAt: number): BrowserAnnotation[] {
    this.assertOpen()
    const updated: BrowserAnnotation[] = []
    this.db.exec('BEGIN')
    try {
      for (const id of ids) {
        this.db.prepare('UPDATE annotations SET delivered_at = COALESCE(delivered_at, ?) WHERE id = ?').run(deliveredAt, id)
        const record = this.getAnnotation(id)
        if (record !== null) updated.push(record)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return updated
  }

  addHistory(entry: { profileId: string; scope: string; url: string; title: string; visitedAt: number }): void {
    this.assertOpen()
    this.db.prepare('INSERT INTO history (profile_id, scope, url, title, visited_at) VALUES (?, ?, ?, ?, ?)')
      .run(entry.profileId, entry.scope, entry.url.slice(0, 2_048), entry.title.slice(0, 1_024), entry.visitedAt)
    this.db.prepare(`DELETE FROM history WHERE id IN (SELECT id FROM history WHERE profile_id = ? AND scope = ? ORDER BY visited_at DESC, id DESC LIMIT -1 OFFSET ?)`)
      .run(entry.profileId, entry.scope, BROWSER_LIMITS.historyEntries)
  }

  listHistory(profileId: string, scope?: string, limit = 200): { profileId: string; scope: string; url: string; title: string; visitedAt: number }[] {
    this.assertOpen()
    const capped = Math.max(1, Math.min(BROWSER_LIMITS.historyEntries, Math.trunc(limit)))
    const rows = scope === undefined
      ? this.db.prepare('SELECT profile_id, scope, url, title, visited_at FROM history WHERE profile_id = ? ORDER BY visited_at DESC, id DESC LIMIT ?').all(profileId, capped)
      : this.db.prepare('SELECT profile_id, scope, url, title, visited_at FROM history WHERE profile_id = ? AND scope = ? ORDER BY visited_at DESC, id DESC LIMIT ?').all(profileId, scope, capped)
    return (rows as unknown as { profile_id: string; scope: string; url: string; title: string; visited_at: number }[]).map(row => ({
      profileId: row.profile_id,
      scope: row.scope,
      url: row.url,
      title: row.title,
      visitedAt: row.visited_at,
    }))
  }

  clearHistory(profileId?: string): void {
    this.assertOpen()
    if (profileId === undefined) this.db.prepare('DELETE FROM history').run()
    else this.db.prepare('DELETE FROM history WHERE profile_id = ?').run(profileId)
  }
}
