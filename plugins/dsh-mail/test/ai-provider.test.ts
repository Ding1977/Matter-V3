import test from 'node:test'
import assert from 'node:assert/strict'
import { createLlmAiProvider } from '../src/ai/llm-provider.ts'
import { UnavailableAiProvider } from '../src/ai/provider.ts'
import { MailError } from '../src/domain/errors.ts'

type Chunk = Record<string, unknown>

function fakeRuntime(options: {
  providers?: string[]
  models?: Record<string, string[] | Error>
  selection?: { provider: string; model: string; reasoningEffort?: string }
  chunk?: (prepared: Record<string, unknown>, streamOptions: Record<string, unknown>) => AsyncIterable<Chunk>
  prepareError?: unknown
  chunks?: Chunk[]
}) {
  const calls: { prepare?: Record<string, unknown>; stream?: Record<string, unknown>; prepareSignal?: AbortSignal | undefined } = {}
  const llm = {
    listProviders: () => (options.providers ?? ['deepseek']).map(id => ({ id, name: id.toUpperCase() })),
    listModels: async (provider: string) => {
      const entry = options.models?.[provider]
      if (entry instanceof Error) throw entry
      return (entry ?? ['model-a']).map(id => ({ id, name: id }))
    },
    prepareCall: async (config: Record<string, unknown>, signal?: AbortSignal, configure?: (controls: Record<string, unknown>, model: Record<string, unknown>) => Record<string, unknown>) => {
      calls.prepare = config
      calls.prepareSignal = signal
      if (options.prepareError !== undefined) throw options.prepareError
      if (configure) Object.assign(config, configure({ ...config }, { reasoning: { efforts: [{ id: 'high' }, { id: 'off' }] } }))
      return {
        config: { ...config },
        stream: (streamOptions: Record<string, unknown>) => {
          calls.stream = streamOptions
          const custom = options.chunk?.(config, streamOptions)
          if (custom) return custom
          return (async function* () {
            for (const chunk of options.chunks ?? [{ type: 'text-delta', index: 0, text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }]) yield chunk
          })()
        },
      }
    },
  }
  const defaultModel = options.selection ? { currentSelection: () => options.selection } : undefined
  return { calls, access: () => ({ llm, ...(defaultModel ? { defaultModel } : {}) }) }
}

const request = { system: 'system prompt', prompt: 'mail data', maxTokens: 512 }

test('LLM provider uses the DSH default route, streams text once and sends no tools', async () => {
  const fake = fakeRuntime({
    selection: { provider: 'deepseek', model: 'deepseek-v4', reasoningEffort: 'low' },
    chunks: [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'hello ' },
      { type: 'text-delta', index: 0, text: 'world' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'hello world' } },
      { type: 'usage', usage: { inputTokens: 10, outputTokens: 2 } },
      { type: 'finish', reason: { kind: 'stop' } },
    ],
  })
  const provider = createLlmAiProvider(fake.access, { timeoutMs: 5000 })
  const result = await provider.complete(request)
  assert.deepEqual(result, { text: 'hello world', provider: 'deepseek', model: 'deepseek-v4' })
  assert.equal(fake.calls.prepare?.provider, 'deepseek')
  assert.equal(fake.calls.prepare?.model, 'deepseek-v4')
  assert.equal(fake.calls.prepare?.maxTokens, 512)
  assert.equal(fake.calls.prepare?.reasoningEffort, 'off', 'quick tasks choose the least advertised reasoning effort')
  const stream = fake.calls.stream!
  assert.equal(stream.system, 'system prompt')
  assert.equal(stream.purpose, 'mail-ai')
  assert.equal('tools' in stream, false)
  assert.deepEqual(stream.messages, [{ role: 'user', content: [{ type: 'text', text: 'mail data' }] }])
  assert.ok(stream.signal instanceof AbortSignal)
  assert.deepEqual(await provider.status(), { available: true, provider: 'deepseek', model: 'deepseek-v4' })
})

test('LLM provider falls back to the first advertised route when no default is registered', async () => {
  const fake = fakeRuntime({
    providers: ['broken', 'fallback'],
    models: { broken: new Error('catalog down'), fallback: ['model-b'] },
    selection: { provider: 'missing', model: 'model-x' },
  })
  const provider = createLlmAiProvider(fake.access)
  const result = await provider.complete(request)
  assert.deepEqual(result, { text: 'ok', provider: 'fallback', model: 'model-b' })
})

test('LLM provider maps provider failures to safe mail error codes', async () => {
  const cases: Array<{ name: string; fake: ReturnType<typeof fakeRuntime>; code: string }> = [
    {
      name: 'rate limit',
      fake: fakeRuntime({ chunks: [{ type: 'text-delta', index: 0, text: 'x' }, { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT', message: 'raw provider detail' } } }] }),
      code: 'rate_limited',
    },
    {
      name: 'auth',
      fake: fakeRuntime({ prepareError: Object.assign(new Error('secret raw detail'), { code: 'MISSING_CREDENTIAL' }) }),
      code: 'capability_unavailable',
    },
    {
      name: 'no adapter',
      fake: fakeRuntime({ prepareError: Object.assign(new Error('raw detail'), { code: 'NO_ADAPTER' }) }),
      code: 'capability_unavailable',
    },
    {
      name: 'tool call delta',
      fake: fakeRuntime({ chunks: [{ type: 'tool-call-delta', index: 0, id: 'call-1', argumentsDelta: '{}' }, { type: 'finish', reason: { kind: 'stop' } }] }),
      code: 'unavailable',
    },
    {
      name: 'tool call block',
      fake: fakeRuntime({ chunks: [{ type: 'block-end', index: 0, block: { type: 'tool-call' } }, { type: 'finish', reason: { kind: 'stop' } }] }),
      code: 'unavailable',
    },
    {
      name: 'max tokens',
      fake: fakeRuntime({ chunks: [{ type: 'text-delta', index: 0, text: 'partial' }, { type: 'finish', reason: { kind: 'max-tokens' } }] }),
      code: 'unavailable',
    },
    {
      name: 'missing finish',
      fake: fakeRuntime({ chunks: [{ type: 'text-delta', index: 0, text: 'partial' }] }),
      code: 'unavailable',
    },
    {
      name: 'empty response',
      fake: fakeRuntime({ chunks: [{ type: 'block-start', index: 0, blockType: 'text' }, { type: 'finish', reason: { kind: 'stop' } }] }),
      code: 'unavailable',
    },
    {
      name: 'context overflow',
      fake: fakeRuntime({ prepareError: Object.assign(new Error('raw'), { code: 'CONTEXT_WINDOW_EXCEEDED' }) }),
      code: 'invalid_request',
    },
    {
      name: 'no providers',
      fake: fakeRuntime({ providers: [] }),
      code: 'capability_unavailable',
    },
  ]
  for (const item of cases) {
    const provider = createLlmAiProvider(item.fake.access)
    await assert.rejects(provider.complete(request), (error: unknown) => {
      assert.ok(error instanceof MailError, item.name)
      assert.equal(error.code, item.code, item.name)
      assert.equal(error.message.includes('raw'), false, `${item.name}: provider prose must not leak`)
      assert.equal(error.message.includes('secret'), false, `${item.name}: credentials must not leak`)
      return true
    })
  }
})

test('LLM provider enforces response size, timeout and service presence', async () => {
  const huge = createLlmAiProvider(fakeRuntime({
    chunks: [{ type: 'text-delta', index: 0, text: 'x'.repeat(40) }, { type: 'finish', reason: { kind: 'stop' } }],
  }).access, { maxResponseBytes: 16 })
  await assert.rejects(huge.complete(request), (e: unknown) => e instanceof MailError && e.code === 'unavailable')

  const hanging = createLlmAiProvider(fakeRuntime({
    chunk: (_prepared, streamOptions) => (async function* () {
      await new Promise<void>(resolve => {
        const signal = streamOptions.signal instanceof AbortSignal ? streamOptions.signal : undefined
        signal?.addEventListener('abort', () => resolve(), { once: true })
      })
      yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED' } } }
    })(),
  }).access, { timeoutMs: 25 })
  await assert.rejects(hanging.complete(request), (e: unknown) => e instanceof MailError && e.code === 'unavailable' && /timed out/i.test(e.message))

  const missing = createLlmAiProvider(() => ({}))
  await assert.rejects(missing.complete(request), (e: unknown) => e instanceof MailError && e.code === 'capability_unavailable')
  assert.deepEqual(await missing.status(), { available: false })

  const unavailable = new UnavailableAiProvider()
  await assert.rejects(unavailable.complete(), (e: unknown) => e instanceof MailError && e.code === 'capability_unavailable')
  assert.deepEqual(await unavailable.status(), { available: false })
})
