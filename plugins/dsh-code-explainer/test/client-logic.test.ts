import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  absoluteFileAddress,
  basenameOfPath,
  isAbsoluteFilePath,
  parseFileAddress,
  resolveAbsolutePath,
  sessionFileAddress,
} from '../src/client/file-address.ts'
import { COPY, interpolate, translator } from '../src/client/copy.ts'
import { ClientRuntime, type CodeExplainerRemoteApi } from '../src/client/runtime.ts'
import { fakeApi, makeCard, readyRuntime } from './fixture.ts'

test('file address helpers round-trip encoded paths and resolve session cwd', () => {
  const session = sessionFileAddress('s-1', '/repo/src/a b#c.ts')
  const parsed = parseFileAddress(session)
  assert.deepEqual(parsed, { scope: 'session', sessionId: 's-1', path: '/repo/src/a b#c.ts' })
  const absolute = absoluteFileAddress('/repo/src/a b.ts')
  assert.deepEqual(parseFileAddress(absolute), { scope: 'absolute', path: '/repo/src/a b.ts' })
  assert.equal(parseFileAddress('https://example.com/a.ts'), undefined)
  assert.equal(parseFileAddress('dsh-resource://file/session/s1'), undefined)

  assert.equal(resolveAbsolutePath({ metaAbsolutePath: '/meta/x.ts' }), '/meta/x.ts')
  assert.equal(resolveAbsolutePath({ address: absolute }), '/repo/src/a b.ts')
  assert.equal(resolveAbsolutePath({ address: session, cwd: '/repo' }), '/repo/src/a b#c.ts')
  assert.equal(resolveAbsolutePath({ address: sessionFileAddress('s1', 'rel/file.ts'), cwd: '/repo' }), '/repo/rel/file.ts')
  assert.equal(resolveAbsolutePath({ address: sessionFileAddress('s1', 'rel/file.ts') }), undefined)
  assert.equal(resolveAbsolutePath({ address: session }), '/repo/src/a b#c.ts')
  assert.equal(isAbsoluteFilePath('/a'), true)
  assert.equal(isAbsoluteFilePath('C:\\a'), true)
  assert.equal(isAbsoluteFilePath('a.ts'), false)
  assert.equal(basenameOfPath('/repo/src/x.ts'), 'x.ts')
})

test('copy dictionary translates, interpolates and falls back to zh', () => {
  assert.equal(Object.keys(COPY.zh).length, Object.keys(COPY.en).length)
  assert.equal(interpolate('第 {start}–{end} 行', { start: 3, end: 5 }), '第 3–5 行')
  const fallback = translator(undefined)
  assert.equal(fallback('fileCard.oneLiner'), '一句话')
  assert.equal(fallback('glossary.line', { line: 7 }), '第 7 行首次出现')
  const fromHost = translator((key) => key === 'panel.title' ? '宿主翻译' : key)
  assert.equal(fromHost('panel.title'), '宿主翻译')
  assert.equal(fromHost('fileCard.oneLiner'), '一句话')
})

test('runtime mounts an API, refreshes status, calls methods and reports failures', async () => {
  const runtime = new ClientRuntime()
  assert.equal(runtime.getSnapshot().phase, 'connecting')
  let attached = false
  runtime.subscribe(() => { attached = true })
  runtime.attach(fakeApi())
  assert.equal(runtime.getSnapshot().phase, 'ready')
  await runtime.refreshStatus()
  assert.equal(runtime.getSnapshot().status?.modelMode, 'off')
  assert.equal(attached, true)
  const card = await runtime.getFileCard({ path: '/repo/src/greeter.ts' })
  assert.equal(card.path, '/repo/src/greeter.ts')
  assert.equal((await runtime.getWorkspaceMap({ root: '/repo' })).name, 'repo')
  assert.equal((await runtime.getTour({ root: '/repo' })).steps.length, 2)
  assert.equal((await runtime.getGlossary()).terms.length, 1)
  assert.equal((await runtime.explainSelection({ path: '/repo/src/greeter.ts', selectedText: 'return helper(name)' })).block?.name, 'greet')
  runtime.setRoot('/repo')
  assert.equal(runtime.getSnapshot().root, '/repo')
  runtime.markUnavailable('gone')
  assert.equal(runtime.getSnapshot().phase, 'unavailable')
  await assert.rejects(runtime.getFileCard({ path: '/x' }), /unavailable/)
  runtime.detach()
  assert.equal(runtime.getSnapshot().phase, 'unavailable')

  const failing = readyRuntime({ failCard: true })
  await assert.rejects(failing.getFileCard({ path: '/missing.ts' }), /code-explainer\/not-found/)
  const failingStatus: CodeExplainerRemoteApi = { ...fakeApi(), getStatus: async () => ({ ok: false, error: { code: 'status-down', message: 'down' } }) }
  const statusRuntime = new ClientRuntime()
  statusRuntime.attach(failingStatus)
  await statusRuntime.refreshStatus()
  assert.equal(statusRuntime.getSnapshot().phase, 'unavailable')
  assert.equal(statusRuntime.getSnapshot().error, 'status-down')

  const direct = makeCard()
  assert.equal(direct.model.label, '未接模型')
})
