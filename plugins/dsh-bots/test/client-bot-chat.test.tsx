/** Embedded Bot Home chat component tests: phase derivation, fixed Chat view, and reference release. */
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { mountWorkspace, type WorkspaceMount } from './workspace-dom.tsx'
import { BotChatSlotPanel, FixedChatConversationView, embeddedConversationPhase } from '../src/client/workspace/BotHomeChat.tsx'
import { BotChatView, useRetainedSession } from '../src/client/workspace/BotChatView.tsx'
import { createTranslator, zh } from '../src/client/locales.ts'
import type { BotChatSlotProps } from '../src/client/bot-chat-types.ts'
import { SessionProvider, released, renderSlot, sessions } from './bot-chat-fixture.ts'

const handles: WorkspaceMount[] = []
afterEach(async () => {
  for (const mount of handles.splice(0).reverse()) await mount.unmount()
})

test('embeddedConversationPhase never enters the hero and settles while loading', () => {
  assert.deepEqual(embeddedConversationPhase({ blank: true, awaitingFirstTurn: true, openState: 'open' }, true), { phase: 'active', hero: false })
  assert.deepEqual(embeddedConversationPhase({ blank: true, openState: 'loading' }, false), { phase: 'settling', hero: false })
  assert.deepEqual(embeddedConversationPhase({ blank: true, openState: 'loading' }, true), { phase: 'active', hero: false })
  assert.deepEqual(embeddedConversationPhase({ blank: false, running: true, openState: 'open' }, false), { phase: 'active', hero: false })
  assert.deepEqual(embeddedConversationPhase({ blank: true, promptAttempted: true, openState: 'open' }, false), { phase: 'active', hero: false })
})

test('BotChatSlotPanel renders embedded conversation.content with the fixed Chat view', async () => {
  const calls: Array<{ name: string; input: Record<string, unknown>; slots: Record<string, unknown> | undefined }> = []
  const props: BotChatSlotProps = {
    sessionId: 'home-1',
    useSession: ((selector: (value: unknown) => unknown) => selector({ blank: true, openState: 'open' })) as BotChatSlotProps['useSession'],
    useConversation: ((selector: (value: unknown) => unknown) => selector({ activeTargets: new Set() })) as BotChatSlotProps['useConversation'],
    useSessions: ((selector: (value: unknown) => unknown) => selector({ byId: { 'home-1': { blank: true } } })) as BotChatSlotProps['useSessions'],
    renderFactorySlot: (name, input, options) => {
      calls.push({ name, input, slots: options?.slots })
      return <div data-embedded-content="">embedded</div>
    },
    openWorkspace: async () => {},
  }
  const h = await mountWorkspace(<BotChatSlotPanel {...props} />)
  handles.push(h)
  assert.equal(h.q('[data-embedded-content]')?.textContent, 'embedded')
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.name, 'conversation.content')
  assert.deepEqual(calls[0]?.input, { variant: 'embedded', phase: 'active', hero: false, onWorkspaceSelected: props.openWorkspace })
  assert.equal(calls[0]?.slots?.views, FixedChatConversationView)
  const view = await mountWorkspace(<FixedChatConversationView renderSlot={(key, owner) => {
    assert.equal(key, 'conversation.session')
    assert.deepEqual(owner, { view: 'chat' })
    return <span data-fixed-chat="">chat</span>
  }} />)
  handles.push(view)
  assert.equal(view.q('[data-fixed-chat]')?.textContent, 'chat')
})

test('BotChatView retains the Home session reference and releases it on unmount or Bot switch', async () => {
  released.length = 0
  const h = await mountWorkspace(
    <BotChatView
      botId="b1"
      botName="alpha"
      sessionId="home-1"
      sessions={sessions}
      SessionProvider={SessionProvider}
      renderSlot={renderSlot}
      onClose={() => {}}
      t={createTranslator(zh)}
    />,
  )
  handles.push(h)
  assert.equal(h.q('[data-dsh-bots-chat="b1"]')?.getAttribute('data-chat-session'), 'home-1')
  assert.equal(h.q('[data-bot-chat-provider="home-1"]') !== null, true)
  assert.equal(h.q('[data-bot-chat-slot]') !== null, true)
  await h.rerender(
    <BotChatView
      botId="b2"
      botName="vela"
      sessionId="home-2"
      sessions={sessions}
      SessionProvider={SessionProvider}
      renderSlot={renderSlot}
      onClose={() => {}}
      t={createTranslator(zh)}
    />,
  )
  assert.deepEqual(released, ['home-1'])
  assert.equal(h.q('[data-dsh-bots-chat="b2"]')?.getAttribute('data-chat-session'), 'home-2')
  await h.unmount(); handles.splice(handles.indexOf(h), 1)
  assert.deepEqual(released, ['home-1', 'home-2'])
})

test('useRetainedSession reports a degraded error without sessions.retain', async () => {
  function Probe() {
    const state = useRetainedSession(undefined, 'b1', 'home-1')
    return <span data-probe="">{state.error ?? 'ok'}</span>
  }
  const h = await mountWorkspace(<Probe />)
  handles.push(h)
  assert.equal(h.q('[data-probe]')?.textContent, 'sessions-unavailable')
})
