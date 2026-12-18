/** Failure codes a transport may assert only when it proved that SMTP did not accept the message. */
export type DeliveryConnectionCode = 'network' | 'authentication' | 'connection' | 'rejected' | 'rate_limited'

/** Acceptance is unknown: for example the body or final reply was interrupted after transmission could begin. */
export class DeliveryUncertainError extends Error {
  /** RCPT TO addresses explicitly refused before the uncertain transmission; never includes accepted addresses. */
  readonly rejected?: readonly string[]
  constructor(message = 'The connection was lost after sending started.', rejected?: readonly string[]) {
    super(message)
    this.name = 'DeliveryUncertainError'
    if (rejected !== undefined) this.rejected = [...rejected]
  }
}

/** The transport proved that SMTP did not accept the message for any recipient. */
export class DeliveryConnectionError extends Error {
  readonly code: DeliveryConnectionCode
  /** Explicit RCPT TO refusals, available only when the server refused every recipient before DATA. */
  receipt?: { accepted: []; rejected: string[] }
  constructor(code: DeliveryConnectionCode = 'connection', message = 'The SMTP connection failed before the message was sent.') {
    super(message)
    this.name = 'DeliveryConnectionError'
    this.code = code
  }
}
