/**
 * R5 channel mapping tab for the Bots workspace.
 *
 * Reads the room↔Agent Channel mapping from the owner-only
 * `dshBots/listChannelLinks` Remote (through the Bots store) and renders a
 * read-only table: room name/id, mapped Matter channel (`CHN-n`, or a local
 * unmapped state), room policy, and a jump action into the official
 * `@matter/ui-agent-channel` panel (`agent-channels`). Group chat, messages,
 * requests, approvals and usage live in Agent Channel and its native panel;
 * this tab never stores or renders them.
 */
import type { ChannelLinkDto } from '../../shared/remote-types.ts'
import type { BotsStoreState } from '../bots-store.ts'
import type { Translate } from '../model.ts'
import css from './BotsWorkspace.module.css'

/** Props for the read-only channel mapping tab. */
export interface ChannelLinkTabProps {
  /** Current Bots store snapshot (the owning panel reads it through its host observable). */
  readonly state: BotsStoreState
  readonly t: Translate
  /** Jump into the official Agent Channel panel when it is registered. */
  readonly openAgentChannels?: () => void
  /** Force a fresh `listChannelLinks` read (optional). */
  readonly onRefresh?: () => void
}

/** Pure derived status of the mapping table (empty when ready with zero rows). */
export function channelLinksStateOf(state: BotsStoreState): 'loading' | 'empty' | 'ready' | 'error' | 'unavailable' {
  const status = state.channelLinksStatus ?? 'idle'
  if (status === 'loading' || status === 'idle') return 'loading'
  if (status === 'unavailable') return 'unavailable'
  if (status === 'error') return 'error'
  return (state.channelLinks ?? []).length === 0 ? 'empty' : 'ready'
}

/** Read-only room↔channel mapping renderer. */
export function ChannelLinkTab({ state, t, openAgentChannels, onRefresh }: ChannelLinkTabProps) {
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
    <section className={css.linkTab} data-dsh-bots-channel-links="" data-state="ready">
      <header className={css.linkHead}>
        <p className={css.muted}>{t('channelLinks.subtitle')}</p>
        {openAgentChannels !== undefined && (
          <button type="button" className={css.headBtn} data-channel-links-open="" onClick={openAgentChannels}>
            {t('channelLinks.openAgentChannels')}
          </button>
        )}
      </header>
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
