import { useEffect, useState, type CSSProperties, type ReactNode } from "react"

/** Global populated by the Host plugin's index injection before the client boots. */
export const RUNTIME_CONFIG_GLOBAL = "__MATTER_UI_AGENT_CHANNEL_CONFIG__"
/** Same-origin relative route used for the legacy reference page. */
export const DEFAULT_PANEL_URL = "/channels"
const DEFAULT_API_BASE = "/api/v1/agent-channels"

/** Safely read a configured HTTP(S) URL; unsafe values fall back. */
export function normalizePanelUrl(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_PANEL_URL
  const trimmed = value.trim()
  if (trimmed === "") return DEFAULT_PANEL_URL
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed
  try {
    const url = new URL(trimmed)
    if ((url.protocol === "https:" || url.protocol === "http:") && url.username === "" && url.password === "") return url.toString()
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

const heading: CSSProperties = { margin: "0 0 10px", fontSize: 20 }
const row: CSSProperties = { display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }
const card: CSSProperties = { border: "1px solid var(--border, #ccc)", borderRadius: 8, padding: 10, marginBottom: 10 }
const button: CSSProperties = { cursor: "pointer", padding: "4px 10px" }

async function requestJson(base: string, token: string, path: string): Promise<any> {
  const response = await fetch(`${base}/api/v1/agent-channels${path}`, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" })
  const payload = await response.json() as any
  if (!response.ok || payload.ok !== true) throw new Error(payload?.error?.message ?? `HTTP ${String(response.status)}`)
  return payload.result
}

async function channelAction(base: string, token: string, action: string, args: Record<string, unknown>): Promise<any> {
  const response = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "matter_channel", arguments: { action, ...args } } }) })
  const payload = await response.json() as any
  if (payload.error) throw new Error(payload.error.message)
  if (payload.result?.isError) throw new Error(payload.result.content?.[0]?.text ?? "Matter action failed")
  return JSON.parse(payload.result.content[0].text) as unknown
}

/** Native React channel panel: API origin comes from Host config; PAT stays only in this component's memory. */
export function ChannelPanel({ src }: { readonly src?: string } = {}): ReactNode {
  const [base] = useState(() => configuredApiBase(src))
  const [patInput, setPatInput] = useState("")
  const [token, setToken] = useState("")
  const [channels, setChannels] = useState<any[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [detail, setDetail] = useState<any>(null)
  const [messages, setMessages] = useState<any[]>([])
  const [status, setStatus] = useState("未连接")
  const [revision, setRevision] = useState(0)
  const [kind, setKind] = useState<"post" | "request">("post")
  const [body, setBody] = useState("")
  const [assignee, setAssignee] = useState("USR-2")
  const [handoffId, setHandoffId] = useState("")
  const [live, setLive] = useState(false)

  const fail = (error: unknown): void => setStatus(error instanceof Error ? error.message : String(error))

  useEffect(() => {
    if (token === "") { setChannels([]); return }
    let live = true
    requestJson(base, token, "").then(result => { if (live) { setChannels(result.channels ?? []); setStatus(`已加载 ${String(result.channels?.length ?? 0)} 个频道，实时更新已连接`) } else { live = false } }).catch(fail)
    return () => { live = false }
  }, [base, token, revision])

  useEffect(() => {
    if (token === "" || selected === null) { setDetail(null); setMessages([]); return }
    let live = true
    Promise.all([requestJson(base, token, `/${encodeURIComponent(selected)}`), requestJson(base, token, `/${encodeURIComponent(selected)}/messages?since=0&limit=100`)])
      .then(([d, m]) => { if (live) { setDetail(d); setMessages(m.messages ?? []); setStatus(`已打开 ${selected}`) } else { live = false } }).catch(fail)
    return () => { live = false }
  }, [base, token, selected, revision])

  useEffect(() => {
    if (token === "") return
    const controller = new AbortController()
    let stopped = false; let since = 0
    setLive(false)
    const consume = async (): Promise<void> => {
      const response = await fetch(`${base}/api/v1/agent-channels/events?since=${String(since)}`, { headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" }, cache: "no-store", signal: controller.signal })
      if (!response.ok || response.body === null) throw new Error(`实时流连接失败（HTTP ${String(response.status)}）`)
      setLive(true)
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ""
      for (;;) {
        const { done, value } = await reader.read(); if (done) break
        buffer += decoder.decode(value, { stream: true })
        let boundary = buffer.indexOf("\n\n")
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2)
          const data = block.split("\n").filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()).join("\n")
          if (block.includes("event: channel-event") && data !== "") {
            try { const frame = JSON.parse(data) as { seq?: number }; if (typeof frame.seq === "number" && frame.seq > since) since = frame.seq } catch { /* ignore malformed frame */ }
            setRevision(value => value + 1)
          }
          boundary = buffer.indexOf("\n\n")
        }
      }
      if (!stopped) throw new Error("实时流已断开")
    }
    consume().catch(error => { if (!stopped && !controller.signal.aborted) { setLive(false); fail(error) } })
    return () => { stopped = true; controller.abort() }
  }, [base, token])

  useEffect(() => { if (detail !== null && handoffId === "") setHandoffId(detail.handoffs?.[0]?.id ?? "") }, [detail, handoffId])

  const act = async (action: string, args: Record<string, unknown>, message: string): Promise<void> => {
    try { await channelAction(base, token, action, args); setRevision(value => value + 1); setStatus(message) } catch (error) { fail(error) }
  }

  return <div style={{ width: "100%", height: "100%", minHeight: 640, display: "flex", flexDirection: "column", gap: 8, padding: 12, boxSizing: "border-box", overflow: "auto", font: "14px system-ui" }} data-agent-channels-native="true">
    <h2 style={heading}>Agent Channels</h2>
    <form style={row} onSubmit={event => { event.preventDefault(); setToken(patInput.trim()); setStatus("正在连接") }}>
      <label>Matter API <code>{base}</code></label>
      <label>PAT <input aria-label="Matter PAT" type="password" autoComplete="off" value={patInput} onChange={event => setPatInput(event.target.value)} /></label>
      <button style={button} type="submit">连接</button>
      <button style={button} type="button" onClick={() => setRevision(value => value + 1)}>刷新</button>
      <span aria-live="polite" title="状态">{status} {token !== "" && live ? "· 实时" : ""}</span>
    </form>
    <div style={{ display: "grid", gridTemplateColumns: "minmax(180px, 240px) 1fr", gap: 12, minHeight: 0 }}>
      <section style={card}><h3 style={heading}>频道</h3>{channels.map(channel => <div key={channel.id} style={{ margin: "4px 0" }}><button style={{ ...button, fontWeight: channel.id === selected ? 700 : 400 }} onClick={() => setSelected(channel.id)}>{channel.id} · {channel.name}</button></div>)}</section>
      <section style={card}>
        {detail === null ? <p>选择频道</p> : <>
          <h3 style={heading}>{detail.channel.id} · {detail.channel.name}</h3>
          <p>参与者：{detail.participants.map((p: any) => `${p.memberId}(${p.role})`).join(", ")}</p>
          <p>运行状态：{detail.channel.pausedAt ? "已暂停（不接新单，进行中任务可收尾）" : "运行中"}</p>
          <p>游标：read {String(detail.cursor.lastReadSeq)} / ack {String(detail.cursor.lastAckedSeq)}</p>
          <p>Handoff：{detail.handoffs.length === 0 ? "无" : detail.handoffs.map((h: any) => `${h.id} ${h.status} attempt ${String(h.attemptCount)}`).join(" | ")}</p>
          <p>显式用量账本：{detail.usage?.length ?? 0} 条 · Webhook 投递：{detail.webhookDeliveries?.length ?? 0} 条</p>
          <div style={row}><button style={button} onClick={() => act("pause", { channelId: selected }, "频道已暂停")}>暂停新 Handoff</button><button style={button} onClick={() => act("resume", { channelId: selected }, "频道已恢复")}>恢复运行</button></div>
          <h3 style={heading}>消息</h3>
          {messages.map(message => <div key={message.id} style={{ padding: "5px 0", borderBottom: "1px solid var(--border, #ddd)" }}>{message.seq} · {message.kind} · {message.senderId}: {message.bodyMd}</div>)}
          <h3 style={heading}>发送</h3>
          <div style={row}>
            <select aria-label="发送类型" value={kind} onChange={event => setKind(event.target.value === "request" ? "request" : "post")}><option value="post">消息</option><option value="request">执行请求</option></select>
            <textarea aria-label="消息正文" rows={2} value={body} onChange={event => setBody(event.target.value)} />
            {kind === "request" && <input aria-label="Assignee" value={assignee} onChange={event => setAssignee(event.target.value)} />}
            <button style={button} onClick={() => { const requestId = `native-${String(Date.now())}`; const args = kind === "request" ? { requestId, channelId: selected, assigneeId: assignee, bodyMd: body } : { requestId, channelId: selected, bodyMd: body }; void act(kind, args, kind === "request" ? "已发送执行请求" : "已发送").then(() => setBody("")) }}>发送</button>
          </div>
          <h3 style={heading}>Handoff 人工控制</h3>
          <div style={row}>
            <input aria-label="Handoff" value={handoffId} onChange={event => setHandoffId(event.target.value)} />
            <button style={button} onClick={() => act("cancel", { requestId: `cancel-${String(Date.now())}`, handoffId }, "已取消")}>取消</button>
            <button style={button} onClick={() => act("retry", { requestId: `retry-${String(Date.now())}`, handoffId }, "已创建新的重试请求")}>重试失败/死信</button>
          </div>
        </>}
      </section>
    </div>
  </div>
}
