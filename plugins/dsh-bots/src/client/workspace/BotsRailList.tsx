/**
 * Bots right-column list (R6): the `sidebar.rail.list` keyed entry for the
 * `dsh-bots` rail item of the two-column sidebar fork.
 *
 * Shows the Bot list (search, needs-you badge, open Home chat, open Bots panel
 * for settings), a create button that opens the official-Modal dialog on the
 * Bots panel, and a compact channel-mapping summary with a jump into the
 * official `agent-channels` panel. Every value comes from the Host snapshot;
 * loading / error / empty states never fabricate rows.
 */
import { useMemo, useState } from 'react'
import { IconPlusOutlineRegular, IconSearchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { BotSummaryDto } from '../../shared/remote-types.ts'
import type { BotsStoreState } from '../bots-store.ts'
import { deriveVisibleBots, deriveNeedsYouTotal } from '../ui-store.ts'
import type { BotsRailListProps } from '../client-types.ts'
import { BotRow } from './BotsList.tsx'
import { CreateBotDialog } from './CreateBotDialog.tsx'
import css from './BotsWorkspace.module.css'

/** Render the Bots list column for the `dsh-bots` rail entry. */
export function BotsRailList({
  useBots, t, createBot, refreshBots, openBotChat, openBoard, openAgentChannels,
}: BotsRailListProps) {
  const state: BotsStoreState = useBots(snapshot => snapshot)
  const [query, setQuery] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const now = Math.max(state.updatedAt ?? Date.now(), Date.now())
  const bots = state.snapshot?.bots ?? []
  const visible = useMemo(() => deriveVisibleBots(bots, query), [bots, query])
  const needsYou = deriveNeedsYouTotal(visible)

  const onOpenChat = (bot: BotSummaryDto): void => { void openBotChat(bot) }
  const onOpenSettings = (): void => { openBoard?.() }

  return (
    <div className={css.railList} data-dsh-bots-rail-list="" data-state={state.status}>
      <header className={css.listHead}>
        <div className={css.listHeadRow}>
          <span className={css.title} data-rail-list-title="">{t('bots.title')}</span>
          <button
            type="button"
            className={`${css.button} ${css.buttonPrimary}`}
            aria-label={t('bots.create')}
            title={t('bots.create')}
            data-dsh-bots-rail-create=""
            onClick={() => { setCreateOpen(true) }}
          >
            <IconPlusOutlineRegular size={13} />
          </button>
        </div>
        <div className={css.searchBox} role="search">
          <span className={css.searchIcon} aria-hidden="true"><IconSearchOutlineRegular size={13} /></span>
          <input
            className={css.searchInput}
            data-dsh-bots-rail-search=""
            type="text"
            value={query}
            placeholder={t('bots.search')}
            aria-label={t('bots.search')}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => { setQuery(event.target.value) }}
          />
        </div>
      </header>

      {state.status === 'unavailable' ? (
        <div className={`${css.state} ${css.stateError}`} role="alert" data-rail-state="unavailable">
          <span className={css.stateText}>{t('board.unavailable')}</span>
          <button type="button" className={css.retry} onClick={refreshBots}>{t('bots.retry')}</button>
        </div>
      ) : (state.status === 'loading' || state.status === 'idle') && bots.length === 0 ? (
        <div className={css.state} role="status" data-rail-state="loading">
          <span className={css.spinner} aria-hidden="true" />
          <span>{t('bots.loading')}</span>
        </div>
      ) : state.error !== undefined && bots.length === 0 ? (
        <div className={`${css.state} ${css.stateError}`} role="alert" data-rail-state="error">
          <span className={css.stateText}>{t('bots.error')}<span className={css.stateCode}> {state.error}</span></span>
          <button type="button" className={css.retry} onClick={refreshBots}>{t('bots.retry')}</button>
        </div>
      ) : visible.length === 0 ? (
        <div className={css.state} role="status" data-rail-state="empty">
          <span className={css.stateText}>{t('bots.empty')}</span>
          <span className={css.muted}>{t('bots.emptyHint')}</span>
        </div>
      ) : (
        <>
          {needsYou > 0 && (
            <p className={css.muted} data-rail-needs-you={needsYou}>{t('notify.needsYou', { count: needsYou })}</p>
          )}
          <ul className={css.listItems} role="list" data-bots-list="">
            {visible.map(bot => (
              <BotRow
                key={bot.id}
                bot={bot}
                selected={false}
                now={now}
                t={t}
                onSelect={onOpenSettings}
                onOpenChat={onOpenChat}
                onOpenSettings={onOpenSettings}
              />
            ))}
          </ul>
        </>
      )}

      {(state.channelLinks ?? []).length > 0 && (
        <div className={css.linkHead} data-rail-channel-summary="">
          <span className={css.muted}>
            {t('channelLinks.summary', { count: (state.channelLinks ?? []).length })}
          </span>
          {openAgentChannels !== undefined && (
            <button type="button" className={css.headBtn} data-rail-open-agent-channels="" onClick={openAgentChannels}>
              {t('channelLinks.openAgentChannels')}
            </button>
          )}
        </div>
      )}

      {createOpen && (
        <CreateBotDialog
          t={t}
          onSubmit={createBot}
          onClose={() => { setCreateOpen(false) }}
          onCreated={() => { setCreateOpen(false); refreshBots() }}
        />
      )}
    </div>
  )
}
