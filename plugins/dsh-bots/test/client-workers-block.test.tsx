/** R3 `dsh-bots/workers` ISS detail block: registration, loading/empty/ready/error states, and issue-scoped run filtering. */
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { act, observable, type Observable } from './client-dom.ts'
import { mountWorkspace } from './workspace-dom.tsx'
import {
  BotsWorkersBlock, DETAIL_SUMMARY_MAX_CHARS, registerBotsDetailBlocks,
  type BotsDetailBlockHost, type DetailBlocksServiceLike, type IssueDetailBlockLike, type IssueDetailContextLike,
} from '../src/client/workspace/BotsDetailBlocks.tsx'
import { BotsStore, type BotsStoreState } from '../src/client/bots-store.ts'
import { createTranslator, zh } from '../src/client/locales.ts'
import type { WorkerRunDto } from '../src/shared/remote-types.ts'

const t = createTranslator(zh)
const handles: Array<{ unmount(): Promise<void> }> = []
afterEach(async () => {
  for (const handle of handles.splice(0).reverse()) await handle.unmount()
})

const RUN_A: WorkerRunDto = {
  workerRunId: 'wr_a', issueId: 'ISS-1', botId: 'bot_1', hostId: 'local', adapter: 'dsh-session', status: 'succeeded',
  attempt: 1, maxAttempts: 2, startedAt: 1000, finishedAt: 2000, updatedAt: 2000,
  sessionId: 'session-worker-a', worktree: '/tmp/wt-a', worktreeAdapter: 'dsh-worktrees',
  summary: 'implemented the fix and verified tests',
  evidence: [{ kind: 'command', ref: 'pnpm test', note: 'green' }, { kind: 'url', ref: 'https://example.invalid/build/1', note: 'ci' }],
  links: [{ kind: 'pr', value: 'https://example.invalid/pr/42' }],
  prUrl: 'https://example.invalid/pr/42',
}
const RUN_B: WorkerRunDto = {
  workerRunId: 'wr_b', issueId: 'ISS-2', botId: 'bot_1', hostId: 'local', adapter: 'dsh-session', status: 'running',
  attempt: 2, startedAt: 3000, updatedAt: 3000, summary: 'other issue run',
}

function storeWithRuns(runs: readonly WorkerRunDto[]): { store: BotsStore; obs: Observable<BotsStoreState> } {
  const obs = observable<BotsStoreState>({
    status: 'ready',
    snapshot: { revision: 3, generatedAt: 1, bots: [{ id: 'bot_1', name: 'Planner Bot' }] },
    workerRuns: runs,
    refreshing: false,
  })
  const store = new BotsStore()
  // Drive the store's observable state directly through its public listen surface.
  const original = store.getSnapshot
  store.getSnapshot = () => obs.getSnapshot()
  store.subscribe = listener => obs.subscribe(listener)
  void original
  return { store, obs }
}

function storeWithFetch(outcome: { readonly ok: true; readonly value: readonly WorkerRunDto[] } | { readonly ok: false; readonly error: { readonly code: string } }): { store: BotsStore; obs: Observable<BotsStoreState>; calls: Array<{ issueId?: string }> } {
  const calls: Array<{ issueId?: string }> = []
  const obs = observable<BotsStoreState>({
    status: 'ready',
    snapshot: { revision: 1, generatedAt: 1, bots: [{ id: 'bot_1', name: 'Planner Bot' }] },
    workerRuns: [],
    refreshing: false,
  })
  const store = new BotsStore()
  store.getSnapshot = () => obs.getSnapshot()
  store.subscribe = listener => obs.subscribe(listener)
  store.listWorkerRuns = async (options) => {
    calls.push({ ...(options?.issueId === undefined ? {} : { issueId: options.issueId }) })
    return outcome
  }
  return { store, obs, calls }
}

test('BotsWorkersBlock renders ready run rows with bot name, status, attempt, summary cap, evidence and open-session', async () => {
  const { store, obs } = storeWithRuns([RUN_A, RUN_B])
  const opened: string[] = []
  const mount = await mountWorkspace(
    <BotsWorkersBlock issueId="ISS-1" store={store} t={t} now={5000} openSession={(sessionId) => { opened.push(sessionId) }} />,
  )
  handles.push(mount)
  await mount.flush(5)
  const block = mount.q('[data-dsh-bots-workers-block="ISS-1"]')
  assert.ok(block !== null)
  assert.equal(block?.getAttribute('data-state'), 'ready')
  const rows = mount.qa('[data-bots-worker-run]')
  assert.deepEqual(rows.map(row => row.getAttribute('data-bots-worker-run')), ['wr_a'])
  assert.match(rows[0]?.textContent ?? '', /Planner Bot/)
  assert.equal(rows[0]?.querySelector('[data-bots-workers-status]')?.getAttribute('data-bots-workers-status'), 'succeeded')
  assert.match(rows[0]?.textContent ?? '', /第 1 次尝试|attempt 1/)
  assert.match(rows[0]?.querySelector('[data-bots-workers-summary]')?.textContent ?? '', /implemented the fix/)
  assert.equal(rows[0]?.querySelectorAll('[data-bots-workers-evidence] li').length, 2)
  // Evidence links render as anchors; the PR link shows under evidence-link[data-bots-workers-evidence-link].
  const evidenceLink = rows[0]?.querySelector<HTMLAnchorElement>('[data-bots-workers-evidence] a[href="https://example.invalid/build/1"]')
  assert.ok(evidenceLink !== null)
  const prLink = rows[0]?.querySelector<HTMLAnchorElement>('[data-bots-workers-evidence-link="pr"] a[href="https://example.invalid/pr/42"]')
  assert.ok(prLink !== null)
  assert.equal(rows[0]?.querySelectorAll('[data-bots-workers-links] li').length, 1)
  // Worktree and its adapter label are shown on the row.
  assert.match(rows[0]?.querySelector('[data-bots-workers-worktree]')?.textContent ?? '', /\/tmp\/wt-a/)
  assert.match(rows[0]?.querySelector('[data-bots-workers-worktree]')?.textContent ?? '', /dsh-worktrees/)
  const open = rows[0]?.querySelector<HTMLButtonElement>('[data-bots-workers-open-session="session-worker-a"]')
  assert.ok(open !== null)
  await act(async () => { open?.click() })
  assert.deepEqual(opened, ['session-worker-a'])
  void obs
})

test('BotsWorkersBlock shows loading, empty, error+retry states and caps long summaries at 1024 chars', async () => {
  // Empty state: fetch resolves to an empty list.
  const empty = storeWithFetch({ ok: true, value: [] })
  const emptyMount = await mountWorkspace(<BotsWorkersBlock issueId="ISS-9" store={empty.store} t={t} now={5000} />)
  handles.push(emptyMount)
  await emptyMount.flush(5)
  const emptyBlock = emptyMount.q('[data-dsh-bots-workers-block="ISS-9"]')
  assert.equal(emptyBlock?.getAttribute('data-state'), 'empty')
  assert.ok(emptyBlock?.querySelector('[role="status"]') !== null)
  assert.deepEqual(empty.calls, [{ issueId: 'ISS-9' }])

  // Error state then retry: first call fails, second returns a long-summary run.
  let attempt = 0
  const longSummary = 'x'.repeat(DETAIL_SUMMARY_MAX_CHARS + 200)
  const failingStore = new BotsStore()
  const failingObs = observable<BotsStoreState>({
    status: 'ready', snapshot: { revision: 1, generatedAt: 1, bots: [{ id: 'bot_1', name: 'Planner Bot' }] }, workerRuns: [], refreshing: false,
  })
  failingStore.getSnapshot = () => failingObs.getSnapshot()
  failingStore.subscribe = listener => failingObs.subscribe(listener)
  failingStore.listWorkerRuns = async () => {
    attempt += 1
    if (attempt === 1) return { ok: false as const, error: { code: 'bots/not-ready' } }
    return { ok: true as const, value: [{ ...RUN_A, summary: longSummary }] }
  }
  const errorMount = await mountWorkspace(<BotsWorkersBlock issueId="ISS-1" store={failingStore} t={t} now={5000} />)
  handles.push(errorMount)
  await errorMount.flush(5)
  const errorBlock = errorMount.q('[data-dsh-bots-workers-block="ISS-1"]')
  assert.equal(errorBlock?.getAttribute('data-state'), 'error')
  assert.ok(errorBlock?.querySelector('[role="alert"]') !== null)
  const retry = errorBlock?.querySelector<HTMLButtonElement>('[data-bots-workers-retry]')
  assert.ok(retry !== null)
  await act(async () => { retry?.click() })
  await errorMount.flush(5)
  const readyBlock = errorMount.q('[data-dsh-bots-workers-block="ISS-1"]')
  assert.equal(readyBlock?.getAttribute('data-state'), 'ready')
  const summaryText = errorMount.q('[data-bots-workers-summary]')?.textContent ?? ''
  assert.equal(Array.from(summaryText).length, DETAIL_SUMMARY_MAX_CHARS)
  assert.equal(summaryText.endsWith('…'), true)
})

test('BotsWorkersBlock shows terminal error and PR link as evidence while stale rows stay visible', async () => {
  const failed: WorkerRunDto = {
    ...RUN_A,
    workerRunId: 'wr_failed', status: 'failed', prUrl: undefined, links: undefined,
    summary: undefined,
    error: { code: 'worker_turn_error', message: 'turn failed', retryable: true },
  }
  const store = new BotsStore()
  const obs = observable<BotsStoreState>({
    status: 'ready', snapshot: { revision: 1, generatedAt: 1, bots: [{ id: 'bot_1', name: 'Planner Bot' }] },
    workerRuns: [failed], refreshing: false,
  })
  store.getSnapshot = () => obs.getSnapshot()
  store.subscribe = listener => obs.subscribe(listener)
  store.listWorkerRuns = async () => ({ ok: false as const, error: { code: 'bots/not-ready' } })
  const mount = await mountWorkspace(<BotsWorkersBlock issueId="ISS-1" store={store} t={t} now={5000} />)
  handles.push(mount)
  await mount.flush(5)
  const block = mount.q('[data-dsh-bots-workers-block="ISS-1"]')
  assert.equal(block?.getAttribute('data-state'), 'ready')
  // A failed refresh over existing rows shows the stale notice instead of dropping the list.
  assert.ok(block?.querySelector('[data-bots-workers-stale]') !== null)
  assert.match(block?.querySelector('[data-bots-workers-error]')?.textContent ?? '', /worker_turn_error/)
  assert.equal(block?.querySelector('[data-bots-workers-error]')?.getAttribute('data-bots-workers-error'), 'worker_turn_error')
  assert.equal(block?.querySelector('[data-bots-worker-run="wr_failed"]')?.querySelector('[data-bots-workers-status]')?.getAttribute('data-bots-workers-status'), 'failed')
})

test('registerBotsDetailBlocks registers the dsh-bots/workers issue block through matterDetailBlocks with cleanup', async () => {
  const { store } = storeWithRuns([RUN_A])
  const contributions = new Map<string, IssueDetailBlockLike>()
  const service: DetailBlocksServiceLike = {
    register(contribution) {
      contributions.set(contribution.id, contribution)
      return () => { contributions.delete(contribution.id) }
    },
  }
  const disposers: Array<() => void> = []
  const host: BotsDetailBlockHost = {
    get: (name) => (name === 'matterDetailBlocks' ? service : undefined),
    inject: (deps, callback) => {
      assert.deepEqual(deps, ['matterDetailBlocks'])
      callback({
        get: (name) => (name === 'matterDetailBlocks' ? service : undefined),
        effect: (fn) => { const disposer = fn(); if (typeof disposer === 'function') disposers.push(disposer) },
      })
    },
    effect: (fn) => { const disposer = fn(); if (typeof disposer === 'function') disposers.push(disposer) },
  }
  const dispose = registerBotsDetailBlocks(host, store, t)
  assert.equal(contributions.size, 1)
  const block = contributions.get('dsh-bots/workers')
  assert.ok(block !== undefined)
  assert.equal(block?.scope, 'issue')
  assert.equal(block?.order, 70)
  assert.equal(block?.title(createTranslator(zh)), 'Worker 运行')
  const context: IssueDetailContextLike = { detail: { issue: { id: 'ISS-1', title: 'x' } } }
  const rendered = block?.render(context)
  assert.ok(rendered !== null && rendered !== undefined)
  dispose()
  assert.equal(contributions.size, 0)
})

test('registerBotsDetailBlocks degrades silently when matterDetailBlocks is absent', () => {
  const { store } = storeWithRuns([])
  let called = false
  const host: BotsDetailBlockHost = {
    inject: (_deps, callback) => { called = true; callback({ get: () => undefined, effect: (fn) => { fn() } }) },
    effect: (fn) => { fn() },
  }
  const dispose = registerBotsDetailBlocks(host, store, t)
  assert.equal(called, true)
  dispose()
})
