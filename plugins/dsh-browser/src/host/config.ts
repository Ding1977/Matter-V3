import Schema from '@deepseek-ai/schemastery'
import { BROWSER_IDENTITY_MODES, type BrowserIdentityMode, type BrowserSettings } from '../shared/contracts.ts'
import { BROWSER_SEARCH_ENGINES, isBrowserSearchEngine, type BrowserSearchEngine } from '../shared/url.ts'

/** Bundle/patch configuration for @matter/dsh-browser. */
export interface BrowserHostConfig {
  dataDir: string
  agentTools: boolean
  requireConsent: boolean
  ownShortcut: boolean
  defaultProfileId: string
  defaultSearchEngine: BrowserSearchEngine
  defaultZoom: number
  memorySaverHours: number
  historyEnabled: boolean
  browserIdentity: BrowserIdentityMode
  extensionsEnabled: boolean
  passwordManagerEnabled: boolean
  webStoreEnabled: boolean
}

export const Config: Schema<BrowserHostConfig> = Schema.object({
  dataDir: Schema.string().default('').description('Browser plugin data directory. Empty uses the DSH data directory / browser.'),
  agentTools: Schema.boolean().default(false).description('Register the browser_* agent tools in the native/PTC tool registry.'),
  requireConsent: Schema.boolean().default(true).description('Ask once per Session and page before the first agent interaction and before the session opens a page.'),
  ownShortcut: Schema.boolean().default(false).description('Register browser.new here only when the official ui-sidebar-browser is disabled or removed.'),
  defaultProfileId: Schema.string().default('default').description('Profile used for new tabs when the page has no explicit profile.'),
  defaultSearchEngine: Schema.union([...BROWSER_SEARCH_ENGINES]).default('google').description('Address-bar search engine for non-URL text.'),
  defaultZoom: Schema.number().min(-50).max(50).default(0).description('Default page zoom level; 0 is 100%.'),
  memorySaverHours: Schema.number().min(0).max(24 * 30).default(4).description('Hours before an idle eligible page is discarded; 0 turns Memory Saver off.'),
  historyEnabled: Schema.boolean().default(true).description('Record browser history in browser.sqlite.'),
  browserIdentity: Schema.union([...BROWSER_IDENTITY_MODES]).default('native').description('User-agent identity mode for pages; applies after a page restart.'),
  extensionsEnabled: Schema.boolean().default(false).description('Enable Chromium extensions (experimental, requires page restart).'),
  passwordManagerEnabled: Schema.boolean().default(false).description('Enable the per-profile password vault when OS secure storage is available.'),
  webStoreEnabled: Schema.boolean().default(false).description('Allow Chrome Web Store extension installs (requires extensionsEnabled).'),
})

/** Resolve validated configuration without accepting unknown search/identity values. */
export function resolveBrowserConfig(raw: Partial<BrowserHostConfig> = {}): BrowserHostConfig {
  const defaultProfileId = typeof raw.defaultProfileId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(raw.defaultProfileId) ? raw.defaultProfileId : 'default'
  const defaultSearchEngine: BrowserSearchEngine = isBrowserSearchEngine(raw.defaultSearchEngine) ? raw.defaultSearchEngine : 'google'
  const browserIdentity: BrowserIdentityMode = raw.browserIdentity === 'clean' ? 'clean' : 'native'
  const defaultZoom = typeof raw.defaultZoom === 'number' && Number.isFinite(raw.defaultZoom) ? Math.min(50, Math.max(-50, raw.defaultZoom)) : 0
  const memorySaverHours = typeof raw.memorySaverHours === 'number' && Number.isFinite(raw.memorySaverHours) ? Math.min(720, Math.max(0, raw.memorySaverHours)) : 4
  return {
    dataDir: typeof raw.dataDir === 'string' ? raw.dataDir : '',
    agentTools: raw.agentTools === true,
    requireConsent: raw.requireConsent !== false,
    ownShortcut: raw.ownShortcut === true,
    defaultProfileId,
    defaultSearchEngine,
    defaultZoom,
    memorySaverHours,
    historyEnabled: raw.historyEnabled !== false,
    browserIdentity,
    extensionsEnabled: raw.extensionsEnabled === true,
    passwordManagerEnabled: raw.passwordManagerEnabled === true,
    webStoreEnabled: raw.webStoreEnabled === true,
  }
}

export function defaultBrowserSettings(config: Partial<BrowserHostConfig> = {}): BrowserSettings {
  const resolved = resolveBrowserConfig(config)
  return {
    defaultSearchEngine: resolved.defaultSearchEngine,
    defaultZoom: resolved.defaultZoom,
    memorySaverHours: resolved.memorySaverHours,
    historyEnabled: resolved.historyEnabled,
    browserIdentity: resolved.browserIdentity,
    extensionsEnabled: resolved.extensionsEnabled,
    passwordManagerEnabled: resolved.passwordManagerEnabled,
    webStoreEnabled: resolved.webStoreEnabled,
  }
}
