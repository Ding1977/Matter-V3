/**
 * R5 channel mapping overlay for the Bots workspace (item 164 ②: opened from
 * the 「⋯」 menu instead of a panel tab).
 *
 * Reads the room↔Agent Channel mapping from the owner-only
 * `dshBots/listChannelLinks` Remote (through the Bots store) and renders a
 * read-only table: room name/id, mapped Matter channel (`CHN-n`, or a local
 * unmapped state), room policy, and a jump action into the official
 * `@matter/ui-agent-channel` panel (`agent-channels`). Includes an explicit
 * close button, Escape, and mask click; focus returns to the opener.
 */
import { useEffect, useRef } from 'react'
import type { ChannelLinkDto } from '../../shared/remote-types.ts'
import type { BotsStoreState } from '../bots-store.ts'
import type { Translate } from '../model.ts'
import css from './BotsWorkspace.module.css'

/** Props for the read-only channel mapping surface. */
export interface ChannelLinkTabProps {
  /** Current Bots store snapshot (the owning panel reads it through its host observable). */
  readonly state: BotsStoreState
  readonly t: Translate
  /** Jump into the official Agent Channel panel when it is registered. */
  readonly openAgentChannels?: () => void
  /** Force a fresh `listChannelLinks` read (optional). */
  readonly onRefresh?: () => void
  /** Close the overlay (present in overlay mode). */
  readonly onClose?: () => void
}

/** Pure derived status of the mapping table (empty when ready with zero rows). */
export function channelLinksStateOf(state: BotsStoreState): 'loading' | 'empty' | 'ready' | 'error' | 'unavailable' {
  const status = state.channelLinksStatus ?? 'idle'
  if (status === 'loading' || status === 'idle') return 'loading'
  if (status === 'unavailable') return 'unavailable'
  if (status === 'error') return 'error'
  return (state.channelLinks ?? []).length === 0 ? 'empty' : 'ready'
}

/** Render the read-only room↔channel mapping table. */
export function ChannelLinkTab({ state, t, openAgentChannels, onRefresh, onClose }: ChannelLinkTabProps) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (onClose === undefined) return
    const node = rootRef.current
    node?.querySelector<HTMLElement>('[data-channel-links-close]')?.focus()
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeRef.current?.()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [onClose])

  const view = channelLinksStateOf(state)

  if (view === 'loading') {
    return (
      <section className={css.linkTab} data-dsh-bots-channel-links="" data-state="loading">
        <p role="status" className={css.muted}>{t('channelLinks.loading')}</p>
      </section>
    )
  }
  if (view === 'unavailable' || view === 'error') {
    return (
      <section className={css.linkTab} data-dsh-bots-channel-links="" data-state={view}>
        <p role="alert" className={css.muted}>
          {view === 'unavailable' ? t('channelLinks.unavailable') : t('channelLinks.error')}
        </p>
        {onRefresh !== undefined && (
          <button type="button" className={css.headBtn} data-channel-links-retry="" onClick={onRefresh}>
            {t('channelLinks.retry')}
          </button>
        )}
      </section>
    )
  }
  if (view === 'empty') {
    return (
      <section className={css.linkTab} data-dsh-bots-channel-links="" data-state="empty">
        <p role="status" className={css.muted}>{t('channelLinks.empty')}</p>
        <p className={css.muted}>{t('channelLinks.emptyHint')}</p>
        {openAgentChannels !== undefined && (
          <button type="button" className={css.headBtn} data-channel-links-open="" onClick={openAgentChannels}>
            {t('channelLinks.openAgentChannels')}
          </button>
        )}
      </section>
    )
  }

  const rows: readonly ChannelLinkDto[] = state.channelLinks ?? []
  return (
    <section ref={rootRef} className={css.linkTab} data-dsh-bots-channel-links="" data-state="ready" role={onClose === undefined ? undefined : 'dialog'} aria-modal={onClose === undefined ? undefined : 'true'} aria-label={t('bots.channelLinks.title')}>
      <header className={css.linkHead}>
        <h2 className={css.viewTitle}>{t('bots.channelLinks.title')}</h2>
        <div className={css.linkHeadActions}>
          {openAgentChannels !== undefined && (
            <button type="button" className={css.headBtn} data-channel-links-open="" onClick={openAgentChannels}>
              {t('channelLinks.openAgentChannels')}
            </button>
          )}
          {onRefresh !== undefined && (
            <button type="button" className={css.headBtn} data-channel-links-refresh="" onClick={onRefresh}>
              {t('channelLinks.retry')}
            </button>
          )}
          {onClose !== undefined && (
            <button
              type="button"
              className={css.iconBtn}
              data-channel-links-close=""
              aria-label={t('bots.channelLinks.close')}
              onClick={onClose}
            >
              ✕
            </button>
          )}
        </div>
      </header>
      <p className={css.muted}>{t('channelLinks.subtitle')}</p>
      <table className={css.linkTable} aria-label={t('channelLinks.title')}>
        <thead>
          <tr>
            <th scope="col">{t('channelLinks.colRoom')}</th>
            <th scope="col">{t('channelLinks.colChannel')}</th>
            <th scope="col">{t('channelLinks.colPolicy')}</th>
            <th scope="col">{t('channelLinks.colMembers')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.roomId} data-channel-link-row={row.roomId}>
              <td>
                <span className={css.linkName}>{row.name}</span>
                <code className={css.linkId}>{row.roomId}</code>
              </td>
              <td>
                {row.channelId === undefined
                  ? <span className={css.muted} data-channel-link-unmapped="">{t('channelLinks.unmapped')}</span>
                  : <code className={css.linkChannel} data-channel-link-channel={row.channelId}>{row.channelId}</code>}
              </td>
              <td>
                {t('channelLinks.policy', {
                  replyMode: row.replyMode === 'all' ? t('channelLinks.replyAll') : t('channelLinks.replyMentions'),
                  depth: row.maxRequestDepth,
                })}
              </td>
              <td>{row.memberBotIds.length === 0 ? t('channelLinks.noMembers') : row.memberBotIds.join(', ')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
