/**
 * Bots main column (item 164 ②, spec §3): the selected Bot's Home chat with a
 * 44px header (avatar, name, status badges, ⋯), the 「等我拍板」 panel, and the
 * 「在跑」 panel as three view states. Settings open as a right-side drawer
 * and the channel mapping as an overlay, both from the ⋯ menu. With no Bot
 * at all the main column shows the 「还没有 Bot」 empty state with a primary
 * 「新建 Bot」 button. The chat stays mounted while a panel is shown so the
 * draft and scroll position survive returning.
 */
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  IconEllipsisOutlineRegular, IconPlusOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  AnswerAskRequestDto, AnswerAskResultDto, ArchiveBotRequestDto, BotDetailDto, BotSummaryDto,
  RestoreBotRequestDto, UpdateBotRequestDto,
} from '../../shared/remote-types.ts'
import type { BotsStoreState, RemoteOutcome } from '../bots-store.ts'
import type { BotsUiStore } from '../ui-store.ts'
import { deriveIssueStateCounts, deriveNeedsYouItems, deriveRunningItems, deriveSelectedBot, type BotsPanelView } from '../ui-store.ts'
import { safeCssColor } from '../model.ts'
import type { SelectorHook } from '../client-types.ts'
import type { SessionProviderLike, SessionsLike } from '../bot-chat-types.ts'
import { avatarImageSrc, avatarInitial, avatarTone, type Translate } from '../model.ts'
import { archivedBotIds, markBotArchived } from '../archive-state.ts'
import { BotChatView, chatHostStateOf } from './BotChatView.tsx'
import { BotDetailDialog } from './BotDetail.tsx'
import { BotRowMenu, type BotMenuAction } from './BotRowMenu.tsx'
import { ChannelLinkTab } from './ChannelLinkTab.tsx'
import { CreateBotDialog } from './CreateBotDialog.tsx'
import { NeedsYouPanel } from './NeedsYouPanel.tsx'
import { RunningPanel } from './RunningPanel.tsx'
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
  readonly refreshIssueStates?: () => void
  readonly answerAsk?: (request: AnswerAskRequestDto) => Promise<RemoteOutcome<AnswerAskResultDto>>
  readonly openSession: (sessionId: string) => void
  /** Open one Bot's chat: ensure its Home session, select it, and show the chat view. */
  readonly openBotChat: (bot: BotSummaryDto) => Promise<{ readonly ok: true; readonly sessionId?: string } | { readonly ok: false; readonly reason: 'missing' | 'failed' }>
  /** Retain/release Session references for the embedded Home conversation. */
  readonly sessions?: SessionsLike
  /** Renderer-provided `SessionProvider` seat for the embedded conversation. */
  readonly SessionProvider?: SessionProviderLike
  /** Renderer-provided `renderSlot` seat for the session-scoped `dsh-bots.chat` slot. */
  readonly renderSlot?: (key: string, owner: Record<string, unknown>) => ReactNode
  /** Jump into the official `@matter/ui-agent-channel` panel (`agent-channels`). */
  readonly openAgentChannels?: () => void
  /** Deep-link into the Matter issues panel for one issue (sets `?issue=`). */
  readonly openIssue?: (issueId: string) => void
  /** Re-read the read-only channel mapping (`listChannelLinks`). */
  readonly refreshChannelLinks?: () => void
  readonly ui: BotsUiStore
  readonly hooks: {
    readonly bots: {
      getSnapshot(): BotsStoreState
      subscribe(listener: () => void): () => void
    }
  }
}

/** Full props: locale, selector hook, and injected callbacks. */
export interface BotsPanelProps extends BotsPanelInjected {
  readonly useBots: SelectorHook<BotsStoreState>
  readonly t: Translate
}

/** Re-exported for the panel's view switch (same union as the UI store). */
export type { BotsPanelView }

/** Render the Bots workspace main column: chat (default), needs-you, running. */
export function BotsPanel({
  loadBotDetail, saveBot, createBot, ensureHomeSession, archiveBot, restoreBot, refreshBots,
  refreshIssueStates, answerAsk, openSession, openBotChat, openAgentChannels, openIssue, refreshChannelLinks,
  sessions, SessionProvider, renderSlot, ui, useBots, t,
}: BotsPanelProps) {
  const state = useBots(snapshot => snapshot)
  const uiState = useSyncExternalStore(ui.subscribe, ui.getSnapshot, ui.getSnapshot)
  const [toast, setToast] = useState<{ readonly seq: number; readonly text: string; readonly tone: 'success' | 'warning' | 'error' } | undefined>(undefined)
  const [toastSeq, setToastSeq] = useState(0)
  const [chatSession, setChatSession] = useState<{ readonly botId: string; readonly sessionId: string } | undefined>(undefined)
  const [chatOpening, setChatOpening] = useState(false)
  const [chatError, setChatError] = useState<string | undefined>(undefined)
  useEffect(() => {
    if (toast === undefined) return
    const timer = setTimeout(() => { setToast(undefined) }, 3200)
    return () => { clearTimeout(timer) }
  }, [toastSeq])
  const showToast = (text: string, tone: 'success' | 'warning' | 'error' = 'success'): void => {
    setToastSeq(seq => {
      const next = seq + 1
      setToast({ seq: next, text, tone })
      return next
    })
  }

  const now = Math.max(state.updatedAt ?? Date.now(), Date.now())
  const archived = archivedBotIds()
  const bots = useMemo(
    () => (state.snapshot?.bots ?? []).filter(bot => !archived.has(bot.id)),
    [state.snapshot, archived],
  )
  const selected = deriveSelectedBot(bots, uiState.selectedBotId)
  const selectedCounts = useMemo(
    () => deriveIssueStateCounts((state.issueStates ?? []).filter(item => item.botId === selected?.id)),
    [state.issueStates, selected?.id],
  )
  const view = uiState.view

  // Escape on a panel returns to the chat; an open drawer/menu consumes its own Escape first.
  useEffect(() => {
    if (view === 'chat' || uiState.settingsBotId !== undefined || uiState.channelLinksOpen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('[role="menu"], [role="dialog"][aria-modal="true"]') !== null) return
      ui.setView('chat')
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [view, uiState.settingsBotId, uiState.channelLinksOpen, ui])

  // Remembered selection: if the stored Bot no longer exists, fall back to the first.
  useEffect(() => {
    if (bots.length === 0) return
    if (uiState.selectedBotId === undefined) {
      ui.selectBot(bots[0]!.id)
      return
    }
    if (selected !== undefined && selected.id !== uiState.selectedBotId) {
      ui.selectBot(selected.id)
    } else if (selected === undefined) {
      ui.selectBot(bots[0]!.id)
    }
  }, [bots, uiState.selectedBotId, selected, ui])

  // Keep the embedded chat in sync with the selected Bot: open its Home session on demand.
  const selectedHome = selected?.homeSessionId
  useEffect(() => {
    if (selected === undefined || view !== 'chat') return
    if (chatSession !== undefined && chatSession.botId === selected.id) return
    if (selectedHome === undefined || selectedHome === '') return
    setChatSession({ botId: selected.id, sessionId: selectedHome })
    setChatError(undefined)
  }, [selected, selectedHome, view, chatSession])

  const openChat = (bot: BotSummaryDto): void => {
    setChatOpening(true)
    setChatError(undefined)
    void openBotChat(bot).then((result) => {
      setChatOpening(false)
      if (result.ok) {
        const sessionId = result.sessionId ?? bot.homeSessionId
        if (sessionId !== undefined && sessionId !== '') setChatSession({ botId: bot.id, sessionId })
        ui.selectBot(bot.id)
        return
      }
      setChatError(result.reason === 'missing' ? t('bots.chatMissing') : t('bots.chatOpenFailed'))
    })
  }

  const onOpenBotChat = (bot: BotSummaryDto): void => {
    ui.setView('chat')
    ui.selectBot(bot.id)
    openChat(bot)
  }

  const onMenuAction = (bot: BotSummaryDto, action: BotMenuAction): void => {
    if (action === 'settings') {
      ui.openSettings(bot.id)
      return
    }
    if (action === 'channelLinks') {
      ui.setChannelLinksOpen(true)
      return
    }
    // Archive: confirm happened inside the menu; call the owner-only Remote.
    void archiveBot({ requestId: newRequestIdForArchive(), botId: bot.id }).then((outcome) => {
      if (outcome.ok) {
        markBotArchived(bot.id)
        if (chatSession?.botId === bot.id) setChatSession(undefined)
        showToast(t('bots.archived', { name: bot.name }), 'success')
        refreshBots()
        return
      }
      showToast(t('bots.menu.archiveFailed', { code: outcome.error.code ?? 'load-failed' }), 'error')
    })
  }

  if (bots.length === 0) {
    return (
      <div className={css.panel} data-dsh-bots-panel="" data-panel-id="dsh-bots" data-bots-view="empty">
        {state.status === 'loading' || state.status === 'idle' ? (
          <div className={css.emptyState} role="status" data-bots-empty-loading="">
            <span className={css.spinner} aria-hidden="true" />
            <span>{t('bots.loading')}</span>
          </div>
        ) : state.status === 'error' || state.status === 'unavailable' ? (
          <div className={css.emptyState} role="alert" data-bots-empty-error="">
            <p className={css.emptyTitle}>{t('bots.error')}</p>
            <button type="button" className={`${css.button} ${css.buttonPrimary}`} onClick={refreshBots}>
              {t('bots.retry')}
            </button>
          </div>
        ) : (
          <div className={css.emptyState} data-bots-empty="">
            <h1 className={css.emptyTitle}>{t('bots.noSelection')}</h1>
            <p className={css.emptyHint}>{t('bots.noSelectionHint')}</p>
            <button
              type="button"
              className={`${css.button} ${css.buttonPrimary}`}
              data-bots-empty-create=""
              onClick={() => { ui.setCreateOpen(true) }}
            >
              <IconPlusOutlineRegular size={13} /> {t('bots.create')}
            </button>
          </div>
        )}
        {uiState.createOpen && (
          <CreateBotDialog
            t={t}
            onSubmit={createBot}
            onClose={() => { ui.setCreateOpen(false) }}
            onCreated={(name) => {
              ui.setCreateOpen(false)
              showToast(t('bots.created', { name }), 'success')
              refreshBots()
            }}
          />
        )}
        {toast !== undefined && (
          <div key={toast.seq} data-dsh-bots-toast="" className={css.toast} role={toast.tone === 'error' ? 'alert' : 'status'} data-toast-seq={toast.seq}>
            {toast.text}
          </div>
        )}
      </div>
    )
  }

  const chatBot = selected
  const chatProbe = chatSession?.botId === chatBot?.id ? chatSession : undefined
  const hostState = chatHostStateOf({
    ...(sessions === undefined ? {} : { sessions }),
    ...(SessionProvider === undefined ? {} : { SessionProvider }),
    ...(renderSlot === undefined ? {} : { renderSlot }),
  })

  return (
    <div className={css.panel} data-dsh-bots-panel="" data-panel-id="dsh-bots" data-bots-view={view}>
      {/* Header: stays mounted for all three views. */}
      <header className={css.chatHead} data-bots-chat-header="">
        {view !== 'chat' ? (
          <button type="button" className={css.backBtn} data-bots-back="" onClick={() => { ui.setView('chat') }}>
            ‹ {t('bots.panel.back')}
          </button>
        ) : null}
        {chatBot !== undefined && (
          <>
            <span
              className={[css.avatar, css.avatarSmall, css[`avatarTone${avatarTone(chatBot.name)}` as keyof typeof css]].filter(Boolean).join(' ')}
              role="img"
              aria-label={t('bots.avatar', { name: chatBot.name })}
              style={(() => {
                const color = safeCssColor(chatBot.avatarColor)
                return color === undefined ? undefined : { backgroundColor: color, color: 'var(--dsw-alias-label-on-color)' }
              })()}
            >
              {(() => {
                const image = avatarImageSrc(chatBot.avatar)
                return image === undefined ? avatarInitial(chatBot.name) : <img src={image} alt="" draggable={false} />
              })()}
            </span>
            <span className={css.chatHeadName} data-bots-chat-bot-name={chatBot.id}>{chatBot.name}</span>
            {chatBot.paused === true && (
              <span className={css.chatStatus} data-bots-chat-status="paused">{t('bots.header.paused')}</span>
            )}
            {selectedCounts.running > 0 && (
              <span className={css.chatStatus} data-bots-chat-status="running">{t('bots.header.running', { count: selectedCounts.running })}</span>
            )}
            {selectedCounts.needsYou > 0 && (
              <span className={`${css.chatStatus} ${css.chatStatusNeedsYou}`} data-bots-chat-status="needsYou">{t('bots.header.needsYou', { count: selectedCounts.needsYou })}</span>
            )}
          </>
        )}
        <div className={css.chatHeadActions}>
          {chatBot !== undefined && (
            <BotRowMenu
              botId={chatBot.id}
              botName={chatBot.name}
              t={t}
              onClose={() => {}}
              onAction={(action) => { onMenuAction(chatBot, action) }}
              trigger={({ onClick, open, menuId, ref }) => (
                <button
                  ref={ref}
                  type="button"
                  className={css.iconBtn}
                  data-bots-chat-menu=""
                  aria-label={t('bots.header.menu', { name: chatBot.name })}
                  aria-haspopup="menu"
                  aria-expanded={open}
                  aria-controls={open ? menuId : undefined}
                  title={t('bots.header.menu', { name: chatBot.name })}
                  onClick={onClick}
                >
                  <IconEllipsisOutlineRegular size={14} />
                </button>
              )}
            />
          )}
        </div>
      </header>

      {/* Chat view stays mounted under the panels (CSS hidden) so drafts/scroll survive. */}
      <div className={css.viewStack}>
        <div
          className={[css.chatView, view === 'chat' ? '' : css.chatViewHidden].filter(Boolean).join(' ')}
          data-bots-chat-pane=""
          aria-hidden={view !== 'chat'}
        >
          {chatBot !== undefined && hostState === 'unavailable' ? (
            <div className={css.emptyState} role="alert" data-bots-chat-unavailable="">
              <p className={css.emptyTitle}>{t('bots.chat.noWorkspace')}</p>
            </div>
          ) : chatBot !== undefined && chatProbe === undefined ? (
            chatBot.homeSessionId === undefined || chatBot.homeSessionId === '' ? (
              <div className={css.emptyState} data-bots-chat-nosession="">
                <p className={css.emptyTitle}>{t('bots.chat.none')}</p>
                <p className={css.emptyHint}>{t('bots.chat.noneHint')}</p>
                <button
                  type="button"
                  className={`${css.button} ${css.buttonPrimary}`}
                  data-bots-chat-start=""
                  onClick={() => {
                    void ensureHomeSession(chatBot.id).then((outcome) => {
                      if (outcome.ok) {
                        const sessionId = outcome.value.homeSessionId
                        if (sessionId !== undefined && sessionId !== '') setChatSession({ botId: chatBot.id, sessionId })
                        refreshBots()
                      } else {
                        setChatError(outcome.error.code ?? 'load-failed')
                      }
                    })
                  }}
                >
                  {t('bots.chat.open')}
                </button>
              </div>
            ) : (
              <div className={css.emptyState} data-bots-chat-loading-wrap="">
                <div className={css.chatStateRow}>
                  <button
                    type="button"
                    className={`${css.button} ${css.buttonPrimary}`}
                    data-bots-chat-start=""
                    onClick={() => { openChat(chatBot) }}
                  >
                    {chatOpening ? t('bots.chat.loading') : t('bots.chat.open')}
                  </button>
                </div>
                {chatOpening && (
                  <p className={css.muted} role="status" data-bots-chat-loading="">
                    <span className={css.spinner} aria-hidden="true" /> {t('bots.chat.loading')}
                  </p>
                )}
              </div>
            )
          ) : chatBot !== undefined && chatProbe !== undefined ? (
            <BotChatView
              key={`${chatProbe.botId}:${chatProbe.sessionId}`}
              botId={chatProbe.botId}
              sessionId={chatProbe.sessionId}
              {...(sessions === undefined ? {} : { sessions })}
              {...(SessionProvider === undefined ? {} : { SessionProvider })}
              {...(renderSlot === undefined ? {} : { renderSlot })}
              t={t}
              onClose={() => { ui.setView('chat') }}
              header={null}
            />
          ) : null}
          {chatError !== undefined && (
            <div className={css.chatErrorBar} role="alert" data-bots-chat-error={chatError}>
              <span>{chatError}</span>
              {chatBot !== undefined && (
                <button type="button" className={css.headBtn} data-bots-chat-retry="" onClick={() => { openChat(chatBot) }}>
                  {t('bots.retry')}
                </button>
              )}
            </div>
          )}
        </div>

        {view === 'needsYou' && (
          <NeedsYouPanel
            items={deriveNeedsYouItems(state.issueStates ?? [])}
            now={now}
            t={t}
            onAnswer={async (request) => {
              if (answerAsk === undefined) return { ok: false, error: { code: 'remote-unavailable' } }
              const outcome = await answerAsk(request)
              if (outcome.ok && outcome.value.ok) refreshIssueStates?.()
              return outcome
            }}
            onBack={() => { ui.setView('chat') }}
            onOpenBot={(botId) => {
              const bot = bots.find(item => item.id === botId)
              if (bot !== undefined) onOpenBotChat(bot)
            }}
            onOpenIssue={(issueId) => { openIssue?.(issueId) }}
            onToast={showToast}
            {...(refreshIssueStates === undefined ? {} : { onRefresh: refreshIssueStates })}
            refreshing={state.issueStatesStatus === 'loading'}
          />
        )}
        {view === 'running' && (
          <RunningPanel
            items={deriveRunningItems(state.issueStates ?? [])}
            workerRuns={state.workerRuns}
            now={now}
            t={t}
            onBack={() => { ui.setView('chat') }}
            onOpenIssue={(issueId) => { openIssue?.(issueId) }}
            onOpenBot={(botId) => {
              const bot = bots.find(item => item.id === botId)
              if (bot !== undefined) onOpenBotChat(bot)
            }}
            {...(refreshIssueStates === undefined ? {} : { onRefresh: refreshIssueStates })}
            refreshing={state.issueStatesStatus === 'loading'}
          />
        )}
      </div>

      {/* Settings drawer */}
      {uiState.settingsBotId !== undefined && (
        <BotDetailDialog
          key={uiState.settingsBotId}
          botId={uiState.settingsBotId}
          t={t}
          loadBotDetail={loadBotDetail}
          saveBot={saveBot}
          onClose={() => { ui.openSettings(undefined) }}
          onChanged={refreshBots}
          onToast={showToast}
          onOpenSession={(sessionId) => {
            if (selected !== undefined && sessionId === selected.homeSessionId) {
              onOpenBotChat(selected)
              ui.openSettings(undefined)
              return
            }
            openSession(sessionId)
          }}
          onEnsureHome={ensureHomeSession}
          onArchive={archiveBot}
          onRestore={restoreBot}
        />
      )}

      {/* Channel mapping overlay */}
      {uiState.channelLinksOpen && (
        <div className={css.drawerRoot} data-bots-channel-links-overlay="">
          <div className={css.drawerMask} aria-hidden="true" data-bots-channel-links-mask="" onClick={() => { ui.setChannelLinksOpen(false) }} />
          <div className={css.channelOverlay} data-bots-channel-overlay="">
            <ChannelLinkTab
              state={state}
              t={t}
              {...(openAgentChannels === undefined ? {} : { openAgentChannels })}
              {...(refreshChannelLinks === undefined ? {} : { onRefresh: refreshChannelLinks })}
              onClose={() => { ui.setChannelLinksOpen(false) }}
            />
          </div>
        </div>
      )}

      {uiState.createOpen && (
        <CreateBotDialog
          t={t}
          onSubmit={createBot}
          onClose={() => { ui.setCreateOpen(false) }}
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

/** Request id for the archive menu action (owner-only, idempotent). */
function newRequestIdForArchive(): string {
  const cryptoApi = globalThis.crypto as { randomUUID?: () => string } | undefined
  if (typeof cryptoApi?.randomUUID === 'function') return `req_${cryptoApi.randomUUID()}`
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`
}
