/**
 * Bot-level access policy (R2): owner, whoCanAsk, and Bot↔Matter member binding.
 *
 * The local owner is always allowed. External askers from Matter channels must
 * be listed in `BotRecord.whoCanAsk` (`member`/`channel-member` entries match
 * the sender principal id, `channel-member` also matches the channel id);
 * Bot-to-Bot asks are allowed only between members of the same room. Anything
 * else is recorded and refused without waking the Bot.
 */
import type { BotRecord } from './registry.ts'

/** Who is asking a Bot a question or sending an ask. */
export type AskPrincipal =
  | { readonly kind: 'owner'; readonly id?: string }
  | { readonly kind: 'bot'; readonly id: string; readonly roomId?: string }
  | { readonly kind: 'member'; readonly id: string; readonly channelId?: string }
  | { readonly kind: 'unknown'; readonly id?: string; readonly channelId?: string }

/** Outcome of one access decision; never throws. */
export interface AskDecision {
  readonly allowed: boolean
  readonly reason: string
}

type WhoCanAskEntry = BotRecord['whoCanAsk'][number]

function matchesEntry(entry: WhoCanAskEntry, asker: Extract<AskPrincipal, { kind: 'member' }>): boolean {
  if (entry.kind === 'member' || entry.kind === 'channel-member') {
    if (entry.id === asker.id) return true
  }
  if (entry.kind === 'channel-member' && asker.channelId !== undefined && entry.id === asker.channelId) return true
  return false
}

/**
 * Decide whether one principal may ask a Bot.
 * @param policy - Bot whoCanAsk entries and optional Matter binding.
 * @param asker - normalized asker principal.
 * @param roomMemberIds - room members for `bot` askers (membership only, not whoCanAsk).
 * @returns allow/deny decision with a stable reason code.
 */
export function evaluateAsk(
  policy: Pick<BotRecord, 'whoCanAsk' | 'matterMemberId'> & { readonly matters?: BotRecord['matters'] },
  asker: AskPrincipal,
  roomMemberIds?: ReadonlySet<string>,
): AskDecision {
  if (asker.kind === 'owner') return { allowed: true, reason: 'owner' }
  if (asker.kind === 'bot') {
    if (roomMemberIds !== undefined && !roomMemberIds.has(asker.id)) {
      return { allowed: false, reason: 'not-room-member' }
    }
    return { allowed: true, reason: 'room-member' }
  }
  if (asker.kind === 'member') {
    if (asker.id.length === 0) return { allowed: false, reason: 'missing-asker-id' }
    if (policy.whoCanAsk.some(entry => matchesEntry(entry, asker))) {
      return { allowed: true, reason: 'who-can-ask' }
    }
    return { allowed: false, reason: 'not-in-who-can-ask' }
  }
  return { allowed: false, reason: 'unknown-asker' }
}

/**
 * Resolve the Bot's Agent Channel participant member id: explicit
 * `matterMemberId` wins, then the legacy `matters.memberId` binding.
 * @param bot - Bot record or DTO with binding fields.
 * @returns Matter member id, or undefined when unbound.
 */
export function botMatterMemberId(
  bot: { readonly matterMemberId?: string; readonly matters?: { readonly memberId?: string } },
): string | undefined {
  if (typeof bot.matterMemberId === 'string' && bot.matterMemberId.length > 0) return bot.matterMemberId
  const legacy = bot.matters?.memberId
  return typeof legacy === 'string' && legacy.length > 0 ? legacy : undefined
}
