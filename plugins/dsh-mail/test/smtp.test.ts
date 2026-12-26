import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import tls from 'node:tls'
import { SmtpTransport, type SmtpTransportOptions } from '../src/protocol/smtp.ts'
import { DeliveryConnectionError, DeliveryUncertainError, type DeliveryConnectionCode } from '../src/protocol/delivery-errors.ts'
import type { Account, AccountSecrets, DeliveryJobInternal, DeliveryReceipt } from '../src/domain/types.ts'

// ---------------------------------------------------------------------------
// Loopback fixtures and helpers. Every socket binds 127.0.0.1 on an ephemeral port.
// ---------------------------------------------------------------------------

import { CA, OTHER_CA, SERVER_CERT, SERVER_KEY } from './fixtures/pem.ts'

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

const FAST: NonNullable<SmtpTransportOptions['timeouts']> = { connection: 300, greeting: 300, socket: 300, send: 400, close: 100 }
const QUICK: NonNullable<SmtpTransportOptions['timeouts']> = { connection: 120, greeting: 120, socket: 140, send: 180, close: 70 }

function transport(options: SmtpTransportOptions = {}): SmtpTransport {
  return new SmtpTransport({ ca: CA, ...options })
}

function makeAccount(port: number, overrides: Partial<Account> = {}): Account {
  return {
    id: 'acc-1',
    email: 'sender@example.test',
    displayName: 'Sender',
    imapHost: '127.0.0.1',
    imapPort: 1,
    imapSecure: true,
    smtpHost: '127.0.0.1',
    smtpPort: port,
    smtpSecure: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

const SECRETS: AccountSecrets = { imapUsername: 'imap-user', imapPassword: 'imap-pass', smtpUsername: 'smtp-user', smtpPassword: 'smtp-pass' }

function makeJob(overrides: Partial<DeliveryJobInternal> = {}): DeliveryJobInternal {
  return {
    id: 'job-1',
    sendRequestId: 'req-1',
    accountId: 'acc-1',
    status: 'queued',
    attempts: 0,
    rfcMessageId: '<msg-1@example.test>',
    recipients: ['alice@example.test', 'bob@example.test'],
    errorCode: null,
    lastError: null,
    recipientResults: [],
    outcomeSource: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    sentAt: null,
    raw: Buffer.from('Subject: hello\r\nFrom: sender@example.test\r\n\r\nBody line\r\n'),
    ...overrides,
  }
}

function b64(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64')
}

function decode64(value: string): string {
  return Buffer.from(value, 'base64').toString('utf8')
}

async function expectConnection(promise: Promise<unknown>, code: DeliveryConnectionCode, message: string, leaks: string[] = []): Promise<DeliveryConnectionError> {
  try {
    await promise
  } catch (error) {
    assert.ok(error instanceof DeliveryConnectionError, `expected DeliveryConnectionError, got ${String(error)}`)
    assert.equal(error.name, 'DeliveryConnectionError')
    assert.equal(error.code, code)
    assert.equal(error.message, message)
    for (const needle of leaks) {
      assert.ok(!String(error.message).includes(needle), `message leaked ${needle}`)
      assert.ok(!JSON.stringify(error).includes(needle), `error leaked ${needle}`)
    }
    return error
  }
  assert.fail('expected a DeliveryConnectionError, but the call resolved')
}

async function expectUncertain(promise: Promise<unknown>, message: string, leaks: string[] = []): Promise<DeliveryUncertainError> {
  try {
    await promise
  } catch (error) {
    assert.ok(error instanceof DeliveryUncertainError, `expected DeliveryUncertainError, got ${String(error)}`)
    assert.equal(error.name, 'DeliveryUncertainError')
    assert.equal(error.message, message)
    assert.equal('receipt' in error, false)
    for (const needle of leaks) {
      assert.ok(!String(error.message).includes(needle), `message leaked ${needle}`)
      assert.ok(!JSON.stringify(error).includes(needle), `error leaked ${needle}`)
    }
    return error
  }
  assert.fail('expected a DeliveryUncertainError, but the call resolved')
}

// ---------------------------------------------------------------------------
// In-process scripted SMTP server. Socket bytes are handled at Buffer level so binary bodies survive intact.
// ---------------------------------------------------------------------------

type HookResult = void | boolean | string | Buffer | Promise<void | boolean | string | Buffer>

interface MockConfig {
  implicit?: boolean
  starttls?: boolean
  plainCaps?: string[]
  tlsCaps?: string[]
  greeting?: string | Buffer | false
  greetingDelay?: number
  mailReply?: string
  rcptReplies?: Record<string, string>
  rcptDefault?: string
  finalReply?: string
  rejectPassword?: string
  onConnect?: (conn: MockConn) => void
  onCommand?: (conn: MockConn, line: string) => HookResult
  onData?: (conn: MockConn, content: Buffer) => HookResult
  starttlsBanner?: string | Buffer
}

const DEFAULT_GREETING = '220 mock.local ESMTP ready\r\n'
const DATA_PROMPT = '354 End data with <CR><LF>.<CR><LF>\r\n'
const DEFAULT_PLAIN_CAPS = ['250-mock.local greets you', '250-STARTTLS', '250 AUTH PLAIN LOGIN']
const DEFAULT_TLS_CAPS = ['250-mock.local greets you', '250 AUTH PLAIN LOGIN']

class MockConn {
  socket: net.Socket
  secure: boolean
  commands: string[] = []
  plaintextCommands: string[] = []
  encryptedCommands: string[] = []
  plaintextBytes: Buffer[] = []
  bodies: Buffer[] = []
  wireBodies: Buffer[] = []
  quit = false
  upgraded = false
  ended = false
  authStage: 'none' | 'user' | 'pass' = 'none'
  authUser = ''
  private lineBuffer: Buffer = Buffer.alloc(0)
  private collecting = false
  private dataBuffer: Buffer = Buffer.alloc(0)
  private timers = new Set<NodeJS.Timeout>()
  private chain: Promise<void> = Promise.resolve()
  private readonly raw: net.Socket

  constructor(readonly server: MockMtp, socket: net.Socket, secure: boolean) {
    this.socket = socket
    this.raw = socket
    this.secure = secure
    this.attach(socket)
    const config = server.config
    const greeting = config.greeting
    if (greeting !== false) {
      if (typeof config.greetingDelay === 'number') {
        this.later(config.greetingDelay, () => { this.send(greeting ?? DEFAULT_GREETING) })
      } else {
        this.send(greeting ?? DEFAULT_GREETING)
      }
    }
    config.onConnect?.(this)
  }

  private attach(socket: net.Socket): void {
    socket.on('data', this.onData)
    socket.on('error', () => { this.ended = true })
    socket.on('close', () => { this.ended = true; this.clearTimers() })
  }

  private clearTimers(): void {
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
  }

  later(ms: number, fn: () => void): void {
    const timer = setTimeout(() => { this.timers.delete(timer); if (!this.ended) fn() }, ms)
    this.timers.add(timer)
  }

  send(data: string | Buffer): void {
    if (this.ended || this.socket.destroyed) return
    this.socket.write(data)
  }

  destroy(): void {
    this.clearTimers()
    this.raw.destroy()
    if (this.socket !== this.raw) this.socket.destroy()
  }

  endSoon(): void {
    this.later(5, () => { if (!this.socket.destroyed) this.socket.end() })
  }

  /** Send FIN on the raw transport even when a TLS socket wraps it; the TLS layer may otherwise swallow an early end(). */
  finSoon(): void {
    this.later(5, () => { if (!this.raw.destroyed) this.raw.end() })
  }

  beginData(reply: string | Buffer = DATA_PROMPT): void {
    this.collecting = true
    this.dataBuffer = Buffer.alloc(0)
    this.send(reply)
  }

  private enqueue(fn: () => void | Promise<void>): void {
    this.chain = this.chain.then(fn).catch(() => { this.destroy() })
  }

  private readonly onData = (chunk: Buffer): void => {
    if (!this.secure && !this.upgraded) this.plaintextBytes.push(Buffer.from(chunk))
    if (this.collecting) {
      this.dataBuffer = this.dataBuffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.dataBuffer, chunk])
      this.scanData()
      return
    }
    // After 220, the next bytes belong to TLS, not SMTP. A client abort or a
    // stalled handshake can arrive before the server TLSSocket emits 'secure'.
    // Recording those ciphertext bytes as plaintext lines reports an SMTP
    // client error even when the bounded connection timeout worked as intended.
    if (this.upgraded && !this.secure) return
    this.lineBuffer = this.lineBuffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.lineBuffer, chunk])
    this.processLines()
  }

  private processLines(): void {
    for (;;) {
      if (this.collecting) return
      const idx = this.lineBuffer.indexOf('\r\n')
      if (idx < 0) return
      const line = this.lineBuffer.subarray(0, idx).toString('utf8')
      this.lineBuffer = this.lineBuffer.subarray(idx + 2)
      this.enqueue(() => this.handleLine(line))
    }
  }

  private scanData(): void {
    const buf = this.dataBuffer
    let end = -1
    if (buf.length >= 3 && buf[0] === 0x2e && buf[1] === 0x0d && buf[2] === 0x0a) end = 0
    else {
      const found = buf.indexOf('\r\n.\r\n')
      if (found >= 0) end = found + 2
    }
    if (end < 0) return
    const content = Buffer.from(buf.subarray(0, end))
    // `end` points at the terminating dot; the terminator itself is always three bytes (".\r\n").
    const wireEnd = end + 3
    const remaining = Buffer.from(buf.subarray(wireEnd))
    this.collecting = false
    this.dataBuffer = Buffer.alloc(0)
    this.bodies.push(content)
    this.wireBodies.push(Buffer.from(buf.subarray(0, wireEnd)))
    this.enqueue(async () => {
      const result = await this.server.config.onData?.(this, content)
      if (result === true) return
      if (typeof result === 'string' || Buffer.isBuffer(result)) { this.send(result); return }
      this.send(this.server.config.finalReply ?? '250 2.0.0 queued as mock-1\r\n')
    })
    if (remaining.length > 0) {
      this.lineBuffer = Buffer.concat([this.lineBuffer, remaining])
      this.processLines()
    }
  }

  private async handleLine(line: string): Promise<void> {
    this.commands.push(line)
    if (this.secure) this.encryptedCommands.push(line)
    else this.plaintextCommands.push(line)
    const hook = this.server.config.onCommand
    const result = hook ? await hook(this, line) : undefined
    if (result === true) return
    if (typeof result === 'string' || Buffer.isBuffer(result)) { this.send(result); return }
    this.defaultCommand(line)
  }

  private sendEhlo(): void {
    const caps = this.secure ? (this.server.config.tlsCaps ?? DEFAULT_TLS_CAPS) : (this.server.config.plainCaps ?? DEFAULT_PLAIN_CAPS)
    this.send(caps.join('\r\n') + '\r\n')
  }

  private authenticated(user: string, password: string): boolean {
    this.lastUser = user
    this.lastPassword = password
    return password !== this.server.config.rejectPassword
  }

  lastUser = ''
  lastPassword = ''

  private defaultCommand(line: string): void {
    const config = this.server.config
    const upper = line.toUpperCase()
    if (this.authStage === 'user') {
      this.authUser = decode64(line)
      this.authStage = 'pass'
      this.send('334 UGFzc3dvcmQ6\r\n')
      return
    }
    if (this.authStage === 'pass') {
      this.authStage = 'none'
      const password = decode64(line)
      this.send(this.authenticated(this.authUser, password) ? '235 2.7.0 Authentication successful\r\n' : '535 5.7.8 Authentication credentials invalid SECRET-AUTH-TEXT\r\n')
      return
    }
    if (upper.startsWith('EHLO ')) { this.sendEhlo(); return }
    if (upper === 'STARTTLS') {
      if (this.server.config.starttls) { this.beginUpgrade(this.server.config.starttlsBanner); return }
      this.send('502 5.5.1 STARTTLS not supported SECRET-STARTTLS-TEXT\r\n')
      return
    }
    if (upper.startsWith('AUTH ')) {
      if (!this.secure) { this.send('530 5.7.0 Must issue STARTTLS first SECRET-PLAINTEXT-AUTH\r\n'); return }
      const rest = line.slice(5).trim()
      const space = rest.indexOf(' ')
      const mechanism = (space < 0 ? rest : rest.slice(0, space)).toUpperCase()
      const initial = space < 0 ? '' : rest.slice(space + 1).trim()
      if (mechanism === 'PLAIN') {
        const decoded = Buffer.from(initial, 'base64')
        const first = decoded.indexOf(0)
        const second = decoded.indexOf(0, first + 1)
        if (first < 0 || second < 0) { this.send('501 5.5.2 Malformed PLAIN payload SECRET-AUTH-TEXT\r\n'); return }
        const user = decoded.subarray(first + 1, second).toString('utf8')
        const password = decoded.subarray(second + 1).toString('utf8')
        this.send(this.authenticated(user, password) ? '235 2.7.0 Authentication successful\r\n' : '535 5.7.8 Authentication credentials invalid SECRET-AUTH-TEXT\r\n')
        return
      }
      if (mechanism === 'LOGIN') {
        this.authStage = initial.length > 0 ? 'pass' : 'user'
        this.authUser = decode64(initial)
        this.send(initial.length > 0 ? '334 UGFzc3dvcmQ6\r\n' : '334 VXNlcm5hbWU6\r\n')
        return
      }
      this.send('504 5.5.4 Unrecognized authentication mechanism SECRET-MECH-TEXT\r\n')
      return
    }
    if (upper.startsWith('MAIL FROM:')) { this.send(config.mailReply ?? '250 2.1.0 Sender OK\r\n'); return }
    if (upper.startsWith('RCPT TO:')) {
      const address = line.slice(8).trim().replace(/^<|>$/g, '')
      this.send(config.rcptReplies?.[address] ?? config.rcptDefault ?? '250 2.1.5 Recipient OK\r\n')
      return
    }
    if (upper === 'DATA') { this.beginData(); return }
    if (upper === 'QUIT') { this.quit = true; this.send('221 2.0.0 Bye SECRET-QUIT-TEXT\r\n'); this.endSoon(); return }
    this.send('500 5.5.1 Unrecognized command\r\n')
  }

  private beginUpgrade(banner?: string | Buffer): void {
    const plain = this.socket
    plain.removeListener('data', this.onData)
    const greeting = Buffer.from('220 2.0.0 Ready to start TLS\r\n')
    this.send(banner === undefined ? greeting : Buffer.concat([greeting, Buffer.from(banner)]))
    this.upgraded = true
    const context = tls.createSecureContext({ key: SERVER_KEY, cert: SERVER_CERT })
    const secured = new tls.TLSSocket(plain, { isServer: true, secureContext: context })
    this.socket = secured
    this.lineBuffer = Buffer.alloc(0)
    this.attach(secured)
    secured.once('secure', () => { this.secure = true })
  }
}

class MockMtp {
  config: MockConfig
  private server: net.Server | tls.Server | undefined
  private sockets = new Set<net.Socket>()
  readonly conns: MockConn[] = []
  port = 0

  constructor(config: MockConfig = {}) { this.config = config }

  async start(): Promise<number> {
    if (this.config.implicit) {
      const tlsServer = tls.createServer({ key: SERVER_KEY, cert: SERVER_CERT }, (socket) => { this.accept(socket, true) })
      tlsServer.on('tlsClientError', () => {})
      this.server = tlsServer
    } else {
      this.server = net.createServer((socket) => { this.accept(socket, false) })
    }
    const server = this.server
    server.on('connection', (socket: net.Socket) => {
      this.sockets.add(socket)
      socket.on('close', () => { this.sockets.delete(socket) })
      socket.on('error', () => {})
    })
    server.on('error', () => {})
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => { reject(error) }
      server.once('error', onError)
      server.listen(0, '127.0.0.1', () => { server.off('error', onError); resolve() })
    })
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    this.port = address.port
    return this.port
  }

  private accept(socket: net.Socket, secure: boolean): void {
    this.sockets.add(socket)
    socket.on('close', () => { this.sockets.delete(socket) })
    socket.on('error', () => {})
    this.conns.push(new MockConn(this, socket, secure))
  }

  get last(): MockConn {
    const conn = this.conns.at(-1)
    assert.ok(conn, 'expected at least one connection')
    return conn
  }

  async stop(): Promise<void> {
    for (const conn of this.conns) conn.destroy()
    for (const socket of this.sockets) socket.destroy()
    this.sockets.clear()
    const server = this.server
    if (!server) return
    if (!server.listening) return
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  }
}

async function startMock(t: test.TestContext, config: MockConfig = {}): Promise<MockMtp> {
  const server = new MockMtp(config)
  await server.start()
  t.after(async () => { await server.stop() })
  return server
}

async function startRaw(t: test.TestContext, onSocket?: (socket: net.Socket) => void): Promise<{ port: number; sockets: net.Socket[]; close: () => Promise<void> }> {
  const sockets: net.Socket[] = []
  const server = net.createServer((socket) => {
    sockets.push(socket)
    socket.on('error', () => {})
    onSocket?.(socket)
  })
  server.on('error', () => {})
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => { resolve() }) })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  let closed = false
  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  }
  t.after(close)
  return { port: address.port, sockets, close }
}

const tick = (ms: number): Promise<void> => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

test('smoke: implicit TLS delivery succeeds with exact command order and bytes', async (t) => {
  const server = await startMock(t, { implicit: true })
  const tx = transport()
  const account = makeAccount(server.port)
  const job = makeJob()
  const receipt = await tx.deliver(job, account, SECRETS)
  assert.deepEqual(receipt, { accepted: ['alice@example.test', 'bob@example.test'], rejected: [] })
  await tick(20)
  const conn = server.last
  assert.deepEqual(conn.encryptedCommands.map(line => line.split(' ')[0]?.replace(/^AUTH$/, 'AUTH')), ['EHLO', 'AUTH', 'MAIL', 'RCPT', 'RCPT', 'DATA', 'QUIT'])
  assert.equal(conn.plaintextCommands.length, 0)
  assert.equal(conn.encryptedCommands[1], `AUTH PLAIN ${b64('\0smtp-user\0smtp-pass')}`)
  assert.equal(conn.lastUser, 'smtp-user')
  assert.equal(conn.lastPassword, 'smtp-pass')
  assert.deepEqual(conn.bodies, [Buffer.from('Subject: hello\r\nFrom: sender@example.test\r\n\r\nBody line\r\n')])
})

test('smoke: explicit STARTTLS delivery never authenticates before upgrade', async (t) => {
  const server = await startMock(t, { starttls: true })
  const tx = transport()
  const account = makeAccount(server.port, { smtpSecure: false })
  const receipt = await tx.deliver(makeJob(), account, SECRETS)
  assert.deepEqual(receipt, { accepted: ['alice@example.test', 'bob@example.test'], rejected: [] })
  await tick(20)
  const conn = server.last
  assert.equal(conn.upgraded, true)
  assert.deepEqual(conn.plaintextCommands, ['EHLO localhost', 'STARTTLS'])
  assert.ok(conn.encryptedCommands[0]?.startsWith('EHLO '))
  assert.ok(conn.encryptedCommands[1]?.startsWith('AUTH PLAIN '))
  const pre = Buffer.concat(conn.plaintextBytes).toString('latin1')
  assert.ok(!pre.includes('smtp-user'))
  assert.ok(!pre.includes('smtp-pass'))
  assert.ok(!pre.includes(b64('\0smtp-user\0smtp-pass')))
})

test('smoke: authentication rejection is static and never sends mail commands', async (t) => {
  const server = await startMock(t, { implicit: true, rejectPassword: 'smtp-pass' })
  const tx = transport()
  const err = await expectConnection(tx.deliver(makeJob(), makeAccount(server.port), SECRETS), 'authentication', MSG.authRejected, ['SECRET-AUTH-TEXT', 'smtp-user', 'smtp-pass'])
  assert.equal(err.receipt, undefined)
  await tick(20)
  const conn = server.last
  assert.deepEqual(conn.encryptedCommands.map(line => line.split(' ')[0]), ['EHLO', 'AUTH'])
})

// ---------------------------------------------------------------------------
// Authentication negotiation over an encrypted channel.
// ---------------------------------------------------------------------------

const LOGIN_ONLY_CAPS = ['250-mock.local greets you', '250 AUTH LOGIN']
const PLAIN_PAYLOAD = `AUTH PLAIN ${b64('\0smtp-user\0smtp-pass')}`
const MAIL_COMMANDS = ['MAIL', 'RCPT', 'DATA']

function startsWithAny(commands: string[], prefixes: string[]): boolean {
  return commands.some(line => prefixes.some(prefix => line.toUpperCase().startsWith(prefix)))
}

test('auth: LOGIN-only server receives the exact three-step exchange and delivers', async (t) => {
  const server = await startMock(t, { implicit: true, tlsCaps: LOGIN_ONLY_CAPS })
  const tx = transport()
  const receipt = await tx.deliver(makeJob(), makeAccount(server.port), SECRETS)
  assert.deepEqual(receipt, { accepted: ['alice@example.test', 'bob@example.test'], rejected: [] })
  const conn = server.last
  assert.deepEqual(conn.encryptedCommands, [
    'EHLO localhost',
    'AUTH LOGIN',
    b64('smtp-user'),
    b64('smtp-pass'),
    'MAIL FROM:<sender@example.test>',
    'RCPT TO:<alice@example.test>',
    'RCPT TO:<bob@example.test>',
    'DATA',
    'QUIT',
  ])
  assert.equal(conn.lastUser, 'smtp-user')
  assert.equal(conn.lastPassword, 'smtp-pass')
  assert.equal(conn.plaintextCommands.length, 0)
  assert.ok(!conn.encryptedCommands.some(line => line.startsWith('AUTH PLAIN')))
})

test('auth: PLAIN is preferred over LOGIN regardless of advertisement order or case', async (t) => {
  const cases: Array<{ name: string; caps: string[]; command: string }> = [
    { name: 'LOGIN listed first', caps: ['250-mock.local greets you', '250 AUTH LOGIN PLAIN'], command: 'AUTH PLAIN' },
    { name: 'AUTH= keyword', caps: ['250-mock.local greets you', '250 AUTH=PLAIN LOGIN'], command: 'AUTH PLAIN' },
    { name: 'lower-case keywords and mechanisms', caps: ['250-mock.local greets you', '250 auth plain login'], command: 'AUTH PLAIN' },
    { name: 'multi-line EHLO with unrelated extensions', caps: ['250-mock.local greets you', '250-SIZE 10240000', '250-8BITMIME', '250 AUTH LOGIN PLAIN'], command: 'AUTH PLAIN' },
    { name: 'AUTH=LOGIN only', caps: ['250-localhost', '250 AUTH=LOGIN'], command: 'AUTH LOGIN' },
    { name: 'unsupported mechanism listed before LOGIN', caps: ['250-localhost', '250-AUTH CRAM-MD5', '250 AUTH XOAUTH2 LOGIN'], command: 'AUTH LOGIN' },
    { name: 'multi-line EHLO ending with LOGIN', caps: ['250-localhost', '250-XOAUTH2', '250 AUTH LOGIN'], command: 'AUTH LOGIN' },
  ]
  for (const entry of cases) {
    await t.test(entry.name, async (tt) => {
      const server = await startMock(tt, { implicit: true, tlsCaps: entry.caps })
      const receipt = await transport().deliver(makeJob(), makeAccount(server.port), SECRETS)
      assert.deepEqual(receipt, { accepted: ['alice@example.test', 'bob@example.test'], rejected: [] })
      const conn = server.last
      if (entry.command === 'AUTH PLAIN') {
        assert.equal(conn.encryptedCommands[1], PLAIN_PAYLOAD)
        assert.equal(conn.encryptedCommands.filter(line => line.toUpperCase().startsWith('AUTH ')).length, 1)
      } else {
        assert.deepEqual(conn.encryptedCommands.slice(1, 4), ['AUTH LOGIN', b64('smtp-user'), b64('smtp-pass')])
      }
      assert.equal(conn.lastUser, 'smtp-user')
      assert.equal(conn.lastPassword, 'smtp-pass')
      assert.ok(!conn.encryptedCommands.some(line => /XOAUTH2|CRAM-MD5/i.test(line)))
    })
  }
})

test('auth: PLAIN encodes UTF-8 credentials and an empty password as a single NUL-separated payload', async (t) => {
  const server = await startMock(t, { implicit: true })
  const secrets: AccountSecrets = { ...SECRETS, smtpUsername: '用户🙂', smtpPassword: '' }
  await transport().verify(makeAccount(server.port), secrets)
  await tick(10)
  const conn = server.last
  const expected = `AUTH PLAIN ${Buffer.from('\u0000用户🙂\u0000', 'utf8').toString('base64')}`
  assert.equal(conn.encryptedCommands[1], expected)
  assert.equal(decode64(conn.encryptedCommands[1]?.split(' ')[2] ?? ''), '\u0000用户🙂\u0000')
  assert.equal(conn.lastUser, '用户🙂')
  assert.equal(conn.lastPassword, '')
  assert.ok(!startsWithAny(conn.encryptedCommands, ['MAIL', 'RCPT', 'DATA']))
  assert.equal(conn.plaintextCommands.length, 0)
})

test('auth: advertised mechanisms that the client cannot perform fail before sending an AUTH command', async (t) => {
  const cases: Array<{ name: string; caps: string[] }> = [
    { name: 'CRAM-MD5 and XOAUTH2', caps: ['250-mock.local greets you', '250 AUTH CRAM-MD5 XOAUTH2'] },
    { name: 'bare AUTH keyword', caps: ['250-mock.local greets you', '250 AUTH'] },
    { name: 'AUTH only in greeting line is not an extension', caps: ['250-AUTH PLAIN LOGIN', '250 mock.local greets you'] },
  ]
  for (const entry of cases) {
    await t.test(entry.name, async (tt) => {
      const server = await startMock(tt, { implicit: true, tlsCaps: entry.caps })
      const tx = transport()
      const account = makeAccount(server.port)
      const err = await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'authentication', MSG.authUnsupported, ['CRAM-MD5', 'XOAUTH2', 'smtp-user', 'smtp-pass', PLAIN_PAYLOAD])
      assert.equal(err.receipt, undefined)
      const verifyErr = await expectConnection(tx.verify(account, SECRETS), 'authentication', MSG.authUnsupported, ['CRAM-MD5', 'XOAUTH2'])
      assert.equal(verifyErr.receipt, undefined)
      await tick(20)
      for (const conn of server.conns) {
        assert.ok(!startsWithAny(conn.encryptedCommands, ['AUTH', ...MAIL_COMMANDS]))
        assert.equal(conn.plaintextCommands.length, 0)
        assert.deepEqual(conn.bodies, [])
      }
    })
  }
})

test('auth: missing, non-string or NUL-bearing credentials fail statically before any AUTH command', async (t) => {
  const cases: Array<{ name: string; secrets: AccountSecrets }> = [
    { name: 'username null', secrets: { ...SECRETS, smtpUsername: null as unknown as string } },
    { name: 'password undefined', secrets: { ...SECRETS, smtpPassword: undefined as unknown as string } },
    { name: 'username number', secrets: { ...SECRETS, smtpUsername: 12345 as unknown as string } },
    { name: 'username contains NUL', secrets: { ...SECRETS, smtpUsername: 'smtp\u0000user' } },
    { name: 'password contains NUL', secrets: { ...SECRETS, smtpPassword: 'smtp\u0000pass' } },
  ]
  for (const entry of cases) {
    await t.test(entry.name, async (tt) => {
      const server = await startMock(tt, { implicit: true })
      const tx = transport()
      const err = await expectConnection(tx.deliver(makeJob(), makeAccount(server.port), entry.secrets), 'authentication', MSG.authFailed, ['smtp-user', 'smtp-pass', 'smtp\u0000', '12345'])
      assert.equal(err.receipt, undefined)
      await expectConnection(tx.verify(makeAccount(server.port), entry.secrets), 'authentication', MSG.authFailed, ['smtp-user', 'smtp-pass'])
      await tick(20)
      for (const conn of server.conns) {
        assert.deepEqual(conn.encryptedCommands, ['EHLO localhost'])
        assert.equal(conn.plaintextCommands.length, 0)
        assert.deepEqual(conn.bodies, [])
      }
    })
  }
})

test('auth: only the mail account credentials are sent, never the IMAP ones', async (t) => {
  const server = await startMock(t, { implicit: true })
  const secrets: AccountSecrets = { ...SECRETS, imapUsername: 'imap-only-user', imapPassword: 'imap-only-pass' }
  await transport().verify(makeAccount(server.port), secrets)
  const conn = server.last
  assert.deepEqual(conn.encryptedCommands, ['EHLO localhost', PLAIN_PAYLOAD, 'QUIT'])
  const wire = Buffer.concat(conn.plaintextBytes).toString('latin1') + conn.encryptedCommands.join('\n')
  assert.ok(!wire.includes('imap-only'))
  assert.equal(conn.lastUser, 'smtp-user')
  assert.equal(conn.lastPassword, 'smtp-pass')
})

test('auth: LOGIN rejection at the password step is authRejected and never sends mail', async (t) => {
  const server = await startMock(t, { implicit: true, tlsCaps: LOGIN_ONLY_CAPS, rejectPassword: 'wrong-secret-password' })
  const tx = transport()
  const account = makeAccount(server.port)
  const secrets: AccountSecrets = { ...SECRETS, smtpPassword: 'wrong-secret-password' }
  const err = await expectConnection(tx.deliver(makeJob(), account, secrets), 'authentication', MSG.authRejected, ['SECRET-AUTH-TEXT', 'wrong-secret-password', 'smtp-user', 'smtp-pass'])
  assert.equal(err.receipt, undefined)
  await expectConnection(tx.verify(account, secrets), 'authentication', MSG.authRejected, ['SECRET-AUTH-TEXT', 'wrong-secret-password'])
  await tick(20)
  for (const conn of server.conns) {
    assert.deepEqual(conn.encryptedCommands, ['EHLO localhost', 'AUTH LOGIN', b64('smtp-user'), b64('wrong-secret-password')])
    assert.ok(!startsWithAny(conn.encryptedCommands, MAIL_COMMANDS))
    assert.deepEqual(conn.bodies, [])
  }
})

test('auth: a temporary 454 or scripted 535 rejection maps to authRejected without leaking server text', async (t) => {
  for (const reply of ['454 4.7.0 Temporary authentication failure SECRET-AUTH-TEXT\r\n', '535 5.7.8 Authentication credentials invalid SECRET-AUTH-TEXT\r\n']) {
    await t.test(reply.slice(0, 3), async (tt) => {
      const server = await startMock(tt, {
        implicit: true,
        onCommand: (conn, line) => {
          if (line.startsWith('AUTH PLAIN ')) return reply
          return undefined
        },
      })
      const err = await expectConnection(transport().deliver(makeJob(), makeAccount(server.port), SECRETS), 'authentication', MSG.authRejected, ['SECRET-AUTH-TEXT', 'Temporary authentication', PLAIN_PAYLOAD, 'smtp-pass'])
      assert.equal(err.receipt, undefined)
      const conn = server.last
      assert.deepEqual(conn.encryptedCommands, ['EHLO localhost', PLAIN_PAYLOAD])
      assert.equal(conn.lastUser, '')
    })
  }
})

test('auth: a 421 temporary failure at any authentication step is a busy connection result', async (t) => {
  await t.test('PLAIN', async (tt) => {
    const server = await startMock(tt, {
      implicit: true,
      onCommand: (_conn, line) => (line.startsWith('AUTH PLAIN ') ? '421 4.7.0 Too busy SECRET-AUTH-TEXT\r\n' : undefined),
    })
    const err = await expectConnection(transport().deliver(makeJob(), makeAccount(server.port), SECRETS), 'connection', MSG.busy, ['SECRET-AUTH-TEXT', 'Too busy', '421'])
    assert.equal(err.receipt, undefined)
    assert.ok(!startsWithAny(server.last.encryptedCommands, MAIL_COMMANDS))
  })
  await t.test('LOGIN challenge', async (tt) => {
    const userLine = b64('smtp-user')
    const server = await startMock(tt, {
      implicit: true,
      tlsCaps: LOGIN_ONLY_CAPS,
      onCommand: (_conn, line) => {
        if (line === 'AUTH LOGIN') return '334 VXNlcm5hbWU6\r\n'
        if (line === userLine) return '421 4.7.0 Too busy SECRET-AUTH-TEXT\r\n'
        return undefined
      },
    })
    const err = await expectConnection(transport().deliver(makeJob(), makeAccount(server.port), SECRETS), 'connection', MSG.busy, ['SECRET-AUTH-TEXT', 'Too busy', '421'])
    assert.equal(err.receipt, undefined)
    assert.deepEqual(server.last.encryptedCommands, ['EHLO localhost', 'AUTH LOGIN', userLine])
  })
  await t.test('LOGIN password reply', async (tt) => {
    const userLine = b64('smtp-user')
    const passLine = b64('smtp-pass')
    let stage = 0
    const server = await startMock(tt, {
      implicit: true,
      tlsCaps: LOGIN_ONLY_CAPS,
      onCommand: (_conn, line) => {
        if (line === 'AUTH LOGIN') { stage = 1; return '334 VXNlcm5hbWU6\r\n' }
        if (stage === 1 && line === userLine) { stage = 2; return '334 UGFzc3dvcmQ6\r\n' }
        if (stage === 2 && line === passLine) return '421 4.7.0 Too busy SECRET-AUTH-TEXT\r\n'
        return undefined
      },
    })
    const tx = transport()
    const account = makeAccount(server.port)
    const err = await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'connection', MSG.busy, ['SECRET-AUTH-TEXT', 'Too busy', '421'])
    assert.equal(err.receipt, undefined)
    assert.deepEqual(server.last.encryptedCommands, ['EHLO localhost', 'AUTH LOGIN', userLine, passLine])
    assert.deepEqual(server.last.bodies, [])
  })
})

test('auth: LOGIN challenges must be a single valid base64 334 line before the password is sent', async (t) => {
  const userLine = b64('smtp-user')
  const cases: Array<{ name: string; first?: string; second?: string }> = [
    { name: 'malformed base64 challenge', second: '334 not-base64!!! SECRET-CHALLENGE\r\n' },
    { name: 'multi-line challenge', second: '334-VXNlcm5hbWU6\r\n334 UGFzc3dvcmQ6\r\n' },
    { name: 'non-334 success code', second: '235 2.7.0 Authenticated early\r\n' },
    { name: '354 intermediate code', second: '354 Continue SECRET-CHALLENGE\r\n' },
    { name: '535 rejection of username step', second: '535 5.7.8 Authentication credentials invalid SECRET-AUTH-TEXT\r\n' },
    { name: 'first challenge is multi-line', first: '334-VXNlcm5hbWU6\r\n334 UGFzc3dvcmQ6\r\n' },
    { name: 'first challenge is not 334', first: '250 2.7.0 No challenge needed\r\n' },
  ]
  for (const entry of cases) {
    await t.test(entry.name, async (tt) => {
      let stage = 0
      const server = await startMock(tt, {
        implicit: true,
        tlsCaps: LOGIN_ONLY_CAPS,
        onCommand: (_conn, line) => {
          if (line === 'AUTH LOGIN') return entry.first ?? '334 VXNlcm5hbWU6\r\n'
          if (line === userLine && stage === 0) { stage = 1; return entry.second ?? '334 UGFzc3dvcmQ6\r\n' }
          return undefined
        },
      })
      const tx = transport()
      const account = makeAccount(server.port)
      const err = await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'authentication', MSG.authRejected, ['SECRET-CHALLENGE', 'SECRET-AUTH-TEXT', 'VXNlcm5hbWU6', 'not-base64'])
      assert.equal(err.receipt, undefined)
      const conn = server.last
      assert.ok(!conn.encryptedCommands.includes(b64('smtp-pass')), 'password must not be sent after a bad challenge')
      assert.ok(!startsWithAny(conn.encryptedCommands, MAIL_COMMANDS))
      assert.deepEqual(conn.bodies, [])
      if (entry.name.startsWith('first challenge')) assert.deepEqual(conn.encryptedCommands, ['EHLO localhost', 'AUTH LOGIN'])
      else assert.deepEqual(conn.encryptedCommands, ['EHLO localhost', 'AUTH LOGIN', userLine])
    })
  }
})

test('auth: empty or padded single-line LOGIN challenges are accepted', async (t) => {
  const cases: Array<{ name: string; first: string; second: string }> = [
    { name: 'bare 334 then padded password prompt', first: '334\r\n', second: '334 UGFzc3dvcmQ6\r\n' },
    { name: 'empty-space 334 then bare 334', first: '334 \r\n', second: '334\r\n' },
    { name: 'padded base64 challenges', first: '334 VXNlcm5hbWU6IA==\r\n', second: '334 UGFzc3dvcmQ6IA==\r\n' },
  ]
  for (const entry of cases) {
    await t.test(entry.name, async (tt) => {
      let stage = 0
      const server = await startMock(tt, {
        implicit: true,
        tlsCaps: LOGIN_ONLY_CAPS,
        onCommand: (_conn, line) => {
          if (line === 'AUTH LOGIN') { stage = 1; return entry.first }
          if (stage === 1) { stage = 2; return entry.second }
          if (stage === 2) { stage = 3; return '235 2.7.0 Authenticated\r\n' }
          return undefined
        },
      })
      await transport().deliver(makeJob(), makeAccount(server.port), SECRETS)
      const conn = server.last
      assert.deepEqual(conn.encryptedCommands.slice(0, 4), ['EHLO localhost', 'AUTH LOGIN', b64('smtp-user'), b64('smtp-pass')])
      assert.ok(startsWithAny(conn.encryptedCommands, MAIL_COMMANDS))
    })
  }
})

test('auth: LOGIN interrupted mid-exchange is a static connection failure, not authRejected or uncertain', async (t) => {
  const userLine = b64('smtp-user')
  const cases: Array<{ name: string; failOn: 'AUTH LOGIN' | typeof userLine | 'password'; disconnect: 'end' | 'destroy' }> = [
    { name: 'server ends after AUTH LOGIN', failOn: 'AUTH LOGIN', disconnect: 'end' },
    { name: 'server resets while awaiting password', failOn: userLine, disconnect: 'destroy' },
    { name: 'server ends after password', failOn: 'password', disconnect: 'end' },
  ]
  for (const entry of cases) {
    await t.test(entry.name, async (tt) => {
      const server = await startMock(tt, {
        implicit: true,
        tlsCaps: LOGIN_ONLY_CAPS,
        onCommand: (conn, line) => {
          const hit = entry.failOn === 'password' ? line === b64('smtp-pass') : line === entry.failOn
          if (!hit) return undefined
          if (entry.disconnect === 'end') conn.endSoon()
          else conn.destroy()
          return true
        },
      })
      const tx = transport()
      const account = makeAccount(server.port)
      const err = await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'connection', MSG.session, ['SECRET', 'smtp-pass', 'smtp-user'])
      assert.equal(err.receipt, undefined)
      assert.ok(!startsWithAny(server.last.encryptedCommands, MAIL_COMMANDS))
      await expectConnection(tx.verify(account, SECRETS), 'connection', MSG.session)
    })
  }
})

// ---------------------------------------------------------------------------
// STARTTLS, certificate verification and verify() classification.
// ---------------------------------------------------------------------------

test('starttls: a plaintext capability list without STARTTLS is refused before any AUTH or mail command', async (t) => {
  const configs: MockConfig[] = [
    { plainCaps: ['250-mock.local greets you', '250 AUTH PLAIN LOGIN'] },
    { plainCaps: ['250-mock.local greets you', '250 AUTH PLAIN LOGIN'], tlsCaps: ['250-mock.local greets you', '250 AUTH PLAIN LOGIN'] },
  ]
  for (const config of configs) {
    const server = await startMock(t, config)
    const tx = transport()
    const account = makeAccount(server.port, { smtpSecure: false })
    const err = await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'connection', MSG.startTlsUnavailable, ['SECRET', 'smtp-pass', 'smtp-user', 'AUTH'])
    assert.equal(err.receipt, undefined)
    await expectConnection(tx.verify(account, SECRETS), 'connection', MSG.session, ['SECRET', 'smtp-pass', 'smtp-user', 'AUTH'])
    assert.equal(server.conns.length, 2)
    for (const conn of server.conns) {
      assert.equal(conn.upgraded, false)
      assert.deepEqual(conn.plaintextCommands, ['EHLO localhost'])
      assert.deepEqual(conn.encryptedCommands, [])
      const plaintext = Buffer.concat(conn.plaintextBytes).toString('latin1')
      for (const needle of ['AUTH', 'MAIL FROM', 'RCPT TO', 'DATA', 'smtp-pass', b64('\0smtp-user\0smtp-pass')]) {
        assert.ok(!plaintext.toUpperCase().includes(needle.toUpperCase()), `plaintext leaked ${needle}`)
      }
      assert.equal(conn.bodies.length, 0)
    }
  }
})

test('starttls: explicit 454 or 502 refusals map to startTlsRefused without leaking the reply text', async (t) => {
  for (const reply of ['454 4.7.0 TLS not available right now SECRET-STARTTLS-TEXT\r\n', '502 5.5.1 STARTTLS not supported SECRET-STARTTLS-TEXT\r\n', '530 5.7.0 Upgrade required SECRET-STARTTLS-TEXT\r\n']) {
    const server = await startMock(t, {
      onCommand: (_conn, line) => (line === 'STARTTLS' ? reply : undefined),
    })
    const tx = transport()
    const account = makeAccount(server.port, { smtpSecure: false })
    const err = await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'connection', MSG.startTlsRefused, ['SECRET', 'TLS not available', 'STARTTLS not supported', 'smtp-pass', 'smtp-user'])
    assert.equal(err.receipt, undefined)
    await expectConnection(tx.verify(account, SECRETS), 'connection', MSG.session, ['SECRET', 'TLS not available', 'smtp-pass'])
    for (const conn of server.conns) {
      assert.deepEqual(conn.plaintextCommands, ['EHLO localhost', 'STARTTLS'])
      assert.deepEqual(conn.encryptedCommands, [])
      assert.equal(conn.upgraded, false)
      assert.equal(conn.bodies.length, 0)
      const plaintext = Buffer.concat(conn.plaintextBytes).toString('latin1')
      assert.ok(!plaintext.includes('AUTH'))
      assert.ok(!plaintext.includes(b64('smtp-pass')))
    }
  }
})

test('starttls: a 421 response to STARTTLS is a busy connection result and sends nothing further', async (t) => {
  const server = await startMock(t, {
    onCommand: (_conn, line) => (line === 'STARTTLS' ? '421 4.7.0 Too busy right now SECRET-STARTTLS-TEXT\r\n' : undefined),
  })
  const tx = transport()
  const account = makeAccount(server.port, { smtpSecure: false })
  const err = await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'connection', MSG.busy, ['SECRET', 'smtp-pass', 'smtp-user'])
  assert.equal(err.receipt, undefined)
  await expectConnection(tx.verify(account, SECRETS), 'connection', MSG.session, ['SECRET'])
  for (const conn of server.conns) {
    assert.deepEqual(conn.plaintextCommands, ['EHLO localhost', 'STARTTLS'])
    assert.deepEqual(conn.encryptedCommands, [])
    assert.equal(conn.bodies.length, 0)
  }
})

test('starttls: an untrusted, missing or wrong CA fails both explicit and implicit TLS before credentials are sent', async (t) => {
  const explicit = await startMock(t, { starttls: true })
  const implicit = await startMock(t, { implicit: true })
  for (const server of [explicit, implicit]) {
    const account = makeAccount(server.port, { smtpSecure: server === implicit })
    const untrusted = new SmtpTransport({ ca: OTHER_CA, timeouts: FAST })
    const systemOnly = new SmtpTransport({ timeouts: FAST })
    // An explicitly undefined CA must fall back to the system trust store, which does not trust the loopback fixture.
    const explicitUndefined = new SmtpTransport({ ca: undefined, timeouts: FAST } as unknown as SmtpTransportOptions)
    for (const tx of [untrusted, explicitUndefined, systemOnly]) {
      await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'connection', MSG.session, ['SECRET', 'smtp-pass', 'smtp-user', 'certificate', 'self signed', 'self-signed', 'ERR_TLS'])
      await expectConnection(tx.verify(account, SECRETS), 'connection', MSG.session, ['SECRET', 'smtp-pass', 'smtp-user', 'certificate', 'self signed', 'self-signed', 'ERR_TLS'])
    }
  }
  for (const conn of explicit.conns) {
    assert.ok(!startsWithAny(conn.encryptedCommands, ['AUTH', 'MAIL', 'RCPT', 'DATA']))
    assert.ok(!conn.plaintextCommands.includes('AUTH PLAIN'))
    const plaintext = Buffer.concat(conn.plaintextBytes).toString('latin1')
    assert.ok(!plaintext.includes('AUTH'))
    assert.equal(conn.bodies.length, 0)
  }
  for (const conn of implicit.conns) {
    assert.deepEqual(conn.commands, [])
    assert.equal(conn.ended, true)
    assert.equal(conn.bodies.length, 0)
  }
})

test('starttls: a 220 reply with an injected plaintext banner is rejected as a protocol fault without upgrading or authenticating', async (t) => {
  const injected = '250 fake.local\r\n250 AUTH PLAIN LOGIN\r\n'
  const server = await startMock(t, { starttls: true, starttlsBanner: injected })
  const tx = transport()
  const account = makeAccount(server.port, { smtpSecure: false })
  const err = await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'connection', MSG.session, ['SECRET', 'fake.local', 'smtp-pass', 'smtp-user'])
  assert.equal(err.receipt, undefined)
  await expectConnection(tx.verify(account, SECRETS), 'connection', MSG.session, ['SECRET', 'fake.local'])
  for (const conn of server.conns) {
    assert.deepEqual(conn.plaintextCommands, ['EHLO localhost', 'STARTTLS'])
    assert.ok(!startsWithAny(conn.encryptedCommands, ['AUTH', 'MAIL', 'RCPT', 'DATA']), `unexpected encrypted commands ${JSON.stringify(conn.encryptedCommands)}`)
    assert.equal(conn.lastUser, '')
    assert.equal(conn.bodies.length, 0)
    const plaintext = Buffer.concat(conn.plaintextBytes).toString('latin1')
    assert.ok(!plaintext.includes(b64('smtp-user')))
    assert.ok(!plaintext.includes(b64('smtp-pass')))
    assert.ok(!plaintext.includes('\0smtp-user\0'))
  }
})

test('starttls: a 220 reply followed by immediate close during the handshake is a plain session failure', async (t) => {
  for (const mode of ['destroy', 'end'] as const) {
    const server = await startMock(t, {
      onCommand: (conn, line) => {
        if (line !== 'STARTTLS') return undefined
        conn.send('220 2.0.0 Ready to start TLS\r\n')
        if (mode === 'destroy') conn.destroy()
        else conn.endSoon()
        return true
      },
    })
    const tx = transport({ timeouts: FAST })
    const account = makeAccount(server.port, { smtpSecure: false })
    // The server already completed a plaintext dialogue and accepted STARTTLS, so a reset or FIN of the new TLS
    // socket is a failure of this session, not an unreachable server. It must never be offered for automatic retry.
    const err = await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'connection', MSG.session, ['SECRET', 'smtp-pass', 'smtp-user'])
    assert.equal(err.receipt, undefined)
    await expectConnection(tx.verify(account, SECRETS), 'connection', MSG.session, ['SECRET', 'smtp-pass', 'smtp-user'])
    for (const conn of server.conns) {
      assert.equal(conn.upgraded, false)
      assert.ok(!startsWithAny(conn.encryptedCommands, ['AUTH', 'MAIL', 'RCPT', 'DATA']))
      assert.ok(!conn.plaintextCommands.includes('AUTH PLAIN'))
      assert.equal(conn.lastUser, '')
      assert.equal(conn.bodies.length, 0)
    }
  }
})

test('verify: successful explicit STARTTLS and implicit TLS authenticate and say goodbye without sending mail', async (t) => {
  for (const implicit of [false, true]) {
    const server = await startMock(t, implicit ? { implicit: true } : { starttls: true, plainCaps: ['250-mock.local greets you', '250-STARTTLS', '250 AUTH LOGIN PLAIN'] })
    const tx = transport()
    const account = makeAccount(server.port, { smtpSecure: implicit })
    assert.equal(await tx.verify(account, SECRETS), undefined)
    await tick(20)
    assert.equal(server.conns.length, 1)
    const conn = server.last
    assert.equal(conn.encryptedCommands[0], 'EHLO localhost')
    assert.ok(conn.encryptedCommands[1] === `AUTH PLAIN ${b64('\0smtp-user\0smtp-pass')}` || conn.encryptedCommands[1] === 'AUTH LOGIN')
    assert.equal(conn.encryptedCommands.at(-1), 'QUIT')
    assert.ok(!startsWithAny(conn.encryptedCommands, MAIL_COMMANDS))
    assert.equal(conn.bodies.length, 0)
    assert.equal(conn.lastUser, 'smtp-user')
    assert.equal(conn.lastPassword, 'smtp-pass')
    if (implicit) assert.deepEqual(conn.plaintextCommands, [])
    else {
      assert.deepEqual(conn.plaintextCommands, ['EHLO localhost', 'STARTTLS'])
      assert.equal(conn.upgraded, true)
      const plaintext = Buffer.concat(conn.plaintextBytes).toString('latin1')
      assert.ok(!plaintext.includes('AUTH'))
      assert.ok(!plaintext.includes(b64('smtp-pass')))
    }
  }
})

test('verify: authentication rejections keep their explicit authentication codes and do not retry', async (t) => {
  const cases: Array<{ label: string; config: MockConfig; secrets: AccountSecrets; message: string }> = [
    { label: 'wrong password', config: { starttls: true, rejectPassword: 'other-wrong' }, secrets: { ...SECRETS, smtpPassword: 'other-wrong' }, message: MSG.authRejected },
    { label: 'unsupported mechanism', config: { starttls: true, tlsCaps: ['250-mock.local greets you', '250 AUTH CRAM-MD5'] }, secrets: SECRETS, message: MSG.authUnsupported },
    { label: 'non-string user', config: { starttls: true }, secrets: { ...SECRETS, smtpUsername: null as unknown as string }, message: MSG.authFailed },
    { label: 'NUL in password', config: { starttls: true }, secrets: { ...SECRETS, smtpPassword: 'smtp\u0000pass' }, message: MSG.authFailed },
  ]
  for (const entry of cases) {
    const server = await startMock(t, entry.config)
    const tx = transport()
    const account = makeAccount(server.port, { smtpSecure: false })
    const err = await expectConnection(tx.verify(account, entry.secrets), 'authentication', entry.message, ['SECRET', 'other-wrong', 'smtp-pass', 'smtp-user', b64('smtp-pass'), b64('other-wrong'), 'smtp\u0000pass'])
    assert.equal(err.receipt, undefined)
    await tick(20)
    assert.equal(server.conns.length, 1, `${entry.label}: verify must not retry`)
    const conn = server.last
    assert.ok(!startsWithAny(conn.encryptedCommands, MAIL_COMMANDS))
    assert.equal(conn.bodies.length, 0)
    const plaintext = Buffer.concat(conn.plaintextBytes).toString('latin1')
    assert.ok(!plaintext.includes('AUTH'))
    assert.ok(!plaintext.includes(b64('other-wrong')) && !plaintext.includes(b64('smtp-pass')) && !plaintext.includes(b64('smtp\u0000pass')))
  }
})

test('verify: every non-authentication failure collapses to one session failure and never reports uncertain or retries', async (t) => {
  const greetingCases: Array<{ label: string; config: MockConfig; deliverMessage: string }> = [
    { label: '421 greeting', config: { starttls: true, greeting: '421 4.3.2 Service not available SECRET-GREETING\r\n' }, deliverMessage: MSG.busy },
    { label: '554 greeting', config: { starttls: true, greeting: '554 5.3.2 No service SECRET-GREETING\r\n' }, deliverMessage: MSG.greeting },
    { label: '421 auth', config: { starttls: true, onCommand: (conn, line) => (line.startsWith('AUTH PLAIN') ? '421 4.7.0 Busy SECRET-AUTH-TEXT\r\n' : undefined) }, deliverMessage: MSG.busy },
    { label: '535 auth', config: { starttls: true, onCommand: (conn, line) => (line.startsWith('AUTH PLAIN') ? '535 5.7.8 Bad SECRET-AUTH-TEXT\r\n' : undefined) }, deliverMessage: MSG.authRejected },
    { label: '454 STARTTLS', config: { onCommand: (_conn, line) => (line === 'STARTTLS' ? '454 4.7.0 Try later SECRET-STARTTLS-TEXT\r\n' : undefined) }, deliverMessage: MSG.startTlsRefused },
    { label: 'no STARTTLS', config: { plainCaps: ['250-mock.local greets you', '250 AUTH PLAIN LOGIN'] }, deliverMessage: MSG.startTlsUnavailable },
    { label: 'bad EHLO', config: { starttls: true, onCommand: (_conn, line) => (line.startsWith('EHLO ') ? '502 5.5.1 Not implemented SECRET-EHLO-TEXT\r\n' : undefined) }, deliverMessage: MSG.session },
  ]
  for (const entry of greetingCases) {
    const server = await startMock(t, entry.config)
    const tx = transport({ timeouts: FAST })
    const account = makeAccount(server.port, { smtpSecure: false })
    // Rejected credentials keep their explicit authentication result even on verify; every other fault collapses.
    const err = entry.label === '535 auth'
      ? await expectConnection(tx.verify(account, SECRETS), 'authentication', MSG.authRejected, ['SECRET', 'Bad'])
      : await expectConnection(tx.verify(account, SECRETS), 'connection', MSG.session, ['SECRET', 'Try later', 'Bad', 'Service not available'])
    assert.equal(err.receipt, undefined)
    try {
      await expectConnection(tx.deliver(makeJob(), account, SECRETS), entry.label === '535 auth' ? 'authentication' : 'connection', entry.deliverMessage, ['SECRET', entry.label === '421 auth' ? 'Bad' : 'smtp-pass', 'smtp-user'])
    } catch (error) {
      throw new Error(`case ${entry.label}: ${String(error)}`)
    }
    await tick(20)
    assert.equal(server.conns.length, 2, `${entry.label}: one connection per call, no retry`)
    for (const conn of server.conns) {
      assert.ok(!conn.encryptedCommands.some(command => command === 'DATA'))
      assert.equal(conn.bodies.length, 0)
    }
  }
})

test('verify: a hung greeting, stalled EHLO or unanswered STARTTLS fails within the bounded budget', async (t) => {
  const silent = await startMock(t, { greeting: false })
  const tx = transport({ timeouts: FAST })
  const account = makeAccount(silent.port)
  const started = Date.now()
  await expectConnection(tx.verify(account, SECRETS), 'connection', MSG.session, ['timeout', 'ECONN'])
  assert.ok(Date.now() - started < 2500, 'verify should honor the greeting budget')
  await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'connection', MSG.session)
  await tick(20)
  assert.equal(silent.conns.length, 2)

  // Plaintext session where the server never answers EHLO.
  const muteEhlo = await startMock(t, { onCommand: (_conn, line) => (line.startsWith('EHLO ') ? true : undefined) })
  const muteAccount = makeAccount(muteEhlo.port, { smtpSecure: false })
  const txMute = transport({ timeouts: FAST })
  await expectConnection(txMute.verify(muteAccount, SECRETS), 'connection', MSG.session)
  await expectConnection(txMute.deliver(makeJob(), muteAccount, SECRETS), 'connection', MSG.session)
  await tick(20)
  assert.equal(muteEhlo.conns.length, 2)
  for (const conn of muteEhlo.conns) {
    assert.deepEqual(conn.plaintextCommands, ['EHLO localhost'])
    assert.deepEqual(conn.encryptedCommands, [])
    assert.equal(conn.bodies.length, 0)
  }

  // Server acknowledges STARTTLS with 220 but never completes the TLS handshake.
  const stalled = await startMock(t, { onCommand: (conn, line) => { if (line === 'STARTTLS') { conn.send('220 2.0.0 Ready to start TLS\r\n'); return true } return undefined } })
  const stalledAccount = makeAccount(stalled.port, { smtpSecure: false })
  const txStalled = transport({ timeouts: FAST })
  const began = Date.now()
  await expectConnection(txStalled.verify(stalledAccount, SECRETS), 'connection', MSG.session)
  assert.ok(Date.now() - began < 2500)
  const err = await expectConnection(txStalled.deliver(makeJob(), stalledAccount, SECRETS), 'connection', MSG.session)
  assert.equal(err.receipt, undefined)
  await tick(20)
  assert.equal(stalled.conns.length, 2)
  for (const conn of stalled.conns) {
    // After STARTTLS the client may send TLS ClientHello bytes before the stalled handshake times out; only SMTP commands matter here.
    assert.deepEqual(conn.plaintextCommands.slice(0, 2), ['EHLO localhost', 'STARTTLS'])
    assert.equal(conn.plaintextCommands.slice(2).some(line => /^(?:AUTH|MAIL|RCPT|DATA)\b/i.test(line)), false)
    assert.ok(!startsWithAny(conn.encryptedCommands, ['AUTH', 'MAIL', 'RCPT', 'DATA']))
    assert.equal(conn.lastUser, '')
    assert.equal(conn.bodies.length, 0)
  }
})

// ---------------------------------------------------------------------------
// Envelope commands (MAIL FROM, RCPT TO, DATA) and exact receipts.
// ---------------------------------------------------------------------------

test('envelope: mixed recipient replies return the exact accepted and rejected lists in order', async (t) => {
  const recipients = ['alice@example.test', 'bob@example.test', 'carol@example.test', 'dave@example.test']
  const server = await startMock(t, { implicit: true,
    rcptReplies: {
      'alice@example.test': '250 2.1.5 Alice OK\r\n',
      'bob@example.test': '550 5.1.1 No such user here SECRET-RCPT-TEXT\r\n',
      'carol@example.test': '450 4.2.0 Mailbox temporarily unavailable SECRET-RCPT-TEXT\r\n',
      'dave@example.test': '251 2.1.5 Will forward to dave\r\n',
    },
  })
  const tx = transport()
  const account = makeAccount(server.port)
  const receipt: DeliveryReceipt = await tx.deliver(makeJob({ recipients }), account, SECRETS)
  assert.deepEqual(receipt, { accepted: ['alice@example.test', 'dave@example.test'], rejected: ['bob@example.test', 'carol@example.test'] })
  assert.notEqual(receipt.accepted, recipients)
  assert.notEqual(receipt.rejected, recipients)
  assert.equal('receipt' in receipt, false)
  const conn = server.last
  assert.deepEqual(conn.encryptedCommands, [
    'EHLO localhost',
    `AUTH PLAIN ${b64('\0smtp-user\0smtp-pass')}`,
    'MAIL FROM:<sender@example.test>',
    'RCPT TO:<alice@example.test>',
    'RCPT TO:<bob@example.test>',
    'RCPT TO:<carol@example.test>',
    'RCPT TO:<dave@example.test>',
    'DATA',
    'QUIT',
  ])
  assert.equal(conn.bodies.length, 1)
  assert.equal(conn.bodies[0]?.toString('latin1'), 'Subject: hello\r\nFrom: sender@example.test\r\n\r\nBody line\r\n')
  assert.equal(conn.quit, true)
  assert.ok(!JSON.stringify(receipt).includes('SECRET'))
})

test('envelope: every recipient refused before DATA is a rejected error with an explicit receipt and no body sent', async (t) => {
  const recipients = ['alice@example.test', 'bob@example.test', 'carol@example.test']
  const server = await startMock(t, { implicit: true,
    rcptReplies: {
      'alice@example.test': '550 5.1.1 User unknown SECRET-RCPT-TEXT\r\n',
      'bob@example.test': '450 4.2.0 Try later SECRET-RCPT-TEXT\r\n',
      'carol@example.test': '553 5.1.3 Mailbox name not allowed SECRET-RCPT-TEXT\r\n',
    },
  })
  const tx = transport()
  const account = makeAccount(server.port)
  const err = await expectConnection(tx.deliver(makeJob({ recipients }), account, SECRETS), 'rejected', MSG.recipientsRefused, ['SECRET', 'User unknown', 'Try later', 'smtp-pass', 'smtp-user'])
  assert.deepEqual(err.receipt, { accepted: [], rejected: ['alice@example.test', 'bob@example.test', 'carol@example.test'] })
  assert.notEqual(err.receipt?.rejected, recipients)
  const conn = server.last
  assert.deepEqual(conn.encryptedCommands, [
    'EHLO localhost',
    `AUTH PLAIN ${b64('\0smtp-user\0smtp-pass')}`,
    'MAIL FROM:<sender@example.test>',
    'RCPT TO:<alice@example.test>',
    'RCPT TO:<bob@example.test>',
    'RCPT TO:<carol@example.test>',
    'QUIT',
  ])
  assert.equal(conn.bodies.length, 0)
  assert.equal(conn.wireBodies.length, 0)
  assert.ok(!conn.encryptedCommands.includes('DATA'))
  assert.ok(!conn.commands.includes('DATA'))
  assert.equal(conn.quit, true)
})

test('envelope: a refused sender is rejected before any recipient is tried and carries no receipt', async (t) => {
  for (const [reply, expected] of [
    ['550 5.1.0 Sender address rejected SECRET-MAIL-TEXT\r\n', MSG.senderRefused],
    ['451 4.1.0 Sender temporarily blocked SECRET-MAIL-TEXT\r\n', MSG.senderRefused],
    ['553 5.7.1 Sender not permitted SECRET-MAIL-TEXT\r\n', MSG.senderRefused],
  ] as const) {
    const server = await startMock(t, { implicit: true,  mailReply: reply })
    const tx = transport()
    const account = makeAccount(server.port)
    const err = await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'rejected', expected, ['SECRET', 'Sender', 'smtp-pass', 'smtp-user'])
    assert.equal(err.receipt, undefined)
    const conn = server.last
    assert.deepEqual(conn.encryptedCommands, ['EHLO localhost', `AUTH PLAIN ${b64('\0smtp-user\0smtp-pass')}`, 'MAIL FROM:<sender@example.test>', 'QUIT'])
    assert.ok(!conn.commands.some(line => line.startsWith('RCPT') || line === 'DATA'))
    assert.equal(conn.bodies.length, 0)
    assert.equal(conn.quit, true)
  }
})

test('envelope: a 421 to MAIL, RCPT or DATA is a busy connection error and nothing after it is sent', async (t) => {
  const cases: Array<{ label: string; config: MockConfig }> = [
    { label: 'MAIL', config: { implicit: true, mailReply: '421 4.3.2 Sender busy SECRET-MAIL-TEXT\r\n' } },
    { label: 'RCPT', config: { implicit: true, rcptReplies: { 'alice@example.test': '250 OK\r\n', 'bob@example.test': '421 4.3.2 Recipient busy SECRET-RCPT-TEXT\r\n' } } },
    { label: 'DATA', config: { implicit: true, onCommand: (_conn, line) => (line === 'DATA' ? '421 4.3.2 Data busy SECRET-DATA-TEXT\r\n' : undefined) } },
  ]
  for (const entry of cases) {
    const server = await startMock(t, entry.config)
    const tx = transport()
    const account = makeAccount(server.port)
    let err: DeliveryConnectionError
    try {
      err = await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'connection', MSG.busy, ['SECRET', 'busy', 'smtp-pass', 'smtp-user'])
    } catch (error) {
      throw new Error(`${entry.label}: ${String(error)} commands=${JSON.stringify(server.last.commands)}`)
    }
    assert.equal(err.receipt, undefined)
    const conn = server.last
    assert.ok(conn.encryptedCommands.includes('QUIT'), `${entry.label}: should say goodbye after a 421` )
    assert.ok(conn.encryptedCommands.at(-1) === 'QUIT')
    assert.equal(conn.bodies.length, 0)
    assert.equal(conn.wireBodies.length, 0)
    if (entry.label !== 'DATA') assert.ok(!conn.commands.includes('DATA'))
    if (entry.label === 'MAIL') assert.ok(!conn.commands.some(line => line.startsWith('RCPT')))
    if (entry.label === 'RCPT') assert.equal(conn.commands.filter(line => line.startsWith('RCPT')).length, 2)
  }
})

test('envelope: a non-354 DATA refusal is a rejected error before any body bytes are sent', async (t) => {
  for (const reply of ['550 5.5.1 DATA refused SECRET-DATA-TEXT\r\n', '451 4.3.0 DATA temporarily refused SECRET-DATA-TEXT\r\n', '503 5.5.1 Bad sequence SECRET-DATA-TEXT\r\n', '554 5.5.1 Transaction failed SECRET-DATA-TEXT\r\n']) {
    const server = await startMock(t, { implicit: true,  onCommand: (_conn, line) => (line === 'DATA' ? reply : undefined) })
    const tx = transport()
    const account = makeAccount(server.port)
    const err = await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'rejected', MSG.dataRefused, ['SECRET', 'DATA refused', 'Bad sequence', 'failed', 'smtp-pass'])
    assert.equal(err.receipt, undefined)
    const conn = server.last
    assert.equal(conn.encryptedCommands.at(-1), 'QUIT')
    assert.equal(conn.commands.at(-2), 'DATA')
    assert.equal(conn.bodies.length, 0)
    assert.equal(conn.wireBodies.length, 0)
    assert.equal(conn.quit, true)
  }
})

test('envelope: invalid success codes from MAIL, RCPT or DATA are session faults, not receipts or uncertain sends', async (t) => {
  const cases: Array<{ label: string; config: MockConfig }> = [
    { label: 'MAIL 354', config: { implicit: true, mailReply: '354 2.1.0 Not a valid sender reply SECRET-MAIL-TEXT\r\n' } },
    { label: 'MAIL 300', config: { implicit: true, mailReply: '300 2.1.0 Strange code SECRET-MAIL-TEXT\r\n' } },
    { label: 'RCPT 300', config: { implicit: true, rcptReplies: { 'alice@example.test': '300 Strange code SECRET-RCPT-TEXT\r\n' } } },
    { label: 'RCPT 199', config: { implicit: true, rcptReplies: { 'alice@example.test': '199 Strange code SECRET-RCPT-TEXT\r\n' } } },
    { label: 'DATA 250', config: { implicit: true, onCommand: (_conn, line) => (line === 'DATA' ? '250 2.0.0 Accepted without asking for body SECRET-DATA-TEXT\r\n' : undefined) } },
    { label: 'DATA 300', config: { implicit: true, onCommand: (_conn, line) => (line === 'DATA' ? '300 Strange code SECRET-DATA-TEXT\r\n' : undefined) } },
  ]
  for (const entry of cases) {
    const server = await startMock(t, entry.config)
    const tx = transport()
    const account = makeAccount(server.port)
    const err = await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'connection', MSG.session, ['SECRET', 'Strange', 'Not a valid', 'smtp-pass'])
    assert.equal(err.receipt, undefined)
    const conn = server.last
    assert.ok(conn.encryptedCommands.at(-1) === 'QUIT', `${entry.label}: should close with QUIT, got ${JSON.stringify(conn.encryptedCommands)}`)
    assert.equal(conn.bodies.length, 0)
    assert.equal(conn.wireBodies.length, 0)
    if (entry.label.startsWith('MAIL')) assert.ok(!conn.commands.includes('RCPT') && !conn.commands.some(line => line.startsWith('RCPT')))
    if (entry.label.startsWith('RCPT')) assert.ok(conn.commands.filter(line => line.startsWith('RCPT')).length === 1)
    if (entry.label.startsWith('DATA')) assert.ok(conn.commands.includes('DATA'))
  }
})

test('envelope: successful delivery uses the account address verbatim and preserves recipient order and duplicates', async (t) => {
  const server = await startMock(t, { implicit: true })
  const tx = transport()
  const account = makeAccount(server.port, { email: 'First.Last+tag@example.test' })
  const recipients = ['b@example.test', 'a@example.test', 'b@example.test']
  const job = makeJob({ recipients })
  const rawBefore: Buffer = Buffer.from(job.raw)
  assert.ok(Buffer.isBuffer(job.raw))
  const receipt: DeliveryReceipt = await tx.deliver(job, account, SECRETS)
  assert.deepEqual(receipt, { accepted: ['b@example.test', 'a@example.test', 'b@example.test'], rejected: [] })
  assert.equal(receipt.accepted !== recipients, true)
  assert.deepEqual(job.recipients, ['b@example.test', 'a@example.test', 'b@example.test'])
  assert.deepEqual(job.raw, rawBefore)
  assert.deepEqual(Object.keys(receipt).sort(), ['accepted', 'rejected'])
  const conn = server.last
  assert.equal(conn.commands[2], 'MAIL FROM:<First.Last+tag@example.test>')
  assert.deepEqual(conn.commands.filter(line => line.startsWith('RCPT')).map(line => line.slice(8)), ['<b@example.test>', '<a@example.test>', '<b@example.test>'])
  assert.equal(conn.bodies.length, 1)
  assert.equal(conn.bodies[0]?.equals(rawBefore), true)
})

// ---------------------------------------------------------------------------
// Once the server answers DATA with 354, only a single complete 2xx final reply is success.
// Everything else is delivery-uncertain; nothing after 354 is ever a certain failure.
// ---------------------------------------------------------------------------

test('uncertain: a non-2xx final reply after 354 is uncertainReply with no receipt and no reuse of the connection', async (t) => {
  for (const reply of ['450 4.2.0 Mailbox temporarily unavailable SECRET-FINAL-TEXT\r\n', '550 5.7.1 Message rejected after body SECRET-FINAL-TEXT\r\n', '421 4.7.0 Service is shutting down SECRET-FINAL-TEXT\r\n', '554 5.5.1 Transaction failed SECRET-FINAL-TEXT\r\n', '354 3.0.0 Not a final code SECRET-FINAL-TEXT\r\n']) {
    const server = await startMock(t, { implicit: true, finalReply: reply })
    const tx = transport()
    const account = makeAccount(server.port)
    const raw = Buffer.from('Subject: uncertain\r\n\r\nSECRET-BODY-TEXT\r\n')
    const err = await expectUncertain(tx.deliver(makeJob({ raw }), account, SECRETS), MSG.uncertainReply, ['SECRET', 'rejected after body', 'shutting down', 'SECRET-BODY-TEXT', 'smtp-pass', 'smtp-user'])
    assert.equal(err.rejected, undefined)
    assert.equal('receipt' in err, false)
    assert.deepEqual(Object.keys(err).sort(), ['name', 'rejected'])
    const conn = server.last
    assert.equal(conn.bodies.length, 1)
    assert.equal(conn.bodies[0]?.equals(raw), true)
    assert.equal(conn.encryptedCommands.at(-1), 'DATA')
    assert.ok(!conn.commands.includes('QUIT'))
    assert.equal(conn.quit, false)
    assert.equal(conn.encryptedCommands.filter(line => line === 'DATA').length, 1)
    assert.equal(server.conns.length, 1)
  }
})

test('uncertain: rejected recipients known before DATA are carried by the uncertain error without a receipt', async (t) => {
  const recipients = ['alice@example.test', 'bob@example.test', 'carol@example.test']
  const rcptReplies = {
    'alice@example.test': '250 Alice OK\r\n',
    'bob@example.test': '550 5.1.1 Bob unknown\r\n',
    'carol@example.test': '450 4.2.0 Carol busy\r\n',
  }
  for (const [label, config] of [
    ['non-2xx final', { implicit: true, rcptReplies, finalReply: '550 5.7.1 Rejected after body SECRET-FINAL-TEXT\r\n' }],
    ['missing final (timeout)', { implicit: true, rcptReplies, onData: () => true }],
    ['reset after body', { implicit: true, rcptReplies, onData: (conn: MockConn) => { conn.destroy(); return true } }],
  ] as Array<[string, MockConfig]>) {
    const server = await startMock(t, config)
    const tx = transport({ timeouts: QUICK })
    const account = makeAccount(server.port)
    const raw = Buffer.from('Subject: partial\r\n\r\nBody\r\n')
    const err = await expectUncertain(tx.deliver(makeJob({ recipients, raw }), account, SECRETS), label === 'non-2xx final' ? MSG.uncertainReply : MSG.uncertainBody, ['SECRET', 'Rejected after body', 'Bob unknown', 'Carol busy', 'smtp-pass'])
    assert.deepEqual(err.rejected, ['bob@example.test', 'carol@example.test'])
    assert.notEqual(err.rejected, recipients)
    assert.equal('receipt' in err, false)
    assert.ok('rejected' in err)
    assert.deepEqual(Object.keys(err).sort(), ['name', 'rejected'])
    const conn = server.last
    assert.equal(conn.bodies.length, 1)
    assert.equal(conn.bodies[0]?.equals(raw), true)
    assert.equal(conn.commands.at(-1), 'DATA')
    assert.ok(!conn.commands.includes('QUIT'))
  }
})

test('uncertain: a connection lost while or after transmitting the body is uncertainBody and never a static failure', async (t) => {
  const modes: Array<{ label: string; onData?: MockConfig['onData']; onCommand?: MockConfig['onCommand'] }> = [
    { label: 'server resets once the terminator arrives', onData: (conn) => { conn.destroy(); return true } },
    { label: 'server half-closes once the terminator arrives', onData: (conn) => { conn.endSoon(); return true } },
    { label: 'server resets when DATA is announced before body bytes', onCommand: (conn, line) => { if (line === 'DATA') { conn.beginData('354 Go ahead\r\n'); conn.destroy(); return true } return undefined } },
    // After FIN the server silently drains whatever the client still writes; it never sends a final reply.
    { label: 'server half-closes after accepting DATA before body bytes', onData: () => true, onCommand: (conn, line) => { if (line === 'DATA') { conn.beginData('354 Go ahead\r\n'); conn.finSoon(); return true } return undefined } },
  ]
  for (const mode of modes) {
    const config: MockConfig = { implicit: true }
    if (mode.onData) config.onData = mode.onData
    if (mode.onCommand) config.onCommand = mode.onCommand
    const server = await startMock(t, config)
    const tx = transport({ timeouts: QUICK })
    const account = makeAccount(server.port)
    const raw = Buffer.from('Subject: lost\r\n\r\nSECRET-BODY-TEXT\r\n')
    let err: DeliveryUncertainError
    try {
      err = await expectUncertain(tx.deliver(makeJob({ raw }), account, SECRETS), MSG.uncertainBody, ['SECRET', 'Go ahead', 'reset', 'SECRET-BODY-TEXT', 'smtp-pass'])
    } catch (error) {
      throw new Error(`mode "${mode.label}": ${String(error)}`)
    }
    assert.equal(err.rejected, undefined, mode.label)
    assert.equal('receipt' in err, false, mode.label)
    assert.deepEqual(Object.keys(err).sort(), ['name', 'rejected'], mode.label)
    await tick(30)
    const conn = server.last
    assert.ok(!conn.commands.includes('QUIT'), `${mode.label}: no QUIT after an uncertain body, commands=${JSON.stringify(conn.commands)}`)
    assert.equal(server.conns.length, 1, mode.label)
  }
})

test('uncertain: a missing, late or non-2xx final reply times out as uncertainBody within the send budget', async (t) => {
  const server = await startMock(t, { implicit: true, onData: () => true })
  const tx = transport({ timeouts: QUICK })
  const account = makeAccount(server.port)
  const started = Date.now()
  const err = await expectUncertain(tx.deliver(makeJob(), account, SECRETS), MSG.uncertainBody, ['timeout', 'smtp-pass'])
  const elapsed = Date.now() - started
  assert.ok(elapsed < 2500, `expected bounded timeout, took ${elapsed}ms`)
  assert.equal(err.rejected, undefined)
  const conn = server.last
  assert.equal(conn.bodies.length, 1)
  assert.equal(conn.encryptedCommands.at(-1), 'DATA')
  await tick(30)
  assert.ok(!conn.commands.includes('QUIT'))

  // A final reply that only arrives after the budget has expired must not turn into success.
  const late = await startMock(t, { implicit: true, onData: (c) => { c.later(350, () => c.send('250 2.0.0 Too late\r\n')); return true } })
  const lateTx = transport({ timeouts: QUICK })
  const lateAccount = makeAccount(late.port)
  const lateErr = await expectUncertain(lateTx.deliver(makeJob(), lateAccount, SECRETS), MSG.uncertainBody, ['Too late'])
  assert.equal(lateErr.rejected, undefined)
  await tick(380)
  const lateConn = late.last
  assert.equal(late.last.bodies.length, 1)
  assert.ok(!lateConn.commands.includes('QUIT'), `late final reply must not produce QUIT, commands=${JSON.stringify(lateConn.commands)}`)
  assert.equal(late.conns.length, 1)
})

test('uncertain: malformed, oversized, multi-code or trailing-garbage final replies are uncertainBody and never leak text', async (t) => {
  const malformed: Array<{ label: string; reply: string | Buffer }> = [
    { label: 'bare LF only', reply: '250 2.0.0 OK SECRET-FINAL-TEXT\n' },
    { label: 'overlong final line', reply: `250 2.0.0 ${'x'.repeat(8200)} SECRET-FINAL-TEXT\r\n` },
    { label: 'overlong unterminated line', reply: `250 2.0.0 ${'y'.repeat(9000)}` },
    { label: 'mismatched multiline codes', reply: '250-first line SECRET-FINAL-TEXT\r\n251 second line SECRET-FINAL-TEXT\r\n' },
    { label: 'too many reply lines', reply: '250-queued SECRET-FINAL-TEXT\r\n'.repeat(65) },
    { label: 'too many reply bytes', reply: '250-' + 'z'.repeat(1024) + '\r\n'.repeat(1) + ('250-' + 'z'.repeat(1024) + '\r\n').repeat(65) },
    { label: 'NUL inside final line', reply: Buffer.concat([Buffer.from('250 2.0.0 OK '), Buffer.from([0]), Buffer.from('SECRET-FINAL-TEXT\r\n')]) },
    { label: 'non-numeric code', reply: 'ABC 2.0.0 OK SECRET-FINAL-TEXT\r\n' },
    { label: 'invalid separator', reply: '250X2.0.0 OK SECRET-FINAL-TEXT\r\n' },
    { label: 'empty reply line', reply: '\r\n' },
    { label: 'code too short', reply: '25 OK SECRET-FINAL-TEXT\r\n' },
    { label: 'trailing unsolicited reply in the same chunk', reply: '250 2.0.0 queued SECRET-FINAL-TEXT\r\n250 2.0.0 unsolicited SECRET-FINAL-TEXT\r\n' },
    { label: 'trailing partial reply in the same chunk', reply: '250 2.0.0 queued SECRET-FINAL-TEXT\r\n250-partial' },
    { label: 'trailing garbage after final reply', reply: '250 2.0.0 queued SECRET-FINAL-TEXT\r\nGARBAGE\r\n' },
    { label: 'two final 2xx replies glued together', reply: '250 2.0.0 queued SECRET-FINAL-TEXT\r\n250 2.0.0 queued again SECRET-FINAL-TEXT\r\n' },
  ]
  for (const entry of malformed) {
    const server = await startMock(t, { implicit: true, onData: (conn) => { conn.send(entry.reply); return true } })
    const tx = transport({ timeouts: QUICK })
    const account = makeAccount(server.port)
    const raw = Buffer.from('Subject: bad final\r\n\r\nSECRET-BODY-TEXT\r\n')
    let err: DeliveryUncertainError
    try {
      err = await expectUncertain(tx.deliver(makeJob({ raw }), account, SECRETS), MSG.uncertainBody, ['SECRET', 'queued', 'unsolicited', 'GARBAGE', 'SECRET-BODY-TEXT', 'smtp-pass', 'smtp-user'])
    } catch (error) {
      throw new Error(`case "${entry.label}": ${String(error)}`)
    }
    assert.equal(err.rejected, undefined, entry.label)
    assert.equal('receipt' in err, false, entry.label)
    const conn = server.last
    assert.equal(conn.bodies.length, 1, `${entry.label}: server should have received the body`)
    assert.equal(conn.bodies[0]?.equals(raw), true, entry.label)
    assert.ok(!conn.commands.includes('QUIT'), `${entry.label}: no QUIT after uncertain body`)
    assert.equal(conn.commands.at(-1), 'DATA', `${entry.label}: only DATA was last sent`)
  }
})

test('uncertain: a proper multi-line 2xx final reply is accepted as delivery confirmation', async (t) => {
  const server = await startMock(t, { implicit: true, finalReply: '250-first line of confirmation\r\n250 second line SECRET-FINAL-TEXT\r\n' })
  const tx = transport()
  const account = makeAccount(server.port)
  const raw = Buffer.from('Subject: multiline ok\r\n\r\nBody\r\n')
  const receipt = await tx.deliver(makeJob({ raw }), account, SECRETS)
  assert.deepEqual(receipt, { accepted: ['alice@example.test', 'bob@example.test'], rejected: [] })
  const conn = server.last
  assert.equal(conn.bodies.length, 1)
  assert.equal(conn.bodies[0]?.equals(raw), true)
  assert.equal(conn.encryptedCommands.at(-1), 'QUIT')
  assert.equal(conn.quit, true)
})

// ---------------------------------------------------------------------------
// Timeouts for every pre-DATA phase and for teardown. Budgets come from options.timeouts.
// ---------------------------------------------------------------------------

test('timeouts: a greeting that arrives too late is a bounded session failure after the greeting budget', async (t) => {
  for (const delay of [600, 2000] as const) {
    const server = await startMock(t, { greetingDelay: delay })
    const tx = transport({ timeouts: QUICK, ca: CA } as SmtpTransportOptions)
    // Greeting budget is 120ms; a reply written after it must not revive the session.
    const account = makeAccount(server.port)
    const started = Date.now()
    const err = await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'connection', MSG.session, ['SECRET', 'smtp-pass', 'mock.local'])
    const elapsed = Date.now() - started
    assert.equal(err.receipt, undefined)
    assert.ok(elapsed >= 80 && elapsed < 1000, `greeting timeout took ${elapsed}ms`)
    await tick(20)
    assert.ok(!startsWithAny(server.last.commands, ['EHLO', 'AUTH', 'MAIL', 'RCPT', 'DATA']), 'no commands may follow a timed-out greeting')
  }
})

test('timeouts: a server that never answers EHLO, AUTH, MAIL or RCPT fails as a session error within the socket budget', async (t) => {
  const silentAt: Array<{ label: string; match: (line: string) => boolean }> = [
    { label: 'EHLO', match: (line) => line.startsWith('EHLO ') },
    { label: 'AUTH', match: (line) => line.startsWith('AUTH ') },
    { label: 'MAIL', match: (line) => line.startsWith('MAIL FROM:') },
    { label: 'RCPT', match: (line) => line.startsWith('RCPT TO:') },
  ]
  for (const entry of silentAt) {
    const server = await startMock(t, { implicit: true, onCommand: (_conn, line) => (entry.match(line) ? true : undefined) })
    const tx = transport({ timeouts: QUICK })
    const account = makeAccount(server.port)
    const started = Date.now()
    let err: DeliveryConnectionError
    try {
      err = await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'connection', MSG.session, ['SECRET', 'timeout', 'smtp-pass', 'smtp-user'])
    } catch (error) {
      throw new Error(`${entry.label}: ${String(error)}`)
    }
    const elapsed = Date.now() - started
    assert.equal(err.receipt, undefined, entry.label)
    assert.ok(elapsed >= 90 && elapsed < 2500, `${entry.label}: bounded timeout took ${elapsed}ms`)
    const conn = server.last
    const last = conn.encryptedCommands.at(-1)
    assert.ok(last !== 'QUIT', `${entry.label}: closed session is not reused for QUIT`)
    if (entry.label === 'EHLO' || entry.label === 'AUTH') {
      assert.ok(!conn.commands.some(line => line.startsWith('MAIL') || line.startsWith('RCPT') || line === 'DATA'))
      assert.equal(conn.bodies.length, 0)
    }
    if (entry.label === 'MAIL') assert.ok(!conn.commands.some(line => line.startsWith('RCPT') || line === 'DATA'))
    if (entry.label === 'RCPT') {
      assert.ok(!conn.commands.includes('DATA'))
      assert.equal(conn.encryptedCommands.at(-1), 'RCPT TO:<alice@example.test>')
    }
  }
})

test('timeouts: a server that never answers QUIT does not turn a confirmed delivery into a failure', async (t) => {
  const server = await startMock(t, { implicit: true, onCommand: (_conn, line) => (line === 'QUIT' ? true : undefined) })
  const tx = transport({ timeouts: QUICK })
  const account = makeAccount(server.port)
  const receipt = await tx.deliver(makeJob(), account, SECRETS)
  assert.deepEqual(receipt, { accepted: ['alice@example.test', 'bob@example.test'], rejected: [] })
  const conn = server.last
  assert.equal(conn.bodies.length, 1)
  assert.equal(conn.encryptedCommands.filter(line => line === 'QUIT').length, 1)
  // Closing waits for the socket to be torn down, which the silent server delays only briefly.
  await tick(150)
  assert.equal(conn.encryptedCommands.filter(line => line === 'DATA').length, 1, 'no retry or second transaction')
})

test('timeouts: a server that never answers QUIT still lets a static refusal be reported exactly', async (t) => {
  const server = await startMock(t, { implicit: true, mailReply: '550 5.1.0 Sender refused SECRET-MAIL-TEXT\r\n', onCommand: (_conn, line) => (line === 'QUIT' ? true : undefined) })
  const tx = transport({ timeouts: QUICK })
  const account = makeAccount(server.port)
  const started = Date.now()
  const err = await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'rejected', MSG.senderRefused, ['SECRET', 'Sender refused', 'smtp-pass', 'smtp-user'])
  assert.equal(err.receipt, undefined)
  assert.ok(Date.now() - started < 1500, 'teardown must stay within the close budget')
  assert.deepEqual(server.last.encryptedCommands.slice(-2), ['MAIL FROM:<sender@example.test>', 'QUIT'])
})

test('timeouts: a server that stalls while the body is written leaves the result uncertain and bounded', async (t) => {
  const server = await startMock(t, {
    implicit: true,
    onCommand: (conn, line) => { if (line === 'DATA') { conn.beginData('354 Go ahead\r\n'); return true } return undefined },
    // Never read further and never answer; small buffers make the client block on the body write.
    onData: () => true,
  })
  const tx = transport({ timeouts: QUICK })
  const account = makeAccount(server.port)
  const raw = Buffer.alloc(100_000, 0x61)
  raw[0] = 0x2e
  const started = Date.now()
  const err = await expectUncertain(tx.deliver(makeJob({ raw }), account, SECRETS), MSG.uncertainBody, ['timeout', 'SECRET', 'smtp-pass'])
  const elapsed = Date.now() - started
  assert.ok(elapsed < 2500, `bounded body stall took ${elapsed}ms`)
  assert.equal(err.rejected, undefined)
  const conn = server.last
  assert.ok(!conn.commands.includes('QUIT'), 'no QUIT after an uncertain body timeout')
})

// ---------------------------------------------------------------------------
// Wire-level protocol boundaries, driven by raw loopback sockets that write exact bytes.
// ---------------------------------------------------------------------------

function plainAccount(port: number): Account {
  return makeAccount(port, { smtpSecure: false })
}

test('protocol: malformed or oversized greeting replies are plain session failures for deliver and verify', async (t) => {
  const body = '220 mock.local ESMTP ready'
  const cases: Array<{ label: string; wire: string | Buffer }> = [
    { label: 'bare LF terminator', wire: `${body}\n` },
    { label: 'overlong line', wire: `220 ${'a'.repeat(9000)}\r\n` },
    { label: 'overlong unterminated line', wire: `220 ${'b'.repeat(20000)}` },
    { label: 'non-numeric code', wire: '22X mock.local\r\n' },
    { label: 'four digits and a space', wire: '2200 mock.local\r\n' },
    { label: 'invalid separator', wire: '220X mock.local\r\n' },
    { label: 'too short line', wire: '22\r\n' },
    { label: 'empty line', wire: '\r\n' },
    { label: 'NUL byte in line', wire: Buffer.concat([Buffer.from('220 mock'), Buffer.from([0]), Buffer.from('.local\r\n')]) },
    { label: 'bare CR inside line', wire: Buffer.from('220 mock\r.local\r\n') },
    { label: 'mismatched continuation code', wire: '220-first part\r\n250 second part\r\n' },
    { label: 'more than 64 lines', wire: '220-ready\r\n'.repeat(0) + '220-' + 'c'.repeat(10) + '\r\n' + ('220-' + 'c'.repeat(10) + '\r\n').repeat(64) + '220 done\r\n' },
    { label: 'more than 64KiB of reply', wire: '220-' + 'd'.repeat(1000) + '\r\n' + ('220-' + 'd'.repeat(1000) + '\r\n').repeat(70) + '220 done\r\n' },
    { label: 'trailing unsolicited reply in the same greeting write', wire: `${body}\r\n250 unsolicited SECRET-GREETING-TEXT\r\n` },
  ]
  for (const entry of cases) {
    const raw = await startRaw(t, (socket) => { socket.write(entry.wire) })
    const tx = transport({ timeouts: FAST })
    const account = plainAccount(raw.port)
    for (const call of [tx.deliver(makeJob(), account, SECRETS), tx.verify(account, SECRETS)]) {
      const err = await expectConnection(call, 'connection', MSG.session, ['SECRET', 'mock.local', 'ready', 'smtp-pass', 'smtp-user'])
      assert.equal(err.receipt, undefined, entry.label)
    }
    await raw.close()
  }
})

test('protocol: a well-formed greeting other than 220 is classified by code, never as a receipt or uncertain send', async (t) => {
  for (const [greeting, deliverCode, deliverMessage] of [
    ['554 5.7.1 No SMTP service here SECRET-GREETING-TEXT\r\n', 'connection', MSG.greeting],
    ['500 5.5.1 Syntax error SECRET-GREETING-TEXT\r\n', 'connection', MSG.greeting],
    ['421 4.3.2 Server busy SECRET-GREETING-TEXT\r\n', 'connection', MSG.busy],
    ['250 2.1.0 Not a greeting code SECRET-GREETING-TEXT\r\n', 'connection', MSG.greeting],
  ] as Array<[string, DeliveryConnectionCode, string]>) {
    const server = await startMock(t, { implicit: true, greeting })
    const tx = transport()
    const account = makeAccount(server.port)
    const err = await expectConnection(tx.deliver(makeJob(), account, SECRETS), deliverCode, deliverMessage, ['SECRET-GREETING-TEXT', 'No SMTP service here', 'Syntax error', 'Server busy'])
    assert.equal(err.receipt, undefined)
    await expectConnection(tx.verify(account, SECRETS), 'connection', MSG.session, ['SECRET-GREETING-TEXT', 'No SMTP service here', 'Syntax error', 'Server busy'])
    await tick(10)
    assert.equal(server.conns.length, 2)
    for (const conn of server.conns) {
      assert.deepEqual(conn.encryptedCommands, [])
      assert.equal(conn.bodies.length, 0)
    }
  }
})

test('protocol: malformed replies to EHLO or STARTTLS end the session without authentication or mail', async (t) => {
  const malformedReply = [
    '250-mock.local greets you\r\n251 mismatch SECRET-EHLO-TEXT\r\n',
    '250-mock.local greets you\r\n250 STARTTLS\r\n250-with-NUL\u0000 SECRET-EHLO-TEXT\r\n',
    '250-mock.local greets you\n',
    '250-mock.local greets you\r\n' + '250-' + 'e'.repeat(9000) + '\r\n',
  ]
  for (const reply of malformedReply) {
    const raw = await startRaw(t, (socket) => {
      let answered = false
      socket.write(DEFAULT_GREETING)
      socket.on('data', (chunk) => {
        if (answered || !chunk.toString('latin1').includes('EHLO')) return
        answered = true
        socket.write(reply)
      })
    })
    const tx = transport({ timeouts: FAST })
    const account = plainAccount(raw.port)
    const err = await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'connection', MSG.session, ['SECRET', 'greets you', 'STARTTLS', 'mismatch'])
    assert.equal(err.receipt, undefined)
    await expectConnection(tx.verify(account, SECRETS), 'connection', MSG.session, ['SECRET'])
    await raw.close()
  }

  // Malformed 220-replacement reply to STARTTLS: a mismatched multiline code is a framing fault, not startTlsRefused.
  for (const reply of [
    '220-ready\r\n221 wrong code SECRET-STARTTLS-TEXT\r\n',
    Buffer.from('220-ready\r\n220 with NUL \u0000 SECRET-STARTTLS-TEXT\r\n'.replace('\u0000', '\0')),
    '220-ready\r\n' + '220-' + 'f'.repeat(9000),
  ]) {
    const plaintext: string[] = []
    const raw = await startRaw(t, (socket) => {
      socket.write(DEFAULT_GREETING)
      let stage = 0
      let seen = ''
      socket.on('data', (chunk) => {
        if (stage === 2) return
        seen += chunk.toString('latin1')
        if (stage === 0 && seen.includes('EHLO localhost\r\n')) {
          stage = 1
          socket.write(DEFAULT_PLAIN_CAPS.join('\r\n') + '\r\n')
        } else if (stage === 1 && seen.includes('STARTTLS\r\n')) {
          stage = 2
          plaintext.push(seen)
          socket.write(reply)
        }
      })
    })
    const tx = transport({ timeouts: FAST })
    const account = plainAccount(raw.port)
    const err = await expectConnection(tx.deliver(makeJob(), account, SECRETS), 'connection', MSG.session, ['SECRET-STARTTLS-TEXT', 'STARTTLS', 'smtp-pass', 'smtp-user'])
    assert.equal(err.receipt, undefined)
    await expectConnection(tx.verify(account, SECRETS), 'connection', MSG.session, ['SECRET-STARTTLS-TEXT', 'STARTTLS'])
    await tick(30)
    assert.equal(raw.sockets.length, 2)
    assert.equal(plaintext.length, 2, 'both calls reached STARTTLS')
    for (const transcript of plaintext) {
      assert.equal(transcript, 'EHLO localhost\r\nSTARTTLS\r\n', 'only the plaintext EHLO and STARTTLS precede the malformed reply')
      assert.ok(!transcript.includes('AUTH'))
      assert.ok(!transcript.includes('MAIL FROM'))
      assert.ok(!transcript.includes('smtp-'))
    }
    await raw.close()
  }
})
