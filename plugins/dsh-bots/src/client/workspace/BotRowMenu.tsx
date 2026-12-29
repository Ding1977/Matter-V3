/**
 * Bot "⋯" menu shared by the rail list row and the chat header.
 *
 * Renders the DSH-style menu surface (`--dsw-elevation-panel`, R16, no neutral
 * border) with: 设置… / 频道映射 / 归档 Bot (danger, with an in-menu second
 * confirmation step). Keyboard: first item focused on open, ArrowUp/ArrowDown
 * move, Escape closes and returns focus to the trigger; outside pointerdown
 * closes. Styled by `BotsWorkspace.module.css`; positioned by its anchor.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import type { Translate } from '../model.ts'
import css from './BotsWorkspace.module.css'

export type BotMenuAction = 'settings' | 'channelLinks' | 'archive'

export interface BotRowMenuProps {
  readonly botId: string
  readonly botName: string
  readonly t: Translate
  readonly onClose: () => void
  readonly onAction: (action: BotMenuAction) => void
  /** Optional anchor wrapper class; the menu renders next to its trigger. */
  readonly className?: string
  /** The trigger button content (e.g. ⋯ icon); receives toggle/open state. */
  readonly trigger: (props: {
    readonly onClick: () => void
    readonly open: boolean
    readonly menuId: string
    readonly ref: React.RefObject<HTMLButtonElement | null>
  }) => ReactNode
}

const ITEM_SELECTOR = '[data-bots-menu-item]'

/** Manage focused menu items: first on open, arrow/home/end walk, Escape returns to the trigger. */
export function useMenuKeyboard(options: {
  readonly open: boolean
  readonly onClose: () => void
  readonly menuRef: React.RefObject<HTMLDivElement | null>
  readonly onEscape?: () => void
}): (event: ReactKeyboardEvent<HTMLElement>) => void {
  const { open, menuRef } = options
  const closeRef = useRef(options.onClose)
  closeRef.current = options.onClose
  const escapeRef = useRef(options.onEscape)
  escapeRef.current = options.onEscape
  useEffect(() => {
    if (!open) return
    const menu = menuRef.current
    const items = menu === null ? [] : [...menu.querySelectorAll<HTMLButtonElement>(ITEM_SELECTOR)]
    items[0]?.focus()
  }, [open, menuRef])
  return useCallback((event: ReactKeyboardEvent<HTMLElement>): void => {
    const menu = menuRef.current
    if (menu === null) return
    const items = [...menu.querySelectorAll<HTMLButtonElement>(ITEM_SELECTOR)]
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (escapeRef.current !== undefined) {
        escapeRef.current()
        return
      }
      closeRef.current()
      return
    }
    if (items.length === 0) return
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    const active = document.activeElement as HTMLElement | null
    const index = active === null ? -1 : items.indexOf(active as HTMLButtonElement)
    let next = index
    if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = items.length - 1
    else if (event.key === 'ArrowDown') next = (index + 1 + items.length) % items.length
    else next = index <= 0 ? items.length - 1 : index - 1
    items[next]?.focus()
  }, [menuRef])
}

/** Close a menu on outside pointerdown; never closes clicks inside the menu or on the trigger. */
export function useOutsideClose(open: boolean, menuRef: React.RefObject<HTMLElement | null>, rootRef: React.RefObject<HTMLElement | null>, onClose: () => void): void {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (!open) return
    const onDown = (event: Event): void => {
      const target = event.target as Node | null
      if (target === null) return
      if (menuRef.current?.contains(target) === true) return
      if (rootRef.current?.contains(target) === true) return
      closeRef.current()
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => { document.removeEventListener('pointerdown', onDown, true) }
  }, [open, menuRef, rootRef])
}

/**
 * Render the Bot ⋯ menu anchored beside its trigger.
 * @param props - Bot identity, labels, action callback, trigger renderer.
 */
export function BotRowMenu({ botName, t, onClose, onAction, className, trigger }: BotRowMenuProps) {
  const [open, setOpen] = useState(false)
  const [confirmArchive, setConfirmArchive] = useState(false)
  const menuId = useId()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  const close = useCallback((returnFocus: boolean): void => {
    // Return focus to the trigger synchronously BEFORE firing the action so a
    // dialog opened by the action captures the trigger as its restore target.
    if (returnFocus) triggerRef.current?.focus()
    setOpen(false)
    setConfirmArchive(false)
    onClose()
  }, [onClose])

  useOutsideClose(open, menuRef, rootRef, () => { close(true) })

  const onKeyDown = useMenuKeyboard({
    open,
    onClose: () => { close(true) },
    menuRef,
  })

  const activate = (action: BotMenuAction): void => {
    if (action === 'archive') {
      setConfirmArchive(true)
      queueMicrotask(() => { menuRef.current?.querySelector<HTMLButtonElement>('[data-bots-menu-confirm]')?.focus() })
      return
    }
    close(true)
    onAction(action)
  }

  const toggle = (): void => {
    if (open) {
      close(false)
      return
    }
    setConfirmArchive(false)
    setOpen(true)
  }

  const header = (
    <div className={css.menuHead}>
      <span className={css.menuHeadName}>{botName}</span>
    </div>
  )

  return (
    <div
      ref={rootRef}
      className={[css.menuAnchor, className ?? ''].filter(Boolean).join(' ')}
      onKeyDown={open ? onKeyDown : undefined}
      data-bots-row-menu-wrap={botName}
    >
      {trigger({ onClick: toggle, open, menuId, ref: triggerRef })}
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          className={css.menu}
          role="menu"
          aria-label={t('bots.row.menu', { name: botName })}
          data-bots-row-menu=""
          data-bot-menu-for={botName}
        >
          {header}
          {confirmArchive ? (
            <div className={css.menuConfirm} role="group" aria-label={t('bots.menu.archiveConfirm', { name: botName })}>
              <p className={css.menuConfirmText}>{t('bots.menu.archiveConfirm', { name: botName })}</p>
              <div className={css.menuConfirmActions}>
                <button
                  type="button"
                  className={css.menuConfirmBtn}
                  data-bots-menu-confirm=""
                  data-bots-menu-item=""
                  role="menuitem"
                  onClick={() => { close(true); onAction('archive') }}
                >
                  {t('bots.menu.archiveConfirmYes')}
                </button>
                <button
                  type="button"
                  className={css.menuConfirmBtn}
                  data-bots-menu-cancel=""
                  data-bots-menu-item=""
                  role="menuitem"
                  onClick={() => {
                    setConfirmArchive(false)
                    queueMicrotask(() => { menuRef.current?.querySelector<HTMLButtonElement>('[data-bots-menu-item="archive"]')?.focus() })
                  }}
                >
                  {t('bots.menu.archiveCancel')}
                </button>
              </div>
            </div>
          ) : (
            <>
              <button
                type="button"
                className={css.menuItem}
                role="menuitem"
                data-bots-menu-item="settings"
                onClick={() => { activate('settings') }}
              >
                {t('bots.menu.settings')}
              </button>
              <button
                type="button"
                className={css.menuItem}
                role="menuitem"
                data-bots-menu-item="channelLinks"
                onClick={() => { activate('channelLinks') }}
              >
                {t('bots.menu.channelLinks')}
              </button>
              <div className={css.menuSeparator} role="separator" />
              <button
                type="button"
                className={[css.menuItem, css.menuItemDanger].filter(Boolean).join(' ')}
                role="menuitem"
                data-bots-menu-item="archive"
                onClick={() => { activate('archive') }}
              >
                {t('bots.menu.archive')}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
