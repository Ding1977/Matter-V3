// The Matter v3 launcher worker. Orca starts it when the plugin is enabled (its status bar item
// keeps the worker alive) and transpiles this file when it loads: no build step.
//
// It starts one DSH Web process for the plugin's lifetime (optionally syncing the Desktop profile
// into the Web profile first), reads the login URL printed on DSH Web's stdout, and opens it in
// Orca's built-in browser through the Orca CLI (`orca tab create`/`goto`/`switch`).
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
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type {
  DshState,
  MatterErrorCode,
  MatterLauncherStatus,
  MatterOpenResult,
  MatterTokenState,
  TabState
} from './protocol'

// Defaults derive from the current user's home directory; deployments override them with plugin
// settings. No user-specific absolute path is committed.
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
const EXIT_TAIL_LIMIT = 4_000
const EXIT_TAIL_DISPLAY_LIMIT = 800
const MATTER_TOKEN_SECRET_KEY = 'MATTER_TOKEN'
const STATE_STORAGE_KEY = 'dsh-web'
const LAUNCHCTL = '/bin/launchctl'
const LAUNCHCTL_TIMEOUT_MS = 2_000
const MATTER_TITLE = /matter[\s-]*v3/i
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
/**
 * Placeholder suffix a user can leave in the legacy Web profile (`profiles/web`) to keep the
 * plugin from overwriting it: when `<file>.bak-matter-v3` exists as a directory (or any
 * non-regular file), the sync is skipped and the placeholder is left untouched.
 */
export const PROFILE_PLACEHOLDER_SUFFIX = '.bak-matter-v3'

/** Plugin settings declared in orca-plugin.json (`settings.get`); every field is optional. */
export interface MatterPanelSettings {
  worktree?: string
  dshApp?: string
  dshBin?: string
  dshHome?: string
  tokenFile?: string
  syncProfile?: boolean
}

/** Defaults matching the manifest declarations, used when `settings.get` is unavailable. */
export const DEFAULT_SETTINGS: Readonly<MatterPanelSettings> = {
  worktree: '',
  dshApp: '',
  dshBin: '',
  dshHome: '',
  tokenFile: '',
  syncProfile: false
}

/** Keep only known settings with the declared types; unknown keys and wrong types are ignored. */
export function parsePanelSettings(raw: unknown): MatterPanelSettings {
  if (!isRecord(raw)) return {}
  const out: MatterPanelSettings = {}
  const readString = (key: 'worktree' | 'dshApp' | 'dshBin' | 'dshHome' | 'tokenFile'): void => {
    const value = raw[key]
    if (typeof value === 'string') out[key] = value.trim()
  }
  readString('worktree')
  readString('dshApp')
  readString('dshBin')
  readString('dshHome')
  readString('tokenFile')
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
      log('Matter v3: 当前 Orca 不提供 settings.get，使用默认设置。')
      return defaults
    }
    const result = await orca.host.call('settings.get', {})
    const raw = isRecord(result) && isRecord(result.settings) ? result.settings : result
    return { ...defaults, ...parsePanelSettings(raw) }
  } catch (error) {
    log(`Matter v3: 读取插件设置失败，已回退默认设置：${sanitizeError(error)}`)
    return defaults
  }
}

export type TokenSource = 'secret' | 'file' | 'launchctl'

export interface ResolvedMatterToken {
  token: string | null
  source: TokenSource | null
}

export interface MatterTokenSources {
  /** From `secrets:own` (`orca.secrets.get('MATTER_TOKEN')`). */
  secret?: string | null
  /** Owner-only file path from the `tokenFile` plugin setting. */
  tokenFile?: string | null
  readTokenFile?: (path: string) => string | null
  runLaunchctl?: () => string | null
  platform?: string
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
 * 1. `secrets:own` (`MATTER_TOKEN`), 2. the 0600 file named by the `tokenFile` setting,
 * 3. `/bin/launchctl getenv MATTER_TOKEN` on macOS only (optional fallback).
 * Worker environment variables such as `MATTER_TOKEN` are not inherited by plugins and are not
 * consulted. The value stays in memory and is never logged or returned by this module.
 */
export function resolveMatterToken(sources: MatterTokenSources = {}): ResolvedMatterToken {
  const secret = sources.secret?.trim()
  if (secret) return { token: secret, source: 'secret' }

  const tokenFile = sources.tokenFile?.trim()
  if (tokenFile) {
    const readToken = sources.readTokenFile ?? readMatterTokenFile
    try {
      const fromFile = readToken(tokenFile)?.trim()
      if (fromFile) return { token: fromFile, source: 'file' }
    } catch {
      // Loose, unreadable or missing file: continue with the platform fallback.
    }
  }

  const platform = sources.platform ?? process.platform
  if (platform === 'darwin') {
    const runLaunchctl = sources.runLaunchctl ?? (() => launchctlGetenv('MATTER_TOKEN'))
    try {
      const fromLaunchctl = runLaunchctl()?.trim()
      if (fromLaunchctl) return { token: fromLaunchctl, source: 'launchctl' }
    } catch {
      // launchctl is an optional fallback.
    }
  }
  return { token: null, source: null }
}

/** Actionable message shown when no Matter token is available. Never contains a token value. */
export function missingTokenWarning(platform: string = process.platform): string {
  const base =
    '需要配置 MATTER_TOKEN：请在 Matter v3 面板保存令牌（secrets:own），或在插件设置中指定权限为 0600 的令牌文件路径。'
  return platform === 'darwin'
    ? `${base}macOS 也可用 launchctl setenv MATTER_TOKEN 作为可选回退。`
    : `${base}当前平台不支持 launchctl 回退。`
}

export interface DshEnvironment {
  env: Record<string, string | undefined>
  tokenResolved: boolean
}

export interface DshEnvironmentOptions {
  baseEnv?: Record<string, string | undefined>
  token?: string | null
}

/** Builds the DSH Web child environment with the resolved Matter token only. */
export function buildDshEnvironment(
  config: MatterV3Config,
  options: DshEnvironmentOptions = {}
): DshEnvironment {
  const baseEnv = options.baseEnv ?? process.env
  const env: Record<string, string | undefined> = {
    ...baseEnv,
    ELECTRON_RUN_AS_NODE: '1',
    DSH_HOME: config.dshHome
  }
  // Never forward an inherited MATTER_TOKEN: only the resolved secrets/file/launchctl token is used.
  delete env.MATTER_TOKEN
  const token = options.token?.trim() || null
  if (token) env.MATTER_TOKEN = token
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

function normalizePathKey(path: string): string {
  let value = path.trim()
  if (value === '~' || value.startsWith('~/') || value.startsWith('~\\')) {
    value = expandHome(value, homedir())
  }
  if (value.length > 1) value = value.replace(/\/+$/, '') || '/'
  return value
}

function splitRepoPath(id: string): { repoId: string; path: string } | null {
  const index = id.indexOf('::')
  if (index <= 0) return null
  return { repoId: id.slice(0, index), path: id.slice(index + 2) }
}

export interface MatterV3Config {
  dshApp: string
  dshBin: string
  dshHome: string
  syncProfile: boolean
  tokenFile: string
}

/**
 * Resolve the launcher configuration from plugin settings and code defaults. The worker
 * environment is not used for launcher configuration because Orca withholds arbitrary variables.
 */
export function resolveConfig(
  _env: Record<string, string | undefined>,
  home = homedir(),
  settings: MatterPanelSettings = {}
): MatterV3Config {
  const rawApp = settings.dshApp?.trim()
  const dshApp = rawApp ? expandHome(rawApp, home) : DEFAULT_DSH_APP
  const rawBin = settings.dshBin?.trim()
  const dshBin = rawBin ? expandHome(rawBin, home) : binPathForApp(dshApp)
  const rawHome = settings.dshHome?.trim()
  const dshHome = rawHome ? expandHome(rawHome, home) : join(home, '.dsh')
  const syncProfile =
    typeof settings.syncProfile === 'boolean' ? settings.syncProfile : DEFAULT_SETTINGS.syncProfile === true
  const rawTokenFile = settings.tokenFile?.trim()
  const tokenFile = rawTokenFile ? expandHome(rawTokenFile, home) : ''
  return { dshApp, dshBin, dshHome, syncProfile, tokenFile }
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
  code?: string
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
              finish({
                ok: false,
                ...(code ? { code } : {}),
                error: redactSecrets(detail || 'Orca CLI 返回了失败结果。')
              })
              return
            }
            const errorInfo = error as
              | (Error & { code?: unknown; killed?: boolean; signal?: unknown })
              | null
            const wasKilled = errorInfo?.killed === true || errorInfo?.signal === 'SIGTERM'
            const exitCode =
              errorInfo && typeof errorInfo.code === 'number' ? `（退出码 ${errorInfo.code}）` : ''
            if (wasKilled && (!errorInfo || typeof errorInfo.code !== 'number')) {
              const seconds = Math.round((options.timeoutMs ?? CLI_TIMEOUT_MS) / 1000)
              finish({ ok: false, code: 'timeout', error: `Orca CLI 调用超时（${seconds} 秒）。` })
              return
            }
            const tail =
              errorOutput.trim()
                ? `：${truncateText(redactSecrets(errorOutput.trim()), 200)}`
                : ''
            finish({
              ok: false,
              error: `Orca CLI 调用失败${exitCode}${tail}`,
              ...(errorInfo?.code === 'ETIMEDOUT' ? { code: 'timeout' } : {})
            })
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

/** Terminate a process group / tree on POSIX; taskkill /T on Windows. Best effort. */
function killProcessTree(pid: number, signal: string = 'SIGTERM'): void {
  if (!Number.isInteger(pid) || pid <= 0) return
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 3_000 })
    } catch {
      // Already gone or taskkill unavailable.
    }
    return
  }
  try {
    process.kill(-pid, signal)
  } catch {
    // Not a group leader or already gone.
  }
  try {
    process.kill(pid, signal)
  } catch {
    // Already gone.
  }
}

export function spawnDshProcess(config: MatterV3Config, token: string | null = null): DshProcessHandle {
  const { env: childEnv, tokenResolved } = buildDshEnvironment(config, { token })
  const child = spawn(config.dshApp, [config.dshBin, 'web', '--no-open', '--port', '0'], {
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    // Own process group on POSIX so stopping the worker can end any children too.
    detached: process.platform !== 'win32'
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
      const sig = signal ?? 'SIGTERM'
      if (child.pid) {
        try {
          if (process.platform !== 'win32') process.kill(-child.pid, sig)
        } catch {
          // Group already gone or not a group leader.
        }
      }
      try {
        child.kill(sig)
      } catch {
        // Already gone.
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Default process helpers and state storage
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
  killProcessTree(pid, signal)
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

export interface StoredState {
  pid: number | null
  port: number | null
  startedAt: number | null
}

/** Persistence for the current DSH Web pid/port/startedAt (Orca `storage:own` in production). */
export interface StateStore {
  read(): Promise<StoredState | null>
  write(state: StoredState): Promise<void>
  remove(expectedPid?: number | null): Promise<void>
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export interface WorktreeTarget {
  selector: string | null
  workspaceId?: string
  error?: string
  errorCode?: MatterErrorCode
  /** Where the selector came from: fixed plugin setting or the currently focused workspace. */
  source?: 'configured' | 'focused'
  /** Human-readable source used in errors and labels. */
  origin?: string
  /** Display name for user-facing copy. */
  label?: string
  /** Canonical ids/paths used to match tabs in the target workspace. */
  matchKeys?: string[]
}

export interface SyncOutcome {
  warning?: string
  info?: string
}

export interface TokenResolution {
  token: string | null
  source: TokenSource | null
}

export interface ServiceDeps {
  env: Record<string, string | undefined>
  home?: string
  /** Plugin settings from `settings.get`. */
  settings?: MatterPanelSettings
  now?: () => number
  spawnDsh: (config: MatterV3Config, token: string | null) => DshProcessHandle
  runCli: (args: string[], timeoutMs?: number) => Promise<CliResult>
  getWorktree: (settings: MatterPanelSettings) => Promise<WorktreeTarget>
  syncProfile: (config: MatterV3Config) => Promise<SyncOutcome>
  resolveToken: (config: MatterV3Config) => Promise<TokenResolution>
  stateStore: StateStore
  log: (message: string) => void
  publishStatus?: (status: MatterLauncherStatus) => void
  wait?: (ms: number) => Promise<void>
  isProcessAlive?: (pid: number) => boolean
  readProcessCommand?: (pid: number) => Promise<string | null>
  killPid?: (pid: number, signal?: string) => void
}

export interface MatterV3Service {
  status(): Promise<MatterLauncherStatus>
  open(): Promise<MatterOpenResult>
  refresh(): Promise<MatterLauncherStatus>
  updateSettings(settings: MatterPanelSettings): Promise<MatterLauncherStatus>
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

interface TargetSummary {
  label: string
  selector: string
  source?: 'configured' | 'focused'
}

class LauncherError extends Error {
  readonly code: MatterErrorCode

  constructor(code: MatterErrorCode, message: string) {
    super(message)
    this.name = 'LauncherError'
    this.code = code
  }
}

function isMatterErrorCode(value: string): value is MatterErrorCode {
  return (
    value === 'no_focused_workspace' ||
    value === 'invalid_target' ||
    value === 'selector_not_found' ||
    value === 'workspace_lookup_failed' ||
    value === 'unsupported_host' ||
    value === 'cli_unavailable' ||
    value === 'cli_timeout' ||
    value === 'browser_tab_not_found' ||
    value === 'dsh_start_failed' ||
    value === 'disposed' ||
    value === 'action_failed'
  )
}

function failureCode(error: unknown, fallback: MatterErrorCode): MatterErrorCode {
  if (error instanceof LauncherError) return error.code
  if (isRecord(error) && typeof error.code === 'string' && isMatterErrorCode(error.code)) {
    return error.code
  }
  return fallback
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

interface CliFailureInfo {
  code: MatterErrorCode
  raw: string
}

function classifyCliFailure(code: string | undefined, error: string | undefined): CliFailureInfo {
  const rawCode = (code ?? '').trim()
  const rawError = (error ?? '').trim()
  const text = `${rawCode} ${rawError}`
  if (rawCode === 'selector_not_found' || rawError.includes('selector_not_found')) {
    return { code: 'selector_not_found', raw: rawError || rawCode }
  }
  if (rawCode === 'browser_tab_not_found' || rawError.includes('browser_tab_not_found')) {
    return { code: 'browser_tab_not_found', raw: rawError || rawCode }
  }
  if (
    rawCode === 'timeout' ||
    rawCode === 'cli_timeout' ||
    /timeout|timed out|ETIMEDOUT|超时/i.test(text)
  ) {
    return { code: 'cli_timeout', raw: rawError || rawCode || 'Orca CLI 调用超时' }
  }
  if (rawCode === 'cli_unavailable' || rawError.includes('找不到 Orca CLI')) {
    return { code: 'cli_unavailable', raw: rawError || rawCode }
  }
  if (isMatterErrorCode(rawCode)) return { code: rawCode, raw: rawError || rawCode }
  return { code: 'action_failed', raw: rawError || rawCode || '未知错误' }
}

function sourceLabel(source: WorktreeTarget['source']): string {
  return source === 'configured' ? '插件设置「固定目标工作区」' : '当前聚焦工作区'
}

function targetDescriptor(target: WorktreeTarget): string {
  const origin = target.origin ?? sourceLabel(target.source)
  return `选择器：${target.selector ?? '无'}，来源：${origin}`
}

function cliFailureMessage(info: CliFailureInfo, target: WorktreeTarget, action: string): string {
  const scope = targetDescriptor(target)
  if (info.code === 'selector_not_found') {
    return `${action}（selector_not_found）：目标工作区不存在（${scope}）。请在插件设置「固定目标工作区」重新选择工作区，或清空该设置以跟随当前聚焦工作区。`
  }
  if (info.code === 'browser_tab_not_found') {
    return `${action}（browser_tab_not_found）：目标工作区中的标签页不存在或已关闭（${scope}）。请重试，插件会在目标工作区重新打开标签页。`
  }
  if (info.code === 'cli_timeout') {
    return `${action}（cli_timeout）：Orca CLI 调用超时（${scope}）。请确认 Orca 窗口可响应后重试。`
  }
  if (info.code === 'cli_unavailable') {
    return `${action}（cli_unavailable）：找不到 Orca CLI，无法操作内置浏览器标签页。请确认 Orca 已安装并正在运行（${scope}）。`
  }
  return `${action}（${info.code}）：${info.raw}（${scope}）。`
}

export function createMatterV3Service(deps: ServiceDeps): MatterV3Service {
  let settings: MatterPanelSettings = deps.settings ?? {}
  let config = resolveConfig(deps.env, deps.home, settings)
  const now = deps.now ?? (() => Date.now())
  const wait = deps.wait ?? defaultSleep
  const isAlive = deps.isProcessAlive ?? defaultIsProcessAlive
  const readProcessCommand = deps.readProcessCommand ?? defaultReadProcessCommand
  const killPid = deps.killPid ?? defaultKillPid
  const stateStore = deps.stateStore

  let phase: DshState = 'stopped'
  let runtime: Runtime | null = null
  let starting: Promise<Runtime> | null = null
  let startingChild: DshProcessHandle | null = null
  let opening: Promise<MatterOpenResult> | null = null
  let currentTabId: string | null = null
  let tabState: TabState = 'unknown'
  let syncWarning: string | null = null
  let tokenWarning: string | null = null
  let otherTabsWarning: string | null = null
  let lastError: string | null = null
  let disposed = false
  let knownPorts: number[] = []
  let lastTarget: TargetSummary | null = null
  let tokenState: MatterTokenState = { configured: false, source: null }

  function targetSummary(target: WorktreeTarget | null): TargetSummary | null {
    const label = target?.label?.trim()
    if (!target?.selector || !label) return null
    return {
      label,
      selector: target.selector,
      ...(target.source ? { source: target.source } : {})
    }
  }

  function currentDsh(): DshState {
    if (phase === 'running') return runtime && !runtime.exited ? 'running' : 'error'
    return phase
  }

  function currentWarnings(): string[] {
    const parts = [syncWarning, tokenWarning, otherTabsWarning].filter(
      (part): part is string => Boolean(part)
    )
    return [...new Set(parts.map((part) => redactSecrets(part)))]
  }

  function buildDetail(): string | null {
    const parts = [lastError, ...currentWarnings()].filter((part): part is string => Boolean(part))
    return parts.length ? redactSecrets(parts.join('；')) : null
  }

  function snapshotStatus(): MatterLauncherStatus {
    return {
      dsh: currentDsh(),
      tab: tabState,
      detail: buildDetail(),
      error: lastError ? redactSecrets(lastError) : null,
      warnings: currentWarnings(),
      target: lastTarget,
      token: { ...tokenState }
    }
  }

  function publishSnapshot(): void {
    try {
      deps.publishStatus?.(snapshotStatus())
    } catch {
      // Status updates are cosmetic.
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

  async function cleanupPreviousState(): Promise<number | null> {
    let stored: StoredState | null = null
    try {
      stored = await stateStore.read()
    } catch (error) {
      safeLog(`Matter v3: 读取持久化状态失败：${sanitizeError(error)}`)
      return null
    }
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
      await stateStore.remove()
    } catch {
      // Best effort cleanup.
    }
    return previousPort
  }

  function looksLikeOurDsh(command: string): boolean {
    return (
      command.includes('dsh') &&
      /bin\.js\s+web(?:\s|$)/.test(command) &&
      command.includes('--no-open') &&
      command.includes('--port')
    )
  }

  async function writeState(rt: Runtime): Promise<void> {
    try {
      await stateStore.write({ pid: rt.pid, port: rt.port, startedAt: rt.startedAt })
    } catch (error) {
      safeLog(`Matter v3: 写入插件状态失败：${sanitizeError(error)}`)
    }
  }

  async function removeState(expectedPid?: number | null): Promise<void> {
    try {
      await stateStore.remove(expectedPid)
    } catch (error) {
      safeLog(`Matter v3: 清理插件状态失败：${sanitizeError(error)}`)
    }
  }

  async function resolveTokenForConfig(): Promise<TokenResolution> {
    try {
      const resolved = await deps.resolveToken(config)
      const token = resolved.token?.trim() || null
      tokenState = { configured: Boolean(token), source: token ? resolved.source : null }
      tokenWarning = token ? null : missingTokenWarning()
      return { token, source: token ? resolved.source : null }
    } catch (error) {
      tokenState = { configured: false, source: null }
      tokenWarning = missingTokenWarning()
      safeLog(`Matter v3: 读取 Matter 令牌失败：${sanitizeError(error)}`)
      return { token: null, source: null }
    }
  }

  function ensureRuntime(): Promise<Runtime> {
    if (runtime && !runtime.exited) return Promise.resolve(runtime)
    if (starting) return starting
    const attempt = (async (): Promise<Runtime> => {
      try {
        if (disposed) throw new LauncherError('disposed', '插件正在停止，无法启动 DSH Web。')
        const previousPort = await cleanupPreviousState()
        rememberPort(previousPort)
        syncWarning = null
        tokenWarning = null
        if (config.syncProfile) {
          safeLog('Matter v3: 开始同步 DSH Web profile（syncProfile=true）。')
          const synced = await deps.syncProfile(config)
          if (synced.warning) {
            syncWarning = redactSecrets(synced.warning)
            safeLog(`Matter v3: ${syncWarning}`)
          } else if (synced.info) {
            safeLog(`Matter v3: ${synced.info}`)
          }
        } else {
          safeLog('Matter v3: 已跳过 profile 同步（syncProfile=false，不写 $DSH_HOME/profiles/web）。')
        }
        if (disposed) throw new LauncherError('disposed', '插件正在停止，无法启动 DSH Web。')

        const tokenInfo = await resolveTokenForConfig()
        if (tokenInfo.token) {
          safeLog(`Matter v3: Matter 令牌已解析（来源：${tokenInfo.source ?? '未知'}），不记录令牌内容。`)
        } else {
          safeLog(`Matter v3: ${tokenWarning ?? missingTokenWarning()}`)
        }
        phase = 'starting'
        publishSnapshot()

        let handle: DshProcessHandle
        try {
          handle = deps.spawnDsh(config, tokenInfo.token)
        } catch (error) {
          throw new LauncherError('dsh_start_failed', `无法启动 DSH Web：${sanitizeError(error)}`)
        }
        if (handle.matterTokenResolved === false && !tokenInfo.token) {
          tokenWarning = tokenWarning ?? missingTokenWarning()
          safeLog(`Matter v3: ${tokenWarning}`)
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
            finishError(new LauncherError('dsh_start_failed', 'DSH Web 启动超时（60 秒）。'))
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
            tail = `${tail}${clean}`.slice(-EXIT_TAIL_LIMIT)
          })
          handle.onError((error) => {
            finishError(new LauncherError('dsh_start_failed', `无法启动 DSH Web：${sanitizeError(error)}`))
          })
          handle.onExit((info) => {
            if (settled) return
            const cleanTail = redactSecrets(tail.trim())
            const diagnostics = cleanTail
              ? `：${truncateText(cleanTail, EXIT_TAIL_DISPLAY_LIMIT)}`
              : ''
            safeLog(`Matter v3: DSH Web 启动期间退出（${describeExit(info)}）${diagnostics}`)
            finishError(
              new LauncherError(
                'dsh_start_failed',
                `DSH Web 启动失败（${describeExit(info)}）${diagnostics}`
              )
            )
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
          throw new LauncherError('dsh_start_failed', 'DSH Web 输出了无法识别的打开地址。')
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
        await writeState(rt)
        publishSnapshot()

        handle.onExit((info) => {
          rt.exited = true
          if (rt.intentionalStop) return
          safeLog(`Matter v3: DSH Web 已退出（${describeExit(info)}）。`)
          if (runtime === rt) {
            phase = 'error'
            lastError = `DSH Web 已退出（${describeExit(info)}）`
            void removeState(rt.pid)
            publishSnapshot()
          }
        })
        handle.onError((error) => {
          if (runtime !== rt || rt.exited) return
          rt.exited = true
          safeLog(`Matter v3: DSH Web 出错：${sanitizeError(error)}`)
          phase = 'error'
          lastError = `DSH Web 出错：${sanitizeError(error)}`
          void removeState(rt.pid)
          publishSnapshot()
        })
        return rt
      } catch (error) {
        if (disposed) phase = 'stopped'
        else phase = 'error'
        throw error instanceof LauncherError
          ? error
          : new LauncherError(failureCode(error, 'dsh_start_failed'), sanitizeError(error))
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

  async function listTabs(): Promise<
    { ok: true; tabs: TabInfo[] } | { ok: false; code?: string; error: string }
  > {
    try {
      const result = await deps.runCli(['tab', 'list', '--worktree', 'all', '--json'], CLI_TIMEOUT_MS)
      if (!result.ok) {
        return {
          ok: false,
          ...(result.code ? { code: result.code } : {}),
          error: result.error ?? 'Orca CLI 无法列出内置浏览器标签页。'
        }
      }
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

  function otherTabsMessage(others: TabInfo[]): string | null {
    return others.length > 0 ? `另有 ${others.length} 个 Matter v3 标签页在其它工作区（未动它）。` : null
  }

  async function getStatus(checkTab: boolean): Promise<MatterLauncherStatus> {
    const dsh = currentDsh()
    let tab: TabState = tabState
    if (!disposed) await resolveTokenForConfig()
    if (checkTab && !disposed) {
      const listed = await listTabs()
      let target: WorktreeTarget | null = null
      try {
        target = await deps.getWorktree(settings)
      } catch {
        target = null
      }
      lastTarget = targetSummary(target)
      if (listed.ok) {
        const found = target?.selector ? pickReusableTab(listed.tabs, target) : null
        tab = found ? 'open' : 'none'
        tabState = tab
        otherTabsWarning =
          target?.selector && target ? otherTabsMessage(pickOtherTabs(listed.tabs, target)) : null
      } else {
        tab = 'unknown'
        tabState = 'unknown'
      }
    }
    return snapshotStatus()
  }

  function recordFailure(message: string, code: MatterErrorCode): MatterOpenResult {
    const safe = sanitizeError(message)
    lastError = safe
    const status = snapshotStatus()
    publishSnapshot()
    safeLog(`Matter v3: ${safe}（${code}）`)
    return {
      outcome: 'error',
      code,
      message: safe,
      status
    }
  }

  async function focusTab(pageId: string, target: WorktreeTarget): Promise<void> {
    // Only in-target tabs reach here (pickReusableTab filters by the target workspace), so a
    // scoped switch is always the right ask and there is no global fallback to another worktree.
    const selector = target.selector
    if (!selector) throw new LauncherError('invalid_target', '目标工作区选择器为空。')
    const scoped = await deps.runCli(
      ['tab', 'switch', '--page', pageId, '--focus', '--worktree', selector, '--json'],
      CLI_TIMEOUT_MS
    )
    if (!scoped.ok) {
      const info = classifyCliFailure(scoped.code, scoped.error)
      throw new LauncherError(
        info.code,
        cliFailureMessage(info, target, '无法聚焦目标工作区的 Matter v3 标签页')
      )
    }
  }

  async function openTabAt(target: WorktreeTarget, url: string): Promise<string> {
    const selector = target.selector
    if (!selector) throw new LauncherError('invalid_target', '目标工作区选择器为空。')
    const result = await deps.runCli(
      ['tab', 'create', '--url', url, '--split', 'right', '--focus', '--worktree', selector, '--json'],
      CLI_TIMEOUT_MS
    )
    if (!result.ok) {
      const info = classifyCliFailure(result.code, result.error)
      throw new LauncherError(
        info.code,
        cliFailureMessage(info, target, '无法在 Orca 内置浏览器中打开标签页')
      )
    }
    const pageId = typeof result.data?.browserPageId === 'string' ? result.data.browserPageId : ''
    if (!pageId) throw new LauncherError('action_failed', 'Orca 未返回内置浏览器标签页 ID。')
    return pageId
  }

  async function doOpen(): Promise<MatterOpenResult> {
    lastError = null
    let target: WorktreeTarget
    try {
      target = await deps.getWorktree(settings)
    } catch (error) {
      target = {
        selector: null,
        error: `无法解析目标工作区（来源：当前聚焦工作区）：${sanitizeError(error)}`,
        errorCode: 'invalid_target',
        source: 'focused',
        origin: '当前聚焦工作区'
      }
    }
    if (!target.selector) {
      const base =
        target.error ??
        `无法解析目标工作区（来源：${target.origin ?? sourceLabel(target.source)}）。请先打开一个工作区，或在插件设置「固定目标工作区」中固定一个工作区。`
      return recordFailure(base, target.errorCode ?? 'invalid_target')
    }
    const targetLabel = target.label?.trim() || '目标工作区'
    lastTarget = targetSummary(target)
    const appendNote = (message: string, note: string | null): string =>
      note ? `${message} ${note}` : message
    let others: TabInfo[] = []
    try {
      const listedBefore = await listTabs()
      if (!listedBefore.ok) {
        const info = classifyCliFailure(listedBefore.code, listedBefore.error)
        throw new LauncherError(
          info.code,
          cliFailureMessage(info, target, '无法查询 Orca 内置浏览器标签页')
        )
      }
      others = pickOtherTabs(listedBefore.tabs, target)
      otherTabsWarning = otherTabsMessage(others)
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
            const info = classifyCliFailure(navigated.code, navigated.error)
            if (info.code !== 'browser_tab_not_found') {
              throw new LauncherError(
                info.code,
                cliFailureMessage(info, target, '无法在 Matter v3 标签页中打开页面')
              )
            }
          } else {
            rt.openedOnce = true
            currentTabId = existing.pageId
            tabState = 'open'
            lastError = null
            publishSnapshot()
            await focusTab(existing.pageId, target)
            return {
              outcome: 'reused',
              code: null,
              message: appendNote(
                `已复用 ${targetLabel} 的 Matter v3 标签页并重新载入页面。`,
                otherTabsWarning
              ),
              status: await getStatus(false)
            }
          }
        } else {
          currentTabId = existing.pageId
          tabState = 'open'
          lastError = null
          publishSnapshot()
          await focusTab(existing.pageId, target)
          return {
            outcome: 'reused',
            code: null,
            message: appendNote(`已复用并聚焦 ${targetLabel} 的 Matter v3 标签页。`, otherTabsWarning),
            status: await getStatus(false)
          }
        }
      }

      const reopeningWithSession = rt.openedOnce
      const url = reopeningWithSession ? rt.baseUrl : rt.tokenUrl
      const pageId = await openTabAt(target, url)
      rt.openedOnce = true
      currentTabId = pageId
      tabState = 'open'
      lastError = null
      publishSnapshot()
      return {
        outcome: 'opened',
        code: null,
        message: appendNote(
          reopeningWithSession
            ? `Matter v3 已在 Orca 内置浏览器的新标签页中打开（${targetLabel}）。`
            : `Matter v3 已在 Orca 内置浏览器中打开（${targetLabel}）。`,
          otherTabsWarning
        ),
        status: await getStatus(false)
      }
    } catch (error) {
      return recordFailure(sanitizeError(error), failureCode(error, 'action_failed'))
    }
  }

  function open(): Promise<MatterOpenResult> {
    if (disposed) {
      return Promise.resolve({
        outcome: 'error',
        code: 'disposed',
        message: '插件正在停止，无法打开 Matter v3。',
        status: snapshotStatus()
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
      lastError = sanitizeError(error)
      return snapshotStatus()
    }
  }

  async function refresh(): Promise<MatterLauncherStatus> {
    const current = await status()
    try {
      deps.publishStatus?.(current)
    } catch {
      // Status updates are cosmetic.
    }
    return current
  }

  async function updateSettings(next: MatterPanelSettings): Promise<MatterLauncherStatus> {
    settings = next
    config = resolveConfig(deps.env, deps.home, settings)
    return refresh()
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
      await removeState(rt.pid)
    }
    if (child) {
      try {
        child.kill('SIGTERM')
      } catch {
        // Already gone.
      }
    }
    phase = 'stopped'
    lastError = null
    tabState = 'unknown'
  }

  return { status, open, refresh, updateSettings, dispose }
}

// ---------------------------------------------------------------------------
// Workspace selectors and target resolution
// ---------------------------------------------------------------------------

export interface WorkspaceRow {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  path: string
  branch: string | null
  hostId: string | null
  projectId?: string | null
  project?: string | null
}

function parseWorkspaceRows(data: unknown): WorkspaceRow[] {
  if (!isRecord(data) || !Array.isArray(data.workspaces)) return []
  const rows: WorkspaceRow[] = []
  for (const item of data.workspaces) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id) continue
    const kind = item.kind === 'folder' ? 'folder' : 'worktree'
    rows.push({
      id: item.id,
      kind,
      name: typeof item.name === 'string' ? item.name : '',
      path: typeof item.path === 'string' ? item.path : '',
      branch: typeof item.branch === 'string' ? item.branch : null,
      hostId: typeof item.hostId === 'string' ? item.hostId : null,
      ...(typeof item.projectId === 'string' ? { projectId: item.projectId } : {}),
      ...(typeof item.project === 'string' ? { project: item.project } : {})
    })
  }
  return rows
}

function selectorPath(selector: string): string | null {
  if (selector.startsWith('path:')) return normalizePathKey(selector.slice(5))
  if (selector.startsWith('id:')) {
    const split = splitRepoPath(selector.slice(3))
    return split ? normalizePathKey(split.path) : null
  }
  if (selector.startsWith('identity:') || selector.startsWith('folder:')) return null
  if (selector.startsWith('name:') || selector.startsWith('branch:')) return null
  const split = splitRepoPath(selector)
  if (split) return normalizePathKey(split.path)
  if (selector.startsWith('/') || selector.startsWith('~')) return normalizePathKey(selector)
  return null
}

/** Normalize one workspace id/selector into comparable forms (prefix and path forms). */
function selectorForms(raw: string): string[] {
  const value = raw.trim()
  if (!value) return []
  const forms = new Set<string>([value])
  const selector = selectorFromWorktreeId(value)
  if (selector) {
    forms.add(selector)
    const path = selectorPath(selector)
    if (path) forms.add(`path:${path}`)
  }
  return [...forms]
}

/**
 * Converts a workspace id from `workspace.readContext` / `workspace.list` into an Orca CLI
 * `--worktree` selector without guessing from `kind`. Existing prefixes are kept; a
 * `<repoId>::<path>` id becomes `id:<repoId>::<path>`; project-group folder workspaces keep
 * their `folder:<uuid>` id.
 */
export function selectorForWorkspaceId(rawId: string, path?: string): string | null {
  const id = rawId.trim()
  if (!id) return null
  if (/^(?:identity|folder|id|path|name|branch):/.test(id)) return id
  if (id.includes('::')) return `id:${id}`
  if (id === 'active' || id === 'current') return id
  if (id.startsWith('/') || id.startsWith('~')) return `path:${id}`
  if (path && path.trim()) return `path:${normalizePathKey(path)}`
  return null
}

function workspaceMatchKeys(row: WorkspaceRow): string[] {
  const keys = new Set<string>([row.id])
  const selector = selectorForWorkspaceId(row.id, row.path)
  if (selector) keys.add(selector)
  if (row.projectId && row.path) keys.add(`id:${row.projectId}::${row.path}`)
  if (row.path) keys.add(`path:${normalizePathKey(row.path)}`)
  return [...keys]
}

function workspaceRowMatchesSelector(row: WorkspaceRow, selector: string): boolean {
  if (selector.startsWith('name:')) return row.name === selector.slice(5)
  if (selector.startsWith('branch:')) return row.branch === selector.slice(7)
  if (selector === 'active' || selector === 'current') return false
  const rowForms = new Set<string>()
  for (const key of workspaceMatchKeys(row)) {
    for (const form of selectorForms(key)) rowForms.add(form)
  }
  for (const form of selectorForms(selector)) {
    if (rowForms.has(form)) return true
  }
  return false
}

function rowMatchesFocusedId(row: WorkspaceRow, workspaceId: string): boolean {
  if (row.id === workspaceId) return true
  const forms = new Set(selectorForms(workspaceId))
  for (const form of forms) {
    if (selectorForms(row.id).includes(form)) return true
  }
  return false
}

/**
 * Maps a workspace id (and any tab `worktreeId` form) to an Orca CLI selector:
 * existing `identity:`/`folder:`/`id:`/`path:` prefixes are used as-is;
 * `<repoId>::<path>` becomes `id:<repoId>::<path>`.
 */
export function selectorFromWorktreeId(worktreeId: string): string | null {
  const id = worktreeId.trim()
  if (!id) return null
  if (/^(?:identity|folder|id|path|name|branch):/.test(id)) return id
  if (id === 'active' || id === 'current') return id
  if (id.includes('::')) return `id:${id}`
  if (id.startsWith('/') || id.startsWith('~')) return `path:${id}`
  return null
}

export function normalizeConfiguredSelector(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  if (/^(?:identity|folder|id|path|name|branch):/.test(value)) return value
  if (value === 'active' || value === 'current') return value
  if (value.includes('::')) return `id:${value}`
  if (value.startsWith('/') || value.startsWith('~')) return `path:${value}`
  return null
}

/** Whether a browser tab belongs to the target workspace, using canonical ids/paths. */
export function tabMatchesTarget(
  tab: { worktreeId?: string },
  target: Pick<WorktreeTarget, 'selector' | 'workspaceId' | 'matchKeys'>
): boolean {
  const worktreeId = tab.worktreeId?.trim()
  if (!worktreeId) return false
  const keys = [
    ...(target.selector ? [target.selector] : []),
    ...(target.workspaceId ? [target.workspaceId] : []),
    ...(target.matchKeys ?? [])
  ]
  if (keys.length === 0) return false
  const tabForms = new Set(selectorForms(worktreeId))
  for (const key of keys) {
    for (const form of selectorForms(key)) {
      if (tabForms.has(form)) return true
    }
  }
  return false
}

export async function resolveFocusedWorktree(orca: OrcaWorkerApi): Promise<WorktreeTarget> {
  const origin = '当前聚焦工作区'
  try {
    const context = await orca.host.call('workspace.readContext', {})
    const workspaceId = context && typeof context.workspaceId === 'string' ? context.workspaceId.trim() : ''
    if (!workspaceId) {
      return {
        selector: null,
        error:
          '当前没有聚焦的 Orca 工作区（来源：当前聚焦工作区）。请先打开一个工作区，或在插件设置「固定目标工作区」中固定一个工作区。',
        errorCode: 'no_focused_workspace',
        source: 'focused',
        origin,
        label: '当前聚焦工作区'
      }
    }
    try {
      const list = await orca.host.call('workspace.list', {})
      const rows = parseWorkspaceRows(list)
      const row = rows.find((item) => rowMatchesFocusedId(item, workspaceId))
      if (row) {
        const selector = selectorForWorkspaceId(row.id, row.path)
        if (!selector) {
          return {
            selector: null,
            error: `无法把当前 Orca 工作区解析为内置浏览器标签页的目标位置（workspaceId：${workspaceId}，来源：${origin}）。`,
            errorCode: 'invalid_target',
            source: 'focused',
            origin,
            label: '当前聚焦工作区'
          }
        }
        if (row.hostId && row.hostId !== 'local') {
          return {
            selector: null,
            error: `暂只支持在本机工作区打开 Matter v3（选择器：${selector}，来源：${origin}）。`,
            errorCode: 'unsupported_host',
            source: 'focused',
            origin,
            label: '当前聚焦工作区'
          }
        }
        return {
          selector,
          workspaceId: row.id,
          source: 'focused',
          origin,
          label: '当前聚焦工作区',
          matchKeys: workspaceMatchKeys(row)
        }
      }
    } catch {
      // Fall back to the id's own format when the workspace list cannot be read.
    }
    const selector = selectorForWorkspaceId(workspaceId)
    if (selector) {
      return {
        selector,
        workspaceId,
        source: 'focused',
        origin,
        label: '当前聚焦工作区',
        matchKeys: selectorForms(workspaceId)
      }
    }
    return {
      selector: null,
      error: `无法把当前 Orca 工作区解析为内置浏览器标签页的目标位置（workspaceId：${workspaceId}，来源：${origin}）。`,
      errorCode: 'invalid_target',
      source: 'focused',
      origin,
      label: '当前聚焦工作区'
    }
  } catch (error) {
    return {
      selector: null,
      error: `无法读取当前 Orca 工作区（来源：${origin}）：${sanitizeError(error)}`,
      errorCode: 'workspace_lookup_failed',
      source: 'focused',
      origin,
      label: '当前聚焦工作区'
    }
  }
}

export interface ResolveTargetOptions {
  /** Plugin settings from `settings.get`; empty `worktree` means follow the focused workspace. */
  settings?: MatterPanelSettings
}

/**
 * Resolves the worktree where new Matter v3 tabs open:
 * 1. `settings.worktree` when non-empty: a fixed Orca selector validated against `workspace.list`;
 * 2. otherwise the currently focused workspace.
 * Unresolvable or invalid selectors return an explicit error with the selector and its source;
 * the launcher never falls back to an unrelated workspace.
 */
export async function resolveTargetWorktree(
  orca: OrcaWorkerApi,
  options: ResolveTargetOptions = {}
): Promise<WorktreeTarget> {
  const settings = options.settings ?? DEFAULT_SETTINGS
  const raw = settings.worktree?.trim() ?? ''
  if (!raw) {
    const focused = await resolveFocusedWorktree(orca)
    return {
      ...focused,
      source: 'focused',
      origin: focused.origin ?? '当前聚焦工作区',
      label: focused.label ?? '当前聚焦工作区'
    }
  }

  const origin = '插件设置「固定目标工作区」'
  const configuredLabel = '固定工作区（插件设置）'
  if (raw === 'active' || raw === 'current') {
    const focused = await resolveFocusedWorktree(orca)
    return {
      ...focused,
      source: 'focused',
      origin,
      label: focused.label ?? '当前聚焦工作区',
      ...(focused.error ? { error: `${focused.error}` } : {})
    }
  }
  const selector = normalizeConfiguredSelector(raw)
  if (!selector) {
    return {
      selector: null,
      error: `插件设置「固定目标工作区」的选择器无效：${raw}（来源：${origin}）。支持 identity:<id>、folder:<id>、id:<repo>::<path>、path:<abs>，或清空该设置以跟随当前聚焦工作区。`,
      errorCode: 'invalid_target',
      source: 'configured',
      origin,
      label: configuredLabel
    }
  }

  let rows: WorkspaceRow[]
  try {
    const list = await orca.host.call('workspace.list', {})
    rows = parseWorkspaceRows(list)
  } catch (error) {
    return {
      selector: null,
      error: `无法读取 Orca 工作区列表以校验选择器 ${selector}（来源：${origin}）：${sanitizeError(error)}`,
      errorCode: 'workspace_lookup_failed',
      source: 'configured',
      origin,
      label: configuredLabel
    }
  }
  const matches = rows.filter((row) => workspaceRowMatchesSelector(row, selector))
  if (matches.length === 0) {
    return {
      selector: null,
      error: `在 Orca 工作区列表中找不到固定目标工作区（选择器：${selector}，来源：${origin}）。请在插件设置「固定目标工作区」重新选择工作区，或清空该设置以跟随当前聚焦工作区。`,
      errorCode: 'selector_not_found',
      source: 'configured',
      origin,
      label: configuredLabel
    }
  }
  if (matches.length > 1) {
    return {
      selector: null,
      error: `选择器 ${selector} 匹配到多个 Orca 工作区（${matches.length} 个，来源：${origin}）。请改用更精确的 identity:、folder:、id: 或 path: 选择器。`,
      errorCode: 'invalid_target',
      source: 'configured',
      origin,
      label: configuredLabel
    }
  }
  const row = matches[0]
  const resolvedSelector = selectorForWorkspaceId(row.id, row.path) ?? selector
  if (row.hostId && row.hostId !== 'local') {
    return {
      selector: null,
      error: `暂只支持在本机工作区打开 Matter v3（选择器：${resolvedSelector}，来源：${origin}）。`,
      errorCode: 'unsupported_host',
      source: 'configured',
      origin,
      label: configuredLabel
    }
  }
  return {
    selector: resolvedSelector,
    workspaceId: row.id,
    source: 'configured',
    origin,
    label: row.name ? `固定工作区（${row.name}）` : configuredLabel,
    matchKeys: [...new Set([selector, ...workspaceMatchKeys(row)])]
  }
}

// ---------------------------------------------------------------------------
// Worker wiring
// ---------------------------------------------------------------------------

let activeService: MatterV3Service | null = null
let activeDisposables: { dispose(): void }[] = []

function statusBarText(status: MatterLauncherStatus): string {
  if (status.dsh === 'starting') return 'Matter v3 · 启动中…'
  if (status.dsh === 'error') return 'Matter v3 · 启动失败'
  if (status.dsh === 'running' && status.tab === 'open') return 'Matter v3 · 已打开'
  return 'Matter v3'
}

function createWorkerDeps(orca: OrcaWorkerApi, settings: MatterPanelSettings = {}): ServiceDeps {
  const env = process.env
  const logLine = (message: string): void => {
    try {
      orca.log(redactSecrets(message))
    } catch {
      // Logging is cosmetic.
    }
  }
  const runCli = async (args: string[], timeoutMs?: number): Promise<CliResult> => {
    const cli = resolveOrcaCli(env)
    if (!cli) {
      return {
        ok: false,
        code: 'cli_unavailable',
        error: '找不到 Orca CLI，无法操作内置浏览器标签页。请确认 Orca 已安装并正在运行。'
      }
    }
    return execOrcaCli(cli, args, { timeoutMs, env })
  }
  const stateStore: StateStore = {
    async read() {
      try {
        const value = await orca.storage.get(STATE_STORAGE_KEY)
        if (!isRecord(value)) return null
        const pid = typeof value.pid === 'number' && Number.isInteger(value.pid) ? value.pid : null
        const port = typeof value.port === 'number' && Number.isInteger(value.port) ? value.port : null
        const startedAt =
          typeof value.startedAt === 'number' && Number.isFinite(value.startedAt) ? value.startedAt : null
        return { pid, port, startedAt }
      } catch {
        return null
      }
    },
    async write(state) {
      await orca.storage.set(STATE_STORAGE_KEY, state as unknown as { [key: string]: number | null })
    },
    async remove(expectedPid) {
      try {
        if (expectedPid !== undefined && expectedPid !== null) {
          const current = await stateStore.read()
          if (current?.pid !== expectedPid) return
        }
        await orca.storage.delete(STATE_STORAGE_KEY)
      } catch {
        // Best effort cleanup.
      }
    }
  }
  return {
    env,
    home: homedir(),
    settings,
    now: () => Date.now(),
    spawnDsh: (config, token) => spawnDshProcess(config, token),
    runCli,
    getWorktree: (currentSettings) => resolveTargetWorktree(orca, { settings: currentSettings }),
    syncProfile: async (config) => {
      if (!config.syncProfile) return {}
      try {
        const synced = syncWebProfile({ dshHome: config.dshHome })
        return synced.skipped
          ? { warning: `检测到 ${PROFILE_PLACEHOLDER_SUFFIX} 占位，已跳过 profile 同步，继续使用现有 Web 配置。` }
          : { info: synced.summary }
      } catch (error) {
        return { warning: `配置同步失败，已使用现有 Web 配置：${sanitizeError(error)}` }
      }
    },
    resolveToken: async (config) => {
      let secret: string | null = null
      try {
        if (typeof orca.secrets?.get === 'function') {
          secret = await orca.secrets.get(MATTER_TOKEN_SECRET_KEY)
        }
      } catch (error) {
        logLine(`Matter v3: 读取 secrets:own 中的 MATTER_TOKEN 失败：${sanitizeError(error)}`)
      }
      const platform = process.platform
      return resolveMatterToken({
        secret,
        tokenFile: config.tokenFile,
        platform,
        ...(platform === 'darwin' ? { runLaunchctl: () => launchctlGetenv('MATTER_TOKEN') } : {})
      })
    },
    stateStore,
    log: logLine,
    publishStatus: (status) => {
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
        : '打开 Matter v3（默认在当前聚焦工作区；可在插件设置固定目标工作区）'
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
      try {
        if (typeof orca.panels?.post === 'function') {
          orca.panels.post('matter.status.changed', status)
        }
      } catch {
        // Panel posts are cosmetic.
      }
    }
  }
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  let settings = await loadPanelSettings(orca)
  const service = createMatterV3Service(createWorkerDeps(orca, settings))
  activeService = service

  orca.panels.handle('matter.status', () => service.status())
  orca.panels.handle('matter.open', () => service.open())
  orca.panels.handle('matter.saveToken', async (input) => {
    const token = typeof input?.token === 'string' ? input.token.trim() : ''
    if (!token) {
      return { ok: false, message: '令牌不能为空。', status: await service.refresh() }
    }
    try {
      await orca.secrets.set(MATTER_TOKEN_SECRET_KEY, token)
      orca.log('Matter v3: 已在 secrets:own 保存 Matter 令牌（不记录令牌内容）。')
    } catch (error) {
      return {
        ok: false,
        message: `无法保存令牌：${sanitizeError(error)}。如果当前环境无法使用 secrets:own（例如无 OS keyring），请在插件设置中指定权限为 0600 的 tokenFile。`,
        status: await service.refresh()
      }
    }
    return {
      ok: true,
      message: '已保存 Matter 令牌；下次启动或重启 DSH Web 时生效。',
      status: await service.refresh()
    }
  })
  orca.panels.handle('matter.clearToken', async () => {
    try {
      await orca.secrets.delete(MATTER_TOKEN_SECRET_KEY)
      orca.log(`Matter v3: 已在 secrets:own 清除 Matter 令牌（${MATTER_TOKEN_SECRET_KEY}）。`)
    } catch (error) {
      return { ok: false, message: `无法清除令牌：${sanitizeError(error)}`, status: await service.refresh() }
    }
    return {
      ok: true,
      message: '已清除保存的 Matter 令牌；下次启动 DSH Web 时生效。',
      status: await service.refresh()
    }
  })
  orca.panels.handle('matter.pinWorktree', async () => {
    const focused = await resolveFocusedWorktree(orca)
    if (!focused.selector) {
      return {
        ok: false,
        message: focused.error ?? '当前没有可固定的聚焦工作区。',
        status: await service.refresh()
      }
    }
    try {
      await orca.settings.set('worktree', focused.selector)
    } catch (error) {
      return {
        ok: false,
        message: `无法保存固定目标工作区：${sanitizeError(error)}`,
        status: await service.refresh()
      }
    }
    settings = { ...settings, worktree: focused.selector }
    const status = await service.updateSettings(settings)
    return {
      ok: true,
      message: `已把当前工作区设为固定目标：${focused.selector}`,
      status
    }
  })
  orca.commands.register('matter.open', async () => {
    const result = await service.open()
    return result.message
  })

  if (typeof orca.events?.on === 'function') {
    activeDisposables.push(
      orca.events.on('workspace.changed', () => {
        void service.refresh().catch(() => {})
      })
    )
  }
  if (typeof orca.settings?.onDidChange === 'function') {
    activeDisposables.push(
      orca.settings.onDidChange(() => {
        void (async () => {
          settings = await loadPanelSettings(orca)
          await service.updateSettings(settings)
        })().catch(() => {})
      })
    )
  }
}

export async function deactivate(): Promise<void> {
  const disposables = activeDisposables
  activeDisposables = []
  for (const disposable of disposables) {
    try {
      disposable.dispose()
    } catch {
      // Already disposed.
    }
  }
  const service = activeService
  activeService = null
  if (service) await service.dispose()
}
