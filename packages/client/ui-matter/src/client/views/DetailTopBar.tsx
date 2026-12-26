/**
 * Shared full-page detail top bar: breadcrumb back to the owning list and the
 * current id/title, followed by Linear-style quick actions (favorite, copy
 * link, refresh, more menu). Issues and projects both render this component so
 * geometry, notices and keyboard behavior stay in one place.
 *
 * @module @matter/ui-matter/client/views/DetailTopBar
 */

import { useEffect, useRef, useState, type ReactNode } from "react"
import { Menu } from "@deepseek-ai/dsh-client-ui-primitives/client"
import { ArrowLeft, ChevronRight, Copy, Ellipsis, Link, RefreshCw, Star, Trash2 } from "lucide-react"
import type { Translate } from "../locale.ts"
import { copyText } from "./issue-actions.ts"
import css from "./detail-topbar.module.css"

/** One nested action row inside an extra more-menu item. */
export type DetailTopBarSubmenuEntry =
  | { readonly type: "separator"; readonly id: string }
  | { readonly type: "label"; readonly id: string; readonly text: string }
  | {
    readonly id: string
    readonly label: string
    readonly icon?: ReactNode
    readonly disabled?: boolean
    readonly danger?: boolean
  }

/** One extra action in the more-actions menu. */
export interface DetailTopBarExtraItem {
  readonly id: string
  readonly label: string
  readonly danger?: boolean
  readonly separatorBefore?: boolean
  readonly icon?: ReactNode
  readonly disabled?: boolean
  /** Child actions opened in a submenu; a submenu parent does not select itself. */
  readonly submenu?: readonly DetailTopBarSubmenuEntry[]
}

/** Props of the shared detail top bar. */
export interface DetailTopBarProps {
  readonly t: Translate
  /** Breadcrumb root label (for example the issues or projects list). */
  readonly rootLabel: string
  /** Stable id shown in the breadcrumb current segment. */
  readonly itemId: string
  /** Display title used in the breadcrumb and copy-title action. */
  readonly title: string
  /** Leave the detail page back to its list (or parent). */
  readonly onBack: () => void
  /** Re-read the detail from the source. */
  readonly onRefresh: () => void
  /** Link value the copy-link actions copy. */
  readonly linkValue: string
  /** localStorage key holding favorited ids for this record family. */
  readonly favoritesKey: string
  /** Localized delete action label; omitted hides the delete action. */
  readonly deleteLabel?: string
  /** Ask the owner to confirm deletion; required for the delete menu item. */
  readonly onDelete?: () => void
  /** Extra more-menu actions after favorite/refresh (archive, restore, etc.). */
  readonly extraItems?: readonly DetailTopBarExtraItem[]
  /** Handle one extra menu action. */
  readonly onExtraSelect?: (id: string) => void
}

/** Read favorited ids from localStorage; blocked storage is an empty set. */
function readFavorites(key: string): ReadonlySet<string> {
  try {
    const raw = globalThis.localStorage?.getItem(key)
    const parsed: unknown = raw === null || raw === undefined ? [] : JSON.parse(raw)
    return new Set(Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [])
  } catch {
    return new Set()
  }
}

/** Persist favorited ids; blocked storage keeps the session-only state. */
function writeFavorites(key: string, ids: ReadonlySet<string>): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify([...ids]))
  } catch {
    // Storage is optional; favorites remain a session-only state when blocked.
  }
}

/**
 * Render the shared full-page detail top bar.
 * @param props - breadcrumb, identity, copy values and action callbacks.
 * @returns the top bar element.
 */
export function DetailTopBar(props: DetailTopBarProps): ReactNode {
  const {
    t, rootLabel, itemId, title: rawTitle, onBack, onRefresh, linkValue, favoritesKey,
    deleteLabel, onDelete, extraItems = [], onExtraSelect,
  } = props
  const [favorite, setFavorite] = useState(() => readFavorites(favoritesKey).has(itemId))
  const [menuOpen, setMenuOpen] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    setFavorite(readFavorites(favoritesKey).has(itemId))
    setMenuOpen(false)
    setNotice(null)
  }, [favoritesKey, itemId])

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
    const next = !ids.has(itemId)
    if (next) ids.add(itemId)
    else ids.delete(itemId)
    writeFavorites(favoritesKey, ids)
    setFavorite(next)
  }

  const copy = (kind: "link" | "id" | "title"): void => {
    const value = kind === "link" ? linkValue : kind === "id" ? itemId : rawTitle
    void copyText(value).then((ok) => {
      if (!ok) { flash(t("detailCopyFailed")); return }
      flash(kind === "link" ? t("detailCopiedLink") : kind === "id" ? t("detailCopiedId") : t("detailCopiedTitle"))
    })
  }

  const title = rawTitle.trim() === "" ? t("untitledIssue") : rawTitle
  const extraMenuItems = extraItems.map(item => ({
    id: item.id,
    label: item.label,
    ...(item.icon === undefined ? {} : { icon: item.icon }),
    ...(item.disabled === true ? { disabled: true } : {}),
    ...(item.danger === true ? { danger: true } : {}),
    ...(item.separatorBefore === true ? { separatorBefore: true } : {}),
    ...(item.submenu === undefined
      ? {}
      : {
        submenu: item.submenu.map(entry => (
          "type" in entry
            ? entry
            : {
              id: entry.id,
              label: entry.label,
              ...(entry.icon === undefined ? {} : { icon: entry.icon }),
              ...(entry.disabled === true ? { disabled: true } : {}),
              ...(entry.danger === true ? { danger: true } : {}),
            }
        )),
      }),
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
    ...(deleteLabel === undefined || onDelete === undefined
      ? []
      : [
        { type: "separator" as const, id: "sep-delete" },
        { id: "delete", label: deleteLabel, icon: <Trash2 size={14} strokeWidth={1.5} aria-hidden="true" />, danger: true },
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
          <span className={css.current} title={`${itemId} ${title}`}>
            <span className={css.crumbId}>{itemId}</span>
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
