#!/usr/bin/env node
/**
 * Build the latest merged code and serve a clickable DSH Web preview of Matter.
 *
 * Flow: fetch origin/main (or `--ref`) -> create/reset an independent detached
 * worktree -> `pnpm install --frozen-lockfile --ignore-scripts` -> build the
 * Matter packages (`@matter/ui-matter` browser bundle included) -> write an
 * isolated DSH_HOME/preview profile -> stop the previous preview process ->
 * start `dsh <profile> --no-open --port <n>` -> print the login URL, port and
 * PID and confirm `@matter/ui-matter` is in the page's `__DSH_BOOT__` entries.
 *
 * The main worktree and `~/.dsh` are never modified: the preview worktree is a
 * new detached checkout and runtime files (pid, log, isolated DSH home) live
 * under `<worktree>/.preview`.
 *
 * Usage:
 *   node scripts/preview/refresh.mjs [--ref origin/main] [--dir <worktree>]
 *     [--port 0] [--dsh-bin <path>] [--dsh-home <dir>] [--profile preview]
 *     [--matter-url <url>] [--token-file <0600 file>] [--timeout-ms 60000]
 *     [--no-install] [--no-build] [--help]
 *
 * @module matter-preview-refresh
 */

import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..')
const DEFAULT_REF = 'origin/main'
const DEFAULT_DIR = path.join(os.homedir(), 'orca', 'workspaces', 'matter-v3', 'matter-preview')
const DEFAULT_MATTER_URL = 'http://192.168.3.153:3211'
const DEFAULT_PROFILE = 'preview'
const DEFAULT_DSH_CLI = '/tmp/dsh-bots-rc1-cli/node_modules/.bin/dsh'
/** Matter API controller packages mounted as Remote hosts by the preview profile. */
const MATTER_API_PACKAGES = [
  'project-controller',
  'issue-controller',
  'document-controller',
  'identity-controller',
  'team-controller',
  'comment-controller',
  'realtime-controller',
  'references-controller',
]

function log(message) {
  process.stdout.write(`[preview] ${message}\n`)
}

function fail(message) {
  process.stderr.write(`[preview] 错误 / error: ${message}\n`)
  process.exit(1)
}

/** Hide `token=` values before printing log tails. */
export function redactToken(text) {
  return text.replace(/([?&]token=)[^\s&"']+/g, '$1<redacted>')
}

/** Parse `--flag value` and boolean `--flag` arguments. */
export function parseArgs(argv) {
  const options = {
    ref: DEFAULT_REF,
    dir: DEFAULT_DIR,
    port: 0,
    dshBin: undefined,
    dshHome: undefined,
    profile: DEFAULT_PROFILE,
    matterUrl: process.env.MATTER_PREVIEW_MATTER_URL?.trim() || DEFAULT_MATTER_URL,
    tokenFile: undefined,
    timeoutMs: 60000,
    install: true,
    build: true,
    help: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      const value = argv[i + 1]
      if (value === undefined || value.startsWith('--')) fail(`missing value for ${arg}（缺少参数值）`)
      i += 1
      return value
    }
    switch (arg) {
      case '--ref': options.ref = next(); break
      case '--dir': options.dir = path.resolve(next()); break
      case '--port': options.port = Number(next()); break
      case '--dsh-bin': options.dshBin = path.resolve(next()); break
      case '--dsh-home': options.dshHome = path.resolve(next()); break
      case '--profile': options.profile = next(); break
      case '--matter-url': options.matterUrl = next(); break
      case '--token-file': options.tokenFile = path.resolve(next()); break
      case '--timeout-ms': options.timeoutMs = Number(next()); break
      case '--no-install': options.install = false; break
      case '--no-build': options.build = false; break
      case '--help':
      case '-h': options.help = true; break
      default: fail(`unknown argument ${arg}（未知参数）；use --help`)
    }
  }
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) fail(`invalid --port: ${String(options.port)}`)
  if (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1000) fail(`invalid --timeout-ms: ${String(options.timeoutMs)}`)
  if (!/^[a-z][a-z0-9-]*$/i.test(options.profile)) fail(`invalid --profile name: ${options.profile}`)
  return options
}

/** Run a command synchronously, echoing output and appending it to `logFile`. */
export function runStep(command, args, { cwd, env }, logFile) {
  log(`$ ${command} ${args.join(' ')}`)
  const result = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  if (logFile !== undefined) writeFileSync(logFile, `$ ${command} ${args.join(' ')}\n${output}\n`, { flag: 'a', mode: 0o600 })
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  if (result.error) fail(`cannot start ${command}: ${result.error.message}`)
  if (result.status !== 0) {
    fail(`${command} failed with exit code ${String(result.status)}${logFile === undefined ? '' : `; see ${logFile}`}`)
  }
  return result
}

/** Resolve the `dsh` executable (explicit -> env -> rc.1 CLI -> PATH). */
export function resolveDshBin(explicit) {
  if (explicit !== undefined) {
    if (!existsSync(explicit)) fail(`dsh CLI not found at --dsh-bin ${explicit}（--dsh-bin 指定的文件不存在）`)
    return explicit
  }
  const candidates = [
    process.env.MATTER_PREVIEW_DSH_BIN,
    process.env.DSH_BIN,
    DEFAULT_DSH_CLI,
  ].filter((item) => typeof item === 'string' && item.trim() !== '')
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  const found = spawnSync('sh', ['-c', 'command -v dsh'], { encoding: 'utf8' })
  const onPath = found.status === 0 ? found.stdout.trim() : ''
  if (onPath !== '' && existsSync(onPath)) return onPath
  fail(
    '找不到 dsh CLI（no dsh executable found）。用 --dsh-bin <path> 或 DSH_BIN 指定，'
    + `例如 ${DEFAULT_DSH_CLI} 或 DeepSeek Harness.app 内的 dsh/lib/bin.js。`,
  )
}

/** Build the argv needed to launch dsh (a `.js` entry runs under node). */
export function dshLaunch(binPath, profile, port) {
  const real = realpathSync(binPath)
  const args = [profile, '--no-open', '--port', String(port)]
  return real.endsWith('.js') || real.endsWith('.mjs') || real.endsWith('.cjs')
    ? { command: process.execPath, args: [real, ...args] }
    : { command: binPath, args }
}

/** Read the Matter token from a 0600 file without echoing it. */
function readTokenFile(file) {
  if (!existsSync(file)) fail(`token file not found: ${file}`)
  const mode = statSync(file).mode & 0o777
  if ((mode & 0o077) !== 0) fail(`token file ${file} must be mode 0600（令牌文件权限必须是 0600）`)
  const token = readFileSync(file, 'utf8').trim()
  if (token === '') fail(`token file is empty: ${file}`)
  return token
}

/** Resolve the Matter token from --token-file, env or launchd (value never printed). */
export function resolveMatterToken(options) {
  if (options.tokenFile !== undefined) return readTokenFile(options.tokenFile)
  const envToken = process.env.MATTER_TOKEN?.trim()
  if (envToken) return envToken
  if (process.platform === 'darwin' && existsSync('/bin/launchctl')) {
    const out = spawnSync('/bin/launchctl', ['getenv', 'MATTER_TOKEN'], { encoding: 'utf8' })
    const token = out.status === 0 ? out.stdout.trim() : ''
    if (token) return token
  }
  return undefined
}

/** Whether `pid` is alive. */
function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Stop the preview process recorded in `<runtimeDir>/dsh-web.pid` when its command matches. */
export async function stopPrevious(runtimeDir, profile) {
  const pidFile = path.join(runtimeDir, 'dsh-web.pid')
  if (!existsSync(pidFile)) return
  const raw = readFileSync(pidFile, 'utf8').trim()
  rmSync(pidFile, { force: true })
  const pid = Number(raw)
  if (!Number.isInteger(pid) || pid <= 0 || !isAlive(pid)) return
  const ps = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' })
  const command = ps.stdout ?? ''
  if (!command.includes(profile) || !/(dsh|bin\.js)/.test(command)) {
    log(`stale pid ${pid} is not this preview's dsh web (${redactToken(command).trim()}); leaving it alone`)
    return
  }
  log(`stopping previous dsh web pid=${pid}`)
  try { process.kill(pid, 'SIGTERM') } catch { /* already gone */ }
  for (let i = 0; i < 50 && isAlive(pid); i += 1) await new Promise(resolve => setTimeout(resolve, 100))
  if (isAlive(pid)) {
    try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

/** Parse `git worktree list --porcelain` blocks. */
function listWorktrees() {
  const out = spawnSync('git', ['-C', REPO_ROOT, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' })
  if (out.status !== 0) fail(`git worktree list failed: ${(out.stderr || out.stdout).trim()}`)
  return out.stdout.split('\n\n').map(block => block.trim()).filter(Boolean).map((block) => {
    const lines = block.split('\n')
    const worktreeLine = lines.find(line => line.startsWith('worktree '))
    return {
      worktree: worktreeLine === undefined ? undefined : path.resolve(worktreeLine.slice('worktree '.length)),
      branch: lines.find(line => line.startsWith('branch '))?.slice('branch '.length),
      detached: lines.includes('detached'),
      head: lines.find(line => line.startsWith('HEAD '))?.slice('HEAD '.length),
    }
  })
}

/** Create or fast-forward the detached preview worktree to `ref`. */
export function updateWorktree(options) {
  const target = path.resolve(options.dir)
  const worktrees = listWorktrees()
  const main = worktrees[0]?.worktree
  if (main !== undefined && target === main) fail(`refusing to target the main worktree ${main}（不能把主工作树当预览目录）`)
  if (target === path.resolve(REPO_ROOT)) fail('refusing to target the current worktree（不能把当前工作树当预览目录）')
  if (target.startsWith(`${path.resolve(os.homedir(), '.dsh')}${path.sep}`)) fail('refusing to place the preview worktree inside ~/.dsh')

  const fetched = spawnSync('git', ['-C', REPO_ROOT, 'fetch', 'origin'], { encoding: 'utf8' })
  if (fetched.status !== 0) fail(`git fetch origin failed: ${(fetched.stderr || fetched.stdout).trim()}`)
  const resolved = spawnSync('git', ['-C', REPO_ROOT, 'rev-parse', '--verify', `${options.ref}^{commit}`], { encoding: 'utf8' })
  if (resolved.status !== 0) fail(`cannot resolve ref ${options.ref}: ${(resolved.stderr || resolved.stdout).trim()}`)
  const sha = resolved.stdout.trim()

  const existing = worktrees.find(item => item.worktree === target)
  if (existing !== undefined) {
    if (!existing.detached) {
      fail(
        `target ${target} is an existing branch worktree (${existing.branch ?? 'unknown'}) — refusing to reset it; `
        + 'choose an unused preview directory or remove that worktree first',
      )
    }
    const status = spawnSync('git', ['-C', target, 'status', '--porcelain'], { encoding: 'utf8' })
    if (status.status !== 0) fail(`git status failed in ${target}: ${(status.stderr || status.stdout).trim()}`)
    const dirty = status.stdout.split('\n').filter(line => line.trim() !== '' && !line.startsWith('??'))
    if (dirty.length > 0) fail(`preview worktree ${target} has uncommitted tracked changes (${dirty.length} file(s)); commit or discard them first`)
    runStep('git', ['-C', target, 'reset', '--hard', sha], { cwd: target })
    log(`worktree reset: ${target} -> ${sha}`)
    return { dir: target, sha }
  }
  if (existsSync(target)) {
    fail(`target ${target} exists but is not a registered git worktree; remove it or choose another --dir`)
  }
  mkdirSync(path.dirname(target), { recursive: true })
  runStep('git', ['-C', REPO_ROOT, 'worktree', 'add', '--detach', target, sha], { cwd: REPO_ROOT })
  log(`worktree added: ${target} -> ${sha}`)
  return { dir: target, sha }
}

function pnpmCommand() {
  return process.env.PNPM_BIN?.trim() || 'pnpm'
}

/** Install workspace dependencies in the preview worktree. */
export function installWorktree(dir, runtimeDir) {
  runStep(pnpmCommand(), ['install', '--frozen-lockfile', '--ignore-scripts'], { cwd: dir }, path.join(runtimeDir, 'build.log'))
}

/** Build the Matter host packages and the `@matter/ui-matter` browser bundle. */
export function buildMatter(dir, runtimeDir) {
  const logFile = path.join(runtimeDir, 'build.log')
  try { rmSync(logFile, { force: true }) } catch { /* best effort */ }
  runStep(
    pnpmCommand(),
    [
      '-r',
      '--filter', '@matter/ui-matter...',
      '--filter', '@matter/ui-appearance...',
      '--filter', '@matter/ui-gateway...',
      'build',
    ],
    { cwd: dir },
    logFile,
  )
  const clientBundle = path.join(dir, 'packages', 'client', 'ui-matter', 'lib', 'client.js')
  if (!existsSync(clientBundle)) fail(`build finished but ${clientBundle} is missing; @matter/ui-matter did not emit its browser bundle`)
  log(`built @matter/ui-matter browser bundle: ${clientBundle} (${String(statSync(clientBundle).size)} bytes)`)
}

/** Build the isolated preview profile (package.json, patch, cordis.yml, node_modules symlinks). */
export function prepareProfile({ worktree, dshHome, profile, matterUrl }) {
  const profileDir = path.join(dshHome, 'profiles', profile)
  const nodeModules = path.join(profileDir, 'node_modules')
  mkdirSync(path.join(nodeModules, '@matter'), { recursive: true })
  const pkg = {
    name: `dsh-profile-${profile}`,
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@matter/ui-matter', '@matter/ui-appearance'] } },
  }
  writeFileSync(path.join(profileDir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`, { mode: 0o644 })
  writeFileSync(path.join(profileDir, 'cordis.yml'), '[]\n', { mode: 0o644 })

  const links = new Map([
    ['@matter/ui-matter', path.join(worktree, 'packages', 'client', 'ui-matter')],
    ['@matter/client-data', path.join(worktree, 'packages', 'client', 'client-data')],
    ['@matter/ui-appearance', path.join(worktree, 'packages', 'client', 'ui-appearance')],
  ])
  for (const name of MATTER_API_PACKAGES) {
    links.set(`@matter/${name}`, path.join(worktree, 'packages', 'api', name))
  }
  links.set('@matter/storage-sqlite', path.join(worktree, 'packages', 'storage', 'storage-sqlite'))
  for (const [name, source] of links) {
    const linkPath = path.join(nodeModules, ...name.split('/'))
    if (!existsSync(source)) fail(`missing package directory ${source} for ${name}`)
    rmSync(linkPath, { recursive: true, force: true })
    const res = spawnSync('ln', ['-sfn', source, linkPath], { encoding: 'utf8' })
    if (res.status !== 0) fail(`cannot link ${name}: ${(res.stderr || res.stdout).trim()}`)
  }

  const controllerRows = MATTER_API_PACKAGES.map(
    (name) => `    - id: matter-${name}
      name: "@matter/${name}/host"
      config:
        workspaceId: default
        remote:
          url: ${matterUrl}
          tokenEnv: MATTER_TOKEN`,
  ).join('\n')
  const typertPackages = ['@deepseek-ai/dsh-file-reference', ...MATTER_API_PACKAGES.map(name => `@matter/${name}`)]
    .map(name => `      - "${name}"`)
    .join('\n')
  // `@matter/ui-matter` and `@matter/ui-appearance` are standard bundles whose
  // own cordis.patch.yml insert their rows, so the profile patch only adds the
  // non-bundle host and client rows, plus the preview theme override.
  const patch = `- id: typert-loader
  config:
    packages:
${typertPackages}
- insert:
${controllerRows}
    - id: matter-client-data
      name: "@matter/client-data"
- id: ui-appearance
  config:
    theme: opencode:ayu
`
  writeFileSync(path.join(profileDir, 'cordis.patch.yml'), patch, { mode: 0o600 })
  return profileDir
}

/** Parse the `__DSH_BOOT__` JSON object out of the served index HTML. */
export function parseBootEntries(html) {
  const markerIndex = html.indexOf('__DSH_BOOT__')
  if (markerIndex < 0) return undefined
  const eqIndex = html.indexOf('=', markerIndex)
  if (eqIndex < 0) return undefined
  let start = eqIndex + 1
  while (start < html.length && /\s/.test(html[start])) start += 1
  if (html[start] !== '{') return undefined
  let depth = 0
  let inString = false
  let escaped = false
  let end = -1
  for (let i = start; i < html.length; i += 1) {
    const ch = html[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; continue }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) { end = i + 1; break }
    }
  }
  if (end < 0) return undefined
  try {
    const parsed = JSON.parse(html.slice(start, end))
    return Array.isArray(parsed.entries) ? parsed.entries : undefined
  } catch {
    return undefined
  }
}

/** Log in with the one-time URL and confirm the page boot graph carries the Matter bundle. */
export async function verifyBoot(loginUrl) {
  const res = await fetch(loginUrl, { redirect: 'manual' })
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
  const cookie = setCookies.map(item => item.split(';')[0]).join('; ')
  const origin = new URL(loginUrl)
  origin.search = ''
  const page = await fetch(origin, { headers: cookie === '' ? {} : { cookie } })
  if (page.status !== 200) fail(`login URL returned HTTP ${String(page.status)} for the page（登录后取页面失败）`)
  const html = await page.text()
  const entries = parseBootEntries(html)
  if (entries === undefined) fail('cannot parse __DSH_BOOT__ entries from the served page（页面里没有 __DSH_BOOT__）')
  const ids = entries.map(entry => entry.id)
  const hasMatter = ids.includes('@matter/ui-matter')
  const hasClientData = ids.includes('@matter/client-data')
  const matterEntry = entries.find(entry => entry.id === '@matter/ui-matter')
  if (matterEntry !== undefined) {
    const bundleUrl = new URL(matterEntry.url, origin)
    const bundle = await fetch(bundleUrl, { headers: cookie === '' ? {} : { cookie } })
    log(`boot entry @matter/ui-matter ${bundleUrl.pathname}${bundleUrl.search} -> HTTP ${String(bundle.status)}`)
  }
  return { entries: entries.length, hasMatter, hasClientData }
}

/** Wait until the log prints the login URL or fail with a redacted tail. */
async function waitForLoginUrl(logFile, pid, timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const text = existsSync(logFile) ? readFileSync(logFile, 'utf8') : ''
    const match = text.match(/https?:\/\/[^\s"'<>]+[?&]token=[^\s"'<>]+/)
    if (match !== null) return match[0]
    if (!isAlive(pid)) {
      fail(`dsh web exited before printing a login URL（DSH Web 未打印登录地址就退出了）:\n${redactToken(text).split('\n').slice(-30).join('\n')}`)
    }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  const text = existsSync(logFile) ? readFileSync(logFile, 'utf8') : ''
  fail(`timed out after ${String(timeoutMs)}ms waiting for the dsh web login URL（等待超时）:\n${redactToken(text).split('\n').slice(-30).join('\n')}`)
}

/** Start dsh web detached and wait for its login URL. */
export async function startDsh({ worktree, dshBin, dshHome, profile, port, token, timeoutMs, runtimeDir }) {
  const logFile = path.join(runtimeDir, 'dsh-web.log')
  rmSync(logFile, { force: true })
  const launch = dshLaunch(dshBin, profile, port)
  const env = {
    ...process.env,
    DSH_HOME: dshHome,
    HOME: path.join(runtimeDir, 'home'),
    ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE ?? '1',
  }
  mkdirSync(env.HOME, { recursive: true })
  if (token !== undefined) env.MATTER_TOKEN = token
  const logFd = openSync(logFile, 'w', 0o600)
  const child = spawn(launch.command, launch.args, {
    cwd: worktree,
    env,
    detached: true,
    stdio: ['ignore', logFd, logFd],
  })
  closeSync(logFd)
  child.unref()
  if (child.pid === undefined) fail(`cannot spawn ${launch.command} ${launch.args.join(' ')}`)
  writeFileSync(path.join(runtimeDir, 'dsh-web.pid'), `${String(child.pid)}\n`, { mode: 0o600 })
  const url = await waitForLoginUrl(logFile, child.pid, timeoutMs)
  return { pid: child.pid, url, logFile }
}

function help() {
  process.stdout.write(`用法 / usage: node scripts/preview/refresh.mjs [options]

  --ref <ref>             git ref to build (default: origin/main)
  --dir <worktree>        independent preview worktree (default: ${DEFAULT_DIR})
  --port <n>              dsh web port (default: 0 = OS picks a free port)
  --dsh-bin <path>        dsh executable or lib/bin.js (default: ${DEFAULT_DSH_CLI} or dsh on PATH)
  --dsh-home <dir>        DSH_HOME (default: <worktree>/.preview/dsh-home, isolated)
  --profile <name>        profile name inside DSH_HOME (default: ${DEFAULT_PROFILE})
  --matter-url <url>      Matter remote URL for controller hosts (default: ${DEFAULT_MATTER_URL})
  --token-file <file>     read MATTER_TOKEN from a 0600 file instead of env/launchd
  --timeout-ms <ms>       wait for the dsh web login URL (default: 60000)
  --no-install            skip pnpm install
  --no-build              skip the Matter package build
  --help                  show this help

Never writes ~/.dsh or the main worktree; runtime files live under <worktree>/.preview.
`)
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) { help(); return }

  const dshBin = resolveDshBin(options.dshBin)
  log(`dsh CLI: ${dshBin}`)
  await stopPrevious(path.join(options.dir, '.preview'), options.profile)

  const { dir, sha } = updateWorktree(options)
  options.dir = dir
  const runtimeDir = path.join(dir, '.preview')
  mkdirSync(runtimeDir, { recursive: true, mode: 0o700 })
  try { chmodSync(runtimeDir, 0o700) } catch { /* best effort */ }
  if (options.install) installWorktree(dir, runtimeDir)
  else log('skipping pnpm install (--no-install)')
  if (options.build) buildMatter(dir, runtimeDir)
  else log('skipping build (--no-build)')

  const dshHome = options.dshHome ?? path.join(runtimeDir, 'dsh-home')
  mkdirSync(dshHome, { recursive: true, mode: 0o700 })
  const profileDir = prepareProfile({ worktree: dir, dshHome, profile: options.profile, matterUrl: options.matterUrl })

  const token = resolveMatterToken(options)
  if (token === undefined) {
    process.stderr.write('[preview] warning: MATTER_TOKEN not found (env / launchctl / --token-file); Matter panels may fail to load\n')
  }

  const started = await startDsh({
    worktree: dir,
    dshBin,
    dshHome,
    profile: options.profile,
    port: options.port,
    token,
    timeoutMs: options.timeoutMs,
    runtimeDir,
  })
  let verified
  try {
    verified = await verifyBoot(started.url)
  } catch (error) {
    fail(`dsh web started (pid=${String(started.pid)}) but the boot check failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!verified.hasMatter) {
    fail(
      `page booted but __DSH_BOOT__ entries (${String(verified.entries)}) do not include @matter/ui-matter; `
      + `check ${profileDir} and ${started.logFile}`,
    )
  }
  const parsed = new URL(started.url)
  log('preview ready / 预览已就绪:')
  log(`  URL:        ${started.url}`)
  log(`  port:       ${parsed.port}`)
  log(`  PID:        ${String(started.pid)}`)
  log(`  profile:    ${profileDir}`)
  log(`  worktree:   ${dir} @ ${sha}`)
  log(`  matter API: ${options.matterUrl}`)
  log(`  log:        ${started.logFile}`)
  log(`  pid file:   ${path.join(runtimeDir, 'dsh-web.pid')}`)
  log(`  boot check: ${String(verified.entries)} entries, @matter/ui-matter=${verified.hasMatter ? 'yes' : 'NO'}, @matter/client-data=${verified.hasClientData ? 'yes' : 'no'}`)
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    fail(error instanceof Error ? error.stack ?? error.message : String(error))
  })
}
