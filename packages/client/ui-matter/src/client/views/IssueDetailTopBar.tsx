/**
 * Full-page issue detail top bar: breadcrumb back to the list and the current
 * issue id/title, followed by linear-style quick actions (favorite, copy link,
 * refresh, and an actions menu). Mirrors the official plugin page head geometry
 * and desktop top clearance.
 *
 * @module @matter/ui-matter/client/views/IssueDetailTopBar
 */

import { useEffect, useRef, useState, type ReactNode } from "react"
import { Menu } from "@deepseek-ai/dsh-client-ui-primitives/client"
import { ArrowLeft, ChevronRight, Copy, Ellipsis, Link, RefreshCw, Star } from "lucide-react"
import type { IssueDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import css from "./detail-topbar.module.css"

/** LocalStorage key for favorited issue ids. */
const FAVORITES_KEY = "matter.ui-matter.favorites.v1"

function readFavorites(): ReadonlySet<string> {
  try {
    const raw = globalThis.localStorage?.getItem(FAVORITES_KEY)
    const parsed: unknown = raw === null || raw === undefined ? [] : JSON.parse(raw)
    return new Set(Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [])
  } catch {
    return new Set()
  }
}

function writeFavorites(ids: ReadonlySet<string>): void {
  try {
    globalThis.localStorage?.setItem(FAVORITES_KEY, JSON.stringify([...ids]))
  } catch {
    // Storage is optional; favorites remain a session-only state when blocked.
  }
}

/** Build a shareable link for one issue without leaking the one-time web token. */
function issueLink(issueId: string): string {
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

async function copyText(text: string): Promise<boolean> {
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

/** Props of the detail top bar. */
export interface IssueDetailTopBarProps {
  /** Currently selected issue summary (id and title). */
  readonly issue: IssueDto
  /** Dictionary lookup. */
  readonly t: Translate
  /** Return to the hidden list pane. */
  readonly onBack: () => void
  /** Re-read the detail from the source. */
  readonly onRefresh: () => void
}

/**
 * Render the full-page issue detail top bar.
 * @param props - issue summary, dictionary and navigation callbacks.
 * @returns the top bar element.
 */
export function IssueDetailTopBar(props: IssueDetailTopBarProps): ReactNode {
  const { issue, t, onBack, onRefresh } = props
  const [favorite, setFavorite] = useState(() => readFavorites().has(issue.id))
  const [menuOpen, setMenuOpen] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    setFavorite(readFavorites().has(issue.id))
    setMenuOpen(false)
    setNotice(null)
  }, [issue.id])

  useEffect(() => () => {
    if (noticeTimer.current !== null) clearTimeout(noticeTimer.current)
  }, [])

  const flash = (message: string): void => {
    setNotice(message)
    if (noticeTimer.current !== null) clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => { setNotice(null) }, 1600)
  }

  const toggleFavorite = (): void => {
    const ids = new Set(readFavorites())
    const next = !ids.has(issue.id)
    if (next) ids.add(issue.id)
    else ids.delete(issue.id)
    writeFavorites(ids)
    setFavorite(next)
  }

  const copy = (kind: "link" | "id" | "title"): void => {
    const value = kind === "link" ? issueLink(issue.id) : kind === "id" ? issue.id : issue.title
    void copyText(value).then((ok) => {
      if (!ok) { flash(t("detailCopyFailed")); return }
      flash(kind === "link" ? t("detailCopiedLink") : kind === "id" ? t("detailCopiedId") : t("detailCopiedTitle"))
    })
  }

  const title = issue.title.trim() === "" ? t("untitledIssue") : issue.title
  const items = [
    { id: "copy-link", label: t("detailCopyLink"), icon: <Link size={14} strokeWidth={1.5} aria-hidden="true" /> },
    { id: "copy-id", label: t("detailCopyId"), icon: <Copy size={14} strokeWidth={1.5} aria-hidden="true" /> },
    { id: "copy-title", label: t("detailCopyTitle"), icon: <Copy size={14} strokeWidth={1.5} aria-hidden="true" /> },
    { type: "separator" as const, id: "sep-copy" },
    {
      id: "favorite",
      label: favorite ? t("detailUnfavorite") : t("detailFavorite"),
      icon: <Star size={14} strokeWidth={1.5} aria-hidden="true" />,
    },
    { id: "refresh", label: t("detailRefresh"), icon: <RefreshCw size={14} strokeWidth={1.5} aria-hidden="true" /> },
    { type: "separator" as const, id: "sep-nav" },
    { id: "back", label: t("backToList"), icon: <ArrowLeft size={14} strokeWidth={1.5} aria-hidden="true" /> },
  ]

  return (
    <div className={css.root} data-matter-detail-topbar="" data-window-drag="true">
      <div className={css.left}>
        <nav className={css.breadcrumb} aria-label={t("detailBreadcrumbLabel")}>
          <button
            type="button"
            className={css.crumbRoot}
            aria-label={t("backToList")}
            title={t("backToList")}
            onClick={onBack}
          >
            {t("tab_issues")}
          </button>
          <ChevronRight className={css.separator} size={14} strokeWidth={1.5} aria-hidden="true" />
          <span className={css.current} title={`${issue.id} ${title}`}>
            <span className={css.crumbId}>{issue.id}</span>
            <span className={css.crumbTitle}>{title}</span>
          </span>
        </nav>
        <button
          type="button"
          className={css.iconButton}
          aria-label={favorite ? t("detailUnfavorite") : t("detailFavorite")}
          aria-pressed={favorite}
          title={favorite ? t("detailUnfavorite") : t("detailFavorite")}
          data-active={favorite ? "true" : undefined}
          onClick={toggleFavorite}
        >
          <Star size={14} strokeWidth={1.5} fill={favorite ? "currentColor" : "none"} aria-hidden="true" />
        </button>
        <Menu
          open={menuOpen}
          anchor={(
            <button
              type="button"
              className={css.iconButton}
              aria-label={t("detailMoreActions")}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              title={t("detailMoreActions")}
              onClick={() => { setMenuOpen((open) => !open) }}
            >
              <Ellipsis size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          )}
          items={items}
          onSelect={(id) => {
            setMenuOpen(false)
            if (id === "copy-link") copy("link")
            else if (id === "copy-id") copy("id")
            else if (id === "copy-title") copy("title")
            else if (id === "favorite") toggleFavorite()
            else if (id === "refresh") onRefresh()
            else if (id === "back") onBack()
          }}
          onClose={() => { setMenuOpen(false) }}
          portal
          align="start"
          side="bottom"
          autoFocus
          minWidthFromAnchor
        />
      </div>
      <div className={css.right}>
        {notice === null ? null : <span className={css.notice} role="status">{notice}</span>}
        <button
          type="button"
          className={css.iconButton}
          aria-label={t("detailCopyLink")}
          title={t("detailCopyLink")}
          onClick={() => { copy("link") }}
        >
          <Link size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={css.iconButton}
          aria-label={t("detailRefresh")}
          title={t("detailRefresh")}
          onClick={onRefresh}
        >
          <RefreshCw size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
