/** Sample layer (`ui-fixture.ts`) activation and content rules (contract §4). */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  FIXTURE_STORAGE_KEY, FIXTURE_ANSWERED_KEY, FIXTURE_AGED_KEY, createFixtureLayer, fixtureActive, fixtureAged,
  fixtureListIssueStates, fixtureSwitchOn,
} from '../src/client/ui-fixture.ts'

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
  }
}

test('fixture activation requires BOTH the localStorage switch and an unwired Remote', () => {
  const on = memoryStorage({ [FIXTURE_STORAGE_KEY]: '1' })
  const off = memoryStorage({})
  const other = memoryStorage({ [FIXTURE_STORAGE_KEY]: 'true' })
  const remoteWithout = {}
  const remoteWithStates = { listIssueStates: async () => ({ ok: true, value: [] }) }
  const remoteWithAnswer = { answerAsk: async () => ({ ok: true, value: { ok: true } }) }
  const remoteWithBoth = { ...remoteWithStates, ...remoteWithAnswer }
  assert.equal(fixtureSwitchOn(on), true)
  assert.equal(fixtureSwitchOn(off), false)
  assert.equal(fixtureSwitchOn(other), false)
  assert.equal(fixtureActive(remoteWithout, on), true)
  assert.equal(fixtureActive(remoteWithout, off), false)
  assert.equal(fixtureActive(remoteWithout, undefined), false)
  assert.equal(fixtureActive(remoteWithStates, on), false)
  assert.equal(fixtureActive(remoteWithAnswer, on), false)
  assert.equal(fixtureActive(remoteWithBoth, on), false)
})

test('sample layer returns the four contract rows with 3 bots and the ISS-201 ask', () => {
  const now = 1_700_000_000_000
  const layer = createFixtureLayer({ session: memoryStorage() })
  const snapshot = layer.snapshot(now)
  assert.deepEqual(snapshot.bots.map(bot => bot.name), ['vela', 'linmo', '验收 Bot'])
  assert.equal(snapshot.bots[2]?.paused, true)
  // Real Host Bots (when any) are kept first so their live Home chat still works in review.
  const merged = layer.snapshot(now, [{ id: 'real-1', name: 'R6 Probe Bot', homeSessionId: 'home-real' }])
  assert.deepEqual(merged.bots.map(bot => bot.id), ['real-1', 'vela', 'linmo', 'qa-bot'])
  assert.equal(merged.bots[1]?.homeSessionId, undefined)
  const rows = layer.listIssueStates(now)
  assert.deepEqual(rows.map(row => [row.issueId, row.state]), [
    ['ISS-201', 'needs_you'], ['ISS-202', 'working'], ['ISS-203', 'waiting'], ['ISS-204', 'reviewing'],
  ])
  const ask = rows[0]!.ask!
  assert.equal(ask.askId, 'a-1')
  assert.equal(ask.question, '发版日期定在周四还是周五？')
  assert.deepEqual(ask.options.map(option => [option.key, option.label]), [['thu', '周四'], ['fri', '周五']])
  assert.equal(ask.recommendedKey, 'thu')
  assert.equal(ask.multi, false)
  assert.equal(ask.askFreeText, true)
  assert.equal(now - ask.askedAt, 2 * 3_600_000)
  assert.equal(rows[1]!.worker?.status, 'running')
  assert.equal(rows[1]!.worker?.prUrl, 'https://github.com/Ding1977/Matter-V3/pull/999')
  assert.equal(rows[2]!.worker?.status, 'waiting')
  assert.equal(rows[3]!.ask, undefined)
  assert.equal(rows[3]!.worker, undefined)
})

test('sample answerAsk marks a-1 answered in memory and sessionStorage and rejects repeats', () => {
  const session = memoryStorage()
  const now = 1_700_000_000_000
  const layer = createFixtureLayer({ session })
  const first = layer.answerAsk({ requestId: 'r1', issueId: 'ISS-201', askId: 'a-1', choices: ['thu'] }, now)
  assert.deepEqual(first, { ok: true, answeredAt: now })
  // Row becomes working without ask; persisted so a fresh layer remembers.
  const after = layer.listIssueStates(now)
  assert.equal(after[0]?.state, 'working')
  assert.equal(after[0]?.ask, undefined)
  assert.deepEqual(JSON.parse(session.getItem(FIXTURE_ANSWERED_KEY) ?? '[]'), ['a-1'])
  // Repeat (same layer or a reloaded layer) returns ask-already-answered.
  assert.deepEqual(layer.answerAsk({ requestId: 'r2', issueId: 'ISS-201', askId: 'a-1' }, now), { ok: false, code: 'ask-already-answered' })
  const reloaded = createFixtureLayer({ session })
  assert.equal(reloaded.listIssueStates(now)[0]?.ask, undefined)
  assert.deepEqual(reloaded.answerAsk({ requestId: 'r3', issueId: 'ISS-201', askId: 'a-1' }, now), { ok: false, code: 'ask-already-answered' })
  // Unknown ask.
  assert.deepEqual(layer.answerAsk({ requestId: 'r4', issueId: 'ISS-999', askId: 'nope' }, now), { ok: false, code: 'ask-not-found' })
})

test('fixtureAged ages the first ask to three days; fixtureListIssueStates stays sample-only', () => {
  const now = 1_700_000_000_000
  const aged = createFixtureLayer({ session: memoryStorage(), aged: true }).listIssueStates(now)
  assert.equal(now - aged[0]!.ask!.askedAt, 3 * 86_400_000)
  const rows = fixtureListIssueStates(now)
  assert.equal(rows.length, 4)
  assert.equal(rows[0]!.ask?.askId, 'a-1')
})

test('only ui-fixture.ts reads the sample switch; components never import fixture values', () => {
  const clientRoot = join(import.meta.dirname, '..', 'src', 'client')
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : /\.(ts|tsx)$/.test(entry.name) ? [join(dir, entry.name)] : [])
  const files = walk(clientRoot)
  const switchReaders = files.filter(file => readFileSync(file, 'utf8').includes('matter.bots.uiFixture'))
  assert.deepEqual(switchReaders.map(file => file.slice(clientRoot.length + 1)), ['ui-fixture.ts'])
  const importers = files.filter(file => {
    if (file.endsWith('ui-fixture.ts')) return false
    return /from ['"][^'"]*ui-fixture\.ts['"]/.test(readFileSync(file, 'utf8'))
  })
  const allowed = new Set(['bots-store.ts'])
  for (const file of importers) {
    assert.ok(allowed.has(file.slice(clientRoot.length + 1)), `unexpected ui-fixture import in ${file}`)
  }
  // No component hardcodes sample values.
  for (const file of files) {
    if (file.endsWith('ui-fixture.ts')) continue
    const source = readFileSync(file, 'utf8')
    assert.equal(source.includes('ISS-201'), false, `sample issue constant leaked into ${file}`)
    assert.equal(source.includes('发版日期定在周四还是周五'), false, `sample question leaked into ${file}`)
  }
})

test('fixtureAged reads query, hash, the original navigation entry, and the sessionStorage fallback', () => {
  assert.equal(fixtureAged(undefined, { search: '', hash: '' }), false)
  assert.equal(fixtureAged(undefined, { search: '?fixtureAged=1', hash: '' }), true)
  assert.equal(fixtureAged(undefined, { search: '?token=x&fixtureAged=1', hash: '' }), true)
  assert.equal(fixtureAged(undefined, { search: '?fixtureAged=0', hash: '' }), false)
  assert.equal(fixtureAged(undefined, { search: '', hash: '#fixtureAged=1' }), true)
  // sessionStorage fallback (after the app stripped the query on token login).
  const session = memoryStorage({ [FIXTURE_AGED_KEY]: '1' })
  assert.equal(fixtureAged(session, { search: '', hash: '' }), true)
  assert.equal(fixtureAged(memoryStorage({}), { search: '', hash: '' }), false)
})
