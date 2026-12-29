/**
 * Client-side structural contracts for the embedded Bot Home conversation.
 *
 * Kept free of official package imports (the plugin's client bundle may only
 * externalize `@deepseek-ai/dsh-client-ui-primitives/client`): the Session
 * reference, list and snapshot shapes are mirrored structurally and the
 * `SessionReferenceSourceMap` augmentation lives in `bot-chat-augment.d.ts`
 * for type-checking only.
 */
import type { ReactNode } from 'react'

/** One retained Session reference (structural subset of the Controller's `SessionReference`). */
export interface SessionReferenceLike {
  readonly sessionId: string
  readonly ready?: Promise<unknown>
  release(): void
}

/** Options accepted by `sessions.retain`. */
export interface SessionRetainOptionsLike {
  readonly source: string
  readonly facets?: Readonly<Record<string, true>>
  readonly signal?: AbortSignal
}

/** The `ctx.sessions` service face used by the Bots panel chat. */
export interface SessionsLike {
  retain?(target: string, options: SessionRetainOptionsLike): SessionReferenceLike
  readonly list?: { getSnapshot?(): { readonly byId?: Readonly<Record<string, unknown>> } }
}

/** Minimal structural Conversation snapshot (active view targets). */
export interface ConversationSnapshotLike {
  readonly activeTargets: ReadonlySet<string>
}

/** Minimal structural Session snapshot fields read for the embedded phase. */
export interface SessionSnapshotLike {
  readonly blank?: boolean
  readonly awaitingFirstTurn?: boolean
  readonly running?: boolean
  readonly promptAttempted?: boolean
  readonly openState?: string
}

/** Minimal structural Session list state fields read for the embedded phase. */
export interface SessionListLike {
  readonly byId?: Readonly<Record<string, { readonly blank?: boolean } | undefined>>
}

/** Selector hook shape delivered by the renderer. */
export type SelectorHookLike<State> = <Selected>(selector: (value: State) => Selected) => Selected

/** Props delivered by the renderer to the `dsh-bots.chat` session-scoped slot. */
export interface BotChatSlotProps {
  readonly sessionId?: string
  readonly useSession: SelectorHookLike<SessionSnapshotLike>
  readonly useConversation: SelectorHookLike<ConversationSnapshotLike>
  readonly useSessions: SelectorHookLike<SessionListLike>
  readonly renderFactorySlot: (
    name: string,
    input: Record<string, unknown>,
    options?: { readonly slots?: Readonly<Record<string, unknown>> },
  ) => ReactNode
  readonly openWorkspace: (workspaceId: unknown, adopt: unknown) => Promise<void> | void
}

/** Minimal SessionProvider seat delivered to a root entry declaring a session child slot. */
export type SessionProviderLike = (props: {
  readonly session: SessionReferenceLike
  readonly children?: ReactNode
}) => ReactNode
