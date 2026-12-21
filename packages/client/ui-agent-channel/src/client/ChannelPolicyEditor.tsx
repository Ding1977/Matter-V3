import { useState, type CSSProperties, type ReactNode } from "react"

const row: CSSProperties = { display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }
const section: CSSProperties = { display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", width: "100%", paddingTop: 8, borderTop: "1px solid var(--border, #ddd)" }
const button: CSSProperties = { cursor: "pointer", padding: "4px 10px" }
const inputStyle: CSSProperties = { width: 120 }
const errorStyle: CSSProperties = { color: "#c53030", margin: "4px 0", width: "100%" }
const hint: CSSProperties = { opacity: 0.78, width: "100%", fontSize: 13 }

/** Nullable patch values accepted by the owner-only matter_channel updatePolicy action. */
export interface ChannelPolicyPatch {
  readonly leaseMs: number
  readonly maxAttempts: number
  readonly retryBaseMs: number
  readonly retryCapMs: number
  readonly maxRequestsPerWindow?: number | null
  readonly requestWindowMs?: number | null
  readonly maxRequestDepth?: number | null
  readonly maxTokensPerChain?: number | null
  readonly maxToolCallsPerChain?: number | null
  readonly maxCostMicrosPerChain?: number | null
  readonly webhookFailureThreshold: number
  readonly webhookReplayCooldownMs: number
  readonly webhookMaxReplays: number
  readonly webhookProbeIntervalMs: number
  readonly webhookProbeMaxIntervalMs: number
  readonly webhookProbeJitterPercent: number
}

export type ChannelPolicyField = keyof ChannelPolicyPatch
/** String form state for every editable field; optional empty string means "not configured". */
export type ChannelPolicyFormState = Readonly<Record<ChannelPolicyField, string>>

export interface ChannelPolicyEditorProps {
  /** Non-secret channel policyJson from authenticated GET; backend defaults apply to missing fields. */
  readonly policyJson: string
  /** Parent performs owner MCP updatePolicy with the returned patch, then refreshes GET truth. */
  readonly onUpdate: (patch: ChannelPolicyPatch) => Promise<void>
}

function rawPolicy(policyJson: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(policyJson) as unknown
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch { return {} }
}

function rawInteger(raw: Record<string, unknown>, key: string, fallback: number): string {
  const value = raw[key]
  return typeof value === "number" && Number.isSafeInteger(value) ? String(value) : String(fallback)
}

function optionalRaw(raw: Record<string, unknown>, key: string): string {
  const value = raw[key]
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : ""
}

/** Project persisted policy fields into bounded string controls; no state or defaults are persisted by this UI. */
export function channelPolicyFormFromJson(policyJson: string): ChannelPolicyFormState {
  const raw = rawPolicy(policyJson)
  const base = rawInteger(raw, "webhookProbeIntervalMs", 0)
  return {
    leaseMs: rawInteger(raw, "leaseMs", 600_000),
    maxAttempts: rawInteger(raw, "maxAttempts", 3),
    retryBaseMs: rawInteger(raw, "retryBaseMs", 30_000),
    retryCapMs: rawInteger(raw, "retryCapMs", 3_600_000),
    maxRequestsPerWindow: optionalRaw(raw, "maxRequestsPerWindow"),
    requestWindowMs: optionalRaw(raw, "requestWindowMs"),
    maxRequestDepth: optionalRaw(raw, "maxRequestDepth"),
    maxTokensPerChain: optionalRaw(raw, "maxTokensPerChain"),
    maxToolCallsPerChain: optionalRaw(raw, "maxToolCallsPerChain"),
    maxCostMicrosPerChain: optionalRaw(raw, "maxCostMicrosPerChain"),
    webhookFailureThreshold: rawInteger(raw, "webhookFailureThreshold", 1),
    webhookReplayCooldownMs: rawInteger(raw, "webhookReplayCooldownMs", 60_000),
    webhookMaxReplays: rawInteger(raw, "webhookMaxReplays", 3),
    webhookProbeIntervalMs: base,
    webhookProbeMaxIntervalMs: rawInteger(raw, "webhookProbeMaxIntervalMs", Math.max(3_600_000, Number(base) || 0)),
    webhookProbeJitterPercent: rawInteger(raw, "webhookProbeJitterPercent", 20),
  }
}

/**
 * Validate form strings and produce a partial patch:
 * required and webhook governance values are always present; optional budgets are omitted while never configured,
 * set when numeric, and explicitly null only when clearing a previously persisted optional field.
 */
export function channelPolicyPatchFromForm(policyJson: string, form: ChannelPolicyFormState): ChannelPolicyPatch {
  const original = rawPolicy(policyJson)
  const integer = (field: ChannelPolicyField, label: string, min: number, max = Number.MAX_SAFE_INTEGER): number => {
    const text = form[field].trim()
    const value = Number(text)
    if (text === "" || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${label} 必须是 ${String(min)} 到 ${String(max)} 之间的整数`)
    return value
  }
  const leaseMs = integer("leaseMs", "租约时长毫秒", 1)
  const maxAttempts = integer("maxAttempts", "最大尝试次数", 1)
  const retryBaseMs = integer("retryBaseMs", "重试基础退避毫秒", 1)
  const retryCapMs = integer("retryCapMs", "重试退避上限毫秒", 1)
  const windowCountText = form.maxRequestsPerWindow.trim(), windowMsText = form.requestWindowMs.trim()
  let maxRequestsPerWindow: number | null | undefined
  let requestWindowMs: number | null | undefined
  if (windowCountText === "" && windowMsText === "") {
    if (Object.prototype.hasOwnProperty.call(original, "maxRequestsPerWindow") || Object.prototype.hasOwnProperty.call(original, "requestWindowMs")) {
      maxRequestsPerWindow = null; requestWindowMs = null
    }
  } else if (windowCountText === "" || windowMsText === "") {
    throw new Error("请求窗口上限与请求窗口毫秒必须同时填写或同时留空")
  } else {
    maxRequestsPerWindow = integer("maxRequestsPerWindow", "请求窗口上限", 1)
    requestWindowMs = integer("requestWindowMs", "请求窗口毫秒", 1)
  }
  const optionalPositive = (field: "maxRequestDepth" | "maxTokensPerChain" | "maxToolCallsPerChain" | "maxCostMicrosPerChain", label: string): number | null | undefined => {
    const text = form[field].trim()
    if (text === "") return Object.prototype.hasOwnProperty.call(original, field) ? null : undefined
    return integer(field, label, 1)
  }
  const maxRequestDepth = optionalPositive("maxRequestDepth", "最大请求深度")
  const maxTokensPerChain = optionalPositive("maxTokensPerChain", "每链Token上限")
  const maxToolCallsPerChain = optionalPositive("maxToolCallsPerChain", "每链工具调用上限")
  const maxCostMicrosPerChain = optionalPositive("maxCostMicrosPerChain", "每链成本上限")
  const webhookFailureThreshold = integer("webhookFailureThreshold", "自动停用阈值", 1)
  const webhookReplayCooldownMs = integer("webhookReplayCooldownMs", "重放冷却毫秒", 0)
  const webhookMaxReplays = integer("webhookMaxReplays", "重放次数上限", 0)
  const webhookProbeIntervalMs = integer("webhookProbeIntervalMs", "自动探测间隔毫秒", 0)
  const webhookProbeMaxIntervalMs = integer("webhookProbeMaxIntervalMs", "最大探测间隔毫秒", 1)
  const jitterText = form.webhookProbeJitterPercent.trim()
  const webhookProbeJitterPercent = jitterText === "" ? 20 : integer("webhookProbeJitterPercent", "探测抖动百分比", 0, 100)
  if (webhookProbeIntervalMs > 0 && webhookProbeMaxIntervalMs < webhookProbeIntervalMs) throw new Error("最大探测间隔必须不小于自动探测间隔")
  return {
    leaseMs, maxAttempts, retryBaseMs, retryCapMs,
    ...(maxRequestsPerWindow === undefined ? {} : { maxRequestsPerWindow }),
    ...(requestWindowMs === undefined ? {} : { requestWindowMs }),
    ...(maxRequestDepth === undefined ? {} : { maxRequestDepth }),
    ...(maxTokensPerChain === undefined ? {} : { maxTokensPerChain }),
    ...(maxToolCallsPerChain === undefined ? {} : { maxToolCallsPerChain }),
    ...(maxCostMicrosPerChain === undefined ? {} : { maxCostMicrosPerChain }),
    webhookFailureThreshold, webhookReplayCooldownMs, webhookMaxReplays, webhookProbeIntervalMs, webhookProbeMaxIntervalMs, webhookProbeJitterPercent,
  }
}

/**
 * Owner control for the complete channel runtime lease/retry/request-budget and webhook policy.
 * Values project from authenticated GET policyJson; backend validation and refreshed GET remain authoritative.
 */
export function ChannelPolicyEditor({ policyJson, onUpdate }: ChannelPolicyEditorProps): ReactNode {
  const [form, setForm] = useState<ChannelPolicyFormState>(() => channelPolicyFormFromJson(policyJson))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const update = (field: ChannelPolicyField): ((event: { readonly target: { readonly value: string } }) => void) => event => {
    setForm(previous => ({ ...previous, [field]: event.target.value }))
  }
  const save = async (event: { preventDefault: () => void }): Promise<void> => {
    event.preventDefault()
    if (saving) return
    let patch: ChannelPolicyPatch
    try { patch = channelPolicyPatchFromForm(policyJson, form) } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause)); return
    }
    setSaving(true); setError(null)
    try { await onUpdate(patch) } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) } finally { setSaving(false) }
  }
  const field = (label: string, name: ChannelPolicyField, ariaLabel: string, min: number, max?: number, placeholder?: string): ReactNode =>
    <label>{label} <input aria-label={ariaLabel} type="number" inputMode="numeric" min={min} {...(max === undefined ? {} : { max })} step={1} placeholder={placeholder} value={form[name]} onChange={update(name)} style={inputStyle} /></label>
  return <form noValidate aria-label="频道运行与 Webhook 策略" onSubmit={event => { void save(event) }} data-channel-policy-editor="true" style={{ ...row, margin: "12px 0", padding: 10, border: "1px solid var(--border, #ccc)", borderRadius: 8 }}>
    <h3 style={{ margin: 0, fontSize: 16, width: "100%" }}>频道运行、预算与 Webhook 策略</h3>
    <section style={section} data-channel-policy-runtime="true">
      <h4 style={{ margin: 0, width: "100%", fontSize: 14 }}>租约与重试</h4>
      {field("租约 ms", "leaseMs", "策略租约毫秒", 1)}
      {field("最大尝试", "maxAttempts", "策略最大尝试次数", 1)}
      {field("重试基础 ms", "retryBaseMs", "策略重试基础毫秒", 1)}
      {field("重试上限 ms", "retryCapMs", "策略重试上限毫秒", 1)}
    </section>
    <section style={section} data-channel-policy-budgets="true">
      <h4 style={{ margin: 0, width: "100%", fontSize: 14 }}>请求频控、深度与显式预算</h4>
      {field("请求窗口上限", "maxRequestsPerWindow", "策略请求窗口上限", 1, undefined, "未启用")}
      {field("请求窗口 ms", "requestWindowMs", "策略请求窗口毫秒", 1, undefined, "未启用")}
      {field("最大请求深度", "maxRequestDepth", "策略最大请求深度", 1, undefined, "未限制")}
      {field("每链 Token", "maxTokensPerChain", "策略最大Token用量", 1, undefined, "未限制")}
      {field("每链工具调用", "maxToolCallsPerChain", "策略最大工具调用数", 1, undefined, "未限制")}
      {field("每链成本 µUSD", "maxCostMicrosPerChain", "策略最大成本微美元", 1, undefined, "未限制")}
      <span style={hint}>频控两项同时填写启用、同时留空关闭；预算字段留空表示未设置且不会把缺失用量估算为零。成本只接受显式 provider 上报的整数微美元（1 USD = 1,000,000 µUSD），不做币种换算或 DSH 缺失成本估算。请求深度按根请求链计，预算超限由后端拒绝新 Handoff。空值保存只清除原本已持久化的可选限制。</span>
    </section>
    <section style={section} data-channel-policy-webhook="true">
      <h4 style={{ margin: 0, width: "100%", fontSize: 14 }}>Webhook 治理</h4>
      {field("停止阈值", "webhookFailureThreshold", "Webhook 自动停用阈值", 1)}
      {field("重放冷却 ms", "webhookReplayCooldownMs", "Webhook 重放冷却毫秒", 0)}
      {field("重放上限", "webhookMaxReplays", "Webhook 重放次数上限", 0)}
      {field("探测基础 ms", "webhookProbeIntervalMs", "Webhook 自动探测间隔毫秒", 0)}
      {field("探测最大 ms", "webhookProbeMaxIntervalMs", "Webhook 最大探测间隔毫秒", 1)}
      {field("抖动 %", "webhookProbeJitterPercent", "Webhook 探测抖动百分比", 0, 100)}
      <span style={hint}>阈值按连续终态失败计；冷却/重放上限 0 分别禁用等待/人工重放；探测基础间隔 0 关闭，正值仅探测自动停用的订阅。第 N 次失败名义等待 min(上限, 基础×2^(N-1))，施加对称抖动并夹在 [0,上限]；上限须不小于基础间隔，抖动 0–100%，默认 1 小时/20%。</span>
    </section>
    <button style={button} type="submit" disabled={saving}>{saving ? "正在更新策略…" : "更新频道策略"}</button>
    <span style={{ opacity: 0.78 }}>仅频道 owner 可修改；后端原子校验完整策略，每次成功后重新读取 GET 权威配置与运行行为。Webhook 管理区的专用编辑器和本完整策略编辑器不是两份存储，均提交 updatePolicy。</span>
    {error !== null && <p role="alert" data-channel-policy-error="true" style={errorStyle}>{error}</p>}
  </form>
}
