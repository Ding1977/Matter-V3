import { DeliveryConnectionError, DeliveryUncertainError } from './delivery-errors.ts'
import type { DeliveryRecipient } from '../domain/types.ts'

/** A transport result reduced to evidence that can be persisted. Nothing here reads an error message or a getter. */
export type DeliveryOutcome =
  | { kind: 'sent' | 'partial'; results: DeliveryRecipient[] }
  | { kind: 'failed'; code: string; message: string; results: DeliveryRecipient[] }
  | { kind: 'unknown'; reason: string; evidence: boolean; results: DeliveryRecipient[] }
  | { kind: 'unexpected'; error: unknown }

const CONNECTION_CODES: ReadonlySet<unknown> = new Set(['network', 'authentication', 'connection', 'rejected', 'rate_limited'])
/** Only these failures are safe to retry automatically; a temporary connection refusal is deliberately not one. */
export function retryableDeliveryCode(code: string | null): boolean {
  return code === 'network' || code === 'authentication'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  try {
    const proto = Object.getPrototypeOf(value)
    return proto === Object.prototype || proto === null
  } catch { return false }
}

/** Read own data fields only. Throwing proxies, inherited getters and extra fields are not trustworthy receipts. */
function ownData(value: object, keys: readonly string[]): unknown[] | undefined {
  try {
    const names = Reflect.ownKeys(value)
    if (names.length !== keys.length || names.some(name => typeof name !== 'string' || !keys.includes(name))) return undefined
    const out: unknown[] = []
    for (const key of keys) {
      const desc = Object.getOwnPropertyDescriptor(value, key)
      if (!desc || !('value' in desc) || !desc.enumerable) return undefined
      out.push(desc.value)
    }
    return out
  } catch { return undefined }
}

function strings(value: unknown): string[] | undefined {
  try {
    if (!Array.isArray(value)) return undefined
    const keys = Reflect.ownKeys(value)
    const length = Object.getOwnPropertyDescriptor(value, 'length')?.value
    if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0 || length > 10000) return undefined
    if (keys.length !== length + 1 || !keys.every(key => key === 'length' || typeof key === 'string' && /^(0|[1-9][0-9]*)$/.test(key) && Number(key) < length)) return undefined
    const out: string[] = []
    for (let i = 0; i < length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(value, String(i))
      if (!desc || !('value' in desc) || desc.enumerable !== true || typeof desc.value !== 'string') return undefined
      out.push(desc.value)
    }
    return out
  } catch { return undefined }
}

function canonicalUnique(subset: string[], frozen: string[]): string[] | undefined {
  const wanted = new Set(frozen)
  const seen = new Set<string>()
  let previous = -1
  for (const address of subset) {
    if (!wanted.has(address) || seen.has(address)) return undefined
    const index = frozen.indexOf(address)
    if (index <= previous) return undefined
    previous = index
    seen.add(address)
  }
  return frozen.filter(address => seen.has(address))
}

function placeholder(frozen: string[], status: 'uncertain' | 'not_sent'): DeliveryRecipient[] {
  return frozen.map(address => ({ address, status }))
}

function validFrozen(frozen: unknown): frozen is string[] {
  const values = strings(frozen)
  return values !== undefined && values.length > 0 && new Set(values).size === values.length
}

/** The promise resolved, so only an exact partition of the frozen envelope is evidence. */
export function outcomeFromReceipt(frozenInput: unknown, receiptInput: unknown): DeliveryOutcome {
  if (!validFrozen(frozenInput)) return { kind: 'unknown', reason: 'invalid_envelope', evidence: false, results: [] }
  const frozen: string[] = frozenInput
  const fields = isRecord(receiptInput) ? ownData(receiptInput, ['accepted', 'rejected']) : undefined
  const accepted = fields ? strings(fields[0]) : undefined
  const rejected = fields ? strings(fields[1]) : undefined
  if (!accepted || !rejected || accepted.length === 0) return { kind: 'unknown', reason: 'invalid_receipt', evidence: false, results: placeholder(frozen, 'uncertain') }
  const a = canonicalUnique(accepted, frozen)
  const r = canonicalUnique(rejected, frozen)
  const overlap = a?.some(address => r?.includes(address)) ?? true
  if (!a || !r || overlap || a.length + r.length !== frozen.length || new Set(accepted).size !== accepted.length || new Set(rejected).size !== rejected.length) return { kind: 'unknown', reason: 'invalid_receipt', evidence: false, results: placeholder(frozen, 'uncertain') }
  // A resolved promise with no accepted recipient contradicts the transport contract: do not turn it into a proven refusal.
  if (a.length === 0) return { kind: 'unknown', reason: 'invalid_receipt', evidence: false, results: placeholder(frozen, 'uncertain') }
  const results = frozen.map(address => ({ address, status: accepted.includes(address) ? 'accepted' as const : 'rejected' as const }))
  return { kind: r.length ? 'partial' : 'sent', results }
}

/** Only genuine library errors with safe, documented fields are classified; arbitrary objects and errors are defects. */
export function outcomeFromError(frozenInput: unknown, error: unknown): DeliveryOutcome {
  const frozen = validFrozen(frozenInput) ? frozenInput : []
  if (error instanceof DeliveryUncertainError) {
    if (!frozen.length) return { kind: 'unknown', reason: 'invalid_envelope', evidence: false, results: [] }
    const raw = Object.getOwnPropertyDescriptor(error, 'rejected')
    const rawValue = raw && 'value' in raw ? raw.value : undefined
    // An absent property means no refusal preceded the ambiguity. An explicitly empty list is malformed evidence.
    const values = raw === undefined ? [] : rawValue === undefined ? undefined : strings(rawValue)
    if (!values || new Set(values).size !== values.length) return { kind: 'unknown', reason: 'uncertain', evidence: false, results: placeholder(frozen, 'uncertain') }
    const onlyRejected = canonicalUnique(values, frozen)
    const valid = onlyRejected !== undefined && onlyRejected.length > 0 && onlyRejected.length < frozen.length
    if (!valid) return { kind: 'unknown', reason: 'uncertain', evidence: false, results: placeholder(frozen, 'uncertain') }
    const refused = new Set(onlyRejected)
    return { kind: 'unknown', reason: 'uncertain', evidence: true, results: frozen.map(address => ({ address, status: refused.has(address) ? 'rejected' as const : 'uncertain' as const })) }
  }
  if (error instanceof DeliveryConnectionError) {
    if (!frozen.length) return { kind: 'unknown', reason: 'invalid_envelope', evidence: false, results: [] }
    const code = Object.getOwnPropertyDescriptor(error, 'code')
    if (!code || !('value' in code) || !CONNECTION_CODES.has(code.value)) return { kind: 'unexpected', error }
    const failureCode = code.value as string
    const rawReceipt = Object.getOwnPropertyDescriptor(error, 'receipt')
    const receipt = rawReceipt && 'value' in rawReceipt ? rawReceipt.value : undefined
    if (receipt === undefined) {
      if (failureCode === 'rejected') {
        // A refusal assertion without the explicit recipient list is not complete evidence.
        return { kind: 'unknown', reason: 'missing_receipt', evidence: false, results: placeholder(frozen, 'uncertain') }
      }
      return { kind: 'failed', code: failureCode, message: failureMessage(failureCode), results: placeholder(frozen, 'not_sent') }
    }
    const fields = isRecord(receipt) ? ownData(receipt, ['accepted', 'rejected']) : undefined
    const accepted = fields ? strings(fields[0]) : undefined
    const rejected = fields ? strings(fields[1]) : undefined
    if (failureCode !== 'rejected' || !accepted || accepted.length !== 0 || !rejected || rejected.length !== frozen.length) return { kind: 'unknown', reason: 'invalid_receipt', evidence: false, results: placeholder(frozen, 'uncertain') }
    const canonical = canonicalUnique(rejected, frozen)
    if (!canonical || canonical.length !== frozen.length || rejected.length !== frozen.length) return { kind: 'unknown', reason: 'invalid_receipt', evidence: false, results: placeholder(frozen, 'uncertain') }
    const rejectedPlaceholders: DeliveryRecipient[] = frozen.map(address => ({ address, status: 'rejected' }))
    return { kind: 'failed', code: failureCode, message: failureMessage(failureCode), results: rejectedPlaceholders }
  }
  return { kind: 'unexpected', error }
}

/** Validates the stored terminal partition before exposing it as evidence. Legacy or corrupted rows yield no results. */
export function validatedStoredEvidence(status: string, frozen: string[], raw: string, source: unknown, version: unknown): DeliveryRecipient[] {
  if (version !== 1 || !validFrozen(frozen)) return []
  const addresses: string[] = frozen
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return [] }
  try {
    if (!Array.isArray(parsed) || Reflect.ownKeys(parsed).length !== parsed.length + 1 || parsed.length !== frozen.length) return []
    const results: DeliveryRecipient[] = []
    for (let i = 0; i < frozen.length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(parsed, String(i))
      if (!desc || !('value' in desc) || !desc.enumerable) return []
      const entry: unknown = desc.value
      const fields = isRecord(entry) ? ownData(entry, ['address', 'status']) : undefined
      const address = addresses[i] as string
      if (!fields || fields[0] !== address || typeof fields[1] !== 'string') return []
      results.push({ address, status: fields[1] as DeliveryRecipient['status'] })
    }
    const statuses = results.map(r => r.status)
    const all = (s: string) => statuses.every(x => x === s)
    const acceptable = source === 'owner' ? (status === 'sent' || status === 'failed' || status === 'partial') && all('uncertain')
      : source === 'smtp' ? (status === 'sent' ? all('accepted')
        : status === 'partial' ? statuses.includes('accepted') && statuses.includes('rejected') && statuses.every(s => s === 'accepted' || s === 'rejected')
          : status === 'failed' ? all('rejected') || all('not_sent')
            : status === 'unknown' ? (all('uncertain') || (statuses.includes('uncertain') && statuses.every(s => s === 'uncertain' || s === 'rejected')))
              : false)
      : false
    return acceptable ? results : []
  } catch { return [] }
}

export function failureMessage(code: string): string {
  switch (code) {
    case 'authentication': return 'The mail server rejected the login or authorization code.'
    case 'rejected': return 'The mail server rejected the sender or recipient.'
    case 'network': return 'The mail server could not be reached. Nothing was sent.'
    case 'connection': return 'The SMTP connection failed before the message was sent.'
    case 'rate_limited': return 'The mail server asked us to slow down. Nothing was sent.'
    default: return 'Delivery may or may not have occurred. Check Sent before trying again.'
  }
}
