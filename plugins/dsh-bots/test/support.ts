import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { JsonStorageBackend } from '@deepseek-ai/dsh-storage-json'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'

/** Stub host services required by the S0 plugin inject list. */
export const REQUIRED_STUB_SERVICES = [
  'tools',
  'systemPrompt',
  'agents',
  'sessions',
  'sessionProjections',
  'agentPresets',
] as const

export interface StorageHarness {
  readonly ctx: Context
  readonly dir: string
  readonly facility: DomainFacility
  readonly backend: JsonStorageBackend
  dispose(): Promise<void>
}

export function provide(ctx: Context, key: string, value: unknown): void {
  ;(ctx as unknown as { provide(name: string, value: unknown): void }).provide(key, value)
}

export async function createStorageHarness(): Promise<StorageHarness> {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bots-test-'))
  const ctx = new Context()
  await ctx.plugin(Storage)
  const backend = new JsonStorageBackend(dir)
  ctx.storage.backend.register('json', backend)
  const facility = new DomainFacility(ctx, { backend: 'json', routes: {} })
  ctx.storage.mount('domain', facility)
  return {
    ctx,
    dir,
    facility,
    backend,
    async dispose() {
      await backend.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

/** Wait for Cordis child fibers started by optional-service injection. */
export async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}
