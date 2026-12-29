import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dshBotsDomain } from '../src/host/domain.ts'
import * as BotsPlugin from '../src/host/index.ts'
import type { Config } from '../src/host/config.ts'
import { REQUIRED_STUB_SERVICES, createStorageHarness, provide, settle, type StorageHarness } from './support.ts'

interface MountedFork {
  dispose(): Promise<void> | void
}

async function mountPlugin(harness: StorageHarness, config: Partial<Config> = {}): Promise<MountedFork> {
  provide(harness.ctx, 'storageDomain', harness.facility)
  for (const service of REQUIRED_STUB_SERVICES) provide(harness.ctx, service, {})
  const fork = await harness.ctx.plugin(BotsPlugin as never, config as never)
  return fork as unknown as MountedFork
}

test('apply opens dsh_bots, exposes dshBots, and closes the domain on unload', async () => {
  const harness = await createStorageHarness()
  try {
    const fork = await mountPlugin(harness)
    const service = harness.ctx.get('dshBots')
    assert.ok(service)
    await expectOpenAlready(harness)
    const snapshot = await service.getBotsSnapshot()
    assert.equal(snapshot.revision, 0)
    assert.equal(snapshot.bots.length, 0)
    assert.equal(typeof snapshot.generatedAt, 'number')

    await fork.dispose()
    await settle()
    assert.equal(harness.ctx.get('dshBots'), undefined)
    const reopened = await harness.facility.open(dshBotsDomain)
    await reopened.close()
  } finally {
    await harness.dispose()
  }
})

async function expectOpenAlready(harness: StorageHarness): Promise<void> {
  await assert.rejects(harness.facility.open(dshBotsDomain), (error: unknown) => {
    assert.equal((error as { code?: unknown }).code, 'already-open')
    return true
  })
}

test('disabled config skips domain open and service registration', async () => {
  const harness = await createStorageHarness()
  try {
    const fork = await mountPlugin(harness, { enabled: false })
    assert.equal(harness.ctx.get('dshBots'), undefined)
    const opened = await harness.facility.open(dshBotsDomain)
    await opened.close()
    await fork.dispose()
  } finally {
    await harness.dispose()
  }
})

test('optional services degrade without blocking activation and bind when mounted', async () => {
  const harness = await createStorageHarness()
  try {
    provide(harness.ctx, 'schedule', {})
    const fork = await mountPlugin(harness)
    await settle()
    const service = harness.ctx.get('dshBots')
    assert.ok(service)
    assert.equal(service.hasOptionalService('schedule'), true)
    assert.equal(service.hasOptionalService('tokenMeter'), false)
    assert.equal(service.hasOptionalService('sessionController'), false)
    await fork.dispose()
  } finally {
    await harness.dispose()
  }
})

test('apply wires worker tools and real scheduler handlers into the Matter tool surface', async () => {
  const harness = await createStorageHarness()
  try {
    provide(harness.ctx, 'storageDomain', harness.facility)
    const registered: string[] = []
    const guarded: string[] = []
    for (const service of REQUIRED_STUB_SERVICES) {
      if (service === 'tools') {
        provide(harness.ctx, service, {
          register(definition: { readonly name: string }) {
            registered.push(definition.name)
            return () => undefined
          },
          guard(callback: (exec: { readonly name?: string }) => unknown) {
            guarded.push(typeof callback === 'function' ? 'callback' : 'invalid')
            return () => undefined
          },
        })
      } else if (service === 'agents') {
        provide(harness.ctx, service, { list: () => [], get: () => undefined })
      } else {
        provide(harness.ctx, service, {})
      }
    }
    const fork = await harness.ctx.plugin(BotsPlugin as never, {} as never) as unknown as MountedFork
    await settle()
    // R1: no plugin-root tool registration. The R1–R4 Bot tools live on the
    // scoped toolkit and are installed per Bot Home agent by the preset row.
    assert.deepEqual(registered, [])
    assert.deepEqual(guarded, ['callback'])
    const toolkit = harness.ctx.get('matterBotsToolkit') as unknown as {
      readonly homeTools: readonly { readonly name: string }[]
      readonly presetTools: readonly { readonly name: string }[]
    }
    assert.ok(toolkit)
    assert.deepEqual(toolkit.presetTools, [])
    // Bot Home tool surface: dispatch_worker plus the secondary-state/owner-ask
    // tools. The self-built worker_* and bot_group_* tools stay deleted.
    assert.equal(toolkit.homeTools.length, 4)
    assert.deepEqual(toolkit.homeTools.map(tool => tool.name), ['dispatch_worker', 'ask_owner', 'set_state', 'read_answer'])
    assert.equal(toolkit.homeTools.some(tool => tool.name.startsWith('worker_')), false)
    assert.deepEqual(toolkit.homeTools.filter(tool => tool.name.startsWith('bot_group_')), [])
    const workers = harness.ctx.get('matterBotsWorkers')
    assert.ok(workers)
    const scheduler = harness.ctx.get('matterBotsScheduler') as unknown as {
      submitJob(input: Record<string, unknown>): Promise<{ readonly job: { readonly jobId: string } }>
      tick(): Promise<void>
      whenIdle(): Promise<void>
      getJob(id: string): Promise<{ readonly state?: string } | undefined>
    }
    assert.ok(scheduler)
    const submitted = await scheduler.submitJob({
      kind: 'worker_start',
      botId: 'bot_missing',
      idempotencyKey: 'apply-worker-handler-check',
      payload: { workerRunId: 'wr_missing' },
    })
    await scheduler.tick()
    await scheduler.whenIdle()
    // The real worker_start handler is registered (not dead(no-handler)).
    assert.equal((await scheduler.getJob(submitted.job.jobId))?.state, 'done')
    await fork.dispose()
  } finally {
    await harness.dispose()
  }
})
