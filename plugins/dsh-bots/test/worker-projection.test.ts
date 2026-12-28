/** Host-only `dsh-bots-worker` session projection unit: fold semantics, registration, and degraded fallback. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as BotsPlugin from '../src/host/index.ts'
import {
  BOTS_WORKER_PROJECTION_KEY,
  BOTS_WORKER_STATE_VERSION,
  applyDshBotsWorker,
  createDshBotsWorkerProjection,
  dshBotsWorkerStateSchema,
  emptyDshBotsWorkerState,
  registerDshBotsWorkerProjection,
  type DshBotsWorkerState,
} from '../src/host/worker-projection.ts'
import { Context } from '@deepseek-ai/cordis'
import { REQUIRED_STUB_SERVICES, createStorageHarness, provide, settle } from './support.ts'

test('dsh-bots-worker folds turn/start, step, turn/end reasons, and todo/write into a pure host-only state', () => {
  const initial = emptyDshBotsWorkerState()
  assert.deepEqual(initial, { phase: 'idle', turns: 0 })
  // Unrelated events keep the same reference (zero downstream work).
  assert.equal(applyDshBotsWorker(initial, { type: 'user/message', data: {}, seq: 1, time: 1 }), initial)
  assert.equal(applyDshBotsWorker(initial, null), initial)
  assert.equal(applyDshBotsWorker(initial, { type: 'assistant/message' }), initial)

  let state: DshBotsWorkerState = initial
  state = applyDshBotsWorker(state, { type: 'turn/start', data: { turn: 1 }, seq: 1, time: 1000 })
  assert.equal(state.phase, 'running')
  assert.equal(state.turns, 1)
  // Repeated step events within the same timestamp keep the state reference.
  state = applyDshBotsWorker(state, { type: 'step/start', data: { turn: 1, step: 1 }, seq: 2, time: 1001 })
  assert.equal(state.lastStepAt, 1001)
  assert.equal(applyDshBotsWorker(state, { type: 'step/end', data: { turn: 1, step: 1 }, seq: 3, time: 1001 }), state)
  state = applyDshBotsWorker(state, { type: 'step/end', data: { turn: 1, step: 1 }, seq: 4, time: 1005 })
  assert.equal(state.lastStepAt, 1005)
  // todo/write records the session-log seq of the latest batch; duplicates keep the reference.
  state = applyDshBotsWorker(state, { type: 'todo/write', data: { todos: [] }, seq: 17, time: 1006 })
  assert.equal(state.lastTodoSeq, 17)
  assert.equal(applyDshBotsWorker(state, { type: 'todo/write', data: { todos: [] }, seq: 17, time: 1006 }), state)

  // Completed turn: terminal phase with the last turn kind; schema round-trips.
  const completed = applyDshBotsWorker(state, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } }, seq: 5, time: 1100 })
  assert.equal(completed.phase, 'terminal')
  assert.equal(completed.lastTurnKind, 'completed')
  assert.equal(completed.lastTurnAt, 1100)
  assert.equal(completed.lastStepAt, 1005)
  assert.equal(completed.lastTodoSeq, 17)
  assert.deepEqual(dshBotsWorkerStateSchema.parse(completed), completed)
  // A new turn re-opens running; the last turn kind remains as history until the next end.
  const reopened = applyDshBotsWorker(completed, { type: 'turn/start', data: { turn: 2 }, seq: 6, time: 1200 })
  assert.equal(reopened.phase, 'running')
  assert.equal(reopened.turns, 2)

  // Error turn: raw code/message preserved for adapter classification.
  const errored = applyDshBotsWorker(reopened, {
    type: 'turn/end',
    data: { turn: 2, reason: { kind: 'error', error: { code: 'RATE_LIMITED', message: 'slow down' } } },
    seq: 7,
    time: 1300,
  })
  assert.equal(errored.phase, 'terminal')
  assert.equal(errored.lastTurnKind, 'error')
  assert.equal(errored.lastTurnErrorCode, 'RATE_LIMITED')
  assert.equal(errored.lastTurnErrorMessage, 'slow down')

  // Aborted turn: cause kind + hook reason preserved.
  const aborted = applyDshBotsWorker(errored, {
    type: 'turn/end',
    data: { turn: 2, reason: { kind: 'aborted', reason: { kind: 'hook', reason: 'user requested' } } },
    seq: 8,
    time: 1400,
  })
  assert.equal(aborted.lastTurnKind, 'aborted')
  assert.equal(aborted.abortedCause, 'hook')
  assert.equal(aborted.abortedReason, 'user requested')

  // max-tokens, interrupted, forked, blocked are terminal kinds too.
  for (const kind of ['max-tokens', 'interrupted', 'forked', 'blocked'] as const) {
    const next = applyDshBotsWorker(reopened, { type: 'turn/end', data: { turn: 2, reason: { kind } }, seq: 9, time: 1500 })
    assert.equal(next.phase, 'terminal')
    assert.equal(next.lastTurnKind, kind)
  }

  // Definition metadata: host-only (no wire), stable key/version, init/schema from helpers.
  const definition = createDshBotsWorkerProjection()
  assert.equal(definition.key, BOTS_WORKER_PROJECTION_KEY)
  assert.equal(definition.stateVersion, BOTS_WORKER_STATE_VERSION)
  assert.equal(Object.hasOwn(definition, 'wire'), false)
  assert.deepEqual(definition.init(), emptyDshBotsWorkerState())
  assert.equal(definition.stateSchema, dshBotsWorkerStateSchema)
})

test('registerDshBotsWorkerProjection degrades to undefined without sessionProjections and registers when available', async () => {
  const bareCtx = new Context()
  assert.equal(await registerDshBotsWorkerProjection(bareCtx), undefined)

  const captured: Array<Record<string, unknown>> = []
  const ctx = new Context()
  provide(ctx, 'sessionProjections', {
    register(definition: unknown) {
      captured.push(definition as Record<string, unknown>)
      return Promise.resolve({ stateOf: () => emptyDshBotsWorkerState(), dispose() {} })
    },
  })
  const handle = await registerDshBotsWorkerProjection(ctx)
  assert.ok(handle !== undefined)
  assert.equal(captured.length, 1)
  assert.equal(captured[0]?.key, 'dsh-bots-worker')
  // Registration failure degrades instead of throwing.
  const failing = new Context()
  provide(failing, 'sessionProjections', { register: () => Promise.reject(new Error('boom')) })
  assert.equal(await registerDshBotsWorkerProjection(failing), undefined)
})

test('plugin apply registers the host-only dsh-bots-worker unit alongside dsh-bots-usage', async () => {
  const harness = await createStorageHarness()
  const botsRoot = mkdtempSync(join(tmpdir(), 'dsh-bots-worker-projection-'))
  const captured: Array<Record<string, unknown>> = []
  try {
    provide(harness.ctx, 'storageDomain', harness.facility)
    for (const service of REQUIRED_STUB_SERVICES) {
      if (service === 'sessionProjections') continue
      provide(harness.ctx, service, {})
    }
    provide(harness.ctx, 'sessionProjections', {
      register(definition: unknown) {
        captured.push(definition as Record<string, unknown>)
        return Promise.resolve({
          stateOf: () => applyDshBotsWorker(createDshBotsWorkerProjection().init(), null),
          dispose() {},
        })
      },
      onEventChanged: () => () => undefined,
      onChanged: () => () => undefined,
    })
    const fork = await harness.ctx.plugin(BotsPlugin as never, { botsRoot } as never)
    await settle()
    const workerDef = captured.find(definition => definition.key === 'dsh-bots-worker')
    assert.ok(workerDef, 'dsh-bots-worker projection unit registered')
    assert.equal(workerDef.stateVersion, 1)
    assert.equal(Object.hasOwn(workerDef, 'wire'), false, 'host-only: no client wire view')
    assert.equal(typeof workerDef.apply, 'function')
    assert.equal(typeof workerDef.stateSchema, 'object')
    // The R3 usage unit stays registered independently (single source of usage truth).
    assert.ok(captured.some(definition => definition.key === 'dsh-bots-usage'))
    await (fork as unknown as { dispose(): Promise<void> | void }).dispose()
    await settle()
  } finally {
    await harness.dispose()
    rmSync(botsRoot, { recursive: true, force: true })
  }
})
