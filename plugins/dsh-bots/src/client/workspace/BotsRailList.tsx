/**
 * Bots right-column list (item 164 ②): the `sidebar.rail.list` keyed entry for
 * the `dsh-bots` rail item.
 *
 * Whole-row click opens that Bot's chat in the main column; each row keeps
 * one 「⋯」 button opening the shared `BotRowMenu`. Above the list: the create
 * button and search; when there is work, a summary bar with 「在跑 N」 and
 * 「等我拍板 N」 counters (clicking opens the matching main-column panel). Every
 * value comes from the Host snapshot / secondary issue states; loading /
 * error / empty states never fabricate rows.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { BotsUiState } from '../ui-store.ts'
import { BOTS_UI_INITIAL } from '../ui-store.ts'

const noopSubscribe = (): (() => void) => () => {}
function uiSnapshotStatic(selectedBotId: string | undefined): BotsUiState {
  return selectedBotId === undefined ? BOTS_UI_INITIAL : { ...BOTS_UI_INITIAL, selectedBotId }
}
import {
  IconEllipsisOutlineRegular, IconPlusOutlineRegular, IconSearchOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { BotSummaryDto } from '../../shared/remote-types.ts'
import type { BotsStoreState } from '../bots-store.ts'
import { deriveVisibleBots, deriveIssueStateCounts, deriveSelectedBot, type BotsPanelView } from '../ui-store.ts'
import { BOTS_TOAST_AUTO_DISMISS_MS } from '../model.ts'
import type { BotsRailListProps } from '../client-types.ts'
import { archivedBotIds, markBotArchived } from '../archive-state.ts'
import { BotRow } from './BotsList.tsx'
import { BotRowMenu } from './BotRowMenu.tsx'
import { CreateBotDialog } from './CreateBotDialog.tsx'
import css from './BotsWorkspace.module.css'

/** Render the Bots list column for the `dsh-bots` rail entry. */
export function BotsRailList({
  useBots, t, createBot, refreshBots, openBotChat, openBotSettings, openAgentChannels, openPanel,
  archiveBot, selectedBotId, onOpenChannelLinks, ui,
}: BotsRailListProps) {
  const state: BotsStoreState = useBots(snapshot => snapshot)
  const [query, setQuery] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [archiving, setArchiving] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<{ readonly seq: number; readonly text: string; readonly tone: 'success' | 'error' } | undefined>(undefined)
  const noticeSeqRef = useRef(0)
  const [archiveSeq, setArchiveSeq] = useState(0)
  useEffect(() => {
    if (notice === undefined) return
    const timer = setTimeout(() => { setNotice(undefined) }, BOTS_TOAST_AUTO_DISMISS_MS)
    return () => { clearTimeout(timer) }
  }, [notice?.seq])
  const now = Math.max(state.updatedAt ?? Date.now(), Date.now())
  const allBots = state.snapshot?.bots ?? []
  const archived = archivedBotIds()
  const bots = useMemo(() => allBots.filter(bot => !archived.has(bot.id)), [allBots, archiveSeq, archiving])
  const visible = useMemo(() => deriveVisibleBots(bots, query), [bots, query])
  // Always call the store hook (rules of hooks); fall back to the injected props when no shared store exists.
  const uiSnapshot = useSyncExternalStore(
    ui?.subscribe ?? noopSubscribe,
    ui?.getSnapshot ?? (() => uiSnapshotStatic(selectedBotId)),
    ui?.getSnapshot ?? (() => uiSnapshotStatic(selectedBotId)),
  )
  const storeSelected = ui === undefined ? selectedBotId : uiSnapshot.selectedBotId
  const selected = deriveSelectedBot(bots, storeSelected)
  const counts = useMemo(() => deriveIssueStateCounts(state.issueStates ?? []), [state.issueStates])
  const sorted = visible

  const showNotice = (text: string, tone: 'success' | 'error'): void => {
    noticeSeqRef.current += 1
    setNotice({ seq: noticeSeqRef.current, text, tone })
  }

  const doArchive = async (bot: BotSummaryDto): Promise<void> => {
    setArchiving(bot.id)
    let result: { readonly ok: boolean; readonly code?: string }
    try {
      result = archiveBot === undefined
        ? { ok: false, code: 'remote-unavailable' }
        : await archiveBot(bot.id)
    } catch (error: unknown) {
      result = { ok: false, code: error instanceof Error ? error.message : 'failed' }
    }
    if (result.ok) {
      markBotArchived(bot.id)
      setArchiveSeq(seq => seq + 1)
      showNotice(t('bots.archived', { name: bot.name }), 'success')
    } else {
      showNotice(t('bots.menu.archiveFailed', { code: result.code ?? 'load-failed' }), 'error')
    }
    setArchiving(undefined)
    refreshBots()
  }

  const openBotMenuAction = (bot: BotSummaryDto, action: 'settings' | 'channelLinks' | 'archive'): void => {
    if (action === 'settings') {
      openBotSettings(bot.id)
      return
    }
    if (action === 'channelLinks') {
      onOpenChannelLinks?.()
      return
    }
    void doArchive(bot)
  }

  return (
    <div className={css.railList} data-dsh-bots-rail-list="" data-state={state.status}>
      <header className={css.listHead}>
        <div className={`${css.listHeadRow} ${css.railHeadRow}`}>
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
          <span className={css.stateText}>{t('bots.unavailable')}</span>
          <button type="button" className={css.retry} onClick={refreshBots}>{t('bots.retry')}</button>
        </div>
      ) : (state.status === 'loading' || state.status === 'idle') && allBots.length === 0 ? (
        <div className={css.state} role="status" data-rail-state="loading">
          <span className={css.spinner} aria-hidden="true" />
          <span>{t('bots.loading')}</span>
        </div>
      ) : state.error !== undefined && allBots.length === 0 ? (
        <div className={`${css.state} ${css.stateError}`} role="alert" data-rail-state="error">
          <span className={css.stateText}>{t('bots.error')}<span className={css.stateCode}> {state.error}</span></span>
          <button type="button" className={css.retry} onClick={refreshBots}>{t('bots.retry')}</button>
        </div>
      ) : (
        <>
          {(counts.running > 0 || counts.needsYou > 0) && (
            <div className={css.summaryBar} role="status" data-bots-summary="">
              {counts.running > 0 && (
                <button
                  type="button"
                  className={css.summaryBtn}
                  data-summary-running={counts.running}
                  onClick={() => { openPanel?.('running' satisfies BotsPanelView) }}
                >
                  <span className={css.summaryDot} aria-hidden="true" />
                  {t('bots.summary.running', { count: counts.running })}
                </button>
              )}
              {counts.needsYou > 0 && (
                <button
                  type="button"
                  className={`${css.summaryBtn} ${css.summaryBtnNeedsYou}`}
                  data-summary-needs-you={counts.needsYou}
                  onClick={() => { openPanel?.('needsYou' satisfies BotsPanelView) }}
                >
                  {t('bots.summary.needsYou', { count: counts.needsYou })}
                </button>
              )}
            </div>
          )}
          {visible.length === 0 ? (
            query.trim() !== '' ? (
              <div className={css.state} role="status" data-rail-state="no-results">
                <span className={css.stateText}>{t('bots.noResults')}</span>
              </div>
            ) : (
              <div className={css.state} role="status" data-rail-state="empty">
                <span className={css.stateText}>{t('bots.empty')}</span>
                <span className={css.muted}>{t('bots.emptyHint')}</span>
              </div>
            )
          ) : (
            <ul className={css.listItems} role="list" data-bots-list="">
              {sorted.map(bot => (
                <BotRow
                  key={bot.id}
                  bot={bot}
                  selected={selected?.id === bot.id}
                  now={now}
                  t={t}
                  onSelect={botId => { void openBotChat(bots.find(item => item.id === botId) ?? bot) }}
                  menu={(props) => (
                    <BotRowMenu
                      botId={bot.id}
                      botName={bot.name}
                      t={t}
                      onClose={() => {}}
                      onAction={(action) => { openBotMenuAction(bot, action) }}
                      trigger={({ onClick, open, menuId, ref }) => (
                        <button
                          ref={ref}
                          type="button"
                          className={css.rowMenuBtn}
                          data-dsh-bots-row-menu={bot.id}
                          aria-label={t('bots.row.menu', { name: bot.name })}
                          aria-haspopup="menu"
                          aria-expanded={open}
                          aria-controls={open ? menuId : undefined}
                          title={t('bots.row.menuLabel')}
                          onClick={(event) => { event.stopPropagation(); onClick() }}
                          onKeyDown={(event) => { event.stopPropagation() }}
                        >
                          <IconEllipsisOutlineRegular size={14} />
                        </button>
                      )}
                    />
                  )}
                />
              ))}
            </ul>
          )}
        </>
      )}

      {(state.channelLinks ?? []).length > 0 && (
        <div className={css.linkHead} data-rail-channel-summary="">
          <button
            type="button"
            className={css.linkSummaryBtn}
            data-rail-channel-summary-open=""
            onClick={() => { onOpenChannelLinks?.() }}
          >
            {t('channelLinks.summary', { count: (state.channelLinks ?? []).length })} →
          </button>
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
          onCreated={(name, result) => {
            setCreateOpen(false)
            showNotice(t('bots.created', { name }), 'success')
            refreshBots()
            if (result.bot !== undefined) void openBotChat(result.bot)
          }}
        />
      )}
      {notice !== undefined && (
        <div
          key={notice.seq}
          className={css.toast}
          role={notice.tone === 'error' ? 'alert' : 'status'}
          data-dsh-bots-rail-toast=""
        >
          {notice.text}
        </div>
      )}
    </div>
  )
}
