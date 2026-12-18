import { credentialKey, type CredentialKey, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { MailError } from '../domain/errors.ts'
import type { AccountSecrets } from '../domain/types.ts'
import type { CredentialStore } from '../runtime/credentials.ts'

const UNAVAILABLE = 'The host credential store is unavailable.'

/** The subset of the host credential record service this adapter actually uses. */
export interface CredentialRecordProvider {
  readRecord(key: CredentialKey): Promise<CredentialRecord | undefined>
  modifyRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined>
  deleteRecord(key: CredentialKey): Promise<void>
}

function safeProvider(provider: unknown): CredentialRecordProvider {
  const p = provider as Partial<CredentialRecordProvider> | null | undefined
  if (!p || typeof p.readRecord !== 'function' || typeof p.modifyRecord !== 'function' || typeof p.deleteRecord !== 'function') {
    throw new MailError('capability_unavailable', UNAVAILABLE)
  }
  return p as CredentialRecordProvider
}

function secretsOf(record: CredentialRecord | undefined): AccountSecrets {
  if (!record || record.kind !== 'grant' || !record.payload || typeof record.payload !== 'object') throw new MailError('unavailable', 'No mail credentials are stored for this account.')
  const p = record.payload as Record<string, unknown>
  const fields = ['imapUsername', 'imapPassword', 'smtpUsername', 'smtpPassword'] as const
  const secrets: Partial<Record<(typeof fields)[number], string>> = {}
  for (const field of fields) {
    const value = p[field]
    if (typeof value !== 'string' || value.length === 0) throw new MailError('unavailable', 'No mail credentials are stored for this account.')
    secrets[field] = value
  }
  return secrets as AccountSecrets
}

/** Stores the four account secrets as one opaque JSON grant record. Never falls back to a system keychain. */
export class CredentialRecordAdapter implements CredentialStore {
  constructor(private readonly provider: unknown) {}

  private key(accountId: string): CredentialKey {
    if (!/^[0-9a-f]{32}$/.test(accountId)) throw new MailError('invalid_request', 'accountId is invalid')
    // Provider key segments must start with a lowercase letter; account ids are 32 hexadecimal digits.
    // A fixed prefix maps every account id injectively into that grammar.
    try { return credentialKey('dsh-mail', `acct-${accountId}`) } catch { throw new MailError('invalid_request', 'accountId is invalid') }
  }

  async set(accountId: string, secrets: AccountSecrets): Promise<void> {
    const key = this.key(accountId)
    // Validate our own input as strictly as reads; undefined means "leave unchanged" to the provider.
    secretsOf({ kind: 'grant', payload: { ...secrets } })
    try {
      const provider = safeProvider(this.provider)
      const payload: AccountSecrets = { imapUsername: secrets.imapUsername, imapPassword: secrets.imapPassword, smtpUsername: secrets.smtpUsername, smtpPassword: secrets.smtpPassword }
      const result = await provider.modifyRecord(key, async () => ({ kind: 'grant', payload }))
      if (!result || result.kind !== 'grant') throw new MailError('unavailable', UNAVAILABLE)
    } catch (error) {
      if (error instanceof MailError) throw error
      throw new MailError('unavailable', UNAVAILABLE)
    }
  }

  async get(accountId: string): Promise<AccountSecrets> {
    const key = this.key(accountId)
    try {
      const provider = safeProvider(this.provider)
      return secretsOf(await provider.readRecord(key))
    } catch (error) {
      if (error instanceof MailError) throw error
      throw new MailError('unavailable', UNAVAILABLE)
    }
  }

  async delete(accountId: string): Promise<void> {
    const key = this.key(accountId)
    try {
      await safeProvider(this.provider).deleteRecord(key)
    } catch (error) {
      if (error instanceof MailError) throw error
      throw new MailError('unavailable', UNAVAILABLE)
    }
  }
}

/** Read provider records only through the live service; absence is a capability gap, not a mock. */
export function credentialAdapterFrom(provider: unknown): CredentialStore {
  return new CredentialRecordAdapter(provider)
}
