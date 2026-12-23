import { useEffect, useRef, useState, type ReactNode } from "react"
import {
  ChannelHttpError, channelActionRequest as channelAction, channelRequestJson as requestJson,
  fetchMatterOidcIdentities, fetchMatterOidcStatus, fetchMatterSessionUser, loginMatterSession, logoutMatterSession, oidcLoginUrl, startMatterOidcLink, supportsMatterSession, unlinkMatterOidcIdentity,
  type ChannelAuth, type MatterOidcIdentities, type MatterOidcStatus, type MatterSessionUser,
} from "./channel-auth.ts"
import { runChannelEventStream } from "./channel-stream.ts"
import css from "./AgentChannel.module.css"
import { useUiCopy, type ChannelCopyKey, type UiTranslate } from "./ui-copy.ts"
import { WebhookManagement, type RegisterWebhookDraft, type WebhookRegistrationResult, type WebhookSubscriptionView } from "./WebhookManagement.tsx"
import { ChannelPolicyEditor, type ChannelPolicyPatch } from "./ChannelPolicyEditor.tsx"
import { UsageLedger } from "./UsageLedger.tsx"
import { DispatcherHealth } from "./DispatcherHealth.tsx"

export { WebhookManagement, WebhookPolicyEditor } from "./WebhookManagement.tsx"
export { ChannelPolicyEditor, MAX_CHANNEL_REQUEST_WINDOWS, channelPolicyFormFromJson, channelPolicyPatchFromForm, channelRequestWindowsFromJson, type ChannelPolicyEditorProps, type ChannelPolicyField, type ChannelPolicyFormState, type ChannelPolicyPatch, type ChannelRequestWindowRule, type ChannelRequestWindowRuleDraft } from "./ChannelPolicyEditor.tsx"
export { UsageLedger, type UsageLedgerProps } from "./UsageLedger.tsx"
export { summarizeUsage, formatMicrosAsUsd, type UsageLedgerRow, type UsageSummary } from "./usage-ledger.ts"
export { DispatcherHealth, type DispatcherHealthProps, type DispatcherHealthView } from "./DispatcherHealth.tsx"
export type { WebhookAlertView, WebhookDeliveryView, WebhookGovernancePolicy, WebhookManagementProps, WebhookPolicyEditorProps, WebhookRegistrationResult, WebhookSubscriptionView, RegisterWebhookDraft } from "./WebhookManagement.tsx"

/** Global populated by the Host plugin's index injection before the client boots. */
export const RUNTIME_CONFIG_GLOBAL = "__MATTER_UI_AGENT_CHANNEL_CONFIG__"
/** Same-origin relative route used for the legacy reference page. */
export const DEFAULT_PANEL_URL = "/channels"
const DEFAULT_API_BASE = "/api/v1/agent-channels"
/** Bounded wait for the post-decision detail refresh; after this the decision recovers and re-reads. */
export const APPROVAL_REFRESH_FALLBACK_MS = 3_000

function loopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]"
}

/** Safely read a configured HTTP(S) URL; unsafe values fall back. Plain HTTP is limited to loopback or this origin. */
export function normalizePanelUrl(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_PANEL_URL
  const trimmed = value.trim()
  if (trimmed === "") return DEFAULT_PANEL_URL
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed
  try {
    const url = new URL(trimmed)
    if (url.username !== "" || url.password !== "") return DEFAULT_PANEL_URL
    if (url.protocol === "https:") return url.toString()
    const sameOrigin = typeof window !== "undefined" && url.origin === window.location.origin
    if (url.protocol === "http:" && (loopbackHost(url.hostname) || sameOrigin)) return url.toString()
  } catch { /* fall through */ }
  return DEFAULT_PANEL_URL
}

/** Derive the Matter HTTP API origin from configured `apiBaseUrl`, legacy `panelUrl`, or same-origin DSH. */
export function configuredApiBase(configured?: string): string {
  const config = (globalThis as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL]
  const raw = configured ?? (config !== null && typeof config === "object" ? (config as { readonly apiBaseUrl?: unknown; readonly panelUrl?: unknown }).apiBaseUrl ?? (config as { readonly panelUrl?: unknown }).panelUrl : undefined)
  const fallback = typeof window === "undefined" ? "http://localhost" : window.location.origin
  const normalized = normalizePanelUrl(raw)
  try {
    const url = new URL(normalized, fallback)
    return normalized === DEFAULT_PANEL_URL ? new URL(fallback).origin : url.origin
  } catch { return new URL(fallback).origin }
}

/** Build a collision-resistant request id; callers keep one id per intent so a failed submit can be retried safely. */
export function createChannelRequestId(prefix: string): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === "function") return `${prefix}-${cryptoApi.randomUUID()}`
  const random = Math.random().toString(36).slice(2)
  return `${prefix}-${String(Date.now())}-${random}`
}

interface IntentRequest {
  readonly key: string
  readonly id: string
}

function intentRequestId(slot: { current: IntentRequest | null }, prefix: string, key: string): string {
  if (slot.current === null || slot.current.key !== key) slot.current = { key, id: createChannelRequestId(prefix) }
  return slot.current.id
}

type StatusMessage =
  | { readonly key: ChannelCopyKey; readonly vars?: Readonly<Record<string, unknown>> }
  | { readonly text: string }

const statusKey = (key: ChannelCopyKey, vars?: Readonly<Record<string, unknown>>): StatusMessage => ({ key, ...(vars === undefined ? {} : { vars }) })
const statusText = (text: string): StatusMessage => ({ text })

/**
 * Native React channel panel. API origin comes from Host config.
 * Matter session auth rides the browser's HttpOnly cookie plus CSRF header;
 * the optional staging PAT is held only in component memory and never stored.
 */
export function ChannelPanel({ src, navigate, t: injectedT }: { readonly src?: string; readonly navigate?: (url: string) => void; readonly t?: UiTranslate } = {}): ReactNode {
  const t = injectedT ?? useUiCopy()
  const [base] = useState(() => configuredApiBase(src))
  const sessionSupported = supportsMatterSession(base)
  const [mode, setMode] = useState<"session" | "pat">(() => sessionSupported ? "session" : "pat")
  const [auth, setAuth] = useState<ChannelAuth | null>(null)
  const [user, setUser] = useState<MatterSessionUser | null>(null)
  const [checking, setChecking] = useState(sessionSupported)
  const [oidc, setOidc] = useState<MatterOidcStatus | null>(null)
  const [oidcIdentities, setOidcIdentities] = useState<MatterOidcIdentities | null | undefined>(undefined)
  const [confirmUnlink, setConfirmUnlink] = useState<string | null>(null)
  const [probing, setProbing] = useState(0)
  const [busy, setBusy] = useState(false)
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [patInput, setPatInput] = useState("")
  const [channels, setChannels] = useState<any[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [detail, setDetail] = useState<any>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailVersion, setDetailVersion] = useState(0)
  const [messages, setMessages] = useState<any[]>([])
  const [status, setStatus] = useState<StatusMessage>(() => statusKey(sessionSupported ? "正在检查 Matter 会话" : "未连接"))
  const [revision, setRevision] = useState(0)
  const [kind, setKind] = useState<"post" | "request">("post")
  const [body, setBody] = useState("")
  const [assignee, setAssignee] = useState("")
  const [handoffId, setHandoffId] = useState("")
  const [live, setLive] = useState(false)
  const [approvalBusy, setApprovalBusy] = useState<{ readonly id: string; readonly decision: "approve" | "deny" } | null>(null)
  const [approvalError, setApprovalError] = useState<{ readonly id: string; readonly message: string } | null>(null)
  const [clock, setClock] = useState(() => Date.now())
  const runtimeApprovalDialog = useRef<HTMLDialogElement>(null)
  const approvalDenyButton = useRef<HTMLButtonElement>(null)
  const approvalBusyRef = useRef<{ readonly id: string; readonly decision: "approve" | "deny" } | null>(null)
  const approvalDecisionSettledVersion = useRef<number | null>(null)
  const approvalFallbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const detailVersionRef = useRef(0)
  const expiryRefresh = useRef<string | null>(null)
  const sendRequest = useRef<IntentRequest | null>(null)
  const cancelRequest = useRef<IntentRequest | null>(null)
  const retryRequest = useRef<IntentRequest | null>(null)

  const clearApprovalBusy = (): void => {
    if (approvalFallbackTimer.current !== null) { clearTimeout(approvalFallbackTimer.current); approvalFallbackTimer.current = null }
    approvalBusyRef.current = null; approvalDecisionSettledVersion.current = null; setApprovalBusy(null)
  }

  const clearChannelDraft = (): void => {
    setBody(""); setHandoffId(""); setApprovalError(null)
    clearApprovalBusy()
    sendRequest.current = null; cancelRequest.current = null; retryRequest.current = null
  }

  const fail = (error: unknown, authKind: ChannelAuth["kind"] | "none" = auth?.kind ?? "none"): void => {
    setLive(false)
    if (error instanceof ChannelHttpError) {
      if (error.code === "invalid-credentials") { setStatus(statusKey("Matter 邮箱或密码不正确")); return }
      if (error.code === "csrf" || error.code === "csrf/forbidden") { setStatus(statusKey("Matter 会话写操作缺少有效 CSRF 令牌，请退出后重新登录")); return }
      if (error.code === "oidc-invalid-response") { setStatus(statusKey("外部身份绑定响应格式无效")); return }
      if (error.code === "oidc-invalid-subject") { setStatus(statusKey("缺少外部身份标识")); return }
      if (error.status === 401 && authKind === "session") {
        setAuth(null); setUser(null)
        setStatus(statusKey("Matter 会话已过期，请重新登录"))
        return
      }
    }
    setStatus(statusText(error instanceof Error ? error.message : String(error)))
  }

  // Probe the existing auth-host session on mount and when returning to session mode. The cookie stays HttpOnly.
  useEffect(() => {
    if (mode !== "session" || !sessionSupported) { setChecking(false); return }
    let active = true
    setChecking(true)
    void fetchMatterSessionUser(base).then(sessionUser => {
      if (!active) return
      setUser(sessionUser); setAuth({ kind: "session" })
      setStatus(statusKey("已登录 {userId}（{role}），正在加载频道", { userId: sessionUser.userId, role: sessionUser.role }))
    }).catch(error => {
      if (!active) return
      setUser(null); setAuth(null)
      if (error instanceof ChannelHttpError && error.status === 401) setStatus(statusKey("请使用 Matter 账号登录"))
      else fail(error, "session")
    }).finally(() => { if (active) setChecking(false) })
    return () => { active = false }
  }, [base, mode, sessionSupported, probing])

  // Optional SSO discovery is same-host-only like password session mode; failures simply hide the navigation button.
  useEffect(() => {
    if (mode !== "session" || !sessionSupported) { setOidc(null); return }
    let active = true
    void fetchMatterOidcStatus(base).then(info => { if (active) setOidc(info ?? null) }).catch(() => { if (active) setOidc(null) })
    return () => { active = false }
  }, [base, mode, sessionSupported, probing])

  // Authenticated members can inspect only their own verified SSO bindings. The server remains the source of truth after link/unlink navigation.
  useEffect(() => {
    if (mode !== "session" || !sessionSupported || oidc === null || auth?.kind !== "session" || user === null) {
      setOidcIdentities(undefined); setConfirmUnlink(null); return
    }
    let active = true
    void fetchMatterOidcIdentities(base).then(value => { if (active) setOidcIdentities(value ?? null) }).catch(error => {
      if (!active) return
      setOidcIdentities(null)
      if (error instanceof ChannelHttpError && error.status === 401) fail(error, "session")
    })
    return () => { active = false }
  }, [base, mode, sessionSupported, oidc, auth, user, probing])

  useEffect(() => {
    if (auth === null) { setChannels([]); setLive(false); return }
    let active = true
    void requestJson(base, auth, "").then(result => {
      if (!active) return
      setChannels(result.channels ?? [])
      setStatus(statusKey("已加载 {count} 个频道，实时更新已连接", { count: String(result.channels?.length ?? 0) }))
    }).catch(error => { if (active) fail(error, auth.kind) })
    return () => { active = false }
  }, [base, auth, revision])

  useEffect(() => {
    if (auth === null || selected === null) { setDetail(null); setMessages([]); setDetailLoading(false); return }
    let active = true
    setDetailLoading(true)
    void Promise.all([
      requestJson(base, auth, `/${encodeURIComponent(selected)}`),
      requestJson(base, auth, `/${encodeURIComponent(selected)}/messages?since=0&limit=100`),
    ]).then(([channelDetail, messagePage]) => {
      if (!active) return
      detailVersionRef.current += 1; setDetailVersion(detailVersionRef.current)
      setDetailLoading(false)
      // Only the authoritative detail for the currently selected channel may replace panel state.
      if (channelDetail?.channel?.id !== selected) {
        setDetail(null); setMessages([])
        setStatus(statusKey("频道详情与所选频道不匹配，请刷新后重试"))
        return
      }
      setDetail(channelDetail); setMessages(messagePage.messages ?? []); setStatus(statusKey("已打开 {channelId}", { channelId: selected }))
    }).catch(error => {
      if (!active) return
      // A failed refresh still settles the approval transition so a lost decision click cannot stay disabled forever.
      detailVersionRef.current += 1; setDetailVersion(detailVersionRef.current)
      setDetailLoading(false); fail(error, auth.kind)
    })
    return () => { active = false }
  }, [base, auth, selected, revision])

  useEffect(() => {
    if (auth === null) { setLive(false); return }
    const controller = new AbortController()
    setLive(false)
    void runChannelEventStream({
      baseUrl: base, auth, signal: controller.signal,
      onEvent: () => setRevision(value => value + 1),
      onState: (state, failures, error) => {
        if (state === "live") { setLive(true); return }
        setLive(false)
        if (state === "reconnecting") {
          if (error instanceof Error && /HTTP (401|403)/.test(error.message)) { fail(error, auth.kind); return }
          setStatus(statusKey("实时流重连中（第 {failures} 次）", { failures: String(failures) }))
        }
      },
    })
    return () => controller.abort()
  }, [base, auth])

  // Channel-scoped drafts and identifiers must never survive an identity change or mode switch.
  useEffect(() => { clearChannelDraft() }, [auth])

  const detailReady = detail !== null && selected !== null && detail.channel?.id === selected
  const activeChannelId: string | null = detailReady ? String(detail.channel.id) : null

  useEffect(() => {
    if (detailReady && handoffId === "") setHandoffId(detail.handoffs?.[0]?.id ?? "")
  }, [detailReady, detail, selected, handoffId])

  const workerList: any[] = detailReady
    ? (detail.workers ?? (detail.participants ?? [])
      .filter((participant: any) => participant.role === "worker")
      .map((participant: any) => ({ memberId: participant.memberId, role: participant.role, registered: false, online: false })))
    : []
  useEffect(() => {
    if (!detailReady) return
    const workerIds = workerList.map((worker: any) => String(worker.memberId))
    if (assignee === "" || !workerIds.includes(assignee)) setAssignee(workerIds[0] ?? "")
  }, [detailReady, detail, assignee])

  const approvals: any[] = detailReady ? (detail.approvals ?? []) : []
  const pendingApproval = approvals.find((approval: any) => approval.status === "pending") as any | undefined
  const pendingApprovalId = pendingApproval?.id as string | undefined
  const approvalExpiresAt = typeof pendingApproval?.expiresAt === "number" ? pendingApproval.expiresAt as number : undefined
  const approvalExpired = approvalExpiresAt !== undefined && approvalExpiresAt <= clock
  useEffect(() => {
    if (pendingApprovalId === undefined || approvalExpiresAt === undefined) return
    const at = Date.now()
    setClock(at)
    const remaining = approvalExpiresAt - at
    if (remaining <= 0) return
    const timer = setTimeout(() => setClock(Date.now()), remaining + 1)
    return () => clearTimeout(timer)
  }, [pendingApprovalId, approvalExpiresAt])
  useEffect(() => {
    // Re-read authoritative state once after the local TTL laps so a stale pending row is reconciled.
    if (pendingApprovalId === undefined || !approvalExpired || expiryRefresh.current === pendingApprovalId) return
    expiryRefresh.current = pendingApprovalId
    setRevision(value => value + 1)
  }, [pendingApprovalId, approvalExpired])
  useEffect(() => {
    if (pendingApprovalId !== undefined && approvalError !== null && approvalError.id !== pendingApprovalId) setApprovalError(null)
  }, [pendingApprovalId, approvalError?.id])
  useEffect(() => {
    // Keep the decision busy until one post-decision detail read settles (success or failure), closing the double-click
    // window on the old row without letting a failed/unchanged refresh disable the dialog forever.
    if (approvalBusy === null) return
    if (pendingApprovalId !== approvalBusy.id) { clearApprovalBusy(); return }
    const settledAt = approvalDecisionSettledVersion.current
    if (settledAt !== null && detailVersion > settledAt) clearApprovalBusy()
  }, [approvalBusy, pendingApprovalId, detailVersion])
  useEffect(() => () => {
    if (approvalFallbackTimer.current !== null) clearTimeout(approvalFallbackTimer.current)
  }, [])
  useEffect(() => {
    const dialog = runtimeApprovalDialog.current
    if (dialog === null) return
    const close = (): void => {
      if (!dialog.open) { dialog.removeAttribute("open"); return }
      if (typeof dialog.close === "function") { try { dialog.close(); return } catch { /* jsdom or embedded webview lacks native modal teardown */ } }
      dialog.removeAttribute("open")
    }
    if (pendingApprovalId !== undefined) {
      if (!dialog.open) {
        if (typeof dialog.showModal === "function") {
          try { dialog.showModal() } catch { dialog.setAttribute("open", "") }
        } else dialog.setAttribute("open", "")
      }
      // Explicitly land focus on the fail-closed action; Enter alone must never approve a runtime tool call.
      approvalDenyButton.current?.focus()
    } else close()
    return close
  }, [pendingApprovalId, auth, selected])

  const decideRuntimeApproval = async (approvalId: string, decision: "approve" | "deny"): Promise<void> => {
    if (auth === null) { setStatus(statusKey("请先登录 Matter 或连接 PAT")); return }
    if (approvalBusyRef.current !== null) return
    const target = approvals.find((approval: any) => approval.id === approvalId) as any | undefined
    if (target !== undefined && typeof target.expiresAt === "number" && target.expiresAt <= Date.now()) {
      setStatus(statusKey("审批 {approvalId} 已在本地到期，不再提交", { approvalId }))
      setApprovalError({ id: approvalId, message: t("审批已到期，等待服务端刷新状态") })
      setRevision(value => value + 1)
      return
    }
    const channelId = activeChannelId
    if (channelId === null) { setStatus(statusKey("频道详情尚未加载，无法执行该操作")); return }
    const pendingBusy = { id: approvalId, decision }
    approvalBusyRef.current = pendingBusy
    approvalDecisionSettledVersion.current = null
    setApprovalBusy(pendingBusy)
    setApprovalError(null)
    const scheduleFallback = (): void => {
      if (approvalFallbackTimer.current !== null) clearTimeout(approvalFallbackTimer.current)
      approvalFallbackTimer.current = setTimeout(() => {
        approvalFallbackTimer.current = null
        if (approvalBusyRef.current?.id !== approvalId) return
        clearApprovalBusy()
        setStatus(statusKey("审批状态刷新超时，已恢复操作并重新读取频道详情"))
        setRevision(value => value + 1)
      }, APPROVAL_REFRESH_FALLBACK_MS)
    }
    const settleDecision = (): void => {
      approvalDecisionSettledVersion.current = detailVersionRef.current
      scheduleFallback()
    }
    try {
      await channelAction(base, auth, "decideApproval", { channelId, approvalId, decision })
      setStatus(decision === "deny"
        ? statusKey("已拒绝运行时审批 {approvalId}；受保护操作不会执行", { approvalId })
        : statusKey("已允许 {approvalId} 一次；仅当前活跃租约可兑换", { approvalId }))
      settleDecision()
      setRevision(value => value + 1)
    } catch (error) {
      fail(error, auth.kind)
      setApprovalError({ id: approvalId, message: error instanceof Error ? error.message : String(error) })
      // Re-read authoritative state because an expiry/lease race closes the prompt even when this click lost.
      settleDecision()
      setRevision(value => value + 1)
    }
  }

  const act = async (action: string, args: Record<string, unknown>, message: ChannelCopyKey, vars?: Readonly<Record<string, unknown>>): Promise<boolean> => {
    if (auth === null) { setStatus(statusKey("请先登录 Matter 或连接 PAT")); return false }
    if (activeChannelId === null) { setStatus(statusKey("频道详情尚未加载，无法执行该操作")); return false }
    try {
      await channelAction(base, auth, action, args)
      setRevision(value => value + 1); setStatus(statusKey(message, vars))
      return true
    } catch (error) { fail(error, auth.kind); return false }
  }

  const requireChannelId = (): string => {
    if (activeChannelId === null) throw new Error(t("频道详情尚未加载，无法执行该操作"))
    return activeChannelId
  }

  const registerWebhook = async (draft: RegisterWebhookDraft): Promise<WebhookRegistrationResult> => {
    if (auth === null) throw new Error(t("请先登录 Matter 或连接 PAT"))
    const channelId = requireChannelId()
    try {
      const result = await channelAction(base, auth, "registerWebhook", { channelId, url: draft.url, events: [...draft.events], ...(draft.purpose === "alerts" ? { purpose: "alerts" } : {}) }) as WebhookRegistrationResult
      setRevision(value => value + 1)
      setStatus(statusKey("已注册 {id}；签名密钥只显示一次，请立即保存", { id: result.webhook.id }))
      return result
    } catch (error) { fail(error, auth.kind); throw error }
  }

  const rotateWebhookSecret = async (webhookId: string): Promise<WebhookRegistrationResult> => {
    if (auth === null) throw new Error(t("请先登录 Matter 或连接 PAT"))
    const channelId = requireChannelId()
    try {
      const result = await channelAction(base, auth, "rotateWebhookSecret", { channelId, webhookId }) as WebhookRegistrationResult
      setRevision(value => value + 1)
      setStatus(statusKey("已轮换 {id} 签名密钥；新密钥只显示一次，旧密钥不再用于后续投递", { id: webhookId }))
      return result
    } catch (error) { fail(error, auth.kind); throw error }
  }

  const acknowledgeWebhookAlert = async (alertId: string): Promise<void> => {
    if (auth === null) throw new Error(t("请先登录 Matter 或连接 PAT"))
    const channelId = requireChannelId()
    try {
      await channelAction(base, auth, "acknowledgeWebhookAlert", { channelId, alertId })
      setRevision(value => value + 1)
      setStatus(statusKey("已确认告警 {id}；确认记录不可修改", { id: alertId }))
    } catch (error) { fail(error, auth.kind); throw error }
  }

  const updateWebhook = async (webhookId: string, draft: RegisterWebhookDraft): Promise<WebhookSubscriptionView> => {
    if (auth === null) throw new Error(t("请先登录 Matter 或连接 PAT"))
    const channelId = requireChannelId()
    try {
      const result = await channelAction(base, auth, "updateWebhook", { channelId, webhookId, url: draft.url, events: [...draft.events] }) as WebhookSubscriptionView
      setRevision(value => value + 1)
      setStatus(statusKey("已更新订阅 {id}；secret、启用状态、失败streak、投递与重放账本保留", { id: webhookId }))
      return result
    } catch (error) { fail(error, auth.kind); throw error }
  }

  const setWebhookEnabled = async (webhookId: string, enabled: boolean): Promise<WebhookSubscriptionView> => {
    if (auth === null) throw new Error(t("请先登录 Matter 或连接 PAT"))
    const channelId = requireChannelId()
    try {
      const result = await channelAction(base, auth, "setWebhookEnabled", { channelId, webhookId, enabled }) as WebhookSubscriptionView
      setRevision(value => value + 1)
      setStatus(enabled
        ? statusKey("已重新启用 {id}；后续投递使用当前签名密钥", { id: webhookId })
        : statusKey("已停用手工订阅 {id}", { id: webhookId }))
      return result
    } catch (error) { fail(error, auth.kind); throw error }
  }

  const updateChannelPolicy = async (policy: ChannelPolicyPatch): Promise<void> => {
    if (auth === null) throw new Error(t("请先登录 Matter 或连接 PAT"))
    const channelId = requireChannelId()
    try {
      const updated = await channelAction(base, auth, "updatePolicy", { channelId, policy })
      if (updated?.id !== channelId || typeof updated.policyJson !== "string") throw new Error(t("策略更新响应与原频道不匹配"))
      setRevision(value => value + 1)
      setStatus(statusKey("已更新 {channelId} 租约、预算与 Webhook 策略", { channelId }))
    } catch (error) { fail(error, auth.kind); throw error }
  }

  const removeWebhook = async (webhookId: string): Promise<boolean> => {
    if (auth === null) throw new Error(t("请先登录 Matter 或连接 PAT"))
    const channelId = requireChannelId()
    try {
      const removed = Boolean(await channelAction(base, auth, "removeWebhook", { channelId, webhookId }))
      setRevision(value => value + 1)
      setStatus(removed
        ? statusKey("已删除订阅 {id} 及其投递记录", { id: webhookId })
        : statusKey("订阅 {id} 已不存在", { id: webhookId }))
      return removed
    } catch (error) { fail(error, auth.kind); throw error }
  }

  const selectChannel = (channelId: string | null): void => {
    if (channelId === selected) return
    setSelected(channelId); setDetail(null); setMessages([]); setDetailLoading(channelId !== null)
    clearChannelDraft()
  }

  const switchMode = (next: "session" | "pat"): void => {
    if (next === mode || busy) return
    setAuth(null); setUser(null); setChannels([]); setSelected(null); setDetail(null); setMessages([]); setDetailLoading(false)
    setLive(false); setEmail(""); setPassword(""); setPatInput(""); setOidcIdentities(undefined); setConfirmUnlink(null)
    setChecking(next === "session" && sessionSupported); setBusy(false)
    setStatus(statusKey(next === "session" ? "正在检查 Matter 会话" : "请使用 PAT 连接"))
    setMode(next)
  }

  const signIn = async (event: { preventDefault: () => void }): Promise<void> => {
    event.preventDefault()
    if (busy) return
    if (email.trim() === "" || password === "") { setStatus(statusKey("请输入 Matter 邮箱和密码")); return }
    setBusy(true); setStatus(statusKey("正在登录 Matter"))
    let accepted = false
    try {
      await loginMatterSession(base, email.trim(), password)
      accepted = true
      const sessionUser = await fetchMatterSessionUser(base)
      setUser(sessionUser); setAuth({ kind: "session" })
      setStatus(statusKey("已登录 {userId}（{role}），正在加载频道", { userId: sessionUser.userId, role: sessionUser.role }))
    } catch (error) {
      setUser(null); setAuth(null)
      if (accepted && error instanceof ChannelHttpError && error.status === 401) setStatus(statusKey("登录响应已接受，但浏览器未保留 Matter 会话；需要同站 HTTPS 与 credentials/CORS 配置"))
      else fail(error, "session")
    } finally { setBusy(false); setPassword("") }
  }

  const linkOidcAccount = async (): Promise<void> => {
    if (busy || oidc === null) return
    setBusy(true)
    try {
      const path = typeof window === "undefined" ? undefined : window.location.pathname
      const returnTo = path !== undefined && path.startsWith("/") && !path.startsWith("//") && !path.includes("\\") && !/[\u0000-\u001f]/.test(path) && path.length <= 1024 ? path : undefined
      const started = await startMatterOidcLink(base, returnTo)
      setStatus(statusKey("正在跳转到 {provider} 绑定外部账号", { provider: oidc.displayName }))
      if (navigate !== undefined) navigate(started.authorizationUrl)
      else window.location.assign(started.authorizationUrl)
    } catch (error) { fail(error, "session") } finally { setBusy(false) }
  }

  const unlinkOidcAccount = async (externalId: string): Promise<void> => {
    if (busy || oidc === null) return
    setBusy(true)
    try {
      await unlinkMatterOidcIdentity(base, externalId)
      let refreshed: MatterOidcIdentities | undefined
      try { refreshed = await fetchMatterOidcIdentities(base) } catch { /* keep optimistic authoritative response below; reload will reconcile */ }
      setOidcIdentities(previous => refreshed ?? (previous === null || previous === undefined ? previous ?? null : { ...previous, identities: previous.identities.filter(item => item.externalId !== externalId) }))
      setConfirmUnlink(null)
      setStatus(statusKey("已解除外部账号 {externalId} 的绑定；现有 Matter 会话保持有效", { externalId }))
    } catch (error) {
      if (error instanceof ChannelHttpError && error.code === "oidc-last-sign-in-method") setStatus(statusKey("无法解绑：这是该 Matter 账号唯一的登录方式，请先设置 Matter 密码或绑定另一个外部账号"))
      else if (error instanceof ChannelHttpError && error.code === "oidc-identity-not-found") { setConfirmUnlink(null); setStatus(statusKey("该外部身份绑定已不存在")) }
      else fail(error, "session")
    } finally { setBusy(false) }
  }

  const signOut = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    let logoutFailure: string | null = null
    try { await logoutMatterSession(base) } catch (error) {
      logoutFailure = error instanceof ChannelHttpError && error.code === "csrf"
        ? t("缺少 Matter CSRF cookie，无法退出")
        : error instanceof Error ? error.message : String(error)
    }
    setPassword(""); setEmail("")
    setAuth(null); setUser(null); setChannels([]); setSelected(null); setDetail(null); setMessages([]); setDetailLoading(false); setLive(false)
    clearChannelDraft()
    setOidcIdentities(undefined); setConfirmUnlink(null)
    setBusy(false)
    setStatus(logoutFailure === null ? statusKey("已退出 Matter 会话") : statusText(t("服务器会话未撤销：{message}", { message: logoutFailure })))
  }

  const sendMessage = (): void => {
    const channelId = activeChannelId
    if (channelId === null) { setStatus(statusKey("频道详情尚未加载，无法执行该操作")); return }
    const key = `${channelId}\u0000${kind}\u0000${assignee}\u0000${body}`
    const requestId = intentRequestId(sendRequest, "native", key)
    const args = kind === "request"
      ? { requestId, channelId, assigneeId: assignee, bodyMd: body }
      : { requestId, channelId, bodyMd: body }
    void act(kind, args, kind === "request" ? "已发送执行请求" : "已发送").then(ok => {
      if (ok) { sendRequest.current = null; setBody("") }
    })
  }

  const controlHandoff = (action: "cancel" | "retry"): void => {
    const channelId = activeChannelId
    if (channelId === null) { setStatus(statusKey("频道详情尚未加载，无法执行该操作")); return }
    const slot = action === "cancel" ? cancelRequest : retryRequest
    const requestId = intentRequestId(slot, action, `${channelId}\u0000${action}\u0000${handoffId}`)
    void act(action, { requestId, handoffId }, action === "cancel" ? "已取消" : "已创建新的重试请求").then(ok => { if (ok) slot.current = null })
  }

  const statusMessage = "key" in status ? t(status.key, status.vars) : status.text

  return <div className={`${css.root} ${css.controlSurface}`} data-agent-channels-native="true">
    <h2 className={css.pageTitle}>{t("Agent Channels")}</h2>
    <div className={css.toolbar} role="group" aria-label={t("认证方式")}>
      <label>{t("Matter API ")}<code>{base}</code></label>
      <button type="button" disabled={!sessionSupported || busy} aria-pressed={mode === "session"} onClick={() => switchMode("session")}>{t("Matter 账号登录")}</button>
      <button type="button" disabled={busy} aria-pressed={mode === "pat"} onClick={() => switchMode("pat")}>{t("PAT（暂存）")}</button>
      {!sessionSupported && <span className={css.hint}>{t("会话登录仅支持面板与 Matter API 同主机；当前使用 PAT 暂存路径")}</span>}
    </div>
    {mode === "session" && auth?.kind === "session" && user !== null
      ? <>
        <div className={css.toolbar}>
          <span data-matter-session-user={user.userId}>{t("已登录 Matter：")}{user.userId} · {user.role} · {user.workspaceId}</span>
          <button type="button" onClick={() => setRevision(value => value + 1)}>{t("刷新")}</button>
          <button type="button" disabled={busy} onClick={() => { void signOut() }}>{t("退出 Matter")}</button>
          <span className={css.status} aria-live="polite" title={t("状态")}>{statusMessage}{live ? t(" · 实时") : ""}</span>
        </div>
        {oidc !== null && <div className={`${css.toolbar} ${css.cardCompact}`} data-matter-oidc-links={oidc.provider}>
          <strong>{oidc.displayName}{t(" 外部身份：")}</strong>
          {oidcIdentities === undefined
            ? <span>{t("正在读取身份绑定…")}</span>
            : oidcIdentities === null
              ? <span>{oidc.displayName}{t(" 身份绑定信息暂不可用")}</span>
              : <>
                {oidcIdentities.identities.length === 0 && <span>{t("尚未绑定外部账号")}</span>}
                {oidcIdentities.identities.map(identity => {
                  const label = identity.login ?? identity.externalId
                  return confirmUnlink === identity.externalId
                    ? <span key={identity.externalId} data-matter-oidc-identity={identity.externalId} data-unlink-confirming="true">{t("确认解除 ")}{identity.provider} · {label}{t(" · 已验证 @ ")}{String(identity.verifiedAt)}？
                      <button type="button" disabled={busy} data-matter-oidc-unlink-confirm={identity.externalId} onClick={() => { void unlinkOidcAccount(identity.externalId) }}>{busy ? t("正在解绑…") : t("确认解绑 {label}", { label })}</button>
                      <button type="button" disabled={busy} onClick={() => setConfirmUnlink(null)}>{t("取消解绑")}</button>
                    </span>
                    : <span key={identity.externalId} data-matter-oidc-identity={identity.externalId} data-unlink-confirming="false">{identity.provider} · {label}{t(" · 已验证 @ ")}{String(identity.verifiedAt)}
                      <button type="button" disabled={busy} data-matter-oidc-unlink={identity.externalId} onClick={() => { setConfirmUnlink(identity.externalId); setStatus(statusKey("请确认是否解除 {provider} · {label} 的绑定", { provider: identity.provider, label })) }}>{t("解除绑定 ")}{label}</button>
                    </span>
                })}
                {confirmUnlink === null && <button type="button" disabled={busy} data-matter-oidc-link="true" onClick={() => { void linkOidcAccount() }}>{oidcIdentities.identities.length === 0 ? t("绑定 {provider} 账号", { provider: oidc.displayName }) : t("绑定其他 {provider} 账号", { provider: oidc.displayName })}</button>}
              </>}
        </div>}
      </>
      : mode === "session" && checking
        ? <p className={css.status} aria-live="polite">{t("正在检查 Matter 会话…")}</p>
        : mode === "session"
          ? <form className={css.formColumn} aria-label={t("Matter 登录")} onSubmit={event => { void signIn(event) }}>
            <div className={css.toolbar}>
              <label>{t("邮箱 ")}<input aria-label={t("Matter 邮箱")} type="email" autoComplete="username" value={email} onChange={event => setEmail(event.target.value)} /></label>
              <label>{t("密码 ")}<input aria-label={t("Matter 密码")} type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} /></label>
              <button className={css.primary} type="submit" disabled={busy}>{busy ? t("登录中…") : t("登录 Matter")}</button>
            </div>
            {oidc !== null && <div className={css.toolbar} data-matter-oidc-available={oidc.provider}>
              <a href={oidcLoginUrl(base)} data-matter-oidc-login="true" className={css.buttonLink}>{t("使用 ")}{oidc.displayName}{t(" 登录")}</a>
              <span className={css.hint}>{t("浏览器跳转到受信身份提供方，由 Matter 后端完成授权码、PKCE、签名与 nonce 校验；不向面板发送令牌或客户端密钥。")}</span>
            </div>}
            <p className={css.hint}>{t("使用既有 Matter 账号登录；密码仅在本次登录期间保存在组件内存，提交完成即清空；会话由 HttpOnly cookie 持有，写操作使用同源 CSRF 令牌，面板不持久化密码或会话令牌。")}</p>
            <span className={css.status} aria-live="polite" title={t("状态")}>{statusMessage}</span>
          </form>
          : <form className={css.toolbar} onSubmit={event => { event.preventDefault(); if (patInput.trim() === "") { setStatus(statusKey("请输入 PAT")); return } setAuth({ kind: "pat", token: patInput.trim() }); setStatus(statusKey("正在连接")) }}>
            <label>{t("PAT ")}<input aria-label={t("Matter PAT")} type="password" autoComplete="off" value={patInput} onChange={event => setPatInput(event.target.value)} /></label>
            <button className={css.primary} type="submit">{t("连接")}</button>
            <button type="button" onClick={() => setRevision(value => value + 1)}>{t("刷新")}</button>
            <span className={css.status} aria-live="polite" title={t("状态")}>{statusMessage}{auth?.kind === "pat" && live ? t(" · 实时") : ""}</span>
          </form>}
    <div className={css.workspace}>
      <section className={`${css.card} ${css.channelsCard}`}>
        <h3 className={css.sectionTitle}>{t("频道")}</h3>
        <div className={css.channelList}>
          {channels.map(channel => <div key={channel.id} className={css.channelItem}><button type="button" className={css.channelButton} aria-current={channel.id === selected ? "true" : undefined} onClick={() => selectChannel(channel.id)}>{channel.id} · {channel.name}</button></div>)}
        </div>
      </section>
      <section className={`${css.card} ${css.detailCard}`}>
        {!detailReady ? <p className={css.meta} data-channel-detail-pending={selected === null ? "idle" : detailLoading ? "loading" : "error"}>{selected === null ? t("选择频道") : detailLoading ? t("正在加载频道详情…") : t("频道详情暂不可用，请刷新或重新选择频道")}</p> : <>
          <h3 className={`${css.sectionTitle} ${css.detailTitle}`}>{detail.channel.id} · {detail.channel.name}</h3>
          <p className={css.meta}>{t("参与者：")}{detail.participants.map((p: any) => `${p.memberId}(${p.role})`).join(", ")}</p>
          <p className={css.meta} data-channel-workers="true">{t("Worker 状态：")}{workerList.length === 0 ? "无" : workerList.map((worker: any) => `${String(worker.name ?? worker.memberId)}${worker.kind === "agent" ? " · Agent" : ""}（${worker.online ? "在线" : "离线"}${worker.runtime ? ` · ${String(worker.runtime)}` : ""}）`).join(", ")}</p>
          <p className={css.meta}>{t("运行状态：")}{detail.channel.pausedAt ? t("已暂停（不接新单，进行中任务可收尾）") : t("运行中")}</p>
          <DispatcherHealth health={detail.dispatcherHealth} t={t} />
          <p className={css.meta}>{t("游标：read ")}{String(detail.cursor.lastReadSeq)}{t(" / ack ")}{String(detail.cursor.lastAckedSeq)}</p>
          <p className={css.meta}>{t("Handoff：")}{detail.handoffs.length === 0 ? t("无") : detail.handoffs.map((h: any) => `${h.id} ${h.status} ${t("attempt")} ${String(h.attemptCount)}`).join(" | ")}</p>
          {approvals.length > 0 && <section className={css.approvalHistory} data-runtime-approvals="true" aria-label={t("运行时权限审批记录")}>
            <h4 className={css.subsectionTitle}>{t("运行时权限审批记录")}</h4>
            {approvals.map((approval: any) => {
              const statusLabel = approval.status === "pending" ? t("待审批（弹窗中）") : approval.status === "approved" ? t("已允许一次") : approval.status === "denied" ? t("已拒绝") : approval.status === "expired" ? t("已过期") : approval.status === "canceled" ? t("已取消") : String(approval.status)
              const tone = approval.status === "pending" ? css.statePending : approval.status === "approved" ? css.stateApproved : approval.status === "denied" ? css.stateDenied : css.stateNeutral
              const tool = approval.toolTitle ?? approval.toolCallId ?? t("受保护的运行时操作")
              const decided = approval.decidedBy === undefined ? "" : ` · ${String(approval.decidedBy)} @ ${String(approval.decidedAt)}`
              const closed = approval.decidedBy === undefined && (approval.status === "expired" || approval.status === "canceled") ? ` @ ${String(approval.decidedAt)}` : ""
              return <div key={approval.id} className={css.approvalRow} data-runtime-approval={approval.id} data-approval-status={approval.status}>
                {approval.id} · {approval.handoffId}{t(" 租约 v")}{String(approval.leaseVersion)} · {tool}{approval.toolKind === undefined ? "" : t("（{kind}）", { kind: String(approval.toolKind) })} · <span className={tone}>{statusLabel}</span>{decided}{closed}{t(" · 到期 ")}{String(approval.expiresAt)}
              </div>
            })}
            <p className={css.hint}>{t("只读历史；待审批请求在弹窗中由频道所有者决定。拒绝始终 fail-closed；允许只对当前租约的一次工具调用生效，租约丢失或超时后自动失效。请核对工具描述后再决定。")}</p>
            {approvalError !== null && pendingApproval === undefined && <p role="alert" data-approval-error={approvalError.id} className={css.errorText}>{approvalError.message}</p>}
          </section>}
          <UsageLedger usage={detail.usage} t={t} />
          <p className={css.meta}>{t("Webhook 投递：")}{detail.webhookDeliveries?.length ?? 0}{t(" 条")}</p>
          <WebhookManagement key={selected} t={t} webhooks={detail.webhooks ?? []} deliveries={detail.webhookDeliveries ?? []} webhookAlerts={detail.webhookAlerts ?? []} onReplay={deliveryId => { void act("replayWebhookDelivery", { channelId: activeChannelId, deliveryId }, "死信已重新排队") }} onAcknowledge={acknowledgeWebhookAlert} onRegister={registerWebhook} onRotate={rotateWebhookSecret} onUpdate={updateWebhook} onSetEnabled={setWebhookEnabled} onRemove={removeWebhook} />
          <ChannelPolicyEditor t={t} key={`${activeChannelId ?? ""}:${String(detail.channel.policyJson ?? "")}`} policyJson={String(detail.channel.policyJson ?? "{}")} onUpdate={updateChannelPolicy} />
          <div className={css.toolbar}><button type="button" onClick={() => { void act("pause", { channelId: activeChannelId }, "频道已暂停") }}>{t("暂停新 Handoff")}</button><button type="button" onClick={() => { void act("resume", { channelId: activeChannelId }, "频道已恢复") }}>{t("恢复运行")}</button></div>
          <h3 className={css.sectionTitle}>{t("消息")}</h3>
          <div className={css.messages}>{messages.map(message => <div key={message.id} className={css.messageRow}>{message.seq} · {message.kind} · {message.senderId}: {message.bodyMd}</div>)}</div>
          <h3 className={css.sectionTitle}>{t("发送")}</h3>
          <div className={css.composer}>
            <select aria-label={t("发送类型")} value={kind} onChange={event => setKind(event.target.value === "request" ? "request" : "post")}><option value="post">{t("消息")}</option><option value="request">{t("执行请求")}</option></select>
            <textarea aria-label={t("消息正文")} rows={2} value={body} onChange={event => setBody(event.target.value)} />
            {kind === "request" && <select aria-label={t("Assignee")} data-assignee-select value={assignee} onChange={event => setAssignee(event.target.value)}>
              <option value="">{t("选择 Worker")}</option>
              {workerList.map((worker: any) => <option key={String(worker.memberId)} value={String(worker.memberId)}>{String(worker.name ?? worker.memberId)}{worker.kind === "agent" ? " · Agent" : ""} · {worker.online ? "在线" : "离线"}</option>)}
            </select>}
            <button className={css.primary} type="button" onClick={sendMessage}>{t("发送")}</button>
          </div>
          <h3 className={css.sectionTitle}>{t("Handoff 人工控制")}</h3>
          <div className={`${css.toolbar} ${css.handoffControls}`}>
            <input aria-label={t("Handoff")} value={handoffId} onChange={event => setHandoffId(event.target.value)} />
            <button type="button" onClick={() => controlHandoff("cancel")}>{t("取消")}</button>
            <button type="button" onClick={() => controlHandoff("retry")}>{t("重试失败/死信")}</button>
          </div>
        </>}
      </section>
    </div>
    {pendingApproval !== undefined && <dialog ref={runtimeApprovalDialog} className={css.approvalDialog} onCancel={event => { event.preventDefault() }} role="alertdialog" aria-modal="true" aria-labelledby="matter-runtime-approval-title" aria-describedby="matter-runtime-approval-detail matter-runtime-approval-help" data-runtime-approval-dialog={pendingApproval.id}>
      <h4 id="matter-runtime-approval-title" className={css.approvalTitle}>{t("运行时权限请求 · ")}{pendingApproval.id}</h4>
      <p id="matter-runtime-approval-detail" className={css.approvalDetail}><strong>{pendingApproval.toolTitle ?? pendingApproval.toolCallId ?? t("受保护的运行时操作")}</strong>{pendingApproval.toolKind === undefined ? "" : ` · ${String(pendingApproval.toolKind)}`}<br /><span className={css.approvalMeta}>{pendingApproval.handoffId}{t(" 租约 v")}{String(pendingApproval.leaseVersion)}{t(" · 到期 ")}{String(pendingApproval.expiresAt)}</span></p>
      {approvalExpired && <p role="alert" data-approval-expired={pendingApproval.id} className={css.errorText}>{t("审批已到期，等待服务端刷新状态")}</p>}
      {approvalError !== null && <p role="alert" data-approval-error={approvalError.id} className={css.errorText}>{approvalError.message}</p>}
      <div className={css.approvalActions}>
        <button ref={approvalDenyButton} className={css.danger} type="button" disabled={approvalBusy !== null || approvalExpired} data-approval-deny={pendingApproval.id} onClick={() => { void decideRuntimeApproval(pendingApproval.id, "deny") }}>{approvalBusy?.id === pendingApproval.id && approvalBusy?.decision === "deny" ? t("正在拒绝…") : t("拒绝审批 {approvalId}", { approvalId: pendingApproval.id })}</button>
        <button className={css.primary} type="button" disabled={approvalBusy !== null || approvalExpired} data-approval-allow-once={pendingApproval.id} onClick={() => { void decideRuntimeApproval(pendingApproval.id, "approve") }}>{approvalBusy?.id === pendingApproval.id && approvalBusy?.decision === "approve" ? t("正在允许一次…") : t("允许一次 {approvalId}", { approvalId: pendingApproval.id })}</button>
      </div>
      <p id="matter-runtime-approval-help" className={css.approvalHelp}>{t("仅频道所有者可决定。默认焦点在拒绝；允许仅对当前租约的这一次工具调用生效，拒绝或超时后受保护操作不会执行。")}</p>
    </dialog>}
  </div>
}
