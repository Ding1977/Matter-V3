#!/usr/bin/env node
/**
 * #186 evidence: open the v5 `dsh_bots` domain (declarations without the five
 * frozen legacy tables) over a temp storage tree that contains legacy table
 * directories (`group_messages/`, `group_requests/`, `group_matter_links/`,
 * `counters/`, `worktrees/`, `activity_sidecar/`), then confirm the open
 * succeeds, the legacy directories stay byte-identical on disk, and the
 * domain has no table handle for them. Also runs `migrate-v1.mjs` dry-run over
 * the same tree and checks the frozen exports still include legacy rows.
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = resolve(import.meta.dirname, '..', '..')
const out = []
const record = (ok, label, detail = '') => {
  out.push(`${ok ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : ` :: ${detail}`}`)
  if (!ok) process.exitCode = 1
}

const dir = mkdtempSync(join(tmpdir(), 'dsh-bots-186-dom-'))
try {
  const unit = join(dir, 'dsh_bots')
  mkdirSync(join(unit, 'bots'), { recursive: true })
  writeFileSync(join(unit, 'global.json'), JSON.stringify({ version: 5, record: { revision: 9, matterEventsCursor: 3, lastCleanupAt: 0 } }) + '\n')
  writeFileSync(join(unit, 'bots', 'bot_1.json'), JSON.stringify({ version: 5, record: {
    id: 'bot_1', hostId: 'local', name: 'Planner', folder: 'planner', homeDir: '/tmp/bots/planner',
    agentPreset: 'matter-bot', homeSessionState: 'ready', whoCanAsk: [], paused: false, createdAt: 1, updatedAt: 1, rev: 1,
  } }) + '\n')
  const legacy = {
    group_messages: ['gm_old', { messageId: 'gm_old', roomId: 'rm_1', seq: 1, text: 'legacy', createdAt: 1 }],
    group_requests: ['gr_old', { requestId: 'gr_old', roomId: 'rm_1', kind: 'handoff', state: 'done', createdAt: 1, updatedAt: 1 }],
    group_matter_links: ['gml_old', { linkId: 'gml_old', roomId: 'rm_1', createdAt: 1 }],
    counters: ['activity', { name: 'activity', value: 3, updatedAt: 1 }],
    worktrees: ['wt_old', { worktreeId: 'wt_old', repoId: 'repo', path: '/tmp/wt', state: 'active', createdAt: 1, updatedAt: 1 }],
    activity_sidecar: ['act_old', { activityId: 'act_old', botId: 'bot_1', title: 'legacy', status: 'todo', createdAt: 1, updatedAt: 1, rev: 1 }],
  }
  const hashes = {}
  for (const [table, [key, rec]] of Object.entries(legacy)) {
    mkdirSync(join(unit, table), { recursive: true })
    const text = JSON.stringify({ version: 5, record: rec }) + '\n'
    writeFileSync(join(unit, table, `${key}.json`), text)
    hashes[table] = { key, file: join(unit, table, `${key}.json`), sha: createHash('sha256').update(text).digest('hex') }
  }

  // Load the built host domain and open it through the real storage facility.
  const storage = await import('@deepseek-ai/dsh-storage')
  const json = await import('@deepseek-ai/dsh-storage-json')
  const domainMod = await import('@deepseek-ai/dsh-storage-domain')
  const cordis = await import('@deepseek-ai/cordis')
  const { dshBotsDomain } = await import(pathToFileURL(join(ROOT, 'lib', 'host', 'domain.js')).href)
  const ctx = new cordis.Context()
  await ctx.plugin(storage.default)
  const backend = new json.JsonStorageBackend(dir)
  ctx.storage.backend.register('json', backend)
  const facility = new domainMod.DomainFacility(ctx, { backend: 'json', routes: {} })
  ctx.storage.mount('domain', facility)
  const domain = await facility.open(dshBotsDomain)
  record(domain.global.get().revision === 9, 'domain opens over legacy table dirs (v5, no bump)', `revision=${domain.global.get().revision}`)
  record(domain.table('bots').get('bot_1')?.name === 'Planner', 'declared bots table reads v5 record')
  const declared = Object.keys(dshBotsDomain.tables)
  record(declared.length === 13 && !declared.includes('group_messages') && !declared.includes('worktrees') && !declared.includes('counters') && declared.includes('bot_shares'), 'domain table set = 13 v5 live tables incl. bot_shares', declared.sort().join(','))
  for (const table of Object.keys(legacy)) {
    let threw = false
    try { domain.table(table) } catch { threw = true }
    record(threw, `removed table '${table}' has no domain handle`)
  }
  // Touch a write to force the per-record unit to materialize; legacy dirs must survive.
  await domain.table('bot_events').put('be_1', { eventId: 'be_1', botId: 'bot_1', kind: 'bot/updated', at: 2 })
  await domain.close()
  for (const [table, meta] of Object.entries(hashes)) {
    const text = readFileSync(meta.file, 'utf8')
    const sha = createHash('sha256').update(text).digest('hex')
    record(sha === meta.sha, `legacy dir '${table}' document unchanged after open+write+close`, `sha256=${sha.slice(0, 12)}`)
  }
  await backend.close()

  // Frozen exports from migrate-v1.mjs still read the legacy dirs directly.
  const reportDir = join(dir, 'report')
  execFileSync(process.execPath, [join(ROOT, 'scripts', 'migrate-v1.mjs'), '--source', unit, '--report', reportDir, '--json'], { encoding: 'utf8' })
  const report = JSON.parse(readFileSync(join(reportDir, 'migration-report.json'), 'utf8'))
  record(report.tableCounts.group_messages === 1 && report.tableCounts.worktrees === 1 && report.tableCounts.counters === 1, 'migrate-v1 dry-run reads legacy tables from disk', JSON.stringify({ g: report.tableCounts.group_messages, w: report.tableCounts.worktrees, c: report.tableCounts.counters }))
  record(readFileSync(join(reportDir, 'groups-export.jsonl'), 'utf8').includes('gm_old'), 'groups-export.jsonl includes legacy group_messages row')
  record(readFileSync(join(reportDir, 'worktrees-export.json'), 'utf8').includes('wt_old'), 'worktrees-export.json includes legacy worktrees row')
  record(readFileSync(join(reportDir, 'activity-export.jsonl'), 'utf8').includes('act_old'), 'activity-export.jsonl includes legacy activity_sidecar row')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
writeFileSync(join(import.meta.dirname, '..', 'domain-legacy-dirs.txt'), out.join('\n') + '\n')
console.log(out.join('\n'))
