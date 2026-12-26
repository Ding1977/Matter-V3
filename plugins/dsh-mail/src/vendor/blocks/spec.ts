/**
 * Block tree truth: the 28 block schemas, inline rich text, the group
 * vocabularies, and the runtime validators used at every durable boundary.
 *
 * `blocks_json` holds this tree; `md` is a projection recomputed from it. Leaf
 * blocks carry no `children` field, so a leaf that smuggles one fails validation
 * instead of being silently dropped. Containers are the only recursive shapes
 * and are typed inline, which is what breaks the self-reference cycle for the
 * type checker.
 *
 * @module @matter/blocks/spec
 */

import { z } from "zod"

/** Marks an inline run can carry. Underline and color do not survive Markdown. */
const markSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("bold") }),
  z.strictObject({ type: z.literal("italic") }),
  z.strictObject({ type: z.literal("underline") }),
  z.strictObject({ type: z.literal("strike") }),
  z.strictObject({ type: z.literal("code") }),
  z.strictObject({ type: z.literal("color"), value: z.string().min(1) }),
])

/** One inline mark. */
export type Mark = z.infer<typeof markSchema>

/** One inline node. Block-level nodes are not representable here. */
export type InlineNode =
  | { type: "text"; text: string; marks?: readonly Mark[] | undefined }
  | { type: "mention"; memberId: string; label: string }
  | { type: "link"; href: string; children: InlineNode[] }
  | { type: "code"; text: string }
  | { type: "hardBreak" }

/** Inline rich text: an ordered node list, never a bare string. */
export type RichText = InlineNode[]

const inlineNodeSchema: z.ZodType<InlineNode> = z.lazy(() => z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), text: z.string(), marks: z.array(markSchema).optional() }),
  z.strictObject({ type: z.literal("mention"), memberId: z.string().min(1), label: z.string().min(1) }),
  z.strictObject({ type: z.literal("link"), href: z.string().min(1), children: z.array(inlineNodeSchema) }),
  z.strictObject({ type: z.literal("code"), text: z.string() }),
  z.strictObject({ type: z.literal("hardBreak") }),
]))

/** Runtime validator for one inline node. */
export const InlineNodeSchema = inlineNodeSchema

/** Runtime validator for an inline node list. */
export const RichTextSchema = z.array(inlineNodeSchema)

/** Inline content, the shared field of every text-bearing block. */
const inline = RichTextSchema

/** Identity and version shared by every block. */
const base = <T extends string>(type: T) => ({
  id: z.string().min(1),
  rev: z.number().int().min(1),
  type: z.literal(type),
})

// A · basic prose blocks (leaves)
const paragraph = z.strictObject({ ...base("paragraph"), inline })
const heading = z.strictObject({ ...base("heading"), level: z.number().int().min(1).max(6), inline })
const bulletList = z.strictObject({ ...base("bulletList"), items: z.array(inline) })
const orderedList = z.strictObject({ ...base("orderedList"), items: z.array(inline), start: z.number().int().min(1).optional() })
const todo = z.strictObject({ ...base("todo"), checked: z.boolean(), inline })
const quote = z.strictObject({ ...base("quote"), inline })
const divider = z.strictObject({ ...base("divider") })
const code = z.strictObject({ ...base("code"), code: z.string(), language: z.string().min(1).optional() })
const image = z.strictObject({ ...base("image"), url: z.string().min(1), caption: z.string().optional() })

// B · product blocks
const issueRef = z.strictObject({ ...base("issueRef"), ref: z.string().min(1), preview: z.boolean().optional() })
const docRef = z.strictObject({ ...base("docRef"), ref: z.string().min(1), preview: z.boolean().optional() })
const mermaid = z.strictObject({ ...base("mermaid"), code: z.string(), caption: z.string().optional() })
const callout = z.strictObject({
  ...base("callout"),
  inline,
  tone: z.enum(["info", "warn", "success", "error"]).optional(),
})
const table = z.strictObject({ ...base("table"), rows: z.array(z.array(z.string())) })
const view = z.strictObject({
  ...base("view"),
  ref: z.string().min(1),
  kind: z.enum(["list", "table", "board"]).optional(),
})

// C · extended media and structure blocks
const video = z.strictObject({ ...base("video"), url: z.string().min(1), caption: z.string().optional() })
const audio = z.strictObject({ ...base("audio"), url: z.string().min(1), caption: z.string().optional() })
const pdf = z.strictObject({ ...base("pdf"), url: z.string().min(1), page: z.number().int().min(1).optional() })
const bookmark = z.strictObject({ ...base("bookmark"), url: z.string().min(1), caption: z.string().optional() })
const attachment = z.strictObject({
  ...base("attachment"),
  asset: z.string().min(1),
  name: z.string(),
  mime: z.string().min(1).optional(),
})
const math = z.strictObject({ ...base("math"), tex: z.string() })
const toc = z.strictObject({ ...base("toc") })
const breadcrumb = z.strictObject({ ...base("breadcrumb") })
const template = z.strictObject({ ...base("template"), ref: z.string().min(1), name: z.string().optional() })
const embed = z.strictObject({ ...base("embed"), url: z.string().min(1), html: z.string().optional() })

// Containers: the only recursive shapes.
const columns = z.strictObject({
  ...base("columns"),
  children: z.array(z.lazy((): z.ZodType<Block> => blockSchema)),
})
const toggle = z.strictObject({
  ...base("toggle"),
  title: z.string(),
  children: z.array(z.lazy((): z.ZodType<Block> => blockSchema)),
})
const syncedBlock = z.strictObject({
  ...base("syncedBlock"),
  ref: z.string().min(1),
  children: z.array(z.lazy((): z.ZodType<Block> => blockSchema)),
})

/** Paragraph block. */
export type ParagraphBlock = z.infer<typeof paragraph>
/** Heading block. */
export type HeadingBlock = z.infer<typeof heading>
/** Bullet list block. */
export type BulletListBlock = z.infer<typeof bulletList>
/** Ordered list block. */
export type OrderedListBlock = z.infer<typeof orderedList>
/** Todo block. */
export type TodoBlock = z.infer<typeof todo>
/** Quote block. */
export type QuoteBlock = z.infer<typeof quote>
/** Divider block. */
export type DividerBlock = z.infer<typeof divider>
/** Code block. */
export type CodeBlock = z.infer<typeof code>
/** Image block. */
export type ImageBlock = z.infer<typeof image>
/** Work-item reference block. */
export type IssueRefBlock = z.infer<typeof issueRef>
/** Document reference block. */
export type DocRefBlock = z.infer<typeof docRef>
/** Mermaid diagram block. */
export type MermaidBlock = z.infer<typeof mermaid>
/** Callout block. */
export type CalloutBlock = z.infer<typeof callout>
/** Table block. */
export type TableBlock = z.infer<typeof table>
/** Saved view block. */
export type ViewBlock = z.infer<typeof view>
/** Video block. */
export type VideoBlock = z.infer<typeof video>
/** Audio block. */
export type AudioBlock = z.infer<typeof audio>
/** PDF block. */
export type PdfBlock = z.infer<typeof pdf>
/** Bookmark block. */
export type BookmarkBlock = z.infer<typeof bookmark>
/** Attachment block. */
export type AttachmentBlock = z.infer<typeof attachment>
/** Math block. */
export type MathBlock = z.infer<typeof math>
/** Table-of-contents block. */
export type TocBlock = z.infer<typeof toc>
/** Breadcrumb block. */
export type BreadcrumbBlock = z.infer<typeof breadcrumb>
/** Template block. */
export type TemplateBlock = z.infer<typeof template>
/** Embed block. */
export type EmbedBlock = z.infer<typeof embed>
/** Columns container. */
export interface ColumnsBlock {
  readonly id: string
  readonly rev: number
  readonly type: "columns"
  readonly children: readonly Block[]
}
/** Toggle container. */
export interface ToggleBlock {
  readonly id: string
  readonly rev: number
  readonly type: "toggle"
  readonly title: string
  readonly children: readonly Block[]
}
/** Synced block container; carries the source block reference. */
export interface SyncedBlockBlock {
  readonly id: string
  readonly rev: number
  readonly type: "syncedBlock"
  readonly ref: string
  readonly children: readonly Block[]
}

/** A basic prose block. */
export type BasicBlock =
  | ParagraphBlock | HeadingBlock | BulletListBlock | OrderedListBlock
  | TodoBlock | QuoteBlock | DividerBlock | CodeBlock | ImageBlock

/** A product block. */
export type BusinessBlock =
  | IssueRefBlock | DocRefBlock | MermaidBlock | CalloutBlock | TableBlock | ViewBlock

/** An extended media or structure block. */
export type ExtendedBlock =
  | VideoBlock | AudioBlock | PdfBlock | BookmarkBlock | AttachmentBlock
  | MathBlock | TocBlock | BreadcrumbBlock | TemplateBlock | EmbedBlock

/** Any block in a document. */
export type Block = BasicBlock | BusinessBlock | ExtendedBlock | ColumnsBlock | ToggleBlock | SyncedBlockBlock

/** Any block's discriminant. */
export type BlockType = Block["type"]

/** Every block type, in group order. */
export const BLOCK_TYPES = [
  "paragraph", "heading", "bulletList", "orderedList", "todo", "quote", "divider", "code", "image",
  "issueRef", "docRef", "mermaid", "callout", "table", "view",
  "video", "audio", "pdf", "bookmark", "attachment", "columns", "math", "toc", "breadcrumb",
  "syncedBlock", "template", "embed", "toggle",
] as const satisfies readonly BlockType[]

/** Basic prose block types. */
export const BASIC_BLOCK_TYPES = [
  "paragraph", "heading", "bulletList", "orderedList", "todo", "quote", "divider", "code", "image",
] as const satisfies readonly BlockType[]

/** Product block types. */
export const BUSINESS_BLOCK_TYPES = [
  "issueRef", "docRef", "mermaid", "callout", "table", "view",
] as const satisfies readonly BlockType[]

/** Extended block types. */
export const EXTENDED_BLOCK_TYPES = [
  "video", "audio", "pdf", "bookmark", "attachment", "columns", "math", "toc", "breadcrumb",
  "syncedBlock", "template", "embed",
] as const satisfies readonly BlockType[]

/** Block types that may hold children. */
export const CONTAINER_TYPES = ["columns", "toggle", "syncedBlock"] as const

/** Block types that point at another entity. */
export const REFERENCE_TYPES = ["issueRef", "docRef", "view", "syncedBlock"] as const

/** Runtime validator for one block. */
export const blockSchema: z.ZodType<Block> = z.discriminatedUnion("type", [
  paragraph, heading, bulletList, orderedList, todo, quote, divider, code, image,
  issueRef, docRef, mermaid, callout, table, view,
  video, audio, pdf, bookmark, attachment, columns, math, toc, breadcrumb,
  syncedBlock, template, embed, toggle,
])

/** Runtime validator for a block array. */
export const BlockArraySchema = z.array(blockSchema)

/**
 * Validate one block.
 * @param value - untrusted value from storage, a request, or an import.
 * @returns the parsed block.
 * @throws ZodError when the value is not a block.
 */
export function parseBlock(value: unknown): Block {
  return blockSchema.parse(value)
}

/**
 * Validate a block array.
 * @param value - untrusted value from storage, a request, or an import.
 * @returns the parsed blocks.
 * @throws ZodError when any entry is not a block.
 */
export function parseBlockArray(value: unknown): readonly Block[] {
  return BlockArraySchema.parse(value)
}

/**
 * Whether a block may hold children.
 * @param block - block to test.
 * @returns `true` for the three container types.
 */
export function isContainer(block: Block): block is ColumnsBlock | ToggleBlock | SyncedBlockBlock {
  return block.type === "columns" || block.type === "toggle" || block.type === "syncedBlock"
}

/**
 * Total block count, containers included.
 * @param blocks - tree roots.
 * @returns the number of blocks in the tree.
 */
export function countBlocks(blocks: readonly Block[]): number {
  let total = 0
  for (const block of blocks) {
    total += 1
    if (isContainer(block)) total += countBlocks(block.children)
  }
  return total
}

/**
 * Depth-first walk over a block tree.
 * @param blocks - tree roots.
 * @param visit - called for each block, children after their parent.
 */
export function walkBlocks(blocks: readonly Block[], visit: (block: Block) => void): void {
  for (const block of blocks) {
    visit(block)
    if (isContainer(block)) walkBlocks(block.children, visit)
  }
}

/**
 * Find one block by id.
 * @param blocks - tree roots.
 * @param blockId - id to look for.
 * @returns the block, or `undefined` when absent.
 */
export function findBlock(blocks: readonly Block[], blockId: string): Block | undefined {
  for (const block of blocks) {
    if (block.id === blockId) return block
    if (isContainer(block)) {
      const nested = findBlock(block.children, blockId)
      if (nested !== undefined) return nested
    }
  }
  return undefined
}

/**
 * Structural signature used to decide whether an edit needs a block operation.
 * @param blocks - tree roots.
 * @returns block count, the id order, and each block's type.
 */
export function structuralSignature(blocks: readonly Block[]): {
  readonly count: number
  readonly ids: readonly string[]
  readonly types: readonly BlockType[]
} {
  const ids: string[] = []
  const types: BlockType[] = []
  const visit = (block: Block): void => {
    ids.push(block.id)
    types.push(block.type)
    if (isContainer(block)) for (const child of block.children) visit(child)
  }
  for (const block of blocks) visit(block)
  return { count: ids.length, ids, types }
}
