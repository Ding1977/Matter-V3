// The Matter v3 launcher worker. Orca starts it when the plugin is enabled (its status bar item
// keeps the worker alive) and transpiles this file when it loads: no build step.
//
// It starts one DSH Web process for the plugin's lifetime (syncing the Desktop profile into the
// Web profile first, like plugins/oc-dsh-web), reads the login URL printed on DSH Web's stdout,
// and opens it in Orca's built-in browser through the Orca CLI (`orca tab create`/`goto`/`switch`).
// The token-bearing URL stays in this process's memory: it is never returned to the panel, written
// to disk, logged, or put in an error message.
import { execFile, execFileSync, spawn } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { DshState, MatterLauncherStatus, MatterOpenResult, TabState } from './protocol'

// Defaults derive from the current user's home directory; deployments override them with the
// environment variables documented in README.md. No user-specific absolute path is committed.
export const DEFAULT_DSH_APP = join(homedir(), 'AItools', 'apps', 'DeepSeek Harness.app', 'Contents', 'MacOS', 'DeepSeek Harness')
export const DEFAULT_DSH_BIN = join(
  homedir(),
  'AItools',
  'apps',
  'DeepSeek Harness.app',
  'Contents',
  'Resources',
  'app.asar',
  'dsh',
  'node_modules',
  '@deepseek-ai',
  'dsh',
  'lib',
  'bin.js'
)
const DEFAULT_ORCA_CLI_PATHS = [
  '/Applications/Orca.app/Contents/Resources/bin/orca',
  join(homedir(), 'AItools', 'apps', 'Orca.app', 'Contents', 'Resources', 'bin', 'orca')
]
const STATUS_BAR_ID = 'matter-v3'
const START_TIMEOUT_MS = 60_000
const CLI_TIMEOUT_MS = 20_000
const OUTPUT_LIMIT = 8_192
const LAUNCHCTL = '/bin/launchctl'
const LAUNCHCTL_TIMEOUT_MS = 2_000
const MATTER_TITLE = /matter[\s-]*v3/i
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
export const DEFAULT_TARGET_BOT = 'linmo'
/** Default fixed target workspace: the Matter team group-chat folder workspace. */
export const DEFAULT_TARGET_WORKTREE = 'folder:c7a869ef-7d44-4371-84f0-c95966918fce'
/**
 * Placeholder suffix a user can leave in the legacy Web profile (`profiles/web`) to keep the
 * plugin from overwriting it: when `<file>.bak-matter-v3` exists as a directory (or any
 * non-regular file), the sync is skipped and the placeholder is left untouched.
 */
export const PROFILE_PLACEHOLDER_SUFFIX = '.bak-matter-v3'

/** Plugin settings declared in orca-plugin.json (`settings.get`); every field is optional. */
export interface MatterPanelSettings {
  worktree?: string
  bot?: string
  dshApp?: string
  dshBin?: string
  dshHome?: string
  syncProfile?: boolean
}

/** Defaults matching the manifest declarations, used when `settings.get` is unavailable. */
export const DEFAULT_SETTINGS: Readonly<MatterPanelSettings> = {
  worktree: DEFAULT_TARGET_WORKTREE,
  bot: DEFAULT_TARGET_BOT,
  dshApp: '',
  dshBin: '',
  dshHome: '',
  syncProfile: true
}

/** Keep only known settings with the declared types; unknown keys and wrong types are ignored. */
export function parsePanelSettings(raw: unknown): MatterPanelSettings {
  if (!isRecord(raw)) return {}
  const out: MatterPanelSettings = {}
  const readString = (key: 'worktree' | 'bot' | 'dshApp' | 'dshBin' | 'dshHome'): void => {
    const value = raw[key]
    if (typeof value === 'string') out[key] = value.trim()
  }
  readString('worktree')
  readString('bot')
  readString('dshApp')
  readString('dshBin')
  readString('dshHome')
  if (typeof raw.syncProfile === 'boolean') out.syncProfile = raw.syncProfile
  return out
}

/**
 * Reads the plugin's own settings once when the worker activates. Falls back to the manifest
 * defaults when `settings.get` is missing or throws, and says so in the plugin log.
 */
export async function loadPanelSettings(orca: OrcaWorkerApi): Promise<MatterPanelSettings> {
  const defaults: MatterPanelSettings = { ...DEFAULT_SETTINGS }
  const log = (message: string): void => {
    try {
      orca.log(redactSecrets(message))
    } catch {
      // Logging is cosmetic.
    }
  }
  try {
    const has = typeof orca.host?.has === 'function' ? orca.host.has('settings.get') : true
    if (!has) {
      log('Matter v3: 当前 Orca 不提供 settings.get，使用默认设置与环境变量。')
      return defaults
    }
    const result = await orca.host.call('settings.get', {})
    const raw = isRecord(result) && isRecord(result.settings) ? result.settings : result
    return { ...defaults, ...parsePanelSettings(raw) }
  } catch (error) {
    log(`Matter v3: 读取插件设置失败，已回退默认设置与环境变量：${sanitizeError(error)}`)
    return defaults
  }
}

export interface MatterTokenSources {
  env: Record<string, string | undefined>
  runLaunchctl: () => string | null
  readTokenFile: (path: string) => string | null
}

/** Reads an owner-only (0600-style) token file; returns null when missing, loose or empty. */
export function readMatterTokenFile(path: string): string | null {
  try {
    const info = statSync(path)
    if (!info.isFile()) return null
    if (process.platform !== 'win32' && (info.mode & 0o077) !== 0) return null
    const token = readFileSync(path, 'utf8').trim()
    return token || null
  } catch {
    return null
  }
}

function launchctlGetenv(name: string): string | null {
  try {
    const output = execFileSync(
      LAUNCHCTL,
      ['getenv', name],
      {
        encoding: 'utf8',
        timeout: LAUNCHCTL_TIMEOUT_MS,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: process.env
      }
    )
    const value = String(output).trim()
    return value || null
  } catch {
    return null
  }
}

/**
 * Resolves the Matter token that DSH Web needs in its environment. Order:
 * 1. this worker's MATTER_TOKEN, 2. `/bin/launchctl getenv MATTER_TOKEN`,
 * 3. an optional 0600 file named by MATTER_PANEL_TOKEN_FILE.
 * The value stays in memory and is never logged or returned by this module.
 */
export function resolveMatterToken(overrides: Partial<MatterTokenSources> = {}): string | null {
  const env = overrides.env ?? process.env
  const direct = env.MATTER_TOKEN?.trim()
  if (direct) return direct
  const runLaunchctl = overrides.runLaunchctl ?? (() => launchctlGetenv('MATTER_TOKEN'))
  let fromLaunchctl: string | null = null
  try {
    fromLaunchctl = runLaunchctl()?.trim() || null
  } catch {
    fromLaunchctl = null
  }
  if (fromLaunchctl) return fromLaunchctl
  const tokenFile = env.MATTER_PANEL_TOKEN_FILE?.trim()
  if (!tokenFile) return null
  const readToken = overrides.readTokenFile ?? readMatterTokenFile
  try {
    return readToken(tokenFile)?.trim() || null
  } catch {
    return null
  }
}

export interface DshEnvironment {
  env: Record<string, string | undefined>
  tokenResolved: boolean
}

export interface DshEnvironmentOptions {
  baseEnv?: Record<string, string | undefined>
  token?: string | null
}

/** Builds the DSH Web child environment with the resolved Matter token when available. */
export function buildDshEnvironment(
  config: MatterV3Config,
  options: DshEnvironmentOptions = {}
): DshEnvironment {
  const baseEnv = options.baseEnv ?? process.env
  const token =
    options.token === undefined
      ? resolveMatterToken({ env: baseEnv })
      : options.token?.trim() || null
  const env: Record<string, string | undefined> = {
    ...baseEnv,
    ELECTRON_RUN_AS_NODE: '1',
    DSH_HOME: config.dshHome
  }
  if (token) {
    env.MATTER_TOKEN = token
  } else if (typeof env.MATTER_TOKEN === 'string' && !env.MATTER_TOKEN.trim()) {
    delete env.MATTER_TOKEN
  }
  return { env, tokenResolved: Boolean(token) }
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

export function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
}

const TOKEN_URL = /https?:\/\/[^\s"'<>]+[?&]token=[^\s"'<>]+/

/** Extract the first tokenized DSH Web entry URL from a line or chunk buffer. */
export function extractTokenUrl(text: string): string | null {
  const match = TOKEN_URL.exec(stripAnsi(text))
  if (match === null) return null
  const candidate = match[0].replace(/[),.;]+$/, '')
  return /^https?:\/\/[^/\s]+\/[^\s]*$/.test(candidate) ? candidate : null
}

/** Derive the login-free root URL from a tokenized URL. */
export function baseUrlOf(tokenUrl: string): string | null {
  let work = tokenUrl
  let fragment = ''
  const hashIndex = work.indexOf('#')
  if (hashIndex !== -1) {
    fragment = work.slice(hashIndex)
    work = work.slice(0, hashIndex)
  }
  let query = ''
  const queryIndex = work.indexOf('?')
  if (queryIndex !== -1) {
    query = work.slice(queryIndex + 1)
    work = work.slice(0, queryIndex)
  }
  const authority = /^(https?:\/\/[^/\s]+)/.exec(work)?.[1]
  if (authority === undefined) return null
  const path = work.slice(authority.length)
  if (path === '') work = `${authority}/`
  const kept = query.split('&').filter((part) => part !== '' && part.split('=')[0] !== 'token')
  return `${work}${kept.length > 0 ? `?${kept.join('&')}` : ''}${fragment}`
}

export function portOfUrl(url: string): number | null {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (parsed.port) {
      const port = Number(parsed.port)
      return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null
    }
    return parsed.protocol === 'https:' ? 443 : 80
  } catch {
    return null
  }
}

/** Remove every URL and any token query value from text bound for logs, errors or UI. */
export function redactSecrets(text: string): string {
  return text
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[已隐藏的地址]')
    .replace(/([?&]token=)[^\s&"'<>]+/gi, '$1<redacted>')
}

export function sanitizeError(error: unknown): string {
  if (error instanceof Error) return redactSecrets(error.message || '未知错误')
  if (typeof error === 'string') return redactSecrets(error || '未知错误')
  return '未知错误'
}

function truncateText(text: string, limit: number): string {
  const chars = Array.from(text)
  if (chars.length <= limit) return text
  return `${chars.slice(0, limit).join('')}…`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJsonLoose(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    // Fall through: some CLIs print a log line before the JSON document.
  }
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(trimmed.slice(start, end + 1))
    } catch {
      // Not JSON after all.
    }
  }
  return null
}

function describeExit(info: { code: number | null; signal: string | null }): string {
  if (info.signal) return `信号 ${info.signal}`
  if (typeof info.code === 'number') return `退出码 ${info.code}`
  return '未知退出原因'
}

function expandHome(value: string, home: string): string {
  if (value === '~') return home
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(home, value.slice(2))
  return value
}

function binPathForApp(app: string): string {
  const suffix = '/Contents/MacOS/'
  const index = app.lastIndexOf(suffix)
  if (index === -1) return DEFAULT_DSH_BIN
  return `${app.slice(0, index)}/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`
}

export interface MatterV3Config {
  dshApp: string
  dshBin: string
  dshHome: string
  syncProfile: boolean
  stateFile: string
}

function readSyncFlag(raw: string | undefined): boolean | null {
  const value = (raw ?? '').trim().toLowerCase()
  if (!value) return null
  return !(value === '0' || value === 'false' || value === 'off' || value === 'no')
}

/**
 * Resolve the launcher configuration. Precedence per field: environment variable (legacy,
 * backward compatible) > plugin setting > code default.
 */
export function resolveConfig(
  env: Record<string, string | undefined>,
  home = homedir(),
  settings: MatterPanelSettings = {}
): MatterV3Config {
  const rawApp = env.MATTER_PANEL_DSH_APP?.trim() || settings.dshApp?.trim()
  const dshApp = rawApp ? expandHome(rawApp, home) : DEFAULT_DSH_APP
  const rawBin = env.MATTER_PANEL_DSH_BIN?.trim() || settings.dshBin?.trim()
  const dshBin = rawBin ? expandHome(rawBin, home) : binPathForApp(dshApp)
  const rawHome =
    env.MATTER_PANEL_DSH_HOME?.trim() || env.DSH_HOME?.trim() || settings.dshHome?.trim()
  const dshHome = rawHome ? expandHome(rawHome, home) : join(home, '.dsh')
  const envSync = readSyncFlag(env.MATTER_PANEL_SYNC_PROFILE)
  const syncProfile =
    envSync ??
    (typeof settings.syncProfile === 'boolean' ? settings.syncProfile : DEFAULT_SETTINGS.syncProfile === true)
  const rawStateDir = env.MATTER_PANEL_STATE_DIR?.trim()
  const userData = env.ORCA_USER_DATA_PATH?.trim() || join(home, '.orca')
  const stateDir = rawStateDir ? expandHome(rawStateDir, home) : join(userData, 'matter-v3-panel')
  return {
    dshApp,
    dshBin,
    dshHome,
    syncProfile,
    stateFile: join(stateDir, 'dsh-web.json')
  }
}

// ---------------------------------------------------------------------------
// Profile sync (ported from plugins/oc-dsh-web/scripts/sync-web-profile.mjs)
// ---------------------------------------------------------------------------

/** Bundles that may run on the Web surface; `dsh-desktop-host` is Electron-only. */
export const WEB_BUNDLE_ALLOWLIST = new Set([
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
  '@deepseek-ai/dsh-experimental-voice-input-bundle',
  '@deepseek-ai/dsh-experimental-plugin-market-bundle',
  '@deepseek-ai/dsh-experimental-auto-review',
  '@deepseek-ai/dsh-experimental-forge-bundle',
  '@deepseek-ai/dsh-experimental-inspector-profile',
  '@deepseek-ai/dsh-experimental-cot-translation-bundle',
  '@deepseek-ai/dsh-experimental-session-titles-bundle',
  '@deepseek-ai/dsh-client-ui-connectors',
  '@deepseek-ai/dsh-timeline',
  '@deepseek-ai/dsh-experimental-terminal-bundle',
  '@deepseek-ai/dsh-office-frame-forwarding-bundle',
  '@deepseek-ai/dsh-session-auto-resume',
  '@deepseek-ai/dsh-read-aloud-bundle',
  '@deepseek-ai/dsh-linear',
  'dshmarket',
  'dsh-mermaid-pele',
  '@matter/dsh-calendar',
  '@local/dsh-mail',
  '@matter/ui-workspace-hub',
  '@matter/dsh-bots',
  '@matter/ui-matter',
  '@matter/ui-appearance',
  '@matter/ui-gateway'
])

/** Matter bundles the Web surface always enables when they are installed in the Desktop profile. */
export const MATTER_WEB_BUNDLES: readonly string[] = ['@matter/ui-matter']

/**
 * Matter host/client packages the Web surface must resolve besides bundles: the
 * controllers mounted by the profile patch, the shared client cache service and
 * the appearance/gateway plugins.
 */
export const MATTER_WEB_PACKAGES: readonly string[] = [
  '@matter/client-data',
  '@matter/ui-appearance',
  '@matter/ui-gateway',
  '@matter/project-controller',
  '@matter/issue-controller',
  '@matter/document-controller',
  '@matter/identity-controller',
  '@matter/team-controller',
  '@matter/comment-controller',
  '@matter/realtime-controller',
  '@matter/references-controller'
]

const BASE_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']

/** Resolve an installed package directory under a profile's node_modules, following symlinks. */
function installedPackageDir(profileDir: string, name: string): string | undefined {
  const dir = join(profileDir, 'node_modules', ...name.split('/'))
  return existsSync(join(dir, 'package.json')) ? realpathSync(dir) : undefined
}

export interface SyncProfileOptions {
  dshHome: string
  desktopDir?: string
  webDir?: string
}

export interface SyncProfileResult {
  summary: string
  bundles: number
  dependencies: number
  nodeModules: number
  copiedPatch: boolean
  webDir: string
  /** True when the user's placeholder prevented writing anything to the Web profile. */
  skipped?: boolean
}

/**
 * True when a `<file>.bak-matter-v3` placeholder exists as a directory or other non-regular
 * file. Users leave such placeholders in `profiles/web` to keep the legacy profile sync from
 * touching that directory; the plugin never deletes, moves or rewrites them.
 */
function hasProfilePlaceholder(webDir: string): boolean {
  const candidates = [
    join(webDir, `package.json${PROFILE_PLACEHOLDER_SUFFIX}`),
    join(webDir, `cordis.patch.yml${PROFILE_PLACEHOLDER_SUFFIX}`)
  ]
  for (const candidate of candidates) {
    try {
      const info = lstatSync(candidate)
      if (!info.isFile()) return true
    } catch {
      // No placeholder at this path.
    }
  }
  return false
}

function readJsonFile(file: string): Record<string, unknown> {
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
  return isRecord(parsed) ? parsed : {}
}

function writePrivateWithBackup(file: string, text: string): void {
  if (existsSync(file)) {
    const current = readFileSync(file, 'utf8')
    if (current === text) return
    const backup = `${file}.bak-matter-v3`
    writeFileSync(backup, current, { mode: 0o600 })
    try {
      chmodSync(backup, 0o600)
    } catch {
      // Best effort on filesystems without POSIX modes.
    }
  }
  writeFileSync(file, text, { mode: 0o600 })
  try {
    chmodSync(file, 0o600)
  } catch {
    // Best effort.
  }
}

/**
 * Whitelist-sync the DSH Desktop profile into the DSH Web profile. Reads the Desktop profile,
 * keeps the official Web base layers and allowlisted bundles, copies desktop patch configuration
 * and an isolated node_modules copy into the Web profile.
 */
export function syncWebProfile(options: SyncProfileOptions): SyncProfileResult {
  const desktopDir = options.desktopDir ?? join(options.dshHome, 'profiles', 'desktop')
  const webDir = options.webDir ?? join(options.dshHome, 'profiles', 'web')
  // A `<file>.bak-matter-v3` directory in `profiles/web` is the user's opt-out placeholder; leave
  // it (and the whole profile) untouched and tell the caller the sync was skipped.
  if (hasProfilePlaceholder(webDir)) {
    return {
      summary: `matter-v3: skipped sync because ${webDir} keeps a ${PROFILE_PLACEHOLDER_SUFFIX} placeholder`,
      bundles: 0,
      dependencies: 0,
      nodeModules: 0,
      copiedPatch: false,
      webDir,
      skipped: true
    }
  }
  const desktopPkgFile = join(desktopDir, 'package.json')
  const desktopPatchFile = join(desktopDir, 'cordis.patch.yml')
  if (!existsSync(desktopPkgFile)) {
    throw new Error(`desktop profile package.json not found: ${desktopPkgFile}`)
  }
  const desktopPkg = readJsonFile(desktopPkgFile)
  const rawDesktopDependencies = isRecord(desktopPkg.dependencies) ? desktopPkg.dependencies : {}
  const dshSection = isRecord(desktopPkg.dsh) ? desktopPkg.dsh : {}
  const profileSection = isRecord(dshSection.profile) ? dshSection.profile : {}
  const desktopBundles = Array.isArray(profileSection.bundles)
    ? profileSection.bundles.filter((item): item is string => typeof item === 'string')
    : []

  mkdirSync(webDir, { recursive: true })
  const webPkgFile = join(webDir, 'package.json')
  const existingPkg = existsSync(webPkgFile) ? readJsonFile(webPkgFile) : {}
  const existingDsh = isRecord(existingPkg.dsh) ? existingPkg.dsh : {}
  const existingProfile = isRecord(existingDsh.profile) ? existingDsh.profile : {}
  const existingBundles = Array.isArray(existingProfile.bundles)
    ? existingProfile.bundles.filter((item): item is string => typeof item === 'string')
    : []
  const existingDependencies = isRecord(existingPkg.dependencies) ? existingPkg.dependencies : {}

  const allowedDesktopBundles = desktopBundles.filter((bundle) => WEB_BUNDLE_ALLOWLIST.has(bundle))
  // Matter packages are mounted by the Desktop profile as patch inserts and
  // node_modules links rather than bundle entries, so enable the allowlisted
  // Matter bundles whenever the Desktop profile has the package installed.
  const matterBundles = MATTER_WEB_BUNDLES.filter(
    (name) =>
      WEB_BUNDLE_ALLOWLIST.has(name) &&
      (typeof rawDesktopDependencies[name] === 'string' || installedPackageDir(desktopDir, name) !== undefined)
  )
  const webOnlyExisting = existingBundles.filter(
    (bundle) =>
      !BASE_BUNDLES.includes(bundle) &&
      !allowedDesktopBundles.includes(bundle) &&
      !matterBundles.includes(bundle) &&
      !desktopBundles.includes(bundle)
  )
  const bundles = [...new Set([...BASE_BUNDLES, ...allowedDesktopBundles, ...matterBundles, ...webOnlyExisting])]

  // Keep top-level dependencies backing Web-allowlisted bundles, existing Web
  // bundles, and the Matter host/client packages; Desktop-only packages stay out.
  const allowedNames = new Set([...bundles, ...MATTER_WEB_PACKAGES])
  const matterNeeded = new Set([...MATTER_WEB_BUNDLES, ...MATTER_WEB_PACKAGES])
  const desktopDependencies: Record<string, string> = {}
  for (const name of allowedNames) {
    const spec = rawDesktopDependencies[name]
    if (typeof spec === 'string') {
      desktopDependencies[name] = spec
      continue
    }
    if (!matterNeeded.has(name)) continue
    const installed = installedPackageDir(desktopDir, name)
    if (installed !== undefined) desktopDependencies[name] = `link:${installed}`
  }

  const webPkg = {
    name: typeof existingPkg.name === 'string' ? existingPkg.name : 'dsh-profile-web',
    private: true,
    dependencies: { ...existingDependencies, ...desktopDependencies },
    dsh: { profile: { bundles } }
  }
  writePrivateWithBackup(webPkgFile, `${JSON.stringify(webPkg, null, 2)}\n`)

  if (!existsSync(join(webDir, 'cordis.yml'))) {
    writeFileSync(join(webDir, 'cordis.yml'), '[]\n')
  }
  if (!existsSync(join(webDir, 'pnpm-workspace.yaml'))) {
    writeFileSync(join(webDir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')
  }

  let copiedPatch = false
  if (existsSync(desktopPatchFile)) {
    writePrivateWithBackup(join(webDir, 'cordis.patch.yml'), readFileSync(desktopPatchFile, 'utf8'))
    copiedPatch = true
  }

  let nodeModules = 0
  const desktopModules = join(desktopDir, 'node_modules')
  if (existsSync(desktopModules)) {
    const webModules = join(webDir, 'node_modules')
    rmSync(webModules, { recursive: true, force: true })
    cpSync(desktopModules, webModules, { recursive: true, verbatimSymlinks: true, force: true })
    nodeModules = readdirSync(desktopModules).length
  }

  const dependencies = Object.keys(isRecord(webPkg.dependencies) ? webPkg.dependencies : {}).length
  const summary =
    `matter-v3: synced ${bundles.length} bundles, ${dependencies} dependencies, ` +
    `${nodeModules} node_modules entries${copiedPatch ? ', desktop cordis.patch.yml' : ''}`
  return { summary, bundles: bundles.length, dependencies, nodeModules, copiedPatch, webDir }
}

// ---------------------------------------------------------------------------
// Orca CLI discovery and invocation
// ---------------------------------------------------------------------------

export function isExecutableFile(path: string): boolean {
  try {
    const stats = statSync(path)
    if (!stats.isFile()) return false
    if (process.platform === 'win32') return true
    return (stats.mode & 0o111) !== 0
  } catch {
    return false
  }
}

export function resolveOrcaCliCandidates(env: Record<string, string | undefined>): string[] {
  const out: string[] = []
  const add = (candidate: string): void => {
    const value = candidate.trim()
    if (value && !out.includes(value)) out.push(value)
  }
  const command = env.ORCA_CLI_COMMAND?.trim()
  if (command) add(command)
  const binDir = env.ORCA_CLI_BIN_DIR?.trim()
  if (binDir) add(join(binDir, process.platform === 'win32' ? 'orca.cmd' : 'orca'))
  const pathValue = env.PATH ?? env.Path ?? ''
  const separator = process.platform === 'win32' ? ';' : ':'
  for (const segment of pathValue.split(separator)) {
    if (segment.trim()) {
      add(join(segment.trim(), process.platform === 'win32' ? 'orca.cmd' : 'orca'))
    }
  }
  for (const fallback of DEFAULT_ORCA_CLI_PATHS) add(fallback)
  return out
}

export function resolveOrcaCli(env: Record<string, string | undefined>): string | null {
  for (const candidate of resolveOrcaCliCandidates(env)) {
    if (isExecutableFile(candidate)) return candidate
  }
  return null
}

export interface CliResult {
  ok: boolean
  data?: Record<string, unknown>
  error?: string
}

export interface CliExecOptions {
  timeoutMs?: number
  env?: Record<string, string | undefined>
  cwd?: string
}

/**
 * Runs the Orca CLI and returns its JSON result. Neither the command arguments (which may carry
 * the DSH login URL) nor raw stderr ever leave this function; messages are redacted.
 */
export function execOrcaCli(cli: string, args: string[], options: CliExecOptions = {}): Promise<CliResult> {
  return new Promise<CliResult>((resolveResult) => {
    let settled = false
    const finish = (result: CliResult): void => {
      if (settled) return
      settled = true
      resolveResult(result)
    }
    try {
      const result = new Promise<CliResult>((resolveResult) => {
        execFile(
          cli,
          args,
          {
            timeout: options.timeoutMs ?? CLI_TIMEOUT_MS,
            maxBuffer: 4 * 1024 * 1024,
            env: options.env ?? process.env,
            ...(options.cwd ? { cwd: options.cwd } : {})
          },
          (error, stdout, stderr) => {
            const output = stdout === null || stdout === undefined ? '' : String(stdout)
            const errorOutput = stderr === null || stderr === undefined ? '' : String(stderr)
            const parsed = parseJsonLoose(output)
            if (isRecord(parsed) && parsed.ok === true) {
              finish({ ok: true, data: isRecord(parsed.result) ? parsed.result : {} })
              return
            }
            if (isRecord(parsed) && parsed.ok === false) {
              const info = isRecord(parsed.error) ? parsed.error : {}
              const code = typeof info.code === 'string' ? info.code : ''
              const message = typeof info.message === 'string' ? info.message : ''
              const detail = [code, message].filter(Boolean).join(': ')
              finish({ ok: false, error: redactSecrets(detail || 'Orca CLI 返回了失败结果。') })
              return
            }
            const exitCode = error && typeof error.code === 'number' ? `（退出码 ${error.code}）` : ''
            const tail =
              errorOutput.trim()
                ? `：${truncateText(redactSecrets(errorOutput.trim()), 200)}`
                : ''
            finish({ ok: false, error: `Orca CLI 调用失败${exitCode}${tail}` })
          }
        )
      })
      return result
    } catch (error) {
      finish({ ok: false, error: `Orca CLI 调用失败：${sanitizeError(error)}` })
    }
  })
}

// ---------------------------------------------------------------------------
// DSH Web child process
// ---------------------------------------------------------------------------

export interface DshExitInfo {
  code: number | null
  signal: string | null
}

export interface DshProcessHandle {
  readonly pid: number | null
  /** False when no Matter token could be resolved for DSH Web's environment. */
  readonly matterTokenResolved?: boolean
  onOutput(listener: (text: string) => void): void
  onExit(listener: (info: DshExitInfo) => void): void
  onError(listener: (error: Error) => void): void
  kill(signal?: string): void
}

export function spawnDshProcess(config: MatterV3Config): DshProcessHandle {
  const { env: childEnv, tokenResolved } = buildDshEnvironment(config)
  const child = spawn(config.dshApp, [config.dshBin, 'web', '--no-open', '--port', '0'], {
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const outputListeners: ((text: string) => void)[] = []
  const exitListeners: ((info: DshExitInfo) => void)[] = []
  const errorListeners: ((error: Error) => void)[] = []
  let exitInfo: DshExitInfo | null = null
  const errors: Error[] = []
  const emitOutput = (chunk: { toString(): string } | string): void => {
    const text = typeof chunk === 'string' ? chunk : chunk.toString()
    for (const listener of outputListeners) listener(text)
  }
  child.stdout?.on('data', emitOutput)
  child.stderr?.on('data', emitOutput)
  child.on('exit', (code, signal) => {
    exitInfo = { code, signal }
    for (const listener of exitListeners) listener(exitInfo)
  })
  child.on('error', (error) => {
    errors.push(error)
    for (const listener of errorListeners) listener(error)
  })
  return {
    pid: child.pid ?? null,
    matterTokenResolved: tokenResolved,
    onOutput(listener) {
      outputListeners.push(listener)
    },
    onExit(listener) {
      if (exitInfo) listener(exitInfo)
      else exitListeners.push(listener)
    },
    onError(listener) {
      for (const error of errors) listener(error)
      errorListeners.push(listener)
    },
    kill(signal) {
      try {
        child.kill(signal ?? 'SIGTERM')
      } catch {
        // Already gone.
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Default process helpers
// ---------------------------------------------------------------------------

function defaultIsProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function defaultKillPid(pid: number, signal: string = 'SIGTERM'): void {
  try {
    process.kill(pid, signal)
  } catch {
    // Already gone or not ours.
  }
}

function defaultReadProcessCommand(pid: number): Promise<string | null> {
  return new Promise<string | null>((resolveResult) => {
    try {
      execFile(
        '/bin/ps',
        ['-p', String(pid), '-o', 'command='],
        { timeout: 3_000, maxBuffer: 64 * 1024, env: process.env },
        (error, stdout) => {
          if (error) {
            resolveResult(null)
            return
          }
          const text = stdout === null || stdout === undefined ? '' : String(stdout).trim()
          resolveResult(text || null)
        }
      )
    } catch {
      resolveResult(null)
    }
  })
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise<void>((resolveResult) => {
    setTimeout(resolveResult, ms)
  })
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export interface WorktreeTarget {
  selector: string | null
  workspaceId?: string
  error?: string
  /** Where the selector came from: fixed settings/env config, discovered bot Home Chat, or focused fallback. */
  source?: 'configured' | 'bot-home' | 'focused'
  /** Display name for user-facing copy, such as `固定工作区（Matter team）`. */
  label?: string
  /** Chinese notice when the fixed target cannot be resolved and the focused workspace is used. */
  notice?: string
}

export interface SyncOutcome {
  warning?: string
}

export interface ServiceDeps {
  env: Record<string, string | undefined>
  home?: string
  /** Plugin settings from `settings.get`; environment variables still win over these. */
  settings?: MatterPanelSettings
  now?: () => number
  spawnDsh: (config: MatterV3Config) => DshProcessHandle
  runCli: (args: string[], timeoutMs?: number) => Promise<CliResult>
  getWorktree: () => Promise<WorktreeTarget>
  syncProfile: (config: MatterV3Config) => Promise<SyncOutcome>
  log: (message: string) => void
  setStatusBar: (status: MatterLauncherStatus) => void
  wait?: (ms: number) => Promise<void>
  isProcessAlive?: (pid: number) => boolean
  readProcessCommand?: (pid: number) => Promise<string | null>
  killPid?: (pid: number, signal?: string) => void
}

export interface MatterV3Service {
  status(): Promise<MatterLauncherStatus>
  open(): Promise<MatterOpenResult>
  dispose(): Promise<void>
}

interface Runtime {
  process: DshProcessHandle
  pid: number | null
  port: number
  tokenUrl: string
  baseUrl: string
  startedAt: number
  openedOnce: boolean
  exited: boolean
  intentionalStop: boolean
}

interface TabInfo {
  pageId: string
  title: string
  url: string
  worktreeId?: string
}

interface StoredState {
  pid: number | null
  port: number | null
  startedAt: number | null
}

function parseTabs(data: Record<string, unknown> | undefined): TabInfo[] {
  const raw = data && Array.isArray(data.tabs) ? data.tabs : []
  const tabs: TabInfo[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const pageId = typeof item.browserPageId === 'string' ? item.browserPageId : ''
    if (!pageId) continue
    tabs.push({
      pageId,
      title: typeof item.title === 'string' ? item.title : '',
      url: typeof item.url === 'string' ? item.url : '',
      worktreeId: typeof item.worktreeId === 'string' ? item.worktreeId : undefined
    })
  }
  return tabs
}

function localTabPort(tab: TabInfo): number | null {
  if (!tab.url) return null
  try {
    const parsed = new URL(tab.url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (!LOCAL_HOSTS.has(parsed.hostname)) return null
    if (parsed.port) {
      const port = Number(parsed.port)
      return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null
    }
    return parsed.protocol === 'https:' ? 443 : 80
  } catch {
    return null
  }
}

function hasMatterTitle(tab: TabInfo): boolean {
  if (!MATTER_TITLE.test(tab.title)) return false
  if (!tab.url) return true
  try {
    const parsed = new URL(tab.url)
    return LOCAL_HOSTS.has(parsed.hostname)
  } catch {
    return false
  }
}

export function createMatterV3Service(deps: ServiceDeps): MatterV3Service {
  const config = resolveConfig(deps.env, deps.home, deps.settings)
  const now = deps.now ?? (() => Date.now())
  const wait = deps.wait ?? defaultSleep
  const isAlive = deps.isProcessAlive ?? defaultIsProcessAlive
  const readProcessCommand = deps.readProcessCommand ?? defaultReadProcessCommand
  const killPid = deps.killPid ?? defaultKillPid

  let phase: DshState = 'stopped'
  let runtime: Runtime | null = null
  let starting: Promise<Runtime> | null = null
  let startingChild: DshProcessHandle | null = null
  let opening: Promise<MatterOpenResult> | null = null
  let currentTabId: string | null = null
  let tabState: TabState = 'unknown'
  let detail: string | null = null
  let warning: string | null = null
  let disposed = false
  let knownPorts: number[] = []
  let lastTarget: { label: string; selector: string } | null = null

  function targetSummary(target: WorktreeTarget | null): { label: string; selector: string } | null {
    const label = target?.label?.trim()
    if (!target?.selector || !label) return null
    return { label, selector: target.selector }
  }

  function currentDsh(): DshState {
    if (phase === 'running') return runtime && !runtime.exited ? 'running' : 'error'
    return phase
  }

  function publishStatusBar(): void {
    try {
      deps.setStatusBar({ dsh: currentDsh(), tab: tabState, detail: detail ? redactSecrets(detail) : null })
    } catch {
      // Status bar updates are cosmetic.
    }
  }

  function safeLog(message: string): void {
    try {
      deps.log(redactSecrets(message))
    } catch {
      // Logging is cosmetic.
    }
  }

  function rememberPort(port: number | null): void {
    if (port === null) return
    if (!knownPorts.includes(port)) knownPorts = [...knownPorts, port].slice(-4)
  }

  function readStateFile(): StoredState | null {
    if (!existsSync(config.stateFile)) return null
    try {
      const parsed = JSON.parse(readFileSync(config.stateFile, 'utf8')) as unknown
      if (!isRecord(parsed)) return null
      const pid = typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) ? parsed.pid : null
      const port = typeof parsed.port === 'number' && Number.isInteger(parsed.port) ? parsed.port : null
      const startedAt =
        typeof parsed.startedAt === 'number' && Number.isFinite(parsed.startedAt) ? parsed.startedAt : null
      return { pid, port, startedAt }
    } catch {
      return null
    }
  }

  function writeStateFile(rt: Runtime): void {
    try {
      mkdirSync(dirname(config.stateFile), { recursive: true, mode: 0o700 })
      writeFileSync(
        config.stateFile,
        JSON.stringify({ pid: rt.pid, port: rt.port, startedAt: rt.startedAt }),
        { mode: 0o600 }
      )
      try {
        chmodSync(config.stateFile, 0o600)
      } catch {
        // Best effort on filesystems without POSIX modes.
      }
    } catch {
      // The state file only helps recover from a hard worker restart.
    }
  }

  function removeStateFile(expectedPid?: number | null): void {
    if (!existsSync(config.stateFile)) return
    if (expectedPid !== undefined && expectedPid !== null) {
      const stored = readStateFile()
      if (stored?.pid !== expectedPid) return
    }
    try {
      unlinkSync(config.stateFile)
    } catch {
      // Already gone.
    }
  }

  function looksLikeOurDsh(command: string): boolean {
    return (
      command.includes('dsh') &&
      /bin\.js\s+web(?:\s|$)/.test(command) &&
      command.includes('--no-open') &&
      command.includes('--port')
    )
  }

  async function cleanupPreviousState(): Promise<number | null> {
    if (!existsSync(config.stateFile)) return null
    const stored = readStateFile()
    let previousPort: number | null = null
    if (stored) {
      previousPort = stored.port
      if (stored.pid !== null && isAlive(stored.pid)) {
        let command: string | null = null
        try {
          command = await readProcessCommand(stored.pid)
        } catch {
          command = null
        }
        if (command && looksLikeOurDsh(command)) {
          killPid(stored.pid, 'SIGTERM')
          await wait(300)
          if (isAlive(stored.pid)) killPid(stored.pid, 'SIGKILL')
        }
      }
    }
    try {
      unlinkSync(config.stateFile)
    } catch {
      // Already gone.
    }
    return previousPort
  }

  function ensureRuntime(): Promise<Runtime> {
    if (runtime && !runtime.exited) return Promise.resolve(runtime)
    if (starting) return starting
    const attempt = (async (): Promise<Runtime> => {
      try {
        if (disposed) throw new Error('插件正在停止，无法启动 DSH Web。')
        const previousPort = await cleanupPreviousState()
        rememberPort(previousPort)
        warning = null
        if (config.syncProfile) {
          const synced = await deps.syncProfile(config)
          if (synced.warning) warning = redactSecrets(synced.warning)
        }
        if (disposed) throw new Error('插件正在停止，无法启动 DSH Web。')
        phase = 'starting'
        detail = warning
        publishStatusBar()

        let handle: DshProcessHandle
        try {
          handle = deps.spawnDsh(config)
        } catch (error) {
          throw new Error(`无法启动 DSH Web：${sanitizeError(error)}`)
        }
        if (handle.matterTokenResolved === false) {
          const tokenWarning =
            '未取得 MATTER_TOKEN（环境变量、/bin/launchctl 与 MATTER_PANEL_TOKEN_FILE 均不可用），Matter 的工单、项目与文档可能无法加载。'
          warning = warning ? `${warning}；${tokenWarning}` : tokenWarning
        }
        startingChild = handle
        const tokenUrl = await new Promise<string>((resolveReady, rejectReady) => {
          let settled = false
          let buffer = ''
          let tail = ''
          let timer: ReturnType<typeof setTimeout> | null = null
          const finishError = (error: Error): void => {
            if (settled) return
            settled = true
            if (timer) clearTimeout(timer)
            if (startingChild === handle) startingChild = null
            rejectReady(error)
          }
          const finishReady = (url: string): void => {
            if (settled) return
            settled = true
            if (timer) clearTimeout(timer)
            if (startingChild === handle) startingChild = null
            resolveReady(url)
          }
          timer = setTimeout(() => {
            finishError(new Error('DSH Web 启动超时（60 秒）。'))
            try {
              handle.kill('SIGTERM')
            } catch {
              // Already gone.
            }
          }, START_TIMEOUT_MS)
          handle.onOutput((chunk) => {
            if (settled || disposed) return
            const clean = stripAnsi(chunk)
            buffer = `${buffer}${clean}`.slice(-OUTPUT_LIMIT)
            const found = extractTokenUrl(buffer)
            if (found !== null) {
              finishReady(found)
              return
            }
            tail = `${tail}${clean}`.slice(-1600)
          })
          handle.onError((error) => {
            finishError(new Error(`无法启动 DSH Web：${sanitizeError(error)}`))
          })
          handle.onExit((info) => {
            if (settled) return
            const diagnostics = tail.trim()
              ? `：${truncateText(redactSecrets(tail.trim()), 160)}`
              : ''
            finishError(new Error(`DSH Web 启动失败（${describeExit(info)}）${diagnostics}`))
          })
        })

        const port = portOfUrl(tokenUrl)
        const baseUrl = baseUrlOf(tokenUrl)
        if (port === null || baseUrl === null) {
          try {
            handle.kill('SIGTERM')
          } catch {
            // Already gone.
          }
          throw new Error('DSH Web 输出了无法识别的打开地址。')
        }
        const rt: Runtime = {
          process: handle,
          pid: handle.pid,
          port,
          tokenUrl,
          baseUrl,
          startedAt: now(),
          openedOnce: false,
          exited: false,
          intentionalStop: false
        }
        runtime = rt
        rememberPort(port)
        phase = 'running'
        detail = warning
        writeStateFile(rt)
        publishStatusBar()

        handle.onExit((info) => {
          rt.exited = true
          if (rt.intentionalStop) return
          if (runtime === rt) {
            phase = 'error'
            detail = `DSH Web 已退出（${describeExit(info)}）`
            removeStateFile(rt.pid)
            publishStatusBar()
            safeLog(`Matter v3: ${detail}`)
          }
        })
        handle.onError((error) => {
          if (runtime !== rt || rt.exited) return
          rt.exited = true
          phase = 'error'
          detail = `DSH Web 出错：${sanitizeError(error)}`
          removeStateFile(rt.pid)
          publishStatusBar()
          safeLog(`Matter v3: ${detail}`)
        })
        return rt
      } catch (error) {
        const message = sanitizeError(error)
        if (disposed) {
          phase = 'stopped'
          detail = null
        } else {
          phase = 'error'
          detail = message
          publishStatusBar()
        }
        throw new Error(message)
      }
    })()
    starting = attempt
    void attempt.then(
      () => {
        if (starting === attempt) starting = null
      },
      () => {
        if (starting === attempt) starting = null
      }
    )
    return attempt
  }

  async function listTabs(): Promise<{ ok: true; tabs: TabInfo[] } | { ok: false; error: string }> {
    try {
      const result = await deps.runCli(['tab', 'list', '--worktree', 'all', '--json'], CLI_TIMEOUT_MS)
      if (!result.ok) return { ok: false, error: result.error ?? 'Orca CLI 无法列出内置浏览器标签页。' }
      return { ok: true, tabs: parseTabs(result.data) }
    } catch (error) {
      return { ok: false, error: sanitizeError(error) }
    }
  }

  function isMatterTab(tab: TabInfo): boolean {
    if (currentTabId && tab.pageId === currentTabId) return true
    const ports = new Set<number>()
    if (runtime && !runtime.exited) ports.add(runtime.port)
    for (const port of knownPorts) ports.add(port)
    const port = localTabPort(tab)
    if (port !== null && ports.has(port)) return true
    return hasMatterTitle(tab)
  }

  /** Matter v3 tabs that belong to the target workspace; only these are ever reused or focused. */
  function pickReusableTab(tabs: TabInfo[], target: WorktreeTarget | null): TabInfo | null {
    if (!target?.selector) return null
    const inTarget = tabs.filter((tab) => isMatterTab(tab) && tabMatchesTarget(tab, target))
    if (inTarget.length === 0) return null
    if (currentTabId) {
      const current = inTarget.find((tab) => tab.pageId === currentTabId)
      if (current) return current
    }
    return inTarget[0]
  }

  /** Matter v3 tabs outside the target workspace: reported, never reused, focused or killed. */
  function pickOtherTabs(tabs: TabInfo[], target: WorktreeTarget): TabInfo[] {
    return tabs.filter((tab) => isMatterTab(tab) && !tabMatchesTarget(tab, target))
  }

  async function getStatus(checkTab: boolean): Promise<MatterLauncherStatus> {
    let dsh = currentDsh()
    let tab: TabState = tabState
    if (checkTab && !disposed) {
      const listed = await listTabs()
      let target: WorktreeTarget | null = null
      try {
        target = await deps.getWorktree()
      } catch {
        target = null
      }
      lastTarget = targetSummary(target)
      if (listed.ok) {
        const found = target?.selector ? pickReusableTab(listed.tabs, target) : null
        tab = found ? 'open' : 'none'
        tabState = tab
      } else {
        tab = 'unknown'
        tabState = 'unknown'
      }
    }
    return {
      dsh,
      tab,
      detail: detail ? redactSecrets(detail) : null,
      ...(lastTarget ? { target: lastTarget } : {})
    }
  }

  function recordFailure(message: string): MatterOpenResult {
    const safe = sanitizeError(message)
    detail = safe
    publishStatusBar()
    safeLog(`Matter v3: ${safe}`)
    return {
      outcome: 'error',
      message: safe,
      status: {
        dsh: currentDsh(),
        tab: tabState,
        detail: safe,
        ...(lastTarget ? { target: lastTarget } : {})
      }
    }
  }

  function tabMatchesTarget(tab: TabInfo, target: WorktreeTarget): boolean {
    if (!tab.worktreeId) return false
    if (target.workspaceId && tab.worktreeId === target.workspaceId) return true
    if (tab.worktreeId === target.selector) return true
    const tabSelector = selectorFromWorktreeId(tab.worktreeId)
    return tabSelector !== null && tabSelector === target.selector
  }

  async function focusTab(pageId: string, targetSelector: string): Promise<void> {
    // Only in-target tabs reach here (pickReusableTab filters by the target workspace), so a
    // scoped switch is always the right ask and there is no global fallback to another worktree.
    const scoped = await deps.runCli(
      ['tab', 'switch', '--page', pageId, '--focus', '--worktree', targetSelector, '--json'],
      CLI_TIMEOUT_MS
    )
    if (!scoped.ok) {
      throw new Error(`无法聚焦 Matter v3 标签页：${scoped.error ?? '未知错误'}`)
    }
  }

  async function openTabAt(selector: string, url: string): Promise<string> {
    const result = await deps.runCli(
      ['tab', 'create', '--url', url, '--split', 'right', '--focus', '--worktree', selector, '--json'],
      CLI_TIMEOUT_MS
    )
    if (!result.ok) throw new Error(`无法在 Orca 内置浏览器中打开标签页：${result.error ?? '未知错误'}`)
    const pageId = typeof result.data?.browserPageId === 'string' ? result.data.browserPageId : ''
    if (!pageId) throw new Error('Orca 未返回内置浏览器标签页 ID。')
    return pageId
  }

  async function doOpen(): Promise<MatterOpenResult> {
    detail = null
    let target: WorktreeTarget
    try {
      target = await deps.getWorktree()
    } catch (error) {
      target = { selector: null, error: sanitizeError(error) }
    }
    const fallbackNotice = target.notice?.trim() || null
    if (!target.selector) {
      const base = target.error ?? '当前没有聚焦的 Orca 工作区；请先打开一个工作区再试。'
      return recordFailure(fallbackNotice ? `${base}（${fallbackNotice}）` : base)
    }
    const targetLabel = target.label?.trim() || '目标工作区'
    lastTarget = targetSummary(target)
    const otherTabsNotice = (others: TabInfo[]): string | null => {
      if (others.length === 0) return null
      return `另有 ${others.length} 个 Matter v3 标签页在其它工作区（未动它）。`
    }
    let others: TabInfo[] = []
    const detailForOpen = (): string | null => {
      const parts = [warning, fallbackNotice, otherTabsNotice(others)].filter(
        (part): part is string => Boolean(part)
      )
      return parts.length ? redactSecrets(parts.join('；')) : null
    }
    const notesFor = (othersList: TabInfo[]): string | null => {
      const parts = [fallbackNotice, otherTabsNotice(othersList)].filter((part): part is string => Boolean(part))
      return parts.length ? parts.join('；') : null
    }
    const appendNote = (message: string, note: string | null): string =>
      note ? `${message} ${note}` : message
    try {
      const listedBefore = await listTabs()
      if (!listedBefore.ok) {
        throw new Error(`无法查询 Orca 内置浏览器标签页：${listedBefore.error}`)
      }
      others = pickOtherTabs(listedBefore.tabs, target)
      const rt = await ensureRuntime()
      const existing = pickReusableTab(listedBefore.tabs, target)
      if (existing) {
        const sameLivePort = rt.openedOnce && localTabPort(existing) === rt.port
        if (!sameLivePort) {
          const navigateTo = rt.openedOnce ? rt.baseUrl : rt.tokenUrl
          const navigated = await deps.runCli(
            ['goto', '--page', existing.pageId, '--url', navigateTo, '--json'],
            CLI_TIMEOUT_MS
          )
          if (!navigated.ok) {
            const reason = navigated.error ?? '未知错误'
            if (reason.includes('browser_tab_not_found')) {
              // The tab vanished between listing and navigating; create a new one below.
            } else {
              throw new Error(`无法在 Matter v3 标签页中打开页面：${reason}`)
            }
          } else {
            rt.openedOnce = true
            currentTabId = existing.pageId
            tabState = 'open'
            detail = detailForOpen()
            await focusTab(existing.pageId, target.selector)
            publishStatusBar()
            return {
              outcome: 'reused',
              message: appendNote(`已复用 ${targetLabel} 的 Matter v3 标签页并重新载入页面。`, notesFor(others)),
              status: await getStatus(false)
            }
          }
        } else {
          currentTabId = existing.pageId
          tabState = 'open'
          detail = detailForOpen()
          await focusTab(existing.pageId, target.selector)
          publishStatusBar()
          return {
            outcome: 'reused',
            message: appendNote(`已复用并聚焦 ${targetLabel} 的 Matter v3 标签页。`, notesFor(others)),
            status: await getStatus(false)
          }
        }
      }

      const reopeningWithSession = rt.openedOnce
      const url = reopeningWithSession ? rt.baseUrl : rt.tokenUrl
      const pageId = await openTabAt(target.selector, url)
      rt.openedOnce = true
      currentTabId = pageId
      tabState = 'open'
      detail = detailForOpen()
      publishStatusBar()
      return {
        outcome: 'opened',
        message: appendNote(
          reopeningWithSession
            ? `Matter v3 已在 Orca 内置浏览器的新标签页中打开（${targetLabel}）。`
            : `Matter v3 已在 Orca 内置浏览器中打开（${targetLabel}）。`,
          notesFor(others)
        ),
        status: await getStatus(false)
      }
    } catch (error) {
      return recordFailure(sanitizeError(error))
    }
  }

  function open(): Promise<MatterOpenResult> {
    if (disposed) {
      return Promise.resolve({
        outcome: 'error',
        message: '插件正在停止，无法打开 Matter v3。',
        status: {
          dsh: currentDsh(),
          tab: tabState,
          detail: null,
          ...(lastTarget ? { target: lastTarget } : {})
        }
      })
    }
    if (opening) return opening
    let attempt: Promise<MatterOpenResult>
    attempt = doOpen().finally(() => {
      if (opening === attempt) opening = null
    })
    opening = attempt
    return attempt
  }

  async function status(): Promise<MatterLauncherStatus> {
    try {
      return await getStatus(!disposed)
    } catch (error) {
      return {
        dsh: currentDsh(),
        tab: 'unknown',
        detail: sanitizeError(error),
        ...(lastTarget ? { target: lastTarget } : {})
      }
    }
  }

  async function dispose(): Promise<void> {
    if (disposed) return
    disposed = true
    const rt = runtime
    runtime = null
    const child = startingChild
    startingChild = null
    if (rt) {
      rt.intentionalStop = true
      rt.exited = true
      try {
        rt.process.kill('SIGTERM')
      } catch {
        // Already gone.
      }
      if (rt.pid !== null) {
        await wait(200)
        if (isAlive(rt.pid)) {
          try {
            rt.process.kill('SIGKILL')
          } catch {
            // Already gone.
          }
          killPid(rt.pid, 'SIGKILL')
        }
      }
      removeStateFile(rt.pid)
    }
    if (child) {
      try {
        child.kill('SIGTERM')
      } catch {
        // Already gone.
      }
    }
    phase = 'stopped'
    detail = null
    tabState = 'unknown'
  }

  return { status, open, dispose }
}

// ---------------------------------------------------------------------------
// Worker wiring
// ---------------------------------------------------------------------------

let activeService: MatterV3Service | null = null

export async function resolveFocusedWorktree(orca: OrcaWorkerApi): Promise<WorktreeTarget> {
  try {
    const context = await orca.host.call('workspace.readContext', {})
    const workspaceId = context && typeof context.workspaceId === 'string' ? context.workspaceId : ''
    if (!workspaceId) {
      return { selector: null, error: '当前没有聚焦的 Orca 工作区；请先打开一个工作区再试。' }
    }
    try {
      const list = await orca.host.call('workspace.list', {})
      const row = list.workspaces.find((item) => item.id === workspaceId)
      if (row) {
        if (row.hostId && row.hostId !== 'local') {
          return { selector: null, error: '暂只支持在本机工作区打开 Matter v3。' }
        }
        if (row.kind === 'folder') {
          const folderId = row.id.startsWith('folder:') ? row.id.slice('folder:'.length) : row.id
          return { selector: `folder:${folderId}`, workspaceId: row.id }
        }
        if (row.id.includes('::')) return { selector: `id:${row.id}`, workspaceId: row.id }
        return { selector: `path:${row.path}`, workspaceId: row.id }
      }
    } catch {
      // Fall back to the id's own format when the workspace list cannot be read.
    }
    if (workspaceId.startsWith('folder:') || workspaceId.startsWith('id:')) {
      return { selector: workspaceId, workspaceId }
    }
    if (workspaceId.includes('::')) return { selector: `id:${workspaceId}`, workspaceId }
    return { selector: null, error: '无法把当前 Orca 工作区解析为内置浏览器标签页的目标位置。' }
  } catch (error) {
    return { selector: null, error: `无法读取当前 Orca 工作区：${sanitizeError(error)}` }
  }
}

export function selectorFromWorktreeId(worktreeId: string): string | null {
  const id = worktreeId.trim()
  if (!id) return null
  if (/^(?:folder|id|path):/.test(id)) return id
  if (id.includes('::')) return `id:${id}`
  if (id.startsWith('/') || id.startsWith('~')) return `path:${id}`
  return null
}

export function normalizeConfiguredSelector(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  if (/^(?:folder|id|path|name|branch|issue|identity):/.test(value)) return value
  if (value === 'active' || value === 'current') return value
  if (value.startsWith('/') || value.startsWith('~')) return `path:${value}`
  return null
}

function findHomeChat(data: Record<string, unknown> | undefined): Record<string, unknown> | null {
  const raw = data && Array.isArray(data.chats) ? data.chats : []
  const homes = raw.filter(
    (item): item is Record<string, unknown> =>
      isRecord(item) && item.home === true && typeof item.id === 'string' && item.id.length > 0
  )
  if (homes.length === 0) return null
  return (
    homes.find((item) => item.homeOf === 'owner' && item.closed === false) ??
    homes.find((item) => item.closed === false) ??
    homes.find((item) => item.homeOf === 'owner') ??
    homes[0]
  )
}

async function discoverBotHomeWorktree(
  bot: string,
  runCli: (args: string[], timeoutMs?: number) => Promise<CliResult>
): Promise<{ selector: string; worktreeId: string } | null> {
  const chatsResult = await runCli(['bot', 'chats', '--bot', bot, '--json'], CLI_TIMEOUT_MS)
  if (!chatsResult.ok) {
    throw new Error(`无法查询 ${bot} 的聊天列表：${chatsResult.error ?? '未知错误'}`)
  }
  let home = findHomeChat(chatsResult.data)
  if (!home) {
    const allChats = await runCli(['bot', 'chats', '--bot', bot, '--all', '--json'], CLI_TIMEOUT_MS)
    if (allChats.ok) home = findHomeChat(allChats.data)
  }
  if (!home) {
    throw new Error(`未找到 ${bot} 的 Home Chat`)
  }
  const chatId = home.id as string
  const agentsResult = await runCli(['agent', 'list', '--json'], CLI_TIMEOUT_MS)
  if (!agentsResult.ok) {
    throw new Error(`无法查询 Orca agent 列表：${agentsResult.error ?? '未知错误'}`)
  }
  const rawAgents = agentsResult.data && Array.isArray(agentsResult.data.agents)
    ? agentsResult.data.agents
    : []
  const agent = rawAgents.find((item) => isRecord(item) && item.orcaSessionId === chatId)
  const worktreeId =
    agent && typeof agent.worktreeId === 'string' ? agent.worktreeId.trim() : ''
  const selector = selectorFromWorktreeId(worktreeId)
  if (!selector) {
    throw new Error(`未在 Orca agent 列表中找到 ${bot} 的 Home Chat 工作区`)
  }
  return { selector, worktreeId }
}

export interface ResolveTargetOptions {
  env: Record<string, string | undefined>
  runCli: (args: string[], timeoutMs?: number) => Promise<CliResult>
  /** Plugin settings from `settings.get`; env variables still win over them. */
  settings?: MatterPanelSettings
}

const TARGET_HINT = '可在插件设置「固定目标工作区」或环境变量 MATTER_PANEL_WORKTREE 中配置固定工作区选择器。'

/**
 * Resolves the fixed worktree where new Matter v3 tabs open. Precedence:
 * 1. `MATTER_PANEL_WORKTREE` env (legacy override),
 * 2. `settings.worktree` (plugin setting; default is the Matter team group-chat folder),
 * 3. the Home Chat worktree of the bot (`MATTER_PANEL_BOT` env > `settings.bot` > `linmo`),
 *    discovered through `orca bot chats --bot <bot> --json` and `orca agent list --json`,
 * 4. the currently focused worktree, with a Chinese notice explaining the fallback.
 */
export async function resolveTargetWorktree(
  orca: OrcaWorkerApi,
  options: ResolveTargetOptions
): Promise<WorktreeTarget> {
  const env = options.env
  const settings = options.settings === undefined ? { ...DEFAULT_SETTINGS } : options.settings
  const envBot = env.MATTER_PANEL_BOT?.trim()
  const settingBot = settings.bot?.trim()
  const bot = envBot || settingBot || DEFAULT_TARGET_BOT
  const envWorktree = env.MATTER_PANEL_WORKTREE?.trim()
  const settingWorktree = settings.worktree?.trim()
  const configuredRaw = envWorktree || settingWorktree
  if (configuredRaw) {
    const label =
      envWorktree
        ? '固定工作区（MATTER_PANEL_WORKTREE 指定）'
        : configuredRaw === DEFAULT_TARGET_WORKTREE
          ? '固定工作区（Matter team）'
          : '固定工作区（插件设置）'
    const selector = normalizeConfiguredSelector(configuredRaw)
    if (selector) {
      return {
        selector,
        workspaceId: selector,
        source: 'configured',
        label
      }
    }
    const fallback = await resolveFocusedWorktree(orca)
    const settingName = envWorktree ? 'MATTER_PANEL_WORKTREE' : '插件设置「固定目标工作区」'
    const notice = `${settingName} 不是有效的 Orca 工作区选择器（示例：folder:<id>、id:<repo>::<path>、path:/abs/path）；已回退到当前聚焦工作区打开 Matter v3。`
    if (!fallback.selector) {
      return {
        ...fallback,
        source: 'focused',
        notice
      }
    }
    return { ...fallback, source: 'focused', label: '当前聚焦工作区', notice }
  }

  let discoveryError = ''
  try {
    const discovered = await discoverBotHomeWorktree(bot, options.runCli)
    if (discovered) {
      return {
        selector: discovered.selector,
        workspaceId: discovered.worktreeId,
        source: 'bot-home',
        label: `${bot} 工作区（Home Chat 所在文件夹）`
      }
    }
  } catch (error) {
    discoveryError = sanitizeError(error)
  }
  const fallback = await resolveFocusedWorktree(orca)
  const detail = discoveryError || `未找到 ${bot} 的 Home Chat 工作区`
  if (!fallback.selector) {
    return {
      ...fallback,
      source: 'focused',
      notice: `无法定位 ${bot} 的固定工作区（Home Chat）：${detail}；${TARGET_HINT}`
    }
  }
  return {
    ...fallback,
    source: 'focused',
    label: '当前聚焦工作区',
    notice: `无法定位 ${bot} 的固定工作区（Home Chat）：${detail}；已回退到当前聚焦工作区打开 Matter v3。${TARGET_HINT}`
  }
}

function statusBarText(status: MatterLauncherStatus): string {
  if (status.dsh === 'starting') return 'Matter v3 · 启动中…'
  if (status.dsh === 'error') return 'Matter v3 · 启动失败'
  if (status.dsh === 'running' && status.tab === 'open') return 'Matter v3 · 已打开'
  return 'Matter v3'
}

function createWorkerDeps(orca: OrcaWorkerApi, settings: MatterPanelSettings = {}): ServiceDeps {
  const env = process.env
  const runCli = async (args: string[], timeoutMs?: number): Promise<CliResult> => {
    const cli = resolveOrcaCli(env)
    if (!cli) {
      return {
        ok: false,
        error: '找不到 Orca CLI，无法打开内置浏览器标签页。请确认 Orca 已安装或设置 ORCA_CLI_COMMAND。'
      }
    }
    return execOrcaCli(cli, args, { timeoutMs, env })
  }
  return {
    env,
    home: homedir(),
    settings,
    now: () => Date.now(),
    spawnDsh: spawnDshProcess,
    runCli,
    getWorktree: () => resolveTargetWorktree(orca, { env, runCli, settings }),
    syncProfile: async (config) => {
      if (!config.syncProfile) return {}
      try {
        const synced = syncWebProfile({ dshHome: config.dshHome })
        return synced.skipped
          ? { warning: `检测到 ${PROFILE_PLACEHOLDER_SUFFIX} 占位，已跳过 profile 同步，继续使用现有 Web 配置。` }
          : {}
      } catch (error) {
        return { warning: `配置同步失败，已使用现有 Web 配置：${sanitizeError(error)}` }
      }
    },
    log: (message) => {
      try {
        orca.log(message)
      } catch {
        // Logging is cosmetic.
      }
    },
    setStatusBar: (status) => {
      const tone: 'neutral' | 'accent' | 'success' | 'danger' =
        status.dsh === 'error'
          ? 'danger'
          : status.dsh === 'starting'
            ? 'accent'
            : status.dsh === 'running' && status.tab === 'open'
              ? 'success'
              : 'neutral'
      const tooltip = status.detail
        ? `Matter v3：${truncateText(status.detail, 120)}`
        : '打开 Matter v3（固定开在设置的固定工作区，默认 Matter team）'
      try {
        void orca.host
          .call('statusBar.update', {
            id: STATUS_BAR_ID,
            text: statusBarText(status),
            tone,
            tooltip
          })
          .catch(() => {})
      } catch {
        // Status bar updates are cosmetic.
      }
    }
  }
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const settings = await loadPanelSettings(orca)
  const service = createMatterV3Service(createWorkerDeps(orca, settings))
  activeService = service
  orca.panels.handle('matter.status', () => service.status())
  orca.panels.handle('matter.open', () => service.open())
  orca.commands.register('matter.open', async () => {
    const result = await service.open()
    return result.message
  })
}

export async function deactivate(): Promise<void> {
  const service = activeService
  activeService = null
  if (service) await service.dispose()
}
