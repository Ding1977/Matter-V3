import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import React from 'react'
import { registerHooks } from 'node:module'
import { staticMailLocale } from '../src/client/domain/i18n.tsx'

// tsx does not load CSS Modules; component tests only need class-name keys.
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) {
      return { format: 'module', source: 'export default new Proxy({}, { get: (_t, key) => String(key) });', shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' })
;(globalThis as any).window = dom.window
;(globalThis as any).document = dom.window.document
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
;(globalThis as any).HTMLElement = dom.window.HTMLElement
;(globalThis as any).Node = dom.window.Node
;(globalThis as any).Event = dom.window.Event
;(globalThis as any).MouseEvent = dom.window.MouseEvent
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as any).React = React

async function flush(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

const CJK = /[\u4e00-\u9fff]/

test('Review enables owner confirmation for assistant-created pending requests in English', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { Review } = await import('../src/client/views/Review.tsx')
  const { MailLocaleProvider } = await import('../src/client/domain/i18n.tsx')
  const baseRequest = {
    id: 'req-1', draftId: 'draft-1', revision: 1, status: 'pending', requestedBy: 'agent', digest: 'digest-1',
    createdAt: '2026-12-20T08:00:00.000Z',
    snapshot: {
      subject: 'Hello there', from: { name: 'Owner', address: 'owner@example.com' }, to: [{ name: 'Bob', address: 'bob@example.com' }],
      cc: [], bcc: [], body: 'Body text', blocks: [{ id: 'p1', rev: 1, type: 'paragraph', inline: [{ type: 'text', text: 'Body text' }] }], attachments: [],
    },
  }
  const calls: Array<[string, unknown]> = []
  const api = async (method: string, input: unknown) => {
    calls.push([method, input])
    switch (method) {
      case 'send/list': return [baseRequest]
      case 'send/confirm': return { ...baseRequest, status: 'confirmed', jobId: null }
      case 'drafts/get': return { id: 'draft-1', revision: 1, state: 'open', subject: 'Hello there', body: 'Body text', blocks: baseRequest.snapshot.blocks }
      default: throw new Error(`unexpected ${method}`)
    }
  }
  const container = document.getElementById('root')!
  const root = createRoot(container)
  t.after(() => { act(() => { root.unmount() }) })
  await act(async () => {
    root.render(React.createElement(MailLocaleProvider, { locale: staticMailLocale('en') }, React.createElement(Review, { api: api as never })))
    await flush()
  })
  const buttons = [...container.querySelectorAll('button')] as HTMLButtonElement[]
  const confirm = buttons.find(button => button.textContent?.includes('Looks correct; confirm to queue'))
  assert.ok(confirm, `confirm button exists; text was: ${container.textContent?.slice(0, 300)}`)
  assert.equal(confirm.disabled, false, 'assistant-requested pending review can be confirmed by the owner')
  assert.ok(container.textContent?.includes('Assistant request'))
  assert.equal(CJK.test(container.textContent ?? ''), false, 'English locale shows no Chinese text')
  await act(async () => {
    confirm.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
    await flush()
  })
  const confirmCall = calls.find(([method]) => method === 'send/confirm')
  assert.deepEqual(confirmCall?.[1], { requestId: 'req-1', expectedRevision: 1, expectedDigest: 'digest-1' })
})

test('first sync selects the inbox and loads its cached rows instead of leaving the list blank', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { CachedMail } = await import('../src/client/views/CachedMail.tsx')
  const { MailLocaleProvider } = await import('../src/client/domain/i18n.tsx')
  let folderCalls = 0
  const messageQueries: unknown[] = []
  const api = async (method: string, input: any) => {
    switch (method) {
      case 'settings/get': return { retentionDays: 30, maxBodyChars: 2000000, maxAttachmentBytes: 32 * 1024 * 1024, remoteImagePolicy: 'block', aiEnabled: true }
      case 'folders/list':
        folderCalls += 1
        return folderCalls === 1 ? [] : [{ id: 'f1', accountId: 'a1', path: 'INBOX', name: 'INBOX', role: 'inbox', selectable: true, total: 1, unseen: 1 }]
      case 'accounts/sync': return { folders: 1, stored: 1, folderPath: 'INBOX' }
      case 'messages/list':
        messageQueries.push(input)
        return { items: input.folderId === 'f1' ? [{ id: 'm1', subject: 'Welcome subject', from: [{ name: 'Sender', address: 'sender@example.com' }], to: [], preview: 'Hello', date: '2026-12-20T08:00:00.000Z', seen: false }] : [] }
      case 'drafts/list': return { items: [] }
      default: return null
    }
  }
  const container = document.getElementById('root')!
  const root = createRoot(container)
  t.after(() => { act(() => { root.unmount() }) })
  await act(async () => {
    root.render(React.createElement(MailLocaleProvider, { locale: staticMailLocale('en') }, React.createElement(CachedMail, {
      api: api as never,
      accounts: [{ id: 'a1', email: 'owner@example.com' }],
      locale: staticMailLocale('en'),
    })))
    await flush(16)
  })
  assert.ok(messageQueries.some(q => (q as { folderId?: string }).folderId === 'f1'), 'messages/list is called for the inbox after the first sync')
  assert.ok(container.textContent?.includes('Welcome subject'), `list shows the synced message; text: ${container.textContent?.slice(0, 400)}`)
  assert.equal(container.textContent?.includes('Choose a folder.'), false)
  assert.equal(CJK.test(container.textContent ?? ''), false)
})
