/**
 * Isolated DSH 0.4.0-rc.1 run that links @local/dsh-mail and @matter/dsh-bots
 * into a disposable profile and runs probe-bot-home.mjs to inspect tool
 * visibility for matter-bot / standard preset sessions. No model call, no
 * real ~/.dsh.
 *
 * Env: BOT_PROBE_DSH (default rc.1 CLI), BOT_PROBE_MAIL, BOT_PROBE_BOTS,
 *      BOT_PROBE_OUT, BOT_PROBE_KEEP=1 to retain tmp dir.
 */
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const EVID = resolve(SCRIPTS, '..')
const DSH = process.env.BOT_PROBE_DSH ?? '/tmp/dsh-bots-rc1-cli/node_modules/.bin/dsh'
const MAIL = process.env.BOT_PROBE_MAIL ?? resolve(EVID, '..')
const BOTS = process.env.BOT_PROBE_BOTS ?? resolve(EVID, '..', '..', 'dsh-bots')
const OUT = process.env.BOT_PROBE_OUT ?? join(EVID, 'bot-home-probe.json')
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'mailux-botprobe-')))
const HOME = join(ROOT, 'home'), DSH_HOME = join(ROOT, 'dsh-home'), WS = join(ROOT, 'ws'), DOCS = join(ROOT, 'docs')
const PROFILE = join(DSH_HOME, 'profiles', 'mailbot')
const PROBE_DIR = join(PROFILE, 'node_modules', '@probe', 'mailbot')
for (const d of [HOME, DSH_HOME, WS, DOCS, join(PROFILE, 'node_modules', '@local'), join(PROFILE, 'node_modules', '@matter'), PROBE_DIR]) mkdirSync(d, { recursive: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const redact = t => String(t).replace(/token=[^\s&'"`]+/g, 'token=<redacted>')

writeFileSync(join(PROFILE, 'package.json'), JSON.stringify({
  name: 'dsh-profile-mailbot', private: true, dependencies: {},
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@local/dsh-mail', '@matter/dsh-bots'] } },
}, null, 2) + '\n')
writeFileSync(join(PROFILE, 'cordis.yml'), '[]\n')
writeFileSync(join(PROFILE, 'cordis.patch.yml'), '[]\n')
symlinkSync(MAIL, join(PROFILE, 'node_modules', '@local', 'dsh-mail'), 'dir')
symlinkSync(BOTS, join(PROFILE, 'node_modules', '@matter', 'dsh-bots'), 'dir')
cpSync(join(SCRIPTS, 'probe-bot-home.mjs'), join(PROBE_DIR, 'index.js'))
writeFileSync(join(PROBE_DIR, 'package.json'), JSON.stringify({ name: '@probe/mailbot', version: '0.0.0', private: true, type: 'module', main: 'index.js', exports: './index.js' }))
const overlay = [
  '- id: workspace-controller', '  config:', `    documentsDirectory: ${DOCS}`,
  '- id: agent-preset-registry', '  disabled: false', '  config:', '    default: standard',
  '- insert:', '    - id: mail-bot-home-probe', "      name: '@probe/mailbot'", '',
].join('\n')
const overlayPath = join(ROOT, 'overlay.yml')
writeFileSync(overlayPath, overlay)
const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME, DSH_HOME, UX_BOT_PROBE_OUT: OUT, UX_BOT_PROBE_CWD: WS }
const version = spawnSync(DSH, ['--version'], { env, encoding: 'utf8', timeout: 30000 })
const dump = spawnSync(DSH, ['--profile', 'mailbot', '--dump-config'], { env, encoding: 'utf8', timeout: 60000 })
writeFileSync(join(EVID, 'bot-home-dump-config.yml'), dump.stdout || '')
writeFileSync(join(EVID, 'bot-home-dump-stderr.txt'), redact(dump.stderr || ''))
const child = spawn(DSH, ['--profile', 'mailbot', '--patch', overlayPath, '--no-open', '--port', '0'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
let log = ''
child.stdout.on('data', c => { log += c.toString() })
child.stderr.on('data', c => { log += c.toString() })
let exited = false
child.once('exit', () => { exited = true })
for (let i = 0; i < 300 && !exited; i++) {
  if (existsSync(OUT)) {
    try { const parsed = JSON.parse(readFileSync(OUT, 'utf8')); if (parsed.finishedAt || parsed.error || parsed.writtenAt) break } catch {}
  }
  if (log.includes('dsh web:')) {
    // give the probe time to run
    await sleep(12000)
    break
  }
  await sleep(200)
}
await sleep(1500)
try { child.kill('SIGTERM') } catch {}
await sleep(800)
try { child.kill('SIGKILL') } catch {}
writeFileSync(join(EVID, 'bot-home-probe-host.log'), redact(log).slice(0, 20000))
writeFileSync(join(EVID, 'bot-home-probe-version.txt'), [version.stdout?.trim(), 'dump status ' + dump.status, redact(dump.stderr || '').trim()].join('\n'))
if (!existsSync(OUT)) {
  writeFileSync(OUT, JSON.stringify({ error: { message: 'probe output missing', hostLogTail: redact(log).slice(-2000) } }, null, 1))
}
if (process.env.BOT_PROBE_KEEP !== '1') rmSync(ROOT, { recursive: true, force: true })
console.log('bot probe done ->', OUT)
