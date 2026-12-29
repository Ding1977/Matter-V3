/**
 * Lightweight floating formatting toolbar for narrow right-sidebar widths.
 * Linear-like grouping with DSH tokens: text style + list menus, core inline
 * marks, color/highlight, link, and a more menu for secondary styles/blocks.
 *
 * @module @matter/ui-matter/client/editor/CompactFormattingToolbar
 */

import {
  FormattingToolbar,
  useBlockNoteEditor,
  useComponentsContext,
  useEditorState,
  usePortalElement,
} from "@blocknote/react"
import {
  Bold,
  ChevronDown,
  Code2,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Italic,
  Link,
  List,
  ListOrdered,
  ListTodo,
  MessageSquareQuote,
  ListCollapse,
  MessageSquareWarning,
  MoreHorizontal,
  Palette,
  Strikethrough,
  Text,
  Ticket,
  Underline,
} from "lucide-react"
import type { ReactElement, ReactNode } from "react"
import { AnnotationButton } from "./annotation.tsx"
import type { ReferenceKind } from "./contract/blocks.ts"
import { calloutLabelsOf, plainTextHintOf, referenceLabelsOf, toggleLabelsOf } from "./editor-labels.ts"
import { selectionIsPlainTextOnly } from "./plain-text-guard.ts"
import css from "./formatting-toolbar.module.css"

/** Dictionary fields this toolbar reads. */
interface ToolbarDictionary {
  readonly slash_menu: Readonly<Record<string, { readonly title: string }>>
  readonly formatting_toolbar: {
    readonly bold: { readonly tooltip: string }
    readonly italic: { readonly tooltip: string }
    readonly code: { readonly tooltip: string }
    readonly underline: { readonly tooltip: string }
    readonly strike: { readonly tooltip: string }
    readonly text_style: { readonly label: string; readonly tooltip: string }
    readonly list: { readonly tooltip: string }
    readonly more: { readonly tooltip: string }
    readonly comment: { readonly tooltip: string }
    readonly colors?: { readonly tooltip: string }
    readonly link?: { readonly tooltip: string }
  }
  readonly color_picker?: { readonly colors?: Readonly<Record<string, string>>; readonly text_title?: string }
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

/** Reason shown next to the toolbar while inline marks are disabled in table cells / toggle titles. */
function PlainTextHint(): ReactElement | null {
  const editor = useBlockNoteEditor()
  const plainOnly = useEditorState({
    editor,
    selector: ({ editor }) => selectionIsPlainTextOnly(editor as never),
  })
  if (plainOnly !== true) return null
  return <span className={css.plainOnlyHint} data-plain-text-only-hint="">{plainTextHintOf(editor)}</span>
}

/**
 * Render one inline-mark button that is disabled inside table cells and toggle
 * titles (the host keeps only plain text there, so the mark would be dropped
 * on save). Outside those blocks it toggles the basic text style as usual.
 */
function InlineMarkButton(props: { readonly style: "bold" | "italic" | "code" }): ReactElement | null {
  const editor = useBlockNoteEditor()
  const Components = useComponentsContext()!
  const dictionary = editor.dictionary as unknown as ToolbarDictionary
  const state = useEditorState({
    editor,
    selector: ({ editor }) => {
      if (!editor.isEditable) return undefined
      const blocks = editor.getSelection()?.blocks || [editor.getTextCursorPosition().block]
      if (!blocks.find((block) => block.content !== undefined)) return undefined
      return {
        active: props.style in editor.getActiveStyles(),
        plainOnly: selectionIsPlainTextOnly(editor as never),
      }
    },
  })
  if (state === undefined) return null
  const tooltip = dictionary.formatting_toolbar[props.style]?.tooltip ?? ""
  const icon = props.style === "bold"
    ? <Bold size={16} strokeWidth={1.5} aria-hidden="true" />
    : props.style === "italic"
      ? <Italic size={16} strokeWidth={1.5} aria-hidden="true" />
      : <Code2 size={16} strokeWidth={1.5} aria-hidden="true" />
  return (
    <Components.FormattingToolbar.Button
      className="bn-button"
      data-test={props.style}
      label={state.plainOnly ? plainTextHintOf(editor) : tooltip}
      mainTooltip={state.plainOnly ? plainTextHintOf(editor) : tooltip}
      icon={icon}
      isSelected={state.active}
      isDisabled={state.plainOnly}
      onClick={() => {
        if (state.plainOnly) return
        editor.focus()
        editor.toggleStyles({ [props.style]: true })
      }}
    />
  )
}

/** Colour picker trigger: disabled inside plain-text-only blocks. */
function ColorButton(): ReactElement | null {
  const editor = useBlockNoteEditor()
  const Components = useComponentsContext()!
  const portalElement = usePortalElement()
  const dictionary = editor.dictionary as unknown as ToolbarDictionary
  const state = useEditorState({
    editor,
    selector: ({ editor }) => {
      if (!editor.isEditable) return undefined
      if (!("textColor" in editor.schema.styleSchema)) return undefined
      const blocks = editor.getSelection()?.blocks || [editor.getTextCursorPosition().block]
      if (!blocks.find((block) => block.content !== undefined)) return undefined
      return {
        plainOnly: selectionIsPlainTextOnly(editor as never),
        color: editor.getActiveStyles().textColor || "default",
      }
    },
  })
  if (state === undefined) return null
  if (state.plainOnly) {
    return (
      <Components.FormattingToolbar.Button
        className="bn-button"
        data-test="colors"
        label={plainTextHintOf(editor)}
        mainTooltip={plainTextHintOf(editor)}
        icon={<Palette size={16} strokeWidth={1.5} aria-hidden="true" />}
        isDisabled
      />
    )
  }
  const colors = editor.dictionary as unknown as {
    readonly color_picker?: { readonly colors?: Readonly<Record<string, string>>; readonly text_title?: string }
  }
  const names = colors.color_picker?.colors ?? {}
  const paletteOrder = ["default", "gray", "brown", "red", "orange", "yellow", "green", "blue", "purple", "pink"]
  return (
    <Components.Generic.Menu.Root portalElement={portalElement} position="bottom">
      <Components.Generic.Menu.Trigger>
        <Components.FormattingToolbar.Button
          className="bn-button"
          label={dictionary.formatting_toolbar.colors?.tooltip ?? ""}
          mainTooltip={dictionary.formatting_toolbar.colors?.tooltip ?? ""}
          icon={<Palette size={16} strokeWidth={1.5} aria-hidden="true" />}
        />
      </Components.Generic.Menu.Trigger>
      <Components.Generic.Menu.Dropdown className={css.menu}>
        {paletteOrder.map((name) => (
          <Components.Generic.Menu.Item
            key={name}
            className={css.item}
            checked={state.color === name}
            onClick={() => {
              editor.focus()
              if (name === "default") editor.removeStyles({ textColor: name } as never)
              else editor.addStyles({ textColor: name } as never)
            }}
          >
            {names[name] ?? name}
          </Components.Generic.Menu.Item>
        ))}
      </Components.Generic.Menu.Dropdown>
    </Components.Generic.Menu.Root>
  )
}

/** Link button: disabled inside plain-text-only blocks (the host keeps plain text). */
function LinkButton(): ReactElement | null {
  const editor = useBlockNoteEditor()
  const Components = useComponentsContext()!
  const dictionary = editor.dictionary as unknown as ToolbarDictionary
  const state = useEditorState({
    editor,
    selector: ({ editor }) => {
      if (!editor.isEditable) return undefined
      if (!("link" in editor.schema.inlineContentSchema)) return undefined
      const selection = editor.prosemirrorState.selection
      if (selection.empty) return undefined
      const blocks = editor.getSelection()?.blocks || [editor.getTextCursorPosition().block]
      if (!blocks.find((block) => block.content !== undefined)) return undefined
      return { plainOnly: selectionIsPlainTextOnly(editor as never) }
    },
  })
  if (state === undefined) return null
  const label = state.plainOnly
    ? plainTextHintOf(editor)
    : dictionary.formatting_toolbar.link?.tooltip ?? ""
  return (
    <Components.FormattingToolbar.Button
      className="bn-button"
      data-test="createLink"
      label={label}
      mainTooltip={label}
      icon={<Link size={16} strokeWidth={1.5} aria-hidden="true" />}
      isDisabled={state.plainOnly}
      onClick={() => {
        if (state.plainOnly) return
        const url = window.prompt(dictionary.formatting_toolbar.link?.tooltip ?? "", "https://")
        if (url === null) return
        const view = editor.prosemirrorView
        const linkType = editor.pmSchema.marks.link
        if (linkType === undefined) return
        const { from, to } = view.state.selection
        editor.prosemirrorView.dispatch(view.state.tr.addMark(from, to, linkType.create({ href: url })))
      }}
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
      <InlineMarkButton style="bold" />
      <InlineMarkButton style="italic" />
      <InlineMarkButton style="code" />
      <ColorButton />
      <LinkButton />
      <MoreMenu />
      <AnnotationButton />
      <PlainTextHint />
    </FormattingToolbar>
  )
}
