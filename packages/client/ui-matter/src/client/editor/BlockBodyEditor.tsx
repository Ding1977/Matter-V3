/**
 * 通用受控正文块编辑器：把 `@matter/blocks` 的 9 种正文块与 table、callout、toggle、issueRef、docRef 接入 BlockNote。
 *
 * 只依赖 `@blocknote/*`、`@matter/blocks`、React 与编辑器本地映射/样式/词典，
 * 不依赖 `@deepseek-ai/*` 私有模块或 ui-matter 的 issue 领域 contract，供
 * `@matter/ui-matter/editor` 子路径直接复用（Matter 详情页与独立插件共用同一套
 * 编辑器内核、块映射与主题桥接）。
 *
 * BlockNote 只拥有可编辑正文子集（段落、标题、列表、待办、引用、分割线、代码、图片、表格、提示块、折叠块、工单引用、文档引用）。调用方可用
 * {@link isEditableHostBlocks} 判断（递归检查 toggle children）；组件入口也会自行判断，遇到
 * mermaid 等不可编辑块（含 toggle 内的不可编辑子块）时降级为 {@link ReadonlyHostBlocks}
 * 只读呈现，不抛错也不覆盖原文。
 *
 * @module @matter/ui-matter/client/editor/BlockBodyEditor
 */

import { createElement, useCallback, useEffect, useMemo, useRef, type ReactNode } from "react"
import { BlockNoteView } from "@blocknote/mantine"
import { FormattingToolbarController, SideMenuController } from "@blocknote/react"
import type { Block } from "@matter/blocks"
import { AnnotationProvider } from "./annotation.tsx"
import { BlockSideMenu } from "./BlockSideMenu.tsx"
import { CompactFormattingToolbar } from "./CompactFormattingToolbar.tsx"
import { MatterSlashMenuController } from "./slash-menu.tsx"
import { bootBodyEditor, readBodyEditor } from "./editor.ts"
import { installEditorStyles } from "./editor-styles.ts"
import { hostBlocksToOur, isEditableHostBlocks, ourBlocksToHost } from "./host-bridge.ts"
import { ReadonlyHostBlocks } from "./ReadonlyHostBlocks.tsx"
import { useDocumentTheme } from "./document-theme.ts"
import { zh } from "./zh-locale.ts"
import { en as enDictionary } from "./en-locale.ts"
import type { OurABlock } from "./contract/types.ts"
import { canonicalTableRows, ourBlockToBn } from "./mapping/blocks.ts"
import type { BnEditor, BnPartialBlock } from "./mapping/schema.ts"
import css from "./body-editor.module.css"

/** Props for {@link BlockBodyEditor}. */
export interface BlockBodyEditorProps {
  /** Host block tree (editable block subset only; see {@link isEditableHostBlocks}). */
  readonly blocks: readonly Block[]
  /** Called with the updated host block tree after an edit. */
  readonly onChange: (blocks: readonly Block[]) => void
  /** BlockNote UI dictionary locale. Defaults to `"zh"`. */
  readonly locale?: "zh" | "en"
  /** Whether the editor accepts input. Defaults to `true`. */
  readonly editable?: boolean
  /** Container id, when a caller needs to label or address the editor shell. */
  readonly id?: string
  /** Extra class applied to the editor shell. */
  readonly className?: string
  /** Accessible name for the editor group. */
  readonly ariaLabel?: string
  /** Called when focus leaves the editor shell. */
  readonly onBlur?: () => void
  /** Optional host context included in prompts sent to the Conversation window. */
  readonly annotationContext?: string
}

/** True for an empty tree or a single empty paragraph (an empty editor document). */
function isBlankHostBlocks(blocks: readonly Block[]): boolean {
  if (blocks.length === 0) return true
  if (blocks.length !== 1) return false
  const block = blocks[0]
  return block !== undefined && block.type === "paragraph" && block.inline.every((node) => node.type === "text" && node.text === "")
}

/** True for an empty or single empty-paragraph editor-side block list. */
function isBlankOurBlocks(blocks: readonly OurABlock[]): boolean {
  if (blocks.length === 0) return true
  if (blocks.length !== 1) return false
  const block = blocks[0]
  return block !== undefined && block.type === "paragraph" && block.rich.every((run) => run.text === "")
}

/** Stable content key for an editor-side block list, ignoring rev and read-back defaults. */
function ourContentKey(blocks: readonly OurABlock[]): string {
  if (isBlankOurBlocks(blocks)) return "[]"
  return JSON.stringify(blocks.map((block) => normalizeOurBlock(block)))
}

/** Normalize one editor block before comparison. */
function normalizeOurBlock(block: OurABlock): unknown {
  switch (block.type) {
    case "paragraph":
    case "quote":
      return { id: block.id, type: block.type, rich: normalizeRich(block.rich) }
    case "heading":
      return { id: block.id, type: "heading", level: block.level, rich: normalizeRich(block.rich) }
    case "todo":
      return { id: block.id, type: "todo", checked: block.checked, rich: normalizeRich(block.rich) }
    case "bulletList":
      return { id: block.id, type: "bulletList", items: block.items.map(normalizeRich) }
    case "orderedList":
      return {
        id: block.id,
        type: "orderedList",
        ...(block.start === undefined ? {} : { start: block.start }),
        items: block.items.map(normalizeRich),
      }
    case "divider":
      return { id: block.id, type: "divider" }
    case "code": {
      const language = block.language === undefined || block.language === "text" ? undefined : block.language
      return { id: block.id, type: "code", code: block.code, ...(language === undefined ? {} : { language }) }
    }
    case "image": {
      const caption = block.caption === undefined || block.caption === "" ? undefined : block.caption
      return { id: block.id, type: "image", url: block.url, ...(caption === undefined ? {} : { caption }) }
    }
    case "table":
      return { id: block.id, type: "table", rows: canonicalTableRows(block.rows) }
    case "callout":
      return {
        id: block.id,
        type: "callout",
        rich: normalizeRich(block.rich),
        ...(block.tone === undefined ? {} : { tone: block.tone }),
      }
    case "toggle":
      return { id: block.id, type: "toggle", title: block.title, children: block.children.map(normalizeOurBlock) }
    case "issueRef":
    case "docRef":
      return {
        id: block.id,
        type: block.type,
        ref: block.ref,
        ...(block.preview === undefined ? {} : { preview: block.preview }),
      }
  }
}


/** Normalize rich runs: sort marks (order does not change rendering) and drop empties. */
function normalizeRich(rich: readonly { readonly text: string; readonly marks: readonly unknown[] }[]): unknown {
  return rich
    .filter((run) => run.text !== "")
    .map((run) => ({
      text: run.text,
      marks: run.marks
        .map((mark) => JSON.stringify(mark))
        .sort(),
    }))
}

/** Stable content key for a host block list, ignoring rev and default read-back fields. */
function hostContentKey(blocks: readonly Block[]): string {
  if (isBlankHostBlocks(blocks)) return "[]"
  return JSON.stringify(blocks.map((block) => normalizeHostBlock(block)))
}

/** Normalize one host block for comparison. */
function normalizeHostBlock(block: Block): unknown {
  const copy: Record<string, unknown> = { ...(block as unknown as Record<string, unknown>) }
  delete copy.rev
  if (copy.type === "code" && (copy.language === "text" || copy.language === "")) delete copy.language
  if (copy.type === "image" && copy.caption === "") delete copy.caption
  if (Array.isArray(copy.inline)) copy.inline = normalizeHostInline(copy.inline as readonly HostInline[])
  const items: unknown = copy.items
  if (Array.isArray(items)) {
    copy.items = (items as readonly (readonly HostInline[])[]).map((item) => normalizeHostInline(item))
  }
  if (copy.type === "table" && Array.isArray(copy.rows)) copy.rows = canonicalTableRows(copy.rows as readonly (readonly string[])[])
  if (copy.type === "toggle" && Array.isArray(copy.children)) {
    copy.children = (copy.children as readonly Block[]).map(normalizeHostBlock)
  }
  return copy
}

type HostInline = Record<string, unknown>

/** Normalize inline nodes so mark ordering never counts as a content change. */
function normalizeHostInline(nodes: readonly HostInline[]): unknown {
  return nodes.map((node) => {
    if (node.type === "text") {
      const marks = Array.isArray(node.marks) ? [...node.marks].map((mark) => JSON.stringify(mark)).sort() : []
      return { type: "text", text: node.text, marks }
    }
    if (node.type === "link" && Array.isArray(node.children)) {
      return { type: "link", href: node.href, children: normalizeHostInline(node.children as readonly HostInline[]) }
    }
    return node
  })
}

/** Convert parsed host blocks to the initial editor document, keeping one empty paragraph for empty trees. */
function toBnBlocks(blocks: readonly Block[]): BnPartialBlock[] {
  const converted = hostBlocksToOur(blocks).flatMap(ourBlockToBn)
  return converted.length === 0 ? [{ type: "paragraph", content: [] }] : converted
}

/**
 * Render a controlled Matter prose block editor, or its read-only fallback when
 * the host blocks leave the editable prose subset.
 * @param props - host blocks, change callback, locale and optional shell attributes.
 * @returns the editor shell element or the read-only block group.
 */
export function BlockBodyEditor(props: BlockBodyEditorProps): ReactNode {
  if (!isEditableHostBlocks(props.blocks)) {
    return (
      <ReadonlyHostBlocks
        blocks={props.blocks}
        {...(props.ariaLabel === undefined ? {} : { ariaLabel: props.ariaLabel })}
        {...(props.className === undefined ? {} : { className: props.className })}
      />
    )
  }
  return <EditableBlockBodyEditor {...props} />
}

/** Controlled prose editor; callers only reach this for editable host blocks. */
function EditableBlockBodyEditor(props: BlockBodyEditorProps): ReactNode {
  const {
    blocks,
    onChange,
    locale = "zh",
    editable = true,
    id,
    className,
    ariaLabel,
    onBlur,
    annotationContext,
  } = props

  useEffect(() => installEditorStyles(), [])

  const theme = useDocumentTheme()
  const blocksRef = useRef(blocks)
  blocksRef.current = blocks
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  // 词典在创建时固定，窗口生命周期内只保留一个编辑器实例；调用方切换
  // locale 时用 `key` 重新挂载组件，不重建遗留实例。
  const initialDictionary = useRef(locale === "en" ? enDictionary : zh)
  const editor = useMemo(() => {
    return bootBodyEditor(hostBlocksToOur(blocksRef.current), initialDictionary.current as unknown as Record<string, unknown>)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []) as BnEditor

  const previousHostRef = useRef<readonly Block[]>(blocks)
  const lastKnownHostKeyRef = useRef(hostContentKey(blocks))
  const lastKnownOurKeyRef = useRef(ourContentKey(hostBlocksToOur(blocks)))

  useEffect(() => {
    // Realign the comparison baseline with the content the editor was booted from.
    previousHostRef.current = blocksRef.current
    lastKnownHostKeyRef.current = hostContentKey(blocksRef.current)
    lastKnownOurKeyRef.current = ourContentKey(hostBlocksToOur(blocksRef.current))
  }, [editor])

  const handleChange = useCallback((): void => {
    const our = readBodyEditor(editor)
    const ourKey = ourContentKey(our)
    if (ourKey === lastKnownOurKeyRef.current) return
    const host = ourBlocksToHost(our, previousHostRef.current)
    const hostKey = hostContentKey(host)
    if (hostKey === lastKnownHostKeyRef.current) {
      lastKnownOurKeyRef.current = ourKey
      previousHostRef.current = host
      return
    }
    previousHostRef.current = host
    lastKnownHostKeyRef.current = hostKey
    lastKnownOurKeyRef.current = ourKey
    onChangeRef.current(host)
  }, [editor])

  useEffect(() => {
    const nextKey = hostContentKey(blocks)
    if (nextKey === lastKnownHostKeyRef.current) return
    if (!isEditableHostBlocks(blocks)) return
    previousHostRef.current = blocks
    lastKnownHostKeyRef.current = nextKey
    editor.replaceBlocks(editor.document, toBnBlocks(blocks) as never)
    lastKnownOurKeyRef.current = ourContentKey(readBodyEditor(editor))
  }, [editor, blocks])

  const handleBlur = useCallback((event: { readonly currentTarget: EventTarget & HTMLDivElement; readonly relatedTarget: EventTarget | null }): void => {
    const next = event.relatedTarget
    if (next instanceof Node && event.currentTarget.contains(next)) return
    onBlur?.()
  }, [onBlur])

  // BlockNote's Mantine view carries deeply inferred schema generics; keep the
  // rendering boundary loosely typed like the official shared view factory.
  const viewProps: any = {
    editor,
    editable,
    theme,
    sideMenu: false,
    formattingToolbar: false,
    slashMenu: false,
    onChange: () => { handleChange() },
  }

  const shellClass = className === undefined ? css.editorShell : `${css.editorShell} ${className}`
  return (
    <div
      id={id}
      className={shellClass}
      data-matter-body-editor="block"
      data-matter-editor-readonly={editable ? undefined : "true"}
      role="group"
      aria-label={ariaLabel}
      aria-disabled={editable ? undefined : true}
      onBlur={handleBlur}
    >
      {createElement(
        AnnotationProvider,
        {
          editor,
          ...(id === undefined ? {} : { storageKey: `matter.ui-matter.annotations.${id}` }),
          ...(annotationContext === undefined ? {} : { contextLabel: annotationContext }),
        },
        createElement(
          BlockNoteView,
          viewProps,
          createElement(FormattingToolbarController, {
            formattingToolbar: CompactFormattingToolbar,
          }),
          createElement(SideMenuController, { sideMenu: BlockSideMenu as never }),
          createElement(MatterSlashMenuController, {}),
        ),
      )}
    </div>
  )
}
