/**
 * Read-only Bot detail shown inside the members section: overview built from
 * the host Bot projection plus a grouped read-only settings summary (Agent,
 * Soul and memory, Access). Missing projection fields hide their whole row or
 * group; writes stay in DSH.
 *
 * @module @matter/ui-matter/client/views/members/BotDetailView
 */

import { useEffect, useState, type ReactNode } from "react"
import type { BotDetailDto, BotSummaryDto } from "../../contract/index.ts"
import { PersonAvatar } from "../../components/Capsule.tsx"
import type { Translate } from "../../locale.ts"
import { ChevronLeftIcon } from "../icons.tsx"
import { formatRelativeTime } from "./members-view-model.ts"
import css from "../members.module.css"

/** Props of the Bot detail view. */
export interface BotDetailViewProps {
  /** Bot id opened from the list. */
  readonly botId: string
  /** Summary row from the list, used when no detail port is available. */
  readonly summary?: BotSummaryDto
  /** Dictionary lookup. */
  readonly t: Translate
  /** Optional detail projection port. */
  readonly getBot?: (botId: string) => Promise<BotDetailDto>
  /** Reload counter; changes refetch the detail projection. */
  readonly detailVersion?: number | string
  /** Open the host Bot settings surface when available. */
  readonly onOpenSettings?: (botId: string) => void
  /** Return to the directory. */
  readonly onBack: () => void
  /** Escape returns when no dialog is open above the detail. */
  readonly allowEscape: boolean
}

type DetailState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly detail: BotDetailDto }

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value
}

/**
 * Render one Bot's read-only detail page.
 * @param props - Bot id, summary, projection port and callbacks.
 * @returns the detail element.
 */
export function BotDetailView(props: BotDetailViewProps): ReactNode {
  const { botId, summary, t, getBot, detailVersion, onOpenSettings, onBack, allowEscape } = props
  const [state, setState] = useState<DetailState>(() => {
    if (getBot !== undefined) return { status: "loading" }
    return summary === undefined
      ? { status: "error", message: t("membersBotDetailNotFound") }
      : { status: "ready", detail: summary }
  })

  useEffect(() => {
    if (getBot === undefined) {
      setState(summary === undefined
        ? { status: "error", message: t("membersBotDetailNotFound") }
        : { status: "ready", detail: summary })
      return
    }
    let alive = true
    setState({ status: "loading" })
    getBot(botId).then(
      (detail) => { if (alive) setState({ status: "ready", detail }) },
      (reason: unknown) => {
        if (alive) setState({ status: "error", message: reason instanceof Error ? reason.message : String(reason) })
      },
    )
    return () => { alive = false }
  }, [botId, getBot, detailVersion, summary, t])

  useEffect(() => {
    if (!allowEscape) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault()
        onBack()
      }
    }
    document.addEventListener("keydown", onKeyDown)
    return () => { document.removeEventListener("keydown", onKeyDown) }
  }, [allowEscape, onBack])

  const backButton = (
    <div className={css.detailTop}>
      <button
        type="button"
        className={css.backButton}
        data-member-detail-back=""
        data-bot-detail-back=""
        aria-label={t("membersDetailBack")}
        onClick={onBack}
      >
        <ChevronLeftIcon />
        {t("membersDetailBack")}
      </button>
      {summary === undefined ? null : <span className={css.breadcrumb}>{t("membersDetailBreadcrumb", { name: summary.name })}</span>}
    </div>
  )

  if (state.status === "loading") {
    return (
      <div
        className={css.detail}
        data-member-detail={botId}
        data-bot-detail={botId}
        data-member-detail-state="loading"
        data-bot-detail-state="loading"
      >
        {backButton}
        <div className={css.detailCard}>
          <p className={css.hint}>{t("membersBotDetailLoading")}</p>
        </div>
      </div>
    )
  }

  if (state.status === "error") {
    return (
      <div
        className={css.detail}
        data-member-detail={botId}
        data-bot-detail={botId}
        data-member-detail-state="error"
        data-bot-detail-state="error"
      >
        {backButton}
        <div className={css.detailCard} role="alert">
          <p className={css.dialogNotice}>{t("membersBotDetailFailed")}</p>
          <p className={css.hint}>{state.message}</p>
        </div>
      </div>
    )
  }

  const detail = state.detail
  const statusText = detail.paused === true
    ? t("membersBotPaused")
    : detail.paused === false
      ? t("membersBotRunning")
      : nonEmpty(detail.status)
  const agent = nonEmpty(detail.agent) ?? nonEmpty(detail.agentPreset)
  const model = nonEmpty(detail.model) ?? nonEmpty(detail.launch?.model)
  const channel = nonEmpty(detail.channelName)
    ?? (nonEmpty(detail.channelId) === undefined ? undefined : `#${detail.channelId}`)
  const purpose = nonEmpty(detail.purpose)
  const homeDir = nonEmpty(detail.homeDir)
  const homeSession = nonEmpty(detail.homeSessionId)
  const soulPreview = nonEmpty(detail.soulPreview)
  const launchOptions = detail.launch?.options
  const launchOptionText = launchOptions === undefined || Object.keys(launchOptions).length === 0
    ? undefined
    : Object.entries(launchOptions)
      .map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`)
      .join(", ")
  const hasAgentGroup = detail.agentPreset !== undefined || detail.agent !== undefined
    || detail.model !== undefined || detail.launch?.model !== undefined
    || launchOptionText !== undefined || detail.permissionMode !== undefined
  const hasSoulGroup = detail.soulPreview !== undefined || detail.memoryTopicCount !== undefined
  const hasAccessGroup = detail.whoCanAskCount !== undefined || detail.whoCanAsk !== undefined
    || detail.skillsCount !== undefined || detail.skills !== undefined || detail.sharesCount !== undefined
  const hasSettings = hasAgentGroup || hasSoulGroup || hasAccessGroup

  return (
    <div
      className={css.detail}
      data-member-detail={botId}
      data-bot-detail={botId}
      data-member-detail-state="ready"
      data-bot-detail-state="ready"
    >
      {backButton}
      <div className={css.detailStack}>
        <section className={css.detailCard} data-member-detail-section="overview" aria-label={t("membersDetailSection_overview")}>
          <div className={css.overview}>
            <span className={css.overviewAvatar}>
              <PersonAvatar name={detail.name} decorative />
            </span>
            <div className={css.overviewMain}>
              <div className={css.overviewName}>
                <span>{detail.name}</span>
                <span className={css.badge} data-bot-badge="true">{t("membersCategory_bot")}</span>
                {statusText === undefined
                  ? null
                  : (
                    <span
                      className={css.badge}
                      data-bot-status={detail.paused === true ? "paused" : detail.paused === false ? "running" : "unknown"}
                    >
                      {statusText}
                    </span>
                  )}
              </div>
              {purpose === undefined
                ? null
                : <span className={css.overviewSub} data-bot-detail-purpose={botId}>{purpose}</span>}
            </div>
          </div>
          <div className={css.metaGrid}>
            {statusText === undefined
              ? null
              : (
                <div className={css.metaRow}>
                  <span className={css.metaLabel}>{t("membersBotStatus")}</span>
                  <span className={css.metaValue} data-bot-detail-status={botId}>{statusText}</span>
                </div>
              )}
            {agent === undefined
              ? null
              : (
                <div className={css.metaRow}>
                  <span className={css.metaLabel}>{t("membersBotAgent")}</span>
                  <span className={css.metaValue} data-bot-detail-agent={botId}>{agent}</span>
                </div>
              )}
            {model === undefined
              ? null
              : (
                <div className={css.metaRow}>
                  <span className={css.metaLabel}>{t("membersBotModel")}</span>
                  <span className={css.metaValue} data-bot-detail-model={botId}>{model}</span>
                </div>
              )}
            {detail.lastActiveAt === undefined
              ? null
              : (
                <div className={css.metaRow}>
                  <span className={css.metaLabel}>{t("membersLastActive")}</span>
                  <span
                    className={css.metaValue}
                    data-bot-detail-last-active={botId}
                    title={new Date(detail.lastActiveAt).toISOString()}
                  >
                    {formatRelativeTime(detail.lastActiveAt, Date.now(), t)}
                  </span>
                </div>
              )}
            {channel === undefined
              ? null
              : (
                <div className={css.metaRow}>
                  <span className={css.metaLabel}>{t("membersBotChannel")}</span>
                  <span className={css.metaValue} data-bot-detail-channel={botId}>{channel}</span>
                </div>
              )}
            {homeDir === undefined
              ? null
              : (
                <div className={css.metaRow}>
                  <span className={css.metaLabel}>{t("membersBotHomeDir")}</span>
                  <span className={css.metaValue} data-bot-detail-home-dir={botId}>{homeDir}</span>
                </div>
              )}
            {homeSession === undefined
              ? null
              : (
                <div className={css.metaRow}>
                  <span className={css.metaLabel}>{t("membersBotHomeSession")}</span>
                  <span className={css.metaValue} data-bot-detail-home-session={botId}>{homeSession}</span>
                </div>
              )}
          </div>
        </section>

        {!hasSettings
          ? null
          : (
            <section
              className={css.detailCard}
              data-member-detail-section="bot-settings"
              aria-label={t("membersDetailSection_botSettings")}
            >
              <div className={css.head}>
                <h3 className={css.sectionTitle}>{t("membersDetailSection_botSettings")}</h3>
                <span className={css.spacer} />
                <button
                  type="button"
                  className={css.btn}
                  data-bot-open-settings={botId}
                  onClick={() => { onOpenSettings?.(botId) }}
                >
                  {t("membersBotOpenSettings")}
                </button>
              </div>
              <p className={css.hint}>{t("membersBotReadOnlyHint")}</p>
              {hasAgentGroup
                ? (
                  <div className={css.detailList} data-bot-settings-group="agent">
                    <h4 className={css.dialogLabel}>{t("membersBotGroupAgent")}</h4>
                    {detail.agentPreset === undefined
                      ? null
                      : (
                        <div className={css.metaRow}>
                          <span className={css.metaLabel}>{t("membersBotAgentPreset")}</span>
                          <span className={css.metaValue} data-bot-detail-agent-preset={botId}>{detail.agentPreset}</span>
                        </div>
                      )}
                    {detail.agent === undefined
                      ? null
                      : (
                        <div className={css.metaRow}>
                          <span className={css.metaLabel}>{t("membersBotAgent")}</span>
                          <span className={css.metaValue} data-bot-detail-agent-group={botId}>{detail.agent}</span>
                        </div>
                      )}
                    {model === undefined
                      ? null
                      : (
                        <div className={css.metaRow}>
                          <span className={css.metaLabel}>{t("membersBotModel")}</span>
                          <span className={css.metaValue} data-bot-detail-model-group={botId}>{model}</span>
                        </div>
                      )}
                    {launchOptionText === undefined
                      ? null
                      : (
                        <div className={css.metaRow}>
                          <span className={css.metaLabel}>{t("membersBotLaunchOptions")}</span>
                          <span className={css.metaValue} data-bot-detail-launch-options={botId}>{launchOptionText}</span>
                        </div>
                      )}
                    {detail.permissionMode === undefined
                      ? null
                      : (
                        <div className={css.metaRow}>
                          <span className={css.metaLabel}>{t("membersBotPermissionMode")}</span>
                          <span className={css.metaValue} data-bot-detail-permission-mode={botId}>{detail.permissionMode}</span>
                        </div>
                      )}
                  </div>
                )
                : null}
              {hasSoulGroup
                ? (
                  <div className={css.detailList} data-bot-settings-group="soul">
                    <h4 className={css.dialogLabel}>{t("membersBotGroupSoul")}</h4>
                    {soulPreview === undefined
                      ? null
                      : (
                        <div className={css.metaRow}>
                          <span className={css.metaLabel}>{t("membersBotSoulPreview")}</span>
                          <span className={css.metaValue} data-bot-detail-soul-preview={botId}>{soulPreview}</span>
                        </div>
                      )}
                    {detail.memoryTopicCount === undefined
                      ? null
                      : (
                        <div className={css.metaRow}>
                          <span className={css.metaLabel}>{t("membersBotMemoryTopics")}</span>
                          <span className={css.metaValue} data-bot-detail-memory-topics={botId}>{detail.memoryTopicCount}</span>
                        </div>
                      )}
                  </div>
                )
                : null}
              {hasAccessGroup
                ? (
                  <div className={css.detailList} data-bot-settings-group="access">
                    <h4 className={css.dialogLabel}>{t("membersBotGroupAccess")}</h4>
                    {detail.whoCanAskCount === undefined
                      ? null
                      : (
                        <div className={css.metaRow}>
                          <span className={css.metaLabel}>{t("membersBotWhoCanAskCount")}</span>
                          <span className={css.metaValue} data-bot-detail-who-can-ask-count={botId}>{detail.whoCanAskCount}</span>
                        </div>
                      )}
                    {detail.whoCanAsk === undefined
                      ? null
                      : (
                        <div className={css.metaRow}>
                          <span className={css.metaLabel}>{t("membersBotWhoCanAsk")}</span>
                          <span className={css.metaValue} data-bot-detail-who-can-ask={botId}>
                            {detail.whoCanAsk.length === 0
                              ? t("membersBotWhoCanAskNone")
                              : detail.whoCanAsk.map(item => `${item.name} (${item.kind})`).join(", ")}
                          </span>
                        </div>
                      )}
                    {detail.skillsCount === undefined
                      ? null
                      : (
                        <div className={css.metaRow}>
                          <span className={css.metaLabel}>{t("membersBotSkillsCount")}</span>
                          <span className={css.metaValue} data-bot-detail-skills-count={botId}>{detail.skillsCount}</span>
                        </div>
                      )}
                    {detail.skills === undefined
                      ? null
                      : (
                        <div className={css.metaRow}>
                          <span className={css.metaLabel}>{t("membersBotSkills")}</span>
                          <span className={css.metaValue} data-bot-detail-skills={botId}>
                            {detail.skills.length === 0
                              ? t("membersBotSkillsNone")
                              : detail.skills.map(item => `${item.name} (${item.source})`).join(", ")}
                          </span>
                        </div>
                      )}
                    {detail.sharesCount === undefined
                      ? null
                      : (
                        <div className={css.metaRow}>
                          <span className={css.metaLabel}>{t("membersBotSharesCount")}</span>
                          <span className={css.metaValue} data-bot-detail-shares={botId}>{detail.sharesCount}</span>
                        </div>
                      )}
                  </div>
                )
                : null}
            </section>
          )}
      </div>
    </div>
  )
}
