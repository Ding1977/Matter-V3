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
import {
  Button, IconApiOutlineRegular, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconDeliverDocRegular,
  IconEyeOutlineRegular, IconPlayOutlineRegular, IconSpeakerOutlineRegular, IconTerminalOutlineRegular,
  IconThinkOutlineRegular, Menu, Modal, RiskConfirmation, SegmentedTabs, Switch, Toast, Tooltip,
  type MenuEntry, type SegmentedTab,
} from "@deepseek-ai/dsh-client-ui-primitives/client"
import {
  GATEWAY_ERROR_KEYS,
  actualCostView,
  buildDayBars,
  buildFailureReasons,
  buildHourBars,
  buildModelsView,
  buildOverviewView,
  filterModelGroups,
  formatAllowList,
  formatCount,
  formatDateTime,
  formatDuration,
  formatMicros,
  formatQuotaValue,
  formatTokenCount,
  groupModelsByProvider,
  groupVisibilitySummary,
  isDisplayableResetAt,
  isModelHidden,
  modelPlanAllowance,
  parseAllowList,
  redactErrorMessage,
  toBalanceView,
  toUsageView,
  type ActualCostView,
  type BalanceRowView,
  type BalanceWindowView,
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

const DAY_OPTIONS = [1, 7, 30, 90] as const
const PROVIDER_STATUS_FILTERS = ["enabled", "disabled", "all"] as const
type ProviderStatusFilter = (typeof PROVIDER_STATUS_FILTERS)[number]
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
  const modelSequence = useRef(0)
  const balanceSequence = useRef(0)
  const balanceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const [tab, setTab] = useState<TabId>("overview")
  const [days, setDays] = useState<number>(1)
  const [overview, setOverview] = useState<OverviewView | null>(null)
  const [usage, setUsage] = useState<UsageView | null>(null)
  const [balance, setBalance] = useState<BalanceView | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [balancePending, setBalancePending] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<{ readonly seq: number; readonly text: string } | null>(null)
  const toastSequence = useRef(0)
  const [pending, setPending] = useState<string | null>(null)

  const [modelQuery, setModelQuery] = useState("")
  const [providerFilter, setProviderFilter] = useState("")
  const [aliasDrafts, setAliasDrafts] = useState<Readonly<Record<string, string>>>({})
  const [agent, setAgent] = useState("dsh")
  const [label, setLabel] = useState("")
  const [allowText, setAllowText] = useState("*")
  const [formError, setFormError] = useState<string | null>(null)
  const [issued, setIssued] = useState<IssuedKey | null>(null)
  const [revokeTarget, setRevokeTarget] = useState<KeyView | null>(null)
  const [revokeAcknowledged, setRevokeAcknowledged] = useState(false)

  const refreshBalance = useCallback(async (): Promise<void> => {
    const seq = ++balanceSequence.current
    if (balanceTimer.current !== undefined) {
      clearTimeout(balanceTimer.current)
      balanceTimer.current = undefined
    }
    try {
      const raw = await requestJson<unknown>(fetchImpl, basePath, "/balance")
      if (seq !== balanceSequence.current) return
      setBalance(toBalanceView(raw))
      const refreshing = isRecord(raw) && raw.refreshing === true
      setBalancePending(refreshing)
      if (refreshing) {
        balanceTimer.current = setTimeout(() => { void refreshBalance() }, 1_500)
      }
    } catch {
      if (seq === balanceSequence.current) setBalancePending(false)
    }
  }, [basePath, fetchImpl])

  useEffect(() => () => {
    if (balanceTimer.current !== undefined) clearTimeout(balanceTimer.current)
  }, [])

  const load = useCallback(async (silent: boolean): Promise<void> => {
    const seq = ++sequence.current
    if (silent) setRefreshing(true)
    else setLoading(true)
    try {
      const query = `?days=${String(days)}`
      const [providersRaw, keysRaw, usageRaw, modelsRaw] = await Promise.all([
        requestJson<unknown>(fetchImpl, basePath, "/providers"),
        requestJson<unknown>(fetchImpl, basePath, "/keys"),
        requestJson<unknown>(fetchImpl, basePath, `/usage${query}`),
        requestJson<unknown>(fetchImpl, basePath, "/models"),
      ])
      if (seq !== sequence.current) return
      modelSequence.current += 1
      const raw = {
        generatedAt: isRecord(usageRaw) && typeof usageRaw.generatedAt === "string" ? usageRaw.generatedAt : "",
        providers: isRecord(providersRaw) ? providersRaw.providers : undefined,
        keys: isRecord(keysRaw) ? keysRaw.keys : undefined,
        usage: usageRaw,
        models: isRecord(modelsRaw) ? modelsRaw.models : [],
      }
      setOverview(buildOverviewView(raw, raw))
      setUsage(isRecord(usageRaw) ? toUsageView(usageRaw) : null)
      setError(null)
      void refreshBalance()
    } catch (caught) {
      if (seq !== sequence.current) return
      setError(t("load_failed", { message: describeError(caught, t) }))
    } finally {
      if (seq === sequence.current) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [basePath, days, fetchImpl, t, refreshBalance])

  useEffect(() => {
    void load(false)
  }, [load])

  /** Refresh only the lightweight model list after a model overlay edit. */
  const refreshModels = useCallback(async (): Promise<void> => {
    const seq = ++modelSequence.current
    try {
      const modelsRaw = await requestJson<unknown>(fetchImpl, basePath, "/models")
      if (seq !== modelSequence.current) return
      const models = buildModelsView(modelsRaw)
      setOverview((previous) => {
        if (previous === null) return previous
        const providers = previous.providers.map((provider) => {
          const providerModels = models.filter(model => model.provider === provider.provider)
          return {
            ...provider,
            availableCount: providerModels.filter(model => model.providerEnabled && model.served && !model.hidden && !model.blocked).length,
          }
        })
        return {
          ...previous,
          models,
          providers,
          modelGroups: groupModelsByProvider(providers, models),
        }
      })
    } catch {
      // Keep the optimistic view; the next full load reconciles.
    }
  }, [basePath, fetchImpl])

  /** Apply a model overlay patch to local state before the server answers. */
  const applyLocalModelPatch = useCallback((
    provider: string,
    modelIds: readonly string[],
    patch: { readonly hidden?: boolean; readonly blocked?: boolean; readonly alias?: string },
  ): void => {
    const targets = new Set(modelIds.map(model => `${provider}/${model}`))
    setOverview((previous) => {
      if (previous === null) return previous
      const apply = (model: ModelView): ModelView => {
        if (!targets.has(model.id)) return model
        const next: ModelView = {
          ...model,
          ...(patch.hidden === undefined ? {} : { hidden: patch.hidden }),
          ...(patch.blocked === undefined ? {} : { blocked: patch.blocked }),
        }
        if (patch.alias === undefined) return next
        if (patch.alias.trim() === "") {
          const withoutAlias = { ...next }
          delete (withoutAlias as { alias?: string }).alias
          return withoutAlias
        }
        return { ...next, alias: patch.alias }
      }
      const models = previous.models.map(apply)
      const modelGroups = previous.modelGroups.map(group => (
        group.provider === provider ? { ...group, models: group.models.map(apply) } : group
      ))
      return { ...previous, models, modelGroups }
    })
  }, [])

  async function runAction<T>(
    actionId: string,
    action: () => Promise<T>,
    describeSuccess: (value: T) => string,
  ): Promise<T | undefined> {
    setPending(actionId)
    setError(null)
    setToast(null)
    try {
      const value = await action()
      setToast({ seq: ++toastSequence.current, text: describeSuccess(value) })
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
    setToast(null)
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
    setPending(`model:${model.id}`)
    setError(null)
    setToast(null)
    applyLocalModelPatch(model.provider, [model.model], patch)
    try {
      await requestJson<unknown>(fetchImpl, basePath, "/models", {
        method: "PATCH",
        body: { provider: model.provider, model: model.model, ...patch },
      })
      setToast({ seq: ++toastSequence.current, text: t("action_model_updated") })
      await refreshModels()
      return true
    } catch (caught) {
      setError(t("action_failed", { message: describeError(caught, t) }))
      await refreshModels()
      return false
    } finally {
      setPending(null)
    }
  }

  const toggleGroupVisibility = async (group: ModelGroupView): Promise<void> => {
    const show = !groupVisibilitySummary(group).allVisible
    const modelIds = group.models.map(model => model.model)
    setPending(`group:${group.provider}`)
    setError(null)
    setToast(null)
    applyLocalModelPatch(group.provider, modelIds, show ? { hidden: false, blocked: false } : { hidden: true })
    try {
      await requestJson<unknown>(fetchImpl, basePath, "/models", {
        method: "PATCH",
        body: {
          provider: group.provider,
          models: modelIds,
          ...(show ? { hidden: false, blocked: false } : { hidden: true }),
        },
      })
      setToast({ seq: ++toastSequence.current, text: show ? t("action_models_shown") : t("action_models_hidden") })
      await refreshModels()
    } catch (caught) {
      setError(t("action_failed", { message: describeError(caught, t) }))
      await refreshModels()
    } finally {
      setPending(null)
    }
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

  const tabIdPrefix = useId()
  const tabItem = (id: TabId): SegmentedTab<TabId> => ({
    value: id,
    label: <span data-gateway-tab={id}>{t(`tab_${id}`)}</span>,
    id: `${tabIdPrefix}tab-${id}`,
    panelId: `${tabIdPrefix}tabpanel`,
  })
  const tabItems: readonly [SegmentedTab<TabId>, ...SegmentedTab<TabId>[]] = [
    tabItem("overview"), tabItem("models"), tabItem("keys"), tabItem("usage"),
  ]
  const activeTab = tabItems.find((item) => item.value === tab) ?? tabItems[0]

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
              onClick={() => { void refreshCatalog() }}
              disabled={refreshing || pending !== null}
              aria-busy={refreshing || pending === "catalog:*"}
              data-gateway-refresh-catalog=""
            >
              {pending === "catalog:*" ? t("catalog_refreshing") : refreshing ? t("refreshing") : t("refresh")}
            </button>
          </div>
        </header>

        <SegmentedTabs
          items={tabItems}
          value={tab}
          onChange={changeTab}
          label={t("tabs_label")}
          className={css.tabsBar}
        />

        {error === null || overview === null ? null : <p className={css.alertError} role="alert" data-gateway-error="">{error}</p>}
        {toast === null ? null : <Toast key={toast.seq} text={toast.text} tone="success" onDone={() => { setToast(null) }} />}

        {loading && overview === null
          ? <GatewaySkeleton label={t("loading")} />
          : overview === null
            ? (
              <section className={css.loadError} aria-labelledby="gateway-load-error-heading">
                <p id="gateway-load-error-heading" className={css.alertError} role="alert" data-gateway-error="">{error ?? t("retry_hint")}</p>
                <p className={css.loadErrorHint}>{t("retry_hint")}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => { void load(false) }}
                  data-gateway-retry=""
                >
                  {t("retry")}
                </Button>
              </section>
            )
            : (
            <div className={css.tabBody} role="tabpanel" id={activeTab.panelId} aria-labelledby={activeTab.id}>
              {tab === "overview" ? (
                <OverviewTab
                  overview={overview}
                  balance={balance ?? overview.balance}
                  balanceLoading={balancePending}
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
                  balance={balance ?? overview?.balance ?? null}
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
                  onToggleHidden={(model) => {
                    void patchModel(model, isModelHidden(model)
                      ? { hidden: false, blocked: false }
                      : { hidden: true })
                  }}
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
                  onRevoke={(key) => {
                    setRevokeAcknowledged(false)
                    setRevokeTarget(key)
                  }}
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
      {revokeTarget === null ? null : (
        <RiskConfirmation
          open
          title={t("keys_revoke_confirm_title", { id: revokeTarget.id })}
          description={t("keys_revoke_confirm_description")}
          acknowledgeLabel={t("keys_revoke_confirm_acknowledge")}
          cancelLabel={t("keys_revoke_cancel")}
          closeLabel={t("keys_revoke_confirm_close_label")}
          confirmLabel={t("keys_revoke_confirm_action")}
          acknowledged={revokeAcknowledged}
          disabled={pending === `revoke:${revokeTarget.id}`}
          onAcknowledgedChange={setRevokeAcknowledged}
          onCancel={() => {
            setRevokeTarget(null)
            setRevokeAcknowledged(false)
          }}
          onConfirm={() => {
            const key = revokeTarget
            setRevokeTarget(null)
            setRevokeAcknowledged(false)
            void revokeKey(key)
          }}
        />
      )}
    </div>
  )
}

/** Placeholder geometry shown while the first gateway read is in flight. */
function GatewaySkeleton(props: { readonly label: string }): ReactNode {
  return (
    <div className={css.skeleton} role="status" aria-busy="true" data-gateway-loading="">
      <span className={css.srOnly}>{props.label}</span>
      <div className={css.skeletonStats} aria-hidden="true">
        {[0, 1, 2].map(index => <span key={index} className={css.skeletonCard} />)}
      </div>
      <div className={css.skeletonRows} aria-hidden="true">
        {[0, 1, 2].map(index => <span key={index} className={css.skeletonRow} />)}
      </div>
    </div>
  )
}

function OverviewTab(props: {
  readonly overview: OverviewView | null
  readonly balance: BalanceView | null
  readonly balanceLoading?: boolean
  readonly t: Translate
  readonly pending: string | null
  readonly days: number
  readonly onToggleProvider: (provider: ProviderView) => void
  readonly onRefreshCatalog: (provider?: string) => void
}): ReactNode {
  const { overview, balance, balanceLoading = false, t, pending, days, onToggleProvider, onRefreshCatalog } = props
  const [detailProviderId, setDetailProviderId] = useState<string | null>(null)
  const [providerStatus, setProviderStatus] = useState<ProviderStatusFilter>("enabled")
  const closeDetail = useCallback(() => { setDetailProviderId(null) }, [])
  if (overview === null) return null
  const availableModels = overview.providers.reduce((sum, provider) => sum + provider.availableCount, 0)
  const actual = actualCostView(overview.usage, balance)
  const enabledProviderCount = overview.providers.filter(provider => provider.enabled).length
  const statusCounts: Readonly<Record<ProviderStatusFilter, number>> = {
    all: overview.providers.length,
    enabled: enabledProviderCount,
    disabled: overview.providers.length - enabledProviderCount,
  }
  const visibleProviders = overview.providers.filter(provider => (
    providerStatus === "all"
      ? true
      : providerStatus === "enabled" ? provider.enabled : !provider.enabled
  ))
  const detailProvider = detailProviderId === null
    ? undefined
    : overview.providers.find(provider => provider.provider === detailProviderId)
  const detailBalanceRow = detailProvider === undefined
    ? undefined
    : balance?.providers.find(row => row.provider === detailProvider.provider)
  return (
    <div className={css.stack}>
      <section className={css.stats} aria-label={t("tab_overview")}>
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
        <div className={css.statCard} data-gateway-actual-cost="">
          <span className={css.statLabel}>{t("usage_actual_cost")}</span>
          <strong className={css.statValueSmall}>{formatMicros(actual.total, "CNY")}</strong>
        </div>
      </section>

      <section className={css.section} aria-labelledby="gateway-providers-heading">
        <div className={css.sectionHead}>
          <h2 id="gateway-providers-heading" className={css.sectionTitle}>{t("providers_title")}</h2>
        </div>
        <div
          className={css.providerFilter}
          role="group"
          aria-label={t("provider_filter_label")}
          data-gateway-provider-filter=""
        >
          {PROVIDER_STATUS_FILTERS.map((group) => {
            const active = providerStatus === group
            return (
              <button
                key={group}
                type="button"
                className={active ? `${css.btn} ${css.btnPrimary} ${css.btnSmall}` : `${css.btn} ${css.btnGhost} ${css.btnSmall}`}
                aria-pressed={active}
                onClick={() => { setProviderStatus(group) }}
                data-gateway-provider-filter-group={group}
              >
                <span>{t(`provider_filter_${group}`)}</span>
                <span className={css.providerFilterCount} data-gateway-provider-filter-count={group}>{formatCount(statusCounts[group])}</span>
              </button>
            )
          })}
        </div>
        {visibleProviders.length === 0 ? (
          <p className={css.notice} data-gateway-provider-filter-empty="">{t(`provider_filter_empty_${providerStatus}`)}</p>
        ) : (
        <div className={css.providerGrid}>
          {visibleProviders.map((provider) => {
            const balanceRow = balance?.providers.find(row => row.provider === provider.provider)
            return (
            <article
              key={provider.provider}
              className={`${css.card} ${css.providerCard}`}
              data-gateway-provider={provider.provider}
              role="button"
              tabIndex={0}
              aria-label={t("provider_detail_open_label", { provider: provider.displayName })}
              onClick={(event) => {
                event.currentTarget.focus()
                setDetailProviderId(provider.provider)
              }}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return
                if (event.key !== "Enter" && event.key !== " ") return
                event.preventDefault()
                setDetailProviderId(provider.provider)
              }}
            >
              <div className={css.cardHead}>
                <div className={css.cardTitleRow}>
                  <h3 className={css.cardTitle}>{provider.displayName}</h3>
                  <span className={css.metaChip}>{provider.provider}</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={provider.enabled}
                  aria-label={t("provider_toggle_label", { provider: provider.displayName })}
                  className={css.providerStatus}
                  data-enabled={provider.enabled ? "true" : "false"}
                  onClick={(event) => {
                    event.stopPropagation()
                    onToggleProvider(provider)
                  }}
                  disabled={pending !== null}
                  data-gateway-provider-toggle={provider.provider}
                >
                  <span className={css.statusDot} aria-hidden="true" data-gateway-provider-status-dot="" />
                  <span>{provider.enabled ? t("provider_enabled") : t("provider_disabled")}</span>
                </button>
              </div>
              <div className={css.badgeRow}>
                {provider.credential === "missing"
                  ? <span className={`${css.badge} ${css.badgeWarn}`}>{t("provider_credential_missing")}</span>
                  : null}
                {provider.stale ? <span className={`${css.badge} ${css.badgeWarn}`}>{t("provider_stale")}</span> : null}
                <span className={css.badge}>{t("provider_models_count", { available: provider.availableCount, total: provider.modelCount })}</span>
              </div>
              <ProviderBalanceSummary
                providerId={provider.provider}
                providerName={provider.displayName}
                row={balanceRow}
                loading={balanceLoading}
                t={t}
                placement="card"
              />
            </article>
            )
          })}
        </div>
        )}
      </section>
      {detailProvider === undefined ? null : (
        <ProviderDetailDialog
          provider={detailProvider}
          balanceRow={detailBalanceRow}
          t={t}
          pending={pending}
          onToggleProvider={onToggleProvider}
          onRefreshCatalog={onRefreshCatalog}
          onClose={closeDetail}
        />
      )}
    </div>
  )
}

function providerBalanceUsed(row: BalanceRowView): number | undefined {
  return quotaUsedValue(row.used, row.total, row.remaining)
}

function providerBalanceUnit(row: BalanceRowView): string {
  return row.windows[0]?.unit ?? "money"
}

function quotaUsedValue(
  used: number | undefined,
  total: number | undefined,
  remaining: number | undefined,
): number | undefined {
  if (used !== undefined && Number.isFinite(used)) return used
  if (total !== undefined && remaining !== undefined
    && Number.isFinite(total) && Number.isFinite(remaining)) {
    return total - remaining
  }
  return undefined
}

function quotaProgressPercent(total: number | undefined, used: number | undefined): number | undefined {
  if (total === undefined || !Number.isFinite(total) || total <= 0) return undefined
  if (used === undefined || !Number.isFinite(used)) return undefined
  const percent = (used / total) * 100
  return Math.max(0, Math.min(100, Math.round(percent * 100) / 100))
}

function sameQuotaValue(left: number | undefined, right: number | undefined): boolean {
  if (left === undefined || right === undefined) return left === right
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false
  const scale = Math.max(1, Math.abs(left), Math.abs(right))
  return Math.abs(left - right) <= 1e-6 * scale
}

function windowMatchesSummary(row: BalanceRowView, window: BalanceWindowView): boolean {
  if (!row.available) return false
  if (row.currency !== undefined && window.currency !== undefined && row.currency !== window.currency) return false
  const rowUsed = quotaUsedValue(row.used, row.total, row.remaining)
  const windowUsed = quotaUsedValue(window.used, window.total, window.remaining)
  if (row.remaining === undefined && row.total === undefined && rowUsed === undefined) return false
  return sameQuotaValue(row.remaining, window.remaining)
    && sameQuotaValue(row.total, window.total)
    && sameQuotaValue(rowUsed, windowUsed)
}

function visibleBalanceWindows(row: BalanceRowView): readonly BalanceWindowView[] {
  const duplicateIndex = row.windows.findIndex(window => windowMatchesSummary(row, window))
  if (duplicateIndex < 0) return row.windows
  return row.windows.filter((_, index) => index !== duplicateIndex)
}

function providerBalancePercent(row: BalanceRowView): number | undefined {
  if (!row.available) return undefined
  if (row.total === undefined || !Number.isFinite(row.total) || row.total <= 0) return undefined
  const used = providerBalanceUsed(row)
  if (used === undefined) return 0
  const percent = (used / row.total) * 100
  return Math.max(0, Math.min(100, Math.round(percent * 100) / 100))
}

function billingModeLabel(mode: string | undefined, t: Translate): string | undefined {
  if (mode === "plan") return t("balance_billing_plan")
  if (mode === "payg") return t("balance_billing_payg")
  return undefined
}

function planFeeText(plan: BalanceRowView["plan"], t: Translate): string {
  if (plan?.amount === undefined) return t("provider_not_provided")
  const money = formatQuotaValue(plan.amount, "money", plan.currency)
  const interval = plan.interval === "monthly"
    ? t("plan_period_month")
    : plan.interval === "yearly" ? t("plan_period_year") : plan.interval
  return interval === undefined || interval === "" ? money : `${money} / ${interval}`
}

function planStatusText(status: string | undefined, t: Translate): string {
  switch (status) {
    case "active": return t("plan_status_active")
    case "trialing": return t("plan_status_trialing")
    case "past_due": return t("plan_status_past_due")
    case "canceled":
    case "cancelled": return t("plan_status_canceled")
    case "incomplete": return t("plan_status_incomplete")
    case undefined: return t("provider_not_provided")
    default: return status
  }
}

function KvRow(props: {
  readonly label: string
  readonly value: ReactNode
  readonly mono?: boolean
  readonly error?: boolean
}): ReactNode {
  return (
    <div className={css.kvRow}>
      <dt>{props.label}</dt>
      <dd className={[props.mono ? css.kvMono : "", props.error ? css.kvError : ""].filter(Boolean).join(" ") || undefined}>
        {props.value}
      </dd>
    </div>
  )
}

function providerBalanceReasonText(reason: string | undefined, t: Translate): string {
  switch (reason) {
    case "no_adapter": return t("provider_balance_no_adapter")
    case "auth": return t("provider_balance_reason_auth")
    case "quota": return t("provider_balance_reason_quota")
    case "upstream-changed": return t("provider_balance_reason_upstream_changed")
    case "network": return t("provider_balance_reason_network")
    case "timeout": return t("provider_balance_reason_timeout")
    case undefined: return t("provider_balance_reason_unknown")
    default: return t("provider_balance_reason_other", { reason })
  }
}

function balanceResetNote(
  resetsAt: string | undefined,
  t: Translate,
  placement: "card" | "detail",
): ReactNode {
  if (resetsAt === undefined || !isDisplayableResetAt(resetsAt)) return null
  return placement === "card"
    ? <span className={css.windowReset}>{t("balance_window_resets_at", { time: formatDateTime(resetsAt) })}</span>
    : <span className={css.providerBalanceNote}>{t("provider_balance_resets_at", { time: formatDateTime(resetsAt) })}</span>
}

function ProviderBalanceSummary(props: {
  readonly providerId: string
  readonly providerName: string
  readonly row: BalanceRowView | undefined
  readonly loading?: boolean
  readonly t: Translate
  readonly placement: "card" | "detail"
}): ReactNode {
  const { providerId, providerName, row, loading = false, t, placement } = props
  const anchors = placement === "card"
    ? { "data-gateway-provider-balance": providerId }
    : { "data-gateway-provider-detail-balance": providerId }
  const percent = row === undefined ? undefined : providerBalancePercent(row)
  const unit = row === undefined ? "money" : providerBalanceUnit(row)
  const billing = billingModeLabel(row?.billingMode, t)
  return (
    <div className={css.providerBalance} {...anchors}>
      <div className={css.providerBalanceHead}>
        <span className={css.providerBalanceTitle}>{t("provider_balance_title")}</span>
        {billing === undefined ? null : (
          <span className={css.billingChip} data-gateway-provider-billing={row?.billingMode}>{billing}</span>
        )}
      </div>
      {row === undefined ? (
        <span className={css.providerBalanceNote}>{t(loading ? "balance_loading" : "provider_balance_placeholder")}</span>
      ) : !row.available ? (
        <>
          <span className={css.providerBalanceUnavailable}>{t("provider_balance_unavailable")}</span>
          <span className={css.providerBalanceNote}>{providerBalanceReasonText(row.reason, t)}</span>
          {placement === "detail" && row.error !== undefined
            ? <span className={css.metaError}>{t("balance_error", { message: redactErrorMessage(row.error) })}</span>
            : null}
        </>
      ) : placement === "card" && row.windows.length > 0 ? (
        <BalanceWindows row={row} t={t} placement="card" />
      ) : percent !== undefined && row.total !== undefined ? (
        <>
          <div className={css.providerBalanceLine}>
            <span>
              {t("provider_balance_used_total", {
                used: formatQuotaValue(providerBalanceUsed(row), unit, row.currency),
                total: formatQuotaValue(row.total, unit, row.currency),
              })}
            </span>
            {row.remaining === undefined ? null : (
              <span>{t("provider_balance_remaining", { value: formatQuotaValue(row.remaining, unit, row.currency) })}</span>
            )}
          </div>
          <div
            className={css.progressTrack}
            role="progressbar"
            aria-label={t("provider_balance_bar_label", { provider: providerName })}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            {...(placement === "card"
              ? { "data-gateway-provider-balance-bar": providerId }
              : { "data-gateway-provider-detail-balance-bar": providerId })}
          >
            <span className={css.progressFill} style={{ width: `${String(percent)}%` }} />
          </div>
          {balanceResetNote(row.resetsAt, t, placement)}
        </>
      ) : (
        <>
          <div className={css.providerBalanceLine}>
            {row.remaining === undefined ? null : (
              <span>{t("provider_balance_remaining", { value: formatQuotaValue(row.remaining, unit, row.currency) })}</span>
            )}
            {row.used === undefined ? null : (
              <span>{t("provider_balance_used", { value: formatQuotaValue(row.used, unit, row.currency) })}</span>
            )}
          </div>
          {row.windows.length === 0
            ? <span className={css.providerBalanceNote}>{t("provider_balance_no_total")}</span>
            : null}
          {balanceResetNote(row.resetsAt, t, placement)}
        </>
      )}
      {placement === "detail" && row !== undefined ? <BalanceWindows row={row} t={t} placement="detail" /> : null}
    </div>
  )
}

function ProviderDetailDialog(props: {
  readonly provider: ProviderView
  readonly balanceRow: BalanceRowView | undefined
  readonly t: Translate
  readonly pending: string | null
  readonly onToggleProvider: (provider: ProviderView) => void
  readonly onRefreshCatalog: (provider?: string) => void
  readonly onClose: () => void
}): ReactNode {
  const { provider, balanceRow, t, pending, onToggleProvider, onRefreshCatalog, onClose } = props
  const busy = pending !== null
  const refreshPending = pending === `catalog:${provider.provider}`
  const billing = billingModeLabel(balanceRow?.billingMode, t)
  const plan = balanceRow?.plan
  const isPlan = balanceRow?.billingMode === "plan"
  const credentialText = [
    provider.credential === "ready" ? t("provider_credential_ready") : t("provider_credential_missing"),
    provider.credentialSource,
    provider.credentialReason,
  ].filter((part): part is string => part !== undefined && part !== "").join(" · ")
  return (
    <Modal
      open
      headless
      onClose={onClose}
      title={t("provider_detail_title", { provider: provider.displayName, id: provider.provider })}
      className={css.detailModal}
    >
      <div className={css.detailBody} data-gateway-provider-detail={provider.provider}>
        <div className={css.detailHead}>
          <div className={css.detailTitleRow}>
            <h2 className={css.detailTitle}>{provider.displayName}</h2>
            <span className={css.metaChip}>{provider.provider}</span>
            <span className={css.providerStatusText} data-enabled={provider.enabled ? "true" : "false"} data-gateway-provider-detail-status={provider.provider}>
              <span className={css.statusDot} aria-hidden="true" />
              {provider.enabled ? t("provider_enabled") : t("provider_disabled")}
            </span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            data-modal-autofocus=""
            data-gateway-provider-detail-close={provider.provider}
          >
            {t("provider_detail_close")}
          </Button>
        </div>
        <div className={css.providerDetailPanel}>
          <section className={css.providerDetailSection}>
            <h4 className={css.providerDetailHeading}>{t("provider_section_about")}</h4>
            <dl className={css.kvList}>
              <KvRow label={t("provider_field_billing")} value={billing ?? t("provider_not_provided")} />
              <KvRow label={t("provider_field_credential")} value={credentialText} />
              <KvRow label={t("provider_field_kind")} value={provider.kind} />
              {provider.baseURL === null ? null : <KvRow label={t("provider_field_base_url")} value={<span className={css.kvMono}>{provider.baseURL}</span>} />}
              <KvRow label={t("provider_field_api_key_env")} value={provider.apiKeyEnv.length === 0 ? t("provider_no_env") : <span className={css.kvMono}>{provider.apiKeyEnv.join(", ")}</span>} />
            </dl>
          </section>
          {isPlan ? (
            <section className={css.providerDetailSection}>
              <h4 className={css.providerDetailHeading}>{t("provider_section_plan")}</h4>
              {plan === undefined
                ? <p className={css.providerDetailEmpty}>{t("provider_plan_unavailable")}</p>
                : (
                  <dl className={css.kvList}>
                    <KvRow label={t("provider_field_plan")} value={plan.name ?? t("provider_not_provided")} />
                    <KvRow label={t("provider_field_plan_fee")} value={planFeeText(plan, t)} />
                    <KvRow label={t("provider_field_subscribed_at")} value={plan.subscribedAt === undefined ? t("provider_not_provided") : formatDateTime(plan.subscribedAt)} />
                    <KvRow label={t("provider_field_renews_at")} value={plan.renewsAt === undefined ? t("provider_not_provided") : formatDateTime(plan.renewsAt)} />
                    <KvRow label={t("provider_field_subscription_status")} value={planStatusText(plan.status, t)} />
                  </dl>
                )}
            </section>
          ) : null}
          <section className={css.providerDetailSection}>
            <h4 className={css.providerDetailHeading}>{t("provider_section_catalog")}</h4>
            <dl className={css.kvList}>
              <KvRow label={t("provider_field_models")} value={t("provider_models_count", { available: provider.availableCount, total: provider.modelCount })} />
              {provider.lastSyncedAt === undefined ? null : <KvRow label={t("provider_field_last_synced")} value={formatDateTime(provider.lastSyncedAt)} />}
              {provider.stale ? <KvRow label={t("provider_field_catalog_state")} value={t("provider_stale")} /> : null}
              {provider.lastError === undefined ? null : <KvRow label={t("provider_field_last_error")} value={redactErrorMessage(provider.lastError)} error />}
            </dl>
          </section>
        </div>
        <div className={css.detailFooter}>
          <button
            type="button"
            className={`${css.btn} ${css.btnSecondary} ${css.btnSmall}`}
            onClick={() => onRefreshCatalog(provider.provider)}
            disabled={busy}
            aria-label={`${t("provider_refresh")} ${provider.displayName}`}
            data-gateway-provider-detail-refresh={provider.provider}
          >
            {refreshPending ? t("catalog_refreshing") : t("provider_refresh")}
          </button>
          <button
            type="button"
            role="switch"
            aria-checked={provider.enabled}
            aria-label={t("provider_toggle_label", { provider: provider.displayName })}
            className={provider.enabled ? `${css.btn} ${css.btnDanger} ${css.btnSmall}` : `${css.btn} ${css.btnPrimary} ${css.btnSmall}`}
            onClick={() => onToggleProvider(provider)}
            disabled={busy}
            data-gateway-provider-detail-toggle={provider.provider}
          >
            {provider.enabled ? t("provider_disable_action") : t("provider_enable_action")}
          </button>
        </div>
      </div>
    </Modal>
  )
}

function formatRate(rate: number, currency: string): string {
  const fixed = rate < 1 ? rate.toFixed(4) : rate.toFixed(2)
  let trimmed = fixed
  while (trimmed.includes(".") && trimmed.endsWith("0") && (trimmed.split(".")[1]?.length ?? 0) > 2) {
    trimmed = trimmed.slice(0, -1)
  }
  return `${currency} ${trimmed}`
}

function planLabelOf(planId: string): string {
  const labels: Readonly<Record<string, string>> = {
    "individual-go": "Go",
    "individual-goat": "GOAT",
    "individual-pro": "Pro",
    "individual-provider": "Provider",
    "individual-max": "Max",
    "individual-ultra": "Ultra",
    "teams-pro": "Teams Pro",
  }
  return labels[planId] ?? planId.replace(/^individual-/, "")
}

function maxPeakMultiplier(model: ModelView): number | undefined {
  const values = [
    ...(model.commercial?.offer?.peakWindows ?? []).map(window => window.multiplier),
    ...(model.commercial?.price?.windows ?? []).flatMap(window => window.multiplier === undefined ? [] : [window.multiplier]),
  ]
  return values.length === 0 ? undefined : Math.max(...values)
}

function formatMultiplier(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0+$/, "").replace(/\.$/, "")
}

function modelActivityTags(model: ModelView, t: Translate): string[] {
  const offer = model.commercial?.offer
  if (offer === undefined) return []
  const tags: string[] = []
  if (offer.featured === true) tags.push(t("model_tag_featured"))
  if (offer.beta === true) tags.push(t("model_tag_beta"))
  if (offer.free === true) tags.push(t("model_tag_free"))
  if (offer.tokenPass === true) tags.push(t("model_tag_token_pass"))
  if (offer.minimumPlan !== undefined && offer.minimumPlan !== "individual-go") {
    tags.push(t("model_tag_min_plan", { plan: planLabelOf(offer.minimumPlan) }))
  }
  if (offer.expiresAt !== undefined) tags.push(t("model_tag_expiring"))
  const peak = maxPeakMultiplier(model)
  if (peak !== undefined && peak > 1) tags.push(t("model_tag_peak", { value: formatMultiplier(peak) }))
  if (offer.listPriceMultiplier !== undefined && offer.listPriceMultiplier > 1) {
    tags.push(t("model_tag_multiplier", { value: formatMultiplier(offer.listPriceMultiplier) }))
  }
  return tags
}

function modelMetaLine(model: ModelView, balanceRow: BalanceRowView | undefined, t: Translate): string | undefined {
  const parts: string[] = []
  const price = model.commercial?.price
  if (price !== undefined) {
    const priceParts = [
      t("model_price_input", { value: formatRate(price.input, price.currency) }),
      t("model_price_output", { value: formatRate(price.output, price.currency) }),
    ]
    if (price.cacheRead !== undefined) priceParts.push(t("model_price_cache", { value: formatRate(price.cacheRead, price.currency) }))
    parts.push(`${priceParts.join(" · ")} ${t("model_price_per_m")}`)
  }
  const allowance = modelPlanAllowance(model, balanceRow)
  if (allowance !== undefined) {
    if (allowance.unit === "list_price_usd") {
      parts.push(t("model_plan_token_pass", { amount: formatMultiplier(allowance.amount) }))
    } else {
      parts.push(t("model_plan_allowance", { amount: formatMultiplier(allowance.amount) }))
    }
    if (allowance.unit === "allowance_usd" && allowance.usedMicros !== undefined) {
      parts.push(t("model_plan_used", { value: formatMicros(allowance.usedMicros, "USD") }))
    }
  }
  return parts.length === 0 ? undefined : parts.join(" · ")
}

function providerPlanSummary(row: BalanceRowView | undefined, t: Translate): string | undefined {
  if (row?.billingMode !== "plan") return undefined
  const parts: string[] = []
  if (row.plan?.name !== undefined && row.plan.name !== "") parts.push(row.plan.name)
  for (const window of row.windows) {
    const label = window.label === "week" || window.label === "Week"
      ? t("model_plan_week")
      : window.label === "month" || window.label === "Month"
        ? t("model_plan_month")
        : window.label
    if (window.unit === "percent") {
      const remaining = window.remaining
      const used = window.used
      const percent = remaining !== undefined ? remaining : used !== undefined ? Math.max(0, 100 - used) : undefined
      if (percent !== undefined) parts.push(`${label} ${Math.round(percent)}%`)
    } else if (window.unit === "credit") {
      if (window.total !== undefined && window.remaining !== undefined) {
        parts.push(`${label} ${formatCount(Math.round(window.remaining))} / ${formatCount(Math.round(window.total))}`)
      } else if (window.remaining !== undefined) {
        parts.push(`${label} ${formatCount(Math.round(window.remaining))}`)
      }
    }
  }
  return parts.length === 0 ? undefined : parts.join(" · ")
}

function SelectControl(props: {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly options: readonly { readonly value: string; readonly label: string }[]
  readonly onChange: (value: string) => void
}): ReactNode {
  const { id, label, value, options, onChange } = props
  const [open, setOpen] = useState(false)
  const current = options.find(option => option.value === value)
  const labelId = `${id}-label`
  const items: MenuEntry[] = options.map(option => ({ id: option.value, label: option.label }))
  return (
    <div className={css.field}>
      <span id={labelId} className={css.label}>{label}</span>
      <Menu
        open={open}
        className={css.selectAnchor}
        anchor={(
          <Button
            id={id}
            type="button"
            variant="outline"
            size="sm"
            className={css.selectTrigger}
            aria-labelledby={labelId}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => { setOpen(!open) }}
          >
            <span className={css.selectLabel}>{current?.label ?? ""}</span>
            <IconChevronDownOutlineRegular size={14} />
          </Button>
        )}
        items={items}
        selectedId={value}
        onSelect={(selected) => { onChange(selected); setOpen(false) }}
        onClose={() => { setOpen(false) }}
        portal
        align="start"
        side="bottom"
        autoFocus
        minWidthFromAnchor
        listClassName={css.selectList}
      />
    </div>
  )
}

const MODEL_ROW_HEIGHT = 66

/** Lightweight windowed renderer for model rows inside one expanded group. */
function VirtualModelList(props: {
  readonly models: readonly ModelView[]
  readonly listId: string
  readonly renderModel: (model: ModelView) => ReactNode
}): ReactNode {
  const { models, listId, renderModel } = props
  const listRef = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState(() => ({ start: 0, end: Math.min(models.length, 30) }))
  useEffect(() => {
    const list = listRef.current
    if (list === null) return
    const root = list.closest("[data-gateway-panel]") as HTMLElement | null
    const update = (): void => {
      if (root === null) {
        setRange(previous => previous.start === 0 && previous.end === models.length ? previous : { start: 0, end: models.length })
        return
      }
      const rootRect = root.getBoundingClientRect()
      if (rootRect.height <= 0 || root.clientHeight <= 0) {
        setRange(previous => previous.start === 0 && previous.end === models.length ? previous : { start: 0, end: models.length })
        return
      }
      const listRect = list.getBoundingClientRect()
      const total = models.length
      const overscan = 4 * MODEL_ROW_HEIGHT
      const viewportTop = rootRect.top
      const viewportBottom = rootRect.bottom
      const contentTop = listRect.top
      const rawStart = Math.floor(Math.max(0, viewportTop - contentTop - overscan) / MODEL_ROW_HEIGHT)
      const rawEnd = Math.ceil(Math.min(total * MODEL_ROW_HEIGHT, viewportBottom - contentTop + overscan) / MODEL_ROW_HEIGHT)
      const start = Math.max(0, Math.min(total, rawStart))
      const end = Math.max(start, Math.min(total, rawEnd))
      setRange(previous => previous.start === start && previous.end === end ? previous : { start, end })
    }
    update()
    root?.addEventListener("scroll", update, { passive: true })
    window.addEventListener("resize", update)
    return () => {
      root?.removeEventListener("scroll", update)
      window.removeEventListener("resize", update)
    }
  }, [models.length])
  const { start, end } = range
  return (
    <div
      ref={listRef}
      className={css.modelList}
      id={listId}
      style={{
        paddingTop: start * MODEL_ROW_HEIGHT,
        paddingBottom: (models.length - end) * MODEL_ROW_HEIGHT + 10,
      }}
    >
      {models.slice(start, end).map(renderModel)}
    </div>
  )
}

function ModelsTab(props: {
  readonly providers: readonly ProviderView[]
  readonly models: number
  readonly groups: readonly ModelGroupView[]
  readonly balance: BalanceView | null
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
  readonly onToggleGroup: (group: ModelGroupView) => void
}): ReactNode {
  const {
    providers, models, groups, balance, query, providerFilter, aliases, t, pending,
    onQuery, onProviderFilter, onAliasChange, onSaveAlias, onToggleHidden, onToggleGroup,
  } = props
  const searchId = useId()
  const filterId = useId()
  const [detailId, setDetailId] = useState<string | null>(null)
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(() => new Set())
  const toggleGroupCollapsed = (provider: string): void => {
    setCollapsedGroups((previous) => {
      const next = new Set(previous)
      if (next.has(provider)) next.delete(provider)
      else next.add(provider)
      return next
    })
  }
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
      <section className={`${css.section} ${css.modelsSection}`} aria-labelledby="gateway-models-heading">
        <div className={css.sectionHead}>
          <h2 id="gateway-models-heading" className={css.sectionTitle}>{t("models_title")}</h2>
          <span className={css.muted}>{t("models_count", { count: query.trim() === "" && providerFilter === "" ? models : visible })}</span>
        </div>
        <div className={css.modelsToolbar} data-gateway-models-toolbar="">
          <div className={css.filters}>
            <SelectControl
              id={filterId}
              label={t("models_filter_provider")}
              value={providerFilter}
              options={[
                { value: "", label: t("models_all_providers") },
                ...providers.map(provider => ({ value: provider.provider, label: provider.displayName })),
              ]}
              onChange={onProviderFilter}
            />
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
          </div>
        </div>
        {groups.length === 0 ? <p className={css.notice}>{t("models_empty")}</p> : null}
        <div className={css.modelGroups}>
          {groups.map((group) => {
            const { allVisible } = groupVisibilitySummary(group)
            const balanceRow = balance?.providers.find(row => row.provider === group.provider)
            const planSummary = providerPlanSummary(balanceRow, t)
            const isCollapsed = query.trim() === "" && providerFilter === "" && collapsedGroups.has(group.provider)
            const listId = `gateway-model-list-${group.provider}`
            return (
              <section
                key={group.provider}
                className={css.modelGroup}
                data-gateway-model-group={group.provider}
                data-gateway-group-collapsed={isCollapsed ? "true" : "false"}
              >
                <div className={css.groupHead}>
                  <div className={css.groupHeadMain}>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className={css.groupCollapse}
                      aria-expanded={!isCollapsed}
                      aria-controls={listId}
                      aria-label={t(isCollapsed ? "model_group_expand_label" : "model_group_collapse_label", { provider: group.displayName })}
                      onClick={() => { toggleGroupCollapsed(group.provider) }}
                      data-gateway-group-collapse={group.provider}
                      icon={isCollapsed ? <IconChevronRightOutlineRegular size={14} /> : <IconChevronDownOutlineRegular size={14} />}
                    />
                    <h3 className={css.groupTitle}>{group.displayName}</h3>
                    <span className={css.metaChip}>{group.provider}</span>
                    <span className={css.muted}>{t("models_count", { count: group.models.length })}</span>
                    {planSummary === undefined ? null : (
                      <span className={css.planSummary} data-gateway-group-plan={group.provider}>{planSummary}</span>
                    )}
                  </div>
                  <span className={css.groupToggle} data-gateway-group-toggle={group.provider}>
                    <Tooltip label={t("model_group_hint")} side="top" portal>
                      <span className={css.toggleControl}>
                        <Switch
                          checked={allVisible}
                          onChange={() => onToggleGroup(group)}
                          disabled={busy}
                          label={t("model_group_toggle_label", {
                            action: allVisible ? t("model_group_hide_all_action") : t("model_group_show_all_action"),
                            provider: group.displayName,
                          })}
                        />
                      </span>
                    </Tooltip>
                  </span>
                </div>
                {isCollapsed ? null : (
                <VirtualModelList
                  models={group.models}
                  listId={listId}
                  renderModel={(model) => {
                    const hidden = isModelHidden(model)
                    const tags = modelActivityTags(model, t)
                    const metaLine = modelMetaLine(model, balanceRow, t)
                    return (
                      <div key={model.id} className={css.modelRow} data-gateway-model={model.id}>
                        <button
                          type="button"
                          className={css.modelRowMain}
                          onClick={() => { setDetailId(model.id) }}
                          aria-label={t("model_detail_open_label", { model: model.displayName })}
                          data-gateway-model-open={model.id}
                        >
                          <span className={css.modelNameRow}>
                            <span className={css.modelName}>{model.displayName}</span>
                            {tags.map(tag => <span key={tag} className={css.modelTag}>{tag}</span>)}
                          </span>
                          <span className={css.modelId}>{model.id}</span>
                          {metaLine === undefined ? null : <span className={css.modelMetaLine} data-gateway-model-meta={model.id}>{metaLine}</span>}
                        </button>
                        <div className={css.modelToggles}>
                          <Tooltip label={t("model_hidden_hint")} side="top" portal>
                            <span className={css.toggleControl}>
                              <span data-gateway-toggle-hidden={model.id}>
                                <Switch
                                  checked={!hidden}
                                  onChange={() => onToggleHidden(model)}
                                  disabled={busy}
                                  label={t("model_toggle_hidden_label", { action: hidden ? t("model_unhide_action") : t("model_hidden_action"), model: model.id })}
                                />
                              </span>
                            </span>
                          </Tooltip>
                        </div>
                        <ModelHoverPanel model={model} provider={group.displayName} balanceRow={balanceRow} t={t} />
                      </div>
                    )
                  }}
                />
                )}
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
          onClose={closeDetail}
        />
      )}
    </div>
  )
}

/**
 * Compact hover summary shown for a model row; stays inside the row anchor
 * and wraps flags horizontally instead of a tall single-column list.
 */
function ModelHoverPanel(props: {
  readonly model: ModelView
  readonly provider: string
  readonly balanceRow: BalanceRowView | undefined
  readonly t: Translate
}): ReactNode {
  const { model, provider, balanceRow, t } = props
  const input = model.input ?? []
  const price = model.commercial?.price
  const allowance = modelPlanAllowance(model, balanceRow)
  const activityTags = modelActivityTags(model, t)
  const offerPeakWindows = model.commercial?.offer?.peakWindows ?? []
  const windowLabels = offerPeakWindows.length > 0
    ? offerPeakWindows.map(window => `${window.label} ×${formatMultiplier(window.multiplier)}`)
    : (price?.windows ?? []).map(window => window.multiplier === undefined ? window.label : `${window.label} ×${formatMultiplier(window.multiplier)}`)
  const tierLabels = (price?.tiers ?? []).map(tier => `${tier.label}: ${formatRate(tier.input, price?.currency ?? "")} / ${formatRate(tier.output, price?.currency ?? "")}`)
  const planText = allowance === undefined
    ? undefined
    : allowance.unit === "list_price_usd"
      ? t("model_plan_token_pass", { amount: formatMultiplier(allowance.amount) })
      : t("model_plan_allowance", { amount: formatMultiplier(allowance.amount) })
  const usedText = allowance?.unit === "allowance_usd" && allowance.usedMicros !== undefined
    ? t("model_plan_used", { value: formatMicros(allowance.usedMicros, "USD") })
    : undefined
  const hasPriceSection = price !== undefined || tierLabels.length > 0 || windowLabels.length > 0
  const minimumPlan = model.commercial?.offer?.minimumPlan
  const hasPlanSection = planText !== undefined || usedText !== undefined || minimumPlan !== undefined || (model.commercial?.offer?.listPriceMultiplier ?? 0) > 1
  const caps = [
    { key: "image", label: t("model_cap_image"), icon: <IconEyeOutlineRegular size={14} />, on: input.includes("image") },
    { key: "pdf", label: t("model_cap_pdf"), icon: <IconDeliverDocRegular size={14} />, on: input.includes("pdf") || input.includes("file") },
    { key: "audio", label: t("model_cap_audio"), icon: <IconSpeakerOutlineRegular size={14} />, on: input.includes("audio") },
    { key: "video", label: t("model_cap_video"), icon: <IconPlayOutlineRegular size={14} />, on: input.includes("video") },
    { key: "reasoning", label: t("model_cap_reasoning"), icon: <IconThinkOutlineRegular size={14} />, on: model.reasoning },
    { key: "tools", label: t("model_cap_tools"), icon: <IconTerminalOutlineRegular size={14} />, on: model.toolCall ?? (model.served || model.selectable) },
  ]
  return (
    <div className={css.modelHover} data-gateway-model-hover={model.id}>
      <div className={css.hoverHead}>
        <IconApiOutlineRegular size={16} />
        <span className={css.hoverTitle}>{model.displayName}</span>
      </div>
      <dl className={css.hoverFacts}>
        <div><dt>{t("model_cap_provider")}</dt><dd>{provider}</dd></div>
        {model.contextWindow === undefined ? null : (
          <div><dt>{t("model_context_label")}</dt><dd>{formatCount(model.contextWindow)}</dd></div>
        )}
      </dl>
      {hasPriceSection ? (
        <section className={css.hoverSection} data-gateway-hover-section="price">
          <span className={css.hoverSectionTitle}>{t("model_hover_section_price")}</span>
          <dl className={css.hoverFacts}>
            {price === undefined ? null : (
              <>
                <div><dt>{t("model_hover_input")}</dt><dd>{formatRate(price.input, price.currency)} / 1M</dd></div>
                <div><dt>{t("model_hover_output")}</dt><dd>{formatRate(price.output, price.currency)} / 1M</dd></div>
                {price.cacheRead === undefined ? null : <div><dt>{t("model_hover_cache")}</dt><dd>{formatRate(price.cacheRead, price.currency)} / 1M</dd></div>}
              </>
            )}
            {tierLabels.length === 0 ? null : <div><dt>{t("model_hover_tiers")}</dt><dd>{tierLabels.join("；")}</dd></div>}
            {windowLabels.map((label, index) => (
              <div key={label}>
                <dt>{index === 0 ? t("model_hover_windows") : ""}</dt>
                <dd>{label}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
      {hasPlanSection ? (
        <section className={css.hoverSection} data-gateway-hover-section="plan">
          <span className={css.hoverSectionTitle}>{t("model_hover_section_plan")}</span>
          <dl className={css.hoverFacts}>
            {minimumPlan === undefined ? null : <div><dt>{t("model_hover_minimum_plan")}</dt><dd>{planLabelOf(minimumPlan)}</dd></div>}
            {planText === undefined ? null : <div><dt>{t("model_hover_plan")}</dt><dd>{planText}</dd></div>}
            {usedText === undefined ? null : <div><dt>{t("model_hover_used")}</dt><dd>{usedText}</dd></div>}
            {(model.commercial?.offer?.listPriceMultiplier ?? 0) > 1 ? (
              <div><dt>{t("model_hover_multiplier")}</dt><dd>×{formatMultiplier(model.commercial?.offer?.listPriceMultiplier ?? 1)}</dd></div>
            ) : null}
          </dl>
        </section>
      ) : null}
      {activityTags.length === 0 ? null : (
        <section className={css.hoverSection} data-gateway-hover-section="activity">
          <span className={css.hoverSectionTitle}>{t("model_hover_section_activity")}</span>
          <div className={css.hoverTags}>
            {activityTags.map(tag => <span key={tag} className={css.modelTag}>{tag}</span>)}
          </div>
          {model.commercial?.offer?.notice === undefined ? null : (
            <span className={css.hoverNotice}>{model.commercial.offer.notice}</span>
          )}
        </section>
      )}
      <section className={css.hoverSection} data-gateway-hover-section="capabilities">
        <span className={css.hoverSectionTitle}>{t("model_hover_section_capabilities")}</span>
        <ul className={css.hoverCaps}>
          {caps.map(cap => (
            <li key={cap.key}>
              <span className={css.hoverCapIcon}>{cap.icon}</span>
              <span className={css.hoverCapLabel}>{cap.label}</span>
              {cap.on ? <IconCheckOutlineRegular size={14} /> : <span className={css.hoverCapDash}>—</span>}
            </li>
          ))}
        </ul>
      </section>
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
  readonly onClose: () => void
}): ReactNode {
  const {
    model, provider, aliasValue, t, busy,
    onAliasChange, onSaveAlias, onToggleHidden, onClose,
  } = props
  return (
    <Modal
      open
      headless
      onClose={onClose}
      title={t("model_detail_title")}
      className={css.detailModal}
    >
      <div className={css.detailBody} data-gateway-model-detail={model.id}>
        <div className={css.detailHead}>
          <h2 className={css.detailTitle}>{model.displayName}</h2>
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
        <div className={css.detailSwitchItem}>
          <Tooltip label={t("model_hidden_hint")} side="top" portal>
            <span className={css.toggleControl}>
              <Switch
                checked={!isModelHidden(model)}
                onChange={onToggleHidden}
                disabled={busy}
                label={t("model_toggle_hidden_label", { action: isModelHidden(model) ? t("model_unhide_action") : t("model_hidden_action"), model: model.id })}
              />
            </span>
          </Tooltip>
          <p className={css.detailHint}>{t("model_hidden_hint")}</p>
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
                    <th scope="col" aria-label={t("keys_actions")} />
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
  return (
    <Modal
      open
      onClose={onClose}
      title={t("keys_issued_title")}
      closeLabel={t("keys_issued_close_label")}
      className={css.issuedModal}
      footer={(
        <Button type="button" variant="primary" onClick={onClose} data-modal-autofocus="">
          {t("keys_close")}
        </Button>
      )}
    >
      <div className={css.issuedBody} data-gateway-issued-key="">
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
      </div>
    </Modal>
  )
}

function usageProviderCost(actual: ActualCostView, key: string, t: Translate): string {
  const row = actual.byProvider[key]
  if (row === undefined) return "—"
  if (row.included) return t("usage_cost_included")
  if (row.estimated && row.amount === 0) return row.unpriced > 0 ? "—" : formatMicros(0, "CNY")
  const amount = formatMicros(row.amount, "CNY")
  return row.estimated
    ? `≈ ${amount}（${t("usage_cost_estimate_tag")}）`
    : `${amount}（${t("usage_cost_official_tag")}）`
}

function UsageTable(props: {
  readonly title: string
  readonly testId: string
  readonly rows: readonly UsageBucketView[]
  readonly actual?: ActualCostView
  readonly t: Translate
}): ReactNode {
  const { title, testId, rows, actual, t } = props
  if (rows.length === 0) return null
  const showCost = actual !== undefined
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
              {showCost ? <th scope="col">{t("usage_table_cost")}</th> : null}
              {showCost ? <th scope="col">{t("usage_table_unpriced")}</th> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.key}>
                <td className={css.mono}>{row.key}</td>
                <td className={css.num}>{formatCount(row.calls)}</td>
                <td className={css.num}>{formatCount(row.ok)}</td>
                <td className={css.num}>{formatCount(row.failed)}</td>
                <td className={css.num} title={formatCount(row.inputTokens)}>{formatTokenCount(row.inputTokens)}</td>
                <td className={css.num} title={formatCount(row.outputTokens)}>{formatTokenCount(row.outputTokens)}</td>
                <td className={css.num}>{formatDuration(row.avgMs)}</td>
                {showCost ? <td className={css.num}>{usageProviderCost(actual, row.key, t)}</td> : null}
                {showCost ? <td className={css.num}>{formatCount(actual.byProvider[row.key]?.unpriced ?? 0)}</td> : null}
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
  const unit = providerBalanceUnit(row)
  const billing = billingModeLabel(row.billingMode, t)
  return (
    <article className={css.balanceCard} data-gateway-balance={row.provider}>
      <div className={css.cardHead}>
        <div className={css.cardTitleRow}>
          <h3 className={css.cardTitle}>{row.displayName}</h3>
          <span className={css.metaChip}>{row.provider}</span>
          {billing === undefined ? null : (
            <span className={css.billingChip} data-gateway-balance-billing={row.billingMode}>{billing}</span>
          )}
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
              <strong className={css.balanceValue}>{formatQuotaValue(row.remaining, unit, row.currency)}</strong>
            </div>
          )}
          {row.total === undefined ? null : (
            <div className={css.balanceMetric}>
              <span className={css.statLabel}>{t("balance_total")}</span>
              <span>{formatQuotaValue(row.total, unit, row.currency)}</span>
            </div>
          )}
          {row.used === undefined ? null : (
            <div className={css.balanceMetric}>
              <span className={css.statLabel}>{t("balance_used")}</span>
              <span>{formatQuotaValue(row.used, unit, row.currency)}</span>
            </div>
          )}
          {row.resetsAt !== undefined && isDisplayableResetAt(row.resetsAt) ? (
            <div className={css.balanceMetric}>
              <span className={css.statLabel}>{t("balance_resets_at", { time: formatDateTime(row.resetsAt) })}</span>
            </div>
          ) : null}
        </div>
      ) : (
        <ul className={css.metaList}>
          {row.reason === undefined ? null : <li>{t("balance_reason", { reason: row.reason })}</li>}
          {row.error === undefined ? null : <li className={css.metaError}>{t("balance_error", { message: redactErrorMessage(row.error) })}</li>}
        </ul>
      )}
      <BalanceWindows row={row} t={t} placement="detail" />
    </article>
  )
}

function BalanceWindows(props: {
  readonly row: BalanceRowView
  readonly t: Translate
  readonly placement: "card" | "detail"
}): ReactNode {
  const { row, t, placement } = props
  const windows = placement === "card" ? row.windows : visibleBalanceWindows(row)
  if (row.windows.length > 0 && windows.length === 0) return null
  const blockClass = placement === "card" ? `${css.windowBlock} ${css.windowBlockCard}` : css.windowBlock
  return (
    <div className={blockClass}>
      {placement === "detail" ? <span className={css.label}>{t("balance_windows")}</span> : null}
      {row.windows.length === 0
        ? <span className={css.subtle}>{t("balance_no_windows")}</span>
        : (
          <ul className={css.windowList}>
            {windows.map((window) => {
              const used = quotaUsedValue(window.used, window.total, window.remaining)
              const percent = quotaProgressPercent(window.total, used)
              const resetVisible = window.resetsAt !== undefined && isDisplayableResetAt(window.resetsAt)
              const valueText = percent !== undefined && used !== undefined
                ? t("provider_balance_used_total", {
                    used: formatQuotaValue(used, window.unit, window.currency),
                    total: formatQuotaValue(window.total, window.unit, window.currency),
                  })
                : window.remaining !== undefined
                  ? t("provider_balance_remaining", { value: formatQuotaValue(window.remaining, window.unit, window.currency) })
                  : window.used !== undefined
                    ? t("provider_balance_used", { value: formatQuotaValue(window.used, window.unit, window.currency) })
                    : undefined
              return (
                <li
                  key={window.id}
                  className={css.windowItem}
                  {...(placement === "card"
                    ? { "data-gateway-provider-balance-window": window.id }
                    : { "data-gateway-provider-detail-balance-window": window.id })}
                >
                  <div className={css.windowRow}>
                    <span className={css.windowLabel}>{window.label}</span>
                    {valueText === undefined ? null : <span>{valueText}</span>}
                  </div>
                  {percent === undefined || window.total === undefined ? null : (
                    <div
                      className={css.progressTrack}
                      role="progressbar"
                      aria-label={t("provider_balance_window_bar_label", { label: window.label })}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={percent}
                      {...(placement === "card"
                        ? { "data-gateway-provider-balance-window-bar": window.id }
                        : { "data-gateway-provider-detail-balance-window-bar": window.id })}
                    >
                      <span className={css.progressFill} style={{ width: `${String(percent)}%` }} />
                    </div>
                  )}
                  {resetVisible ? (
                    <span className={css.windowReset}>{t("balance_window_resets_at", { time: formatDateTime(window.resetsAt) })}</span>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
    </div>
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
  const actual = actualCostView(usage, balance)
  const isHourView = days === 1
  const failureReasons = buildFailureReasons(usage.byCode, t)
  const bars = isHourView
    ? buildHourBars(usage.byHour).map(bar => ({
        key: bar.hour,
        calls: bar.calls,
        ok: bar.ok,
        failed: bar.failed,
        ratio: bar.ratio,
        label: bar.hour.slice(11, 16),
        title: t("usage_chart_hour_title", { hour: bar.hour.replace("T", " "), calls: bar.calls, ok: bar.ok, failed: bar.failed }),
      }))
    : buildDayBars(usage.byDay).map(bar => ({
        key: bar.day,
        calls: bar.calls,
        ok: bar.ok,
        failed: bar.failed,
        ratio: bar.ratio,
        label: bar.day.slice(5),
        title: t("usage_chart_day_title", { day: bar.day, calls: bar.calls, ok: bar.ok, failed: bar.failed }),
      }))
  // Keep the viewBox width equal to the chart's rendered max-width so axis
  // labels stay at their CSS pixel size instead of being scaled up 2×.
  const chartWidth = 720
  const chartHeight = 112
  const chartTop = 8
  const chartBottom = 26
  const innerWidth = chartWidth - 8
  const slot = bars.length > 0 ? innerWidth / bars.length : innerWidth
  const barWidth = Math.max(4, Math.min(28, slot - 4))
  const showBarLabel = (index: number): boolean => (
    isHourView
      ? bars.length <= 10 || index === 0 || index === bars.length - 1 || index % 6 === 0
      : bars.length <= 10 || index === 0 || index === bars.length - 1
  )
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
        {totals.calls === 0 ? <p className={css.notice}>{t("usage_empty")}</p> : null}
        <div className={css.usageStats}>
          <div className={css.statCard}>
            <span className={css.statLabel}>{t("usage_calls")}</span>
            <strong className={css.statValue}>{formatCount(totals.calls)}</strong>
            <span className={css.statMeta}>{t("usage_ok")} {formatCount(totals.ok)} · {t("usage_failed")} {formatCount(totals.failed)} · {t("usage_stream")} {formatCount(totals.stream)}</span>
          </div>
          <div className={css.statCard}>
            <span className={css.statLabel}>{t("usage_input_tokens")}</span>
            <strong className={css.statValue} title={formatCount(totals.inputTokens)}>{formatTokenCount(totals.inputTokens)}</strong>
            <span className={css.statMeta}>{t("usage_output_tokens")} {formatTokenCount(totals.outputTokens)}</span>
          </div>
          <div className={css.statCard} data-gateway-actual-cost="">
            <span className={css.statLabel}>{t("usage_actual_cost")}</span>
            <strong className={css.statValueSmall}>{formatMicros(actual.total, "CNY")}</strong>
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
        {failureReasons.length === 0 ? null : (
          <div className={css.codeRow} aria-label={t("usage_by_code")} data-gateway-usage-codes="">
            <span className={css.label}>{t("usage_by_code")}</span>
            {failureReasons.map(reason => (
              <span key={reason.code} className={css.codeChip} title={reason.code} data-gateway-usage-code={reason.code}>
                <span>{reason.label}</span>
                <strong>{formatCount(reason.calls)}</strong>
              </span>
            ))}
          </div>
        )}
        <section className={css.section} aria-labelledby={isHourView ? "gateway-usage-hour-heading" : "gateway-usage-day-heading"}>
          <div className={css.sectionHead}>
            <h3 id={isHourView ? "gateway-usage-hour-heading" : "gateway-usage-day-heading"} className={css.sectionTitle}>
              {isHourView ? t("usage_by_hour") : t("usage_by_day")}
            </h3>
          </div>
          <div className={css.chartWrap}>
            <svg
              className={css.chart}
              viewBox={`0 0 ${String(chartWidth)} ${String(chartTop + chartHeight + chartBottom)}`}
              role="img"
              aria-label={isHourView ? t("usage_chart_label") : t("usage_chart_day_label")}
              {...(isHourView ? { "data-gateway-hour-chart": "" } : { "data-gateway-day-chart": "" })}
            >
              {bars.map((bar, index) => {
                const height = bar.calls === 0 ? 2 : Math.max(3, Math.round(bar.ratio * chartHeight))
                const x = 4 + index * slot + Math.max(0, (slot - barWidth) / 2)
                const y = chartTop + chartHeight - height
                return (
                  <g key={bar.key}>
                    <rect
                      x={x}
                      y={y}
                      width={barWidth}
                      height={height}
                      rx={2}
                      className={bar.failed > 0 && bar.ok === 0 ? css.barFailed : css.bar}
                      {...(isHourView ? { "data-gateway-hour-bar": bar.key } : { "data-gateway-day-bar": bar.key })}
                    >
                      <title>{bar.title}</title>
                    </rect>
                    {showBarLabel(index)
                      ? <text x={x + barWidth / 2} y={chartTop + chartHeight + 16} textAnchor="middle" className={isHourView ? css.chartLabelHour : css.chartLabel}>{bar.label}</text>
                      : null}
                  </g>
                )
              })}
            </svg>
          </div>
        </section>
      </section>

      <UsageTable title={t("usage_by_provider")} testId="provider" rows={usage.byProvider} actual={actual} t={t} />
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
