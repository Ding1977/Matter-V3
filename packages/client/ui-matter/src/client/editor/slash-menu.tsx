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

import { useCallback, useEffect, useState, type FC, type ReactElement, type ReactNode } from "react"
import {
  getDefaultReactSlashMenuItems,
  SuggestionMenuController,
  useBlockNoteEditor,
  type DefaultReactSuggestionItem,
  type SuggestionMenuProps,
} from "@blocknote/react"
import { filterSuggestionItems, insertOrUpdateBlockForSlashMenu } from "@blocknote/core/extensions"
import {
  Code2,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Image,
  List,
  ListOrdered,
  ListTodo,
  MessageSquareQuote,
  MessageSquareWarning,
  Minus,
  Pilcrow,
  Table,
  Ticket,
  ListCollapse,
} from "lucide-react"
import { calloutLabelsOf, referenceLabelsOf, toggleLabelsOf } from "./editor-labels.ts"
import type { ReferenceKind } from "./contract/blocks.ts"
import css from "./slash-menu.module.css"

/** One slash menu row with its stable key and category. */
type SlashMenuItem = DefaultReactSuggestionItem & {
  readonly key: string
}

/** One caller-supplied action row appended after the formatting blocks. */
export interface MatterSlashCommand {
  /** Stable row key. */
  readonly key: string
  /** Localized row title. */
  readonly title: string
  /** Extra search terms; matched case-insensitively alongside the title. */
  readonly aliases?: readonly string[]
  /** Leading row icon. */
  readonly icon: ReactElement
  /** Runs after BlockNote removes the `/query` text and closes the menu. */
  readonly onItemClick: () => void
}

/** Menu rows in display order, grouped by hairline-separated sections. */
const SLASH_ORDER: readonly {
  readonly key: string
  readonly group: string
  readonly hint: string
}[] = [
  { key: "paragraph", group: "text", hint: "" },
  { key: "heading", group: "text", hint: "#" },
  { key: "heading_2", group: "text", hint: "##" },
  { key: "heading_3", group: "text", hint: "###" },
  { key: "heading_4", group: "text", hint: "####" },
  { key: "heading_5", group: "text", hint: "#####" },
  { key: "heading_6", group: "text", hint: "######" },
  { key: "bullet_list", group: "list", hint: "-" },
  { key: "numbered_list", group: "list", hint: "1." },
  { key: "check_list", group: "list", hint: "[]" },
  { key: "toggle_list", group: "list", hint: "▸" },
  { key: "image", group: "media", hint: "" },
  { key: "quote", group: "block", hint: ">" },
  { key: "callout", group: "block", hint: "" },
  { key: "issue_ref", group: "block", hint: "" },
  { key: "doc_ref", group: "block", hint: "" },
  { key: "code_block", group: "block", hint: "```" },
  { key: "table", group: "block", hint: "|--" },
  { key: "divider", group: "block", hint: "---" },
]

/**
 * BlockNote block type each slash key inserts. BlockNote keys whose name
 * differs from the block type are listed here; a raw key with no entry falls
 * back to the key itself, so a new schema block whose default row uses its type
 * name appears as soon as the schema registers it. Non-block actions such as
 * toggled headings or the emoji picker have no block type and are excluded.
 */
const SLASH_BLOCK_TYPES: Readonly<Record<string, string>> = {
  paragraph: "paragraph",
  heading: "heading",
  heading_2: "heading",
  heading_3: "heading",
  heading_4: "heading",
  heading_5: "heading",
  heading_6: "heading",
  bullet_list: "bulletListItem",
  numbered_list: "numberedListItem",
  check_list: "checkListItem",
  toggle_list: "toggleListItem",
  image: "image",
  quote: "quote",
  callout: "callout",
  issue_ref: "issueRef",
  doc_ref: "docRef",
  code_block: "codeBlock",
  table: "table",
  divider: "divider",
}

/** Plain 16px line icons; no tile or filled square behind them. */
const SLASH_ICONS: Readonly<Record<string, ReactElement>> = {
  paragraph: <Pilcrow size={16} strokeWidth={1.5} aria-hidden="true" />,
  heading: <Heading1 size={16} strokeWidth={1.5} aria-hidden="true" />,
  heading_2: <Heading2 size={16} strokeWidth={1.5} aria-hidden="true" />,
  heading_3: <Heading3 size={16} strokeWidth={1.5} aria-hidden="true" />,
  heading_4: <Heading4 size={16} strokeWidth={1.5} aria-hidden="true" />,
  heading_5: <Heading5 size={16} strokeWidth={1.5} aria-hidden="true" />,
  heading_6: <Heading6 size={16} strokeWidth={1.5} aria-hidden="true" />,
  bullet_list: <List size={16} strokeWidth={1.5} aria-hidden="true" />,
  numbered_list: <ListOrdered size={16} strokeWidth={1.5} aria-hidden="true" />,
  check_list: <ListTodo size={16} strokeWidth={1.5} aria-hidden="true" />,
  toggle_list: <ListCollapse size={16} strokeWidth={1.5} aria-hidden="true" />,
  image: <Image size={16} strokeWidth={1.5} aria-hidden="true" />,
  quote: <MessageSquareQuote size={16} strokeWidth={1.5} aria-hidden="true" />,
  callout: <MessageSquareWarning size={16} strokeWidth={1.5} aria-hidden="true" />,
  issue_ref: <Ticket size={16} strokeWidth={1.5} aria-hidden="true" />,
  doc_ref: <FileText size={16} strokeWidth={1.5} aria-hidden="true" />,
  code_block: <Code2 size={16} strokeWidth={1.5} aria-hidden="true" />,
  table: <Table size={16} strokeWidth={1.5} aria-hidden="true" />,
  divider: <Minus size={16} strokeWidth={1.5} aria-hidden="true" />,
}

/** One block spec's level prop, as the schema capability view reads it. */
interface SlashBlockSpecLike {
  readonly config?: {
    readonly propSchema?: Readonly<Record<string, { readonly values?: readonly unknown[] }>>
  }
}

/** The slice of the editor schema the slash menu inspects. */
interface SlashSchemaLike {
  readonly blockSpecs?: Readonly<Record<string, SlashBlockSpecLike | undefined>>
}

/** Read the schema capability view from an editor instance. */
function schemaOf(editor: unknown): SlashSchemaLike | undefined {
  if (typeof editor !== "object" || editor === null) return undefined
  const schema = (editor as { readonly schema?: unknown }).schema
  if (typeof schema !== "object" || schema === null) return undefined
  return schema as SlashSchemaLike
}

/**
 * BlockNote block type one slash row inserts.
 * @param key - slash row key.
 * @returns the block type name; keys with no rename map to themselves.
 */
export function slashTargetBlockType(key: string): string {
  return SLASH_BLOCK_TYPES[key] ?? key
}

/**
 * Build the custom callout row: BlockNote's default row list has no callout
 * block (it ships no such spec), so the schema-registered callout spec is
 * surfaced here with the same row shape as the default rows.
 * @param editor - current BlockNote editor.
 * @returns the callout suggestion row.
 */
function calloutSlashItem(editor: unknown): SlashMenuItem {
  const labels = calloutLabelsOf(editor)
  return {
    key: "callout",
    title: labels.title,
    subtext: labels.subtext,
    aliases: [...labels.aliases],
    onItemClick: () => {
      insertOrUpdateBlockForSlashMenu(editor as never, { type: "callout" } as never)
    },
  }
}

/** Slash row key → reference block kind for the custom reference rows. */
const REFERENCE_SLASH_ROWS: Readonly<Record<string, ReferenceKind>> = {
  issue_ref: "issueRef",
  doc_ref: "docRef",
}

/**
 * Build one custom reference row: BlockNote's default row list ships neither
 * `issueRef` nor `docRef`, so the schema-registered custom specs get rows here
 * with the same shape as the default rows.
 * @param editor - current BlockNote editor.
 * @param kind - `"issueRef"` or `"docRef"`.
 * @returns the reference suggestion row.
 */
function referenceSlashItem(editor: unknown, kind: ReferenceKind): SlashMenuItem {
  const labels = referenceLabelsOf(editor, kind)
  const key = kind === "issueRef" ? "issue_ref" : "doc_ref"
  return {
    key,
    title: labels.title,
    subtext: labels.subtext,
    aliases: [...labels.aliases],
    onItemClick: () => {
      insertOrUpdateBlockForSlashMenu(editor as never, { type: kind } as never)
    },
  }
}

/** Heading level a slash row inserts, when the row is a heading. */
function headingLevelOf(key: string): number | undefined {
  if (key === "heading") return 1
  if (key.startsWith("heading_")) {
    const level = Number(key.slice("heading_".length))
    if (Number.isInteger(level) && level >= 2 && level <= 6) return level
  }
  return undefined
}

/** Whether the current schema can insert the block a slash row targets. */
function slashKeySupported(schema: SlashSchemaLike | undefined, key: string): boolean {
  const specs = schema?.blockSpecs
  if (specs === undefined) return false
  const type = slashTargetBlockType(key)
  const spec = specs[type]
  if (spec === undefined) return false
  const level = headingLevelOf(key)
  if (level === undefined) return true
  const values = spec.config?.propSchema?.["level"]?.values
  return values === undefined || values.includes(level)
}

/**
 * Override the built-in toggle row's display copy with Matter's localized
 * labels (BlockNote's default row inserts `toggleListItem` already, so only the
 * title/subtext/aliases are replaced when the schema supports it).
 * @param editor - current BlockNote editor.
 * @param item - the default toggle row, when present.
 * @returns the toggle row with localized copy.
 */
function localizedToggleItem(editor: unknown, item: SlashMenuItem | undefined): SlashMenuItem {
  const labels = toggleLabelsOf(editor)
  const base: SlashMenuItem = item ?? {
    key: "toggle_list",
    title: labels.title,
    onItemClick: () => { insertOrUpdateBlockForSlashMenu(editor as never, { type: "toggleListItem" } as never) },
  }
  if (labels.title === "") return base
  return {
    ...base,
    title: labels.title,
    ...(labels.subtext === "" ? {} : { subtext: labels.subtext }),
    ...(labels.aliases.length === 0 ? {} : { aliases: [...labels.aliases] }),
  }
}

/**
 * Build the filtered slash rows for one query.
 * @param editor - current BlockNote editor.
 * @param query - text typed after `/`.
 * @returns filtered rows in display order.
 */
export function slashItemsFor(editor: unknown, query: string, commands: readonly MatterSlashCommand[]): SlashMenuItem[] {
  const schema = schemaOf(editor)
  const raw = getDefaultReactSlashMenuItems(editor as never) as unknown as SlashMenuItem[]
  const supported = raw.filter((item) => slashKeySupported(schema, item.key))
  const byKey = new Map(supported.map((item) => [item.key, item]))
  if (!byKey.has("callout") && slashKeySupported(schema, "callout")) {
    const calloutItem = calloutSlashItem(editor)
    byKey.set(calloutItem.key, calloutItem)
    supported.push(calloutItem)
  }
  for (const [key, kind] of Object.entries(REFERENCE_SLASH_ROWS)) {
    if (byKey.has(key) || !slashKeySupported(schema, key)) continue
    const item = referenceSlashItem(editor, kind)
    byKey.set(item.key, item)
    supported.push(item)
  }
  if (slashKeySupported(schema, "toggle_list")) {
    const toggleItem = localizedToggleItem(editor, byKey.get("toggle_list"))
    byKey.set(toggleItem.key, toggleItem)
    if (!supported.some((item) => item.key === toggleItem.key)) supported.push(toggleItem)
  }
  const ordered: SlashMenuItem[] = []
  const placed = new Set<string>()
  for (const entry of SLASH_ORDER) {
    const item = byKey.get(entry.key)
    if (item === undefined) continue
    placed.add(entry.key)
    ordered.push({
      ...item,
      icon: SLASH_ICONS[entry.key] ?? item.icon,
      badge: entry.hint === "" ? undefined : entry.hint,
      group: entry.group,
    })
  }
  for (const item of supported) {
    if (placed.has(item.key)) continue
    placed.add(item.key)
    ordered.push({
      ...item,
      icon: SLASH_ICONS[item.key] ?? item.icon,
      group: "block",
    })
  }
  const custom: SlashMenuItem[] = commands.map((command) => ({
    key: command.key,
    title: command.title,
    ...(command.aliases === undefined ? {} : { aliases: [...command.aliases] }),
    group: "command",
    icon: command.icon,
    onItemClick: () => { command.onItemClick() },
  }) as SlashMenuItem)
  return filterSuggestionItems([...ordered, ...custom], query) as SlashMenuItem[]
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
export interface MatterSlashMenuControllerProps {
  /** Extra action rows appended after the formatting blocks. */
  readonly commands?: readonly MatterSlashCommand[]
}

const NO_COMMANDS: readonly MatterSlashCommand[] = []

export const MatterSlashMenuController: FC<MatterSlashMenuControllerProps> = ({ commands = NO_COMMANDS }) => {
  const editor = useBlockNoteEditor()
  const getItems = useCallback(
    (query: string) => Promise.resolve(slashItemsFor(editor, query, commands)),
    [editor, commands],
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
