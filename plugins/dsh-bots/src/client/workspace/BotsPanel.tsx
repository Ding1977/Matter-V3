/**
 * Bots main panel (R2, R5): hosts the searchable Bot list and the selected Bot
 * detail inline, plus the read-only `ChannelLinkTab` (room↔Agent Channel
 * mapping with a jump into `agent-channels`). Contains no board or Activity
 * tabs — task/board surfaces live in Matter, group chat lives in Agent Channel.
 */
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { ArchiveBotRequestDto, BotDetailDto, BotSummaryDto, RestoreBotRequestDto, UpdateBotRequestDto } from '../../shared/remote-types.ts'
import type { BotsStoreState, RemoteOutcome } from '../bots-store.ts'
import type { BotsUiStore } from '../ui-store.ts'
import { deriveSelectedBot, deriveVisibleBots } from '../ui-store.ts'
import type { HostObservable, SelectorHook } from '../client-types.ts'
import type { Translate } from '../model.ts'
import { BotsList } from './BotsList.tsx'
import { BotDetailDialog } from './BotDetail.tsx'
import { BotChatView, type SessionProviderLike } from './BotChatView.tsx'
import { ChannelLinkTab } from './ChannelLinkTab.tsx'
import { CreateBotDialog } from './CreateBotDialog.tsx'
import type { SessionsLike } from '../bot-chat-types.ts'
import css from './BotsWorkspace.module.css'
import type { CreateBotResult } from '../client-types.ts'

/** Injected Remote-backed callbacks and observables for the Bots panel. */
export interface BotsPanelInjected {
  readonly loadBotDetail: (botId: string) => Promise<RemoteOutcome<BotDetailDto>>
  readonly saveBot: (request: UpdateBotRequestDto) => Promise<RemoteOutcome<BotDetailDto>>
  readonly createBot: (name: string, folder?: string) => Promise<CreateBotResult>
  readonly ensureHomeSession: (botId: string) => Promise<RemoteOutcome<BotDetailDto>>
  readonly archiveBot: (request: ArchiveBotRequestDto) => Promise<RemoteOutcome<BotDetailDto>>
  readonly restoreBot: (request: RestoreBotRequestDto) => Promise<RemoteOutcome<BotDetailDto>>
  readonly refreshBots: () => void
  readonly openSession: (sessionId: string) => void
  readonly openBotChat: (bot: BotSummaryDto) => Promise<{ readonly ok: true; readonly sessionId?: string } | { readonly ok: false; readonly reason: 'missing' | 'failed' }>
  /** Retain/release Session references for the embedded Home conversation. */
  readonly sessions?: SessionsLike
  /** Renderer-provided `SessionProvider` seat for the embedded conversation. */
  readonly SessionProvider?: SessionProviderLike
  /** Renderer-provided `renderSlot` seat for the session-scoped `dsh-bots.chat` slot. */
  readonly renderSlot?: (key: string, owner: Record<string, unknown>) => ReactNode
  /** Jump into the official `@matter/ui-agent-channel` panel (`agent-channels`). */
  readonly openAgentChannels?: () => void
  /** Re-read the read-only channel mapping (`listChannelLinks`). */
  readonly refreshChannelLinks?: () => void
  readonly ui: BotsUiStore
  readonly hooks: {
    readonly bots: HostObservable<BotsStoreState>
  }
}

/** Full props: locale, selector hook, and injected callbacks. */
export interface BotsPanelProps extends BotsPanelInjected {
  readonly useBots: SelectorHook<BotsStoreState>
  readonly t: Translate
}

/** Render the Bots workspace: list + inline detail with create dialog. */
export function BotsPanel({
  loadBotDetail, saveBot, createBot, ensureHomeSession, archiveBot, restoreBot, refreshBots, openSession,
  openBotChat, openAgentChannels, refreshChannelLinks, sessions, SessionProvider, renderSlot, ui, useBots, t,
}: BotsPanelProps) {
  const state = useBots(snapshot => snapshot)
  const uiState = useSyncExternalStore(ui.subscribe, ui.getSnapshot, ui.getSnapshot)
  const [toast, setToast] = useState<{ readonly seq: number; readonly text: string; readonly tone: 'success' | 'warning' | 'error' } | undefined>(undefined)
  const [toastSeq, setToastSeq] = useState(0)
  useEffect(() => {
    if (toast === undefined) return
    const timer = setTimeout(() => { setToast(undefined) }, 3200)
    return () => { clearTimeout(timer) }
  }, [toastSeq])
  const now = Math.max(state.updatedAt ?? Date.now(), Date.now())
  const bots = state.snapshot?.bots ?? []
  const visible = useMemo(() => deriveVisibleBots(bots, uiState.query), [bots, uiState.query])
  const selected = deriveSelectedBot(bots, uiState.selectedBotId)

  const showToast = (text: string, tone: 'success' | 'warning' | 'error' = 'success'): void => {
    setToastSeq(seq => {
      const next = seq + 1
      setToast({ seq: next, text, tone })
      return next
    })
  }

  // Bot main chat opens inside the Bots panel (embedded Conversation), never
  // in the Session area: the Home session carries `origin: 'side'` and is
  // hidden from the user Session list. Ensure the Home session first when the
  // Bot has none yet, then show the embedded conversation for its id.
  const onOpenChat = (bot: BotSummaryDto): void => {
    void openBotChat(bot).then((result) => {
      if (result.ok) {
        if (result.sessionId !== undefined && result.sessionId !== '') ui.openChat(bot.id, result.sessionId)
        return
      }
      showToast(result.reason === 'missing' ? t('bots.chatMissing') : t('bots.chatOpenFailed'), 'error')
    })
  }

  // The detail's "open Home session" action opens the embedded conversation for
  // the current Home (legacy read-only Home still opens through the Session
  // opener as a read-only record).
  const onOpenDetailSession = (sessionId: string): void => {
    if (selected !== undefined && sessionId === selected.homeSessionId) {
      onOpenChat(selected)
      return
    }
    openSession(sessionId)
  }

  const chatBot = uiState.chat === undefined ? undefined : bots.find(bot => bot.id === uiState.chat?.botId)

  const closeDetail = (): void => {
    ui.selectBot(undefined)
  }

  return (
    <div className={css.panel} data-dsh-bots-panel="" data-panel-id="dsh-bots">
      <nav className={css.panelTabs} role="tablist" aria-label={t('bots.tabs')} data-bots-tabs="">
        <button
          type="button"
          role="tab"
          className={[css.panelTab, uiState.tab === 'bots' ? css.panelTabActive : ''].filter(Boolean).join(' ')}
          data-bots-tab="bots"
          aria-selected={uiState.tab === 'bots'}
          onClick={() => { ui.setTab('bots') }}
        >
          {t('bots.tab.bots')}
        </button>
        <button
          type="button"
          role="tab"
          className={[css.panelTab, uiState.tab === 'channelLinks' ? css.panelTabActive : ''].filter(Boolean).join(' ')}
          data-bots-tab="channelLinks"
          aria-selected={uiState.tab === 'channelLinks'}
          onClick={() => { ui.setTab('channelLinks') }}
        >
          {t('bots.tab.channelLinks')}
        </button>
      </nav>
      {uiState.tab === 'channelLinks' ? (
        <div className={css.panelChannelLinks} data-bots-tab-panel="channelLinks">
          <ChannelLinkTab
            state={state}
            t={t}
            {...(openAgentChannels === undefined ? {} : { openAgentChannels })}
            {...(refreshChannelLinks === undefined ? {} : { onRefresh: refreshChannelLinks })}
          />
        </div>
      ) : uiState.chat !== undefined ? (
        <BotChatView
          key={`${uiState.chat.botId}:${uiState.chat.sessionId}`}
          botId={uiState.chat.botId}
          {...(chatBot === undefined ? {} : { botName: chatBot.name })}
          sessionId={uiState.chat.sessionId}
          {...(sessions === undefined ? {} : { sessions })}
          {...(SessionProvider === undefined ? {} : { SessionProvider })}
          {...(renderSlot === undefined ? {} : { renderSlot })}
          onClose={() => { ui.closeChat() }}
          t={t}
        />
      ) : (
      <div className={[css.layout, selected !== undefined ? css.layoutHasDetail : ''].filter(Boolean).join(' ')}>
        <BotsList
          bots={visible}
          ui={uiState}
          status={state.status}
          {...(state.error === undefined ? {} : { error: state.error })}
          refreshing={state.refreshing}
          {...(state.updatedAt === undefined ? {} : { updatedAt: state.updatedAt })}
          now={now}
          t={t}
          onQuery={query => ui.setQuery(query)}
          onSelect={botId => ui.selectBot(botId)}
          onCreate={() => ui.setCreateOpen(true)}
          onRefresh={refreshBots}
          onOpenChat={onOpenChat}
          onOpenSettings={botId => ui.selectBot(botId)}
        />
        {selected !== undefined && (
          <section className={css.detail} data-bots-panel-detail={selected.id} aria-label={t('bot.detail.title')}>
            <BotDetailDialog
              key={selected.id}
              botId={selected.id}
              t={t}
              mode="inline"
              loadBotDetail={loadBotDetail}
              saveBot={saveBot}
              onClose={closeDetail}
              onChanged={refreshBots}
              onToast={showToast}
              onOpenSession={onOpenDetailSession}
              onEnsureHome={ensureHomeSession}
              onArchive={archiveBot}
              onRestore={restoreBot}
            />
          </section>
        )}
      </div>
      )}
      {uiState.createOpen && (
        <CreateBotDialog
          t={t}
          onSubmit={createBot}
          onClose={() => ui.setCreateOpen(false)}
          onCreated={(name) => {
            ui.setCreateOpen(false)
            showToast(t('bots.created', { name }), 'success')
            refreshBots()
          }}
        />
      )}
      {toast !== undefined && (
        <div
          key={toast.seq}
          data-dsh-bots-toast=""
          className={css.toast}
          role={toast.tone === 'error' ? 'alert' : 'status'}
          data-toast-seq={toast.seq}
        >
          {toast.text}
        </div>
      )}
    </div>
  )
}
