/**
 * V2/V3 real-model verification (owner-approved two short real model turns).
 *
 * Verifies model-visible `session_send_message` with two short REAL model turns:
 *   V2  owner prompts session A (probe-bot) to call session_send_message to B
 *       and carries the instruction that B replies to A with a second message.
 *       Asserts A receives a tool receipt `{ message_id }`, B's durable log gets a
 *       `user/message` with source.kind agent-message, form relay,
 *       senderSessionId = A and the `Session <A> sent a message: ` prefix, and B
 *       wakes a fresh turn that executes V3.
 *   V3  session B's woken turn calls session_send_message back to A. Asserts B
 *       gets a receipt, A's durable log gets the symmetric agent-message from B
 *       and A starts a turn. If the woken B turn did not call the tool, the
 *       script falls back to one explicit V3 prompt while staying under budget.
 *
 * Safety:
 *   - isolated HOME/DSH_HOME/profile (no ~/.dsh changes), loopback web host,
 *     temporary workspaces, real model provider only through the already
 *     configured matter-gateway; `session-title-llm` is disabled in this
 *     disposable profile so no auxiliary title generation request is spent.
 *   - hard input cap 120k tokens from the gateway usage JSONL; measured usage
 *     totals are recorded in v2-v3-real-model.json.
 *   - no Matter access; no real profile restart; no source/root file touched.
 *
 * Usage after approval:
 *   V0_V2V3_APPROVED=1 node run-v2-v3-real-model.mjs
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const EVID = resolve(SCRIPTS, '..')
const DSH = process.env['V0_DSH_BIN'] ?? '/Users/dylan/AItools/apps/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
const PROVIDER = process.env['V0_REAL_PROVIDER'] ?? 'matter-gateway'
const MODEL = process.env['V0_REAL_MODEL'] ?? 'commandcode/deepseek/deepseek-v4.1-flash'
const EFFORT = process.env['V0_REAL_EFFORT'] ?? 'high'
const GATEWAY_URL = process.env['V0_GATEWAY_URL'] ?? 'http://127.0.0.1:4320/v1'
const USAGE_LOG = process.env['V0_GATEWAY_USAGE_LOG'] ?? `${process.env.HOME}/.matter-llm-gateway/gateway-usage-2026-12-26.jsonl`
const MAX_INPUT_TOKENS = Number(process.env['V0_MAX_INPUT_TOKENS'] ?? 120_000)

if (process.env['V0_V2V3_APPROVED'] !== '1') {
  console.error([
    'NOT RUNNING: V2/V3 two-call real model execution requires explicit owner approval.',
    `Proposed route: provider=${PROVIDER} model=${MODEL} effort=${EFFORT} via ${GATEWAY_URL}`,
    'Re-run with V0_V2V3_APPROVED=1 after the owner approves both the calls and the route.',
  ].join('\n'))
  process.exit(2)
}

const sleep = ms => new Promise(resolve2 => setTimeout(resolve2, ms))
const redact = text => String(text).replace(/token=[^\s&'"]+/g, 'token=<redacted>').replace(/\b(sk|vk)-[A-Za-z0-9_-]{8,}\b/g, '<redacted>')

function gatewayKeyFromEnvironment() {
  const fromEnv = process.env['MATTER_GATEWAY_KEY'] ?? ''
  if (fromEnv) return fromEnv
  const fromLaunchctl = spawnSync('launchctl', ['getenv', 'MATTER_GATEWAY_KEY'], { encoding: 'utf8', timeout: 5000 })
  return (fromLaunchctl.stdout ?? '').trim()
}

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'v0-v2v3-')))
const HOME = join(ROOT, 'home')
const DSH_HOME = join(ROOT, 'dsh-home')
const WB = join(ROOT, 'wsA')
const WC = join(ROOT, 'wsB')
for (const dir of [HOME, DSH_HOME, WB, WC]) mkdirSync(dir, { recursive: true })
const PROFILE = join(DSH_HOME, 'profiles', 'v0probe')
const DSH_GATEWAY_KEY = gatewayKeyFromEnvironment()

function baseEnv(extra = {}) {
  const env = { PATH: process.env.PATH ?? '', HOME, DSH_HOME, ...extra }
  if (process.env.LANG) env.LANG = process.env.LANG
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR
  if (DSH_GATEWAY_KEY) env.MATTER_GATEWAY_KEY = DSH_GATEWAY_KEY
  return env
}

function runDsh(args) {
  const result = spawnSync(DSH, args, { env: baseEnv(), encoding: 'utf8', timeout: 120_000 })
  if (result.status !== 0) throw new Error(`dsh ${args.join(' ')} failed (${result.status}): ${redact(result.stderr).slice(-2000)}`)
  return result.stdout
}

async function waitFor(predicate, timeoutMs, label) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = await predicate()
    if (value) return value
    await sleep(150)
  }
  throw new Error(`timed out waiting for ${label}`)
}

function readUsageRows() {
  if (!existsSync(USAGE_LOG)) return []
  const rows = []
  for (const line of readFileSync(USAGE_LOG, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try { rows.push(JSON.parse(line)) } catch { /* skip partial line */ }
  }
  return rows
}

function usageRowsForWindow(rows, startedAtMs, endedAtMs) {
  return rows.filter(row =>
    row.agent === 'dsh'
    && row.provider === 'commandcode'
    && row.model === 'deepseek/deepseek-v4.1-flash'
    && typeof row.t === 'number'
    && row.t >= startedAtMs - 1000
    && row.t <= endedAtMs + 5000)
}

function decodeSessionLog(file) {
  const viaCli = spawnSync('zstd', ['-dc', file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (viaCli.status === 0 && viaCli.stdout) return viaCli.stdout
  throw new Error('zstd CLI unavailable to decode session log')
}

function textBlocks(content) {
  return (content ?? []).filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text)
}

function parseReceipt(texts) {
  for (const text of texts) {
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed.message_id === 'string') return parsed.message_id
    } catch { /* not a JSON receipt */ }
  }
  return undefined
}

function summarizeLog(text) {
  const lines = text.split('\n').filter(Boolean)
  const header = JSON.parse(lines[0])
  const events = lines.slice(1).map(line => { try { return JSON.parse(line) } catch { return null } }).filter(Boolean)
  const userMessages = events.filter(e => e.type === 'user/message').map(e => ({
    seq: e.seq,
    id: e.data?.id,
    source: e.data?.source,
    texts: textBlocks(e.data?.content),
  }))
  const toolCalls = events.filter(e => e.type === 'tool/call').map(e => ({
    seq: e.seq,
    callId: e.data?.callId,
    name: e.data?.name,
    arguments: e.data?.arguments,
  }))
  const toolResults = events.filter(e => e.type === 'tool/result').map(e => ({
    seq: e.seq,
    callId: e.data?.message?.source?.callId ?? e.data?.message?.toolCallId ?? e.data?.callId,
    isError: e.data?.message?.isError ?? e.data?.isError,
    texts: textBlocks(e.data?.message?.content),
  }))
  const turns = events.filter(e => ['turn/start', 'turn/end'].includes(e.type)).map(e => ({
    seq: e.seq,
    type: e.type,
    turn: e.data?.turn,
    reason: e.data?.reason,
  }))
  const assistantMessages = events.filter(e => e.type === 'assistant/message').map(e => ({
    seq: e.seq,
    id: e.data?.message?.id,
    texts: textBlocks(e.data?.message?.content),
    toolCalls: (e.data?.message?.content ?? []).filter(b => b?.type === 'tool-call').map(b => b.name),
    usage: e.data?.usage,
  }))
  return { header, events, userMessages, toolCalls, toolResults, turns, assistantMessages }
}

function findToolReceipt(log, receiptId) {
  const callIds = new Set(log.toolCalls.filter(call => call.name === 'session_send_message').map(call => call.callId))
  const result = log.toolResults.find(item => item.isError === false && callIds.has(item.callId) && parseReceipt(item.texts) === receiptId)
  return result
}

/** The turn whose turn/start precedes seq and whose matching turn/end follows it. */
function turnContaining(log, seq) {
  const starts = log.turns.filter(turn => turn.type === 'turn/start' && turn.seq <= seq)
  for (let index = starts.length - 1; index >= 0; index -= 1) {
    const start = starts[index]
    const end = log.turns.find(turn => turn.type === 'turn/end' && turn.turn === start.turn && turn.seq >= seq)
    if (end !== undefined) return { start, end }
  }
  return undefined
}

function completedTurnContaining(log, seq) {
  const pair = turnContaining(log, seq)
  return pair !== undefined && pair.end.reason?.kind === 'completed'
}

const report = { startedAt: new Date().toISOString(), approved: true, provider: PROVIDER, model: MODEL, effort: EFFORT, route: GATEWAY_URL, maxInputTokens: MAX_INPUT_TOKENS }
let stopWeb = null
let startedAtMs = 0
let usageEndedAtMs = 0
try {
  runDsh(['--profile', 'v0probe', '--from-default-profile', 'web', '--dump-config'])
  writeFileSync(join(PROFILE, 'cordis.patch.yml'), [
    '- id: tool-session-control',
    '  disabled: false',
    '',
    '- id: session-title-llm',
    '  disabled: true',
    '',
    '- insert:',
    '    - id: preset-probe-bot',
    '      name: \'@deepseek-ai/dsh-agent-preset\'',
    '      config:',
    '        id: probe-bot',
    '        name: Probe Bot',
    '        description: Isolated V0 native probe preset',
    '        order: 20',
    '        plugins:',
    '          - id: persona',
    '            name: \'@deepseek-ai/dsh-persona\'',
    '            config:',
    '              prefix: You are Probe Bot, an isolated V0 native probe assistant.',
    '              complete: true',
    '              includeRuntimeContext: false',
    '          - id: tool-fs',
    '            name: \'@deepseek-ai/dsh-tool-fs\'',
    '            config:',
    '              read: true',
    '              readImage: false',
    '              write: false',
    '              edit: false',
    '          - id: tool-ask-user',
    '            name: \'@deepseek-ai/dsh-tool-ask-user\'',
    '- id: agent-default-model',
    '  name: \'@deepseek-ai/dsh-agent-default-model\'',
    '  config:',
    `    provider: ${PROVIDER}`,
    `    model: ${MODEL}`,
    `    reasoningEffort: ${EFFORT}`,
    '- id: llm-pi-ai',
    '  name: \'@deepseek-ai/dsh-llm-pi-ai\'',
    '  config:',
    '    providers:',
    `      ${PROVIDER}:`,
    '        displayName: Matter Gateway',
    '        api: openai-completions',
    `        baseURL: ${GATEWAY_URL}`,
    '        apiKeyEnv: MATTER_GATEWAY_KEY',
    '        models:',
    `          - id: ${MODEL}`,
    '            name: V2/V3 Real Model',
    '            contextWindow: 1000000',
    '            input:',
    '              - text',
    '            reasoningEfforts:',
    '              high: high',
    '              max: max',
    '',
  ].join('\n'))

  const child = spawn(DSH, ['--profile', 'v0probe', '--no-open', '--port', '0'], { env: baseEnv(), stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  const capture = chunk => { log += chunk.toString('utf8') }
  child.stdout.on('data', capture)
  child.stderr.on('data', capture)
  let exited = false
  child.once('exit', () => { exited = true })
  stopWeb = async () => {
    if (!exited) {
      child.kill('SIGTERM')
      const deadline = Date.now() + 5000
      while (!exited && Date.now() < deadline) await sleep(100)
      if (!exited) child.kill('SIGKILL')
    }
    return redact(log)
  }
  const url = await waitFor(() => {
    if (exited) throw new Error(`dsh web exited early: ${redact(log).slice(-2000)}`)
    const match = log.match(/http:\/\/127\.0\.0\.1:(\d+)\/\?token=([^\s]+)/)
    return match ? match[0] : null
  }, 90_000, 'dsh web url')
  const parsed = new URL(url)
  const base = `http://127.0.0.1:${parsed.port}`
  const token = parsed.searchParams.get('token')
  const login = await fetch(`${base}/?token=${encodeURIComponent(token)}`, { redirect: 'manual' })
  const cookie = (login.headers.getSetCookie?.() ?? [login.headers.get('set-cookie') ?? '']).map(v => v.split(';')[0]).filter(Boolean).join('; ')
  if (!cookie) throw new Error(`login failed HTTP ${login.status}`)
  let seq = 0
  const rpc = async (endpoint, args = {}) => {
    const response = await fetch(`${base}/api/${endpoint}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ type: 'client-request', rpcId: `v2v3-${++seq}`, method: endpoint, payload: { args } }),
    })
    const text = await response.text()
    let body
    try { body = JSON.parse(text) } catch { body = text }
    if (!response.ok || body?.type !== 'server-response' || body.result?.ok !== true) {
      throw new Error(`${endpoint} failed: HTTP ${response.status} ${redact(JSON.stringify(body)).slice(0, 1000)}`)
    }
    return body.result.value
  }
  const rpcLog = async sessionId => {
    const page = await rpc('session/events', { request: { address: { kind: 'session', sessionId }, maxMessages: 400 } })
    const records = page.records ?? []
    const events = records.map(record => record.type === 'event' ? record.event : record)
    return summarizeLog([JSON.stringify({ type: 'session', id: sessionId }), ...events.map(event => JSON.stringify(event))].join('\n'))
  }
  const waitIdle = sessionId => rpc('session/wait', { request: { sessionId, timeoutMs: 180_000, afterSeq: 0, maxMessages: 40 } })

  const presets = await rpc('agentPresets/list', {})
  if (!presets.presets.some(preset => preset.id === 'probe-bot')) throw new Error('probe-bot preset missing')
  const a = await rpc('session/create', { request: { cwd: WB, agentPreset: 'probe-bot' } })
  const b = await rpc('session/create', { request: { cwd: WC, agentPreset: 'standard' } })
  if (a.agentPreset !== 'probe-bot' || b.agentPreset !== 'standard') throw new Error('session preset mismatch')
  report.sessions = { A: a.sessionId, B: b.sessionId }
  report.createA = a
  report.createB = b

  // Preflight the passive read path before any model call is spent.
  const preflightA = await rpcLog(a.sessionId)
  if (preflightA.header.id !== a.sessionId) throw new Error('session/events preflight failed')
  report.rpcPreflight = { ok: true, headerA: preflightA.header, eventsA: preflightA.events.length }

  startedAtMs = Date.now()
  const stamp = startedAtMs
  const marker2 = `V0-V2-${stamp}`
  const marker3 = `V0-V3-${stamp}`
  const promptA = [
    `Call session_send_message once with session_id "${b.sessionId}" and message`,
    `"${marker2} Please reply to session ${a.sessionId} by calling session_send_message with session_id ${a.sessionId} and message \\"${marker3} reply from session B. Final acknowledgement; do not call session_send_message again.\\" Do not call any other tool."`,
    'Do not read or edit files. After the tool result, reply briefly that you sent it.',
  ].join(' ')
  const v2Prompt = await rpc('session/prompt', { request: { requestId: `v2-prompt-${stamp}`, sessionId: a.sessionId, mode: 'queue', content: [{ type: 'text', text: promptA }] } })
  report.v2Prompt = v2Prompt
  report.v2PromptText = promptA
  const waitA = await waitIdle(a.sessionId)
  report.v2WaitA = { reason: waitA.reason, state: waitA.state }

  const relayInB = await waitFor(async () => {
    const current = await rpcLog(b.sessionId)
    return current.userMessages.find(message => message.source?.kind === 'agent-message' && message.source?.senderSessionId === a.sessionId && message.texts.some(text => text.includes(marker2)))
  }, 30_000, 'B relayed message from A')
  report.v2RelaySeqInB = relayInB.seq
  const waitB = await waitIdle(b.sessionId)
  report.v2WaitB = { reason: waitB.reason, state: waitB.state }

  // B's woken turn should execute V3; poll for the turn that contains the relayed message to complete.
  let bWokeTurn = await waitFor(async () => {
    const logB = await rpcLog(b.sessionId)
    return completedTurnContaining(logB, relayInB.seq) ? logB : null
  }, 60_000, 'B woken turn completion')

  const bCalledTool = bWokeTurn.toolCalls.some(call => call.name === 'session_send_message')
  report.bWokenTurnCalledTool = bCalledTool

  let relayInA = null
  let v3FallbackUsed = false
  const waitRelayInA = async timeoutMs => waitFor(async () => {
    const current = await rpcLog(a.sessionId)
    return current.userMessages.find(message => message.source?.kind === 'agent-message' && message.source?.senderSessionId === b.sessionId && message.texts.some(text => text.includes(marker3)))
  }, timeoutMs, 'A relayed message from B')

  if (bCalledTool) {
    relayInA = await waitRelayInA(60_000)
  } else {
    // Fallback: prompt B explicitly for V3, staying inside the same hard input cap.
    const midEnd = Date.now()
    const midRows = usageRowsForWindow(readUsageRows(), startedAtMs, midEnd)
    const midInput = midRows.reduce((sum, row) => sum + (row.inTok ?? 0), 0)
    report.budgetBeforeFallback = { rows: midRows.length, inputTokens: midInput }
    if (midInput > MAX_INPUT_TOKENS) throw new Error('V2 input token cap exceeded; not continuing to V3 fallback')
    v3FallbackUsed = true
    const promptB = [
      `Call session_send_message once with session_id "${a.sessionId}" and message`,
      `"${marker3} reply from session B. Final acknowledgement; do not call session_send_message again."`,
      'Do not read or edit files. After the tool result, reply briefly that you replied.',
    ].join(' ')
    report.v3PromptText = promptB
    report.v3Prompt = await rpc('session/prompt', { request: { requestId: `v3-prompt-${Date.now()}`, sessionId: b.sessionId, mode: 'queue', content: [{ type: 'text', text: promptB }] } })
    const waitBFallback = await waitIdle(b.sessionId)
    report.v3WaitB = { reason: waitBFallback.reason, state: waitBFallback.state }
    bWokeTurn = await rpcLog(b.sessionId)
    relayInA = await waitRelayInA(60_000)
  }
  report.v3FallbackUsed = v3FallbackUsed
  report.v3RelaySeqInA = relayInA.seq
  const waitA2 = await waitIdle(a.sessionId)
  report.v3WaitA = { reason: waitA2.reason, state: waitA2.state }
  const postATurn = await waitFor(async () => {
    const logA = await rpcLog(a.sessionId)
    return completedTurnContaining(logA, relayInA.seq) ? logA : null
  }, 60_000, 'A woken turn completion')
  // Give the gateway a moment to flush the usage row for the last response.
  await sleep(800)
  usageEndedAtMs = Date.now()
  const logText = await stopWeb()
  stopWeb = null
  writeFileSync(join(ROOT, 'web.log'), logText)
  report.hostLogWarnings = logText.split('\n').filter(line => /warn|error|fail/i.test(line) && !/^dsh web:/.test(line)).slice(0, 20)

  // Decode persisted logs for both sessions (durable proof).
  const sessionsRoot = join(DSH_HOME, 'sessions')
  const sessionDirs = []
  for (const cwdDir of readdirSync(sessionsRoot)) for (const sessionDir of readdirSync(join(sessionsRoot, cwdDir))) sessionDirs.push(join(sessionsRoot, cwdDir, sessionDir))
  const findLog = id => {
    const dir = sessionDirs.find(candidate => candidate.endsWith(id))
    if (!dir) throw new Error(`session dir not found for ${id}`)
    return summarizeLog(decodeSessionLog(join(dir, readdirSync(dir).find(name => name.endsWith('.zstd')))))
  }
  const logA = findLog(a.sessionId)
  const logB = findLog(b.sessionId)
  report.logA = {
    header: logA.header,
    userMessages: logA.userMessages,
    toolCalls: logA.toolCalls,
    toolResults: logA.toolResults,
    turns: logA.turns,
    assistantMessages: logA.assistantMessages,
  }
  report.logB = {
    header: logB.header,
    userMessages: logB.userMessages,
    toolCalls: logB.toolCalls,
    toolResults: logB.toolResults,
    turns: logB.turns,
    assistantMessages: logB.assistantMessages,
  }

  const relayedInB = logB.userMessages.find(message => message.source?.kind === 'agent-message' && message.source?.senderSessionId === a.sessionId && message.texts.some(text => text.includes(marker2)))
  const relayedInA = logA.userMessages.find(message => message.source?.kind === 'agent-message' && message.source?.senderSessionId === b.sessionId && message.texts.some(text => text.includes(marker3)))
  const receiptA = relayedInB === undefined ? undefined : findToolReceipt(logA, relayedInB.id)
  const receiptB = relayedInA === undefined ? undefined : findToolReceipt(logB, relayedInA.id)
  const aSessionCalls = logA.toolCalls.filter(call => call.name === 'session_send_message')
  const bSessionCalls = logB.toolCalls.filter(call => call.name === 'session_send_message')
  const agentMessagesInA = logA.userMessages.filter(message => message.source?.kind === 'agent-message')
  const agentMessagesInB = logB.userMessages.filter(message => message.source?.kind === 'agent-message')
  const prefixFor = senderId => `Session ${senderId} sent a message: `

  const usageRows = usageRowsForWindow(readUsageRows(), startedAtMs, usageEndedAtMs)
  report.usageRows = usageRows.map(row => ({
    t: row.t,
    at: new Date(row.t).toISOString(),
    agent: row.agent,
    provider: row.provider,
    model: row.model,
    status: row.status,
    code: row.code,
    ms: row.ms,
    inTok: row.inTok,
    outTok: row.outTok,
    cost: row.cost,
  }))
  report.usageTotals = {
    inputTokens: usageRows.reduce((sum, row) => sum + (row.inTok ?? 0), 0),
    outputTokens: usageRows.reduce((sum, row) => sum + (row.outTok ?? 0), 0),
    requests: usageRows.length,
    failedRequests: usageRows.filter(row => row.status !== 200 || row.code !== 'ok').length,
  }
  report.logUsageTotals = {
    A: logA.assistantMessages.reduce((sum, m) => sum + (m.usage?.inputTokens ?? 0), 0),
    B: logB.assistantMessages.reduce((sum, m) => sum + (m.usage?.inputTokens ?? 0), 0),
    AOutput: logA.assistantMessages.reduce((sum, m) => sum + (m.usage?.outputTokens ?? 0), 0),
    BOutput: logB.assistantMessages.reduce((sum, m) => sum + (m.usage?.outputTokens ?? 0), 0),
  }
  report.lastAEvents = postATurn.turns.slice(-4)
  report.bWokenTurnTurns = bWokeTurn.turns.slice(-4)

  report.checks = {
    v2AReceipt: Boolean(receiptA),
    v2BRelayedWithSenderA: Boolean(relayedInB)
      && relayedInB.source?.kind === 'agent-message'
      && relayedInB.source?.form === 'relay'
      && relayedInB.source?.senderSessionId === a.sessionId
      && relayedInB.texts[0] === prefixFor(a.sessionId)
      && relayedInB.texts.some(text => text.includes(marker2)),
    v2BStartedTurn: Boolean(relayedInB) && completedTurnContaining(logB, relayedInB.seq),
    v3BReceipt: Boolean(receiptB),
    v3ARelayedWithSenderB: Boolean(relayedInA)
      && relayedInA.source?.kind === 'agent-message'
      && relayedInA.source?.form === 'relay'
      && relayedInA.source?.senderSessionId === b.sessionId
      && relayedInA.texts[0] === prefixFor(b.sessionId)
      && relayedInA.texts.some(text => text.includes(marker3)),
    v3AStartedTurn: Boolean(relayedInA) && completedTurnContaining(logA, relayedInA.seq),
    v2BRelayMessageIdMatchesReceipt: Boolean(receiptA) && Boolean(relayedInB) && parseReceipt(receiptA.texts) === relayedInB.id,
    v3ARelayMessageIdMatchesReceipt: Boolean(receiptB) && Boolean(relayedInA) && parseReceipt(receiptB.texts) === relayedInA.id,
    v2BNoDuplicateOrRetry: Boolean(relayedInB) && logB.userMessages.filter(message => message.source?.kind === 'agent-message' && message.texts.some(text => text.includes(marker2))).length === 1,
    v3ANoDuplicateOrRetry: Boolean(relayedInA) && logA.userMessages.filter(message => message.source?.kind === 'agent-message' && message.texts.some(text => text.includes(marker3))).length === 1,
    oneSendPerTurn: aSessionCalls.length === 1 && bSessionCalls.length === 1,
    noUnexpectedAgentMessages: agentMessagesInB.length === 1 && agentMessagesInA.length === 1
      && agentMessagesInB[0]?.source?.senderSessionId === a.sessionId
      && agentMessagesInA[0]?.source?.senderSessionId === b.sessionId,
    withinBudget: report.usageTotals.inputTokens <= MAX_INPUT_TOKENS,
  }
  report.ok = Object.values(report.checks).every(Boolean)
} catch (error) {
  report.ok = false
  report.error = { name: error?.name, message: redact(error?.message ?? String(error)), stack: redact(error?.stack ?? '') }
} finally {
  if (stopWeb) { try { const logText = await stopWeb(); writeFileSync(join(ROOT, 'web-error.log'), logText) } catch { /* ignore */ } }
  report.finishedAt = new Date().toISOString()
  const out = join(EVID, 'v2-v3-real-model.json')
  writeFileSync(out, JSON.stringify(report, null, 2) + '\n')
  try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* ignore */ }
  console.log(JSON.stringify({ ok: report.ok, checks: report.checks, usageTotals: report.usageTotals, error: report.error }, null, 2))
  if (!report.ok) process.exitCode = 1
}
