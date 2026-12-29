/**
 * Embedded Bot Home conversation for the Bots panel.
 *
 * Renders the shared official Conversation content (`conversation.content`,
 * `variant: 'embedded'`) for one Bot Home session inside the Bots panel — the
 * same approach as the official `ui-subagent` sidebar chat. The Home session
 * carries `origin: 'side'` in its durable header so the official Session
 * list/search hides it; this surface is its user-facing entry point.
 */
import type { ReactNode } from 'react'
import type { BotChatSlotProps, SessionSnapshotLike } from '../bot-chat-types.ts'

/** Fixed Chat view selection used by the embedded occurrence. */
export function FixedChatConversationView(props: {
  readonly renderSlot: (key: string, owner: Record<string, unknown>) => ReactNode
}): ReactNode {
  return <>{props.renderSlot('conversation.session', { view: 'chat' })}</>
}

/**
 * Compute the embedded Conversation `phase`/`hero` pair from the Session snapshot.
 *
 * Bot Home sessions belong to no DSH Workspace, so the shared blank-session
 * Hero would render its inert "choose a workspace" placeholder. The embedded
 * occurrence therefore never shows the Hero: it settles while the Session is
 * still loading and is `active` afterwards, which keeps the composer usable.
 */
export function embeddedConversationPhase(
  session: SessionSnapshotLike,
  summaryBlank: boolean | undefined,
): { readonly phase: 'settling' | 'active'; readonly hero: false } {
  const blank = session.blank === true || session.awaitingFirstTurn === true
  const settling = blank && session.openState === 'loading' && summaryBlank !== true
  return { phase: settling ? 'settling' : 'active', hero: false }
}

/**
 * Derive the embedded Conversation phase and render shared content for one
 * explicitly provided Bot Home session.
 * @param props - session-scope standard hooks and the Factory renderer.
 * @returns the embedded Conversation content (transcript, composer, hero).
 */
export function BotChatSlotPanel({
  sessionId, useSession, useConversation, useSessions, renderFactorySlot, openWorkspace,
}: BotChatSlotProps): ReactNode {
  const session = useSession(value => value)
  // Keep the session-scope standard hook call order stable; the embedded
  // occurrence intentionally ignores active view targets.
  useConversation(value => value)
  const summaryBlank = useSessions(state => sessionId === undefined ? undefined : state.byId?.[sessionId]?.blank)
  const { phase, hero } = embeddedConversationPhase(session, summaryBlank)
  return renderFactorySlot('conversation.content', {
    variant: 'embedded',
    phase,
    hero,
    onWorkspaceSelected: openWorkspace,
  }, { slots: { views: FixedChatConversationView } })
}

/** Props of the `dsh-bots.chat` slot component (session scope). */
export interface BotChatSlotRuntimeProps extends Omit<BotChatSlotProps, 'openWorkspace'> {
  readonly openWorkspace?: BotChatSlotProps['openWorkspace']
}

/** Session-scoped slot entry: delegates to the phase-aware embedded content. */
export function BotChatSlot(props: BotChatSlotRuntimeProps): ReactNode {
  return (
    <BotChatSlotPanel
      {...props}
      openWorkspace={props.openWorkspace ?? (async () => {})}
    />
  )
}
