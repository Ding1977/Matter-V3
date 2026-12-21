/**
 * Matter slash menu: Linear-like lightweight layout, DSH-token styled.
 *
 * The menu keeps only the high-frequency blocks, renders one compact row per
 * command (plain icon + title + Markdown trigger hint), separates groups with
 * hairlines instead of sticky labels, and leaves keyboard navigation to
 * BlockNote's suggestion wrapper.
 *
 * @module @matter/ui-matter/client/editor/slash-menu
 */

import { useCallback, useEffect, useState, type ReactElement, type ReactNode } from "react"
import {
  getDefaultReactSlashMenuItems,
  SuggestionMenuController,
  useBlockNoteEditor,
  type DefaultReactSuggestionItem,
  type SuggestionMenuProps,
} from "@blocknote/react"
import { filterSuggestionItems } from "@blocknote/core/extensions"
import {
  Code2,
  Heading1,
  Heading2,
  Heading3,
  Image,
  List,
  ListOrdered,
  ListTodo,
  MessageSquareQuote,
  Minus,
  Paperclip,
  Table,
} from "lucide-react"
import css from "./slash-menu.module.css"

/** One slash menu row with its stable key and category. */
type SlashMenuItem = DefaultReactSuggestionItem & {
  readonly key: string
}

/** Menu rows in display order, grouped by hairline-separated sections. */
const SLASH_ORDER: readonly {
  readonly key: string
  readonly group: string
  readonly hint: string
}[] = [
  { key: "heading", group: "text", hint: "#" },
  { key: "heading_2", group: "text", hint: "##" },
  { key: "heading_3", group: "text", hint: "###" },
  { key: "bullet_list", group: "list", hint: "-" },
  { key: "numbered_list", group: "list", hint: "1." },
  { key: "check_list", group: "list", hint: "[]" },
  { key: "image", group: "media", hint: "" },
  { key: "file", group: "media", hint: "" },
  { key: "quote", group: "block", hint: ">" },
  { key: "code_block", group: "block", hint: "```" },
  { key: "table", group: "block", hint: "|--" },
  { key: "divider", group: "block", hint: "---" },
]

/** Plain 16px line icons; no tile or filled square behind them. */
const SLASH_ICONS: Readonly<Record<string, ReactElement>> = {
  heading: <Heading1 size={16} strokeWidth={1.5} aria-hidden="true" />,
  heading_2: <Heading2 size={16} strokeWidth={1.5} aria-hidden="true" />,
  heading_3: <Heading3 size={16} strokeWidth={1.5} aria-hidden="true" />,
  bullet_list: <List size={16} strokeWidth={1.5} aria-hidden="true" />,
  numbered_list: <ListOrdered size={16} strokeWidth={1.5} aria-hidden="true" />,
  check_list: <ListTodo size={16} strokeWidth={1.5} aria-hidden="true" />,
  image: <Image size={16} strokeWidth={1.5} aria-hidden="true" />,
  file: <Paperclip size={16} strokeWidth={1.5} aria-hidden="true" />,
  quote: <MessageSquareQuote size={16} strokeWidth={1.5} aria-hidden="true" />,
  code_block: <Code2 size={16} strokeWidth={1.5} aria-hidden="true" />,
  table: <Table size={16} strokeWidth={1.5} aria-hidden="true" />,
  divider: <Minus size={16} strokeWidth={1.5} aria-hidden="true" />,
}

/**
 * Build the filtered slash rows for one query.
 * @param editor - current BlockNote editor.
 * @param query - text typed after `/`.
 * @returns filtered rows in display order.
 */
function slashItemsFor(editor: unknown, query: string): SlashMenuItem[] {
  const raw = getDefaultReactSlashMenuItems(editor as never) as unknown as SlashMenuItem[]
  const byKey = new Map(raw.map((item) => [item.key, item]))
  const ordered: SlashMenuItem[] = []
  for (const entry of SLASH_ORDER) {
    const item = byKey.get(entry.key)
    if (item === undefined) continue
    ordered.push({
      ...item,
      icon: SLASH_ICONS[entry.key] ?? item.icon,
      badge: entry.hint === "" ? undefined : entry.hint,
      group: entry.group,
    })
  }
  return filterSuggestionItems(ordered, query)
}

/**
 * Render the lightweight slash menu rows.
 * @param props - BlockNote suggestion menu props.
 * @returns the listbox.
 */
export function MatterSlashMenu(props: SuggestionMenuProps<SlashMenuItem>): ReactNode {
  const { items, selectedIndex, onItemClick, loadingState } = props
  const editor = useBlockNoteEditor()
  const [emptyLabel] = useState(() => {
    const dictionary = editor.dictionary as { suggestion_menu?: { no_items_title?: string } }
    return dictionary.suggestion_menu?.no_items_title ?? ""
  })
  useEffect(() => {
    if (selectedIndex === undefined) return
    const active = document.getElementById(`bn-suggestion-menu-item-${String(selectedIndex)}`)
    active?.scrollIntoView?.({ block: "nearest" })
  }, [selectedIndex])

  const rows: ReactNode[] = []
  let lastGroup: string | undefined
  items.forEach((item, index) => {
    if (lastGroup !== undefined && item.group !== lastGroup) {
      rows.push(<div key={`separator:${String(index)}`} role="separator" className={css.separator} />)
    }
    lastGroup = item.group
    const selected = index === selectedIndex
    rows.push(
      <button
        key={item.key}
        id={`bn-suggestion-menu-item-${String(index)}`}
        type="button"
        role="option"
        className={css.item}
        aria-selected={selected || undefined}
        data-selected={selected ? "true" : undefined}
        onMouseDown={(event) => { event.preventDefault() }}
        onClick={() => { onItemClick?.(item) }}
      >
        <span className={css.itemIcon} aria-hidden="true">{item.icon}</span>
        <span className={css.itemTitle}>{item.title}</span>
        {item.badge === undefined || item.badge === "" ? null : <span className={css.itemHint} aria-hidden="true">{item.badge}</span>}
      </button>,
    )
  })

  return (
    <div id="bn-suggestion-menu" className={css.menu} role="listbox">
      {rows.length > 0
        ? rows
        : (
          <div className={css.empty} role="status">
            {loadingState === "loaded" ? emptyLabel : ""}
          </div>
        )}
    </div>
  )
}

/**
 * Mount the custom slash menu controller inside BlockNoteView.
 * @returns the controller element.
 */
export function MatterSlashMenuController(): ReactNode {
  const editor = useBlockNoteEditor()
  const getItems = useCallback(
    (query: string) => Promise.resolve(slashItemsFor(editor, query)),
    [editor],
  )
  return (
    <SuggestionMenuController
      triggerCharacter="/"
      getItems={getItems}
      shouldOpen={(state) => !state.selection.$from.parent.type.isInGroup("tableContent")}
      suggestionMenuComponent={MatterSlashMenu as never}
    />
  )
}
