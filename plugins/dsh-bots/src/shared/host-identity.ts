/**
 * Host-qualified identities for Bots and managed worktrees (§16.19, §16.20).
 *
 * A Bot's `hostId` is `local` or `ssh:<alias>`; sibling hosts may reuse the
 * same Bot/worktree id without colliding, so lookups and storage keys include
 * the host. Old Bot records without `hostId` normalize to `local`.
 */

/** Host id of the originating (local) DSH process. */
export const LOCAL_HOST_ID = 'local'

/** Prefix used by the DSH SSH config provider for one alias (`ssh-<alias>`). */
export const SSH_EXEC_HOST_HANDLE_PREFIX = 'ssh-'

/** Conservative concrete SSH alias rule for `~/.ssh/config` Host names. */
export const SSH_ALIAS_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/

/** Parsed `hostId` value. */
export type ParsedHostId =
  | { readonly kind: 'local' }
  | { readonly kind: 'ssh'; readonly alias: string; readonly handle: string }

/** Result of parsing an untrusted `hostId` value. */
export type ParseHostIdResult =
  | { readonly ok: true; readonly parsed: ParsedHostId; readonly hostId: string }
  | { readonly ok: false; readonly reason: string }

/** Normalize an optional persisted/legacy host id; missing or empty means local. */
export function normalizeHostId(hostId: string | undefined | null): string {
  return typeof hostId === 'string' && hostId.length > 0 ? hostId : LOCAL_HOST_ID
}

/** Whether a handle value is a valid concrete SSH alias. */
export function isValidSshAlias(alias: string): boolean {
  return SSH_ALIAS_PATTERN.test(alias) && !alias.startsWith('-')
}

/** Execution-host registry handle for one SSH alias (DSH ssh-config default prefix). */
export function execHostHandleForAlias(alias: string): string {
  return `${SSH_EXEC_HOST_HANDLE_PREFIX}${alias}`
}

/** Build the `ssh:<alias>` host id for a validated alias. */
export function sshHostId(alias: string): string {
  return `ssh:${alias}`
}

/**
 * Parse and validate a host id.
 * @param value - untrusted input; only `local` and `ssh:<alias>` are supported.
 * @returns normalized id and parsed structure, or a validation reason.
 */
export function parseHostId(value: unknown): ParseHostIdResult {
  if (typeof value !== 'string') return { ok: false, reason: 'must-be-string' }
  const trimmed = value.trim()
  if (trimmed.length === 0) return { ok: false, reason: 'empty' }
  if (trimmed.length > 200) return { ok: false, reason: 'too-long' }
  if (trimmed === LOCAL_HOST_ID) return { ok: true, parsed: { kind: 'local' }, hostId: LOCAL_HOST_ID }
  if (trimmed.startsWith('ssh:')) {
    const alias = trimmed.slice(4)
    if (alias.length === 0) return { ok: false, reason: 'missing-alias' }
    if (!isValidSshAlias(alias)) return { ok: false, reason: 'invalid-alias' }
    return {
      ok: true,
      parsed: { kind: 'ssh', alias, handle: execHostHandleForAlias(alias) },
      hostId: sshHostId(alias),
    }
  }
  return { ok: false, reason: 'unsupported-host' }
}

/**
 * Composite key isolating the same Bot id on two hosts.
 * @param hostId - Bot host id (missing/empty means `local`).
 * @param botId - Bot id.
 * @returns host-qualified key.
 */
export function botHostKey(hostId: string | undefined | null, botId: string): string {
  return `${normalizeHostId(hostId)}|${botId}`
}

/**
 * Composite key isolating the same worktree locator on two hosts.
 * @param hostId - execution host id.
 * @param worktreeId - `<repoId>::<path>` locator.
 * @returns host-qualified key.
 */
export function worktreeHostKey(hostId: string | undefined | null, worktreeId: string): string {
  return `${normalizeHostId(hostId)}|${worktreeId}`
}

/**
 * Stable worktree identity key (`wt2:<hostId>:<instanceId>`).
 * @param hostId - execution host id.
 * @param instanceId - worktree instance id.
 * @returns identity key.
 */
export function worktreeIdentityKey(hostId: string | undefined | null, instanceId: string): string {
  return `wt2:${normalizeHostId(hostId)}:${instanceId}`
}
