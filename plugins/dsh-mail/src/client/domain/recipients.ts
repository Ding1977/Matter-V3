/**
 * Recipient token helpers shared by the compose window and its tests.
 *
 * The validation mirrors the host's pure address parser (same mailbox grammar)
 * so the client shows the same format/too-long distinction before saving, while
 * the host remains the authority on save and send.
 */
import { splitAddressList } from './format.ts'

export type AddressProblem = 'format' | 'too_long'

const ADDRESS = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/
const MAX_EMAIL = 320
const MAX_NAME = 120

function checkMailbox(text: string): AddressProblem | null {
  if (text.length > MAX_EMAIL + 2 * MAX_NAME + 5) return 'too_long'
  if (text.startsWith('"')) {
    const close = text.lastIndexOf('"')
    if (close < 0) return 'format'
    let name = ''
    for (let i = 1; i < close; i++) {
      const c = text[i]!
      if (c === '"') return 'format'
      if (c === '\\') {
        i += 1
        if (i >= close) return 'format'
        name += text[i]!
      } else name += c
    }
    if (text[close + 1] !== '"' && close !== text.length - 1) {
      // Only the quoted pair itself may contain escaped quotes; text after the closing quote must be `<addr>`.
    }
    const tail = close === text.length - 1 ? '' : text.slice(close + 1).trim()
    if (tail === '') return 'format'
    if (!tail.startsWith('<') || !tail.endsWith('>')) return 'format'
    if (name.trim().length > MAX_NAME) return 'too_long'
    return checkMailbox(tail.slice(1, -1).trim())
  }
  const named = /^([^<>]*)<([^<>]+)>$/.exec(text)
  if (named !== null) {
    if (named[1]!.trim().length > MAX_NAME) return 'too_long'
    return checkMailbox(named[2]!.trim())
  }
  if (/[<>]/.test(text)) return 'format'
  if (text.length > MAX_EMAIL) return 'too_long'
  if (!ADDRESS.test(text)) return 'format'
  return null
}

/** Validate one mailbox token (`addr@example.test` or `Name <addr@example.test>`). */
export function addressProblem(token: string): AddressProblem | null {
  const text = token.trim()
  if (text === '') return null
  return checkMailbox(text)
}

/** Committed chips plus the still-typed text, split the same way the draft saver splits it. */
export function recipientTokens(chips: readonly string[], input: string): string[] {
  return [...chips, ...splitAddressList(input)]
}

/** First invalid token in a list, if any. */
export function firstAddressProblem(tokens: readonly string[]): AddressProblem | null {
  for (const token of tokens) {
    const problem = addressProblem(token)
    if (problem !== null) return problem
  }
  return null
}

/** Whether a list contains at least one valid recipient token. */
export function hasValidRecipient(tokens: readonly string[]): boolean {
  return tokens.some(token => addressProblem(token) === null)
}
