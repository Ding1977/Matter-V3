/**
 * Lightweight floating formatting toolbar for narrow right-sidebar widths.
 * Linear-like grouping with DSH tokens: text style + list menus, core inline
 * marks, color/highlight, link, and a more menu for secondary styles/blocks.
 *
 * @module @matter/ui-matter/client/editor/CompactFormattingToolbar
 */

import {
  BasicTextStyleButton,
  ColorStyleButton,
  CreateLinkButton,
  FormattingToolbar,
  useBlockNoteEditor,
  useComponentsContext,
  useEditorState,
  usePortalElement,
} from "@blocknote/react"
import {
  ChevronDown,
  Code2,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  List,
  ListOrdered,
  ListTodo,
  MessageSquareQuote,
  ListCollapse,
  MessageSquareWarning,
  MoreHorizontal,
  Strikethrough,
  Text,
  Ticket,
  Underline,
} from "lucide-react"
import type { ReactElement, ReactNode } from "react"
import { AnnotationButton } from "./annotation.tsx"
import type { ReferenceKind } from "./contract/blocks.ts"
import { calloutLabelsOf, referenceLabelsOf, toggleLabelsOf } from "./editor-labels.ts"
import css from "./formatting-toolbar.module.css"

/** Dictionary fields this toolbar reads. */
interface ToolbarDictionary {
  readonly slash_menu: Readonly<Record<string, { readonly title: string }>>
  readonly formatting_toolbar: {
    readonly underline: { readonly tooltip: string }
    readonly strike: { readonly tooltip: string }
    readonly text_style: { readonly label: string; readonly tooltip: string }
    readonly list: { readonly tooltip: string }
    readonly more: { readonly tooltip: string }
    readonly comment: { readonly tooltip: string }
  }
}

/** One selected block shape needed for active-state checks. */
interface SelectedBlock {
  readonly type: string
  readonly props: Readonly<Record<string, unknown>>
}

/** Shared menu item definition. */
interface MenuChoice {
  readonly key: string
  readonly label: string
  readonly icon?: ReactNode
  readonly checked?: boolean
  readonly run: () => void
}

/**
 * Render one menu icon inside the menu row.
 * @param icon - icon node.
 * @returns the icon wrapper.
 */
function menuIcon(icon: ReactNode): ReactNode {
  return <span className={css.itemIcon} aria-hidden="true">{icon}</span>
}

/**
 * Render the shared portaled menu shell.
 * @param props - accessible label, trigger icon and rows.
 * @returns the menu element.
 */
function ToolbarMenu(props: {
  readonly label: string
  readonly icon: ReactNode
  readonly choices: readonly MenuChoice[]
  readonly separatorAfter?: number
}): ReactElement {
  const Components = useComponentsContext()!
  const portalElement = usePortalElement()
  return (
    <Components.Generic.Menu.Root portalElement={portalElement} position="bottom">
      <Components.Generic.Menu.Trigger>
        <Components.FormattingToolbar.Button
          className="bn-button"
          label={props.label}
          mainTooltip={props.label}
          icon={props.icon}
        />
      </Components.Generic.Menu.Trigger>
      <Components.Generic.Menu.Dropdown className={css.menu}>
        {props.choices.flatMap((choice, index) => {
          const row = (
            <Components.Generic.Menu.Item
              key={choice.key}
              className={css.item}
              icon={choice.icon === undefined ? undefined : menuIcon(choice.icon)}
              checked={choice.checked}
              onClick={choice.run}
            >
              {choice.label}
            </Components.Generic.Menu.Item>
          )
          if (props.separatorAfter === index) {
            return [row, <Components.Generic.Menu.Divider key={`sep:${choice.key}`} className={css.separator} />]
          }
          return [row]
        })}
      </Components.Generic.Menu.Dropdown>
    </Components.Generic.Menu.Root>
  )
}

/** `Aa` text style dropdown (paragraph + headings 1–6). */
function TextStyleMenu(): ReactElement {
  const editor = useBlockNoteEditor()
  const dictionary = editor.dictionary as unknown as ToolbarDictionary
  const selected = useEditorState({
    editor,
    selector: ({ editor }) =>
      (editor.getSelection()?.blocks || [editor.getTextCursorPosition().block]) as unknown as readonly SelectedBlock[],
  })
  const first = selected[0]
  const apply = (type: string, props?: Record<string, unknown>): void => {
    editor.focus()
    editor.transact(() => {
      for (const block of selected) {
        editor.updateBlock(block as never, { type, ...(props === undefined ? {} : { props }) } as never)
      }
    })
  }
  const slash = dictionary.slash_menu
  const choices: MenuChoice[] = [
    {
      key: "paragraph",
      label: slash.paragraph?.title ?? "",
      icon: <Text size={16} strokeWidth={1.5} aria-hidden="true" />,
      checked: first?.type === "paragraph",
      run: () => { apply("paragraph") },
    },
    {
      key: "heading",
      label: slash.heading?.title ?? "",
      icon: <Heading1 size={16} strokeWidth={1.5} aria-hidden="true" />,
      checked: first?.type === "heading" && first.props.level === 1,
      run: () => { apply("heading", { level: 1 }) },
    },
    {
      key: "heading_2",
      label: slash.heading_2?.title ?? "",
      icon: <Heading2 size={16} strokeWidth={1.5} aria-hidden="true" />,
      checked: first?.type === "heading" && first.props.level === 2,
      run: () => { apply("heading", { level: 2 }) },
    },
    {
      key: "heading_3",
      label: slash.heading_3?.title ?? "",
      icon: <Heading3 size={16} strokeWidth={1.5} aria-hidden="true" />,
      checked: first?.type === "heading" && first.props.level === 3,
      run: () => { apply("heading", { level: 3 }) },
    },
    {
      key: "heading_4",
      label: slash.heading_4?.title ?? "",
      icon: <Heading4 size={16} strokeWidth={1.5} aria-hidden="true" />,
      checked: first?.type === "heading" && first.props.level === 4,
      run: () => { apply("heading", { level: 4 }) },
    },
    {
      key: "heading_5",
      label: slash.heading_5?.title ?? "",
      icon: <Heading5 size={16} strokeWidth={1.5} aria-hidden="true" />,
      checked: first?.type === "heading" && first.props.level === 5,
      run: () => { apply("heading", { level: 5 }) },
    },
    {
      key: "heading_6",
      label: slash.heading_6?.title ?? "",
      icon: <Heading6 size={16} strokeWidth={1.5} aria-hidden="true" />,
      checked: first?.type === "heading" && first.props.level === 6,
      run: () => { apply("heading", { level: 6 }) },
    },
  ]
  return (
    <ToolbarMenu
      label={dictionary.formatting_toolbar.text_style.tooltip}
      icon={(
        <span className={css.triggerIcon}>
          <span className={css.aa}>{dictionary.formatting_toolbar.text_style.label}</span>
          <ChevronDown size={10} strokeWidth={1.8} aria-hidden="true" />
        </span>
      )}
      choices={choices}
    />
  )
}

/** List type dropdown (bulleted, numbered, checklist). */
function ListMenu(): ReactElement {
  const editor = useBlockNoteEditor()
  const dictionary = editor.dictionary as unknown as ToolbarDictionary
  const selected = useEditorState({
    editor,
    selector: ({ editor }) =>
      (editor.getSelection()?.blocks || [editor.getTextCursorPosition().block]) as unknown as readonly SelectedBlock[],
  })
  const first = selected[0]
  const apply = (type: string): void => {
    editor.focus()
    editor.transact(() => {
      for (const block of selected) {
        editor.updateBlock(block as never, { type } as never)
      }
    })
  }
  const slash = dictionary.slash_menu
  const choices: MenuChoice[] = [
    {
      key: "bullet_list",
      label: slash.bullet_list?.title ?? "",
      icon: <List size={16} strokeWidth={1.5} aria-hidden="true" />,
      checked: first?.type === "bulletListItem",
      run: () => { apply("bulletListItem") },
    },
    {
      key: "numbered_list",
      label: slash.numbered_list?.title ?? "",
      icon: <ListOrdered size={16} strokeWidth={1.5} aria-hidden="true" />,
      checked: first?.type === "numberedListItem",
      run: () => { apply("numberedListItem") },
    },
    {
      key: "check_list",
      label: slash.check_list?.title ?? "",
      icon: <ListTodo size={16} strokeWidth={1.5} aria-hidden="true" />,
      checked: first?.type === "checkListItem",
      run: () => { apply("checkListItem") },
    },
  ]
  return (
    <ToolbarMenu
      label={dictionary.formatting_toolbar.list.tooltip}
      icon={(
        <span className={css.triggerIcon}>
          <List size={16} strokeWidth={1.5} aria-hidden="true" />
          <ChevronDown size={10} strokeWidth={1.8} aria-hidden="true" />
        </span>
      )}
      choices={choices}
    />
  )
}

/** Overflow menu: secondary inline styles and block conversions. */
function MoreMenu(): ReactElement {
  const editor = useBlockNoteEditor()
  const dictionary = editor.dictionary as unknown as ToolbarDictionary
  const selected = useEditorState({
    editor,
    selector: ({ editor }) =>
      (editor.getSelection()?.blocks || [editor.getTextCursorPosition().block]) as unknown as readonly SelectedBlock[],
  })
  const activeStyles = useEditorState({
    editor,
    selector: ({ editor }) => editor.getActiveStyles() as Readonly<Record<string, unknown>>,
  })
  const first = selected[0]
  const toggle = (style: "underline" | "strike"): void => {
    editor.focus()
    editor.toggleStyles({ [style]: true } as never)
  }
  const applyBlock = (type: string): void => {
    editor.focus()
    editor.transact(() => {
      for (const block of selected) {
        editor.updateBlock(block as never, { type } as never)
      }
    })
  }
  // Toggle children live in the block tree, which a host paragraph cannot
  // carry: converting a toggle lifts its children to following siblings in
  // document order (a plain type update would leave them nested under the
  // paragraph in the editor even though the host read-back flattens them).
  // Other block types convert in place.
  const convertToggle = (): void => {
    editor.focus()
    const blocks = editor.getSelection()?.blocks || [editor.getTextCursorPosition().block]
    editor.transact(() => {
      for (const block of blocks) {
        if (block.type === "toggleListItem") {
          const live = editor.getBlock(block.id)
          if (live === undefined) continue
          editor.replaceBlocks([block.id], [
            { id: live.id, type: "paragraph", content: live.content } as never,
            ...(live.children as never[]),
          ])
        } else {
          editor.updateBlock(block as never, { type: "toggleListItem" } as never)
        }
      }
    })
  }
  // Reference blocks have no inline body, so unlike callout/toggle they cannot
  // be converted from the selected text block: the menu item inserts a fresh
  // reference block right after the selection (or the cursor block).
  const insertReference = (kind: ReferenceKind): void => {
    editor.focus()
    const anchor = selected.at(-1) ?? editor.getTextCursorPosition().block
    editor.insertBlocks([{ type: kind } as never], anchor as never, "after")
  }
  const slash = dictionary.slash_menu
  const choices: MenuChoice[] = [
    {
      key: "underline",
      label: dictionary.formatting_toolbar.underline.tooltip,
      icon: <Underline size={16} strokeWidth={1.5} aria-hidden="true" />,
      checked: activeStyles.underline === true,
      run: () => { toggle("underline") },
    },
    {
      key: "strike",
      label: dictionary.formatting_toolbar.strike.tooltip,
      icon: <Strikethrough size={16} strokeWidth={1.5} aria-hidden="true" />,
      checked: activeStyles.strike === true,
      run: () => { toggle("strike") },
    },
    {
      key: "quote",
      label: slash.quote?.title ?? "",
      icon: <MessageSquareQuote size={16} strokeWidth={1.5} aria-hidden="true" />,
      checked: first?.type === "quote",
      run: () => { applyBlock("quote") },
    },
    {
      key: "callout",
      label: calloutLabelsOf(editor).title,
      icon: <MessageSquareWarning size={16} strokeWidth={1.5} aria-hidden="true" />,
      checked: first?.type === "callout",
      run: () => { applyBlock(first?.type === "callout" ? "paragraph" : "callout") },
    },
    {
      key: "toggle_list",
      label: toggleLabelsOf(editor).title,
      icon: <ListCollapse size={16} strokeWidth={1.5} aria-hidden="true" />,
      checked: first?.type === "toggleListItem",
      run: () => { convertToggle() },
    },
    {
      key: "issue_ref",
      label: referenceLabelsOf(editor, "issueRef").title,
      icon: <Ticket size={16} strokeWidth={1.5} aria-hidden="true" />,
      checked: first?.type === "issueRef",
      run: () => { insertReference("issueRef") },
    },
    {
      key: "doc_ref",
      label: referenceLabelsOf(editor, "docRef").title,
      icon: <FileText size={16} strokeWidth={1.5} aria-hidden="true" />,
      checked: first?.type === "docRef",
      run: () => { insertReference("docRef") },
    },
    {
      key: "code_block",
      label: slash.code_block?.title ?? "",
      icon: <Code2 size={16} strokeWidth={1.5} aria-hidden="true" />,
      checked: first?.type === "codeBlock",
      run: () => { applyBlock("codeBlock") },
    },
  ]
  return (
    <ToolbarMenu
      label={dictionary.formatting_toolbar.more.tooltip}
      icon={<MoreHorizontal size={16} strokeWidth={1.5} aria-hidden="true" />}
      choices={choices}
      separatorAfter={1}
    />
  )
}

/**
 * Render the lightweight selection toolbar.
 * @returns the formatting toolbar element.
 */
export function CompactFormattingToolbar(): ReactElement {
  return (
    <FormattingToolbar>
      <TextStyleMenu />
      <ListMenu />
      <BasicTextStyleButton basicTextStyle="bold" />
      <BasicTextStyleButton basicTextStyle="italic" />
      <BasicTextStyleButton basicTextStyle="code" />
      <ColorStyleButton />
      <CreateLinkButton />
      <MoreMenu />
      <AnnotationButton />
    </FormattingToolbar>
  )
}
