/**
 * Inset settings card + row primitives for the Bot settings root and subpages.
 *
 * Mirrors Orca's settings-view rows with Matter CSS Modules and `--dsw-*`
 * tokens: a muted 12px group heading above a rounded card of 44px rows with
 * hairline dividers, a reserved 16px leading icon slot (so every title starts
 * on the same column), a title + optional detail line, a right-aligned value,
 * and either a chevron (drill-in rows) or an end control (Switch, button,
 * select). Gap rows (`data-settings-gap`) are visibly disabled placeholders
 * that keep readable text contrast and never pretend to be interactive.
 */
import type { ReactNode } from 'react'
import { IconChevronRightOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './BotsWorkspace.module.css'

/** One inset group: muted heading above a rounded card of rows. */
export function SettingsGroup({
  title,
  children,
  foot,
  tone,
}: {
  readonly title?: string
  readonly children: ReactNode
  readonly foot?: string
  /** Danger tone: the Danger zone heading uses the error semantic color. */
  readonly tone?: 'danger'
}) {
  return (
    <section
      className={css.settingsGroup}
      data-settings-group={title ?? 'none'}
      {...(tone === undefined ? {} : { 'data-settings-tone': tone })}
    >
      {title !== undefined && <h3 className={css.settingsGroupTitle}>{title}</h3>}
      <div className={css.settingsCard}>{children}</div>
      {foot !== undefined && <p className={css.settingsFoot}>{foot}</p>}
    </section>
  )
}

interface RowTextProps {
  readonly icon?: ReactNode
  readonly title: string
  readonly detail?: string
  readonly value?: string
  readonly valueTitle?: string
}

function RowText({ icon, title, detail, value, valueTitle }: RowTextProps) {
  return (
    <>
      <span className={css.settingsRowIcon} aria-hidden="true">{icon}</span>
      <span className={css.settingsRowMain}>
        <span className={css.settingsRowTitle}>{title}</span>
        {detail !== undefined && <span className={css.settingsRowDetail}>{detail}</span>}
      </span>
      {value !== undefined && (
        <span className={css.settingsRowValue} title={valueTitle ?? value}>{value}</span>
      )}
    </>
  )
}

export interface SettingsRowProps {
  readonly icon?: ReactNode
  readonly title: string
  readonly detail?: string
  readonly value?: string
  readonly valueTitle?: string
  /** Opens a subpage; ignored when `end` is present or `gap` is set. */
  readonly onOpen?: () => void
  /** Identifier the root restores focus to after Back (`data-settings-page`). */
  readonly page?: string
  /** End control: Switch, button, disabled select. */
  readonly end?: ReactNode
  /** Gap key: the whole row is a disabled placeholder (`data-settings-gap`). */
  readonly gap?: string
  /** Extra row class (for wrapping rules, e.g. wide selects on narrow screens). */
  readonly wrapEnd?: boolean
  /** Extra `data-*` marker attribute value for the root action button (e.g. `data-bot-archive`). */
  readonly actionAttr?: string
  /** Danger tone for destructive actions (Archive Bot…): error-colored title + chevron. */
  readonly tone?: 'danger'
}

/** One settings row: drill-in button, static control row, or disabled gap row. */
export function SettingsRow({ icon, title, detail, value, valueTitle, onOpen, page, end, gap, wrapEnd, actionAttr, tone }: SettingsRowProps) {
  const rowClass = [
    css.settingsRow,
    wrapEnd === true ? css.settingsRowWrap : '',
    gap !== undefined ? css.settingsRowGap : '',
    tone === 'danger' ? css.settingsRowDanger : '',
  ].filter(Boolean).join(' ')
  if (gap !== undefined) {
    return (
      <div className={rowClass} data-settings-row="" data-settings-gap={gap} aria-disabled="true">
        <RowText icon={icon} title={title} detail={detail} value={value} valueTitle={valueTitle} />
        {end !== undefined && <span className={css.settingsRowEnd}>{end}</span>}
      </div>
    )
  }
  if (onOpen !== undefined && end === undefined) {
    return (
      <button
        type="button"
        className={rowClass}
        data-settings-row=""
        data-settings-page={page}
        {...(actionAttr === undefined ? {} : { [actionAttr]: '' })}
        onClick={onOpen}
      >
        <RowText icon={icon} title={title} detail={detail} value={value} valueTitle={valueTitle} />
        <IconChevronRightOutlineRegular size={14} className={css.settingsRowChevron} aria-hidden="true" />
      </button>
    )
  }
  return (
    <div className={rowClass} data-settings-row="" data-settings-page={onOpen !== undefined ? page : undefined}>
      {onOpen !== undefined ? (
        <button type="button" className={css.settingsRowOpen} onClick={onOpen}>
          <RowText icon={icon} title={title} detail={detail} value={value} valueTitle={valueTitle} />
        </button>
      ) : (
        <RowText icon={icon} title={title} detail={detail} value={value} valueTitle={valueTitle} />
      )}
      {end !== undefined && <span className={css.settingsRowEnd}>{end}</span>}
    </div>
  )
}
