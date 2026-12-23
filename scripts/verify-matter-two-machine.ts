/**
 * Two-machine acceptance probe for a running standalone Matter service.
 *
 * Run on the Air side against the mini's base URL:
 *
 *   MATTER_OWNER_TOKEN=... MATTER_VIEWER_TOKEN=... \
 *     pnpm exec tsx scripts/verify-matter-two-machine.ts --base-url http://192.168.3.153:3211
 *
 * Every check goes through the same HTTP API, SSE stream and MCP endpoint the
 * clients use. Tokens are only read from the environment and are never printed
 * or written to disk. Channel read-model, worker-scope rejection, reference
 * panel, auth route and invalid one-time registration probes are read-only and
 * never create or mutate data.
 */

import { isMain } from "./lib/cli.ts"

interface ProbeResult {
  readonly name: string
  readonly passed: boolean
  readonly detail: string
}

interface Arguments {
  readonly baseUrl: string
}

function parseArguments(argv: readonly string[]): Arguments {
  let baseUrl = ""
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === "--base-url") {
      const value = argv[index + 1]
      if (value !== undefined) baseUrl = value
      index += 1
    } else if (arg !== undefined && arg.startsWith("--base-url=")) {
      baseUrl = arg.slice("--base-url=".length)
    }
  }
  if (baseUrl === "") throw new Error("usage: verify-matter-two-machine --base-url <http(s)://host:port>")
  return { baseUrl: baseUrl.replace(/\/+$/, "") }
}

function tokenOf(name: string): string | undefined {
  const value = process.env[name]
  return value === undefined || value === "" ? undefined : value
}

async function callHttp(
  baseUrl: string,
  token: string | undefined,
  endpoint: string,
  args: Record<string, unknown> = {},
): Promise<{ readonly status: number; readonly body: any }> {
  const response = await fetch(`${baseUrl}/api/${endpoint}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({ args }),
  })
  const text = await response.text()
  return { status: response.status, body: JSON.parse(text) }
}

async function callMcp(baseUrl: string, token: string, body: Record<string, unknown>): Promise<any> {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  return { status: response.status, body: JSON.parse(text) }
}

async function probeSse(baseUrl: string, token: string): Promise<ProbeResult> {
  const controller = new AbortController()
  const timeout = setTimeout(() => { controller.abort() }, 5_000)
  try {
    // HEAD probes authentication and the event-stream response without waiting
    // for an event that may not exist yet; the standalone SSE route answers it.
    const response = await fetch(`${baseUrl}/api/v1/events?since=0`, {
      method: "HEAD",
      headers: { authorization: `Bearer ${token}` },
      signal: controller.signal,
    })
    const contentType = response.headers.get("content-type") ?? ""
    return {
      name: "SSE /api/v1/events accepts the viewer token",
      passed: response.status === 200 && contentType.includes("text/event-stream"),
      detail: `status=${String(response.status)} type=${contentType}`,
    }
  } catch (error) {
    return { name: "SSE /api/v1/events accepts the viewer token", passed: false, detail: error instanceof Error ? error.message : String(error) }
  } finally {
    clearTimeout(timeout)
    controller.abort()
  }
}

/**
 * Run all probes.
 * @param args - parsed command-line arguments.
 * @returns probe results.
 */
export async function runProbes(args: Arguments): Promise<readonly ProbeResult[]> {
  const results: ProbeResult[] = []
  const record = (name: string, passed: boolean, detail: string): void => {
    results.push({ name, passed, detail })
  }

  try {
    const health = await fetch(`${args.baseUrl}/healthz`)
    record("healthz answers ok", health.status === 200 && (await health.json() as { ok?: boolean }).ok === true, `status=${String(health.status)}`)
  } catch (error) {
    record("healthz answers ok", false, error instanceof Error ? error.message : String(error))
    return results
  }

  const owner = tokenOf("MATTER_OWNER_TOKEN")
  const viewer = tokenOf("MATTER_VIEWER_TOKEN")
  if (owner === undefined) record("MATTER_OWNER_TOKEN is set", false, "missing environment token")
  if (viewer === undefined) record("MATTER_VIEWER_TOKEN is set", false, "missing environment token")
  if (owner === undefined || viewer === undefined) return results

  const ownerList = await callHttp(args.baseUrl, owner, "matterIssues/list", {})
  record("owner reads the issue list", ownerList.status === 200 && ownerList.body.ok === true, `status=${String(ownerList.status)}`)

  const whoami = await callHttp(args.baseUrl, viewer, "matterIdentity/whoami", {})
  record("viewer whoami resolves the viewer role", whoami.body?.ok === true && whoami.body.value.role === "viewer", JSON.stringify(whoami.body?.value ?? whoami.body))

  const denied = await callHttp(args.baseUrl, viewer, "matterIssues/create", {
    request: { requestId: "acceptance-deny", title: "Should not be created", issueType: "task" },
  })
  record(
    "viewer create is denied by authorization",
    denied.status === 200 && denied.body.ok === false && denied.body.error?.code === "remote-access/denied",
    JSON.stringify(denied.body?.error?.code ?? denied.body),
  )

  const workspace = await callHttp(args.baseUrl, owner, "matterIdentity/getWorkspace", {})
  record(
    "organization profile is readable",
    workspace.status === 200 && workspace.body.ok === true && typeof workspace.body.value?.name === "string",
    `name=${String(workspace.body?.value?.name)}`,
  )

  if (tokenOf("MATTER_MEMBER_TOKEN") !== undefined) {
    const teams = await callHttp(args.baseUrl, tokenOf("MATTER_MEMBER_TOKEN"), "matterTeams/list", {})
    record("member lists visible teams", teams.status === 200 && teams.body.ok === true, `status=${String(teams.status)}`)
  }

  results.push(await probeSse(args.baseUrl, viewer))

  try {
    const init = await callMcp(args.baseUrl, viewer, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} })
    record(
      "MCP initialize identifies matter-mcp",
      init.status === 200 && init.body?.result?.serverInfo?.name === "matter-mcp",
      JSON.stringify(init.body?.result?.serverInfo?.name ?? init.body),
    )
    const tools = await callMcp(args.baseUrl, viewer, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })
    const names = Array.isArray(tools.body?.result?.tools) ? tools.body.result.tools.map((tool: { name?: string }) => tool.name) : []
    record(
      "MCP tools/list exposes the Matter tools",
      names.includes("matter_issue") && names.includes("matter_doc") && names.includes("matter_watch"),
      names.join(", "),
    )
  } catch (error) {
    record("MCP initialize identifies matter-mcp", false, error instanceof Error ? error.message : String(error))
  }

  try {
    const channelsResponse = await fetch(`${args.baseUrl}/api/v1/agent-channels`, {
      headers: { authorization: `Bearer ${owner}` },
    })
    const channelsBody = await channelsResponse.json() as { ok?: boolean; result?: { channels?: unknown[] } }
    record(
      "Agent Channel read model answers the owner token",
      channelsResponse.status === 200 && channelsBody.ok === true && Array.isArray(channelsBody.result?.channels),
      `status=${String(channelsResponse.status)} channels=${String(Array.isArray(channelsBody.result?.channels) ? channelsBody.result.channels.length : "missing")}`,
    )
  } catch (error) {
    record("Agent Channel read model answers the owner token", false, error instanceof Error ? error.message : String(error))
  }

  try {
    const workerResponse = await fetch(`${args.baseUrl}/api/v1/agent-worker`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${viewer}` },
      body: JSON.stringify({ operation: "inbox" }),
    })
    const workerBody = await workerResponse.json() as { ok?: boolean; error?: { code?: string } }
    record(
      "worker RPC rejects a token without channel.work",
      workerResponse.status === 403 && workerBody.ok === false && workerBody.error?.code === "forbidden",
      `status=${String(workerResponse.status)} code=${String(workerBody.error?.code)}`,
    )
  } catch (error) {
    record("worker RPC rejects a token without channel.work", false, error instanceof Error ? error.message : String(error))
  }

  try {
    const panel = await fetch(`${args.baseUrl}/channels`)
    record(
      "channel reference panel is served",
      panel.status === 200 && (panel.headers.get("content-type") ?? "").includes("text/html"),
      `status=${String(panel.status)} type=${panel.headers.get("content-type") ?? ""}`,
    )
  } catch (error) {
    record("channel reference panel is served", false, error instanceof Error ? error.message : String(error))
  }

  try {
    const authMe = await fetch(`${args.baseUrl}/matter/auth/me`)
    record("browser auth routes are mounted", authMe.status === 401, `status=${String(authMe.status)}`)
  } catch (error) {
    record("browser auth routes are mounted", false, error instanceof Error ? error.message : String(error))
  }

  try {
    const registration = await fetch(`${args.baseUrl}/api/v1/agent-register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "two-machine-acceptance-invalid-code", name: "Acceptance Probe" }),
    })
    const registrationBody = await registration.json() as { ok?: boolean; error?: { code?: string } }
    record(
      "invalid registration code is rejected without creating a member",
      registration.status === 400 && registrationBody.ok === false && registrationBody.error?.code === "identity/invalid-request",
      `status=${String(registration.status)} code=${String(registrationBody.error?.code)}`,
    )
  } catch (error) {
    record("invalid registration code is rejected without creating a member", false, error instanceof Error ? error.message : String(error))
  }

  return results
}

async function main(): Promise<number> {
  let args: Arguments
  try {
    args = parseArguments(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
  const results = await runProbes(args)
  const failures = results.filter(result => !result.passed).map(result => `${result.name}: ${result.detail}`)
  for (const result of results) {
    console.log(`${result.passed ? "✓" : "✗"} ${result.name} — ${result.detail}`)
  }
  console.log(`two-machine acceptance: ${String(results.length - failures.length)} passed, ${String(failures.length)} failed`)
  return failures.length === 0 ? 0 : 1
}

if (isMain(import.meta.url)) {
  void main().then((code) => { process.exitCode = code })
}
