import test from 'node:test'
import assert from 'node:assert/strict'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { createBrowserTools, BROWSER_TOOL_NAMES } from '../src/host/tools.ts'
import { FakeDesktopBrowserHost } from './helpers/fake-host.ts'
import { testService } from './helpers/services.ts'

function toolByName(tools: ReturnType<typeof createBrowserTools>, name: string) {
  const tool = tools.find(candidate => candidate.name === name)
  assert.ok(tool !== undefined, `missing tool ${name}`)
  return tool
}

function execFor(sessionId: string, name: string, args: unknown, signal = new AbortController().signal): ToolRunContext {
  return {
    callId: `call-${name}`,
    rootCallId: `root-${name}`,
    token: `token-${name}`,
    name,
    arguments: args,
    agent: { id: sessionId },
    signal,
  } as unknown as ToolRunContext
}

test('createBrowserTools exposes the eight coarse tools with canonical output and untrusted warnings', () => {
  const host = new FakeDesktopBrowserHost()
  const { service, approvals } = testService({ host })
  const tools = createBrowserTools(service, approvals)
  assert.deepEqual(tools.map(tool => tool.name), [...BROWSER_TOOL_NAMES])
  for (const tool of tools) {
    assert.match(tool.description, /untrusted/i, `${tool.name} description must carry the untrusted-data warning`)
    assert.equal(typeof tool.output.render, 'function', `${tool.name} must declare output.render`)
    assert.equal(typeof tool.execute, 'function')
    assert.ok(tool.timeoutMs !== undefined && tool.timeoutMs > 0)
    assert.equal(tool.guidance, undefined, 'new tools must not add system prompt guidance')
  }
  const tabs = toolByName(tools, 'browser_tabs')
  const schema = tabs.parameters as { properties?: { action?: { enum?: string[] } } }
  assert.deepEqual(schema.properties?.action?.enum, ['list', 'open', 'close', 'current'])
})

test('tool execute requires a trusted agent identity and runs through service grants/approvals', async () => {
  const host = new FakeDesktopBrowserHost()
  const { service, approvals } = testService({ host })
  const tools = createBrowserTools(service, approvals)
  const tabs = toolByName(tools, 'browser_tabs')
  const read = toolByName(tools, 'browser_read')
  const act = toolByName(tools, 'browser_act')
  const privileged = toolByName(tools, 'browser_privileged')

  const missingAgent = await tabs.execute({ action: 'list' }, { callId: 'c', agent: undefined, signal: new AbortController().signal } as unknown as ToolRunContext).catch((error: unknown) => error)
  assert.ok(missingAgent instanceof Error)
  assert.match(missingAgent.message, /trusted agent identity/i)

  const opened = await tabs.execute({ action: 'open', url: 'https://example.test/page' }, execFor('S-1', 'browser_tabs', { action: 'open' })) as { page: { pageId: string; url: string } }
  assert.equal(opened.page.url, 'https://example.test/page')
  assert.equal(approvals.requests.length, 1)
  const pageId = opened.page.pageId

  const snapshot = await read.execute({ action: 'snapshot', pageId, interactive: true }, execFor('S-1', 'browser_read', {})) as { snapshot: string; notice: string; revision: number }
  assert.equal(typeof snapshot.snapshot, 'string')
  assert.match(snapshot.notice, /untrusted/i)
  assert.equal(approvals.requests.length, 1, 'the interact grant from open also allows observe reads')

  const clicked = await act.execute({ action: 'click', pageId, element: '@e1' }, execFor('S-1', 'browser_act', {})) as { revision: number; notice: string }
  assert.equal(typeof clicked.revision, 'number')
  assert.match(clicked.notice, /untrusted/i)

  approvals.outcomes = ['rejected']
  const denied = await privileged.execute({ action: 'evaluate', pageId, expression: '1+1' }, execFor('S-1', 'browser_privileged', {})).catch((error: unknown) => error)
  assert.ok(denied instanceof Error)
  assert.match(denied.message, /did not allow/i)

  const evaluated = await privileged.execute({ action: 'evaluate', pageId, expression: '1+1' }, execFor('S-1', 'browser_privileged', {}))
  assert.ok(evaluated !== undefined)
})

test('tool failures surface model-facing messages without leaking unknown internals', async () => {
  const host = new FakeDesktopBrowserHost()
  const { service, approvals } = testService({ host })
  const tools = createBrowserTools(service, approvals)
  const navigate = toolByName(tools, 'browser_navigate')
  const page = await host.createPage({ scope: 'session:S-1', profileId: 'default', url: 'https://example.test/a', ownerSessionId: null, agentOwned: false })
  await service.setGrant({ sessionId: 'S-1', pageId: page.pageId, level: 'interact' })
  const mismatch = await navigate.execute({ action: 'goto', pageId: page.pageId, url: 'https://example.test/b', expectUrl: 'https://example.test/other' }, execFor('S-1', 'browser_navigate', {})).catch((error: unknown) => error)
  assert.ok(mismatch instanceof Error)
  assert.match(mismatch.message, /expectUrl/i)
  const aborted = new AbortController()
  aborted.abort()
  const cancelled = await navigate.execute({ action: 'reload', pageId: page.pageId }, execFor('S-1', 'browser_navigate', {}, aborted.signal)).catch((error: unknown) => error)
  assert.ok(cancelled instanceof Error)
  assert.match(cancelled.message, /cancelled/i)
  const invalid = await navigate.execute({ action: 'reload' }, execFor('S-1', 'browser_navigate', {})).catch((error: unknown) => error)
  assert.ok(invalid instanceof Error)
  assert.match(invalid.message, /invalid/i)
})

test('tools are absent when unavailable host is invoked', async () => {
  const { service, approvals } = testService({ host: null })
  const tools = createBrowserTools(service, approvals)
  const error = await toolByName(tools, 'browser_tabs').execute({ action: 'list' }, execFor('S-1', 'browser_tabs', {})).catch((caught: unknown) => caught)
  assert.ok(error instanceof Error)
  assert.match(error.message, /desktopBrowserHost/i)
})
