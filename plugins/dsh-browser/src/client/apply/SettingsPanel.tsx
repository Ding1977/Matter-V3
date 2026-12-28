import { useCallback, useEffect, useState } from 'react'
import type { BrowserConfigView } from '../../shared/contracts.ts'
import { buildSinglePasswordImport, parsePasswordImportJson, type PasswordImportEntry, type PasswordImportErrorCode, type PasswordImportParseResult } from '../models/passwords.ts'
import { hasExtensionPermissions, summarizeExtensionPermissions } from '../models/extensions.ts'
import { DATA_IMPORT_TYPES, summarizeDataImport, type DataImportSummary, type DataImportType, type DataImportWarning } from '../models/data-import.ts'
import { fallbackTranslate } from './dictionary.ts'
import css from './apply.module.css'

interface SettingsPanelProps {
  readonly t?: (key: string, fallback?: string) => string
  readonly callRpc?: <T = unknown>(endpoint: string, payload?: unknown, signal?: AbortSignal) => Promise<T>
  readonly [key: string]: unknown
}

interface StatusValue {
  readonly state: 'ready' | 'unavailable'
  readonly reason: string | null
  readonly config: BrowserConfigView
  readonly profiles: readonly ProfileView[]
  readonly defaultProfileId?: string | null
}

interface ProfileView {
  readonly id: string
  readonly label: string
  readonly scope?: string
}

interface ExtensionView {
  readonly id: string
  readonly name: string
  readonly version: string
  readonly enabled: boolean
  readonly description?: string
  readonly permissions?: readonly string[]
  readonly hostPermissions?: readonly string[]
  readonly optionalPermissions?: readonly string[]
}

interface PasswordView {
  readonly id: string
  readonly origin: string
  readonly username: string
  readonly label: string
}

interface CookieSourceView {
  readonly family: string
  readonly profileName?: string
  readonly path?: string
}

function dataImportTypeKey(type: DataImportType): string {
  switch (type) {
    case 'history': return 'dataImportTypeHistory'
    case 'cookies': return 'dataImportTypeCookies'
    case 'passwords': return 'dataImportTypePasswords'
    case 'extensions': return 'dataImportTypeExtensions'
  }
}

function dataImportWarningKey(code: string): string | null {
  switch (code) {
    case 'browser_import_encrypted_store': return 'dataImportWarningEncrypted'
    case 'browser_import_extensions_unavailable': return 'dataImportWarningExtensions'
    case 'browser_import_history_unavailable': return 'dataImportWarningHistoryUnavailable'
    case 'browser_import_no_sources': return 'dataImportWarningNoSources'
    case 'browser_import_read_failed': return 'dataImportWarningReadFailed'
    default: return null
  }
}

function dataImportStatusKey(status: string): string {
  switch (status) {
    case 'imported': return 'dataImportStatusImported'
    case 'skipped': return 'dataImportStatusSkipped'
    case 'unavailable': return 'dataImportStatusUnavailable'
    case 'failed': return 'dataImportStatusFailed'
    default: return 'dataImportStatusUnavailable'
  }
}

function dataImportWarningText(warning: DataImportWarning, t: (key: string, fallback?: string) => string): string {
  const key = dataImportWarningKey(warning.code)
  if (key !== null) return t(key, warning.message || warning.code)
  return warning.message || warning.code
}

function passwordImportErrorKey(code: PasswordImportErrorCode): string {
  switch (code) {
    case 'invalid_json': return 'passwordImportErrorInvalidJson'
    case 'empty': return 'passwordImportErrorEmpty'
    case 'too_many': return 'passwordImportErrorTooMany'
    case 'missing_origin': return 'passwordImportErrorMissingOrigin'
    case 'invalid_origin': return 'passwordImportErrorInvalidOrigin'
    case 'missing_username': return 'passwordImportErrorMissingUsername'
    case 'missing_password': return 'passwordImportErrorMissingPassword'
  }
}

/** Plugin settings page registered at `plugins.bundle.config`; all reads/writes go through /dsh-browser RPC. */
export function BrowserSettingsPanel(props: SettingsPanelProps) {
  const t = props.t ?? ((key: string, fallback?: string) => fallback ?? fallbackTranslate('en', key))
  const callRpc = props.callRpc
  const [status, setStatus] = useState<StatusValue | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [domainMessage, setDomainMessage] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [searchEngine, setSearchEngine] = useState('google')
  const [defaultZoom, setDefaultZoom] = useState(0)
  const [memorySaverHours, setMemorySaverHours] = useState(4)
  const [historyEnabled, setHistoryEnabled] = useState(true)
  const [identity, setIdentity] = useState<'native' | 'clean'>('native')
  const [profiles, setProfiles] = useState<readonly ProfileView[]>([])
  const [newProfileLabel, setNewProfileLabel] = useState('')
  const [extensions, setExtensions] = useState<readonly ExtensionView[]>([])
  const [extensionPath, setExtensionPath] = useState('')
  const [vaultAvailable, setVaultAvailable] = useState<boolean | null>(null)
  const [passwords, setPasswords] = useState<readonly PasswordView[]>([])
  const [passwordOrigin, setPasswordOrigin] = useState('')
  const [passwordUsername, setPasswordUsername] = useState('')
  const [passwordSecret, setPasswordSecret] = useState('')
  const [passwordLabel, setPasswordLabel] = useState('')
  const [passwordJson, setPasswordJson] = useState('')
  const [cookieSources, setCookieSources] = useState<readonly CookieSourceView[]>([])
  const [detectedBrowsers, setDetectedBrowsers] = useState<readonly string[]>([])
  const [importType, setImportType] = useState<DataImportType>('history')
  const [importResult, setImportResult] = useState<DataImportSummary | null>(null)

  const messageOf = useCallback((caught: unknown): string => (
    caught instanceof Error ? caught.message : t('error', 'The browser operation failed.')
  ), [t])

  const reloadProfiles = useCallback(async (): Promise<void> => {
    if (callRpc === undefined) return
    const list = await callRpc<{ profiles: readonly ProfileView[] }>('profiles', { action: 'list' })
    setProfiles(list.profiles)
  }, [callRpc])

  const reloadExtensions = useCallback(async (): Promise<void> => {
    if (callRpc === undefined) return
    const list = await callRpc<readonly ExtensionView[]>('extensions', { action: 'list' })
    setExtensions(Array.isArray(list) ? list : [])
  }, [callRpc])

  const reloadPasswords = useCallback(async (): Promise<void> => {
    if (callRpc === undefined) return
    const value = await callRpc<{ available: boolean }>('passwords', { action: 'status' })
    const available = value?.available === true
    setVaultAvailable(available)
    if (!available) {
      setPasswords([])
      return
    }
    const list = await callRpc<readonly PasswordView[]>('passwords', { action: 'list' })
    setPasswords(Array.isArray(list) ? list : [])
  }, [callRpc])

  const reloadCookies = useCallback(async (): Promise<void> => {
    if (callRpc === undefined) return
    const list = await callRpc<readonly CookieSourceView[]>('cookies', { action: 'sources' })
    setCookieSources(Array.isArray(list) ? list : [])
  }, [callRpc])

  const loadDomains = useCallback(async (): Promise<void> => {
    await Promise.all([
      reloadExtensions().catch(() => undefined),
      reloadPasswords().catch(() => undefined),
      reloadCookies().catch(() => undefined),
    ])
  }, [reloadCookies, reloadExtensions, reloadPasswords])

  const load = useCallback(async () => {
    if (callRpc === undefined) return
    try {
      const next = await callRpc<StatusValue>('status')
      setStatus(next)
      setSearchEngine(next.config.defaultSearchEngine)
      setDefaultZoom(next.config.defaultZoom)
      setMemorySaverHours(next.config.memorySaverHours)
      setHistoryEnabled(next.config.historyEnabled)
      setIdentity(next.config.browserIdentity)
      setProfiles(next.profiles)
      setError(null)
    } catch (caught) {
      setError(messageOf(caught))
    }
    try {
      const list = await callRpc<{ profiles: readonly ProfileView[] }>('profiles', { action: 'list' })
      setProfiles(list.profiles)
    } catch {
      /* profiles are optional until the Desktop bridge exposes them */
    }
    await loadDomains()
  }, [callRpc, loadDomains, messageOf])

  useEffect(() => { void load() }, [load])

  const save = async (): Promise<void> => {
    if (callRpc === undefined) return
    try {
      const next = await callRpc<BrowserConfigView>('settings.set', {
        patch: { defaultSearchEngine: searchEngine, defaultZoom, memorySaverHours, historyEnabled },
      })
      await callRpc('identity', { action: 'set', mode: identity }).catch(() => undefined)
      setStatus(previous => (previous === null ? previous : { ...previous, config: next }))
      setSaved(true)
      setError(null)
    } catch (caught) {
      setError(messageOf(caught))
    }
  }

  const runDomain = async (work: () => Promise<string | void>): Promise<void> => {
    try {
      const message = await work()
      setDomainMessage(typeof message === 'string' ? message : null)
    } catch (caught) {
      setDomainMessage(messageOf(caught))
    }
  }

  const createProfile = (): Promise<void> => runDomain(async () => {
    if (callRpc === undefined || newProfileLabel.trim().length === 0) return
    await callRpc('profiles', { action: 'create', label: newProfileLabel.trim(), scope: 'isolated' })
    setNewProfileLabel('')
    await reloadProfiles()
  })

  const setDefaultProfile = (profileId: string): Promise<void> => runDomain(async () => {
    if (callRpc === undefined) return
    await callRpc('profiles', { action: 'setDefault', profileId })
    setStatus(previous => (previous === null ? previous : { ...previous, defaultProfileId: profileId }))
    await reloadProfiles()
  })

  const deleteProfile = (profileId: string): Promise<void> => runDomain(async () => {
    if (callRpc === undefined) return
    await callRpc('profiles', { action: 'delete', profileId })
    await reloadProfiles()
  })

  const extensionAction = (action: 'reload' | 'setEnabled' | 'remove', extension: ExtensionView): Promise<void> => runDomain(async () => {
    if (callRpc === undefined) return
    if (action === 'reload') await callRpc('extensions', { action: 'reload', payload: { id: extension.id } })
    else if (action === 'setEnabled') await callRpc('extensions', { action: 'setEnabled', payload: { id: extension.id, enabled: !extension.enabled } })
    else await callRpc('extensions', { action: 'remove', payload: { id: extension.id } })
    await reloadExtensions()
    return action === 'remove' ? `${t('extensionRemoved', 'Extension removed')}: ${extension.id}` : undefined
  })

  const addExtension = (): Promise<void> => runDomain(async () => {
    if (callRpc === undefined) return
    const path = extensionPath.trim()
    if (path.length === 0) return
    const result = await callRpc<{ added?: string; id?: string }>('extensions', { action: 'add', payload: { path } })
    setExtensionPath('')
    await reloadExtensions()
    const id = typeof result?.added === 'string' ? result.added : typeof result?.id === 'string' ? result.id : ''
    return `${t('extensionAdded', 'Extension loaded')}${id.length > 0 ? `: ${id}` : ''}`
  })

  const extensionPermissionText = (extension: ExtensionView): string => {
    const summary = summarizeExtensionPermissions(extension)
    if (!hasExtensionPermissions(summary)) return t('extensionNoPermissions', 'No declared permissions')
    const parts: string[] = []
    if (summary.permissions.length > 0) parts.push(`${t('extensionPermissions', 'Permissions')}: ${summary.permissions.join(', ')}`)
    if (summary.hostPermissions.length > 0) parts.push(`${t('extensionHostPermissions', 'Host access')}: ${summary.hostPermissions.join(', ')}`)
    if (summary.optionalPermissions.length > 0) parts.push(`${t('extensionOptionalPermissions', 'Optional permissions')}: ${summary.optionalPermissions.join(', ')}`)
    return parts.join(' · ')
  }

  const removePassword = (id: string): Promise<void> => runDomain(async () => {
    if (callRpc === undefined) return
    await callRpc('passwords', { action: 'remove', payload: { id } })
    await reloadPasswords()
  })

  const submitPasswordImport = async (entries: readonly PasswordImportEntry[], clear: () => void): Promise<void> => {
    if (callRpc === undefined) return
    await runDomain(async () => {
      const result = await callRpc<{ imported?: number }>('passwords', { action: 'import', payload: { entries: [...entries] } })
      const count = typeof result?.imported === 'number' ? result.imported : entries.length
      clear()
      await reloadPasswords()
      return `${t('passwordImported', 'Imported password entries')}: ${String(count)}`
    })
  }

  const reportPasswordImportError = (result: PasswordImportParseResult): void => {
    if (result.ok) return
    setDomainMessage(t(passwordImportErrorKey(result.code), 'The password import input is invalid.'))
  }

  const importSinglePassword = (): void => {
    const result = buildSinglePasswordImport({ origin: passwordOrigin, username: passwordUsername, password: passwordSecret, label: passwordLabel })
    if (!result.ok) { reportPasswordImportError(result); return }
    void submitPasswordImport(result.entries, () => { setPasswordSecret(''); setPasswordLabel('') })
  }

  const importJsonPasswords = (): void => {
    const result = parsePasswordImportJson(passwordJson)
    if (!result.ok) { reportPasswordImportError(result); return }
    void submitPasswordImport(result.entries, () => { setPasswordJson('') })
  }

  const cookieAction = (action: 'refresh' | 'clear'): Promise<void> => runDomain(async () => {
    if (callRpc === undefined) return
    const profileId = status?.defaultProfileId ?? 'default'
    const result = await callRpc<{ count?: number }>('cookies', { action, payload: { profileId } })
    return action === 'clear'
      ? t('cookiesCleared', 'Profile cookies cleared')
      : `${t('cookiesRefreshed', 'Cookie summary refreshed')}: ${String(result?.count ?? 0)}`
  })

  const detectImport = (): Promise<void> => runDomain(async () => {
    if (callRpc === undefined) return
    const result = await callRpc<{ browsers?: readonly string[] }>('dataImport', { action: 'detect' })
    setDetectedBrowsers(Array.isArray(result?.browsers) ? result.browsers : [])
  })

  const runDataImport = (): Promise<void> => runDomain(async () => {
    if (callRpc === undefined) return
    const result = await callRpc<unknown>('dataImport', { action: 'run', payload: { dataTypes: [importType] } })
    const summary = summarizeDataImport(result)
    setImportResult(summary)
    const count = importType === 'history' ? summary.storedHistory : summary.imported[importType]
    return `${t('dataImportResult', 'Import result')}: ${t(dataImportTypeKey(importType), importType)} ${String(count)}`
  })

  const unavailable = status?.state !== 'ready'

  return (
    <div className={css.settings ?? ''} data-dsh-browser-settings="">
      <h2 className={css.settingsTitle ?? ''}>{t('settingsTitle', 'Browser settings')}</h2>
      <p className={css.settingsMuted ?? ''}>{t('settingsDescription', 'Local browser host status, defaults and profiles.')}</p>
      <p className={css.settingsMuted ?? ''} data-browser-settings-state={status?.state ?? 'loading'}>
        {status === null
          ? '…'
          : unavailable
            ? `${t('stateUnavailable', 'Desktop BrowserHost unavailable')}${status.reason === null ? '' : ` (${status.reason})`}`
            : t('stateReady', 'Desktop BrowserHost connected')}
      </p>
      {error !== null && <div className={css.error ?? ''} role="alert">{error}</div>}
      {domainMessage !== null && <div className={css.settingsMuted ?? ''} role="status" data-browser-domain-message="">{domainMessage}</div>}
      <div className={css.settingsRow ?? ''}>
        <span>{t('settingSearchEngine', 'Default search engine')}</span>
        <select className={css.settingsField ?? ''} value={searchEngine} disabled={unavailable} onChange={event => { setSearchEngine(event.currentTarget.value) }}>
          <option value="google">Google</option>
          <option value="bing">Bing</option>
          <option value="duckduckgo">DuckDuckGo</option>
          <option value="baidu">百度</option>
        </select>
      </div>
      <div className={css.settingsRow ?? ''}>
        <span>{t('settingDefaultZoom', 'Default zoom')}</span>
        <input className={css.settingsField ?? ''} type="number" min={-50} max={50} value={defaultZoom} disabled={unavailable} onChange={event => { setDefaultZoom(Number(event.currentTarget.value) || 0) }} />
      </div>
      <div className={css.settingsRow ?? ''}>
        <span>{t('settingMemorySaver', 'Memory Saver (hours, 0 off)')}</span>
        <input className={css.settingsField ?? ''} type="number" min={0} max={720} value={memorySaverHours} disabled={unavailable} onChange={event => { setMemorySaverHours(Number(event.currentTarget.value) || 0) }} />
      </div>
      <div className={css.settingsRow ?? ''}>
        <span>{t('settingHistory', 'Record browsing history')}</span>
        <input type="checkbox" checked={historyEnabled} disabled={unavailable} onChange={event => { setHistoryEnabled(event.currentTarget.checked) }} />
      </div>
      <div className={css.settingsRow ?? ''}>
        <span>{t('settingIdentity', 'Browser identity')}</span>
        <select className={css.settingsField ?? ''} value={identity} disabled={unavailable} onChange={event => { setIdentity(event.currentTarget.value === 'clean' ? 'clean' : 'native') }}>
          <option value="native">native</option>
          <option value="clean">clean</option>
        </select>
      </div>
      <div className={css.settingsMuted ?? ''}>
        {status?.config.agentTools === true ? t('agentToolsOn', 'Agent tools enabled') : t('agentToolsOff', 'Agent tools disabled (agentTools)')}
        {' · '}
        {status?.config.requireConsent !== false ? t('consentOn', 'First interaction asks for consent') : t('consentOff', 'First interaction auto-allowed (evaluation only)')}
      </div>
      {profiles.length === 0
        ? <p className={css.settingsMuted ?? ''}>{t('noProfiles', 'No profiles available.')}</p>
        : (
          <div>
            <h3 className={css.settingsMuted ?? ''}>{t('profiles', 'Browser profiles')}</h3>
            {profiles.map(profile => (
              <div className={css.settingsProfile ?? ''} key={profile.id} data-browser-profile={profile.id}>
                <span>{profile.label}</span>
                <span className={css.settingsMuted ?? ''}>{profile.id}</span>
                <button type="button" className={css.settingsButton ?? ''} disabled={unavailable || status?.defaultProfileId === profile.id} onClick={() => { void setDefaultProfile(profile.id) }}>
                  {status?.defaultProfileId === profile.id ? t('defaultProfile', 'Default') : t('setDefaultProfile', 'Set default')}
                </button>
                <button type="button" className={css.settingsButton ?? ''} disabled={unavailable || profile.id === 'default'} onClick={() => { void deleteProfile(profile.id) }}>
                  {t('deleteProfile', 'Delete')}
                </button>
              </div>
            ))}
          </div>
        )}
      <div className={css.settingsRow ?? ''}>
        <input className={css.settingsField ?? ''} value={newProfileLabel} placeholder={t('newProfilePlaceholder', 'New profile label')} disabled={unavailable} onChange={event => { setNewProfileLabel(event.currentTarget.value) }} />
        <button type="button" className={css.settingsButton ?? ''} disabled={unavailable || newProfileLabel.trim().length === 0} onClick={() => { void createProfile() }}>
          {t('createProfile', 'Create profile')}
        </button>
      </div>

      <h3 className={css.settingsMuted ?? ''}>{t('extensionsTitle', 'Extensions')}</h3>
      {extensions.length === 0
        ? <p className={css.settingsMuted ?? ''}>{t('extensionsEmpty', 'No unpacked browser extensions are loaded.')}</p>
        : extensions.map(extension => (
          <div className={`${css.settingsProfile ?? ''} ${css.settingsExtension ?? ''}`} key={extension.id} data-browser-extension={extension.id}>
            <div className={css.settingsExtensionHeader ?? ''}>
              <span>{extension.name} {extension.version}</span>
              <span className={css.settingsMuted ?? ''}>{extension.id}</span>
              <button type="button" className={css.settingsButton ?? ''} data-browser-extension-toggle="" onClick={() => { void extensionAction('setEnabled', extension) }}>
                {extension.enabled ? t('extensionDisable', 'Disable') : t('extensionEnable', 'Enable')}
              </button>
              <button type="button" className={css.settingsButton ?? ''} data-browser-extension-reload="" onClick={() => { void extensionAction('reload', extension) }}>
                {t('reload', 'Reload')}
              </button>
              <button type="button" className={css.settingsButton ?? ''} data-browser-extension-remove="" onClick={() => { void extensionAction('remove', extension) }}>
                {t('extensionRemove', 'Remove')}
              </button>
            </div>
            {typeof extension.description === 'string' && extension.description.length > 0 && (
              <span className={css.settingsMuted ?? ''}>{extension.description}</span>
            )}
            <span className={css.settingsMuted ?? ''} data-browser-extension-permissions={extension.id}>{extensionPermissionText(extension)}</span>
          </div>
        ))}
      <div className={css.settingsRow ?? ''}>
        <input className={`${css.settingsField ?? ''} ${css.settingsGrow ?? ''}`} data-browser-extension-path="" value={extensionPath} placeholder={t('extensionAddPlaceholder', 'Absolute path to an unpacked extension directory')} disabled={unavailable} autoComplete="off" onChange={event => { setExtensionPath(event.currentTarget.value) }} />
        <button type="button" className={css.settingsButton ?? ''} data-browser-extension-add="" disabled={unavailable || extensionPath.trim().length === 0} onClick={() => { void addExtension() }}>
          {t('extensionAdd', 'Load unpacked extension')}
        </button>
      </div>

      <h3 className={css.settingsMuted ?? ''}>{t('passwordsTitle', 'Password vault')}</h3>
      <p className={css.settingsMuted ?? ''}>
        {vaultAvailable === null
          ? '…'
          : vaultAvailable ? t('vaultAvailable', 'OS secure storage available') : t('vaultUnavailable', 'OS secure storage unavailable')}
      </p>
      {passwords.map(entry => (
        <div className={css.settingsProfile ?? ''} key={entry.id} data-browser-password={entry.id}>
          <span>{entry.username} — {entry.origin}</span>
          <span className={css.settingsMuted ?? ''}>{entry.label}</span>
          <button type="button" className={css.settingsButton ?? ''} onClick={() => { void removePassword(entry.id) }}>
            {t('remove', 'Remove')}
          </button>
        </div>
      ))}

      <div className={css.settingsPasswordImport ?? ''} data-browser-password-import="">
        <div className={css.settingsMuted ?? ''}>{t('passwordImportTitle', 'Import passwords')}</div>
        <div className={css.settingsRow ?? ''}>
          <span>{t('passwordOrigin', 'Site origin')}</span>
          <input className={`${css.settingsField ?? ''} ${css.settingsGrow ?? ''}`} data-browser-password-origin="" value={passwordOrigin} placeholder="https://example.com" disabled={unavailable || vaultAvailable !== true} autoComplete="off" onChange={event => { setPasswordOrigin(event.currentTarget.value) }} />
        </div>
        <div className={css.settingsRow ?? ''}>
          <span>{t('passwordUsername', 'Username')}</span>
          <input className={`${css.settingsField ?? ''} ${css.settingsGrow ?? ''}`} data-browser-password-username="" value={passwordUsername} disabled={unavailable || vaultAvailable !== true} autoComplete="off" onChange={event => { setPasswordUsername(event.currentTarget.value) }} />
        </div>
        <div className={css.settingsRow ?? ''}>
          <span>{t('passwordPassword', 'Password')}</span>
          <input className={`${css.settingsField ?? ''} ${css.settingsGrow ?? ''}`} data-browser-password-secret="" type="password" value={passwordSecret} disabled={unavailable || vaultAvailable !== true} autoComplete="off" onChange={event => { setPasswordSecret(event.currentTarget.value) }} />
        </div>
        <div className={css.settingsRow ?? ''}>
          <span>{t('passwordLabel', 'Label (optional)')}</span>
          <input className={`${css.settingsField ?? ''} ${css.settingsGrow ?? ''}`} data-browser-password-label="" value={passwordLabel} disabled={unavailable || vaultAvailable !== true} autoComplete="off" onChange={event => { setPasswordLabel(event.currentTarget.value) }} />
        </div>
        <button type="button" className={css.settingsButton ?? ''} data-browser-password-import-submit="" disabled={unavailable || vaultAvailable !== true || passwordOrigin.trim().length === 0 || passwordUsername.trim().length === 0 || passwordSecret.length === 0} onClick={importSinglePassword}>
          {t('passwordImportSubmit', 'Import this password')}
        </button>
        <div className={css.settingsMuted ?? ''}>{t('passwordImportJsonLabel', 'Bulk import JSON (entry array)')}</div>
        <textarea className={css.settingsTextarea ?? ''} data-browser-password-import-json="" value={passwordJson} placeholder={t('passwordImportJsonPlaceholder', '[{"origin":"https://example.com","username":"alice","password":"…"}]')} disabled={unavailable || vaultAvailable !== true} spellCheck={false} onChange={event => { setPasswordJson(event.currentTarget.value) }} />
        <button type="button" className={css.settingsButton ?? ''} data-browser-password-import-json-submit="" disabled={unavailable || vaultAvailable !== true || passwordJson.trim().length === 0} onClick={importJsonPasswords}>
          {t('passwordImportJsonSubmit', 'Import from JSON')}
        </button>
      </div>

      <h3 className={css.settingsMuted ?? ''}>{t('cookiesTitle', 'Cookies and import')}</h3>
      <p className={css.settingsMuted ?? ''} data-browser-cookie-sources={cookieSources.length}>
        {`${t('cookieSources', 'Detected browser sources')}: ${String(cookieSources.length)}`}
      </p>
      <div className={css.settingsRow ?? ''}>
        <button type="button" className={css.settingsButton ?? ''} disabled={unavailable} onClick={() => { void cookieAction('refresh') }}>{t('cookiesRefresh', 'Refresh cookies summary')}</button>
        <button type="button" className={css.settingsButton ?? ''} disabled={unavailable} onClick={() => { void cookieAction('clear') }}>{t('cookiesClear', 'Clear profile cookies')}</button>
        <button type="button" className={css.settingsButton ?? ''} disabled={unavailable} onClick={() => { void detectImport() }}>{t('dataImportDetect', 'Detect browser data')}</button>
      </div>
      {detectedBrowsers.length > 0 && (
        <p className={css.settingsMuted ?? ''}>{`${t('dataImportDetected', 'Detected')}: ${detectedBrowsers.join(', ')}`}</p>
      )}
      <div className={css.settingsRow ?? ''}>
        <span>{t('dataImportTypeLabel', 'Import content')}</span>
        <select className={css.settingsField ?? ''} data-browser-import-type="" value={importType} disabled={unavailable} onChange={event => { const next = event.currentTarget.value; if ((DATA_IMPORT_TYPES as readonly string[]).includes(next)) setImportType(next as DataImportType) }}>
          {DATA_IMPORT_TYPES.map(type => (
            <option key={type} value={type}>{t(dataImportTypeKey(type), type)}</option>
          ))}
        </select>
        <button type="button" className={css.settingsButton ?? ''} data-browser-import-run="" disabled={unavailable} onClick={() => { void runDataImport() }}>{t('dataImportRun', 'Run import')}</button>
      </div>
      {importResult !== null && (
        <div className={css.settingsImportResult ?? ''} data-browser-import-result={String(importResult.warnings.length)}>
          <div>{`${t('dataImportStoredHistory', 'Stored local history entries')}: ${String(importResult.storedHistory)} · ${String(importResult.imported.history)}`}</div>
          {importResult.warnings.map((warning, index) => (
            <div className={css.settingsImportWarning ?? ''} key={`${warning.code}-${warning.dataType ?? ''}-${String(index)}`} data-browser-import-warning={warning.code}>{dataImportWarningText(warning, t)}</div>
          ))}
          {importResult.results.map((item, index) => (
            <div className={css.settingsMuted ?? ''} key={`${item.family}-${item.profileName}-${item.dataType}-${String(index)}`}>
              {`${item.family}/${item.profileName} · ${item.dataType} · ${t(dataImportStatusKey(item.status), item.status)} · ${String(item.count)}${item.reason.length > 0 ? ` — ${item.reason}` : ''}`}
            </div>
          ))}
        </div>
      )}

      <button type="button" className={css.settingsButton ?? ''} disabled={unavailable || status === null} onClick={() => { void save() }}>
        {saved ? t('saved', 'Saved') : t('save', 'Save')}
      </button>
    </div>
  )
}
