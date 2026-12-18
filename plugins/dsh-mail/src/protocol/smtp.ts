import net from 'node:net'
import tls from 'node:tls'
import type { Account, AccountSecrets, DeliveryJobInternal, DeliveryReceipt, DeliveryTransport } from '../domain/types.ts'
import { DeliveryConnectionError, DeliveryUncertainError } from './delivery-errors.ts'

/** Optional trust anchors (for loopback test certificates) and bounded stage budgets. */
export interface SmtpTransportOptions {
  ca?: string | Buffer | Array<string | Buffer>
  timeouts?: { connection?: number; greeting?: number; socket?: number; send?: number; close?: number }
}

type Limits = { connection: number; greeting: number; socket: number; send: number; close: number }
const DEFAULT_LIMITS: Limits = { connection: 12_000, greeting: 12_000, socket: 30_000, send: 60_000, close: 1_000 }

const MAX_REPLY_LINE = 8 * 1024
const MAX_REPLY_BYTES = 64 * 1024
const MAX_REPLY_LINES = 64
const WRITE_CHUNK = 64 * 1024
const CLIENT_NAME = 'localhost'
const END_OF_DATA = Buffer.from('.\r\n', 'ascii')

/** Fixed, user-safe text. Server replies, credentials and original error messages never enter these strings. */
const MSG = {
  session: 'The SMTP session could not be established.',
  greeting: 'The mail server did not complete its greeting.',
  startTlsUnavailable: 'The mail server does not offer the required encrypted connection.',
  startTlsRefused: 'The mail server refused the required encrypted connection.',
  authRejected: 'The mail server rejected the account credentials.',
  authUnsupported: 'The mail server does not offer a supported sign-in method over the encrypted connection.',
  authFailed: 'The SMTP sign-in could not be completed.',
  senderRefused: 'The mail server refused the sender before accepting a message.',
  recipientsRefused: 'The mail server refused every recipient before accepting a message.',
  dataRefused: 'The mail server refused the message before accepting its contents.',
  busy: 'The mail server is temporarily unavailable or rate limiting this connection.',
  invalidEnvelope: 'The message envelope is not valid for SMTP.',
  invalidMessage: 'The frozen message content is not available.',
  uncertainBody: 'The connection was interrupted after message transmission began; delivery is uncertain.',
  uncertainReply: 'The mail server did not confirm delivery after the message contents were transmitted.',
} as const

const NETWORK_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ECONNABORTED'])

type FailureKind = 'network' | 'transport' | 'timeout' | 'closed' | 'protocol'

/** Internal carrier for transport, parser and timer failures. Its text and cause never reach a caller. */
class WireFailure extends Error {
  readonly kind: FailureKind
  constructor(kind: FailureKind) {
    super('SMTP wire failure')
    this.name = 'WireFailure'
    this.kind = kind
  }
}

type Reply = { code: number; lines: string[] }

/** Read only the numeric code field of a socket error. Messages and nested causes are deliberately ignored. */
function codeOf(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const value = (error as { code?: unknown }).code
  return typeof value === 'string' ? value : undefined
}

function wireFailureFrom(error: unknown): WireFailure {
  const code = codeOf(error)
  return new WireFailure(code !== undefined && NETWORK_CODES.has(code) ? 'network' : 'transport')
}

function limit(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.max(1, Math.floor(value)) : fallback
}

function resolveLimits(input: SmtpTransportOptions['timeouts']): Limits {
  return {
    connection: limit(input?.connection, DEFAULT_LIMITS.connection),
    greeting: limit(input?.greeting, DEFAULT_LIMITS.greeting),
    socket: limit(input?.socket, DEFAULT_LIMITS.socket),
    send: limit(input?.send, DEFAULT_LIMITS.send),
    close: limit(input?.close, DEFAULT_LIMITS.close),
  }
}

type ReplyWaiter = { resolve(reply: Reply): void; reject(failure: WireFailure): void; timer: NodeJS.Timeout; timeoutMs: number }
type WriteWaiter = { resolve(): void; reject(failure: WireFailure): void; timer: NodeJS.Timeout; openOnFlush: boolean }

/**
 * One SMTP wire: strict CRLF replies, one expected reply at a time, bounded reply framing and no shared state.
 * A wire error is sticky, so callbacks after a timeout or teardown cannot change an outcome already reported.
 */
class Wire {
  private buffer: Buffer = Buffer.alloc(0)
  private waiter: ReplyWaiter | undefined
  private earlyReply: Reply | undefined
  private pendingWrite: WriteWaiter | undefined
  private readyListener: ((failure: WireFailure) => void) | undefined
  private replyCode = 0
  private replyLines: string[] = []
  private replyBytes = 0
  private outstanding = 0
  private accepting = false
  private fatal: WireFailure | undefined
  private detached = false

  constructor(readonly socket: net.Socket) {
    socket.on('data', this.onData)
    socket.on('error', this.onError)
    socket.on('end', this.onEnd)
    socket.on('close', this.onClose)
  }

  get failure(): WireFailure | undefined { return this.fatal }

  /** True when no bytes, partial replies or unsolicited replies remain beside the one just received. */
  get clean(): boolean {
    return !this.fatal && !this.detached && this.pendingWrite === undefined && this.waiter === undefined
      && this.earlyReply === undefined && this.outstanding === 0 && this.replyLines.length === 0 && this.buffer.length === 0
  }

  /** Reserve the single reply this command is allowed to receive. Any unsolicited or partial reply is fatal. */
  expectReply(): void {
    if (this.fatal) return
    if (this.outstanding !== 0 || this.replyLines.length !== 0 || this.buffer.length !== 0) {
      this.fail(new WireFailure('protocol'))
      return
    }
    this.outstanding = 1
    // A reserved reply (including a server greeting or a SASL challenge) may arrive immediately.
    this.accepting = true
  }

  /** Stop treating inbound bytes as replies while the message body is being handed to the socket. */
  holdReplies(): void {
    this.accepting = false
  }

  private readonly onData = (chunk: Buffer): void => {
    if (this.detached || this.fatal) return
    // Replies may arrive only while one command is outstanding and the protocol phase permits them.
    if (!this.accepting || this.outstanding !== 1) {
      this.fail(new WireFailure('protocol'))
      return
    }
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
    this.armIdle()
    this.consume()
  }

  private armIdle(): void {
    const waiter = this.waiter
    if (!waiter) return
    clearTimeout(waiter.timer)
    waiter.timer = setTimeout((): void => { this.fail(new WireFailure('timeout')) }, waiter.timeoutMs)
    waiter.timer.unref()
  }

  private readonly onError = (error: Error): void => { this.fail(wireFailureFrom(error)) }
  private readonly onEnd = (): void => { this.fail(new WireFailure('closed')) }
  private readonly onClose = (): void => { this.fail(new WireFailure('closed')) }

  private consume(): void {
    while (!this.fatal && this.outstanding === 1) {
      const end = this.buffer.indexOf('\r\n')
      if (end < 0) {
        if (this.buffer.length > MAX_REPLY_LINE) this.fail(new WireFailure('protocol'))
        return
      }
      if (end > MAX_REPLY_LINE) {
        this.fail(new WireFailure('protocol'))
        return
      }
      const line = this.buffer.subarray(0, end)
      this.buffer = this.buffer.subarray(end + 2)
      this.consumeLine(line)
    }
  }

  private consumeLine(line: Buffer): void {
    if (line.length < 3 || line.length > MAX_REPLY_LINE || line.includes(0x0d) || line.includes(0x0a) || line.includes(0x00)) {
      this.fail(new WireFailure('protocol'))
      return
    }
    for (let i = 0; i < 3; i += 1) {
      const b = line[i] as number
      if (b < 0x30 || b > 0x39) {
        this.fail(new WireFailure('protocol'))
        return
      }
    }
    const code = Number(line.subarray(0, 3).toString('ascii'))
    const separator = line.length === 3 ? 0x20 : line[3]
    if (separator !== 0x20 && separator !== 0x2d) {
      this.fail(new WireFailure('protocol'))
      return
    }
    this.replyBytes += line.length + 2
    if (this.replyBytes > MAX_REPLY_BYTES || this.replyLines.length >= MAX_REPLY_LINES) {
      this.fail(new WireFailure('protocol'))
      return
    }
    if (this.replyLines.length === 0) {
      this.replyCode = code
    } else if (code !== this.replyCode) {
      this.fail(new WireFailure('protocol'))
      return
    }
    this.replyLines.push(line.toString('latin1'))
    if (separator === 0x2d) return
    const reply: Reply = { code: this.replyCode, lines: this.replyLines }
    this.replyLines = []
    this.replyBytes = 0
    if (this.outstanding !== 1) {
      this.fail(new WireFailure('protocol'))
      return
    }
    this.outstanding = 0
    const waiter = this.waiter
    if (waiter) {
      this.waiter = undefined
      clearTimeout(waiter.timer)
      waiter.resolve(reply)
      return
    }
    // Only a reserved reply may land here when its reader has not registered yet; the next expectReply still rejects it if unread.
    this.earlyReply = reply
  }

  private settleFailure(failure: WireFailure): void {
    if (this.fatal || this.detached) return
    this.fatal = failure
    this.accepting = false
    const waiter = this.waiter
    this.waiter = undefined
    if (waiter) {
      clearTimeout(waiter.timer)
      waiter.reject(failure)
    }
    const write = this.pendingWrite
    this.pendingWrite = undefined
    if (write) {
      clearTimeout(write.timer)
      write.reject(failure)
    }
    const ready = this.readyListener
    this.readyListener = undefined
    if (ready) ready(failure)
  }

  /** Record a fatal wire failure first, release its waiters with a fresh microtask, then close the socket. */
  private fail(failure: WireFailure): void {
    this.settleFailure(failure)
    if (!this.socket.destroyed) this.socket.destroy()
  }

  /** Wait for the transport readiness event while still surfacing wire errors and the stage deadline. */
  waitReady(event: 'connect' | 'secureConnect', timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (this.fatal) {
        reject(this.fatal)
        return
      }
      let done = false
      const cleanup = (): void => {
        clearTimeout(timer)
        this.socket.removeListener(event, onReady)
        if (this.readyListener === onFailure) this.readyListener = undefined
      }
      const onReady = (): void => {
        if (done) return
        done = true
        cleanup()
        resolve()
      }
      const onFailure = (failure: WireFailure): void => {
        if (done) return
        done = true
        cleanup()
        reject(failure)
      }
      this.readyListener = onFailure
      const timer = setTimeout((): void => { this.fail(new WireFailure('timeout')) }, Math.max(1, Math.floor(timeoutMs)))
      timer.unref()
      this.socket.once(event, onReady)
    })
  }

  readReply(timeoutMs: number): Promise<Reply> {
    if (this.fatal) return Promise.reject(this.fatal)
    if (this.outstanding !== 1 || this.waiter || this.pendingWrite) return Promise.reject(new WireFailure('protocol'))
    // A complete reply can arrive between reserving the reply and the caller reading it (for example an immediate greeting).
    const ready = this.earlyReply
    if (ready) {
      this.earlyReply = undefined
      return Promise.resolve(ready)
    }
    const timeout = Math.max(1, Math.floor(timeoutMs))
    return new Promise<Reply>((resolve, reject) => {
      const waiter: ReplyWaiter = {
        resolve: (reply: Reply): void => { clearTimeout(waiter.timer); resolve(reply) },
        reject: (failure: WireFailure): void => { clearTimeout(waiter.timer); reject(failure) },
        timer: setTimeout((): void => { this.fail(new WireFailure('timeout')) }, timeout),
        timeoutMs: timeout,
      }
      waiter.timer.unref()
      this.waiter = waiter
    })
  }

  /**
   * Write one buffer. Commands open the reply gate when handed to the kernel. Message-body chunks keep it
   * closed; the DATA terminator opens it only from its flush callback, so an early reply is a protocol error.
   * Completion follows the write callback; an earlier failure settles the same waiter once.
   */
  write(data: Buffer, timeoutMs: number, repliesOnWrite: boolean, openOnFlush = false): Promise<void> {
    if (this.fatal) return Promise.reject(this.fatal)
    if (this.pendingWrite) return Promise.reject(new WireFailure('protocol'))
    if (this.outstanding !== 1) return Promise.reject(new WireFailure('protocol'))
    if (repliesOnWrite) this.accepting = true
    else this.accepting = false
    return new Promise<void>((resolve, reject) => {
      const entry: WriteWaiter = {
        resolve,
        reject,
        openOnFlush,
        timer: setTimeout((): void => { this.fail(new WireFailure('timeout')) }, Math.max(1, Math.floor(timeoutMs))),
      }
      entry.timer.unref()
      this.pendingWrite = entry
      try {
        this.socket.write(data, (error?: Error | null): void => { this.onWritten(entry, error) })
      } catch (error) {
        const failure = wireFailureFrom(error)
        if (this.pendingWrite === entry) {
          this.pendingWrite = undefined
          clearTimeout(entry.timer)
          reject(failure)
        }
        this.fail(failure)
      }
    })
  }

  private onWritten(entry: WriteWaiter, error?: Error | null): void {
    if (this.pendingWrite !== entry) return
    this.pendingWrite = undefined
    clearTimeout(entry.timer)
    if (error) {
      const failure = wireFailureFrom(error)
      entry.reject(failure)
      this.fail(failure)
      return
    }
    if (this.fatal) return
    if (entry.openOnFlush) this.accepting = true
    entry.resolve()
  }

  /** Hand a healthy socket to TLS and discard the plaintext frame buffer so plaintext bytes cannot forge replies. */
  detach(): void {
    if (this.detached) return
    this.detached = true
    this.socket.removeListener('data', this.onData)
    this.socket.removeListener('error', this.onError)
    this.socket.removeListener('end', this.onEnd)
    this.socket.removeListener('close', this.onClose)
    this.buffer = Buffer.alloc(0)
    this.replyLines = []
    this.earlyReply = undefined
    this.readyListener = undefined
    if (this.waiter) clearTimeout(this.waiter.timer)
    this.waiter = undefined
    if (this.pendingWrite) clearTimeout(this.pendingWrite.timer)
    this.pendingWrite = undefined
  }
}

function waitClosed(socket: net.Socket, timeoutMs: number): Promise<void> {
  if (socket.closed) return Promise.resolve()
  return new Promise<void>((resolve) => {
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      socket.removeListener('close', finish)
      resolve()
    }
    const timer = setTimeout((): void => {
      if (!socket.destroyed) socket.destroy()
      finish()
    }, Math.max(1, Math.floor(timeoutMs)))
    timer.unref()
    socket.once('close', finish)
  })
}

/** Reject envelope injection characters and controls; mailbox syntax belongs to the service's address parser. */
function validAddress(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 998 && !/[<>\u0000-\u001f\u007f]/.test(value)
}

/**
 * RFC 5321 DATA transparency over the frozen bytes. CRLF and lone CR/LF become one CRLF, every other byte
 * (NUL, high-bit, binary) passes through unchanged, each line-leading dot is doubled, and CRLF.<CRLF> is appended.
 */
function dotStuff(raw: Buffer): Buffer {
  const out = Buffer.allocUnsafe(raw.length * 2 + 8)
  let at = 0
  let lineStart = true
  for (let i = 0; i < raw.length; i += 1) {
    const byte = raw[i] as number
    if (byte === 0x0d || byte === 0x0a) {
      if (byte === 0x0d && raw[i + 1] === 0x0a) i += 1
      out[at++] = 0x0d
      out[at++] = 0x0a
      lineStart = true
      continue
    }
    if (lineStart && byte === 0x2e) out[at++] = 0x2e
    out[at++] = byte
    lineStart = false
  }
  if (at > 0 && out[at - 1] !== 0x0a) {
    out[at++] = 0x0d
    out[at++] = 0x0a
  }
  out[at++] = 0x2e
  out[at++] = 0x0d
  out[at++] = 0x0a
  return out.subarray(0, at)
}

type Capabilities = { startTls: boolean; mechanisms: string[] }

function capabilities(reply: Reply): Capabilities {
  const result: Capabilities = { startTls: false, mechanisms: [] }
  // The greeting line (index 0) only names the server; extension keywords live on the following lines.
  for (const line of reply.lines.slice(1)) {
    const tokens = line.slice(4).trim().split(/\s+/).filter(token => token.length > 0)
    const keyword = tokens[0]?.toUpperCase()
    if (keyword === 'STARTTLS') result.startTls = true
    let mechanisms: string[] = []
    if (keyword === 'AUTH') mechanisms = tokens.slice(1)
    else if (keyword?.startsWith('AUTH=')) mechanisms = [keyword.slice(5), ...tokens.slice(1)]
    for (const mechanism of mechanisms) {
      const name = mechanism.toUpperCase()
      if (name.length > 0 && !result.mechanisms.includes(name)) result.mechanisms.push(name)
    }
  }
  return result
}

function validLoginChallenge(reply: Reply): boolean {
  if (reply.code !== 334 || reply.lines.length !== 1) return false
  const raw = reply.lines[0] as string
  const challenge = raw.length <= 4 ? '' : raw.slice(4).trim()
  return /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(challenge)
}

function authFailure(reply: Reply): DeliveryConnectionError {
  if (reply.code === 421) return new DeliveryConnectionError('connection', MSG.busy)
  return new DeliveryConnectionError('authentication', MSG.authRejected)
}

/** A single owned SMTP session. It never retries, redirects, downgrades or shares state across calls. */
class SmtpSession {
  private socket: net.Socket | undefined
  private wire: Wire | undefined
  private encrypted = false
  private transmitting = false

  constructor(
    private readonly account: Account,
    private readonly secrets: AccountSecrets,
    private readonly limits: Limits,
    private readonly options: SmtpTransportOptions,
  ) {}

  get bodyTransmissionStarted(): boolean { return this.transmitting }

  private get active(): Wire {
    if (!this.wire) throw new WireFailure('closed')
    return this.wire
  }

  private tlsOptions(extra: { socket: net.Socket } | { host: string; port: number }): tls.ConnectionOptions {
    const host = this.account.smtpHost
    return {
      ...extra,
      host,
      ...(net.isIP(host) === 0 ? { servername: host } : {}),
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
      ...(this.options.ca !== undefined ? { ca: this.options.ca } : {}),
    }
  }

  private async connect(): Promise<void> {
    const host = this.account.smtpHost
    const port = this.account.smtpPort
    if (typeof host !== 'string' || host.length === 0 || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new DeliveryConnectionError('connection', MSG.session)
    }
    if (this.account.smtpSecure) {
      const socket = tls.connect(this.tlsOptions({ host, port }))
      this.socket = socket
      this.wire = new Wire(socket)
      this.encrypted = true
      // The greeting has no command of its own; reserve it before the handshake can deliver it.
      this.wire.expectReply()
      await this.wire.waitReady('secureConnect', this.limits.connection)
    } else {
      const socket = net.connect({ host, port })
      this.socket = socket
      this.wire = new Wire(socket)
      // Reserve the greeting before the connect event; a fast loopback server may send it immediately.
      this.wire.expectReply()
      await this.wire.waitReady('connect', this.limits.connection)
    }
  }

  private async command(line: string, timeoutMs = this.limits.socket): Promise<Reply> {
    const wire = this.active
    wire.expectReply()
    if (wire.failure) throw wire.failure
    // Commands sent with a payload reserve their reply before the payload could possibly be answered.
    await wire.write(Buffer.from(`${line}\r\n`, 'utf8'), timeoutMs, true)
    const reply = await wire.readReply(timeoutMs)
    // A trailing unsolicited or partial reply in the same chunk must not leave a command looking successful.
    if (!wire.clean) throw wire.failure ?? new WireFailure('protocol')
    return reply
  }

  private async ehlo(): Promise<Capabilities> {
    const reply = await this.command(`EHLO ${CLIENT_NAME}`)
    if (reply.code !== 250) throw new DeliveryConnectionError('connection', MSG.session)
    return capabilities(reply)
  }

  private async upgrade(): Promise<void> {
    try {
      const plain = this.socket
      if (!plain || plain.destroyed || this.wire?.failure) throw new WireFailure('closed')
      this.wire?.detach()
      this.wire = undefined
      this.socket = undefined
      const secured = tls.connect(this.tlsOptions({ socket: plain }))
      this.socket = secured
      this.wire = new Wire(secured)
      this.encrypted = true
      await this.wire.waitReady('secureConnect', this.limits.connection)
    } catch (error) {
      // STARTTLS was accepted on an established SMTP session. A reset, close, certificate or handshake
      // fault here is a session failure, never the initial network-unreachable result that may be retried.
      void error
      throw new DeliveryConnectionError('connection', MSG.session)
    }
  }

  private async authenticate(caps: Capabilities): Promise<void> {
    if (!this.encrypted) throw new DeliveryConnectionError('connection', MSG.startTlsUnavailable)
    const method = caps.mechanisms.includes('PLAIN') ? 'PLAIN' : caps.mechanisms.includes('LOGIN') ? 'LOGIN' : undefined
    if (!method) throw new DeliveryConnectionError('authentication', MSG.authUnsupported)
    const { smtpUsername: username, smtpPassword: password } = this.secrets
    if (typeof username !== 'string' || typeof password !== 'string' || username.includes('\u0000') || password.includes('\u0000')) {
      throw new DeliveryConnectionError('authentication', MSG.authFailed)
    }
    const user = Buffer.from(username, 'utf8')
    const secret = Buffer.from(password, 'utf8')
    if (method === 'PLAIN') {
      const payload = Buffer.concat([Buffer.from([0]), user, Buffer.from([0]), secret]).toString('base64')
      const reply = await this.command(`AUTH PLAIN ${payload}`)
      if (reply.code !== 235) throw authFailure(reply)
      return
    }
    const first = await this.command('AUTH LOGIN')
    if (!validLoginChallenge(first)) throw authFailure(first)
    const second = await this.command(user.toString('base64'))
    if (!validLoginChallenge(second)) throw authFailure(second)
    const third = await this.command(secret.toString('base64'))
    if (third.code !== 235) throw authFailure(third)
  }

  /** TCP/TLS, greeting, EHLO, mandatory encryption upgrade, a fresh EHLO and authentication. No mail commands. */
  async loginOnly(): Promise<void> {
    await this.connect()
    const greeting = await this.active.readReply(this.limits.greeting)
    if (this.active.failure) throw this.active.failure
    if (greeting.code !== 220) {
      throw greeting.code === 421
        ? new DeliveryConnectionError('connection', MSG.busy)
        : new DeliveryConnectionError('connection', MSG.greeting)
    }
    let caps = await this.ehlo()
    if (!this.encrypted) {
      if (!caps.startTls) throw new DeliveryConnectionError('connection', MSG.startTlsUnavailable)
      const reply = await this.command('STARTTLS')
      if (reply.code !== 220) {
        throw reply.code === 421
          ? new DeliveryConnectionError('connection', MSG.busy)
          : new DeliveryConnectionError('connection', MSG.startTlsRefused)
      }
      // Keep the reply gate closed through the handshake; the first encrypted reply is the post-upgrade EHLO.
      this.active.holdReplies()
      await this.upgrade()
      caps = await this.ehlo()
      if (!this.encrypted) throw new DeliveryConnectionError('connection', MSG.startTlsUnavailable)
    }
    await this.authenticate(caps)
  }

  private envelopeFailure(reply: Reply): DeliveryConnectionError {
    // 421 closes the channel: retrying is not available on this session, and nothing was sent.
    if (reply.code === 421) return new DeliveryConnectionError('connection', MSG.busy)
    if (reply.code >= 400 && reply.code <= 599) return new DeliveryConnectionError('rejected', MSG.senderRefused)
    return new DeliveryConnectionError('connection', MSG.session)
  }

  async deliverMessage(job: DeliveryJobInternal): Promise<DeliveryReceipt> {
    const recipients = [...job.recipients]
    const sender = await this.command(`MAIL FROM:<${this.account.email}>`)
    if (sender.code < 200 || sender.code > 299) throw this.envelopeFailure(sender)
    const accepted: string[] = []
    const rejected: string[] = []
    for (const recipient of recipients) {
      const reply = await this.command(`RCPT TO:<${recipient}>`)
      if (reply.code === 421) throw new DeliveryConnectionError('connection', MSG.busy)
      if (reply.code >= 200 && reply.code <= 299) accepted.push(recipient)
      else if (reply.code >= 400 && reply.code <= 599) rejected.push(recipient)
      else throw new DeliveryConnectionError('connection', MSG.session)
    }
    if (accepted.length === 0) {
      // Every recipient was explicitly refused by its own complete RCPT reply; no DATA command or body was sent.
      const refused = new DeliveryConnectionError('rejected', MSG.recipientsRefused)
      refused.receipt = { accepted: [], rejected: [...recipients] }
      throw refused
    }
    const data = await this.command('DATA')
    if (data.code === 421) throw new DeliveryConnectionError('connection', MSG.busy)
    if (data.code !== 354) {
      if (data.code >= 400 && data.code <= 599) throw new DeliveryConnectionError('rejected', MSG.dataRefused)
      throw new DeliveryConnectionError('connection', MSG.session)
    }

    // The server has invited the content: only a complete positive final reply can prove acceptance.
    this.transmitting = true
    const refusedBefore = rejected.length > 0 ? [...rejected] : undefined
    let final: Reply
    try {
      final = await this.transmit(job.raw)
    } catch (error) {
      // Resets, timeouts, write errors and framing anomalies after 354 cannot prove non-delivery.
      void error
      throw refusedBefore === undefined ? new DeliveryUncertainError(MSG.uncertainBody) : new DeliveryUncertainError(MSG.uncertainBody, refusedBefore)
    }
    if (final.code < 200 || final.code > 299) {
      throw refusedBefore === undefined ? new DeliveryUncertainError(MSG.uncertainReply) : new DeliveryUncertainError(MSG.uncertainReply, refusedBefore)
    }
    return { accepted: [...accepted], rejected: [...rejected] }
  }

  private async transmit(raw: Buffer): Promise<Reply> {
    const wire = this.active
    if (wire.failure) throw wire.failure
    wire.expectReply()
    if (wire.failure) throw wire.failure
    // Content chunks keep the reply gate closed; only the terminator flush opens it.
    wire.holdReplies()
    const payload = dotStuff(raw)
    const content = payload.subarray(0, payload.length - END_OF_DATA.length)
    const deadline = Date.now() + this.limits.send
    const remaining = (): number => {
      const budget = deadline - Date.now()
      if (budget <= 0) throw new WireFailure('timeout')
      return budget
    }
    for (let offset = 0; offset < content.length; offset += WRITE_CHUNK) {
      await wire.write(content.subarray(offset, offset + WRITE_CHUNK), Math.min(remaining(), this.limits.socket), false)
    }
    const terminator = payload.subarray(payload.length - END_OF_DATA.length)
    await wire.write(terminator, Math.min(remaining(), this.limits.socket), false, true)
    const reply = await wire.readReply(Math.min(remaining(), this.limits.socket))
    if (!wire.clean) throw wire.failure ?? new WireFailure('protocol')
    return reply
  }

  /** QUIT is attempted only while the session is still coherent; teardown never replaces a settled result. */
  async dispose(allowQuit: boolean): Promise<void> {
    const socket = this.socket
    if (!socket) return
    let saidBye = false
    let wire = this.wire
    if (allowQuit && wire && !wire.failure && !socket.destroyed && !socket.closed) {
      try {
        wire.expectReply()
        if (wire.failure) throw wire.failure
        await wire.write(Buffer.from('QUIT\r\n', 'ascii'), this.limits.close, true)
        await wire.readReply(this.limits.close)
        saidBye = !wire.failure
      } catch (error) {
        // Cleanup only: the delivery outcome is already fixed, and no server text or original error escapes.
        void error
        saidBye = false
      }
    }
    try {
      if (!socket.destroyed && !socket.closed) {
        if (saidBye) socket.end()
        else socket.destroy()
      }
    } catch (error) {
      // A socket already gone during teardown has nothing to release; its close is awaited below.
      void error
    }
    await waitClosed(socket, this.limits.close)
  }
}

function safeConnectionFailure(failure: WireFailure): DeliveryConnectionError {
  return new DeliveryConnectionError(failure.kind === 'network' ? 'network' : 'connection', MSG.session)
}

function validateEnvelope(job: DeliveryJobInternal, account: Account): void {
  if (!Buffer.isBuffer(job.raw)) throw new DeliveryConnectionError('connection', MSG.invalidMessage)
  if (!validAddress(account.email) || !Array.isArray(job.recipients) || job.recipients.length === 0 || !job.recipients.every(validAddress)) {
    throw new DeliveryConnectionError('connection', MSG.invalidEnvelope)
  }
}

/** Controlled SMTP client. Every call owns its socket, timers and parser; concurrent calls share no mutable state. */
export class SmtpTransport implements DeliveryTransport {
  constructor(private readonly options: SmtpTransportOptions = {}) {}

  /** Verify TCP, TLS, EHLO and authentication using the same mandatory encrypted session as delivery. */
  async verify(account: Account, secrets: AccountSecrets): Promise<void> {
    const session = new SmtpSession(account, secrets, resolveLimits(this.options.timeouts), this.options)
    let authenticated = false
    try {
      await session.loginOnly()
      authenticated = true
    } catch (error) {
      // Verification reports one explicit failure kind for everything except rejected credentials:
      // handshake, timeout, 421 and protocol faults are retry-unavailable connection results, never uncertain sends.
      if (error instanceof DeliveryConnectionError && error.code === 'authentication') throw error
      throw new DeliveryConnectionError('connection', MSG.session)
    } finally {
      await session.dispose(authenticated)
    }
  }

  /** Return the exact recipient receipt after final DATA 2xx. Only explicit pre-DATA refusals are certain failures. */
  async deliver(job: DeliveryJobInternal, account: Account, secrets: AccountSecrets): Promise<DeliveryReceipt> {
    try {
      validateEnvelope(job, account)
    } catch (error) {
      if (error instanceof DeliveryConnectionError) throw error
      throw new DeliveryConnectionError('connection', MSG.invalidEnvelope)
    }
    const session = new SmtpSession(account, secrets, resolveLimits(this.options.timeouts), this.options)
    let confirmed = false
    let allowQuit = false
    try {
      await session.loginOnly()
      allowQuit = true
      const receipt = await session.deliverMessage(job)
      confirmed = true
      return receipt
    } catch (error) {
      if (error instanceof DeliveryUncertainError) throw error
      if (error instanceof DeliveryConnectionError) throw error
      if (error instanceof WireFailure) throw safeConnectionFailure(error)
      throw new DeliveryConnectionError('connection', MSG.session)
    } finally {
      // Say goodbye after a confirmed send or a failed envelope; a failed body may leave the server mid-reply.
      await session.dispose(confirmed || (allowQuit && !session.bodyTransmissionStarted))
    }
  }
}
