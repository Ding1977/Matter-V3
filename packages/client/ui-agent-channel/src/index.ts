/**
 * Host entry for @matter/ui-agent-channel.
 *
 * Reads the non-secret Matter HTTP(S) panel URL from plugin config and injects
 * it as a base64 browser global before the client boots. No PAT or channel
 * state lives in this bundle.
 *
 * @module @matter/ui-agent-channel
 */
import z from "@deepseek-ai/schemastery"

export const name = "ui-agent-channel"
export const RUNTIME_CONFIG_GLOBAL = "__MATTER_UI_AGENT_CHANNEL_CONFIG__"
export const DEFAULT_PANEL_URL = "/channels"

/** Validated Host config: a same-origin path, an HTTPS URL, or a loopback HTTP URL. */
export const Config = z.object({
  panelUrl: z.string().default(DEFAULT_PANEL_URL).description("Matter HTTP(S) origin serving /channels; relative paths stay on the DSH origin."),
})

/** Minimal Host context used for the pre-client config injection. */
export interface AgentChannelHostContext {
  on(event: "webserver/index-inject", listener: (table: AgentChannelIndexInjection[]) => void): void
}

/** One index-injection row understood by DSH's web host. */
export interface AgentChannelIndexInjection {
  readonly kind: "script"
  readonly placement: "body"
  readonly text: string
}

function loopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]"
}

/** Normalize configured URL; plain HTTP is limited to literal loopback hosts and unsafe values fall back to /channels. */
export function normalizePanelUrl(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_PANEL_URL
  const trimmed = value.trim()
  if (trimmed === "") return DEFAULT_PANEL_URL
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed
  try {
    const url = new URL(trimmed)
    if (url.username !== "" || url.password !== "") return DEFAULT_PANEL_URL
    if (url.protocol === "https:" || (url.protocol === "http:" && loopbackHost(url.hostname))) return url.toString()
  } catch {
    // Fall through to the default below.
  }
  return DEFAULT_PANEL_URL
}

/** Inject only the non-secret panel URL; base64 avoids script-termination injection. */
export function apply(ctx: AgentChannelHostContext, config: { readonly panelUrl?: string } = {}): void {
  const panelUrl = normalizePanelUrl(config.panelUrl)
  const encoded = Buffer.from(JSON.stringify({ panelUrl }), "utf8").toString("base64")
  ctx.on("webserver/index-inject", (table) => {
    table.push({
      kind: "script", placement: "body",
      text: `(() => { globalThis[${JSON.stringify(RUNTIME_CONFIG_GLOBAL)}] = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(${JSON.stringify(encoded)}), c => c.charCodeAt(0)))) })()`,
    })
  })
}
