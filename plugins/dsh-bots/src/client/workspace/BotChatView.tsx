/**
 * Host of the embedded Bot Home conversation inside the Bots panel.
 *
 * Retains one Session reference for the selected Bot's Home session (source
 * `botsPanelChat`, facet `conversation: true`), wraps it in the renderer's
 * standard `SessionProvider`, and renders the session-scoped `dsh-bots.chat`
 * slot — the same pattern as the official `ui-subagent` sidebar chat. The
 * reference is released when the Bot changes or the view unmounts.
 */
import { useEffect, useState, type ReactNode } from 'react'
import type { SessionReferenceLike, SessionsLike } from '../bot-chat-types.ts'
import type { Translate } from '../model.ts'
import css from './BotsWorkspace.module.css'

/** Minimal SessionProvider seat delivered to the Bots panel entry. */
export type SessionProviderLike = (props: {
  readonly session: SessionReferenceLike
  readonly children?: ReactNode
}) => ReactNode

export interface BotChatViewProps {
  readonly botId: string
  readonly botName?: string
  readonly sessionId: string
  readonly sessions?: SessionsLike
  readonly SessionProvider?: SessionProviderLike
  readonly renderSlot?: (key: string, owner: Record<string, unknown>) => ReactNode
  readonly onClose: () => void
  readonly t: Translate
  /** Optional host-owned header (item 164 ② chat header with status and ⋯). */
  readonly header?: ReactNode
  /** Retry the retained reference (host-owned degraded state) — optional. */
  readonly onRetry?: () => void
}

/** Retain one Home Session reference for the lifetime of a `(botId, sessionId)` pair. */
export function useRetainedSession(
  sessions: SessionsLike | undefined,
  botId: string,
  sessionId: string,
): { readonly reference?: SessionReferenceLike; readonly error?: string } {
  const [state, setState] = useState<{ readonly reference?: SessionReferenceLike; readonly error?: string }>({})
  useEffect(() => {
    if (sessions === undefined || typeof sessions.retain !== 'function') {
      setState({ error: 'sessions-unavailable' })
      return
    }
    let reference: SessionReferenceLike | undefined
    try {
      reference = sessions.retain(sessionId, { source: 'botsPanelChat', facets: { conversation: true } })
    } catch (error: unknown) {
      setState({ error: error instanceof Error ? error.message : String(error) })
      return
    }
    setState({ reference })
    return () => {
      try {
        reference?.release()
      } catch {
        // Releasing an already-released reference is a no-op.
      }
    }
  }, [sessions, botId, sessionId])
  return state
}

/**
 * Render the embedded Conversation for one Bot Home session.
 * @param props - Bot identity, Home session id, injected Session services, and close callback.
 * @returns the embedded chat surface (or an explicit degraded message).
 */
export function BotChatView({
  botId, botName, sessionId, sessions, SessionProvider, renderSlot, onClose, t, header,
}: BotChatViewProps): ReactNode {
  const { reference, error } = useRetainedSession(sessions, botId, sessionId)
  const canEmbed = reference !== undefined && SessionProvider !== undefined && renderSlot !== undefined
  return (
    <section className={css.chatView} data-dsh-bots-chat={botId} data-chat-session={sessionId} aria-label={t('bots.chat.title')} data-chat-state={error !== undefined ? 'error' : canEmbed ? 'ready' : 'loading'}>
      {header !== undefined ? header : (
        <header className={css.chatHead}>
          <button
            type="button"
            className={css.chatBack}
            data-dsh-bots-chat-back=""
            onClick={onClose}
          >
            ← {t('bots.chat.back')}
          </button>
          <span className={css.chatTitle} data-dsh-bots-chat-title="">
            {botName === undefined ? t('bots.chat.title') : t('bots.chat.titleFor', { name: botName })}
          </span>
        </header>
      )}
      <div className={css.chatBody} data-dsh-bots-chat-body="" data-chat-error={error}>
        {error !== undefined ? (
          <p className={css.chatError} role="alert" data-dsh-bots-chat-error={error}>{t('bots.chatUnavailable')}</p>
        ) : canEmbed ? (
          <SessionProvider session={reference}>
            {renderSlot('dsh-bots.chat', {})}
          </SessionProvider>
        ) : (
          <p className={css.chatLoading} role="status" data-dsh-bots-chat-loading="">{t('bots.chat.loading')}</p>
        )}
      </div>
    </section>
  )
}

/** Derived state of the embedded chat host for the panel's loading/degraded notices. */
export function chatHostStateOf(options: {
  readonly sessions?: SessionsLike
  readonly SessionProvider?: unknown
  readonly renderSlot?: unknown
}): 'ready' | 'loading' | 'unavailable' {
  if (options.sessions === undefined || typeof options.sessions.retain !== 'function') return 'unavailable'
  if (options.SessionProvider === undefined || options.renderSlot === undefined) return 'loading'
  return 'ready'
}
