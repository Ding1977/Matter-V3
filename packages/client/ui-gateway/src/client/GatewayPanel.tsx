/**
 * Native React panel for the local model gateway. All reads and writes go
 * through the same-origin `/matter/gateway/*` Host proxy; the browser never
 * holds the gateway admin key and never persists an issued virtual key.
 *
 * @module @matter/ui-gateway/client/GatewayPanel
 */

import {
  useCallback, useEffect, useId, useMemo, useRef, useState,
  type FormEvent, type ReactNode,
} from "react"
import { Button, Modal, Switch, Tooltip } from "@deepseek-ai/dsh-client-ui-primitives/client"
import {
  GATEWAY_ERROR_KEYS,
  buildDayBars,
  buildOverviewView,
  filterModelGroups,
  formatAllowList,
  formatCount,
  formatDateTime,
  formatDuration,
  formatMicros,
  formatQuotaValue,
  groupHiddenState,
  modelFlagLines,
  parseAllowList,
  redactErrorMessage,
  toBalanceView,
  toUsageView,
  type BalanceRowView,
  type BalanceView,
  type KeyView,
  type ModelGroupView,
  type ModelView,
  type OverviewView,
  type ProviderView,
  type Translate,
  type UsageBucketView,
  type UsageView,
} from "./view-model.ts"
import css from "./GatewayPanel.module.css"

/** Props for {@link GatewayPanel}. */
export interface GatewayPanelProps {
  /** Bound locale translator. */
  readonly t: Translate
  /** Fetch implementation override for tests. */
  readonly fetchImpl?: typeof fetch
  /** Proxy base path; defaults to `/matter/gateway`. */
  readonly basePath?: string
}

interface IssuedKey {
  readonly id: string
  readonly key: string
  readonly agent: string
  readonly label: string
  readonly allow: readonly string[]
  readonly createdAt: string
}

type TabId = "overview" | "models" | "keys" | "usage"

const TABS: readonly TabId[] = ["overview", "models", "keys", "usage"]
const DAY_OPTIONS = [1, 7, 30, 90] as const
const DEFAULT_BASE_PATH = "/matter/gateway"

class GatewayRequestError extends Error {
  readonly status: number
  readonly code: string | undefined

  constructor(status: number, code: string | undefined, message: string) {
    super(message)
    this.name = "GatewayRequestError"
    this.status = status
    this.code = code
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function errorParts(body: unknown, status: number): { readonly code?: string; readonly message: string } {
  if (isRecord(body)) {
    const error = body.error
    if (isRecord(error)) {
      const code = typeof error.code === "string" ? error.code : undefined
      const message = typeof error.message === "string" && error.message.trim() !== "" ? error.message.trim() : `HTTP ${String(status)}`
      return { ...(code === undefined ? {} : { code }), message }
    }
    if (typeof body.message === "string" && body.message.trim() !== "") return { message: body.message.trim() }
  }
  return { message: `HTTP ${String(status)}` }
}

async function requestJson<T>(
  fetchImpl: typeof fetch,
  basePath: string,
  path: string,
  init: { readonly method?: string; readonly body?: unknown } = {},
): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" }
  if (init.body !== undefined) headers["content-type"] = "application/json"
  const response = await fetchImpl(`${basePath}${path}`, {
    method: init.method ?? "GET",
    credentials: "include",
    cache: "no-store",
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  })
  const text = await response.text()
  let parsed: unknown
  try {
    parsed = text === "" ? undefined : JSON.parse(text) as unknown
  } catch {
    parsed = undefined
  }
  if (!response.ok) {
    const parts = errorParts(parsed, response.status)
    throw new GatewayRequestError(response.status, parts.code, parts.message)
  }
  return parsed as T
}

function describeError(error: unknown, t: Translate): string {
  if (error instanceof GatewayRequestError) {
    const key = error.code === undefined ? undefined : GATEWAY_ERROR_KEYS[error.code]
    if (key !== undefined) return t(key)
    return t("err_http", { status: error.status, message: redactErrorMessage(error.message) })
  }
  if (error instanceof Error) {
    if (error.name === "AbortError" || error.name === "TimeoutError") return t("err_gateway_timeout")
    const message = redactErrorMessage(error.message)
    if (message === "" || /failed to fetch|networkerror|load failed/i.test(message)) return t("err_gateway_unreachable")
    return message
  }
  return t("err_gateway_proxy_error")
}

function yesNo(value: boolean, t: Translate): string {
  return value ? t("common_yes") : t("common_no")
}

/**
 * Render the model gateway central panel.
 * @param props - translator plus optional test fetch/base overrides.
 * @returns the panel element.
 */
export function GatewayPanel(props: GatewayPanelProps): ReactNode {
  const { t } = props
  const fetchImpl = props.fetchImpl ?? globalThis.fetch
  const basePath = (props.basePath ?? DEFAULT_BASE_PATH).replace(/\/+$/, "")
  const sequence = useRef(0)

  const [tab, setTab] = useState<TabId>("overview")
  const [days, setDays] = useState<number>(1)
  const [overview, setOverview] = useState<OverviewView | null>(null)
  const [usage, setUsage] = useState<UsageView | null>(null)
  const [balance, setBalance] = useState<BalanceView | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)

  const [modelQuery, setModelQuery] = useState("")
  const [providerFilter, setProviderFilter] = useState("")
  const [aliasDrafts, setAliasDrafts] = useState<Readonly<Record<string, string>>>({})
  const [agent, setAgent] = useState("dsh")
  const [label, setLabel] = useState("")
  const [allowText, setAllowText] = useState("*")
  const [formError, setFormError] = useState<string | null>(null)
  const [issued, setIssued] = useState<IssuedKey | null>(null)

  const load = useCallback(async (silent: boolean): Promise<void> => {
    const seq = ++sequence.current
    if (silent) setRefreshing(true)
    else setLoading(true)
    try {
      const query = `?days=${String(days)}`
      const [overviewRaw, usageRaw, balanceRaw, modelsRaw] = await Promise.all([
        requestJson<unknown>(fetchImpl, basePath, `/overview${query}`),
        requestJson<unknown>(fetchImpl, basePath, `/usage${query}`),
        requestJson<unknown>(fetchImpl, basePath, "/balance"),
        requestJson<unknown>(fetchImpl, basePath, "/models"),
      ])
      if (seq !== sequence.current) return
      setOverview(buildOverviewView(overviewRaw, modelsRaw))
      setUsage(toUsageView(usageRaw))
      setBalance(toBalanceView(balanceRaw))
      setError(null)
    } catch (caught) {
      if (seq !== sequence.current) return
      setError(t("load_failed", { message: describeError(caught, t) }))
    } finally {
      if (seq === sequence.current) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [basePath, days, fetchImpl, t])

  useEffect(() => {
    void load(false)
  }, [load])

  async function runAction<T>(
    actionId: string,
    action: () => Promise<T>,
    describeSuccess: (value: T) => string,
  ): Promise<T | undefined> {
    setPending(actionId)
    setError(null)
    setNotice(null)
    try {
      const value = await action()
      setNotice(describeSuccess(value))
      await load(true)
      return value
    } catch (caught) {
      setError(t("action_failed", { message: describeError(caught, t) }))
      return undefined
    } finally {
      setPending(null)
    }
  }

  const changeTab = (next: TabId): void => {
    setTab(next)
    if (next !== "keys") setIssued(null)
  }

  const toggleProvider = async (provider: ProviderView): Promise<void> => {
    await runAction(
      `provider:${provider.provider}`,
      () => requestJson<unknown>(fetchImpl, basePath, "/providers", {
        method: "PATCH",
        body: { provider: provider.provider, enabled: !provider.enabled },
      }),
      () => t("action_provider_updated"),
    )
  }

  const refreshCatalog = async (provider?: string): Promise<void> => {
    await runAction(
      `catalog:${provider ?? "*"}`,
      () => requestJson<unknown>(fetchImpl, basePath, "/catalog/refresh", {
        method: "POST",
        body: provider === undefined ? {} : { provider },
      }),
      (result) => {
        const results = isRecord(result) && Array.isArray(result.results) ? result.results : []
        const failures = results.filter(entry => isRecord(entry) && entry.ok !== true && entry.skipped !== true).length
        return failures > 0 ? t("action_catalog_partial", { count: failures }) : t("action_catalog_refreshed")
      },
    )
  }

  const patchModel = async (
    model: ModelView,
    patch: { readonly hidden?: boolean; readonly blocked?: boolean; readonly alias?: string },
  ): Promise<boolean> => {
    const result = await runAction(
      `model:${model.id}`,
      () => requestJson<unknown>(fetchImpl, basePath, "/models", {
        method: "PATCH",
        body: { provider: model.provider, model: model.model, ...patch },
      }),
      () => t("action_model_updated"),
    )
    return result !== undefined
  }

  const toggleGroupVisibility = async (group: ModelGroupView): Promise<void> => {
    const hidden = groupHiddenState(group).allVisible
    await runAction(
      `group:${group.provider}`,
      () => Promise.all(group.models.map(model => requestJson<unknown>(fetchImpl, basePath, "/models", {
        method: "PATCH",
        body: { provider: model.provider, model: model.model, hidden },
      }))),
      () => hidden ? t("action_models_hidden") : t("action_models_shown"),
    )
  }

  const issueKey = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    setFormError(null)
    const parsed = parseAllowList(allowText)
    if (!parsed.ok) {
      setFormError(t("err_allow_bad_wildcard"))
      return
    }
    const result = await runAction(
      "issue-key",
      () => requestJson<IssuedKey>(fetchImpl, basePath, "/keys", {
        method: "POST",
        body: { agent: agent.trim(), label: label.trim(), allow: [...parsed.allow] },
      }),
      () => t("action_key_issued"),
    )
    if (result !== undefined) {
      setIssued(result)
      setLabel("")
    }
  }

  const revokeKey = async (key: KeyView): Promise<void> => {
    await runAction(
      `revoke:${key.id}`,
      () => requestJson<unknown>(fetchImpl, basePath, `/keys/${encodeURIComponent(key.id)}`, { method: "DELETE" }),
      () => t("action_key_revoked"),
    )
  }

  const filteredGroups = useMemo(
    () => filterModelGroups(overview?.modelGroups ?? [], modelQuery, providerFilter),
    [overview, modelQuery, providerFilter],
  )

  return (
    <div className={css.root} data-gateway-panel="">
      <div className={css.page}>
        <header className={css.header}>
          <div className={css.titleBlock}>
            <h1 className={css.title}>{t("panel_title")}</h1>
            <p className={css.subtitle}>{t("intro")}</p>
          </div>
          <div className={css.headerActions}>
            {overview === null ? null : (
              <span className={css.generated}>{t("generated_at", { time: formatDateTime(overview.generatedAt) })}</span>
            )}
            <button
              type="button"
              className={`${css.btn} ${css.btnSecondary}`}
              onClick={() => { void load(true) }}
              disabled={refreshing || pending !== null}
              aria-busy={refreshing}
            >
              {refreshing ? t("refreshing") : t("refresh")}
            </button>
          </div>
        </header>

        <nav className={css.tabs} role="tablist" aria-label={t("tabs_label")}>
          {TABS.map(id => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={tab === id ? `${css.tab} ${css.tabActive}` : css.tab}
              onClick={() => { changeTab(id) }}
              data-gateway-tab={id}
            >
              {t(`tab_${id}`)}
            </button>
          ))}
        </nav>

        {error === null ? null : <p className={css.alertError} role="alert" data-gateway-error="">{error}</p>}
        {notice === null ? null : <p className={css.alertNotice} role="status" data-gateway-notice="">{notice}</p>}

        {loading && overview === null
          ? <div className={css.loading}>{t("loading")}</div>
          : (
            <div className={css.tabBody} role="tabpanel">
              {tab === "overview" ? (
                <OverviewTab
                  overview={overview}
                  t={t}
                  pending={pending}
                  days={days}
                  onToggleProvider={(provider) => { void toggleProvider(provider) }}
                  onRefreshCatalog={(provider) => { void refreshCatalog(provider) }}
                />
              ) : null}
              {tab === "models" ? (
                <ModelsTab
                  providers={overview?.providers ?? []}
                  models={overview?.models.length ?? 0}
                  groups={filteredGroups}
                  query={modelQuery}
                  providerFilter={providerFilter}
                  aliases={aliasDrafts}
                  t={t}
                  pending={pending}
                  onQuery={setModelQuery}
                  onProviderFilter={setProviderFilter}
                  onAliasChange={(id, value) => setAliasDrafts(previous => ({ ...previous, [id]: value }))}
                  onSaveAlias={(model) => {
                    const draft = aliasDrafts[model.id] ?? model.alias ?? ""
                    void patchModel(model, { alias: draft.trim() }).then((ok) => {
                      if (!ok) return
                      setAliasDrafts((previous) => {
                        const next = { ...previous }
                        delete next[model.id]
                        return next
                      })
                    })
                  }}
                  onToggleHidden={(model) => { void patchModel(model, { hidden: !model.hidden }) }}
                  onToggleBlocked={(model) => { void patchModel(model, { blocked: !model.blocked }) }}
                  onToggleGroup={(group) => { void toggleGroupVisibility(group) }}
                />
              ) : null}
              {tab === "keys" ? (
                <KeysTab
                  keys={overview?.keys ?? []}
                  t={t}
                  pending={pending}
                  agent={agent}
                  label={label}
                  allowText={allowText}
                  formError={formError}
                  onAgent={setAgent}
                  onLabel={setLabel}
                  onAllow={setAllowText}
                  onSubmit={(event) => { void issueKey(event) }}
                  onRevoke={(key) => { void revokeKey(key) }}
                />
              ) : null}
              {tab === "usage" ? (
                <UsageTab
                  usage={usage ?? overview?.usage ?? null}
                  balance={balance ?? overview?.balance ?? null}
                  days={days}
                  t={t}
                  onDays={setDays}
                />
              ) : null}
            </div>
          )}
      </div>
      {issued === null ? null : <IssuedKeyDialog issued={issued} t={t} onClose={() => setIssued(null)} />}
    </div>
  )
}

function OverviewTab(props: {
  readonly overview: OverviewView | null
  readonly t: Translate
  readonly pending: string | null
  readonly days: number
  readonly onToggleProvider: (provider: ProviderView) => void
  readonly onRefreshCatalog: (provider?: string) => void
}): ReactNode {
  const { overview, t, pending, days, onToggleProvider, onRefreshCatalog } = props
  if (overview === null) return null
  const availableModels = overview.providers.reduce((sum, provider) => sum + provider.availableCount, 0)
  return (
    <div className={css.stack}>
      <section className={css.stats} aria-label={t("tab_overview")}>
        <div className={css.statCard}>
          <span className={css.statLabel}>{t("stat_providers")}</span>
          <strong className={css.statValue}>{String(overview.providers.length)}</strong>
          <span className={css.statMeta}>{t("stat_providers_value", { enabled: overview.enabledProviderCount, total: overview.providers.length })}</span>
        </div>
        <div className={css.statCard}>
          <span className={css.statLabel}>{t("stat_models")}</span>
          <strong className={css.statValue}>{formatCount(overview.models.length)}</strong>
          <span className={css.statMeta}>{t("stat_models_value", { available: availableModels, total: overview.models.length })}</span>
        </div>
        <div className={css.statCard}>
          <span className={css.statLabel}>{t("stat_keys")}</span>
          <strong className={css.statValue}>{String(overview.keys.length)}</strong>
          <span className={css.statMeta}>{t("stat_keys_value", { active: overview.activeKeyCount, total: overview.keys.length })}</span>
        </div>
        <div className={css.statCard}>
          <span className={css.statLabel}>{t("stat_cost", { days: overview.cost.days || days })}</span>
          <strong className={css.statValueSmall}>{formatMicros(overview.cost.costCny, "CNY")}</strong>
          <span className={css.statMeta}>{formatMicros(overview.cost.costUsd, "USD")} · {t("usage_unpriced")}: {formatCount(overview.cost.unpriced)}</span>
        </div>
      </section>

      <section className={css.section} aria-labelledby="gateway-providers-heading">
        <div className={css.sectionHead}>
          <h2 id="gateway-providers-heading" className={css.sectionTitle}>{t("providers_title")}</h2>
          <button
            type="button"
            className={`${css.btn} ${css.btnSecondary}`}
            onClick={() => onRefreshCatalog()}
            disabled={pending !== null}
            data-gateway-refresh-catalog=""
          >
            {pending === "catalog:*" ? t("catalog_refreshing") : t("catalog_refresh_all")}
          </button>
        </div>
        <div className={css.providerGrid}>
          {overview.providers.map((provider) => (
            <article key={provider.provider} className={css.card} data-gateway-provider={provider.provider}>
              <div className={css.cardHead}>
                <div className={css.cardTitleRow}>
                  <h3 className={css.cardTitle}>{provider.displayName}</h3>
                  <span className={css.metaChip}>{provider.provider}</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={provider.enabled}
                  aria-label={t("provider_toggle_label", {
                    action: provider.enabled ? t("provider_disable_action") : t("provider_enable_action"),
                    provider: provider.displayName,
                  })}
                  className={provider.enabled ? `${css.btn} ${css.btnDanger} ${css.btnSmall}` : `${css.btn} ${css.btnPrimary} ${css.btnSmall}`}
                  onClick={() => onToggleProvider(provider)}
                  disabled={pending !== null}
                  data-gateway-provider-toggle={provider.provider}
                >
                  {provider.enabled ? t("provider_disable_action") : t("provider_enable_action")}
                </button>
              </div>
              <div className={css.badgeRow}>
                <span className={`${css.badge} ${provider.enabled ? css.badgeOn : css.badgeOff}`}>
                  {provider.enabled ? t("provider_enabled") : t("provider_disabled")}
                </span>
                <span className={`${css.badge} ${provider.credential === "ready" ? css.badgeOn : css.badgeWarn}`}>
                  {provider.credential === "ready" ? t("provider_credential_ready") : t("provider_credential_missing")}
                </span>
                {provider.stale ? <span className={`${css.badge} ${css.badgeWarn}`}>{t("provider_stale")}</span> : null}
                <span className={css.badge}>{t("provider_models_count", { available: provider.availableCount, total: provider.modelCount })}</span>
              </div>
              <ul className={css.metaList}>
                <li>{t("provider_id", { id: provider.provider })}</li>
                <li>{t("provider_kind", { kind: provider.kind })}</li>
                <li>{provider.credentialSource === undefined ? null : t("provider_credential_source", { source: provider.credentialSource })}</li>
                <li>{provider.credentialReason === undefined ? null : t("provider_credential_reason", { reason: provider.credentialReason })}</li>
                <li>{provider.baseURL === null ? null : t("provider_base_url", { url: provider.baseURL })}</li>
                <li>{provider.apiKeyEnv.length === 0 ? t("provider_no_env") : t("provider_api_key_env", { names: provider.apiKeyEnv.join(", ") })}</li>
                <li>{provider.lastSyncedAt === undefined ? null : t("provider_last_synced", { time: formatDateTime(provider.lastSyncedAt) })}</li>
                {provider.lastError === undefined ? null : <li className={css.metaError}>{t("provider_last_error", { message: redactErrorMessage(provider.lastError) })}</li>}
              </ul>
              <div className={css.cardActions}>
                <button
                  type="button"
                  className={`${css.btn} ${css.btnGhost} ${css.btnSmall}`}
                  onClick={() => onRefreshCatalog(provider.provider)}
                  disabled={pending !== null}
                  aria-label={`${t("provider_refresh")} ${provider.displayName}`}
                  data-gateway-provider-refresh={provider.provider}
                >
                  {pending === `catalog:${provider.provider}` ? t("catalog_refreshing") : t("provider_refresh")}
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>
    </div>
  )
}

function ModelsTab(props: {
  readonly providers: readonly ProviderView[]
  readonly models: number
  readonly groups: readonly ModelGroupView[]
  readonly query: string
  readonly providerFilter: string
  readonly aliases: Readonly<Record<string, string>>
  readonly t: Translate
  readonly pending: string | null
  readonly onQuery: (value: string) => void
  readonly onProviderFilter: (value: string) => void
  readonly onAliasChange: (id: string, value: string) => void
  readonly onSaveAlias: (model: ModelView) => void
  readonly onToggleHidden: (model: ModelView) => void
  readonly onToggleBlocked: (model: ModelView) => void
  readonly onToggleGroup: (group: ModelGroupView) => void
}): ReactNode {
  const {
    providers, models, groups, query, providerFilter, aliases, t, pending,
    onQuery, onProviderFilter, onAliasChange, onSaveAlias, onToggleHidden, onToggleBlocked, onToggleGroup,
  } = props
  const searchId = useId()
  const filterId = useId()
  const [detailId, setDetailId] = useState<string | null>(null)
  const visible = groups.reduce((sum, group) => sum + group.models.length, 0)
  const busy = pending !== null
  const detailModel = detailId === null
    ? undefined
    : groups.flatMap(group => group.models).find(model => model.id === detailId)
  const detailProvider = detailModel === undefined
    ? undefined
    : providers.find(provider => provider.provider === detailModel.provider)
  const closeDetail = useCallback(() => { setDetailId(null) }, [])
  return (
    <div className={css.stack}>
      <section className={css.section} aria-labelledby="gateway-models-heading">
        <div className={css.sectionHead}>
          <h2 id="gateway-models-heading" className={css.sectionTitle}>{t("models_title")}</h2>
          <span className={css.muted}>{t("models_count", { count: query.trim() === "" && providerFilter === "" ? models : visible })}</span>
        </div>
        <div className={css.filters}>
          <label className={css.field} htmlFor={searchId}>
            <span className={css.label}>{t("models_search_label")}</span>
            <input
              id={searchId}
              className={css.input}
              type="search"
              value={query}
              placeholder={t("models_search_placeholder")}
              onChange={(event) => onQuery(event.target.value)}
            />
          </label>
          <label className={css.field} htmlFor={filterId}>
            <span className={css.label}>{t("models_filter_provider")}</span>
            <select
              id={filterId}
              className={css.input}
              value={providerFilter}
              onChange={(event) => onProviderFilter(event.target.value)}
            >
              <option value="">{t("models_all_providers")}</option>
              {providers.map(provider => (
                <option key={provider.provider} value={provider.provider}>{provider.displayName}</option>
              ))}
            </select>
          </label>
        </div>
        {groups.length === 0 ? <p className={css.notice}>{t("models_empty")}</p> : null}
        <div className={css.modelGroups}>
          {groups.map((group) => {
            const { allVisible, hiddenCount } = groupHiddenState(group)
            return (
              <section key={group.provider} className={css.modelGroup} data-gateway-model-group={group.provider}>
                <div className={css.groupHead}>
                  <div className={css.groupHeadMain}>
                    <h3 className={css.groupTitle}>{group.displayName}</h3>
                    <span className={css.metaChip}>{group.provider}</span>
                    <span className={css.muted}>{t("models_count", { count: group.models.length })}</span>
                  </div>
                  <span className={css.groupToggle} data-gateway-group-toggle={group.provider}>
                    <Tooltip label={t("model_group_hint")} side="top">
                      <span className={css.toggleControl}>
                        <Switch
                          checked={allVisible}
                          onChange={() => onToggleGroup(group)}
                          disabled={busy}
                          label={t("model_group_toggle_label", {
                            action: allVisible ? t("model_group_hide_all_action") : t("model_group_show_all_action"),
                            provider: group.displayName,
                          })}
                          title={t("model_group_hint")}
                        />
                        <span className={css.toggleText}>
                          {allVisible ? t("model_group_all_shown") : t("model_group_some_hidden", { count: hiddenCount })}
                        </span>
                      </span>
                    </Tooltip>
                  </span>
                </div>
                <div className={css.modelList}>
                  {group.models.map((model) => (
                    <div key={model.id} className={css.modelRow} data-gateway-model={model.id}>
                      <button
                        type="button"
                        className={css.modelRowMain}
                        onClick={() => { setDetailId(model.id) }}
                        aria-label={t("model_detail_open_label", { model: model.displayName })}
                        data-gateway-model-open={model.id}
                      >
                        <span className={css.modelName}>{model.displayName}</span>
                        <span className={css.modelId}>{model.id}</span>
                      </button>
                      <div className={css.modelToggles}>
                        <Tooltip label={t("model_hidden_hint")} side="top">
                          <span className={css.toggleControl}>
                            <span data-gateway-toggle-hidden={model.id}>
                              <Switch
                                checked={model.hidden}
                                onChange={() => onToggleHidden(model)}
                                disabled={busy}
                                label={t("model_toggle_hidden_label", { action: model.hidden ? t("model_unhide_action") : t("model_hidden_action"), model: model.id })}
                                title={t("model_hidden_hint")}
                              />
                            </span>
                            <span className={css.toggleText}>{t("model_hidden_action")}</span>
                          </span>
                        </Tooltip>
                        <Tooltip label={t("model_blocked_hint")} side="top">
                          <span className={css.toggleControl}>
                            <span data-gateway-toggle-blocked={model.id}>
                              <Switch
                                checked={model.blocked}
                                onChange={() => onToggleBlocked(model)}
                                disabled={busy}
                                label={t("model_toggle_blocked_label", { action: model.blocked ? t("model_unblock_action") : t("model_block_action"), model: model.id })}
                                title={t("model_blocked_hint")}
                              />
                            </span>
                            <span className={css.toggleText}>{t("model_block_action")}</span>
                          </span>
                        </Tooltip>
                      </div>
                      <ModelHoverPanel model={model} t={t} />
                    </div>
                  ))}
                </div>
              </section>
            )
          })}
        </div>
      </section>
      {detailModel === undefined ? null : (
        <ModelDetailDialog
          model={detailModel}
          provider={detailProvider}
          aliasValue={aliases[detailModel.id] ?? detailModel.alias ?? ""}
          t={t}
          busy={busy}
          onAliasChange={(value) => onAliasChange(detailModel.id, value)}
          onSaveAlias={() => onSaveAlias(detailModel)}
          onToggleHidden={() => onToggleHidden(detailModel)}
          onToggleBlocked={() => onToggleBlocked(detailModel)}
          onClose={closeDetail}
        />
      )}
    </div>
  )
}

function ModelHoverPanel(props: {
  readonly model: ModelView
  readonly t: Translate
}): ReactNode {
  const { model, t } = props
  return (
    <div className={css.modelHover} data-gateway-model-hover={model.id}>
      <span className={css.hoverId}>{model.id}</span>
      <div className={css.hoverFlags}>
        {modelFlagLines(model, t).map(line => <span key={line} className={css.hoverFlag}>{line}</span>)}
      </div>
      {model.contextWindow === undefined && model.maxTokens === undefined ? null : (
        <div className={css.hoverFlags}>
          {model.contextWindow === undefined ? null : <span className={css.hoverFlag}>{t("model_context", { value: formatCount(model.contextWindow) })}</span>}
          {model.maxTokens === undefined ? null : <span className={css.hoverFlag}>{t("model_max", { value: formatCount(model.maxTokens) })}</span>}
        </div>
      )}
    </div>
  )
}

function ModelDetailDialog(props: {
  readonly model: ModelView
  readonly provider: ProviderView | undefined
  readonly aliasValue: string
  readonly t: Translate
  readonly busy: boolean
  readonly onAliasChange: (value: string) => void
  readonly onSaveAlias: () => void
  readonly onToggleHidden: () => void
  readonly onToggleBlocked: () => void
  readonly onClose: () => void
}): ReactNode {
  const {
    model, provider, aliasValue, t, busy,
    onAliasChange, onSaveAlias, onToggleHidden, onToggleBlocked, onClose,
  } = props
  return (
    <Modal
      open
      onClose={onClose}
      title={t("model_detail_title")}
      closeLabel={t("model_detail_close")}
      className={css.detailModal}
    >
      <div className={css.detailBody} data-gateway-model-detail={model.id}>
        <div className={css.detailHead}>
          <h3 className={css.modalTitle}>{model.displayName}</h3>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            data-modal-autofocus=""
            data-gateway-model-detail-close={model.id}
          >
            {t("model_detail_close")}
          </Button>
        </div>
        <div className={css.detailMeta}>
          <span className={css.mono}>{model.id}</span>
          <span className={css.metaChip}>{provider?.displayName ?? model.provider}</span>
        </div>
        <div className={css.detailSwitches}>
          <div className={css.detailSwitchItem}>
            <Tooltip label={t("model_hidden_hint")} side="top">
              <span className={css.toggleControl}>
                <Switch
                  checked={model.hidden}
                  onChange={onToggleHidden}
                  disabled={busy}
                  label={t("model_toggle_hidden_label", { action: model.hidden ? t("model_unhide_action") : t("model_hidden_action"), model: model.id })}
                  title={t("model_hidden_hint")}
                />
                <span className={css.toggleText}>{t("model_hidden_action")}</span>
              </span>
            </Tooltip>
            <p className={css.detailHint}>{t("model_hidden_hint")}</p>
          </div>
          <div className={css.detailSwitchItem}>
            <Tooltip label={t("model_blocked_hint")} side="top">
              <span className={css.toggleControl}>
                <Switch
                  checked={model.blocked}
                  onChange={onToggleBlocked}
                  disabled={busy}
                  label={t("model_toggle_blocked_label", { action: model.blocked ? t("model_unblock_action") : t("model_block_action"), model: model.id })}
                  title={t("model_blocked_hint")}
                />
                <span className={css.toggleText}>{t("model_block_action")}</span>
              </span>
            </Tooltip>
            <p className={css.detailHint}>{t("model_blocked_hint")}</p>
          </div>
        </div>
        <div className={css.detailAlias}>
          <label className={css.field}>
            <span className={css.label}>{t("model_alias")}</span>
            <input
              className={css.input}
              value={aliasValue}
              placeholder={t("model_alias_placeholder")}
              onChange={(event) => onAliasChange(event.target.value)}
            />
          </label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onSaveAlias}
            disabled={busy}
            aria-label={t("model_save_alias_label", { model: model.id })}
            data-gateway-save-alias={model.id}
          >
            {t("model_save_alias")}
          </Button>
        </div>
        <ul className={css.detailList}>
          <li>{t("model_flag_served", { value: yesNo(model.served, t) })}</li>
          <li>{t("model_flag_selectable", { value: yesNo(model.selectable, t) })}</li>
          {model.contextWindow === undefined ? null : <li>{t("model_context", { value: formatCount(model.contextWindow) })}</li>}
          {model.maxTokens === undefined ? null : <li>{t("model_max", { value: formatCount(model.maxTokens) })}</li>}
          <li>{t("model_provider_enabled", { value: yesNo(model.providerEnabled, t) })}</li>
        </ul>
      </div>
    </Modal>
  )
}

function KeysTab(props: {
  readonly keys: readonly KeyView[]
  readonly t: Translate
  readonly pending: string | null
  readonly agent: string
  readonly label: string
  readonly allowText: string
  readonly formError: string | null
  readonly onAgent: (value: string) => void
  readonly onLabel: (value: string) => void
  readonly onAllow: (value: string) => void
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => void
  readonly onRevoke: (key: KeyView) => void
}): ReactNode {
  const { keys, t, pending, agent, label, allowText, formError, onAgent, onLabel, onAllow, onSubmit, onRevoke } = props
  const agentId = useId()
  const labelId = useId()
  const allowId = useId()
  const busy = pending !== null
  return (
    <div className={css.stack}>
      <section className={css.section} aria-labelledby="gateway-keys-issue-heading">
        <div className={css.sectionHead}>
          <h2 id="gateway-keys-issue-heading" className={css.sectionTitle}>{t("keys_issue_title")}</h2>
        </div>
        <form className={css.issueForm} onSubmit={onSubmit}>
          <label className={css.field} htmlFor={agentId}>
            <span className={css.label}>{t("keys_agent_label")}</span>
            <input id={agentId} className={css.input} value={agent} placeholder={t("keys_agent_placeholder")} onChange={(event) => onAgent(event.target.value)} />
          </label>
          <label className={css.field} htmlFor={labelId}>
            <span className={css.label}>{t("keys_label_label")}</span>
            <input id={labelId} className={css.input} value={label} placeholder={t("keys_label_placeholder")} onChange={(event) => onLabel(event.target.value)} />
          </label>
          <label className={css.fieldWide} htmlFor={allowId}>
            <span className={css.label}>{t("keys_allow_label")}</span>
            <input id={allowId} className={css.input} value={allowText} placeholder={t("keys_allow_placeholder")} onChange={(event) => onAllow(event.target.value)} />
            <span className={css.hint}>{t("keys_allow_hint")}</span>
          </label>
          <div className={css.formActions}>
            <button type="submit" className={`${css.btn} ${css.btnPrimary}`} disabled={busy} data-gateway-issue-key="">
              {pending === "issue-key" ? t("keys_issuing") : t("keys_issue_action")}
            </button>
          </div>
        </form>
        {formError === null ? null : <p className={css.alertError} role="alert">{formError}</p>}
      </section>

      <section className={css.section} aria-labelledby="gateway-keys-list-heading">
        <div className={css.sectionHead}>
          <h2 id="gateway-keys-list-heading" className={css.sectionTitle}>{t("keys_list_title")}</h2>
          <span className={css.muted}>{formatCount(keys.length)}</span>
        </div>
        {keys.length === 0
          ? <p className={css.notice}>{t("keys_empty")}</p>
          : (
            <div className={css.tableWrap}>
              <table className={css.table}>
                <thead>
                  <tr>
                    <th scope="col">{t("keys_id")}</th>
                    <th scope="col">{t("keys_agent")}</th>
                    <th scope="col">{t("keys_label")}</th>
                    <th scope="col">{t("keys_allow")}</th>
                    <th scope="col">{t("keys_key_hint")}</th>
                    <th scope="col">{t("keys_created_at")}</th>
                    <th scope="col">{t("keys_status")}</th>
                    <th scope="col" aria-label={t("keys_status")} />
                  </tr>
                </thead>
                <tbody>
                  {keys.map((key) => (
                    <tr key={key.id} data-gateway-key={key.id}>
                      <td className={css.mono}>{key.id}</td>
                      <td>{key.agent}</td>
                      <td>{key.label === "" ? t("common_dash") : key.label}</td>
                      <td className={css.mono}>{formatAllowList(key.allow)}</td>
                      <td className={css.mono}>{key.keyHint}</td>
                      <td>{formatDateTime(key.createdAt)}</td>
                      <td>
                        <span className={`${css.badge} ${key.revoked ? css.badgeOff : css.badgeOn}`}>
                          {key.revoked ? t("keys_status_revoked") : t("keys_status_active")}
                        </span>
                        {key.revokedAt === undefined ? null : <div className={css.subtle}>{t("keys_revoked_at", { time: formatDateTime(key.revokedAt) })}</div>}
                      </td>
                      <td className={css.cellActions}>
                        {key.revoked ? null : (
                          <button
                            type="button"
                            className={`${css.btn} ${css.btnDanger} ${css.btnSmall}`}
                            onClick={() => onRevoke(key)}
                            disabled={busy}
                            aria-label={t("keys_revoke_label", { id: key.id })}
                            data-gateway-revoke={key.id}
                          >
                            {pending === `revoke:${key.id}` ? t("keys_revoking") : t("keys_revoke_action")}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </section>
    </div>
  )
}

function IssuedKeyDialog(props: {
  readonly issued: IssuedKey
  readonly t: Translate
  readonly onClose: () => void
}): ReactNode {
  const { issued, t, onClose } = props
  const titleId = useId()
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onClose()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => { document.removeEventListener("keydown", onKeyDown) }
  }, [onClose])
  return (
    <div className={css.modalBackdrop} role="presentation">
      <div className={css.modal} role="dialog" aria-modal="true" aria-labelledby={titleId} data-gateway-issued-key="">
        <h2 id={titleId} className={css.modalTitle}>{t("keys_issued_title")}</h2>
        <p className={css.warning}>{t("keys_issued_warning")}</p>
        <label className={css.field}>
          <span className={css.label}>{t("keys_issued_value_label")}</span>
          <input
            className={`${css.input} ${css.secretInput}`}
            readOnly
            value={issued.key}
            aria-label={t("keys_issued_value_label")}
            onFocus={(event) => { event.currentTarget.select() }}
          />
        </label>
        <div className={css.modalActions}>
          <button type="button" className={`${css.btn} ${css.btnPrimary}`} onClick={onClose} autoFocus>
            {t("keys_close")}
          </button>
        </div>
      </div>
    </div>
  )
}

function UsageTable(props: {
  readonly title: string
  readonly testId: string
  readonly rows: readonly UsageBucketView[]
  readonly t: Translate
}): ReactNode {
  const { title, testId, rows, t } = props
  if (rows.length === 0) return null
  const headingId = `${testId}-heading`
  return (
    <section className={css.section} aria-labelledby={headingId}>
      <div className={css.sectionHead}>
        <h2 id={headingId} className={css.sectionTitle}>{title}</h2>
      </div>
      <div className={css.tableWrap}>
        <table className={css.table} data-gateway-usage-table={testId}>
          <thead>
            <tr>
              <th scope="col">{t("usage_table_key")}</th>
              <th scope="col">{t("usage_table_calls")}</th>
              <th scope="col">{t("usage_table_ok")}</th>
              <th scope="col">{t("usage_table_failed")}</th>
              <th scope="col">{t("usage_table_input")}</th>
              <th scope="col">{t("usage_table_output")}</th>
              <th scope="col">{t("usage_table_avg_ms")}</th>
              <th scope="col">{t("usage_table_cost_cny")}</th>
              <th scope="col">{t("usage_table_cost_usd")}</th>
              <th scope="col">{t("usage_table_unpriced")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.key}>
                <td className={css.mono}>{row.key}</td>
                <td className={css.num}>{formatCount(row.calls)}</td>
                <td className={css.num}>{formatCount(row.ok)}</td>
                <td className={css.num}>{formatCount(row.failed)}</td>
                <td className={css.num}>{formatCount(row.inputTokens)}</td>
                <td className={css.num}>{formatCount(row.outputTokens)}</td>
                <td className={css.num}>{formatDuration(row.avgMs)}</td>
                <td className={css.num}>{formatMicros(row.costCny, "CNY")}</td>
                <td className={css.num}>{formatMicros(row.costUsd, "USD")}</td>
                <td className={css.num}>{formatCount(row.unpriced)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function BalanceCard(props: {
  readonly row: BalanceRowView
  readonly t: Translate
}): ReactNode {
  const { row, t } = props
  return (
    <article className={css.balanceCard} data-gateway-balance={row.provider}>
      <div className={css.cardHead}>
        <div className={css.cardTitleRow}>
          <h3 className={css.cardTitle}>{row.displayName}</h3>
          <span className={css.metaChip}>{row.provider}</span>
        </div>
        <span className={`${css.badge} ${row.available ? css.badgeOn : css.badgeOff}`}>
          {row.available ? t("balance_available") : t("balance_unavailable")}
        </span>
      </div>
      {row.available ? (
        <div className={css.balanceSummary}>
          {row.remaining === undefined ? null : (
            <div className={css.balanceMetric}>
              <span className={css.statLabel}>{t("balance_remaining")}</span>
              <strong className={css.balanceValue}>{formatQuotaValue(row.remaining, "money", row.currency)}</strong>
            </div>
          )}
          {row.total === undefined ? null : (
            <div className={css.balanceMetric}>
              <span className={css.statLabel}>{t("balance_total")}</span>
              <span>{formatQuotaValue(row.total, "money", row.currency)}</span>
            </div>
          )}
          {row.used === undefined ? null : (
            <div className={css.balanceMetric}>
              <span className={css.statLabel}>{t("balance_used")}</span>
              <span>{formatQuotaValue(row.used, "money", row.currency)}</span>
            </div>
          )}
          {row.resetsAt === undefined ? null : (
            <div className={css.balanceMetric}>
              <span className={css.statLabel}>{t("balance_resets_at", { time: formatDateTime(row.resetsAt) })}</span>
            </div>
          )}
        </div>
      ) : (
        <ul className={css.metaList}>
          {row.reason === undefined ? null : <li>{t("balance_reason", { reason: row.reason })}</li>}
          {row.error === undefined ? null : <li className={css.metaError}>{t("balance_error", { message: redactErrorMessage(row.error) })}</li>}
        </ul>
      )}
      <div className={css.windowBlock}>
        <span className={css.label}>{t("balance_windows")}</span>
        {row.windows.length === 0
          ? <span className={css.subtle}>{t("balance_no_windows")}</span>
          : (
            <ul className={css.windowList}>
              {row.windows.map((window) => (
                <li key={window.id} className={css.windowRow}>
                  <span className={css.windowLabel}>{window.label}</span>
                  <span className={css.windowUnit}>{window.unit}</span>
                  {window.remaining === undefined ? null : <span>{t("balance_window_remaining", { value: formatQuotaValue(window.remaining, window.unit, window.currency) })}</span>}
                  {window.total === undefined ? null : <span>{t("balance_window_total", { value: formatQuotaValue(window.total, window.unit, window.currency) })}</span>}
                  {window.used === undefined ? null : <span>{t("balance_window_used", { value: formatQuotaValue(window.used, window.unit, window.currency) })}</span>}
                  {window.resetsAt === undefined ? null : <span>{t("balance_window_resets_at", { time: formatDateTime(window.resetsAt) })}</span>}
                </li>
              ))}
            </ul>
          )}
      </div>
    </article>
  )
}

function UsageTab(props: {
  readonly usage: UsageView | null
  readonly balance: BalanceView | null
  readonly days: number
  readonly t: Translate
  readonly onDays: (days: number) => void
}): ReactNode {
  const { usage, balance, days, t, onDays } = props
  if (usage === null) return null
  const totals = usage.totals
  const bars = buildDayBars(usage.byDay)
  const chartWidth = 360
  const chartHeight = 72
  const chartTop = 8
  const chartBottom = 20
  const innerWidth = chartWidth - 8
  const slot = bars.length > 0 ? innerWidth / bars.length : innerWidth
  const barWidth = Math.max(4, Math.min(28, slot - 4))
  return (
    <div className={css.stack}>
      <section className={css.section} aria-labelledby="gateway-usage-heading">
        <div className={css.sectionHead}>
          <div className={css.cardTitleRow}>
            <h2 id="gateway-usage-heading" className={css.sectionTitle}>{t("usage_title")}</h2>
            <span className={css.muted}>{t("usage_window", { from: usage.fromDay, to: usage.toDay })}</span>
          </div>
          <div className={css.daysGroup} role="group" aria-label={t("usage_days_label")}>
            {DAY_OPTIONS.map(option => (
              <button
                key={option}
                type="button"
                className={days === option ? `${css.btn} ${css.btnPrimary} ${css.btnSmall}` : `${css.btn} ${css.btnGhost} ${css.btnSmall}`}
                aria-pressed={days === option}
                onClick={() => onDays(option)}
                data-gateway-days={String(option)}
              >
                {option === 1 ? t("usage_days_today") : t("usage_days_option", { days: option })}
              </button>
            ))}
          </div>
        </div>
        <p className={css.hint}>{t("usage_cost_note")}</p>
        {totals.calls === 0 ? <p className={css.notice}>{t("usage_empty")}</p> : null}
        <div className={css.usageStats}>
          <div className={css.statCard}>
            <span className={css.statLabel}>{t("usage_calls")}</span>
            <strong className={css.statValue}>{formatCount(totals.calls)}</strong>
            <span className={css.statMeta}>{t("usage_ok")} {formatCount(totals.ok)} · {t("usage_failed")} {formatCount(totals.failed)} · {t("usage_stream")} {formatCount(totals.stream)}</span>
          </div>
          <div className={css.statCard}>
            <span className={css.statLabel}>{t("usage_input_tokens")}</span>
            <strong className={css.statValue}>{formatCount(totals.inputTokens)}</strong>
            <span className={css.statMeta}>{t("usage_output_tokens")} {formatCount(totals.outputTokens)}</span>
          </div>
          <div className={css.statCard}>
            <span className={css.statLabel}>{t("usage_cost_cny")}</span>
            <strong className={css.statValueSmall}>{formatMicros(totals.costCny, "CNY")}</strong>
            <span className={css.statMeta}>{t("usage_cost_usd")} {formatMicros(totals.costUsd, "USD")} · {t("usage_unpriced")} {formatCount(totals.unpriced)}</span>
          </div>
          <div className={css.statCard}>
            <span className={css.statLabel}>{t("usage_avg_ms")}</span>
            <strong className={css.statValueSmall}>{formatDuration(totals.avgMs)}</strong>
            <span className={css.statMeta}>{t("usage_p95_ms")} {formatDuration(totals.p95Ms)}</span>
          </div>
          <div className={css.statCard}>
            <span className={css.statLabel}>{t("usage_first_byte_avg")}</span>
            <strong className={css.statValueSmall}>{formatDuration(usage.firstByte.avgMs)}</strong>
            <span className={css.statMeta}>{t("usage_first_byte_p95")} {formatDuration(usage.firstByte.p95Ms)}</span>
          </div>
        </div>
        {usage.byCode.length === 0 ? null : (
          <div className={css.codeRow} aria-label={t("usage_by_code")}>
            <span className={css.label}>{t("usage_by_code")}</span>
            {usage.byCode.map(entry => (
              <span key={entry.code} className={css.codeChip}>
                <span className={css.mono}>{entry.code}</span>
                <strong>{formatCount(entry.calls)}</strong>
              </span>
            ))}
          </div>
        )}
        <section className={css.section} aria-labelledby="gateway-usage-day-heading">
          <div className={css.sectionHead}>
            <h3 id="gateway-usage-day-heading" className={css.sectionTitle}>{t("usage_by_day")}</h3>
          </div>
          <div className={css.chartWrap}>
            <svg
              className={css.chart}
              viewBox={`0 0 ${String(chartWidth)} ${String(chartHeight + chartBottom)}`}
              role="img"
              aria-label={t("usage_chart_label")}
              data-gateway-day-chart=""
            >
              {bars.map((bar, index) => {
                const height = bar.calls === 0 ? 2 : Math.max(3, Math.round(bar.ratio * chartHeight))
                const x = 4 + index * slot + Math.max(0, (slot - barWidth) / 2)
                const y = chartTop + chartHeight - height
                return (
                  <g key={bar.day}>
                    <rect
                      x={x}
                      y={y}
                      width={barWidth}
                      height={height}
                      rx={2}
                      className={bar.failed > 0 && bar.ok === 0 ? css.barFailed : css.bar}
                    >
                      <title>{t("usage_chart_day_title", { day: bar.day, calls: bar.calls, ok: bar.ok, failed: bar.failed })}</title>
                    </rect>
                    {bars.length <= 10 || index === 0 || index === bars.length - 1
                      ? <text x={x + barWidth / 2} y={chartTop + chartHeight + 13} textAnchor="middle" className={css.chartLabel}>{bar.day.slice(5)}</text>
                      : null}
                  </g>
                )
              })}
            </svg>
          </div>
        </section>
      </section>

      <UsageTable title={t("usage_by_provider")} testId="provider" rows={usage.byProvider} t={t} />
      <UsageTable title={t("usage_by_model")} testId="model" rows={usage.byModel} t={t} />
      <UsageTable title={t("usage_by_agent")} testId="agent" rows={usage.byAgent} t={t} />

      <section className={css.section} aria-labelledby="gateway-balance-heading">
        <div className={css.sectionHead}>
          <div className={css.cardTitleRow}>
            <h2 id="gateway-balance-heading" className={css.sectionTitle}>{t("balance_title")}</h2>
            {balance === null ? null : <span className={css.muted}>{t("balance_checked_at", { time: formatDateTime(balance.checkedAt) })}</span>}
          </div>
        </div>
        {balance === null || balance.providers.length === 0
          ? <p className={css.notice}>{t("balance_empty")}</p>
          : (
            <div className={css.providerGrid}>
              {balance.providers.map(row => <BalanceCard key={row.provider} row={row} t={t} />)}
            </div>
          )}
      </section>
    </div>
  )
}
