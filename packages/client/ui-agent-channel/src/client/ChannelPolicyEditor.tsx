import { useState, type ReactNode } from "react"
import css from "./AgentChannel.module.css"
import { defaultTranslate, useUiCopy, type UiTranslate } from "./ui-copy.ts"

/** One validated named sliding-window quota sent to updatePolicy. */
export interface ChannelRequestWindowRule {
  readonly name: string
  readonly maxRequests: number
  readonly windowMs: number
}

/** String draft of one named request-window rule; rows are UI-only and never persisted locally. */
export interface ChannelRequestWindowRuleDraft {
  readonly name: string
  readonly maxRequests: string
  readonly windowMs: string
}

/** Nullable patch values accepted by the owner-only matter_channel updatePolicy action. */
export interface ChannelPolicyPatch {
  readonly leaseMs: number
  readonly maxAttempts: number
  readonly retryBaseMs: number
  readonly retryCapMs: number
  readonly maxRequestsPerWindow?: number | null
  readonly requestWindowMs?: number | null
  readonly requestWindows?: readonly ChannelRequestWindowRule[] | null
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

export type ChannelPolicyField = Exclude<keyof ChannelPolicyPatch, "requestWindows">
/** String form state for every editable field; optional empty string means "not configured". */
export type ChannelPolicyFormState = Readonly<Record<ChannelPolicyField, string>>

export interface ChannelPolicyEditorProps {
  /** Non-secret channel policyJson from authenticated GET; backend defaults apply to missing fields. */
  readonly policyJson: string
  /** Parent performs owner MCP updatePolicy with the returned patch, then refreshes GET truth. */
  readonly onUpdate: (patch: ChannelPolicyPatch) => Promise<void>
  /** Optional DSH locale translator; standalone renders default to Chinese. */
  readonly t?: UiTranslate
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
 * Project persisted named request-window rules into editable string drafts. Malformed stored shapes are ignored until
 * the backend supplies authoritative policyJson; absent and empty arrays both produce no rows.
 */
export function channelRequestWindowsFromJson(policyJson: string): readonly ChannelRequestWindowRuleDraft[] {
  const raw = rawPolicy(policyJson)["requestWindows"]
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry): readonly ChannelRequestWindowRuleDraft[] => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return []
    const row = entry as Record<string, unknown>
    return [{
      name: typeof row["name"] === "string" ? row["name"] : "",
      maxRequests: typeof row["maxRequests"] === "number" && Number.isSafeInteger(row["maxRequests"]) ? String(row["maxRequests"]) : "",
      windowMs: typeof row["windowMs"] === "number" && Number.isSafeInteger(row["windowMs"]) ? String(row["windowMs"]) : "",
    }]
  })
}

/** Maximum named request-window rules accepted by the domain policy. */
export const MAX_CHANNEL_REQUEST_WINDOWS = 16

/**
 * Validate form strings and produce a partial patch:
 * required and webhook governance values are always present; optional budgets are omitted while never configured,
 * set when numeric, and explicitly null only when clearing a previously persisted optional field.
 */
export function channelPolicyPatchFromForm(
  policyJson: string,
  form: ChannelPolicyFormState,
  rules: readonly ChannelRequestWindowRuleDraft[] = channelRequestWindowsFromJson(policyJson),
  t: UiTranslate = defaultTranslate,
): ChannelPolicyPatch {
  const original = rawPolicy(policyJson)
  const integer = (field: ChannelPolicyField, label: string, min: number, max = Number.MAX_SAFE_INTEGER): number => {
    const text = form[field].trim()
    const value = Number(text)
    if (text === "" || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(t("{label} 必须是 {min} 到 {max} 之间的整数", { label, min: String(min), max: String(max) }))
    return value
  }
  const leaseMs = integer("leaseMs", t("租约时长毫秒"), 1)
  const maxAttempts = integer("maxAttempts", t("最大尝试次数"), 1)
  const retryBaseMs = integer("retryBaseMs", t("重试基础退避毫秒"), 1)
  const retryCapMs = integer("retryCapMs", t("重试退避上限毫秒"), 1)
  const windowCountText = form.maxRequestsPerWindow.trim(), windowMsText = form.requestWindowMs.trim()
  let maxRequestsPerWindow: number | null | undefined
  let requestWindowMs: number | null | undefined
  if (windowCountText === "" && windowMsText === "") {
    if (Object.prototype.hasOwnProperty.call(original, "maxRequestsPerWindow") || Object.prototype.hasOwnProperty.call(original, "requestWindowMs")) {
      maxRequestsPerWindow = null; requestWindowMs = null
    }
  } else if (windowCountText === "" || windowMsText === "") {
    throw new Error(t("请求窗口上限与请求窗口毫秒必须同时填写或同时留空"))
  } else {
    maxRequestsPerWindow = integer("maxRequestsPerWindow", t("请求窗口上限"), 1)
    requestWindowMs = integer("requestWindowMs", t("请求窗口毫秒"), 1)
  }
  let requestWindows: readonly ChannelRequestWindowRule[] | null | undefined
  if (rules.length > MAX_CHANNEL_REQUEST_WINDOWS) throw new Error(t("多规则请求配额最多 {max} 条", { max: String(MAX_CHANNEL_REQUEST_WINDOWS) }))
  if (rules.length === 0) {
    if (Object.prototype.hasOwnProperty.call(original, "requestWindows")) requestWindows = null
  } else {
    const names = new Set<string>()
    requestWindows = rules.map((draft, index) => {
      const position = index + 1
      const name = draft.name.trim()
      if (name === "" || name.length > 64 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error(t("配额规则 {position} 规则名必须是 1 到 64 个可打印字符", { position: String(position) }))
      const key = name.toLowerCase()
      if (names.has(key)) throw new Error(t("配额规则 {position} 规则名 {name} 重复（不区分大小写）", { position: String(position), name: JSON.stringify(name) }))
      names.add(key)
      const number = (text: string, label: string): number => {
        const trimmed = text.trim(); const value = Number(trimmed)
        if (trimmed === "" || !Number.isSafeInteger(value) || value < 1) throw new Error(t("配额规则 {position} {label} 必须是正整数", { position: String(position), label }))
        return value
      }
      return { name, maxRequests: number(draft.maxRequests, t("上限")), windowMs: number(draft.windowMs, t("窗口毫秒")) }
    })
  }
  const optionalPositive = (field: "maxRequestDepth" | "maxTokensPerChain" | "maxToolCallsPerChain" | "maxCostMicrosPerChain", label: string): number | null | undefined => {
    const text = form[field].trim()
    if (text === "") return Object.prototype.hasOwnProperty.call(original, field) ? null : undefined
    return integer(field, label, 1)
  }
  const maxRequestDepth = optionalPositive("maxRequestDepth", t("最大请求深度"))
  const maxTokensPerChain = optionalPositive("maxTokensPerChain", t("每链Token上限"))
  const maxToolCallsPerChain = optionalPositive("maxToolCallsPerChain", t("每链工具调用上限"))
  const maxCostMicrosPerChain = optionalPositive("maxCostMicrosPerChain", t("每链成本上限"))
  const webhookFailureThreshold = integer("webhookFailureThreshold", t("自动停用阈值"), 1)
  const webhookReplayCooldownMs = integer("webhookReplayCooldownMs", t("重放冷却毫秒"), 0)
  const webhookMaxReplays = integer("webhookMaxReplays", t("重放次数上限"), 0)
  const webhookProbeIntervalMs = integer("webhookProbeIntervalMs", t("自动探测间隔毫秒"), 0)
  const webhookProbeMaxIntervalMs = integer("webhookProbeMaxIntervalMs", t("最大探测间隔毫秒"), 1)
  const jitterText = form.webhookProbeJitterPercent.trim()
  const webhookProbeJitterPercent = jitterText === "" ? 20 : integer("webhookProbeJitterPercent", t("探测抖动百分比"), 0, 100)
  if (webhookProbeIntervalMs > 0 && webhookProbeMaxIntervalMs < webhookProbeIntervalMs) throw new Error(t("最大探测间隔必须不小于自动探测间隔"))
  return {
    leaseMs, maxAttempts, retryBaseMs, retryCapMs,
    ...(maxRequestsPerWindow === undefined ? {} : { maxRequestsPerWindow }),
    ...(requestWindowMs === undefined ? {} : { requestWindowMs }),
    ...(requestWindows === undefined ? {} : { requestWindows }),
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
export function ChannelPolicyEditor({ policyJson, onUpdate, t: translate }: ChannelPolicyEditorProps): ReactNode {
  const t = translate ?? useUiCopy()
  const [form, setForm] = useState<ChannelPolicyFormState>(() => channelPolicyFormFromJson(policyJson))
  const [rules, setRules] = useState<readonly ChannelRequestWindowRuleDraft[]>(() => channelRequestWindowsFromJson(policyJson))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const update = (field: ChannelPolicyField): ((event: { readonly target: { readonly value: string } }) => void) => event => {
    setForm(previous => ({ ...previous, [field]: event.target.value }))
  }
  const updateRule = (index: number, field: keyof ChannelRequestWindowRuleDraft): ((event: { readonly target: { readonly value: string } }) => void) => event => {
    setRules(previous => previous.map((rule, position) => position === index ? { ...rule, [field]: event.target.value } : rule))
  }
  const save = async (event: { preventDefault: () => void }): Promise<void> => {
    event.preventDefault()
    if (saving) return
    let patch: ChannelPolicyPatch
    try { patch = channelPolicyPatchFromForm(policyJson, form, rules, t) } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause)); return
    }
    setSaving(true); setError(null)
    try { await onUpdate(patch) } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) } finally { setSaving(false) }
  }
  const field = (label: string, name: ChannelPolicyField, ariaLabel: string, min: number, max?: number, placeholder?: string): ReactNode =>
    <label>{label} <input aria-label={ariaLabel} type="number" inputMode="numeric" min={min} {...(max === undefined ? {} : { max })} step={1} placeholder={placeholder} value={form[name]} onChange={update(name)} /></label>
  return <form noValidate aria-label={t("频道运行与 Webhook 策略")} onSubmit={event => { void save(event) }} data-channel-policy-editor="true" className={`${css.controlSurface} ${css.policyEditor}`}>
    <h3 className={css.sectionTitle}>{t("频道运行、预算与 Webhook 策略")}</h3>
    <section className={css.policySection} data-channel-policy-runtime="true">
      <h4 className={css.subsectionTitle}>{t("租约与重试")}</h4>
      {field(t("租约 ms"), "leaseMs", t("策略租约毫秒"), 1)}
      {field(t("最大尝试"), "maxAttempts", t("策略最大尝试次数"), 1)}
      {field(t("重试基础 ms"), "retryBaseMs", t("策略重试基础毫秒"), 1)}
      {field(t("重试上限 ms"), "retryCapMs", t("策略重试上限毫秒"), 1)}
    </section>
    <section className={css.policySection} data-channel-policy-budgets="true">
      <h4 className={css.subsectionTitle}>{t("请求频控、深度与显式预算")}</h4>
      {field(t("请求窗口上限"), "maxRequestsPerWindow", t("策略请求窗口上限"), 1, undefined, t("未启用"))}
      {field(t("请求窗口 ms"), "requestWindowMs", t("策略请求窗口毫秒"), 1, undefined, t("未启用"))}
      {field(t("最大请求深度"), "maxRequestDepth", t("策略最大请求深度"), 1, undefined, t("未限制"))}
      {field(t("每链 Token"), "maxTokensPerChain", t("策略最大Token用量"), 1, undefined, t("未限制"))}
      {field(t("每链工具调用"), "maxToolCallsPerChain", t("策略最大工具调用数"), 1, undefined, t("未限制"))}
      {field(t("每链成本 µUSD"), "maxCostMicrosPerChain", t("策略最大成本微美元"), 1, undefined, t("未限制"))}
      <div className={css.quotaRules} data-channel-policy-request-windows="true">
        <div className={css.quotaHeader}>
          <span className={css.subsectionTitle}>{t("多规则请求配额（每条规则独立生效）")}</span>
          <button type="button" disabled={saving || rules.length >= MAX_CHANNEL_REQUEST_WINDOWS} data-channel-policy-add-rule="true" onClick={() => setRules(previous => [...previous, { name: "", maxRequests: "", windowMs: "" }])}>{t("添加配额规则")}</button>
        </div>
        {rules.length === 0 && <span className={css.hint}>{t("未配置命名规则；上方兼容单窗口与新增规则可同时使用。")}</span>}
        {rules.map((rule, index) => <div className={css.quotaRuleRow} key={String(index)} data-channel-policy-rule={index}>
          <label>{t("规则名 ")}<input data-channel-policy-rule-name="true" aria-label={t("配额规则名 {position}", { position: String(index + 1) })} autoComplete="off" maxLength={64} value={rule.name} onChange={updateRule(index, "name")} /></label>
          <label>{t("请求上限 ")}<input aria-label={t("配额规则上限 {position}", { position: String(index + 1) })} type="number" inputMode="numeric" min={1} step={1} value={rule.maxRequests} onChange={updateRule(index, "maxRequests")} /></label>
          <label>{t("窗口 ms ")}<input aria-label={t("配额规则窗口毫秒 {position}", { position: String(index + 1) })} type="number" inputMode="numeric" min={1} step={1} value={rule.windowMs} onChange={updateRule(index, "windowMs")} /></label>
          <button type="button" disabled={saving} data-channel-policy-remove-rule={index} aria-label={t("删除配额规则 {position}", { position: String(index + 1) })} onClick={() => setRules(previous => previous.filter((_, position) => position !== index))}>{t("删除规则")}</button>
        </div>)}
        <span className={css.hint}>{t("最多 ")}{String(MAX_CHANNEL_REQUEST_WINDOWS)}{t(" 条；规则名去除首尾空白后 1–64 个可打印字符且不区分大小写唯一，上限与窗口均为正整数毫秒。所有命名规则与上方兼容单窗口分别按其滑动窗口统计新 Handoff（含手动重试），任一达到上限即拒绝；清空全部规则时显式提交 null 清除已持久化规则。")}</span>
      </div>
      <span className={css.hint}>{t("频控两项同时填写启用、同时留空关闭；命名规则与兼容单窗口同时生效。预算字段留空表示未设置且不会把缺失用量估算为零。成本只接受显式 provider 上报的整数微美元（1 USD = 1,000,000 µUSD），不做币种换算或 DSH 缺失成本估算。请求深度按根请求链计，预算超限由后端拒绝新 Handoff。空值保存只清除原本已持久化的可选限制。")}</span>
    </section>
    <section className={css.policySection} data-channel-policy-webhook="true">
      <h4 className={css.subsectionTitle}>{t("Webhook 治理")}</h4>
      {field(t("停止阈值"), "webhookFailureThreshold", t("Webhook 自动停用阈值"), 1)}
      {field(t("重放冷却 ms"), "webhookReplayCooldownMs", t("Webhook 重放冷却毫秒"), 0)}
      {field(t("重放上限"), "webhookMaxReplays", t("Webhook 重放次数上限"), 0)}
      {field(t("探测基础 ms"), "webhookProbeIntervalMs", t("Webhook 自动探测间隔毫秒"), 0)}
      {field(t("探测最大 ms"), "webhookProbeMaxIntervalMs", t("Webhook 最大探测间隔毫秒"), 1)}
      {field(t("抖动 %"), "webhookProbeJitterPercent", t("Webhook 探测抖动百分比"), 0, 100)}
      <span className={css.hint}>{t("阈值按连续终态失败计；冷却/重放上限 0 分别禁用等待/人工重放；探测基础间隔 0 关闭，正值仅探测自动停用的订阅。第 N 次失败名义等待 min(上限, 基础×2^(N-1))，施加对称抖动并夹在 [0,上限]；上限须不小于基础间隔，抖动 0–100%，默认 1 小时/20%。")}</span>
    </section>
    <button className={css.primary} type="submit" disabled={saving}>{saving ? t("正在更新策略…") : t("更新频道策略")}</button>
    <span className={css.hint}>{t("仅频道 owner 可修改；后端原子校验完整策略，每次成功后重新读取 GET 权威配置与运行行为。Webhook 管理区的专用编辑器和本完整策略编辑器不是两份存储，均提交 updatePolicy。")}</span>
    {error !== null && <p role="alert" data-channel-policy-error="true" className={css.errorText}>{error}</p>}
  </form>
}
