export interface ExtensionPermissionSummary {
  readonly permissions: readonly string[]
  readonly hostPermissions: readonly string[]
  readonly optionalPermissions: readonly string[]
}

function permissionList(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return []
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (trimmed.length === 0 || trimmed.length > 512 || result.includes(trimmed)) continue
    result.push(trimmed)
    if (result.length >= 256) break
  }
  return result
}

/** Normalize the permission arrays reported by the Desktop extension host. */
export function summarizeExtensionPermissions(input: {
  readonly permissions?: unknown
  readonly hostPermissions?: unknown
  readonly optionalPermissions?: unknown
}): ExtensionPermissionSummary {
  return {
    permissions: permissionList(input.permissions),
    hostPermissions: permissionList(input.hostPermissions),
    optionalPermissions: permissionList(input.optionalPermissions),
  }
}

export function hasExtensionPermissions(summary: ExtensionPermissionSummary): boolean {
  return summary.permissions.length > 0 || summary.hostPermissions.length > 0 || summary.optionalPermissions.length > 0
}
