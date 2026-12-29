/**
 * Mail two-column UI acceptance sandbox (2026-12-29).
 * Isolated temp HOME / DSH_HOME + profile `mailtwo`: dsh-base + dsh-web-app
 * + @matter/dsh-bots (two-column fork) + @matter/ui-matter + @local/dsh-mail
 * + loopback mock IMAP/SMTP (fake credentials). Never touches ~/.dsh, real
 * mailboxes or the main worktree.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, openSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const REPO = process.env.MAIL_REPO || '/Users/dylan/orca/workspaces/matter-v3/mail-read-state-fixes'
const DSH = '/tmp/dsh-bots-rc1-cli/node_modules/.bin/dsh'
const ROOT = process.env.MAIL_VERIFY_ROOT || '/tmp/mail-read-state-2026-12-31'
const HOME = join(ROOT, 'home')
const DSH_HOME = join(ROOT, 'dsh-home')
const PROFILE_NAME = 'mailtwo'
const PROFILE = join(DSH_HOME, 'profiles', PROFILE_NAME)
const SHELL = process.env.DSH_BOTS_SIDEBAR_SHELL || ''

if (process.env.MAIL_VERIFY_FRESH !== '0') rmSync(ROOT, { recursive: true, force: true })
for (const d of [HOME, DSH_HOME, join(PROFILE, 'node_modules', '@matter'), join(PROFILE, 'node_modules', '@local'), join(PROFILE, 'node_modules', '@deepseek-ai'), join(ROOT, 'docs'), join(ROOT, 'bots'), join(ROOT, 'worktrees')]) mkdirSync(d, { recursive: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))

function startMock() {
  return new Promise((resolve, reject) => {
    const stateFile = join(ROOT, 'mock-state.json')
    const logFile = join(ROOT, 'mock.log')
    const controlFile = join(ROOT, 'mock-control.json')
    writeFileSync(controlFile, '{}\n')
    const child = spawn(process.execPath, [join(SCRIPTS, 'mock-servers.mjs')], {
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME, DSH_HOME, MOCK_STATE: stateFile, MOCK_LOG: logFile, MOCK_CONTROL: controlFile, MOCK_USER: 'owner@example.test', MOCK_PASS: 'fake-mock-pass' },
      stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    })
    let out = '', err = ''
    child.stdout.on('data', c => { out += c.toString() })
    child.stderr.on('data', c => { err += c.toString() })
    ;(async () => {
      for (let i = 0; i < 100 && !out.includes('"ready":true'); i++) await sleep(100)
      if (!out.trim()) return reject(new Error('mock not ready: ' + err.slice(-600)))
      const info = JSON.parse(out.trim().split('\n')[0])
      const caPath = join(ROOT, 'mock-ca.pem')
      writeFileSync(caPath, Buffer.from(info.caPemBase64, 'base64'))
      writeFileSync(join(ROOT, 'mock.pid'), String(child.pid))
      writeFileSync(join(ROOT, 'mock-info.json'), JSON.stringify(info))
      resolve({ child, info, caPath })
    })()
  })
}

writeFileSync(join(PROFILE, 'package.json'), JSON.stringify({
  name: `dsh-profile-${PROFILE_NAME}`, private: true, dependencies: {},
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@matter/dsh-bots', '@matter/ui-matter', '@local/dsh-mail'] } },
}, null, 2) + '\n')
writeFileSync(join(PROFILE, 'cordis.yml'), '[]\n')
writeFileSync(join(PROFILE, 'cordis.patch.yml'), '[]\n')
const links = {
  '@matter/dsh-bots': join(REPO, 'plugins', 'dsh-bots'),
  '@matter/ui-matter': join(REPO, 'packages', 'client', 'ui-matter'),
  '@matter/client-data': join(REPO, 'packages', 'client', 'client-data'),
  '@matter/ui-workspace-hub': join(REPO, 'packages', 'client', 'ui-workspace-hub'),
  '@matter/ui-agent-channel': join(REPO, 'packages', 'client', 'ui-agent-channel'),
  '@matter/ui-gateway': join(REPO, 'packages', 'client', 'ui-gateway'),
  '@matter/ui-right-rail': join(REPO, 'packages', 'client', 'ui-right-rail'),
  '@local/dsh-mail': join(REPO, 'plugins', 'dsh-mail'),
}
for (const [name, target] of Object.entries(links)) {
  const p = join(PROFILE, 'node_modules', ...name.split('/'))
  mkdirSync(dirname(p), { recursive: true })
  try { rmSync(p, { recursive: true, force: true }) } catch {}
  symlinkSync(target, p, 'dir')
}
const overlay = [
  '- id: workspace-controller', '  config:', `    documentsDirectory: ${join(ROOT, 'docs')}`,
  '- id: agent-preset-registry', '  disabled: false', '  config:', '    default: standard',
  '- id: dsh-bots', "  name: '@matter/dsh-bots'", '  config:',
  `    botsRoot: ${join(ROOT, 'bots')}`, '    worktree:', `      basePath: ${join(ROOT, 'worktrees')}`,
  '- id: mail', '  config:', '    dataDir: ' + join(ROOT, 'mail-data'),
  '',
].join('\n')
writeFileSync(join(ROOT, 'overlay.yml'), overlay)

const mock = await startMock()
console.log('MOCK', JSON.stringify({ imap: mock.info.imapPort, smtp: mock.info.smtpPort, uid: mock.info.uidValidity }))

const logPath = join(ROOT, 'web.log')
const fd = openSync(logPath, 'a')
const env = { PATH: process.env.PATH, HOME, DSH_HOME, NODE_EXTRA_CA_CERTS: mock.caPath }
if (SHELL) env.DSH_BOTS_SIDEBAR_SHELL = SHELL
const web = spawn(DSH, ['--profile', PROFILE_NAME, '--patch', join(ROOT, 'overlay.yml'), '--no-open', '--port', '0'], {
  cwd: REPO, env, stdio: ['ignore', fd, fd], detached: true,
})
web.unref()
writeFileSync(join(ROOT, 'web.pid'), String(web.pid))
let url = null
for (let i = 0; i < 240; i++) { await sleep(500); const t = readFileSync(logPath, 'utf8'); const m = t.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/); if (m) { url = m[0]; break } }
if (!url) { console.error(readFileSync(logPath, 'utf8').slice(-2000)); process.exit(1) }
writeFileSync(join(ROOT, 'web.url'), url)
console.log('READY', JSON.stringify({ url: url.replace(/token=[^&]+/, 'token=<redacted>'), root: ROOT, shell: SHELL || 'two-column' }))
// Detached web + mock keep running; the bootstrap itself finishes here.
process.exit(0)
