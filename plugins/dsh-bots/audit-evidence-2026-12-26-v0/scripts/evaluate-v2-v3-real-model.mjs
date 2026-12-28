/**
 * Offline evaluator for v2-v3-real-model.json.
 *
 * Recomputes the V2/V3 assertions from the persisted session-log summaries that
 * run-v2-v3-real-model.mjs captured, without any network or model call. The
 * live run hit a script bug after the model turns and before assigning checks;
 * the runner has since been fixed, and this evaluator records the checks and
 * usage totals derived from the captured logs and gateway usage rows.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const EVID = resolve(SCRIPTS, '..')
const FILE = join(EVID, 'v2-v3-real-model.json')

function parseReceipt(texts) {
  for (const text of texts ?? []) {
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed.message_id === 'string') return parsed.message_id
    } catch { /* not JSON */ }
  }
  return undefined
}

function turnsType(log, type) {
  return (log.turns ?? []).filter(turn => turn.type === type)
}

function completedTurnContaining(log, seq) {
  const starts = turnsType(log, 'turn/start').filter(turn => turn.seq <= seq)
  for (let index = starts.length - 1; index >= 0; index -= 1) {
    const start = starts[index]
    const end = turnsType(log, 'turn/end').find(turn => turn.turn === start.turn && turn.seq >= seq)
    if (end !== undefined) return end.reason?.kind === 'completed'
  }
  return false
}

function findReceipt(log, messageId) {
  const callIds = new Set((log.toolCalls ?? []).filter(call => call.name === 'session_send_message').map(call => call.callId))
  return (log.toolResults ?? []).find(result => result.isError === false && callIds.has(result.callId) && parseReceipt(result.texts) === messageId)
}

const report = JSON.parse(readFileSync(FILE, 'utf8'))
const sessionA = report.sessions?.A
const sessionB = report.sessions?.B
const logA = report.logA
const logB = report.logB

const relayedInB = (logB?.userMessages ?? []).find(message => message.source?.kind === 'agent-message' && message.source?.senderSessionId === sessionA)
const relayedInA = (logA?.userMessages ?? []).find(message => message.source?.kind === 'agent-message' && message.source?.senderSessionId === sessionB)
const marker2 = (relayedInB?.texts ?? []).find(text => text.includes('V0-V2-'))?.match(/V0-V2-\d+/)?.[0]
const marker3 = (relayedInA?.texts ?? []).find(text => text.includes('V0-V3-'))?.match(/V0-V3-\d+/)?.[0]
const receiptA = relayedInB === undefined ? undefined : findReceipt(logA, relayedInB.id)
const receiptB = relayedInA === undefined ? undefined : findReceipt(logB, relayedInA.id)
const agentMessagesInA = (logA?.userMessages ?? []).filter(message => message.source?.kind === 'agent-message')
const agentMessagesInB = (logB?.userMessages ?? []).filter(message => message.source?.kind === 'agent-message')
const prefixFor = senderId => `Session ${senderId} sent a message: `
const usageRows = report.usageRows ?? []
const usageTotals = report.usageTotals ?? {
  inputTokens: usageRows.reduce((sum, row) => sum + (row.inTok ?? 0), 0),
  outputTokens: usageRows.reduce((sum, row) => sum + (row.outTok ?? 0), 0),
  requests: usageRows.length,
  failedRequests: usageRows.filter(row => row.status !== 200 || row.code !== 'ok').length,
}
const maxInputTokens = report.maxInputTokens ?? 120_000

const checks = {
  v2AReceipt: Boolean(receiptA),
  v2BRelayedWithSenderA: Boolean(relayedInB)
    && relayedInB.source?.kind === 'agent-message'
    && relayedInB.source?.form === 'relay'
    && relayedInB.source?.senderSessionId === sessionA
    && relayedInB.texts[0] === prefixFor(sessionA)
    && relayedInB.texts.some(text => text.includes(marker2)),
  v2BStartedTurn: Boolean(relayedInB) && completedTurnContaining(logB, relayedInB.seq),
  v3BReceipt: Boolean(receiptB),
  v3ARelayedWithSenderB: Boolean(relayedInA)
    && relayedInA.source?.kind === 'agent-message'
    && relayedInA.source?.form === 'relay'
    && relayedInA.source?.senderSessionId === sessionB
    && relayedInA.texts[0] === prefixFor(sessionB)
    && relayedInA.texts.some(text => text.includes(marker3)),
  v3AStartedTurn: Boolean(relayedInA) && completedTurnContaining(logA, relayedInA.seq),
  v2BRelayMessageIdMatchesReceipt: Boolean(receiptA) && parseReceipt(receiptA.texts) === relayedInB.id,
  v3ARelayMessageIdMatchesReceipt: Boolean(receiptB) && parseReceipt(receiptB.texts) === relayedInA.id,
  v2BNoDuplicateOrRetry: (logB?.userMessages ?? []).filter(message => message.source?.kind === 'agent-message' && message.texts.some(text => text.includes(marker2))).length === 1,
  v3ANoDuplicateOrRetry: (logA?.userMessages ?? []).filter(message => message.source?.kind === 'agent-message' && message.texts.some(text => text.includes(marker3))).length === 1,
  oneSendPerTurn: (logA?.toolCalls ?? []).filter(call => call.name === 'session_send_message').length === 1
    && (logB?.toolCalls ?? []).filter(call => call.name === 'session_send_message').length === 1,
  noUnexpectedAgentMessages: agentMessagesInB.length === 1 && agentMessagesInA.length === 1
    && agentMessagesInB[0]?.source?.senderSessionId === sessionA
    && agentMessagesInA[0]?.source?.senderSessionId === sessionB,
  withinBudget: usageTotals.inputTokens <= maxInputTokens,
}

report.usageTotals = usageTotals
report.markers = { v2: marker2, v3: marker3 }
report.receiptMessageIds = {
  AReceiptForB: receiptA === undefined ? null : parseReceipt(receiptA.texts),
  BReceiptForA: receiptB === undefined ? null : parseReceipt(receiptB.texts),
  relayedMessageIdInB: relayedInB?.id ?? null,
  relayedMessageIdInA: relayedInA?.id ?? null,
}
report.priorRunnerError = report.error ?? null
delete report.error
report.checks = checks
report.ok = Object.values(checks).every(Boolean)
report.evaluation = {
  mode: 'offline-from-persisted-logs',
  reason: 'live runner reached all turns and captured the persisted logs, then failed its own check assignment on a stale helper name (fixed in run-v2-v3-real-model.mjs); assertions recomputed offline against the captured v4 logs and gateway usage rows without further model calls',
  evaluatedAt: new Date().toISOString(),
  evaluator: 'scripts/evaluate-v2-v3-real-model.mjs',
}
writeFileSync(FILE, JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify({ ok: report.ok, checks, usageTotals }, null, 2))
