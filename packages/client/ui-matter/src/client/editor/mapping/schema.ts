/**
 * BlockNote schema for the body editor: the editable prose block set
 * (paragraph, heading, lists, todo, quote, divider, code, image) plus the
 * plain-text table block, with the default marks and inline content. The
 * 28-type @matter/blocks tree remains the persisted truth; this schema only
 * edits the editable subset.
 */

import { BlockNoteSchema, defaultBlockSpecs, defaultStyleSpecs } from "@blocknote/core"
import type {
  Block,
  BlockNoteEditor,
  DefaultBlockSchema,
  DefaultInlineContentSchema,
  DefaultStyleSchema,
  InlineContent,
  PartialBlock,
  StyledText,
} from "@blocknote/core"

/** Named default schema type (stable declaration output). */
type NamedSchema = BlockNoteSchema<DefaultBlockSchema, DefaultInlineContentSchema, DefaultStyleSchema>

const aBlockSpecs = {
  paragraph: defaultBlockSpecs.paragraph,
  heading: defaultBlockSpecs.heading,
  bulletListItem: defaultBlockSpecs.bulletListItem,
  numberedListItem: defaultBlockSpecs.numberedListItem,
  checkListItem: defaultBlockSpecs.checkListItem,
  quote: defaultBlockSpecs.quote,
  divider: defaultBlockSpecs.divider,
  codeBlock: defaultBlockSpecs.codeBlock,
  image: defaultBlockSpecs.image,
  table: defaultBlockSpecs.table,
}

/** Prose style specs exposed by the body editor. */
const proseStyleSpecs = {
  bold: defaultStyleSpecs.bold,
  italic: defaultStyleSpecs.italic,
  underline: defaultStyleSpecs.underline,
  strike: defaultStyleSpecs.strike,
  code: defaultStyleSpecs.code,
  textColor: defaultStyleSpecs.textColor,
}

/** Shared BlockNote schema for the body editor (no backgroundColor: the host has no bg mark). */
export const blockNoteSchema: NamedSchema = BlockNoteSchema.create({
  blockSpecs: aBlockSpecs,
  styleSpecs: proseStyleSpecs,
}) as NamedSchema

/** A BlockNote block in the body schema. */
export type BnBlock = Block<DefaultBlockSchema, DefaultInlineContentSchema, DefaultStyleSchema>
/** A partial BlockNote block accepted as initial content. */
export type BnPartialBlock = PartialBlock<DefaultBlockSchema, DefaultInlineContentSchema, DefaultStyleSchema>
/** BlockNote inline content (styled text or link). */
export type BnInline = InlineContent<DefaultInlineContentSchema, DefaultStyleSchema>
/** BlockNote styled text. */
export type BnStyledText = StyledText<DefaultStyleSchema>
/** BlockNote editor typed to the named schema. */
export type BnEditor = BlockNoteEditor<DefaultBlockSchema, DefaultInlineContentSchema, DefaultStyleSchema>
