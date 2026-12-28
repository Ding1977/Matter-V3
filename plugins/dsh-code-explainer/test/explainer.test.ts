import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { analyzeSource } from '../src/host/analyzer.ts'
import { Config, type Config as ExplainerConfig } from '../src/host/config.ts'
import { ExplainerEngine } from '../src/host/explainer.ts'
import { buildModelPrompt, parseModelExplanation, redactSensitive } from '../src/host/model.ts'

function makeConfig(overrides: Partial<ExplainerConfig>, cacheDir: string): ExplainerConfig {
  return Config({
    modelMode: 'off',
    cacheDir,
    maxFileBytes: 262_144,
    dshModelTimeoutMs: 5_000,
    gatewayTimeoutMs: 5_000,
    ...overrides,
  } as never) as ExplainerConfig
}

const SECRET_SAMPLE = `/**
 * 示例模块：演示解析。
 */
import { helper } from './helper'
import path from 'node:path'

export interface Options {
  name: string
}

export const LIMIT = 10
const apiKey = 'sk-REAL_SECRET_1234567890'

export function greet(name: string): string {
  return helper(name)
}

export class Counter {
  value = 0
  increment(step: number): void {
    this.value += step
  }
}
`

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

interface FakeDshOptions {
  readonly reply: string
  readonly providerId?: string
  readonly modelId?: string
}

function fakeDsh(options: FakeDshOptions): {
  access: { llm: unknown; defaultModel: unknown }
  captures: Array<{ streamOptions: Record<string, unknown> }>
} {
  const providerId = options.providerId ?? 'fake'
  const modelId = options.modelId ?? 'fake-model'
  const captures: Array<{ streamOptions: Record<string, unknown> }> = []
  const access = {
    llm: {
      listProviders: () => [{ id: providerId, name: 'Fake' }],
      listModels: async () => [{ id: modelId }],
      prepareCall: async (config: Record<string, unknown>, _signal?: AbortSignal, configure?: unknown) => {
        const metadata = { reasoning: { efforts: [{ id: 'off' }] } }
        const finalConfig = typeof configure === 'function'
          ? (configure as (controls: Record<string, unknown>, model: unknown) => Record<string, unknown>)(config, metadata)
          : config
        return {
          config: finalConfig,
          stream: (streamOptions: Record<string, unknown>) => {
            captures.push({ streamOptions })
            return (async function* generate() {
              yield { type: 'block-start', blockType: 'text' }
              yield { type: 'text-delta', text: options.reply }
              yield { type: 'finish', reason: { kind: 'stop' } }
            })()
          },
        }
      },
    },
    defaultModel: { currentSelection: () => ({ provider: providerId, model: modelId, reasoningEffort: 'off' }) },
  }
  return { access, captures }
}

test('fallback (modelMode off): plain Chinese summary, evidence blocks, no model badge, disk cache', async () => {
  const dir = tempDir('dsh-ce-engine-')
  const cache = join(dir, 'cache')
  const file = join(dir, 'greeter.ts')
  writeFileSync(file, SECRET_SAMPLE)
  try {
    let fetchCalls = 0
    const engine = new ExplainerEngine({
      config: makeConfig({ modelMode: 'off' }, cache),
      llmAccess: () => ({ llm: {}, defaultModel: {} }),
      fetchImpl: (async () => { fetchCalls += 1; throw new Error('must not fetch') }) as unknown as typeof fetch,
      env: {},
      now: () => 1_000,
      log: () => {},
    })
    const first = await engine.explainFile({ path: file })
    assert.equal(first.path, file)
    assert.equal(first.contentHash.length, 64)
    assert.equal(first.fromCache, false)
    assert.equal(first.generatedAt, 1_000)
    assert.equal(first.model.isModel, false)
    assert.equal(first.model.provider, 'rules')
    assert.equal(first.model.label, '未接模型')
    assert.ok(first.degradedReason?.includes('未接模型'))
    assert.match(first.summary.oneLiner, /核心代码文件|入口文件|代码/)
    assert.ok(first.summary.analogy.length > 10)
    assert.ok(first.summary.detail.includes('第'))
    assert.ok(first.classification.reasons.length > 0)
    assert.ok(first.imports.includes('./helper'))
    assert.ok(first.exports.includes('greet'))
    assert.ok(first.glossary.some(hit => hit.term === 'function' && hit.line === 14))
    assert.ok(first.blocks.length >= 4)
    const greet = first.blocks.find(block => block.name === 'greet')
    assert.ok(greet)
    assert.equal(greet.startLine, 14)
    assert.equal(greet.endLine, 16)
    assert.ok(greet.role.includes('函数'))
    assert.ok(greet.whenUsed.length > 0)
    assert.equal(greet.classifiedBy, 'rule')
    assert.deepEqual(greet.evidence, { startLine: 14, endLine: 16 })
    assert.equal(fetchCalls, 0, 'modelMode off must not probe any model')
    assert.equal(engine.cache.count(), 1)
    assert.equal(readFileSync(file, 'utf8'), SECRET_SAMPLE, 'source file must never be modified')

    const second = await engine.explainFile({ path: file })
    assert.equal(second.fromCache, true)
    assert.equal(second.contentHash, first.contentHash)
    assert.equal(second.generatedAt, 1_000)
    assert.equal(engine.cache.count(), 1)

    // Changing the content invalidates the cache key (content hash changed).
    writeFileSync(file, `${SECRET_SAMPLE}\n// changed\n`)
    const third = await engine.explainFile({ path: file })
    assert.equal(third.fromCache, false)
    assert.notEqual(third.contentHash, first.contentHash)
    assert.equal(engine.cache.count(), 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('DSH LLM route: JSON answer merged into existing blocks only, cache avoids a second call', async () => {
  const dir = tempDir('dsh-ce-model-')
  const cache = join(dir, 'cache')
  const file = join(dir, 'greeter.ts')
  writeFileSync(file, SECRET_SAMPLE)
  try {
    const analysis = analyzeSource(file, SECRET_SAMPLE)
    const greetId = analysis.blocks.find(block => block.name === 'greet')!.id
    const reply = JSON.stringify({
      oneLiner: '模型写的一句话：这是一个演示文件。',
      analogy: '模型写的比方：像一张小工具箱。',
      detail: '模型写的详细说明：包含导入、接口、常量和两个函数/类。',
      blocks: {
        [greetId]: { role: '模型：向人打招呼并返回文字。', whenUsed: '模型：入口函数调用它时。', partners: 'helper（第 4 行导入）' },
        'bogus-id': { role: '绝不能出现的伪造段落', whenUsed: '无', partners: '无' },
      },
    })
    const fake = fakeDsh({ reply })
    const engine = new ExplainerEngine({
      config: makeConfig({ modelMode: 'auto', useDshModel: true }, cache),
      llmAccess: () => fake.access,
      env: {},
      now: () => 2_000,
      log: () => {},
    })
    const first = await engine.explainFile({ path: file })
    assert.equal(first.model.isModel, true)
    assert.equal(first.model.provider, 'dsh-llm')
    assert.equal(first.model.model, 'fake/fake-model')
    assert.ok(first.model.label.includes('已接模型'))
    assert.equal(first.summary.oneLiner, '模型写的一句话：这是一个演示文件。')
    assert.equal(first.summary.analogy, '模型写的比方：像一张小工具箱。')
    assert.equal(first.degradedReason, undefined)
    const greet = first.blocks.find(block => block.name === 'greet')
    assert.ok(greet)
    assert.equal(greet.classifiedBy, 'model')
    assert.equal(greet.role, '模型：向人打招呼并返回文字。')
    assert.equal(greet.whenUsed, '模型：入口函数调用它时。')
    assert.deepEqual(greet.partners, ['helper（第 4 行导入）'])
    // Evidence is owned by the analyzer, never by the model.
    assert.deepEqual(greet.evidence, { startLine: 14, endLine: 16 })
    assert.equal(first.blocks.some(block => block.role.includes('伪造')), false)
    const untouched = first.blocks.find(block => block.name === 'Counter')
    assert.ok(untouched)
    assert.equal(untouched.classifiedBy, 'rule')
    assert.equal(fake.captures.length, 1)
    const streamOptions = fake.captures[0]!.streamOptions
    assert.equal(streamOptions.purpose, 'code-explainer')
    assert.equal(streamOptions.provider, 'fake')
    assert.equal(streamOptions.model, 'fake-model')
    assert.ok(JSON.stringify(streamOptions).includes(greetId))
    // Privacy: prompts never carry the raw secret from the source.
    assert.equal(JSON.stringify(streamOptions).includes('REAL_SECRET'), false)
    assert.equal(JSON.stringify(streamOptions).includes('[redacted]'), true)

    const second = await engine.explainFile({ path: file })
    assert.equal(second.fromCache, true)
    assert.equal(second.model.isModel, true)
    assert.equal(fake.captures.length, 1, 'cache hit must not call the model again')
    assert.equal(engine.cache.count(), 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('invalid model JSON degrades to rule fallback with explicit reason', async () => {
  const dir = tempDir('dsh-ce-badjson-')
  const cache = join(dir, 'cache')
  const file = join(dir, 'greeter.ts')
  writeFileSync(file, SECRET_SAMPLE)
  try {
    const fake = fakeDsh({ reply: '抱歉，我无法返回 JSON。' })
    const engine = new ExplainerEngine({
      config: makeConfig({ modelMode: 'auto', useDshModel: true, gatewayKeyEnv: 'MISSING_KEY_FOR_TEST' }, cache),
      llmAccess: () => fake.access,
      env: {},
      now: () => 3_000,
      log: () => {},
    })
    const result = await engine.explainFile({ path: file })
    assert.equal(result.model.isModel, false)
    assert.equal(result.model.label, '未接模型')
    assert.ok(result.degradedReason?.includes('dsh:invalid-json'))
    assert.ok(result.degradedReason?.includes('gateway:gateway-key-missing'))
    assert.ok(result.blocks.every(block => block.classifiedBy === 'rule'))
    assert.equal(fake.captures.length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('local OpenAI-compatible gateway route works and is selected when DSH LLM is off', async () => {
  const dir = tempDir('dsh-ce-gateway-')
  const cache = join(dir, 'cache')
  const file = join(dir, 'greeter.ts')
  writeFileSync(file, SECRET_SAMPLE)
  const requests: Array<{ method?: string; url?: string; auth?: string; body?: string }> = []
  const server: Server = createServer((request, response) => {
    let body = ''
    request.on('data', chunk => { body += String(chunk) })
    request.on('end', () => {
      requests.push({
        ...(request.method === undefined ? {} : { method: request.method }),
        ...(request.url === undefined ? {} : { url: request.url }),
        auth: request.headers.authorization,
        body,
      })
      if (request.url === '/v1/models') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ data: [{ id: 'gateway-model-1' }] }))
        return
      }
      if (request.url === '/v1/chat/completions') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ oneLiner: '网关一句话', analogy: '网关比方', detail: '网关详细说明', blocks: {} }) } }],
        }))
        return
      }
      response.writeHead(404)
      response.end()
    })
  })
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  const port = (server.address() as AddressInfo).port
  try {
    const engine = new ExplainerEngine({
      config: makeConfig({
        modelMode: 'auto', useDshModel: false,
        gatewayUrl: `http://127.0.0.1:${port}/v1`, gatewayModel: '', gatewayKeyEnv: 'TEST_GATEWAY_KEY',
      }, cache),
      llmAccess: () => ({}),
      env: { TEST_GATEWAY_KEY: 'vk-test-12345678' },
      now: () => 4_000,
      log: () => {},
    })
    const result = await engine.explainFile({ path: file })
    assert.equal(result.model.isModel, true)
    assert.equal(result.model.provider, 'gateway')
    assert.equal(result.model.model, 'gateway-model-1')
    assert.equal(result.summary.oneLiner, '网关一句话')
    const chat = requests.filter(entry => entry.url === '/v1/chat/completions')
    assert.equal(chat.length, 1)
    assert.equal(chat[0]!.auth, 'Bearer vk-test-12345678')
    assert.match(chat[0]!.body ?? '', /"model":"gateway-model-1"/)
    assert.equal(requests.some(entry => entry.url === '/v1/models' && entry.auth === 'Bearer vk-test-12345678'), true)

    const second = await engine.explainFile({ path: file })
    assert.equal(second.fromCache, true)
    assert.equal(requests.filter(entry => entry.url === '/v1/chat/completions').length, 1)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    rmSync(dir, { recursive: true, force: true })
  }
})

test('gateway without env key is not called and degrades cleanly', async () => {
  const dir = tempDir('dsh-ce-nokey-')
  const cache = join(dir, 'cache')
  const file = join(dir, 'greeter.ts')
  writeFileSync(file, SECRET_SAMPLE)
  try {
    let fetchCalls = 0
    const engine = new ExplainerEngine({
      config: makeConfig({
        modelMode: 'auto', useDshModel: false,
        gatewayUrl: 'http://127.0.0.1:1/v1', gatewayKeyEnv: 'ABSENT_KEY', gatewayTimeoutMs: 500,
      }, cache),
      llmAccess: () => ({}),
      fetchImpl: (async () => { fetchCalls += 1; throw new Error('no network expected') }) as unknown as typeof fetch,
      env: {},
      now: () => 5,
      log: () => {},
    })
    const result = await engine.explainFile({ path: file })
    assert.equal(result.model.isModel, false)
    assert.ok(result.degradedReason?.includes('gateway-key-missing'))
    assert.equal(fetchCalls, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('selected-text explanation maps to tightest block with line evidence', async () => {
  const dir = tempDir('dsh-ce-select-')
  const cache = join(dir, 'cache')
  const file = join(dir, 'greeter.ts')
  writeFileSync(file, SECRET_SAMPLE)
  try {
    const engine = new ExplainerEngine({
      config: makeConfig({ modelMode: 'off' }, cache),
      llmAccess: () => ({}),
      env: {},
      now: () => 6,
      log: () => {},
    })
    const matched = await engine.explainSelection({ path: file, selectedText: 'return helper(name)' })
    assert.equal(matched.path, file)
    assert.equal(matched.startLine, 15)
    assert.equal(matched.endLine, 15)
    assert.deepEqual(matched.lineEvidence, { startLine: 15, endLine: 15 })
    assert.ok(matched.block)
    assert.equal(matched.block?.name, 'greet')
    assert.deepEqual(matched.evidence, { startLine: 14, endLine: 16 })
    assert.equal(matched.classifiedBy, 'rule')
    assert.ok(matched.note?.includes('greet'))

    const outside = await engine.explainSelection({ path: file, selectedText: 'import { helper' })
    assert.equal(outside.block?.name, '导入依赖')
    assert.deepEqual(outside.evidence, { startLine: 4, endLine: 5 })

    const fallback = await engine.explainSelection({ path: file, selectedText: '不在这份文件里的文字' })
    assert.equal(fallback.block, undefined)
    assert.equal(fallback.lineEvidence.startLine, 1)
    assert.equal(fallback.classifiedBy, 'rule')
    assert.ok(fallback.role.includes('第'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('file source reader truncates safely, rejects directories/relative paths, and size limit maps to too-large', async () => {
  const dir = tempDir('dsh-ce-source-')
  const cache = join(dir, 'cache')
  const file = join(dir, 'long.txt')
  writeFileSync(file, `line one\n${'x'.repeat(4096)}`)
  try {
    const engine = new ExplainerEngine({
      config: makeConfig({ modelMode: 'off', maxFileBytes: 1024 }, cache),
      llmAccess: () => ({}),
      env: {},
      now: () => 7,
      log: () => {},
    })
    const source = engine.getFileSource({ path: file, maxBytes: 1024 })
    assert.equal(source.truncated, true)
    assert.equal(Buffer.byteLength(source.text, 'utf8') <= 1024, true)
    assert.equal(source.language, 'text')
    assert.ok(source.totalLines >= 1)

    const clamped = engine.getFileSource({ path: file, maxBytes: 999_999 })
    assert.equal(clamped.truncated, true)
    const small = join(dir, 'small.txt')
    writeFileSync(small, 'line one\nline two\n')
    const full = engine.getFileSource({ path: small, maxBytes: 1024 })
    assert.equal(full.truncated, false)
    assert.equal(full.totalLines, 2)

    assert.throws(() => engine.getFileSource({ path: dir }), (error: unknown) =>
      error instanceof RemoteError && error.code === 'code-explainer/unsupported')
    assert.throws(() => engine.getFileSource({ path: 'relative.ts' }), (error: unknown) =>
      error instanceof RemoteError && error.code === 'code-explainer/invalid')
    await assert.rejects(engine.explainFile({ path: file }), (error: unknown) =>
      error instanceof RemoteError && error.code === 'code-explainer/too-large')
    await assert.rejects(engine.explainFile({ path: join(dir, 'missing.ts') }), (error: unknown) =>
      error instanceof RemoteError && error.code === 'code-explainer/not-found')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('workspace map and tour validate roots and report status', async () => {
  const dir = tempDir('dsh-ce-roots-')
  const cache = join(dir, 'cache')
  mkdirSync(join(dir, 'proj', 'src'), { recursive: true })
  writeFileSync(join(dir, 'proj', 'src', 'index.ts'), 'export function main() { return 1 }\n')
  try {
    const fake = fakeDsh({ reply: '{}' })
    const engine = new ExplainerEngine({
      config: makeConfig({ modelMode: 'auto' }, cache),
      llmAccess: () => fake.access,
      env: {},
      now: () => 8,
      log: () => {},
    })
    const map = engine.getWorkspaceMap({ root: join(dir, 'proj') })
    assert.equal(map.root, join(dir, 'proj'))
    assert.ok(map.children.length > 0)
    const tour = engine.getTour({ root: join(dir, 'proj') })
    assert.ok(Array.isArray(tour.steps))
    assert.throws(() => engine.getWorkspaceMap({ root: 'relative/path' }), (error: unknown) =>
      error instanceof RemoteError && error.code === 'code-explainer/invalid')
    assert.throws(() => engine.getWorkspaceMap({ root: join(dir, 'nope') }), (error: unknown) =>
      error instanceof RemoteError && error.code === 'code-explainer/not-found')
    const status = await engine.getStatus()
    assert.equal(status.modelMode, 'auto')
    assert.equal(status.dshLlmAvailable, true)
    assert.equal(status.gatewayKeyConfigured, false)
    assert.equal(status.cacheDir, cache)
    assert.equal(status.promptVersion, 1)
    const glossary = engine.listGlossary()
    assert.ok(glossary.terms.some(term => term.term === 'function' && term.zh === '函数'))
    assert.ok(glossaryListLength(glossary.terms) > 40)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

function glossaryListLength(terms: readonly unknown[]): number {
  return terms.length
}

test('model prompt redaction and JSON parser validation', () => {
  const red = redactSensitive("apiKey = 'sk-1234567890abcdef' and Bearer abc.def")
  assert.equal(red.includes('sk-1234567890abcdef'), false)
  assert.equal(red.includes('Bearer abc.def'), false)
  const analysis = analyzeSource('/repo/src/x.ts', SECRET_SAMPLE)
  const prompt = buildModelPrompt(analysis)
  assert.equal(prompt.prompt.includes('REAL_SECRET'), false)
  assert.ok(prompt.prompt.includes('blockId'))
  assert.ok(prompt.prompt.length <= 6500)
  assert.equal(prompt.system.includes('JSON'), true)

  const ids = new Set(analysis.blocks.map(block => block.id))
  assert.equal(parseModelExplanation('not json', ids), undefined)
  assert.equal(parseModelExplanation('{"oneLiner":1}', ids), undefined)
  const parsed = parseModelExplanation('```json\n{"oneLiner":"a","analogy":"b","detail":"c","blocks":{"unknown":{"role":"x"}}}\n```', ids)
  assert.ok(parsed)
  assert.deepEqual(parsed.blocks, {})
  const firstId = [...ids][0]!
  const withBlock = parseModelExplanation(JSON.stringify({
    oneLiner: 'a', analogy: 'b', detail: 'c',
    blocks: { [firstId]: { role: 'r', whenUsed: 'w', partners: ['p1', 'p2'] } },
  }), ids)
  assert.ok(withBlock)
  assert.equal(withBlock.blocks[firstId]?.partners, 'p1、p2')
})
