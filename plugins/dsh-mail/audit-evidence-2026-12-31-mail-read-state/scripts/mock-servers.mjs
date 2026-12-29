/**
 * Disposable loopback IMAP + SMTP mock for the 2026-12-27 dsh-mail UX audit.
 *
 * Binds 127.0.0.1 on ephemeral ports with the repository's loopback TLS
 * fixture (test/fixtures/pem.ts, SAN: localhost / 127.0.0.1). Credentials are
 * fake values passed through MOCK_USER / MOCK_PASS env; nothing here touches a
 * real mailbox or the real ~/.dsh. IMAP UIDVALIDITY is 42 (non-1) so the
 * first-sync path is exercised. State and command logs are plain JSON files.
 */
import net from 'node:net'
import tls from 'node:tls'
import { createRequire } from 'node:module'
import { writeFileSync, renameSync, readFileSync, existsSync, appendFileSync } from 'node:fs'

const require = createRequire(import.meta.url)
// Load the PEM fixture through tsx-free decoding: the fixture is TypeScript, so copy its
// base64 constants by importing from the plugin's built source is not possible; instead
// read the fixture's base64 strings with a tiny parser.
function loadPem() {
  const text = readFileSync('/Users/dylan/orca/workspaces/matter-v3/mail-read-state-fixes/plugins/dsh-mail/test/fixtures/pem.ts', 'utf8')
  const decode = name => {
    const m = new RegExp(`export const ${name} = decode\\(([\\s\\S]*?)\\)\\n`, 'u').exec(text)
    if (!m) throw new Error(`pem ${name} missing`)
    const b64 = [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]).join('')
    return Buffer.from(b64.replace(/\s+/g, ''), 'base64')
  }
  return { CA: decode('CA'), SERVER_CERT: decode('SERVER_CERT'), SERVER_KEY: decode('SERVER_KEY') }
}

const { SERVER_CERT, SERVER_KEY, CA } = loadPem()
const USER = process.env.MOCK_USER || 'owner@example.test'
const PASS = process.env.MOCK_PASS || 'fake-mock-pass'
const okUser = u => u === USER || /^owner[0-9]*@example\.test$/.test(String(u))
const STATE = process.env.MOCK_STATE || ''
const CONTROL = process.env.MOCK_CONTROL || ''
const LOG = process.env.MOCK_LOG || ''

const sleep = ms => new Promise(r => setTimeout(r, ms))
const log = entry => {
  if (!LOG) return
  appendFileSync(LOG, JSON.stringify({ t: new Date().toISOString(), ...entry }) + '\n')
}
const control = () => {
  if (!CONTROL || !existsSync(CONTROL)) return {}
  try { return JSON.parse(readFileSync(CONTROL, 'utf8')) } catch { return {} }
}
const state = {
  imapConnections: 0, smtpConnections: 0,
  imapCommands: [], smtpCommands: [],
  smtpMessages: [], imapStores: [], imapMoves: [], imapListed: 0,
  startedAt: new Date().toISOString(),
}
const flush = () => {
  if (!STATE) return
  const tmp = STATE + '.tmp'
  writeFileSync(tmp, JSON.stringify(state, null, 1))
  try { renameSync(tmp, STATE) } catch { writeFileSync(STATE, JSON.stringify(state, null, 1)) }
}
flush()

// ── Fixture mailboxes ────────────────────────────────────────────────────────
// Raw messages are generated once. Content is invented; no real mail is read.
const CRLF = '\r\n'
const b64 = s => Buffer.from(s, 'utf8').toString('base64')

function buildInboxRich() {
  const boundary = 'b1-mock-boundary'
  const textPart = 'Hello Dylan,\r\n\r\nPlease review the quarterly report. See the inline pixel and the remote logo below.\r\n\r\nThanks,\r\nBob\r\n'
  const htmlPart = '<!doctype html><html><body><p>Hello Dylan,</p><p>Please review the <strong>quarterly report</strong>.</p><p><img src="cid:pixel@example.test" alt="inline pixel"></p><p><img src="https://127.0.0.1:9/logo.png" alt="remote logo"></p><p>Thanks,<br>Bob</p></body></html>\r\n'
  const notes = 'Attached notes: budget is 42.\r\n'
  const pdf = '%PDF-1.4\n% mock\n'
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z4YQAAAAASUVORK5CYII=', 'base64')
  const parts = []
  parts.push(`--${boundary}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${textPart}`)
  parts.push(`--${boundary}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${htmlPart}`)
  parts.push(`--${boundary}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Disposition: attachment; filename="notes.txt"\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${notes}`)
  parts.push(`--${boundary}\r\nContent-Type: application/pdf; name="report.pdf"\r\nContent-Disposition: attachment; filename="report.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(pdf)}\r\n`)
  parts.push(`--${boundary}\r\nContent-Type: image/png; name="pixel.png"\r\nContent-Disposition: inline; filename="pixel.png"\r\nContent-ID: <pixel@example.test>\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(png)}\r\n`)
  parts.push(`--${boundary}--\r\n`)
  return Buffer.from(
    'From: Bob <bob@example.net>\r\nTo: Owner Tester <owner@example.test>\r\nSubject: Re: Quarterly report and invoice\r\n' +
    'Date: Tue, 16 Dec 2026 08:00:00 +0800\r\nMessage-ID: <mock-rich-1@example.net>\r\nIn-Reply-To: <mock-root@example.net>\r\nReferences: <mock-root@example.net>\r\n' +
    `MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n` + parts.join(''), 'utf8')
}

function buildInboxPlain() {
  return Buffer.from(
    'From: Alice <alice@example.net>\r\nTo: owner@example.test\r\nSubject: Welcome to the mock mailbox\r\n' +
    'Date: Wed, 17 Dec 2026 09:30:00 +0800\r\nMessage-ID: <mock-plain-2@example.net>\r\n' +
    'MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n' +
    'Hi, this is the second mock message.\r\nIt has two lines.\r\n', 'utf8')
}

const inboxPlain = buildInboxPlain()
const inboxRich = buildInboxRich()

const folders = new Map([
  ['INBOX', { flags: ['\\HasNoChildren'], messages: [
    { uid: 1, flags: ['\\Seen'], raw: inboxPlain, date: 'Wed, 17 Dec 2026 09:30:00 +0800', internal: '17-Dec-2026 09:30:00 +0800' },
    { uid: 2, flags: [], raw: inboxRich, date: 'Tue, 16 Dec 2026 08:00:00 +0800', internal: '16-Dec-2026 08:00:00 +0800' },
  ], nextUid: 3 }],
  ['Sent', { flags: ['\\HasNoChildren', '\\Sent'], messages: [
    { uid: 1, flags: ['\\Seen'], raw: Buffer.from('From: Owner Tester <owner@example.test>\r\nTo: alice@example.net\r\nSubject: Re: Welcome\r\nDate: Wed, 17 Dec 2026 10:00:00 +0800\r\nMessage-ID: <sent-1@example.test>\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nAlready replied.\r\n'), date: 'Wed, 17 Dec 2026 10:00:00 +0800', internal: '17-Dec-2026 10:00:00 +0800' },
  ], nextUid: 2 }],
  ['Drafts', { flags: ['\\HasNoChildren', '\\Drafts'], messages: [], nextUid: 1 }],
  ['Trash', { flags: ['\\HasNoChildren', '\\Trash'], messages: [], nextUid: 1 }],
  ['Junk', { flags: ['\\HasNoChildren', '\\Junk'], messages: [], nextUid: 1 }],
  ['Archive', { flags: ['\\HasNoChildren', '\\Archive'], messages: [], nextUid: 1 }],
  ['Projects', { flags: ['\\HasNoChildren'], messages: [], nextUid: 1 }],
])

const UIDVALIDITY = '42'
const DELIM = '/'

function q(s) { return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"' }
function envelopeOf(raw) {
  const head = raw.toString('latin1').split(CRLF + CRLF)[0]
  const get = name => { const m = new RegExp('^' + name + ':\\s*(.*)$', 'mi').exec(head); return m ? m[1].trim() : '' }
  const addr = s => {
    const m = /^(.*)<([^>]+)>$/.exec(s)
    const name = m ? m[1].trim().replace(/^"|"$/g, '') : ''
    const email = m ? m[2].trim() : s.trim()
    const [mb, host] = email.split('@')
    return `(${name ? q(name) : 'NIL'} NIL ${q(mb || '')} ${q(host || '')})`
  }
  const list = s => s ? '(' + s.split(',').map(x => addr(x.trim())).join(' ') + ')' : 'NIL'
  const from = get('From'), to = get('To'), subject = get('Subject'), date = get('Date'), mid = get('Message-ID'), irt = get('In-Reply-To')
  return `(${q(date)} ${q(subject)} ${list(from)} NIL NIL ${list(to)} NIL NIL ${mid ? q(mid) : 'NIL'} ${irt ? q(irt) : 'NIL'})`
}
function bodyStructureOf(folder, msg) {
  const raw = msg.raw.toString('latin1')
  if (!raw.includes('multipart/mixed')) {
    const lines = msg.raw.toString('utf8').split('\r\n\r\n').slice(1).join('\r\n\r\n').split('\r\n').length
    const ctype = /content-type:\s*text\/(\w+)/i.exec(raw)
    const sub = (ctype ? ctype[1] : 'plain').toUpperCase()
    return `("TEXT" ${q(sub)} ("CHARSET" "utf-8") NIL NIL "8BIT" ${msg.raw.length} ${lines} NIL NIL NIL NIL)`
  }
  const sizeOf = part => {
    const body = part.split('\r\n\r\n').slice(1).join('\r\n\r\n')
    return body.length
  }
  // Split the raw multipart body by its boundary and describe each part from its headers.
  const boundary = /boundary="?([^"\r\n;]+)/i.exec(raw)
  const chunks = msg.raw.toString('latin1').split('--' + (boundary ? boundary[1] : 'b1-mock-boundary')).slice(1).filter(c => !c.startsWith('--'))
  const nodes = chunks.map(part => {
    const cleaned = part.replace(/^\r\n/, '').replace(/\r\n$/, '')
    const [head, ...rest] = cleaned.split('\r\n\r\n')
    const body = rest.join('\r\n\r\n')
    const ct = /content-type:\s*([\w.+-]+\/[\w.+-]+)/i.exec(head)
    const [type, subtype] = (ct ? ct[1] : 'application/octet-stream').toLowerCase().split('/')
    const disp = /content-disposition:\s*([\w-]+)[^\r\n]*filename="?([^"\r\n;]+)/i.exec(head)
    const cid = /content-id:\s*<([^>]+)>/i.exec(head)
    const name = /name="?([^"\r\n;]+)/i.exec(head)
    const enc = /content-transfer-encoding:\s*([\w-]+)/i.exec(head)
    const lines = body.split('\r\n').length
    const size = body.length
    const base = `${q(type.toUpperCase())} ${q(subtype.toUpperCase())} (${name || disp ? '"NAME" ' + q(name ? name[1] : disp[2]) : '"CHARSET" "utf-8"'}) ${cid ? q('<' + cid[1] + '>') : 'NIL'} NIL ${q((enc ? enc[1] : '7bit').toUpperCase())} ${size}${type === 'text' ? ' ' + lines : ''} NIL`
    if (type === 'text' && !disp) return `(${base} NIL NIL NIL)`
    if (disp && disp[1].toLowerCase() === 'inline' && type === 'image') {
      return `(${base} ("INLINE" ("FILENAME" ${q(disp[2])})) NIL NIL)`
    }
    if (disp) {
      return `(${base} ("ATTACHMENT" ("FILENAME" ${q(disp[2])})) NIL NIL)`
    }
    return `(${base} NIL NIL NIL)`
  })
  return `(${nodes.join(' ')} "MIXED" ("BOUNDARY" ${q(boundary ? boundary[1] : 'b1-mock-boundary')}) NIL NIL NIL)`
}
function headerItemsFor(folder, msg) {
  const env = envelopeOf(msg.raw)
  const bs = bodyStructureOf(folder, msg)
  return `UID ${msg.uid} FLAGS (${msg.flags.join(' ')}) RFC822.SIZE ${msg.raw.length} INTERNALDATE ${q(msg.internal)} ENVELOPE ${env} BODYSTRUCTURE ${bs}`
}
function existsLine(folder) { return `* ${folders.get(folder).messages.length} EXISTS\r\n` }

function createImapServer() {
  const server = tls.createServer({ key: SERVER_KEY, cert: SERVER_CERT }, socket => {
    state.imapConnections += 1
    log({ proto: 'imap', event: 'connect', n: state.imapConnections })
    flush()
    socket.on('error', () => {})
    let buffer = Buffer.alloc(0)
    let authed = false
    let selected = null
    let awaitingAuth = null // { step, user, pass }
    let pendingLiteral = null // { resolve, need }

    const write = s => { if (!socket.destroyed) socket.write(s) }
    const tagOf = line => line.split(' ')[0]
    const tokensOf = line => {
      const out = []
      let i = 0
      while (i < line.length) {
        while (line[i] === ' ') i++
        if (i >= line.length) break
        if (line[i] === '"') {
          let j = i + 1, s = ''
          while (j < line.length && line[j] !== '"') { if (line[j] === '\\' && j + 1 < line.length) { s += line[j + 1]; j += 2 } else { s += line[j]; j++ } }
          out.push({ value: s, quoted: true }); i = j + 1
        } else {
          let j = i
          while (j < line.length && line[j] !== ' ') j++
          out.push({ value: line.slice(i, j), quoted: false }); i = j
        }
      }
      return out
    }
    const flagsString = set => [...set].join(' ')

    const handle = () => {
      for (;;) {
        if (pendingLiteral) return
        if (awaitingAuth) {
          const nl = buffer.indexOf('\r\n')
          if (nl < 0) return
          const line = buffer.subarray(0, nl).toString('utf8')
          buffer = buffer.subarray(nl + 2)
          const tag = awaitingAuth.tag
          if (awaitingAuth.step === 'plain') {
            let payload = ''
            try { payload = Buffer.from(line.trim(), 'base64').toString('utf8') } catch { payload = '' }
            const parts = payload.split('\u0000')
            const user = parts[1] ?? '', pass = parts[2] ?? ''
            log({ proto: 'imap', event: 'auth-plain-attempt', user, ok: okUser(user) && pass === PASS })
            if (okUser(user) && pass === PASS) { authed = true; write(`${tag} OK AUTHENTICATE completed\r\n`) }
            else write(`${tag} NO [AUTHENTICATIONFAILED] invalid credentials\r\n`)
          }
          awaitingAuth = null
          flush()
          continue
        }
        const nl = buffer.indexOf('\r\n')
        if (nl < 0) return
        const line = buffer.subarray(0, nl).toString('utf8')
        buffer = buffer.subarray(nl + 2)
        if (!line.trim()) continue
        const tag = tagOf(line)
        const rest = line.slice(tag.length + 1)
        const upper = rest.toUpperCase()
        const parts = tokensOf(rest)
        const cmd = (parts[0]?.value || '').toUpperCase()
        state.imapCommands.push(rest.replace(/AUTHENTICATE PLAIN .*/i, 'AUTHENTICATE PLAIN'))
        if (state.imapCommands.length > 500) state.imapCommands.splice(0, state.imapCommands.length - 500)
        log({ proto: 'imap', event: 'command', line: rest.replace(/AUTHENTICATE PLAIN .*/i, 'AUTHENTICATE PLAIN') })
        flush()
        switch (cmd) {
          case 'CAPABILITY':
            write(`* CAPABILITY IMAP4rev1 AUTH=PLAIN NAMESPACE SPECIAL-USE MOVE UIDPLUS LITERAL- CHILDREN LIST-EXTENDED\r\n${tag} OK CAPABILITY completed\r\n`)
            break
          case 'NOOP':
            write(`${tag} OK NOOP completed\r\n`)
            break
          case 'LOGOUT':
            write(`* BYE mock logging out\r\n${tag} OK LOGOUT completed\r\n`)
            socket.end()
            return
          case 'ID':
            write(`${tag} BAD ID not supported\r\n`)
            break
          case 'AUTHENTICATE':
            if ((parts[1]?.value || '').toUpperCase() === 'PLAIN') {
              write(`+ \r\n`)
              awaitingAuth = { step: 'plain', tag }
              flush()
            } else write(`${tag} NO unsupported mechanism\r\n`)
            break
          case 'LOGIN': {
            const user = parts[1]?.value || '', pass = parts[2]?.value || ''
            if (okUser(user) && pass === PASS) { authed = true; write(`${tag} OK LOGIN completed\r\n`) }
            else write(`${tag} NO [AUTHENTICATIONFAILED] invalid credentials\r\n`)
            flush()
            break
          }
          case 'NAMESPACE':
            write(`* NAMESPACE (("" "/")) NIL NIL\r\n${tag} OK NAMESPACE completed\r\n`)
            break
          case 'LIST':
          case 'LSUB': {
            const pattern = parts[2]?.value || '*'
            const re = new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/%/g, '[^/]*') + '$', 'i')
            let listed = 0
            for (const [name, f] of folders) {
              if (pattern === '' || re.test(name)) {
                write(`* ${cmd} (${f.flags.join(' ')}) "/" ${q(name)}\r\n`)
                listed += 1
              }
            }
            state.imapListed += listed
            write(`${tag} OK ${cmd} completed\r\n`)
            break
          }
          case 'STATUS': {
            const path = parts[1]?.value || ''
            const f = folders.get(path) || folders.get('INBOX')
            const unseen = f.messages.filter(m => !m.flags.includes('\\Seen')).length
            write(`* STATUS ${q(path)} (MESSAGES ${f.messages.length} UNSEEN ${unseen} UIDVALIDITY ${UIDVALIDITY})\r\n${tag} OK STATUS completed\r\n`)
            break
          }
          case 'SELECT':
          case 'EXAMINE': {
            const path = parts[1]?.value || ''
            if (!folders.has(path)) { write(`${tag} NO no such mailbox\r\n`); break }
            selected = path
            const f = folders.get(path)
            write(`* ${f.messages.length} EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY ${UIDVALIDITY}] UIDs valid\r\n* OK [UIDNEXT ${f.nextUid}] Predicted next UID\r\n* FLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft)\r\n* OK [PERMANENTFLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft \\*)] limited\r\n${tag} OK [${cmd === 'EXAMINE' ? 'READ-ONLY' : 'READ-WRITE'}] ${cmd} completed\r\n`)
            break
          }
          case 'ENABLE':
            write(`${tag} OK ENABLE completed\r\n`)
            break
          default: {
            // UID <subcommand>
            const sub = (parts[1]?.value || '').toUpperCase()
            if (cmd === 'UID' && sub === 'FETCH') {
              if (!selected) { write(`${tag} NO no mailbox selected\r\n`); break }
              const f = folders.get(selected)
              const range = parts[2]?.value || '1:*'
              const items = rest.toUpperCase()
              const wantSource = /BODY\.PEEK\[\]|BODY\[\]/.test(items)
              let seqs = []
              if (range.includes(':')) {
                const [a, b] = range.split(':')
                const from = a === '*' ? f.messages.length : Number(a)
                const to = b === '*' ? f.messages.length : Number(b)
                for (let n = Math.max(1, from); n <= Math.min(f.messages.length, to); n++) seqs.push(n)
              } else if (/^\d+,\d+/.test(range)) {
                seqs = range.split(',').map(Number)
              } else {
                const n = range === '*' ? f.messages.length : Number(range)
                seqs = [n]
              }
              let body = ''
              for (const seq of seqs) {
                const msg = f.messages[seq - 1]
                if (!msg) continue
                if (wantSource) {
                  body += `* ${seq} FETCH (UID ${msg.uid} RFC822.SIZE ${msg.raw.length} BODY[] {${msg.raw.length}}\r\n`
                  write(body + msg.raw.toString('latin1') + ')\r\n')
                  body = ''
                } else {
                  body += `* ${seq} FETCH (${headerItemsFor(selected, msg)})\r\n`
                }
              }
              write(body + `${tag} OK UID FETCH completed\r\n`)
              break
            }
            if (cmd === 'FETCH') {
              if (!selected) { write(`${tag} NO no mailbox selected\r\n`); break }
              const f = folders.get(selected)
              const range = parts[1]?.value || '1:*'
              const wantSource = /BODY\.PEEK\[\]|BODY\[\]/.test(rest.toUpperCase())
              let seqs = []
              if (range.includes(':')) {
                const [a, b] = range.split(':')
                const from = a === '*' ? f.messages.length : Number(a)
                const to = b === '*' ? f.messages.length : Number(b)
                for (let n = Math.max(1, from); n <= Math.min(f.messages.length, to); n++) seqs.push(n)
              } else seqs = [Number(range)]
              let body = ''
              for (const seq of seqs) {
                const msg = f.messages[seq - 1]
                if (!msg) continue
                if (wantSource) {
                  write(`* ${seq} FETCH (UID ${msg.uid} RFC822.SIZE ${msg.raw.length} BODY[] {${msg.raw.length}}\r\n` + msg.raw.toString('latin1') + ')\r\n')
                } else body += `* ${seq} FETCH (${headerItemsFor(selected, msg)})\r\n`
              }
              write(body + `${tag} OK FETCH completed\r\n`)
              break
            }
            if (cmd === 'UID' && sub === 'STORE') {
              if (!selected) { write(`${tag} NO no mailbox selected\r\n`); break }
              const f = folders.get(selected)
              const which = parts[2]?.value || ''
              const op = (parts[3]?.value || '').toUpperCase()
              const flagList = rest.match(/\(([^)]*)\)\s*$/) ? rest.match(/\(([^)]*)\)\s*$/)[1].split(/\s+/).filter(Boolean) : []
              const uids = which.split(',').map(Number)
              for (const msg of f.messages) {
                if (!uids.includes(msg.uid)) continue
                for (const fl of flagList) {
                  const known = msg.flags.find(x => x.toLowerCase() === fl.toLowerCase())
                  if (op.startsWith('+FLAGS')) { if (!known && !fl.toLowerCase().includes('.silent')) msg.flags.push(fl) }
                  else if (op.startsWith('-FLAGS')) { msg.flags = msg.flags.filter(x => x.toLowerCase() !== fl.toLowerCase()) }
                  else if (op === 'FLAGS') { msg.flags = [...flagList] }
                }
                write(`* ${f.messages.indexOf(msg) + 1} FETCH (UID ${msg.uid} FLAGS (${msg.flags.join(' ')}))\r\n`)
              }
              state.imapStores.push({ folder: selected, op, flags: flagList, uids })
              write(`${tag} OK UID STORE completed\r\n`)
              break
            }
            if (cmd === 'UID' && sub === 'MOVE') {
              if (!selected) { write(`${tag} NO no mailbox selected\r\n`); break }
              const f = folders.get(selected)
              const which = parts[2]?.value || ''
              const dest = parts[3]?.value || ''
              const uids = which.split(',').map(Number)
              const destFolder = folders.get(dest)
              if (!destFolder) { write(`${tag} NO no such destination\r\n`); break }
              const moved = []
              for (const msg of [...f.messages]) {
                if (!uids.includes(msg.uid)) continue
                const idx = f.messages.indexOf(msg)
                f.messages.splice(idx, 1)
                const newUid = destFolder.nextUid++
                destFolder.messages.push({ ...msg, uid: newUid, flags: [...msg.flags] })
                moved.push([msg.uid, newUid])
              }
              state.imapMoves.push({ from: selected, to: dest, moved })
              if (moved.length) {
                const srcSet = moved.map(m => m[0]).join(',')
                const dstSet = moved.map(m => m[1]).join(',')
                write(`* OK [COPYUID ${UIDVALIDITY} ${srcSet} ${dstSet}] moved\r\n`)
              }
              write(`${tag} OK UID MOVE completed\r\n`)
              break
            }
            if (cmd === 'UID' && sub === 'COPY') {
              write(`${tag} OK UID COPY completed\r\n`)
              break
            }
            write(`${tag} BAD unknown command\r\n`)
          }
        }
        flush()
      }
    }
    socket.on('data', chunk => { buffer = Buffer.concat([buffer, chunk]); handle() })
    socket.on('close', () => log({ proto: 'imap', event: 'close' }))
    write('* OK mock IMAP server ready\r\n')
  })
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

function createSmtpServer() {
  const server = tls.createServer({ key: SERVER_KEY, cert: SERVER_CERT }, socket => {
    state.smtpConnections += 1
    log({ proto: 'smtp', event: 'connect', n: state.smtpConnections })
    flush()
    socket.on('error', () => {})
    let buffer = Buffer.alloc(0)
    let inData = false
    let dataBuf = Buffer.alloc(0)
    let authStep = 0
    let authed = false
    let envelope = { from: '', rcpt: [] }
    let lines = []
    const write = s => { if (!socket.destroyed) socket.write(s) }
    const readLine = () => { const nl = buffer.indexOf('\r\n'); if (nl < 0) return null; const l = buffer.subarray(0, nl).toString('utf8'); buffer = buffer.subarray(nl + 2); return l }
    const finishData = () => {
      const content = Buffer.from(dataBuf)
      state.smtpMessages.push({ at: new Date().toISOString(), from: envelope.from, rcpt: [...envelope.rcpt], raw: content.toString('utf8') })
      log({ proto: 'smtp', event: 'data', from: envelope.from, rcpt: envelope.rcpt, bytes: content.length })
      flush()
      envelope = { from: '', rcpt: [] }
      write('250 2.0.0 queued as mock-1\r\n')
    }
    const handle = () => {
      for (;;) {
        if (inData) {
          let searchFrom = Math.max(0, dataBuf.length - 4)
          const idx = buffer.indexOf('\r\n.\r\n')
          if (idx < 0 && dataBuf.length + buffer.length >= 3) {
            // handle the case where the terminator spans the previous chunk
            const joined = Buffer.concat([dataBuf.slice(-4), buffer])
            if (joined.indexOf('\r\n.\r\n') >= 0 || (buffer.length >= 3 && buffer.subarray(0, 3).equals(Buffer.from('.\r\n')) && dataBuf.slice(-2).equals(Buffer.from('\r\n')))) {
              const cut = 3
              dataBuf = Buffer.concat([dataBuf, buffer.subarray(0, cut)])
              buffer = buffer.subarray(cut + 2)
              inData = false
              const ctrl = control()
              if (ctrl.smtpDropAfterData) { socket.destroy(); return }
              if (ctrl.smtpFinalReply) { state.smtpMessages.push({ at: new Date().toISOString(), from: envelope.from, rcpt: [...envelope.rcpt], raw: dataBuf.toString('utf8') }); flush(); write(ctrl.smtpFinalReply); envelope = { from: '', rcpt: [] }; dataBuf = Buffer.alloc(0) }
              else { finishData(); dataBuf = Buffer.alloc(0) }
              continue
            }
          }
          if (idx < 0) return
          dataBuf = Buffer.concat([dataBuf, buffer.subarray(0, idx + 2)])
          buffer = buffer.subarray(idx + 5)
          inData = false
          const ctrl = control()
          if (ctrl.smtpDropAfterData) { socket.destroy(); return }
          if (ctrl.smtpFinalReply) { state.smtpMessages.push({ at: new Date().toISOString(), from: envelope.from, rcpt: [...envelope.rcpt], raw: dataBuf.toString('utf8') }); flush(); write(ctrl.smtpFinalReply); envelope = { from: '', rcpt: [] }; dataBuf = Buffer.alloc(0) }
          else { finishData(); dataBuf = Buffer.alloc(0) }
          continue
        }
        const line = readLine()
        if (line === null) return
        state.smtpCommands.push(line.startsWith('AUTH') ? line.replace(/PLAIN .*/, 'PLAIN <redacted>') : line)
        log({ proto: 'smtp', event: 'command', line: line.startsWith('AUTH') ? line.replace(/PLAIN .*/, 'PLAIN <redacted>') : line })
        flush()
        const upper = line.toUpperCase()
        if (authStep === 1) { authStep = 0; write('334 UGFzc3dvcmQ6\r\n'); continue }
        if (authStep === 2) { authStep = 0; write('235 2.7.0 Authentication successful\r\n'); continue }
        if (upper.startsWith('EHLO')) {
          write('250-mock.local greets you\r\n250-AUTH PLAIN LOGIN\r\n250-SIZE 10485760\r\n250 8BITMIME\r\n')
        } else if (upper.startsWith('HELO')) {
          write('250 mock.local\r\n')
        } else if (upper.startsWith('AUTH PLAIN')) {
          const payload = line.slice(10).trim()
          let user = '', pass = ''
          try { const p = Buffer.from(payload, 'base64').toString('utf8').split('\u0000'); user = p[1] || ''; pass = p[2] || '' } catch {}
          const ctrl = control()
          const ok = okUser(user) && pass === PASS && !ctrl.smtpRejectAuth
          log({ proto: 'smtp', event: 'auth', user, ok })
          flush()
          if (ok) { authed = true; write('235 2.7.0 Authentication successful\r\n') }
          else write('535 5.7.8 Authentication credentials invalid\r\n')
        } else if (upper.startsWith('AUTH LOGIN')) {
          authStep = 1
          write('334 VXNlcm5hbWU6\r\n')
        } else if (upper.startsWith('MAIL FROM')) {
          if (!authed) { write('530 Authentication required\r\n'); continue }
          envelope.from = /<([^>]*)>/.exec(line)?.[1] || ''
          write('250 2.1.0 OK\r\n')
        } else if (upper.startsWith('RCPT TO')) {
          const addr = /<([^>]*)>/.exec(line)?.[1] || ''
          const ctrl = control()
          const rejects = Array.isArray(ctrl.smtpRejectRcpt) ? ctrl.smtpRejectRcpt : []
          if (rejects.includes(addr)) write('550 5.1.1 Mailbox unavailable\r\n')
          else { envelope.rcpt.push(addr); write('250 2.1.5 OK\r\n') }
        } else if (upper.startsWith('DATA')) {
          if (envelope.rcpt.length === 0) { write('503 No valid recipients\r\n'); continue }
          inData = true
          dataBuf = Buffer.alloc(0)
          write('354 End data with <CR><LF>.<CR><LF>\r\n')
          return
        } else if (upper.startsWith('RSET')) {
          envelope = { from: '', rcpt: [] }
          write('250 OK\r\n')
        } else if (upper.startsWith('QUIT')) {
          write('221 2.0.0 Bye\r\n')
          socket.end()
          return
        } else {
          write('500 Unrecognized command\r\n')
        }
      }
    }
    socket.on('data', chunk => { buffer = Buffer.concat([buffer, chunk]); handle() })
    socket.on('close', () => log({ proto: 'smtp', event: 'close' }))
    write('220 mock.local ESMTP ready\r\n')
  })
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

const imap = await createImapServer()
const smtp = await createSmtpServer()
process.stdout.write(JSON.stringify({ ready: true, imapPort: imap.port, smtpPort: smtp.port, uidValidity: UIDVALIDITY, caPemBase64: CA.toString('base64') }) + '\n')
const stop = () => { try { imap.server.close() } catch {} ; try { smtp.server.close() } catch {} ; process.exit(0) }
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
setInterval(() => {}, 1 << 30)
