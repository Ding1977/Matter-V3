import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import zh from '../src/client/catalog/zh.json' with { type: 'json' }
import en from '../src/client/catalog/en.json' with { type: 'json' }
import { mailTranslator } from '../src/client/domain/locale.ts'
import { staticMailLocale } from '../src/client/domain/i18n.tsx'
import { errorText, shortStamp } from '../src/client/domain/format.ts'

const project = dirname(dirname(fileURLToPath(import.meta.url)))
const clientDir = join(project, 'src', 'client')
const CJK = /[\u4e00-\u9fff]/

function walk(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

test('zh and en catalogs have identical non-empty keys and English has no Chinese text', () => {
  const zhKeys = Object.keys(zh).sort()
  const enKeys = Object.keys(en).sort()
  assert.deepEqual(enKeys, zhKeys, 'zh/en key parity')
  for (const key of zhKeys) {
      assert.ok(typeof (zh as Record<string, string>)[key] === 'string' && ((zh as Record<string, string>)[key] ?? '').length > 0, `zh value for ${key}`)
    assert.ok(typeof (en as Record<string, string>)[key] === 'string' && ((en as Record<string, string>)[key] ?? '').length > 0, `en value for ${key}`)
    assert.equal(CJK.test((en as Record<string, string>)[key]!), false, `en value for ${key} must not contain Chinese: ${(en as Record<string, string>)[key]}`)
  }
  assert.ok(zhKeys.length > 400, 'the catalog covers every visible screen')
  // Every literal tr('key') used by client code exists in both catalogs.
  const missing = new Set<string>()
  for (const file of walk(clientDir)) {
    if (!/\.(ts|tsx)$/.test(file)) continue
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(/\btr\((['`])([^'`]+)\1/g)) {
      const key = match[2]!
      if (key.includes('${')) continue
      if (!(key in zh) || !(key in en)) missing.add(`${relative(project, file)}: ${key}`)
    }
  }
  assert.deepEqual([...missing].sort(), [], 'all literal tr keys exist in both dictionaries')
  // Dynamic families used by components exist for every value.
  for (const key of [
    'state.open', 'state.sent', 'state.partial', 'state.pending', 'state.confirmed', 'state.sending', 'state.queued', 'state.unknown', 'state.failed', 'state.declined', 'state.superseded', 'state.cancelled',
    'error.code.network', 'error.code.aborted', 'error.code.bad_response', 'error.code.forbidden', 'error.code.not_found', 'error.code.revision_conflict', 'error.code.invalid_request', 'error.code.unavailable', 'error.code.needs_user_confirmation', 'error.code.capability_unavailable', 'error.code.rate_limited', 'error.code.payload_too_large',
    'compose.block.paragraph', 'compose.block.heading', 'compose.block.bulletList', 'compose.block.orderedList', 'compose.block.todo', 'compose.block.quote', 'compose.block.divider', 'compose.block.code', 'compose.block.image',
    'compose.title.new', 'compose.title.reply', 'compose.title.reply_all', 'compose.title.forward',
    'review.action.refresh', 'review.action.readDraft', 'review.action.confirm', 'review.action.decline', 'review.action.queue', 'review.action.reconcile',
    'ai.active.summary', 'ai.active.translate', 'ai.active.draft_reply', 'ai.active.ask',
    'ai.tone.concise', 'ai.tone.formal', 'ai.tone.friendly', 'ai.tone.decline', 'ai.tone.follow_up',
    'accounts.grant.read', 'accounts.grant.draft', 'accounts.grant.organize', 'accounts.grant.trash',
    'mail.kind.summary', 'mail.kind.todo', 'mail.kind.question', 'mail.kind.note',
    'mail.folder.inbox', 'mail.folder.sent', 'mail.folder.junk', 'mail.folder.trash', 'mail.folder.archive',
  ]) {
    assert.ok(key in zh && key in en, key)
  }
})

test('client TS/TSX contains no hard-coded Chinese visible literals outside comments', () => {
  const offenders: string[] = []
  for (const file of walk(clientDir)) {
    if (!/\.(ts|tsx)$/.test(file)) continue
    const source = readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1')
    source.split('\n').forEach((line, index) => {
      if (CJK.test(line)) offenders.push(`${relative(project, file)}:${index + 1}: ${line.trim().slice(0, 120)}`)
    })
  }
  assert.deepEqual(offenders, [], 'all visible UI text must come from the locale dictionary')
})

test('translator follows the host locale, interpolates params and localizes known error codes', () => {
  const enTr = mailTranslator(staticMailLocale('en'))
  const zhTr = mailTranslator(staticMailLocale('zh'))
  assert.equal(enTr('settings.title'), 'Mail settings')
  assert.equal(zhTr('settings.title'), '邮件设置')
  assert.equal(enTr('mail.remote.blocked', undefined, { count: 2 }), 'Blocked 2 remote image(s); external resources are not loaded automatically.')
  assert.equal(zhTr('mail.remote.blocked', undefined, { count: 2 }), '已阻止 2 个远程图片，不会自动加载外部资源。')
  // A locale service that answers with its own dictionary wins over the fallback.
  const custom = { register: () => () => undefined, bind: () => (key: string) => key === 'panel.mail' ? 'Post' : key }
  assert.equal(mailTranslator(custom)('panel.mail'), 'Post')
  assert.equal(mailTranslator(undefined)('missing.key'), 'missing.key')
  // Host errors map by stable code, not by parsing host prose.
  const forbidden = Object.assign(new Error('Host said no'), { code: 'forbidden' })
  assert.equal(errorText(forbidden, enTr), 'You do not have permission to do that.')
  assert.equal(errorText(forbidden, zhTr), '没有执行此操作的权限。')
  const unknown = Object.assign(new Error('custom failure'), { code: 'some_new_code' })
  assert.equal(errorText(unknown, enTr), 'custom failure')
  assert.equal(shortStamp('2020-01-01T12:00:00', enTr), '01-01')
})
