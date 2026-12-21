import { useState, type CSSProperties, type ReactNode } from "react"

const heading: CSSProperties = { margin: "0 0 10px", fontSize: 20 }
const subheading: CSSProperties = { margin: "8px 0", fontSize: 15 }
const row: CSSProperties = { display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }
const button: CSSProperties = { cursor: "pointer", padding: "4px 10px" }
const notice: CSSProperties = { border: "1px solid #d69e2e", borderRadius: 6, padding: 10, margin: "8px 0" }
const errorStyle: CSSProperties = { color: "#c53030", margin: "4px 0" }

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
export function formatWebhookAlert(alert: WebhookAlertView): string {
  const ack = alert.acknowledgedAt === undefined ? "" : ` · 已确认 ${alert.acknowledgedBy ?? "?"} @ ${String(alert.acknowledgedAt)}`
  const http = alert.lastHttpStatus === undefined ? "" : ` · HTTP ${String(alert.lastHttpStatus)}`
  const error = alert.lastError === undefined ? "" : ` · ${alert.lastError}`
  const next = alert.nextProbeAt === undefined ? "" : ` · 下次探测 ${String(alert.nextProbeAt)}`
  if (alert.kind === "auto_disabled") {
    return `${String(alert.at)} · ${alert.webhookId} · 自动停用 · 连续终态失败 ${String(alert.consecutiveFailures ?? 0)}/${String(alert.threshold ?? 1)} · 投递 ${alert.deliveryId ?? "?"} 尝试 ${String(alert.attemptCount ?? 0)}${http}${error}${next}${ack}`
  }
  if (alert.kind === "probe_failed") {
    const jitter = alert.jitterMs ?? 0
    return `${String(alert.at)} · ${alert.webhookId} · 自动探测失败 · 探测 #${String(alert.probeAttempt ?? 0)} · 连续失败 ${String(alert.probeFailures ?? 0)} · 等待 ${String(alert.delayMs ?? 0)}ms（基准 ${String(alert.nominalDelayMs ?? 0)}，抖动 ${jitter >= 0 ? "+" : ""}${String(jitter)}，上限${alert.capped === true ? "已触达" : "未触达"}）${next}${http}${error}${ack}`
  }
  if (alert.kind === "probe_recovered") {
    return `${String(alert.at)} · ${alert.webhookId} · 自动探测恢复 · 探测 #${String(alert.probeAttempt ?? 0)} · 此前连续失败 ${String(alert.failedProbes ?? 0)}${http}${ack}`
  }
  return `${String(alert.at)} · ${alert.webhookId} · ${alert.kind}${ack}`
}

/**
 * Native webhook subscription registration, removal and one-time secret display.
 * Inventory comes from GET reads; actions go through the owner-authorized MCP handler.
 * Signing secrets never enter browser storage, status text, URLs or logs.
 */
export function WebhookManagement({ webhooks, deliveries, webhookAlerts = [], onReplay, onRegister, onRotate, onUpdate, onSetEnabled, onRemove, onAcknowledge }: WebhookManagementProps): ReactNode {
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
    if (url.trim() === "") { setError("Webhook URL 不能为空"); return }
    const draft: RegisterWebhookDraft = { url: url.trim(), events: purpose === "alerts" ? ["*"] : parseWebhookEvents(eventsInput), ...(purpose === "alerts" ? { purpose: "alerts" as const } : {}) }
    setRegistering(true); setError(null)
    try {
      const result = await onRegister(draft)
      if (result === null || typeof result !== "object" || typeof result.webhook?.id !== "string" || result.webhook.id === "" || typeof result.signingSecret !== "string" || result.signingSecret === "") throw new Error("注册响应缺少订阅标识或一次性签名密钥")
      setSecret({ id: result.webhook.id, url: typeof result.webhook.url === "string" ? result.webhook.url : draft.url, signingSecret: result.signingSecret })
      setUrl(""); setEventsInput("*"); setPurpose("business")
    } catch (cause) { setError(messageOf(cause)) } finally { setRegistering(false) }
  }

  const rotate = async (webhookId: string): Promise<void> => {
    if (mutating) return
    setRotatingId(webhookId); setError(null)
    try {
      const result = await onRotate(webhookId)
      if (result === null || typeof result !== "object" || typeof result.webhook?.id !== "string" || result.webhook.id === "" || typeof result.signingSecret !== "string" || result.signingSecret === "") throw new Error("轮换响应缺少订阅标识或一次性签名密钥")
      setSecret({ id: result.webhook.id, url: typeof result.webhook.url === "string" ? result.webhook.url : "", signingSecret: result.signingSecret })
      setConfirmRotationId(null)
    } catch (cause) { setError(messageOf(cause)) } finally { setRotatingId(null) }
  }

  const startEdit = (hook: WebhookSubscriptionView): void => {
    setEditingId(hook.id); setEditUrl(hook.url); setEditEvents(hook.purpose === "alerts" ? "*" : hook.events.join(", ")); setError(null); setConfirmRemovalId(null); setConfirmRotationId(null)
  }
  const saveEdit = async (webhookId: string): Promise<void> => {
    if (mutating) return
    if (editUrl.trim() === "") { setError("Webhook URL 不能为空"); return }
    setUpdatingId(webhookId); setError(null)
    try {
      const editingHook = webhooks.find(hook => hook.id === webhookId)
      const updated = await onUpdate(webhookId, { url: editUrl.trim(), events: editingHook?.purpose === "alerts" ? ["*"] : parseWebhookEvents(editEvents) })
      if (updated === null || typeof updated !== "object" || updated.id !== webhookId) throw new Error("更新响应与原订阅不匹配")
      setEditingId(null)
    } catch (cause) { setError(messageOf(cause)) } finally { setUpdatingId(null) }
  }

  const enable = async (webhookId: string): Promise<void> => {
    if (mutating) return
    setTogglingId(webhookId); setError(null)
    try {
      const updated = await onSetEnabled(webhookId, true)
      if (updated === null || typeof updated !== "object" || updated.id !== webhookId || updated.enabled !== true) throw new Error("启用响应与原订阅不匹配")
      setConfirmRemovalId(null); setConfirmRotationId(null)
    } catch (cause) { setError(messageOf(cause)) } finally { setTogglingId(null) }
  }

  const remove = async (webhookId: string): Promise<void> => {
    if (mutating) return
    setRemovingId(webhookId); setError(null)
    try {
      const removed = await onRemove(webhookId)
      if (!removed) { setError(`订阅 ${webhookId} 已不存在或不属于当前频道`); return }
      setConfirmRemovalId(null)
      if (secret?.id === webhookId) setSecret(null)
    } catch (cause) { setError(messageOf(cause)) } finally { setRemovingId(null) }
  }

  const acknowledge = async (alertId: string): Promise<void> => {
    if (mutating || onAcknowledge === undefined) return
    setAckingId(alertId); setError(null)
    try { await onAcknowledge(alertId) } catch (cause) { setError(messageOf(cause)) } finally { setAckingId(null) }
  }

  return <div data-webhook-management="true">
    <h3 style={heading}>Webhook 管理</h3>
    <form noValidate aria-label="注册 Webhook" onSubmit={event => { void register(event) }} style={{ ...row, marginBottom: 8 }}>
      <label>用途 <select aria-label="Webhook 用途" value={purpose} onChange={event => { const next = event.target.value === "alerts" ? "alerts" : "business"; setPurpose(next); if (next === "alerts") setEventsInput("*") }}><option value="business">频道业务事件</option><option value="alerts">告警通知</option></select></label>
      <label>接收 URL <input aria-label="Webhook URL" type="url" autoComplete="off" placeholder="https://receiver.example/hook 或 http://127.0.0.1:<port>/hook" size={44} value={url} onChange={event => setUrl(event.target.value)} /></label>
      {purpose === "business" && <label>事件 <input aria-label="Webhook 事件" autoComplete="off" size={24} value={eventsInput} onChange={event => setEventsInput(event.target.value)} /></label>}
      <button style={button} type="submit" disabled={mutating}>{registering ? "注册中…" : "注册 Webhook"}</button>
      <span style={{ opacity: 0.8 }}>{purpose === "alerts" ? "告警通知订阅只接收非秘密内部运维告警事件，不接收频道消息/结果正文或内部投递遥测；不会回送自己的告警。" : <>事件用逗号或空格分隔；<code>*</code> 表示注册后全部频道事件。</>}</span>
    </form>
    {error !== null && <p role="alert" data-webhook-error="true" style={errorStyle}>{error}</p>}
    {secret !== null && <section style={notice} role="status" data-webhook-signing-secret={secret.id}>
      <h4 style={subheading}>签名密钥只显示一次 · {secret.id}</h4>
      <p>订阅：<code>{secret.url}</code>。请立即把下面的密钥保存到接收方密钥仓库；关闭提示、切换频道或离开面板后无法再次查看，丢失只能删除重建订阅。</p>
      <div style={row}>
        <input aria-label={`Webhook 签名密钥 ${secret.id}`} data-webhook-secret-value="true" type="text" readOnly autoComplete="off" spellCheck={false} size={58} value={secret.signingSecret} onFocus={event => event.currentTarget.select()} style={{ fontFamily: "monospace" }} />
        <button style={button} type="button" onClick={() => setSecret(null)}>隐藏签名密钥</button>
      </div>
    </section>}
    {webhooks.length === 0 ? <p>尚无订阅</p> : webhooks.map(hook => <div key={hook.id} data-webhook-subscription={hook.id} data-webhook-enabled={hook.enabled ? "true" : "false"} style={{ ...row, padding: "4px 0" }}>
      {editingId === hook.id ? <>
        <input aria-label={`编辑 Webhook URL ${hook.id}`} type="url" autoComplete="off" size={40} value={editUrl} onChange={event => setEditUrl(event.target.value)} />
        {hook.purpose !== "alerts" && <input aria-label={`编辑 Webhook 事件 ${hook.id}`} autoComplete="off" size={24} value={editEvents} onChange={event => setEditEvents(event.target.value)} />}
        <button style={button} type="button" disabled={mutating} data-webhook-save-edit={hook.id} onClick={() => { void saveEdit(hook.id) }}>{updatingId === hook.id ? "正在保存…" : `保存订阅 ${hook.id}`}</button>
        <button style={button} type="button" disabled={mutating} onClick={() => setEditingId(null)}>取消编辑</button>
        <span role="note">{hook.purpose === "alerts" ? "告警通知仅可编辑目标 URL，事件固定为 *；ID、用途、secret、enabled、失败streak、已有投递与重放账本保留。" : "仅改目标 URL/事件过滤；ID、secret、enabled、失败streak、已有投递与重放账本保留。后续新扫描事件按新过滤，已入队/重试投递会发往新URL。"}</span>
      </> : <>
        <span>{hook.id} · {hook.url} · {hook.purpose === "alerts" ? "告警通知" : `事件 ${hook.events.join(", ")}`} · {hook.enabled ? "启用" : "停用"}{(hook.consecutiveFailures ?? 0) > 0 ? ` · 连续终态失败 ${String(hook.consecutiveFailures)}` : ""}{(hook.probeFailures ?? 0) > 0 ? ` · 探测失败 ${String(hook.probeFailures)}` : ""}{!hook.enabled && hook.nextProbeAt !== undefined ? " · 自动探测待执行" : ""}</span>
        <button style={{ ...button }} type="button" disabled={mutating} data-webhook-edit={hook.id} onClick={() => startEdit(hook)}>编辑订阅 {hook.id}</button>
      </>}
      {!hook.enabled && <button style={button} type="button" disabled={mutating} data-webhook-enable={hook.id} onClick={() => { void enable(hook.id) }}>{togglingId === hook.id ? "正在启用…" : `重新启用 ${hook.id}`}</button>}
      {confirmRotationId === hook.id
        ? <>
          <button style={button} type="button" disabled={mutating} data-webhook-confirm-rotate={hook.id} onClick={() => { void rotate(hook.id) }}>{rotatingId === hook.id ? "正在轮换…" : `确认轮换 ${hook.id}`}</button>
          <button style={button} type="button" disabled={mutating} onClick={() => setConfirmRotationId(null)}>取消轮换</button>
          <span role="note">旧签名密钥立即不再用于后续投递；订阅、投递记录与人工重放账本保留，不重放历史消息。</span>
        </>
        : <button style={button} type="button" disabled={mutating} data-webhook-rotate={hook.id} onClick={() => { setConfirmRotationId(hook.id); setConfirmRemovalId(null); setError(null) }}>轮换签名密钥 {hook.id}</button>}
      {confirmRemovalId === hook.id
        ? <>
          <button style={button} type="button" disabled={mutating} data-webhook-confirm-remove={hook.id} onClick={() => { void remove(hook.id) }}>{removingId === hook.id ? "正在删除…" : `确认删除 ${hook.id}`}</button>
          <button style={button} type="button" disabled={mutating} onClick={() => setConfirmRemovalId(null)}>取消删除</button>
          <span role="note">将同时删除该订阅的投递记录，无法恢复；删除订阅也会删除其告警历史。</span>
        </>
        : <button style={button} type="button" disabled={mutating} data-webhook-remove={hook.id} onClick={() => { setConfirmRemovalId(hook.id); setConfirmRotationId(null); setError(null) }}>删除订阅 {hook.id}</button>}
    </div>)}
    {deliveries.map(delivery => <div key={delivery.id} data-webhook-delivery={delivery.id} data-status={delivery.status} style={{ ...row, padding: "4px 0" }}>
      <span>{delivery.id} · {delivery.eventType} · {delivery.status} · attempt {String(delivery.attemptCount)}{(delivery.replayCount ?? 0) > 0 ? ` · 人工重放 ${String(delivery.replayCount)}` : ""}{delivery.lastHttpStatus === undefined ? "" : ` · HTTP ${String(delivery.lastHttpStatus)}`}{delivery.lastError === undefined ? "" : ` · ${delivery.lastError}`}</span>
      {delivery.status === "dead" && <button style={button} data-webhook-replay={delivery.id} onClick={() => onReplay(delivery.id)}>重放死信 {delivery.id}</button>}
    </div>)}
    {webhookAlerts.length > 0 && <section data-webhook-alerts="true" aria-label="Webhook 告警历史">
      <h4 style={subheading}>告警历史（显示 {String(webhookAlerts.length)} 条，最新在前；服务端每频道最多保留 200 条）</h4>
      {webhookAlerts.map(alert => <div key={alert.id} data-webhook-alert={alert.id} data-alert-kind={alert.kind} data-alert-acknowledged={alert.acknowledgedAt === undefined ? "false" : "true"} style={{ ...row, padding: "3px 0", fontSize: 13 }}>
        <span>{formatWebhookAlert(alert)}</span>
        {onAcknowledge !== undefined && alert.acknowledgedAt === undefined && <button style={button} type="button" disabled={mutating} data-webhook-alert-ack={alert.id} onClick={() => { void acknowledge(alert.id) }}>{ackingId === alert.id ? "正在确认…" : `确认告警 ${alert.id}`}</button>}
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
}

function policyNumber(policyJson: string, key: keyof WebhookGovernancePolicy, fallback: number): string {
  try {
    const raw = JSON.parse(policyJson) as Record<string, unknown>
    const value = raw[key]
    return typeof value === "number" && Number.isSafeInteger(value) ? String(value) : String(fallback)
  } catch { return String(fallback) }
}

/** Owner control for non-secret webhook governance fields persisted in the channel policy; backend validates and projects the truth. */
export function WebhookPolicyEditor({ policyJson, onUpdate }: WebhookPolicyEditorProps): ReactNode {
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
      if (raw.trim() === "" || !Number.isSafeInteger(value) || value < min) throw new Error(`${label} 必须是不小于 ${String(min)} 的整数`)
      return value
    }
    try {
      const interval = integer(probeInterval, "自动探测间隔毫秒", 0)
      const maxInterval = integer(probeMaxInterval, "最大探测间隔毫秒", 1)
      const jitter = integer(probeJitterPercent, "探测抖动百分比", 0)
      if (jitter > 100) throw new Error("探测抖动百分比必须在 0 到 100 之间")
      if (interval > 0 && maxInterval < interval) throw new Error("最大探测间隔必须不小于自动探测间隔")
      const values: WebhookGovernancePolicy = {
        webhookFailureThreshold: integer(threshold, "自动停用阈值", 1),
        webhookReplayCooldownMs: integer(cooldown, "重放冷却毫秒", 0),
        webhookMaxReplays: integer(maxReplays, "重放次数上限", 0),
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
  return <form noValidate aria-label="Webhook 治理策略" onSubmit={event => { void save(event) }} style={{ ...row, margin: "12px 0", padding: 10, border: "1px solid var(--border, #ccc)", borderRadius: 8 }}>
    <h3 style={{ ...heading, width: "100%", margin: 0 }}>Webhook 治理策略</h3>
    <label>自动停用阈值 <input aria-label="Webhook 自动停用阈值" type="number" min={1} step={1} value={threshold} onChange={event => setThreshold(event.target.value)} style={{ width: 80 }} /></label>
    <label>重放冷却 ms <input aria-label="Webhook 重放冷却毫秒" type="number" min={0} step={1} value={cooldown} onChange={event => setCooldown(event.target.value)} style={{ width: 110 }} /></label>
    <label>重放次数上限 <input aria-label="Webhook 重放次数上限" type="number" min={0} step={1} value={maxReplays} onChange={event => setMaxReplays(event.target.value)} style={{ width: 80 }} /></label>
    <label>自动探测间隔 ms <input aria-label="Webhook 自动探测间隔毫秒" type="number" min={0} step={1} value={probeInterval} onChange={event => setProbeInterval(event.target.value)} style={{ width: 110 }} /></label>
    <label>最大探测间隔 ms <input aria-label="Webhook 最大探测间隔毫秒" type="number" min={1} step={1} value={probeMaxInterval} onChange={event => setProbeMaxInterval(event.target.value)} style={{ width: 120 }} /></label>
    <label>探测抖动 % <input aria-label="Webhook 探测抖动百分比" type="number" min={0} max={100} step={1} value={probeJitterPercent} onChange={event => setProbeJitterPercent(event.target.value)} style={{ width: 90 }} /></label>
    <button style={button} type="submit" disabled={saving}>{saving ? "正在更新策略…" : "更新 Webhook 治理策略"}</button>
    <span style={{ opacity: 0.75 }}>阈值按连续终态失败计；冷却/上限 0 分别禁用等待/人工重放；自动探测间隔 0 关闭（默认），正值仅探测自动停用的订阅并经签名健康检查成功后恢复。第 N 次失败名义等待 min(上限, 间隔×2^(N-1))，再施加对称抖动并夹在 [0,上限]；上限须不小于间隔，抖动 0–100%，默认 1 小时/20%。仅 owner 可改。</span>
    {error !== null && <p role="alert" data-webhook-policy-error="true" style={{ ...errorStyle, width: "100%" }}>{error}</p>}
  </form>
}
