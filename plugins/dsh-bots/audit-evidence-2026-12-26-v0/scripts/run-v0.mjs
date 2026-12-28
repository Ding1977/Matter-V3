/**
 * Reproducible isolated V0 runner for the Matter Bots DSH-native foundation check.
 *
 * Uses only a temporary HOME, DSH_HOME, Web profile, working directories and
 * loopback fake Matter fixture; never touches the real ~/.dsh profiles, never
 * calls the LLM gateway, never contacts a real Matter deployment for writes.
 * The only real network probe is a read-only GET /healthz and an unauthenticated
 * GET/POST status check against matter-server (no token, no writes).
 */
import { spawn, spawnSync } from 'node:child_process'
import { zstdDecompressSync } from 'node:zlib'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const EVID = resolve(SCRIPTS, '..')
const DSH = process.env['V0_DSH_BIN'] ?? '/Users/dylan/AItools/apps/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
const REAL_MATTER = process.env['V0_REAL_MATTER'] ?? 'http://192.168.3.153:3211'
const PROBE_TEMPLATE = join(SCRIPTS, 'probe-plugin.mjs')
const FIXTURE_SCRIPT = join(SCRIPTS, 'v6-matter-fixture.mjs')
const UI_SCRIPT = join(SCRIPTS, 'ui-check.cjs')

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'v0-probe-')))
const HOME = join(ROOT, 'home')
const DSH_HOME = join(ROOT, 'dsh-home')
const WB = join(ROOT, 'wsA')
const WC = join(ROOT, 'wsB')
const SHOTS = join(ROOT, 'shots')
for (const dir of [HOME, DSH_HOME, WB, WC, SHOTS]) mkdirSync(dir, { recursive: true })
const PROFILE = join(DSH_HOME, 'profiles', 'v0probe')
const PROBE_DIR = join(PROFILE, 'node_modules', '@v0', 'probe')

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const redact = text => text.replace(/token=[^\s&'"]+/g, 'token=<redacted>')

function baseEnv(extra = {}) {
  const env = { PATH: process.env.PATH ?? '', HOME, DSH_HOME, ...extra }
  if (process.env.LANG) env.LANG = process.env.LANG
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR
  return env
}

function runDsh(args, extraEnv = {}) {
  const result = spawnSync(DSH, args, { env: baseEnv(extraEnv), encoding: 'utf8', timeout: 120_000 })
  if (result.status !== 0) {
    throw new Error(`dsh ${args.join(' ')} failed (${result.status}): ${redact(result.stderr).slice(-2000)}`)
  }
  return result.stdout
}

async function waitFor(predicate, timeoutMs, label) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = await predicate()
    if (value) return value
    await sleep(100)
  }
  throw new Error(`timed out waiting for ${label}`)
}

async function startWeb(label, patchPath, extraEnv = {}) {
  const args = ['--profile', 'v0probe']
  if (patchPath) args.push('--patch', patchPath)
  args.push('--no-open', '--port', '0')
  const child = spawn(DSH, args, { env: baseEnv(extraEnv), stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  const capture = chunk => { log += chunk.toString('utf8') }
  child.stdout.on('data', capture)
  child.stderr.on('data', capture)
  let exited = false
  child.once('exit', () => { exited = true })
  const url = await waitFor(() => {
    if (exited) throw new Error(`dsh web ${label} exited early: ${redact(log).slice(-2000)}`)
    const match = log.match(/http:\/\/127\.0\.0\.1:(\d+)\/\?token=([^\s]+)/)
    return match ? match[0] : null
  }, 90_000, `dsh web ${label} url`)
  const parsed = new URL(url)
  const base = `http://127.0.0.1:${parsed.port}`
  const token = parsed.searchParams.get('token')
  const login = await fetch(`${base}/?token=${encodeURIComponent(token)}`, { redirect: 'manual' })
  const setCookies = login.headers.getSetCookie?.() ?? [login.headers.get('set-cookie') ?? '']
  const cookie = setCookies.map(value => value.split(';')[0]).filter(Boolean).join('; ')
  if (!cookie) throw new Error(`login failed for ${label}: HTTP ${login.status}`)
  let seq = 0
  const rpc = async (endpoint, args = {}) => {
    const rpcId = `v0-${label}-${++seq}`
    const response = await fetch(`${base}/api/${endpoint}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ type: 'client-request', rpcId, method: endpoint, payload: { args } }),
    })
    const text = await response.text()
    let parsedBody
    try { parsedBody = JSON.parse(text) } catch { parsedBody = text }
    if (!response.ok || parsedBody?.type !== 'server-response' || parsedBody.result?.ok !== true) {
      throw new Error(`${label} rpc ${endpoint} failed: HTTP ${response.status} ${redact(JSON.stringify(parsedBody)).slice(0, 1000)}`)
    }
    return parsedBody.result.value
  }
  const stop = async () => {
    if (!exited) {
      child.kill('SIGTERM')
      const deadline = Date.now() + 5000
      while (!exited && Date.now() < deadline) await sleep(100)
      if (!exited) child.kill('SIGKILL')
    }
    return redact(log)
  }
  return { base, token, cookie, rpc, stop, log: () => redact(log), exited: () => exited }
}

async function waitForJsonFile(path, timeoutMs, label) {
  return waitFor(() => {
    if (!existsSync(path)) return null
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8'))
      if (parsed && (parsed.finishedAt || parsed.error)) return parsed
      return null
    } catch { return null }
  }, timeoutMs, label)
}

function decodeSessionLog(file) {
  const viaCli = spawnSync('zstd', ['-dc', file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (viaCli.status === 0 && viaCli.stdout) return viaCli.stdout
  // Fallback: frame-by-frame decompression with node:zlib.
  const buf = readFileSync(file)
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
  const offsets = []
  for (let index = 0; index <= buf.length - 4; index += 1) {
    if (buf[index] === magic[0] && buf[index + 1] === magic[1] && buf[index + 2] === magic[2] && buf[index + 3] === magic[3]) offsets.push(index)
  }
  let out = ''
  for (let k = 0; k < offsets.length; k += 1) {
    const end = k + 1 < offsets.length ? offsets[k + 1] : buf.length
    out += zstdDecompressSync(buf.subarray(offsets[k], end)).toString('utf8')
  }
  return out
}

function summarizeLog(text) {
  const lines = text.split('\n').filter(Boolean)
  const header = JSON.parse(lines[0])
  const events = lines.slice(1).map(line => { try { return JSON.parse(line) } catch { return null } }).filter(Boolean)
  const counts = {}
  for (const event of events) counts[event.type] = (counts[event.type] ?? 0) + 1
  const agentMessages = events
    .filter(event => event.type === 'user/message' && event.data?.source?.kind === 'agent-message')
    .map(event => ({ seq: event.seq, id: event.data.id, source: event.data.source, texts: (event.data.content ?? []).map(block => block.text) }))
  const channelMessages = events
    .filter(event => event.type === 'user/message' && event.data?.source?.kind === 'v0-matter-channel-event')
    .map(event => ({ seq: event.seq, id: event.data.id, source: event.data.source, texts: (event.data.content ?? []).map(block => block.text) }))
  const turns = events.filter(event => event.type === 'turn/end').map(event => ({ seq: event.seq, turn: event.data?.turn, reason: event.data?.reason }))
  return { header, counts, agentMessages, channelMessages, turns, totalEvents: events.length }
}

function copyInto(rel) {
  const target = join(EVID, rel)
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(join(ROOT, rel), target)
}

const report = { startedAt: new Date().toISOString(), root: ROOT, steps: {}, checks: {} }
let web = null
let fixture = null
let failure = null

try {
  // ── Profile seed (isolated template copy) ─────────────────────────────────
  const defaultConfig = runDsh(['--profile', 'v0probe', '--from-default-profile', 'web', '--dump-config'])
  writeFileSync(join(ROOT, 'config-default.txt'), defaultConfig)

  const profilePatch = [
    '- id: tool-session-control',
    '  disabled: false',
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
    '- id: ui-settings-general',
    '  name: "@deepseek-ai/dsh-client-ui-settings-general"',
    '  config:',
    '    welcomeNoticeVersion: 2026-09-28.1',
    '',
  ].join('\n')
  writeFileSync(join(PROFILE, 'cordis.patch.yml'), profilePatch)
  const configV0 = runDsh(['--profile', 'v0probe', '--dump-config'])
  writeFileSync(join(ROOT, 'config-v0.txt'), configV0)

  // Probe plugin copied into the disposable profile's node_modules.
  mkdirSync(PROBE_DIR, { recursive: true })
  copyFileSync(PROBE_TEMPLATE, join(PROBE_DIR, 'index.js'))
  writeFileSync(join(PROBE_DIR, 'package.json'), JSON.stringify({ name: '@v0/probe', version: '0.0.0', private: true, type: 'module', main: 'index.js', exports: './index.js' }))

  const overlays = {
    'overlay-v4.yml': [
      '- id: tool-session-control',
      '  disabled: true',
      '- id: agent-default-model',
      '  config:',
      '    provider: v0-fixture',
      '    model: v0-fixture-model',
      '- insert:',
      '    - id: v0-probe',
      '      name: \'@v0/probe\'',
      '',
    ].join('\n'),
    'overlay-v5.yml': [
      '- id: agent-default-model',
      '  config:',
      '    provider: v0-fixture',
      '    model: v0-fixture-model',
      '- insert:',
      '    - id: v0-probe',
      '      name: \'@v0/probe\'',
      '',
    ].join('\n'),
    'overlay-v6.yml': [
      '- id: tool-session-control',
      '  disabled: true',
      '- id: agent-default-model',
      '  config:',
      '    provider: v0-fixture',
      '    model: v0-fixture-model',
      '- insert:',
      '    - id: v0-probe',
      '      name: \'@v0/probe\'',
      '',
    ].join('\n'),
  }
  for (const [name, text] of Object.entries(overlays)) writeFileSync(join(ROOT, name), text)

  // ── V1: new preset visible + two independent top-level sessions ───────────
  web = await startWeb('v1')
  const presets = await web.rpc('agentPresets/list', {})
  writeFileSync(join(ROOT, 'presets-list.json'), JSON.stringify(presets, null, 2) + '\n')
  const probeBot = (presets.presets ?? []).find(preset => preset.id === 'probe-bot')
  if (!probeBot || probeBot.broken) throw new Error(`preset probe-bot missing or broken: ${JSON.stringify(probeBot)}`)

  const createA = await web.rpc('session/create', { request: { cwd: WB, agentPreset: 'probe-bot' } })
  const createB = await web.rpc('session/create', { request: { cwd: WC, agentPreset: 'standard' } })
  writeFileSync(join(ROOT, 'createA.json'), JSON.stringify(createA, null, 2) + '\n')
  writeFileSync(join(ROOT, 'createB.json'), JSON.stringify(createB, null, 2) + '\n')
  const sessionA = createA.sessionId
  const sessionB = createB.sessionId
  if (createA.agentPreset !== 'probe-bot') throw new Error(`A preset mismatch: ${JSON.stringify(createA)}`)
  if (createB.agentPreset !== 'standard') throw new Error(`B preset mismatch: ${JSON.stringify(createB)}`)

  const sessionList = await web.rpc('session/list', { _request: {} })
  writeFileSync(join(ROOT, 'session-list-1.json'), JSON.stringify(sessionList, null, 2) + '\n')
  const rowA = (sessionList.items ?? []).find(item => item.sessionId === sessionA)
  const rowB = (sessionList.items ?? []).find(item => item.sessionId === sessionB)
  if (!rowA || !rowB) throw new Error('session list missing A or B')

  // UI check against the same isolated instance (preset selector shows Probe Bot).
  const ui = spawnSync('node', [UI_SCRIPT], {
    env: { ...process.env, V0_URL: `http://127.0.0.1:${new URL(web.base).port}/?token=${encodeURIComponent(web.token)}`, V0_OUT_DIR: SHOTS, V0_UI_OUT: join(ROOT, 'ui-check.json') },
    encoding: 'utf8', timeout: 90_000,
  })
  writeFileSync(join(ROOT, 'ui-check.txt'), (ui.stdout ?? '') + (ui.stderr ? `\nSTDERR:\n${ui.stderr}` : ''))
  const uiResult = existsSync(join(ROOT, 'ui-check.json')) ? JSON.parse(readFileSync(join(ROOT, 'ui-check.json'), 'utf8')) : { error: 'missing ui-check.json' }
  const v1Log = await web.stop()
  web = null
  writeFileSync(join(ROOT, 'web-v1.log'), v1Log)

  report.steps.v1 = {
    presets: presets.presets,
    probeBot,
    createA,
    createB,
    sessionA,
    sessionB,
    rowA,
    rowB,
    ui: {
      welcomeClicked: uiResult.welcomeClicked,
      presetClicked: uiResult.presetClicked,
      presetButtonText: uiResult.presetButtonText,
      menuItems: uiResult.menuItems,
      probeBotVisibleInMenu: uiResult.probeBotVisibleInMenu,
      consoleMessages: uiResult.consoleMessages,
    },
  }
  report.checks.v1 = {
    presetListed: Boolean(probeBot) && !probeBot.broken,
    sessionACreatedWithProbeBot: createA.agentPreset === 'probe-bot' && rowA.projections?.values?.agentPreset === 'probe-bot',
    sessionBCreatedWithStandard: createB.agentPreset === 'standard' && rowB.projections?.values?.agentPreset === 'standard',
    differentCwd: rowA.cwd === WB && rowB.cwd === WC && rowA.cwd !== rowB.cwd,
    topLevelNotSubagent: rowA.projections?.values?.subagent === null && rowB.projections?.values?.subagent === null,
    uiPresetMenuShowsProbeBot: uiResult.probeBotVisibleInMenu === true,
  }

  // ── V4: Host-internal delivery path (fixture model, tool row disabled) ────
  web = await startWeb('v4', join(ROOT, 'overlay-v4.yml'), {
    V0_PROBE_OUT: join(ROOT, 'v4-out.json'),
    V0_PROBE_MODE: 'internal',
    V0_SESSION_A: sessionA,
    V0_SESSION_B: sessionB,
  })
  // Wait for both server readiness and probe output.
  await waitForJsonFile(join(ROOT, 'v4-out.json'), 90_000, 'v4 output')
  const v4 = JSON.parse(readFileSync(join(ROOT, 'v4-out.json'), 'utf8'))
  if (v4.error) throw new Error(`v4 probe error: ${JSON.stringify(v4.error)}`)
  const v4Log = await web.stop()
  web = null
  writeFileSync(join(ROOT, 'web-v4.log'), v4Log)
  writeFileSync(join(ROOT, 'config-v4.txt'), runDsh(['--profile', 'v0probe', '--patch', join(ROOT, 'overlay-v4.yml'), '--dump-config']))

  const idleUserMessage = v4.idleWake.newEvents.find(event => event.type === 'user/message' && event.id === v4.idleWake.messageId)
  const steerBeforeRelease = v4.runningSteer.steerInboxBeforeRelease.length > 0
  const queuedBeforeRelease = v4.runningFollowup.queuedInboxBeforeRelease.length > 0
  report.steps.v4 = {
    toolRowEnabled: v4.toolRowEnabled,
    toolsForA: v4.toolsForA.map(tool => tool.name),
    toolsForB: v4.toolsForB.map(tool => tool.name),
    headers: v4.headers,
    idleWake: {
      messageId: v4.idleWake.messageId,
      flush: v4.idleWake.flush,
      statusTransitions: v4.idleWake.statusTransitions,
      eventTypes: v4.idleWake.newEvents.map(event => event.type),
      userMessage: idleUserMessage,
      agentMessages: v4.idleWake.agentMessages,
      adapterCalls: v4.idleWake.adapterCalls,
    },
    runningSteer: {
      messageId: v4.runningSteer.steerMessageId,
      flush: v4.runningSteer.flush,
      statusTransitions: v4.runningSteer.statusTransitions,
      steerInboxWhileRunning: v4.runningSteer.steerInboxBeforeRelease,
      userMessageWhileRunning: v4.runningSteer.steerUserMessageBeforeRelease,
      afterRelease: v4.runningSteer.afterRelease.filter(event => ['agent/inbox/spliced', 'turn/start', 'step/start', 'user/message', 'turn/end'].includes(event.type)),
      adapterCalls: v4.runningSteer.adapterCalls,
    },
    runningFollowup: {
      queuedMessageId: v4.runningFollowup.queuedMessageId,
      flush: v4.runningFollowup.flush,
      statusTransitions: v4.runningFollowup.statusTransitions,
      queuedInboxWhileRunning: v4.runningFollowup.queuedInboxBeforeRelease,
      queuedUserMessageWhileRunning: v4.runningFollowup.queuedUserMessageBeforeRelease,
      afterRelease: v4.runningFollowup.afterRelease.filter(event => ['agent/inbox/spliced', 'turn/start', 'step/start', 'user/message', 'turn/end'].includes(event.type)),
      adapterCalls: v4.runningFollowup.adapterCalls,
    },
  }
  report.checks.v4 = {
    toolRowDisabled: v4.toolRowEnabled === false && !v4.toolsForA.some(tool => tool.name === 'session_send_message'),
    presetInHeaders: v4.headers.A.agentPreset === 'probe-bot' && v4.headers.B.agentPreset === 'standard',
    idleWakeDelivered: Boolean(idleUserMessage) && v4.idleWake.flush === true && idleUserMessage.source?.kind === 'agent-message' && idleUserMessage.source?.senderSessionId === sessionA,
    idleWakeWokeTurn: v4.idleWake.statusTransitions.includes('running') && v4.idleWake.statusTransitions.includes('idle') && v4.idleWake.newEvents.some(event => event.type === 'turn/start') && v4.idleWake.newEvents.some(event => event.type === 'turn/end'),
    runningSteerAtNextStep: steerBeforeRelease && v4.runningSteer.steerUserMessageBeforeRelease.length === 0 && v4.runningSteer.afterRelease.some(event => event.type === 'user/message' && event.texts?.[1] === 'V0-V4 steer at next boundary'),
    runningFollowupNextTurn: queuedBeforeRelease && v4.runningFollowup.queuedUserMessageBeforeRelease.length === 0 && v4.runningFollowup.afterRelease.some(event => event.type === 'user/message' && event.texts?.[1] === 'V0-V4 followup queued for next turn'),
  }

  // ── V5: persistence + failure boundaries ──────────────────────────────────
  web = await startWeb('v5', join(ROOT, 'overlay-v5.yml'), {
    V0_PROBE_OUT: join(ROOT, 'v5-out.json'),
    V0_PROBE_MODE: 'boundaries',
    V0_SESSION_A: sessionA,
    V0_SESSION_B: sessionB,
  })
  await waitForJsonFile(join(ROOT, 'v5-out.json'), 120_000, 'v5 output')
  const v5 = JSON.parse(readFileSync(join(ROOT, 'v5-out.json'), 'utf8'))
  if (v5.error) throw new Error(`v5 probe error: ${JSON.stringify(v5.error)}`)
  const v5Log = await web.stop()
  web = null
  writeFileSync(join(ROOT, 'web-v5.log'), v5Log)

  const deliveryUserMessage = v5.toolDelivery.newEvents.find(event => event.type === 'user/message' && event.source?.kind === 'agent-message')
  report.steps.v5 = {
    restart: {
      headers: v5.restart.headers,
      agentPresets: v5.restart.agentPresets,
      A: { status: v5.restart.A.status, eventTypes: v5.restart.A.events.map(event => event.type), agentMessages: v5.restart.A.agentMessages },
      B: { status: v5.restart.B.status, eventTypes: v5.restart.B.events.map(event => event.type), agentMessages: v5.restart.B.agentMessages },
      archivedSessionIds: v5.restart.archivedSessionIds,
    },
    tools: { A: v5.tools.A.map(tool => tool.name), B: v5.tools.B.map(tool => tool.name), sessionSendMessage: v5.tools.sessionSendMessage },
    toolRow: v5.toolRow,
    selfTarget: v5.selfTarget,
    selfTargetBEventsUnchanged: v5.selfTargetBEventsUnchanged,
    blankMessage: v5.blankMessage,
    toolDelivery: {
      result: v5.toolDelivery.result,
      flush: v5.toolDelivery.flush,
      userMessage: deliveryUserMessage,
      adapterCalls: v5.toolDelivery.adapterCalls,
      statusTransitions: v5.toolDelivery.statusTransitions,
    },
    noAutoReplyFromB: v5.noAutoReplyFromB,
    rapidSends: v5.rapidSends,
    archiveTarget: v5.archiveTarget,
    subagentTarget: {
      childId: v5.subagentTarget.childId,
      childHeader: v5.subagentTarget.childHeader,
      result: v5.subagentTarget.result,
      childEventsUnchanged: v5.subagentTarget.childEventsUnchanged,
    },
    cancelBeforeAcceptance: v5.cancelBeforeAcceptance,
    cancelDuringAcceptance: { result: v5.cancelDuringAcceptance.result, deliveredCount: v5.cancelDuringAcceptance.delivered.length, delivered: v5.cancelDuringAcceptance.delivered },
    cancelRunningTurn: v5.cancelRunningTurn,
    finalFlush: v5.finalFlush,
    finalBAgentMessages: v5.finalB.agentMessages,
  }
  const toolReceipt = v5.toolDelivery.result.value?.message_id
  report.checks.v5 = {
    restartPreservedSessions: v5.restart.headers.A.id === sessionA && v5.restart.headers.B.id === sessionB && v5.restart.A.agentMessages.length === 0 && v5.restart.B.agentMessages.length === 5,
    toolVisibleInBothAfterRestart: v5.tools.A.some(tool => tool.name === 'session_send_message') && v5.tools.B.some(tool => tool.name === 'session_send_message'),
    selfTargetRejected: v5.selfTarget.isError === true && v5.selfTarget.error?.info?.code === 'SESSION_MESSAGE_SELF' && v5.selfTargetBEventsUnchanged === true,
    blankMessageRejected: v5.blankMessage.isError === true && v5.blankMessage.error?.info?.code === 'INVALID_ARGS',
    toolDeliveryReceiptAndLog: v5.toolDelivery.result.isError === false && typeof toolReceipt === 'string' && v5.toolDelivery.flush === true && deliveryUserMessage?.id === toolReceipt && deliveryUserMessage?.source?.senderSessionId === sessionA,
    noAutomaticReply: v5.noAutoReplyFromB === true,
    rapidSendsNoRateLimit: v5.rapidSends.receipts.every(receipt => receipt.isError === false) && v5.rapidSends.newUserEventCount === 3,
    archivedTargetRejectedAndStaysArchived: v5.archiveTarget.first.isError === true && v5.archiveTarget.first.error?.info?.code === 'SESSION_MESSAGE_ARCHIVED' && v5.archiveTarget.second.error?.info?.code === 'SESSION_MESSAGE_ARCHIVED' && v5.archiveTarget.bStillArchived === true && v5.archiveTarget.bEventsUnchanged === true,
    subagentTargetUnavailable: v5.subagentTarget.result.isError === true && v5.subagentTarget.result.error?.info?.code === 'SESSION_MESSAGE_SUBAGENT_OWNED' && v5.subagentTarget.childEventsUnchanged === true,
    cancelBeforeAcceptanceNoDelivery: v5.cancelBeforeAcceptance.result.isError === true && v5.cancelBeforeAcceptance.result.error?.info?.code === 'ABORTED_BEFORE_DISPATCH' && v5.cancelBeforeAcceptance.bEventsUnchanged === true,
    cancelAfterAcceptanceNotRetracted: v5.cancelDuringAcceptance.result.isError === true && v5.cancelDuringAcceptance.delivered.length === 1,
    cancelRunningKeepsMessage: v5.cancelRunningTurn.cancelReturn?.accepted === true && v5.cancelRunningTurn.messageStillLogged === true,
    noBuiltInReplyOrWait: v5.noAutoReplyFromB === true && v5.finalFlush.A === true && v5.finalFlush.B === true,
  }

  // ── V6: Matter Agent Channel (isolated fake Matter, then Bot Home events) ──
  const fakeRun = spawnSync('node', [FIXTURE_SCRIPT], {
    env: { ...process.env, V0_FAKE_MATTER_OUT: join(ROOT, 'v6-fake.json') },
    encoding: 'utf8', timeout: 90_000,
  })
  writeFileSync(join(ROOT, 'v6-fake.log'), (fakeRun.stdout ?? '') + (fakeRun.stderr ?? ''))
  const v6Fake = JSON.parse(readFileSync(join(ROOT, 'v6-fake.json'), 'utf8'))
  if (v6Fake.ok !== true) throw new Error(`v6 fake fixture failed: ${JSON.stringify(v6Fake.assertions ?? v6Fake.error)}`)

  const infoPath = join(ROOT, 'matter-info.json')
  fixture = spawn('node', [FIXTURE_SCRIPT], {
    env: { ...process.env, V0_FAKE_MATTER_MODE: 'serve', V0_FAKE_MATTER_INFO: infoPath },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let fixtureLog2 = ''
  fixture.stdout.on('data', chunk => { fixtureLog2 += chunk.toString('utf8') })
  fixture.stderr.on('data', chunk => { fixtureLog2 += chunk.toString('utf8') })
  await waitFor(() => existsSync(infoPath) && readFileSync(infoPath, 'utf8').includes('baseUrl'), 15_000, 'fake matter info')

  web = await startWeb('v6', join(ROOT, 'overlay-v6.yml'), {
    V0_PROBE_OUT: join(ROOT, 'v6-host.json'),
    V0_PROBE_MODE: 'v6',
    V0_SESSION_A: sessionA,
    V0_MATTER_INFO: infoPath,
  })
  await waitForJsonFile(join(ROOT, 'v6-host.json'), 120_000, 'v6 host output')
  const v6 = JSON.parse(readFileSync(join(ROOT, 'v6-host.json'), 'utf8'))
  if (v6.error) throw new Error(`v6 host probe error: ${JSON.stringify(v6.error)}`)
  const v6Log = await web.stop()
  web = null
  fixture.kill('SIGTERM')
  await sleep(300)
  fixture = null
  writeFileSync(join(ROOT, 'web-v6.log'), v6Log + fixtureLog2)

  const sseTypes = v6.sseEvents.map(event => event.type)
  report.steps.v6 = {
    fake: {
      assertions: v6Fake.assertions,
      postMessage: v6Fake.postMessage,
      requestHandoff: v6Fake.requestHandoff,
      workerAccept: v6Fake.workerAccept,
      workerApproval: v6Fake.workerApproval,
      workerComplete: v6Fake.workerComplete,
      getHandoff: v6Fake.getHandoff,
      sseEvents: v6Fake.sseEvents,
    },
    host: {
      sseStatus: v6.sseStatus,
      postMessage: v6.postMessage,
      requestHandoff: v6.requestHandoff,
      workerApproval: v6.workerApproval,
      workerComplete: v6.workerComplete,
      getHandoff: v6.getHandoff,
      readAfterResultMessages: v6.readAfterResult.messages,
      detail: { handoffs: v6.detail.result.handoffs, usage: v6.detail.result.usage, approvals: v6.detail.result.approvals },
      sseEvents: v6.sseEvents,
      botHome: {
        flush: v6.botHome.flush,
        statusTransitions: v6.botHome.statusTransitions,
        deliveredCount: v6.botHome.delivered.length,
        channelUserMessages: v6.botHome.channelUserMessages,
        newEventTypes: v6.botHome.newEvents.map(event => event.type),
      },
    },
  }
  report.checks.v6 = {
    fakeFixtureAllPass: Object.values(v6Fake.assertions).every(Boolean),
    hostSseAuthenticated: v6.sseStatus === 200 && sseTypes.includes('channel/message') && sseTypes.includes('handoff/completed'),
    hostBotPostAndRequest: v6.postMessage.senderId === 'BOT-1' && v6.requestHandoff.handoff.requesterId === 'BOT-1' && v6.requestHandoff.handoff.assigneeId === 'USR-worker',
    hostWorkerCompletedAndRead: v6.getHandoff.status === 'completed' && v6.readAfterResult.messages.some(message => message.kind === 'result'),
    hostReadModelUsageApproval: v6.detail.result.usage.some(row => row.tokenUnits === 321 && row.toolCalls === 4) && v6.detail.result.approvals.some(row => row.status === 'pending'),
    hostBotHomeReceivedEvents: v6.botHome.flush === true && v6.botHome.channelUserMessages.length === sseTypes.length && v6.botHome.statusTransitions.includes('running') && v6.botHome.statusTransitions.includes('idle'),
    noBotGroupProtocol: v6.readAfterResult.messages.every(message => ['message', 'request', 'result', 'reply'].includes(message.kind)),
  }

  // ── Persisted session logs (restart durable proof) ────────────────────────
  const sessionsRoot = join(DSH_HOME, 'sessions')
  const sessionDirs = []
  for (const cwdDir of readdirSync(sessionsRoot)) {
    for (const sessionDir of readdirSync(join(sessionsRoot, cwdDir))) {
      sessionDirs.push(join(sessionsRoot, cwdDir, sessionDir))
    }
  }
  const logA = sessionDirs.find(dir => dir.endsWith(sessionA))
  const logB = sessionDirs.find(dir => dir.endsWith(sessionB))
  const fileA = join(logA, readdirSync(logA).find(name => name.endsWith('.zstd')))
  const fileB = join(logB, readdirSync(logB).find(name => name.endsWith('.zstd')))
  const summaryA = summarizeLog(decodeSessionLog(fileA))
  const summaryB = summarizeLog(decodeSessionLog(fileB))
  writeFileSync(join(ROOT, 'session-log-A-summary.json'), JSON.stringify(summaryA, null, 2) + '\n')
  writeFileSync(join(ROOT, 'session-log-B-summary.json'), JSON.stringify(summaryB, null, 2) + '\n')
  report.steps.sessionLogs = { A: summaryA, B: summaryB }
  report.checks.sessionLogs = {
    aHeaderPresetProbeBot: summaryA.header.agentPreset === 'probe-bot',
    bHeaderPresetStandard: summaryB.header.agentPreset === 'standard',
    bHasElevenRelayedMessages: summaryB.agentMessages.length === 11,
    aHasSevenChannelEvents: summaryA.channelMessages.length === 7 && summaryA.channelMessages.every(message => message.source.channelId === 'CHN-9' && message.source.eventType),
    aNoRelayedAgentMessages: summaryA.agentMessages.length === 0,
  }

  // ── Real Matter read-only probe (health + unauthenticated rejection only) ─
  const real = {}
  try {
    const health = await fetch(`${REAL_MATTER}/healthz`, { signal: AbortSignal.timeout(5000) })
    real.healthz = { status: health.status, body: await health.json() }
  } catch (error) { real.healthz = { error: String(error) } }
  try {
    const unauth = await fetch(`${REAL_MATTER}/api/v1/agent-channels`, { signal: AbortSignal.timeout(5000) })
    real.unauthenticatedChannels = { status: unauth.status, body: await unauth.json() }
  } catch (error) { real.unauthenticatedChannels = { error: String(error) } }
  try {
    const mcp = await fetch(`${REAL_MATTER}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), signal: AbortSignal.timeout(5000) })
    real.mcpUnauthenticated = { status: mcp.status, body: await mcp.json().catch(() => null) }
  } catch (error) { real.mcpUnauthenticated = { error: String(error) } }
  real.note = 'Read-only health and unauthenticated rejection probe; no token was read or sent, no channel/message/handoff was written.'
  real.probedAt = new Date().toISOString()
  writeFileSync(join(ROOT, 'real-matter-readonly.json'), JSON.stringify(real, null, 2) + '\n')
  report.steps.realMatter = real

  report.finishedAt = new Date().toISOString()
  report.ok = Object.values(report.checks).every(group => Object.values(group).every(Boolean))
} catch (error) {
  failure = { name: error?.name, message: error?.message, stack: error?.stack, root: ROOT }
  report.ok = false
  report.error = failure
  report.finishedAt = new Date().toISOString()
} finally {
  if (web) { try { const log = await web.stop(); writeFileSync(join(ROOT, 'web-last.log'), log) } catch {} }
  if (fixture && !fixture.killed) { try { fixture.kill('SIGTERM') } catch {} }
  try { writeFileSync(join(ROOT, 'report.json'), JSON.stringify(report, null, 2) + '\n') } catch {}
}

if (failure) {
  console.error('V0 RUN FAILED:', JSON.stringify(failure, null, 2))
  console.error('Temporary root kept for inspection:', ROOT)
  process.exit(1)
}

// ── Copy evidence into the committed evidence directory ─────────────────────
const copyList = [
  'config-default.txt', 'config-v0.txt', 'config-v4.txt',
  'presets-list.json', 'session-list-1.json', 'createA.json', 'createB.json',
  'ui-check.json', 'ui-check.txt',
  'v4-out.json', 'v5-out.json', 'v6-fake.json', 'v6-host.json',
  'session-log-A-summary.json', 'session-log-B-summary.json',
  'web-v1.log', 'web-v4.log', 'web-v5.log', 'web-v6.log',
  'real-matter-readonly.json',
  'overlay-v4.yml', 'overlay-v5.yml', 'overlay-v6.yml',
]
for (const name of copyList) if (existsSync(join(ROOT, name))) copyInto(name)
for (const shot of readdirSync(SHOTS)) copyInto(join('shots', shot))
const snapshotDir = join(EVID, 'profile-snapshot')
mkdirSync(snapshotDir, { recursive: true })
for (const name of ['package.json', 'cordis.yml', 'cordis.patch.yml', 'pnpm-workspace.yaml']) {
  copyFileSync(join(PROFILE, name), join(snapshotDir, name))
}

const lines = []
const push = line => lines.push(line)
push('# V0 isolated verification outputs')
push(`startedAt: ${report.startedAt}`)
push(`finishedAt: ${report.finishedAt}`)
push(`ok: ${report.ok}`)
push(`tempRoot: ${ROOT} (cleaned after evidence copy)`)
push('')
push('## Environment')
push(`DSH binary: ${DSH}`)
push(`real matter-server read-only: ${JSON.stringify(report.steps.realMatter)}`)
push('')
for (const [key, checks] of Object.entries(report.checks)) {
  push(`## ${key} checks`)
  for (const [name, pass] of Object.entries(checks)) push(`- ${pass ? 'PASS' : 'FAIL'} ${name}`)
  push('')
}
push('## V1')
push(JSON.stringify(report.steps.v1, null, 2))
push('')
push('## V4 summary')
push(JSON.stringify(report.steps.v4, null, 2))
push('')
push('## V5 summary')
push(JSON.stringify(report.steps.v5, null, 2))
push('')
push('## V6 summary')
push(JSON.stringify(report.steps.v6, null, 2))
push('')
push('## Session logs')
push(JSON.stringify(report.steps.sessionLogs, null, 2))
push('')
writeFileSync(join(EVID, 'outputs.txt'), lines.join('\n') + '\n')
copyInto('report.json')

// Cleanup temporary isolated environment (never touches real profile).
try { rmSync(ROOT, { recursive: true, force: true }) } catch (error) { console.error('cleanup warning:', String(error)) }

console.log(JSON.stringify({ ok: report.ok, checks: report.checks, evidenceDir: EVID, sessionIds: [report.steps.v1.sessionA, report.steps.v1.sessionB] }, null, 2))
