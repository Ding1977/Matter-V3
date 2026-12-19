/**
 * Shared board visualization used by the issue and project lists. The board
 * owns column/head/card geometry; callers map their records into cards and
 * provide domain slots for titles, metadata and details. CSS geometry comes
 * from the existing workspace board classes so both record domains stay on
 * the same visual baseline as ListTemplate.
 *
 * @module @matter/ui-matter/client/views/BoardView
 */

import type { ReactNode } from "react"
import css from "./workspace.module.css"

/** One record rendered as a board card. */
export interface BoardCardModel {
  /** Stable record key and row identity. */
  readonly key: string
  /** Main record title. */
  readonly title: ReactNode
  /** Compact metadata line under the title. */
  readonly meta?: ReactNode
  /** Optional rich details below the metadata (for example derived progress). */
  readonly details?: ReactNode
  /** Extra DOM anchors for the card button. */
  readonly attrs?: Readonly<Record<string, string>>
  /** Selected state used by split detail layouts. */
  readonly selected?: boolean
  /** Disable activation for this card. */
  readonly disabled?: boolean
}

/** One board column and its ordered cards. */
export interface BoardColumnModel {
  /** Stable column key; empty keys render as a single unnamed group. */
  readonly key: string
  /** Localized column label. */
  readonly label: ReactNode
  /** Optional leading group icon. */
  readonly icon?: ReactNode
  /** Optional explicit count; defaults to the number of cards. */
  readonly count?: number
  /** Cards in this column. */
  readonly cards: readonly BoardCardModel[]
  /** Extra DOM anchors for the column section. */
  readonly attrs?: Readonly<Record<string, string>>
  /** Optional empty-column hint. */
  readonly empty?: ReactNode
}

/** Props of the shared board. */
export interface BoardViewProps {
  /** Columns in display order. */
  readonly columns: readonly BoardColumnModel[]
  /** Open one record by key. */
  readonly onOpen: (key: string) => void
  /** Extra DOM anchors for the board container. */
  readonly containerProps?: Readonly<Record<string, string>>
}

/**
 * Render the shared column board.
 * @param props - columns, record activation callback and container anchors.
 * @returns the board element.
 */
export function BoardView({ columns, onOpen, containerProps }: BoardViewProps): ReactNode {
  return (
    <div className={css.board} {...(containerProps ?? {})}>
      {columns.map((column) => (
        <section key={column.key === "" ? "all" : column.key} className={css.boardCol} {...(column.attrs ?? {})}>
          <div className={css.boardHead}>
            {column.icon}
            <span>{column.label}</span>
            <span className={css.boardCount}>{column.count ?? column.cards.length}</span>
          </div>
          {column.cards.map((card) => (
            <button
              key={card.key}
              type="button"
              className={css.card}
              data-selected={card.selected === true ? "true" : "false"}
              disabled={card.disabled === true}
              onClick={() => { onOpen(card.key) }}
              {...(card.attrs ?? {})}
            >
              <span className={css.cardTitle}>{card.title}</span>
              {card.meta === undefined ? null : card.meta}
              {card.details}
            </button>
          ))}
          {column.cards.length === 0 && column.empty !== undefined
            ? <p className={css.stateHint}>{column.empty}</p>
            : null}
        </section>
      ))}
    </div>
  )
}
