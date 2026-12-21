/**
 * Shared full-page detail top bar: breadcrumb back to a list and the current
 * record id/title, plus quick actions (favorite, copy link, refresh, actions
 * menu and optional delete). Issues, projects and documents fill the same geometry.
 *
 * @module @matter/ui-matter/client/views/DetailTopBar
 */

import { useEffect, useRef, useState, type ReactNode } from "react"
import { Menu } from "@deepseek-ai/dsh-client-ui-primitives/client"
import { ArrowLeft, ChevronRight, Copy, Ellipsis, Link, RefreshCw, Star, Trash2 } from "lucide-react"
import type { Translate } from "../locale.ts"
import { copyText } from "./issue-actions.ts"
import css from "./detail-topbar.module.css"

/** Default localStorage key for favorited record ids. */
const DEFAULT_FAVORITES_KEY = "matter.ui-matter.favorites.v1"

/** One extra action in the more-actions menu. */
export interface DetailTopBarExtraItem {
  readonly id: string
  readonly label: string
  readonly danger?: boolean
  readonly separatorBefore?: boolean
}

function readFavorites(key: string): ReadonlySet<string> {
  try {
    const raw = globalThis.localStorage?.getItem(key)
    const parsed: unknown = raw === null || raw === undefined ? [] : JSON.parse(raw)
    return new Set(Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [])
  } catch {
    return new Set()
  }
}

function writeFavorites(key: string, ids: ReadonlySet<string>): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify([...ids]))
  } catch {
    // Storage is optional; favorites remain a session-only state when blocked.
  }
}

/** Props of the shared detail top bar. */
export interface DetailTopBarProps {
  /** List name shown as the breadcrumb root and back label. */
  readonly rootLabel: string
  /** Record id shown in the breadcrumb. */
  readonly recordId: string
  /** Record title shown in the breadcrumb. */
  readonly recordTitle: string
  /** Untitled fallback for a blank title. */
  readonly untitledLabel: string
  /** Shareable link copied by the copy-link action. */
  readonly link: string
  /** Dictionary lookup. */
  readonly t: Translate
  /** Return to the hidden list pane. */
  readonly onBack: () => void
  /** Re-read the detail from the source. */
  readonly onRefresh: () => void
  /** Ask the owner to confirm moving this record to Trash. */
  readonly onDelete?: () => void
  /** Label of the delete action; defaults to the work-item wording. */
  readonly deleteLabel?: string
  /** localStorage key holding favorited ids for this record family. */
  readonly favoritesKey?: string
  /** Extra more-menu actions after favorite/refresh (archive, restore, etc.). */
  readonly extraItems?: readonly DetailTopBarExtraItem[]
  /** Handle one extra menu action. */
  readonly onExtraSelect?: (id: string) => void
}

/**
 * Render the shared full-page detail top bar.
 * @param props - record identity, link, dictionary and navigation callbacks.
 * @returns the top bar element.
 */
export function DetailTopBar(props: DetailTopBarProps): ReactNode {
  const {
    rootLabel, recordId, recordTitle, untitledLabel, link, t, onBack, onRefresh, onDelete, deleteLabel,
    favoritesKey = DEFAULT_FAVORITES_KEY, extraItems = [], onExtraSelect,
  } = props
  const [favorite, setFavorite] = useState(() => readFavorites(favoritesKey).has(recordId))
  const [menuOpen, setMenuOpen] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    setFavorite(readFavorites(favoritesKey).has(recordId))
    setMenuOpen(false)
    setNotice(null)
  }, [favoritesKey, recordId])

  useEffect(() => () => {
    if (noticeTimer.current !== null) clearTimeout(noticeTimer.current)
  }, [])

  const flash = (message: string): void => {
    setNotice(message)
    if (noticeTimer.current !== null) clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => { setNotice(null) }, 1600)
  }

  const toggleFavorite = (): void => {
    const ids = new Set(readFavorites(favoritesKey))
    const next = !ids.has(recordId)
    if (next) ids.add(recordId)
    else ids.delete(recordId)
    writeFavorites(favoritesKey, ids)
    setFavorite(next)
  }

  const copy = (kind: "link" | "id" | "title"): void => {
    const value = kind === "link" ? link : kind === "id" ? recordId : recordTitle
    void copyText(value).then((ok) => {
      if (!ok) { flash(t("detailCopyFailed")); return }
      flash(kind === "link" ? t("detailCopiedLink") : kind === "id" ? t("detailCopiedId") : t("detailCopiedTitle"))
    })
  }

  const title = recordTitle.trim() === "" ? untitledLabel : recordTitle
  const extraMenuItems = extraItems.map(item => ({
    id: item.id,
    label: item.label,
    ...(item.danger === true ? { danger: true } : {}),
    ...(item.separatorBefore === true ? { separatorBefore: true } : {}),
  }))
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
    ...extraMenuItems,
    ...(onDelete === undefined
      ? []
      : [
        { type: "separator" as const, id: "sep-delete" },
        { id: "delete", label: deleteLabel ?? t("contextDeleteIssue"), icon: <Trash2 size={14} strokeWidth={1.5} aria-hidden="true" />, danger: true },
      ]),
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
            {rootLabel}
          </button>
          <ChevronRight className={css.separator} size={14} strokeWidth={1.5} aria-hidden="true" />
          <span className={css.current} title={`${recordId} ${title}`}>
            <span className={css.crumbId}>{recordId}</span>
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
            else if (id === "delete") onDelete?.()
            else if (id === "back") onBack()
            else onExtraSelect?.(id)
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
