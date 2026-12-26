import type { Context as RuntimeContext } from '@deepseek-ai/cordis/'
import { Config } from './config.ts'
import type { Config as HostConfig } from './config.ts'
import { activateHost } from './activate.ts'

export { Config }
export type MailHostConfig = Partial<HostConfig>

/**
 * Create one mailbox authority for this plugin fiber. Nothing connects to mail
 * servers at activation: accounts, live SMTP and syncing are only touched by
 * explicit owner requests or model tools routed through the same authority.
 * The host entry exports only the plugin contract (`apply`, `Config`).
 */
export function apply(ctx: RuntimeContext, input: MailHostConfig = {}): void {
  activateHost(ctx, input)
}
