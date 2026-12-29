import test from 'node:test'
import assert from 'node:assert/strict'
import type { BrowserAnnotation } from '../src/shared/annotations.ts'
import { annotationAnchorSummary, annotationStatusKey, canSubmitAnnotationNote, filterAnnotations, removeAnnotationFromList, sortAnnotations, upsertAnnotation } from '../src/client/models/annotations.ts'
import { annotationDrawingCount, annotationDraftStorageKey, loadAnnotationDraft, loadAnnotationIncludeDetails, saveAnnotationDraft, saveAnnotationIncludeDetails } from '../src/client/models/annotations.ts'
import { clampZoomFactor, formatZoomPercent, loadSiteZoom, saveSiteZoom, siteDisplayLabel, siteKeyForUrl, stepZoomFactor , appearanceStorageKey, loadSiteAppearance, saveSiteAppearance, fitZoomFactor , findStartOptions, findStepOptions } from '../src/client/models/toolbar.ts'
import { dedupeHistory, filterHistory, historyHost, historySummary } from '../src/client/models/history.ts'
import { applyDownloadEvent, downloadActions, downloadProgress, shelfVisible, type BrowserDownload } from '../src/client/models/downloads.ts'
import { currentPrompt, enqueuePrompt, parseFileChooserPaths, promptAcceptsText, promptChoices, promptResponseFor, resolvePrompt, type BrowserUiPrompt } from '../src/client/models/prompts.ts'

function annotation(id: string, overrides: Partial<BrowserAnnotation> = {}): BrowserAnnotation {
  return { id, sessionId: 'S-1', pageId: 'P-1', createdAt: 1, updatedAt: 1, pageUrl: 'https://example.test', pageTitle: 'Example', note: `note ${id}`, anchor: null, screenshotPath: null, styleEvidence: null, state: 'live', deliveredAt: null, ...overrides }
}

test('annotation model sorts, upserts, filters by delivery/state and validates draft notes', () => {
  const first = annotation('a', { createdAt: 1 })
  const second = annotation('b', { createdAt: 2, state: 'stale' })
  const third = annotation('c', { createdAt: 3, deliveredAt: 10 })
  const list = sortAnnotations([first, second, third])
  assert.deepEqual(list.map(item => item.id), ['c', 'b', 'a'])
  const inserted = upsertAnnotation([first], second)
  assert.deepEqual(inserted.map(item => item.id), ['b', 'a'])
  const changed = upsertAnnotation(inserted, { ...second, note: 'changed' })
  assert.equal(changed.find(item => item.id === 'b')?.note, 'changed')
  assert.deepEqual(removeAnnotationFromList(list, 'b').map(item => item.id), ['c', 'a'])
  assert.deepEqual(filterAnnotations([first, second, third], 'unsent').map(item => item.id), ['b', 'a'])
  assert.deepEqual(filterAnnotations([first, second, third], 'delivered').map(item => item.id), ['c'])
  assert.deepEqual(filterAnnotations([first, second, third], 'all', 'P-1').length, 3)
  assert.equal(annotationStatusKey(first), 'unsent')
  assert.equal(annotationStatusKey(second), 'stale')
  assert.equal(annotationStatusKey(third), 'delivered')
  assert.equal(canSubmitAnnotationNote('  hello  '), true)
  assert.equal(canSubmitAnnotationNote('   '), false)
  assert.equal(canSubmitAnnotationNote('x'.repeat(4_001)), false)
  assert.equal(annotationAnchorSummary({ ...first, anchor: { role: 'button', name: 'Save', text: 'Save', selector: '#save', rect: { x: 0, y: 0, width: 1, height: 1 }, frameId: 'main' } }), 'button · Save · #save')
  assert.equal(annotationAnchorSummary(first), '')
})

test('history model filters, summarises hosts and dedupes newest visits', () => {
  const entries = [
    { url: 'https://example.test/a', title: 'Alpha page', visitedAt: 10, profileId: 'default', scope: 'cwd:/repo' },
    { url: 'https://other.test/b', title: 'Beta page', visitedAt: 30, profileId: 'default', scope: 'cwd:/repo' },
    { url: 'https://example.test/a', title: 'Alpha older', visitedAt: 5, profileId: 'default', scope: 'cwd:/repo' },
  ]
  assert.deepEqual(filterHistory(entries, '').length, 3)
  assert.deepEqual(filterHistory(entries, 'beta').map(entry => entry.url), ['https://other.test/b'])
  assert.deepEqual(filterHistory(entries, 'EXAMPLE.test/a').map(entry => entry.visitedAt), [10, 5])
  assert.equal(historyHost('https://example.test/a'), 'example.test')
  assert.equal(historyHost('not a url'), '')
  assert.deepEqual(historySummary(entries), { total: 3, hosts: ['example.test', 'other.test'], latestAt: 30 })
  const deduped = dedupeHistory(entries)
  assert.deepEqual(deduped.map(entry => [entry.url, entry.visitedAt]), [['https://other.test/b', 30], ['https://example.test/a', 10]])
})

test('download model reduces host events and exposes only valid shelf actions', () => {
  let downloads: BrowserDownload[] = []
  assert.equal(shelfVisible(downloads), false)
  downloads = applyDownloadEvent(downloads, { type: 'started', id: 'd1', filename: 'report.pdf', url: 'https://example.test/report.pdf', totalBytes: 100 })
  downloads = applyDownloadEvent(downloads, { type: 'started', id: 'd1', filename: 'duplicate.pdf' })
  assert.equal(downloads.length, 1)
  assert.equal(downloads[0]?.state, 'in-progress')
  assert.deepEqual(downloadActions(downloads[0]!), ['cancel'])
  assert.equal(downloadProgress(downloads[0]!), 0)
  downloads = applyDownloadEvent(downloads, { type: 'progress', id: 'd1', receivedBytes: 50 })
  assert.equal(downloadProgress(downloads[0]!), 0.5)
  // out-of-order older progress does not rewind the bar
  downloads = applyDownloadEvent(downloads, { type: 'progress', id: 'd1', receivedBytes: 40 })
  assert.equal(downloads[0]?.receivedBytes, 50)
  downloads = applyDownloadEvent(downloads, { type: 'completed', id: 'd1', path: '/tmp/report.pdf' })
  assert.equal(downloads[0]?.state, 'completed')
  assert.deepEqual(downloadActions(downloads[0]!), ['open', 'show', 'dismiss'])
  assert.equal(downloadProgress(downloads[0]!), 0.5)
  downloads = applyDownloadEvent(downloads, { type: 'started', id: 'd2', filename: 'fail.bin' })
  downloads = applyDownloadEvent(downloads, { type: 'failed', id: 'd2', error: 'network' })
  assert.equal(downloads.find(item => item.id === 'd2')?.error, 'network')
  assert.deepEqual(downloadActions(downloads.find(item => item.id === 'd2')!), ['dismiss'])
  downloads = applyDownloadEvent(downloads, { type: 'started', id: 'd3', filename: 'cancel.bin' })
  downloads = applyDownloadEvent(downloads, { type: 'cancel-requested', id: 'd3' })
  assert.equal(downloads.find(item => item.id === 'd3')?.state, 'cancelled')
  assert.deepEqual(downloadActions(downloads.find(item => item.id === 'd3')!), ['dismiss'])
  downloads = applyDownloadEvent(downloads, { type: 'dismissed', id: 'd2' })
  assert.equal(downloads.some(item => item.id === 'd2'), false)
  assert.equal(shelfVisible(downloads), true)
  downloads = applyDownloadEvent(downloads, { type: 'dismissed', id: 'd1' })
  downloads = applyDownloadEvent(downloads, { type: 'dismissed', id: 'd3' })
  assert.equal(shelfVisible(downloads), false)
  assert.equal(downloadProgress({ id: 'x', filename: 'x', url: '', state: 'in-progress', receivedBytes: 1, totalBytes: null, path: null, error: null }), null)
})

test('prompt model queues dedupes, chooses valid responses per kind and fails closed on invalid choices', () => {
  const permission: BrowserUiPrompt = { requestId: 'r1', kind: 'permission', origin: 'https://example.test', message: 'Use your camera?' }
  const dialog: BrowserUiPrompt = { requestId: 'r2', kind: 'jsDialog', origin: 'https://example.test', message: 'Delete?', details: { type: 'confirm' } }
  let queue: BrowserUiPrompt[] = []
  queue = enqueuePrompt(queue, permission)
  queue = enqueuePrompt(queue, permission)
  queue = enqueuePrompt(queue, dialog)
  assert.equal(queue.length, 2)
  assert.equal(currentPrompt(queue)?.requestId, 'r1')
  assert.deepEqual(promptChoices(permission), ['allow-once', 'remember', 'deny'])
  assert.deepEqual(promptChoices(dialog), ['accept', 'dismiss'])
  assert.equal(promptAcceptsText(permission), false)
  assert.equal(promptAcceptsText(dialog), true)
  assert.deepEqual(promptResponseFor(permission, 'allow-once'), { decision: 'allow-once' })
  assert.deepEqual(promptResponseFor(permission, 'remember'), { decision: 'remember' })
  assert.deepEqual(promptResponseFor(permission, 'accept'), null)
  assert.deepEqual(promptResponseFor(dialog, 'accept', 'yes'), { accept: true, text: 'yes' })
  assert.deepEqual(promptResponseFor(dialog, 'dismiss'), { accept: false })
  assert.deepEqual(promptResponseFor(dialog, 'allow-once'), null)
  const httpAuth: BrowserUiPrompt = { requestId: 'r3', kind: 'httpAuth', origin: 'https://example.test', message: 'Login' }
  assert.deepEqual(promptResponseFor(httpAuth, 'accept', 'user:pass'), { accept: true, text: 'user:pass' })
  assert.deepEqual(promptResponseFor(httpAuth, 'deny'), { accept: false })
  queue = resolvePrompt(queue, 'r1')
  assert.equal(currentPrompt(queue)?.requestId, 'r2')
  queue = resolvePrompt(queue, 'missing')
  assert.equal(queue.length, 1)
  assert.equal(currentPrompt([]), null)
})


test('annotation preferences, drafts and drawing evidence helpers are isolated per session URL', () => {
  const map = new Map<string, string>()
  const storage = { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value) }, removeItem: (key: string) => { map.delete(key) } }
  assert.equal(loadAnnotationIncludeDetails(storage), true)
  saveAnnotationIncludeDetails(storage, false)
  assert.equal(loadAnnotationIncludeDetails(storage), false)
  saveAnnotationIncludeDetails(storage, true)
  assert.equal(loadAnnotationIncludeDetails(storage), true)
  const key = annotationDraftStorageKey('session-1', 'https://example.com/a b')
  saveAnnotationDraft(storage, key, 'draft note')
  assert.equal(loadAnnotationDraft(storage, key), 'draft note')
  assert.notEqual(key, annotationDraftStorageKey('session-1', 'https://example.com/other'))
  saveAnnotationDraft(storage, key, '')
  assert.equal(loadAnnotationDraft(storage, key), '')
  assert.equal(annotationDrawingCount(undefined), 0)
  assert.equal(annotationDrawingCount({ drawings: [{ tool: 'rect' }, { tool: 'pen' }] }), 2)
  assert.equal(annotationDrawingCount({ drawings: 'bad' }), 0)
})


test('toolbar zoom helpers clamp, format, persist by site and step', () => {
  const map = new Map<string, string>()
  const storage = { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value) }, removeItem: (key: string) => { map.delete(key) } }
  assert.equal(siteKeyForUrl('https://example.com/a/b?q=1'), 'https://example.com')
  assert.equal(siteDisplayLabel('https://example.com/a/b'), 'example.com')
  assert.equal(siteKeyForUrl('about:blank'), '')
  assert.equal(clampZoomFactor(0.01), 0.25)
  assert.equal(clampZoomFactor(99), 5)
  assert.equal(stepZoomFactor(1, 'in'), 1.1)
  assert.equal(stepZoomFactor(1, 'out'), 0.9)
  assert.equal(formatZoomPercent(1.1), '110%')
  assert.equal(loadSiteZoom(storage, 'https://example.com/page'), 1)
  saveSiteZoom(storage, 'https://example.com/page', 1.25)
  assert.equal(loadSiteZoom(storage, 'https://example.com/other'), 1.25)
  assert.equal(loadSiteZoom(storage, 'https://other.test/'), 1)
  saveSiteZoom(storage, 'https://example.com/other', 1)
  assert.equal(map.size, 0)
})


test('site appearance persists per origin and auto clears the override', () => {
  const store = new Map<string, string>()
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value) },
    removeItem: (key: string) => { store.delete(key) },
  }
  assert.equal(loadSiteAppearance(storage, 'https://example.com/a'), 'auto')
  saveSiteAppearance(storage, 'https://example.com/a', 'dark')
  assert.equal(loadSiteAppearance(storage, 'https://example.com/other'), 'dark')
  assert.equal(loadSiteAppearance(storage, 'https://other.test/'), 'auto')
  saveSiteAppearance(storage, 'https://example.com/a', 'auto')
  assert.equal(loadSiteAppearance(storage, 'https://example.com/a'), 'auto')
  assert.equal(store.size, 0)
  assert.equal(appearanceStorageKey('https://example.com'), 'dsh-browser:appearance:https://example.com')
  store.set(appearanceStorageKey('https://example.com'), 'sepia')
  assert.equal(loadSiteAppearance(storage, 'https://example.com'), 'auto')
  assert.equal(loadSiteAppearance(undefined, 'https://example.com'), 'auto')
  assert.equal(loadSiteAppearance(storage, 'about:blank'), 'auto')
})

test('fitZoomFactor scales current zoom to fit content into the viewport and clamps', () => {
  assert.equal(fitZoomFactor(1, 800, 1600), 0.5)
  assert.equal(fitZoomFactor(1.2, 900, 1080), 1)
  assert.equal(fitZoomFactor(0.5, 100, 500), 0.25)
  assert.equal(fitZoomFactor(1, 800, 100), 5)
  assert.equal(fitZoomFactor(1.5, 0, 1600), 1.5)
  assert.equal(fitZoomFactor(1.5, 800, -1), 1.5)
  assert.equal(fitZoomFactor(Number.NaN, 800, 1600), 1)
})


test('file chooser prompt parses absolute paths, dedupes, enforces single/multiple limits and rejects relative or empty input', () => {
  const fileChooser: BrowserUiPrompt = { requestId: 'f1', kind: 'fileChooser', origin: 'https://example.test', message: 'file', details: { mode: 'selectMultiple' } }
  assert.equal(promptAcceptsText(fileChooser), true)
  assert.deepEqual(promptChoices(fileChooser), ['accept', 'dismiss'])
  assert.deepEqual(promptResponseFor(fileChooser, 'accept', '/tmp/a.txt'), { accept: true, text: '/tmp/a.txt' })
  assert.deepEqual(promptResponseFor(fileChooser, 'dismiss'), { accept: false })
  assert.deepEqual(parseFileChooserPaths('/tmp/a.txt\n/tmp/a.txt\n /tmp/b.txt '), { ok: true, paths: ['/tmp/a.txt', '/tmp/b.txt'] })
  assert.deepEqual(parseFileChooserPaths('C:\\Users\\me\\a.txt'), { ok: true, paths: ['C:\\Users\\me\\a.txt'] })
  assert.deepEqual(parseFileChooserPaths('/tmp/only.txt'), { ok: true, paths: ['/tmp/only.txt'] })
  assert.deepEqual(parseFileChooserPaths(''), { ok: false })
  assert.deepEqual(parseFileChooserPaths('relative/a.txt'), { ok: false })
  assert.deepEqual(parseFileChooserPaths('/tmp/a.txt\nrelative.txt'), { ok: false })
  assert.deepEqual(parseFileChooserPaths(Array.from({ length: 6 }, (_, i) => `/tmp/${String(i)}.txt`).join('\n')), { ok: false })
  assert.deepEqual(parseFileChooserPaths('/tmp/a.txt\0evil'), { ok: false })
})


test('find options start a new session on query changes and step inside it for next/previous', () => {
  assert.deepEqual(findStartOptions(), { forward: true, findNext: true })
  assert.deepEqual(findStepOptions('next'), { forward: true, findNext: false })
  assert.deepEqual(findStepOptions('previous'), { forward: false, findNext: false })
})
