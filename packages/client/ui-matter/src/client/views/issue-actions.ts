/**
 * Shared issue link and clipboard helpers for the detail top bar and the list
 * context menu. Links never carry the one-time web token.
 *
 * @module @matter/ui-matter/client/views/issue-actions
 */

/**
 * Build a shareable link for one issue without leaking the one-time web token.
 * @param issueId - work-item id.
 * @returns absolute URL with `?issue=<id>`, or the raw id when URL fails.
 */
export function issueLink(issueId: string): string {
  const href = globalThis.location?.href ?? "http://localhost/"
  try {
    const url = new URL(href)
    url.searchParams.delete("token")
    url.searchParams.set("issue", issueId)
    url.hash = ""
    return url.toString()
  } catch {
    return issueId
  }
}

/**
 * Build a shareable link for one project without leaking the one-time web token.
 * @param projectId - project id.
 * @returns absolute URL with `?project=<id>`, or the raw id when URL fails.
 */
export function projectLink(projectId: string): string {
  const href = globalThis.location?.href ?? "http://localhost/"
  try {
    const url = new URL(href)
    url.searchParams.delete("token")
    url.searchParams.delete("issue")
    url.searchParams.set("project", projectId)
    url.hash = ""
    return url.toString()
  } catch {
    return projectId
  }
}

/**
 * Build a shareable link for one team without leaking the one-time web token.
 * @param teamId - team id.
 * @returns absolute URL with `?team=<id>`, or the raw id when URL fails.
 */
export function teamLink(teamId: string): string {
  const href = globalThis.location?.href ?? "http://localhost/"
  try {
    const url = new URL(href)
    url.searchParams.delete("token")
    url.searchParams.delete("issue")
    url.searchParams.delete("project")
    url.searchParams.set("team", teamId)
    url.hash = ""
    return url.toString()
  } catch {
    return teamId
  }
}

/**
 * Copy text with the Clipboard API and a legacy selection fallback.
 * @param text - text to copy.
 * @returns whether a copy attempt reported success.
 */
export async function copyText(text: string): Promise<boolean> {
  const nav = globalThis.navigator as (Navigator & { clipboard?: { writeText?: (value: string) => Promise<void> } }) | undefined
  if (nav?.clipboard !== undefined && typeof nav.clipboard.writeText === "function") {
    try {
      await nav.clipboard.writeText(text)
      return true
    } catch {
      // Fall through to the legacy selection copy path.
    }
  }
  try {
    const area = document.createElement("textarea")
    area.value = text
    area.setAttribute("readonly", "")
    area.style.position = "fixed"
    area.style.opacity = "0"
    document.body.appendChild(area)
    area.select()
    const copied = typeof document.execCommand === "function" && document.execCommand("copy")
    area.remove()
    return copied
  } catch {
    return false
  }
}
