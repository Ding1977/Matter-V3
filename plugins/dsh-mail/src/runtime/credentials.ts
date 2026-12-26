import type { AccountSecrets } from '../domain/types.ts'
import { MailError } from '../domain/errors.ts'

/** Secrets live outside SQLite and are replaceable for tests or other hosts. */
export interface CredentialStore {
  set(accountId: string, secrets: AccountSecrets): Promise<void>
  get(accountId: string): Promise<AccountSecrets>
  delete(accountId: string): Promise<void>
}

export class MemoryCredentialStore implements CredentialStore {
  private readonly items = new Map<string, string>()
  async set(accountId: string, secrets: AccountSecrets): Promise<void> { this.items.set(accountId, JSON.stringify(secrets)) }
  async get(accountId: string): Promise<AccountSecrets> {
    const raw = this.items.get(accountId)
    if (!raw) throw new MailError('unavailable', 'No credentials are stored for this account.')
    return JSON.parse(raw) as AccountSecrets
  }
  async delete(accountId: string): Promise<void> { this.items.delete(accountId) }
  exposedForTests(): number { return this.items.size }
}
