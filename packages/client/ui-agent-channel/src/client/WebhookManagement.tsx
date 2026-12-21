import { useState, type ReactNode } from "react"
import css from "./AgentChannel.module.css"
import { defaultTranslate, useUiCopy, type UiTranslate } from "./ui-copy.ts"

/** Minimal subscription projection needed by the native management view; never includes a signing secret. */
export interface WebhookSubscriptionView {
  readonly id: string
  readonly url: string
  readonly events: readonly string[]
  readonly enabled: boolean
  /** Defaults to business when omitted; alerts means dedicated operational-notification sink. */
  readonly purpose?: "business" | "alerts"
  /** Consecutive terminal dead deliveries; visible governance metadata, never content or signing material. */
  readonly consecutiveFailures?: number
  readonly probeFailures?: number
  readonly nextProbeAt?: number
}

/** Minimal delivery projection needed by the native management view; never includes payload or signing secret. */
export interface WebhookDeliveryView {
  readonly id: string
  readonly eventType: string
  readonly status: string
  readonly attemptCount: number
  readonly lastHttpStatus?: number
  readonly lastError?: string
  readonly replayCount?: number
  readonly lastReplayedAt?: number
}

/** Non-secret operational alert projection returned by authenticated GET/MCP reads. */
export interface WebhookAlertView {
  readonly id: string
  readonly webhookId: string
  readonly kind: "auto_disabled" | "probe_failed" | "probe_recovered" | string
  readonly at: number
  readonly deliveryId?: string
  readonly eventType?: string
  readonly attemptCount?: number
  readonly probeAttempt?: number
  readonly probeFailures?: number
  readonly failedProbes?: number
  readonly consecutiveFailures?: number
  readonly threshold?: number
  readonly nominalDelayMs?: number
  readonly jitterMs?: number
  readonly delayMs?: number
  readonly capped?: boolean
  readonly nextProbeAt?: number
  readonly lastHttpStatus?: number
  readonly lastError?: string
  readonly reason?: string
  readonly acknowledgedAt?: number
  readonly acknowledgedBy?: string
}

export interface RegisterWebhookDraft {
  readonly url: string
  readonly events: readonly string[]
  readonly purpose?: "business" | "alerts"
}

/** Backend registration result; `signingSecret` is displayed once and held only in component memory. */
export interface WebhookRegistrationResult {
  readonly webhook: { readonly id: string; readonly url: string; readonly events: readonly string[]; readonly enabled?: boolean; readonly purpose?: "business" | "alerts" }
  readonly signingSecret: string
}

export interface WebhookManagementProps {
  readonly webhooks: readonly WebhookSubscriptionView[]
  readonly deliveries: readonly WebhookDeliveryView[]
  /** Bounded, newest-first dispatcher alert history; optional for callers/tests with older projections. */
  readonly webhookAlerts?: readonly WebhookAlertView[]
  readonly onReplay: (deliveryId: string) => void
  readonly onRegister: (draft: RegisterWebhookDraft) => Promise<WebhookRegistrationResult>
  readonly onRotate: (webhookId: string) => Promise<WebhookRegistrationResult>
  readonly onUpdate: (webhookId: string, draft: RegisterWebhookDraft) => Promise<WebhookSubscriptionView>
  readonly onSetEnabled: (webhookId: string, enabled: boolean) => Promise<WebhookSubscriptionView>
  readonly onRemove: (webhookId: string) => Promise<boolean>
  /** Optional owner callback; when omitted alert history stays read-only. */
  readonly onAcknowledge?: (alertId: string) => Promise<void>
  /** Optional DSH locale translator; standalone renders default to Chinese. */
  readonly t?: UiTranslate
}

/** Split comma/whitespace-separated exact event names; empty input falls back to the wildcard. */
export function parseWebhookEvents(raw: string): readonly string[] {
  const tokens = raw.trim().split(/[,\s]+/).filter(token => token !== "")
  return tokens.length === 0 ? ["*"] : [...new Set(tokens)]
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface SecretNotice {
  readonly id: string
  readonly url: string
  readonly signingSecret: string
}

/** Pure display projection for a non-secret webhook operational alert. */
export function formatWebhookAlert(alert: WebhookAlertView, t: UiTranslate = defaultTranslate): string {
  const ack = alert.acknowledgedAt === undefined ? "" : t(" · 已确认 {by} @ {at}", { by: alert.acknowledgedBy ?? "?", at: String(alert.acknowledgedAt) })
  const http = alert.lastHttpStatus === undefined ? "" : ` · HTTP ${String(alert.lastHttpStatus)}`
  const error = alert.lastError === undefined ? "" : ` · ${alert.lastError}`
  const next = alert.nextProbeAt === undefined ? "" : t(" · 下次探测 {at}", { at: String(alert.nextProbeAt) })
  if (alert.kind === "auto_disabled") {
    return t("{at} · {webhookId} · 自动停用 · 连续终态失败 {failures}/{threshold} · 投递 {deliveryId} 尝试 {attempts}{http}{error}{next}{ack}", {
      at: String(alert.at), webhookId: alert.webhookId, failures: String(alert.consecutiveFailures ?? 0), threshold: String(alert.threshold ?? 1),
      deliveryId: alert.deliveryId ?? "?", attempts: String(alert.attemptCount ?? 0), http, error, next, ack,
    })
  }
  if (alert.kind === "probe_failed") {
    const jitter = alert.jitterMs ?? 0
    return t("{at} · {webhookId} · 自动探测失败 · 探测 #{attempt} · 连续失败 {failures} · 等待 {delay}ms（基准 {nominal}，抖动 {jitter}，上限{capped}）{next}{http}{error}{ack}", {
      at: String(alert.at), webhookId: alert.webhookId, attempt: String(alert.probeAttempt ?? 0), failures: String(alert.probeFailures ?? 0),
      delay: String(alert.delayMs ?? 0), nominal: String(alert.nominalDelayMs ?? 0), jitter: `${jitter >= 0 ? "+" : ""}${String(jitter)}`,
      capped: alert.capped === true ? t("已触达") : t("未触达"), next, http, error, ack,
    })
  }
  if (alert.kind === "probe_recovered") {
    return t("{at} · {webhookId} · 自动探测恢复 · 探测 #{attempt} · 此前连续失败 {failures}{http}{ack}", {
      at: String(alert.at), webhookId: alert.webhookId, attempt: String(alert.probeAttempt ?? 0), failures: String(alert.failedProbes ?? 0), http, ack,
    })
  }
  return `${String(alert.at)} · ${alert.webhookId} · ${alert.kind}${ack}`
}

/**
 * Native webhook subscription registration, removal and one-time secret display.
 * Inventory comes from GET reads; actions go through the owner-authorized MCP handler.
 * Signing secrets never enter browser storage, status text, URLs or logs.
 */
export function WebhookManagement({ webhooks, deliveries, webhookAlerts = [], onReplay, onRegister, onRotate, onUpdate, onSetEnabled, onRemove, onAcknowledge, t: translate }: WebhookManagementProps): ReactNode {
  const t = translate ?? useUiCopy()
  const [url, setUrl] = useState("")
  const [purpose, setPurpose] = useState<"business" | "alerts">("business")
  const [eventsInput, setEventsInput] = useState("*")
  const [registering, setRegistering] = useState(false)
  const [confirmRemovalId, setConfirmRemovalId] = useState<string | null>(null)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [confirmRotationId, setConfirmRotationId] = useState<string | null>(null)
  const [rotatingId, setRotatingId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editUrl, setEditUrl] = useState("")
  const [editEvents, setEditEvents] = useState("*")
  const [updatingId, setUpdatingId] = useState<string | null>(null)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [ackingId, setAckingId] = useState<string | null>(null)
  const [secret, setSecret] = useState<SecretNotice | null>(null)
  const [error, setError] = useState<string | null>(null)
  const mutating = registering || removingId !== null || rotatingId !== null || updatingId !== null || togglingId !== null || ackingId !== null

  const register = async (event: { preventDefault: () => void }): Promise<void> => {
    event.preventDefault()
    if (mutating) return
    if (url.trim() === "") { setError(t("Webhook URL 不能为空")); return }
    const draft: RegisterWebhookDraft = { url: url.trim(), events: purpose === "alerts" ? ["*"] : parseWebhookEvents(eventsInput), ...(purpose === "alerts" ? { purpose: "alerts" as const } : {}) }
    setRegistering(true); setError(null)
    try {
      const result = await onRegister(draft)
      if (result === null || typeof result !== "object" || typeof result.webhook?.id !== "string" || result.webhook.id === "" || typeof result.signingSecret !== "string" || result.signingSecret === "") throw new Error(t("注册响应缺少订阅标识或一次性签名密钥"))
      setSecret({ id: result.webhook.id, url: typeof result.webhook.url === "string" ? result.webhook.url : draft.url, signingSecret: result.signingSecret })
      setUrl(""); setEventsInput("*"); setPurpose("business")
    } catch (cause) { setError(messageOf(cause)) } finally { setRegistering(false) }
  }

  const rotate = async (webhookId: string): Promise<void> => {
    if (mutating) return
    setRotatingId(webhookId); setError(null)
    try {
      const result = await onRotate(webhookId)
      if (result === null || typeof result !== "object" || typeof result.webhook?.id !== "string" || result.webhook.id === "" || typeof result.signingSecret !== "string" || result.signingSecret === "") throw new Error(t("轮换响应缺少订阅标识或一次性签名密钥"))
      setSecret({ id: result.webhook.id, url: typeof result.webhook.url === "string" ? result.webhook.url : "", signingSecret: result.signingSecret })
      setConfirmRotationId(null)
    } catch (cause) { setError(messageOf(cause)) } finally { setRotatingId(null) }
  }

  const startEdit = (hook: WebhookSubscriptionView): void => {
    setEditingId(hook.id); setEditUrl(hook.url); setEditEvents(hook.purpose === "alerts" ? "*" : hook.events.join(", ")); setError(null); setConfirmRemovalId(null); setConfirmRotationId(null)
  }
  const saveEdit = async (webhookId: string): Promise<void> => {
    if (mutating) return
    if (editUrl.trim() === "") { setError(t("Webhook URL 不能为空")); return }
    setUpdatingId(webhookId); setError(null)
    try {
      const editingHook = webhooks.find(hook => hook.id === webhookId)
      const updated = await onUpdate(webhookId, { url: editUrl.trim(), events: editingHook?.purpose === "alerts" ? ["*"] : parseWebhookEvents(editEvents) })
      if (updated === null || typeof updated !== "object" || updated.id !== webhookId) throw new Error(t("更新响应与原订阅不匹配"))
      setEditingId(null)
    } catch (cause) { setError(messageOf(cause)) } finally { setUpdatingId(null) }
  }

  const enable = async (webhookId: string): Promise<void> => {
    if (mutating) return
    setTogglingId(webhookId); setError(null)
    try {
      const updated = await onSetEnabled(webhookId, true)
      if (updated === null || typeof updated !== "object" || updated.id !== webhookId || updated.enabled !== true) throw new Error(t("启用响应与原订阅不匹配"))
      setConfirmRemovalId(null); setConfirmRotationId(null)
    } catch (cause) { setError(messageOf(cause)) } finally { setTogglingId(null) }
  }

  const remove = async (webhookId: string): Promise<void> => {
    if (mutating) return
    setRemovingId(webhookId); setError(null)
    try {
      const removed = await onRemove(webhookId)
      if (!removed) { setError(t("订阅 {id} 已不存在或不属于当前频道", { id: webhookId })); return }
      setConfirmRemovalId(null)
      if (secret?.id === webhookId) setSecret(null)
    } catch (cause) { setError(messageOf(cause)) } finally { setRemovingId(null) }
  }

  const acknowledge = async (alertId: string): Promise<void> => {
    if (mutating || onAcknowledge === undefined) return
    setAckingId(alertId); setError(null)
    try { await onAcknowledge(alertId) } catch (cause) { setError(messageOf(cause)) } finally { setAckingId(null) }
  }

  return <div data-webhook-management="true" className={`${css.controlSurface} ${css.webhookManagement}`}>
    <h3 className={css.sectionTitle}>{t("Webhook 管理")}</h3>
    <form noValidate aria-label={t("注册 Webhook")} onSubmit={event => { void register(event) }} className={css.webhookForm}>
      <label>{t("用途 ")}<select aria-label={t("Webhook 用途")} value={purpose} onChange={event => { const next = event.target.value === "alerts" ? "alerts" : "business"; setPurpose(next); if (next === "alerts") setEventsInput("*") }}><option value="business">{t("频道业务事件")}</option><option value="alerts">{t("告警通知")}</option></select></label>
      <label>{t("接收 URL ")}<input aria-label={t("Webhook URL")} data-webhook-url-input="true" type="url" autoComplete="off" placeholder={t("https://receiver.example/hook 或 http://127.0.0.1:<port>/hook")} size={44} value={url} onChange={event => setUrl(event.target.value)} /></label>
      {purpose === "business" && <label>{t("事件 ")}<input aria-label={t("Webhook 事件")} data-webhook-events-input="true" autoComplete="off" size={24} value={eventsInput} onChange={event => setEventsInput(event.target.value)} /></label>}
      <button className={css.primary} type="submit" disabled={mutating}>{registering ? t("注册中…") : t("注册 Webhook")}</button>
      <span className={css.hint}>{purpose === "alerts" ? t("告警通知订阅只接收非秘密内部运维告警事件，不接收频道消息/结果正文或内部投递遥测；不会回送自己的告警。") : <>{t("事件用逗号或空格分隔；")}<code>*</code>{t(" 表示注册后全部频道事件。")}</>}</span>
    </form>
    {error !== null && <p role="alert" data-webhook-error="true" className={css.errorText}>{error}</p>}
    {secret !== null && <section className={css.secretNotice} role="status" data-webhook-signing-secret={secret.id}>
      <h4 className={css.subsectionTitle}>{t("签名密钥只显示一次 · ")}{secret.id}</h4>
      <p>{t("订阅：")}<code>{secret.url}</code>{t("。请立即把下面的密钥保存到接收方密钥仓库；关闭提示、切换频道或离开面板后无法再次查看，丢失只能删除重建订阅。")}</p>
      <div className={css.toolbar}>
        <input aria-label={t("Webhook 签名密钥 {id}", { id: secret.id })} data-webhook-secret-value="true" type="text" readOnly autoComplete="off" spellCheck={false} size={58} value={secret.signingSecret} onFocus={event => event.currentTarget.select()} />
        <button type="button" onClick={() => setSecret(null)}>{t("隐藏签名密钥")}</button>
      </div>
    </section>}
    {webhooks.length === 0 ? <p className={css.meta}>{t("尚无订阅")}</p> : webhooks.map(hook => <div key={hook.id} className={css.webhookRow} data-webhook-subscription={hook.id} data-webhook-enabled={hook.enabled ? "true" : "false"}>
      {editingId === hook.id ? <>
        <input aria-label={t("编辑 Webhook URL {id}", { id: hook.id })} data-webhook-edit-url="true" type="url" autoComplete="off" size={40} value={editUrl} onChange={event => setEditUrl(event.target.value)} />
        {hook.purpose !== "alerts" && <input aria-label={t("编辑 Webhook 事件 {id}", { id: hook.id })} data-webhook-edit-events="true" autoComplete="off" size={24} value={editEvents} onChange={event => setEditEvents(event.target.value)} />}
        <button className={css.primary} type="button" disabled={mutating} data-webhook-save-edit={hook.id} onClick={() => { void saveEdit(hook.id) }}>{updatingId === hook.id ? t("正在保存…") : t("保存订阅 {id}", { id: hook.id })}</button>
        <button type="button" disabled={mutating} onClick={() => setEditingId(null)}>{t("取消编辑")}</button>
        <span role="note">{hook.purpose === "alerts" ? t("告警通知仅可编辑目标 URL，事件固定为 *；ID、用途、secret、enabled、失败streak、已有投递与重放账本保留。") : t("仅改目标 URL/事件过滤；ID、secret、enabled、失败streak、已有投递与重放账本保留。后续新扫描事件按新过滤，已入队/重试投递会发往新URL。")}</span>
      </> : <>
        <span>{hook.id} · {hook.url} · {hook.purpose === "alerts" ? t("告警通知") : t("事件 {events}", { events: hook.events.join(", ") })} · {hook.enabled ? t("启用") : t("停用")}{(hook.consecutiveFailures ?? 0) > 0 ? t(" · 连续终态失败 {count}", { count: String(hook.consecutiveFailures) }) : ""}{(hook.probeFailures ?? 0) > 0 ? t(" · 探测失败 {count}", { count: String(hook.probeFailures) }) : ""}{!hook.enabled && hook.nextProbeAt !== undefined ? t(" · 自动探测待执行") : ""}</span>
        <button type="button" disabled={mutating} data-webhook-edit={hook.id} onClick={() => startEdit(hook)}>{t("编辑订阅 ")}{hook.id}</button>
      </>}
      {!hook.enabled && <button className={css.primary} type="button" disabled={mutating} data-webhook-enable={hook.id} onClick={() => { void enable(hook.id) }}>{togglingId === hook.id ? t("正在启用…") : t("重新启用 {id}", { id: hook.id })}</button>}
      {confirmRotationId === hook.id
        ? <>
          <button className={css.danger} type="button" disabled={mutating} data-webhook-confirm-rotate={hook.id} onClick={() => { void rotate(hook.id) }}>{rotatingId === hook.id ? t("正在轮换…") : t("确认轮换 {id}", { id: hook.id })}</button>
          <button type="button" disabled={mutating} onClick={() => setConfirmRotationId(null)}>{t("取消轮换")}</button>
          <span role="note">{t("旧签名密钥立即不再用于后续投递；订阅、投递记录与人工重放账本保留，不重放历史消息。")}</span>
        </>
        : <button type="button" disabled={mutating} data-webhook-rotate={hook.id} onClick={() => { setConfirmRotationId(hook.id); setConfirmRemovalId(null); setError(null) }}>{t("轮换签名密钥 ")}{hook.id}</button>}
      {confirmRemovalId === hook.id
        ? <>
          <button className={css.danger} type="button" disabled={mutating} data-webhook-confirm-remove={hook.id} onClick={() => { void remove(hook.id) }}>{removingId === hook.id ? t("正在删除…") : t("确认删除 {id}", { id: hook.id })}</button>
          <button type="button" disabled={mutating} onClick={() => setConfirmRemovalId(null)}>{t("取消删除")}</button>
          <span role="note">{t("将同时删除该订阅的投递记录，无法恢复；删除订阅也会删除其告警历史。")}</span>
        </>
        : <button className={css.danger} type="button" disabled={mutating} data-webhook-remove={hook.id} onClick={() => { setConfirmRemovalId(hook.id); setConfirmRotationId(null); setError(null) }}>{t("删除订阅 ")}{hook.id}</button>}
    </div>)}
    {deliveries.map(delivery => <div key={delivery.id} className={css.webhookRow} data-webhook-delivery={delivery.id} data-status={delivery.status}>
      <span>{delivery.id} · {delivery.eventType} · {delivery.status}{t(" · attempt ")}{String(delivery.attemptCount)}{(delivery.replayCount ?? 0) > 0 ? t(" · 人工重放 {count}", { count: String(delivery.replayCount) }) : ""}{delivery.lastHttpStatus === undefined ? "" : ` · HTTP ${String(delivery.lastHttpStatus)}`}{delivery.lastError === undefined ? "" : ` · ${delivery.lastError}`}</span>
      {delivery.status === "dead" && <button type="button" data-webhook-replay={delivery.id} onClick={() => onReplay(delivery.id)}>{t("重放死信 ")}{delivery.id}</button>}
    </div>)}
    {webhookAlerts.length > 0 && <section className={css.alertsSection} data-webhook-alerts="true" aria-label={t("Webhook 告警历史")}>
      <h4 className={css.subsectionTitle}>{t("告警历史（显示 ")}{String(webhookAlerts.length)}{t(" 条，最新在前；服务端每频道最多保留 200 条）")}</h4>
      {webhookAlerts.map(alert => <div key={alert.id} className={css.webhookAlertRow} data-webhook-alert={alert.id} data-alert-kind={alert.kind} data-alert-acknowledged={alert.acknowledgedAt === undefined ? "false" : "true"}>
        <span>{formatWebhookAlert(alert, t)}</span>
        {onAcknowledge !== undefined && alert.acknowledgedAt === undefined && <button className={css.primary} type="button" disabled={mutating} data-webhook-alert-ack={alert.id} onClick={() => { void acknowledge(alert.id) }}>{ackingId === alert.id ? t("正在确认…") : t("确认告警 {id}", { id: alert.id })}</button>}
      </div>)}
    </section>}
  </div>
}

export interface WebhookGovernancePolicy {
  readonly webhookFailureThreshold: number
  readonly webhookReplayCooldownMs: number
  readonly webhookMaxReplays: number
  readonly webhookProbeIntervalMs: number
  readonly webhookProbeMaxIntervalMs: number
  readonly webhookProbeJitterPercent: number
}

export interface WebhookPolicyEditorProps {
  /** Non-secret channel policyJson from the authenticated GET read. Missing fields use backend defaults. */
  readonly policyJson: string
  readonly onUpdate: (policy: WebhookGovernancePolicy) => Promise<void>
  /** Optional DSH locale translator. */
  readonly t?: UiTranslate
}

function policyNumber(policyJson: string, key: keyof WebhookGovernancePolicy, fallback: number): string {
  try {
    const raw = JSON.parse(policyJson) as Record<string, unknown>
    const value = raw[key]
    return typeof value === "number" && Number.isSafeInteger(value) ? String(value) : String(fallback)
  } catch { return String(fallback) }
}

/** Owner control for non-secret webhook governance fields persisted in the channel policy; backend validates and projects the truth. */
export function WebhookPolicyEditor({ policyJson, onUpdate, t: translate }: WebhookPolicyEditorProps): ReactNode {
  const t = translate ?? useUiCopy()
  const [threshold, setThreshold] = useState(() => policyNumber(policyJson, "webhookFailureThreshold", 1))
  const [cooldown, setCooldown] = useState(() => policyNumber(policyJson, "webhookReplayCooldownMs", 60000))
  const [maxReplays, setMaxReplays] = useState(() => policyNumber(policyJson, "webhookMaxReplays", 3))
  const [probeInterval, setProbeInterval] = useState(() => policyNumber(policyJson, "webhookProbeIntervalMs", 0))
  const [probeMaxInterval, setProbeMaxInterval] = useState(() => policyNumber(policyJson, "webhookProbeMaxIntervalMs", Math.max(3_600_000, Number(policyNumber(policyJson, "webhookProbeIntervalMs", 0)) || 0)))
  const [probeJitterPercent, setProbeJitterPercent] = useState(() => policyNumber(policyJson, "webhookProbeJitterPercent", 20))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async (event: { preventDefault: () => void }): Promise<void> => {
    event.preventDefault()
    if (saving) return
    const integer = (raw: string, label: string, min: number): number => {
      const value = Number(raw)
      if (raw.trim() === "" || !Number.isSafeInteger(value) || value < min) throw new Error(t("{label} 必须是不小于 {min} 的整数", { label, min: String(min) }))
      return value
    }
    try {
      const interval = integer(probeInterval, t("自动探测间隔毫秒"), 0)
      const maxInterval = integer(probeMaxInterval, t("最大探测间隔毫秒"), 1)
      const jitter = integer(probeJitterPercent, t("探测抖动百分比"), 0)
      if (jitter > 100) throw new Error(t("探测抖动百分比必须在 0 到 100 之间"))
      if (interval > 0 && maxInterval < interval) throw new Error(t("最大探测间隔必须不小于自动探测间隔"))
      const values: WebhookGovernancePolicy = {
        webhookFailureThreshold: integer(threshold, t("自动停用阈值"), 1),
        webhookReplayCooldownMs: integer(cooldown, t("重放冷却毫秒"), 0),
        webhookMaxReplays: integer(maxReplays, t("重放次数上限"), 0),
        webhookProbeIntervalMs: interval,
        webhookProbeMaxIntervalMs: maxInterval,
        webhookProbeJitterPercent: jitter,
      }
      setSaving(true); setError(null)
      await onUpdate(values)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setSaving(false) }
  }
  return <form noValidate aria-label={t("Webhook 治理策略")} onSubmit={event => { void save(event) }} className={`${css.controlSurface} ${css.policyEditor}`}>
    <h3 className={css.sectionTitle}>{t("Webhook 治理策略")}</h3>
    <label>{t("自动停用阈值 ")}<input aria-label={t("Webhook 自动停用阈值")} type="number" min={1} step={1} value={threshold} onChange={event => setThreshold(event.target.value)} /></label>
    <label>{t("重放冷却 ms ")}<input aria-label={t("Webhook 重放冷却毫秒")} type="number" min={0} step={1} value={cooldown} onChange={event => setCooldown(event.target.value)} /></label>
    <label>{t("重放次数上限 ")}<input aria-label={t("Webhook 重放次数上限")} type="number" min={0} step={1} value={maxReplays} onChange={event => setMaxReplays(event.target.value)} /></label>
    <label>{t("自动探测间隔 ms ")}<input aria-label={t("Webhook 自动探测间隔毫秒")} type="number" min={0} step={1} value={probeInterval} onChange={event => setProbeInterval(event.target.value)} /></label>
    <label>{t("最大探测间隔 ms ")}<input aria-label={t("Webhook 最大探测间隔毫秒")} type="number" min={1} step={1} value={probeMaxInterval} onChange={event => setProbeMaxInterval(event.target.value)} /></label>
    <label>{t("探测抖动 % ")}<input aria-label={t("Webhook 探测抖动百分比")} type="number" min={0} max={100} step={1} value={probeJitterPercent} onChange={event => setProbeJitterPercent(event.target.value)} /></label>
    <button className={css.primary} type="submit" disabled={saving}>{saving ? t("正在更新策略…") : t("更新 Webhook 治理策略")}</button>
    <span className={css.hint}>{t("阈值按连续终态失败计；冷却/上限 0 分别禁用等待/人工重放；自动探测间隔 0 关闭（默认），正值仅探测自动停用的订阅并经签名健康检查成功后恢复。第 N 次失败名义等待 min(上限, 间隔×2^(N-1))，再施加对称抖动并夹在 [0,上限]；上限须不小于间隔，抖动 0–100%，默认 1 小时/20%。仅 owner 可改。")}</span>
    {error !== null && <p role="alert" data-webhook-policy-error="true" className={css.errorText}>{error}</p>}
  </form>
}
